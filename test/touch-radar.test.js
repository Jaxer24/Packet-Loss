const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { Lobbies } = require("../game/lobbies");
const C = require("../game/config");

function createInput() {
  const elements = new Map();
  function element(id) {
    if (!elements.has(id)) {
      const listeners = new Map();
      elements.set(id, {
        listeners,
        classList: { add() {} },
        style: {},
        setAttribute() {},
        setPointerCapture() {},
        addEventListener(type, handler) { listeners.set(type, handler); },
      });
    }
    return elements.get(id);
  }
  const windowListeners = new Map();
  const timers = new Map();
  let nextTimer = 1;
  let sendInput;
  const canvas = element("cv");
  canvas.width = 800;
  canvas.height = 400;
  const state = {
    cv: canvas,
    $: element,
    document: { addEventListener() {} },
    addEventListener(type, handler) { windowListeners.set(type, handler); },
    snap: { me: { alive: true, x: 10, y: 15 } },
    myTeam: "red",
    redRadar: true,
    map: {},
    radarView: { s0: 1, s: 2, ox: 0, oy: 0, follow: true },
    panDrag: null,
    minigame: null,
    touch: { moveX: 0, moveY: 0, joystick: null, canvas: null, canvasPoint: null, pinch: null, run: false, hack: false },
    mouse: { x: 0, y: 0, down: false },
    keys: {},
    cam: { s: 1, ox: 0, oy: 0 },
    lastAim: 0,
    spaceCorpseAction: null,
    disposalLine: null,
    DISPOSAL_MESSAGES: ["Disposing body..."],
    nearest(list, x, y, radius) {
      return list.find((item) => Math.hypot(item.x - x, item.y - y) < radius);
    },
    setTimeout(callback) {
      const id = nextTimer++;
      timers.set(id, callback);
      return id;
    },
    clearTimeout(id) { timers.delete(id); },
    setInterval(callback) { sendInput = callback; },
    sent: [],
    actions: [],
    send(message) { state.sent.push(message); },
    act(action) { state.actions.push(action); },
    hackCount: 0,
    radarCount: 0,
    respawnCount: 0,
    hackClick() { state.hackCount++; },
    radarClick() { state.radarCount++; },
    respawnClick() { state.respawnCount++; },
  };
  const source = fs.readFileSync(path.join(__dirname, "../public/client.js"), "utf8");
  const start = source.indexOf("// ---------- input ----------");
  const end = source.indexOf("// Pick the closest eligible Red interaction");
  assert.ok(start >= 0 && end > start);
  vm.runInNewContext(source.slice(start, end), state);
  function pointer(type, id, x, y) {
    canvas.listeners.get(type)({
      type, pointerId: id, pointerType: "touch", button: 0,
      clientX: x, clientY: y, target: canvas, preventDefault() {},
    });
  }
  function contextPointer(type, id) {
    const button = element("touchContext");
    button.listeners.get(type)({
      type, pointerId: id, pointerType: "touch", button: 0,
      currentTarget: button, preventDefault() {},
    });
  }
  function runTimers() {
    const pending = [...timers.values()];
    timers.clear();
    pending.forEach((callback) => callback());
  }
  return { state, canvas, windowListeners, pointer, contextPointer, runTimers, sendInput };
}

test("pinching zooms around the fingers and either finger can continue panning", () => {
  const { state, pointer } = createInput();
  pointer("pointerdown", 1, 100, 100);
  pointer("pointerdown", 2, 200, 100);
  pointer("pointermove", 2, 300, 100);
  assert.equal(state.radarView.s, 4);
  assert.equal(state.radarView.ox, -100);
  assert.equal(state.radarView.oy, -100);
  assert.equal(state.radarView.follow, false);

  pointer("pointerup", 1, 100, 100);
  pointer("pointermove", 2, 310, 100);
  assert.equal(state.radarView.ox, -90);
  pointer("pointerup", 2, 310, 100);
  assert.equal(state.hackCount, 0);
  assert.equal(state.touch.canvas, null);
});

test("pinch cancellation never clicks, and subsequent taps still work", () => {
  const { state, pointer } = createInput();
  pointer("pointerdown", 1, 100, 100);
  pointer("pointerdown", 2, 200, 100);
  pointer("pointercancel", 2, 200, 100);
  pointer("pointerup", 1, 100, 100);
  assert.equal(state.hackCount, 0);
  pointer("pointerdown", 3, 100, 100);
  pointer("pointerup", 3, 100, 100);
  assert.equal(state.hackCount, 1);
});

test("pinch zoom respects radar bounds and does not interfere with shooter touches", () => {
  const { state, pointer } = createInput();
  pointer("pointerdown", 1, 100, 100);
  pointer("pointerdown", 2, 200, 100);
  pointer("pointermove", 2, 1000, 100);
  assert.equal(state.radarView.s, 8);
  pointer("pointermove", 2, 100, 100);
  pointer("pointermove", 2, 101, 100);
  assert.ok(Number.isFinite(state.radarView.s));
  pointer("pointermove", 2, 100.01, 100);
  assert.equal(state.radarView.s, 1);
  pointer("pointerup", 2, 100, 100);
  pointer("pointerup", 1, 100, 100);

  state.redRadar = false;
  state.snap.me.cur = "pistol";
  pointer("pointerdown", 3, 100, 100);
  pointer("pointerdown", 4, 200, 100);
  assert.equal(state.touch.pinch, null);
  assert.equal(state.mouse.down, true);
  pointer("pointerup", 4, 200, 100);
  assert.equal(state.mouse.down, true);
  pointer("pointerup", 3, 100, 100);
  assert.equal(state.mouse.down, false);
});

