// Air operations (spec 08): aircraft state machine, bases and carriers,
// patrols, interception, strikes, air-drops and proximity anti-air fire.

import {
  AA_COOLDOWN,
  AIRFIELD_CAPACITY,
  COMBAT_INTERVAL,
  EMERGENCY_HP_LOSS,
  GAME_HOUR,
  INTERCEPT_RADIUS_FRAC,
  REFUEL_TICKS,
  TAKEOFF_TICKS,
} from './constants';
import { BUILDINGS } from './data/buildings';
import { UNITS, levelMult, unitMaxHp } from './data/units';
import { applyIntents, computeIntent, type DamageIntent, zeroTable } from './combat';
import type { Army, BuildingType, GameState, Province } from './types';
import { addEvent, addFx, bActive, bEff, bLevel, clamp, damageBuilding, dist, findArmy, friendlyProvince, isAtWar, nationName, segDist } from './util';
import { canSeeArmy, isStealthy, subDetected, viewers } from './vision';

export interface AirMove {
  a: Army;
  x0: number;
  y0: number;
}

// ---------------------------------------------------------------------------
// Bases

export function isAirborne(a: Army): boolean {
  if (a.domain === 'air') return a.air === 'outbound' || a.air === 'mission' || a.air === 'returning' || a.air === 'emergency';
  return a.domain === 'land' && a.order.kind === 'airdrop' && a.delay <= 0;
}

/** Land airbase usable by `owner`: friendly province with an active (not disabled) airfield. */
export function isAirBase(s: GameState, owner: number, cell: number): boolean {
  const p = s.provinces[cell];
  return !!p && friendlyProvince(s, owner, cell) && bActive(p, 'airfield');
}

export function airfieldCapacity(s: GameState, cell: number): number {
  const p = s.provinces[cell];
  return p && bActive(p, 'airfield') ? AIRFIELD_CAPACITY * bLevel(p, 'airfield') : 0;
}

/** Aircraft (unit count) based at a land base, optionally excluding one army. */
export function aircraftAt(s: GameState, cell: number, except?: Army): number {
  let n = 0;
  for (const a of s.armies) if (a.domain === 'air' && a !== except && a.carrier === undefined && a.base === cell) n += a.units.length;
  return n;
}

export function carrierCapacity(fleet: Army): number {
  let c = 0;
  for (const u of fleet.units) c += UNITS[u.type].carrierCapacity ?? 0;
  return c;
}

export function carrierLoad(s: GameState, fleetId: number, except?: Army): number {
  let n = 0;
  for (const a of s.armies) if (a.domain === 'air' && a !== except && a.carrier === fleetId) n += a.units.length;
  return n;
}

export function carrierCompatible(a: Army): boolean {
  return a.units.every((u) => UNITS[u.type].carrierCapable);
}

/** Position of an air army's home base, or null if the base no longer exists. */
export function basePos(s: GameState, a: Army): { x: number; y: number } | null {
  if (a.carrier !== undefined) {
    const f = findArmy(s, a.carrier);
    if (!f || f.owner !== a.owner || carrierCapacity(f) <= 0) return null;
    return { x: f.x, y: f.y };
  }
  const c = s.map.cells[a.base];
  return c ? { x: c.x, y: c.y } : null;
}

export function baseValid(s: GameState, a: Army): boolean {
  if (a.carrier !== undefined) return basePos(s, a) !== null;
  // Missiles launch from any friendly province (they never return).
  if (isMissileArmy(a)) return friendlyProvince(s, a.owner, a.base) || a.air !== 'grounded';
  return isAirBase(s, a.owner, a.base);
}

/** Flying bombs and rockets: no airfield needed, one-use, cannot be aborted. */
export function isMissileArmy(a: Army): boolean {
  return a.units.length > 0 && a.units.every((u) => !!UNITS[u.type].missile);
}

/** Can this air army be shot at (rockets cannot be intercepted)? */
export function interceptable(a: Army): boolean {
  return !a.units.every((u) => UNITS[u.type].missile && !UNITS[u.type].missile!.interceptable);
}

export function hasWarhead(a: Army): boolean {
  return a.units.some((u) => !!UNITS[u.type].warhead);
}

