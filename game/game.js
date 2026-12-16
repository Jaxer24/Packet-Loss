// Packet Loss - authoritative game logic.
// The server owns ALL game state. Clients only send inputs.
// and receive snapshots filtered by what each player's role is allowed to know.
// Times such as `this.t` and `nextShot` are in seconds, not milliseconds.
// `dt` is the fixed duration of one simulation tick, also in seconds.

const C = require("./config");
const M = require("./map");
const { tickRedBot } = require("./red-bot");
const { useCharge, chargeStatus, teamChargePool } = require("./charge-pool");
const { weaponRecoil } = require("./recoil");
const {
  dist,
  angleDiff,
  pushOutOfRect,
  segHitsRect,
  distPointToSegment,
} = require("./geom");

const RADIUS = C.playerRadius;
const KNIFE_RANGE = 52;
const KNIFE_HALF_ANGLE = 0.9;
const KNIFE_COOLDOWN_SECONDS = 0.5;
const KNIFE_EFFECT_SECONDS = 0.25;
const MINIGAMES = ["flappy", "maze", "meteors", "pacman", "routing", "orbit", "scanner"];
const EASY_MINIGAMES = ["flappy", "meteors", "routing", "scanner"];
const FINISH_MINIGAMES = new Set(["maze", "pacman", "routing"]);
// Tunable rules per lobby difficulty. Normal and hard share these values; hard also enables
// recoil, extractor tracking and scaling minigames elsewhere.
const NORMAL_RULES = {
  guardDamage: 0.8, playerDamage: 1, serverHackSeconds: C.serverHackSeconds,
  hackRechargeSeconds: C.remoteHackRechargeSeconds, guardSightRange: C.guardSightRange,
  guardFovDegrees: C.guardFovDegrees, guardLostSightSeconds: C.guardLostSightSeconds,
  guardInvestigationSeconds: C.guardInvestigationSeconds, regenDelaySeconds: C.healthRegenDelaySeconds,
  regenPerSecond: C.healthRegenPerSecond, counterhackKeep: C.counterhackProgressMultiplier,
  guardFireInterval: 0.35, guardSpread: 0.2, invulnSeconds: 0,
};
const DIFFICULTY_RULES = {
  easy: {
    ...NORMAL_RULES, guardDamage: 0.5, playerDamage: 1.5, serverHackSeconds: 10,
    hackRechargeSeconds: 5, guardSightRange: 280, guardFovDegrees: 70, guardLostSightSeconds: 6,
    guardInvestigationSeconds: 5, regenDelaySeconds: 3, regenPerSecond: 2.5, counterhackKeep: 0.8,
    guardFireInterval: 0.7, guardSpread: 0.45, invulnSeconds: 0.4,
  },
  normal: NORMAL_RULES,
  hard: { ...NORMAL_RULES, guardDamage: 1 },
};
const EQUIPMENT_ACTIONS = new Set(["reload", "knife", "weapon_cycle", "weapon_select", "use_equipped", "use_pad"]);
const randomMinigame = (difficulty) => {
  const games = difficulty === "easy" ? EASY_MINIGAMES : MINIGAMES;
  return games[Math.floor(Math.random() * games.length)];
};
const GUNS = {
  pistol: { capacity: C.pistolAmmo, cd: 0.35, spread: 0, dmg: C.pistolDamage },
  smg: { capacity: C.smgAmmo, cd: 0.09, spread: 0, dmg: C.smgDamage },
};
const nowSec = () => Date.now() / 1000;
const rid = () => Math.random().toString(36).slice(2, 7);
const num = (v, lo, hi) => (Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : 0);
const shuffle = (a) => {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};

class Game {
  // send(username, messageObject) is provided by server.js and writes to that user's sockets
  constructor(send, { tutorial = false } = {}) {
    this.send = send;
    this.tutorial = tutorial;
    this.players = new Map(); // username -> player
    this.phase = "lobby"; // lobby | playing | ended
    this.result = null;
    this.t = nowSec();
    this.host = null;
    this.difficulty = tutorial ? "easy" : "normal";
  }

  // =============== LOBBY ===============
  // A reconnect keeps the existing player and team; someone joining mid-match spectates.
  connect(name) {
    let p = this.players.get(name);
    if (!p) {
      const reds = [...this.players.values()].filter((x) => x.team === "red").length;
      const blues = [...this.players.values()].filter((x) => x.team === "blue").length;
      p = {
        name,
        team: this.phase === "lobby" ? (reds <= blues ? "red" : "blue") : "spectator",
      };
      this.players.set(name, p);
      if (p.team === "spectator") {
        p.x = M.WORLD.w / 2;
        p.y = M.WORLD.h / 2;
        p.input = { mx: 0, my: 0, ax: 0, ay: 0, fire: false, use: false, dispose: false };
      }
    }
    p.connected = true;
    if (!this.host) this.host = name;
    this.broadcastLobby();
    if (this.phase !== "lobby") {
      this.sendInit(p);
    }
  }

  disconnect(name) {
    const p = this.players.get(name);
    if (!p) {
      return;
    }
    p.connected = false;
    this.stopServerExtraction(p);
    if (p.input) {
      p.input = { ...p.input, mx: 0, my: 0, fire: false, use: false, dispose: false };
    }
    if (p.possessed && this.guards) this.releaseGuard(p);
    p.respawnGame = null;
    p.counter = null;
    if (this.phase === "lobby") {
      this.players.delete(name);
    }
    if (this.host === name) {
      this.host = [...this.players.values()].find((player) => player.connected && !player.bot)?.name || null;
    }
    this.broadcastLobby();
  }

  hostName() {
    return this.host;
  }

  lobbyMsg() {
    return {
      t: "lobby",
      phase: this.phase,
      result: this.result,
      host: this.hostName(),
      hardMode: this.hardMode,
      difficulty: this.difficulty,
      players: [...this.players.values()].map((p) => ({
        name: p.name,
        team: p.team,
        connected: !!p.connected,
      })),
    };
  }

  broadcastLobby() {
    const msg = this.lobbyMsg();
    for (const p of this.players.values()) {
      this.send(p.name, msg);
    }
  }

  toTeam(team, text, touchText) {
    const message = { t: "event", text };
    if (touchText) message.touchText = touchText;
    for (const p of this.players.values()) {
      if (p.team === team) {
        this.send(p.name, message);
      }
    }
  }
  toAll(text) {
    for (const p of this.players.values()) {
      this.send(p.name, { t: "event", text });
    }
  }
  toPlayer(p, text, touchText) {
    const message = { t: "event", text };
    if (touchText) message.touchText = touchText;
    this.send(p.name, message);
  }

  // =============== MATCH SETUP ===============
  // Reset the map and all match-only state. A solo Blue team gets an AI Red opponent.
  startMatch() {
    const t = (this.t = nowSec());
    this.phase = "playing";
    this.result = null;
    this.wallState = null;
    this.wallBlasts = [];
    this.craters = [];
    this.startedAt = t;
    this.endAt = t + C.matchSeconds;
    const list = [...this.players.values()].filter(
      (p) => p.team === "red" || p.team === "blue",
    );
    const reds = list.filter((p) => p.team === "red");
    const blues = list.filter((p) => p.team === "blue");
    if (!reds.length && blues.length) {
      const bot = { name: "Red Bot", team: "red", connected: true, bot: true };
      this.players.set(bot.name, bot);
      reds.push(bot);
      list.push(bot);
    }

    this.servers = M.servers.map((s) => ({
      id: s.id,
      x: s.x,
      y: s.y,
      progress: 0,
      done: false,
      extractor: null,
      counterUsed: false,
      counterBy: null,
      lockoutUntil: 0,
      counterCooldownUntil: 0,
      extractionId: null,
    }));
    this.doors = M.doors.map((d) => ({
      ...d,
      open: false,
    }));
    this.lasers = M.lasers.map((l) => ({
      ...l,
      hacked: false,
      beam: l.axis === "x" ? l.x : l.y,
    }));
    this.cams = M.cameras.map((c, i) => ({
      ...c,
      base: c.angle,
      hacked: false,
      phase: i * 1.7,
      seen: [],
    }));
    this.lockers = M.lockers.map((l) => ({ ...l, readyAt: 0 }));
    this.corpses = [];
    this.bullets = [];
    this.fxSeq = 0;
    this.knifeSwings = [];
    this.grenades = [];
    this.pings = [];
    this.emps = [];
    this.alertPool = { max: 3, cds: [], recharge: C.alertCooldownSeconds };
    this.latestManualAlert = null;
    this.manualAlertSequence = 0;
    this.empCdUntil = 0;
    this.lightsOffUntil = 0;
    this.lightsCdUntil = 0;
    this.nextShift = t + C.guardRouteShiftSeconds;
    this.redPool = teamChargePool(
      C.remoteHackCharges, reds.length, C.teamChargeMultiplier, this.rules.hackRechargeSeconds,
    );
    this.bluePool = teamChargePool(
      C.blueSecurityCharges, blues.length, C.teamChargeMultiplier, C.blueSecurityRechargeSeconds,
    );

    const guardCount = C.guardCountByRedPlayers[Math.min(3, reds.length)] || 5;
    const routeOrder = shuffle(M.routes.map((_, i) => i));
    this.guards = [];
    for (let i = 0; i < guardCount; i++) {
      this.guards.push(this.makeGuard(i, routeOrder[i % routeOrder.length]));
    }

    for (const p of list) {
      p.input = {
        mx: 0,
        my: 0,
        ax: 0,
        ay: 0,
        fire: false,
        use: false,
        dispose: false,
      };
      p.vx = 0;
      p.vy = 0;
      p.aim = 0;
      if (p.team === "red") {
        this.initRed(p, Math.floor(Math.random() * M.redSpawns.length));
      } else {
        p.view = "radar";
        p.possessed = null;
        p.possessCdUntil = 0;
        p.counter = null;
      }
    }
    for (const p of this.players.values()) {
      if (p.team === "spectator") {
        p.input = { mx: 0, my: 0, ax: 0, ay: 0, fire: false, use: false, dispose: false };
      }
    }
    for (const p of this.players.values()) {
      if (!p.bot) this.sendInit(p);
    }
    this.broadcastLobby();
  }

  // Used for both the initial spawn and a fresh respawn.
  initRed(p, spawnIndex) {
    const sp = M.redSpawns[spawnIndex] || M.redSpawns[0];
    Object.assign(p, {
      kind: "red",
      x: sp.x,
      y: sp.y,
      vx: 0,
      vy: 0,
      hp: C.redHp,
      lastDamageAt: null,
      armor: C.redMaxArmor,
      alive: true,
      guns: { pistol: C.pistolAmmo },
      grenades: 0,
      cur: "pistol",
      nextShot: 0,
      reloadAt: 0,
      reloading: null,
      disguise: null,
      markerId: null,
      pad: null,
      hasPad: false,
      deadAt: 0,
      respawnGame: null,
      extraction: null,
      laserHitAt: 0,
      disposing: null,
    });
    if (this.tutorial && !p.bot) {
      p.guns.smg = C.smgAmmo;
      p.grenades = C.maxGrenades;
      p.armor = C.redMaxArmor;
      p.hasPad = true;
    }
    if (p.bot) {
      p.botThreat = null;
      p.botFleeUntil = 0;
      p.botRepathAt = 0;
      p.botPath = [];
      p.botPathTarget = null;
    }
  }

