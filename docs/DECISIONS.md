# Decision log

The specification marks all numbers and many mechanics as proposed defaults. Where it left a decision open,
this is what was implemented and why.

## Time and speed
- **Tick = one simulation second.** A game hour is 150 ticks and a game day 3,600 ticks. The default time limit
  is 24 game days (86,400 ticks).
- **Speed presets** set ticks per real second: Blitz 36 (~40 min), Rapid 12 (~2 h), Standard 6 (~4 h),
  Extended 1 (~24 h), Marathon 0.25 (~4 days). Targets are not guaranteed durations: matches can end early by
  conquest.
- The spec's "base seconds" are real seconds at **Standard** speed; data stores them as-is and the engine multiplies
  by `BASE_SECOND = 6`. Infantry (90 base s) therefore takes 90 real seconds at Standard and 45 at Rapid.
- Server tick is 250 ms (spec prototype). Each server tick applies queued commands, then runs as many simulation
  ticks as the preset requires. Combat rounds happen every half game hour (75 ticks) per engagement; economy
  income every 15 ticks.

## Economy
- Six resources: money, food, manpower, steel, oil, industrial goods. Upkeep: food, money (1.5% of cost/day) and
  oil (~7% of the unit's oil cost/day).
- Shortage: upkeep that cannot be paid is skipped (never borrowed or created). Units needing the missing resource
  fight at −25% readiness; supply units exempt their formation.
- Cancelling construction, production or research refunds 50% of the **unspent** share of what was paid.
- Occupied (non-core) provinces produce 30%.
- The resource market from the previous version is kept as an optional feature (on by default); it uses a
  price curve so round trips always lose money.

## Combat
- Formula exactly as spec 07; stacking efficiency `min(1, 10 / attacking units)`; protection = unit armour +
  terrain (stationary land defenders) + fortification/bunker share (capped at 0.5) — total clamped to [0, 0.75].
- Engineers halve the fortification protection their formation faces; assault guns ignore half of it.
- Attacker vs defender table: a formation that is moving or ordered to attack uses its attack table, a stationary
  one its defence table.
- **No randomness** in combat. `hash01(match, tick, engagement)` exists for any future optional randomness.
- Intents are computed from a snapshot and applied together; deaths, retreats and captures are resolved
  afterwards. Battle scheduling uses a two-pass scheme so no army misses a round because of processing order.
- Embarked troops count as surface targets and fight at 15%. A landing (non-amphibious) fights at 70% for one
  game hour.
- Terrain combat tendencies are per-class attack multipliers. A unit's own terrain modifier (mountain infantry,
  commandos) **replaces** the generic multiplier, so they never stack.

## Units, buildings, research
- 56 units (every row of spec 04–06 plus the flame tank and six Secret Lab weapons). Levels 1–5 (+12% HP and damage per level, +3% speed, +8% cost); support,
  scout and transport units stop at level 3.
- Production needs the facility at the required level: barracks (infantry), tank factory (armour), ordnance
  factory (artillery/support), aircraft factory **plus an airfield** (aircraft), shipyard (ships). Militia
  need barracks L1 — every city starts with barracks.
- One production slot **per facility** per province (parallel queues), one construction slot per province.
- Buildings have HP (100 + 50% per level, scaled per type). Below 25% HP a building is *disabled* (no effect,
  facilities stop); 25–75% is *damaged* (scaled effect); repair costs and takes up to half the level's
  build cost/time, proportional to missing HP. Captured buildings lose 25% of max HP; hostile queues stop.
- Additional buildings kept from the previous version: recruiting office, radar, propaganda office.
- Research is a DAG of unit-level nodes plus industry nodes (output, construction, logistics, field medicine),
  validated for cycles in tests. Researching unlocks production of that level; existing units upgrade at a
  friendly facility (2 game hours, HP percentage preserved, not possible in combat).
- Nuclear missiles were removed in 2.0 and reintroduced in 2.1 as Secret Lab weapons behind the `secretWeapons` flag.

