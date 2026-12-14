const test = require("node:test");
const assert = require("node:assert/strict");
const { Game } = require("../game/game");
const config = require("../game/config");

function velocity(mx, my, run = false) {
  const game = new Game(() => {});
  const entity = { x: 0, y: 0, vx: 0, vy: 0 };
  game.moveBody = (body, dx, dy) => { body.x += dx; body.y += dy; };
  game.steer(entity, { mx, my, run }, config.redSpeed, 1);
  return Math.hypot(entity.vx, entity.vy);
}

test("player movement honors analog magnitude and preserves keyboard speeds", () => {
  const full = velocity(1, 0);
  assert.ok(Math.abs(velocity(0.5, 0) / full - 0.5) < 1e-10);
  assert.ok(Math.abs(velocity(0.3, 0.4) / full - 0.5) < 1e-10);
  assert.ok(Math.abs(velocity(1, 1) / full - 1) < 1e-10);
  assert.ok(Math.abs(velocity(1, 0, true) / full - config.runSpeedMultiplier) < 1e-10);
  assert.equal(velocity(0, 0), 0);
});

test("spectator movement honors analog magnitude and caps diagonal speed", () => {
  const game = new Game(() => {});
  game.connect("player");
  game.startMatch();
  game.connect("viewer");
  const spectator = game.players.get("viewer");
  const move = (mx, my, run = false) => {
    const x = spectator.x;
    const y = spectator.y;
    Object.assign(spectator.input, { mx, my, run });
    game.tick();
    return Math.hypot(spectator.x - x, spectator.y - y);
  };
  const full = move(1, 0);
  assert.ok(Math.abs(move(0.5, 0) / full - 0.5) < 1e-10);
  assert.ok(Math.abs(move(1, 1) / full - 1) < 1e-10);
  assert.ok(Math.abs(move(1, 0, true) / full - config.runSpeedMultiplier) < 1e-10);
});
