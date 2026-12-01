import { PATROL_RADIUS } from '../../sim/constants';
import { TERRAIN } from '../../sim/data/terrain';
import { UNITS } from '../../sim/data/units';
import { airRange, armyRange } from '../../sim/military';
import type { Army, GameState, MapData, UnitCategory } from '../../sim/types';
import { isAtWar } from '../../sim/util';
import type { GameSession } from '../session';
import { Camera } from './camera';

export interface RenderState {
  selectedArmies: Set<number>;
  selectedCell: number;
  hoverCell: number;
  targeting: { kind: string; armies: number[] } | null;
  mouseWorld: [number, number] | null;
  box?: [number, number, number, number] | null;
  preview?: { points: [number, number][]; eta: string; attack: boolean } | null;
}

export interface BadgeHit {
  army: Army;
  x: number;
  y: number;
  w: number;
  h: number;
}

const SEA = '#24496a';
const SEA_DEEP = '#1c3b57';
const NEUTRAL = '#8a8a7a';

function hexToRgb(hex: string): [number, number, number] {
  const v = parseInt(hex.slice(1), 16);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
}

function mix(a: string, b: string, t: number): string {
  const ca = hexToRgb(a);
  const cb = hexToRgb(b);
  const r = Math.round(ca[0] * (1 - t) + cb[0] * t);
  const g = Math.round(ca[1] * (1 - t) + cb[1] * t);
  const bl = Math.round(ca[2] * (1 - t) + cb[2] * t);
  return `rgb(${r},${g},${bl})`;
}

export function dominantCategory(a: Army): UnitCategory {
  const counts = new Map<UnitCategory, number>();
  for (const u of a.units) {
    const c = UNITS[u.type].category;
    counts.set(c, (counts.get(c) ?? 0) + 1);
  }
  let best: UnitCategory = 'infantry';
  let bv = -1;
  for (const [c, v] of counts) {
    if (v > bv) {
      bv = v;
      best = c;
    }
  }
  return best;
}

export class MapRenderer {
  readonly cam = new Camera();
  private paths: Path2D[] = [];
  private bbox: Float32Array;
  private edges = new Map<number, [number, number, number, number]>();
  private coast = new Path2D();
  /** Road network between neighbouring land provinces; troops march along these. */
  private roads = new Path2D();
  /** Shipping lanes between sea zones (and from coasts out to sea). */
  private seaLanes = new Path2D();
  private junctions = new Path2D();
  private borders = new Path2D();
  private borderSig = '';
  private colorCache = new Map<string, string>();
  badges: BadgeHit[] = [];
  private frame = 0;

