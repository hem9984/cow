import {
  COMBAT_INTERVAL,
  EMBARK_DELAY,
  ENGAGE_DIST,
  GAME_HOUR,
  HEAL_RATE,
  PATROL_RADIUS,
  STACK_SOFT_CAP,
} from './constants';
import { terrainDefenseFor } from './data/terrain';
import { doctrineOf } from './data/doctrines';
import { UNITS, levelMult, unitMaxHp } from './data/units';
import { findPath, moveSpeed, armyBaseSpeed } from './path';
import { stateRandom } from './rng';
import type { Army, DmgClass, GameState, Unit } from './types';
import { DMG_CLASSES } from './types';
import { armyVisible, canSeeArmy, computeVision, viewers } from './vision';
import { addEvent, canEnterLand, clamp, dist, findArmy, isAllied, isAtWar, nationName } from './util';

// ---------------------------------------------------------------------------
// Helpers

export function isAirborneLand(a: Army): boolean {
  return a.domain === 'land' && a.order.kind === 'airdrop';
}

/** Combat layer: armies only melee others on the same layer. */
function layer(a: Army): 'ground' | 'water' | 'none' {
  if (a.domain === 'air' || isAirborneLand(a)) return 'none';
  if (a.domain === 'sea' || a.embarked) return 'water';
  return 'ground';
}

/** Aircraft can operate from any city or any province with an airfield. */
export function isAirBase(s: GameState, cell: number): boolean {
  const p = s.provinces[cell];
  return !!p && (s.map.cells[cell].isCity || (p.buildings.airfield ?? 0) > 0);
}

export function armyRange(a: Army): number {
  let r = 0;
  for (const u of a.units) r = Math.max(r, UNITS[u.type].range);
  return r;
}

export function airRange(s: GameState, a: Army): number {
  let r = Infinity;
  for (const u of a.units) r = Math.min(r, UNITS[u.type].airRange || Infinity);
  if (r === Infinity) r = 0;
  const base = s.provinces[a.base];
  const lvl = base?.buildings.airfield ?? 0;
  return r * (1 + 0.08 * Math.max(0, lvl - 1));
}

function nearestCellCenter(s: GameState, a: Army): boolean {
  const c = s.map.cells[a.cell];
  return Math.abs(c.x - a.x) < 0.5 && Math.abs(c.y - a.y) < 0.5;
}

/** Spatial hash for proximity queries, rebuilt each tick. */
class Grid {
  private size = 64;
  private buckets = new Map<number, Army[]>();
  constructor(armies: Army[]) {
    for (const a of armies) {
      const k = this.key(a.x, a.y);
      let b = this.buckets.get(k);
      if (!b) this.buckets.set(k, (b = []));
      b.push(a);
    }
  }
  private key(x: number, y: number): number {
    return Math.floor(x / this.size) * 100000 + Math.floor(y / this.size);
  }
  near(x: number, y: number, r: number, out: Army[] = []): Army[] {
    out.length = 0;
    const x0 = Math.floor((x - r) / this.size);
    const x1 = Math.floor((x + r) / this.size);
    const y0 = Math.floor((y - r) / this.size);
    const y1 = Math.floor((y + r) / this.size);
    for (let gx = x0; gx <= x1; gx++) {
      for (let gy = y0; gy <= y1; gy++) {
        const b = this.buckets.get(gx * 100000 + gy);
        if (!b) continue;
        for (const a of b) if (Math.hypot(a.x - x, a.y - y) <= r) out.push(a);
      }
    }
    return out;
  }
}

// ---------------------------------------------------------------------------
// Damage model

function shares(t: Army): Record<DmgClass, number> {
  const out: Record<DmgClass, number> = { soft: 0, armored: 0, air: 0, ship: 0, sub: 0 };
  if (!t.units.length) return out;
  if (t.embarked) {
    out.ship = 1;
    return out;
  }
  for (const u of t.units) out[UNITS[u.type].dmg] += 1 / t.units.length;
  return out;
}

