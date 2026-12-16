// Packet Loss browser client (vanilla JS, no framework).
// Flow: login (HTTP) -> lobby (WebSocket) -> match.
// The server owns the game state; this client sends input, runs mouse challenges,
// reports their results, and draws snapshots.
// Short keys in messages (such as `t`, `mx`, and `my`) are shared with game/game.js.

const $ = (id) => document.getElementById(id);
const cv = $("cv");
const ctx = cv.getContext("2d");
const fog = document.createElement("canvas");
const fx = fog.getContext("2d");
const music = $("backgroundMusic");
const musicVolume = $("musicVolume");
musicVolume.value = "5";
music.volume = Number(musicVolume.value) / 100;
$("musicVolumeValue").textContent = musicVolume.value + "%";

// The most recent server messages are kept here and used by input and rendering.
let ws = null;
let myName = "";
let myTeam = "";
let returnTeam = null;
let map = null;
let cfg = null;
let snap = null;
let lobby = null;
let bluePlacement = null;
let spaceCorpseAction = null;
let minigame = null;
let respawnStarting = false;
let respawnRequest = 0;
let respawnSpawn = null;
let cam = { s: 1, ox: 0, oy: 0 }; // world-to-screen scale and x/y offsets
let shooterLook = { x: 0, y: 0 };
let equipmentWheelUntil = 0;
let equipmentWheelSelection = null;
const equipmentSprites = Object.fromEntries([
  ["pistol", "/pistol.png"],
  ["smg", "/SMG.png"],
  ["grenade", "/grenade.png"],
  ["pad", "/TP.png"],
  ["knife", "/Knife.png"],
].map(([name, src]) => {
  const image = new Image();
  image.src = src;
  return [name, image];
}));
let redRadar = false;
let radarView = null; // zoom/pan state of the detailed radar: { s0, s, ox, oy }
let panDrag = null;
let lastBluePosition = null;
let disposalLine = null;
let lastAim = 0; // last shooter-view aim angle (kept while a radar is open)
const keys = {};
const mouse = { x: 0, y: 0, down: false };
const TOUCH_AIM_RANGE = 200;
const touch = { moveX: 0, moveY: 0, joystick: null, aimJoystick: null, aimX: 0, aimY: 0, aimActive: false, shootPointer: null, shootHeld: false, shootFire: false, shootTimer: null, shootOrigin: null, canvas: null, canvasPoint: null, canvasStart: null, pinch: null, context: null, run: false };
const disp = {}; // smoothed display positions, keyed by entity
const isTouchMode = () => $("game").classList.contains("touch-mode");
if (matchMedia("(pointer: coarse)").matches) {
  $("game").classList.add("touch-mode");
  document.body.classList.add("touch-mode");
}

let movementOnRight = false;
try {
  movementOnRight = localStorage.getItem("packetLossMovementSide") === "right";
} catch (error) {
  console.warn("Could not load touch layout:", error);
  $("touchLayoutStatus").textContent = "Could not load saved touch layout.";
}
function renderTouchLayout() {
  $("game").classList.toggle("movement-right", movementOnRight);
  const side = movementOnRight ? "right" : "left";
  $("touchLayoutToggle").textContent = `Movement: ${movementOnRight ? "left" : "right"}`;
  $("touchLayoutToggle").setAttribute("aria-label", `Swap joystick sides; movement currently ${side}`);
}
renderTouchLayout();
$("touchLayoutToggle").onclick = () => {
  resetTouchControls();
  sendInput();
  movementOnRight = !movementOnRight;
  renderTouchLayout();
  try {
    localStorage.setItem("packetLossMovementSide", movementOnRight ? "right" : "left");
    $("touchLayoutStatus").textContent = "";
  } catch (error) {
    console.warn("Could not save touch layout:", error);
    $("touchLayoutStatus").textContent = "Could not save touch layout.";
  }
};

const tutorialSteps = {
  red: [
    ["Your mission", "You are a Red hacker. Extract all three servers before time runs out. The match keeps running while these tips are open."],
    ["Move and fight", "Use WASD or the arrow keys to move and Shift to run. Aim with the mouse and left-click to use your item. Use 1-5 or the mouse wheel to select equipment."],
    ["Guns and noise", "Press 1 for the silenced pistol or 2 for the SMG, then left-click to fire. The SMG marks your location for Blue and draws nearby guards; the pistol does not. Guards can still see you. Press Space to reload."],
    ["Knife", "Press 5 to equip the knife, then left-click to swing at close range. It makes no gunshot noise, but guards can still see you."],
    ["Grenades", "Press 3 and left-click to throw a grenade. Its blast damages nearby players and guards, makes noise, and destroys nearby wall sections for the rest of the match. Doors are not destroyed."],
    ["Teleport and armor", "Press 4 and click to place a teleport pad; click again with it equipped to return to that spot. Armor absorbs damage. In this tutorial you start with all equipment, and get it back when you respawn."],
    ["Radar and devices", "Press Tab for radar. Click a device on radar, or right-click it nearby, to hack doors, cameras, and lasers. Hacks use shared charges that recharge."],
    ["Extract a server", "Get close to a server and click it on radar or right-click it nearby. Complete the mouse challenges while extraction progresses. Guards and Blue are alerted; interrupted progress is saved."],
    ["Survive", "Walk over lockers for supplies. If you die, wait to respawn or click a spawn point to try an early-reboot challenge. Watch the HUD and server progress for updates."],
  ],
  blue: [
    ["Your mission", "You are Blue security. Protect the servers until time runs out. Red wins by extracting all three. The match keeps running while these tips are open."],
    ["Radar and guards", "Use the radar to watch the facility. Click a guard to possess it. Move with WASD or arrow keys, run with Shift, and aim and use equipment with the mouse. Press Tab to release the guard."],
    ["Counter Red", "Click hacked cameras or lasers to restore them, or open doors to close them. Click an extracting server to start a counterhack challenge. While possessing a guard, aim at a target and press Space or right-click. Security actions use shared charges."],
    ["Security abilities", "Use the radar buttons to trigger a blackout or place an EMP. A blackout makes it harder for Red to see; an EMP temporarily blocks nearby hacks and activates devices."],
    ["Watch the match", "The HUD shows your security resources, time, and server progress. Use the radar to track detected hackers and respond when an extraction starts."],
  ],
};
const touchTutorialText = {
  red: {
    "Move and fight": "Move the movement joystick a little to walk slowly, farther to walk faster, and fully outward to run. Touch the game view to aim, or use the aim joystick and push it fully to use your item. Tap the weapon card to switch equipment.",
    "Guns and noise": "Tap the weapon card to select the silenced pistol or SMG (hold it to reload), then push the aim joystick fully to fire. The SMG alerts nearby guards and marks your location for Blue; the pistol does not.",
    "Knife": "Tap the weapon card to select the knife, then push the aim joystick fully to swing at close range. It makes no gunshot noise, but guards can still see you.",
    "Grenades": "Tap the weapon card to select a grenade, then push the aim joystick fully to throw it. The blast damages nearby players and guards, makes noise, and destroys nearby wall sections for the rest of the match. Doors are not destroyed.",
    "Teleport and armor": "Tap the weapon card to select the teleport pad. Push the aim joystick fully to place it, then release and push again to return. Armor absorbs damage. In this tutorial you start with all equipment, and get it back when you respawn.",
    "Radar and devices": "Tap Radar to open the map. Tap a device on radar or a nearby device in character view to hack it. Hacks use shared charges that recharge.",
    "Extract a server": "Get close to a server and tap it on radar or in character view. Touch each challenge to play. Keep your finger down for Maze. Use the movement joystick during extraction. Interrupted progress is saved.",
    "Survive": "Walk over lockers for supplies. Tap Action near a corpse to steal a nametag, or hold it to dispose of the body. If you die, wait to respawn or tap a spawn point for an early-reboot challenge.",
  },
  blue: {
    "Radar and guards": "Tap a guard on radar to possess it. Move the movement joystick farther to walk faster, or fully outward to run. Push the aim joystick fully to fire. Tap Release to return to radar.",
    "Counter Red": "Tap hacked cameras or lasers to restore them, or open doors to close them. Tap an extracting server to start a counterhack challenge. While possessing a guard, aim at a target and tap Action. Use the movement joystick during a counterhack.",
  },
};
let tutorialStep = 0;
let tutorialMode = null;
function renderTutorial() {
  const steps = tutorialSteps[myTeam];
  if (!steps) {
    $("tutorial").classList.add("hidden");
    return;
  }
  $("tutorialProgress").textContent = `${myTeam.toUpperCase()} tutorial ${tutorialStep + 1} / ${steps.length}`;
  $("tutorialTitle").textContent = steps[tutorialStep][0];
  const [title, text] = steps[tutorialStep];
  $("tutorialText").textContent = $("game").classList.contains("touch-mode")
    ? (touchTutorialText[myTeam][title] || text) : text;
  $("tutorialBack").disabled = tutorialStep === 0;
  $("tutorialNext").textContent = tutorialStep === steps.length - 1
    ? (myTeam === "red" ? "Move to Blue tutorial" : "Finish tutorial")
    : "Next";
  $("tutorial").classList.remove("hidden");
}
$("tutorialCollapse").onclick = () => {
  const collapsed = $("tutorial").classList.toggle("collapsed");
  $("tutorialCollapse").textContent = collapsed ? "Show" : "Hide";
  $("tutorialCollapse").setAttribute("aria-expanded", String(!collapsed));
  $("tutorialCollapse").blur();
};
$("tutorialBack").onclick = () => { tutorialStep--; renderTutorial(); $("tutorialBack").blur(); };
$("tutorialNext").onclick = () => {
  if (tutorialStep === tutorialSteps[myTeam].length - 1) {
    if (myTeam === "red") {
      tutorialMode = { team: "blue", status: "switching" };
      tutorialStep = 0;
    } else {
      tutorialMode = null;
    }
    $("tutorial").classList.add("hidden");
    send({ t: "leave_lobby" });
  } else {
    tutorialStep++;
    renderTutorial();
  }
  $("tutorialNext").blur();
};
$("tutorialClose").onclick = () => {
  tutorialMode = null;
  $("tutorial").classList.add("hidden");
  $("tutorialClose").blur();
  send({ t: "leave_lobby" });
};

// ---------- helpers ----------
// Switch between the three top-level screens and stop music when returning to login.
const show = (id) => {
  for (const s of ["auth", "lobby", "game"]) {
    $(s).classList.toggle("hidden", s !== id);
  }
  $("musicControls").classList.toggle("hidden", id === "auth");
  if (id === "auth") {
    musicRequest++;
    music.pause();
    $("settingsPanel").classList.add("hidden");
    $("settingsToggle").setAttribute("aria-expanded", "false");
  }
  if (id !== "game") $("tutorial").classList.add("hidden");
};
let musicEnabled = false;
let musicRequest = 0;
$("musicToggle").textContent = "Play music";
$("settingsToggle").onclick = () => {
  const open = $("settingsPanel").classList.toggle("hidden") === false;
  $("settingsToggle").setAttribute("aria-expanded", String(open));
};
document.addEventListener("click", (event) => {
  if (!$("settingsPanel").contains(event.target) && !$("settingsToggle").contains(event.target)) {
    $("settingsPanel").classList.add("hidden");
    $("settingsToggle").setAttribute("aria-expanded", "false");
  }
});
function applyMusicVolume() {
  const value = Number(musicVolume.value);
  music.volume = value / 100;
  $("musicVolumeValue").textContent = value + "%";
}
musicVolume.oninput = applyMusicVolume;
$("blueBlackout").onclick = () => act("dark");
$("blueEmp").onclick = () => {
  bluePlacement = bluePlacement === "emp" ? null : "emp";
  toast(bluePlacement
    ? (isTouchMode() ? "EMP armed. Tap an open point on the radar to place it." : "EMP armed. Click an open point on the radar to place it.")
    : "EMP placement cancelled.");
};
// Ignore old play requests if the user pauses or changes screens before the promise settles.
function playMusic() {
  if (document.hidden) {
    musicPausedByHide = true;
    return;
  }
  const request = ++musicRequest;
  $("musicToggle").textContent = "Pause music";
  $("musicStatus").textContent = "";
  if (music.error) music.load();
  applyMusicVolume();
  music.play().catch((error) => {
    if (request !== musicRequest || !musicEnabled) return;
    $("musicToggle").textContent = "Play music";
    $("musicStatus").textContent = error.name === "NotAllowedError"
      ? (isTouchMode() ? "Open Settings and tap Play music to allow audio." : "Open Settings and click Play music to allow audio.")
      : "Music could not play. Check the audio file in Settings.";
    console.error("Music playback failed:", error);
  });
}
$("musicToggle").onclick = () => {
  if (musicEnabled && !music.paused) {
    musicEnabled = false;
    musicPausedByHide = false;
    musicRequest++;
    music.pause();
    $("musicToggle").textContent = "Play music";
    $("musicStatus").textContent = "";
  } else {
    musicEnabled = true;
    playMusic();
  }
};
// Pause music while the tab or app is in the background, then resume if it was playing.
let musicPausedByHide = false;
function pauseMusicForHide() {
  if (musicEnabled && !music.paused) {
    musicPausedByHide = true;
    musicRequest++;
    music.pause();
  }
}
document.addEventListener("visibilitychange", () => {
  if (document.hidden) pauseMusicForHide();
  else if (musicPausedByHide) {
    musicPausedByHide = false;
    if (musicEnabled) playMusic();
  }
});
addEventListener("pagehide", pauseMusicForHide);
addEventListener("pageshow", () => {
  if (musicPausedByHide && !document.hidden) {
    musicPausedByHide = false;
    if (musicEnabled) playMusic();
  }
});
music.addEventListener("error", () => {
  $("musicToggle").textContent = "Play music";
  $("musicStatus").textContent = "Music could not load. Check the audio file.";
  console.error("Music could not load:", music.error);
});
// ---------- sound effects ----------
// Effects follow the music controls: silent unless music is playing, and scaled by its volume slider.
const SFX_FILES = {
  shot: "Gunshot Sound Effect.mp3",
  whoosh: "Sci Fi Whoosh Sound Effect.mp3",
  grenade: "Grenade sound Effect.mp3",
  pistol: "Silent Gun Effect.mp3",
  knife: "knife swish.mp3",
};
const sfxAudio = {};
for (const [name, file] of Object.entries(SFX_FILES)) {
  sfxAudio[name] = new Audio(encodeURI(file));
  sfxAudio[name].preload = "auto";
}
let lastFxId = 0;
function playSfx(name, gain = 1) {
  if (!musicEnabled || music.paused || gain <= 0) return;
  const volume = Math.min(1, Number(musicVolume.value) / 100 * gain);
  if (volume <= 0) return;
  const sound = sfxAudio[name].cloneNode();
  sound.volume = volume;
  sound.play().catch(() => {});
}
function soundGain(x, y, from) {
  if (!from) return 1;
  return Math.max(0, 1 - Math.hypot(x - from.x, y - from.y) / 900);
}
function snapshotSounds(prev, next) {
  const listener = myTeam === "blue" ? next.me.guard : next.me;
  const maxId = Math.max(0, ...(next.bullets || []).map((b) => b.i || 0),
    ...(next.knifeSwings || []).map((s) => s.i || 0),
    ...(next.boom || []).map((b) => b.i || 0));
  if (!prev || maxId < lastFxId - 50) {
    lastFxId = maxId;
    return;
  }
  let shots = 0;
  for (const b of next.bullets || []) {
    if (b.i > lastFxId && shots < 3) {
      shots++;
      playSfx(b.s ? "pistol" : "shot", soundGain(b.x, b.y, listener));
    }
  }
  for (const swing of next.knifeSwings || []) {
    if (swing.i > lastFxId) playSfx("knife", soundGain(swing.x, swing.y, listener));
  }
  for (const boom of next.boom || []) {
    if (boom.i > lastFxId) playSfx("grenade", soundGain(boom.x, boom.y, listener));
  }
  lastFxId = Math.max(lastFxId, maxId);
  const was = myTeam === "blue" ? prev.me.guard : prev.me;
  if (was && listener && !!was.padSet !== !!listener.padSet) playSfx("whoosh");
}
async function api(url, body) {  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body || {}),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || "Request failed");
  }
  return data;
}
const send = (obj) => {
  if (ws && ws.readyState === 1) {
    ws.send(JSON.stringify(obj));
  }
};
const act = (a, extra) => send({ t: "act", a, ...extra });
function toast(text) {
  const d = document.createElement("div");
  d.textContent = text;
  $("log").appendChild(d);
  while ($("log").children.length > 6) {
    $("log").firstChild.remove();
  }
  setTimeout(() => d.remove(), 7000);
}
// Interpolate display positions between snapshots; large jumps are treated as teleports.
function smoothPosition(key, x, y) {
  let position = disp[key];
  if (!position || Math.hypot(position.x - x, position.y - y) > 150) {
    position = disp[key] = { x, y };
  } else {
    position.x += (x - position.x) * 0.45;
    position.y += (y - position.y) * 0.45;
  }
  return position;
}

