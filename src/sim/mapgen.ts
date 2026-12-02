import { Delaunay } from 'd3-delaunay';
import { Rng } from './rng';
import type { Cell, EdgeType, Geography, MapData, MapSize, ResKey, Terrain } from './types';
import { EARTH_BOUNDS, EARTH_CONTINENTS, earthAspect, earthContinent, earthCountry, fromLonLat, isEarthLand, toLonLat } from './earth';
import { HISTORIC_POWERS, historicPowerAt } from './data/historic';
import { TERRAIN } from './data/terrain';
import { provinceName } from './data/names';
import { CITY_STARS } from './constants';

export interface GeneratedMap {
  map: MapData;
  owners: number[]; // nation index per cell, -1 for sea
  capitals: number[];
  /** Historic scenario: power code per nation index. */
  powers?: string[];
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

/** Deterministic 32-bit hash of a string (for per-edge randomness shared by both neighbours). */
function strHash(str: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

const r1 = (v: number) => Math.round(v * 10) / 10;

/**
 * Natural-looking border between two Voronoi vertices: recursive midpoint
 * displacement seeded by the (unordered) endpoints, so the two provinces that
 * share the edge generate exactly the same wiggly line. Map-frame edges stay straight.
 */
function wiggle(ax: number, ay: number, bx: number, by: number, w: number, h: number): number[] {
  const onFrame = (x: number, y: number) => x <= 0.05 || y <= 0.05 || x >= w - 0.05 || y >= h - 0.05;
  const len = Math.hypot(bx - ax, by - ay);
  if ((onFrame(ax, ay) && onFrame(bx, by)) || len < 7) return [];
  // Canonical direction so both sides agree.
  const flip = ax > bx || (ax === bx && ay > by);
  const [x0, y0, x1, y1] = flip ? [bx, by, ax, ay] : [ax, ay, bx, by];
  const rng = new Rng(strHash(`${x0},${y0},${x1},${y1}`));
  const amp = rng.range(0.06, 0.2); // some borders are almost straight, some very wavy
  const pts: [number, number][] = [
    [x0, y0],
    [x1, y1],
  ];
  const depth = len > 40 ? 3 : len > 18 ? 2 : 1;
  let a = amp;
  for (let d = 0; d < depth; d++) {
    const next: [number, number][] = [pts[0]];
    for (let i = 0; i < pts.length - 1; i++) {
      const [px, py] = pts[i];
      const [qx, qy] = pts[i + 1];
      const l = Math.hypot(qx - px, qy - py);
      const off = rng.range(-1, 1) * a * l;
      const nx = -(qy - py) / (l || 1);
      const ny = (qx - px) / (l || 1);
      const t = rng.range(0.4, 0.6);
      next.push([r1(px + (qx - px) * t + nx * off), r1(py + (qy - py) * t + ny * off)], pts[i + 1]);
    }
    pts.splice(0, pts.length, ...next);
    a *= 0.7;
  }
  const inner = pts.slice(1, -1);
  if (flip) inner.reverse();
  return inner.flat();
}

/** Variable-density Poisson-disc sampling: province sizes vary across the map. */
function samplePoints(rng: Rng, w: number, h: number, density: ValueNoise, spacing: number, scale?: (x: number, y: number) => number, minScale = 1): [number, number][] {
  const rAt = (x: number, y: number) => spacing * (0.72 + 0.62 * density.fbm(x / 420, y / 420, 3)) * (scale ? scale(x, y) : 1);
  const rMin = spacing * 0.62 * minScale;
  const cs = rMin / Math.SQRT2;
  const gw = Math.ceil(w / cs);
  const gh = Math.ceil(h / cs);
  const grid = new Int32Array(gw * gh).fill(-1);
  const pts: [number, number][] = [];
  const active: number[] = [];
  const add = (x: number, y: number) => {
    pts.push([x, y]);
    grid[Math.floor(y / cs) * gw + Math.floor(x / cs)] = pts.length - 1;
    active.push(pts.length - 1);
  };
  add(rng.range(0, w), rng.range(0, h));
  while (active.length) {
    const ai = rng.int(0, active.length - 1);
    const [px, py] = pts[active[ai]];
    const r = rAt(px, py);
    let placed = false;
    for (let k = 0; k < 20; k++) {
      const ang = rng.range(0, Math.PI * 2);
      const d = rng.range(r, r * 1.6);
      const x = px + Math.cos(ang) * d;
      const y = py + Math.sin(ang) * d;
      if (x < 1 || y < 1 || x > w - 1 || y > h - 1) continue;
      const rr = rAt(x, y);
      const gx = Math.floor(x / cs);
      const gy = Math.floor(y / cs);
      const span = Math.ceil((spacing * 1.4) / cs);
      let ok = true;
      for (let yy = Math.max(0, gy - span); ok && yy <= Math.min(gh - 1, gy + span); yy++) {
        for (let xx = Math.max(0, gx - span); xx <= Math.min(gw - 1, gx + span); xx++) {
          const j = grid[yy * gw + xx];
          if (j < 0) continue;
          const [qx, qy] = pts[j];
          if (Math.hypot(qx - x, qy - y) < Math.min(rr, rAt(qx, qy))) {
            ok = false;
            break;
          }
        }
      }
      if (ok) {
        add(x, y);
        placed = true;
        break;
      }
    }
    if (!placed) active.splice(ai, 1);
  }
  return pts;
}

export function mapDims(size: MapSize, geography: Geography): { w: number; h: number } {
  const base = MAP_SIZES[size] ?? MAP_SIZES.medium;
  if (geography === 'earth') return { w: base.w, h: Math.round(base.w * earthAspect()) };
  return { w: base.w, h: base.h };
}

export function generateMap(seed: number, nationCount: number, size: MapSize, geography: Geography = 'random', historic = false): GeneratedMap {
  const rng = new Rng(seed);
  // The historic scenario needs real-world geography and a fixed density (its nation list is fixed).
  if (historic) {
    geography = 'earth';
    nationCount = 100;
  }
  const { w, h } = mapDims(size, geography);

  // 1. Irregular province seeds (varying size and neighbour count), one light relaxation pass.
  const densityNoise = new ValueNoise(rng);
  // Enough provinces per nation: Earth has less land, so its provinces are smaller.
  const landFrac = geography === 'earth' ? 0.27 : 0.48;
  const spacing = Math.max(24, Math.min(SPACING, Math.sqrt((w * h * landFrac) / (Math.max(nationCount, 4) * 24 * 1.52))));
  let pts = historic ? samplePoints(rng, w, h, densityNoise, spacing, (x, y) => historicDensity(...toLonLat(x, y, w, h)), 0.5) : samplePoints(rng, w, h, densityNoise, spacing);
  let delaunay = Delaunay.from(pts);
  let voronoi = delaunay.voronoi([0, 0, w, h]);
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
    // Only half-way toward the centroid: keeps shapes irregular but avoids slivers.
    return [(p[0] + cx / n) / 2, (p[1] + cy / n) / 2];
  });
  delaunay = Delaunay.from(pts);
  voronoi = delaunay.voronoi([0, 0, w, h]);