test("Blue radar and the Red respawn map support pinching without selecting targets", () => {
  for (const team of ["blue", "respawn"]) {
    const { state, pointer } = createInput();
    if (team === "blue") {
      state.myTeam = "blue";
      state.snap.me.possessed = false;
    } else {
      state.snap.me.alive = false;
    }
    pointer("pointerdown", 1, 100, 100);
    pointer("pointerdown", 2, 200, 100);
    pointer("pointermove", 1, 50, 100);
    pointer("pointerup", 2, 200, 100);
    pointer("pointerup", 1, 50, 100);
    assert.equal(state.radarView.s, 3);
    assert.equal(state.radarCount, 0);
    assert.equal(state.respawnCount, 0);
    pointer("pointerdown", 3, 100, 100);
    pointer("pointerup", 3, 100, 100);
    assert.equal(state.radarCount, team === "blue" ? 1 : 0);
    assert.equal(state.respawnCount, team === "respawn" ? 1 : 0);
  }
});

test("desktop mouse clicks still interact with the radar", () => {
  const { state, canvas, windowListeners } = createInput();
  const event = { button: 0, clientX: 100, clientY: 100, target: canvas };
  canvas.listeners.get("mousedown")(event);
  windowListeners.get("mouseup")(event);
  assert.equal(state.hackCount, 1);
});

test("holding Action disposes a tagged corpse without stealing its nametag", () => {
  const lobbies = new Lobbies(() => {});
  lobbies.handle("player", { t: "host_tutorial" });
  const room = lobbies.rooms.get(lobbies.members.get("player"));
  lobbies.handle("player", { t: "start" });
  const game = room.game;
  const player = game.players.get("player");
  game.corpses.push({ id: "guard", kind: "guard", x: player.x, y: player.y, invalid: false, tag: true, dispose: 0 });

  const { state, contextPointer, runTimers, sendInput } = createInput();
  state.redRadar = false;
  state.snap.me.x = player.x;
  state.snap.me.y = player.y;
  state.snap.corpses = [{ k: "guard", inv: 0, tag: 1, x: player.x, y: player.y }];
  contextPointer("pointerdown", 1);
  sendInput();
  assert.equal(state.sent.at(-1).dispose, false);
  runTimers();
  contextPointer("pointerup", 2);
  for (let elapsed = 0; elapsed <= C.corpseDisposeSeconds; elapsed += 0.1) {
    sendInput();
    lobbies.handle("player", state.sent.at(-1));
    game.tickRed(player, 0.1, game.t);
  }
  assert.equal(game.corpses.length, 0);
  assert.equal(player.disguise, null);
  assert.deepEqual(state.actions, []);
  contextPointer("pointerup", 1);
  sendInput();
  assert.equal(state.sent.at(-1).dispose, false);
});

test("Action taps steal, cancellation does not, and untagged bodies dispose immediately", () => {
  const { state, contextPointer, runTimers, sendInput } = createInput();
  state.redRadar = false;
  state.snap.corpses = [{ k: "guard", inv: 0, tag: 1, x: 10, y: 15 }];
  contextPointer("pointerdown", 1);
  contextPointer("pointerup", 1);
  runTimers();
  assert.deepEqual(state.actions, ["steal"]);

  contextPointer("pointerdown", 2);
  contextPointer("pointercancel", 2);
  runTimers();
  sendInput();
  assert.equal(state.sent.at(-1).dispose, false);
  assert.deepEqual(state.actions, ["steal"]);

  state.snap.corpses[0].tag = 0;
  contextPointer("pointerdown", 3);
  sendInput();
  assert.equal(state.sent.at(-1).dispose, true);
  contextPointer("lostpointercapture", 3);
  sendInput();
  assert.equal(state.sent.at(-1).dispose, false);

  state.snap.corpses = [];
  contextPointer("pointerdown", 4);
  contextPointer("pointerup", 4);
  assert.deepEqual(state.actions, ["steal", "reload"]);
});

test("the touch HUD shows corpse disposal progress", () => {
  const elements = new Map();
  function element(id) {
    if (!elements.has(id)) {
      elements.set(id, {
        innerHTML: "",
        textContent: "",
        classList: { toggle() {}, contains(name) { return id === "game" && name === "touch-mode"; } },
        setAttribute() {},
      });
    }
    return elements.get(id);
  }
  const state = {
    $: element,
    snap: { left: 300, servers: [], me: { alive: true, x: 10, y: 15, disposing: 0.6 } },
    map: { servers: [] },
    myTeam: "red",
    touch: { hack: false },
    disposalLine: "Disposing body...",
    bluePlacement: null,
    redRadar: false,
    radarView: null,
    updateTouchControls() {},
    updateEquipmentQuick() {},
    isRadar() { return false; },
  };
  const source = fs.readFileSync(path.join(__dirname, "../public/client.js"), "utf8");
  const start = source.indexOf("function updateHud() {");
  const end = source.indexOf("// The animation loop", start);
  assert.ok(start >= 0 && end > start);
  vm.runInNewContext(source.slice(start, end) + "\nupdateHud();", state);
  assert.equal(element("hint").textContent, "Disposing body... 60%");
});