  makeGuard(index, routeId) {
    const route = M.routes[routeId];
    return {
      kind: "guard",
      id: "g" + index,
      idx: index,
      markerId: rid(),
      routeId,
      route,
      routeIdx: 1,
      x: route[0].x,
      y: route[0].y,
      vx: 0,
      vy: 0,
      hp: C.guardHp,
      lastDamageAt: null,
      armor: 0,
      alive: true,
      respawnAt: 0,
      state: "patrol",
      target: null,
      until: 0,
      lastSeen: 0,
      extractionTarget: null,
      path: [],
      repathAt: 0,
      angle: 0,
      nextShot: 0,
      reloadAt: 0,
      reloading: null,
      possessedBy: null,
      input: null,
      alertPriority: -1,
      guns: { pistol: C.pistolAmmo, smg: C.smgAmmo },
      grenades: 0,
      hasPad: false,
      pad: null,
      cur: "smg",
      aim: 0,
    };
  }

  // Send the map and settings at match start or reconnect; live state arrives in snapshots.
  sendInit(p) {
    this.send(p.name, {
      t: "init",
      map: M.clientMap,
      team: p.team,
      returnTeam: p.returnTeam || null,
      name: p.name,
      matchSeconds: C.matchSeconds,
      cfg: {
        litRadius: C.visionRadiusLit,
        darkRadius: C.visionRadiusDark,
        coneRange: C.visionConeRange,
        coneDeg: C.visionConeDegrees,
        serverHackSeconds: this.rules.serverHackSeconds,
        respawnMax: C.respawnMaxSeconds,
        disposeSeconds: C.corpseDisposeSeconds,
        playerRadius: C.playerRadius,
        redHp: C.redHp,
        guardHp: C.guardHp,
        guardFovDegrees: this.rules.guardFovDegrees,
        maxArmor: C.redMaxArmor,
        grenadeRadius: C.grenadeRadius,
        pistolAmmo: C.pistolAmmo,
        smgAmmo: C.smgAmmo,
      },
    });
  }

  // =============== INCOMING MESSAGES ===============
  // Validate phase and role before applying client input or actions.
  handle(name, msg) {
    const p = this.players.get(name);
    if (!p || !msg || typeof msg.t !== "string") {
      return;
    }
    if (
      msg.t === "team" &&
      this.phase === "lobby" &&
      (msg.team === "red" || msg.team === "blue")
    ) {
      p.team = msg.team;
      this.broadcastLobby();
    } else if (msg.t === "spectator_mode" && this.phase === "playing" && typeof msg.enabled === "boolean") {
      this.setSpectatorMode(p, msg.enabled);
    } else if (msg.t === "hard_mode" && !this.tutorial &&
        this.phase === "lobby" && name === this.hostName() &&
        typeof msg.enabled === "boolean") {
      this.difficulty = msg.enabled ? "hard" : "normal";
      this.broadcastLobby();
    } else if (msg.t === "difficulty" && this.phase === "lobby" && name === this.hostName() &&
        !this.tutorial &&
        Object.hasOwn(DIFFICULTY_RULES, msg.level)) {
      this.difficulty = msg.level;
      this.broadcastLobby();
    } else if (msg.t === "start" && this.phase === "lobby" && name === this.hostName()) {
      const n = [...this.players.values()].filter(
        (x) => x.team === "red" || x.team === "blue",
      ).length;
      if (n < 1) {
        return this.toPlayer(p, "Need at least one player on a team.");
      }
      this.startMatch();
    } else if (msg.t === "lobby" && this.phase === "ended" && name === this.hostName()) {
      this.backToLobby();
    } else if (msg.t === "input" && this.phase === "playing" && p.input) {
      const wasFiring = p.input.fire;
      p.input = {
        mx: num(msg.mx, -1, 1),
        my: num(msg.my, -1, 1),
        ax: num(msg.ax, -1e5, 1e5),
        ay: num(msg.ay, -1e5, 1e5),
        fire: !!msg.fire,
        use: !!msg.use,
        dispose: !!msg.dispose,
        run: !!msg.run,
      };
      if (msg.fireNow === true && !wasFiring && p.input.fire) {
        const entity = p.team === "red" && p.alive && !p.extraction ? p
          : p.team === "blue" && p.possessed && !p.counter
            ? this.guards.find((guard) => guard.id === p.possessed && guard.alive && guard.possessedBy === p.name)
            : null;
        if (entity && !entity.reloading && entity.cur !== "pad") {
          entity.input = p.input;
          this.fire(entity, this.t);
        }
      }
    } else if (msg.t === "spectator_teleport" && this.phase === "playing" && p.team === "spectator" &&
        Number.isFinite(msg.x) && Number.isFinite(msg.y)) {
      p.x = Math.max(0, Math.min(M.WORLD.w, msg.x));
      p.y = Math.max(0, Math.min(M.WORLD.h, msg.y));
    } else if (msg.t === "act" && this.phase === "playing" && p.team !== "spectator") {
      this.act(p, msg);
    }
  }

  backToLobby() {
    this.phase = "lobby";
    this.result = null;
    for (const [name, p] of [...this.players]) {
      if (!p.connected || p.bot) {
        this.players.delete(name);
      } else if (p.team === "spectator" && p.returnTeam) {
        p.team = p.returnTeam;
        p.returnTeam = null;
      }
    }
    this.broadcastLobby();
  }

  // Leaving a team cancels its ongoing actions; returning restores the original team.
  setSpectatorMode(p, enabled) {
    if (enabled && (p.team === "red" || p.team === "blue")) {
      const previousTeam = p.team;
      const guard = p.possessed && this.guards.find((g) => g.id === p.possessed);
      const x = guard ? guard.x : previousTeam === "red" ? p.x : M.WORLD.w / 2;
      const y = guard ? guard.y : previousTeam === "red" ? p.y : M.WORLD.h / 2;
      this.stopServerExtraction(p, "Extraction stopped because you entered spectator mode.");
      if (p.respawnGame) {
        this.send(p.name, { t: "minigame_cancel", id: p.respawnGame.id, text: "Reboot cancelled." });
        p.respawnGame = null;
      }
      if (p.counter) {
        this.send(p.name, { t: "minigame_cancel", id: p.counter.id, text: "Counterhack abandoned." });
        p.counter = null;
      }
      if (p.possessed) this.releaseGuard(p);
      for (const player of this.players.values()) {
        if (player.redLastSeen) player.redLastSeen.delete(p.name);
      }
      p.returnTeam = previousTeam;
      p.team = "spectator";
      p.x = x;
      p.y = y;
    } else if (!enabled && p.team === "spectator" && (p.returnTeam === "red" || p.returnTeam === "blue")) {
      p.team = p.returnTeam;
      p.returnTeam = null;
      if (p.team === "red") {
        this.initRed(p, Math.floor(Math.random() * M.redSpawns.length));
      } else {
        p.view = "radar";
        p.possessed = null;
        p.redLastSeen = null;
      }
    } else {
      return;
    }
    p.input = { mx: 0, my: 0, ax: 0, ay: 0, fire: false, use: false, dispose: false, run: false };
    p.vx = 0;
    p.vy = 0;
    this.send(p.name, {
      t: "role_changed",
      team: p.team,
      returnTeam: p.returnTeam || null,
      snapshot: this.snapshot(p),
    });
    this.broadcastLobby();
  }

  // Respawn messages are handled before the alive check so dead Reds can reboot.
  act(p, m) {
    const t = this.t;
    if (p.team === "red") {
      if (m.a === "respawn_start") {
        if (p.alive || p.respawnGame) {
          this.send(p.name, { t: "minigame_rejected", request: m.request, text: "Respawn unavailable. Try again shortly." });
          return;
        }
        const remaining = C.respawnMaxSeconds - (t - p.deadAt);
        if (remaining <= 0) {
          this.send(p.name, { t: "minigame_rejected", request: m.request, text: "Automatic respawn is imminent." });
          return;
        }
        const seconds = Math.min(C.counterhackSeconds, remaining);
        p.respawnGame = {
          id: rid(), startedAt: t, readyAt: null, seconds,
          game: randomMinigame(this.difficulty),
        };
        this.send(p.name, {
          t: "minigame",
          purpose: "respawn",
          request: m.request,
          id: p.respawnGame.id,
          game: p.respawnGame.game,
          seconds,
          entrySeconds: Math.min(C.minigameEntrySeconds, remaining),
          difficulty: this.minigameDifficulty(),
        });
        return;
      }
      if (m.a === "respawn_ready" && !p.alive && p.respawnGame &&
          m.id === p.respawnGame.id && p.respawnGame.readyAt === null &&
          t - p.respawnGame.startedAt < C.minigameEntrySeconds &&
          t - p.deadAt < C.respawnMaxSeconds) {
        p.respawnGame.readyAt = t;
        p.respawnGame.spawn = Math.round(num(m.spawn, 0, M.redSpawns.length - 1));
        return;
      }
      if (m.a === "respawn_result" && !p.alive && p.respawnGame && m.id === p.respawnGame.id) {
        const elapsed = p.respawnGame.readyAt === null ? -1 : t - p.respawnGame.readyAt;
        const seconds = p.respawnGame.seconds;
        const finished = elapsed >= 0 &&
          (FINISH_MINIGAMES.has(p.respawnGame.game) || elapsed >= seconds);
        if (m.ok === true && !finished) return;
        const spawn = p.respawnGame.spawn;
        p.respawnGame = null;
        if (m.ok === true && finished && t - p.deadAt < C.respawnMaxSeconds) {
          this.initRed(p, spawn);
          this.send(p.name, { t: "minigame_cancel", id: m.id, text: "Reboot complete." });
        } else {
          this.toPlayer(p, "Reboot failed. Try another minigame or wait for auto-respawn.");
        }
        return;
      }
      if (!p.alive) {
        return;
      }
      if (EQUIPMENT_ACTIONS.has(m.a)) {
        this.useEquipment(p, p, m);
      } else if (m.a === "steal") {
        this.stealTag(p);
      } else if (m.a === "hack") {
        this.remoteHack(p, String(m.id));
      } else if (m.a === "server_start") {
        this.startServerExtraction(p, String(m.id));
      } else if (m.a === "server_ready" && p.extraction &&
          m.id === p.extraction.challengeId && p.extraction.readyAt === null &&
          t - p.extraction.startedAt < C.serverChallengeEntrySeconds) {
        p.extraction.readyAt = t;
        if (this.hardMode) {
          this.alertGuards(p.x, p.y, Infinity, this.rules.guardInvestigationSeconds, this.manualAlertSequence);
        }
      } else if (m.a === "server_result") {
        this.finishServerChallenge(p, m);
      }
    } else if (p.team === "blue") {
      this.blueAct(p, m);
    }
  }

  // Normal mode stays at zero; hard mode scales with extraction progress and match time.
  minigameDifficulty(serverId = null) {
    if (!this.hardMode) return 0;
    const progress = this.servers.reduce((sum, server) =>
      sum + (server.done ? 1 : server.id === serverId ? server.progress / this.rules.serverHackSeconds : 0), 0);
    const elapsed = Math.max(0, Math.min(1, (this.t - this.startedAt) / C.matchSeconds));
    return Math.max(0, Math.min(1, progress * 0.18 + elapsed * 0.35));
  }

  // =============== RED ACTIONS ===============
  // Red players and possessed guards share the same equipment controls.
  useEquipment(entity, player, action) {
    if (action.a === "reload") {
      this.startReload(entity, player);
    } else if (action.a === "knife") {
      const previous = entity.cur;
      entity.cur = "knife";
      this.fire(entity, this.t);
      entity.cur = previous;
    } else if (action.a === "weapon_cycle") {
      this.cycleWeapon(entity, player, action.direction || 1);
    } else if (action.a === "weapon_select") {
      this.selectWeapon(entity, player, String(action.weapon || ""));
    } else if (action.a === "use_equipped" && entity.cur === "pad") {
      this.fire(entity, this.t);
    } else if (action.a === "use_pad" && (entity.hasPad || entity.pad)) {
      this.usePad(entity, player);
      if (!entity.hasPad && !entity.pad && entity.cur === "pad") entity.cur = "pistol";
    }
  }

