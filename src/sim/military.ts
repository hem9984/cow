// Ground and naval operations: movement along graph edges, engagements,
// ranged bombardment, static defences, transports and territorial capture.
// Ordering per tick (spec 13): movement → visibility → engagements →
// simultaneous damage → capture.

import {
  CAPTURE_BUILDING_DAMAGE,
  COMBAT_INTERVAL,
  EMBARK_DELAY,
  ENGAGE_DIST,
  GAME_HOUR,
  HEAL_RATE,
  REFUEL_TICKS,
} from './constants';
import { BUILDINGS, buildingMaxHp } from './data/buildings';
import { bonusLevel } from './data/research';
import { UNITS, unitMaxHp } from './data/units';
import { airCombat, damageInfrastructure, handleBaseLoss, isAirborne, stepAA, stepAirArmy, type AirMove, carrierCapacity, isAirBase, aircraftAt, airfieldCapacity } from './air';
import { applyIntents, computeIntent, type DamageIntent, isStationary, zeroTable } from './combat';
import { findPath, moveSpeed } from './path';
import type { Army, BuildingType, GameState, Province } from './types';
import {
  addEvent,
  addFx,
  bActive,
  bEff,
  bLevel,
  canEnterLand,
  dist,
  findArmy,
  friendlyProvince,
  isAllied,
  isAtWar,
  nationName,
} from './util';
import { canSeeArmy, isStealthy, subDetected, updateExplored, viewers } from './vision';

// ---------------------------------------------------------------------------
// Helpers

/** Combat layer: armies only melee others on the same layer. */
function layer(a: Army): 'ground' | 'water' | 'none' {
  if (a.domain === 'air' || isAirborne(a) || a.carriedBy !== undefined) return 'none';
  if (a.domain === 'land' && a.order.kind === 'airdrop') return 'none';
  if (a.domain === 'sea' || a.embarked) return 'water';
  return 'ground';
}

export function armyRange(a: Army): number {
  let r = 0;
  for (const u of a.units) r = Math.max(r, UNITS[u.type].range);
  return r;
}

export function transportCapacity(fleet: Army): number {
  let c = 0;
  for (const u of fleet.units) if (UNITS[u.type].domain === 'sea') c += UNITS[u.type].transportCapacity ?? 0;
  return c;
}

export function cargoOf(s: GameState, fleetId: number): Army[] {
  return s.armies.filter((x) => x.carriedBy === fleetId);
}

export function cargoUnits(s: GameState, fleetId: number): number {
  let n = 0;
  for (const a of s.armies) if (a.carriedBy === fleetId) n += a.units.length;
  return n;
}

export function canCapture(a: Army): boolean {
  return a.domain === 'land' && a.units.some((u) => UNITS[u.type].capture);
}