/**
 * Warhead detonation: every unit within the radius (friend or foe, ignoring
 * protection) loses a share of its HP, falling off with distance; buildings
 * and morale suffer. The weapon itself is consumed.
 */
export function detonate(s: GameState, a: Army, x: number, y: number): void {
  let radius = 0;
  let keep = 1;
  let infra = 0;
  let morale = 0;
  let nuclear = false;
  for (const u of a.units) {
    const w = UNITS[u.type].warhead;
    if (!w) continue;
    radius = Math.max(radius, w.radius);
    keep *= 1 - w.damage;
    infra += w.infra;
    morale += w.morale;
    nuclear ||= !!w.nuclear;
  }
  const dmg = 1 - keep;
  for (const t of s.armies) {
    if (t === a || !t.units.length || t.carriedBy !== undefined) continue;
    if (t.domain === 'air' && isAirborne(t)) continue;
    const d = Math.hypot(t.x - x, t.y - y);
    if (d > radius) continue;
    const f = dmg * (1 - 0.5 * (d / radius));
    const before = t.units.length;
    for (const u of t.units) u.hp -= unitMaxHp(u.type, u.level) * f;
    t.units = t.units.filter((u) => u.hp > 0.01);
    const killed = before - t.units.length;
    if (killed && t.owner >= 0) s.nations[t.owner].stats.unitsLost += killed;
    if (killed && a.owner >= 0 && t.owner !== a.owner) s.nations[a.owner].stats.unitsKilled += killed;
    t.lastCombat = s.tick;
  }
  for (const p of s.provinces) {
    if (!p) continue;
    const c = s.map.cells[p.id];
    const d = Math.hypot(c.x - x, c.y - y);
    if (d > radius + 20) continue;
    const f = d <= radius * 0.5 ? 1 : 0.5;
    damageInfrastructure(s, p, infra * f);
    p.morale = Math.max(0, p.morale - morale * f);
  }
  const cell = s.map.cells.reduce((best, c) => (Math.hypot(c.x - x, c.y - y) < Math.hypot(best.x - x, best.y - y) ? c : best), s.map.cells[a.cell]);
  addFx(s, { kind: nuclear ? 'nuke' : 'bomb', x, y, src: a.id });
  addEvent(s, nuclear ? 'nuke' : 'attacked', nuclear ? `${nationName(s, a.owner)} detonated a nuclear weapon over ${cell.name}!` : `A ${nationName(s, a.owner)} missile struck ${cell.name}.`, nuclear ? [] : [a.owner, s.provinces[cell.id]?.owner ?? -1].filter((o) => o >= 0), cell.id, [a.id]);
  a.units = [];
}

/** One-way operational radius from base (return fuel reserved). */
export function airRange(s: GameState, a: Army): number {
  let r = Infinity;
  for (const u of a.units) r = Math.min(r, UNITS[u.type].airRange || Infinity);
  if (r === Infinity) return 0;
  if (a.carrier === undefined) {
    const lvl = bEff(s.provinces[a.base], 'airfield');
    r *= 1 + 0.06 * Math.max(0, lvl - 1);
  }
  return r;
}

export function ferryRange(a: Army): number {
  let r = Infinity;
  for (const u of a.units) r = Math.min(r, UNITS[u.type].ferryRange || Infinity);
  return r === Infinity ? 0 : r;
}

function airSpeed(a: Army): number {
  let sp = Infinity;
  for (const u of a.units) sp = Math.min(sp, UNITS[u.type].speed);
  return (sp === Infinity ? 130 : sp) / GAME_HOUR;
}

/** Begin a sortie: grounded aircraft take off first; airborne ones are re-tasked. */
export function launch(a: Army, order: Army['order']): void {
  a.order = order;
  if (a.air === 'grounded' || a.air === 'refueling' || a.air === undefined) {
    a.air = 'takingOff';
    a.airTimer = TAKEOFF_TICKS;
  } else if (a.air === 'returning' || a.air === 'mission') {
    a.air = 'outbound';
  }
}