  startReload(entity, player = entity) {
    const spec = GUNS[entity.cur];
    if (!spec || entity.reloading || entity.guns[entity.cur] >= spec.capacity) return;
    entity.reloading = entity.cur;
    entity.reloadDuration = entity.cur === "smg" ? C.smgReloadSeconds : C.pistolReloadSeconds;
    entity.reloadAt = this.t + entity.reloadDuration;
    this.toPlayer(player, "Reloading " + entity.cur.toUpperCase() + "...");
  }

  finishReload(entity) {
    if (!entity.reloading || this.t < entity.reloadAt) return;
    const weapon = entity.reloading;
    if (GUNS[weapon] && Object.hasOwn(entity.guns, weapon)) {
      entity.guns[weapon] = GUNS[weapon].capacity;
    }
    entity.reloading = null;
    entity.reloadAt = 0;
    entity.reloadDuration = 0;
  }

  availableWeapon(entity, weapon) {
    if (weapon === "knife") return true;
    if (weapon === "remote") return false;
    if (weapon === "pistol" || weapon === "smg") return (entity.guns[weapon] || 0) > 0;
    if (weapon === "grenade") return this.hasInfiniteGrenades(entity) || entity.grenades > 0;
    if (weapon === "pad") return !!(entity.hasPad || entity.pad);
    return false;
  }

  hasInfiniteGrenades(entity) {
    return this.difficulty === "easy" &&
      (entity.kind === "red" || !!entity.possessedBy);
  }

  cycleWeapon(entity, player, direction = 1) {
    const weapons = ["pistol", "smg", "grenade", "pad", "knife"];
    const current = weapons.indexOf(entity.cur);
    const step = direction < 0 ? -1 : 1;
    for (let offset = 1; offset <= weapons.length; offset++) {
      const weapon = weapons[(current + step * offset + weapons.length) % weapons.length];
      if (this.availableWeapon(entity, weapon)) {
        entity.cur = weapon;
        return;
      }
    }
    this.toPlayer(player, "No other usable equipment. Right-click for your knife.",
      "No other usable equipment. Tap the weapon card to select your knife.");
  }

  selectWeapon(entity, player, weapon) {
    if (!this.availableWeapon(entity, weapon)) {
      return this.toPlayer(player, "That equipment is not available.");
    }
    entity.cur = weapon;
  }

  // Extraction uses one charge, then keeps its accumulated progress across challenges.
  startServerExtraction(p, id) {
    const server = this.servers.find((item) => item.id === id);
    if (!server || server.done) {
      return this.toPlayer(p, "That server is unavailable.");
    }
    if (p.extraction || server.extractor) {
      return this.toPlayer(p, "An extraction is already in progress.");
    }
    if (server.lockoutUntil > this.t) {
      return this.toPlayer(p, "Server locked. Try again after the cooldown.");
    }
    if (this.empBlocksExtraction(p, server)) {
      return this.toPlayer(p, "EMP interference prevents extraction.");
    }
    if (dist(p.x, p.y, server.x, server.y) >= C.serverHackRange) {
      return this.toPlayer(p, "Get closer to the server before starting extraction.");
    }
    if (!useCharge(this.redPool, this.rules.hackRechargeSeconds, this.t)) {
      return this.toPlayer(p, "No hack charges left.");
    }
    if (p.disguise) {
      p.disguise = null;
      p.markerId = null;
      this.toPlayer(p, "Hacking exposed your disguise!");
    }
    this.makeNoise(server.x, server.y);
    if (this.hardMode) {
      for (const guard of this.guards) {
        if (!guard.alive || guard.possessedBy) continue;
        guard.state = "investigate";
        guard.until = this.t + this.rules.guardInvestigationSeconds;
        guard.target = { x: p.x, y: p.y };
        guard.extractionTarget = p.name;
        guard.seenPlayer = null;
        guard.lastSeen = this.t;
        guard.path = [];
      }
    }
    server.extractor = p.name;
    server.extractionId = rid();
    server.counterUsed = false;
    p.extraction = { server: id, sessionId: server.extractionId };
    if (p.bot) {
      p.extraction.startedAt = this.t;
      p.extraction.readyAt = this.t;
    } else {
      this.startServerChallenge(p);
    }
    this.toTeam("blue", "Extraction started on " + id + "! Click it on the radar to counterhack.",
      "Extraction started on " + id + "! Tap it on the radar to counterhack.");
  }

  // Each challenge has its own ID, separate from the ID of the overall extraction.
  // This prevents a late result from an earlier challenge affecting the current one.
  startServerChallenge(p) {
    p.extraction.challengeSequence = (p.extraction.challengeSequence || 0) + 1;
    p.extraction.challengeId = rid() + "-" + p.extraction.challengeSequence;
    p.extraction.startedAt = this.t;
    p.extraction.readyAt = null;
    p.extraction.game = randomMinigame(this.difficulty);
    this.send(p.name, {
      t: "minigame",
      purpose: "extraction",
      id: p.extraction.challengeId,
      server: p.extraction.server,
      game: p.extraction.game,
      seconds: C.serverChallengeSeconds,
      entrySeconds: C.serverChallengeEntrySeconds,
      difficulty: this.minigameDifficulty(p.extraction.server),
    });
  }

  // Release the server and cancel any counterhack tied to this extraction session.
  stopServerExtraction(p, reason) {
    if (!p.extraction) return;
    const attempt = p.extraction;
    const server = this.servers.find((item) => item.id === attempt.server);
    if (server && server.extractionId === attempt.sessionId) {
      server.extractor = null;
      server.extractionId = null;
    }
    for (const blue of this.players.values()) {
      if (blue.team === "blue" && blue.counter && blue.counter.sessionId === attempt.sessionId) {
        this.send(blue.name, {
          t: "minigame_cancel",
          id: blue.counter.id,
          text: "The extraction ended before your counterhack finished.",
        });
        blue.counter = null;
      }
    }
    p.extraction = null;
    for (const guard of this.guards) {
      if (guard.extractionTarget !== p.name) continue;
      guard.extractionTarget = null;
      guard.seenPlayer = null;
      guard.state = "investigate";
      guard.target = { x: p.x, y: p.y };
      guard.until = this.t + this.rules.guardInvestigationSeconds;
      guard.path = [];
    }
    this.send(p.name, { t: "minigame_cancel", id: attempt.challengeId, text: reason });
  }

  // Objective-based wins start another challenge; the tick loop advances timed games.
  finishServerChallenge(p, message) {
    const attempt = p.extraction;
    if (!attempt || message.id !== attempt.challengeId) return;
    const server = this.servers.find((item) => item.id === attempt.server);
    if (server && this.empBlocksExtraction(p, server)) {
      return this.stopServerExtraction(p, "EMP interrupted extraction. Progress was saved.");
    }
    if (!server || server.extractionId !== attempt.sessionId || !p.connected || message.ok !== true) {
      return this.stopServerExtraction(p, "Extraction stopped. Return to the server to try again.");
    }
    if (FINISH_MINIGAMES.has(attempt.game) && attempt.readyAt !== null) {
      if (!p.alive) {
        return this.stopServerExtraction(p, "Extraction cancelled: move back inside the server room.");
      }
      if (this.difficulty !== "easy" && !this.insideServerRoom(p)) {
        return this.stopServerExtraction(p, "Extraction cancelled: move back inside the server room.");
      }
      this.startServerChallenge(p);
    }
  }

  completeServerExtraction(player, server) {
    server.progress = this.rules.serverHackSeconds;
    server.done = true;
    this.stopServerExtraction(player);
    this.toAll("SERVER " + server.id + " EXTRACTED (" +
      this.servers.filter((item) => item.done).length + "/3)");
  }

  remoteHack(p, id) {
    const door = this.doors.find((d) => d.id === id);
    const cam = this.cams.find((c) => c.id === id);
    const laser = this.lasers.find((l) => l.id === id);
    if (!door && !cam && !laser) {
      return;
    }
    if (door && door.open) {
      return this.toPlayer(p, "Door " + id + " is already open.");
    }
    if ((cam && cam.hacked) || (laser && laser.hacked)) {
      return this.toPlayer(p, "That device is already hacked.");
    }
    const device = door || cam || laser;
    if (this.empContainsPoint(p.x, p.y) || this.empIntersectsDevice(device)) {
      return this.toPlayer(p, "EMP interference prevents hacking.");
    }
    if (!useCharge(this.redPool, this.rules.hackRechargeSeconds, this.t)) {
      return this.toPlayer(p, "No remote hack charges left.");
    }
    if (door) {
      door.open = true;
      this.toTeam("red", "Door " + id + " hacked open until Blue closes it.");
    }
    if (cam) {
      cam.hacked = true;
      this.toTeam("red", "Camera " + id + " disabled until Blue restores it.");
    }
    if (laser) {
      laser.hacked = true;
      this.toTeam("red", "Laser " + id + " disabled until Blue restores it.");
    }
  }

  stealTag(p) {
    if (p.disguise) {
      return;
    }
    const c = this.corpses.find(
      (c) => c.kind === "guard" && c.tag && !c.invalid && !c.discovered &&
        dist(p.x, p.y, c.x, c.y) < 60,
    );
    if (!c) {
      return this.toPlayer(p, "No nametag to steal here.");
    }
    this.takeTag(p, c);
  }

  takeTag(p, c) {
    c.tag = false;
    p.disguise = c.id;
    p.markerId = rid();
    this.toPlayer(
      p,
      "Nametag stolen: guards ignore you, but Blue now sees a guard GPS marker on you.",
    );
  }

  usePad(entity, player = entity) {
    if (entity.pad) {
      entity.x = entity.pad.x;
      entity.y = entity.pad.y;
      entity.pad = null;
      entity.hasPad = false;
      this.toPlayer(player, "Teleported.");
    } else if (entity.hasPad) {
      entity.pad = { x: entity.x, y: entity.y };
      this.toPlayer(player, "Pad placed. Click again with the pad equipped to teleport back.",
        "Pad placed. Release and push the aim joystick fully again to teleport back.");
    }
  }

  openLocker(p, locker, player = p) {
    const options = [];
    if (!Object.hasOwn(p.guns, "smg")) {
      options.push("smg");
    }
    if (!this.hasInfiniteGrenades(p) && p.grenades < C.maxGrenades) {
      options.push("grenade");
    }
    if (p.armor < C.redMaxArmor) {
      options.push("armor");
    }
    if (!p.hasPad) {
      options.push("pad");
    }
    if (!options.length) return;
    const prize = options[Math.floor(Math.random() * options.length)];
    locker.readyAt = this.t + C.lockerRestockSeconds;
    if (prize === "smg") {
      p.guns.smg = C.smgAmmo;
      this.toPlayer(player, "Locker: SMG (press 2 or cycle with the mouse wheel)",
        "Locker: SMG. Tap the weapon card to select it.");
    } else if (prize === "grenade") {
      p.grenades = Math.min(C.maxGrenades, p.grenades + 2);
      this.toPlayer(player, "Locker: grenades (press 3 or cycle with the mouse wheel)",
        "Locker: grenades. Tap the weapon card to select them.");
    } else if (prize === "armor") {
      p.armor = Math.min(C.redMaxArmor, p.armor + 5);
      this.toPlayer(player, "Locker: armor +5");
    } else if (prize === "pad") {
      p.hasPad = true;
      this.toPlayer(player, "Locker: teleport pad (press 4 and click to place or teleport)",
        "Locker: teleport pad. Tap the weapon card to select it and use the aim joystick.");
    }
  }

  collectLockers(entity, previousX, previousY, player, t) {
    for (const locker of this.lockers) {
      if (locker.readyAt <= t &&
          distPointToSegment(locker.x, locker.y, previousX, previousY, entity.x, entity.y) < 55) {
        this.openLocker(entity, locker, player);
      }
    }
  }

