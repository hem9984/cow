// Fog of war (spec 12): per-nation visibility derived from owned territory,
// sensor range, reconnaissance and authorised allies. Submarines need
// compatible detection.

import { PROVINCE_VIEW, RADAR_VIEW } from './constants';
import { UNITS } from './data/units';
import type { Army, GameState } from './types';
import { bEff, decodeBits, encodeBits, isAllied } from './util';

/** Nations whose intelligence `n` receives (itself, coalition partners, shared intelligence). */
export function viewers(s: GameState, n: number): number[] {
  const out = [n];
  if (n < 0 || !s.nations[n]) return out;
  for (let i = 0; i < s.nations.length; i++) {
    if (i === n || !s.nations[i].alive) continue;
    if (isAllied(s, n, i) || s.sharedVision[i]?.[n]) out.push(i);
  }
  return out;
}

class CellGrid {
  size = 80;
  buckets = new Map<number, number[]>();
  constructor(s: GameState) {
    for (const c of s.map.cells) {
      const k = Math.floor(c.x / this.size) * 10000 + Math.floor(c.y / this.size);
      let b = this.buckets.get(k);
      if (!b) this.buckets.set(k, (b = []));
      b.push(c.id);
    }
  }
}

const gridCache = new WeakMap<object, CellGrid>();

function cellGrid(s: GameState): CellGrid {
  let g = gridCache.get(s.map);
  if (!g) {
    g = new CellGrid(s);
    gridCache.set(s.map, g);
  }
  return g;
}

/** Id of the cell whose centre is closest to (x, y). */
export function nearestCell(s: GameState, x: number, y: number): number {
  const g = cellGrid(s);
  const gx0 = Math.floor(x / g.size);
  const gy0 = Math.floor(y / g.size);
  let best = -1;
  let bestD = Infinity;
  for (let r = 1; r <= 3 && best < 0; r++) {
    for (let gx = gx0 - r; gx <= gx0 + r; gx++) {
      for (let gy = gy0 - r; gy <= gy0 + r; gy++) {
        const b = g.buckets.get(gx * 10000 + gy);
        if (!b) continue;
        for (const id of b) {
          const c = s.map.cells[id];
          const d = (c.x - x) * (c.x - x) + (c.y - y) * (c.y - y);
          if (d < bestD) {
            bestD = d;
            best = id;
          }
        }
      }
    }
  }
  return best < 0 ? 0 : best;
}

function markRadius(s: GameState, vis: Uint8Array, x: number, y: number, r: number): void {
  const g = cellGrid(s);
  const pad = 30; // approx cell radius
  const x0 = Math.floor((x - r - pad) / g.size);
  const x1 = Math.floor((x + r + pad) / g.size);
  const y0 = Math.floor((y - r - pad) / g.size);
  const y1 = Math.floor((y + r + pad) / g.size);
  const cells = s.map.cells;
  const rr = (r + 20) * (r + 20);
  for (let gx = x0; gx <= x1; gx++) {
    for (let gy = y0; gy <= y1; gy++) {
      const b = g.buckets.get(gx * 10000 + gy);
      if (!b) continue;
      for (const id of b) {
        const c = cells[id];
        const dx = c.x - x;
        const dy = c.y - y;
        if (dx * dx + dy * dy <= rr) vis[id] = 1;
      }
    }
  }
}

export function armyDetection(a: Army): number {
  let v = 0;
  for (const u of a.units) v = Math.max(v, UNITS[u.type].detection);
  return v;
}

interface VisionEntry {
  vis: Uint8Array;
  own: Set<number>;
}
const visionCache = new WeakMap<GameState, { tick: number; armies: number; map: Map<number, VisionEntry> }>();

/** Visible cells and allied set for a nation, cached for the current tick. */
export function visionOf(s: GameState, n: number): VisionEntry {
  let c = visionCache.get(s);
  if (!c || c.tick !== s.tick || c.armies !== s.armies.length) {
    c = { tick: s.tick, armies: s.armies.length, map: new Map() };
    visionCache.set(s, c);
  }
  let e = c.map.get(n);
  if (!e) {
    e = { vis: computeVision(s, n, false), own: new Set(viewers(s, n)) };
    c.map.set(n, e);
  }
  return e;
}

/** Computes the set of visible cells for a nation (1 = visible). */
export function computeVision(s: GameState, n: number, allowSpectator = true): Uint8Array {
  const vis = new Uint8Array(s.map.cells.length);
  if (s.over) return vis.fill(1);
  // Spectators / eliminated nations: omniscient locally, nothing when filtered for the network.
  if (n < 0 || !s.nations[n] || !s.nations[n].alive) return allowSpectator ? vis.fill(1) : vis;
  const vs = viewers(s, n);
  const set = new Set(vs);
  for (const p of s.provinces) {
    if (!p || !set.has(p.owner)) continue;
    const c = s.map.cells[p.id];
    vis[p.id] = 1;
    for (const nb of c.neighbors) vis[nb] = 1;
    markRadius(s, vis, c.x, c.y, PROVINCE_VIEW + bEff(p, 'radar') * RADAR_VIEW);
  }
  for (const a of s.armies) {
    if (!set.has(a.owner) || a.carriedBy !== undefined) continue;
    markRadius(s, vis, a.x, a.y, armyDetection(a));
  }
  if (s.settings.features.espionage) {
    for (const v of vs) {
      for (const sp of s.nations[v].spies) {
        if (sp.cell < 0 || sp.arriveAt > s.tick || sp.mission !== 'intel') continue;
        const c = s.map.cells[sp.cell];
        markRadius(s, vis, c.x, c.y, 90);
      }
    }
  }
  return vis;
}

