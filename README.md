# Packet Loss – reference implementation

A working (clunky-on-purpose) version of the Packet Loss GDD: 1 Blue "hacker" vs Red infiltrators, server-authoritative, over WebSockets.

## Run (PowerShell)

```powershell
cd packet-loss
copy .env.example .env      # set SESSION_SECRET and DATABASE_URL
npm.cmd install
npm.cmd start
```

The application requires a PostgreSQL database. Set `DATABASE_URL` to a connection string for a local development database, and set `SESSION_SECRET` to a long random secret of at least 32 characters. On Railway, add a PostgreSQL service and set the game service's `DATABASE_URL` to a reference such as `${{Postgres.DATABASE_URL}}` (use your database service's actual name). Keep credentials out of Git and do not expose the database publicly just for the game service.

On startup, the application creates the `users`, `session`, and `feedback` tables and the session expiration index if needed; the database user therefore needs permission to create tables and indexes. Accounts, login sessions, and feedback persist across server restarts, provided `SESSION_SECRET` stays the same for sessions. Active lobbies and matches remain in memory and do not survive a restart. Existing `users.json` accounts are not imported, and the file is no longer read or modified. Set up database backups through your hosting provider.

The PostgreSQL integration test is skipped unless `TEST_DATABASE_URL` points to a dedicated test database. To run it in PowerShell, set `$env:TEST_DATABASE_URL` to that database's connection string and run `node --test test\postgres-auth.test.js`. The test creates tables and removes its own test accounts and sessions; do not use the production database.

Open http://localhost:3100. After login, host a lobby, join an open waiting lobby randomly, or enter a lobby code. New lobbies are private by default; the host can make one open to random joining or switch it back to code-only while waiting. Share the displayed code to invite players. Multiple lobbies and matches run independently. Register two accounts (use a second browser/incognito window), join the same lobby, pick Red and Blue, and have the host click Start. A solo start is allowed for testing.

Players can use **Feedback** at the bottom of the lobby to send the developer up to 1000 characters. Each submission is stored with the logged-in username and a timestamp. To review submissions, connect to the PostgreSQL database using your hosting provider's database tools and run `SELECT username, message, created_at FROM feedback ORDER BY created_at DESC;`.

The host cycles **Difficulty** (Easy / Normal / Hard) next to the lobby privacy button before starting a match. **Easy** makes guards deal 50% damage, shrinks their sight range and view cone, slows their reactions and fire rate, lets guards lose track faster, makes your shots do 150% damage, halves server hack time, speeds hack recharge, speeds health regeneration, and gives Red players and possessed guards 0.4 seconds of invincibility after each hit. **Normal** is the default (guards deal 80% damage). **Hard** (guards deal full damage) behaves as follows. On Normal: weapons have no recoil, minigames stay at their base difficulty, and guards receive one-time alerts instead of tracking extractors through walls. With Hard, weapon recoil is enabled, minigame difficulty increases based on match time and server progress, and guards track active extractors. Routing currently does not scale with difficulty.

Random joining only selects open lobbies waiting to start. The lobby code remains visible during the match so it can be shared. Entering the code of a match in progress joins as a spectator: use WASD to move through walls, Shift to run, and Tab to open the map. Spectators can see the full match, including all players through walls, but cannot interact with it or be seen by active players. After the match, spectators can choose a team for the next round. The host role transfers if the host leaves. Disconnected players can reconnect to their match; an entirely empty lobby is removed after one minute.

During a match, players can use **Settings → Spectator mode** to leave active play temporarily. Extraction, reboot and counterhack attempts are cancelled, and a possessed guard is released. The button then returns them to their original team: Red gets a fresh random spawn with starting equipment, while Blue returns to radar. Spectators see the entire map, so returning players may use information learned while spectating. Players who joined an ongoing match as spectators have no original team to return to; they can choose one in the next lobby.

Choose **Tutorial** on the lobby selection screen to start a solo Red match with tutorial prompts. Red starts with a pistol, SMG, grenades, a teleport pad, and full armor to practice with, and gets them again on respawn. Tutorial lobbies cannot be joined by other players; ordinary matches keep their normal starting equipment. After the Red cards, choose **Move to Blue tutorial** to start a solo Blue match against the Red Bot. Finishing the Blue cards or choosing **Exit tutorial** returns to the lobby selection screen. Matches continue while the prompts are open; if a match ends before you finish, it restarts at your current card.