/** Find the nearest valid base for an air army within ferry range of its position. */
export function findRecoveryBase(s: GameState, a: Army): { cell?: number; carrier?: number } | null {
  const range = ferryRange(a);
  let best: { cell?: number; carrier?: number } | null = null;
  let bd = Infinity;
  for (const p of s.provinces) {
    if (!p || !isAirBase(s, a.owner, p.id)) continue;
    if (aircraftAt(s, p.id, a) + a.units.length > airfieldCapacity(s, p.id)) continue;
    const c = s.map.cells[p.id];
    const d = dist(c.x, c.y, a.x, a.y);
    if (d <= range && d < bd) {
      bd = d;
      best = { cell: p.id };
    }
  }
  if (carrierCompatible(a)) {
    for (const f of s.armies) {
      if (f.owner !== a.owner || f.domain !== 'sea' || carrierCapacity(f) <= 0) continue;
      if (carrierLoad(s, f.id, a) + a.units.length > carrierCapacity(f)) continue;
      const d = dist(f.x, f.y, a.x, a.y);
      if (d <= range && d < bd) {
        bd = d;
        best = { carrier: f.id };
      }
    }
  }
  return best;
}

/** Base lost (captured, destroyed, carrier sunk). Grounded aircraft are lost; airborne ones divert. */
export function handleBaseLoss(s: GameState, a: Army): void {
  if (a.air === 'grounded' || a.air === 'refueling' || a.air === 'takingOff') {
    if (a.owner >= 0) s.nations[a.owner].stats.unitsLost += a.units.length;
    addEvent(s, 'destroyed', `${a.units.length} aircraft were lost when their base fell.`, [a.owner].filter((x) => x >= 0), a.base >= 0 ? a.base : a.cell, [a.id]);
    a.units = [];
    return;
  }
  divert(s, a);
}

function divert(s: GameState, a: Army): void {
  const b = findRecoveryBase(s, a);
  if (b) {
    a.carrier = b.carrier;
    if (b.cell !== undefined) a.base = b.cell;
    a.order = { kind: 'idle' };
    a.air = 'returning';
  } else {
    a.air = 'emergency';
    a.order = { kind: 'idle' };
    addEvent(s, 'info', `${nationName(s, a.owner)} aircraft have no base to return to and are in emergency recovery.`, [a.owner], a.cell, [a.id]);
  }
}

// ---------------------------------------------------------------------------
// Movement & state machine

function flyTo(a: Army, tx: number, ty: number, sp: number): boolean {
  const dx = tx - a.x;
  const dy = ty - a.y;
  const d = Math.hypot(dx, dy);
  if (d <= sp) {
    a.x = tx;
    a.y = ty;
    return true;
  }
  a.x += (dx / d) * sp;
  a.y += (dy / d) * sp;
  return false;
}

function orbit(a: Army, cx: number, cy: number, r: number, sp: number): void {
  const d = Math.hypot(a.x - cx, a.y - cy);
  if (d > r + sp) {
    flyTo(a, cx + ((a.x - cx) / d) * r, cy + ((a.y - cy) / d) * r, sp);
    return;
  }
  const ang = Math.atan2(a.y - cy, a.x - cx) + sp / Math.max(r, 5);
  a.x = cx + Math.cos(ang) * r;
  a.y = cy + Math.sin(ang) * r;
}

function targetPoint(s: GameState, a: Army): { x: number; y: number } | null {
  const o = a.order;
  switch (o.kind) {
    case 'patrol':
      return { x: o.x, y: o.y };
    case 'airStrike': {
      if (o.targetArmy !== undefined) {
        const t = findArmy(s, o.targetArmy);
        return t ? { x: t.x, y: t.y } : null;
      }
      const c = s.map.cells[o.targetCell!];
      return c ? { x: c.x, y: c.y } : null;
    }
    case 'rebase': {
      if (o.carrier !== undefined) {
        const f = findArmy(s, o.carrier);
        return f ? { x: f.x, y: f.y } : null;
      }
      const c = s.map.cells[o.cell];
      return { x: c.x, y: c.y };
    }
    case 'airdrop': {
      const c = s.map.cells[o.cell];
      return { x: c.x, y: c.y };
    }
    default:
      return null;
  }
}

