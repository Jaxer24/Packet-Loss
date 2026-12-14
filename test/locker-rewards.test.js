const test = require("node:test");
const assert = require("node:assert/strict");
const { Game } = require("../game/game");
const C = require("../game/config");

test("a locker stays available when only ammo or health is missing", () => {
  const game = new Game(() => {});
  game.connect("red");
  game.startMatch();
  const red = game.players.get("red");
  Object.assign(red, {
    hp: C.redHp - 2,
    armor: C.redMaxArmor,
    grenades: C.maxGrenades,
    hasPad: true,
    guns: { pistol: 0, smg: C.smgAmmo },
  });
  const locker = { readyAt: 0 };
  game.openLocker(red, locker);
  assert.equal(red.guns.pistol, 0);
  assert.equal(red.hp, C.redHp - 2);
  assert.equal(locker.readyAt, 0);
});

test("armor remains an eligible locker reward rather than healing health", () => {
  const game = new Game(() => {});
  game.connect("red");
  game.startMatch();
  const red = game.players.get("red");
  Object.assign(red, {
    hp: C.redHp - 2,
    armor: 0,
    grenades: C.maxGrenades,
    hasPad: true,
    guns: { pistol: 0, smg: C.smgAmmo },
  });
  const locker = { readyAt: 0 };
  game.openLocker(red, locker);
  assert.equal(red.armor, 5);
  assert.equal(red.hp, C.redHp - 2);
  assert.equal(red.guns.pistol, 0);
  assert.equal(locker.readyAt, game.t + C.lockerRestockSeconds);
});