  // =============== BLUE ACTIONS ===============
  // Blue controls security devices from radar or through a possessed guard.
  // Counterhacks are tied to the extraction session that was active when they began.
  blueAct(p, m) {
    const t = this.t;
    if (m.a === "alert" || m.a === "emp") {
      if (!Number.isFinite(m.x) || !Number.isFinite(m.y) ||
          m.x < 0 || m.y < 0 || m.x > M.WORLD.w || m.y > M.WORLD.h) {
        return this.toPlayer(p, "Select a location inside the map.");
      }
      if (m.a === "emp") {
        if (t < this.empCdUntil) return this.toPlayer(p, "EMP is on cooldown.");
        this.empCdUntil = t + C.empCooldownSeconds;
        this.emps.push({ x: m.x, y: m.y, until: t + C.empSeconds });
        for (const red of this.livingReds()) {
          if (!red.extraction) continue;
          const server = this.servers.find((s) => s.id === red.extraction.server);
          if (server && this.empBlocksExtraction(red, server)) {
            this.stopServerExtraction(red, "EMP interrupted extraction. Progress was saved.");
          }
        }
        this.toAll("An EMP field was deployed for " + C.empSeconds + "s.");
      } else {
        if (!useCharge(this.alertPool, C.alertCooldownSeconds, this.t)) {
          return this.toPlayer(p, "No guard alerts left.");
        }
        this.manualAlertSequence++;
        this.latestManualAlert = {
          x: m.x,
          y: m.y,
          until: t + this.rules.guardInvestigationSeconds,
          sequence: this.manualAlertSequence,
        };
        this.addPing("manual", m.x, m.y, C.alertSeconds);
        this.alertGuards(m.x, m.y, C.alertRange, this.rules.guardInvestigationSeconds, this.manualAlertSequence);
        this.toTeam("blue", p.name + " sent guards to investigate.");
      }
    } else if (EQUIPMENT_ACTIONS.has(m.a)) {
      const guard = this.guards.find((g) => g.id === p.possessed && g.possessedBy === p.name && g.alive);
      if (guard) this.useEquipment(guard, p, m);
    } else if (m.a === "door") {
      const d = this.doors.find((x) => x.id === m.id);
      if (!d) {
        return;
      }
      if (!this.doorClosed(d)) {
        if (!useCharge(this.bluePool, C.blueSecurityRechargeSeconds, this.t)) {
          return this.toPlayer(p, "No security charges left.");
        }
        d.open = false;
        this.toTeam("blue", "Door " + d.id + " closed until Red reopens it.");
      } else {
        this.toPlayer(p, d.open
          ? "EMP is temporarily holding that door closed."
          : "That door is already closed.");
      }
    } else if (m.a === "laser") {
      const l = this.lasers.find((x) => x.id === m.id);
      if (!l) {
        return;
      }
      return this.counterDevice(p, "laser", l);
    } else if (m.a === "camera") {
      const camera = this.cams.find((x) => x.id === m.id);
      if (camera) {
        this.counterDevice(p, "camera", camera);
      }
    } else if (m.a === "dark") {
      if (t < this.lightsCdUntil) {
        return this.toPlayer(p, "Blackout is on cooldown.");
      }
      this.lightsOffUntil = t + C.lightsBlackoutSeconds;
      this.lightsCdUntil = t + C.lightsCooldownSeconds;
      this.toAll("BLACKOUT! Lights are off for " + C.lightsBlackoutSeconds + "s");
    } else if (m.a === "possess") {
      if (p.possessed) {
        return;
      }
      if (t < p.possessCdUntil) {
        return this.toPlayer(p, "Possession cooling down.");
      }
      const g = this.guards.find((x) => x.markerId === m.id && x.alive && !x.possessedBy);
      if (!g) {
        return this.toPlayer(p, "No response from that GPS tag.");
      }
      g.possessedBy = p.name;
      g.input = { mx: 0, my: 0, ax: g.x, ay: g.y, fire: false };
      g.path = [];
      p.possessed = g.id;
      p.view = "shooter";
      p.redLastSeen = new Map();
    } else if (m.a === "view") {
      if (p.possessed) {
        this.releaseGuard(p);
        this.toPlayer(p, "Radar opened. The guard returned to AI control.");
      }
    } else if (m.a === "counter") {
      const s = this.servers.find((x) => x.id === m.id);
      if (!s || s.done || !s.extractor || s.counterUsed || s.counterCooldownUntil > t || p.counter) {
        return this.toPlayer(p, "Counterhack not available.");
      }
      if (!useCharge(this.bluePool, C.blueSecurityRechargeSeconds, this.t)) {
        return this.toPlayer(p, "No security charges left.");
      }
      s.counterUsed = true; // one attempt per extraction session
      s.counterBy = p.name;
      s.counterCooldownUntil = t + C.serverCounterCooldownSeconds;
      p.counter = {
        server: s.id, sessionId: s.extractionId, startedAt: t, readyAt: null,
        id: rid(), game: randomMinigame(this.difficulty), guardId: p.possessed || null,
      };
      this.send(p.name, {
        t: "minigame",
        purpose: "counterhack",
        id: p.counter.id,
        game: p.counter.game,
        seconds: C.counterhackSeconds,
        entrySeconds: C.minigameEntrySeconds,
        difficulty: this.minigameDifficulty(s.id),
      });
    } else if (m.a === "cm_ready" && p.counter && m.id === p.counter.id &&
        p.counter.readyAt === null && t - p.counter.startedAt < C.minigameEntrySeconds) {
      p.counter.readyAt = t;
    } else if (m.a === "cm_result" && p.counter && m.id === p.counter.id) {
      const attempt = p.counter;
      const elapsed = attempt.readyAt === null ? -1 : t - attempt.readyAt;
      const finished = elapsed >= 0 &&
        (FINISH_MINIGAMES.has(attempt.game) || elapsed >= C.counterhackSeconds);
      if (m.ok === true && !finished) return;
      p.counter = null;
      if (m.ok === true) {
        this.send(p.name, { t: "minigame_cancel", id: attempt.id });
      }
      const s = this.servers.find((x) => x.id === attempt.server);
      if (
        m.ok === true &&
        finished &&
        s && !s.done &&
        s.extractor && s.extractionId === attempt.sessionId
      ) {
        s.progress *= this.rules.counterhackKeep;
        s.lockoutUntil = t + C.serverCounterLockoutSeconds;
        const red = this.players.get(s.extractor);
        if (red) this.stopServerExtraction(red, "Counterhacked! Return after the server lockout.");
        this.toAll("Counterhack SUCCESS: " + s.id + " lost 50% of its accumulated progress.");
      } else {
        this.toTeam(
          "blue",
          "Counterhack failed or abandoned. That was your only attempt on this extraction.",
        );
      }
    }
  }

  counterDevice(p, kind, device) {
    if (!device.hacked) {
      return this.toPlayer(p, "That " + kind + " is not hacked.");
    }
    if (p.counter) {
      return this.toPlayer(p, "Counterhack not available for that " + kind + ".");
    }
    if (!useCharge(this.bluePool, C.blueSecurityRechargeSeconds, this.t)) {
      return this.toPlayer(p, "No security charges left.");
    }
    device.hacked = false;
    this.toTeam("blue", "Counterhack SUCCESS: " + kind + " " + device.id + " restored.");
  }

  releaseGuard(p) {
    const g = this.guards.find((x) => x.possessedBy === p.name);
    if (p.counter && p.counter.guardId) {
      this.send(p.name, {
        t: "minigame_cancel", id: p.counter.id,
        text: "Counterhack interrupted because your guard was released.",
      });
      p.counter = null;
    }
    if (g) {
      g.possessedBy = null;
      g.input = null;
      g.state = "patrol";
      g.path = [];
    }
    p.possessed = null;
    p.view = "radar";
    p.redLastSeen = null;
    p.possessCdUntil = this.t + C.possessionCooldownSeconds;
  }

  // =============== HELPERS ===============
  // EMP affects both points (players) and device rectangles; either can block a hack.
  empContainsPoint(x, y) {
    return this.emps.some((emp) => emp.until > this.t && dist(x, y, emp.x, emp.y) <= C.empRadius);
  }

  empIntersectsDevice(device) {
    return this.emps.some((emp) => {
      if (emp.until <= this.t) return false;
      const x = device.w === undefined ? device.x : Math.max(device.x, Math.min(emp.x, device.x + device.w));
      const y = device.h === undefined ? device.y : Math.max(device.y, Math.min(emp.y, device.y + device.h));
      return dist(x, y, emp.x, emp.y) <= C.empRadius;
    });
  }

  empBlocksExtraction(player, server) {
    return this.empContainsPoint(player.x, player.y) || this.empContainsPoint(server.x, server.y);
  }

  doorClosed(d) {
    return !d.open || this.empIntersectsDevice(d);
  }
  closedDoorRects() {
    return this.doors.filter((d) => this.doorClosed(d));
  }
  lightsOn() {
    return this.t >= this.lightsOffUntil;
  }
  camActive(c) {
    return !c.hacked || this.empIntersectsDevice(c);
  }
  laserActive(l) {
    return !l.hacked || this.empIntersectsDevice(l);
  }
  redPlayers() {
    return [...this.players.values()].filter((p) => p.team === "red" && p.kind === "red");
  }
  livingReds() {
    return this.redPlayers().filter((p) => p.alive);
  }

  // Line of sight: blocked by solid walls and by closed doors
  los(x1, y1, x2, y2) {
    if (this.wallSegBlocked(x1, y1, x2, y2)) {
      return false;
    }

    for (const d of this.closedDoorRects()) {
      if (segHitsRect(x1, y1, x2, y2, d)) {
        return false;
      }
    }
    return true;
  }

  wallSegBlocked(x1, y1, x2, y2) {
    return this.wallState
      ? this.wallState.segBlocked(x1, y1, x2, y2)
      : M.segBlocked(x1, y1, x2, y2);
  }

  wallSolidsNear(x, y, radius) {
    return this.wallState ? this.wallState.solidsNear(x, y, radius) : M.solidsNear(x, y, radius);
  }

  findWallPath(sx, sy, tx, ty, avoid = []) {
    return this.wallState
      ? this.wallState.findPath(sx, sy, tx, ty, avoid)
      : M.findPath(sx, sy, tx, ty, avoid);
  }

  addPing(kind, x, y, seconds) {
    const old = this.pings.find((p) => p.kind === kind && dist(p.x, p.y, x, y) < 60);
    if (old) {
      old.until = this.t + seconds;
      return;
    }
    this.pings.push({ kind, x, y, until: this.t + seconds });
  }

  alertGuards(x, y, range, seconds, priority = -1) {
    for (const g of this.guards) {
      if (!g.alive || g.possessedBy || g.state === "chase") {
        continue;
      }
      if (dist(g.x, g.y, x, y) <= range &&
          (priority < 0 || priority >= (g.alertPriority || -1))) {
        g.state = "investigate";
        g.target = { x, y };
        g.until = this.t + seconds;
        g.path = [];
        g.alertPriority = priority;
      }
    }
  }

  // Loud noise (gunfire/explosion): Blue gets a fixed marker; nearby guards come to look.
  makeNoise(x, y) {
    this.addPing("shot", x, y, C.gunshotMarkerSeconds);
    this.alertGuards(x, y, 800, this.rules.guardInvestigationSeconds);
  }