// ---------- auth + connection ----------
async function submitAuth(kind) {
  $("authError").textContent = "";
  try {
    const r = await api("/api/" + kind, {
      username: $("user").value.trim(),
      password: $("pass").value,
    });
    myName = r.username;
    $("me").textContent = myName;
    $("pass").value = "";
    connect();
  } catch (e) {
    $("authError").textContent = e.message;
  }
}
$("btnLogin").onclick = () => submitAuth("login");
$("btnRegister").onclick = () => submitAuth("register");
$("pass").addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    submitAuth("login");
  }
});
$("btnLogout").onclick = async () => {
  await api("/api/logout").catch(() => {});
  location.reload();
};
$("btnFeedback").onclick = () => {
  const open = $("feedbackForm").classList.toggle("hidden") === false;
  $("btnFeedback").setAttribute("aria-expanded", String(open));
  if (open) $("feedbackMessage").focus();
};
$("feedbackForm").onsubmit = async (event) => {
  event.preventDefault();
  const message = $("feedbackMessage").value;
  const status = $("feedbackStatus");
  status.textContent = "";
  status.classList.remove("error");
  if (!message.trim()) {
    status.textContent = "Please enter your feedback.";
    status.classList.add("error");
    return;
  }
  $("btnSubmitFeedback").disabled = true;
  $("feedbackMessage").readOnly = true;
  try {
    await api("/api/feedback", { message });
    $("feedbackMessage").value = "";
    status.textContent = "Thank you for your feedback!";
  } catch (e) {
    status.textContent = e.message;
    status.classList.add("error");
  } finally {
    $("btnSubmitFeedback").disabled = false;
    $("feedbackMessage").readOnly = false;
  }
};
$("joinRed").onclick = () => send({ t: "team", team: "red" });
$("joinBlue").onclick = () => send({ t: "team", team: "blue" });
$("btnStart").onclick = () => send({ t: "start" });
$("btnHardMode").onclick = () => {
  const order = ["easy", "normal", "hard"];
  const next = order[(order.indexOf(lobby.difficulty || "normal") + 1) % order.length];
  send({ t: "difficulty", level: next });
};
$("btnBack").onclick = () => send({ t: "lobby" });
$("btnHost").onclick = () => send({ t: "host_lobby" });
$("btnRandom").onclick = () => send({ t: "join_random" });
$("btnStartTutorial").onclick = () => {
  if (!ws || ws.readyState !== WebSocket.OPEN) {
    $("lobbyError").textContent = "Not connected. Please reconnect before starting the tutorial.";
    return;
  }
  $("lobbyError").textContent = "";
  tutorialStep = 0;
  tutorialMode = { team: "red", status: "hosting" };
  $("btnStartTutorial").disabled = true;
  send({ t: "host_tutorial" });
};
$("btnJoinCode").onclick = () => send({ t: "join_code", code: $("lobbyCodeInput").value });
$("lobbyCodeInput").addEventListener("keydown", (event) => {
  if (event.key === "Enter") $("btnJoinCode").onclick();
});
$("btnPrivacy").onclick = () => send({ t: "lobby_privacy", private: !lobby.private });
$("btnLeaveLobby").onclick = () => send({ t: "leave_lobby" });
$("btnLeaveGame").onclick = () => {
  tutorialMode = null;
  send({ t: "leave_lobby" });
};
$("btnSpectator").onclick = () => send({ t: "spectator_mode", enabled: myTeam !== "spectator" });
$("btnLeaveEnd").onclick = () => send({ t: "leave_lobby" });

// WebSocket carries lobby messages, input, and live snapshots after HTTP login.
function connect() {
  if (ws) {
    ws.close();
  }
  ws = new WebSocket(
    (location.protocol === "https:" ? "wss://" : "ws://") + location.host + "/ws",
  );
  ws.onmessage = (e) => onMessage(JSON.parse(e.data));
  ws.onclose = () => {
    tutorialMode = null;
    $("btnStartTutorial").disabled = false;
    closeMinigame();
    respawnStarting = false;
    respawnSpawn = null;
    show("auth");
    snap = null;
  };
  show("lobby");
  if (musicEnabled) playMusic();
}

// The message type determines which local state and screen need updating.
function onMessage(m) {
  if (m.t === "lobby_select") {
    lobby = null;
    snap = null;
    myTeam = "";
    returnTeam = null;
    renderSpectatorButton();
    mouse.down = false;
    for (const key in keys) keys[key] = false;
    closeMinigame();
    $("lobbySelect").classList.remove("hidden");
    $("lobbyRoom").classList.add("hidden");
    $("btnStartTutorial").classList.remove("hidden");
    $("lobbyError").textContent = "";
    $("endOverlay").classList.add("hidden");
    show("lobby");
    if (tutorialMode && tutorialMode.status === "switching") {
      tutorialMode.status = "hosting";
      send({ t: "host_tutorial" });
    } else {
      tutorialMode = null;
      $("btnStartTutorial").disabled = false;
    }
  } else if (m.t === "lobby_error") {
    tutorialMode = null;
    $("btnStartTutorial").disabled = false;
    $("lobbyError").textContent = m.text;
    if (lobby) toast(m.text);
  } else if (m.t === "lobby") {
    lobby = m;
    renderSpectatorButton();
    $("gameLobbyCode").textContent = m.code || "";
    $("lobbySelect").classList.add("hidden");
    $("lobbyRoom").classList.remove("hidden");
    $("btnStartTutorial").classList.add("hidden");
    $("lobbyError").textContent = "";
    if (m.phase === "lobby") {
      closeMinigame();
      respawnStarting = false;
      respawnSpawn = null;
      snap = null;
      show("lobby");
      $("endOverlay").classList.add("hidden");
      renderLobby();
      if (tutorialMode && (tutorialMode.status === "hosting" ||
          tutorialMode.status === "choosing" || tutorialMode.status === "restarting")) {
        const player = m.players.find((p) => p.name === myName);
        if (m.host !== myName || !player) {
          tutorialMode = null;
          $("btnStartTutorial").disabled = false;
          $("lobbyMsg").textContent = "Could not start the tutorial. Leave the lobby and try again.";
        } else if (player.team !== tutorialMode.team) {
          tutorialMode.status = "choosing";
          send({ t: "team", team: tutorialMode.team });
        } else {
          tutorialMode.status = "starting";
          send({ t: "start" });
        }
      }
    } else {
      if (m.phase === "ended") {
        $("tutorial").classList.add("hidden");
        closeMinigame();
        respawnStarting = false;
        respawnSpawn = null;
        if (tutorialMode && tutorialMode.status === "playing") {
          tutorialMode.status = "restarting";
          tutorialMode.restarted = true;
          send({ t: "lobby" });
        }
      }
      show("game");
      $("endOverlay").classList.toggle("hidden", m.phase !== "ended");
      $("btnBack").classList.toggle("hidden", m.host !== myName);
      if (m.result) {
        $("endTitle").textContent =
          m.result.winner === "draw"
            ? "DRAW"
            : m.result.winner.toUpperCase() + " TEAM WINS";
        $("endReason").textContent = m.result.reason;
      }
    }
  } else if (m.t === "init") {
    applyMusicVolume();
    music.currentTime = 0;
    if (musicEnabled && music.paused) playMusic();
    map = m.map;
    cfg = m.cfg;
    myTeam = m.team;
    returnTeam = m.returnTeam;
    renderSpectatorButton();
    myName = m.name;
    renderTeamControls();
    resetMatchControls();
    show("game");
    if (tutorialMode && tutorialMode.status === "starting" && myTeam === tutorialMode.team) {
      tutorialMode.status = "playing";
      renderTutorial();
      if (tutorialMode.restarted) {
        tutorialMode.restarted = false;
        toast("The match ended, so the tutorial match restarted.");
      }
    } else {
      $("tutorial").classList.add("hidden");
    }
  } else if (m.t === "role_changed") {
    myTeam = m.team;
    returnTeam = m.returnTeam;
    snap = m.snapshot;
    renderTeamControls();
    renderSpectatorButton();
    resetMatchControls();
    $("tutorial").classList.add("hidden");
  } else if (m.t === "snap") {
    const wasRadar = isRadar();
    const wasAlive = snap && myTeam === "red" ? snap.me.alive : null;
    const shotsBefore = snap ? ownRounds(snap) : 0;
    const previousSnap = snap;
    snap = m;
    snapshotSounds(previousSnap, m);
    if (ownRounds(m) < shotsBefore) shakeUntil = performance.now() + SHAKE_MS;
    trackSnapshotPositions(m);
    if (myTeam === "red" && wasAlive !== null && wasAlive !== m.me.alive) {
      redRadar = false;
      radarView = null;
      panDrag = null;
      mouse.down = false;
      resetTouchControls();
      for (const key in keys) keys[key] = false;
    }
    if (myTeam === "red" && m.me.alive) {
      if (minigame && minigame.purpose === "respawn") {
        closeMinigame();
        toast("Automatic respawn completed.");
      }
      respawnStarting = false;
      respawnSpawn = null;
    }
    if (myTeam === "blue" && m.me.guard) {
      lastBluePosition = { x: m.me.guard.x, y: m.me.guard.y };
    }
    if (myTeam === "blue" && wasRadar !== isRadar()) {
      radarView = null;
      panDrag = null;
    }
  } else if (m.t === "event") {
    toast(isTouchMode() && m.touchText ? m.touchText : m.text);
  } else if (m.t === "minigame") {
    startMinigame(m);
  } else if (m.t === "minigame_cancel") {
    if (minigame && minigame.id === m.id) {
      if (minigame.purpose === "respawn") {
        respawnStarting = false;
        respawnSpawn = null;
      }
      closeMinigame();
    }
    if (m.text) toast(m.text);
  } else if (m.t === "minigame_rejected") {
    if (m.request !== undefined && m.request !== respawnRequest) return;
    respawnStarting = false;
    respawnSpawn = null;
    toast(m.text);
  }
}

// Clear held inputs and temporary views when joining a match or changing roles.
function resetMatchControls() {
  setHint("");
  bluePlacement = null;
  shooterLook = { x: 0, y: 0 };
  equipmentWheelUntil = 0;
  equipmentWheelSelection = null;
  mouse.down = false;
  for (const key in keys) keys[key] = false;
  redRadar = false;
  radarView = null;
  panDrag = null;
  lastBluePosition = null;
  disposalLine = null;
  spaceCorpseAction = null;
  closeMinigame();
  respawnStarting = false;
  respawnSpawn = null;
  resetTouchControls();
}

function renderSpectatorButton() {
  const canSwitch = !tutorialMode && lobby && lobby.phase === "playing" &&
    (myTeam === "red" || myTeam === "blue" || (myTeam === "spectator" && returnTeam));
  $("btnSpectator").classList.toggle("hidden", !canSwitch);
  $("btnSpectator").textContent = myTeam === "spectator"
    ? "Return to " + (returnTeam === "red" ? "Red" : "Blue") + " team"
    : "Spectator mode";
}

function renderTeamControls() {
  const source = myTeam === "red" ? $("lobbyRedControls") : myTeam === "blue" ? $("lobbyBlueControls") : null;
  $("teamControlsBody").innerHTML = source
    ? source.querySelector(isTouchMode() ? ".controls-touch" : ".controls-art").outerHTML
    : "Join a team to view controls.";
  $("blueEmp").setAttribute("data-tooltip", isTouchMode()
    ? "Arm an EMP, then tap the radar to place it."
    : "Arm an EMP, then click the radar to place it.");
}

function renderLobby() {
  $("me").textContent = myName;
  $("lobbyCode").textContent = lobby.code || "";
  $("lobbyPrivacy").textContent = lobby.private
    ? "Private: join by code only."
    : "Open: players can join randomly or by code.";
  const spectators = lobby.players.filter((player) => player.team === "spectator");
  $("spectatorList").textContent = spectators.length
    ? "Spectators: " + spectators.map((player) => player.name + (player.name === lobby.host ? " (host)" : "")).join(", ")
    : "";
  for (const [team, el] of [
    ["red", "redList"],
    ["blue", "blueList"],
  ]) {
    $(el).innerHTML = "";
    for (const p of lobby.players.filter((p) => p.team === team)) {
      const li = document.createElement("li");
      li.textContent =
        p.name +
        (p.name === lobby.host ? " (host)" : "") +
        (p.connected ? "" : " (offline)");
      $(el).appendChild(li);
    }
  }
  const iAmHost = lobby.host === myName;
  $("btnPrivacy").classList.toggle("hidden", !iAmHost);
  $("btnPrivacy").textContent = lobby.private ? "OPEN game" : "PRIVATE game";
  $("btnStart").classList.toggle("hidden", !iAmHost);
  $("btnHardMode").classList.toggle("hidden", !iAmHost);
  const level = lobby.difficulty || "normal";
  const difficultyLabels = { easy: "Easy", normal: "Normal", hard: "Hard" };
  $("btnHardMode").textContent = `Difficulty: ${difficultyLabels[level] || "Normal"}`;
  $("lobbyMsg").textContent = iAmHost
    ? "You are the host. Start whenever teams look right (solo is allowed)."
    : "Waiting for the host to start...";
}