  // Raw Voronoi rings; wiggly borders are added once land and sea are known.
  const rings: number[][] = pts.map((_, i) => {
    const poly = voronoi.cellPolygon(i) ?? [];
    const out: number[] = [];
    for (let k = 0; k < poly.length - 1; k++) out.push(r1(poly[k][0]), r1(poly[k][1]));
    return out;
  });
  const cells: Cell[] = pts.map((p, i) => {
    return {
      id: i,
      x: r1(p[0]),
      y: r1(p[1]),
      poly: [],
      neighbors: [...voronoi.neighbors(i)],
      links: [],
      land: false,
      terrain: 'sea' as Terrain,
      coastal: false,
      name: '',
      isCity: false,
      resource: 'food' as ResKey,
      stars: 0,
      island: -1,
      continent: -1,
    };
  });

  // 2. Land and elevation: real continents (Earth) or noise-shaped landmasses (random).
  const elevNoise = new ValueNoise(rng);
  const moistNoise = new ValueNoise(rng);
  let elev: number[];
  if (geography === 'earth') {
    elev = cells.map((c) => elevNoise.fbm(c.x / 160, c.y / 160, 5));
    for (const c of cells) {
      const [lon, lat] = toLonLat(c.x, c.y, w, h);
      c.land = isEarthLand(lon, lat);
    }
  } else {
    const blobCount = Math.max(4, Math.min(Math.round(nationCount / 2), Math.round((w * h) / 400000)) + rng.int(0, 1));
    const blobs: { x: number; y: number; r: number }[] = [];
    for (let i = 0; i < blobCount * 6 && blobs.length < blobCount; i++) {
      const b = { x: rng.range(w * 0.12, w * 0.88), y: rng.range(h * 0.15, h * 0.85), r: rng.range(0.24, 0.36) * Math.min(w, h) };
      if (blobs.every((o) => Math.hypot(o.x - b.x, o.y - b.y) > (o.r + b.r) * 0.55)) blobs.push(b);
    }
    elev = cells.map((c) => {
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
  }

  // 3. Clean up: tiny islands -> sea, tiny lakes -> land.
  const minIsland = geography === 'earth' ? 2 : 4;
  for (const comp of components(cells, (c) => c.land)) if (comp.length < minIsland) for (const id of comp) cells[id].land = false;
  for (const comp of components(cells, (c) => !c.land)) if (comp.length < 5) for (const id of comp) cells[id].land = true;

  // Province outlines: borders touching land wiggle; open-sea borders stay straight (smaller map data).
  const edgeOwners = new Map<string, number[]>();
  const ekey = (ax: number, ay: number, bx: number, by: number) => (ax < bx || (ax === bx && ay < by) ? `${ax},${ay},${bx},${by}` : `${bx},${by},${ax},${ay}`);
  rings.forEach((r, i) => {
    const n = r.length / 2;
    for (let k = 0; k < n; k++) {
      const key = ekey(r[k * 2], r[k * 2 + 1], r[((k + 1) % n) * 2], r[((k + 1) % n) * 2 + 1]);
      const l = edgeOwners.get(key);
      if (l) l.push(i);
      else edgeOwners.set(key, [i]);
    }
  });
  rings.forEach((r, i) => {
    const n = r.length / 2;
    const flat: number[] = [];
    for (let k = 0; k < n; k++) {
      const ax = r[k * 2];
      const ay = r[k * 2 + 1];
      const bx = r[((k + 1) % n) * 2];
      const by = r[((k + 1) % n) * 2 + 1];
      flat.push(ax, ay);
      const owners = edgeOwners.get(ekey(ax, ay, bx, by)) ?? [i];
      if (owners.some((o) => cells[o].land)) flat.push(...wiggle(ax, ay, bx, by, w, h));
    }
    cells[i].poly = flat;
  });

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
    const lat = geography === 'earth' ? Math.min(1, Math.abs(toLonLat(c.x, c.y, w, h)[1]) / 72) : Math.abs(c.y / h - 0.5) * 2; // 0 equator .. 1 pole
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

  const landCells = cells.filter((c) => c.land);
  const hist = historic ? historicOwnership(cells, landCells, w, h, spacing) : null;
  const capitals: number[] = hist ? hist.capitals : randomCapitals(cells, landCells, landComps, nationCount, rng);
  const owners: number[] = hist ? hist.owners : growNations(cells, landCells, landComps, capitals, rng);

  // 7. Cities.
  const used = new Set<string>();
  const realName = new Map<number, string>();
  for (let n = 0; n < capitals.length; n++) {
    const mine = landCells.filter((c) => owners[c.id] === n);
    const cap = cells[capitals[n]];
    cap.isCity = true;
    if (hist) {
      // Real cities snap to the nearest own province; the capital is always first.
      const pw = HISTORIC_POWERS.find((p) => p.code === hist.powers[n])!;
      realName.set(cap.id, pw.cities[0][0]);
      for (const [name, lon, lat] of pw.cities.slice(1)) {
        const [x, y] = fromLonLat(lon, lat, w, h);
        let best: Cell | null = null;
        let bd = spacing * 2.2;
        for (const c of mine) {
          const d = Math.hypot(c.x - x, c.y - y);
          if (d < bd) {
            bd = d;
            best = c;
          }
        }
        if (!best || best.isCity) continue;
        best.isCity = true;
        realName.set(best.id, name);
      }
    } else placeCities(cells, mine, rng);
    guaranteeResources(mine, rng);
  }
  const cityCells = landCells.filter((c) => c.isCity);
  for (const c of landCells) {
    if (c.isCity) c.terrain = 'urban';
    c.name = realName.get(c.id) ?? (hist ? regionName(c, cityCells, owners, realName, used, rng) : provinceName(rng, used, c.isCity));
    used.add(c.name);
    // Eligible major cities (capitals included) award exactly 10 stars; other provinces none.
    c.stars = c.isCity ? CITY_STARS : 0;
  }
  void EARTH_BOUNDS;
  return finishMap(seed, w, h, cells, landComps, geography, rng, owners, capitals, hist?.powers);
}

function randomCapitals(cells: Cell[], landCells: Cell[], landComps: number[][], nationCount: number, rng: Rng): number[] {
  // 5. Capitals: farthest point sampling over land cells on decent landmasses.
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
  return capitals;
}

function growNations(cells: Cell[], landCells: Cell[], landComps: number[][], capitals: number[], rng: Rng): number[] {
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
  return owners;
}

function placeCities(cells: Cell[], mine: Cell[], rng: Rng): void {
  {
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
  }
  void cells;
}

function guaranteeResources(mine: Cell[], rng: Rng): void {
  {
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
}

function finishMap(seed: number, w: number, h: number, cells: Cell[], landComps: number[][], geography: Geography, rng: Rng, owners: number[], capitals: number[], powers?: string[]): GeneratedMap {
  // Water bodies.
  components(cells, (c) => !c.land).forEach((comp, i) => comp.forEach((id) => (cells[id].island = i)));
  addStraits(cells);
  // Continents (map layer): real continents on Earth, landmasses otherwise.
  let continents: string[];
  if (geography === 'earth') {
    continents = EARTH_CONTINENTS;
    for (const c of cells) if (c.land) c.continent = earthContinent(...toLonLat(c.x, c.y, w, h));
  } else {
    const big = landComps.map((comp, i) => ({ i, n: comp.length })).sort((a, b) => b.n - a.n);
    const names: string[] = [];
    const usedC = new Set<string>();
    const idx = new Map<number, number>();
    big.forEach(({ i, n }) => {
      if (n >= 25) {
        idx.set(i, names.length);
        names.push(continentName(rng, usedC));
      }
    });
    const other = names.length;
    names.push('Islands');
    for (const c of cells) if (c.land) c.continent = idx.get(c.island) ?? other;
    continents = names;
  }
  buildLinks(cells, rng);
  // Sea names: group into named seas by coarse grid.
  for (const c of cells) {
    if (c.land) continue;
    c.name = 'Sea';
  }
  nameSeas(cells, rng);

  return { map: { seed, width: w, height: h, cells, geography, continents }, owners, capitals, powers };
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

/** Cells reachable in one move along the road / sea-lane network (includes straits). */
export function landNeighbors(c: Cell): number[] {
  return c.links;
}

export function edgeType(map: MapData, a: number, b: number): EdgeType | null {
  const ca = map.cells[a];
  const cb = map.cells[b];
  if (!ca || !cb) return null;
  if (ca.straits?.includes(b)) return 'strait';
  if (!ca.neighbors.includes(b) && !ca.links.includes(b)) return null;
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
    for (const n of c.links) if (!cells[n]?.links.includes(c.id)) errors.push(`link ${c.id}->${n} is not symmetric`);
    if (c.land && c.coastal && !c.links.some((n) => !cells[n].land)) errors.push(`coastal cell ${c.id} has no sea lane`);
    if (c.land && c.island < 0) errors.push(`land cell ${c.id} has no landmass`);
    if (c.stars !== 0 && c.stars !== CITY_STARS) errors.push(`cell ${c.id} awards ${c.stars} stars`);
    if (c.stars && !c.isCity) errors.push(`non-city ${c.id} awards stars`);
  });
  // Every landmass is connected by roads.
  const seen = new Set<number>();
  const landmasses = new Set<number>();
  for (const c of cells) {
    if (!c.land || seen.has(c.id)) continue;
    if (landmasses.has(c.island)) errors.push(`landmass ${c.island} is split by the road network`);
    landmasses.add(c.island);
    const stack = [c.id];
    seen.add(c.id);
    while (stack.length) {
      const id = stack.pop()!;
      for (const n of cells[id].links) if (cells[n].land && cells[n].island === c.island && !seen.has(n)) (seen.add(n), stack.push(n));
    }
  }
  const names = new Set<string>();
  for (const c of cells) {
    if (!c.land) continue;
    if (names.has(c.name)) errors.push(`duplicate province name ${c.name}`);
    names.add(c.name);
  }
  return errors;
}

function continentName(rng: Rng, used: Set<string>): string {
  const A = ['Ost', 'Var', 'Kel', 'Mar', 'Thal', 'Sor', 'Aur', 'Bel', 'Cad', 'Ner', 'Ves', 'Ard', 'Lun', 'Gal'];
  const B = ['ica', 'onia', 'esia', 'aria', 'antis', 'ea', 'or', 'ia'];
  for (let i = 0; i < 50; i++) {
    const n = rng.pick(A) + rng.pick(B);
    if (!used.has(n)) {
      used.add(n);
      return n;
    }
  }
  return 'Continent ' + used.size;
}

/**
 * Movement network ("roads" and sea lanes). Province borders are shared with
 * every geometric neighbour, but units travel only along links: a spanning tree
 * per landmass / water body (so everything stays reachable) plus a random
 * share of extra links, so provinces have varying numbers of roads.
 */
function buildLinks(cells: Cell[], rng: Rng): void {
  const add = (a: number, b: number) => {
    if (cells[a].links.includes(b)) return;
    cells[a].links.push(b);
    cells[b].links.push(a);
  };
  for (const land of [true, false]) {
    const edges: [number, number, number][] = [];
    for (const c of cells) {
      if (c.land !== land) continue;
      for (const nb of c.neighbors) if (nb > c.id && cells[nb].land === land) edges.push([Math.hypot(cells[nb].x - c.x, cells[nb].y - c.y) * rng.range(0.85, 1.15), c.id, nb]);
    }
    edges.sort((a, b) => a[0] - b[0]);
    const parent = cells.map((c) => c.id);
    const find = (x: number): number => (parent[x] === x ? x : (parent[x] = find(parent[x])));
    const extra: [number, number][] = [];
    for (const [, a, b] of edges) {
      const ra = find(a);
      const rb = find(b);
      if (ra !== rb) {
        parent[ra] = rb;
        add(a, b);
      } else extra.push([a, b]);
    }
    const p = land ? 0.42 : 0.3;
    for (const [a, b] of extra) if (rng.chance(p)) add(a, b);
  }
  // Ports: every coastal province reaches the sea through at least one lane.
  for (const c of cells) {
    if (!c.land) continue;
    const seas = c.neighbors.filter((n) => !cells[n].land).sort((a, b) => Math.hypot(cells[a].x - c.x, cells[a].y - c.y) - Math.hypot(cells[b].x - c.x, cells[b].y - c.y));
    seas.forEach((sea, i) => {
      if (i === 0 || rng.chance(0.25)) add(c.id, sea);
    });
  }
  for (const c of cells) for (const st of c.straits ?? []) add(c.id, st);
}

/**
 * Control point of the (quadratic) curve drawn for a road or sea lane between
 * two linked cells. About a third of roads are straight; the rest bend by a
 * deterministic amount. Shared by rendering and movement display.
 */
export function roadControl(map: MapData, a: number, b: number): [number, number] {
  const lo = Math.min(a, b);
  const hi = Math.max(a, b);
  const ca = map.cells[lo];
  const cb = map.cells[hi];
  const mx = (ca.x + cb.x) / 2;
  const my = (ca.y + cb.y) / 2;
  const r = new Rng(strHash(`${map.seed}:${lo}:${hi}`)).next();
  if (r < 0.33) return [mx, my];
  const len = Math.hypot(cb.x - ca.x, cb.y - ca.y);
  const off = (r < 0.665 ? -1 : 1) * (0.08 + ((r * 7) % 1) * 0.2) * len;
  return [mx - ((cb.y - ca.y) / (len || 1)) * off, my + ((cb.x - ca.x) / (len || 1)) * off];
}

/** Point on the road curve from cell a to cell b at parameter t (0 = a, 1 = b). */
export function roadPoint(map: MapData, a: number, b: number, t: number): [number, number] {
  const [qx, qy] = roadControl(map, a, b);
  const A = map.cells[a];
  const B = map.cells[b];
  const u = 1 - t;
  return [u * u * A.x + 2 * u * t * qx + t * t * B.x, u * u * A.y + 2 * u * t * qy + t * t * B.y];
}

/**
 * Historic scenario ownership: each land province belongs to the 1939 power
 * whose territory contains its centre; coastal and island provinces the
 * low-resolution polygons miss join their nearest neighbour. Powers too small
 * to hold a province centre take the province nearest their capital.
 */
function historicOwnership(cells: Cell[], landCells: Cell[], w: number, h: number, spacing: number): { owners: number[]; capitals: number[]; powers: string[] } {
  const code = new Array<string | null>(cells.length).fill(null);
  for (const c of landCells) {
    const [lon, lat] = toLonLat(c.x, c.y, w, h);
    const country = earthCountry(lon, lat);
    code[c.id] = country ? historicPowerAt(country, lon, lat) : null;
  }
  // Spread known owners over land neighbours (breadth-first), then islands by distance.
  let frontier = landCells.filter((c) => code[c.id] !== null).map((c) => c.id);
  while (frontier.length) {
    const next: number[] = [];
    for (const id of frontier)
      for (const nb of cells[id].neighbors)
        if (cells[nb].land && code[nb] === null) {
          code[nb] = code[id];
          next.push(nb);
        }
    frontier = next;
  }
  const known = landCells.filter((c) => code[c.id] !== null);
  for (const c of landCells) {
    if (code[c.id] !== null) continue;
    let best: Cell | null = null;
    let bd = Infinity;
    for (const k of known) {
      const d = Math.hypot(k.x - c.x, k.y - c.y);
      if (d < bd) {
        bd = d;
        best = k;
      }
    }
    code[c.id] = best ? code[best.id] : null;
  }
  // Capitals: own province nearest the real capital; tiny powers claim one.
  const capOf = new Map<string, number>();
  const taken = new Set<number>();
  const nearest = (x: number, y: number, ok: (c: Cell) => boolean, max: number): Cell | null => {
    let best: Cell | null = null;
    let bd = max;
    for (const c of landCells) {
      if (!ok(c)) continue;
      const d = Math.hypot(c.x - x, c.y - y);
      if (d < bd) {
        bd = d;
        best = c;
      }
    }
    return best;
  };
  for (const p of HISTORIC_POWERS) {
    const [x, y] = fromLonLat(p.cities[0][1], p.cities[0][2], w, h);
    const c = nearest(x, y, (c) => code[c.id] === p.code, Infinity);
    if (c) {
      capOf.set(p.code, c.id);
      taken.add(c.id);
    }
  }
  for (const p of HISTORIC_POWERS) {
    if (capOf.has(p.code)) continue;
    const [x, y] = fromLonLat(p.cities[0][1], p.cities[0][2], w, h);
    const c = nearest(x, y, (c) => !taken.has(c.id), spacing * 2.5);
    if (!c) continue;
    code[c.id] = p.code;
    capOf.set(p.code, c.id);
    taken.add(c.id);
  }
  const powers = HISTORIC_POWERS.filter((p) => capOf.has(p.code)).map((p) => p.code);
  const index = new Map(powers.map((p, i) => [p, i]));
  const owners = cells.map((c) => (c.land && code[c.id] !== null ? index.get(code[c.id]!) ?? -1 : -1));
  // A power whose provinces were all reassigned keeps none: give leftovers to neighbours.
  for (const c of landCells) if (owners[c.id] < 0) owners[c.id] = owners[c.neighbors.find((n) => owners[n] >= 0) ?? -1] ?? 0;
  return { owners, capitals: powers.map((p) => capOf.get(p)!), powers };
}

const BEARINGS = ['East', 'Northeast', 'North', 'Northwest', 'West', 'Southwest', 'South', 'Southeast'];

/** Rural province name in the historic scenario: a direction from the nearest own city ("North Lyon"). */
function regionName(c: Cell, cities: Cell[], owners: number[], realName: Map<number, string>, used: Set<string>, rng: Rng): string {
  const near = cities
    .filter((k) => owners[k.id] === owners[c.id] && realName.has(k.id))
    .sort((a, b) => Math.hypot(a.x - c.x, a.y - c.y) - Math.hypot(b.x - c.x, b.y - c.y))
    .slice(0, 3);
  for (const k of near) {
    const ang = Math.atan2(k.y - c.y, c.x - k.x); // screen y grows downwards
    const i = (Math.round(ang / (Math.PI / 4)) + 8) % 8;
    const city = realName.get(k.id)!;
    for (const name of [`${BEARINGS[i]} ${city}`, `${BEARINGS[(i + 1) % 8]} ${city}`, `${BEARINGS[(i + 7) % 8]} ${city}`, `Upper ${city}`, `Lower ${city}`, `Greater ${city}`, `Outer ${city}`])
      if (!used.has(name)) return name;
  }
  if (near.length) {
    const k = near[0];
    const ang = Math.atan2(k.y - c.y, c.x - k.x);
    const base = `${BEARINGS[(Math.round(ang / (Math.PI / 4)) + 8) % 8]} ${realName.get(k.id)!}`;
    for (let i = 2; i < 100; i++) if (!used.has(`${base} ${i}`)) return `${base} ${i}`;
  }
  return provinceName(rng, used, false);
}

/**
 * Province size multiplier for the historic map: the main theatres (Europe,
 * Middle East, East Asia, Central America) get smaller provinces, while the
 * stretched high latitudes of the equirectangular projection get larger ones.
 */
function historicDensity(lon: number, lat: number): number {
  let k = Math.min(1.7, 1 / Math.sqrt(Math.max(0.2, Math.cos((lat * Math.PI) / 180))));
  if (lon > -11 && lon < 45 && lat > 34 && lat < 62) k *= 0.52; // Europe
  else if (lon > -92 && lon < -60 && lat > 7 && lat < 24) k *= 0.6; // Central America and the Caribbean
  else if (lon >= 45 && lon < 145 && lat > -10 && lat < 46) k *= 0.8; // Middle East, South and East Asia
  return Math.max(0.5, k);
}
