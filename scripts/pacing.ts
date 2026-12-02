// Pacing benchmark: runs several AI-vs-AI matches and reports how dynamic they
// are (how early wars start, how often cities change hands, whether fronts
// stall). Used to verify balance changes against a baseline.
//
// Usage: npx tsx scripts/pacing.ts [seeds=4] [days=8] [nations=8] [size=medium] [scenario]

import { createGame } from '../src/sim/setup';
import { step } from '../src/sim/tick';
import { GAME_DAY } from '../src/sim/constants';
import type { GameState, MapSize } from '../src/sim/types';
import { nationStars, starCells, totalStars } from '../src/sim/util';

const SEEDS = Number(process.argv[2] ?? 4);
const DAYS = Number(process.argv[3] ?? 8);
const NATIONS = Number(process.argv[4] ?? 8);
const SIZE = (process.argv[5] ?? 'medium') as MapSize;
const SCENARIO = process.argv[6];

export interface PacingResult {
  firstWarDay: number;
  firstCityCaptureDay: number;
  cityCaptures: number;
  provinceCaptures: number;
  provincesChangedShare: number;
  eliminated: number;
  daysWithCityCapture: number;
  leaderShare: number;
  unitsDay1: number;
  unitsEnd: number;
  battles: number;
  over: boolean;
}

export function runMatch(seed: number, days: number, nations: number, size: MapSize, scenario?: string): PacingResult {
  const s: GameState = scenario
    ? createGame({ scenario, seed, victory: { starThreshold: 0, coalitionThreshold: 0, totalConquest: false, timeLimitDays: days, tieRule: 'lowestId' } })
    : createGame({ seed, nations, mapSize: size, victory: { starThreshold: 0, coalitionThreshold: 0, totalConquest: false, timeLimitDays: days, tieRule: 'lowestId' } });
  const cities = starCells(s);
  let owners = cities.map((c) => s.provinces[c]!.owner);
  const startOwner = s.provinces.map((p) => (p ? p.owner : -1));
  let firstWar = -1;
  let firstCity = -1;
  let cityCaps = 0;
  const capDays = new Set<number>();
  let unitsDay1 = 0;
  let battles = 0;
  let lastEv = 0;
  for (let t = 0; t < days * GAME_DAY && !s.over; t++) {
    step(s);
    if (firstWar < 0 && s.relations.some((r) => r.includes('war'))) firstWar = s.tick / GAME_DAY;
    if (s.tick % 60 === 0) {
      const now = cities.map((c) => s.provinces[c]!.owner);
      for (let i = 0; i < now.length; i++) {
        if (now[i] !== owners[i]) {
          cityCaps++;
          capDays.add(Math.floor(s.tick / GAME_DAY));
          if (firstCity < 0) firstCity = s.tick / GAME_DAY;
        }
      }
      owners = now;
      for (const e of s.events) if (e.id > lastEv && e.kind === 'battle') battles++;
      if (s.events.length) lastEv = s.events[s.events.length - 1].id;
    }
    if (s.tick === GAME_DAY) unitsDay1 = s.armies.reduce((a, x) => a + x.units.length, 0);
  }
  const changed = s.provinces.filter((p) => p && p.owner !== startOwner[p.id]).length;
  const land = s.provinces.filter(Boolean).length;
  const stars = Math.max(...s.nations.map((n) => nationStars(s, n.id)));
  return {
    firstWarDay: +firstWar.toFixed(2),
    firstCityCaptureDay: +firstCity.toFixed(2),
    cityCaptures: cityCaps,
    provinceCaptures: s.nations.reduce((a, n) => a + n.stats.provincesCaptured, 0),
    provincesChangedShare: +(changed / land).toFixed(3),
    eliminated: s.nations.filter((n) => !n.alive).length,
    daysWithCityCapture: capDays.size,
    leaderShare: +(stars / totalStars(s)).toFixed(3),
    unitsDay1,
    unitsEnd: s.armies.reduce((a, x) => a + x.units.length, 0),
    battles,
    over: s.over,
  };
}

if (process.argv[1]?.endsWith('pacing.ts')) {
  const rows: PacingResult[] = [];
  for (let i = 0; i < SEEDS; i++) {
    const r = runMatch(1000 + i * 17, DAYS, NATIONS, SIZE, SCENARIO);
    rows.push(r);
    console.log(`seed ${1000 + i * 17}`, JSON.stringify(r));
  }
  const avg = (k: keyof PacingResult) => +(rows.reduce((a, r) => a + Number(r[k]), 0) / rows.length).toFixed(2);
  console.log(
    'AVERAGE',
    JSON.stringify({
      firstWarDay: avg('firstWarDay'),
      firstCityCaptureDay: avg('firstCityCaptureDay'),
      cityCaptures: avg('cityCaptures'),
      provinceCaptures: avg('provinceCaptures'),
      provincesChangedShare: avg('provincesChangedShare'),
      eliminated: avg('eliminated'),
      daysWithCityCapture: avg('daysWithCityCapture'),
      leaderShare: avg('leaderShare'),
      unitsDay1: avg('unitsDay1'),
      unitsEnd: avg('unitsEnd'),
      battles: avg('battles'),
    }),
  );
}