// On page load: a valid session cookie means we skip the login screen (session survives refresh)
fetch("/api/me").then(async (r) => {
  if (r.ok) {
    myName = (await r.json()).username;
    $("me").textContent = myName;
    connect();
  } else {
    show("auth");
  }
});

// ---------- shooting screen shake ----------
// A drop in the controlled gun's ammo count (not a reload) triggers a brief camera shake.
const SHAKE_MS = 90;
const SHAKE_PIXELS = 2.5;
let shakeUntil = 0;
function ownRounds(s) {
  const entity = myTeam === "red" ? s.me : myTeam === "blue" && s.me ? s.me.guard : null;
  return entity && entity.guns ? (entity.guns.pistol || 0) + (entity.guns.smg || 0) : 0;
}
function shakeOffset() {
  const left = shakeUntil - performance.now();
  if (left <= 0) return 0;
  return (Math.random() * 2 - 1) * SHAKE_PIXELS * left / SHAKE_MS;
}

// ---------- snapshot smoothing ----------
// Snapshots arrive at the server tick rate (30Hz). Entities are eased from their previous
// snapshot position to the newest one so motion stays smooth at higher display refresh rates.
const SNAPSHOT_MS = 1000 / 30;
const SMOOTH_MAX_JUMP = 140;
let positionsFrom = new Map();
let positionsTo = new Map();
let positionsAt = 0;

function snapshotEntities(s) {
  const list = [];
  if (s.me && s.me.x !== undefined) list.push(["me", s.me]);
  if (s.me && s.me.guard) list.push(["meGuard", s.me.guard]);
  (s.guards || []).forEach((g) => list.push(["g" + g.id, g]));
  (s.reds || []).forEach((red) => list.push(["r" + red.n, red]));
  return list;
}

function trackSnapshotPositions(s) {
  positionsFrom = positionsTo;
  positionsTo = new Map(snapshotEntities(s).map(([key, e]) => [key, { x: e.x, y: e.y }]));
  positionsAt = performance.now();
}

function smoothSnapshot() {
  // Bullets fly in straight lines, so advance them from the snapshot using their velocity.
  const flight = Math.min(0.06, (performance.now() - positionsAt) / 1000);
  for (const b of snap.bullets || []) {
    if (b.vx === undefined) continue;
    if (b.bx === undefined) { b.bx = b.x; b.by = b.y; }
    b.x = b.bx + b.vx * flight;
    b.y = b.by + b.vy * flight;
  }
  const t = Math.min(1, (performance.now() - positionsAt) / SNAPSHOT_MS);
  if (t >= 1) return;
  for (const [key, e] of snapshotEntities(snap)) {
    const from = positionsFrom.get(key);
    const to = positionsTo.get(key);
    if (!from || !to || Math.hypot(to.x - from.x, to.y - from.y) > SMOOTH_MAX_JUMP) continue;
    e.x = from.x + (to.x - from.x) * t;
    e.y = from.y + (to.y - from.y) * t;
  }
}

// ---------- input ----------
// Keyboard and mouse events update local controls; the interval below sends them to the server.
function nearbyGuardCorpse() {
  return nearest((snap.corpses || []).filter((item) => item.k === "guard" && !item.inv), snap.me.x, snap.me.y, 60);
}

function beginContextAction(disposeTagged = false, hackFallback = false) {
  if (!snap || minigame) return;
  spaceCorpseAction = null;
  if (myTeam === "red" && snap.me.alive) {
    disposalLine = DISPOSAL_MESSAGES[Math.floor(Math.random() * DISPOSAL_MESSAGES.length)];
    const corpse = nearbyGuardCorpse();
    spaceCorpseAction = corpse ? (corpse.tag && !disposeTagged ? "steal" : "dispose") : null;
    if (spaceCorpseAction === "steal") act("steal");
  }
  const canControlCharacter = myTeam === "red" ? snap.me.alive : myTeam === "blue" && snap.me.possessed;
  if (canControlCharacter && !isRadar() && !spaceCorpseAction) {
    if (!hackFallback) {
      const target = myTeam === "blue" ? blueShooterCounterTarget(toWorld(mouse.x, mouse.y)) : null;
      if (target) act(target.kind, { id: target.id });
      else act("reload");
    } else {
      const point = toWorld(mouse.x, mouse.y);
      if (myTeam === "red") {
        hackClick(point, true, true);
      } else {
        const target = blueShooterCounterTarget(point);
        if (target) act(target.kind, { id: target.id });
        else toast("No hacked device or extracting server at the cursor.");
      }
    }
  }
}

function toggleRadar() {
  if (!snap || minigame) return;
  cancelTouchContext();
  resetTouchAim();
  touch.canvasStart = null;
  mouse.down = false;
  if (myTeam === "red" || myTeam === "spectator") {
    if (myTeam === "red" && !snap.me.alive) return;
    redRadar = !redRadar;
    radarView = null;
    panDrag = null;
  } else if (myTeam === "blue") {
    bluePlacement = null;
    act("view");
  }
}

addEventListener("keydown", (e) => {
  if (e.target && ($("musicControls").contains(e.target) || $("tutorial").contains(e.target))) return;
  if (minigame) {
    if (e.code === "Escape") {
      finishMinigame(false, "You gave up the challenge.");
    } else if (minigame.movable &&
        ["KeyW", "KeyA", "KeyS", "KeyD", "ArrowUp", "ArrowLeft", "ArrowDown", "ArrowRight"].includes(e.code)) {
      keys[e.code] = true;
    } else if (minigame.movable && e.key === "Shift") {
      keys.Shift = true;
    }
    e.preventDefault();
    return;
  }
  if (snap && ["Tab", "Space", "ArrowUp", "ArrowLeft", "ArrowDown", "ArrowRight"].includes(e.code)) {
    e.preventDefault();
  }
  if (e.repeat) {
    keys[e.code] = true;
    return;
  }
  if (e.code === "Space" && !keys.Space) beginContextAction();
  keys[e.code] = true;
  if (!snap) {
    return;
  }
  const canControlCharacter = myTeam === "red" ? snap.me.alive : snap.me.possessed;
  const weaponKeys = { Digit1: "pistol", Digit2: "smg", Digit3: "grenade", Digit4: "pad", Digit5: "knife" };
  if (canControlCharacter && !isRadar() && e.code === "Space" && !spaceCorpseAction) {
    return;
  }
  if (canControlCharacter && !isRadar() && weaponKeys[e.code]) {
    equipmentWheelSelection = weaponKeys[e.code];
    equipmentWheelUntil = performance.now() + 450;
    act("weapon_select", { weapon: equipmentWheelSelection });
    return;
  }
  if (myTeam === "red" || myTeam === "spectator") {
    if (myTeam === "red" && !snap.me.alive) return;
    if (e.code === "Tab") {
      toggleRadar();
    } else if (e.code === "Escape") {
      redRadar = false;
      radarView = null;
      panDrag = null;
    }
  } else if (myTeam === "blue") {
    if (e.code === "Tab") toggleRadar();
  }
});
addEventListener("keyup", (e) => {
  keys[e.code] = false;
  if (e.key === "Shift") keys.Shift = false;
  if (e.code === "Space") spaceCorpseAction = null;
});
function releaseControls() {
  for (const k in keys) {
    keys[k] = false;
  }
  mouse.down = false;
  panDrag = null;
  spaceCorpseAction = null;
  resetTouchControls();
  if (minigame) finishMinigame(false, "The game window lost focus.");
}
addEventListener("blur", releaseControls);
document.addEventListener("visibilitychange", () => {
  if (document.hidden) releaseControls();
});
function moveCanvasPointer(e) {
  if (e.pointerType !== "touch" || touch.aimJoystick === null) touch.aimActive = false;
  mouse.x = e.clientX;
  mouse.y = e.clientY;
  if (panDrag && radarView) {
    if (Math.hypot(e.clientX - panDrag.startX, e.clientY - panDrag.startY) >= 5) {
      panDrag.moved = true;
    }
    if (panDrag.moved) {
      radarView.follow = false;
      radarView.ox = panDrag.ox + (e.clientX - panDrag.x);
      radarView.oy = panDrag.oy + (e.clientY - panDrag.y);
    }
  }
}
cv.addEventListener("mousemove", moveCanvasPointer);
// A short press on the radar is a click; dragging pans instead of triggering an action.
function endCanvasPointer(e, cancelled = false) {
  if (e.button === 0 || cancelled) {
    mouse.down = false;
    const gesture = panDrag;
    panDrag = null;
    if (!cancelled && gesture && !gesture.moved && !gesture.zoomed && e.target === cv && isRadar()) {
      if (myTeam === "red") {
        if (!snap.me.alive) respawnClick(gesture.world);
        else hackClick(gesture.world);
      } else if (myTeam === "blue") {
        radarClick(gesture.world);
      } else if (myTeam === "spectator") {
        send({ t: "spectator_teleport", x: gesture.world.x, y: gesture.world.y });
        redRadar = false;
        radarView = null;
      }
    }
  }
}
addEventListener("mouseup", endCanvasPointer);
cv.addEventListener("contextmenu", (e) => e.preventDefault());
function beginCanvasPointer(e) {
  touch.aimActive = false;
  mouse.x = e.clientX;
  mouse.y = e.clientY;
  if (!snap) {
    return;
  }
  if (minigame && minigame.purpose !== "extraction") return;
  if (e.button === 2) {
    const point = toWorld(e.clientX, e.clientY);
    if (myTeam === "red") {
      if (snap.me.alive) hackClick(point);
    } else if (myTeam === "blue") {
      if (isRadar() && radarView) radarClick(point, true);
      else if (!isRadar() && snap.me.guard) {
        const target = blueShooterCounterTarget(point);
        if (target) act(target.kind, { id: target.id });
      }
    }
    return;
  }
  if (e.button !== 0) return;
  if (isRadar() && radarView) {
    panDrag = {
      x: e.clientX,
      y: e.clientY,
      startX: e.clientX,
      startY: e.clientY,
      ox: radarView.ox,
      oy: radarView.oy,
      world: {
        x: (e.clientX - radarView.ox) / radarView.s,
        y: (e.clientY - radarView.oy) / radarView.s,
      },
      moved: false,
      zoomed: false,
    };
    return;
  }
  const w = toWorld(mouse.x, mouse.y);
  if (myTeam === "red" && isRadar()) {
    return hackClick(w);
  }
  if (myTeam === "blue" && isRadar()) {
    return radarClick(w);
  }
  const controlled = myTeam === "red" ? snap.me : myTeam === "blue" ? snap.me.guard : null;
  if (controlled && controlled.cur === "pad") {
    act("use_equipped");
    mouse.down = false;
    return;
  }
  if (myTeam !== "spectator") {
    mouse.down = true;
    sendInput(true);
  }
}
cv.addEventListener("mousedown", beginCanvasPointer);

function resetTouchControls() {
  cancelTouchContext();
  resetTouchAim();
  touch.moveX = 0;
  touch.moveY = 0;
  touch.joystick = null;
  touch.canvas = null;
  touch.canvasPoint = null;
  touch.canvasStart = null;
  touch.pinch = null;
  touch.run = false;
  mouse.down = false;
  panDrag = null;
  spaceCorpseAction = null;
  $("touchStick").style.transform = "";
}

function moveTouchJoystick(e) {
  const rect = $("touchJoystick").getBoundingClientRect();
  const radius = Math.min(rect.width, rect.height) * 0.4;
  let x = e.clientX - rect.left - rect.width / 2;
  let y = e.clientY - rect.top - rect.height / 2;
  const distance = Math.hypot(x, y);
  const magnitude = distance < radius * 0.12 ? 0 : Math.min(distance / (radius * 0.9), 1);
  touch.moveX = distance > 0 ? x / distance * magnitude : 0;
  touch.moveY = distance > 0 ? y / distance * magnitude : 0;
  touch.run = distance >= radius;
  const scale = distance > radius ? radius / distance : 1;
  x *= scale;
  y *= scale;
  $("touchStick").style.transform = `translate(calc(-50% + ${x}px), calc(-50% + ${y}px))`;
}

$("touchJoystick").addEventListener("pointerdown", (e) => {
  if (touch.joystick !== null) return;
  e.preventDefault();
  touch.joystick = e.pointerId;
  e.currentTarget.setPointerCapture(e.pointerId);
  moveTouchJoystick(e);
});
$("touchJoystick").addEventListener("pointermove", (e) => {
  if (e.pointerId === touch.joystick) moveTouchJoystick(e);
});
function releaseTouchJoystick(e) {
  if (e.pointerId !== touch.joystick) return;
  touch.joystick = null;
  touch.moveX = 0;
  touch.moveY = 0;
  touch.run = false;
  $("touchStick").style.transform = "";
}
$("touchJoystick").addEventListener("pointerup", releaseTouchJoystick);
$("touchJoystick").addEventListener("pointercancel", releaseTouchJoystick);
$("touchJoystick").addEventListener("lostpointercapture", releaseTouchJoystick);

function resetTouchAim() {
  touch.aimJoystick = null;
  touch.aimActive = false;
  $("touchAimStick").style.transform = "";
}

function resetTouchShoot() {
  clearTimeout(touch.shootTimer);
  const wasFiring = touch.shootFire;
  touch.shootPointer = null;
  touch.shootHeld = false;
  touch.shootFire = false;
  $("touchShoot").style.transform = "";
  $("touchShoot").classList.remove("firing");
  if (wasFiring) sendInput();
}

function shootEntity() {
  return snap && (myTeam === "red" ? snap.me : snap.me.guard);
}

