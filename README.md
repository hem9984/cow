# Iron Front 24

A browser-based, real-time WWII-era grand strategy game (an original game in the genre) built to the
*Master Game Design & Development Specification v2.0*. Matches support up to **100 players** on a world map,
formal coalitions of up to 10, province conquest where every major city is worth **10 victory stars**, a
56-unit catalogue (including Secret Lab weapons) with research levels, air and naval warfare with proximity anti-air, and speed presets
from a 40-minute **Blitz** to a multi-day **Marathon**. Desktop and phone browsers are both supported.

## Running

```bash
npm install
npm run dev          # client at http://localhost:5173 (single-player works with just this)
npm run dev:server   # multiplayer server on :8787 (Vite proxies /api and /ws to it)
```

Production:

```bash
npm run build        # type-checks, builds the client to dist/ and the server to dist-server/
npm start            # serves the client, lobby API and WebSocket endpoint on PORT (default 8787)
```

Docker:

```bash
docker build -t iron-front-24 .
docker run -p 8787:8787 -v ironfront-data:/data iron-front-24
```

### Server configuration

| Variable         | Default  | Purpose                                                                 |
| ---------------- | -------- | ----------------------------------------------------------------------- |
| `PORT`           | `8787`   | HTTP/WebSocket port                                                     |
| `DATA_DIR`       | `./data` | Snapshots (`<id>.json`) and ordered command logs (`<id>.log.jsonl`)     |
| `STATIC_DIR`     | `./dist` | Built client to serve                                                   |
| `MAX_GAMES`      | `12`     | Maximum concurrently running matches                                    |
| `GAME_SPEED`     | `1`      | Extra speed multiplier on top of the match's speed preset (testing)     |
| `SNAPSHOT_EVERY` | `2`      | Server ticks (250 ms) between state pushes to clients                   |
| `ADMIN_TOKEN`    | _(none)_ | Bearer token for `/metrics` and `/api/games/:id/reports`                |
| `ACTION_RATE`    | `30`     | Lobby actions (claims, starts) per IP per minute                        |
| `CREATE_RATE`    | `5`      | Matches created per IP per hour                                         |
| `TRUST_PROXY`    | _(off)_  | `1` to trust `X-Forwarded-For` for rate limiting                        |
| `CORS_ORIGIN`    | _(none)_ | Allow a separately hosted client to call the API                        |

The client can also be hosted statically and pointed at a server with `VITE_SERVER_URL=https://host npm run build`.

## Playing

- **New players**: *Tutorial (first match)* on the main menu walks through a short guided match; every other
  match shows an objectives checklist for the opening.
- **Single-player**: choose a scenario (Duel, Skirmish, Regional, Continental, World War, Earth with real
  continents, or **World War 1939 — Historic Earth** with the real countries, colonies and cities of 1939),
  speed and victory
  mode (standard star threshold, coalition, total conquest, free-for-all or fully custom), then pick a country.
  Local games can be paused and run at 0.5–8× the preset speed; they autosave to the browser.
- **Multiplayer**: host a match (it opens in a lobby), players claim countries — a country can never be
  claimed twice — and review the rules; the host starts the match (or it starts when every slot is filled).
  Unclaimed countries are AI or neutral controllers. Reconnecting restores the same country, orders, queues and fog.
- **Desktop**: click to select, right-click to move/attack (route + ETA preview on hover), Shift+right-click
  adds a waypoint, Shift+drag box-selects. **Touch**: tap to select, tap *Move* (or another order) in the
  bottom bar, tap the destination, check the route and ETA, then *Confirm*.

See the in-game *How to play* for the rules summary.

## Testing

```bash
npm test                                          # unit, acceptance, server and load tests (vitest)
npm run simulate -- 42 8 8 medium                 # headless AI-vs-AI match (seed, nations, days, size)
npx tsx scripts/loadtest.ts 100 120 10000         # 100 clients, 120 s, ~10,000 units (in-process)
npx tsx scripts/loadtest.ts --server http://localhost:8787 100 60   # over real WebSockets
```

`tests/acceptance.test.ts` implements every acceptance test from spec section 15; `tests/server.test.ts` covers
the lobby, ordered command processing, reconnect and crash recovery; `tests/load.test.ts` runs 100 simulated
clients and checks for leaks, failures and negative balances.

## Project layout

- `src/sim/` — deterministic, serialisable simulation shared by client and server: map generation
  (`mapgen.ts`), combat (`combat.ts`), ground/naval operations (`military.ts`), air operations and AA (`air.ts`),
  economy and production (`economy.ts`), diplomacy and coalitions (`diplomacy.ts`), fog of war (`vision.ts`),
  victory (`victory.ts`), command validation (`commands.ts`), snapshots (`view.ts`) and the AI (`ai/`).
- `src/sim/data/` — unit catalogue, buildings, research graph, terrain, doctrines and scenarios (all balance data).
- `src/client/` — canvas map renderer with layers, effects and silhouettes, HUD/panels, menus, sound, sessions.
- `server/` — Node HTTP + WebSocket server: lobby API, authoritative rooms, command log persistence, metrics.
- `docs/` — [decision log](docs/DECISIONS.md), [asset manifest](docs/ASSETS.md), [balance & performance](docs/BALANCE.md),
  [known limitations](docs/KNOWN_LIMITATIONS.md). Release notes: [CHANGELOG.md](CHANGELOG.md).
