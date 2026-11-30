const test = require("node:test");
const assert = require("node:assert/strict");
const { once } = require("node:events");
const Module = require("node:module");
const http = require("node:http");
const session = require("express-session");
const { Pool } = require("pg");
const { createDatabase } = require("../game/database");

test("feedback table is initialized and submissions are parameterized", async (t) => {
  const queries = [];
  t.mock.method(Pool.prototype, "query", async (sql, values) => {
    queries.push({ sql, values });
    return { rows: [] };
  });
  const database = createDatabase("postgresql://unused");
  await database.initialize();
  await database.saveFeedback("Player", "It's fun!");
  assert.match(queries.find((query) => query.sql.includes("CREATE TABLE IF NOT EXISTS feedback")).sql, /created_at/);
  assert.deepEqual(queries.at(-1), {
    sql: "INSERT INTO feedback (username, message) VALUES ($1, $2)",
    values: ["Player", "It's fun!"],
  });
  await database.pool.end();
});

test("feedback API requires a session and stores only valid feedback under its username", async (t) => {
  const saved = [];
  const database = {
    pool: {},
    initialize: async () => {},
    createUser: async (username) => ({ username }),
    saveFeedback: async (username, message) => {
      if (message === "database failure") throw new Error("database failure");
      saved.push({ username, message });
    },
  };
  const originalLoad = Module._load;
  const originalCreateServer = http.createServer;
  const originalSetInterval = global.setInterval;
  const originalPort = process.env.PORT;
  const originalSecret = process.env.SESSION_SECRET;
  const originalUrl = process.env.DATABASE_URL;
  let server;
  let timer;
  process.env.PORT = "3100";
  process.env.SESSION_SECRET = "test-session-secret-at-least-32-characters";
  process.env.DATABASE_URL = "postgresql://unused";
  Module._load = function (request, parent, isMain) {
    if (request === "./game/database" && parent.filename.endsWith("server.js")) {
      return { createDatabase: () => database };
    }
    if (request === "connect-pg-simple") return () => session.MemoryStore;
    return originalLoad.apply(this, arguments);
  };
  http.createServer = (...args) => {
    server = originalCreateServer(...args);
    const listen = server.listen.bind(server);
    server.listen = () => listen(0, "127.0.0.1");
    return server;
  };
  global.setInterval = (...args) => {
    timer = originalSetInterval(...args);
    return timer;
  };
  try {
    require("../server");
  } finally {
    Module._load = originalLoad;
    http.createServer = originalCreateServer;
    global.setInterval = originalSetInterval;
    for (const [key, value] of Object.entries({
      PORT: originalPort, SESSION_SECRET: originalSecret, DATABASE_URL: originalUrl,
    })) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
  t.after(() => {
    clearInterval(timer);
    server.close();
  });
  await once(server, "listening");
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (path, body, cookie) => fetch(base + path, {
    method: "POST",
    headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}) },
    body: JSON.stringify(body),
  });
  assert.equal((await post("/api/feedback", { message: "hello" })).status, 401);
  const registration = await post("/api/register", { username: "Player", password: "pass" });
  assert.equal(registration.status, 201);
  const cookie = registration.headers.get("set-cookie").split(";")[0];
  for (const message of ["", " \n ", "x".repeat(1001), 123]) {
    assert.equal((await post("/api/feedback", { message }, cookie)).status, 400);
  }
  const message = "😀".repeat(500);
  assert.equal((await post("/api/feedback", { username: "Impersonated", message }, cookie)).status, 201);
  assert.equal((await post("/api/feedback", { message: "  Great game!  " }, cookie)).status, 201);
  assert.deepEqual(saved, [
    { username: "Player", message },
    { username: "Player", message: "Great game!" },
  ]);
  assert.equal((await post("/api/feedback", { message: "database failure" }, cookie)).status, 500);
  assert.equal(saved.length, 2);
});