/** Advance one air army by a tick. Records its movement segment for AA checks. */
export function stepAirArmy(s: GameState, a: Army, moves: AirMove[]): void {
  if (a.domain === 'land') return stepParatroopers(s, a, moves);
  const x0 = a.x;
  const y0 = a.y;
  const sp = airSpeed(a);
  const home = basePos(s, a);
  switch (a.air) {
    case 'grounded':
    case 'refueling':
    case 'takingOff': {
      if (!home || !baseValid(s, a)) {
        handleBaseLoss(s, a);
        return;
      }
      a.x = home.x;
      a.y = home.y;
      if (a.air === 'grounded') {
        if (a.order.kind === 'idle' || a.order.kind === 'intercept') return;
        a.air = 'takingOff';
        a.airTimer = TAKEOFF_TICKS;
        return;
      }
      if ((a.airTimer ?? 0) > 0) {
        a.airTimer = (a.airTimer ?? 0) - 1;
        return;
      }
      if (a.air === 'refueling') {
        a.air = 'grounded';
        if (a.order.kind === 'airStrike' && a.order.intercept) a.order = { kind: 'intercept' };
        else if (a.order.kind !== 'intercept' && a.order.kind !== 'patrol') a.order = { kind: 'idle' };
        if (a.order.kind === 'patrol') {
          a.air = 'takingOff';
          a.airTimer = TAKEOFF_TICKS;
        }
        return;
      }
      a.air = 'outbound';
      return;
    }
    case 'outbound':
    case 'mission': {
      const tp = targetPoint(s, a);
      if (!tp) {
        a.air = 'returning';
        break;
      }
      // Target (or patrol zone) drifted out of range of the base: abort.
      if (home && a.order.kind !== 'rebase' && dist(home.x, home.y, tp.x, tp.y) > airRange(s, a) * 1.15) {
        a.air = 'returning';
        break;
      }
      if (a.order.kind === 'patrol') {
        if (a.air === 'outbound') {
          if (Math.hypot(a.x - tp.x, a.y - tp.y) <= a.order.r * 0.6 + sp) a.air = 'mission';
          else flyTo(a, tp.x, tp.y, sp);
        } else orbit(a, tp.x, tp.y, a.order.r * 0.6, sp);
        break;
      }
      if (a.order.kind === 'airStrike' && a.order.targetArmy !== undefined && s.tick % 10 === 0) {
        const t = findArmy(s, a.order.targetArmy);
        if (!t || !isAtWar(s, a.owner, t.owner) || !canSeeArmy(s, a.owner, t)) {
          a.air = 'returning';
          break;
        }
      }
      if (!flyTo(a, tp.x, tp.y, sp)) break;
      // Arrived.
      if (a.order.kind === 'airStrike') {
        if (hasWarhead(a)) {
          detonate(s, a, a.x, a.y);
          return;
        }
        airStrike(s, a);
        a.air = 'returning';
      } else if (a.order.kind === 'rebase') {
        const o = a.order;
        const ok = o.carrier !== undefined
          ? !!findArmy(s, o.carrier) && carrierLoad(s, o.carrier, a) + a.units.length <= carrierCapacity(findArmy(s, o.carrier)!)
          : isAirBase(s, a.owner, o.cell) && aircraftAt(s, o.cell, a) + a.units.length <= airfieldCapacity(s, o.cell);
        if (ok) {
          a.carrier = o.carrier;
          if (o.carrier === undefined) a.base = o.cell;
          a.cell = o.carrier === undefined ? o.cell : findArmy(s, o.carrier)!.cell;
          a.order = { kind: 'idle' };
          a.air = 'refueling';
          a.airTimer = REFUEL_TICKS;
        } else divert(s, a);
      } else if (a.order.kind === 'airdrop') {
        a.air = 'returning';
      } else a.air = 'returning';
      break;
    }
    case 'returning': {
      if (isMissileArmy(a) || hasWarhead(a) && !home) {
        detonate(s, a, a.x, a.y); // one-use weapons never come back
        return;
      }
      if (!home || !baseValid(s, a)) {
        divert(s, a);
        break;
      }
      if (flyTo(a, home.x, home.y, sp)) {
        a.air = 'refueling';
        a.airTimer = REFUEL_TICKS;
        a.cell = a.carrier !== undefined ? findArmy(s, a.carrier)!.cell : a.base;
      }
      break;
    }
    case 'emergency': {
      if (s.tick % 10 === 0) {
        const b = findRecoveryBase(s, a);
        if (b) {
          a.carrier = b.carrier;
          if (b.cell !== undefined) a.base = b.cell;
          a.air = 'returning';
          break;
        }
      }
      orbit(a, a.x, a.y, 10, sp);
      if (s.tick % GAME_HOUR === 0) {
        for (const u of a.units) u.hp -= unitMaxHp(u.type, u.level) * EMERGENCY_HP_LOSS;
        const before = a.units.length;
        a.units = a.units.filter((u) => u.hp > 0);
        if (before > a.units.length && a.owner >= 0) s.nations[a.owner].stats.unitsLost += before - a.units.length;
      }
      break;
    }
    default:
      a.air = 'grounded';
  }
  if (a.x !== x0 || a.y !== y0) moves.push({ a, x0, y0 });
}