If a match starts with Blue players and no human Reds, one Red Bot joins for that match. It heads for servers, tries to route around guards, and hacks doors, cameras and active lasers as it encounters them. Device hacks use normal charges and are subject to EMPs. Server extraction uses the normal timer without a mouse challenge and can be interrupted as usual. After taking damage from a guard's bullet, the bot briefly returns fire and flees; it respawns on the normal automatic timer. Its navigation is deliberately basic, so it may take a direct route if it cannot find one avoiding guards.

The MP3 in `public` plays on a loop after login and restarts when a match starts. Open **Settings** at the top right to pause or resume music and adjust its volume. If the browser blocks autoplay, open Settings and click **Play music**. Replace the supplied MP3 at the same filename with a valid, appropriately licensed audio file if playback fails.

Run the gameplay and radar checks with `npm.cmd test`.

## Controls

The yellow controls hint disappears after five seconds and reappears when its message changes.
The lobby, Settings, tutorials, and in-game prompts show touch instructions in mobile mode.

**Touch screens:** Landscape orientation is recommended. The movement joystick and Radar are on the left by default; use **Settings → Touch controls** to swap sides. The choice is saved on the device. Move the movement joystick farther to walk faster, or push it fully outward to run. The aim joystick only aims (the cursor reaches full distance at 75% extension). The red **Shoot** button beside it fires: tap for one shot or hold to spray toward the cursor; while holding, drag from where you pressed to move the cursor and keep spraying. Touch the game view to aim without firing. In portrait orientation the Action and Radar buttons sit in a row above the movement joystick. Tap the weapon card to cycle equipment, or hold it to reload. When you carry a teleport pad, a small button beside the weapon card drops the pad and then teleports back to it. Action near a corpse: tap to steal a nametag or hold to dispose of the body. Otherwise, Action attempts a hack or counterhack at the cursor. Tap a nearby device or server in character view to hack it, or tap targets on the radar. Drag the radar to pan and pinch with two fingers to zoom. Blue can tap guards to possess them, tap empty radar space to alert guards, and use the EMP and blackout buttons. To play a minigame, touch it to start and move the marker. In Maze, keep your finger down until it finishes; in other challenges, lifting it leaves the marker in place while the challenge continues, and you can touch again to move it. During Red extraction, use another finger on the movement joystick.

The pistol is silenced: its shots and hits do not alert guards or create gunshot markers. Guards can still spot players and discover bodies.

Reds and guards regenerate one health per second after eight seconds without damage. Any hit that damages armor also resets the delay; armor itself does not regenerate.

**Red:** WASD move, mouse aim, click fire, Q knife, E cycle weapons in character view; walk over a ready locker to collect its item. To extract a server, get close and click it on the radar or in hack mode. Each accepted extraction attempt spends one shared Red hack charge immediately, even if it is later interrupted or fails; retrying costs another charge. Rejected attempts cost nothing. Play successive mouse challenges while moving with WASD; progress accrues only while a challenge is active, and reaching 100% completes extraction. Failure, cancellation, or death stops extraction but preserves progress; return to the server to try again. F toggles hack mode: click a server/door/laser/camera to hack without firing, or click elsewhere to shoot. The game view has a red tint while it is active. **Tab radar** opens a detailed map with all objects, guards and you (click servers or devices; Esc/Tab closes), Z steals a nametag from a corpse, hold X to dispose of a corpse, Space teleport pad. Red sees approximate guard GPS rings through walls, but guard bodies are only visible in line of sight.

**Maps:** shooter views (Red, possessed guard) show the simplified map: solid walls plus clickable objects. Radar views show the detailed artwork. Press **Tab** to switch between the shooter and radar views. The radar opens zoomed in on your player and follows movement until you pan; close and reopen it to resume following. Scroll zooms around your player while following, or around the mouse after panning. Blue without a possessed guard uses the last guard's position, or the facility center if none. On the radar, **left-drag** to pan or click without dragging to interact with objects. Blue sees red pulsing circles around hacked devices and undisguised Red players currently detected by a guard or camera.