/** Damage `src` deals to `tgt` in one round. */
export function rawDamage(s: GameState, src: Army, tgt: Army, mode: 'atk' | 'def', filter?: (u: Unit) => boolean): number {
  const sh = shares(tgt);
  const terrain = s.map.cells[src.cell].terrain;
  const doc = src.owner >= 0 ? doctrineOf(s.nations[src.owner]) : null;
  let total = 0;
  let n = 0;
  for (const u of src.units) {
    if (filter && !filter(u)) continue;
    const d = UNITS[u.type];
    let v = 0;
    if (src.embarked) {
      v = 0.4;
    } else {
      const table = mode === 'atk' ? d.atk : d.def;
      for (const cls of DMG_CLASSES) v += table[cls] * sh[cls];
    }
    const max = d.hp * levelMult(u.level);
    v *= levelMult(u.level) * (0.6 + 0.4 * clamp(u.hp / max, 0, 1));
    if (d.domain === 'land' && !src.embarked) v *= d.terrain?.[terrain] ?? 1;
    if (doc) v *= (mode === 'atk' ? doc.attack?.[d.category] : doc.defense?.[d.category]) ?? 1;
    total += v;
    n++;
  }
  if (n > STACK_SOFT_CAP) total *= (STACK_SOFT_CAP + (n - STACK_SOFT_CAP) * 0.5) / n;
  const diffMult = src.owner >= 0 ? difficultyCombatMult(s, src.owner) : 0.9;
  return total * diffMult * (0.85 + 0.3 * stateRandom(s));
}

function difficultyCombatMult(s: GameState, owner: number): number {
  const n = s.nations[owner];
  if (!n || !n.ai || n.player) return 1;
  return n.difficulty === 'easy' ? 0.85 : n.difficulty === 'hard' ? 1.1 : 1;
}

/** Apply damage to an army, focusing the weakest units first. Returns kills. */
export function applyDamage(s: GameState, tgt: Army, dmg: number): number {
  if (dmg <= 0 || !tgt.units.length) return 0;
  const sh = shares(tgt);
  let fort = 0;
  let terrainCell = s.map.cells[tgt.cell];
  const stationary = tgt.domain === 'land' && !tgt.embarked && nearestCellCenter(s, tgt);
  if (stationary) {
    const p = s.provinces[tgt.cell];
    if (p && (p.owner === tgt.owner || isAllied(s, p.owner, tgt.owner))) fort = 0.1 * (p.buildings.fortifications ?? 0);
  }
  let kills = 0;
  for (const cls of DMG_CLASSES) {
    if (sh[cls] <= 0) continue;
    let amount = dmg * sh[cls];
    const group = tgt.units.filter((u) => (tgt.embarked ? true : UNITS[u.type].dmg === cls) && u.hp > 0).sort((a, b) => a.hp - b.hp);
    for (const u of group) {
      if (amount <= 0) break;
      const d = UNITS[u.type];
      let red = fort;
      if (tgt.domain === 'land' && !tgt.embarked) red += terrainDefenseFor(d.category, terrainCell.terrain);
      const mult = Math.max(0.25, 1 - red);
      const eff = amount * mult;
      if (eff >= u.hp) {
        amount -= u.hp / mult;
        u.hp = 0;
        kills++;
      } else {
        u.hp -= eff;
        amount = 0;
      }
    }
  }
  tgt.units = tgt.units.filter((u) => u.hp > 0.01);
  return kills;
}

function recordKills(s: GameState, killer: number, victim: number, kills: number): void {
  if (kills <= 0) return;
  if (killer >= 0 && s.nations[killer]) s.nations[killer].stats.unitsKilled += kills;
  if (victim >= 0 && s.nations[victim]) s.nations[victim].stats.unitsLost += kills;
}

// ---------------------------------------------------------------------------
// Movement

