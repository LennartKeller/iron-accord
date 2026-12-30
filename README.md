# iron-accord

A touch-first, installable web reimplementation of [Commander Wars](https://github.com/Robosturm/Commander_Wars)
(an Advance Wars clone). Commander Wars is vendored as a submodule at
`ext/Commander_Wars` and used as the source of game logic, data and assets.

## Play

- **Quick play** starts Crosspaths against the computer. You start with four
  units on a small map. During a match, choose **Menu → New game → Quick play → Start**.
- **Menu → Maps** opens a gallery of seven recommended boards. Choose **All maps**
  to browse all 570, star favourites or combine player count, size, category,
  naval and pre-deployed filters. The previews show the terrain and starting
  forces. Estimated length uses area, players and starting units.
- **Menu → New game** sets up the current map. Choose **Play computer** or **Pass & play**,
  adjust seats and rules, then press **Start**. The browser remembers opponent,
  controller and fog preferences. Maps keep their alliances and starting
  balances by default. Switch to **Free for all** or enter common funds to
  override them.
- Tap a unit to see its movement range in mint. Pick a destination to preview
  the route, movement cost and terrain defence. Tap another reachable tile to
  change the route before giving an order. A check mark means a unit has acted.
- **Fire** highlights targets. Tap one to preview the strike and counterattack.
  The hatched part of each health bar shows estimated damage. Confirm with
  **Fire** or use **Back**. After the last shot, the panel shows actual losses.
  **Continue** skips the animation. Tap an enemy to see its threat area. Stripes
  show where it can already shoot and light shading shows its reach after moving.
- Use **Next** or **N** to cycle through ready units. On a wide screen you can
  select them from the sidebar or collapse it for a larger map. Tap the player
  emblem to check players and funds.
- When only production remains, **Base** cycles through affordable sites.
  The build menu lists affordable units first, with the balance after each
  purchase. Tap an owned cannon or other special building to aim, review and
  confirm its order. If a friendly unit is standing on it, open that unit's menu.
- Pinch or scroll to zoom, drag the battlefield or minimap to pan, or use
  **Menu → Fit map** for an overview. The minimap hides when the board fits.
  **Menu → Settings → Reduce motion** replaces animated effects with still
  feedback. The game also respects your device's reduced motion preference.
- During computer turns, tap the speed button to cycle through **Normal**,
  **Fast** and **Instant**. Settings remembers the choice. Tap the hit count
  to review incoming fire, then a report row to locate a numbered impact.
  Concealed attackers remain anonymous. The report lasts until you end the turn.
- **Pass & play** can cover the board between players when every seat is human.
  The next player taps **Reveal my turn** to see the position and any attacks.
- **Coordinated (experimental)** combines attacks, makes space for captures and
  adjusts reinforcements. **Commander Wars**, **Greedy** and **Planner** are
  also available. See [AI design and match results](docs/coordinated-ai.md).

## Saves and replays

Completed orders and turn changes autosave on this device. Reload to resume
with the same combat luck. Opening a different map link previews it in setup.
**Cancel** returns to the current match. **Start** replaces the autosave.

Choose **Menu → Saves & replays** to name a copy, update it, rename it, load it or delete it.
The autosave uses local storage and named copies use IndexedDB. Clearing site
data removes both. **Export save** downloads a playable JSON file. Importing
one adds a separate copy. If the header reports **Position only**, save a
named copy or export before reloading to keep the full recording. Settings
explains the save indicator on small screens.

**Watch replay** opens a separate board. Play, change speed, drag the timeline,
tap a tile to inspect it, or step with the arrow keys. Hold Shift with an arrow
to jump between turns. The coloured bands track turns. Tap a numbered marker
to jump to an attack or capture. Tap a group repeatedly to cycle through its
orders, or use **Moments** to pick one from the list on a phone.

During a live human match the view follows the human seat. Finished matches
and AI-only games allow switching perspectives. A single player's timeline
marks only their own attacks and captures. The active-player view shows turn
bands only. Use **Results** after a game to see spending, casualties, territory
and key orders that jump directly into the replay. Older saves start recording
on first resume.

**Export replay** creates a view-only file. Import it through **Saves & replays** to
watch without replacing a game. In a shared recording of a finished match,
choose **Results** to jump to the turning points. Playback requires compatible
rules.

**Both file types include hidden information.** Share after the game if
secrecy matters.

## The core idea

Commander Wars keeps its game *content* — units, COs, weapons and damage
tables, terrain, actions, movement tables — in ~644 plain-JavaScript files under
`ext/Commander_Wars/resources/scripts/`, executed by Qt's QJSEngine against C++
host objects. **638 of those 644 parse in V8 unmodified.**

So this project does not re-implement the rules. It implements the *host object
surface* the scripts call into (`src/host/`) and then runs Commander Wars' own
scripts against it. Damage formulas, balance tables and CO logic come along for
free, and stay in sync with upstream.

This is not just cheaper, it is more correct. `WEAPON_TANKHUNTER_GUN` declares
its own `damageTable` but its `getBaseDamage` reads `WEAPON_HEAVY_TANK_GUN`'s
instead, leaving its own table as dead data. Extracting tables by hand would
ship silently wrong damage for that unit.

## Layout

| Path | Purpose |
|---|---|
| `src/scripts/` | Loading CW scripts: syntax repair, pluggable evaluator (Node `vm` / browser iframe) |
| `src/host/` | TypeScript shim of the C++ host objects (`Unit`, `Terrain`, `Player`, `GameMap`, `GameRules`) |
| `src/maps/` | QDataStream reader, `.map` deserializer, render-ready scene format |
| `src/game/` | Bootstrap, pathfinding, rules, snapshots, saves and replay history |
| `src/ai/` | Agent-agnostic layer: action space, observation tensors, step environment, and the heuristic agent |
| `src/render/` | Canvas2D renderer, camera, tactical overlays, combat effects and sprite recolouring |
| `src/input/` | Unified touch / mouse / pen pointer controls |
| `src/ui/` | Shared feedback, visibility, portraits, tactical panel, turn focus and replay markers |
| `web/` | Responsive battlefield, order controls, map gallery, setup, save library, results, replay viewer and offline worker |
| `tools/` | Offline build (`build-data.ts`) and diagnostics (`scan-maps.ts`) |
| `test/` | Vitest suites and Playwright browser checks |

## Deploying

Pushing to `main` builds and publishes to GitHub Pages
(`.github/workflows/pages.yml`). The workflow checks out the Commander_Wars
submodule, regenerates `data/` from it, and builds the site for the
`/<repo>/` path a project site is served from — `data/` is generated rather
than committed, so the submodule is what the deploy actually depends on.

The workflow enables Pages itself via `actions/configure-pages`, so there is
nothing to switch on by hand. If your account or organisation blocks that, do it
once under Settings → Pages → Source → GitHub Actions instead — the symptom of
it being off is a successful build followed by the deploy failing with a 404.

The production service worker installs the page, hashed JavaScript and CSS,
rules, sprites, colour tables, map index and seven recommended scenes. Wait for
**Ready offline** in **Settings** before disconnecting. Other maps and sounds are cached
on first use. Saves embed their own map. On iPad, use Share → Add to Home Screen.

## Commands

```bash
npm run build:data    # build the assets and compare all 570 scenes with their source maps
npm run dev           # dev server; open the printed URL
npm test              # run the test suite
npm run typecheck
npx playwright install chromium  # one-time browser download
npm run build
npm run test:browser   # desktop and phone Chromium, including offline relaunch
# Optional WebKit tablet checks
npx playwright install webkit
TEST_WEBKIT=1 npm run test:browser -- --project=tablet
npm run golden:check   # do the recorded games still reproduce? (also part of npm test)
npm run golden:update  # accept a deliberate rules change and re-record them
node tools/upstream-diff.ts test/fixtures/upstream/<game>.rec.gz   # compare with the real Commander Wars
```

**The engine is checked against the real game.** `test/fixtures/upstream/` holds
games played by Commander Wars itself; `npm test` replays each player-turn from
the real game's board and requires the real game's next board. See
[differential testing](docs/upstream-differential.md) for how to record more and
what it cannot see.

**Golden replays pin the rules.** `test/fixtures/golden-replays.jsonl.gz` holds 40
recorded games with a digest of the position after every action and of the legal
action set at every turn. `npm test` replays them, so any change to what the engine
produces — damage, movement, vision, luck consumption, what is legal — fails there
first, naming the game, the action and the part of the state that moved. If the
change was intended, `npm run golden:update` reports where each old game departs and
re-records the set; commit the fixture with the change. Self-play data recorded
before such a change no longer replays and has to be regenerated — which is exactly
what went unnoticed in September 2026, when two fixes invalidated a month of
training games without a single test failing. Bumping the Commander_Wars submodule
can trip it too, and should.

Browser tests require generated `data/` and a production build. If the build uses
`IRON_ACCORD_BASE=/iron-accord/`, pass that same environment variable to
`test:browser`. CI runs these checks before publishing and uploads browser traces
and screenshots if a check fails.

Production builds include only runtime assets from `data/`; local training datasets
are excluded. See [the core debug audit](docs/debug-audit-2026-09-10.md) for recent
fixes, validation, and remaining limitations.

`build:data` must run before `dev` — it produces `data/`, which is the dev
server's public directory, including `scripts.json` (the Commander Wars scripts,
pre-repaired and in load order).

