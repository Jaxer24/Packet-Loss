const test = require("node:test");
const assert = require("node:assert/strict");
const { Game } = require("../game/game");
const C = require("../game/config");

function setup() {
  const game = new Game(() => {});
  game.connect("red");
  game.startMatch();
  game.t = 100;
  return { game, red: game.players.get("red"), guard: game.guards[0] };
}

test("reds regenerate gradually after eight seconds and each hit restarts the delay", () => {
  const { game, red } = setup();
  game.damage(red, 3);
  game.tickRed(red, 1, 108);
  assert.equal(red.hp, C.redHp - 3);
  game.tickRed(red, 1, 108.25);
  assert.equal(red.hp, C.redHp - 2.75);
  red.armor = 5;
  game.t = 109;
  game.damage(red, 2);
  assert.equal(red.armor, 3);
  game.tickRed(red, 1, 117);
  assert.equal(red.hp, C.redHp - 2.75);
  game.tickRed(red, 1, 118);
  assert.equal(red.hp, C.redHp - 1.75);
  game.regenerateHealth(red, C.redHp, 100, 218);
  assert.equal(red.hp, C.redHp);
  assert.equal(red.armor, 3);
});

test("both autonomous and possessed guards regenerate, but dead guards do not", () => {
  const { game, guard } = setup();
  game.damage(guard, 3);
  game.tickGuard(guard, 1, 109);
  assert.equal(guard.hp, C.guardHp - 2);
  guard.possessedBy = "blue";
  game.tickPossessed = () => {};
  game.tickGuard(guard, 1, 110);
  assert.equal(guard.hp, C.guardHp - 1);
  guard.alive = false;
  guard.respawnAt = 200;
  game.tickGuard(guard, 1, 111);
  assert.equal(guard.hp, C.guardHp - 1);
  game.tickGuard(guard, 1, 200);
  assert.equal(guard.hp, C.guardHp);
  assert.equal(guard.lastDamageAt, null);
});

test("dead reds do not regenerate and respawn clears their damage timer", () => {
  const { game, red } = setup();
  game.damage(red, C.redHp);
  game.tickRed(red, 1, 109);
  assert.equal(red.hp, 0);
  game.initRed(red, 0);
  assert.equal(red.hp, C.redHp);
  assert.equal(red.lastDamageAt, null);
});