function stepArmyMovement(s: GameState, a: Army, engagedWith: Map<number, Army[]>): void {
  if (a.delay > 0) {
    a.delay--;
    return;
  }
  if (a.domain === 'air' || isAirborneLand(a)) return; // handled by air step
  if (!a.path.length) return;
  const next = a.path[0];
  const cells = s.map.cells;
  const nc = cells[next];

  if (a.domain === 'land') {
    const here = cells[a.cell];
    if (nc.land && !canEnterLand(s, a.owner, next)) {
      a.path = [];
      if (a.order.kind === 'move') a.order = { kind: 'idle' };
      return;
    }
    // Embark when leaving the coast.
    if (!nc.land && !a.embarked && here.land) {
      a.embarked = true;
      a.delay = EMBARK_DELAY;
      return;
    }
  }

  const sp = moveSpeed(s, a, next);
  const dx = nc.x - a.x;
  const dy = nc.y - a.y;
  const d = Math.hypot(dx, dy);

  if (a.inCombat) {
    // Only allow retreat: moving away from every engaged enemy.
    const foes = engagedWith.get(a.id) ?? [];
    const nx = a.x + (dx / (d || 1)) * Math.min(sp, d);
    const ny = a.y + (dy / (d || 1)) * Math.min(sp, d);
    for (const f of foes) if (dist(nx, ny, f.x, f.y) <= dist(a.x, a.y, f.x, f.y)) return;
  }

  if (d <= sp) {
    a.x = nc.x;
    a.y = nc.y;
    a.cell = next;
    a.path.shift();
    onArrive(s, a);
  } else {
    a.x += (dx / d) * sp;
    a.y += (dy / d) * sp;
  }
}

function onArrive(s: GameState, a: Army): void {
  const c = s.map.cells[a.cell];
  if (a.domain === 'land' && c.land && a.embarked) {
    a.embarked = false;
    a.delay = Math.round(GAME_HOUR / 2);
  }
  if (a.domain === 'land' && c.land && !a.embarked) tryCapture(s, a);
  if (!a.path.length && a.order.kind === 'move') a.order = { kind: 'idle' };
}

/** A land army standing on a hostile province centre takes it if undefended. */
export function tryCapture(s: GameState, a: Army, grid?: Grid): boolean {
  const p = s.provinces[a.cell];
  if (!p || p.owner === a.owner) return false;
  if (!isAtWar(s, a.owner, p.owner)) return false;
  if (!nearestCellCenter(s, a)) return false;
  if (a.embarked || !a.units.length) return false;
  const c = s.map.cells[a.cell];
  const near = grid ? grid.near(c.x, c.y, ENGAGE_DIST) : s.armies.filter((o) => dist(o.x, o.y, c.x, c.y) <= ENGAGE_DIST);
  for (const o of near) {
    if (o === a || o.domain !== 'land' || o.embarked || isAirborneLand(o)) continue;
    if (isAtWar(s, a.owner, o.owner)) return false;
  }
  captureProvince(s, a.cell, a.owner);
  return true;
}

export function captureProvince(s: GameState, cell: number, newOwner: number): void {
  const p = s.provinces[cell]!;
  const prev = p.owner;
  const c = s.map.cells[cell];
  p.owner = newOwner;
  p.construction = null;
  p.queue = [];
  p.capturedAt = s.tick;
  if (p.buildings.fortifications) p.buildings.fortifications = Math.max(0, p.buildings.fortifications - 1);
  if (p.buildings.nuclearFacility) delete p.buildings.nuclearFacility;
  p.morale = p.core === newOwner ? 60 : 30;
  if (newOwner >= 0) s.nations[newOwner].stats.provincesCaptured++;
  if (prev >= 0) {
    s.nations[prev].stats.provincesLost++;
    for (const q of s.provinces) if (q && q.owner === prev) q.morale = Math.max(5, q.morale - (c.isCity ? 3 : 0.5));
  }
  const to = [newOwner, prev].filter((x) => x >= 0);
  addEvent(
    s,
    'capture',
    `${nationName(s, newOwner)} captured ${c.name}${prev >= 0 ? ' from ' + nationName(s, prev) : ''}.`,
    c.isCity ? [] : to,
    cell,
  );
  // Air units based here must leave.
  for (const a of s.armies) if (a.domain === 'air' && a.base === cell && a.owner !== newOwner && !isAllied(s, a.owner, newOwner)) rebaseAir(s, a);
  if (prev >= 0 && s.nations[prev].capital === cell) relocateCapital(s, prev);
  if (prev >= 0 && !s.provinces.some((q) => q && q.owner === prev)) eliminateNation(s, prev, newOwner);
}

