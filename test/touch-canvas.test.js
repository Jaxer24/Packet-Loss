const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");

const client = fs.readFileSync(path.join(__dirname, "..", "public", "client.js"), "utf8");

function createClient() {
  const elements = new Map();
  const windowListeners = {};
  const messages = [];
  const timers = new Map();
  let time = 0;
  let nextTimer = 1;
  let inputTick;
  function element(id) {
    if (!elements.has(id)) {
      const listeners = {};
      const classes = new Set();
      elements.set(id, {
        listeners,
        style: {},
        children: [],
        classList: {
          add: (...names) => names.forEach((name) => classes.add(name)),
          remove: (...names) => names.forEach((name) => classes.delete(name)),
          contains: (name) => classes.has(name),
          toggle: (name, force) => {
            const enabled = force === undefined ? !classes.has(name) : force;
            if (enabled) classes.add(name);
            else classes.delete(name);
            return enabled;
          },
        },
        addEventListener: (type, fn) => { (listeners[type] ||= []).push(fn); },
        setAttribute() {},
        setPointerCapture() {},
        getContext: () => ({}),
        getBoundingClientRect: () => ({ left: 0, top: 0, width: 110, height: 110 }),
        appendChild(child) { this.children.push(child); },
        remove() {},
        contains: () => false,
        querySelector: (selector) => ({ outerHTML: selector }),
      });
    }
    return elements.get(id);
  }
  const context = vm.createContext({
    document: {
      body: element("body"),
      getElementById: element,
      createElement: () => element("created"),
      addEventListener() {},
    },
    Image: class {},
    Drawing: { create: () => ({}) },
    CameraVisibility: { createCache() {} },
    matchMedia: () => ({ matches: true }),
    addEventListener: (type, fn) => { (windowListeners[type] ||= []).push(fn); },
    fetch: () => new Promise(() => {}),
    requestAnimationFrame() {},
    setInterval: (fn) => { inputTick = fn; },
    setTimeout: (callback, delay) => {
      const id = nextTimer++;
      timers.set(id, { callback, at: time + delay });
      return id;
    },
    clearTimeout: (id) => timers.delete(id),
    performance: { now: () => 0 },
    innerWidth: 800,
    innerHeight: 400,
    console,
  });
  vm.runInContext(client, context);
  context.messages = messages;
  vm.runInContext(`
    ws = { readyState: 1, send: (data) => messages.push(JSON.parse(data)) };
    map = {
      doors: [{ id: "D1", x: 100, y: 100, w: 20, h: 20 }],
      cameras: [{ id: "C1", x: 300, y: 300 }],
      lasers: [],
      servers: [{ id: "S1", x: 500, y: 500 }],
      redSpawns: [{ x: 20, y: 20 }]
    };
    snap = {
      me: { alive: true, x: 50, y: 50, cur: "pistol", charges: { a: 3 } },
      doors: [{ h: false }], cams: [{ h: false }], lasers: [],
      servers: [{ id: "S1", ex: false }], markers: [], corpses: []
    };
    myTeam = "red";
    cam = { s: 1, ox: 0, oy: 0 };
  `, context);
  function emit(id, type, x, y, pointerId = 1) {
    const target = element(id);
    const event = { type, target, currentTarget: target, pointerType: "touch", pointerId,
      clientX: x, clientY: y, button: 0, preventDefault() {} };
    for (const listener of target.listeners[type] || []) listener(event);
  }
  return {
    context, element, emit, messages, inputTick,
    advance: (ms) => {
      const end = time + ms;
      while (true) {
        const next = [...timers.entries()].sort((a, b) => a[1].at - b[1].at)[0];
        if (!next || next[1].at > end) break;
        time = next[1].at;
        timers.delete(next[0]);
        next[1].callback();
      }
      time = end;
    },
    run: (source) => vm.runInContext(source, context),
    mouseDown: (x, y) => element("cv").listeners.mousedown[0]({ clientX: x, clientY: y, button: 0 }),
  };
}

test("touch notifications, settings controls, and tutorial use mobile wording", () => {
  const c = createClient();
  c.run('renderTeamControls(); onMessage({ t: "event", text: "Press 3", touchText: "Tap Next item" });');
  assert.equal(c.element("teamControlsBody").innerHTML, ".controls-touch");
  assert.equal(c.element("log").children.at(-1).textContent, "Tap Next item");
  c.run('myTeam = "blue"; tutorialStep = 2; renderTutorial();');
  assert.match(c.element("tutorialText").textContent, /^Tap hacked cameras/);
  c.run('$("game").classList.remove("touch-mode"); renderTeamControls(); onMessage({ t: "event", text: "Press 3", touchText: "Tap Next item" });');
  assert.equal(c.element("teamControlsBody").innerHTML, ".controls-art");
  assert.equal(c.element("log").children.at(-1).textContent, "Press 3");
});

