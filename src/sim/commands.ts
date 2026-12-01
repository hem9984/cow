// Command validation and application (spec 14). Every command from a client is
// untrusted: validate everything, return a stable error code plus a
// human-readable reason on rejection, and never mutate state when rejecting.
// Commands may carry a client-generated `cid`; duplicates are not re-applied.

import { BUILDING_TYPES, BUILDINGS } from './data/buildings';
import { UNITS, UNIT_TYPES, upgradeCost } from './data/units';
import { CMD_MEMORY, EMBARK_DELAY, GAME_DAY, MAX_CHAT, PATROL_RADIUS, UNLOAD_DELAY, UPGRADE_TIME } from './constants';
import {
  buildTicks,
  buildingCostFor,
  canBuild,
  canRecruit,
  marketTrade,
  refundFor,
  repairQuote,
  researchAvailable,
  researchDuration,
  unitBuildTime,
  unitCost,
  TRADE_RES,
  type TradeRes,
} from './economy';
import { DOCTRINE_IDS, type DoctrineId } from './data/doctrines';
import {
  aircraftAt,
  airfieldCapacity,
  airRange,
  basePos,
  baseValid,
  carrierCapacity,
  carrierCompatible,
  carrierLoad,
  ferryRange,
  isAirBase,
  isAirborne,
  launch,
  isMissileArmy,
  hasWarhead,
} from './air';
import { armyRange, cargoUnits, transportCapacity } from './military';
import { canSeeArmy } from './vision';
import { findPath } from './path';
import { makeArmy } from './setup';
import { assignSpy, hireSpy, recallSpy } from './espionage';
import {
  cancelNap,
  createCoalition,
  declareWar,
  dissolveCoalition,
  grantAccess,
  invite,
  joinCoalition,
  kickMember,
  leaveCoalition,
  propose,
  respond,
  transferLeadership,
} from './diplomacy';
import type { Army, Command, CommandResult, GameState, ProposalKind, Resources, Stance, Unit } from './types';
import { RES_KEYS } from './types';
import { addRes, bActive, canEnterLand, dist, findArmy, friendlyProvince, isAllied, isAtWar, missingRes, newId, pay, refund, researchSlots } from './util';
import { RES_NAMES } from './data/terrain';

const fail = (code: string, error: string, data?: Record<string, unknown>): CommandResult => ({ ok: false, code, error, data });
const OK: CommandResult = { ok: true };

function ownArmies(s: GameState, n: number, ids: unknown): Army[] | null {
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > 200) return null;
  const out: Army[] = [];
  for (const id of new Set(ids)) {
    if (!Number.isInteger(id)) return null;
    const a = findArmy(s, id as number);
    if (!a || a.owner !== n) return null;
    out.push(a);
  }
  return out;
}

function ownArmy(s: GameState, n: number, id: unknown): Army | null {
  if (!Number.isInteger(id)) return null;
  const a = findArmy(s, id as number);
  return a && a.owner === n ? a : null;
}

function validCell(s: GameState, c: unknown): c is number {
  return typeof c === 'number' && Number.isInteger(c) && c >= 0 && c < s.map.cells.length;
}

function validNation(s: GameState, v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < s.nations.length;
}

export function costText(res: string[]): string {
  return 'Not enough ' + res.map((r) => RES_NAMES[r as keyof typeof RES_NAMES]?.toLowerCase() ?? r).join(', ');
}

/** Validates and applies a command issued by nation `n`. Idempotent per `cid`. */
export function applyCommand(s: GameState, n: number, cmd: Command): CommandResult {
  if (!cmd || typeof cmd !== 'object' || Array.isArray(cmd)) return fail('bad_command', 'Bad command');
  const cid = typeof cmd.cid === 'string' && cmd.cid.length > 0 && cmd.cid.length <= 64 ? cmd.cid : null;
  if (cid) {
    const seen = s.cmdSeen[n]?.find((r) => r.cid === cid);
    if (seen) return { ok: seen.ok, code: seen.code, error: seen.error, duplicate: true };
  }
  let r: CommandResult;
  if (cmd.v !== undefined && cmd.v !== s.version) r = fail('version_mismatch', 'Your client is out of date — reload the page');
  else if (s.over) r = fail('match_over', 'The match is over');
  else if (!s.nations[n] || !s.nations[n].alive) r = fail('eliminated', 'Your nation has been eliminated');
  else {
    try {
      r = dispatch(s, n, cmd);
    } catch {
      r = fail('invalid', 'Invalid command');
    }
  }
  if (cid) {
    const list = (s.cmdSeen[n] ??= []);
    list.push({ cid, ok: r.ok, code: r.code, error: r.error });
    if (list.length > CMD_MEMORY) list.splice(0, list.length - CMD_MEMORY);
  }
  return r;
}

/** Explain why a land move to `cell` is impossible (access rights). */
function accessProblem(s: GameState, n: number, cell: number): CommandResult | null {
  const p = s.provinces[cell];
  if (!p) return null;
  if (canEnterLand(s, n, cell)) return null;
  const o = p.owner;
  return fail('no_access', `${s.nations[o].name} has not granted you right of way. Declare war or negotiate access first.`, { nation: o });
}