## Air and naval
- Air state machine: grounded → takingOff (20 ticks) → outbound → mission/patrol → returning → refueling
  (½ game hour) → grounded; `emergency` when no base is reachable (5% HP per game hour until a base is found).
- Bases: friendly provinces with an **active airfield** (capacity 8 aircraft per level), or carriers (6) / escort
  carriers (3) for carrier-capable aircraft. Grounded aircraft at a captured base, or aboard a sunk carrier, are
  lost; airborne ones divert within ferry range (2.2× operational radius).
- AA: AA guns, mobile AA, light cruisers and AA emplacements fire at most once per ⅓ game hour at the first
  hostile aircraft whose movement segment crossed their radius.
- Transports: troop transports carry 8 land units (explicit Embark/Disembark). Cargo beyond the surviving
  capacity is lost. The previous implicit "landing craft at any coast" mechanic is kept behind the
  `implicitTransports` feature flag (on by default) so the AI and casual players can still invade overseas.
- Straits: one strait crossing is generated between nearby landmasses; land units cross without ships.
  Canals are not generated.
- Submarines are visible only to sonar (destroyers, patrol boats, naval bombers) and radar.

## Diplomacy and victory
- War/peace mutual; right of way and intelligence sharing are one-way grants (`grantAccess`), and proposals ask
  the other side to grant both ways. Non-aggression pacts block war; cancelling gives 12 game hours' notice.
- Moving into a peaceful country's territory returns `no_access`; the client offers to declare war and retries.
- Coalitions: cap 10 (configurable 2–100); invitations by the leader; join is checked against the cap at join time.
- Each major city (including capitals) = 10 stars; other provinces 0. Default thresholds come from the scenario
  as a share of the map's total stars (World: 30% individual / 60% coalition) and are validated, not clamped.
- Victory is evaluated at the end of every tick; ties go to the higher score, then the lowest nation id
  (`tieRule: 'lowestId'`) or a draw (`'draw'`). Optional time limit: most stars wins.

## Networking and persistence
- Commands carry a client id (`cid`); the last 64 per nation are remembered in state, so retries and duplicates
  return the original result without applying twice — also after a server restart. `v` is a protocol version
  check (`version_mismatch`).
- Rejections return a stable `code` plus a readable `error`.
- Every state change (commands, claims, reconnect touches, checkpoints) is appended to a JSONL log with a
  sequence number. Snapshots are written every 30 s; recovery loads the snapshot and replays newer entries to
  the last checkpoint. The simulation is deterministic, so the recovered state is byte-identical (tested).
- Snapshots are per-nation, fog-filtered deltas: changed provinces/armies/nations only, sparse diplomacy,
  effects filtered so unseen shooters' positions are never revealed.

## AI
- Same commands, resources and visibility as humans: it reacts only to armies it can see and estimates enemy
  power from what it sees plus public territory size. No economic or combat bonuses at any difficulty;
  difficulty changes how many actions it takes and how well it counters what it sees. Neutral controllers never
  start wars.

- **Attack decisions (v2.2)**: offensives are chosen by simulated battle odds (`battleOdds` in ai.ts, built on
  `estimateDamage`), not raw strength sums. Required odds: 1.45 − 0.35×aggression (−0.1 for skilled AIs, +0.25
  for easy ones). Targets are ordered by value (cities first). When odds fall short but exceed 40% of the
  requirement, the AI stages its forces in its own province next to the target. Reactive reinforcement covers
  cities only, so rural ground trades hands and fronts move.
- **Tutorial opponent**: in `settings.tutorial` matches, passive AIs neither research, build nor recruit, keep a
  one-unit garrison per army and a third of their stockpile (`prepareTutorial`). It is a training dummy, not a
  difficulty level.

## Event mapping (spec 14)
| Spec event        | Implementation                                        |
| ----------------- | ----------------------------------------------------- |
| CommandAccepted/Rejected | `result` message `{ok, code, error}`           |
| UnitMoved, ResourceChanged, VisibilityChanged | snapshot deltas, `visible` bitset |
| CombatResolved    | `battle` / `artillery` / `shipFire` effects, `battle` news |
| UnitDestroyed     | `destroyed` event + effect                            |
| ProvinceCaptured  | `capture` event + effect                              |
| JobCompleted      | `built`, `construction`, `research` events            |
| AAEngaged         | `aa` event + `flak` effect                            |
| CoalitionChanged  | `coalition` events                                    |
| VictoryDeclared   | `victory` event, `winner`                             |

