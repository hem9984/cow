import { BUILDINGS } from '../../sim/data/buildings';
import { TERRAIN } from '../../sim/data/terrain';
import { UNITS, unitMaxHp } from '../../sim/data/units';
import { airRange, basePos, isAirborne } from '../../sim/air';
import { armyRange } from '../../sim/military';
import { napInForce } from '../../sim/diplomacy';
import type { Army, BuildingType, Fx, GameState, MapData, ResKey, UnitCategory } from '../../sim/types';
import { bEff, bLevel, bStatus, isAllied, isAtWar } from '../../sim/util';
import type { GameSession } from '../session';
import { play } from '../sound';
import { settings, type MapLayer } from '../ui/common';
import type { LastKnown } from '../ui/windows';
import { Camera } from './camera';
import { roadControl, roadPoint } from '../../sim/mapgen';
import { drawSilhouette } from './sprites';

export interface RenderState {
  selectedArmies: Set<number>;
  selectedCell: number;
  hoverCell: number;
  targeting: { kind: string; armies: number[] } | null;
  mouseWorld: [number, number] | null;
  box?: [number, number, number, number] | null;
  preview?: { points: [number, number][]; eta: string; attack: boolean; label?: string } | null;
  layer: MapLayer;
  lastKnown: LastKnown[];
}

export interface BadgeHit {
  army: Army;
  cluster?: Army[];
  x: number;
  y: number;
  w: number;
  h: number;
}

interface Particle {
  kind: Fx['kind'];
  x: number;
  y: number;
  fx?: number;
  fy?: number;
  born: number;
  life: number;
  seed: number;
}

const SEA = '#27496a';
export const CONTINENT_COLORS = ['#c9a45c', '#8fb26b', '#7f9fc9', '#d08b5b', '#b98fc4', '#6fb7ad', '#c4c07a', '#a5a5a5'];
const SEA_DEEP = '#1d3a55';
const NEUTRAL = '#8a8a7a';
const RES_COLOR: Record<ResKey, string> = { food: '#b9c56b', steel: '#8d94a1', oil: '#4a4440', goods: '#c4904e', money: '#d9c04a', manpower: '#a77' };

function hexToRgb(hex: string): [number, number, number] {
  const v = parseInt(hex.slice(1), 16);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
}

function mix(a: string, b: string, t: number): string {
  const ca = a.startsWith('#') ? hexToRgb(a) : [128, 128, 128];
  const cb = b.startsWith('#') ? hexToRgb(b) : [128, 128, 128];
  return `rgb(${Math.round(ca[0] * (1 - t) + cb[0] * t)},${Math.round(ca[1] * (1 - t) + cb[1] * t)},${Math.round(ca[2] * (1 - t) + cb[2] * t)})`;
}

export function dominantCategory(a: Army): UnitCategory {
  const counts = new Map<UnitCategory, number>();
  for (const u of a.units) counts.set(UNITS[u.type].category, (counts.get(UNITS[u.type].category) ?? 0) + 1);
  let best: UnitCategory = 'infantry';
  let bv = -1;
  for (const [c, v] of counts) if (v > bv) ((bv = v), (best = c));
  return best;
}

const BUILDING_ORDER: BuildingType[] = ['fortifications', 'bunker', 'aaEmplacement', 'coastalBattery', 'airfield', 'navalBase', 'industry', 'barracks', 'tankFactory', 'ordnanceFactory', 'aircraftFactory', 'shipyard', 'transport', 'radar', 'recruitment', 'propaganda'];

export class MapRenderer {
  readonly cam = new Camera();
  private paths: Path2D[] = [];
  private bbox: Float32Array;
  private edges = new Map<number, number[]>();
  private coast = new Path2D();
  private roads = new Path2D();
  private seaLanes = new Path2D();
  private straits = new Path2D();
  private junctions = new Path2D();
  private borders = new Path2D();
  private borderSig = '';
  private colorCache = new Map<string, string>();
  private particles: Particle[] = [];
  private lastFxId = 0;
  badges: BadgeHit[] = [];
  private frame = 0;

  constructor(
    private canvas: HTMLCanvasElement,
    private map: MapData,
  ) {
    this.bbox = new Float32Array(map.cells.length * 4);
    for (const c of map.cells) {
      const p = new Path2D();
      let x0 = Infinity;
      let y0 = Infinity;
      let x1 = -Infinity;
      let y1 = -Infinity;
      for (let i = 0; i < c.poly.length; i += 2) {
        const x = c.poly[i];
        const y = c.poly[i + 1];
        if (i === 0) p.moveTo(x, y);
        else p.lineTo(x, y);
        x0 = Math.min(x0, x);
        y0 = Math.min(y0, y);
        x1 = Math.max(x1, x);
        y1 = Math.max(y1, y);
      }
      p.closePath();
      this.paths[c.id] = p;
      this.bbox.set([x0, y0, x1, y1], c.id * 4);
    }
    for (const c of map.cells) {
      for (const nb of c.neighbors) {
        if (nb < c.id) continue;
        const e = sharedEdge(c.poly, map.cells[nb].poly);
        if (e) this.edges.set(c.id * 100000 + nb, e);
      }
    }
    for (const c of map.cells) {
      if (!c.land) continue;
      for (const nb of c.neighbors) {
        if (map.cells[nb].land) continue;
        const e = this.edges.get(Math.min(c.id, nb) * 100000 + Math.max(c.id, nb));
        if (e) polyline(this.coast, e);
      }
    }
    // Roads and sea lanes follow the movement network; many of them curve.
    for (const c of map.cells) {
      for (const nb of c.links) {
        if (nb < c.id) continue;
        const o = map.cells[nb];
        const strait = c.straits?.includes(nb);
        const path = strait ? this.straits : c.land && o.land ? this.roads : this.seaLanes;
        const [qx, qy] = roadControl(map, c.id, nb);
        path.moveTo(c.x, c.y);
        path.quadraticCurveTo(qx, qy, o.x, o.y);
      }
      if (c.land && !c.isCity) {
        this.junctions.moveTo(c.x + 2.2, c.y);
        this.junctions.arc(c.x, c.y, 2.2, 0, Math.PI * 2);
      }
    }
  }

  resize(): void {
    const dpr = Math.min(2.5, window.devicePixelRatio || 1);
    const w = this.canvas.clientWidth;
    const h = this.canvas.clientHeight;
    this.canvas.width = Math.round(w * dpr);
    this.canvas.height = Math.round(h * dpr);
    this.cam.width = w;
    this.cam.height = h;
    this.cam.clamp();
  }

  private hitCtx = document.createElement('canvas').getContext('2d')!;
  cellAt(state: GameState, wx: number, wy: number): number {
    // Exact test against the (wiggly) outlines, falling back to the nearest centre.
    let best = -1;
    let bd = Infinity;
    for (const c of state.map.cells) {
      const b = c.id * 4;
      if (wx < this.bbox[b] - 1 || wx > this.bbox[b + 2] + 1 || wy < this.bbox[b + 1] - 1 || wy > this.bbox[b + 3] + 1) continue;
      if (this.hitCtx.isPointInPath(this.paths[c.id], wx, wy)) return c.id;
      const d = (c.x - wx) ** 2 + (c.y - wy) ** 2;
      if (d < bd) ((bd = d), (best = c.id));
    }
    return best;
  }

