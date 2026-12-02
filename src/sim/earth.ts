// Real-world geography for the "Earth" map mode, from Natural Earth land
// polygons (public domain) via the world-atlas package (1:110m scale).

import { feature } from 'topojson-client';
import type { GeometryCollection, Topology } from 'topojson-specification';
import landTopo from 'world-atlas/land-110m.json';
import countriesTopo from 'world-atlas/countries-110m.json';

/** Map extent in degrees (Antarctica and the high Arctic are cut off). */
export const EARTH_BOUNDS = { west: -180, east: 180, north: 83, south: -58 };

interface Ring {
  pts: Float64Array; // lon, lat pairs
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

let rings: Ring[] | null = null;

type Features = { features: { properties?: { name?: string }; geometry: { type: string; coordinates: number[][][] | number[][][][] } | null }[] };

function toRings(geo: Features, tag?: (name: string) => void): Ring[] {
  const out: Ring[] = [];
  for (const f of geo.features) {
    if (!f.geometry) continue;
    const polys = f.geometry.type === 'Polygon' ? [f.geometry.coordinates as number[][][]] : (f.geometry.coordinates as number[][][][]);
    for (const poly of polys) {
      for (const ring of poly) {
        const pts = new Float64Array(ring.length * 2);
        let x0 = Infinity;
        let y0 = Infinity;
        let x1 = -Infinity;
        let y1 = -Infinity;
        ring.forEach(([lon, lat], i) => {
          pts[i * 2] = lon;
          pts[i * 2 + 1] = lat;
          x0 = Math.min(x0, lon);
          x1 = Math.max(x1, lon);
          y0 = Math.min(y0, lat);
          y1 = Math.max(y1, lat);
        });
        out.push({ pts, x0, y0, x1, y1 });
        tag?.(f.properties?.name ?? '');
      }
    }
  }
  return out;
}

function loadRings(): Ring[] {
  if (rings) return rings;
  const topo = landTopo as unknown as Topology;
  rings = toRings(feature(topo, topo.objects.land as GeometryCollection) as unknown as Features);
  return rings;
}

function inRing(r: Ring, lon: number, lat: number): boolean {
  if (lon < r.x0 || lon > r.x1 || lat < r.y0 || lat > r.y1) return false;
  let inside = false;
  const p = r.pts;
  const n = p.length / 2;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = p[i * 2];
    const yi = p[i * 2 + 1];
    const xj = p[j * 2];
    const yj = p[j * 2 + 1];
    if (yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

let countryRings: { rings: Ring[]; names: string[] } | null = null;

/** Modern country (Natural Earth 1:110m name) containing a point, or null at sea. */
export function earthCountry(lon: number, lat: number): string | null {
  if (!countryRings) {
    const topo = countriesTopo as unknown as Topology;
    const names: string[] = [];
    const rs = toRings(feature(topo, topo.objects.countries as GeometryCollection) as unknown as Features, (n) => names.push(n));
    countryRings = { rings: rs, names };
  }
  // Even-odd per country so lakes/enclaves inside a country count out.
  const hits = new Map<string, boolean>();
  const { rings: rs, names } = countryRings;
  for (let i = 0; i < rs.length; i++) if (inRing(rs[i], lon, lat)) hits.set(names[i], !hits.get(names[i]));
  for (const [name, inside] of hits) if (inside) return name;
  return null;
}

/** Even-odd point-in-polygon over all land rings (holes such as the Caspian count out). */
export function isEarthLand(lon: number, lat: number): boolean {
  let inside = false;
  for (const r of loadRings()) {
    if (lon < r.x0 || lon > r.x1 || lat < r.y0 || lat > r.y1) continue;
    const p = r.pts;
    const n = p.length / 2;
    for (let i = 0, j = n - 1; i < n; j = i++) {
      const xi = p[i * 2];
      const yi = p[i * 2 + 1];
      const xj = p[j * 2];
      const yj = p[j * 2 + 1];
      if (yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
    }
  }
  return inside;
}

export const EARTH_CONTINENTS = ['North America', 'South America', 'Europe', 'Africa', 'Asia', 'Oceania'];

/** Continent of a land point (simple geographic regions). */
export function earthContinent(lon: number, lat: number): number {
  if (lon < -25) return lat > 12 || (lat > 7 && lon < -77) ? 0 : 1; // Americas split at Panama
  if (lon > 110 && lat < -10) return 5; // Australia
  if (lon > 125 && lat < 0) return 5; // New Guinea & islands
  if (lon > 165 || lon < -150) return lat > 50 ? 4 : 5; // Pacific islands / far east Siberia
  if (lat < 36 && lon > -20 && lon < 52 && !(lat > 30 && lon > 34)) return 3; // Africa (Sinai and Levant to Asia)
  if (lat < 12 && lon > 40 && lon < 52) return 3; // Horn of Africa
  if (lon < 40 || (lon < 60 && lat > 48)) return lat > 35 || lon < 26 ? 2 : 4; // Europe vs Anatolia
  return 4;
}

/** Equirectangular projection of a map point to lon/lat. */
export function toLonLat(x: number, y: number, w: number, h: number): [number, number] {
  const b = EARTH_BOUNDS;
  return [b.west + (x / w) * (b.east - b.west), b.north - (y / h) * (b.north - b.south)];
}

export function earthAspect(): number {
  const b = EARTH_BOUNDS;
  return (b.north - b.south) / (b.east - b.west);
}

/** Inverse of toLonLat. */
export function fromLonLat(lon: number, lat: number, w: number, h: number): [number, number] {
  const b = EARTH_BOUNDS;
  return [((lon - b.west) / (b.east - b.west)) * w, ((b.north - lat) / (b.north - b.south)) * h];
}
