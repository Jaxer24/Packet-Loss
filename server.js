//Imports
const path = require("path");
require("dotenv").config({ path: path.join(__dirname, ".env") });
const http = require("http");
const express = require("express");
const session = require("express-session");
const PgSessionStore = require("connect-pg-simple")(session);
const bcrypt = require("bcrypt");
const { WebSocketServer } = require("ws");
const { Lobbies } = require("./game/lobbies");
const C = require("./game/config");
const { createDatabase } = require("./game/database");

//Port and session secret configuration
const PORT = Number(process.env.PORT) || 3100;
const SESSION_SECRET = process.env.SESSION_SECRET;
if (!SESSION_SECRET || SESSION_SECRET.length < 32) {
  console.error("Set SESSION_SECRET (32+ characters) in .env - see .env.example");
  process.exit(1);
}

//Database configuration
const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL) {
  console.error("Set DATABASE_URL to a PostgreSQL connection string.");
  process.exit(1);
}
const database = createDatabase(DATABASE_URL);

//Express app setup
const app = express(); // create Express app instance
app.set("trust proxy", 1); // trust first proxy
app.use("/api/feedback", express.json({ limit: "16kb" }));
app.use(express.json({ limit: "2kb" }));  // limit JSON body size to 2kb
const sessionMiddleware = session({ // session configuration
  name: "packetloss.sid", // name of the session cookie
  secret: SESSION_SECRET,  // session secret for signing the cookie
  store: new PgSessionStore({ pool: database.pool }), // PostgreSQL session store
  proxy: true, // trust the reverse proxy when setting secure cookies
  resave: false, // don't save session if unmodified
  saveUninitialized: false, // don't create session until something stored
  cookie: {
    httpOnly: true, // prevent client-side JS from reading the cookie
    sameSite: "strict", // strict same-site policy
    secure: process.env.NODE_ENV === "production", // only send cookie over HTTPS in production
    maxAge: 7 * 24 * 3600 * 1000, // 1 week
  },
});
app.use(sessionMiddleware);
app.use( // serve static files with no-store cache for HTML and JS
  express.static(path.join(__dirname, "public"), {
    setHeaders(res, filePath) {
      if (filePath.endsWith(".html") || filePath.endsWith(".js")) {
        res.setHeader("Cache-Control", "no-store");
      }
    },
  }),
);

// Utility functions for authentication and session management
const validUsername = (v) => typeof v === "string" && /^[a-zA-Z0-9_]{3,24}$/.test(v);
const validPassword = (v) =>
  typeof v === "string" &&
  Buffer.byteLength(v, "utf8") >= 4 &&
  Buffer.byteLength(v, "utf8") <= 72;
const saveSession = (req) =>
  new Promise((ok, no) => req.session.save((e) => (e ? no(e) : ok())));
const regenerateSession = (req) =>
  new Promise((ok, no) => req.session.regenerate((e) => (e ? no(e) : ok())));

// ---------- Authentication ----------
app.post("/api/register", async (req, res, next) => {
  const { username, password } = req.body || {};
  if (!validUsername(username)) {
    return res
      .status(400)
      .json({ error: "Username must be 3-24 letters, numbers, or underscores." });
  }
  if (!validPassword(password)) {
    return res.status(400).json({ error: "Password must be 4-72 bytes long." });
  }
  try {
    const passwordHash = await bcrypt.hash(password, 12);
    const user = await database.createUser(username, passwordHash);
    if (!user) {
      return res.status(409).json({ error: "That username is already registered." });
    }
    await regenerateSession(req);
    req.session.username = user.username;
    await saveSession(req);
    res.status(201).json({ username: user.username });
  } catch (e) {
    next(e);
  }
});

// ---------- Login ----------
app.post("/api/login", async (req, res, next) => {
  const { username, password } = req.body || {};
  if (typeof username !== "string" || typeof password !== "string") {
    return res.status(400).json({ error: "Enter a username and password." });
  }
  try {
    const user = await database.findUser(username);
    if (!user || !(await bcrypt.compare(password, user.password_hash))) {
      return res.status(401).json({ error: "Incorrect username or password." });
    }
    await regenerateSession(req); // new session id on login
    req.session.username = user.username;
    await saveSession(req);
    res.json({ username: user.username });
  } catch (e) {
    next(e);
  }
});