test("mobile equipment captions omit keyboard shortcuts while desktop keeps them", () => {
  const c = createClient();
  c.run('snap.me.guns = {}; snap.me.grenades = 2; snap.me.cur = "grenade"; snap.me.charges = { a: 2, m: 2, p: [1, 1] }; updateEquipmentQuick();');
  assert.match(c.element("equipmentQuick").innerHTML, />grenade<\/div>/);
  c.run('$("game").classList.remove("touch-mode"); updateEquipmentQuick();');
  assert.match(c.element("equipmentQuick").innerHTML, />grenade · 3<\/div>/);
});

test("mobile hints identify server, corpse, spectator, and armed EMP controls", () => {
  const c = createClient();
  c.run('lobby = { phase: "playing" }; snap.left = 300; snap.me.guns = {}; snap.me.charges = { a: 2, m: 2, p: [1, 1] }; snap.servers[0].p = 0; updateHud();');
  assert.match(c.element("hint").textContent, /^Tap a device or server/);
  c.run('snap.me.x = 500; snap.me.y = 500; updateHud();');
  assert.equal(c.element("hint").textContent, "Tap S1 to start extraction.");
  c.run('snap.me.x = 50; snap.me.y = 50; snap.corpses = [{ k: "guard", x: 50, y: 50, tag: true }]; updateHud();');
  assert.match(c.element("hint").textContent, /^Tap Action/);
  c.run('myTeam = "spectator"; redRadar = true; updateHud();');
  assert.match(c.element("hint").textContent, /Tap Radar to close/);
  c.run('myTeam = "blue"; snap.me = { possessed: false, charges: { a: 2, m: 2, p: [1, 1] } }; bluePlacement = "emp"; updateHud();');
  assert.match(c.element("hint").textContent, /Tap the radar to place the EMP/);
});

test("the info card hides after five seconds without being reset by unchanged text", () => {
  const c = createClient();
  const hint = c.element("hint");
  c.run('setHint("First hint")');
  assert.equal(hint.classList.contains("hidden"), false);
  c.advance(3000);
  c.run('setHint("First hint")');
  c.advance(1999);
  assert.equal(hint.classList.contains("hidden"), false);
  c.advance(1);
  assert.equal(hint.classList.contains("hidden"), true);
  c.run('setHint("First hint")');
  assert.equal(hint.classList.contains("hidden"), true);
});

test("a changed or reset info card starts a fresh five-second timer", () => {
  const c = createClient();
  const hint = c.element("hint");
  c.run('setHint("First hint")');
  c.advance(4000);
  c.run('setHint("Second hint")');
  c.advance(1000);
  assert.equal(hint.classList.contains("hidden"), false);
  c.advance(4000);
  assert.equal(hint.classList.contains("hidden"), true);
  c.run('setHint(""); setHint("Second hint")');
  assert.equal(hint.classList.contains("hidden"), false);
  c.advance(5000);
  assert.equal(hint.classList.contains("hidden"), true);
});

test("touching or dragging the game aims without firing or using equipment", () => {
  const c = createClient();
  c.run('snap.me.cur = "pad"');
  c.emit("cv", "pointerdown", 50, 50);
  c.emit("cv", "pointermove", 110, 110);
  c.inputTick();
  assert.equal(c.messages.at(-1).fire, false);
  assert.equal(c.messages.at(-1).ax, 110);
  c.emit("cv", "pointerup", 110, 110);
  assert.equal(c.messages.filter((m) => m.t === "act").length, 0);

  c.emit("cv", "pointerdown", 110, 110);
  c.emit("cv", "pointercancel", 110, 110);
  c.emit("cv", "pointerdown", 110, 110);
  c.emit("cv", "pointermove", 140, 110);
  c.emit("cv", "pointermove", 110, 110);
  c.emit("cv", "pointerup", 110, 110);
  assert.equal(c.messages.filter((m) => m.t === "act").length, 0);
});

test("tapping devices and servers directly sends the appropriate Red and Blue actions", () => {
  const c = createClient();
  const tap = (x, y) => {
    c.emit("cv", "pointerdown", x, y);
    c.emit("cv", "pointerup", x, y);
  };
  tap(110, 110);
  tap(500, 500);
  assert.deepEqual(c.messages.map((m) => [m.a, m.id]), [["hack", "D1"], ["server_start", "S1"]]);
  c.run('myTeam = "blue"; snap.me = { possessed: true, view: "shooter", guard: { cur: "pistol" } }; snap.doors[0].h = true;');
  tap(110, 110);
  assert.equal(c.messages.at(-1).a, "door");
  assert.equal(c.messages.at(-1).id, "D1");
});

test("tapping a target without charges displays feedback", () => {
  const c = createClient();
  c.run("snap.me.charges.a = 0");
  c.emit("cv", "pointerdown", 110, 110);
  c.emit("cv", "pointerup", 110, 110);
  assert.equal(c.messages.length, 0);
  assert.equal(c.element("log").children[0].textContent, "No hack charges available.");
});