  // If a guard or active camera can see a disguised Red doing something suspicious, the disguise breaks.
  breakDisguiseIfSeen(p) {
    if (!p.disguise) {
      return;
    }
    const seenByGuard = this.guards.some(
      (g) =>
        g.alive &&
        dist(g.x, g.y, p.x, p.y) < this.rules.guardSightRange &&
        this.los(g.x, g.y, p.x, p.y),
    );
    const seenByCam = this.cams.some((c) => this.camActive(c) && this.camSees(c, p));
    if (seenByGuard || seenByCam) {
      p.disguise = null;
      p.markerId = null;
      this.toPlayer(p, "Your disguise was blown!");
    }
  }

  camSees(c, p) {
    const d = dist(c.x, c.y, p.x, p.y);
    if (d > 380) {
      return false;
    }
    if (Math.abs(angleDiff(Math.atan2(p.y - c.y, p.x - c.x), c.angle)) > 0.6) {
      return false;
    } // ~70 degree cone
    return this.los(c.x, c.y, p.x, p.y);
  }

  // =============== COMBAT ===============
  // Resolve the selected equipment on the server, including damage and cooldowns.
  fire(e, t) {
    const a = Math.atan2(e.input.ay - e.y, e.input.ax - e.x);
    e.aim = a;
    const isRed = e.kind === "red";
    if (e.cur === "pad") {
      const player = isRed ? e : this.players.get(e.possessedBy);
      if (player) this.usePad(e, player);
      if (!e.hasPad && !e.pad) e.cur = "pistol";
    } else if (e.cur === "knife") {
      if (t < e.nextShot) {
        return;
      }
      e.nextShot = t + KNIFE_COOLDOWN_SECONDS;
      this.knifeSwings.push({
        id: ++this.fxSeq,
        x: e.x,
        y: e.y,
        angle: a,
        source: e,
        until: t + KNIFE_EFFECT_SECONDS,
      });
      const targets = [
        ...this.livingReds().filter((r) => r !== e),
        ...this.guards.filter((g) => g.alive && g !== e),
      ];
      for (const tg of targets) {
        if (
          dist(e.x, e.y, tg.x, tg.y) < KNIFE_RANGE &&
          Math.abs(angleDiff(Math.atan2(tg.y - e.y, tg.x - e.x), a)) < KNIFE_HALF_ANGLE
        ) {
          this.damage(tg, C.knifeDamage, e);
        }
      }
      if (isRed) {
        this.breakDisguiseIfSeen(e);
      }
    } else if (e.cur === "grenade") {
      const infiniteGrenades = this.hasInfiniteGrenades(e);
      if ((!infiniteGrenades && e.grenades <= 0) || t < e.nextShot) {
        return;
      }
      if (!infiniteGrenades) e.grenades--;
      e.nextShot = t + 0.8;
      const d = Math.min(420, dist(e.x, e.y, e.input.ax, e.input.ay));
      this.grenades.push({
        x: e.x,
        y: e.y,
        vx: (Math.cos(a) * d) / 0.8,
        vy: (Math.sin(a) * d) / 0.8,
        flight: 0.8,
        fuse: 1.4,
        owner: e.name,
      });
      if (!infiniteGrenades && e.grenades === 0) {
        e.cur = "pistol";
      }
      if (isRed) {
        this.breakDisguiseIfSeen(e);
      }
    } else {
      const spec = GUNS[e.cur];
      if (!spec || !e.guns || !Object.hasOwn(e.guns, e.cur) || t < e.nextShot) {
        return;
      }
      if (e.guns[e.cur] <= 0) {
        this.startReload(e, e.kind === "red" ? e : this.players.get(e.possessedBy));
        return;
      }
      e.guns[e.cur]--;
      if (e.guns[e.cur] === 0) this.startReload(e, e.kind === "red" ? e : this.players.get(e.possessedBy));
      e.nextShot = t + spec.cd;
      this.spawnBullet(e, a + (this.hardMode ? weaponRecoil(e, e.cur, t) : 0), spec.dmg);
      if (isRed) {
        if (e.cur !== "pistol") this.makeNoise(e.x, e.y);
        this.breakDisguiseIfSeen(e);
      }
    }
  }

  spawnBullet(e, angle, dmg) {
    this.bullets.push({
      id: ++this.fxSeq,
      x: e.x + Math.cos(angle) * 10,
      y: e.y + Math.sin(angle) * 10,
      vx: Math.cos(angle) * C.bulletSpeed,
      vy: Math.sin(angle) * C.bulletSpeed,
      owner: e.kind === "red" ? e.name : e.id,
      ownerKind: e.kind,
      silent: e.cur === "pistol",
      dmg,
      life: 1.2,
    });
  }

  damage(target, amount, source) {
    // Easy mode: brief invincibility after Red players or possessed guards are hit.
    const grantsInvuln = target.kind === "red" || target.possessedBy;
    if (grantsInvuln && target.alive && amount > 0 && this.t < (target.invulnUntil || 0)) return;
    if (target.alive && amount > 0) {
      target.lastDamageAt = this.t;
      if (grantsInvuln) target.invulnUntil = this.t + this.rules.invulnSeconds;
    }
    if (target.kind === "red") {
      if (!target.alive) {
        return;
      }
      const absorbed = Math.min(target.armor, amount);
      target.armor -= absorbed;
      target.hp -= amount - absorbed;
      if (target.bot && source && source.shooter && source.shooter.kind === "guard") {
        target.botThreat = source.shooter.id;
        target.botFleeUntil = this.t + (this.difficulty === "easy" ? 2.5 : 4);
        target.botRepathAt = 0;
      }
      if (target.hp <= 0) {
        this.killRed(target);
      }
    } else {
      if (!target.alive) {
        return;
      }
      const absorbed = Math.min(target.armor, amount);
      target.armor -= absorbed;
      target.hp -= amount - absorbed;
      if (target.hp <= 0) {
        this.killGuard(target);
      } else if (
        !target.possessedBy &&
        source &&
        !source.silent &&
        source.x !== undefined &&
        target.state !== "chase"
      ) {
        target.state = "investigate";
        target.target = { x: source.x, y: source.y };
        target.until = this.t + this.rules.guardInvestigationSeconds;
        target.path = [];
      }
    }
  }

  regenerateHealth(entity, maxHealth, dt, t) {
    if (!entity.alive || entity.lastDamageAt === null || entity.hp >= maxHealth) return;
    const elapsed = Math.min(dt, Math.max(0, t - entity.lastDamageAt - this.rules.regenDelaySeconds));
    entity.hp = Math.min(maxHealth, entity.hp + elapsed * this.rules.regenPerSecond);
  }

  killRed(p) {
    this.stopServerExtraction(p, "Extraction stopped because you were eliminated.");
    p.alive = false;
    p.hp = 0;
    p.deadAt = this.t;
    p.respawnGame = null;
    p.disguise = null;
    p.markerId = null;
    for (const player of this.players.values()) {
      if (player.redLastSeen) {
        player.redLastSeen.delete(p.name);
      }
    }
    this.corpses.push({
      id: rid(),
      kind: "red",
      x: p.x,
      y: p.y,
      invalid: true,
      tag: false,
      discovered: true,
      dispose: 0,
    });
    this.toTeam("red", p.name + " was eliminated. Respawn minigame!");
    this.toTeam("blue", "Hacker " + p.name + " eliminated.");
  }

  killGuard(g) {
    g.alive = false;
    g.respawnAt = this.t + C.guardRespawnSeconds;
    this.corpses.push({
      id: rid(),
      kind: "guard",
      x: g.x,
      y: g.y,
      invalid: false,
      tag: true,
      discovered: false,
      dispose: 0,
    });
    if (g.possessedBy) {
      this.bluePool.cds = [];
      this.alertPool.cds = [];
      const bp = this.players.get(g.possessedBy);
      if (bp) {
        this.releaseGuard(bp);
        this.toPlayer(bp, "Your guard died. Possession cooldown started.");
      }
    }
  }

  explode(gr) {
    this.makeNoise(gr.x, gr.y);
    const blast = { x: gr.x, y: gr.y, radius: C.grenadeRadius };
    this.craters.push(blast);
    const targets = [...this.livingReds(), ...this.guards.filter((g) => g.alive)];
    for (const tg of targets) {
      if (
        dist(gr.x, gr.y, tg.x, tg.y) <= C.grenadeRadius &&
        this.los(gr.x, gr.y, tg.x, tg.y)
      ) {
        this.damage(tg, C.grenadeDamage, { x: gr.x, y: gr.y });
      }
    }
    const touchesWall = this.wallSolidsNear(gr.x, gr.y, blast.radius).some((wall) => {
      const x = Math.max(wall.x, Math.min(gr.x, wall.x + wall.w));
      const y = Math.max(wall.y, Math.min(gr.y, wall.y + wall.h));
      return dist(gr.x, gr.y, x, y) < blast.radius;
    });
    if (touchesWall) {
      if (!this.wallState) this.wallState = M.createWallState();
      if (this.wallState.destroy(blast)) this.wallBlasts.push(blast);
    }
    this.explosions = (this.explosions || []).concat([
      { x: gr.x, y: gr.y, until: this.t + 0.2, id: ++this.fxSeq },
    ]);
  }

  // =============== MAIN TICK ===============
  // Advance simulation using a fixed step, then send each connected player a filtered view.
  get rules() {
    return DIFFICULTY_RULES[this.difficulty] || DIFFICULTY_RULES.normal;
  }

  get hardMode() {
    return this.difficulty === "hard";
  }

  set hardMode(enabled) {
    this.difficulty = enabled ? "hard" : "normal";
  }

  tick() {
    const t = (this.t = nowSec());
    const dt = 1 / C.tickRate;
    if (this.phase === "ended") {
      if (t > this.endedAt + 20) {
        this.backToLobby();
      }
      return;
    }
    if (this.phase !== "playing") {
      return;
    }

    this.pings = this.pings.filter((p) => p.until > t);
    this.emps = this.emps.filter((emp) => emp.until > t);
    this.knifeSwings = this.knifeSwings.filter((swing) => swing.until > t);
    this.explosions = (this.explosions || []).filter((e) => e.until > t);

    // route reshuffle
    if (t >= this.nextShift) {
      this.nextShift = t + C.guardRouteShiftSeconds;
      const free = this.guards.filter((g) => g.alive && !g.possessedBy);
      const ids = shuffle(free.map((g) => g.routeId));
      free.forEach((g, i) => {
        g.routeId = ids[i];
        g.route = M.routes[ids[i]];
        g.routeIdx = 0;
        g.path = [];
        if (g.state === "patrol") {
          g.target = null;
        }
      });
      this.toTeam("blue", "Guard patrol routes were reshuffled.");
    }

    // Update players and world systems before checking the result and sending snapshots.
    for (const p of this.players.values()) {
      if (p.team === "red" && p.kind === "red") {
        if (p.bot) tickRedBot(this, p, t);
        this.tickRed(p, dt, t);
      } else if (p.team === "blue" && p.input) {
        this.tickBlue(p, t);
      } else if (p.team === "spectator" && p.connected && p.input) {
        const length = Math.max(1, Math.hypot(p.input.mx, p.input.my));
        const speed = C.redSpeed * (p.input.run ? C.runSpeedMultiplier : 1);
        p.x = Math.max(0, Math.min(M.WORLD.w, p.x + p.input.mx / length * speed * dt));
        p.y = Math.max(0, Math.min(M.WORLD.h, p.y + p.input.my / length * speed * dt));
      }
    }
    this.tickServers(dt, t);
    for (const g of this.guards) {
      this.tickGuard(g, dt, t);
    }
    this.tickCameras(t);
    this.tickLasers(t);
    this.tickProjectiles(dt, t);
    this.checkEnd(t);

    for (const p of this.players.values()) {
      if (!p.bot && p.connected && (p.team === "red" || p.team === "blue" || p.team === "spectator")) {
        this.send(p.name, this.snapshot(p));
      }
    }
  }