export function relocateCapital(s: GameState, n: number): void {
  const nat = s.nations[n];
  let best = -1;
  let bestScore = -1;
  for (const q of s.provinces) {
    if (!q || q.owner !== n) continue;
    const c = s.map.cells[q.id];
    const score = c.vp * 10 + (q.core === n ? 5 : 0) + q.morale / 20;
    if (score > bestScore) {
      bestScore = score;
      best = q.id;
    }
  }
  if (best < 0) return;
  nat.capital = best;
  for (const q of s.provinces) if (q && q.owner === n) q.morale = Math.max(5, q.morale - 15);
  addEvent(s, 'capital', `${nat.name} has lost its capital and moved its government to ${s.map.cells[best].name}.`, [], best);
}

export function eliminateNation(s: GameState, n: number, by: number): void {
  const nat = s.nations[n];
  if (!nat.alive) return;
  nat.alive = false;
  nat.eliminatedAt = s.tick;
  s.armies = s.armies.filter((a) => a.owner !== n);
  for (let i = 0; i < s.nations.length; i++) {
    s.relations[n][i] = 'peace';
    s.relations[i][n] = 'peace';
    s.rightOfWay[n][i] = s.rightOfWay[i][n] = false;
    s.sharedVision[n][i] = s.sharedVision[i][n] = false;
  }
  if (nat.coalition) {
    const co = s.coalitions.find((c) => c.id === nat.coalition);
    if (co) co.members = co.members.filter((m) => m !== n);
    nat.coalition = 0;
    s.coalitions = s.coalitions.filter((c) => c.members.length > 0);
  }
  s.proposals = s.proposals.filter((p) => p.from !== n && p.to !== n);
  addEvent(s, 'eliminated', `${nat.name} has been eliminated${by >= 0 ? ' by ' + nationName(s, by) : ''}.`);
}

export function rebaseAir(s: GameState, a: Army): void {
  let best = -1;
  let bestD = Infinity;
  for (const p of s.provinces) {
    if (!p || !(p.owner === a.owner || isAllied(s, p.owner, a.owner))) continue;
    const c = s.map.cells[p.id];
    const d = dist(c.x, c.y, a.x, a.y) - (isAirBase(s, p.id) ? 10000 : 0);
    if (d < bestD) {
      bestD = d;
      best = p.id;
    }
  }
  if (best < 0) {
    a.units = [];
    return;
  }
  a.base = best;
  a.order = { kind: 'returnBase' };
}

// ---------------------------------------------------------------------------
// Air operations

