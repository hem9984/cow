import { Delaunay } from 'd3-delaunay';
import { Rng } from './rng';
import type { Cell, EdgeType, MapData, MapSize, ResKey, Terrain } from './types';
import { TERRAIN } from './data/terrain';
import { provinceName } from './data/names';
import { CITY_STARS } from './constants';

export interface GeneratedMap {
  map: MapData;
  owners: number[]; // nation index per cell, -1 for sea
  capitals: number[];
}

export const MAP_SIZES: Record<MapSize, { w: number; h: number; name: string }> = {
  tiny: { w: 1200, h: 800, name: 'Tiny' },
  small: { w: 1800, h: 1150, name: 'Small' },
  medium: { w: 2400, h: 1500, name: 'Medium' },
  large: { w: 3000, h: 1850, name: 'Large' },
  world: { w: 5600, h: 3300, name: 'World' },
};

const SPACING = 50;

class ValueNoise {
  private perm: Uint16Array;
  private vals: Float32Array;
  constructor(rng: Rng) {
    this.perm = new Uint16Array(512);
    this.vals = new Float32Array(256);
    const p = Array.from({ length: 256 }, (_, i) => i);
    rng.shuffle(p);
    for (let i = 0; i < 512; i++) this.perm[i] = p[i & 255];
    for (let i = 0; i < 256; i++) this.vals[i] = rng.next();
  }
  private lattice(x: number, y: number): number {
    return this.vals[this.perm[(this.perm[x & 255] + y) & 511]];
  }
  noise(x: number, y: number): number {
    const xi = Math.floor(x);
    const yi = Math.floor(y);
    const xf = x - xi;
    const yf = y - yi;
    const u = xf * xf * (3 - 2 * xf);
    const v = yf * yf * (3 - 2 * yf);
    const a = this.lattice(xi, yi);
    const b = this.lattice(xi + 1, yi);
    const c = this.lattice(xi, yi + 1);
    const d = this.lattice(xi + 1, yi + 1);
    return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
  }
  fbm(x: number, y: number, octaves = 4): number {
    let sum = 0;
    let amp = 1;
    let freq = 1;
    let norm = 0;
    for (let i = 0; i < octaves; i++) {
      sum += amp * this.noise(x * freq, y * freq);
      norm += amp;
      amp *= 0.5;
      freq *= 2;
    }
    return sum / norm;
  }
}

/** Binary min-heap keyed by number. */
export class MinHeap<T> {
  private items: { k: number; v: T }[] = [];
  get size(): number {
    return this.items.length;
  }
  push(k: number, v: T): void {
    const a = this.items;
    a.push({ k, v });
    let i = a.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (a[p].k <= a[i].k) break;
      [a[p], a[i]] = [a[i], a[p]];
      i = p;
    }
  }
  pop(): { k: number; v: T } | undefined {
    const a = this.items;
    if (!a.length) return undefined;
    const top = a[0];
    const last = a.pop()!;
    if (a.length) {
      a[0] = last;
      let i = 0;
      for (;;) {
        const l = i * 2 + 1;
        const r = l + 1;
        let m = i;
        if (l < a.length && a[l].k < a[m].k) m = l;
        if (r < a.length && a[r].k < a[m].k) m = r;
        if (m === i) break;
        [a[m], a[i]] = [a[i], a[m]];
        i = m;
      }
    }
    return top;
  }
}

function components(cells: Cell[], pred: (c: Cell) => boolean): number[][] {
  const seen = new Uint8Array(cells.length);
  const out: number[][] = [];
  for (const c of cells) {
    if (seen[c.id] || !pred(c)) continue;
    const comp: number[] = [];
    const stack = [c.id];
    seen[c.id] = 1;
    while (stack.length) {
      const id = stack.pop()!;
      comp.push(id);
      for (const n of cells[id].neighbors) {
        if (!seen[n] && pred(cells[n])) {
          seen[n] = 1;
          stack.push(n);
        }
      }
    }
    out.push(comp);
  }
  return out;
}

