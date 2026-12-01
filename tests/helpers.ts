import { createGame, makeArmy, makeUnit } from '../src/sim/setup';
import { step } from '../src/sim/tick';
import type { Army, GameState, Terrain, UnitType } from '../src/sim/types';

export function quiet(s: GameState): GameState {
  // Disable AI for deterministic unit tests.
  for (const n of s.nations) n.ai = false;
  return s;
}

export function game(seed = 7, nations = 4, mapSize: GameState['settings']['mapSize'] = 'small'): GameState {
  return quiet(createGame({ seed, nations, mapSize, victory: { starThreshold: 0, coalitionThreshold: 0, totalConquest: false, timeLimitDays: 0, tieRule: 'lowestId' } }));
}

export function run(s: GameState, ticks: number): void {
  for (let i = 0; i < ticks; i++) step(s);
}

/** A land province owned by `owner` adjacent to one owned by `other`. */
export function borderPair(s: GameState, owner: number, other: number): [number, number] | null {
  for (const p of s.provinces) {
    if (!p || p.owner !== owner) continue;
    // Prefer provinces joined by a road (units move only along roads).
    for (const nb of s.map.cells[p.id].links) if (s.provinces[nb]?.owner === other) return [p.id, nb];
  }
  for (const p of s.provinces) {
    if (!p || p.owner !== owner) continue;
    for (const nb of s.map.cells[p.id].neighbors) if (s.provinces[nb]?.owner === other) return [p.id, nb];
  }
  return null;
}

export function neighbours(s: GameState): [number, number] {
  for (const p of s.provinces) {
    if (!p || p.owner < 0) continue;
    for (const nb of s.map.cells[p.id].links) {
      const q = s.provinces[nb];
      if (q && q.owner >= 0 && q.owner !== p.owner) return [p.owner, q.owner];
    }
  }
  throw new Error('no neighbours');
}

export function war(s: GameState, a: number, b: number): void {
  s.relations[a][b] = s.relations[b][a] = 'war';
}

/** Remove every army (clean slate for scripted scenarios). */
export function clearArmies(s: GameState): void {
  s.armies = [];
}

export function army(s: GameState, owner: number, cell: number, units: [UnitType, number][]): Army {
  const list = units.flatMap(([t, n]) => Array.from({ length: n }, () => makeUnit(t)));
  return makeArmy(s, owner, cell, list);
}

export function setTerrain(s: GameState, cells: number[], t: Terrain): void {
  for (const c of cells) s.map.cells[c].terrain = t;
}

/** Fight until one side is destroyed (or the tick budget runs out). Returns the survivor's owner or -2. */
export function fight(s: GameState, a: Army, b: Army, maxTicks = 20000): number {
  for (let i = 0; i < maxTicks; i++) {
    step(s);
    const aa = s.armies.includes(a) && a.units.length > 0;
    const bb = s.armies.includes(b) && b.units.length > 0;
    if (!aa && bb) return b.owner;
    if (aa && !bb) return a.owner;
    if (!aa && !bb) return -2;
  }
  return -2;
}
