const test = require("node:test");
const assert = require("node:assert/strict");
const { Game } = require("../game/game");

function setup(hardMode) {
  const game = new Game(() => {});
  game.connect("red");
  game.startMatch();
  game.hardMode = hardMode;
  const red = game.players.get("red");
  const server = game.servers[0];
  const [near, far, chasing, possessed] = game.guards;
  game.guards = [near, far, chasing, possessed];
  red.x = server.x;
  red.y = server.y;
  Object.assign(near, { x: server.x + 100, y: server.y, state: "patrol" });
  Object.assign(far, { x: server.x + 1000, y: server.y, state: "patrol" });
  Object.assign(chasing, { x: server.x + 200, y: server.y, state: "chase" });
  Object.assign(possessed, { x: server.x + 200, y: server.y, state: "patrol", possessedBy: "blue" });
  game.act(red, { a: "server_start", id: server.id });
  return { game, red, server, near, far, chasing, possessed };
}

test("normal extraction alerts nearby guards once, not when minigames start", () => {
  const { game, red, server, near, far, chasing, possessed } = setup(false);
  assert.equal(near.state, "investigate");
  assert.deepEqual(near.target, { x: server.x, y: server.y });
  assert.equal(far.state, "patrol");
  assert.equal(chasing.state, "chase");
  assert.equal(possessed.state, "patrol");

  red.x += 40;
  for (let i = 0; i < 2; i++) {
    if (i) game.startServerChallenge(red);
    game.act(red, { a: "server_ready", id: red.extraction.challengeId });
    assert.equal(red.extraction.readyAt, game.t);
    assert.deepEqual(near.target, { x: server.x, y: server.y });
    assert.equal(far.state, "patrol");
    assert.equal(chasing.state, "chase");
    assert.equal(possessed.state, "patrol");
  }
});

test("hard mode still alerts guards across the map when each minigame starts", () => {
  const { game, red, far, chasing, possessed } = setup(true);
  for (let i = 0; i < 2; i++) {
    far.state = "patrol";
    chasing.state = "chase";
    red.x += 40;
    if (i) game.startServerChallenge(red);
    game.act(red, { a: "server_ready", id: red.extraction.challengeId });
    assert.equal(red.extraction.readyAt, game.t);
    assert.equal(far.state, "investigate");
    assert.deepEqual(far.target, { x: red.x, y: red.y });
    assert.equal(chasing.state, "chase");
    assert.equal(possessed.state, "patrol");
  }
});