$("touchShoot").addEventListener("pointerdown", (e) => {
  if (touch.shootPointer !== null || !snap || minigame || isRadar() ||
      !(myTeam === "red" ? snap.me.alive : myTeam === "blue" && snap.me.possessed && snap.me.guard)) return;
  e.preventDefault();
  touch.shootPointer = e.pointerId;
  touch.shootOrigin = { x: e.clientX, y: e.clientY };
  touch.shootHeld = false;
  e.currentTarget.setPointerCapture(e.pointerId);
  clearTimeout(touch.shootTimer);
  touch.shootTimer = setTimeout(() => {
    if (touch.shootPointer === null) return;
    touch.shootHeld = true;
    const entity = shootEntity();
    if (entity && entity.cur === "pad") { act("use_equipped"); return; }
    touch.shootFire = true;
    $("touchShoot").classList.add("firing");
    sendInput(true);
  }, 160);
});
// While held, dragging from the press point acts as an aim joystick.
$("touchShoot").addEventListener("pointermove", (e) => {
  if (e.pointerId !== touch.shootPointer || !touch.shootHeld || !touch.shootOrigin) return;
  e.preventDefault();
  const radius = 40;
  const x = e.clientX - touch.shootOrigin.x;
  const y = e.clientY - touch.shootOrigin.y;
  const distance = Math.hypot(x, y);
  if (distance >= radius * 0.12) {
    const aimScale = Math.min(distance / (radius * 0.75), 1) / distance;
    touch.aimX = x * aimScale;
    touch.aimY = y * aimScale;
    touch.aimActive = true;
  }
  const nudge = distance > 12 ? 12 / distance : 1;
  $("touchShoot").style.transform = `translate(${x * nudge}px, ${y * nudge}px)`;
});
function releaseTouchShoot(e) {
  if (e.pointerId !== touch.shootPointer) return;
  const wasTap = !touch.shootHeld;
  clearTimeout(touch.shootTimer);
  touch.shootPointer = null;
  touch.shootHeld = false;
  const wasFiring = touch.shootFire;
  touch.shootFire = false;
  $("touchShoot").style.transform = "";
  $("touchShoot").classList.remove("firing");
  if (wasTap && snap && !minigame && !isRadar()) {
    const entity = shootEntity();
    if (entity && entity.cur === "pad") act("use_equipped");
    else {
      touch.shootFire = true;
      sendInput(true);
      setTimeout(() => { touch.shootFire = false; sendInput(); }, 90);
    }
  } else if (wasFiring) sendInput();
}
$("touchShoot").addEventListener("pointerup", releaseTouchShoot);
$("touchShoot").addEventListener("pointercancel", releaseTouchShoot);
$("touchShoot").addEventListener("lostpointercapture", releaseTouchShoot);

function moveTouchAim(e) {
  const rect = $("touchAimJoystick").getBoundingClientRect();
  const radius = Math.min(rect.width, rect.height) * 0.4;
  let x = e.clientX - rect.left - rect.width / 2;
  let y = e.clientY - rect.top - rect.height / 2;
  const distance = Math.hypot(x, y);
  const scale = distance > radius ? radius / distance : 1;
  x *= scale;
  y *= scale;
  if (distance >= radius * 0.12) {
    const aimScale = Math.min(distance / (radius * 0.75), 1) / distance;
    touch.aimX = (e.clientX - rect.left - rect.width / 2) * aimScale;
    touch.aimY = (e.clientY - rect.top - rect.height / 2) * aimScale;
    touch.aimActive = true;
  }
  $("touchAimStick").style.transform = `translate(calc(-50% + ${x}px), calc(-50% + ${y}px))`;
}

$("touchAimJoystick").addEventListener("pointerdown", (e) => {
  if (touch.aimJoystick !== null || !snap || minigame || isRadar() ||
      !(myTeam === "red" ? snap.me.alive : myTeam === "blue" && snap.me.possessed && snap.me.guard)) return;
  e.preventDefault();
  touch.aimJoystick = e.pointerId;
  e.currentTarget.setPointerCapture(e.pointerId);
  moveTouchAim(e);
});
$("touchAimJoystick").addEventListener("pointermove", (e) => {
  if (e.pointerId === touch.aimJoystick) {
    e.preventDefault();
    if (snap && !minigame && !isRadar()) moveTouchAim(e);
    else resetTouchAim();
  }
});
function releaseTouchAim(e) {
  if (e.pointerId !== touch.aimJoystick) return;
  touch.aimJoystick = null;
  $("touchAimStick").style.transform = "";
}
$("touchAimJoystick").addEventListener("pointerup", releaseTouchAim);
$("touchAimJoystick").addEventListener("pointercancel", releaseTouchAim);
$("touchAimJoystick").addEventListener("lostpointercapture", releaseTouchAim);
cv.addEventListener("pointerdown", (e) => {
  if (e.pointerType !== "touch" || !snap) return;
  e.preventDefault();
  if (!isTouchMode()) {
    $("game").classList.add("touch-mode");
    document.body.classList.add("touch-mode");
    renderTeamControls();
    if (!$("tutorial").classList.contains("hidden")) renderTutorial();
  }
  if (minigame) return;
  if (touch.canvas !== null) {
    if (!touch.pinch && isRadar() && radarView && panDrag) {
      const x = e.clientX;
      const y = e.clientY;
      touch.pinch = {
        pointerId: e.pointerId, x, y,
        distance: Math.hypot(x - touch.canvasPoint.x, y - touch.canvasPoint.y),
        centerX: (x + touch.canvasPoint.x) / 2,
        centerY: (y + touch.canvasPoint.y) / 2,
      };
      panDrag.zoomed = true;
      cv.setPointerCapture(e.pointerId);
    }
    return;
  }
  touch.canvas = e.pointerId;
  touch.canvasPoint = { x: e.clientX, y: e.clientY };
  cv.setPointerCapture(e.pointerId);
  if (isRadar()) {
    beginCanvasPointer(e);
  } else {
    touch.canvasStart = { x: e.clientX, y: e.clientY, moved: false };
    moveCanvasPointer(e);
  }
});
cv.addEventListener("pointermove", (e) => {
  if (e.pointerType !== "touch" ||
      (e.pointerId !== touch.canvas && e.pointerId !== touch.pinch?.pointerId)) return;
  e.preventDefault();
  const pinch = touch.pinch;
  if (e.pointerId === touch.canvas) {
    touch.canvasPoint = { x: e.clientX, y: e.clientY };
    if (touch.canvasStart && Math.hypot(e.clientX - touch.canvasStart.x, e.clientY - touch.canvasStart.y) >= 10) {
      touch.canvasStart.moved = true;
    }
  } else {
    pinch.x = e.clientX;
    pinch.y = e.clientY;
  }
  if (!pinch) {
    moveCanvasPointer(e);
    return;
  }
  if (minigame || !isRadar() || !radarView) return;
  const centerX = (touch.canvasPoint.x + pinch.x) / 2;
  const centerY = (touch.canvasPoint.y + pinch.y) / 2;
  const distance = Math.hypot(touch.canvasPoint.x - pinch.x, touch.canvasPoint.y - pinch.y);
  if (pinch.distance > 0 && distance > 0) {
    const v = radarView;
    const wx = (pinch.centerX - v.ox) / v.s;
    const wy = (pinch.centerY - v.oy) / v.s;
    v.s = Math.max(v.s0, Math.min(v.s0 * 8, v.s * distance / pinch.distance));
    v.ox = centerX - wx * v.s;
    v.oy = centerY - wy * v.s;
    v.follow = false;
  }
  pinch.distance = distance;
  pinch.centerX = centerX;
  pinch.centerY = centerY;
});
function releaseTouchCanvas(e) {
  if (e.pointerId !== touch.canvas && e.pointerId !== touch.pinch?.pointerId) return;
  e.preventDefault();
  if (touch.pinch) {
    if (e.pointerId === touch.canvas) {
      touch.canvas = touch.pinch.pointerId;
      touch.canvasPoint = { x: touch.pinch.x, y: touch.pinch.y };
    }
    touch.pinch = null;
    if (panDrag && radarView) {
      panDrag.x = touch.canvasPoint.x;
      panDrag.y = touch.canvasPoint.y;
      panDrag.startX = touch.canvasPoint.x;
      panDrag.startY = touch.canvasPoint.y;
      panDrag.ox = radarView.ox;
      panDrag.oy = radarView.oy;
      panDrag.moved = false;
      panDrag.zoomed = true;
    }
    return;
  }
  const start = touch.canvasStart;
  touch.canvas = null;
  touch.canvasPoint = null;
  touch.canvasStart = null;
  if (start && e.type === "pointerup" && !start.moved && !minigame && snap && !isRadar() &&
      Math.hypot(e.clientX - start.x, e.clientY - start.y) < 10) {
    const point = toWorld(e.clientX, e.clientY);
    if (myTeam === "red" && snap.me.alive) {
      hackClick(point, true);
    } else if (myTeam === "blue" && snap.me.guard) {
      const target = blueShooterCounterTarget(point);
      if (target) act(target.kind, { id: target.id });
    }
  }
  endCanvasPointer(e, e.type !== "pointerup");
}
cv.addEventListener("pointerup", releaseTouchCanvas);
cv.addEventListener("pointercancel", releaseTouchCanvas);
cv.addEventListener("lostpointercapture", releaseTouchCanvas);

function bindTouchAction(id, action) {
  const button = $(id);
  let suppressClickUntil = 0;
  button.addEventListener("pointerdown", (e) => {
    if (e.pointerType !== "touch" || button.disabled) return;
    e.preventDefault();
    suppressClickUntil = performance.now() + 800;
    action();
  });
  button.addEventListener("click", (e) => {
    if (e.detail !== 0 && performance.now() < suppressClickUntil) return;
    action();
  });
}
bindTouchAction("touchRadar", toggleRadar);
bindTouchAction("touchPad", () => {
  if (!snap || minigame || isRadar()) return;
  act("use_pad");
});
function cycleTouchItem() {
  if (!snap || minigame || isRadar()) return;
  const entity = myTeam === "red" ? snap.me : myTeam === "blue" ? snap.me.guard : null;
  const items = heldEquipment(entity);
  if (!items.length) return;
  const current = items.indexOf(entity.cur);
  equipmentWheelSelection = items[(current + 1) % items.length];
  equipmentWheelUntil = performance.now() + 700;
  act("weapon_select", { weapon: equipmentWheelSelection });
}
// Tapping the weapon card cycles equipment; holding it reloads.
(function bindWeaponCard() {
  const button = $("touchItem");
  let hold = null;
  let suppressClickUntil = 0;
  button.addEventListener("pointerdown", (e) => {
    if (e.pointerType !== "touch" || button.disabled || hold) return;
    e.preventDefault();
    suppressClickUntil = performance.now() + 800;
    hold = { pointerId: e.pointerId, timer: null };
    const current = hold;
    current.timer = setTimeout(() => {
      if (hold !== current) return;
      current.timer = null;
      if (snap && !minigame && !isRadar() &&
          (myTeam === "red" ? snap.me.alive : myTeam === "blue" && snap.me.possessed)) act("reload");
    }, 450);
  });
  const release = (e) => {
    if (!hold || e.pointerId !== hold.pointerId) return;
    const tap = hold.timer !== null && e.type === "pointerup";
    clearTimeout(hold.timer);
    hold = null;
    if (tap) cycleTouchItem();
  };
  button.addEventListener("pointerup", release);
  button.addEventListener("pointercancel", release);
  button.addEventListener("click", (e) => {
    if (e.detail !== 0 && performance.now() < suppressClickUntil) return;
    cycleTouchItem();
  });
})();
function cancelTouchContext() {
  if (!touch.context) return;
  clearTimeout(touch.context.timer);
  touch.context = null;
  spaceCorpseAction = null;
}

$("touchContext").addEventListener("pointerdown", (e) => {
  if (touch.context || !snap || minigame || e.button !== 0) return;
  e.preventDefault();
  e.currentTarget.setPointerCapture(e.pointerId);
  touch.context = { pointerId: e.pointerId, timer: null, pendingSteal: false };
  const corpse = myTeam === "red" && snap.me.alive && !isRadar() ? nearbyGuardCorpse() : null;
  if (corpse && corpse.tag) {
    const context = touch.context;
    context.pendingSteal = true;
    context.timer = setTimeout(() => {
      if (touch.context !== context) return;
      context.pendingSteal = false;
      if (snap && !minigame && myTeam === "red" && snap.me.alive && !isRadar() && nearbyGuardCorpse()) {
        beginContextAction(true);
      }
    }, 350);
  } else {
    beginContextAction(false, true);
  }
});
function releaseTouchContext(e) {
  if (!touch.context || e.pointerId !== touch.context.pointerId) return;
  const steal = e.type === "pointerup" && touch.context.pendingSteal;
  cancelTouchContext();
  if (steal && snap && !minigame && myTeam === "red" && snap.me.alive && !isRadar()) act("steal");
}
$("touchContext").addEventListener("pointerup", releaseTouchContext);
$("touchContext").addEventListener("pointercancel", releaseTouchContext);
$("touchContext").addEventListener("lostpointercapture", releaseTouchContext);

// Follow mode zooms around the player; manual mode zooms around the pointer.
function zoomRadar(direction, clientX, clientY) {
  if (!radarView) return;
  const v = radarView;
  const s = Math.max(v.s0, Math.min(v.s0 * 8, v.s * (direction < 0 ? 1.15 : 1 / 1.15)));
  const focus = (myTeam === "red" && snap.me.alive) || myTeam === "spectator" ? snap.me
    : myTeam === "blue" && snap.me.possessed ? snap.me.guard : null;
  const followPlayer = v.follow && focus;
  const wx = followPlayer ? focus.x : (clientX - v.ox) / v.s;
  const wy = followPlayer ? focus.y : (clientY - v.oy) / v.s;
  const anchorX = followPlayer ? cv.width / 2 : clientX;
  const anchorY = followPlayer ? cv.height / 2 : clientY;
  v.s = s;
  v.ox = anchorX - wx * s;
  v.oy = anchorY - wy * s;
  if (followPlayer) {
    v.followX = focus.x;
    v.followY = focus.y;
  }
  if (panDrag) {
    panDrag.zoomed = true;
    panDrag.x = clientX;
    panDrag.y = clientY;
    panDrag.ox = v.ox;
    panDrag.oy = v.oy;
  }
}
cv.addEventListener(
  "wheel",
  (e) => {
    if (!isRadar()) {
      const canControlCharacter = myTeam === "red" ? snap.me.alive : myTeam === "blue" && snap.me.possessed;
      if (canControlCharacter) {
        e.preventDefault();
        const entity = myTeam === "red" ? snap.me : snap.me.guard;
        const items = heldEquipment(entity);
        if (items.length) {
          const current = items.indexOf(equipmentWheelSelection || entity.cur);
          const direction = e.deltaY < 0 ? -1 : 1;
          equipmentWheelSelection = items[(Math.max(0, current) + direction + items.length) % items.length];
          equipmentWheelUntil = performance.now() + 700;
          act("weapon_select", { weapon: equipmentWheelSelection });
        }
      }
      return;
    }
    if (!radarView) return;
    e.preventDefault();
    zoomRadar(e.deltaY, e.clientX, e.clientY);
  },
  { passive: false },
);
const toWorld = (sx, sy) => ({ x: (sx - cam.ox) / cam.s, y: (sy - cam.oy) / cam.s });
// Blue uses radar unless possessing a guard in shooter view. Red and spectators toggle it.
const isRadar = () =>
  !!snap &&
  ((myTeam === "blue" && !(snap.me.possessed && snap.me.view === "shooter")) ||
    (myTeam === "red" && (redRadar || !snap.me.alive)) ||
    (myTeam === "spectator" && redRadar));

