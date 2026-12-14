const test = require("node:test");
const assert = require("node:assert/strict");
const { Game } = require("../game/game");

test("pistol fire is silent while SMG fire still alerts guards and marks the shot", () => {
  const game = new Game(() => {});
  game.connect("red");
  game.startMatch();
  const red = game.players.get("red");
  const guard = game.guards[0];
  game.guards = [guard];
  game.wallSegBlocked = () => false;
  game.closedDoorRects = () => [];
  red.x = guard.x - 35;
  red.y = guard.y;
  red.input.ax = red.x + 100;
  red.input.ay = red.y;
  red.cur = "pistol";
  red.nextShot = 0;
  guard.state = "patrol";
  game.pings = [];
  game.fire(red, game.t);
  assert.equal(guard.state, "patrol");
  assert.equal(game.pings.length, 0);
  assert.equal(game.bullets.length, 1);
  const health = guard.hp;
  game.tickProjectiles(0.1, game.t);
  assert.ok(guard.hp < health);
  assert.equal(guard.state, "patrol");

  red.cur = "smg";
  red.guns.smg = 10;
  red.nextShot = 0;
  game.fire(red, game.t);
  assert.equal(guard.state, "investigate");
  assert.ok(game.pings.some((ping) => ping.kind === "shot"));
  assert.equal(game.bullets.length, 1);
});