  moveBody(e, dx, dy, blockDoors) {
    const doors = blockDoors ? this.closedDoorRects() : [];
    // Break fast movement into short steps so thin walls cannot be skipped.
    const steps = Math.max(1, Math.ceil(Math.hypot(dx, dy) / (RADIUS / 2)));
    for (let step = 0; step < steps; step++) {
      e.x += dx / steps;
      e.y += dy / steps;
      for (let pass = 0; pass < 2; pass++) {
        for (const s of this.wallSolidsNear(e.x, e.y, RADIUS * 2)) {
          pushOutOfRect(e, RADIUS, s);
        }
        for (const d of doors) {
          pushOutOfRect(e, RADIUS, d);
        }
      }
      e.x = Math.max(RADIUS, Math.min(M.WORLD.w - RADIUS, e.x));
      e.y = Math.max(RADIUS, Math.min(M.WORLD.h - RADIUS, e.y));
    }
  }

  steer(e, input, speed, dt, blockDoors = true) {
    const len = Math.hypot(input.mx, input.my);
    const multiplier = input.run && len > 0 ? C.runSpeedMultiplier : 1;
    const scale = speed * multiplier / Math.max(1, len);
    const tx = input.mx * scale;
    const ty = input.my * scale;
    if (len === 0) {
      e.vx = 0;
      e.vy = 0;
    } else {
      const k = 1 - Math.exp(-36 * dt);
      e.vx += (tx - e.vx) * k;
      e.vy += (ty - e.vy) * k;
    }
    const previousX = e.x;
    const previousY = e.y;
    this.moveBody(e, e.vx * dt, e.vy * dt, blockDoors);
    e.moving = Math.hypot(e.x - previousX, e.y - previousY) > 0.05;
  }

  tickRed(p, dt, t) {
    this.finishReload(p);
    if (!p.alive) {
      if (p.respawnGame && p.respawnGame.readyAt !== null &&
          !FINISH_MINIGAMES.has(p.respawnGame.game) &&
          t - p.respawnGame.readyAt >= p.respawnGame.seconds &&
          t - p.deadAt < C.respawnMaxSeconds) {
        this.act(p, { a: "respawn_result", id: p.respawnGame.id, ok: true });
        return;
      }
      if (p.respawnGame && p.respawnGame.readyAt === null &&
          t > p.respawnGame.startedAt + C.minigameEntrySeconds + 2) {
        this.send(p.name, { t: "minigame_cancel", id: p.respawnGame.id, text: "Reboot timed out. Try again or wait for auto-respawn." });
        p.respawnGame = null;
      }
      if (t - p.deadAt >= C.respawnMaxSeconds) {
        this.initRed(p, Math.floor(Math.random() * M.redSpawns.length));
      }
      return;
    }
    this.regenerateHealth(p, C.redHp, dt, t);
    const inp = p.input;
    p.aim = Math.atan2(inp.ay - p.y, inp.ax - p.x);
    const previousX = p.x;
    const previousY = p.y;
    this.steer(p, inp, C.redSpeed, dt);
    if (!p.reloading && inp.fire) {
      this.fire(p, t);
    }

    // Collect ready lockers touched during movement, even near a server.
    this.collectLockers(p, previousX, previousY, p, t);
    // Holding the dispose action near a guard corpse gradually removes it.
    p.disposing = null;
    if (inp.dispose) {
      const c = this.corpses.find(
        (c) => c.kind === "guard" && !c.invalid && dist(p.x, p.y, c.x, c.y) < 60,
      );
      if (c) {
        c.dispose += dt;
        p.disposing = c.dispose / C.corpseDisposeSeconds;
        if (c.dispose >= C.corpseDisposeSeconds) {
          this.corpses.splice(this.corpses.indexOf(c), 1);
          if (c.tag && !c.discovered && !p.disguise) {
            this.takeTag(p, c);
          } else {
            this.toPlayer(p, "Guard corpse disposed.");
          }
        }
      }
    }
  }

  // Timed counterhacks finish here; objective-based ones wait for a client result.
  tickBlue(p, t) {
    if (p.counter && p.counter.readyAt !== null &&
        !FINISH_MINIGAMES.has(p.counter.game) &&
        t - p.counter.readyAt >= C.counterhackSeconds) {
      this.blueAct(p, { a: "cm_result", id: p.counter.id, ok: true });
    } else if (p.counter && p.counter.readyAt === null &&
        t > p.counter.startedAt + C.minigameEntrySeconds + 3) {
      this.send(p.name, { t: "minigame_cancel", id: p.counter.id, text: "Counterhack timed out. The attempt was used." });
      p.counter = null;
    }
    if (p.possessed) {
      const g = this.guards.find((x) => x.id === p.possessed);
      if (g) g.input = p.input;
    }
  }

  // Sample several parallel rays so a small gap in a wall does not define the room boundary.
  wallInDirection(x, y, dx, dy) {
    const offsets = [0, -25, 25, -50, 50];
    for (let distance = 20; distance <= Math.max(M.WORLD.w, M.WORLD.h); distance += 20) {
      for (const offset of offsets) {
        const px = x + dx * distance - dy * offset;
        const py = y + dy * distance + dx * offset;
        if (px < 0 || py < 0 || px > M.WORLD.w || py > M.WORLD.h) continue;
        if (this.wallSolidsNear(px, py, 2).some((wall) =>
          px >= wall.x && px <= wall.x + wall.w && py >= wall.y && py <= wall.y + wall.h)) {
          return true;
        }
      }
    }
    return false;
  }

  // Extraction requires walls in all four directions around the player.
  insideServerRoom(player) {
    const horizontal = this.wallInDirection(player.x, player.y, -1, 0) &&
      this.wallInDirection(player.x, player.y, 1, 0);
    const vertical = this.wallInDirection(player.x, player.y, 0, -1) &&
      this.wallInDirection(player.x, player.y, 0, 1);
    return horizontal && vertical;
  }

  // Progress counts active challenge time, not time spent waiting to start a challenge.
  // Interrupted extractions keep their existing progress for a later attempt.
  tickServers(dt, t) {
    for (const s of this.servers) {
      if (s.done || !s.extractor) continue;
      const player = this.players.get(s.extractor);
      if (!player || !player.connected || !player.alive || !player.extraction ||
          player.extraction.sessionId !== s.extractionId) {
        if (player && player.extraction) this.stopServerExtraction(player);
        else { s.extractor = null; s.extractionId = null; }
        continue;
      }
      if (this.empBlocksExtraction(player, s)) {
        this.stopServerExtraction(player, "EMP interrupted extraction. Progress was saved.");
        continue;
      }
      if (this.difficulty !== "easy" && !this.insideServerRoom(player)) {
        this.stopServerExtraction(player, "Extraction cancelled: move back inside the server room.");
        continue;
      }
      const attempt = player.extraction;
      if (attempt.readyAt === null && t > attempt.startedAt + C.serverChallengeEntrySeconds + 2) {
        this.stopServerExtraction(player, "Extraction timed out. Return to the server to try again.");
        continue;
      }
      if (player.extraction.readyAt !== null) {
        const timed = !player.bot && !FINISH_MINIGAMES.has(attempt.game);
        const activeEnd = timed ? Math.min(t, attempt.readyAt + C.serverChallengeSeconds) : t;
        const extractionRate = player.bot && this.difficulty === "easy" ? 0.75 : 1;
        const activeTime = Math.max(0, activeEnd - Math.max(t - dt, attempt.readyAt)) *
          extractionRate;
        s.progress = Math.min(this.rules.serverHackSeconds, s.progress + activeTime);
        if (s.progress >= this.rules.serverHackSeconds) {
          this.completeServerExtraction(player, s);
        } else if (timed && t - attempt.readyAt >= C.serverChallengeSeconds) {
          this.startServerChallenge(player);
        }
      }
    }
  }

  tickCameras(t) {
    const detected = new Map();
    for (const c of this.cams) {
      c.angle = c.base + Math.sin(t * 0.5 + c.phase) * 0.45;
      const visible = this.camActive(c)
        ? this.livingReds().filter((p) => !p.disguise && this.camSees(c, p))
        : [];
      c.seen = visible.map((p) => p.name);
      for (const player of visible) {
        detected.set(player.name, player);
      }
    }
    // Guards investigate the nearest active camera sighting, but only chase on direct sight.
    for (const guard of this.guards) {
      if (!guard.alive || guard.possessedBy || guard.state === "chase") continue;
      let nearest = null;
      let nearestDistance = 800;
      for (const player of detected.values()) {
        const distance = dist(guard.x, guard.y, player.x, player.y);
        if (distance <= nearestDistance) {
          nearest = player;
          nearestDistance = distance;
        }
      }
      if (!nearest) continue;
      if (guard.state !== "investigate") guard.path = [];
      guard.state = "investigate";
      guard.target = { x: nearest.x, y: nearest.y };
      guard.until = t + this.rules.guardInvestigationSeconds;
    }
  }

  tickLasers(t) {
    for (const l of this.lasers) {
      const f = Math.sin(t * 1.2) * 0.5 + 0.5;
      l.beam = l.axis === "y" ? l.y + f * l.h : l.x + f * l.w;
      if (!this.laserActive(l)) {
        continue;
      }
      const rect =
        l.axis === "y"
          ? { x: l.x, y: l.beam - 4, w: l.w, h: 8 }
          : { x: l.x + 0, y: l.y, w: 8, h: l.h };
      if (l.axis !== "y") {
        rect.x = l.beam - 4;
      }
      for (const p of this.livingReds()) {
        const c = { x: p.x, y: p.y };
        if (pushOutOfRect(c, RADIUS, rect) && t - p.laserHitAt > 0.5) {
          p.laserHitAt = t;
          this.damage(p, C.laserDamage, null);
          this.addPing("laser", p.x, p.y, 6);
        }
      }
    }
  }

  tickProjectiles(dt, t) {
    const doors = this.closedDoorRects();
    const targets = () => [...this.livingReds(), ...this.guards.filter((g) => g.alive)];
    for (const b of this.bullets) {
      const nx = b.x + b.vx * dt,
        ny = b.y + b.vy * dt;
      b.life -= dt;
      let hit = false;
      if (
        this.wallSegBlocked(b.x, b.y, nx, ny) ||
        doors.some((d) => segHitsRect(b.x, b.y, nx, ny, d))
      ) {
        hit = true;
      } else {
        for (const tg of targets()) {
          if ((tg.kind === "red" ? tg.name : tg.id) === b.owner) {
            continue;
          }
          if (distPointToSegment(tg.x, tg.y, b.x, b.y, nx, ny) < RADIUS + 2) {
            const shooter = b.ownerKind === "guard"
              ? this.guards.find((guard) => guard.id === b.owner) : null;
            // AI guards scale their damage by difficulty; possessed guards are unchanged.
            // Red and possessed-guard bullets hitting a guard also scale (easy mode).
            let scale = 1;
            if (shooter && !shooter.possessedBy) scale = this.rules.guardDamage;
            else if (tg.kind !== "red" && b.ownerKind === "red") scale = this.rules.playerDamage;
            this.damage(tg, b.dmg * scale, {
              x: b.x - b.vx, y: b.y - b.vy,
              silent: b.silent,
              shooter,
            });
            hit = true;
            break;
          }
        }
      }
      b.x = nx;
      b.y = ny;
      if (hit) {
        b.life = 0;
      }
    }
    this.bullets = this.bullets.filter((b) => b.life > 0);

    for (const g of this.grenades) {
      g.fuse -= dt;
      if (g.flight > 0) {
        g.flight -= dt;
        const nx = g.x + g.vx * dt,
          ny = g.y + g.vy * dt;
        if (
          this.wallSegBlocked(g.x, g.y, nx, ny) ||
          doors.some((d) => segHitsRect(g.x, g.y, nx, ny, d))
        ) {
          g.flight = 0;
        } else {
          g.x = nx;
          g.y = ny;
        }
      }
      if (g.fuse <= 0) {
        this.explode(g);
        g.dead = true;
      }
    }
    this.grenades = this.grenades.filter((g) => !g.dead);
  }