// ---------- Get current user ----------
app.get("/api/me", (req, res) => {
  if (!req.session.username) {
    return res.status(401).json({ error: "Not logged in." });
  }
  res.json({ username: req.session.username });
});

app.post("/api/feedback", async (req, res, next) => {
  if (!req.session.username) {
    return res.status(401).json({ error: "Not logged in." });
  }
  const { message } = req.body || {};
  if (typeof message !== "string" || message.length > 1000 || !message.trim()) {
    return res.status(400).json({ error: "Feedback must be 1-1000 characters." });
  }
  try {
    await database.saveFeedback(req.session.username, message.trim());
    res.status(201).json({ ok: true });
  } catch (e) {
    next(e);
  }
});

app.post("/api/logout", (req, res, next) => {
  const name = req.session.username;
  req.session.destroy((err) => {
    if (err) {
      return next(err);
    }
    res.clearCookie("packetloss.sid");
    if (name) {
      for (const ws of sockets.get(name) || []) {
        ws.close(4001, "logged out");
      }
    }
    res.json({ ok: true });
  });
});

// ---------- Error handling middleware ----------
app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).json({ error: "Server error." });
});

// ---------- WebSocket (only for logged-in sessions) ----------
const server = http.createServer(app);
const wss = new WebSocketServer({ noServer: true, maxPayload: 2048 });
const sockets = new Map(); // username -> Set of sockets (a user may have several tabs)

server.on("upgrade", (req, socket, head) => {
  const reject = (line) => {
    socket.write(`HTTP/1.1 ${line}\r\n\r\n`);
    socket.destroy();
  };
  if (req.url !== "/ws") {  // only accept WebSocket upgrade requests at /ws
    return reject("404 Not Found");
  }
  const origin = req.headers.origin;
  if (origin) { // check the origin header for CSRF protection
    try {
      if (new URL(origin).host !== req.headers.host) {
        return reject("403 Forbidden");
      }
    } catch {
      return reject("403 Forbidden");
    }
  }
  sessionMiddleware(req, {}, (error) => {
    if (error) { // handle session middleware error
      return reject("500 Internal Server Error");
    }
    if (!req.session || !req.session.username) { // reject if no valid session or user not logged in
      return reject("401 Unauthorized");
    }
    wss.handleUpgrade(req, socket, head, (ws) => {  // handle WebSocket upgrade
      ws.username = req.session.username;
      wss.emit("connection", ws);
    });
  });
});

// ---------- Lobbies management ----------
const lobbies = new Lobbies((username, msg) => {
  const set = sockets.get(username);
  if (!set) {
    return;
  }
  const text = JSON.stringify(msg);
  for (const ws of set) {
    if (ws.readyState === 1) {
      ws.send(text);
    }
  }
});

// ---------- WebSocket connection handling ----------
wss.on("connection", (ws) => {
  const name = ws.username;
  if (!sockets.has(name)) {
    sockets.set(name, new Set());
  }
  sockets.get(name).add(ws);
  lobbies.connect(name);

  ws.on("message", (data) => {
    let msg;
    try {
      msg = JSON.parse(data.toString());
    } catch {
      return;
    }
    lobbies.handle(name, msg);
  });
  ws.on("close", () => {
    const set = sockets.get(name);
    if (set) {
      set.delete(ws);
      if (set.size === 0) {
        sockets.delete(name);
        lobbies.disconnect(name);
      }
    }
  });
});

// ---------- Lobbies tick ----------
setInterval(() => lobbies.tick(), 1000 / C.tickRate);

// ---------- Start server ----------
async function start() {
  await database.initialize();
  server.on("error", (e) => {
    console.error(
      e.code === "EADDRINUSE" ? `Port ${PORT} is in use. Change PORT in .env.` : e,
    );
    process.exit(1);
  });
  server.listen(PORT, () =>
    console.log(`Packet Loss running at http://localhost:${PORT}`),
  );
}
start().catch((error) => {
  console.error("Failed to initialize PostgreSQL:", error);
  process.exit(1);
});
