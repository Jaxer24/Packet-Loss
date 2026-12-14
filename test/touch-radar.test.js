const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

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
    radarView: { s0: 1, s: 2, ox: 0, oy: 0, follow: true },
    panDrag: null,
    minigame: null,
    touch: { moveX: 0, moveY: 0, joystick: null, canvas: null, canvasPoint: null, pinch: null, run: false, hack: false },
    mouse: { x: 0, y: 0, down: false },
    keys: {},
    cam: { s: 1, ox: 0, oy: 0 },
    hackCount: 0,
    radarCount: 0,
    respawnCount: 0,
    hackClick() { state.hackCount++; },
    radarClick() { state.radarCount++; },
    respawnClick() { state.respawnCount++; },
  };
  const source = fs.readFileSync(path.join(__dirname, "../public/client.js"), "utf8");
  const start = source.indexOf("// ---------- input ----------");
  const end = source.indexOf("// Send input about 30 times per second.");
  assert.ok(start >= 0 && end > start);
  vm.runInNewContext(source.slice(start, end), state);
  function pointer(type, id, x, y) {
    canvas.listeners.get(type)({
      type, pointerId: id, pointerType: "touch", button: 0,
      clientX: x, clientY: y, target: canvas, preventDefault() {},
    });
  }
  return { state, canvas, windowListeners, pointer };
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