/** Paratroopers in flight with their transport aircraft. */
function stepParatroopers(s: GameState, a: Army, moves: AirMove[]): void {
  const o = a.order;
  if (o.kind !== 'airdrop') return;
  if (a.delay > 0) {
    a.delay--;
    return;
  }
  const x0 = a.x;
  const y0 = a.y;
  const c = s.map.cells[o.cell];
  const arrived = flyTo(a, c.x, c.y, 130 / GAME_HOUR);
  moves.push({ a, x0, y0 });
  if (!arrived) return;
  // Capacity of surviving transports limits how many paratroopers land.
  let cap = 0;
  for (const id of o.transports) {
    const t = findArmy(s, id);
    if (t) for (const u of t.units) cap += UNITS[u.type].transportCapacity ?? 0;
  }
  if (o.transports.length && a.units.length > cap) {
    const lost = a.units.length - cap;
    a.units = a.units.slice(0, cap);
    if (a.owner >= 0) s.nations[a.owner].stats.unitsLost += lost;
    addEvent(s, 'destroyed', `${lost} paratrooper unit(s) were lost with their transports.`, [a.owner], o.cell, [a.id]);
  }
  a.cell = o.cell;
  a.order = { kind: 'idle' };
  a.path = [];
  a.delay = Math.round(GAME_HOUR / 2);
  a.busy = 'land';
  a.landedAt = s.tick;
}

// ---------------------------------------------------------------------------
// Strikes and patrols

const INFRA_PRIORITY: BuildingType[] = [
  'industry', 'aircraftFactory', 'tankFactory', 'ordnanceFactory', 'shipyard', 'airfield', 'aaEmplacement', 'coastalBattery',
  'barracks', 'navalBase', 'bunker', 'fortifications', 'transport', 'radar', 'recruitment', 'propaganda',
];

/** Apply infrastructure damage to a province's buildings in priority order. */
export function damageInfrastructure(s: GameState, p: Province, amount: number, prefer?: BuildingType[]): number {
  let left = amount;
  const order = [...(prefer ?? []), ...INFRA_PRIORITY];
  for (const b of order) {
    if (left <= 0) break;
    if (!bActive(p, b)) continue;
    left -= damageBuilding(p, b, left);
  }
  if (p.construction && left > 0) p.construction.remaining += Math.round(left * 2);
  return amount - left;
}

/** Strike resolution: attacker damage and the target's anti-air return fire are simultaneous. */
function strikeArmy(s: GameState, a: Army, t: Army): void {
  const allowed = (c: string) => c !== 'sub' || subDetected(s, new Set(viewers(s, a.owner)), t);
  const intents: DamageIntent[] = [];
  const atk = computeIntent(s, a, t, 'attack', { kind: 'air', allowed, terrain: t.domain === 'land' ? s.map.cells[t.cell].terrain : undefined });
  if (atk) intents.push(atk);
  const ret = computeIntent(s, t, a, 'defense', { kind: 'air' });
  if (ret) intents.push(ret);
  applyIntents(s, intents);
  t.lastCombat = a.lastCombat = s.tick;
  addFx(s, { kind: 'airAttack', x: t.x, y: t.y, fx: a.x, fy: a.y, src: a.id, tgt: t.id });
}