function stepAir(s: GameState, a: Army): void {
  if (a.delay > 0) {
    a.delay--;
    return;
  }
  const o = a.order;
  let tx: number;
  let ty: number;
  if (o.kind === 'idle' || o.kind === 'move' || o.kind === 'attackArmy') {
    if (a.domain === 'air') {
      const b = s.map.cells[a.base];
      tx = b.x;
      ty = b.y;
      if (a.x === tx && a.y === ty) return;
    } else return;
  } else if (o.kind === 'patrol') {
    tx = o.x;
    ty = o.y;
  } else if (o.kind === 'airStrike') {
    if (o.targetArmy !== undefined) {
      const t = findArmy(s, o.targetArmy);
      const b = s.map.cells[a.base];
      // Abort if the target is gone, no longer an enemy, has fled beyond range or out of sight.
      if (
        !t ||
        !isAtWar(s, a.owner, t.owner) ||
        dist(b.x, b.y, t.x, t.y) > airRange(s, a) * 1.15 ||
        (s.tick % 10 === 0 && !canSeeArmy(s, a.owner, t))
      ) {
        a.order = { kind: 'returnBase' };
        return;
      }
      tx = t.x;
      ty = t.y;
    } else {
      const c = s.map.cells[o.targetCell!];
      tx = c.x;
      ty = c.y;
    }
  } else if (o.kind === 'relocate') {
    const c = s.map.cells[o.cell];
    tx = c.x;
    ty = c.y;
  } else if (o.kind === 'returnBase') {
    const c = s.map.cells[a.base];
    tx = c.x;
    ty = c.y;
  } else if (o.kind === 'airdrop' || o.kind === 'nuke') {
    const c = s.map.cells[o.cell];
    tx = c.x;
    ty = c.y;
  } else return;

  const sp = (a.domain === 'air' ? armyBaseSpeed(a) : 140) / GAME_HOUR;
  const dx = tx - a.x;
  const dy = ty - a.y;
  const d = Math.hypot(dx, dy);
  if (o.kind === 'patrol') {
    const orbit = PATROL_RADIUS * 0.5;
    if (d > orbit + sp) {
      a.x += (dx / d) * sp;
      a.y += (dy / d) * sp;
    } else {
      const ang = Math.atan2(a.y - ty, a.x - tx) + sp / orbit;
      a.x = tx + Math.cos(ang) * orbit;
      a.y = ty + Math.sin(ang) * orbit;
    }
    return;
  }
  if (d > sp) {
    a.x += (dx / d) * sp;
    a.y += (dy / d) * sp;
    return;
  }
  a.x = tx;
  a.y = ty;
  if (o.kind === 'relocate') {
    const p = s.provinces[o.cell];
    if (p && isAirBase(s, o.cell) && (p.owner === a.owner || isAllied(s, p.owner, a.owner))) {
      a.base = o.cell;
      a.cell = o.cell;
      a.order = { kind: 'idle' };
    } else rebaseAir(s, a);
  } else if (o.kind === 'returnBase' || o.kind === 'idle') {
    a.cell = a.base;
    a.order = { kind: 'idle' };
  } else if (o.kind === 'airStrike') {
    airStrike(s, a);
    a.order = { kind: 'returnBase' };
  } else if (o.kind === 'airdrop') {
    if (!canEnterLand(s, a.owner, o.cell)) {
      // Drop zone no longer accessible (e.g. peace was signed): fly back to the airfield.
      abortAirdrop(s, a);
      return;
    }
    a.cell = o.cell;
    a.order = { kind: 'idle' };
    a.delay = Math.round(GAME_HOUR / 2);
    a.path = [];
    tryCapture(s, a);
  } else if (o.kind === 'nuke') {
    const p = s.provinces[o.cell];
    if (p && isAtWar(s, a.owner, p.owner)) detonate(s, a, o.cell);
    else a.order = { kind: 'returnBase' }; // target is no longer an enemy: abort
  }
}

export function abortAirdrop(s: GameState, a: Army): void {
  const home = s.map.cells[a.cell];
  a.x = home.x;
  a.y = home.y;
  a.order = { kind: 'idle' };
  a.path = [];
}

function airStrike(s: GameState, a: Army): void {
  const o = a.order;
  if (o.kind !== 'airStrike') return;
  if (o.targetArmy !== undefined) {
    const t = findArmy(s, o.targetArmy);
    if (!t || !isAtWar(s, a.owner, t.owner)) return;
    strikeArmy(s, a, t);
  } else if (o.targetCell !== undefined) {
    const p = s.provinces[o.targetCell];
    const c = s.map.cells[o.targetCell];
    // Hit enemy armies at the province first.
    const targets = s.armies.filter((t) => t.domain !== 'air' && isAtWar(s, a.owner, t.owner) && dist(t.x, t.y, c.x, c.y) < PATROL_RADIUS * 0.6);
    if (targets.length) strikeArmy(s, a, targets[0]);
    if (p && isAtWar(s, a.owner, p.owner)) {
      const strat = a.units.filter((u) => u.type === 'stratBomber');
      if (strat.length) {
        const power = strat.reduce((t, u) => t + levelMult(u.level), 0);
        p.morale = Math.max(0, p.morale - 3 * power);
        const blds = Object.keys(p.buildings).filter((k) => (p.buildings as Record<string, number>)[k] > 0) as (keyof typeof p.buildings)[];
        for (let i = 0; i < Math.ceil(power / 2); i++) {
          if (!blds.length) break;
          if (stateRandom(s) < 0.5) {
            const b = blds[Math.floor(stateRandom(s) * blds.length)];
            p.buildings[b] = Math.max(0, (p.buildings[b] ?? 0) - 1);
            if (!p.buildings[b]) delete p.buildings[b];
          }
        }
        if (p.construction && stateRandom(s) < 0.5) p.construction.remaining += GAME_HOUR * 2;
        addEvent(s, 'attacked', `Strategic bombers struck ${c.name}.`, [a.owner, p.owner].filter((x) => x >= 0), c.id);
      }
    }
  }
}

