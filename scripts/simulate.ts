// Headless full-game simulation for balance and stability checks.
// Usage: npx tsx scripts/simulate.ts [seed] [nations] [days] [size]
import { createGame } from '../src/sim/setup';
import { step } from '../src/sim/tick';
import { GAME_DAY } from '../src/sim/constants';
import { nationStars, provinceCount, armyPower, totalStars } from '../src/sim/util';
import { standings } from '../src/sim/victory';
import { RES_KEYS } from '../src/sim/types';
import type { GameState } from '../src/sim/types';

const seed = Number(process.argv[2] ?? 42);
const nations = Number(process.argv[3] ?? 8);
const days = Number(process.argv[4] ?? 24);
const geography = (process.argv[6] ?? 'random') as 'random' | 'earth';
const size = (process.argv[5] ?? 'medium') as 'tiny' | 'small' | 'medium' | 'large' | 'world';

function check(s: GameState): void {
  for (const n of s.nations) for (const k of RES_KEYS) if (!Number.isFinite(n.res[k]) || n.res[k] < -1e-6) throw new Error(`bad res ${n.name} ${k} ${n.res[k]}`);
  for (const a of s.armies) {
    if (!Number.isFinite(a.x) || !Number.isFinite(a.y)) throw new Error('bad army pos ' + a.id);
    if (!a.units.length) throw new Error('empty army ' + a.id);
    for (const u of a.units) if (!(u.hp > 0) || !Number.isFinite(u.hp)) throw new Error('bad hp');
  }
  for (const p of s.provinces) if (p && !Number.isFinite(p.morale)) throw new Error('bad morale');
}

const t0 = Date.now();
const s = createGame({ seed, nations, mapSize: size, geography, victory: { starThreshold: 0, coalitionThreshold: 0, totalConquest: true, timeLimitDays: days, tieRule: 'lowestId' } });
console.log(`map cells=${s.map.cells.length} land=${s.provinces.filter(Boolean).length} nations=${s.nations.length} stars=${totalStars(s)} gen=${Date.now() - t0}ms`);
const start = Date.now();
const ticks: number[] = [];
let maxTick = 0;
const total = days * GAME_DAY + 10;
for (let i = 0; i < total && !s.over; i++) {
  const ts = performance.now();
  step(s);
  const dt = performance.now() - ts;
  maxTick = Math.max(maxTick, dt);
  ticks.push(dt);
  if (s.tick % 300 === 0) check(s);
  if (s.tick % GAME_DAY === 0) {
    const wars = s.relations.flat().filter((r) => r === 'war').length / 2;
    const st = standings(s).slice(0, 3).map((g) => `${g.name}:${g.stars}`).join(' ');
    const units = s.armies.reduce((t, a) => t + a.units.length, 0);
    console.log(`day ${s.tick / GAME_DAY} armies=${s.armies.length} units=${units} wars=${wars} alive=${s.nations.filter((n) => n.alive).length} top: ${st} (${((Date.now() - start) / 1000).toFixed(1)}s)`);
  }
}
ticks.sort((a, b) => a - b);
console.log(`tick ms: avg=${(ticks.reduce((a, b) => a + b, 0) / ticks.length).toFixed(2)} p95=${ticks[Math.floor(ticks.length * 0.95)]?.toFixed(2)} p99=${ticks[Math.floor(ticks.length * 0.99)]?.toFixed(2)}`);
console.log(`finished tick=${s.tick} over=${s.over} winner=${JSON.stringify(s.winner)} maxTickMs=${maxTick.toFixed(1)} total=${((Date.now() - start) / 1000).toFixed(1)}s`);
for (const n of s.nations) {
  const power = s.armies.filter((a) => a.owner === n.id).reduce((t, a) => t + armyPower(a), 0);
  console.log(
    `${n.name.padEnd(12)} alive=${n.alive} prov=${provinceCount(s, n.id)} stars=${nationStars(s, n.id)} power=${power.toFixed(0)} built=${n.stats.unitsBuilt} lost=${n.stats.unitsLost} killed=${n.stats.unitsKilled} cap=${n.stats.provincesCaptured} tech=${n.done.length} res=${RES_KEYS.map((k) => k[0] + Math.round(n.res[k])).join(',')}`,
  );
}
const kinds: Record<string, number> = {};
for (const e of s.events) kinds[e.kind] = (kinds[e.kind] ?? 0) + 1;
console.log('recent event kinds', kinds, 'insurgent armies', s.armies.filter((a) => a.owner < 0).length);