  // =============== GUARD AI ===============
  // A guard sees nearby targets in any direction; distant targets must be in its view cone.
  guardSees(g, x, y) {
    const d = dist(g.x, g.y, x, y);
    if (d > this.rules.guardSightRange) {
      return false;
    }
    if (
      d > 45 &&
      Math.abs(angleDiff(Math.atan2(y - g.y, x - g.x), g.angle)) >
        (this.rules.guardFovDegrees * Math.PI) / 360
    ) {
      return false;
    }
    return this.los(g.x, g.y, x, y);
  }

  // Autonomous guards patrol, investigate alerts, and chase visible Reds.
  // Hard mode also tracks active extractors even when they are out of sight.
  tickGuard(g, dt, t) {
    if (!g.alive) {
      if (t >= g.respawnAt) {
        const fresh = this.makeGuard(g.idx, g.routeId);
        Object.assign(g, fresh);
      }
      return;
    }
    this.regenerateHealth(g, C.guardHp, dt, t);
    if (g.possessedBy) {
      return this.tickPossessed(g, dt, t);
    }

    if (
      this.latestManualAlert &&
      this.latestManualAlert.until > t &&
      this.latestManualAlert.sequence > (g.alertPriority || -1) &&
      dist(g.x, g.y, this.latestManualAlert.x, this.latestManualAlert.y) <= C.alertRange &&
      g.state !== "chase"
    ) {
      g.state = "investigate";
      g.target = { x: this.latestManualAlert.x, y: this.latestManualAlert.y };
      g.until = this.latestManualAlert.until;
      g.path = [];
      g.alertPriority = this.latestManualAlert.sequence;
    }

    // 1) look for undisguised hackers and disguised players extracting a server
    let seen = null,
      best = 1e9;
    for (const p of this.livingReds()) {
      if (p.disguise && !p.extraction) {
        continue;
      }
      const d = dist(g.x, g.y, p.x, p.y);
      if (d < best && this.guardSees(g, p.x, p.y)) {
        seen = p;
        best = d;
      }
    }
    // 2) look for corpses that haven't been discovered
    for (const c of this.corpses) {
      if (
        c.kind === "guard" &&
        !c.invalid &&
        !c.discovered &&
        this.guardSees(g, c.x, c.y)
      ) {
        this.discoverCorpse(c);
      }
    }

    const activeExtractor = (player) =>
      this.hardMode && player && player.connected && player.alive && player.extraction;
    let extractor = activeExtractor(this.players.get(g.extractionTarget))
      ? this.players.get(g.extractionTarget) : null;
    if (!extractor) {
      let nearest = Infinity;
      for (const player of this.livingReds()) {
        const distance = dist(g.x, g.y, player.x, player.y);
        if (activeExtractor(player) && distance < nearest) {
          extractor = player;
          nearest = distance;
        }
      }
    }

    if (extractor) {
      if (g.extractionTarget !== extractor.name) g.path = [];
      g.state = "investigate";
      g.target = { x: extractor.x, y: extractor.y };
      g.until = t + this.rules.guardInvestigationSeconds;
      g.extractionTarget = extractor.name;
      g.seenPlayer = null;
      g.lastSeen = t;
    } else if (seen) {
      g.state = "chase";
      g.target = { x: seen.x, y: seen.y };
      g.lastSeen = t;
      g.seenPlayer = seen;
      g.extractionTarget = null;
    } else {
      g.extractionTarget = null;
      if (g.state === "chase" && t - g.lastSeen > 1.5) {
        g.state = "investigate";
        g.until = t + this.rules.guardLostSightSeconds;
        g.seenPlayer = null;
      }
    }
    if (g.state === "investigate" && t > g.until) {
      g.state = "patrol";
      g.path = [];
    }

    let goal = null,
      speed = C.guardPatrolSpeed,
      stand = false;
    if (g.state === "patrol") {
      goal = g.route[g.routeIdx % g.route.length];
      if (dist(g.x, g.y, goal.x, goal.y) < 30) {
        g.routeIdx = (g.routeIdx + 1) % g.route.length;
        g.path = [];
      }
    } else if (g.state === "investigate") {
      goal = g.target;
      if (!goal || dist(g.x, g.y, goal.x, goal.y) < 40) {
        stand = true;
        g.angle += dt * 1.4;
      } // look around
    } else {
      goal = g.target;
      speed = C.guardChaseSpeed;
      if (seen && best < 260) {
        stand = true;
      }
    }

    const trackedExtractor = g.extractionTarget
      ? this.players.get(g.extractionTarget) : null;
    const shotTarget = seen || (trackedExtractor && this.guardSees(
      g, trackedExtractor.x, trackedExtractor.y,
    ) ? trackedExtractor : null);
    if (shotTarget) {
      const shotDistance = dist(g.x, g.y, shotTarget.x, shotTarget.y);
      if (t >= g.nextShot && shotDistance < this.rules.guardSightRange) {
        g.nextShot = t + this.rules.guardFireInterval;
        g.angle = Math.atan2(shotTarget.y - g.y, shotTarget.x - g.x);
        this.spawnBullet(g, g.angle + (Math.random() - 0.5) * this.rules.guardSpread, C.pistolDamage);
      }
    }

    if (goal && !stand) {
      const previousX = g.x;
      const previousY = g.y;
      if (!g.path.length || t >= g.repathAt) {
        const avoidGuards = this.guards
          .filter((other) => other !== g && other.alive && dist(g.x, g.y, other.x, other.y) < 180)
          .map((other) => ({ x: other.x, y: other.y, radius: 30 }));
        g.path = this.findWallPath(g.x, g.y, goal.x, goal.y, avoidGuards);
        if (!g.path.length) g.path = this.findWallPath(g.x, g.y, goal.x, goal.y);
        g.repathAt = t + 0.45 + (g.idx % 4) * 0.11;
      }
      const wp = g.path[0];
      if (wp) {
        const d = dist(g.x, g.y, wp.x, wp.y);
        if (d < 8) {
          g.path.shift();
        } else {
          const step = Math.min(d, speed * dt);
          const want = Math.atan2(wp.y - g.y, wp.x - g.x);
          let moveX = (wp.x - g.x) / d;
          let moveY = (wp.y - g.y) / d;
          for (const other of this.guards) {
            if (other === g || !other.alive) continue;
            const dx = g.x - other.x;
            const dy = g.y - other.y;
            const distance = Math.hypot(dx, dy);
            if (distance > 0 && distance < 46) {
              const pressure = (46 - distance) / 46;
              moveX += (dx / distance) * pressure * 0.85;
              moveY += (dy / distance) * pressure * 0.85;
            }
          }
          const moveLength = Math.hypot(moveX, moveY) || 1;
          this.moveBody(g, (moveX / moveLength) * step, (moveY / moveLength) * step, false);
          if (!(g.state === "chase" && seen)) {
            g.angle += Math.max(-8 * dt, Math.min(8 * dt, angleDiff(want, g.angle)));
          }
        }
      }
      for (const s of this.wallSolidsNear(g.x, g.y, RADIUS * 2)) {
        pushOutOfRect(g, RADIUS, s);
      }
      for (const c of this.corpses) {
        if (
          c.kind === "guard" &&
          !c.invalid &&
          !c.discovered &&
          distPointToSegment(c.x, c.y, previousX, previousY, g.x, g.y) <= RADIUS * 2 &&
          this.los(g.x, g.y, c.x, c.y)
        ) {
          this.discoverCorpse(c);
        }
      }
    }
  }

  discoverCorpse(c) {
    c.discovered = true;
    this.addPing("alert", c.x, c.y, 20);
    this.alertGuards(c.x, c.y, 700, this.rules.guardInvestigationSeconds);
    this.toTeam("blue", "A guard found a body!");
    for (const p of this.redPlayers()) {
      if (p.disguise === c.id) {
        p.disguise = null;
        p.markerId = null;
        this.toPlayer(
          p,
          "The corpse you took the nametag from was discovered. Disguise invalid!",
        );
      }
    }
  }

  tickPossessed(g, dt, t) {
    this.finishReload(g);
    const inp = g.input;
    g.aim = g.angle = Math.atan2(inp.ay - g.y, inp.ax - g.x);
    const previousX = g.x;
    const previousY = g.y;
    this.steer(g, inp, C.possessedSpeed, dt, false);
    g.name = g.id;
    const player = this.players.get(g.possessedBy);
    if (player) this.collectLockers(g, previousX, previousY, player, t);
    if (!g.reloading && inp.fire && !(player && player.counter)) {
      this.fire(g, t);
    }
  }

  // =============== VICTORY ===============
  checkEnd(t) {
    const done = this.servers.filter((s) => s.done).length;
    let winner = null,
      reason = "";
    if (done >= 3) {
      winner = "red";
      reason = "All 3 servers were extracted.";
    } else if (t >= this.endAt) {
      winner = done <= 1 ? "blue" : "draw";
      reason = "Time ran out with " + done + "/3 servers extracted.";
    }
    if (winner) {
      this.phase = "ended";
      this.endedAt = t;
      this.result = { winner, reason };
      this.broadcastLobby();
    }
  }

  // =============== SNAPSHOTS (what each client is allowed to see) ===============
  // Sight combines light level, view cone, and line-of-sight obstruction.
  canViewerSee(v, x, y, nightVision) {
    const d = dist(v.x, v.y, x, y);
    if (nightVision || this.lightsOn()) {
      if (d > C.visionRadiusLit) {
        return false;
      }
    } else if (d > C.visionRadiusDark) {
      if (d > C.visionConeRange) {
        return false;
      }
      if (
        Math.abs(angleDiff(Math.atan2(y - v.y, x - v.x), v.aim)) >
        (C.visionConeDegrees * Math.PI) / 360
      ) {
        return false;
      }
    }
    return this.los(v.x, v.y, x, y);
  }

  // Everything the player standing at `v` can see in the world
  worldView(v, nightVision, selfName) {
    const see = (x, y) => v.team === "spectator" || this.canViewerSee(v, x, y, nightVision);
    const r = Math.round;
    return {
      guards: this.guards
        .filter((g) => g.alive && see(g.x, g.y))
        .map((g) => ({
          id: g.id,
          x: r(g.x),
          y: r(g.y),
          a: +g.angle.toFixed(2),
          hp: g.hp,
          armor: g.armor,
          c: g.state === "chase" ? 1 : 0,
          p: g.possessedBy ? 1 : 0,
          d: g.moving && g.input && g.input.run ? 1 : 0,
          dx: g.input ? r(g.x - g.input.mx * 42) : r(g.x),
          dy: g.input ? r(g.y - g.input.my * 42) : r(g.y),
        })),
      reds: this.livingReds()
        .filter((p) => p.name !== selfName && (see(p.x, p.y) || v.team === "red"))
        .map((p) => ({
          n: p.name,
          x: r(p.x),
          y: r(p.y),
          a: +p.aim.toFixed(2),
          dg: p.disguise ? 1 : 0,
          hp: p.hp,
          armor: p.armor,
          d: p.moving && p.input.run ? 1 : 0,
          dx: r(p.x - p.input.mx * 42),
          dy: r(p.y - p.input.my * 42),
        })),
      bullets: this.bullets
        .filter((b) => see(b.x, b.y))
        .map((b) => ({ i: b.id, x: r(b.x), y: r(b.y), vx: r(b.vx), vy: r(b.vy), s: b.silent ? 1 : 0 })),
      knifeSwings: this.knifeSwings
        .filter((swing) => swing.until > this.t &&
          (swing.source === v || (v.team === "red" && swing.source.kind === "red") ||
            see(swing.x, swing.y)))
        .map((swing) => ({
          i: swing.id, x: swing.x, y: swing.y, angle: swing.angle,
          radius: KNIFE_RANGE, halfAngle: KNIFE_HALF_ANGLE,
        })),
      grenades: this.grenades
        .filter((g) => see(g.x, g.y))
        .map((g) => ({ x: r(g.x), y: r(g.y) })),
      corpses: this.corpses
        .filter((c) => see(c.x, c.y))
        .map((c) => ({
          id: c.id,
          x: r(c.x),
          y: r(c.y),
          k: c.kind,
          inv: c.invalid ? 1 : 0,
          tag: c.tag && !c.discovered ? 1 : 0,
        })),
      boom: (this.explosions || [])
        .filter((e) => see(e.x, e.y))
        .map((e) => ({
          i: e.id,
          x: r(e.x),
          y: r(e.y),
          p: Math.max(0, Math.min(1, 1 - (e.until - this.t) / 0.2)),
        })),
    };
  }