function dispatch(s: GameState, n: number, cmd: Command): CommandResult {
  const nat = s.nations[n];
  switch (cmd.type) {
    // ------------------------------------------------------------- movement
    case 'move': {
      const armies = ownArmies(s, n, cmd.armies);
      if (!armies || !validCell(s, cmd.cell)) return fail('invalid_order', 'Invalid order');
      const target = s.map.cells[cmd.cell];
      let moved = 0;
      let lastErr: CommandResult = fail('no_route', 'No route to destination');
      const cache = new Map<string, number[] | null>();
      for (const a of armies) {
        if (a.domain === 'air') {
          // Aircraft moved overland to a place without an airfield travel as ground transports.
          if (a.air !== 'grounded' || isMissileArmy(a) || !target.land) {
            lastErr = fail('wrong_domain', 'Only grounded aircraft can move overland; use patrol, attack or rebase');
            continue;
          }
          packAircraft(a);
        }
        if (a.carriedBy !== undefined) {
          lastErr = fail('embarked', 'This army is aboard transports — disembark it first');
          continue;
        }
        if (isAirborne(a) || a.order.kind === 'airdrop') continue;
        if (a.domain === 'sea' && target.land) {
          lastErr = fail('wrong_domain', 'Ships cannot sail onto land');
          continue;
        }
        if (a.domain === 'land' && target.land) {
          const acc = accessProblem(s, n, cmd.cell);
          if (acc) {
            lastErr = acc;
            continue;
          }
        }
        if (cmd.append && (a.path.length || a.waypoints.length)) {
          if (a.waypoints.length >= 10) {
            lastErr = fail('too_many_waypoints', 'At most 10 waypoints');
            continue;
          }
          const from = a.waypoints.length ? a.waypoints[a.waypoints.length - 1] : a.path[a.path.length - 1];
          if (!findPath(s, a, cmd.cell, 12000, from)) continue;
          a.waypoints.push(cmd.cell);
          moved++;
          continue;
        }
        const key = `${a.cell}:${a.domain}:${a.embarked}:${Math.round(a.x)}:${Math.round(a.y)}:${a.units.map((u) => u.type).join()}`;
        if (!cache.has(key)) cache.set(key, findPath(s, a, cmd.cell));
        const path = cache.get(key);
        if (!path) continue;
        a.path = [...path];
        a.waypoints = [];
        a.order = path.length ? { kind: 'move' } : { kind: 'idle' };
        moved++;
      }
      return moved ? OK : lastErr;
    }
    case 'attackArmy': {
      const armies = ownArmies(s, n, cmd.armies);
      const t = Number.isInteger(cmd.target) ? findArmy(s, cmd.target) : undefined;
      // Same error whether the target is missing or hidden, so ids can't be probed.
      if (!armies || !t || !canSeeArmy(s, n, t)) return fail('not_visible', 'Target not visible');
      if (!isAtWar(s, n, t.owner)) return fail('not_at_war', 'You are not at war with them', { nation: t.owner });
      let ok = 0;
      let err: CommandResult = fail('no_route', 'Cannot reach target');
      for (const a of armies) {
        if (a.domain === 'air') {
          const r = strike(s, a, t.id, undefined);
          if (r.ok) ok++;
          else err = r;
          continue;
        }
        if (a.carriedBy !== undefined) {
          err = fail('embarked', 'Disembark first');
          continue;
        }
        if (t.domain === 'air' || isAirborne(t)) continue;
        if (a.domain === 'land' && t.domain === 'sea' && armyRange(a) <= 0) continue;
        const range = armyRange(a);
        if (range > 0 && dist(a.x, a.y, t.x, t.y) <= range) {
          a.path = [];
          a.order = { kind: 'attackArmy', target: t.id };
          ok++;
          continue;
        }
        const path = findPath(s, a, t.cell);
        if (!path) continue;
        a.path = [...path];
        a.waypoints = [];
        a.order = { kind: 'attackArmy', target: t.id };
        ok++;
      }
      return ok ? OK : err;
    }
    case 'bombard': {
      const armies = ownArmies(s, n, cmd.armies);
      if (!armies) return fail('invalid_order', 'Invalid order');
      const ranged = armies.filter((a) => armyRange(a) > 0 && a.domain !== 'air' && a.carriedBy === undefined);
      if (!ranged.length) return fail('no_ranged', 'Select artillery or warships with guns');
      if (cmd.target !== undefined) {
        const t = Number.isInteger(cmd.target) ? findArmy(s, cmd.target) : undefined;
        if (!t || !canSeeArmy(s, n, t)) return fail('not_visible', 'Target not visible');
        if (!isAtWar(s, n, t.owner)) return fail('not_at_war', 'You are not at war with them', { nation: t.owner });
        for (const a of ranged) {
          a.order = { kind: 'attackArmy', target: t.id };
          if (dist(a.x, a.y, t.x, t.y) <= armyRange(a)) a.path = [];
          else if (a.stance === 'pursue') {
            const p = findPath(s, a, t.cell);
            if (p) a.path = p;
          }
        }
        return OK;
      }
      if (!validCell(s, cmd.cell)) return fail('invalid_target', 'Invalid target');
      const p = s.provinces[cmd.cell];
      if (!p || !isAtWar(s, n, p.owner)) return fail('not_at_war', 'You can only bombard hostile provinces', p ? { nation: p.owner } : undefined);
      for (const a of ranged) {
        a.order = { kind: 'bombardCell', cell: cmd.cell };
        a.path = [];
      }
      return OK;
    }
    case 'stop': {
      const armies = ownArmies(s, n, cmd.armies);
      if (!armies) return fail('invalid_army', 'Invalid army');
      for (const a of armies) {
        if (a.domain === 'air') {
          if (isMissileArmy(a) && isAirborne(a)) continue; // missiles cannot be aborted
          if (isAirborne(a)) a.air = 'returning';
          a.order = { kind: 'idle' };
          continue;
        }
        if (isAirborne(a) || a.carriedBy !== undefined) continue;
        a.waypoints = [];
        // Finish the step to the nearest cell centre so the army isn't left on the road.
        const here = s.map.cells[a.cell];
        if (a.path.length && (Math.abs(a.x - here.x) > 0.5 || Math.abs(a.y - here.y) > 0.5)) {
          const next = s.map.cells[a.path[0]];
          const back = dist(a.x, a.y, here.x, here.y) <= dist(a.x, a.y, next.x, next.y);
          a.path = back ? [a.cell] : [a.path[0]];
          a.order = { kind: 'move' };
        } else {
          a.path = [];
          a.order = { kind: 'idle' };
        }
      }
      return OK;
    }
    case 'setStance': {
      const armies = ownArmies(s, n, cmd.armies);
      if (!armies || !(['hold', 'pursue'] as Stance[]).includes(cmd.stance)) return fail('invalid', 'Invalid stance');
      for (const a of armies) a.stance = cmd.stance;
      return OK;
    }
    case 'split': {
      const a = ownArmy(s, n, cmd.army);
      if (!a) return fail('invalid_army', 'Invalid army');
      if (!Array.isArray(cmd.units) || !cmd.units.length) return fail('invalid', 'Select units to split off');
      const idx = [...new Set(cmd.units)].filter((i) => Number.isInteger(i) && i >= 0 && i < a.units.length);
      if (!idx.length || idx.length >= a.units.length) return fail('invalid', 'Select some but not all units');
      const chk = splitAllowed(a);
      if (chk) return chk;
      const taken: Unit[] = idx.map((i) => a.units[i]);
      a.units = a.units.filter((_, i) => !idx.includes(i));
      splitOff(s, a, taken);
      return OK;
    }
    case 'splitEven': {
      const a = ownArmy(s, n, cmd.army);
      if (!a) return fail('invalid_army', 'Invalid army');
      if (a.units.length < 2) return fail('invalid', 'Need at least two units');
      const chk = splitAllowed(a);
      if (chk) return chk;
      const keep: Unit[] = [];
      const give: Unit[] = [];
      const sorted = [...a.units].sort((x, y) => x.type.localeCompare(y.type) || y.hp - x.hp);
      sorted.forEach((u, i) => (i % 2 === 0 ? keep : give).push(u));
      a.units = keep;
      splitOff(s, a, give);
      return OK;
    }
    case 'merge': {
      const armies = ownArmies(s, n, cmd.armies);
      if (!armies || armies.length < 2) return fail('invalid', 'Select at least two armies');
      const host = armies[0];
      for (const o of armies.slice(1)) {
        if (o.domain !== host.domain || !!o.packed !== !!host.packed) return fail('mixed_domain', 'Cannot merge land, sea and air formations');
        if (o.embarked !== host.embarked || o.carriedBy !== host.carriedBy) return fail('embarked', 'Cannot merge embarked and landed armies');
        if (host.domain === 'air') {
          if (o.base !== host.base || o.carrier !== host.carrier || o.air !== 'grounded' || host.air !== 'grounded') return fail('air_base', 'Aircraft must be grounded at the same base');
        } else if (dist(o.x, o.y, host.x, host.y) > 6) return fail('distance', 'Armies must be at the same location');
        if (isAirborne(o) || isAirborne(host)) return fail('airborne', 'Army is in the air');
        if (o.delay > 0 || host.delay > 0) return fail('busy', 'Army is busy');
      }
      for (const o of armies.slice(1)) {
        host.units.push(...o.units);
        o.units = [];
      }
      s.armies = s.armies.filter((x) => x.units.length);
      return OK;
    }
    case 'disband': {
      const a = ownArmy(s, n, cmd.army);
      if (!a) return fail('invalid_army', 'Invalid army');
      if (s.armies.some((x) => x.carriedBy === a.id)) return fail('cargo', 'Unload the embarked troops first');
      const p = s.provinces[a.cell];
      if (p && p.owner === n && a.domain === 'land') for (const u of a.units) nat.res.manpower += (UNITS[u.type].cost.manpower ?? 0) * 0.5;
      s.armies = s.armies.filter((x) => x !== a);
      return OK;
    }
    case 'upgrade': {
      const a = ownArmy(s, n, cmd.army);
      if (!a) return fail('invalid_army', 'Invalid army');
      if (a.inCombat) return fail('in_combat', 'Upgrades are not possible in combat');
      if (a.delay > 0 || a.busy) return fail('busy', 'Army is busy');
      if (a.path.length || isAirborne(a)) return fail('moving', 'Army must be stationary');
      const loc = upgradeLocation(s, a);
      if (loc === null) return fail('location', 'Upgrade at a friendly facility: land units in a city, aircraft at their airfield, ships next to a friendly shipyard');
      const total: Partial<Resources> = {};
      const ups: { index: number; level: number }[] = [];
      a.units.forEach((u, i) => {
        const max = nat.tech[u.type] ?? 0;
        if (u.level >= max) return;
        ups.push({ index: i, level: max });
        for (let l = u.level + 1; l <= max; l++) Object.assign(total, addRes(total, upgradeCost(u.type, l)));
      });
      if (!ups.length) return fail('nothing', 'No units can be upgraded');
      const miss = missingRes(nat.res, total);
      if (miss.length) return fail('insufficient', costText(miss));
      pay(nat.res, total);
      a.upgradeTo = ups;
      a.delay = UPGRADE_TIME;
      a.busy = 'upgrade';
      return OK;
    }
    case 'rename': {
      const a = ownArmy(s, n, cmd.army);
      if (!a) return fail('invalid_army', 'Invalid army');
      a.name = String(cmd.name ?? '').replace(/[<>\u0000-\u001f]/g, '').slice(0, 24) || undefined;
      return OK;
    }
    // ------------------------------------------------------------------ air
    case 'patrol': {
      const a = ownArmy(s, n, cmd.army);
      if (!a || a.domain !== 'air') return fail('wrong_domain', 'Select aircraft');
      if (!Number.isFinite(cmd.x) || !Number.isFinite(cmd.y)) return fail('invalid_target', 'Invalid location');
      if (hasWarhead(a)) return fail('one_use', 'Single-use weapons can only strike a target');
      const chk = launchCheck(s, a);
      if (chk) return chk;
      const home = basePos(s, a)!;
      if (dist(home.x, home.y, cmd.x, cmd.y) > airRange(s, a)) return fail('out_of_range', 'Out of range');
      const r = Number.isFinite(cmd.r) ? Math.max(15, Math.min(80, cmd.r!)) : PATROL_RADIUS;
      launch(a, { kind: 'patrol', x: cmd.x, y: cmd.y, r });
      return OK;
    }
    case 'intercept': {
      const a = ownArmy(s, n, cmd.army);
      if (!a || a.domain !== 'air') return fail('wrong_domain', 'Select aircraft');
      if (!a.units.some((u) => UNITS[u.type].attack.air > 0)) return fail('no_air_attack', 'Only fighters can intercept');
      if (!baseValid(s, a)) return fail('base', 'No valid base');
      if (isAirborne(a)) a.air = 'returning';
      a.order = { kind: 'intercept' };
      return OK;
    }
    case 'airStrike': {
      const a = ownArmy(s, n, cmd.army);
      if (!a || a.domain !== 'air') return fail('wrong_domain', 'Select aircraft');
      return strike(s, a, cmd.targetArmy, cmd.targetCell);
    }
    case 'rebase': {
      const a = ownArmy(s, n, cmd.army);
      if (!a || a.domain !== 'air') return fail('wrong_domain', 'Select aircraft');
      if (a.air === 'takingOff' || a.air === 'refueling') return fail('busy', 'Aircraft are refuelling');
      let tx: number;
      let ty: number;
      if (cmd.carrier !== undefined) {
        const f = ownArmy(s, n, cmd.carrier);
        if (!f || f.domain !== 'sea' || carrierCapacity(f) <= 0) return fail('invalid_target', 'Select one of your fleets with a carrier');
        if (!carrierCompatible(a)) return fail('incompatible', 'Only carrier-capable aircraft (fighters, attack aircraft, naval bombers, reconnaissance) can use carriers');
        if (carrierLoad(s, f.id, a) + a.units.length > carrierCapacity(f)) return fail('capacity', `Carrier capacity ${carrierCapacity(f)} exceeded`);
        tx = f.x;
        ty = f.y;
        if (dist(a.x, a.y, tx, ty) > ferryRange(a)) return fail('out_of_range', 'Beyond ferry range');
        launch(a, { kind: 'rebase', cell: f.cell, carrier: f.id });
        return OK;
      }
      if (!validCell(s, cmd.cell)) return fail('invalid_target', 'Invalid airfield');
      if (!isAirBase(s, n, cmd.cell!)) return fail('invalid_target', 'Aircraft can only rebase to friendly, working airfields');
      if (aircraftAt(s, cmd.cell!, a) + a.units.length > airfieldCapacity(s, cmd.cell!)) return fail('capacity', `Airfield capacity ${airfieldCapacity(s, cmd.cell!)} exceeded`);
      const c = s.map.cells[cmd.cell!];
      if (dist(a.x, a.y, c.x, c.y) > ferryRange(a)) return fail('out_of_range', 'Beyond ferry range');
      launch(a, { kind: 'rebase', cell: cmd.cell! });
      return OK;
    }
    case 'returnBase': {
      const a = ownArmy(s, n, cmd.army);
      if (!a || a.domain !== 'air') return fail('wrong_domain', 'Select aircraft');
      if (isMissileArmy(a) && isAirborne(a)) return fail('no_abort', 'Missiles cannot be aborted');
      if (isAirborne(a)) a.air = 'returning';
      a.order = { kind: 'idle' };
      return OK;
    }
    case 'airdrop': {
      const a = ownArmy(s, n, cmd.army);
      if (!a || a.domain !== 'land') return fail('wrong_domain', 'Select paratroopers');
      if (!a.units.every((u) => UNITS[u.type].airborne)) return fail('not_airborne', 'Only pure paratrooper armies can air-drop');
      if (!validCell(s, cmd.cell) || !s.provinces[cmd.cell]) return fail('invalid_target', 'Invalid drop zone');
      if (!isAirBase(s, n, a.cell) || a.path.length || a.embarked || a.inCombat || a.delay > 0 || a.carriedBy !== undefined)
        return fail('not_ready', 'Paratroopers must be idle at one of your working airfields');
      // Paratroopers take off from an airfield themselves; transport aircraft at the same field extend their range.
      const transports = s.armies.filter((t) => t.owner === n && t.domain === 'air' && t.air === 'grounded' && t.carrier === undefined && t.base === a.cell && t.units.every((u) => UNITS[u.type].transportCapacity));
      const cap = transports.reduce((t, x) => t + transportCapacity2(x), 0);
      const c = s.map.cells[cmd.cell];
      const withTransports = transports.length > 0 && cap >= a.units.length;
      const range = withTransports ? Math.max(UNITS.paratrooper.airRange, Math.min(...transports.map((t) => airRange(s, t)))) : UNITS.paratrooper.airRange;
      if (dist(a.x, a.y, c.x, c.y) > range) return fail('out_of_range', 'Out of range');
      if (!withTransports) transports.length = 0;
      if (!canEnterLand(s, n, cmd.cell)) return accessProblem(s, n, cmd.cell) ?? fail('no_access', 'Cannot enter that province');
      let need = a.units.length;
      const used: number[] = [];
      for (const t of transports) {
        if (need <= 0) break;
        need -= transportCapacity2(t);
        used.push(t.id);
        launch(t, { kind: 'airdrop', cell: cmd.cell, transports: [] });
      }
      a.order = { kind: 'airdrop', cell: cmd.cell, transports: used };
      a.delay = 20;
      return OK;
    }
    // -------------------------------------------------------- transports
    case 'embark': {
      const a = ownArmy(s, n, cmd.army);
      const f = ownArmy(s, n, cmd.fleet);
      if (!a || a.domain !== 'land' || !f || f.domain !== 'sea') return fail('invalid', 'Select a land army and one of your fleets');
      if (a.embarked || a.carriedBy !== undefined || a.inCombat || a.delay > 0 || a.path.length) return fail('not_ready', 'Army must be idle on land');
      if (f.path.length) return fail('fleet_moving', 'The fleet must be stationary');
      const here = s.map.cells[a.cell];
      if (!here.coastal || !here.neighbors.includes(f.cell)) return fail('not_adjacent', 'The fleet must be in waters next to the army');
      const free = transportCapacity(f) - cargoUnits(s, f.id);
      if (free < a.units.length) return fail('capacity', `Not enough transport capacity (${Math.max(0, free)} free)`);
      a.carriedBy = f.id;
      a.embarked = true;
      a.path = [];
      a.waypoints = [];
      a.order = { kind: 'idle' };
      a.delay = bActive(s.provinces[a.cell], 'navalBase') ? Math.round(EMBARK_DELAY / 2) : EMBARK_DELAY;
      a.busy = 'embark';
      a.x = f.x;
      a.y = f.y;
      a.cell = f.cell;
      return OK;
    }
    case 'disembark': {
      const a = ownArmy(s, n, cmd.army);
      if (!a || a.carriedBy === undefined) return fail('not_embarked', 'Army is not aboard transports');
      if (!validCell(s, cmd.cell) || !s.map.cells[cmd.cell].land) return fail('invalid_target', 'Choose a coastal province');
      const f = findArmy(s, a.carriedBy);
      if (!f) return fail('invalid', 'Fleet lost');
      if (f.path.length) return fail('fleet_moving', 'The fleet must be stationary to unload');
      if (!s.map.cells[f.cell].neighbors.includes(cmd.cell)) return fail('not_adjacent', 'The fleet must be next to that coast');
      if (!canEnterLand(s, n, cmd.cell)) return accessProblem(s, n, cmd.cell) ?? fail('no_access', 'Cannot land there');
      const amph = a.units.every((u) => UNITS[u.type].amphibious);
      a.delay = amph ? Math.round(UNLOAD_DELAY / 2) : UNLOAD_DELAY;
      a.busy = 'unload';
      a.path = [cmd.cell];
      a.order = { kind: 'move' };
      return OK;
    }
    // ---------------------------------------------------- construction
    case 'build': {
      if (!validCell(s, cmd.cell) || !BUILDING_TYPES.includes(cmd.building)) return fail('invalid', 'Invalid building');
      const chk = canBuild(s, n, cmd.cell, cmd.building);
      if (!chk.ok) return fail(chk.code!, chk.reason!);
      const cost = buildingCostFor(s, n, cmd.building, chk.level);
      const miss = missingRes(nat.res, cost);
      if (miss.length) return fail('insufficient', costText(miss));
      pay(nat.res, cost);
      const t = buildTicks(s, n, cmd.building, chk.level);
      s.provinces[cmd.cell]!.construction = { id: newId(s), building: cmd.building, level: chk.level, kind: 'build', remaining: t, total: t, paid: cost };
      return OK;
    }
    case 'repair': {
      if (!validCell(s, cmd.cell) || !BUILDING_TYPES.includes(cmd.building)) return fail('invalid', 'Invalid building');
      const p = s.provinces[cmd.cell];
      if (!p || p.owner !== n) return fail('not_owner', 'Not your province');
      if (p.construction) return fail('slot_busy', 'Construction slot busy (one per province)');
      const q = repairQuote(s, n, p, cmd.building);
      if (!q) return fail('nothing', 'Nothing to repair');
      const miss = missingRes(nat.res, q.cost);
      if (miss.length) return fail('insufficient', costText(miss));
      pay(nat.res, q.cost);
      p.construction = { id: newId(s), building: cmd.building, level: p.buildings[cmd.building]!, kind: 'repair', remaining: q.ticks, total: q.ticks, paid: q.cost };
      return OK;
    }
    case 'demolish': {
      if (!validCell(s, cmd.cell) || !BUILDING_TYPES.includes(cmd.building)) return fail('invalid', 'Invalid building');
      const p = s.provinces[cmd.cell];
      if (!p || p.owner !== n || !p.buildings[cmd.building]) return fail('nothing', 'Nothing to demolish');
      if (p.construction?.building === cmd.building) return fail('busy', 'That building is being worked on');
      const lvl = p.buildings[cmd.building]! - 1;
      if (lvl <= 0) {
        delete p.buildings[cmd.building];
        delete p.bhp[cmd.building];
      } else {
        p.buildings[cmd.building] = lvl;
        delete p.bhp[cmd.building];
      }
      p.queue = p.queue.filter((q) => q.facility !== cmd.building || (p.buildings[cmd.building] ?? 0) >= UNITS[q.unit].facilityLevel);
      return OK;
    }
    // ------------------------------------------------------- production
    case 'produce': {
      if (!validCell(s, cmd.cell) || !UNIT_TYPES.includes(cmd.unit)) return fail('invalid', 'Invalid unit');
      const count = Math.max(1, Math.min(10, Math.floor(Number(cmd.count) || 1)));
      const chk = canRecruit(s, n, cmd.cell, cmd.unit);
      if (!chk.ok) return fail(chk.code!, chk.reason!);
      const p = s.provinces[cmd.cell]!;
      const def = UNITS[cmd.unit];
      const level = nat.tech[cmd.unit]!;
      const cost = unitCost(s, n, cmd.unit, level);
      let made = 0;
      for (let i = 0; i < count; i++) {
        if (p.queue.filter((q) => q.facility === def.facility).length >= 10) break;
        if (def.domain === 'air' && !canRecruit(s, n, cmd.cell, cmd.unit).ok) break;
        if (missingRes(nat.res, cost).length) break;
        pay(nat.res, cost);
        const t = unitBuildTime(s, cmd.cell, cmd.unit);
        p.queue.push({ id: newId(s), unit: cmd.unit, level, facility: def.facility, remaining: t, total: t, paid: cost });
        made++;
      }
      if (!made) return fail('insufficient', costText(missingRes(nat.res, cost)));
      return OK;
    }
    case 'research': {
      if (typeof cmd.node !== 'string') return fail('invalid', 'Invalid research');
      const chk = researchAvailable(s, n, cmd.node);
      if (!chk.ok) return fail(chk.code!, chk.reason!);
      if (nat.research.length >= researchSlots(s)) return fail('slots', 'All research slots are busy');
      const node = chk.node!;
      const miss = missingRes(nat.res, node.cost);
      if (miss.length) return fail('insufficient', costText(miss));
      pay(nat.res, node.cost);
      const t = researchDuration(s, n, node);
      nat.research.push({ id: newId(s), node: node.id, remaining: t, total: t, paid: node.cost });
      return OK;
    }
    case 'cancelJob': {
      if (!Number.isInteger(cmd.job)) return fail('no_job', 'Nothing to cancel');
      const ri = nat.research.findIndex((j) => j.id === cmd.job);
      if (ri >= 0) {
        const j = nat.research[ri];
        nat.research.splice(ri, 1);
        refund(nat.res, refundFor(j.paid, j.remaining, j.total));
        return OK;
      }
      for (const p of s.provinces) {
        if (!p || p.owner !== n) continue;
        if (p.construction?.id === cmd.job) {
          const k = p.construction;
          refund(nat.res, refundFor(k.paid, k.remaining, k.total));
          p.construction = null;
          return OK;
        }
        const qi = p.queue.findIndex((q) => q.id === cmd.job);
        if (qi >= 0) {
          const item = p.queue[qi];
          p.queue.splice(qi, 1);
          refund(nat.res, refundFor(item.paid, item.remaining, item.total));
          return OK;
        }
      }
      return fail('no_job', 'Nothing to cancel');
    }
    // -------------------------------------------------------- diplomacy
    case 'declareWar':
      if (!validNation(s, cmd.target)) return fail('invalid_target', 'Invalid nation');
      return declareWar(s, n, cmd.target);
    case 'offerPeace':
      if (!validNation(s, cmd.target)) return fail('invalid_target', 'Invalid nation');
      return propose(s, n, cmd.target, 'peace');
    case 'grantAccess':
      if (!validNation(s, cmd.target)) return fail('invalid_target', 'Invalid nation');
      return grantAccess(s, n, cmd.target, cmd.kind, cmd.grant !== false);
    case 'propose':
      if (!validNation(s, cmd.to)) return fail('invalid_target', 'Invalid nation');
      if (!(['peace', 'rightOfWay', 'sharedVision', 'nap', 'coalition', 'trade'] as ProposalKind[]).includes(cmd.kind)) return fail('unknown', 'Unknown proposal');
      return propose(s, n, cmd.to, cmd.kind, cmd.trade);
    case 'trade':
      if (!validNation(s, cmd.to)) return fail('invalid_target', 'Invalid nation');
      return propose(s, n, cmd.to, 'trade', { give: cmd.give, get: cmd.get });
    case 'respond':
      if (!Number.isInteger(cmd.proposal)) return fail('no_proposal', 'No such proposal');
      return respond(s, n, cmd.proposal, cmd.accept === true);
    case 'cancelNap':
      if (!validNation(s, cmd.target)) return fail('invalid_target', 'Invalid nation');
      return cancelNap(s, n, cmd.target);
    case 'createCoalition':
      return createCoalition(s, n, String(cmd.name ?? ''));
    case 'invite':
      if (!validNation(s, cmd.target)) return fail('invalid_target', 'Invalid nation');
      return invite(s, n, cmd.target);
    case 'joinCoalition':
      if (!Number.isInteger(cmd.coalition)) return fail('no_invite', 'No such coalition');
      return joinCoalition(s, n, cmd.coalition);
    case 'leaveCoalition':
      return leaveCoalition(s, n);
    case 'kick':
      if (!validNation(s, cmd.target)) return fail('invalid_target', 'Invalid nation');
      return kickMember(s, n, cmd.target);
    case 'transferLeadership':
      if (!validNation(s, cmd.target)) return fail('invalid_target', 'Invalid nation');
      return transferLeadership(s, n, cmd.target);
    case 'dissolveCoalition':
      return dissolveCoalition(s, n);
    // ----------------------------------------------------------- market
    case 'marketBuy':
    case 'marketSell': {
      if (!s.settings.features.market) return fail('disabled', 'The market is disabled in this match');
      if (!TRADE_RES.includes(cmd.res as TradeRes)) return fail('invalid', 'Invalid resource');
      return marketTrade(s, n, cmd.res, Number(cmd.amount), cmd.type === 'marketBuy');
    }
    // -------------------------------------------------------- espionage
    case 'hireSpy':
      if (!s.settings.features.espionage) return fail('disabled', 'Espionage is disabled in this match');
      return hireSpy(s, n);
    case 'spyAssign':
      if (!s.settings.features.espionage) return fail('disabled', 'Espionage is disabled in this match');
      if (!validCell(s, cmd.cell)) return fail('invalid_target', 'Invalid province');
      return assignSpy(s, n, cmd.spy, cmd.cell, cmd.mission);
    case 'spyRecall':
      if (!s.settings.features.espionage) return fail('disabled', 'Espionage is disabled in this match');
      return recallSpy(s, n, cmd.spy);
    // ------------------------------------------------------------ misc
    case 'setDoctrine': {
      if (!s.settings.features.doctrines) return fail('disabled', 'Doctrines are disabled in this match');
      if (!DOCTRINE_IDS.includes(cmd.doctrine as DoctrineId)) return fail('invalid', 'Unknown doctrine');
      if (s.tick >= GAME_DAY) return fail('too_late', 'Doctrines can only be changed on day 1');
      nat.doctrine = cmd.doctrine as DoctrineId;
      return OK;
    }
    case 'chat': {
      if (typeof cmd.text !== 'string') return fail('empty', 'Empty message');
      const text = cmd.text.replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 300);
      if (!text) return fail('empty', 'Empty message');
      // Simple flood control: 5 messages per 60 ticks.
      const recent = s.chat.filter((c) => c.from === n && s.tick - c.tick < 60).length;
      if (recent >= 5) return fail('rate_limited', 'You are sending messages too quickly');
      if (cmd.coalition) {
        if (!nat.coalition) return fail('not_member', 'Not in a coalition');
        s.chat.push({ id: newId(s), tick: s.tick, from: n, to: -1, coalition: nat.coalition, text });
      } else {
        const to = validNation(s, cmd.to) ? cmd.to : -1;
        s.chat.push({ id: newId(s), tick: s.tick, from: n, to, text });
      }
      if (s.chat.length > MAX_CHAT) s.chat.splice(0, s.chat.length - MAX_CHAT);
      return OK;
    }
    case 'report': {
      if (!validNation(s, cmd.against) || cmd.against === n) return fail('invalid_target', 'Invalid player');
      const reason = String(cmd.reason ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 300);
      if (!reason) return fail('empty', 'Please describe the problem');
      if (s.reports.filter((r) => r.from === n).length >= 20) return fail('rate_limited', 'Report limit reached');
      s.reports.push({ tick: s.tick, from: n, against: cmd.against, reason });
      return OK;
    }
    default:
      return fail('unknown', 'Unknown command');
  }
}

