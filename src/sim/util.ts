import { GAME_DAY, MAX_EVENTS, RESEARCH_SLOTS_BASE, RESEARCH_SLOT_DAYS } from './constants';
import { UNITS, levelMult } from './data/units';
import type { Army, GameEvent, GameState, Nation, Resources, ResKey, UnitType } from './types';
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

export function emptyRes(): Resources {
  return { money: 0, food: 0, goods: 0, metal: 0, oil: 0, rare: 0, manpower: 0 };
}

export function canAfford(res: Resources, cost: Partial<Resources>, mult = 1): boolean {
  for (const k of RES_KEYS) if ((cost[k] ?? 0) * mult > res[k] + 1e-6) return false;
  return true;
}

export function pay(res: Resources, cost: Partial<Resources>, mult = 1): void {
  for (const k of RES_KEYS) res[k] -= (cost[k] ?? 0) * mult;
}

export function refund(res: Resources, cost: Partial<Resources>, mult = 1): void {
  for (const k of RES_KEYS) res[k] += (cost[k] ?? 0) * mult;
}

export function missingRes(res: Resources, cost: Partial<Resources>, mult = 1): ResKey[] {
  return RES_KEYS.filter((k) => (cost[k] ?? 0) * mult > res[k] + 1e-6);
}

export function isAtWar(s: GameState, a: number, b: number): boolean {
  if (a === b) return false;
  if (a < 0 || b < 0) return true;
  return s.relations[a][b] === 'war';
}

export function isAllied(s: GameState, a: number, b: number): boolean {
  if (a === b) return true;
  if (a < 0 || b < 0) return false;
  const ca = s.nations[a].coalition;
  return ca !== 0 && ca === s.nations[b].coalition;
}

/** Whether units of `nation` may enter land cell `cell`. */
export function canEnterLand(s: GameState, nation: number, cell: number): boolean {
  const p = s.provinces[cell];
  if (!p) return false;
  const o = p.owner;
  if (o === nation || o < 0) return true;
  return isAllied(s, nation, o) || s.rightOfWay[o][nation] || isAtWar(s, nation, o);
}

export function hostileTerritory(s: GameState, nation: number, cell: number): boolean {
  const p = s.provinces[cell];
  if (!p) return false;
  return isAtWar(s, nation, p.owner);
}

export function addEvent(
  s: GameState,
  kind: GameEvent['kind'],
  text: string,
  to: number[] = [],
  cell?: number,
): void {
  s.events.push({ id: newId(s), tick: s.tick, to, kind, text, cell });
  if (s.events.length > MAX_EVENTS) s.events.splice(0, s.events.length - MAX_EVENTS);
}

export function findArmy(s: GameState, id: number): Army | undefined {
  // Armies list is small enough that a linear scan is fine; callers in hot loops use maps.
  for (const a of s.armies) if (a.id === id) return a;
  return undefined;
}

export function armyMaxHp(a: Army): number {
  let t = 0;
  for (const u of a.units) t += UNITS[u.type].hp * levelMult(u.level);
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
    const atk = (d.atk.soft + d.atk.armored) / 2;
    const def = (d.def.soft + d.def.armored) / 2;
    p += (atk + def + d.atk.ship * 0.3) * m * (u.hp / (d.hp * m));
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

export function nationVP(s: GameState, nation: number): number {
  let v = 0;
  for (const p of s.provinces) if (p && p.owner === nation) v += s.map.cells[p.id].vp;
  return v;
}

export function totalVP(s: GameState): number {
  let v = 0;
  for (const c of s.map.cells) v += c.vp;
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