## Map model (v2.1)
- Province seeds use variable-density Poisson-disc sampling with one half-strength relaxation pass, so provinces
  differ in size and in their number of borders (typically 3–8). Borders touching land are drawn as
  deterministic midpoint-displacement polylines seeded by the edge's endpoints, so both neighbours share exactly
  the same wiggly line; open-sea borders stay straight to keep map data small.
- Units move only along a **road / sea-lane network** (`Cell.links`): a spanning tree per landmass and water
  body (so everything stays reachable) plus ~40% of the remaining land adjacencies (30% at sea), ports for every
  coastal province and straits. Provinces therefore have 1–7 roads. About a third of roads are straight; the rest
  are drawn as curves and units are displayed along those curves (simulation positions stay on the chord).
- **Earth geography**: Natural Earth 1:110m land polygons (public domain, via `world-atlas`), equirectangular
  between 58°S and 83°N; Antarctica and the dateline wrap are not modelled. Province density adapts so each
  nation gets ~24 provinces. Continents are assigned from geographic regions; random maps name their large
  landmasses. Nations remain procedurally generated on the real map, except in Earth 1939.
- **Earth 1939** (`src/sim/data/historic.ts`): province ownership comes from Natural Earth 1:110m *country*
  polygons mapped to 1939 powers, plus longitude/latitude cuts for borders that differ from today (interwar
  Poland, Bessarabia, Carpathian Ruthenia, East Prussia, Manchukuo, Japanese-occupied China, Tibet, Spanish
  Morocco, British Somaliland and Cameroons, South Sakhalin). Colonial empires are split into playable
  federations (British India, French West/Equatorial Africa, Belgian Congo, Dutch East Indies, French Indochina,
  Italian East Africa, British East/West Africa, Rhodesia, Angola, Mozambique); remaining colonies and mandates
  stay with their metropole. Powers too small to contain a province centre claim the province nearest their
  capital; Cuba and the micro-states are not represented at this resolution. Cities are real and snap to the
  nearest own province; rural provinces are named by direction from their nearest city ("North Lyon"). The
  start is peaceful (no pre-set wars or alliances) so players choose their own war. Ownership is generated
  inside `generateMap`, so saves still regenerate the map from the seed.

## Genre mechanics added in v2.1
- Terrain stealth: militia (forest, hills, mountains, urban, jungle), commandos (any land), paratroopers (forest,
  jungle) and anti-tank guns (forest, hills, urban, jungle) are invisible to enemies unless a scout
  (motorised infantry, armoured cars, recon units/tanks/aircraft, fighters) has them within its detection radius,
  or any land unit is within 14 units.
- Commandos, flame tanks and nuclear weapons ignore terrain and fortification protection.
- Secret Lab (major cities, level hidden from other nations) produces rocket fighters, railroad guns, flying
  bombs, rockets, nuclear bombers and nuclear rockets (feature flag `secretWeapons`, on by default; nuclear
  weapons return because the request asked for genre parity — disable the flag for strict WWII-conventional play).
  Missiles need no airfield, cannot be aborted, and their warheads damage every unit in the radius, friend or foe,
  ignoring protection. Rockets cannot be intercepted; flying bombs and nuclear bombers can.
- Grounded aircraft ordered to a land province travel as ground transports (no combat, road speed 20) and become
  an air wing again at a friendly working airfield with free capacity.
- Level-3 fortifications or bunkers hide the composition of the army in the province centre (only the unit count
  is sent) unless a scout is near.
- Capturing a capital seizes 25% of the owner's money.
- Paratroopers take off from an airfield themselves; transport aircraft at the same field extend their range.
- Stat values, names and art remain original; only the genre mechanics are shared.
