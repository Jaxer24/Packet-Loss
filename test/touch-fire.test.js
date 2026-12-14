const test = require("node:test");
const assert = require("node:assert/strict");
const { Game } = require("../game/game");

function setup() {
  const game = new Game(() => {});
  game.connect("red");
  game.connect("blue");
  game.startMatch();
  const red = game.players.get("red");
  const blue = game.players.get("blue");
  const guard = game.guards[0];
  guard.possessedBy = blue.name;
  blue.possessed = guard.id;
  return { game, red, blue, guard };
}

function input(game, player, fire, extra = {}) {
  game.handle(player.name, {
    t: "input", mx: 0, my: 0, ax: 500, ay: 500, fire, ...extra,
  });
}

test("immediate touch fire shoots on receipt and still respects the weapon cooldown", () => {
  const { game, red } = setup();
  input(game, red, true);
  assert.equal(game.bullets.length, 0);
  input(game, red, false);
  input(game, red, true, { fireNow: true });
  assert.equal(game.bullets.length, 1);
  assert.equal(red.guns.pistol, 6);
  game.tickRed(red, 0, game.t);
  assert.equal(game.bullets.length, 1);
  input(game, red, false);
  input(game, red, true, { fireNow: true });
  assert.equal(game.bullets.length, 1);
  game.t += 1;
  input(game, red, false);
  input(game, red, true, { fireNow: true });
  assert.equal(game.bullets.length, 2);
});

test("immediate fire works for possessed guards but not during minigames or reloads", () => {
  const { game, red, blue, guard } = setup();
  input(game, blue, true, { fireNow: true });
  assert.equal(game.bullets.length, 1);
  assert.equal(game.bullets[0].owner, guard.id);
  assert.equal(guard.input, blue.input);
  input(game, blue, false);
  blue.counter = {};
  game.t += 1;
  input(game, blue, true, { fireNow: true });
  assert.equal(game.bullets.length, 1);

  red.extraction = {};
  input(game, red, true, { fireNow: true });
  assert.equal(game.bullets.length, 1);
  red.extraction = null;
  red.reloading = "pistol";
  input(game, red, false);
  input(game, red, true, { fireNow: true });
  assert.equal(game.bullets.length, 1);
});