// Send input about 30 times per second. During in-world challenges, movement stays available
// while firing and other actions are disabled; other minigames stop movement too.
function sendInput(fireNow = false) {
  if (!snap || !map) {
    return;
  }
  const mx = Math.max(-1, Math.min(1, touch.moveX + ((keys.KeyD || keys.ArrowRight) ? 1 : 0) - ((keys.KeyA || keys.ArrowLeft) ? 1 : 0)));
  const my = Math.max(-1, Math.min(1, touch.moveY + ((keys.KeyS || keys.ArrowDown) ? 1 : 0) - ((keys.KeyW || keys.ArrowUp) ? 1 : 0)));
  const run = touch.run || !!(keys.ShiftLeft || keys.ShiftRight || keys.Shift);
  if (minigame) {
    const moving = minigame.movable;
    const self = myTeam === "red" || myTeam === "spectator" ? snap.me : snap.me.guard;
    send({
      t: "input",
      mx: moving ? mx : 0,
      my: moving ? my : 0,
      ax: self ? self.x + Math.cos(lastAim) * 100 : 0,
      ay: self ? self.y + Math.sin(lastAim) * 100 : 0,
      fire: false, use: false, dispose: false,
      run: moving && run,
    });
    return;
  }
  const w = toWorld(mouse.x, mouse.y);
  const canShoot =
    ((myTeam === "red" && snap.me.alive) || myTeam === "blue") && !isRadar();
  let ax = w.x,
    ay = w.y;
  const self = myTeam === "red" ? snap.me : snap.me.guard;
  if (touch.aimActive && canShoot && self) {
    ax = self.x + touch.aimX * TOUCH_AIM_RANGE;
    ay = self.y + touch.aimY * TOUCH_AIM_RANGE;
  } else if (isRadar() && self) {
    ax = self.x + Math.cos(lastAim) * 100;
    ay = self.y + Math.sin(lastAim) * 100;
  } // don't turn the character while on the radar
  const input = {
    t: "input",
    mx,
    my,
    ax,
    ay,
    fire: canShoot && (mouse.down || (touch.shootFire && !!self && self.cur !== "pad")),
    use: false,
    dispose: myTeam === "red" && spaceCorpseAction === "dispose",
    run,
  };
  if (fireNow && input.fire) input.fireNow = true;
  send(input);
}
setInterval(sendInput, 33);

// Pick the closest eligible Red interaction near the clicked world position.
function hackClick(w, notifyNoCharges = false, notifyMiss = false) {
  const radar = isRadar();
  let best = null,
    bd = radar ? Math.max(80, 26 / cam.s) : Infinity;
  const consider = (kind, id, x, y) => {
    const d = Math.hypot(w.x - x, w.y - y);
    if (d < bd) {
      bd = d;
      best = { kind, id };
    }
  };
  const interactionPadding = radar ? 0 : 28;
  const inside = (object) =>
    w.x >= object.x - interactionPadding && w.x <= object.x + object.w + interactionPadding &&
    w.y >= object.y - interactionPadding && w.y <= object.y + object.h + interactionPadding;
  map.doors.forEach((d, i) => {
    const state = snap.doors[i];
    if ((!state || !state.h) && (radar || inside(d))) {
      consider("hack", d.id, d.x + d.w / 2, d.y + d.h / 2);
    }
  });
  map.cameras.forEach((c, i) => {
    const state = snap.cams[i];
    if ((!state || !state.h) && (radar || Math.hypot(w.x - c.x, w.y - c.y) <= 38)) {
      consider("hack", c.id, c.x, c.y);
    }
  });
  map.lasers.forEach((l, i) => {
    const state = snap.lasers[i];
    if ((!state || !state.h) && (radar || inside(l))) {
      consider("hack", l.id, l.x + l.w / 2, l.y + l.h / 2);
    }
  });
  map.servers.forEach((server) => {
    if (radar || (Math.abs(w.x - server.x) <= 48 && Math.abs(w.y - server.y) <= 48)) {
      consider("server_start", server.id, server.x, server.y);
    }
  });
  if (best) {
    if (!radar && snap.me.charges && snap.me.charges.a <= 0) {
      if (notifyNoCharges) toast("No hack charges available.");
      return false;
    }
    act(best.kind, { id: best.id });
    return true;
  }
  if (notifyMiss) toast("No hackable device or server at the cursor.");
  return false;
}

// Blue can counter nearby hacked devices or extraction from a possessed guard's view.
function blueShooterCounterTarget(w) {
  let best = null;
  let distance = Infinity;
  const consider = (kind, id, x, y, radius = 55) => {
    const candidate = Math.hypot(w.x - x, w.y - y);
    if (candidate <= radius && candidate < distance) {
      best = { kind, id };
      distance = candidate;
    }
  };
  snap.servers.forEach((server, i) => {
    if (server.ex) consider("counter", server.id, map.servers[i].x, map.servers[i].y, 70);
  });
  map.doors.forEach((door, i) => {
    if (snap.doors[i].h) consider("door", door.id, door.x + door.w / 2, door.y + door.h / 2,
      Math.max(door.w, door.h) / 2 + 30);
  });
  map.lasers.forEach((laser, i) => {
    if (snap.lasers[i].h) consider("laser", laser.id, laser.x + laser.w / 2, laser.y + laser.h / 2, 90);
  });
  map.cameras.forEach((camera, i) => {
    if (snap.cams[i].h) consider("camera", camera.id, camera.x, camera.y, 55);
  });
  return best;
}

// Blue radar clicks choose a nearby target, or send an alert when clicking empty space.
function radarClick(w, counterOnly = false) {
  if (myTeam === "blue" && bluePlacement === "emp") {
    act("emp", { x: w.x, y: w.y });
    bluePlacement = null;
    return true;
  }
  let best = null,
    bd = Math.max(140, 26 / cam.s);
  const consider = (kind, id, x, y, max) => {
    const d = Math.hypot(w.x - x, w.y - y);
    if (d < Math.min(bd, max || 80)) {
      bd = d;
      best = { kind, id };
    }
  };
  snap.markers.forEach((m) => consider("possess", m.id, m.x, m.y, 140));
  snap.servers.forEach((s, i) =>
    consider("counter", s.id, map.servers[i].x, map.servers[i].y, 70),
  );
  map.doors.forEach((d) =>
    consider("door", d.id, d.x + d.w / 2, d.y + d.h / 2, Math.max(d.w, d.h) / 2 + 20),
  );
  map.lasers.forEach((l) => consider("laser", l.id, l.x + l.w / 2, l.y + l.h / 2, 100));
  map.cameras.forEach((camera, i) => {
    if (snap.cams[i] && snap.cams[i].h) {
      consider("camera", camera.id, camera.x, camera.y);
    }
  });
  if (best) {
    if (!counterOnly || best.kind === "counter" || best.kind === "door" || best.kind === "laser" || best.kind === "camera") {
      act(best.kind, { id: best.id });
      return true;
    }
  }
  if (!counterOnly) {
    act("alert", { x: w.x, y: w.y });
    return true;
  }
  return false;
}

// ---------- minigames ----------
function respawnClick(point) {
  let selected = -1;
  let distance = 20 / radarView.s;
  map.redSpawns.forEach((spawn, index) => {
    const d = Math.hypot(point.x - spawn.x, point.y - spawn.y);
    if (d <= distance) {
      selected = index;
      distance = d;
    }
  });
  if (selected < 0) return;
  startRespawn(selected);
}

// Request IDs prevent a late respawn response from starting an outdated challenge.
function startRespawn(spawn) {
  if (respawnStarting || minigame) return;
  if (!ws || ws.readyState !== 1) {
    toast("Not connected. Reconnect before starting a reboot.");
    return;
  }
  respawnStarting = true;
  respawnSpawn = spawn;
  const request = ++respawnRequest;
  act("respawn_start", { request });
  setTimeout(() => {
    if (respawnStarting && !minigame && request === respawnRequest) {
      respawnStarting = false;
      respawnSpawn = null;
      toast("Respawn request timed out. Try again.");
    }
  }, 3000);
}

// The server chooses a challenge and tracks its session; the browser runs its visuals.
function startMinigame(message) {
  if (message.purpose === "respawn" &&
      (!respawnStarting || respawnSpawn === null || message.request !== respawnRequest)) {
    act("respawn_result", { id: message.id, ok: false });
    return;
  }
  if (!["flappy", "maze", "meteors", "pacman", "routing", "orbit", "scanner"].includes(message.game)) {
    toast("Unknown minigame received.");
    if (message.purpose === "respawn") act("respawn_result", { id: message.id, ok: false });
    respawnStarting = false;
    respawnSpawn = null;
    return;
  }
  const movable = message.purpose === "extraction" ||
    (message.purpose === "counterhack" && myTeam === "blue" &&
      snap && snap.me.possessed && snap.me.guard && !isRadar());
  closeMinigame();
  if (!movable) {
    for (const key in keys) keys[key] = false;
  }
  mouse.down = false;
  cancelTouchContext();
  resetTouchAim();
  touch.canvas = null;
  touch.canvasPoint = null;
  touch.canvasStart = null;
  touch.pinch = null;
  panDrag = null;
  const instructions = {
    flappy: "Fly through the blue gates.",
    maze: "Click anywhere to start, then complete 2 mazes while avoiding the advancing lava trail.",
    meteors: "Avoid the falling meteors.",
    pacman: "Collect all yellow dots. Blue ghosts are harmless for 2 seconds; then the red ghost follows your cursor.",
    routing: "Complete 2 screens by sweeping through the numbered nodes in order.",
    orbit: "Keep the cursor inside the moving blue orbit ring.",
    scanner: "Stay inside the moving green scanner zone.",
  };
  const touchInstructions = {
    flappy: "Fly through the blue gates.",
    maze: "Follow both paths; avoid the red trail. Keep your finger down.",
    meteors: "Avoid the falling meteors.",
    pacman: "Collect the dots; blue ghosts are harmless for 2 seconds.",
    routing: "Trace the numbered nodes in order twice.",
    orbit: "Stay inside the moving blue ring.",
    scanner: "Stay inside the moving green zone.",
  };
  $("minigameTitle").textContent = message.purpose === "respawn" ? "RESPAWN"
    : message.purpose === "extraction" ? "EXTRACT " + message.server : "COUNTERHACK";
  $("minigameTitle").textContent += " - " + {
    flappy: "FLAPPY", maze: "MAZE", meteors: "METEORS", pacman: "GHOST RUN",
    routing: "ROUTING", orbit: "ORBIT LOCK", scanner: "SCANNER",
  }[message.game];
  if ($("game").classList.contains("touch-mode")) {
    $("minigameInstructions").textContent = touchInstructions[message.game] +
      (movable ? " Move with joystick." : "");
  } else {
    $("minigameInstructions").textContent = instructions[message.game] +
      (movable ? " Move with WASD while playing." : "");
  }
  minigame = { purpose: message.purpose, id: message.id, server: message.server, spawn: respawnSpawn, started: performance.now(), seconds: message.seconds, movable };
  const spawn = minigame.spawn;
  minigame.game = new MouseMinigame(
    $("minigameCanvas"), message.game, message.seconds, finishMinigame,
    () => {
      const action = message.purpose === "extraction" ? "server_ready"
        : message.purpose === "respawn" ? "respawn_ready" : "cm_ready";
      const details = { id: message.id };
      if (message.purpose === "respawn") details.spawn = spawn;
      act(action, details);
    },
    message.entrySeconds,
    message.difficulty || 0,
    isTouchMode(),
  );
  // The extraction window is small, so give its maze a wider path.
  if (movable) minigame.game.mazeRadius = 22;
  $("minigameProgress").classList.toggle("hidden", message.purpose !== "extraction");
  $("cmTimer").classList.remove("hidden", "timer-invisible");
  $("counter").classList.toggle("extraction-overlay", !!movable);
  $("counter").classList.toggle("transparent-minigame", message.purpose !== "respawn");
  $("counter").classList.toggle("opaque-counterhack", myTeam === "blue" && message.purpose === "counterhack" && !movable);
  $("game").classList.toggle("extraction-active", !!movable);
  $("counter").classList.remove("hidden");
}

function closeMinigame() {
  if (minigame && minigame.game && !minigame.game.ended) {
    minigame.game.destroy();
  }
  minigame = null;
  $("game").classList.remove("extraction-active");
  $("counter").classList.remove("extraction-overlay", "transparent-minigame", "opaque-counterhack");
  $("counter").classList.add("hidden");
}

// Report the result with the challenge ID so the server can reject stale results.
function finishMinigame(ok, reason = "") {
  if (!minigame) return;
  const attempt = minigame;
  closeMinigame();
  if (!ok && reason) toast("Challenge failed: " + reason);
  if (attempt.purpose === "respawn") {
    respawnStarting = false;
    respawnSpawn = null;
    act("respawn_result", { id: attempt.id, ok });
  } else if (attempt.purpose === "extraction") {
    act("server_result", { id: attempt.id, ok });
  } else {
    act("cm_result", { id: attempt.id, ok });
  }
}
$("minigameCancel").onclick = () => finishMinigame(false, "You gave up the challenge.");

// ---------- drawing ----------
function resize() {
  cv.width = innerWidth;
  cv.height = innerHeight;
  syncFogSize();
}
// Touch devices draw the fog layer at half resolution; it is smooth, so the loss is invisible.
function syncFogSize() {
  const scale = isTouchMode() ? 0.5 : 1;
  const w = Math.max(1, Math.round(cv.width * scale));
  const h = Math.max(1, Math.round(cv.height * scale));
  if (fog.width !== w) fog.width = w;
  if (fog.height !== h) fog.height = h;
}
addEventListener("resize", resize);
resize();

const { circle, body, healthBar, text } = Drawing.create(ctx, () => cfg);

function drawGpsDirection(marker) {
  if (!Number.isFinite(marker.a)) return;
  const halfAngle = cfg.guardFovDegrees * Math.PI / 360;
  ctx.beginPath();
  ctx.arc(marker.x, marker.y, 75, marker.a - halfAngle, marker.a + halfAngle);
  ctx.arc(marker.x, marker.y, 55, marker.a + halfAngle, marker.a - halfAngle, true);
  ctx.closePath();
  ctx.fillStyle = "rgba(74,163,255,.22)";
  ctx.fill();
}

function drawGuardGps(marker) {
  drawGpsDirection(marker);
  circle(marker.x, marker.y, 55, "rgba(74,163,255,.22)",
    marker.taken ? "rgba(150,150,150,.7)" : "#4aa3ff", 3);
}
function drawEmpFields() {
  for (const emp of snap.emps || []) {
    circle(emp.x, emp.y, emp.radius, "rgba(90,180,255,.18)", "#5ab0ff", 4);
    text("EMP " + emp.seconds + "s", emp.x, emp.y, "#bde8ff", 18);
  }
}