function strikeArmy(s: GameState, a: Army, t: Army): void {
  const dmg = rawDamage(s, a, t, 'atk');
  const ret = rawDamage(s, t, a, 'def');
  const k1 = applyDamage(s, t, dmg);
  const k2 = applyDamage(s, a, ret);
  recordKills(s, a.owner, t.owner, k1);
  recordKills(s, t.owner, a.owner, k2);
  t.lastCombat = a.lastCombat = s.tick;
}

function detonate(s: GameState, a: Army, cell: number): void {
  const c = s.map.cells[cell];
  for (const t of s.armies) {
    if (t === a || t.domain === 'air') continue;
    if (dist(t.x, t.y, c.x, c.y) > 45) continue;
    let k = 0;
    for (const u of t.units) {
      u.hp -= unitMaxHp(u.type, u.level) * 0.8;
      if (u.hp <= 0) k++;
    }
    t.units = t.units.filter((u) => u.hp > 0);
    recordKills(s, a.owner, t.owner, k);
  }
  const p = s.provinces[cell];
  if (p) {
    for (const b of Object.keys(p.buildings) as (keyof typeof p.buildings)[]) {
      p.buildings[b] = Math.max(0, (p.buildings[b] ?? 0) - 2);
      if (!p.buildings[b]) delete p.buildings[b];
    }
    p.morale = 0;
    p.queue = [];
    p.construction = null;
    for (const nb of c.neighbors) {
      const q = s.provinces[nb];
      if (q) q.morale = Math.max(0, q.morale - 30);
    }
  }
  a.units = [];
  addEvent(s, 'nuke', `${nationName(s, a.owner)} detonated a nuclear weapon over ${c.name}!`, [], cell);
}

/** Patrolling aircraft engage targets in their zone once per combat round. */
function patrolCombat(s: GameState, a: Army, grid: Grid): void {
  if (a.order.kind !== 'patrol' || a.nextRound > s.tick) return;
  const o = a.order;
  if (dist(a.x, a.y, o.x, o.y) > PATROL_RADIUS) return;
  const near = grid.near(o.x, o.y, PATROL_RADIUS);
  let airTarget: Army | null = null;
  let groundTarget: Army | null = null;
  for (const t of near) {
    if (!t.units.length || !isAtWar(s, a.owner, t.owner)) continue;
    if (t.domain === 'air') {
      if (t.order.kind === 'idle') continue; // grounded aircraft
      if (!airTarget) airTarget = t;
    } else if (!groundTarget || t.units.length > groundTarget.units.length) {
      if (t.units.some((u) => UNITS[u.type].stealth) && t.units.every((u) => UNITS[u.type].stealth)) {
        // submarines are hard to find from the air unless naval bombers are present
        if (!a.units.some((u) => u.type === 'navalBomber')) continue;
      }
      groundTarget = t;
    }
  }
  const hasFighters = a.units.some((u) => u.type === 'fighter');
  const target = airTarget && (hasFighters || !groundTarget) ? airTarget : groundTarget;
  if (!target) return;
  a.nextRound = s.tick + COMBAT_INTERVAL;
  strikeArmy(s, a, target);
}

// ---------------------------------------------------------------------------
// Combat

function findEngagements(s: GameState, grid: Grid): Map<number, Army[]> {
  const res = new Map<number, Army[]>();
  const tmp: Army[] = [];
  for (const a of s.armies) {
    const la = layer(a);
    if (la === 'none' || !a.units.length) continue;
    grid.near(a.x, a.y, ENGAGE_DIST, tmp);
    for (const b of tmp) {
      if (b === a || !b.units.length) continue;
      if (layer(b) !== la) continue;
      if (!isAtWar(s, a.owner, b.owner)) continue;
      // Submarines only fight surface ships if they choose to; they never engage land transports' escorts arbitrarily.
      let list = res.get(a.id);
      if (!list) res.set(a.id, (list = []));
      list.push(b);
    }
  }
  return res;
}