function transportCapacity2(a: Army): number {
  return a.units.reduce((t, u) => t + (UNITS[u.type].transportCapacity ?? 0), 0);
}

function splitAllowed(a: Army): CommandResult | null {
  if (a.domain === 'air' && a.air !== 'grounded') return fail('airborne', 'Aircraft must be grounded at base');
  if (isAirborne(a) || a.order.kind === 'airdrop') return fail('airborne', 'Army is in the air');
  if (a.busy === 'upgrade') return fail('busy', 'Army is upgrading');
  return null;
}

/** Province where an army may upgrade, or null. */
export function upgradeLocation(s: GameState, a: Army): number | null {
  if (a.domain === 'air') {
    if (a.air !== 'grounded' || a.carrier !== undefined) return null;
    return isAirBase(s, a.owner, a.base) && bActive(s.provinces[a.base], 'aircraftFactory') ? a.base : null;
  }
  if (a.domain === 'sea') {
    for (const nb of s.map.cells[a.cell].neighbors) {
      const q = s.provinces[nb];
      if (q && q.owner === a.owner && bActive(q, 'shipyard')) return nb;
    }
    return null;
  }
  if (a.embarked || a.carriedBy !== undefined) return null;
  const p = s.provinces[a.cell];
  if (!p || p.owner !== a.owner || !s.map.cells[a.cell].isCity) return null;
  return a.cell;
}