function drawTeleportPads() {
  for (const pad of snap.pads || []) {
    circle(pad.x, pad.y, 6, "#4aa3ff", "#d9efff", 2);
  }
}

const mapImg = new Image();
mapImg.src = "/facility.png";
const craterImg = new Image();
craterImg.src = "/crater.png";
const lockerImg = new Image();
lockerImg.src = "/Locker.png";

const getCameraVisibility = CameraVisibility.createCache();

let wallDisplayMap = null;
let displayWalls = [];
let removedWallAreas = [];
let displayedBlasts = 0;
// Replay only new wall blasts. Reset the display cache when a new map or match arrives.
function updateDisplayWalls() {
  const blasts = snap.wallBlasts || [];
  if (wallDisplayMap !== map || blasts.length < displayedBlasts) {
    wallDisplayMap = map;
    displayWalls = map.walls;
    removedWallAreas = [];
    displayedBlasts = 0;
  }
  while (displayedBlasts < blasts.length) {
    const result = WallDestruction.carve(displayWalls, blasts[displayedBlasts]);
    displayWalls = result.walls;
    removedWallAreas.push(...result.removed);
    displayedBlasts++;
  }
}

function hackableHighlight(isHacked) {
  const favorable = myTeam === "red" ? isHacked : !isHacked;
  return favorable ? "#3cdc8c" : "#ff5c5c";
}

function hackableFill(isHacked) {
  return hackableHighlight(isHacked) === "#3cdc8c"
    ? "rgba(60,220,140,.25)" : "rgba(255,60,60,.25)";
}

// Draw static map features using either radar artwork or the shooter collision geometry.
function drawWorld(radar) {
  updateDisplayWalls();
  const W = map.WORLD.w,
    H = map.WORLD.h;
  ctx.fillStyle = "#0b0f14";
  ctx.fillRect(0, 0, W, H);
  if (radar) {
    // Radar views use the detailed artwork (with a green tactical tint)
    if (mapImg.complete && mapImg.naturalWidth) {
      ctx.drawImage(mapImg, 0, 0, W, H);
    }
    ctx.fillStyle = "#18222c";
    removedWallAreas.forEach((rect) => ctx.fillRect(rect.x, rect.y, rect.w, rect.h));
    if (craterImg.complete && craterImg.naturalWidth) {
      (snap.craters || []).forEach((blast) => {
        const width = blast.radius * 2;
        const height = width * craterImg.naturalHeight / craterImg.naturalWidth;
        ctx.drawImage(
          craterImg,
          blast.x - width / 2,
          blast.y - height / 2,
          width,
          height,
        );
      });
    }
    ctx.fillStyle = "rgba(2,22,14,.62)";
    ctx.fillRect(0, 0, W, H);
  } else {
    // Shooter views use the simplified map: floor + the exact collidable wall rectangles
    ctx.fillStyle = "#18222c";
    ctx.fillRect(0, 0, W, H);
    ctx.beginPath();
    displayWalls.forEach((r) => ctx.rect(r.x, r.y, r.w, r.h));
    ctx.fillStyle = "#56677a";
    ctx.fill();
  }
  snap.lockers.forEach((l, i) => {
    const k = map.lockers[i];
    const size = 40;
    ctx.save();
    ctx.shadowColor = l.r ? "#2fd17a" : "transparent";
    ctx.shadowBlur = l.r && !isTouchMode() ? 12 : 0;
    if (lockerImg.complete && lockerImg.naturalWidth) {
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(lockerImg, k.x - size / 2, k.y - size / 2, size, size);
    }
    ctx.restore();
    ctx.strokeStyle = l.r ? "#6ff2a8" : "#657180";
    ctx.lineWidth = radar ? Math.max(2, 1.5 / cam.s) : 2;
    ctx.strokeRect(k.x - size / 2 - 3, k.y - size / 2 - 3, size + 6, size + 6);
  });

  snap.servers.forEach((s, i) => {
    const m = map.servers[i];
    if (!s.done) {
      const pulse = 42 + ((performance.now() / 700) % 1) * 24;
      circle(m.x, m.y, pulse, null, s.ex ? "#ffd34d" : hackableHighlight(false), 3);
      ctx.fillStyle = "rgba(8,15,23,.92)";
      ctx.fillRect(m.x - 46, m.y - 61, 92, 21);
      text(s.ex ? "HACK IN PROGRESS" : "HACK TARGET", m.x, m.y - 45, "#fff", 12);
    }
    ctx.fillStyle = s.done ? "#2fd17a" : "#17283a";
    ctx.fillRect(m.x - 24, m.y - 24, 48, 48);
    ctx.strokeStyle = "#d8f3ff";
    ctx.lineWidth = 2;
    ctx.strokeRect(m.x - 24, m.y - 24, 48, 48);
    ctx.strokeStyle = s.done ? "#2a3a46" : hackableHighlight(!!s.ex);
    ctx.lineWidth = radar ? Math.max(1.5, 1 / cam.s) : 1.5;
    ctx.strokeRect(m.x - 27, m.y - 27, 54, 54);
    text("⚡", m.x, m.y + 8, s.done ? "#163b2a" : "#ffd34d", 24);
    text(s.id, m.x, m.y + 43, "#fff", 14);
    if (radar && myTeam === "blue" && s.ex && !s.cu) {
      circle(m.x, m.y, 62, null, "#ff4d6d", 3);
      text("COUNTERHACK", m.x, m.y - 70, "#ff4d6d", 16);
    }
  });

  snap.doors.forEach((d, i) => {
    const m = map.doors[i];
    ctx.fillStyle = hackableFill(!!d.h);
    ctx.fillRect(m.x, m.y, m.w, m.h);
    ctx.strokeStyle = hackableHighlight(!!d.h);
    ctx.lineWidth = radar ? Math.max(1.5, 1 / cam.s) : 1.5;
    ctx.strokeRect(m.x - 2, m.y - 2, m.w + 4, m.h + 4);
    if (radar || myTeam === "red") {
      text(
        d.id + (d.c ? " CLOSED" : " OPEN") + (d.e && d.h ? " (EMP)" : ""),
        m.x + m.w / 2,
        m.y + m.h / 2 + 5,
        hackableHighlight(!!d.h),
        12,
      );
    }
  });

  snap.lasers.forEach((l, i) => {
    const m = map.lasers[i];
    const disabledByHack = l.h && !l.on;
    if (radar) {
      ctx.fillStyle = hackableFill(!!l.h);
      ctx.fillRect(m.x, m.y, m.w, m.h);
      ctx.strokeStyle = hackableHighlight(!!l.h);
      ctx.lineWidth = Math.max(3, 2 / cam.s);
      ctx.setLineDash([]);
    } else {
      ctx.strokeStyle = hackableHighlight(!!l.h);
      ctx.setLineDash([6, 6]);
    }
    ctx.strokeRect(m.x, m.y, m.w, m.h);
    ctx.setLineDash([]);
    ctx.strokeStyle = hackableHighlight(!!l.h);
    ctx.lineWidth = radar ? Math.max(1.5, 1 / cam.s) : 1.5;
    ctx.strokeRect(m.x - 2, m.y - 2, m.w + 4, m.h + 4);
    if (l.on) {
      ctx.strokeStyle = "#ff2a2a";
      ctx.lineWidth = radar ? Math.max(5, 3 / cam.s) : 5;
      ctx.beginPath();
      if (m.axis === "x") {
        ctx.moveTo(l.b, m.y);
        ctx.lineTo(l.b, m.y + m.h);
      } else {
        ctx.moveTo(m.x, l.b);
        ctx.lineTo(m.x + m.w, l.b);
      }
      ctx.stroke();
    }
    if ((radar || myTeam === "red") && (!l.on || (l.h && l.e))) {
      text(
        l.id + (l.on ? " ON (EMP)" : l.h ? " HACKED" : " OFF"),
        m.x + m.w / 2,
        m.y - (radar ? Math.max(6, 5 / cam.s) : 6),
        hackableHighlight(!!l.h),
        radar ? Math.max(12, 12 / cam.s) : 12,
      );
    }
  });

  const cameraObstacles = displayWalls.concat(
    map.doors.filter((door, i) => snap.doors[i] && snap.doors[i].c),
  );
  const doorStates = snap.doors.map((door) => door.c ? "1" : "0").join("");
  snap.cams.forEach((c, i) => {
    const m = map.cameras[i];
    if (c.on) {
      ctx.fillStyle = "rgba(255,211,77,.10)";
      ctx.beginPath();
      ctx.moveTo(m.x, m.y);
      getCameraVisibility(map, m, c, cameraObstacles, doorStates, displayedBlasts).forEach((point) => {
        ctx.lineTo(point.x, point.y);
      });
      ctx.closePath();
      ctx.fill();
    }
    circle(m.x, m.y, 8, c.on ? "#ffd34d" : "#555");
    circle(m.x, m.y, 13, null, hackableHighlight(!!c.h), radar ? Math.max(1.5, 1 / cam.s) : 1.5);
    if (radar || myTeam === "red") {
      text(c.id + (c.h ? (c.e ? " ON (EMP)" : " HACKED") : ""), m.x, m.y - 12, "#ffd34d", 12);
    }
  });
}

// F2 toggles a debug overlay: red = collision walls, plus world coordinates under the mouse
let debugWalls = false;
addEventListener("keydown", (e) => {
  if (e.code === "F2") {
    e.preventDefault();
    debugWalls = !debugWalls;
  }
});
function drawDebug() {
  if (!debugWalls) {
    return;
  }
  ctx.fillStyle = "rgba(255,0,0,.35)";
  ctx.strokeStyle = "rgba(255,120,120,.9)";
  ctx.lineWidth = 1;
  displayWalls.forEach((r) => {
    ctx.fillRect(r.x, r.y, r.w, r.h);
    ctx.strokeRect(r.x, r.y, r.w, r.h);
  });
  const w = toWorld(mouse.x, mouse.y);
  text(Math.round(w.x) + ", " + Math.round(w.y), w.x, w.y - 20, "#ff0", 18);
}

function drawDashTracer(entity) {
  if (!entity || !entity.d) return;
  const angle = Math.atan2(entity.y - entity.dy, entity.x - entity.dx);
  const startX = entity.x - Math.cos(angle) * 42;
  const startY = entity.y - Math.sin(angle) * 42;
  ctx.save();
  ctx.lineCap = "round";
  ctx.strokeStyle = "#c9ced4";
  ctx.globalAlpha = 0.24;
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.moveTo(startX, startY);
  ctx.lineTo(entity.x, entity.y);
  ctx.stroke();
  ctx.restore();
}

// Draw only entities included in the server snapshot; visibility is decided server-side.
function drawEntities(selfGuardId) {
  drawKnifeSwings();
  (snap.corpses || []).forEach((c) => {
    ctx.globalAlpha = c.inv ? 0.3 : 0.9;
    circle(
      c.x,
      c.y,
      cfg.playerRadius * 0.875,
      c.k === "red" ? "#7a2a3a" : "#24476e",
      "#000",
      2,
    );
    text("x", c.x, c.y + 5, "#fff", 16);
    if (c.tag && !c.inv) {
      circle(c.x + 10, c.y - 10, 4, "#ffd34d");
    }
    ctx.globalAlpha = 1;
  });
  (snap.guards || []).forEach((g) => {
    if (g.id === selfGuardId) {
      return;
    }
    const d = smoothPosition(g.id, g.x, g.y);
    drawDashTracer({ ...g, ...d });
    body(d.x, d.y, g.a, "#4aa3ff", g.c ? "#ff3b3b" : g.p ? "#3ff" : "#1b5a9c");
    healthBar(d.x, d.y, g.hp, cfg.guardHp, g.armor || 0);
  });
  (snap.reds || []).forEach((r) => {
    if (r.tracked || r.cameraDetected || r.extracting) {
      return;
    }
    const d = smoothPosition("r" + r.n, r.x, r.y);
    drawDashTracer({ ...r, ...d });
    const disguised = r.dg && myTeam !== "spectator";
    body(d.x, d.y, r.a, disguised ? "#4aa3ff" : "#ff4d6d", disguised ? "#ffd34d" : "#a02040");
    healthBar(d.x, d.y, r.hp, cfg.redHp, r.armor || 0);
    text(r.n, d.x, d.y - 34, "#ff9bb0", 12);
  });
  (snap.bullets || []).forEach((b) => circle(b.x, b.y, 3.5, "#ffe066"));
  (snap.grenades || []).forEach((g) => circle(g.x, g.y, 6, "#7fe07f", "#000", 1));
  (snap.boom || []).forEach((b) => {
    const progress = Math.max(0, Math.min(1, b.p || 0));
    const radius = cfg.grenadeRadius * (0.12 + progress * 0.88);
    const red = Math.round(255);
    const green = Math.round(205 * (1 - progress) + 60 * progress);
    const alpha = 0.48 * (1 - progress * 0.75);
    circle(
      b.x,
      b.y,
      radius,
      `rgba(${red},${green},20,${alpha})`,
      `rgb(${red},${green},30)`,
      3 + progress * 2,
    );
  });
}

function drawKnifeSwings() {
  ctx.fillStyle = "rgba(255, 35, 35, 0.35)";
  (snap.knifeSwings || []).forEach((swing) => {
    ctx.beginPath();
    ctx.moveTo(swing.x, swing.y);
    ctx.arc(swing.x, swing.y, swing.radius,
      swing.angle - swing.halfAngle, swing.angle + swing.halfAngle);
    ctx.closePath();
    ctx.fill();
  });
}

// Draw fog on a separate canvas, then cut out the lit radius or dark-mode vision cone.
function drawVision(cx, cy, aim, nightVision) {
  const dark = snap.dark > 0 && !nightVision;
  syncFogSize();
  const fogScale = fog.width / cv.width;
  fx.setTransform(fogScale, 0, 0, fogScale, 0, 0);
  fx.globalCompositeOperation = "source-over";
  fx.clearRect(0, 0, cv.width, cv.height);
  fx.fillStyle = dark ? "rgba(0,0,0,0.96)" : "rgba(0,0,0,0.6)";
  fx.fillRect(0, 0, cv.width, cv.height);
  fx.globalCompositeOperation = "destination-out";
  const hole = (r, cone) => {
    r *= cam.s;
    const g = fx.createRadialGradient(cx, cy, r * 0.5, cx, cy, r);
    g.addColorStop(0, "rgba(0,0,0,1)");
    g.addColorStop(1, "rgba(0,0,0,0)");
    fx.fillStyle = g;
    fx.beginPath();
    if (cone) {
      const h = (cfg.coneDeg * Math.PI) / 360;
      fx.moveTo(cx, cy);
      fx.arc(cx, cy, r, aim - h, aim + h);
      fx.closePath();
    } else {
      fx.arc(cx, cy, r, 0, 7);
    }
    fx.fill();
  };
  if (dark) {
    hole(cfg.darkRadius, false);
    hole(cfg.coneRange, true);
  } else {
    hole(cfg.litRadius, false);
  }
  ctx.drawImage(fog, 0, 0, cv.width, cv.height);
}