For a reproducible fresh board, add `?new=1` to explicitly replace the autosave.
With a valid save and no fresh-start flag, gameplay commands are ignored.
On a fresh board, `?map=<id>` picks a map, `?select=x,y` picks a unit up (or opens a
factory's build menu), `?to=x,y` walks it to a destination and opens the action
menu, `?build=UNIT_ID` produces a unit at a selected building, `?do=ACTION_ID`
performs an action instead of opening the menu, `?fog=1` starts with fog of war
on, and `?ui=maps|setup|settings` opens a dialog on load. Maps in the `pre-deployed`
category start with units on the field. Startup commands are removed from the URL
after loading so a subsequent reload resumes the match.

Everything runs under bare `node` (no build step) — the code avoids TypeScript
syntax that Node's type-stripping rejects, notably constructor parameter
properties.

## Current state

**Working**

- The browser bundle includes 383 Commander Wars scripts.
- `ACTION_FIRE.calcDamage` runs against the shim. 2,762 weapon/defender pairings
  reproduce the scripts' own `getBaseDamage` exactly.
- Terrain defense with the HP-reduction malus matches `game/unit.cpp`.
- All 570 bundled maps parse. The build compares each generated scene with
  the source map and checks that all 261,539 tiles, 23,266 buildings and
  5,823 units on the opening boards have artwork.
- Terrain autotiling comes from running the Commander Wars terrain scripts
  (`getSurroundings` is ported), so sprite ids match the desktop client without
  reimplementing the tiling rules. The build ships 968 sprite sheets and skips
  unavailable optional layers. Destroyed terrain updates on both maps.
- Canvas2D renderer with player-colour recolouring, and pan / pinch-zoom /
  tap-select that works with touch, mouse and pen through one code path.
- The scripts boot **in the browser** (hidden-iframe sandbox), so the rules
  engine and the renderer now run in the same process.
- Movement: costs come from the movement-table scripts, range is capped by fuel,
  enemies block and allies may be passed through but not stopped on.
- Each turn refreshes the player's units and pays out building income. Spent
  units dim and show a check mark.
- **The action system runs on the Commander Wars action scripts.** The menu is
  built by asking each `ACTION_*.js` whether it `canBePerformed`, and choosing
  one calls its `perform`. Wait, Capture, Fire, Join and Load all come from
  upstream rather than being reimplemented.
- Live play and replays share movement trails, muzzle flashes, projectile
  paths, explosions, smoke, damage labels and capture flags. The effects run
  independently of combat luck.
- Capture: HP-proportional capture rate, ownership transfer at 20 points.
- Production: factory menu priced from the unit scripts, funds charged, built
  units spent for the turn.
- Fog of war: vision from units and owned buildings, shared between allies.
  Standard fog leaves the map layout and buildings visible and hides only enemy
  units; full shroud is a separate mode.
- Scripted victory conditions, including losing an HQ or running out of forces.
- Status badges: HP digit on damaged units, plus low-fuel, low-ammo, capture and
  cargo markers, drawn with Commander Wars' own icons.
- A map browser with search and player/size/category filters, and a game setup
  screen for fog mode, starting funds, unit limit, income rate, and each seat's
  army, team and controller.
- Transport: loading onto APCs, landers and the rest per each transport's own
  list and capacity, cargo leaving the board while carried, and unloading onto
  adjacent passable tiles (a boat must be beached or in harbour, not in open
  water).
- Multi-step actions driven generically, so ACTION_MISSILE, ACTION_FLARE and the
  support family work rather than being unreachable.
- Destructible structures: pipes, walls and damaged buildings can be attacked.
- Lifecycle hooks: `startOfTurn` and `endOfTurn` for units, buildings, terrain
  and players, plus death hooks; timed combat buffs apply and expire.
- Turn-start upkeep: aircraft and ships burn fuel, units on owned buildings
  repair and resupply, all driven by the scripts' own `startOfTurn` hooks.
- Snapshot and restore of full rules state (~0.003 ms per cycle), for search and
  for reinforcement-learning rollouts.
- A heuristic AI that plays a full game: it scores every legal action in funds
  and takes the best one. Beats a random opponent 100% from either seat, and
  decides in about 3 ms on a 19x12 board. Set a seat's controller to `ai` in the
  setup screen, or use `?ai=2` / `?ai=all`.
- An agent-agnostic layer in `src/ai/`: serialisable action descriptors, a
  channels-first observation encoder, and a `reset` / `legalActions` / `step`
  environment. A heuristic, a tree search and a learned policy all see the same
  interface. Random-vs-random runs at ~12,000 steps/sec and is reproducible from
  a seed.

**Remaining gaps**

- CO powers, power meters and most CO-specific bonuses.
- Weather and full progression for unit veterancy.
- Campaign events and scenario-specific scripts. Campaign maps are playable
  as skirmishes.
- Some artwork layers have no corresponding asset in the pinned sprite index.
  The renderer uses the available layers. A sprite atlas could reduce requests.

## Notes for future work

**Balance is not Advance Wars 2.** Commander Wars rebalanced: mech MG vs
infantry is 85 (AW2: 65), recon MG vs infantry 115 (AW2: 70), forest is 3
defense stars (AW2: 2). If authentic AW feel is wanted, swap the damage tables —
they are data.

**Scripts need sloppy mode.** There are duplicate parameter names
(`forest.js` has `function(terrain, map, map)`) and implicit globals. `Global` is
the sandbox global itself (`general/global.js` does `Global = this`), so a
script's top-level `var INFANTRY = ...` becomes `Global.INFANTRY`. In the browser
a hidden same-origin iframe provides the equivalent of Node's `vm` context.

**Animations can be no-ops.** Stubbing `GameAnimationFactory` lets every unit and
CO script run headless, so the rules engine does not depend on a renderer.

**QDataStream writes `float` as 8 bytes.** Qt defaults to
`QDataStream::DoublePrecision` and Commander Wars never overrides it, so every
C++ `float` occupies eight bytes on the wire. Reading them as float32 desyncs
the stream; this single issue caused three separate parse failures.

**Recolouring is a colour-table lookup, not a tint.** `system/frac_matrix_shader.glsl`
is the whole specification: `texture2D(colorTable, vec2(color.r, color.g))` with
alpha passed through. A sprite's red and green channels are *coordinates* into a
lookup image. Because the coordinates are normalised, the table's size sets the
resolution: player tables are 256x256 and index 1:1, while terrain biome
palettes are 64x64 so each axis divides by four. Terrain index colours are
authored as multiples of four with blue fixed at zero.

**The biome palette variant matters more than it looks.** `game/gamerules.h`
defaults `m_mapPalette` to 0 ("Default"), which falls back to each terrain's own
`getDefaultPalette()` — and that combination renders sea *purple*. Real maps set
a style in their GameRules block, which is in the part of the `.map` this reader
skips. `src/maps/loadmap.ts` assumes "Clear AW DS" until GameRules parsing lands;
that is the one place the renderer knowingly guesses.

**Fogged is not Shrouded.** `Player::getDefaultClearVisionType` gives standard
`Fog_OfWar` an unseen state of `VisionType_Fogged` — terrain and buildings stay
visible, only units are hidden. Only `Fog_OfShroud` starts the map
`VisionType_Shrouded`. Collapsing the two makes buildings appear to "de-fog"
when a unit walks past them, which is not how Advance Wars behaves.

**A building's `actionList` decides what it can produce, not its
`constructionList`.** `TOWN` and `HQ` both declare a full unit roster, but
neither lists `ACTION_BUILD_UNITS`, so neither can build — the roster is dead
data, exactly like `WEAPON_TANKHUNTER_GUN.damageTable`. Gate on
`BUILDING.getActions()`.

**A tile with a building answers as the building.** `Terrain::getID()` returns
the *building's* id when there is one, and both movement tables and terrain
defence key on it. Returning the raw terrain id made harbours impassable to
ships (so a fleet could never come home to repair) and gave cities and HQs the
defence of the plains beneath them — 1 instead of 3 and 4, which mis-priced
every city fight in the game.

**Capture progress is lost on any move.** `Unit::moveUnitToField` resets capture
points before relocating. Without it a unit banks 19/20 on a worthless town and
spends it on an HQ next turn, and driving a capturer off a property costs the
attacker nothing. The matching subtlety: `Unit::moveUnit` only relocates when the
path has more than one point, so a unit acting in place must not be run through
`moveUnitToField` at all.

**Fuel may go negative; that is how aircraft crash.** `setFuel` clamps against
`maxFuel` but never against zero, and `GameMap::checkFuel` destroys units whose
fuel went below zero at their owner's next turn. Flooring at zero made air and
naval units immortal and removed the airport-tether entirely.

**`canMoveAndFire` is a script decision, not a range test.** Battleships,
carriers, cruisers and gunboats all move and fire despite being indirect.

**Fog needs terrain concealment to mean anything.** A tile whose terrain
conceals (forest, reef, ruin, fog) is only revealed to a viewer standing
adjacent, unit vision includes terrain bonuses (infantry see 5 from a mountain,
not 2), and building vision defaults to 0 rather than lighting a 2-tile radius.
Separately, an enemy the mover cannot see must NOT block pathfinding — otherwise
the movement overlay silently reveals every hidden unit's position.

**`UnitType` is a bitmask.** Ground 1, Hovercraft 2, Infantry 4, Air 8, Naval 16
(`game/GameEnums.h:178`). Guessing an ordinal sequence makes every type
comparison fail silently — repair matching falls back to construction lists, so
common units heal by accident and everything else never does. Defining
`AiTypes_Human` correctly also flips the scripts' "is this a human player"
branches, which then reach the achievement scripts — so those have to be loaded.

**Zero means unlimited, and zero funds is correct.** `ACTION_BUILD_UNITS` tests
`unitLimit <= 0`, so a unit limit of zero is the engine's own "no cap" value
rather than an unset one. Starting funds are likewise 0 in 1,495 of the 1,496
player slots across the bundled maps, because Advance Wars pays the first turn's
income immediately. Both are faithful defaults; the setup screen now spells out
what they mean instead of showing a bare 0. Every configurable rule is clamped in
`sanitizeConfig`, not just in the form — the values flow into the Commander Wars
scripts, which never anticipated a negative.

**Loading onto a transport needs the tile to be selectable.** A tile held by an
allied unit is not somewhere a unit can *stop*, but it is a legal action target;
that distinction (`canStop` vs `canAct` in the pathfinder) is what makes Load and
Join reachable at all.

**`web/` was missing from the tsconfig `include`.** The app entry point was not
being typechecked at all, so a deleted function went unnoticed until it threw in
the browser. It is included now; `npm run typecheck` covers `src`, `test`,
`tools` and `web`.

**The script RNG is global and must be reseeded per episode.** Commander Wars'
scripts draw combat luck from a single `globals.randInt` stream. Building a
fresh game does not rewind it, so two episodes from the same agent seed diverge.
`GameEnvironment.reset()` reseeds it; without that, reinforcement-learning
rollouts are not reproducible.

**A missing host method fails silently, not loudly.** Script entry points are
wrapped in try/catch so one bad call cannot abandon a turn, which means a gap
shows up as a warning and a half-applied action rather than a crash. Playing
random games and counting the warnings is the fastest way to find them — it took
the count from 259 to 0. `ACTION_CANNON_FIRE` gating on `getFireCount` is the
canonical example: without it the damage lands and the cooldown never ticks.

**Fitting a big map makes tiles untappable.** A 70x40 board fits a tablet
viewport at roughly scale 1, which is 16 CSS pixels per tile — about 4mm, and
narrower than two drag thresholds, so a thumb tap registers as a pan and the
board appears to ignore input entirely. The battlefield uses `minFitScale`
to keep large maps pannable with tappable tiles on entry. Pinching out or
choosing **Fit map** allows the lower `minScale` for a full overview.

**A late-arriving sprite must request a repaint.** `render()` is synchronous and
peeks a decoded-sprite cache, so a sprite requested for the first time is missing
from that frame. Without a callback when it finishes decoding, the artwork only
appears on whatever render happens next — a freshly built unit stayed invisible
until the following click. `SceneRenderer.onSpriteReady` closes that gap, and
in-flight requests are de-duplicated so a frequently-drawn frame does not pile up
handlers.

**`isFinalStep` and `getStepInputType` are side-effecting.** `ACTION_UNLOAD`
writes into the action buffer and advances the input step from inside *both* of
them, so a multi-step driver must call them fresh each iteration, in that order,
and never cache the result. `setAllFields(true)` with no points added means the
whole map is selectable, not nothing — that is how ACTION_MISSILE picks a target.

**Threat is what it costs *us*, not what the enemy is worth.** A threat map
denominated in the attacker's build cost made a heavy tank's mere presence
outweigh every attack on the board. It stores an expected fraction of health
lost; callers multiply by their own unit's value.

**An attack must not be charged for exposure twice.** `scoreAttack` prices the
counter-attack explicitly, so adding the threat map on top double-counts the
risk badly enough that the agent refuses every trade and ends its turn.

**A unit that cannot capture must never park on a capture target.** The first
version of the agent walked its artillery onto the enemy HQ, permanently
blocking its own infantry, and stalemated every game it should have won.

**Enumerating actions must not perform them.** `beginAction` completes a
single-step action on the spot, so the AI's move enumeration has to use the
non-performing `probeAction`; otherwise merely *considering* a move spends the
unit.

**Sprite ids must come from the scripts, never from the scene.** A scene carries
only its *starting* units and buildings, so deriving artwork from it leaves
anything created or captured during play with nothing to draw — a built RECON
was simply invisible. Units and buildings are both re-resolved through their
scripts each frame, and `resolveUnitSprites` / `resolveBuildingSprites` clear
before resolving so a repeat call replaces rather than appends.

The asset build has the matching half of this: it resolves the whole unit roster
against every army, and every building against every owner, so the artwork for
anything buildable or capturable ships even when no map starts with it. Of the
164 sprite ids a full roster needs, 42 were missing until that pass was added;
another 48 do not exist in Commander Wars at all and are skipped, as the desktop
client also does.

**Actions do their real work in animation callbacks.** `ACTION_CAPTURE.perform`
only *starts* a capture; the building changes hands inside
`performPostAnimation`, which the engine invokes when the animation ends. A stub
animation system that swallows `setEndOfAnimationCall` leaves capture and combat
silently doing nothing. `src/host/animation.ts` records those callbacks and
flushes them synchronously after `perform` returns.

**`map.spawnUnit` takes coordinates first.** The scripts call
`map.spawnUnit(x, y, unitID, owner)`. Our own helper is deliberately named
`addUnit(unitID, owner, x, y)` — two same-named methods whose first two
arguments differ in meaning is a mistake waiting to happen, and the type checker
caught every call site the moment they were separated.

**The game recorder is a permissive proxy.** Scripts call a wide scatter of
methods on it for replay bookkeeping. A missing name would throw mid-action and
abandon the action half-applied, so it answers to anything with a no-op.

**Team defaults depend on the map.** Many files leave every team at zero.
In that case `loadIntoGameMap` assigns a team per seat. When the file
distinguishes teams, the loader keeps its alliances. The setup screen gives
the groups consecutive numbers, preserving which players are allied.

**Sprites are scaled to tile width, not squashed to the tile.** `game/unit.cpp`
does `setScale(imageSize / anim->getWidth())` and anchors bottom-centre, which is
what lets mountains, forests and units stand above their own tile.
