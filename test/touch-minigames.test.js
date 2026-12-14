const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function createMinigame(type = "routing") {
  let now = 1000;
  const listeners = new Map();
  const fills = [];
  const ctx = {
    clearRect() {}, beginPath() {}, arc() {}, lineTo() {}, closePath() {},
    fill() { fills.push(this.fillStyle); },
  };
  const window = {
    addEventListener(type, handler) { listeners.set(type, handler); },
    removeEventListener(type, handler) {
      if (listeners.get(type) === handler) listeners.delete(type);
    },
  };
  const canvas = {
    width: 400,
    height: 240,
    getContext() { return ctx; },
    getBoundingClientRect() { return { left: 0, top: 0, width: 400, height: 240 }; },
    addEventListener() {},
    removeEventListener() {},
  };
  const source = fs.readFileSync(path.join(__dirname, "../public/minigames.js"), "utf8");
  const context = vm.createContext({ window, performance: { now: () => now } });
  vm.runInContext(source + "\nglobalThis.MouseMinigame = MouseMinigame;", context);
  const results = [];
  let starts = 0;
  const game = new context.MouseMinigame(canvas, type, 30, (ok, reason) => results.push({ ok, reason }), () => starts++);
  return { game, listeners, results, fills, setTime(value) { now = value; }, starts: () => starts };
}

test("touch release leaves the marker in place and another touch can resume", () => {
  const { game, listeners, results } = createMinigame();
  game.onDown({ button: 0, pointerType: "touch", pointerId: 1, clientX: 100, clientY: 100 });
  game.onMove({ pointerId: 2, clientX: 300, clientY: 200 });
  game.onPointerEnd({ pointerId: 2 });
  assert.equal(game.pointer.x, 100);
  assert.equal(game.pointer.y, 100);
  assert.equal(game.ended, false);

  game.onMove({ pointerId: 1, clientX: 120, clientY: 100 });
  assert.equal(game.pointer.x, 120);
  game.onPointerEnd({ pointerId: 1 });
  assert.equal(game.ended, false);
  assert.equal(results.length, 0);
  game.onMove({ pointerId: 1, clientX: 140, clientY: 100 });
  assert.equal(game.pointer.x, 120);
  game.onDown({ button: 0, pointerType: "touch", pointerId: 3, clientX: 120, clientY: 100 });
  game.onMove({ pointerId: 3, clientX: 140, clientY: 100 });
  assert.equal(game.pointer.x, 140);
  assert.equal(listeners.size, 3);
  game.destroy();
  assert.equal(listeners.size, 0);
});

test("mouse challenges still allow movement after releasing the start click", () => {
  const { game, results } = createMinigame();
  game.onDown({ button: 0, pointerType: "mouse", pointerId: 1, clientX: 100, clientY: 100 });
  game.onPointerEnd({ pointerId: 1 });
  game.onMove({ pointerId: 1, clientX: 120, clientY: 100 });
  assert.equal(game.ended, false);
  assert.equal(game.pointer.x, 120);
  assert.equal(results.length, 0);
  game.destroy();
});

test("releasing and retouching works in every minigame without restarting it", () => {
  for (const type of ["flappy", "maze", "meteors", "pacman", "routing", "orbit", "scanner"]) {
    const { game, results, starts } = createMinigame(type);
    game.onDown({ button: 0, pointerType: "touch", pointerId: 1, clientX: 100, clientY: 100 });
    game.onPointerEnd({ pointerId: 1 });
    game.onDown({ button: 0, pointerType: "touch", pointerId: 2, clientX: 100, clientY: 100 });
    game.onMove({ pointerId: 2, clientX: 101, clientY: 100 });
    assert.equal(game.pointer.x, 101, type);
    assert.equal(game.ended, false, type);
    assert.equal(results.length, 0, type);
    assert.equal(starts(), 1, type);
    game.destroy();
  }
});

test("Ghost Run ghosts appear and become dangerous two seconds after starting", () => {
  const { game, fills, results, setTime } = createMinigame("pacman");
  setTime(11000);
  game.onDown({ button: 0, pointerType: "touch", pointerId: 1, clientX: 200, clientY: 200 });
  setTime(12999);
  game.draw();
  assert.equal(game.ended, false);
  assert.equal(fills.includes("#ff5c7a"), false);
  assert.equal(game.chasingGhost.x, 200);
  assert.equal(game.chasingGhost.y, 200);
  setTime(13000);
  game.draw();
  assert.equal(fills.includes("#ff5c7a"), true);
  assert.equal(game.ended, true);
  assert.match(results[0].reason, /ghost caught/);
});

test("the chasing ghost starts moving only after the head start", () => {
  const { game, setTime } = createMinigame("pacman");
  game.onDown({ button: 0, pointerType: "mouse", pointerId: 1, clientX: 20, clientY: 20 });
  setTime(2999);
  game.draw();
  assert.equal(game.chasingGhost.x, 200);
  setTime(3000);
  game.draw();
  assert.equal(game.chasingGhost.x, 200);
  setTime(3100);
  game.draw();
  assert.ok(game.chasingGhost.x < 200);
  game.destroy();
});