function heldEquipment(entity) {
  if (!entity) return [];
  const items = [];
  if ((entity.guns.pistol || 0) > 0) items.push("pistol");
  if ((entity.guns.smg || 0) > 0) items.push("smg");
  if (entity.infiniteGrenades || entity.grenades > 0) items.push("grenade");
  if (entity.hasPad || entity.padSet) items.push("pad");
  items.push("knife");
  return items;
}

function drawEquipmentWheel(centerX, centerY) {
  const entity = myTeam === "red" ? snap.me : snap.me.guard;
  const items = heldEquipment(entity);
  const remaining = equipmentWheelUntil - performance.now();
  if (remaining <= 0 || !items.length) return;
  if (!items.includes(equipmentWheelSelection)) equipmentWheelSelection = entity.cur;
  const selected = items.includes(equipmentWheelSelection) ? equipmentWheelSelection : entity.cur;
  const size = isTouchMode() ? 0.65 : 1;
  const radius = Math.min(145, cv.width * 0.12, cv.height * 0.18) * (isTouchMode() ? 0.8 : 1);
  const fade = Math.min(1, remaining / 125);
  const start = -Math.PI / 2;
  ctx.save();
  ctx.globalAlpha = fade;
  items.forEach((item, index) => {
    const angle = start + (index / items.length) * Math.PI * 2;
    const x = centerX + Math.cos(angle) * radius;
    const y = centerY + Math.sin(angle) * radius;
    circle(x, y, 38 * size, item === selected ? "rgba(150,155,165,.92)" : "rgba(18,25,35,.9)",
      item === selected ? "#e2e5e9" : "#617083", (item === selected ? 5 : 2) * size);
    const image = equipmentSprites[item];
    if (image && image.complete && image.naturalWidth) {
      const height = (item === "pad" ? 58 : 54) * size;
      const width = item === "pad" ? height : height * 1.45;
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(image, x - width / 2, y - height / 2, width, height);
    }
    if (!isTouchMode()) {
      const key = { pistol: "1", smg: "2", grenade: "3", pad: "4", knife: "5" }[item];
      circle(x + 28, y + 27, 10, "rgba(8,15,23,.96)", item === selected ? "#e2e5e9" : "#617083", 2);
      text(key, x + 28, y + 32, "#fff", 13);
    }
  });
  ctx.restore();
}

// Shooter view follows the controlled character and applies the fog overlay.
function drawShooter() {
  const me = snap.me,
    cw = cv.width,
    ch = cv.height;
  const sp = myTeam === "blue" ? me.guard : me;
  const c = smoothPosition("self", sp.x, sp.y);
  const maxX = Math.min(120, cw * 0.12);
  const maxY = Math.min(90, ch * 0.12);
  const scale = isTouchMode() ? 0.8 : 1;
  const joystickAim = touch.aimActive && !minigame && myTeam !== "spectator";
  const aimOffsetX = joystickAim ? touch.aimX * TOUCH_AIM_RANGE * scale : mouse.x - cw / 2;
  const aimOffsetY = joystickAim ? touch.aimY * TOUCH_AIM_RANGE * scale : mouse.y - ch / 2;
  const targetX = Math.max(-maxX, Math.min(maxX, aimOffsetX * 0.25));
  const targetY = Math.max(-maxY, Math.min(maxY, aimOffsetY * 0.25));
  shooterLook.x += (targetX - shooterLook.x) * 0.12;
  shooterLook.y += (targetY - shooterLook.y) * 0.12;
  cam = {
    s: scale,
    ox: cw / 2 - c.x * scale - shooterLook.x,
    oy: ch / 2 - c.y * scale - shooterLook.y,
  };
  const playerScreenX = c.x * scale + cam.ox;
  const playerScreenY = c.y * scale + cam.oy;
  if (joystickAim) {
    mouse.x = playerScreenX + aimOffsetX;
    mouse.y = playerScreenY + aimOffsetY;
  }
  ctx.setTransform(scale, 0, 0, scale, cam.ox + shakeOffset(), cam.oy + shakeOffset());
  drawWorld(false);
  drawDashTracer(sp);
  drawDebug();
  drawEntities(myTeam === "blue" ? me.guard.id : null);
  const aim = Math.atan2(mouse.y - playerScreenY, mouse.x - playerScreenX);
  if (myTeam === "red") {
    if (me.alive) {
      body(
        c.x,
        c.y,
        aim,
        me.disguised ? "#4aa3ff" : "#ff6f8a",
        me.disguised ? "#ffd34d" : "#fff",
      );
    }
  } else if (myTeam === "spectator") {
    circle(c.x, c.y, cfg.playerRadius, "#999", "#ddd", 2);
  } else {
    body(c.x, c.y, aim, "#3ff", "#fff");
  }
  if (myTeam === "red" && me.alive) healthBar(c.x, c.y, me.hp, cfg.redHp, me.armor || 0,
    me.reloading ? me.reloadProgress : null);
  if (myTeam === "blue" && me.guard) healthBar(c.x, c.y, me.guard.hp, cfg.guardHp, me.guard.armor || 0,
    me.guard.reloading ? me.guard.reloadProgress : null);
  lastAim = aim;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  if (myTeam !== "spectator") drawVision(playerScreenX, playerScreenY, aim, myTeam === "blue");
  ctx.setTransform(scale, 0, 0, scale, cam.ox, cam.oy);
  drawEmpFields();
  drawTeleportPads();
  if (myTeam === "blue") {
    (snap.pings || []).filter((ping) => ping.k === "manual").forEach((ping) => {
      circle(ping.x, ping.y, 30, null, "#ffd34d", 3);
      text("INVESTIGATE", ping.x, ping.y - 40, "#ffd34d", 16);
    });
    (snap.markers || []).filter((marker) => !marker.mine).forEach(drawGuardGps);
  }
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  if (myTeam === "blue") {
    // Revealed players remain visible outside the guard's sight.
    ctx.setTransform(scale, 0, 0, scale, cam.ox, cam.oy);
    (snap.reds || [])
      .filter((red) => red.tracked || red.cameraDetected || red.extracting)
      .forEach((red) => {
        const position = smoothPosition("r" + red.n, red.x, red.y);
        body(
          position.x,
          position.y,
          red.a,
          red.dg ? "#4aa3ff" : "#ff4d6d",
          red.dg ? "#ffd34d" : "#a02040",
        );
        healthBar(position.x, position.y, red.hp, cfg.redHp, red.armor || 0);
        text(red.n, position.x, position.y - 34, "#ff9bb0", 12);
      });
    ctx.setTransform(1, 0, 0, 1, 0, 0);
  }
  if (myTeam === "red" && snap.gps) {
    // Hacked guard GPS: drawn on top of the fog so Red sees guards through walls
    ctx.setTransform(scale, 0, 0, scale, cam.ox, cam.oy);
    snap.gps.forEach((marker) => {
      drawGuardGps(marker);
      if (marker.viewerName) text(marker.viewerName, marker.x, marker.y - 78, "#9cf", 14);
    });
    ctx.setTransform(1, 0, 0, 1, 0, 0);
  }
  drawEquipmentWheel(playerScreenX, playerScreenY);
  // crosshair
  ctx.strokeStyle = "#fff";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.arc(mouse.x, mouse.y, 8, 0, 7);
  ctx.stroke();
}

// Radar draws tactical markers and uses its own zoom/pan camera.
function drawRadar() {
  const cw = cv.width,
    ch = cv.height,
    W = map.WORLD.w,
    H = map.WORLD.h;
  const selectingSpawn = myTeam === "red" && !snap.me.alive;
  const s0 = selectingSpawn
    ? Math.min(Math.max(1, cw - 100) / W, Math.max(1, ch - 140) / H)
    : Math.min(cw / W, (ch - 70) / H);
  // Open near the player; Blue without a guard uses its last guard position or map center.
  if (!radarView) {
    const focus = selectingSpawn ? { x: W / 2, y: H / 2 }
      : myTeam === "red" || myTeam === "spectator" ? snap.me : lastBluePosition || { x: W / 2, y: H / 2 };
    const scale = selectingSpawn ? s0 : s0 * 3;
    radarView = {
      s0,
      s: scale,
      ox: cw / 2 - focus.x * scale,
      oy: ch / 2 - focus.y * scale,
      follow: !selectingSpawn,
      followX: focus.x,
      followY: focus.y,
    };
  }
  radarView.s0 = s0;
  if (radarView.s < s0) {
    radarView.s = s0;
  }
  const focus = (myTeam === "red" && snap.me.alive) || myTeam === "spectator" ? snap.me
    : myTeam === "blue" && snap.me.possessed ? snap.me.guard : null;
  if (radarView.follow && focus) {
    const dx = (focus.x - radarView.followX) * radarView.s;
    const dy = (focus.y - radarView.followY) * radarView.s;
    radarView.ox -= dx;
    radarView.oy -= dy;
    if (panDrag && !panDrag.moved) {
      panDrag.ox -= dx;
      panDrag.oy -= dy;
    }
    radarView.followX = focus.x;
    radarView.followY = focus.y;
  }
  cam = { s: radarView.s, ox: radarView.ox, oy: radarView.oy };
  ctx.setTransform(cam.s, 0, 0, cam.s, cam.ox, cam.oy);
  drawWorld(true);
  if (myTeam === "blue" && bluePlacement === "emp") {
    const point = toWorld(mouse.x, mouse.y);
    circle(point.x, point.y, Math.max(22, 14 / cam.s), "rgba(74,163,255,.35)", "#5ab0ff", 3);
  }
  drawEmpFields();
  drawTeleportPads();
  drawDebug();
  if (myTeam === "spectator") {
    drawKnifeSwings();
    (snap.guards || []).forEach((guard) => {
      body(guard.x, guard.y, guard.a, "#4aa3ff", "#1b5a9c");
      healthBar(guard.x, guard.y, guard.hp, cfg.guardHp);
    });
    (snap.reds || []).forEach((red) => {
      body(red.x, red.y, red.a, "#ff4d6d", "#a02040");
      healthBar(red.x, red.y, red.hp, cfg.redHp);
      text(red.n, red.x, red.y - 34, "#ff9bb0", 14);
    });
    (snap.bullets || []).forEach((bullet) => circle(bullet.x, bullet.y, 5, "#ffe066"));
    circle(snap.me.x, snap.me.y, cfg.playerRadius, "#999", "#ddd", 2);
    text("YOU", snap.me.x, snap.me.y - 34, "#ddd", 14);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    return;
  }
  if (myTeam === "red") {
    drawKnifeSwings();
    (snap.gps || []).forEach(drawGuardGps);
    (snap.reds || []).forEach((r) => {
      circle(r.x, r.y, cfg.playerRadius * 0.75, "#ff4d6d", "#fff", 2);
      healthBar(r.x, r.y, r.hp, cfg.redHp);
      text(r.n, r.x, r.y - 34, "#ff9bb0", 14);
    });
    (snap.bullets || []).forEach((bullet) => circle(bullet.x, bullet.y, 5, "#ffe066"));
    if (snap.me.alive) {
      circle(snap.me.x, snap.me.y, cfg.playerRadius * 0.875, "#ffd34d", "#fff", 3);
      text("YOU", snap.me.x, snap.me.y - 34, "#ffd34d", 16);
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    return;
  }
  snap.markers.forEach((m) => {
    if (!m.mine) drawGpsDirection(m);
    circle(
      m.x,
      m.y,
      55,
      m.taken ? "rgba(150,150,150,.2)" : "rgba(74,163,255,.22)",
      m.mine ? "#3ff" : "#4aa3ff",
      3,
    );
    if (m.mine) text("YOU", m.x, m.y - 62, "#9cf", 14);
  });
  snap.pings.forEach((p) => {
    const col = p.k === "shot" ? "#ff9f43" : p.k === "laser" ? "#ff3b3b" : "#ffd34d";
    circle(p.x, p.y, 24 + (Date.now() % 800) / 40, null, col, 3);
    text(
      p.k === "shot" ? "SHOT" : p.k === "laser" ? "LASER" : p.k === "manual" ? "INVESTIGATE" : "ALERT!",
      p.x,
      p.y - 40,
      col,
      14,
    );
  });
  // Use the shot-warning pulse, enlarged and red, for ongoing security alerts.
  const alertRadius = 72 + ((Date.now() % 800) / 800) * 60;
  const drawAlert = (x, y, label) => {
    circle(x, y, alertRadius, null, "#ff3b3b", 6);
    text(label, x, y - 50, "#ff3b3b", 18);
  };
  snap.doors.forEach((door, i) => {
    if (door.h) {
      const location = map.doors[i];
      drawAlert(
        location.x + location.w / 2,
        location.y + location.h / 2,
        door.id + " HACKED",
      );
    }
  });
  snap.lasers.forEach((laser, i) => {
    if (laser.h) {
      const location = map.lasers[i];
      drawAlert(
        location.x + location.w / 2,
        location.y + location.h / 2,
        laser.id + " HACKED",
      );
    }
  });
  snap.cams.forEach((camera, i) => {
    if (camera.h) {
      const location = map.cameras[i];
      drawAlert(location.x, location.y, camera.id + " HACKED");
    }
  });
  const extractingNames = new Set((snap.extractingReds || []).map((red) => red.n));
  snap.detectedReds.forEach((red) => {
    if (!extractingNames.has(red.name)) drawAlert(red.x, red.y, red.name);
  });
  (snap.extractingReds || []).forEach((red) => drawAlert(red.x, red.y, red.n + " EXTRACTING"));
  const drawnCameraPlayers = new Set();
  [...(snap.extractingReds || []), ...(snap.camSeen || [])].forEach((red) => {
    if (drawnCameraPlayers.has(red.n)) {
      return;
    }
    drawnCameraPlayers.add(red.n);
    body(red.x, red.y, red.a, "#ff4d6d", "#a02040");
    healthBar(red.x, red.y, red.hp, cfg.redHp);
    text(red.n, red.x, red.y - 34, "#ff9bb0", 14);
  });
  if (snap.me.guard) {
    circle(snap.me.guard.x, snap.me.guard.y, cfg.playerRadius * 0.75, "#3ff", "#fff", 3);
  }
  ctx.setTransform(1, 0, 0, 1, 0, 0);
}

function drawRespawnMarkers() {
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  map.redSpawns.forEach((spawn, index) => {
    const x = cam.ox + spawn.x * cam.s;
    const y = cam.oy + spawn.y * cam.s;
    circle(x, y, 16, "#4b1824", "#ff8ba0", 3);
    text(String(index + 1), x, y + 5, "#fff", 14);
  });
}

// ---------- HUD ----------
function nearest(list, x, y, r) {
  return list.find((o) => Math.hypot(o.x - x, o.y - y) < r);
}
const DISPOSAL_MESSAGES = [
  "Placing rug over corpse...",
  "Arranging tiny flowers around corpse...",
  "Placing 'nothing to see here' sticker...",
  "Eating corpse...",
  "Sacraficing corpse to Devil...",
  "Placing corpse in cardboard box",
  "Turning corpse face-down...",
  "Stuffing corpse into shoe...",
  "Sending corpse back to the future...",
  "Taking one last awkward selfie...",
  "Sprinkling evidence with glitter...",
  "Deleting corpse's browser history...",
  "Whispering, 'You saw nothing'...",
  "Waiting for awkwardness to pass...",
  "Checking if Hell accepts walk ins...",
  "Waiting for screaming to stop...",
  "Running `DELETE * FROM corpses`...",
  "Pushing corpse to Git...",
  "Sending corpse to garbage collection...",
  "Compressing corpse into a ZIP file...",
  "Checking for zombie processes...",
  "Adding corpse to ignore list...",
  "Resolving fatal runtime error...",
  "Adding fake mustache...",
  "Adding googly eyes...",
  "Calling someone who knows a guy...",
  "Placing wet floor sign on corpse...",
  "Uploading corpse to cloud...",
  "Giving corpse non-disclosure agreement...",
  "Charging corpse a disposal fee...",
  "Stuffing corpse into piñata...",
  "Offering corpse to passing magician...",
  "Checking corpse for plot armor...",
  "Calling Deadpool...",
  "Sending corpse to another dimension...",
  "Giving one final monologue...",
  "Entering corpse into pyramid scheme...",
  "Entering corpse into ponzi scheme...",
  "Selling corpse on eBay 'lightly-used'...",
  "Explaining cryptocurrency to corpse...", 
  "Sending corpse to Nether...",
  "Sending corpse to lobby...",
  "Setting corpse on fire...",
  "Realizing corpse is my long-lost father...",
  "Offering corpse to local raccoon...",
  "Letting a pack of feral cats handle it...",
  "Convincing corpse this was his idea...",
 
];

function escapeHud(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character]);
}