  constructor(private canvas: HTMLCanvasElement, private map: MapData) {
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
    // Shared edges between neighbouring cells.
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
        if (!e) continue;
        this.coast.moveTo(e[0], e[1]);
        this.coast.lineTo(e[2], e[3]);
      }
    }
    for (const c of map.cells) {
      for (const nb of c.neighbors) {
        if (nb < c.id) continue;
        const o = map.cells[nb];
        const path = c.land && o.land ? this.roads : this.seaLanes;
        path.moveTo(c.x, c.y);
        path.lineTo(o.x, o.y);
      }
      if (c.land && !c.isCity) {
        this.junctions.moveTo(c.x + 2.2, c.y);
        this.junctions.arc(c.x, c.y, 2.2, 0, Math.PI * 2);
      }
    }
  }

  resize(): void {
    const dpr = window.devicePixelRatio || 1;
    const w = this.canvas.clientWidth;
    const h = this.canvas.clientHeight;
    this.canvas.width = Math.round(w * dpr);
    this.canvas.height = Math.round(h * dpr);
    this.cam.width = w;
    this.cam.height = h;
  }

  cellAt(state: GameState, wx: number, wy: number): number {
    // Voronoi property: containing cell has the nearest centre.
    let best = -1;
    let bd = Infinity;
    for (const c of state.map.cells) {
      const b = c.id * 4;
      if (wx < this.bbox[b] - 1 || wx > this.bbox[b + 2] + 1 || wy < this.bbox[b + 1] - 1 || wy > this.bbox[b + 3] + 1) continue;
      const d = (c.x - wx) ** 2 + (c.y - wy) ** 2;
      if (d < bd) {
        bd = d;
        best = c.id;
      }
    }
    return best;
  }

  private landColor(state: GameState, owner: number, terrain: keyof typeof TERRAIN): string {
    const key = owner + ':' + terrain;
    let c = this.colorCache.get(key);
    if (!c) {
      const base = owner >= 0 ? state.nations[owner].color : NEUTRAL;
      c = mix(base, TERRAIN[terrain].color, 0.33);
      this.colorCache.set(key, c);
    }
    return c;
  }

  private rebuildBorders(state: GameState): void {
    let sig = '';
    for (const p of state.provinces) if (p) sig += p.owner + ',';
    if (sig === this.borderSig) return;
    this.borderSig = sig;
    const path = new Path2D();
    for (const [key, e] of this.edges) {
      const a = Math.floor(key / 100000);
      const b = key % 100000;
      const pa = state.provinces[a];
      const pb = state.provinces[b];
      if (!pa || !pb || pa.owner === pb.owner) continue;
      path.moveTo(e[0], e[1]);
      path.lineTo(e[2], e[3]);
    }
    this.borders = path;
  }

  draw(session: GameSession, rs: RenderState): void {
    const ctx = this.canvas.getContext('2d')!;
    const state = session.state;
    const cam = this.cam;
    const dpr = window.devicePixelRatio || 1;
    this.frame++;
    this.rebuildBorders(state);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = SEA_DEEP;
    ctx.fillRect(0, 0, cam.width, cam.height);

    const z = cam.zoom;
    ctx.setTransform(dpr * z, 0, 0, dpr * z, dpr * (cam.width / 2 - cam.x * z), dpr * (cam.height / 2 - cam.y * z));
    const [vx0, vy0] = cam.toWorld(0, 0);
    const [vx1, vy1] = cam.toWorld(cam.width, cam.height);
    ctx.fillStyle = SEA;
    ctx.fillRect(0, 0, this.map.width, this.map.height);

    const vis = session.visible;
    const inView = (id: number) => {
      const b = id * 4;
      return !(this.bbox[b + 2] < vx0 || this.bbox[b] > vx1 || this.bbox[b + 3] < vy0 || this.bbox[b + 1] > vy1);
    };
    const cells = state.map.cells;
    // Land fill.
    for (const c of cells) {
      if (!c.land || !inView(c.id)) continue;
      const p = state.provinces[c.id]!;
      ctx.fillStyle = this.landColor(state, p.owner, c.terrain);
      ctx.fill(this.paths[c.id]);
    }
    // Terrain glyphs.
    if (z > 0.9) {
      ctx.lineWidth = 1 / z;
      ctx.strokeStyle = 'rgba(30,30,20,0.35)';
      for (const c of cells) {
        if (!c.land || !inView(c.id)) continue;
        drawGlyph(ctx, c.terrain, c.x - 13, c.y + 11);
      }
    }
    // Province borders.
    if (z > 0.45) {
      ctx.lineWidth = 0.7 / z;
      ctx.strokeStyle = 'rgba(0,0,0,0.18)';
      for (const c of cells) if (c.land && inView(c.id)) ctx.stroke(this.paths[c.id]);
    }
    // Fog of war.
    ctx.fillStyle = 'rgba(8,12,20,0.38)';
    for (const c of cells) if (!vis[c.id] && inView(c.id)) ctx.fill(this.paths[c.id]);

    ctx.lineJoin = 'round';
    ctx.lineWidth = 1.6 / z;
    ctx.strokeStyle = '#14293b';
    ctx.stroke(this.coast);
    ctx.lineWidth = 2.2 / z;
    ctx.strokeStyle = 'rgba(15,15,15,0.85)';
    ctx.stroke(this.borders);

    // Roads and shipping lanes: units travel along these lines between province centres.
    if (z > 0.35) {
      ctx.lineCap = 'round';
      ctx.setLineDash([4 / z, 5 / z]);
      ctx.lineWidth = 1 / z;
      ctx.strokeStyle = 'rgba(200,225,255,0.16)';
      ctx.stroke(this.seaLanes);
      ctx.setLineDash([]);
      ctx.lineWidth = 3 / z;
      ctx.strokeStyle = 'rgba(245,235,210,0.35)';
      ctx.stroke(this.roads);
      ctx.lineWidth = 1.4 / z;
      ctx.strokeStyle = 'rgba(90,65,40,0.75)';
      ctx.stroke(this.roads);
      if (z > 0.7) {
        ctx.fillStyle = 'rgba(90,65,40,0.85)';
        ctx.fill(this.junctions);
      }
    }

    // Own territory highlight outline for selected / hover.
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

    // Range circles for selected armies.
    for (const id of rs.selectedArmies) {
      const a = state.armies.find((x) => x.id === id);
      if (!a || session.me < 0 || a.owner !== session.me) continue;
      ctx.setLineDash([6 / z, 4 / z]);
      ctx.lineWidth = 1.2 / z;
      if (a.domain === 'air') {
        const b = cells[a.base];
        const r = a.units.some((u) => u.type === 'nuclearMissile') ? UNITS.nuclearMissile.airRange : airRange(state, a);
        ctx.strokeStyle = 'rgba(160,220,255,0.7)';
        ctx.beginPath();
        ctx.arc(b.x, b.y, r, 0, Math.PI * 2);
        ctx.stroke();
      } else {
        const r = armyRange(a);
        if (r > 0) {
          ctx.strokeStyle = 'rgba(255,200,120,0.8)';
          ctx.beginPath();
          ctx.arc(a.x, a.y, r, 0, Math.PI * 2);
          ctx.stroke();
        }
      }
      ctx.setLineDash([]);
    }

    // Paths of own armies.
    for (const a of state.armies) {
      if (session.me < 0 || a.owner !== session.me) continue;
      const sel = rs.selectedArmies.has(a.id);
      ctx.lineWidth = (sel ? 2 : 1.2) / z;
      if (a.domain === 'air' || a.order.kind === 'airdrop') {
        let tx: number | undefined;
        let ty: number | undefined;
        const o = a.order;
        if (o.kind === 'patrol') {
          ctx.strokeStyle = 'rgba(160,220,255,0.6)';
          ctx.setLineDash([4 / z, 4 / z]);
          ctx.beginPath();
          ctx.arc(o.x, o.y, PATROL_RADIUS, 0, Math.PI * 2);
          ctx.stroke();
          ctx.setLineDash([]);
          tx = o.x;
          ty = o.y;
        } else if (o.kind === 'airStrike') {
          const t = o.targetArmy !== undefined ? state.armies.find((x) => x.id === o.targetArmy) : null;
          const c = o.targetCell !== undefined ? cells[o.targetCell] : null;
          tx = t?.x ?? c?.x;
          ty = t?.y ?? c?.y;
        } else if (o.kind === 'relocate' || o.kind === 'airdrop' || o.kind === 'nuke') {
          tx = cells[o.cell].x;
          ty = cells[o.cell].y;
        } else if (o.kind === 'returnBase') {
          tx = cells[a.base].x;
          ty = cells[a.base].y;
        }
        if (tx !== undefined && ty !== undefined && (sel || o.kind !== 'patrol')) {
          ctx.strokeStyle = o.kind === 'airStrike' || o.kind === 'nuke' ? 'rgba(255,90,70,0.85)' : 'rgba(160,220,255,0.8)';
          ctx.setLineDash([5 / z, 4 / z]);
          ctx.beginPath();
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(tx, ty);
          ctx.stroke();
          ctx.setLineDash([]);
        }
        continue;
      }
      if (!a.path.length) continue;
      ctx.strokeStyle = a.order.kind === 'attackArmy' ? 'rgba(255,80,60,0.9)' : sel ? 'rgba(255,255,255,0.95)' : 'rgba(255,255,255,0.55)';
      ctx.setLineDash([6 / z, 4 / z]);
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      for (const p of a.path) ctx.lineTo(cells[p].x, cells[p].y);
      ctx.stroke();
      ctx.setLineDash([]);
      const end = cells[a.path[a.path.length - 1]];
      ctx.beginPath();
      ctx.arc(end.x, end.y, 3 / z, 0, Math.PI * 2);
      ctx.fillStyle = ctx.strokeStyle;
      ctx.fill();
    }

    // Route preview for the selected army.
    if (rs.preview) {
      ctx.setLineDash([8 / z, 5 / z]);
      ctx.lineWidth = 2.5 / z;
      ctx.strokeStyle = rs.preview.attack ? 'rgba(255,90,70,0.95)' : 'rgba(255,224,102,0.95)';
      ctx.beginPath();
      rs.preview.points.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      ctx.stroke();
      ctx.setLineDash([]);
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
    this.drawCities(ctx, session, vx0, vy0, vx1, vy1);
    this.drawArmies(ctx, session, rs);
    if (rs.preview) {
      const [ex, ey] = rs.preview.points[rs.preview.points.length - 1];
      const [sx, sy] = cam.toScreen(ex, ey);
      ctx.font = 'bold 12px system-ui, sans-serif';
      const label = (rs.preview.attack ? 'Attack · ' : '') + rs.preview.eta;
      const w = ctx.measureText(label).width + 10;
      ctx.fillStyle = 'rgba(15,18,24,0.85)';
      ctx.fillRect(sx - w / 2, sy - 38, w, 18);
      ctx.fillStyle = '#ffe066';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, sx, sy - 29);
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

  private drawCities(ctx: CanvasRenderingContext2D, session: GameSession, vx0: number, vy0: number, vx1: number, vy1: number): void {
    const state = session.state;
    const z = this.cam.zoom;
    const capitals = new Set(state.nations.filter((n) => n.alive).map((n) => n.capital));
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (const c of state.map.cells) {
      if (!c.land) continue;
      if (c.x < vx0 - 20 || c.x > vx1 + 20 || c.y < vy0 - 20 || c.y > vy1 + 20) continue;
      const [sx, sy] = this.cam.toScreen(c.x, c.y);
      if (c.isCity) {
        const cap = capitals.has(c.id);
        if (cap) {
          drawStar(ctx, sx, sy - 14, 7, '#ffd54a');
        } else {
          ctx.fillStyle = '#f4f1e8';
          ctx.strokeStyle = '#222';
          ctx.lineWidth = 1;
          ctx.fillRect(sx - 3.5, sy - 17, 7, 7);
          ctx.strokeRect(sx - 3.5, sy - 17, 7, 7);
        }
      }
      const showName = z > 1.3 || (c.isCity && z > 0.7);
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

  private drawArmies(ctx: CanvasRenderingContext2D, session: GameSession, rs: RenderState): void {
    const state = session.state;
    const cam = this.cam;
    this.badges = [];
    // Group overlapping armies so they stack visibly.
    const groups = new Map<string, Army[]>();
    for (const a of state.armies) {
      if (!session.isArmyVisible(a)) continue;
      const [sx, sy] = cam.toScreen(a.x, a.y);
      if (sx < -40 || sy < -40 || sx > cam.width + 40 || sy > cam.height + 40) continue;
      const key = Math.round(sx / 10) + ':' + Math.round(sy / 10);
      let g = groups.get(key);
      if (!g) groups.set(key, (g = []));
      g.push(a);
    }
    const blink = Math.floor(this.frame / 15) % 2 === 0;
    for (const g of groups.values()) {
      g.sort((a, b) => (a.domain === 'air' ? 1 : 0) - (b.domain === 'air' ? 1 : 0) || a.id - b.id);
      g.forEach((a, i) => {
        const [sx0, sy0] = cam.toScreen(a.x, a.y);
        const sx = sx0;
        const sy = sy0 - i * 19;
        const w = 34;
        const hgt = 16;
        const x = sx - w / 2;
        const y = sy - hgt / 2;
        const own = session.me >= 0 && a.owner === session.me;
        const nationColor = a.owner >= 0 ? state.nations[a.owner].color : '#555';
        const hostile = session.me >= 0 && (a.owner < 0 || isAtWar(state, session.me, a.owner));
        ctx.fillStyle = nationColor;
        roundRect(ctx, x, y, w, hgt, 3);
        ctx.fill();
        ctx.lineWidth = rs.selectedArmies.has(a.id) ? 2.5 : 1;
        ctx.strokeStyle = rs.selectedArmies.has(a.id) ? '#ffe066' : own ? '#fff' : hostile ? '#ff4d4d' : '#111';
        ctx.stroke();
        // symbol box
        ctx.fillStyle = '#f5f2e8';
        ctx.fillRect(x + 2, y + 2, 15, hgt - 4);
        drawSymbol(ctx, a, x + 2, y + 2, 15, hgt - 4);
        ctx.fillStyle = '#fff';
        ctx.font = 'bold 10px system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(String(a.units.length), x + 25.5, y + hgt / 2 + 0.5);
        // HP bar
        let hp = 0;
        let max = 0;
        for (const u of a.units) {
          hp += u.hp;
          max += UNITS[u.type].hp * (1 + 0.18 * (u.level - 1));
        }
        const f = max > 0 ? hp / max : 0;
        ctx.fillStyle = '#300';
        ctx.fillRect(x, y + hgt + 1, w, 2.5);
        ctx.fillStyle = f > 0.6 ? '#5fd35f' : f > 0.3 ? '#f2c94c' : '#eb5757';
        ctx.fillRect(x, y + hgt + 1, w * f, 2.5);
        if (a.inCombat || state.tick - a.lastCombat < 20) {
          if (blink || !a.inCombat) drawSwords(ctx, x + w + 6, y + 2);
        }
        if (a.embarked) {
          ctx.strokeStyle = '#9fd3ff';
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.moveTo(x - 2, y + hgt + 5);
          ctx.quadraticCurveTo(sx, y + hgt + 10, x + w + 2, y + hgt + 5);
          ctx.stroke();
        }
        this.badges.push({ army: a, x, y, w, h: hgt + 4 });
      });
    }
  }

  armyAt(sx: number, sy: number): Army | null {
    for (let i = this.badges.length - 1; i >= 0; i--) {
      const b = this.badges[i];
      if (sx >= b.x - 2 && sx <= b.x + b.w + 2 && sy >= b.y - 2 && sy <= b.y + b.h + 2) return b.army;
    }
    return null;
  }
}

function sharedEdge(a: number[], b: number[]): [number, number, number, number] | null {
  const pts: number[] = [];
  for (let i = 0; i < a.length; i += 2) {
    for (let j = 0; j < b.length; j += 2) {
      if (Math.abs(a[i] - b[j]) < 0.25 && Math.abs(a[i + 1] - b[j + 1]) < 0.25) {
        pts.push(a[i], a[i + 1]);
        break;
      }
    }
  }
  if (pts.length < 4) return null;
  return [pts[0], pts[1], pts[2], pts[3]];
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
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

/** NATO-style map symbols drawn inside the badge's symbol box. */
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
      if (t === 'antiAir' || t === 'spAntiAir') {
        ctx.arc(cx, y + h, h * 0.7, Math.PI, Math.PI * 2);
        ctx.stroke();
      } else if (t === 'antiTank') {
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
    case 'special':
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
      if (cat === 'special') ctx.fillStyle = '#c0392b';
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
  } else return;
  ctx.stroke();
}