export function generateMap(seed: number, nationCount: number, size: MapSize): GeneratedMap {
  const rng = new Rng(seed);
  const { w, h } = MAP_SIZES[size] ?? MAP_SIZES.medium;

  // 1. Jittered grid points + Lloyd relaxation.
  let pts: [number, number][] = [];
  for (let y = SPACING / 2; y < h; y += SPACING * 0.88) {
    for (let x = SPACING / 2; x < w; x += SPACING) {
      pts.push([
        Math.min(w - 1, Math.max(1, x + rng.range(-0.45, 0.45) * SPACING)),
        Math.min(h - 1, Math.max(1, y + rng.range(-0.45, 0.45) * SPACING)),
      ]);
    }
  }
  let delaunay = Delaunay.from(pts);
  let voronoi = delaunay.voronoi([0, 0, w, h]);
  for (let iter = 0; iter < 2; iter++) {
    pts = pts.map((p, i) => {
      const poly = voronoi.cellPolygon(i);
      if (!poly) return p;
      let cx = 0;
      let cy = 0;
      const n = poly.length - 1;
      for (let k = 0; k < n; k++) {
        cx += poly[k][0];
        cy += poly[k][1];
      }
      return [cx / n, cy / n];
    });
    delaunay = Delaunay.from(pts);
    voronoi = delaunay.voronoi([0, 0, w, h]);
  }

  const cells: Cell[] = pts.map((p, i) => {
    const poly = voronoi.cellPolygon(i) ?? [];
    const flat: number[] = [];
    for (let k = 0; k < poly.length - 1; k++) flat.push(Math.round(poly[k][0] * 10) / 10, Math.round(poly[k][1] * 10) / 10);
    return {
      id: i,
      x: Math.round(p[0] * 10) / 10,
      y: Math.round(p[1] * 10) / 10,
      poly: flat,
      neighbors: [...voronoi.neighbors(i)],
      land: false,
      terrain: 'sea' as Terrain,
      coastal: false,
      name: '',
      isCity: false,
      resource: 'food' as ResKey,
      stars: 0,
      island: -1,
    };
  });

  // 2. Elevation from continent blobs + fractal noise.
  const elevNoise = new ValueNoise(rng);
  const moistNoise = new ValueNoise(rng);
  const blobCount = Math.max(4, Math.min(Math.round(nationCount / 2), Math.round((w * h) / 400000)) + rng.int(0, 1));
  const blobs: { x: number; y: number; r: number }[] = [];
  for (let i = 0; i < blobCount * 6 && blobs.length < blobCount; i++) {
    const b = { x: rng.range(w * 0.12, w * 0.88), y: rng.range(h * 0.15, h * 0.85), r: rng.range(0.24, 0.36) * Math.min(w, h) };
    if (blobs.every((o) => Math.hypot(o.x - b.x, o.y - b.y) > (o.r + b.r) * 0.55)) blobs.push(b);
  }
  const elev = cells.map((c) => {
    let e = 0;
    for (const b of blobs) {
      const d = Math.hypot(c.x - b.x, c.y - b.y) / b.r;
      e = Math.max(e, 1 - d * d);
    }
    const n = elevNoise.fbm(c.x / 260, c.y / 260, 5);
    let v = e * 0.65 + n * 0.55;
    // Push edges to ocean.
    const edge = Math.min(c.x, w - c.x, c.y, h - c.y) / (SPACING * 2.5);
    if (edge < 1) v -= (1 - edge) * 0.6;
    return v;
  });
  const sorted = [...elev].sort((a, b) => a - b);
  const seaLevel = sorted[Math.floor(sorted.length * 0.52)];
  for (const c of cells) c.land = elev[c.id] > seaLevel;

  // 3. Clean up: tiny islands -> sea, tiny lakes -> land.
  for (const comp of components(cells, (c) => c.land)) if (comp.length < 4) for (const id of comp) cells[id].land = false;
  for (const comp of components(cells, (c) => !c.land)) if (comp.length < 5) for (const id of comp) cells[id].land = true;

  const landComps = components(cells, (c) => c.land);
  landComps.forEach((comp, i) => comp.forEach((id) => (cells[id].island = i)));

  // 4. Terrain.
  const landElev = cells.filter((c) => c.land).map((c) => elev[c.id]).sort((a, b) => a - b);
  const q = (f: number) => landElev[Math.floor(landElev.length * f)];
  const mountain = q(0.9);
  const hill = q(0.75);
  const low = q(0.18);
  for (const c of cells) {
    if (!c.land) continue;
    const e = elev[c.id];
    const m = moistNoise.fbm(c.x / 300, c.y / 300, 4);
    const lat = Math.abs(c.y / h - 0.5) * 2; // 0 equator .. 1 pole
    let t: Terrain;
    if (e >= mountain) t = 'mountains';
    else if (e >= hill) t = 'hills';
    else if (lat > 0.8) t = 'tundra';
    else if (lat < 0.35 && m > 0.58) t = 'jungle';
    else if (e <= low && m > 0.55) t = 'marsh';
    else if (m < 0.38 && lat < 0.7) t = 'desert';
    else if (m > 0.52) t = 'forest';
    else t = 'plains';
    c.terrain = t;
    c.resource = TERRAIN[t].resource;
    if (rng.chance(0.25)) c.resource = rng.pick<ResKey>(['food', 'goods', 'steel', 'oil', 'food', 'steel']);
  }
  for (const c of cells) if (c.land) c.coastal = c.neighbors.some((n) => !cells[n].land);

  // 5. Capitals: farthest point sampling over land cells on decent landmasses.
  const landCells = cells.filter((c) => c.land);
  const bigEnough = landCells.filter((c) => landComps[c.island].length >= 25 && c.terrain !== 'mountains');
  const candidates = bigEnough.length >= nationCount ? bigEnough : landCells;
  const capitals: number[] = [];
  capitals.push(rng.pick(candidates).id);
  while (capitals.length < nationCount) {
    let best = -1;
    let bestD = -1;
    for (const c of candidates) {
      if (capitals.includes(c.id)) continue;
      let d = Infinity;
      for (const cap of capitals) d = Math.min(d, Math.hypot(cells[cap].x - c.x, cells[cap].y - c.y));
      d *= rng.range(0.85, 1); // a little randomness
      if (d > bestD) {
        bestD = d;
        best = c.id;
      }
    }
    if (best < 0) break;
    capitals.push(best);
  }

  // 6. Round-robin region growing for balanced nations.
  const owners = new Array<number>(cells.length).fill(-1);
  const heaps = capitals.map((cap) => {
    const hp = new MinHeap<number>();
    hp.push(0, cap);
    return hp;
  });
  const costs = capitals.map(() => new Map<number, number>());
  let active = true;
  while (active) {
    active = false;
    for (let n = 0; n < capitals.length; n++) {
      const hp = heaps[n];
      while (hp.size) {
        const { k, v } = hp.pop()!;
        if (owners[v] !== -1) continue;
        owners[v] = n;
        active = true;
        for (const nb of cells[v].neighbors) {
          if (!cells[nb].land || owners[nb] !== -1) continue;
          const cost = k + Math.hypot(cells[nb].x - cells[v].x, cells[nb].y - cells[v].y) * rng.range(0.8, 1.25) / TERRAIN[cells[nb].terrain].speed;
          const prev = costs[n].get(nb);
          if (prev === undefined || cost < prev) {
            costs[n].set(nb, cost);
            hp.push(cost, nb);
          }
        }
        break;
      }
    }
  }
  // Unclaimed islands go to the nearest nation.
  for (const comp of landComps) {
    if (owners[comp[0]] !== -1) continue;
    let best = 0;
    let bestD = Infinity;
    const c0 = cells[comp[0]];
    for (const c of landCells) {
      if (owners[c.id] === -1) continue;
      const d = Math.hypot(c.x - c0.x, c.y - c0.y);
      if (d < bestD) {
        bestD = d;
        best = owners[c.id];
      }
    }
    for (const id of comp) owners[id] = best;
  }

  // 7. Cities.
  const used = new Set<string>();
  for (let n = 0; n < capitals.length; n++) {
    const mine = landCells.filter((c) => owners[c.id] === n);
    const cap = cells[capitals[n]];
    cap.isCity = true;
    const wanted = Math.max(2, Math.round(mine.length / 7));
    const shuffled = rng.shuffle([...mine]).sort((a, b) => {
      const sa = (a.coastal ? 1 : 0) + (a.terrain === 'plains' ? 1 : 0) - (a.terrain === 'mountains' ? 2 : 0);
      const sb = (b.coastal ? 1 : 0) + (b.terrain === 'plains' ? 1 : 0) - (b.terrain === 'mountains' ? 2 : 0);
      return sb - sa;
    });
    let count = 1;
    for (const c of shuffled) {
      if (count >= wanted) break;
      if (c.isCity) continue;
      // keep cities apart
      const near = mine.some((o) => o.isCity && Math.hypot(o.x - c.x, o.y - c.y) < SPACING * 2.4);
      if (near) continue;
      c.isCity = true;
      count++;
    }
    // Guarantee every nation has every resource at least twice.
    const resList: ResKey[] = ['food', 'goods', 'steel', 'oil'];
    for (const r of resList) {
      const have = mine.filter((c) => c.resource === r).length;
      const need = Math.max(0, 2 - have);
      const pool = rng.shuffle(mine.filter((c) => !c.isCity && c.resource !== r));
      for (let i = 0; i < need && i < pool.length; i++) {
        const other = pool[i].resource;
        if (mine.filter((c) => c.resource === other).length > 2) pool[i].resource = r;
      }
    }
  }
  for (const c of landCells) {
    if (c.isCity) c.terrain = 'urban';
    c.name = provinceName(rng, used, c.isCity);
    // Eligible major cities (capitals included) award exactly 10 stars; other provinces none.
    c.stars = c.isCity ? CITY_STARS : 0;
  }
  // Water bodies.
  components(cells, (c) => !c.land).forEach((comp, i) => comp.forEach((id) => (cells[id].island = i)));
  addStraits(cells);
  // Sea names: group into named seas by coarse grid.
  for (const c of cells) {
    if (c.land) continue;
    c.name = 'Sea';
  }
  nameSeas(cells, rng);

  return { map: { seed, width: w, height: h, cells }, owners, capitals };
}

