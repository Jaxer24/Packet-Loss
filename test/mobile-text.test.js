const test = require("node:test");
const assert = require("node:assert/strict");
const { Game } = require("../game/game");
const { MouseMinigame } = require("../public/minigames");

test("server sends touch alternatives alongside desktop control notifications", () => {
  const messages = [];
  const game = new Game((name, message) => messages.push({ name, ...message }));
  const player = { name: "red", hasPad: true, x: 10, y: 20 };
  game.usePad(player);
  assert.match(messages[0].text, /Click again/);
  assert.match(messages[0].touchText, /right joystick/);
  game.players.set("blue", { name: "blue", team: "blue" });
  game.toTeam("blue", "Click the radar", "Tap the radar");
  assert.equal(messages[1].text, "Click the radar");
  assert.equal(messages[1].touchText, "Tap the radar");
});

test("minigame start prompt and timeout match the input mode", () => {
  const previous = global.window;
  global.window = { addEventListener() {}, removeEventListener() {} };
  try {
    const labels = [];
    const canvas = {
      width: 400, height: 240,
      getContext: () => ({ clearRect() {}, fillText: (text) => labels.push(text) }),
      addEventListener() {},
      removeEventListener() {},
    };
    const desktop = new MouseMinigame(canvas, "maze", 5, () => {});
    desktop.draw();
    assert.equal(labels.pop(), "CLICK ANYWHERE TO START");
    assert.match(desktop.timeoutReason(), /clicked/);
    desktop.destroy();

    const mobile = new MouseMinigame(canvas, "maze", 5, () => {}, undefined, null, 0, true);
    mobile.draw();
    assert.equal(labels.pop(), "TAP ANYWHERE TO START");
    assert.match(mobile.timeoutReason(), /tapped/);
    mobile.destroy();
  } finally {
    global.window = previous;
  }
});
