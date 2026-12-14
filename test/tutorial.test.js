const test = require("node:test");
const assert = require("node:assert/strict");
const { Lobbies } = require("../game/lobbies");
const C = require("../game/config");

function createRoom(type, team = "red") {
  const messages = [];
  const lobbies = new Lobbies((name, message) => messages.push({ name, message }));
  lobbies.handle("player", { t: type });
  const room = lobbies.rooms.get(lobbies.members.get("player"));
  if (team !== "red") lobbies.handle("player", { t: "team", team });
  lobbies.handle("player", { t: "start" });
  return { lobbies, room, messages };
}

function assertTutorialLoadout(player) {
  assert.deepEqual(player.guns, { pistol: C.pistolAmmo, smg: C.smgAmmo });
  assert.equal(player.grenades, C.maxGrenades);
  assert.equal(player.hasPad, true);
  assert.equal(player.armor, C.redMaxArmor);
}

test("Red tutorial starts with all equipment and restores it on respawn", () => {
  const { room } = createRoom("host_tutorial");
  const game = room.game;
  const player = game.players.get("player");
  assertTutorialLoadout(player);
  assert.equal(game.availableWeapon(player, "knife"), true);

  player.guns.smg = 1;
  player.grenades = 0;
  player.hasPad = false;
  game.killRed(player);
  game.tickRed(player, 0, player.deadAt + C.respawnMaxSeconds);
  assert.equal(player.alive, true);
  assertTutorialLoadout(player);
});

test("tutorial equipment does not affect normal Reds or the Blue tutorial's Red Bot", () => {
  const normal = createRoom("host_lobby").room.game.players.get("player");
  const bot = createRoom("host_tutorial", "blue").room.game.players.get("Red Bot");
  for (const player of [normal, bot]) {
    assert.deepEqual(player.guns, { pistol: C.pistolAmmo });
    assert.equal(player.grenades, 0);
    assert.equal(player.hasPad, false);
    assert.equal(player.armor, 0);
  }
});

test("tutorial rooms cannot be opened or joined by other players", () => {
  const { lobbies, room, messages } = createRoom("host_tutorial");
  lobbies.handle("other", { t: "join_code", code: room.code });
  assert.equal(lobbies.members.has("other"), false);
  assert.equal(messages.at(-1).message.text, "Tutorial lobbies are solo only.");

  room.game.backToLobby();
  lobbies.handle("player", { t: "lobby_privacy", private: false });
  assert.equal(room.private, true);
  assert.equal(messages.at(-1).message.text, "Tutorial lobbies are solo only.");
  lobbies.handle("other", { t: "join_random" });
  assert.equal(lobbies.members.has("other"), false);
});