/** Validate that an air army can launch a sortie. */
function launchCheck(s: GameState, a: Army): CommandResult | null {
  if (a.air === 'refueling') return fail('refueling', 'Aircraft are refuelling');
  if (a.air === 'emergency') return fail('emergency', 'Aircraft have no base — rebase them first');
  if (!baseValid(s, a)) return fail('base_disabled', 'Aircraft cannot launch: their base is lost or its airfield is disabled');
  if (a.air === 'grounded' && a.carrier === undefined && !isMissileArmy(a) && !bActive(s.provinces[a.base], 'airfield'))
    return fail('base_disabled', 'Aircraft cannot launch from a destroyed airfield');
  return null;
}

function splitOff(s: GameState, a: Army, units: Unit[]): Army {
  const na = makeArmy(s, a.owner, a.cell, units);
  na.x = a.x;
  na.y = a.y;
  na.domain = a.domain;
  na.embarked = a.embarked;
  na.carriedBy = a.carriedBy;
  na.base = a.base;
  na.carrier = a.carrier;
  na.air = a.air;
  na.airTimer = a.airTimer;
  na.delay = a.delay;
  na.busy = a.busy;
  na.inCombat = a.inCombat;
  na.nextRound = a.nextRound;
  na.lastCombat = a.lastCombat;
  na.stance = a.stance;
  na.landedAt = a.landedAt;
  return na;
}

