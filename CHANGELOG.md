# Changelog

## 2.2.0 — Pacing, tutorial, Earth 1939
- **Pacing**: the AI attacks once its estimated battle odds (same combat formula as the simulation) clear a
  threshold that depends on aggression and skill, stages troops next to targets it cannot take yet, prefers
  cities, and only reinforces threatened cities. Victory thresholds never start within two cities of any
  nation's starting stars (fixes instant wins on uneven duel maps). `scripts/pacing.ts` benchmarks it.
- **Tutorial**: a guided 9-step first match (select capital → train → build → research → select army → move →
  declare war → capture a province → take a city) against a passive sparring partner that only defends, with
  the relevant control highlighted. Every other new match shows an early-objectives checklist.
- **Earth 1939** scenario: 78 real powers, dominions and colonial federations of September 1939 on the Natural
  Earth map, with ~370 real capitals and cities, real-place province names and denser provinces in Europe,
  the Middle East, East Asia and Central America.
- Fixes: the production server bundle crashed at start-up on the world-atlas JSON imports (it is now bundled);
  dialogs keep expanded rows open across refreshes (Declare war could vanish on phones); start zoom follows
  local province size.

## 2.1.0 — Map and mechanics
- Irregular, wiggly provinces of varying size and border count; a sparse road / sea-lane network with curved
  roads that units follow.
- Earth geography (real continents from Natural Earth) with Earth scenarios and a Continents map layer.
- New units: flame tank, railroad gun, rocket fighter, flying bomb, rocket, nuclear bomber, nuclear rocket;
  new Secret Lab building.
- Terrain stealth and scouts, defence-ignoring units, missiles and nuclear warheads, aircraft travelling
  overland, composition hidden by level-3 fortifications, capital treasury loot, self-flying paratroopers.

## 2.0.0 — Specification v2.0

### Gameplay
- 100-player World War scenario plus Continental, Regional, Skirmish and Duel scenarios.
- Speed presets Blitz / Rapid / Standard / Extended / Marathon.
- Victory stars: every major city (capitals included) is worth 10; standard, coalition, total-conquest,
  free-for-all and custom victory modes with validated thresholds and tie rules.
- Six-resource economy (money, food, manpower, steel, oil, industrial goods) with shortage readiness penalties.
- 49 units across infantry, armour, artillery/support, air and naval, each with five-level research and timed upgrades.
- Combat engine per spec 07: six target classes, stacking efficiency, protection cap, simultaneous resolution.
- Aircraft state machine, airfield capacity, carriers, interception, patrol zones, paradrops with transport aircraft,
  proximity anti-air (swept segments, cooldowns), emergency recovery.
- Troop transports with embark/disembark and cargo losses; marines and amphibious tanks; straits.
- Buildings with HP, damage, disabled state and repair; aircraft factories, shipyards, bunkers, coastal batteries,
  AA emplacements; one production slot per facility.
- Directional passage and intelligence grants, non-aggression pacts, war confirmation for neutral territory,
  coalitions of up to 10 with invitations, kick, leadership transfer, dissolve and coalition chat.
- Fog of war with unknown / explored / visible states and last-known enemy markers.
- AI plays under the same rules and visibility as humans.
- Nuclear missiles removed (reintroduced as Secret Lab weapons in 2.1).

### Interface
- Command-centre layout: top bar (resources with net income, clock, stars, alerts), left rail, right detail
  panel, bottom order strip, map corner with zoom, layers, minimap and legend.
- Eight map layers; clustering when zoomed out, original silhouettes and building symbols when zoomed in;
  route arrows, range rings, progress markers; animated combat effects, synthesised sound, reduce-motion setting.
- Phone layout: bottom tab bar, bottom-sheet details, tap → order → confirm flow, full-screen dialogs.

### Server
- Lobby phase with country claims, host start and rule review; reconnect restores everything.
- Commands queued and applied in order at each 250 ms tick; idempotent command ids; stable error codes.
- Snapshot + ordered command log with exact replay recovery; `/metrics`; report endpoint; rate limits.
- Delta, fog-filtered snapshots (~20 KB/s per client at 100 players).

### Tooling
- Acceptance, server and 100-client load tests; `scripts/loadtest.ts` for in-process or WebSocket load tests.
