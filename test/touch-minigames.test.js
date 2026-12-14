const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function createMinigame() {
  const listeners = new Map();
  const window = {
    addEventListener(type, handler) { listeners.set(type, handler); },
    removeEventListener(type, handler) {
      if (listeners.get(type) === handler) listeners.delete(type);
    },
  };
  const canvas = {
    width: 400,
    height: 240,
    getContext() { return {}; },
    getBoundingClientRect() { return { left: 0, top: 0, width: 400, height: 240 }; },
    addEventListener() {},
    removeEventListener() {},
  };
  const source = fs.readFileSync(path.join(__dirname, "../public/minigames.js"), "utf8");
  const context = vm.createContext({ window, performance: { now: () => 1000 } });
  vm.runInContext(source + "\nglobalThis.MouseMinigame = MouseMinigame;", context);
  const results = [];
  const game = new context.MouseMinigame(canvas, "routing", 30, (ok, reason) => results.push({ ok, reason }));
  return { game, listeners, results };
}

test("another touch can move and release without interrupting the minigame", () => {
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
  assert.equal(results.length, 1);
  assert.equal(results[0].ok, false);
  assert.match(results[0].reason, /Keep your finger/);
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