function meleeRounds(s: GameState, engaged: Map<number, Army[]>): void {
  const pending: { tgt: Army; dmg: number; src: Army }[] = [];
  for (const a of s.armies) {
    const foes = engaged.get(a.id);
    if (!foes || !foes.length) {
      if (a.inCombat) a.inCombat = false;
      continue;
    }
    if (!a.inCombat) {
      a.inCombat = true;
      // Join an ongoing battle's schedule, otherwise strike immediately.
      const sched = foes.filter((f) => f.inCombat && f.nextRound > s.tick).map((f) => f.nextRound);
      a.nextRound = sched.length ? Math.min(...sched) : s.tick;
      if (a.owner >= 0) {
        const c = s.map.cells[a.cell];
        if (s.tick - a.lastCombat > GAME_HOUR * 2) {
          addEvent(s, 'battle', `Battle near ${c.name}: ${nationName(s, a.owner)} vs ${nationName(s, foes[0].owner)}.`, [a.owner], a.cell);
        }
      }
    }
    a.lastCombat = s.tick;
    if (a.nextRound > s.tick) continue;
    a.nextRound = s.tick + COMBAT_INTERVAL;
    // Target the closest foe.
    let tgt = foes[0];
    let best = Infinity;
    for (const f of foes) {
      const d = dist(a.x, a.y, f.x, f.y);
      if (d < best) {
        best = d;
        tgt = f;
      }
    }
    const attacking = a.path.length > 0 || a.order.kind === 'attackArmy';
    pending.push({ src: a, tgt, dmg: rawDamage(s, a, tgt, attacking ? 'atk' : 'def') });
  }
  for (const p of pending) {
    const k = applyDamage(s, p.tgt, p.dmg);
    recordKills(s, p.src.owner, p.tgt.owner, k);
  }
}

function rangedFire(s: GameState, grid: Grid, engaged: Map<number, Army[]>): void {
  const tmp: Army[] = [];
  for (const a of s.armies) {
    if (a.domain === 'air' || a.inCombat || a.embarked || isAirborneLand(a) || !a.units.length) continue;
    if (a.nextRound > s.tick) continue;
    const range = armyRange(a);
    if (range <= 0) continue;
    if (a.delay > 0) continue;
    let target: Army | undefined;
    if (a.order.kind === 'attackArmy') {
      const t = findArmy(s, a.order.target);
      if (t && dist(a.x, a.y, t.x, t.y) <= range && t.domain !== 'air' && isAtWar(s, a.owner, t.owner)) target = t;
    }
    if (!target) {
      if (a.path.length) continue; // moving armies don't stop to auto-fire
      grid.near(a.x, a.y, range, tmp);
      let best = Infinity;
      for (const t of tmp) {
        if (t.domain === 'air' || isAirborneLand(t) || !t.units.length || !isAtWar(s, a.owner, t.owner)) continue;
        if (t.units.every((u) => UNITS[u.type].stealth)) continue;
        const d = dist(a.x, a.y, t.x, t.y);
        if (d < best) {
          best = d;
          target = t;
        }
      }
    }
    if (!target) continue;
    a.nextRound = s.tick + COMBAT_INTERVAL;
    a.lastCombat = s.tick;
    const d = dist(a.x, a.y, target.x, target.y);
    const dmg = rawDamage(s, a, target, 'atk', (u) => UNITS[u.type].range >= d);
    // Retaliation only from target's ranged units that can reach.
    const tgtRange = armyRange(target);
    const ret = tgtRange >= d && !engaged.get(target.id)?.length ? rawDamage(s, target, a, 'def', (u) => UNITS[u.type].range >= d) : 0;
    const k1 = applyDamage(s, target, dmg);
    const k2 = applyDamage(s, a, ret);
    recordKills(s, a.owner, target.owner, k1);
    recordKills(s, target.owner, a.owner, k2);
    if (target.owner >= 0 && s.tick - target.lastCombat > GAME_HOUR * 2) {
      addEvent(s, 'attacked', `Our forces near ${s.map.cells[target.cell].name} are under bombardment.`, [target.owner], target.cell);
    }
    target.lastCombat = s.tick;
  }
}