/** Spatial hash for proximity queries, rebuilt each tick. */
export class Grid {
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
// Movement

function stepArmyMovement(s: GameState, a: Army, engagedWith: Map<number, Army[]>): void {
  // Cargo rides with its fleet.
  if (a.carriedBy !== undefined) {
    const f = findArmy(s, a.carriedBy);
    if (!f) return;
    a.x = f.x;
    a.y = f.y;
    a.cell = f.cell;
    if (a.delay > 0) {
      a.delay--;
      if (a.delay === 0 && a.busy === 'unload') a.busy = undefined;
      return;
    }
    if (!a.path.length) return;
    // Unloading finished: wade ashore.
    a.carriedBy = undefined;
    a.embarked = true;
  }
  if (a.delay > 0) {
    a.delay--;
    if (a.delay === 0) finishDelay(s, a);
    return;
  }
  if (!a.path.length) {
    if (a.waypoints.length && !a.inCombat) nextWaypoint(s, a);
    else if (a.packed) unpackAircraft(s, a);
    return;
  }
  const next = a.path[0];
  const cells = s.map.cells;
  const nc = cells[next];

  if (a.domain === 'land') {
    const here = cells[a.cell];
    // Revalidate access when diplomacy or ownership changed.
    if (nc.land && !canEnterLand(s, a.owner, next)) {
      a.path = [];
      a.waypoints = [];
      if (a.order.kind === 'move') a.order = { kind: 'idle' };
      addEvent(s, 'info', `Orders cancelled: no access to ${nc.name}.`, [a.owner], next, [a.id]);
      return;
    }
    // Embark onto landing craft when leaving the coast.
    if (!nc.land && !a.embarked && here.land) {
      if (!s.settings.features.implicitTransports) {
        a.path = [];
        return;
      }
      a.embarked = true;
      const p = s.provinces[a.cell];
      a.delay = bActive(p, 'navalBase') ? Math.round(EMBARK_DELAY / 2) : EMBARK_DELAY;
      a.busy = 'embark';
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

function finishDelay(s: GameState, a: Army): void {
  if (a.busy === 'upgrade' && a.upgradeTo) {
    for (const up of a.upgradeTo) {
      const u = a.units[up.index];
      if (!u || u.level >= up.level) continue;
      const ratio = u.hp / unitMaxHp(u.type, u.level);
      u.level = up.level;
      u.hp = unitMaxHp(u.type, u.level) * ratio; // preserve HP percentage and identity
    }
    a.upgradeTo = undefined;
    addEvent(s, 'info', `Upgrade completed for ${a.name ?? 'an army'} in ${s.map.cells[a.cell].name}.`, [a.owner], a.cell, [a.id]);
  }
  a.busy = undefined;
}

function nextWaypoint(s: GameState, a: Army): void {
  while (a.waypoints.length) {
    const wp = a.waypoints.shift()!;
    const p = findPath(s, a, wp);
    if (p && p.length) {
      a.path = p;
      a.order = { kind: 'move' };
      return;
    }
  }
}

function onArrive(s: GameState, a: Army): void {
  const c = s.map.cells[a.cell];
  if (a.domain === 'land' && c.land && a.embarked) {
    a.embarked = false;
    const amph = a.units.every((u) => UNITS[u.type].amphibious);
    a.delay = amph ? Math.round(GAME_HOUR / 4) : Math.round(GAME_HOUR / 2);
    a.busy = 'land';
    a.landedAt = s.tick;
  }
  if (!a.path.length && a.order.kind === 'move' && !a.waypoints.length) a.order = { kind: 'idle' };
}

/** A land army standing on a hostile province centre takes it if undefended. */
export function tryCapture(s: GameState, a: Army, grid?: Grid): boolean {
  const p = s.provinces[a.cell];
  if (!p || p.owner === a.owner) return false;
  if (!isAtWar(s, a.owner, p.owner)) return false;
  if (!isStationary(s, a) || a.embarked || a.carriedBy !== undefined || !canCapture(a)) return false;
  if (a.order.kind === 'airdrop') return false;
  const c = s.map.cells[a.cell];
  const near = grid ? grid.near(c.x, c.y, ENGAGE_DIST) : s.armies.filter((o) => dist(o.x, o.y, c.x, c.y) <= ENGAGE_DIST);
  for (const o of near) {
    if (o === a || o.domain !== 'land' || o.embarked || o.carriedBy !== undefined || isAirborne(o) || !o.units.length) continue;
    if (isAtWar(s, a.owner, o.owner)) return false;
  }
  captureProvince(s, a.cell, a.owner);
  return true;
}

export function captureProvince(s: GameState, cell: number, newOwner: number): void {
  const p = s.provinces[cell]!;
  const prev = p.owner;
  const c = s.map.cells[cell];
  // Stars transfer atomically with ownership.
  p.owner = newOwner;
  p.construction = null;
  p.queue = [];
  p.capturedAt = s.tick;
  // Buildings transfer with damage.
  for (const b of Object.keys(p.buildings) as BuildingType[]) {
    const lvl = p.buildings[b] ?? 0;
    if (!lvl) continue;
    const max = buildingMaxHp(b, lvl);
    p.bhp[b] = Math.max(0, (p.bhp[b] ?? max) - max * CAPTURE_BUILDING_DAMAGE);
  }
  p.morale = p.core === newOwner ? 60 : 30;
  if (newOwner >= 0) s.nations[newOwner].stats.provincesCaptured++;
  if (prev >= 0) {
    s.nations[prev].stats.provincesLost++;
    if (c.isCity) for (const q of s.provinces) if (q && q.owner === prev) q.morale = Math.max(5, q.morale - 3);
  }
  const to = [newOwner, prev].filter((x) => x >= 0);
  addEvent(
    s,
    'capture',
    `${nationName(s, newOwner)} captured ${c.name}${prev >= 0 ? ' from ' + nationName(s, prev) : ''}${c.stars ? ` (+${c.stars}★)` : ''}.`,
    c.isCity ? [] : to,
    cell,
  );
  addFx(s, { kind: 'capture', x: c.x, y: c.y });
  // Aircraft based here: grounded ones are lost, airborne ones divert.
  for (const a of s.armies) {
    if (a.domain === 'air' && a.carrier === undefined && a.base === cell && a.owner !== newOwner && !isAllied(s, a.owner, newOwner)) handleBaseLoss(s, a);
  }
  if (prev >= 0 && s.nations[prev].capital === cell) {
    // The conqueror seizes part of the treasury when a capital falls.
    if (newOwner >= 0) {
      const loot = Math.floor(s.nations[prev].res.money * 0.25);
      s.nations[prev].res.money -= loot;
      s.nations[newOwner].res.money += loot;
      addEvent(s, 'capital', `${nationName(s, newOwner)} seized $${loot} from the ${s.nations[prev].adjective} treasury.`, [newOwner, prev], cell);
    }
    relocateCapital(s, prev);
  }
  if (prev >= 0 && !s.provinces.some((q) => q && q.owner === prev)) eliminateNation(s, prev, newOwner);
}

export function relocateCapital(s: GameState, n: number): void {
  const nat = s.nations[n];
  let best = -1;
  let bestScore = -1;
  for (const q of s.provinces) {
    if (!q || q.owner !== n) continue;
    const c = s.map.cells[q.id];
    const score = c.stars * 10 + (q.core === n ? 5 : 0) + q.morale / 20;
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
    s.relations[n][i] = s.relations[i][n] = 'peace';
    s.rightOfWay[n][i] = s.rightOfWay[i][n] = false;
    s.sharedVision[n][i] = s.sharedVision[i][n] = false;
    s.nap[n][i] = s.nap[i][n] = 0;
  }
  if (nat.coalition) {
    const co = s.coalitions.find((c) => c.id === nat.coalition);
    if (co) {
      co.members = co.members.filter((m) => m !== n);
      if (co.leader === n && co.members.length) co.leader = co.members[0];
    }
    nat.coalition = 0;
    s.coalitions = s.coalitions.filter((c) => c.members.length > 0);
  }
  for (const co of s.coalitions) co.invites = co.invites.filter((x) => x !== n);
  s.proposals = s.proposals.filter((p) => p.from !== n && p.to !== n);
  addEvent(s, 'eliminated', `${nat.name} has been eliminated${by >= 0 ? ' by ' + nationName(s, by) : ''}.`);
}

// ---------------------------------------------------------------------------
// Engagements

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
      let list = res.get(a.id);
      if (!list) res.set(a.id, (list = []));
      list.push(b);
    }
  }
  return res;
}

/** Can `owner` target submarines in army `t` at the moment? */
function subTargetable(s: GameState, owner: number, t: Army): boolean {
  if (!t.units.some((u) => UNITS[u.type].stealth)) return true;
  return subDetected(s, new Set(viewers(s, owner)), t);
}

function meleeIntents(s: GameState, engaged: Map<number, Army[]>, out: DamageIntent[]): void {
  // Pass 1: schedule newcomers from the state at the start of the tick, so no
  // army gains or loses a round because of processing order.
  const wasInCombat = new Set(s.armies.filter((a) => a.inCombat).map((a) => a.id));
  for (const a of s.armies) {
    const foes = engaged.get(a.id);
    if (!foes || !foes.length) {
      if (a.inCombat) a.inCombat = false;
      continue;
    }
    if (wasInCombat.has(a.id)) continue;
    a.inCombat = true;
    // Join an ongoing battle's schedule, otherwise strike immediately.
    const sched = foes.filter((f) => wasInCombat.has(f.id) && f.nextRound > s.tick).map((f) => f.nextRound);
    a.nextRound = sched.length ? Math.min(...sched) : s.tick;
    if (a.owner >= 0 && s.tick - a.lastCombat > GAME_HOUR * 2) {
      const c = s.map.cells[a.cell];
      addEvent(s, 'battle', `Battle near ${c.name}: ${nationName(s, a.owner)} vs ${nationName(s, foes[0].owner)}.`, [a.owner], a.cell, [a.id, foes[0].id]);
    }
  }
  // Pass 2: every army whose round is due computes its intent from the same snapshot.
  for (const a of s.armies) {
    const foes = engaged.get(a.id);
    if (!foes || !foes.length) continue;
    a.lastCombat = s.tick;
    if (a.nextRound > s.tick) continue;
    a.nextRound = s.tick + COMBAT_INTERVAL;
    // Target the closest foe (stable tie-break by id).
    let tgt: Army | null = null;
    let best = Infinity;
    for (const f of foes) {
      const d = dist(a.x, a.y, f.x, f.y);
      if (d < best || (d === best && tgt && f.id < tgt.id)) {
        best = d;
        tgt = f;
      }
    }
    if (!tgt) continue;
    const attacking = a.path.length > 0 || a.order.kind === 'attackArmy';
    const terrain = tgt.domain === 'land' && !tgt.embarked ? s.map.cells[tgt.cell].terrain : undefined;
    const allowed = (c: string) => c !== 'sub' || subTargetable(s, a.owner, tgt!);
    const it = computeIntent(s, a, tgt, attacking ? 'attack' : 'defense', { terrain, allowed, kind: 'melee' });
    if (it) out.push(it);
    addFx(s, { kind: a.domain === 'sea' || a.embarked ? 'shipFire' : 'battle', x: tgt.x, y: tgt.y, fx: a.x, fy: a.y, src: a.id, tgt: tgt.id });
  }
}

function rangedIntents(s: GameState, grid: Grid, engaged: Map<number, Army[]>, out: DamageIntent[]): void {
  const tmp: Army[] = [];
  for (const a of s.armies) {
    if (a.domain === 'air' || a.inCombat || a.embarked || a.carriedBy !== undefined || isAirborne(a) || !a.units.length) continue;
    if (a.nextRound > s.tick || a.delay > 0) continue;
    const range = armyRange(a);
    if (range <= 0) continue;
    // Province bombardment order: units and buildings there.
    if (a.order.kind === 'bombardCell') {
      bombardCell(s, a, a.order.cell, range, out);
      continue;
    }
    let target: Army | undefined;
    if (a.order.kind === 'attackArmy') {
      const t = findArmy(s, a.order.target);
      if (t && dist(a.x, a.y, t.x, t.y) <= range && t.domain !== 'air' && !isAirborne(t) && t.carriedBy === undefined && isAtWar(s, a.owner, t.owner) && canSeeArmy(s, a.owner, t)) target = t;
    }
    if (!target) {
      if (a.path.length) continue; // movement halts only when ordered to fire
      grid.near(a.x, a.y, range, tmp);
      let best = Infinity;
      for (const t of tmp) {
        if (t.domain === 'air' || isAirborne(t) || t.carriedBy !== undefined || !t.units.length || !isAtWar(s, a.owner, t.owner)) continue;
        if (a.domain === 'land' && t.domain === 'sea' && !t.embarked) continue; // field guns don't duel fleets
        if (isStealthy(t)) continue;
        if (!canSeeArmy(s, a.owner, t)) continue;
        const d = dist(a.x, a.y, t.x, t.y);
        if (d < best || (d === best && target && t.id < target.id)) {
          best = d;
          target = t;
        }
      }
    }
    if (!target) continue;
    a.nextRound = s.tick + COMBAT_INTERVAL;
    a.lastCombat = s.tick;
    const d = dist(a.x, a.y, target.x, target.y);
    const terrain = target.domain === 'land' && !target.embarked ? s.map.cells[target.cell].terrain : undefined;
    const it = computeIntent(s, a, target, 'attack', { filter: (u) => UNITS[u.type].range >= d, terrain, kind: 'ranged', allowed: (c) => c !== 'sub' });
    if (it) out.push(it);
    // Targets with compatible ranged weapons return fire when eligible.
    if (armyRange(target) >= d && !engaged.get(target.id)?.length && target.delay <= 0) {
      const ret = computeIntent(s, target, a, 'defense', { filter: (u) => UNITS[u.type].range >= d, kind: 'ranged', allowed: (c) => c !== 'sub' });
      if (ret) out.push(ret);
    }
    addFx(s, { kind: a.domain === 'sea' ? 'shipFire' : 'artillery', x: target.x, y: target.y, fx: a.x, fy: a.y, src: a.id, tgt: target.id });
    if (target.owner >= 0 && s.tick - target.lastCombat > GAME_HOUR * 2) {
      addEvent(s, 'attacked', `Our forces near ${s.map.cells[target.cell].name} are under bombardment.`, [target.owner], target.cell, [target.id]);
    }
    target.lastCombat = s.tick;
  }
}

/** Bombard a province: hit hostile armies there and, with siege guns, its buildings. */
function bombardCell(s: GameState, a: Army, cell: number, range: number, out: DamageIntent[]): void {
  const c = s.map.cells[cell];
  const d = dist(a.x, a.y, c.x, c.y);
  const p = s.provinces[cell];
  if (d > range || (p && !isAtWar(s, a.owner, p.owner) && p.owner !== -1)) {
    if (d > range && a.stance === 'pursue' && !a.path.length && a.domain === 'land') {
      const path = findPath(s, a, cell);
      if (path && path.length > 1) a.path = path.slice(0, -1);
    } else if (d > range || (p && !isAtWar(s, a.owner, p.owner))) a.order = { kind: 'idle' };
    return;
  }
  a.path = [];
  a.nextRound = s.tick + COMBAT_INTERVAL;
  a.lastCombat = s.tick;
  const inRange = (u: { type: keyof typeof UNITS }) => UNITS[u.type].range >= d;
  const targets = s.armies.filter((t) => t.domain === 'land' && !t.embarked && t.carriedBy === undefined && isAtWar(s, a.owner, t.owner) && dist(t.x, t.y, c.x, c.y) < 12 && canSeeArmy(s, a.owner, t));
  if (targets.length) {
    targets.sort((x, y) => y.units.length - x.units.length || x.id - y.id);
    const it = computeIntent(s, a, targets[0], 'attack', { filter: inRange, terrain: c.terrain, kind: 'ranged' });
    if (it) out.push(it);
  }
  if (p) {
    let infra = 0;
    for (const u of a.units) if (inRange(u)) infra += (UNITS[u.type].infraDamage ?? 0) * Math.max(0, u.hp / unitMaxHp(u.type, u.level));
    if (infra > 0) damageInfrastructure(s, p, infra, ['bunker', 'fortifications', 'coastalBattery', 'aaEmplacement']);
  }
  addFx(s, { kind: a.domain === 'sea' ? 'shipFire' : 'artillery', x: c.x, y: c.y, fx: a.x, fy: a.y, src: a.id });
}

/** Coastal batteries fire automatically at hostile ships within range. */
function staticDefences(s: GameState, grid: Grid, out: DamageIntent[]): void {
  if (s.tick % 5 !== 0) return;
  const tmp: Army[] = [];
  for (const p of s.provinces) {
    if (!p || p.owner < 0 || !p.buildings.coastalBattery || (p.defReady ?? 0) > s.tick) continue;
    const eff = bEff(p, 'coastalBattery');
    if (eff <= 0) continue;
    const c = s.map.cells[p.id];
    const def = BUILDINGS.coastalBattery.defence!;
    const r = def.range + 5 * (bLevel(p, 'coastalBattery') - 1);
    grid.near(c.x, c.y, r, tmp);
    let tgt: Army | null = null;
    for (const t of tmp) {
      if (!(t.domain === 'sea' || (t.embarked && t.carriedBy === undefined)) || !t.units.length || !isAtWar(s, p.owner, t.owner)) continue;
      if (isStealthy(t)) continue;
      if (!tgt || t.id < tgt.id) tgt = t;
    }
    if (!tgt) continue;
    const row = zeroTable();
    row.surface = def.attack * eff;
    out.push({ src: null, srcOwner: p.owner, tgt, buckets: new Map([[1, row]]), kind: 'static' });
    p.defReady = s.tick + COMBAT_INTERVAL;
    addFx(s, { kind: 'coastal', x: tgt.x, y: tgt.y, fx: c.x, fy: c.y, tgt: tgt.id });
  }
}

/** Remove cargo beyond the remaining transport capacity (spec 08: cargo losses on sinking). */
function cargoLosses(s: GameState): void {
  const fleets = new Map<number, Army[]>();
  for (const a of s.armies) {
    if (a.carriedBy === undefined) continue;
    let l = fleets.get(a.carriedBy);
    if (!l) fleets.set(a.carriedBy, (l = []));
    l.push(a);
  }
  for (const [fid, cargo] of fleets) {
    const f = findArmy(s, fid);
    const cap = f && f.units.length ? transportCapacity(f) : 0;
    let load = cargo.reduce((t, a) => t + a.units.length, 0);
    if (load <= cap) continue;
    let lost = 0;
    for (let i = cargo.length - 1; i >= 0 && load > cap; i--) {
      const a = cargo[i];
      const k = Math.min(a.units.length, load - cap);
      a.units.splice(a.units.length - k, k);
      load -= k;
      lost += k;
    }
    const owner = cargo[0].owner;
    if (owner >= 0) s.nations[owner].stats.unitsLost += lost;
    addEvent(s, 'destroyed', `${lost} embarked unit(s) went down with their transports.`, [owner], cargo[0].cell, cargo.map((a) => a.id));
  }
}

function heal(s: GameState): void {
  if (s.tick % GAME_HOUR !== 0) return;
  for (const a of s.armies) {
    if (a.inCombat || s.tick - a.lastCombat < GAME_HOUR) continue;
    let rate = 0;
    const supply = a.units.some((u) => UNITS[u.type].supply);
    if (a.domain === 'land' && !a.embarked && a.carriedBy === undefined) {
      const p = s.provinces[a.cell];
      if (p && friendlyProvince(s, a.owner, a.cell)) rate = HEAL_RATE * (p.core === p.owner ? 1 : 0.5);
      if (supply) rate = Math.max(rate, HEAL_RATE * 0.5);
    } else if (a.domain === 'sea') {
      const c = s.map.cells[a.cell];
      for (const nb of c.neighbors) {
        const p = s.provinces[nb];
        if (p && bActive(p, 'navalBase') && friendlyProvince(s, a.owner, nb)) rate = Math.max(rate, HEAL_RATE * (0.5 + 0.25 * bEff(p, 'navalBase')));
      }
    } else if (a.domain === 'air' && (a.air === 'grounded' || a.air === 'refueling')) {
      rate = HEAL_RATE * 1.5;
    }
    if (rate <= 0) continue;
    if (a.owner >= 0) rate *= 1 + 0.25 * bonusLevel(s.nations[a.owner], 'medicine');
    for (const u of a.units) u.hp = Math.min(unitMaxHp(u.type, u.level), u.hp + unitMaxHp(u.type, u.level) * rate);
  }
}

/** Revalidate attack orders at every firing tick: position, hostility, visibility, range. */
function updateAttackOrders(s: GameState): void {
  if (s.tick % 10 !== 0) return;
  for (const a of s.armies) {
    if (a.order.kind !== 'attackArmy' || a.domain === 'air' || a.carriedBy !== undefined) continue;
    const t = findArmy(s, a.order.target);
    if (!t || !isAtWar(s, a.owner, t.owner) || t.domain === 'air' || t.carriedBy !== undefined || !canSeeArmy(s, a.owner, t)) {
      a.order = { kind: 'idle' };
      a.path = [];
      continue;
    }
    const range = armyRange(a);
    const d = dist(a.x, a.y, t.x, t.y);
    if (range > 0 && d <= range) {
      a.path = [];
      continue;
    }
    if (range > 0 && a.stance === 'hold') {
      a.order = { kind: 'idle' };
      continue;
    }
    const dest = a.path.length ? a.path[a.path.length - 1] : a.cell;
    if (dest !== t.cell || !a.path.length) {
      const p = findPath(s, a, t.cell);
      if (p && p.length) a.path = p;
      else if (!p) a.order = { kind: 'idle' };
    }
  }
}

function cleanup(s: GameState): void {
  const before = s.armies.length;
  // Destroyed fleets take their cargo with them.
  const alive = new Set(s.armies.filter((a) => a.units.length > 0).map((a) => a.id));
  for (const a of s.armies) {
    if (a.carriedBy !== undefined && !alive.has(a.carriedBy) && a.units.length) {
      if (a.owner >= 0) s.nations[a.owner].stats.unitsLost += a.units.length;
      a.units = [];
    }
  }
  // Carrier air wings: grounded planes go down with the carrier, airborne ones divert.
  for (const a of s.armies) {
    if (a.domain !== 'air' || a.carrier === undefined || !a.units.length) continue;
    const f = findArmy(s, a.carrier);
    if (!f || !f.units.length || carrierCapacity(f) <= 0) handleBaseLoss(s, a);
  }
  s.armies = s.armies.filter((a) => a.units.length > 0);
  if (s.armies.length !== before) {
    const live = new Set(s.armies.map((a) => a.id));
    for (const a of s.armies) {
      if (a.order.kind === 'attackArmy' && !live.has(a.order.target)) a.order = { kind: 'idle' };
      if (a.order.kind === 'airStrike' && a.order.targetArmy !== undefined && !live.has(a.order.targetArmy) && a.air !== 'grounded') a.air = 'returning';
    }
  }
}

function idleCaptures(s: GameState, grid: Grid): void {
  for (const a of s.armies) {
    if (a.domain !== 'land' || a.embarked || a.carriedBy !== undefined || a.inCombat || a.path.length || a.delay > 0 || isAirborne(a)) continue;
    tryCapture(s, a, grid);
  }
}

export function stepMilitary(s: GameState): void {
  updateAttackOrders(s);
  // 1. Advance timers and movement.
  let grid = new Grid(s.armies);
  const engaged = findEngagements(s, grid);
  const airMoves: AirMove[] = [];
  for (const a of s.armies) {
    if (a.domain === 'air' || (a.domain === 'land' && a.order.kind === 'airdrop')) stepAirArmy(s, a, airMoves);
    else stepArmyMovement(s, a, engaged);
  }
  // 2. Update visibility (explored map) once per game hour fraction.
  if (s.tick % 30 === 0) updateExplored(s);
  // 3. Determine engagements.
  grid = new Grid(s.armies);
  const engaged2 = findEngagements(s, grid);
  // 4. Resolve simultaneous damage.
  const intents: DamageIntent[] = [];
  meleeIntents(s, engaged2, intents);
  rangedIntents(s, grid, engaged2, intents);
  staticDefences(s, grid, intents);
  applyIntents(s, intents);
  stepAA(s, airMoves);
  airCombat(s, grid);
  cargoLosses(s);
  cleanup(s);
  // 5. Resolve capture.
  idleCaptures(s, new Grid(s.armies));
  heal(s);
}

export type { Province };

/** Packed aircraft become an air wing again at a friendly, working airfield with room. */
function unpackAircraft(s: GameState, a: Army): void {
  if (a.inCombat || !isAirBase(s, a.owner, a.cell)) return;
  if (aircraftAt(s, a.cell) + a.units.length > airfieldCapacity(s, a.cell)) return;
  a.packed = false;
  a.domain = 'air';
  a.base = a.cell;
  a.air = 'refueling';
  a.airTimer = REFUEL_TICKS;
  a.order = { kind: 'idle' };
  a.embarked = false;
}
