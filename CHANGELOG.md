# Changelog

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
