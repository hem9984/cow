import { CORE_SPEED_BONUS, EMBARK_DELAY, GAME_HOUR, TRANSPORT_NET_BONUS, TRANSPORT_SPEED } from './constants';
import { bonusLevel } from './data/research';
import { TERRAIN } from './data/terrain';
import { UNITS, levelSpeedMult } from './data/units';
import { MinHeap, landNeighbors } from './mapgen';
import type { Army, GameState } from './types';
import { bEff, canEnterLand, isAllied } from './util';

/** Base speed of an army in world units per game hour (slowest unit). */
export function armyBaseSpeed(a: Army): number {
  if (a.packed) return 20; // aircraft carried overland by road
  let sp = Infinity;
  for (const u of a.units) sp = Math.min(sp, UNITS[u.type].speed * levelSpeedMult(u.level));
  return sp === Infinity ? 0 : sp;
}

/** Effective speed multiplier for a land army moving into `cell`. */
export function landSpeedFactor(s: GameState, a: Army, cell: number): number {
  const c = s.map.cells[cell];
  let f = TERRAIN[c.terrain].speed;
  // Per-unit terrain specialists (mountain infantry, commandos) move better in their terrain.
  if (a.units.length && a.units.every((u) => (UNITS[u.type].terrain?.[c.terrain] ?? 0) >= 1.3)) f = Math.min(1, f * 1.6);
  const p = s.provinces[cell];
  if (p && (p.owner === a.owner || isAllied(s, a.owner, p.owner))) {
    f *= CORE_SPEED_BONUS;
    f *= 1 + TRANSPORT_NET_BONUS * bEff(p, 'transport');
  }
  if (a.owner >= 0) f *= 1 + 0.05 * bonusLevel(s.nations[a.owner], 'logistics');
  return f;
}

/** True when moving from `from` to `to` uses a strait crossing. */
export function isStrait(s: GameState, from: number, to: number): boolean {
  return !!s.map.cells[from]?.straits?.includes(to);
}

/** Speed in world units per tick for an army heading into `cell` from its current cell. */
export function moveSpeed(s: GameState, a: Army, toCell: number): number {
  if (a.domain === 'air' || a.domain === 'sea') return armyBaseSpeed(a) / GAME_HOUR;
  const toLand = s.map.cells[toCell].land;
  if (!toLand || a.embarked) return TRANSPORT_SPEED / GAME_HOUR;
  if (isStrait(s, a.cell, toCell)) return TRANSPORT_SPEED / GAME_HOUR;
  return (armyBaseSpeed(a) * landSpeedFactor(s, a, toCell)) / GAME_HOUR;
}

/**
 * A* path for an army to a target cell over graph edges with terrain-adjusted
 * travel time. Returns the cells to visit (not including the start) or null.
 */
export function findPath(s: GameState, a: Army, target: number, maxNodes = 12000, from = a.cell): number[] | null {
  // Land armies march when they can and only board landing craft when no land route exists.
  if (a.domain === 'land' && !a.embarked && s.map.cells[from].land && s.map.cells[target]?.land) {
    const overland = search(s, a, from, target, maxNodes, false);
    if (overland) return overland;
    if (!s.settings.features.implicitTransports) return null;
  }
  return search(s, a, from, target, maxNodes, true);
}

function search(s: GameState, a: Army, start: number, target: number, maxNodes: number, allowSea: boolean): number[] | null {
  const cells = s.map.cells;
  if (start === target) return [];
  const tc = cells[target];
  if (!tc) return null;
  if (a.domain === 'sea' && tc.land) return null;
  if (a.domain === 'land' && tc.land && !canEnterLand(s, a.owner, target)) return null;
  if (a.domain === 'air') return [target];

  const base = armyBaseSpeed(a) || 1;
  const maxSpeed = a.domain === 'land' ? Math.max(base * 1.6, TRANSPORT_SPEED) : base;
  const hScale = GAME_HOUR / maxSpeed;

  const g = new Map<number, number>();
  const prev = new Map<number, number>();
  const heap = new MinHeap<number>();
  g.set(start, 0);
  heap.push(0, start);
  let visited = 0;
  const closed = new Set<number>();
  while (heap.size) {
    const { v } = heap.pop()!;
    if (closed.has(v)) continue;
    closed.add(v);
    if (v === target) break;
    if (++visited > maxNodes) return null;
    const cv = cells[v];
    const gv = g.get(v)!;
    // Units travel only along the road / sea-lane network.
    const nbs = landNeighbors(cv);
    for (const nb of nbs) {
      if (closed.has(nb)) continue;
      const cn = cells[nb];
      let cost: number;
      const d = Math.hypot(cn.x - cv.x, cn.y - cv.y);
      if (a.domain === 'sea') {
        if (cn.land) continue;
        cost = (d / base) * GAME_HOUR;
      } else if (cn.land) {
        if (!canEnterLand(s, a.owner, nb)) continue;
        if (!cv.land) cost = (d / TRANSPORT_SPEED) * GAME_HOUR + GAME_HOUR * 0.5;
        else if (cv.straits?.includes(nb)) cost = (d / TRANSPORT_SPEED) * GAME_HOUR + GAME_HOUR * 0.25;
        else cost = (d / (base * landSpeedFactor(s, a, nb))) * GAME_HOUR;
      } else {
        if (!allowSea) continue;
        cost = (d / TRANSPORT_SPEED) * GAME_HOUR;
        if (cv.land) cost += EMBARK_DELAY * 1.5; // embarking is slow; prefer land routes
      }
      const ng = gv + cost;
      const old = g.get(nb);
      if (old === undefined || ng < old) {
        g.set(nb, ng);
        prev.set(nb, v);
        heap.push(ng + Math.hypot(tc.x - cn.x, tc.y - cn.y) * hScale, nb);
      }
    }
  }
  if (!prev.has(target)) return null;
  const path: number[] = [];
  let cur = target;
  while (cur !== start) {
    path.push(cur);
    cur = prev.get(cur)!;
  }
  path.reverse();
  return path;
}

/** Estimated travel time in ticks along a path. */
export function pathTime(s: GameState, a: Army, path: number[]): number {
  let t = 0;
  let px = a.x;
  let py = a.y;
  let from = a.cell;
  for (const c of path) {
    const cell = s.map.cells[c];
    let sp: number;
    if (a.domain === 'land') {
      const toLand = cell.land;
      const fromLand = s.map.cells[from].land;
      if (!toLand || !fromLand) sp = TRANSPORT_SPEED / GAME_HOUR;
      else if (isStrait(s, from, c)) sp = TRANSPORT_SPEED / GAME_HOUR;
      else sp = (armyBaseSpeed(a) * landSpeedFactor(s, a, c)) / GAME_HOUR;
      if (fromLand && !toLand) t += EMBARK_DELAY;
    } else sp = armyBaseSpeed(a) / GAME_HOUR;
    t += Math.hypot(cell.x - px, cell.y - py) / Math.max(sp, 1e-6);
    px = cell.x;
    py = cell.y;
    from = c;
  }
  return t + Math.max(0, a.delay);
}