test("radar taps work while dragging and pinching do not trigger hacks", () => {
  const c = createClient();
  c.run('redRadar = true; radarView = { s: 1, s0: 1, ox: 0, oy: 0 };');
  c.emit("cv", "pointerdown", 110, 110);
  c.emit("cv", "pointerup", 110, 110);
  assert.equal(c.messages.at(-1).a, "hack");
  c.messages.length = 0;
  c.emit("cv", "pointerdown", 110, 110);
  c.emit("cv", "pointermove", 140, 110);
  c.emit("cv", "pointerup", 140, 110);
  c.emit("cv", "pointerdown", 110, 110);
  c.emit("cv", "pointerdown", 150, 110, 2);
  c.emit("cv", "pointermove", 170, 110, 2);
  c.emit("cv", "pointerup", 170, 110, 2);
  c.emit("cv", "pointerup", 110, 110);
  assert.equal(c.messages.length, 0);
  c.run('myTeam = "blue"; snap.me = { possessed: false }; snap.doors[0].h = true; radarView = { s: 1, s0: 1, ox: 0, oy: 0 };');
  c.emit("cv", "pointerdown", 110, 110);
  c.emit("cv", "pointerup", 110, 110);
  assert.equal(c.messages.at(-1).a, "door");
});

test("aim joystick and desktop mouse still fire", () => {
  const c = createClient();
  c.emit("touchAimJoystick", "pointerdown", 110, 55, 2);
  c.inputTick();
  assert.equal(c.messages.at(-1).fire, true);
  c.emit("cv", "pointerdown", 50, 50, 1);
  c.inputTick();
  assert.equal(c.messages.at(-1).fire, true);
  c.emit("cv", "pointerup", 50, 50, 1);
  c.emit("touchAimJoystick", "pointerup", 110, 55, 2);
  c.mouseDown(50, 50);
  c.inputTick();
  assert.equal(c.messages.at(-1).fire, true);
});

test("the aim joystick still uses the teleport pad once per push", () => {
  const c = createClient();
  c.run('snap.me.cur = "pad"');
  c.emit("touchAimJoystick", "pointerdown", 110, 55, 2);
  c.emit("touchAimJoystick", "pointermove", 110, 55, 2);
  assert.deepEqual(c.messages.map((m) => m.a), ["use_equipped"]);
  c.emit("touchAimJoystick", "pointerup", 110, 55, 2);
  c.emit("touchAimJoystick", "pointerdown", 110, 55, 2);
  assert.deepEqual(c.messages.map((m) => m.a), ["use_equipped", "use_equipped"]);
});

test("movement joystick scales walking speed and runs only at full extension", () => {
  const c = createClient();
  c.emit("touchJoystick", "pointerdown", 55, 55);
  c.inputTick();
  assert.equal(c.messages.at(-1).mx, 0);
  assert.equal(c.messages.at(-1).run, false);

  c.emit("touchJoystick", "pointermove", 74.8, 55);
  c.inputTick();
  assert.ok(Math.abs(c.messages.at(-1).mx - 0.5) < 1e-10);
  assert.equal(c.messages.at(-1).run, false);

  c.emit("touchJoystick", "pointermove", 96.8, 55);
  c.inputTick();
  assert.equal(c.messages.at(-1).mx, 1);
  assert.equal(c.messages.at(-1).run, false);

  c.emit("touchJoystick", "pointermove", 99, 55);
  c.inputTick();
  assert.equal(c.messages.at(-1).mx, 1);
  assert.equal(c.messages.at(-1).run, true);

  c.emit("touchJoystick", "pointercancel", 99, 55);
  c.inputTick();
  assert.equal(c.messages.at(-1).mx, 0);
  assert.equal(c.messages.at(-1).run, false);
});

test("diagonal touch movement and extraction keep proportional speed", () => {
  const c = createClient();
  c.run('minigame = { purpose: "extraction" }');
  const diagonal = 19.8 / Math.SQRT2;
  c.emit("touchJoystick", "pointerdown", 55 + diagonal, 55 + diagonal);
  c.inputTick();
  assert.ok(Math.abs(Math.hypot(c.messages.at(-1).mx, c.messages.at(-1).my) - 0.5) < 1e-10);
  assert.equal(c.messages.at(-1).run, false);
  c.run('keys.ShiftLeft = true');
  c.inputTick();
  assert.equal(c.messages.at(-1).run, true);
  c.run('keys.ShiftLeft = false');
  const edge = 44 / Math.SQRT2;
  c.emit("touchJoystick", "pointermove", 55 + edge, 55 + edge);
  c.inputTick();
  assert.ok(Math.abs(Math.hypot(c.messages.at(-1).mx, c.messages.at(-1).my) - 1) < 1e-10);
  assert.equal(c.messages.at(-1).run, true);
  c.emit("touchJoystick", "pointerup", 55 + edge, 55 + edge);
  c.inputTick();
  assert.equal(c.messages.at(-1).run, false);
});