Guard GPS markers on radar and in character view show a translucent directional arc around the approximate location circle. It indicates facing and field of view, not exact position, visibility range, or wall obstruction. Disguised Reds appear as ordinary guard markers to Blue, including their facing indicator.

**HUD:** Match time appears at the top center, server progress at the bottom right, and team status at the upper left. Both teams show health and equipment above their hacking or security panel; Blue shows guard health and equipment while possessing a guard. Blue's blackout indicator shows the remaining active time, then the remaining cooldown, then READY. The cooldown starts when blackout is activated. The blue armor bar sits above the health bar. Green indicates ready or complete, yellow highlights active modes and cooldowns, and red highlights low health. Game updates appear at the lower left; the bottom-center panel shows context-sensitive controls.

When Red dies, a grey-tinted map shows numbered spawn points and the auto-respawn countdown under match time. Scroll to zoom, drag to pan, and click a spawn to start an early-reboot minigame at that point. On failure, choose a point to retry; when the countdown ends, automatic respawn chooses a random spawn as usual.
**Blue:** click UI/map markers to close open doors, possess a guard, or counterhack an extracting server or Red-hacked camera or laser. While possessing a guard, point at a target and press Space or right-click; Space reloads when no target is under the cursor. On touch, tap a target or aim at it and tap Action. Server counterhacks opened from guard view use a transparent window and allow movement with WASD or the movement joystick; firing is disabled until the challenge ends. Losing the guard interrupts the attempt. Z sends nearby available guards to investigate the mouse location and marks it for Blue in radar or guard view; X deploys an EMP at the mouse location in radar or guard view; F blackout; Tab toggles view, Esc exits possession. During a blackout, Blue's radar and guard view have a green night-vision tint without changing visibility. Both team tints darken the game view slightly without affecting the HUD. Possessed guards can move with WASD in either view; shooting remains disabled while the radar is open.

Doors start closed. Red can spend one charge to open a closed door; it stays open until Blue spends one charge to close it. Blue's closure also lasts until Red reopens it. Clicking a door already in the desired state costs nothing. Corpses do not block doors or change their state.

Cameras and lasers start active. Red can spend one charge to disable either until Blue spends one charge to restore it. Repeating an action on a device already in the desired state costs nothing.

While a Red player is extracting a server, their exact position, name and health are revealed to all Blue players on radar and in possessed guard view, even through walls and while disguised. Starting extraction alerts available guards within 800 pixels to the server. Except on Hard, starting minigames sends no additional guard alerts, but normal guard sight, camera detection, and pursuit still apply. On Hard, starting each minigame alerts available guards across the map to the player's current position. Those alerts do not redirect guards already chasing a player or under possession. Hard also redirects unpossessed guards to pursue an extractor's continuously updated position through rooms, even if they were chasing someone or lose sight; when extraction stops, they can search the last location. Guards need normal sight and line of sight to shoot, including at a disguised extractor.

Possessed guards see the same approximate GPS markers for guards and disguised Reds, including through walls. A visible disguised Red looks like an ordinary guard to Blue, without a player name. When a possessed guard directly sees an undisguised Red, Blue sees the Red's name and that Red sees the guard player's name; the guard player's name stays hidden while the Red is disguised. Visible players and guards show health bars. AI guards move at half Red speed while patrolling or investigating and 75% while chasing; possessed guards move at full Red speed.

AI guards discover undisposed guard corpses they see or walk over, alerting Blue and invalidating any disguise taken from that corpse. A discovered corpse's nametag can no longer be stolen. Disposing of a guard corpse removes it from the game and prevents later discovery; Red corpses remain visible.

The EMP does not cost a security charge and is visible to both teams. It temporarily closes doors and activates cameras and lasers within its field; even a partial overlap affects a door or laser. When the field ends, devices return to their underlying state. Blue can still counterhack a camera or laser during the EMP to restore it permanently; a temporarily closed door must wait until the field ends before Blue can close it permanently. Red cannot start device hacks or server extraction if the hacker or target is inside the field. Ongoing extraction stops if the server or hacker enters the field, retaining its progress. The alert and EMP cooldowns, radius, and duration are adjustable in `game/config.js`.