function nameSeas(cells: Cell[], rng: Rng): void {
  const PREFIX = ['North', 'South', 'East', 'West', 'Grey', 'Iron', 'Storm', 'Amber', 'Silent', 'Coral', 'Frost', 'Deep', 'Outer', 'Inner'];
  const SUFFIX = ['Sea', 'Gulf', 'Bay', 'Strait', 'Ocean', 'Sound', 'Channel', 'Waters'];
  const sea = cells.filter((c) => !c.land);
  const assigned = new Map<number, string>();
  const used = new Set<string>();
  for (const s of rng.shuffle([...sea])) {
    if (assigned.has(s.id)) continue;
    let name = '';
    for (let i = 0; i < 30; i++) {
      name = rng.pick(PREFIX) + ' ' + rng.pick(SUFFIX);
      if (!used.has(name)) break;
    }
    used.add(name);
    // flood up to 10 cells
    const stack = [s.id];
    let count = 0;
    while (stack.length && count < 10) {
      const id = stack.shift()!;
      if (assigned.has(id)) continue;
      assigned.set(id, name);
      count++;
      for (const n of cells[id].neighbors) if (!cells[n].land && !assigned.has(n)) stack.push(n);
    }
  }
  for (const s of sea) s.name = assigned.get(s.id) ?? 'Open Sea';
}

