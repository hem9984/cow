# Balance configuration and performance results

## Where the numbers live
| What | File |
| ---- | ---- |
| Unit stats, costs, build times, facilities, research days, special abilities | `src/sim/data/units.ts` |
| Level scaling (HP/damage, speed, cost, upgrade cost) | `levelMult`, `levelSpeedMult`, `levelCostMult`, `upgradeCost` in `units.ts` |
| Buildings: cost, time, HP, effects, defence values | `src/sim/data/buildings.ts` |
| Research nodes, costs, durations | `src/sim/data/research.ts` |
| Terrain movement/protection/attack modifiers, base yields | `src/sim/data/terrain.ts` |
| Speed presets, combat interval, AA cooldown, refund rate, caps, readiness penalty | `src/sim/constants.ts` |
| Scenarios and default victory thresholds | `src/sim/data/scenarios.ts` |
| Doctrines (optional feature) | `src/sim/data/doctrines.ts` |
| AI priorities | `src/sim/ai/ai.ts` |

Spec example values are used verbatim (infantry 8/3/1 attack and 100/80/100/20/0/0 cost; medium tank
18/14/10 and 250/0/40/200/80/30; fighter 20 vs air; destroyer 5/9/22; battleship 25 vs surface; submarine 23;
AA gun 18 vs air; strategic bomber 25 infrastructure damage; build times 90/180/180/240 base seconds).

## Balance checks
- `tests/acceptance.test.ts`: 4 medium tanks beat 4 infantry on plains; 6 infantry + 4 anti-tank guns beat the
  same tanks; fighters out-damage every other aircraft against air; attack aircraft beat tactical bombers vs
  armour and lose vs infantry; strategic bombers damage buildings.
- `npm run simulate -- 42 8 8 medium` (8 AI nations, 8 days): wars from day 2, 20+ captures, coalitions forming,
  no invalid state; average simulation tick 1.1 ms. Manpower is the main production limiter; oil and goods
  accumulate (the AI sells surplus on the market).

## Pacing (v2.2)
`npx tsx scripts/pacing.ts [seeds] [days] [nations] [size] [scenario]` runs AI-only matches and reports how
often the map changes hands. Before/after the v2.2 AI pass (averages):

| Benchmark | First city captured | City captures | Days with a city capture | Provinces changed hands | Leader's star share |
| --------- | ------------------- | ------------- | ------------------------ | ----------------------- | ------------------- |
| Medium random, 8 nations, 8 days, 4 seeds — before | day 2.9 | 5 | 3.75 / 8 | 8% | 19% |
| Medium random, 8 nations, 8 days, 4 seeds — after | day 1.9 | 31 | 6.5 / 8 | 13% | 19% |
| Earth, 100 nations, 5 days, 3 seeds — before | day 3.7 | 6 | 2.7 / 5 | 10% | 9% |
| Earth, 100 nations, 5 days, 3 seeds — after | day 1.6 | 28 | 5 / 5 | 14% | 10% |
| Earth 1939, 78 powers, 6 days, 2 seeds | day 1.4 | 71 | 5 / 6 | 6% | 7% (5 minor states eliminated) |

Cities now change hands every day instead of rarely, without a runaway leader (leader share unchanged).
The tutorial's sparring partner lets a scripted beginner take a city in ~19 game hours (~4 real minutes at
Rapid; `tests/tutorial.test.ts`).

## Performance (spec 13/15)
Measured in this repository's container (single Node process):

| Scenario | Result |
| -------- | ------ |
| World map (8,400 cells), 100 nations, ~10,000 units — simulation only | ~8 ms per simulation tick (military 4.0, AI 2.5, economy 1.4) |
| 100 in-process clients, 120 s at Standard speed | server tick avg 68 ms, p95 143 ms, max 192 ms (budget 250 ms); 21.6 KB/s per client; 5,996 commands; 0 failures; 0 leaks over 3,415 checks; 0 negative balances |
| 100 real WebSocket clients, 40 s | command round-trip p50 233 ms / p95 253 ms (one server tick); server tick avg 44 ms; 0 failures; 0 negative balances. The one-off map download on join dominates bandwidth. |

Snapshot deltas cut per-client bandwidth from ~1 MB/s (full state) to ~20 KB/s.