/** Update a nation's explored bitset with currently visible cells. */
export function updateExplored(s: GameState): void {
  for (const nat of s.nations) {
    if (!nat.alive) continue;
    const vis = visionOf(s, nat.id).vis;
    const ex = decodeBits(nat.explored, s.map.cells.length);
    let changed = false;
    for (let i = 0; i < vis.length; i++) {
      if (vis[i] && !ex[i]) {
        ex[i] = 1;
        changed = true;
      }
    }
    if (changed) nat.explored = encodeBits(ex);
  }
}

/** Submarine detection by any sensor of the given nations. */
export function subDetected(s: GameState, own: Set<number>, a: Army): boolean {
  for (const b of s.armies) {
    if (!own.has(b.owner) || b.carriedBy !== undefined) continue;
    let r = 0;
    for (const u of b.units) r = Math.max(r, UNITS[u.type].detectsSubs ?? 0);
    if (r && Math.hypot(b.x - a.x, b.y - a.y) <= r) return true;
  }
  for (const p of s.provinces) {
    if (!p || !own.has(p.owner) || !p.buildings.radar) continue;
    const c = s.map.cells[p.id];
    if (Math.hypot(c.x - a.x, c.y - a.y) < bEff(p, 'radar') * 30) return true;
  }
  return false;
}

export function isStealthy(a: Army): boolean {
  return a.units.length > 0 && a.units.every((u) => UNITS[u.type].stealth);
}

const armyCells = new WeakMap<Army, { x: number; y: number; cell: number }>();
/** Nearest cell to an army's position (memoised until it moves). */
export function armyCell(s: GameState, a: Army): number {
  const m = armyCells.get(a);
  if (m && m.x === a.x && m.y === a.y) return m.cell;
  const cell = nearestCell(s, a.x, a.y);
  armyCells.set(a, { x: a.x, y: a.y, cell });
  return cell;
}

/** Land army hidden by terrain: every unit is stealthy in the terrain it stands in. */
export function terrainHidden(s: GameState, a: Army): boolean {
  if (a.domain !== 'land' || a.embarked || a.carriedBy !== undefined || !a.units.length || a.packed) return false;
  const t = s.map.cells[armyCell(s, a)].terrain;
  if (t === 'sea') return false;
  return a.units.every((u) => {
    const st = UNITS[u.type].stealthTerrain;
    return st === 'land' || (!!st && st.includes(t));
  });
}

/** A scout of the given nations is close enough to reveal hidden units at (x, y). */
export function scoutNear(s: GameState, own: Set<number>, x: number, y: number): boolean {
  for (const b of s.armies) {
    if (!own.has(b.owner) || b.carriedBy !== undefined) continue;
    const d = Math.hypot(b.x - x, b.y - y);
    if (d <= 14 && b.domain === 'land') return true; // bumping into them
    if (!b.units.some((u) => UNITS[u.type].revealsStealth)) continue;
    if (d <= armyDetection(b)) return true;
  }
  return false;
}

/** Army composition hidden by level-3 bunkers/fortifications unless a scout is near. */
export function compositionHidden(s: GameState, viewer: number, a: Army): boolean {
  if (a.domain !== 'land' || a.owner === viewer || viewer < 0) return false;
  const own = new Set(viewers(s, viewer));
  if (own.has(a.owner)) return false;
  const c = s.map.cells[a.cell];
  if (!c || Math.abs(c.x - a.x) > 0.5 || Math.abs(c.y - a.y) > 0.5) return false;
  const p = s.provinces[a.cell];
  if (!p || !(p.owner === a.owner || isAllied(s, p.owner, a.owner))) return false;
  if ((p.buildings.fortifications ?? 0) < 3 && (p.buildings.bunker ?? 0) < 3) return false;
  return !scoutNear(s, own, a.x, a.y);
}

/** Whether nation `n` can see army `a` given its visible cells. */
export function armyVisible(s: GameState, n: number, a: Army, vis: Uint8Array, own: Set<number>, allowSpectator = true): boolean {
  if (own.has(a.owner) || s.over) return true;
  if (n < 0 || !s.nations[n]?.alive) return allowSpectator;
  if (a.carriedBy !== undefined) return false; // cargo is hidden inside its fleet
  if (!vis[armyCell(s, a)]) return false;
  if (isStealthy(a)) return subDetected(s, own, a);
  if (terrainHidden(s, a)) return scoutNear(s, own, a.x, a.y);
  return true;
}

/** Whether `n` currently has eyes on army `a` (used to validate orders). */
export function canSeeArmy(s: GameState, n: number, a: Army): boolean {
  if (n < 0) return true; // insurgents act locally
  const v = visionOf(s, n);
  if (v.own.has(a.owner)) return true;
  return armyVisible(s, n, a, v.vis, v.own, false);
}