  private landColor(session: GameSession, layer: MapLayer, cell: number): string {
    const s = session.state;
    const c = s.map.cells[cell];
    const p = s.provinces[cell]!;
    const me = session.me;
    let key: string;
    let base: () => string;
    switch (layer) {
      case 'terrain':
        key = 't:' + c.terrain;
        base = () => TERRAIN[c.terrain].color;
        break;
      case 'resources':
        key = 'r:' + c.resource + ':' + (c.isCity ? 1 : 0);
        base = () => mix(RES_COLOR[c.resource], '#ffffff', c.isCity ? 0.25 : 0);
        break;
      case 'diplomacy': {
        const o = p.owner;
        const rel = o < 0 ? 'ins' : o === me ? 'me' : me >= 0 && isAllied(s, me, o) ? 'ally' : me >= 0 && isAtWar(s, me, o) ? 'war' : me >= 0 && napInForce(s, me, o) ? 'nap' : me >= 0 && s.rightOfWay[o]?.[me] ? 'row' : 'peace';
        key = 'd:' + rel;
        base = () => ({ me: '#4f9a52', ally: '#4a86c8', war: '#b8433a', nap: '#c8a83a', row: '#7fae9c', peace: '#8d8b80', ins: '#555555' })[rel];
        break;
      }
      case 'continents': {
        key = 'c:' + c.continent;
        base = () => CONTINENT_COLORS[c.continent % CONTINENT_COLORS.length] ?? NEUTRAL;
        break;
      }
      case 'infrastructure':
        key = 'i:' + p.owner;
        base = () => mix(p.owner >= 0 ? s.nations[p.owner].color : NEUTRAL, '#9a9a96', 0.7);
        break;
      case 'air':
      case 'naval':
        key = layer[0] + ':' + p.owner;
        base = () => mix(p.owner >= 0 ? s.nations[p.owner].color : NEUTRAL, '#6d6f6a', 0.55);
        break;
      default:
        key = 'p:' + p.owner + ':' + c.terrain;
        base = () => mix(p.owner >= 0 ? s.nations[p.owner].color : NEUTRAL, TERRAIN[c.terrain].color, 0.3);
    }
    let col = this.colorCache.get(key);
    if (!col) this.colorCache.set(key, (col = base()));
    return col;
  }

  invalidateColors(): void {
    this.colorCache.clear();
  }

  private rebuildBorders(state: GameState): void {
    let sig = '';
    for (const p of state.provinces) if (p) sig += p.owner + ',';
    if (sig === this.borderSig) return;
    this.borderSig = sig;
    this.colorCache.clear();
    const path = new Path2D();
    for (const [key, e] of this.edges) {
      const a = Math.floor(key / 100000);
      const b = key % 100000;
      const pa = state.provinces[a];
      const pb = state.provinces[b];
      if (!pa || !pb || pa.owner === pb.owner) continue;
      polyline(path, e);
    }
    this.borders = path;
  }

  /** Spawn visual effects from simulation events (they never decide damage). */
  ingestFx(session: GameSession): void {
    const fx = session.state.fx;
    if (!fx.length) return;
    if (this.lastFxId === 0 && fx.length) {
      // Skip historic effects on first frame.
      this.lastFxId = fx[fx.length - 1].id;
      return;
    }
    const now = performance.now();
    const [vx0, vy0] = this.cam.toWorld(0, 0);
    const [vx1, vy1] = this.cam.toWorld(this.cam.width, this.cam.height);
    for (const f of fx) {
      if (f.id <= this.lastFxId) continue;
      this.lastFxId = f.id;
      if (session.local && !session.visible[nearestCellQuick(session.state, f.x, f.y)]) continue;
      const inView = f.x > vx0 - 50 && f.x < vx1 + 50 && f.y > vy0 - 50 && f.y < vy1 + 50;
      if (!inView) continue;
      const life = settings.reduceMotion ? 700 : f.kind === 'nuke' ? 3200 : f.kind === 'destroyed' || f.kind === 'bomb' ? 1400 : f.kind === 'capture' ? 1500 : 900;
      this.particles.push({ kind: f.kind, x: f.x, y: f.y, fx: f.fx, fy: f.fy, born: now, life, seed: f.id % 997 });
      const near = Math.min(1, this.cam.zoom / 1.2);
      if (f.kind === 'battle') play('gun', near);
      else if (f.kind === 'artillery' || f.kind === 'shipFire' || f.kind === 'coastal') play('artillery', near);
      else if (f.kind === 'flak') play('flak', near);
      else if (f.kind === 'destroyed' || f.kind === 'bomb' || f.kind === 'nuke') play('explosion', f.kind === 'nuke' ? 1 : near);
      else if (f.kind === 'airAttack') play('plane', near);
    }
    if (this.particles.length > 400) this.particles.splice(0, this.particles.length - 400);
  }