**Weapons and lockers:** Guns have reloadable magazines and unlimited reserve ammunition. Red starts with a pistol and can find an SMG; each guard starts with both. In character view, press Q for the knife or E to cycle pistol, SMG, and grenades, skipping unavailable or empty weapons; grenades start at zero and lockers supply up to three. A knife swing shows a translucent red cone for 0.25 seconds at the attack location, matching its range and direction; damage is applied at the moment of the swing. Red and possessed guards collect ready lockers by walking over them. Lockers can provide SMGs, grenades, armor, or teleport pads. Guards retain their supplies between possessions until death; a respawned guard starts fresh. During a minigame Escape gives up the challenge instead of exiting a guard.

Grenades destroy wall sections within their blast radius for the rest of the match. The openings affect movement, sight, bullets, and guard and bot navigation; doors remain separate and can still block an opening. The radar paints cleared wall areas as floor, while character views show the remaining walls. Damage from the blast itself is still blocked by walls that existed at the moment of detonation. Walls reset for the next match, and other lobbies are unaffected.

A placed teleport pad appears as a small blue dot on radar and in character view for everyone, even through fog. The dot disappears when the pad is used or its owner respawns.
Possessed guards can walk through closed doors, but walls still block them. Closed doors continue to block Red players, bullets, and line of sight.
In a possessed guard's shooter view, a Red player you see remains visible at their current position for 10 seconds after leaving sight. Each new sighting refreshes the timer. Tracking ends if Red dies or you release the guard; the extra visibility does not apply to the radar.
Active cameras also reveal undisguised Reds on Blue's radar and possessed-guard shooter view while they are detected. Their displayed vision cones stop at walls and closed doors. Nearby AI guards investigate the nearest camera-detected Red and follow updates while the camera sees them; once the sighting ends, they investigate the last reported position before returning to patrol. Possessed guards and guards already chasing a player are not redirected.

**Mouse minigames:** Each extraction, server counterhack or early reboot randomly selects one of seven challenges: Flappy, Maze, Meteors, Ghost Run, Routing, Orbit Lock, or Scanner. Click anywhere inside the game within the entry window to start. Maze ends after completing two paths while staying ahead of the red trail; each path starts at the cursor with a new head start. Ghost Run ends after collecting all yellow dots without being caught; ghosts start blue and harmless for two seconds, then return to their usual colors and the red ghost slowly follows the cursor. Routing ends after completing two screens of numbered nodes in order; their positions change each screen. These three finish when their objective is met rather than on a timer. The other four remain timed. During extraction, each completed challenge is replaced by another random challenge that must be clicked to start; extraction progresses only while a challenge is active and finishes at 100%. The default total active extraction time is 20 seconds, and each timed extraction challenge lasts 5 seconds; both are configurable in `game/config.js`. Counterhacks retain their separate duration, and reboots remain bounded by the automatic respawn timer. Follow the on-screen instructions and keep the pointer inside the game area after starting; leaving the board or window fails the challenge, and a notification explains why. Extraction and possessed-guard counterhack windows are transparent so the map remains visible; radar counterhack cards are opaque. Blue gets one server counterhack attempt per extraction. Closing an open door or counterhacking a hacked camera or laser is immediate and costs one security charge. Red can retry reboots until the automatic respawn timer expires. The visual challenge runs in the browser; the server checks the attempt and timing but does not independently verify every mouse movement or objective.

Server counterhack attempts require an available Blue security charge, and spend it only on success. A success interrupts extraction, removes 60% of the server's accumulated progress (leaving 40%), and locks the server for 5 seconds. For example, 75% progress becomes 30%. Each server also has a 20-second counterhack cooldown starting when an attempt begins. These timings and the extraction range can be adjusted in `game/config.js`.

## Architecture

