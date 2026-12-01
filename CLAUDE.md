# Iron Front 24

Browser-based, real-time WWII-era grand strategy game (original game in the genre) built to the v2.0 spec:
up to 100 players, 10-star major cities, coalitions of up to 10. One tick = one sim second; a game day is 3600
ticks; speed presets (Blitz…Marathon, `SPEED_TPS` in constants.ts) set ticks per real second.

## Stack
- Vite + TypeScript, vanilla DOM UI, 2D canvas map. Node + `ws` multiplayer server in `server/`.
- `npm run dev` (client), `npm run dev:server` (MP server), `npm run build`, `npm test`, `npm run simulate`,
  `npx tsx scripts/loadtest.ts` (100-client load test).

## Architecture
- `src/sim/` is the single source of truth for rules. All state is plain JSON (`GameState`); the static map is
  regenerated from the seed on load. Mutations happen only through `step()` (tick.ts) and `applyCommand()`
  (commands.ts), which must validate all untrusted input and return `{ok, code, error}`.
- The sim must stay deterministic (no Math.random/Date): server recovery replays the command log and expects a
  byte-identical state (tests/server.test.ts).
- Data and balance live in `src/sim/data/` and `src/sim/constants.ts`; see docs/BALANCE.md and docs/DECISIONS.md.
- `src/sim/view.ts` builds fog-filtered delta snapshots; never send hidden units or their effects.
- Client sessions: `LocalSession` (runs sim in browser, autosaves) and `RemoteSession` (WebSocket).

## Conventions
- Keep the sim free of DOM/Node APIs so it runs in both environments.
- Add tests in `tests/` for rule changes; run `npm run simulate` after AI or economy changes and the load test
  after snapshot/vision changes. Record open design choices in docs/DECISIONS.md.
- UI must work on phones (≤760 px: bottom tab bar, bottom sheet, tap → order → confirm).