function strike(s: GameState, a: Army, targetArmy: number | undefined, targetCell: number | undefined): CommandResult {
  const chk = launchCheck(s, a);
  if (chk) return chk;
  if (!hasWarhead(a) && !a.units.some((u) => Object.values(UNITS[u.type].attack).some((v) => v > 0))) return fail('no_attack', 'These aircraft cannot attack');
  if (isMissileArmy(a) && targetArmy !== undefined) {
    // Missiles fly to a fixed point: aim at the target's current province.
    const t = Number.isInteger(targetArmy) ? findArmy(s, targetArmy) : undefined;
    if (!t || !canSeeArmy(s, a.owner, t)) return fail('not_visible', 'Target not visible');
    targetCell = t.cell;
    targetArmy = undefined;
  }
  const home = basePos(s, a)!;
  let tx: number;
  let ty: number;
  if (targetArmy !== undefined) {
    const t = Number.isInteger(targetArmy) ? findArmy(s, targetArmy) : undefined;
    if (!t || !canSeeArmy(s, a.owner, t)) return fail('not_visible', 'Target not visible');
    if (!isAtWar(s, a.owner, t.owner)) return fail('not_at_war', 'You are not at war with them', { nation: t.owner });
    tx = t.x;
    ty = t.y;
  } else if (targetCell !== undefined && validCell(s, targetCell)) {
    const p = s.provinces[targetCell];
    const c = s.map.cells[targetCell];
    const hostileHere = s.armies.some((t) => t.domain !== 'air' && isAtWar(s, a.owner, t.owner) && dist(t.x, t.y, c.x, c.y) < 25 && canSeeArmy(s, a.owner, t));
    if (!(p && isAtWar(s, a.owner, p.owner)) && !hostileHere) return fail('no_target', 'No hostile target there');
    tx = c.x;
    ty = c.y;
  } else return fail('invalid_target', 'Invalid target');
  if (dist(home.x, home.y, tx, ty) > airRange(s, a)) return fail('out_of_range', 'Out of operational range');
  launch(a, { kind: 'airStrike', targetArmy, targetCell: targetArmy === undefined ? targetCell : undefined });
  return OK;
}

export { BUILDINGS, isAllied, friendlyProvince, RES_KEYS };

/** Aircraft moving overland convert into ground transports (unpacked again at a friendly airfield). */
export function packAircraft(a: Army): void {
  a.packed = true;
  a.domain = 'land';
  a.air = undefined;
  a.airTimer = undefined;
  a.carrier = undefined;
  a.order = { kind: 'idle' };
}
