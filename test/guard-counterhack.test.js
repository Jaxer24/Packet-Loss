const test = require("node:test");
const assert = require("node:assert/strict");
const { Game } = require("../game/game");

function setup() {
  const messages = [];
  const game = new Game((name, message) => messages.push({ name, ...message }));
  game.connect("Red");
  game.connect("Blue");
  game.startMatch();
  const blue = game.players.get("Blue");
  const server = game.servers[0];
  const guard = game.guards[0];
  server.extractor = "Red";
  server.extractionId = "session";
  game.players.get("Red").extraction = { server: server.id, sessionId: "session" };
  return { game, blue, server, guard, messages };
}

test("a possessed guard can counter devices and start a server challenge", () => {
  const { game, blue, server, guard, messages } = setup();
  game.blueAct(blue, { a: "possess", id: guard.markerId });
  const camera = game.cams[0];
  camera.hacked = true;
  game.blueAct(blue, { a: "camera", id: camera.id });
  assert.equal(camera.hacked, false);

  game.blueAct(blue, { a: "counter", id: server.id });
  assert.equal(blue.counter.guardId, guard.id);
  assert.ok(messages.some((message) => message.name === "Blue" &&
    message.t === "minigame" && message.purpose === "counterhack"));
});

test("losing a guard interrupts its counterhack and prevents late success", () => {
  const { game, blue, server, guard, messages } = setup();
  game.blueAct(blue, { a: "possess", id: guard.markerId });
  game.blueAct(blue, { a: "counter", id: server.id });
  const attempt = blue.counter.id;
  game.killGuard(guard);
  assert.equal(blue.counter, null);
  assert.ok(messages.some((message) => message.t === "minigame_cancel" && message.id === attempt));
  game.blueAct(blue, { a: "cm_result", id: attempt, ok: true });
  assert.equal(server.extractor, "Red");
});

test("a guard can move but cannot fire during a counterhack", () => {
  const { game, blue, server, guard } = setup();
  game.blueAct(blue, { a: "possess", id: guard.markerId });
  game.blueAct(blue, { a: "counter", id: server.id });
  guard.input = { mx: 1, my: 0, ax: guard.x + 10, ay: guard.y, fire: true };
  let moved = false;
  let fired = false;
  game.steer = () => { moved = true; };
  game.collectLockers = () => {};
  game.fire = () => { fired = true; };
  game.tickPossessed(guard, 1 / 30, game.t);
  assert.equal(moved, true);
  assert.equal(fired, false);
});

test("radar counterhacks do not require a possessed guard", () => {
  const { game, blue, server } = setup();
  game.blueAct(blue, { a: "counter", id: server.id });
  assert.ok(blue.counter);
  assert.equal(blue.counter.guardId, null);
});
