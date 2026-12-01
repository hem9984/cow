# Iron Front 24

A real-time, WW2-era grand strategy game for the browser where a whole world war plays out in **24 hours**:
one game day lasts one real hour and a standard match is 24 game days. Play single-player against AI nations
(with pause and up to 32× speed) or host persistent multiplayer games on the included Node server.

## Features

- **Procedurally generated world** — Voronoi provinces with terrain (plains, forest, hills, mountains, desert,
  jungle, tundra, cities), continents and islands, 4–12 nations, three map sizes.
- **Economy** — 7 resources (money, food, goods, metal, oil, rare materials, manpower). Production scales with
  province morale and core/occupied status. Unit upkeep, shortages and attrition.
- **12 buildings** with levels — industrial complex, barracks, tank plant, ordnance works, airfield, naval base,
  fortifications, recruiting office, railway, radar, propaganda office, nuclear facility.
- **27 unit types** across infantry, armour, support, air, naval and secret weapons, each with attack/defence
  tables vs. soft, armoured, air, ship and submarine targets, terrain modifiers and up to 4 research levels.
- **Real-time warfare** — armies are unit stacks that move between provinces; hourly combat rounds; stacking
  penalty; terrain and fortification bonuses; ranged bombardment (artillery, rockets, cruisers, battleships,
  carriers); automatic embarkation onto vulnerable transports; submarines hidden unless detected.
- **Air power** — patrols that intercept and strike, attack missions, relocation between airfields,
  strategic bombing of buildings, paratrooper air-drops and nuclear missiles.
- **Research** with day-gated unit levels, research slots, and unit upgrades.
- **Doctrines** — pick a nation-wide focus (mechanized, defensive, mass mobilization, industrial) for distinct bonuses.
- **Morale & insurgency** — distance from capital, wars, shortages and occupation lower morale; unguarded
  low-morale provinces revolt. Losing your capital relocates the government.
- **Diplomacy** — war, peace (with truce), right of way, shared intelligence, resource trades and coalitions of
  up to 4 nations that share vision and victory.
- **Espionage** — spies for intelligence, sabotage, propaganda and counter-intelligence.
- **Market** with supply/demand pricing; newspaper; rankings; victory by VP share or time limit.
- **AI nations** that build, research, trade, fight on land, sea and air, and make war and peace. In multiplayer,
  inactive players are temporarily handed to the AI.
- **Fog of war** enforced server-side; per-player delta snapshots over WebSocket.

## Running

```bash
npm install
npm run dev          # client at http://localhost:5173 (single-player works with just this)
npm run dev:server   # multiplayer server on :8787 (Vite proxies /api and /ws to it)
```

Production build and server:

```bash
npm run build        # type-checks, builds the client to dist/ and the server to dist-server/
npm start            # serves the client and multiplayer API on PORT (default 8787)
```

Or with Docker:

```bash
docker build -t iron-front-24 .
docker run -p 8787:8787 -v ironfront-data:/data iron-front-24
```

### Server configuration

| Variable      | Default        | Purpose                                                         |
| ------------- | -------------- | --------------------------------------------------------------- |
| `PORT`        | `8787`         | HTTP/WebSocket port                                             |
| `DATA_DIR`    | `./data`       | Where running games are persisted (saved every 30 s and on exit) |
| `STATIC_DIR`  | `./dist`       | Built client to serve                                           |
| `MAX_GAMES`   | `12`           | Maximum concurrently running games                              |
| `GAME_SPEED`  | `1`            | Ticks per second (1 = real 24-hour game; raise only for testing) |
| `CORS_ORIGIN` | _(none)_       | Allow a separately hosted client to call the API                |

The client can also be hosted statically (e.g. a CDN) and pointed at a server with `VITE_SERVER_URL=https://host npm run build`.

## Testing

```bash
npm test                                   # unit/integration tests for the simulation
npm run simulate -- 42 8 24 medium         # headless full AI-vs-AI game (seed, nations, days, size)
```

## Project layout

- `src/sim/` — deterministic, serializable simulation shared by client and server (map generation, economy,
  military, diplomacy, espionage, vision, AI, command validation, snapshots).
- `src/client/` — canvas map renderer, HUD/panels, menus, local and remote game sessions.
- `server/` — Node HTTP + WebSocket server running authoritative multiplayer games.
- `tests/` — Vitest suite. `scripts/simulate.ts` — balance/stability harness.