  draw(session: GameSession, rs: RenderState): void {
    const ctx = this.canvas.getContext('2d')!;
    const state = session.state;
    const cam = this.cam;
    const dpr = this.canvas.width / Math.max(1, cam.width);
    this.frame++;
    this.rebuildBorders(state);
    this.ingestFx(session);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = SEA_DEEP;
    ctx.fillRect(0, 0, cam.width, cam.height);

    const z = cam.zoom;
    ctx.setTransform(dpr * z, 0, 0, dpr * z, dpr * (cam.width / 2 - cam.x * z), dpr * (cam.height / 2 - cam.y * z));
    const [vx0, vy0] = cam.toWorld(0, 0);
    const [vx1, vy1] = cam.toWorld(cam.width, cam.height);
    ctx.fillStyle = rs.layer === 'naval' ? '#2f5f88' : SEA;
    ctx.fillRect(0, 0, this.map.width, this.map.height);

    const vis = session.visible;
    const explored = session.explored;
    const inView = (id: number) => {
      const b = id * 4;
      return !(this.bbox[b + 2] < vx0 || this.bbox[b] > vx1 || this.bbox[b + 3] < vy0 || this.bbox[b + 1] > vy1);
    };
    const cells = state.map.cells;
    for (const c of cells) {
      if (!c.land || !inView(c.id)) continue;
      ctx.fillStyle = this.landColor(session, rs.layer, c.id);
      ctx.fill(this.paths[c.id]);
    }
    if (z > 0.9 || rs.layer === 'terrain') {
      ctx.lineWidth = 1 / z;
      ctx.strokeStyle = 'rgba(30,30,20,0.35)';
      for (const c of cells) if (c.land && inView(c.id)) drawGlyph(ctx, c.terrain, c.x - 13, c.y + 11);
    }
    if (z > 0.45) {
      ctx.lineWidth = 0.7 / z;
      ctx.strokeStyle = 'rgba(0,0,0,0.18)';
      for (const c of cells) if (c.land && inView(c.id)) ctx.stroke(this.paths[c.id]);
    }
    // Fog of war: unknown / explored but stale / currently visible.
    const intel = rs.layer === 'intelligence';
    for (const c of cells) {
      if (vis[c.id] || !inView(c.id)) continue;
      ctx.fillStyle = explored[c.id] ? (intel ? 'rgba(10,14,24,0.5)' : 'rgba(10,14,24,0.32)') : intel ? 'rgba(4,6,10,0.85)' : 'rgba(6,9,15,0.6)';
      ctx.fill(this.paths[c.id]);
    }
    ctx.lineJoin = 'round';
    ctx.lineWidth = 1.6 / z;
    ctx.strokeStyle = '#13283a';
    ctx.stroke(this.coast);
    ctx.lineWidth = 2.2 / z;
    ctx.strokeStyle = 'rgba(15,15,15,0.85)';
    ctx.stroke(this.borders);

    if (z > 0.35) {
      ctx.lineCap = 'round';
      ctx.setLineDash([4 / z, 5 / z]);
      ctx.lineWidth = 1 / z;
      ctx.strokeStyle = rs.layer === 'naval' ? 'rgba(200,225,255,0.4)' : 'rgba(200,225,255,0.14)';
      ctx.stroke(this.seaLanes);
      ctx.setLineDash([2 / z, 3 / z]);
      ctx.lineWidth = 2 / z;
      ctx.strokeStyle = 'rgba(240,220,170,0.8)';
      ctx.stroke(this.straits);
      ctx.setLineDash([]);
      ctx.lineWidth = 3 / z;
      ctx.strokeStyle = 'rgba(245,235,210,0.3)';
      ctx.stroke(this.roads);
      ctx.lineWidth = 1.4 / z;
      ctx.strokeStyle = 'rgba(90,65,40,0.7)';
      ctx.stroke(this.roads);
      if (z > 0.7) {
        ctx.fillStyle = 'rgba(90,65,40,0.85)';
        ctx.fill(this.junctions);
      }
    }

    if (rs.hoverCell >= 0 && cells[rs.hoverCell]) {
      ctx.lineWidth = 1.5 / z;
      ctx.strokeStyle = 'rgba(255,255,255,0.6)';
      ctx.stroke(this.paths[rs.hoverCell]);
    }
    if (rs.selectedCell >= 0 && cells[rs.selectedCell]) {
      ctx.lineWidth = 2.5 / z;
      ctx.strokeStyle = '#ffe066';
      ctx.stroke(this.paths[rs.selectedCell]);
    }

    // Fortification rings (visible fortifications).
    if (z > 0.6) {
      for (const c of cells) {
        if (!c.land || !inView(c.id)) continue;
        const p = state.provinces[c.id];
        if (!p) continue;
        const f = bEff(p, 'fortifications') + bEff(p, 'bunker') * 1.5;
        if (f <= 0) continue;
        ctx.strokeStyle = 'rgba(40,30,20,0.75)';
        ctx.lineWidth = (1 + Math.min(3, f * 0.5)) / z;
        ctx.setLineDash([3 / z, 2 / z]);
        ctx.beginPath();
        ctx.arc(c.x, c.y, 13, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);
      }
    }

    // Air layer: anti-air coverage.
    if (rs.layer === 'air') {
      ctx.lineWidth = 1 / z;
      for (const a of state.armies) {
        if (!session.isArmyVisible(a) || a.domain === 'air') continue;
        let r = 0;
        for (const u of a.units) r = Math.max(r, UNITS[u.type].aaRange ?? 0);
        if (!r) continue;
        const hostile = session.me >= 0 && isAtWar(state, session.me, a.owner);
        ctx.fillStyle = hostile ? 'rgba(255,90,70,0.08)' : 'rgba(120,200,255,0.08)';
        ctx.strokeStyle = hostile ? 'rgba(255,90,70,0.6)' : 'rgba(120,200,255,0.6)';
        ctx.beginPath();
        ctx.arc(a.x, a.y, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
      for (const p of state.provinces) {
        if (!p || !p.buildings.aaEmplacement || !inView(p.id)) continue;
        const c = cells[p.id];
        const r = (BUILDINGS.aaEmplacement.defence!.range) + 5 * (bLevel(p, 'aaEmplacement') - 1);
        ctx.strokeStyle = 'rgba(255,200,90,0.7)';
        ctx.beginPath();
        ctx.arc(c.x, c.y, r, 0, Math.PI * 2);
        ctx.stroke();
      }
    }
    if (rs.layer === 'naval') {
      ctx.lineWidth = 1 / z;
      for (const p of state.provinces) {
        if (!p || !p.buildings.coastalBattery || !inView(p.id)) continue;
        const c = cells[p.id];
        ctx.strokeStyle = 'rgba(255,170,90,0.7)';
        ctx.beginPath();
        ctx.arc(c.x, c.y, BUILDINGS.coastalBattery.defence!.range + 5 * (bLevel(p, 'coastalBattery') - 1), 0, Math.PI * 2);
        ctx.stroke();
      }
    }

    // Range rings for selected armies.
    for (const id of rs.selectedArmies) {
      const a = state.armies.find((x) => x.id === id);
      if (!a) continue;
      ctx.setLineDash([6 / z, 4 / z]);
      ctx.lineWidth = 1.2 / z;
      if (a.domain === 'air') {
        const b = basePos(state, a);
        if (b && session.me === a.owner) {
          ctx.strokeStyle = 'rgba(160,220,255,0.75)';
          ctx.beginPath();
          ctx.arc(b.x, b.y, airRange(state, a), 0, Math.PI * 2);
          ctx.stroke();
        }
      } else {
        const r = armyRange(a);
        if (r > 0) {
          ctx.strokeStyle = 'rgba(255,200,120,0.85)';
          ctx.beginPath();
          ctx.arc(a.x, a.y, r, 0, Math.PI * 2);
          ctx.stroke();
        }
        let aa = 0;
        for (const u of a.units) aa = Math.max(aa, UNITS[u.type].aaRange ?? 0);
        if (aa) {
          ctx.strokeStyle = 'rgba(120,200,255,0.7)';
          ctx.beginPath();
          ctx.arc(a.x, a.y, aa, 0, Math.PI * 2);
          ctx.stroke();
        }
      }
      ctx.setLineDash([]);
    }

    // Own movement routes with arrows; patrol circles; air paths.
    for (const a of state.armies) {
      if (session.me < 0 || (a.owner !== session.me && !(a.domain === 'air' && a.order.kind === 'patrol' && session.isArmyVisible(a)))) continue;
      const sel = rs.selectedArmies.has(a.id);
      ctx.lineWidth = (sel ? 2 : 1.2) / z;
      const o = a.order;
      if (a.domain === 'air' || o.kind === 'airdrop') {
        let tx: number | undefined;
        let ty: number | undefined;
        if (o.kind === 'patrol') {
          const mine = a.owner === session.me;
          ctx.strokeStyle = mine ? 'rgba(160,220,255,0.6)' : 'rgba(255,120,100,0.55)';
          ctx.setLineDash([4 / z, 4 / z]);
          ctx.beginPath();
          ctx.arc(o.x, o.y, o.r, 0, Math.PI * 2);
          ctx.stroke();
          ctx.setLineDash([]);
          if (!mine) continue;
          tx = o.x;
          ty = o.y;
        } else if (o.kind === 'airStrike') {
          const t = o.targetArmy !== undefined ? state.armies.find((x) => x.id === o.targetArmy) : null;
          const c = o.targetCell !== undefined ? cells[o.targetCell] : null;
          tx = t?.x ?? c?.x;
          ty = t?.y ?? c?.y;
        } else if (o.kind === 'rebase' || o.kind === 'airdrop') {
          tx = cells[o.cell].x;
          ty = cells[o.cell].y;
        }
        if (a.air === 'returning') {
          const b = basePos(state, a);
          tx = b?.x;
          ty = b?.y;
        }
        if (tx !== undefined && ty !== undefined && isAirborne(a)) {
          ctx.strokeStyle = o.kind === 'airStrike' && a.air !== 'returning' ? 'rgba(255,90,70,0.85)' : 'rgba(160,220,255,0.8)';
          ctx.setLineDash([5 / z, 4 / z]);
          arrow(ctx, a.x, a.y, tx, ty, z);
          ctx.setLineDash([]);
        }
        continue;
      }
      if (!a.path.length) continue;
      ctx.strokeStyle = a.order.kind === 'attackArmy' ? 'rgba(255,80,60,0.9)' : sel ? 'rgba(255,255,255,0.95)' : 'rgba(255,255,255,0.55)';
      ctx.setLineDash([6 / z, 4 / z]);
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      let last = a.cell;
      a.path.forEach((p, i) => {
        if (i > 0 && cells[last].links.includes(p)) {
          const [qx, qy] = roadControl(this.map, last, p);
          ctx.quadraticCurveTo(qx, qy, cells[p].x, cells[p].y);
        } else ctx.lineTo(cells[p].x, cells[p].y);
        last = p;
      });
      ctx.stroke();
      ctx.setLineDash([]);
      const n = a.path.length;
      const end = cells[a.path[n - 1]];
      const prev = n > 1 ? cells[a.path[n - 2]] : { x: a.x, y: a.y };
      arrowHead(ctx, prev.x, prev.y, end.x, end.y, z, ctx.strokeStyle as string);
      // Waypoints.
      ctx.fillStyle = 'rgba(255,224,102,0.9)';
      for (const w of a.waypoints) {
        ctx.beginPath();
        ctx.arc(cells[w].x, cells[w].y, 3.5 / z, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    if (rs.preview) {
      ctx.setLineDash([8 / z, 5 / z]);
      ctx.lineWidth = 2.5 / z;
      ctx.strokeStyle = rs.preview.attack ? 'rgba(255,90,70,0.95)' : 'rgba(255,224,102,0.95)';
      ctx.beginPath();
      rs.preview.points.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      ctx.stroke();
      ctx.setLineDash([]);
      const p = rs.preview.points;
      if (p.length > 1) arrowHead(ctx, p[p.length - 2][0], p[p.length - 2][1], p[p.length - 1][0], p[p.length - 1][1], z, ctx.strokeStyle as string);
    }

    // Screen-space overlays.
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (rs.box) {
      const [x0, y0, x1, y1] = rs.box;
      ctx.fillStyle = 'rgba(255,224,102,0.12)';
      ctx.strokeStyle = '#ffe066';
      ctx.lineWidth = 1;
      ctx.fillRect(Math.min(x0, x1), Math.min(y0, y1), Math.abs(x1 - x0), Math.abs(y1 - y0));
      ctx.strokeRect(Math.min(x0, x1), Math.min(y0, y1), Math.abs(x1 - x0), Math.abs(y1 - y0));
    }
    this.drawCities(ctx, session, rs, vx0, vy0, vx1, vy1);
    this.drawLastKnown(ctx, session, rs);
    this.drawArmies(ctx, session, rs);
    this.drawParticles(ctx);
    if (rs.preview) {
      const [ex, ey] = rs.preview.points[rs.preview.points.length - 1];
      const [sx, sy] = cam.toScreen(ex, ey);
      ctx.font = 'bold 12px system-ui, sans-serif';
      const label = rs.preview.label ?? (rs.preview.attack ? 'Attack · ' : '') + rs.preview.eta;
      const w = ctx.measureText(label).width + 10;
      ctx.fillStyle = 'rgba(15,18,24,0.9)';
      ctx.fillRect(sx - w / 2, sy - 40, w, 19);
      ctx.fillStyle = '#ffe066';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, sx, sy - 30.5);
    }
    if (rs.targeting && rs.mouseWorld) {
      const [sx, sy] = cam.toScreen(rs.mouseWorld[0], rs.mouseWorld[1]);
      ctx.strokeStyle = '#ffe066';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(sx, sy, 12, 0, Math.PI * 2);
      ctx.moveTo(sx - 18, sy);
      ctx.lineTo(sx + 18, sy);
      ctx.moveTo(sx, sy - 18);
      ctx.lineTo(sx, sy + 18);
      ctx.stroke();
    }
  }

  private drawParticles(ctx: CanvasRenderingContext2D): void {
    const now = performance.now();
    const reduce = settings.reduceMotion;
    this.particles = this.particles.filter((p) => now - p.born < p.life);
    for (const p of this.particles) {
      const t = (now - p.born) / p.life;
      const [sx, sy] = this.cam.toScreen(p.x, p.y);
      const src = p.fx !== undefined ? this.cam.toScreen(p.fx, p.fy!) : null;
      const zs = Math.min(1.6, Math.max(0.6, this.cam.zoom));
      ctx.save();
      if (reduce) {
        // Static, brief markers instead of motion.
        ctx.globalAlpha = 1 - t;
        ctx.fillStyle = p.kind === 'flak' ? '#9fd3ff' : p.kind === 'capture' ? '#ffe066' : '#ff8a4a';
        ctx.beginPath();
        ctx.arc(sx, sy, 5 * zs, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
        continue;
      }
      switch (p.kind) {
        case 'battle': {
          for (let i = 0; i < 4; i++) {
            const a = (p.seed + i * 97) % 360;
            const r = 6 + ((p.seed * (i + 3)) % 9);
            const fl = Math.sin((t * 6 + i) * Math.PI) > 0.3;
            if (!fl) continue;
            ctx.fillStyle = i % 2 ? '#ffd27a' : '#ff8a3d';
            ctx.beginPath();
            ctx.arc(sx + Math.cos(a) * r * zs, sy + Math.sin(a) * r * zs, 2.2 * zs, 0, Math.PI * 2);
            ctx.fill();
          }
          break;
        }
        case 'artillery':
        case 'shipFire':
        case 'coastal': {
          if (src && t < 0.5) {
            const k = t / 0.5;
            const mx = (src[0] + sx) / 2;
            const my = (src[1] + sy) / 2 - 40 * zs;
            const bx = (1 - k) * (1 - k) * src[0] + 2 * (1 - k) * k * mx + k * k * sx;
            const by = (1 - k) * (1 - k) * src[1] + 2 * (1 - k) * k * my + k * k * sy;
            ctx.fillStyle = '#ffe9a8';
            ctx.beginPath();
            ctx.arc(bx, by, 2 * zs, 0, Math.PI * 2);
            ctx.fill();
            ctx.globalAlpha = 1 - k;
            ctx.fillStyle = '#ffcc66';
            ctx.beginPath();
            ctx.arc(src[0], src[1], 4 * zs, 0, Math.PI * 2);
            ctx.fill();
          } else if (t >= 0.5 || !src) explosion(ctx, sx, sy, src ? (t - 0.5) * 2 : t, 9 * zs);
          break;
        }
        case 'flak': {
          if (src && t < 0.35) {
            ctx.strokeStyle = 'rgba(255,240,170,0.9)';
            ctx.lineWidth = 1.2;
            ctx.beginPath();
            ctx.moveTo(src[0], src[1]);
            ctx.lineTo(src[0] + (sx - src[0]) * (t / 0.35), src[1] + (sy - src[1]) * (t / 0.35));
            ctx.stroke();
          }
          for (let i = 0; i < 3; i++) {
            const k = Math.max(0, t - i * 0.12);
            if (k <= 0) continue;
            ctx.globalAlpha = Math.max(0, 1 - k * 1.3);
            ctx.fillStyle = '#5b5b5b';
            ctx.beginPath();
            ctx.arc(sx + ((p.seed * (i + 1)) % 14) - 7, sy + ((p.seed * (i + 2)) % 12) - 6, (3 + k * 9) * zs, 0, Math.PI * 2);
            ctx.fill();
          }
          break;
        }
        case 'airAttack': {
          if (src && t < 0.4) {
            ctx.strokeStyle = 'rgba(255,255,255,0.8)';
            ctx.setLineDash([3, 3]);
            ctx.beginPath();
            ctx.moveTo(src[0], src[1]);
            ctx.lineTo(sx, sy);
            ctx.stroke();
            ctx.setLineDash([]);
          }
          explosion(ctx, sx + 6, sy - 3, t, 7 * zs);
          explosion(ctx, sx - 5, sy + 4, Math.max(0, t - 0.15), 6 * zs);
          break;
        }
        case 'nuke': {
          // Flash, fireball and expanding shock ring.
          const r = 60 * this.cam.zoom;
          ctx.globalAlpha = Math.max(0, 1 - t * 2);
          ctx.fillStyle = '#fffbe6';
          ctx.beginPath();
          ctx.arc(sx, sy, r * 0.6, 0, Math.PI * 2);
          ctx.fill();
          ctx.globalAlpha = 1;
          explosion(ctx, sx, sy, t, r);
          ctx.globalAlpha = 1 - t;
          ctx.strokeStyle = '#ffd27a';
          ctx.lineWidth = 3;
          ctx.beginPath();
          ctx.arc(sx, sy, r * (0.3 + t * 1.4), 0, Math.PI * 2);
          ctx.stroke();
          break;
        }
        case 'destroyed':
        case 'bomb':
          explosion(ctx, sx, sy, t, 16 * zs);
          if (p.kind === 'bomb') {
            explosion(ctx, sx + 10 * zs, sy + 6 * zs, Math.max(0, t - 0.1), 10 * zs);
            explosion(ctx, sx - 9 * zs, sy - 5 * zs, Math.max(0, t - 0.2), 10 * zs);
          }
          break;
        case 'capture':
          ctx.globalAlpha = 1 - t;
          ctx.strokeStyle = '#ffe066';
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.arc(sx, sy, (8 + t * 30) * zs, 0, Math.PI * 2);
          ctx.stroke();
          break;
      }
      ctx.restore();
    }
  }

  private drawCities(ctx: CanvasRenderingContext2D, session: GameSession, rs: RenderState, vx0: number, vy0: number, vx1: number, vy1: number): void {
    const state = session.state;
    const z = this.cam.zoom;
    const capitals = new Set(state.nations.filter((n) => n.alive).map((n) => n.capital));
    const showBuildings = z > 1.15 || rs.layer === 'infrastructure' || ((rs.layer === 'air' || rs.layer === 'naval') && z > 0.6);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (const c of state.map.cells) {
      if (!c.land) continue;
      if (c.x < vx0 - 30 || c.x > vx1 + 30 || c.y < vy0 - 30 || c.y > vy1 + 30) continue;
      const [sx, sy] = this.cam.toScreen(c.x, c.y);
      const p = state.provinces[c.id]!;
      if (c.isCity) {
        if (capitals.has(c.id)) drawStar(ctx, sx, sy - 14, 7, '#ffd54a');
        else {
          ctx.fillStyle = '#f4f1e8';
          ctx.strokeStyle = '#222';
          ctx.lineWidth = 1;
          ctx.fillRect(sx - 3.5, sy - 17, 7, 7);
          ctx.strokeRect(sx - 3.5, sy - 17, 7, 7);
        }
      }
      // Buildings appear only once complete; under construction shows a progress marker.
      if (showBuildings) {
        let bx = sx - 22;
        const by = sy + (settings.names && (z > 1.3 || (c.isCity && z > 0.7)) ? 24 : 10);
        let shown = 0;
        for (const b of BUILDING_ORDER) {
          const lvl = bLevel(p, b);
          if (!lvl) continue;
          if (rs.layer === 'air' && !['airfield', 'aaEmplacement', 'aircraftFactory'].includes(b)) continue;
          if (rs.layer === 'naval' && !['navalBase', 'shipyard', 'coastalBattery'].includes(b)) continue;
          if (shown >= 6) break;
          drawBuildingChip(ctx, bx, by, BUILDINGS[b].symbol, lvl, bStatus(p, b));
          bx += 11;
          shown++;
        }
      }
      if (p.construction && z > 0.5) {
        const frac = 1 - p.construction.remaining / p.construction.total;
        const x = sx + 12;
        const y = sy - 14;
        ctx.fillStyle = 'rgba(15,18,24,0.85)';
        ctx.beginPath();
        ctx.arc(x, y, 6, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = p.construction.kind === 'repair' ? '#7fd1ff' : '#ffe066';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(x, y, 5, -Math.PI / 2, -Math.PI / 2 + frac * Math.PI * 2);
        ctx.stroke();
      }
      const showName = settings.names && (z > 1.3 || (c.isCity && z > 0.7));
      if (showName) {
        ctx.font = c.isCity ? 'bold 11px system-ui, sans-serif' : '10px system-ui, sans-serif';
        ctx.lineWidth = 3;
        ctx.strokeStyle = 'rgba(0,0,0,0.6)';
        ctx.strokeText(c.name, sx, sy + 10);
        ctx.fillStyle = c.isCity ? '#fff' : 'rgba(255,255,255,0.85)';
        ctx.fillText(c.name, sx, sy + 10);
      }
    }
  }

  private drawLastKnown(ctx: CanvasRenderingContext2D, session: GameSession, rs: RenderState): void {
    if (!rs.lastKnown.length) return;
    const state = session.state;
    ctx.font = '9px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const l of rs.lastKnown) {
      const [sx, sy] = this.cam.toScreen(l.x, l.y);
      if (sx < -30 || sy < -30 || sx > this.cam.width + 30 || sy > this.cam.height + 30) continue;
      ctx.globalAlpha = rs.layer === 'intelligence' ? 0.85 : 0.5;
      ctx.setLineDash([3, 2]);
      ctx.strokeStyle = l.owner >= 0 ? state.nations[l.owner]?.color ?? '#999' : '#999';
      ctx.lineWidth = 1.5;
      roundRect(ctx, sx - 15, sy - 7, 30, 14, 3);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = '#ddd';
      ctx.fillText(`?${l.units}`, sx, sy);
      const age = Math.floor((state.tick - l.tick) / 150);
      ctx.fillText(age < 1 ? 'just now' : `${age}h ago`, sx, sy + 13);
      ctx.globalAlpha = 1;
    }
  }

  /** Client-side interpolation: the server owns positions, markers glide toward them. */
  private displayPos = new Map<number, { x: number; y: number }>();
  private lastFrame = performance.now();
  private smoothed(a: Army, dt: number): [number, number] {
    // Ground and naval units follow the drawn (possibly curved) road between cells.
    let tx = a.x;
    let ty = a.y;
    if (a.domain !== 'air' && a.path.length) {
      const A = this.map.cells[a.cell];
      const B = this.map.cells[a.path[0]];
      if (A && B && A.links.includes(B.id)) {
        const total = Math.hypot(B.x - A.x, B.y - A.y);
        const t = total > 0 ? Math.max(0, Math.min(1, 1 - Math.hypot(B.x - a.x, B.y - a.y) / total)) : 1;
        [tx, ty] = roadPoint(this.map, A.id, B.id, t);
      }
    }
    let p = this.displayPos.get(a.id);
    if (!p || Math.hypot(p.x - tx, p.y - ty) > 60 || settings.reduceMotion) {
      p = { x: tx, y: ty };
      this.displayPos.set(a.id, p);
    } else {
      const k = 1 - Math.exp(-dt * 10);
      p.x += (tx - p.x) * k;
      p.y += (ty - p.y) * k;
    }
    return this.cam.toScreen(p.x, p.y);
  }

  private drawArmies(ctx: CanvasRenderingContext2D, session: GameSession, rs: RenderState): void {
    const state = session.state;
    const cam = this.cam;
    const now = performance.now();
    const dt = Math.min(0.2, (now - this.lastFrame) / 1000);
    this.lastFrame = now;
    if (this.displayPos.size > state.armies.length * 2 + 100) {
      const live = new Set(state.armies.map((a) => a.id));
      for (const id of this.displayPos.keys()) if (!live.has(id)) this.displayPos.delete(id);
    }
    const screen = new Map<number, [number, number]>();
    const pos = (a: Army): [number, number] => {
      let v = screen.get(a.id);
      if (!v) screen.set(a.id, (v = this.smoothed(a, dt)));
      return v;
    };
    const z = cam.zoom;
    this.badges = [];
    const blink = Math.floor(this.frame / 15) % 2 === 0;
    const visible = state.armies.filter((a) => session.isArmyVisible(a) && a.carriedBy === undefined);
    // Zoomed out: cluster formations per owner.
    if (z < 0.55) {
      const clusters = new Map<string, Army[]>();
      for (const a of visible) {
        const [sx, sy] = pos(a);
        if (sx < -40 || sy < -40 || sx > cam.width + 40 || sy > cam.height + 40) continue;
        const key = `${a.owner}:${Math.floor(sx / 46)}:${Math.floor(sy / 46)}`;
        let g = clusters.get(key);
        if (!g) clusters.set(key, (g = []));
        g.push(a);
      }
      for (const g of clusters.values()) {
        let x = 0;
        let y = 0;
        let units = 0;
        for (const a of g) {
          const [sx, sy] = pos(a);
          x += sx;
          y += sy;
          units += a.concealed ?? a.units.length;
        }
        x /= g.length;
        y /= g.length;
        const a0 = g[0];
        const own = session.me >= 0 && a0.owner === session.me;
        const hostile = session.me >= 0 && (a0.owner < 0 || isAtWar(state, session.me, a0.owner));
        const col = a0.owner >= 0 ? state.nations[a0.owner].color : '#555';
        const r = 8 + Math.min(8, Math.sqrt(units));
        ctx.fillStyle = col;
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.lineWidth = g.some((a) => rs.selectedArmies.has(a.id)) ? 2.5 : 1.5;
        ctx.strokeStyle = g.some((a) => rs.selectedArmies.has(a.id)) ? '#ffe066' : own ? '#fff' : hostile ? '#ff4d4d' : '#111';
        ctx.stroke();
        ctx.fillStyle = '#fff';
        ctx.font = 'bold 10px system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(String(units), x, y);
        if (g.some((a) => a.inCombat) && blink) drawSwords(ctx, x + r + 4, y - r);
        this.badges.push({ army: a0, cluster: g, x: x - r, y: y - r, w: r * 2, h: r * 2 });
      }
      return;
    }
    const groups = new Map<string, Army[]>();
    for (const a of visible) {
      const [sx, sy] = pos(a);
      if (sx < -40 || sy < -40 || sx > cam.width + 40 || sy > cam.height + 40) continue;
      const key = Math.round(sx / 10) + ':' + Math.round(sy / 10);
      let g = groups.get(key);
      if (!g) groups.set(key, (g = []));
      g.push(a);
    }
    const big = z >= 1.5;
    for (const g of groups.values()) {
      g.sort((a, b) => (a.domain === 'air' ? 1 : 0) - (b.domain === 'air' ? 1 : 0) || a.id - b.id);
      g.forEach((a, i) => {
        const [sx0, sy0] = pos(a);
        const w = big ? 46 : 38;
        const hgt = big ? 20 : 16;
        const x = sx0 - w / 2;
        const y = sy0 - hgt / 2 - i * (hgt + 3);
        const own = session.me >= 0 && a.owner === session.me;
        const col = a.owner >= 0 ? state.nations[a.owner].color : '#555';
        const hostile = session.me >= 0 && (a.owner < 0 || isAtWar(state, session.me, a.owner));
        const dimmed = (rs.layer === 'air' && a.domain !== 'air') || (rs.layer === 'naval' && a.domain === 'land' && !a.embarked);
        ctx.globalAlpha = dimmed ? 0.4 : 1;
        ctx.fillStyle = col;
        roundRect(ctx, x, y, w, hgt, 3);
        ctx.fill();
        ctx.lineWidth = rs.selectedArmies.has(a.id) ? 2.5 : 1;
        ctx.strokeStyle = rs.selectedArmies.has(a.id) ? '#ffe066' : own ? '#fff' : hostile ? '#ff4d4d' : '#111';
        ctx.stroke();
        // Symbol box: silhouettes when zoomed in, NATO-style symbols otherwise.
        const bw = big ? 20 : 15;
        ctx.fillStyle = '#f2efe6';
        ctx.fillRect(x + 2, y + 2, bw, hgt - 4);
        if (big) drawSilhouette(ctx, a, x + 2, y + 2, bw, hgt - 4);
        else drawSymbol(ctx, a, x + 2, y + 2, bw, hgt - 4);
        // Nation code + count (text, so ownership never relies on colour alone).
        ctx.fillStyle = '#fff';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.font = 'bold 9px system-ui, sans-serif';
        const code = a.owner >= 0 ? state.nations[a.owner].code : 'INS';
        ctx.fillText(code, x + bw + 2 + (w - bw - 4) / 2, y + hgt / 2 - 3.5);
        ctx.font = 'bold 9px system-ui, sans-serif';
        ctx.fillText(a.concealed !== undefined ? `?${a.concealed}` : String(a.units.length), x + bw + 2 + (w - bw - 4) / 2, y + hgt / 2 + 4.5);
        let hp = 0;
        let max = 0;
        for (const u of a.units) {
          hp += u.hp;
          max += unitMaxHp(u.type, u.level);
        }
        const f = max > 0 ? hp / max : 0;
        ctx.fillStyle = '#300';
        ctx.fillRect(x, y + hgt + 1, w, 2.5);
        ctx.fillStyle = f > 0.6 ? '#5fd35f' : f > 0.3 ? '#f2c94c' : '#eb5757';
        ctx.fillRect(x, y + hgt + 1, w * f, 2.5);
        if ((a.inCombat || state.tick - a.lastCombat < 20) && (blink || !a.inCombat)) drawSwords(ctx, x + w + 6, y + 2);
        if (a.embarked || state.armies.some((c) => c.carriedBy === a.id)) {
          ctx.strokeStyle = '#9fd3ff';
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.moveTo(x - 2, y + hgt + 5);
          ctx.quadraticCurveTo(sx0, y + hgt + 10, x + w + 2, y + hgt + 5);
          ctx.stroke();
        }
        if (a.domain === 'air' && (a.air === 'grounded' || a.air === 'refueling')) {
          ctx.fillStyle = '#9fd3ff';
          ctx.font = '8px system-ui, sans-serif';
          ctx.fillText(a.air === 'refueling' ? 'fuel' : 'base', x + w / 2, y - 5);
        }
        if (a.delay > 0 && a.busy) {
          ctx.fillStyle = '#ffe066';
          ctx.font = '8px system-ui, sans-serif';
          ctx.fillText(a.busy, x + w / 2, y - 5);
        }
        ctx.globalAlpha = 1;
        this.badges.push({ army: a, x, y, w, h: hgt + 4 });
      });
    }
  }

  /** Hit test with generous padding so badges are easy to tap on touch screens. */
  armyAt(sx: number, sy: number, pad = 2): BadgeHit | null {
    for (let i = this.badges.length - 1; i >= 0; i--) {
      const b = this.badges[i];
      if (sx >= b.x - pad && sx <= b.x + b.w + pad && sy >= b.y - pad && sy <= b.y + b.h + pad) return b;
    }
    return null;
  }
}

const nearestCache = new WeakMap<object, { size: number; grid: Map<number, number[]> }>();
function nearestCellQuick(s: GameState, x: number, y: number): number {
  let g = nearestCache.get(s.map);
  if (!g) {
    g = { size: 80, grid: new Map() };
    for (const c of s.map.cells) {
      const k = Math.floor(c.x / 80) * 10000 + Math.floor(c.y / 80);
      const b = g.grid.get(k) ?? [];
      b.push(c.id);
      g.grid.set(k, b);
    }
    nearestCache.set(s.map, g);
  }
  let best = 0;
  let bd = Infinity;
  const gx = Math.floor(x / 80);
  const gy = Math.floor(y / 80);
  for (let i = gx - 1; i <= gx + 1; i++)
    for (let j = gy - 1; j <= gy + 1; j++)
      for (const id of g.grid.get(i * 10000 + j) ?? []) {
        const c = s.map.cells[id];
        const d = (c.x - x) ** 2 + (c.y - y) ** 2;
        if (d < bd) ((bd = d), (best = id));
      }
  return best;
}

function explosion(ctx: CanvasRenderingContext2D, x: number, y: number, t: number, r: number): void {
  if (t <= 0 || t >= 1) return;
  ctx.globalAlpha = 1 - t;
  const g = ctx.createRadialGradient(x, y, 0, x, y, r * (0.4 + t));
  g.addColorStop(0, '#fff3c4');
  g.addColorStop(0.4, '#ff9b3d');
  g.addColorStop(1, 'rgba(90,40,20,0)');
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(x, y, r * (0.4 + t), 0, Math.PI * 2);
  ctx.fill();
  ctx.globalAlpha = 1;
}

function arrow(ctx: CanvasRenderingContext2D, x0: number, y0: number, x1: number, y1: number, z: number): void {
  ctx.beginPath();
  ctx.moveTo(x0, y0);
  ctx.lineTo(x1, y1);
  ctx.stroke();
  arrowHead(ctx, x0, y0, x1, y1, z, ctx.strokeStyle as string);
}

function arrowHead(ctx: CanvasRenderingContext2D, x0: number, y0: number, x1: number, y1: number, z: number, color: string): void {
  const ang = Math.atan2(y1 - y0, x1 - x0);
  const s = 8 / z;
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x1 - Math.cos(ang - 0.45) * s, y1 - Math.sin(ang - 0.45) * s);
  ctx.lineTo(x1 - Math.cos(ang + 0.45) * s, y1 - Math.sin(ang + 0.45) * s);
  ctx.closePath();
  ctx.fill();
}

function drawBuildingChip(ctx: CanvasRenderingContext2D, x: number, y: number, sym: string, lvl: number, status: string): void {
  ctx.fillStyle = 'rgba(15,18,24,0.85)';
  ctx.fillRect(x, y, 10, 12);
  ctx.strokeStyle = status === 'disabled' ? '#eb5757' : status === 'damaged' ? '#f2994a' : 'rgba(255,255,255,0.4)';
  ctx.lineWidth = 1;
  ctx.strokeRect(x + 0.5, y + 0.5, 9, 11);
  ctx.fillStyle = '#e8e2cf';
  ctx.font = 'bold 8px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(sym, x + 5, y + 5);
  // Level pips distinguish higher levels.
  ctx.fillStyle = '#ffd54a';
  for (let i = 0; i < Math.min(5, lvl); i++) ctx.fillRect(x + 1 + i * 1.8, y + 10, 1.2, 1.2);
  if (status === 'disabled') {
    ctx.strokeStyle = '#eb5757';
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + 10, y + 12);
    ctx.stroke();
  }
  ctx.textBaseline = 'top';
}

/** The border polyline two neighbouring outlines share (in a's order, handling wrap-around). */
function sharedEdge(a: number[], b: number[]): number[] | null {
  const keys = new Set<string>();
  for (let j = 0; j < b.length; j += 2) keys.add(b[j] + ',' + b[j + 1]);
  const n = a.length / 2;
  const on: boolean[] = [];
  for (let i = 0; i < n; i++) on.push(keys.has(a[i * 2] + ',' + a[i * 2 + 1]));
  const count = on.filter(Boolean).length;
  if (count < 2) return null;
  // Start right after a point that is not shared, so the run is contiguous.
  let start = on.findIndex((v, i) => v && !on[(i - 1 + n) % n]);
  if (start < 0) start = 0;
  const out: number[] = [];
  for (let k = 0; k < n; k++) {
    const i = (start + k) % n;
    if (!on[i]) break;
    out.push(a[i * 2], a[i * 2 + 1]);
  }
  return out.length >= 4 ? out : null;
}

function polyline(path: Path2D, pts: number[]): void {
  path.moveTo(pts[0], pts[1]);
  for (let i = 2; i < pts.length; i += 2) path.lineTo(pts[i], pts[i + 1]);
}

export function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function drawStar(ctx: CanvasRenderingContext2D, cx: number, cy: number, r: number, color: string): void {
  ctx.beginPath();
  for (let i = 0; i < 10; i++) {
    const rad = i % 2 === 0 ? r : r * 0.45;
    const ang = -Math.PI / 2 + (i * Math.PI) / 5;
    const x = cx + Math.cos(ang) * rad;
    const y = cy + Math.sin(ang) * rad;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.fill();
  ctx.lineWidth = 1;
  ctx.strokeStyle = '#3a2a00';
  ctx.stroke();
}

function drawSwords(ctx: CanvasRenderingContext2D, x: number, y: number): void {
  ctx.strokeStyle = '#ff5a4a';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(x - 5, y - 5);
  ctx.lineTo(x + 5, y + 5);
  ctx.moveTo(x + 5, y - 5);
  ctx.lineTo(x - 5, y + 5);
  ctx.stroke();
}

/** NATO-style map symbols drawn inside the badge's symbol box (fallback icons). */
export function drawSymbol(ctx: CanvasRenderingContext2D, a: Army, x: number, y: number, w: number, h: number): void {
  ctx.strokeStyle = '#1b1b1b';
  ctx.fillStyle = '#1b1b1b';
  ctx.lineWidth = 1.2;
  const cx = x + w / 2;
  const cy = y + h / 2;
  if (a.embarked) {
    ctx.beginPath();
    ctx.moveTo(x + 2, cy - 1);
    ctx.lineTo(x + w - 2, cy - 1);
    ctx.lineTo(x + w - 4, y + h - 2);
    ctx.lineTo(x + 4, y + h - 2);
    ctx.closePath();
    ctx.fill();
    return;
  }
  const cat = dominantCategory(a);
  ctx.beginPath();
  switch (cat) {
    case 'infantry':
      ctx.moveTo(x, y);
      ctx.lineTo(x + w, y + h);
      ctx.moveTo(x + w, y);
      ctx.lineTo(x, y + h);
      ctx.stroke();
      break;
    case 'armor':
      ctx.ellipse(cx, cy, w / 2 - 2.5, h / 2 - 2, 0, 0, Math.PI * 2);
      ctx.stroke();
      break;
    case 'support': {
      const t = a.units.find((u) => UNITS[u.type].category === 'support')!.type;
      if (UNITS[t].aaRange) {
        ctx.arc(cx, y + h, h * 0.7, Math.PI, Math.PI * 2);
        ctx.stroke();
      } else if (t === 'antiTankGun' || t === 'mobileAntiTank') {
        ctx.moveTo(x + 2, y + h);
        ctx.lineTo(cx, y + 1);
        ctx.lineTo(x + w - 2, y + h);
        ctx.stroke();
      } else {
        ctx.arc(cx, cy, 2.5, 0, Math.PI * 2);
        ctx.fill();
      }
      break;
    }
    case 'air':
      ctx.moveTo(cx, y + 1);
      ctx.lineTo(cx + 1.2, cy - 1);
      ctx.lineTo(x + w - 1, cy + 1);
      ctx.lineTo(cx + 1.2, cy + 1);
      ctx.lineTo(cx + 2.5, y + h - 1);
      ctx.lineTo(cx - 2.5, y + h - 1);
      ctx.lineTo(cx - 1.2, cy + 1);
      ctx.lineTo(x + 1, cy + 1);
      ctx.lineTo(cx - 1.2, cy - 1);
      ctx.closePath();
      ctx.fill();
      break;
    case 'naval':
      ctx.moveTo(x + 1, cy);
      ctx.lineTo(x + w - 1, cy);
      ctx.lineTo(x + w - 4, y + h - 1);
      ctx.lineTo(x + 4, y + h - 1);
      ctx.closePath();
      ctx.fill();
      ctx.fillRect(cx - 2, y + 2, 4, cy - y - 2);
      break;
  }
}

function drawGlyph(ctx: CanvasRenderingContext2D, t: string, x: number, y: number): void {
  ctx.beginPath();
  if (t === 'mountains') {
    ctx.moveTo(x - 6, y + 3);
    ctx.lineTo(x - 1, y - 5);
    ctx.lineTo(x + 2, y - 1);
    ctx.lineTo(x + 4, y - 3);
    ctx.lineTo(x + 8, y + 3);
  } else if (t === 'hills') {
    ctx.arc(x - 2, y + 3, 4, Math.PI, 0);
    ctx.moveTo(x + 8, y + 3);
    ctx.arc(x + 5, y + 3, 3, 0, Math.PI, true);
  } else if (t === 'forest' || t === 'jungle') {
    for (const dx of [-4, 3]) {
      ctx.moveTo(x + dx, y - 4);
      ctx.lineTo(x + dx - 3, y + 2);
      ctx.lineTo(x + dx + 3, y + 2);
      ctx.closePath();
    }
  } else if (t === 'desert') {
    ctx.moveTo(x - 6, y);
    ctx.quadraticCurveTo(x - 3, y - 3, x, y);
    ctx.quadraticCurveTo(x + 3, y + 3, x + 6, y);
  } else if (t === 'tundra') {
    ctx.moveTo(x - 5, y);
    ctx.lineTo(x + 5, y);
    ctx.moveTo(x - 3, y + 3);
    ctx.lineTo(x + 3, y + 3);
  } else if (t === 'marsh') {
    for (const dy of [-2, 2]) {
      ctx.moveTo(x - 6, y + dy);
      ctx.lineTo(x - 2, y + dy);
      ctx.moveTo(x + 1, y + dy);
      ctx.lineTo(x + 6, y + dy);
    }
    ctx.moveTo(x, y - 5);
    ctx.lineTo(x, y - 1);
  } else return;
  ctx.stroke();
}