function hudStat(label, value, state = "") {
  return `<span class="hud-stat ${state}">${escapeHud(label)} <strong>${escapeHud(value)}</strong></span>`;
}

function hudPanel(title, contents, extraClass = "") {
  return `<div class="hud-panel ${extraClass}"><div class="hud-heading">${escapeHud(title)}</div><div class="hud-values">${contents}</div></div>`;
}

function updateEquipmentQuick() {
  $("chargeQuick").innerHTML = myTeam === "red"
    ? `<span class="charge-label">HACKS</span>${chargeCells(snap.me.charges, "#6ff2a8")}`
    : myTeam === "blue"
      ? `<span class="charge-label">SECURITY</span>${chargeCells(snap.me.charges, "#5ab0ff")}` : "";
  const entity = myTeam === "red" ? snap.me : myTeam === "blue" ? snap.me.guard : null;
  if (!entity) {
    $("equipmentQuick").innerHTML = "";
    $("touchItem").innerHTML = "";
    return;
  }
  const item = entity.cur;
  const image = equipmentSprites[item];
  const key = { pistol: 1, smg: 2, grenade: 3, pad: 4, knife: 5 }[item] || "";
  const value = item === "pistol" || item === "smg"
    ? `${entity.guns[item] || 0}`
    : item === "grenade" ? (entity.infiniteGrenades ? "∞" : `${entity.grenades || 0}`)
      : item === "pad" ? (entity.padSet ? "SET" : "READY") : "∞";
  const status = isTouchMode() ? "" : ` · ${key}`;
  const html = image ? `<img src="${image.src}" alt="${escapeHud(item)}">` : "";
  $("equipmentQuick").innerHTML = html +
    `<div><div class="equipment-caption">${escapeHud(item + status)}</div>` +
    `<div class="equipment-ammo">${escapeHud(value)}</div></div>`;
  const touchHtml = html +
    `<div><div class="equipment-caption">${escapeHud(item)}</div>` +
    `<div class="equipment-ammo">${escapeHud(value)}</div></div>`;
  if ($("touchItem").innerHTML !== touchHtml) $("touchItem").innerHTML = touchHtml;
  $("touchItem").setAttribute("aria-label", `Cycle equipment; current item ${item}`);
}

function chargeCells(status, color) {
  return `<span class="charge-cells" aria-label="${status.a} of ${status.m} charges ready">` +
    Array.from({ length: status.m }, (_, index) => {
      const progress = Math.max(0, Math.min(1, status.p?.[index] || 0));
      return `<span class="charge-cell"><span style="width:${progress * 100}%;background:${color}"></span></span>`;
    }).join("") + "</span>";
}

function updateTouchControls() {
  const active = lobby && lobby.phase === "playing";
  const inWorldChallenge = minigame && minigame.movable;
  const blocked = minigame && !inWorldChallenge;
  const radar = isRadar();
  const canMove = myTeam === "spectator" || (myTeam === "red" && snap.me.alive) ||
    (myTeam === "blue" && !!snap.me.possessed);
  const character = myTeam === "red" ? snap.me.alive : myTeam === "blue" && !!snap.me.possessed;
  const canAim = active && !minigame && !radar && character;
  $("touchControls").classList.toggle("hidden", !active || !!blocked);
  $("touchJoystick").classList.toggle("hidden", !canMove);
  $("touchAimJoystick").classList.toggle("hidden", !canAim);
  $("touchShoot").classList.toggle("hidden", !canAim);
  if (!canAim && touch.shootPointer !== null) resetTouchShoot();
  if (!canAim && (touch.aimActive || touch.aimJoystick !== null)) resetTouchAim();
  $("touchRadar").classList.toggle("hidden", !!inWorldChallenge || !(myTeam === "spectator" ||
    (myTeam === "red" && snap.me.alive) || (myTeam === "blue" && snap.me.possessed)));
  $("touchRadar").textContent = myTeam === "blue" ? "Release" : "Radar";
  $("touchItem").classList.toggle("hidden", !!inWorldChallenge || radar || !character);
  $("touchContext").classList.toggle("hidden", !!inWorldChallenge || radar || !character);
  const padEntity = myTeam === "red" ? snap.me : myTeam === "blue" ? snap.me.guard : null;
  const hasPad = !!padEntity && (padEntity.hasPad || padEntity.padSet);
  $("touchPad").classList.toggle("hidden", !!inWorldChallenge || radar || !character || !hasPad);
  if (hasPad) $("touchPad").textContent = padEntity.padSet ? "Teleport" : "Drop pad";
}

let hintTimer = null;
function setHint(text) {
  const hint = $("hint");
  if (hint.textContent === text) return;
  hint.textContent = text;
  clearTimeout(hintTimer);
  hintTimer = null;
  hint.classList.remove("hidden");
  if (text) {
    hintTimer = setTimeout(() => {
      hint.classList.add("hidden");
      hintTimer = null;
    }, 5000);
  }
}

// Build status panels and contextual instructions from the latest snapshot.
function updateHud() {
  const me = snap.me;
  updateTouchControls();
  updateEquipmentQuick();
  $("blueRadarControls").classList.toggle("hidden", !(myTeam === "blue" && isRadar()));
  $("blueEmp").setAttribute("aria-pressed", String(bluePlacement === "emp"));
  $("blueEmp").disabled = !bluePlacement && me.empCd > 0;
  $("blueBlackout").disabled = me.darkCd > 0;
  const mm = Math.floor(snap.left / 60),
    ss = String(snap.left % 60).padStart(2, "0");
  const servers = `<div class="server-meters">${snap.servers.map((s) =>
    `<div class="server-meter${s.done ? " done" : ""}" title="${escapeHud(s.id)}">` +
    `<span class="server-meter-fill" style="height:${Math.max(0, Math.min(100, s.p * 100))}%"></span>` +
    `<span class="server-meter-label">${escapeHud(s.id)}</span></div>`).join("")}</div>`;
  const respawnClock = myTeam === "red" && !me.alive
    ? `<div class="respawn-clock">AUTO RESPAWN ${escapeHud(me.respawnLeft)}s</div>` : "";
  const matchPanel = `<div class="hud-panel"><div class="hud-heading">Match time</div><div class="hud-clock">${mm}:${ss}</div>${respawnClock}</div>`;
  let panels = "";
  let hint = "";
  let touchContextHint = "";
  if (myTeam === "spectator") {
    panels = `<div class="hud-row">${hudPanel("Spectator", hudStat("Mode", "WATCHING"))}</div>`;
    hint = isRadar()
      ? "Spectator map: click to teleport, Tab closes | scroll zoom, drag pan | WASD move, Shift run"
      : "Spectator: WASD move through walls, Shift run | Tab opens map";
  } else if (myTeam === "red") {
    const sv = map.servers.find(
      (s, i) => !snap.servers[i].done && Math.hypot(s.x - me.x, s.y - me.y) < 95,
    );
    const corpse = (snap.corpses || []).find(
      (c) => c.k === "guard" && !c.inv && Math.hypot(c.x - me.x, c.y - me.y) < 60,
    );
    if (me.disposing != null) {
      hint = (disposalLine || "Disposing body...") + " " + Math.round(me.disposing * 100) + "%";
      touchContextHint = hint;
    } else if (sv) {
      hint = "Right-click " + sv.id + " to start extraction";
      touchContextHint = "Tap " + sv.id + " to start extraction.";
    } else if (corpse) {
      hint = corpse.tag ? "Space: steal nametag" : "Hold Space: dispose body";
      touchContextHint = corpse.tag ? "Tap Action to steal the nametag, or hold it to dispose of the body."
        : "Hold Action to dispose of the body.";
    } else if ((snap.corpses || []).some((c) => c.k === "guard" && !c.inv && c.tag)) {
      hint = "Go to the body to steal ID";
      touchContextHint = hint;
    }
    if (redRadar && me.alive) {
      hint =
        "RADAR (Tab/Esc to close). Click a nearby server to extract or a device to hack. Scroll to zoom, left-drag to pan";
    } else if (!hint) {
      hint = "Right-click: hack nearby device/server | Space: reload/context action | 1–5 or wheel: select | Tab: radar";
    }
    if (!me.alive) {
      hint = respawnStarting
        ? "Respawn selected. Complete the challenge or wait for auto-respawn."
        : "CONNECTION LOST: click a numbered spawn to reboot | scroll zoom, drag pan";
    }
  } else {
    hint = isRadar()
      ? (bluePlacement === "emp"
        ? "EMP armed: click a point on the radar to place it (EMP button cancels)"
        : "Radar: right-click anywhere to alert guards | left-click objects/guards to interact | scroll zoom, drag pan")
      : "Guard: WASD move, Shift run, Space counterhack at cursor or reload, left click use | Tab releases guard";
  }
  if (isTouchMode()) {
    if (myTeam === "red" && !me.alive) {
      hint = respawnStarting ? "Respawn selected. Complete the challenge or wait for auto-respawn."
        : "Tap a spawn or wait for auto-respawn. Drag to pan; pinch to zoom.";
    } else if (isRadar()) {
      hint = myTeam === "spectator" ? "Tap the map to teleport there. Drag to pan; pinch to zoom. Tap Radar to close."
        : myTeam === "blue" ? (bluePlacement === "emp"
          ? "Tap the radar to place the EMP, or tap EMP to cancel."
          : "Tap guards or devices, or empty space to alert. Drag to pan; pinch to zoom.")
          : "Tap a nearby server or device to hack. Drag to pan; pinch to zoom.";
    } else if (myTeam === "spectator") {
      hint = "Move with the movement joystick; push fully to run. Tap Radar for the map.";
    } else {
      hint = touchContextHint || (myTeam === "blue"
        ? "Tap hacked devices or extracting servers to counterhack. Use the aim joystick to aim and fire."
        : "Tap a device or server to hack. Use the aim joystick to aim and use items.");
    }
  }
  const blackoutPanel = myTeam === "red" && snap.dark
    ? `<div class="hud-row">${hudPanel("Status", hudStat("BLACKOUT", snap.dark + "s", "warning"))}</div>`
    : "";
  const html = panels + blackoutPanel;
  if ($("hud").innerHTML !== html) $("hud").innerHTML = html;
  if ($("matchStatus").innerHTML !== matchPanel) $("matchStatus").innerHTML = matchPanel;
  if ($("serverStatus").innerHTML !== servers) $("serverStatus").innerHTML = servers;
  setHint(myTeam === "spectator" ? "" : hint);
}

// The animation loop renders the most recent snapshot; networking runs independently.
function frame() {
  requestAnimationFrame(frame);
  if (!snap || !map || $("game").classList.contains("hidden")) {
    return;
  }
  if (minigame) {
    const remaining = minigame.game.remainingSeconds();
    $("cmTimer").classList.toggle("timer-invisible",
      minigame.game.finishBased && minigame.game.playStarted !== null);
    $("cmTime").textContent = Math.ceil(remaining);
    $("cmTimeLabel").textContent = minigame.game.playStarted === null
      ? ($("game").classList.contains("touch-mode") ? "Touch to start within" : "Click to start within")
      : remaining > 0 ? "Time left" : "Finishing";
    if (minigame.purpose === "extraction") {
      const server = snap.servers.find((item) => item.id === minigame.server);
      if (server) {
        $("minigameProgress").textContent = "Extraction: " + Math.floor(server.p * 100) +
          "% - progresses only while playing";
      }
    }
    if (remaining <= 0 && minigame.game.playStarted === null) {
      finishMinigame(false, minigame.game.timeoutReason());
    } else {
      minigame.game.draw();
    }
  }
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  smoothSnapshot();
  ctx.fillStyle = "#05080c";
  ctx.fillRect(0, 0, cv.width, cv.height);
  if (isRadar()) {
    drawRadar();
  } else {
    drawShooter();
  }
  const selectingSpawn = myTeam === "red" && !snap.me.alive;
  const tint = selectingSpawn ? "rgba(100, 100, 100, 0.4)"
    : myTeam === "blue" && snap.dark > 0 ? "rgba(80, 255, 115, 0.12)"
    : null;
  if (tint) {
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = tint;
    ctx.fillRect(0, 0, cv.width, cv.height);
    if (!selectingSpawn) {
      ctx.fillStyle = "rgba(0, 0, 0, 0.15)";
      ctx.fillRect(0, 0, cv.width, cv.height);
    }
    ctx.restore();
  }
  if (selectingSpawn) drawRespawnMarkers();
  updateHud();
}
requestAnimationFrame(frame);