/**
 * Straits: one-hop land crossings between different landmasses separated by a
 * single narrow sea zone. Land armies cross them without embarking.
 */
function addStraits(cells: Cell[]): void {
  const linked = new Set<string>();
  for (const sea of cells) {
    if (sea.land) continue;
    const shores = sea.neighbors.filter((n) => cells[n].land);
    for (let i = 0; i < shores.length; i++) {
      for (let j = i + 1; j < shores.length; j++) {
        const a = cells[shores[i]];
        const b = cells[shores[j]];
        if (a.island === b.island) continue;
        if (Math.hypot(a.x - b.x, a.y - b.y) > SPACING * 1.7) continue;
        const key = Math.min(a.island, b.island) + ':' + Math.max(a.island, b.island);
        if (linked.has(key)) continue;
        linked.add(key);
        (a.straits ??= []).push(b.id);
        (b.straits ??= []).push(a.id);
      }
    }
  }
}

/** Land neighbours of a cell including strait crossings. */
export function landNeighbors(c: Cell): number[] {
  return c.straits ? [...c.neighbors, ...c.straits] : c.neighbors;
}

export function edgeType(map: MapData, a: number, b: number): EdgeType | null {
  const ca = map.cells[a];
  const cb = map.cells[b];
  if (!ca || !cb) return null;
  if (ca.straits?.includes(b)) return 'strait';
  if (!ca.neighbors.includes(b)) return null;
  if (ca.land && cb.land) return 'land';
  if (!ca.land && !cb.land) return 'sea';
  return 'embarkation';
}

/** Validates map invariants (spec 01). Returns a list of problems (empty = valid). */
export function validateMap(map: MapData): string[] {
  const errors: string[] = [];
  const cells = map.cells;
  cells.forEach((c, i) => {
    if (c.id !== i) errors.push(`cell index ${i} has id ${c.id}`);
    if (c.poly.length < 6 || c.poly.length % 2) errors.push(`cell ${c.id} has a degenerate polygon`);
    if (!Number.isFinite(c.x) || !Number.isFinite(c.y)) errors.push(`cell ${c.id} has no centroid`);
    for (const n of c.neighbors) {
      if (!cells[n]) errors.push(`cell ${c.id} has unknown neighbour ${n}`);
      else if (!cells[n].neighbors.includes(c.id)) errors.push(`adjacency ${c.id}->${n} is not symmetric`);
      if (n === c.id) errors.push(`cell ${c.id} neighbours itself`);
    }
    for (const n of c.straits ?? []) if (!cells[n]?.straits?.includes(c.id)) errors.push(`strait ${c.id}->${n} is not symmetric`);
    if (c.land && c.island < 0) errors.push(`land cell ${c.id} has no landmass`);
    if (c.stars !== 0 && c.stars !== CITY_STARS) errors.push(`cell ${c.id} awards ${c.stars} stars`);
    if (c.stars && !c.isCity) errors.push(`non-city ${c.id} awards stars`);
  });
  const names = new Set<string>();
  for (const c of cells) {
    if (!c.land) continue;
    if (names.has(c.name)) errors.push(`duplicate province name ${c.name}`);
    names.add(c.name);
  }
  return errors;
}