function heal(s: GameState): void {
  if (s.tick % GAME_HOUR !== 0) return;
  for (const a of s.armies) {
    if (a.inCombat || s.tick - a.lastCombat < GAME_HOUR) continue;
    let rate = 0;
    if (a.domain === 'land' && !a.embarked) {
      const p = s.provinces[a.cell];
      if (p && (p.owner === a.owner || isAllied(s, p.owner, a.owner))) rate = HEAL_RATE * (p.core === p.owner ? 1 : 0.5);
    } else if (a.domain === 'sea') {
      const c = s.map.cells[a.cell];
      for (const nb of c.neighbors) {
        const p = s.provinces[nb];
        if (p && p.buildings.navalBase && (p.owner === a.owner || isAllied(s, p.owner, a.owner))) {
          rate = Math.max(rate, HEAL_RATE * (0.5 + 0.25 * (p.buildings.navalBase ?? 0)));
        }
      }
    } else if (a.domain === 'air' && a.order.kind === 'idle') {
      rate = HEAL_RATE * 1.5;
    }
    if (rate <= 0) continue;
    for (const u of a.units) u.hp = Math.min(unitMaxHp(u.type, u.level), u.hp + unitMaxHp(u.type, u.level) * rate);
  }
}

function updateAttackOrders(s: GameState): void {
  if (s.tick % 10 !== 0) return;
  const visCache = new Map<number, (t: Army) => boolean>();
  const sees = (owner: number, t: Army): boolean => {
    let f = visCache.get(owner);
    if (!f) {
      if (owner < 0) f = () => true;
      else {
        const own = new Set(viewers(s, owner));
        const vis = computeVision(s, owner, false);
        f = (x: Army) => armyVisible(s, owner, x, vis, own, false);
      }
      visCache.set(owner, f);
    }
    return f(t);
  };
  for (const a of s.armies) {
    if (a.order.kind !== 'attackArmy' || a.domain === 'air') continue;
    const t = findArmy(s, a.order.target);
    if (!t || !isAtWar(s, a.owner, t.owner) || t.domain === 'air' || !sees(a.owner, t)) {
      a.order = { kind: 'idle' };
      continue;
    }
    const range = armyRange(a);
    const d = dist(a.x, a.y, t.x, t.y);
    if (range > 0 && d <= range) {
      a.path = [];
      continue;
    }
    const dest = a.path.length ? a.path[a.path.length - 1] : a.cell;
    if (dest !== t.cell || !a.path.length) {
      const p = findPath(s, a, t.cell);
      if (p) a.path = p;
      else a.order = { kind: 'idle' };
    }
  }
}

function cleanup(s: GameState): void {
  const before = s.armies.length;
  s.armies = s.armies.filter((a) => a.units.length > 0);
  if (s.armies.length !== before) {
    const alive = new Set(s.armies.map((a) => a.id));
    for (const a of s.armies) {
      if (a.order.kind === 'attackArmy' && !alive.has(a.order.target)) a.order = { kind: 'idle' };
      if (a.order.kind === 'airStrike' && a.order.targetArmy !== undefined && !alive.has(a.order.targetArmy)) a.order = { kind: 'returnBase' };
    }
  }
}

function idleCaptures(s: GameState, grid: Grid): void {
  if (s.tick % 5 !== 0) return;
  for (const a of s.armies) {
    if (a.domain !== 'land' || a.embarked || a.inCombat || a.path.length || a.delay > 0 || isAirborneLand(a)) continue;
    tryCapture(s, a, grid);
  }
}

export function stepMilitary(s: GameState): void {
  updateAttackOrders(s);
  let grid = new Grid(s.armies);
  const engaged = findEngagements(s, grid);
  for (const a of s.armies) {
    if (a.domain === 'air' || isAirborneLand(a)) stepAir(s, a);
    else stepArmyMovement(s, a, engaged);
  }
  grid = new Grid(s.armies);
  const engaged2 = findEngagements(s, grid);
  meleeRounds(s, engaged2);
  rangedFire(s, grid, engaged2);
  for (const a of s.armies) if (a.domain === 'air') patrolCombat(s, a, grid);
  cleanup(s);
  idleCaptures(s, new Grid(s.armies));
  heal(s);
}