export function airStrike(s: GameState, a: Army): void {
  const o = a.order;
  if (o.kind !== 'airStrike') return;
  if (o.targetArmy !== undefined) {
    const t = findArmy(s, o.targetArmy);
    if (t && isAtWar(s, a.owner, t.owner)) strikeArmy(s, a, t);
    return;
  }
  if (o.targetCell === undefined) return;
  const c = s.map.cells[o.targetCell];
  const p = s.provinces[o.targetCell];
  const own = new Set(viewers(s, a.owner));
  const targets = s.armies.filter(
    (t) => t.domain !== 'air' && t.carriedBy === undefined && isAtWar(s, a.owner, t.owner) && dist(t.x, t.y, c.x, c.y) < 25 && (!isStealthy(t) || subDetected(s, own, t)),
  );
  const infra = a.units.reduce((sum, u) => sum + (UNITS[u.type].infraDamage ?? 0) * levelMult(u.level) * clamp(u.hp / unitMaxHp(u.type, u.level), 0, 1), 0);
  if (targets.length && (!infra || !p || !isAtWar(s, a.owner, p.owner))) {
    targets.sort((x, y) => y.units.length - x.units.length || x.id - y.id);
    strikeArmy(s, a, targets[0]);
  }
  if (p && infra > 0 && p.owner !== a.owner && isAtWar(s, a.owner, p.owner)) {
    const done = damageInfrastructure(s, p, infra);
    p.morale = Math.max(0, p.morale - 2 * a.units.length);
    addFx(s, { kind: 'bomb', x: c.x, y: c.y, src: a.id });
    addEvent(s, 'attacked', `Strategic bombers struck ${c.name} (${Math.round(done)} damage to buildings).`, [a.owner, p.owner].filter((x) => x >= 0), c.id, [a.id]);
  }
}

/** Patrolling aircraft engage detected hostiles inside their zone once per combat interval. */
function patrolCombat(s: GameState, a: Army, grid: { near(x: number, y: number, r: number): Army[] }): void {
  if (a.order.kind !== 'patrol' || a.air !== 'mission' || a.nextRound > s.tick) return;
  const o = a.order;
  const hasAttack = a.units.some((u) => Object.values(UNITS[u.type].attack).some((v) => v > 0));
  if (!hasAttack) return;
  const near = grid.near(o.x, o.y, o.r);
  let airTarget: Army | null = null;
  let groundTarget: Army | null = null;
  const own = new Set(viewers(s, a.owner));
  for (const t of near) {
    if (!t.units.length || !isAtWar(s, a.owner, t.owner) || t.carriedBy !== undefined) continue;
    if (t.domain === 'air' || isAirborne(t)) {
      if (!isAirborne(t) || !interceptable(t)) continue; // grounded aircraft and rockets are not air targets
      if (!airTarget || t.units.length > airTarget.units.length) airTarget = t;
    } else {
      if (isStealthy(t) && !subDetected(s, own, t)) continue;
      if (!canSeeArmy(s, a.owner, t)) continue;
      if (!groundTarget || t.units.length > groundTarget.units.length) groundTarget = t;
    }
  }
  const airPower = a.units.reduce((x, u) => x + UNITS[u.type].attack.air, 0);
  const target = airTarget && (airPower > 0 || !groundTarget) ? airTarget : groundTarget;
  if (!target) return;
  a.nextRound = s.tick + COMBAT_INTERVAL;
  strikeArmy(s, a, target);
}

/** Grounded interceptors scramble against detected hostile aircraft near their base. */
function interceptCheck(s: GameState, a: Army, grid: { near(x: number, y: number, r: number): Army[] }): void {
  if (a.order.kind !== 'intercept' || a.air !== 'grounded' || s.tick % 5 !== 0 || !baseValid(s, a)) return;
  const home = basePos(s, a)!;
  const r = airRange(s, a) * INTERCEPT_RADIUS_FRAC;
  let best: Army | null = null;
  let bd = Infinity;
  for (const t of grid.near(home.x, home.y, r)) {
    if (!isAirborne(t) || !interceptable(t) || !isAtWar(s, a.owner, t.owner) || !canSeeArmy(s, a.owner, t)) continue;
    const d = dist(home.x, home.y, t.x, t.y);
    if (d < bd) ((bd = d), (best = t));
  }
  if (best) launch(a, { kind: 'airStrike', targetArmy: best.id, intercept: true });
}