  // Common map state goes to everyone; player and guard information depends on the role.
  snapshot(p) {
    const t = this.t,
      r = Math.round;
    const snap = {
      t: "snap",
      wallBlasts: this.wallBlasts,
      craters: this.craters,
      pads: [...this.redPlayers(), ...this.guards]
        .filter((entity) => entity.pad)
        .map((entity) => ({ x: r(entity.pad.x), y: r(entity.pad.y) })),
      left: Math.max(0, Math.ceil(this.endAt - t)),
      dark: !this.lightsOn() ? Math.ceil(this.lightsOffUntil - t) : 0,
      emps: this.emps.filter((emp) => emp.until > t).map((emp) => ({
        x: r(emp.x), y: r(emp.y), radius: C.empRadius, seconds: Math.ceil(emp.until - t),
      })),
      servers: this.servers.map((s) => ({
        id: s.id,
        p: Math.floor((s.progress / this.rules.serverHackSeconds) * 1000) / 1000,
        done: s.done ? 1 : 0,
        ex: s.extractor ? 1 : 0,
        lock: s.lockoutUntil > t ? 1 : 0,
        cu: s.counterUsed || s.counterCooldownUntil > t ? 1 : 0,
        counterCd: Math.max(0, Math.ceil(s.counterCooldownUntil - t)),
      })),
      doors: this.doors.map((d) => ({
        id: d.id,
        c: this.doorClosed(d) ? 1 : 0,
        h: d.open ? 1 : 0,
        e: this.empIntersectsDevice(d) ? 1 : 0,
      })),
      cams: this.cams.map((c) => ({
        id: c.id,
        a: c.angle,
        on: this.camActive(c) ? 1 : 0,
        h: c.hacked ? 1 : 0,
        e: this.empIntersectsDevice(c) ? 1 : 0,
      })),
      lasers: this.lasers.map((l) => ({
        id: l.id,
        on: this.laserActive(l) ? 1 : 0,
        b: r(l.beam),
        h: l.hacked ? 1 : 0,
        e: this.empIntersectsDevice(l) ? 1 : 0,
      })),
      lockers: this.lockers.map((l) => ({ id: l.id, r: l.readyAt <= t ? 1 : 0 })),
    };

    if (p.team === "spectator") {
      Object.assign(snap, this.worldView(p, true, null));
      const moving = p.input && Math.hypot(p.input.mx, p.input.my) > 0;
      snap.me = {
        x: r(p.x),
        y: r(p.y),
        d: moving && p.input.run ? 1 : 0,
        dx: r(p.x - (p.input ? p.input.mx : 0) * 42),
        dy: r(p.y - (p.input ? p.input.my : 0) * 42),
      };
    } else if (p.team === "red") {
      Object.assign(snap, this.worldView(p, false, p.name));
      // Hacked guard GPS: Red always knows where every living guard is, even through walls and fog
      snap.gps = this.guards
        .filter((g) => g.alive)
        .map((g) => ({
          id: g.id,
          x: Math.floor(g.x / 80) * 80 + 40,
          y: Math.floor(g.y / 80) * 80 + 40,
          a: +g.angle.toFixed(2),
          ...(!p.disguise && p.alive && g.possessedBy &&
            this.players.get(g.possessedBy) &&
            this.players.get(g.possessedBy).view === "shooter" &&
            this.canViewerSee(g, p.x, p.y, true)
            ? { viewerName: g.possessedBy } : {}),
        }));
      snap.me = {
        x: r(p.x),
        y: r(p.y),
        hp: p.hp,
        armor: p.armor,
        alive: p.alive,
        cur: p.cur,
        a: +p.aim.toFixed(2),
        guns: { ...p.guns },
        grenades: p.grenades,
        infiniteGrenades: this.hasInfiniteGrenades(p) ? 1 : 0,
        hasPad: p.hasPad,
        padSet: !!p.pad,
        disguised: !!p.disguise,
        charges: chargeStatus(this.redPool, this.t),
        disposing: p.disposing,
        reloading: p.reloading,
        reloadProgress: p.reloading
          ? Math.max(0, Math.min(1, 1 - (p.reloadAt - t) / p.reloadDuration)) : 0,
        d: p.moving && p.input.run ? 1 : 0,
        dx: r(p.x - p.input.mx * 42),
        dy: r(p.y - p.input.my * 42),
        respawnLeft: p.alive
          ? 0
          : Math.max(0, Math.ceil(C.respawnMaxSeconds - (t - p.deadAt))),
      };
    } else {
      const g = p.possessed && this.guards.find((x) => x.id === p.possessed);
      const markers = this.guards
        .filter((x) => x.alive)
        .map((x) => ({
          id: x.markerId,
          x: Math.floor(x.x / 80) * 80 + 40,
          y: Math.floor(x.y / 80) * 80 + 40,
          a: +x.angle.toFixed(2),
          mine: x.possessedBy === p.name ? 1 : 0,
          taken: x.possessedBy ? 1 : 0,
        }));
      for (const rp of this.livingReds()) {
        if (rp.disguise && !rp.extraction) {
          markers.push({
            id: rp.markerId,
            x: Math.floor(rp.x / 80) * 80 + 40,
            y: Math.floor(rp.y / 80) * 80 + 40,
            a: +rp.aim.toFixed(2),
            mine: 0,
            taken: 0,
          });
        }
      }
      snap.markers = markers;
      snap.pings = this.pings.map((q) => ({
        k: q.kind,
        x: r(q.x),
        y: r(q.y),
        s: Math.ceil(q.until - t),
      }));
      snap.camSeen = this.cams.flatMap((c) =>
        c.seen
          .map((n) => this.players.get(n))
          .filter((rp) => rp && rp.alive && !rp.disguise)
          .map((rp) => ({
            cam: c.id,
            x: r(rp.x),
            y: r(rp.y),
            n: rp.name,
            a: +rp.aim.toFixed(2),
            hp: rp.hp,
            armor: rp.armor,
          })),
      );
      // Only report current detections; lastSeen/target may otherwise retain stale positions.
      const detectedNames = new Set(this.cams.flatMap((camera) => camera.seen));
      for (const guard of this.guards) {
        if (
          guard.alive &&
          !guard.possessedBy &&
          guard.lastSeen === t &&
          guard.seenPlayer
        ) {
          detectedNames.add(guard.seenPlayer.name);
        }
        if (guard.alive && guard.possessedBy) {
          for (const red of this.livingReds()) {
            if (!red.disguise && this.guardSees(guard, red.x, red.y)) {
              detectedNames.add(red.name);
            }
          }
        }
      }
      snap.detectedReds = this.livingReds()
        .filter((red) => !red.disguise && detectedNames.has(red.name))
        .map((red) => ({ name: red.name, x: r(red.x), y: r(red.y) }));
      snap.extractingReds = this.livingReds()
        .filter((red) => red.extraction)
        .map((red) => ({
          n: red.name,
          x: r(red.x),
          y: r(red.y),
          a: +red.aim.toFixed(2),
          hp: red.hp,
          armor: red.armor,
        }));
      snap.me = {
        view: p.view,
        possessed: !!g,
        charges: chargeStatus(this.bluePool, this.t),
        darkCd: Math.max(0, Math.ceil(this.lightsCdUntil - t)),
        alertCd: chargeStatus(this.alertPool, this.t),
        empCd: Math.max(0, Math.ceil(this.empCdUntil - t)),
        possessCd: Math.max(0, Math.ceil(p.possessCdUntil - t)),
      };
      if (g) {
        Object.assign(snap, this.worldView(g, true, null));
        // A disguise is presented as an ordinary guard, never as a named Red.
        snap.reds = snap.reds.filter((red) => !red.dg);
        for (const red of this.livingReds()) {
          if (red.disguise) {
            p.redLastSeen.delete(red.name);
            if (!red.extraction && this.canViewerSee(g, red.x, red.y, true)) {
              snap.guards.push({
                id: red.markerId,
                x: r(red.x),
                y: r(red.y),
                a: +red.aim.toFixed(2),
                hp: Math.max(0, Math.ceil(red.hp * C.guardHp / C.redHp)),
                c: 0,
                p: 0,
              });
            }
          }
        }
        if (p.view === "shooter") {
          // Only direct shooter-view sightings start or refresh the tracking window.
          const visibleNames = new Set(snap.reds.map((red) => red.n));
          const cameraNames = new Set(snap.camSeen.map((red) => red.n));
          for (const red of this.livingReds()) {
            if (red.extraction) {
              if (!red.disguise && visibleNames.has(red.name)) {
                p.redLastSeen.set(red.name, t);
              }
              snap.reds = snap.reds.filter((item) => item.n !== red.name);
              const extracting = snap.extractingReds.find((item) => item.n === red.name);
              snap.reds.push({ ...extracting, dg: 0, extracting: 1 });
              continue;
            }
            if (red.disguise) continue;
            if (visibleNames.has(red.name)) {
              p.redLastSeen.set(red.name, t);
            } else if (cameraNames.has(red.name)) {
              snap.reds.push({
                n: red.name,
                x: r(red.x),
                y: r(red.y),
                a: +red.aim.toFixed(2),
                dg: 0,
                hp: red.hp,
                armor: red.armor,
                cameraDetected: 1,
              });
            } else {
              const lastSeen = p.redLastSeen.get(red.name);
              if (lastSeen !== undefined && t - lastSeen < C.possessedRedTrackingSeconds) {
                snap.reds.push({
                  n: red.name,
                  x: r(red.x),
                  y: r(red.y),
                  a: +red.aim.toFixed(2),
                  dg: red.disguise ? 1 : 0,
                  hp: red.hp,
                  armor: red.armor,
                  tracked: 1,
                });
              } else {
                p.redLastSeen.delete(red.name);
              }
            }
          }
        }
        snap.me.guard = {
          id: g.id,
          x: r(g.x),
          y: r(g.y),
          hp: g.hp,
          a: +g.aim.toFixed(2),
          armor: g.armor,
          cur: g.cur,
          guns: { ...g.guns },
          grenades: g.grenades,
          infiniteGrenades: this.hasInfiniteGrenades(g) ? 1 : 0,
          hasPad: g.hasPad,
          padSet: !!g.pad,
          reloading: g.reloading,
          reloadProgress: g.reloading
            ? Math.max(0, Math.min(1, 1 - (g.reloadAt - t) / g.reloadDuration)) : 0,
          d: g.moving && g.input && g.input.run ? 1 : 0,
          dx: g.input ? r(g.x - g.input.mx * 42) : r(g.x),
          dy: g.input ? r(g.y - g.input.my * 42) : r(g.y),
        };
      }
    }
    return snap;
  }
}

module.exports = { Game };
