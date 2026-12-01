# Iron Front 24

Browser-based, real-time WW2-era grand strategy game (original game in the genre) where a full match lasts
24 hours: 1 game day = 1 real hour (3600 ticks), 24 game days.

## Stack
- Vite + TypeScript, vanilla DOM UI, 2D canvas map. Node + `ws` multiplayer server in `server/`.
- `npm run dev` (client), `npm run dev:server` (MP server), `npm run build`, `npm test`, `npm run simulate`.

## Architecture
- `src/sim/` is the single source of truth for rules. All state is plain JSON (`GameState`); the static map is
  regenerated from the seed on load. Mutations happen only through `step()` (tick.ts) and `applyCommand()`
  (commands.ts), which must validate all untrusted input (server receives commands from clients).
- Time constants live in `src/sim/constants.ts`; unit/building data in `src/sim/data/`.
- `src/sim/view.ts` builds fog-of-war filtered delta snapshots for networked play.
- Client sessions: `LocalSession` (runs sim in browser, autosaves to localStorage) and `RemoteSession` (WebSocket).

## Conventions
- Keep the sim free of DOM/Node APIs so it runs in both environments.
- Add tests in `tests/` for rule changes; run `npm run simulate` to check balance/stability after AI or economy changes.