- `server.js` – Express + express-session + bcrypt auth (`/api/register|login|me|logout`); WebSocket `/ws` accepts connections only if the session has a username (checked on upgrade). Runs the game tick at 30 Hz.
- `game/game.js` – all rules, guard AI, and per-role snapshot filtering (Red never receives Blue-only info, Blue only gets radar markers). The client only sends inputs (`input`, `act`); the server decides everything.
- `game/map.js` – loads `game/facility.json` (servers, lockers, cameras, spawns, doors, lasers, patrol routes: one per line, easy to edit) and `game/walls.json` (the ~2200 generated collision rectangles), applies `map-edits.json`, and adds collision lookups plus a grid BFS path finder for guards. `game/config.js` – every tunable number. `game/geom.js` – collision helpers.
- `public/facility.png` – the GDD map artwork, drawn as the background. `tools/build_map.py` – generates `game/facility.json` from it (see below).
- `public/` – vanilla canvas client (`client.js`), `index.html`, `style.css`.

### Reading and changing the code

- Start with `game/config.js` for gameplay values. In `game/game.js`, the section headings
  follow the match lifecycle: lobby, setup, incoming messages, actions, combat, the main
  tick, guard AI, victory, and the snapshots sent to clients.
- `server.js` handles authentication and WebSocket connections. It creates a `Game`,
  passes incoming messages to `Game.handle`, and calls `Game.tick` at the configured rate.
  Each tick advances the simulation, checks for a winner, and sends role-specific snapshots.
- `public/client.js` collects input and draws the latest snapshot. Its sections cover
  authentication, input, minigames, drawing, and the HUD. The server, not the browser,
  decides the game state.
- Some short names remain in the messages shared by server and client. For example, `t`
  identifies a message type, `mx`/`my` are movement directions, `ax`/`ay` are world-space
  aim coordinates, and charge status uses `a` (available), `m` (maximum), and `n`
  (seconds until the next recharge). Change both sides together if you rename message fields.
- Positions use world pixels: `x` increases to the right and `y` increases downward.
  Rectangles use `x`, `y`, `w`, and `h` for top-left position, width, and height.

## The map

The level is the real map from the GDD (`High-Tech Data Center Facility Map.png`), drawn at 2x (world is 2690 x 2338).
`tools/build_map.py` turns the artwork into game data. You only need to run it if you change the artwork or its marker lists:

```powershell
pip install pillow numpy scipy
python tools\build_map.py
```

- **Walls:** the black wall ribbons and furniture in the artwork become ~2200 collision rectangles (flood fill of the lit floor; closed-off rooms are solid).
- **Servers, lockers, cameras, spawns:** read off the GDD blueprint (red triangles, green squares, blue cones, pink rings) and snapped to walkable floor. 3 servers, 9 lockers, 8 cameras, 8 entrances.
- **Doors and lasers:** the artwork has none, so I placed 6 doors at room entrances and 2 lasers in corridors (`DOOR_GUESSES` / `LASER_GUESSES` in the script).
- **Patrol routes:** 3 circle the server rooms, 5 cover the rest of the building.

## Adjusting walls by hand

1. In a match press **F2** to show the collision walls (red) and the world coordinates under your mouse.
2. Put rectangles in `game/map-edits.json` (world coordinates, `x`/`y` = top-left, `w`/`h` = size):
   ```json
   {
     "addWalls":    [ { "x": 1000, "y": 800, "w": 200, "h": 20 } ],
     "removeWalls": [ { "x": 500, "y": 600, "w": 80, "h": 80 } ]
   }
   ```
   `addWalls` makes an area solid (also blocks bullets and sight). `removeWalls` carves an area out of existing walls.
3. Restart the server (`Ctrl+C`, `npm.cmd start`) and refresh. Guard pathfinding picks the edits up automatically.

Edits survive re-running `tools/build_map.py` because that only rewrites `facility.json`. The outer border is just walls too, so add/remove rectangles there the same way. Doors, lasers, servers, lockers, cameras and spawns are in `facility.json` (or the lists in `tools/build_map.py`).

## Deviations from the GDD

- One global room; teams picked in the lobby.
- Dash from the earlier demo is not included.
- Corpse disposal is hold-C for 5s instead of mashing.
- Some closed rooms in the artwork have no visible doorway, so they are solid decoration.
- Control keys and several timings (such as the server counterhack lockout) are configurable; camera and laser hacks do not expire on a timer.