export function airCombat(s: GameState, grid: { near(x: number, y: number, r: number): Army[] }): void {
  for (const a of s.armies) {
    if (a.domain !== 'air' || !a.units.length) continue;
    patrolCombat(s, a, grid);
    interceptCheck(s, a, grid);
  }
}

// ---------------------------------------------------------------------------
// Proximity anti-air (spec 08): sources track hostile aircraft crossing their
// radius using the swept movement segment, one shot per cooldown.

interface AASource {
  owner: number;
  x: number;
  y: number;
  r: number;
  army?: Army;
  prov?: Province;
  attack: number;
}

function aaSources(s: GameState): AASource[] {
  const out: AASource[] = [];
  for (const a of s.armies) {
    if (a.domain === 'air' || a.carriedBy !== undefined || a.aaReady > s.tick || isAirborne(a)) continue;
    let r = 0;
    let atk = 0;
    for (const u of a.units) {
      const d = UNITS[u.type];
      if (!d.aaRange) continue;
      r = Math.max(r, d.aaRange);
      atk += d.attack.air * levelMult(u.level) * clamp(u.hp / unitMaxHp(u.type, u.level), 0, 1);
    }
    if (r > 0 && atk > 0) out.push({ owner: a.owner, x: a.x, y: a.y, r, army: a, attack: atk });
  }
  for (const p of s.provinces) {
    if (!p || p.owner < 0 || !p.buildings.aaEmplacement || (p.defReady ?? 0) > s.tick) continue;
    const eff = bEff(p, 'aaEmplacement');
    if (eff <= 0) continue;
    const c = s.map.cells[p.id];
    const def = BUILDINGS.aaEmplacement.defence!;
    out.push({ owner: p.owner, x: c.x, y: c.y, r: def.range + 5 * (bLevel(p, 'aaEmplacement') - 1), prov: p, attack: def.attack * eff });
  }
  return out;
}

export function stepAA(s: GameState, moves: AirMove[]): void {
  if (!moves.length) return;
  const sources = aaSources(s);
  if (!sources.length) return;
  const intents: DamageIntent[] = [];
  for (const src of sources) {
    // One eligible shot per cooldown: the first hostile aircraft whose path crossed the radius.
    let hit: AirMove | null = null;
    for (const m of moves) {
      if (!m.a.units.length || !isAtWar(s, src.owner, m.a.owner) || !interceptable(m.a)) continue;
      if (segDist(src.x, src.y, m.x0, m.y0, m.a.x, m.a.y) > src.r) continue;
      if (!hit || m.a.id < hit.a.id) hit = m;
    }
    if (!hit) continue;
    const row = zeroTable();
    row.air = src.attack;
    const tgt = hit.a;
    if (src.army) {
      intents.push({ src: src.army, srcOwner: src.owner, tgt, buckets: new Map([[0, row]]), kind: 'aa' });
      src.army.aaReady = s.tick + AA_COOLDOWN;
    } else if (src.prov) {
      intents.push({ src: null, srcOwner: src.owner, tgt, buckets: new Map([[0, row]]), kind: 'aa' });
      src.prov.defReady = s.tick + AA_COOLDOWN;
    }
    addFx(s, { kind: 'flak', x: tgt.x, y: tgt.y, fx: src.x, fy: src.y, src: src.army?.id, tgt: tgt.id });
    if (s.tick - tgt.lastCombat > GAME_HOUR) {
      addEvent(s, 'aa', `Anti-aircraft fire engaged ${nationName(s, tgt.owner)} aircraft near ${s.map.cells[tgt.cell]?.name ?? 'the front'}.`, [src.owner, tgt.owner].filter((x) => x >= 0), undefined, [tgt.id]);
    }
    tgt.lastCombat = s.tick;
  }
  applyIntents(s, intents);
}
