import { GAME_DAY, MAX_EVENTS, MAX_FX, RESEARCH_SLOTS_BASE, RESEARCH_SLOT_DAYS } from './constants';
import { buildingMaxHp } from './data/buildings';
import { UNITS, levelMult, unitMaxHp } from './data/units';
import type { Army, BuildingType, Fx, GameEvent, GameState, Nation, Province, Resources, ResKey, UnitType } from './types';
import { RES_KEYS } from './types';

export function newId(s: GameState): number {
  return s.nextId++;
}

export function currentDay(s: GameState): number {
  return Math.floor(s.tick / GAME_DAY) + 1;
}

export function researchSlots(s: GameState): number {
  const day = currentDay(s);
  return RESEARCH_SLOTS_BASE + RESEARCH_SLOT_DAYS.filter((d) => day >= d).length;
}

export function dist(ax: number, ay: number, bx: number, by: number): number {
  return Math.hypot(ax - bx, ay - by);
}

/** Distance from point (px,py) to segment (ax,ay)-(bx,by). */
export function segDist(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const l2 = dx * dx + dy * dy;
  let t = l2 > 0 ? ((px - ax) * dx + (py - ay) * dy) / l2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

export function emptyRes(): Resources {
  return { money: 0, food: 0, manpower: 0, steel: 0, oil: 0, goods: 0 };
}

export function canAfford(res: Resources, cost: Partial<Resources>, mult = 1): boolean {
  for (const k of RES_KEYS) if ((cost[k] ?? 0) * mult > res[k] + 1e-6) return false;
  return true;
}

export function pay(res: Resources, cost: Partial<Resources>, mult = 1): void {
  for (const k of RES_KEYS) res[k] = Math.max(0, res[k] - (cost[k] ?? 0) * mult);
}

export function refund(res: Resources, cost: Partial<Resources>, mult = 1): void {
  for (const k of RES_KEYS) res[k] += Math.max(0, (cost[k] ?? 0) * mult);
}

export function scaleRes(cost: Partial<Resources>, mult: number): Partial<Resources> {
  const out: Partial<Resources> = {};
  for (const k of RES_KEYS) if (cost[k]) out[k] = Math.round(cost[k]! * mult);
  return out;
}

export function addRes(a: Partial<Resources>, b: Partial<Resources>, mult = 1): Partial<Resources> {
  const out: Partial<Resources> = { ...a };
  for (const k of RES_KEYS) if (b[k]) out[k] = (out[k] ?? 0) + b[k]! * mult;
  return out;
}

export function missingRes(res: Resources, cost: Partial<Resources>, mult = 1): ResKey[] {
  return RES_KEYS.filter((k) => (cost[k] ?? 0) * mult > res[k] + 1e-6);
}

export function isAtWar(s: GameState, a: number, b: number): boolean {
  if (a === b) return false;
  if (a < 0 || b < 0) return true;
  return s.relations[a]?.[b] === 'war';
}

export function isAllied(s: GameState, a: number, b: number): boolean {
  if (a === b) return true;
  if (a < 0 || b < 0) return false;
  const ca = s.nations[a]?.coalition;
  return !!ca && ca === s.nations[b]?.coalition;
}

/** Whether units of `nation` may enter land cell `cell`. */
export function canEnterLand(s: GameState, nation: number, cell: number): boolean {
  const p = s.provinces[cell];
  if (!p) return false;
  const o = p.owner;
  if (o === nation || o < 0) return true;
  return isAllied(s, nation, o) || !!s.rightOfWay[o]?.[nation] || isAtWar(s, nation, o);
}

/** Province is friendly territory for `nation` (own or coalition). */
export function friendlyProvince(s: GameState, nation: number, cell: number): boolean {
  const p = s.provinces[cell];
  return !!p && p.owner >= 0 && (p.owner === nation || isAllied(s, nation, p.owner));
}

export function addEvent(s: GameState, kind: GameEvent['kind'], text: string, to: number[] = [], cell?: number, entities?: number[]): void {
  s.events.push({ id: newId(s), tick: s.tick, to, kind, text, cell, entities });
  if (s.events.length > MAX_EVENTS) s.events.splice(0, s.events.length - MAX_EVENTS);
}

export function addFx(s: GameState, fx: Omit<Fx, 'id' | 'tick'>): void {
  s.fx.push({ id: newId(s), tick: s.tick, ...fx });
  if (s.fx.length > MAX_FX) s.fx.splice(0, s.fx.length - MAX_FX);
}

/** Army lookup by id, with a per-tick index cached on the armies array. */
const armyIndex = new WeakMap<Army[], Map<number, Army>>();
export function findArmy(s: GameState, id: number): Army | undefined {
  let m = armyIndex.get(s.armies);
  // Arrays are replaced when armies are removed; pushes change the length.
  if (!m || m.size !== s.armies.length) {
    m = new Map();
    for (const a of s.armies) m.set(a.id, a);
    armyIndex.set(s.armies, m);
  }
  return m.get(id);
}

export function armyMaxHp(a: Army): number {
  let t = 0;
  for (const u of a.units) t += unitMaxHp(u.type, u.level);
  return t;
}

export function armyHp(a: Army): number {
  let t = 0;
  for (const u of a.units) t += u.hp;
  return t;
}

/** Rough combat value used by AI and UI. */
export function armyPower(a: Army): number {
  let p = 0;
  for (const u of a.units) {
    const d = UNITS[u.type];
    const m = levelMult(u.level);
    const atk = (d.attack.soft + d.attack.light + d.attack.heavy) / 3;
    const def = (d.defense.soft + d.defense.light + d.defense.heavy) / 3;
    const sea = (d.attack.surface + d.attack.sub) * 0.3;
    p += ((atk + def) * 0.5 + sea + d.hp / 12) * m * (u.hp / Math.max(1, unitMaxHp(u.type, u.level)));
  }
  return p;
}

export function nationName(s: GameState, id: number): string {
  if (id < 0) return 'Insurgents';
  return s.nations[id]?.name ?? '?';
}

export function aliveNations(s: GameState): Nation[] {
  return s.nations.filter((n) => n.alive);
}

export function unitLabel(type: UnitType, level: number): string {
  return `${UNITS[type].name} L${level}`;
}

export function provinceCount(s: GameState, nation: number): number {
  let c = 0;
  for (const p of s.provinces) if (p && p.owner === nation) c++;
  return c;
}

const cityCache = new WeakMap<object, number[]>();
/** Ids of all star-awarding cells (cached per map). */
export function starCells(s: GameState): number[] {
  let c = cityCache.get(s.map);
  if (!c) {
    c = s.map.cells.filter((x) => x.stars > 0).map((x) => x.id);
    cityCache.set(s.map, c);
  }
  return c;
}

/** Victory stars: 10 × eligible cities currently owned. */
export function nationStars(s: GameState, nation: number): number {
  let v = 0;
  for (const id of starCells(s)) if (s.provinces[id]?.owner === nation) v += s.map.cells[id].stars;
  return v;
}

export function totalStars(s: GameState): number {
  let v = 0;
  for (const id of starCells(s)) v += s.map.cells[id].stars;
  return v;
}

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export function fmtTime(ticks: number): string {
  const t = Math.max(0, Math.round(ticks));
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const sec = t % 60;
  if (h > 0) return `${h}h ${m.toString().padStart(2, '0')}m`;
  if (m > 0) return `${m}m ${sec.toString().padStart(2, '0')}s`;
  return `${sec}s`;
}

// ---------------------------------------------------------------------------
// Buildings

export function bLevel(p: Province | null | undefined, b: BuildingType): number {
  return p?.buildings[b] ?? 0;
}

export function bHp(p: Province, b: BuildingType): number {
  const lvl = p.buildings[b] ?? 0;
  if (!lvl) return 0;
  return p.bhp[b] ?? buildingMaxHp(b, lvl);
}

export function bCondition(p: Province, b: BuildingType): number {
  const lvl = p.buildings[b] ?? 0;
  if (!lvl) return 0;
  return clamp(bHp(p, b) / buildingMaxHp(b, lvl), 0, 1);
}

/** Building is not disabled (HP at or above 25%). */
export function bActive(p: Province | null | undefined, b: BuildingType): boolean {
  return !!p && (p.buildings[b] ?? 0) > 0 && bCondition(p, b) >= 0.25;
}

export function bStatus(p: Province, b: BuildingType): 'active' | 'damaged' | 'disabled' {
  const c = bCondition(p, b);
  return c < 0.25 ? 'disabled' : c < 0.75 ? 'damaged' : 'active';
}

/** Effective level: disabled buildings give nothing, damaged ones scaled effects. */
export function bEff(p: Province | null | undefined, b: BuildingType): number {
  if (!p) return 0;
  const lvl = p.buildings[b] ?? 0;
  if (!lvl) return 0;
  const c = bCondition(p, b);
  if (c < 0.25) return 0;
  return lvl * Math.min(1, c / 0.75);
}

/** Damage a building; returns HP removed. */
export function damageBuilding(p: Province, b: BuildingType, amount: number): number {
  const lvl = p.buildings[b] ?? 0;
  if (!lvl || amount <= 0) return 0;
  const hp = bHp(p, b);
  const nhp = Math.max(0, hp - amount);
  p.bhp[b] = nhp;
  return hp - nhp;
}

export function setBuildingLevel(p: Province, b: BuildingType, level: number): void {
  if (level <= 0) {
    delete p.buildings[b];
    delete p.bhp[b];
    return;
  }
  p.buildings[b] = level;
  delete p.bhp[b]; // full HP
}

// ---------------------------------------------------------------------------
// Deterministic helpers

/** Stable hash → [0,1) used for any optional randomness (seeded by match, tick, engagement). */
export function hash01(...parts: number[]): number {
  let h = 2166136261 >>> 0;
  for (const p of parts) {
    h ^= p & 0xffffffff;
    h = Math.imul(h, 16777619);
    h ^= h >>> 13;
    h = Math.imul(h, 0x5bd1e995);
    h ^= h >>> 15;
  }
  return (h >>> 0) / 4294967296;
}

export function encodeBits(v: Uint8Array): string {
  const bytes = new Uint8Array(Math.ceil(v.length / 8));
  for (let i = 0; i < v.length; i++) if (v[i]) bytes[i >> 3] |= 1 << (i & 7);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 4096) bin += String.fromCharCode(...bytes.subarray(i, i + 4096));
  return btoa(bin);
}

export function decodeBits(b64: string, length: number): Uint8Array {
  const out = new Uint8Array(length);
  if (!b64) return out;
  const bin = atob(b64);
  for (let i = 0; i < length; i++) out[i] = (bin.charCodeAt(i >> 3) >> (i & 7)) & 1;
  return out;
}
