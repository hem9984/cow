import { CORE_SPEED_BONUS, EMBARK_DELAY, GAME_HOUR, RAILWAY_SPEED_BONUS, TRANSPORT_SPEED } from './constants';
import { TERRAIN } from './data/terrain';
import { UNITS, levelSpeedMult } from './data/units';
import { MinHeap } from './mapgen';
import type { Army, GameState } from './types';
import { canEnterLand, isAllied } from './util';

/** Base speed of an army in world units per game hour (slowest unit). */
export function armyBaseSpeed(a: Army): number {
  let sp = Infinity;
  for (const u of a.units) sp = Math.min(sp, UNITS[u.type].speed * levelSpeedMult(u.level));
  return sp === Infinity ? 0 : sp;
}

/** Effective speed multiplier for a land army moving into `cell`. */
export function landSpeedFactor(s: GameState, owner: number, cell: number): number {
  const c = s.map.cells[cell];
  let f = TERRAIN[c.terrain].speed;
  const p = s.provinces[cell];
  if (p && (p.owner === owner || isAllied(s, owner, p.owner))) {
    f *= CORE_SPEED_BONUS;
    f *= 1 + RAILWAY_SPEED_BONUS * (p.buildings.railway ?? 0);
  }
  return f;
}

/** Speed in world units per tick for an army heading into `cell`. */
export function moveSpeed(s: GameState, a: Army, toCell: number): number {
  if (a.domain === 'air') return armyBaseSpeed(a) / GAME_HOUR;
  if (a.domain === 'sea') return armyBaseSpeed(a) / GAME_HOUR;
  const toLand = s.map.cells[toCell].land;
  if (!toLand || a.embarked) return TRANSPORT_SPEED / GAME_HOUR;
  return (armyBaseSpeed(a) * landSpeedFactor(s, a.owner, toCell)) / GAME_HOUR;
}

/**
 * A* path for an army to a target cell. Returns the list of cells to visit
 * (not including the starting cell) or null when unreachable.
 */
export function findPath(s: GameState, a: Army, target: number, maxNodes = 6000): number[] | null {
  // Land armies march when they can and only board transports when no land route exists.
  if (a.domain === 'land' && !a.embarked && s.map.cells[a.cell].land && s.map.cells[target].land) {
    const overland = search(s, a, target, maxNodes, false);
    if (overland) return overland;
  }
  return search(s, a, target, maxNodes, true);
}

function search(s: GameState, a: Army, target: number, maxNodes: number, allowSea: boolean): number[] | null {
  const cells = s.map.cells;
  const start = a.cell;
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
  const from = new Map<number, number>();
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
    for (const nb of cv.neighbors) {
      if (closed.has(nb)) continue;
      const cn = cells[nb];
      let cost: number;
      const d = Math.hypot(cn.x - cv.x, cn.y - cv.y);
      if (a.domain === 'sea') {
        if (cn.land) continue;
        cost = (d / base) * GAME_HOUR;
      } else {
        if (cn.land) {
          if (!canEnterLand(s, a.owner, nb)) continue;
          if (!cv.land) cost = (d / TRANSPORT_SPEED) * GAME_HOUR + GAME_HOUR * 0.5;
          else cost = (d / (base * landSpeedFactor(s, a.owner, nb))) * GAME_HOUR;
        } else {
          if (!allowSea) continue;
          cost = (d / TRANSPORT_SPEED) * GAME_HOUR;
          if (cv.land) cost += EMBARK_DELAY * 1.5; // embarking is slow; prefer land routes
        }
      }
      const ng = gv + cost;
      const old = g.get(nb);
      if (old === undefined || ng < old) {
        g.set(nb, ng);
        from.set(nb, v);
        heap.push(ng + Math.hypot(tc.x - cn.x, tc.y - cn.y) * hScale, nb);
      }
    }
  }
  if (!from.has(target)) return null;
  const path: number[] = [];
  let cur = target;
  while (cur !== start) {
    path.push(cur);
    cur = from.get(cur)!;
  }
  path.reverse();
  return path;
}

/** Estimated travel time in ticks along a path. */
export function pathTime(s: GameState, a: Army, path: number[]): number {
  let t = 0;
  let px = a.x;
  let py = a.y;
  for (const c of path) {
    const cell = s.map.cells[c];
    const sp = moveSpeed(s, a, c);
    t += Math.hypot(cell.x - px, cell.y - py) / Math.max(sp, 1e-6);
    px = cell.x;
    py = cell.y;
  }
  return t;
}
