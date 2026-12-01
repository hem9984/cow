import { BUILDINGS, BUILDING_TYPES, buildingCost, buildingTime } from './data/buildings';
import { UNITS, UNIT_TYPES, levelDay, researchCost, upgradeCost, unitMaxHp } from './data/units';
import { GAME_DAY, GAME_HOUR, MAX_CHAT } from './constants';
import { buildingCostFor, canBuild, canRecruit, marketTrade, unitBuildTime, unitCost, primaryBuilding } from './economy';
import { DOCTRINE_IDS, doctrineOf, type DoctrineId } from './data/doctrines';
import { airRange, armyRange, isAirborneLand, rebaseAir } from './military';
import { canSeeArmy } from './vision';
import { findPath } from './path';
import { makeArmy } from './setup';
import { assignSpy, hireSpy, recallSpy } from './espionage';
import { createCoalition, declareWar, leaveCoalition, propose, respond } from './diplomacy';
import type { Army, Command, CommandResult, GameState, Unit, UnitType } from './types';
import { canAfford, currentDay, dist, findArmy, isAllied, isAtWar, missingRes, newId, pay, refund, researchSlots } from './util';
import { RES_NAMES } from './data/terrain';

const fail = (error: string): CommandResult => ({ ok: false, error });
const OK: CommandResult = { ok: true };

function ownArmies(s: GameState, n: number, ids: unknown): Army[] | null {
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > 200) return null;
  const out: Army[] = [];
  for (const id of new Set(ids)) {
    const a = findArmy(s, id as number);
    if (!a || a.owner !== n) return null;
    out.push(a);
  }
  return out;
}

function validCell(s: GameState, c: unknown): c is number {
  return typeof c === 'number' && Number.isInteger(c) && c >= 0 && c < s.map.cells.length;
}

function costText(res: string[]): string {
  return 'Not enough ' + res.map((r) => RES_NAMES[r as keyof typeof RES_NAMES]).join(', ');
}

export function researchAvailable(s: GameState, n: number, unit: UnitType): { ok: boolean; reason?: string; level: number } {
  const nat = s.nations[n];
  const def = UNITS[unit];
  const cur = nat.tech[unit] ?? 0;
  const level = cur + 1;
  if (level > def.maxLevel) return { ok: false, reason: 'Fully researched', level };
  if (nat.research.some((j) => j.unit === unit)) return { ok: false, reason: 'In progress', level };
  const day = levelDay(unit, level);
  if (currentDay(s) < day) return { ok: false, reason: `Available on day ${day}`, level };
  for (const p of def.prereq) if (!(nat.tech[p] ?? 0)) return { ok: false, reason: `Requires ${UNITS[p].name}`, level };
  return { ok: true, level };
}

/** Validates and applies a command issued by `n`. */
export function applyCommand(s: GameState, n: number, cmd: Command): CommandResult {
  if (s.over) return fail('The game is over');
  const nat = s.nations[n];
  if (!nat || !nat.alive) return fail('Your nation has been eliminated');
  if (!cmd || typeof cmd !== 'object') return fail('Bad command');
  try {
    return dispatch(s, n, cmd);
  } catch (e) {
    return fail('Invalid command');
  }
}

function dispatch(s: GameState, n: number, cmd: Command): CommandResult {
  const nat = s.nations[n];
  switch (cmd.type) {
    case 'move': {
      const armies = ownArmies(s, n, cmd.armies);
      if (!armies || !validCell(s, cmd.cell)) return fail('Invalid order');
      let moved = 0;
      let lastErr = 'No route to destination';
      const cache = new Map<string, number[] | null>();
      for (const a of armies) {
        if (a.domain === 'air') {
          lastErr = 'Use patrol, attack or relocate for aircraft';
          continue;
        }
        if (isAirborneLand(a)) continue;
        if (a.domain === 'land' && s.map.cells[cmd.cell].land && !s.provinces[cmd.cell]) continue;
        const key = `${a.cell}:${a.domain}:${a.embarked}:${Math.round(a.x)}:${Math.round(a.y)}`;
        if (!cache.has(key)) cache.set(key, findPath(s, a, cmd.cell));
        const path = cache.get(key);
        if (!path) continue;
        a.path = [...path];
        a.order = path.length ? { kind: 'move' } : { kind: 'idle' };
        moved++;
      }
      return moved ? OK : fail(lastErr);
    }
    case 'attackArmy': {
      const armies = ownArmies(s, n, cmd.armies);
      const t = findArmy(s, cmd.target);
      // Same error whether the target is missing or hidden, so ids can't be probed.
      if (!armies || !t || !canSeeArmy(s, n, t)) return fail('Target not visible');
      if (!isAtWar(s, n, t.owner)) return fail('You are not at war with them');
      let ok = 0;
      const pcache = new Map<string, number[] | null>();
      for (const a of armies) {
        if (a.domain === 'air') {
          const r = strike(s, a, t.id, undefined);
          if (r.ok) ok++;
          continue;
        }
        if (t.domain === 'air') continue;
        const range = armyRange(a);
        if (range > 0 && dist(a.x, a.y, t.x, t.y) <= range) {
          a.path = [];
          a.order = { kind: 'attackArmy', target: t.id };
          ok++;
          continue;
        }
        const key = `${a.cell}:${a.domain}:${a.embarked}`;
        if (!pcache.has(key)) pcache.set(key, findPath(s, a, t.cell));
        const path = pcache.get(key);
        if (!path) continue;
        a.path = [...path];
        a.order = { kind: 'attackArmy', target: t.id };
        ok++;
      }
      return ok ? OK : fail('Cannot reach target');
    }
    case 'stop': {
      const armies = ownArmies(s, n, cmd.armies);
      if (!armies) return fail('Invalid army');
      for (const a of armies) {
        if (a.domain === 'air') {
          a.order = { kind: 'returnBase' };
          continue;
        }
        if (isAirborneLand(a)) continue;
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
    case 'split': {
      const a = findArmy(s, cmd.army);
      if (!a || a.owner !== n) return fail('Invalid army');
      if (!Array.isArray(cmd.units) || !cmd.units.length) return fail('Select units to split off');
      const idx = [...new Set(cmd.units)].filter((i) => Number.isInteger(i) && i >= 0 && i < a.units.length);
      if (!idx.length || idx.length >= a.units.length) return fail('Select some but not all units');
      if (a.domain === 'air' && a.order.kind !== 'idle') return fail('Aircraft must be at base');
      if (isAirborneLand(a)) return fail('Army is in the air');
      const taken: Unit[] = idx.map((i) => a.units[i]);
      a.units = a.units.filter((_, i) => !idx.includes(i));
      splitOff(s, a, taken);
      return OK;
    }
    case 'splitEven': {
      const a = findArmy(s, cmd.army);
      if (!a || a.owner !== n) return fail('Invalid army');
      if (a.units.length < 2) return fail('Need at least two units');
      if (a.domain === 'air' && a.order.kind !== 'idle') return fail('Aircraft must be at base');
      if (isAirborneLand(a)) return fail('Army is in the air');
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
      if (!armies || armies.length < 2) return fail('Select at least two armies');
      const host = armies[0];
      for (const o of armies.slice(1)) {
        if (o.domain !== host.domain) return fail('Cannot merge different unit domains');
        if (o.embarked !== host.embarked) return fail('Cannot merge embarked and landed armies');
        if (host.domain === 'air') {
          if (o.base !== host.base || o.order.kind !== 'idle' || host.order.kind !== 'idle') return fail('Aircraft must be idle at the same airfield');
        } else if (dist(o.x, o.y, host.x, host.y) > 6) return fail('Armies must be at the same location');
        if (isAirborneLand(o) || isAirborneLand(host)) return fail('Army is in the air');
        const nukeH = host.units.some((u) => u.type === 'nuclearMissile');
        const nukeO = o.units.some((u) => u.type === 'nuclearMissile');
        if (nukeH || nukeO) return fail('Nuclear missiles cannot be grouped');
      }
      for (const o of armies.slice(1)) {
        host.units.push(...o.units);
        o.units = [];
      }
      s.armies = s.armies.filter((x) => x.units.length);
      return OK;
    }
    case 'disband': {
      const a = findArmy(s, cmd.army);
      if (!a || a.owner !== n) return fail('Invalid army');
      // Refund a little manpower when disbanding in own territory.
      const p = s.provinces[a.cell];
      if (p && p.owner === n) for (const u of a.units) nat.res.manpower += (UNITS[u.type].cost.manpower ?? 0) * 0.5 * (u.hp / unitMaxHp(u.type, u.level));
      s.armies = s.armies.filter((x) => x !== a);
      return OK;
    }
    case 'upgrade': {
      const a = findArmy(s, cmd.army);
      if (!a || a.owner !== n) return fail('Invalid army');
      if (a.inCombat) return fail('Army is in combat');
      const loc = a.domain === 'air' ? (a.order.kind === 'idle' ? a.base : -1) : a.domain === 'sea' ? -1 : a.cell;
      let p = loc >= 0 ? s.provinces[loc] : null;
      if (a.domain === 'sea') {
        for (const nb of s.map.cells[a.cell].neighbors) {
          const q = s.provinces[nb];
          if (q && q.owner === n && q.buildings.navalBase) p = q;
        }
      }
      if (!p || p.owner !== n) return fail('Must be in your own province (ships next to a naval base)');
      const total: Record<string, number> = {};
      const ups: Unit[] = [];
      for (const u of a.units) {
        const max = nat.tech[u.type] ?? 0;
        if (u.level >= max) continue;
        const req = UNITS[u.type].requires;
        let ok = true;
        for (const [b, l] of Object.entries(req)) if ((p.buildings[b as keyof typeof p.buildings] ?? 0) < (l as number)) ok = false;
        if (!ok) continue;
        ups.push(u);
        const c = upgradeCost(u.type);
        for (const [k, v] of Object.entries(c)) total[k] = (total[k] ?? 0) + (v as number) * (max - u.level);
      }
      if (!ups.length) return fail('No units can be upgraded here');
      const miss = missingRes(nat.res, total);
      if (miss.length) return fail(costText(miss));
      pay(nat.res, total);
      for (const u of ups) {
        const ratio = u.hp / unitMaxHp(u.type, u.level);
        u.level = nat.tech[u.type]!;
        u.hp = unitMaxHp(u.type, u.level) * ratio;
      }
      a.delay = Math.max(a.delay, GAME_HOUR);
      return OK;
    }
    case 'rename': {
      const a = findArmy(s, cmd.army);
      if (!a || a.owner !== n) return fail('Invalid army');
      a.name = String(cmd.name ?? '').replace(/[<>]/g, '').slice(0, 24) || undefined;
      return OK;
    }
    case 'patrol': {
      const a = findArmy(s, cmd.army);
      if (!a || a.owner !== n || a.domain !== 'air') return fail('Select aircraft');
      if (!Number.isFinite(cmd.x) || !Number.isFinite(cmd.y)) return fail('Invalid location');
      if (a.units.some((u) => u.type === 'nuclearMissile')) return fail('Missiles cannot patrol');
      const b = s.map.cells[a.base];
      if (dist(b.x, b.y, cmd.x, cmd.y) > airRange(s, a)) return fail('Out of range');
      a.order = { kind: 'patrol', x: cmd.x, y: cmd.y };
      return OK;
    }
    case 'airStrike': {
      const a = findArmy(s, cmd.army);
      if (!a || a.owner !== n || a.domain !== 'air') return fail('Select aircraft');
      return strike(s, a, cmd.targetArmy, cmd.targetCell);
    }
    case 'relocate': {
      const a = findArmy(s, cmd.army);
      if (!a || a.owner !== n || a.domain !== 'air') return fail('Select aircraft');
      if (!validCell(s, cmd.cell)) return fail('Invalid airfield');
      const p = s.provinces[cmd.cell];
      if (!p || !(p.owner === n || isAllied(s, n, p.owner)) || !p.buildings.airfield) return fail('Target needs a friendly airfield');
      const b = s.map.cells[a.base];
      const c = s.map.cells[cmd.cell];
      const range = a.units.some((u) => u.type === 'nuclearMissile') ? 700 : airRange(s, a) * 2;
      if (dist(a.x, a.y, c.x, c.y) > range && dist(b.x, b.y, c.x, c.y) > range) return fail('Out of range');
      a.order = { kind: 'relocate', cell: cmd.cell };
      return OK;
    }
    case 'returnBase': {
      const a = findArmy(s, cmd.army);
      if (!a || a.owner !== n || a.domain !== 'air') return fail('Select aircraft');
      a.order = { kind: 'returnBase' };
      return OK;
    }
    case 'airdrop': {
      const a = findArmy(s, cmd.army);
      if (!a || a.owner !== n || a.domain !== 'land') return fail('Select paratroopers');
      if (!a.units.every((u) => u.type === 'paratrooper')) return fail('Only pure paratrooper armies can air-drop');
      if (!validCell(s, cmd.cell) || !s.provinces[cmd.cell]) return fail('Invalid drop zone');
      const p = s.provinces[a.cell];
      if (!p || p.owner !== n || !p.buildings.airfield || a.path.length || a.embarked || a.inCombat || a.delay > 0) return fail('Paratroopers must be idle at one of your airfields');
      const c = s.map.cells[cmd.cell];
      if (dist(a.x, a.y, c.x, c.y) > UNITS.paratrooper.airRange) return fail('Out of range');
      if (!canEnterLandProv(s, n, cmd.cell)) return fail('Cannot enter that province');
      a.order = { kind: 'airdrop', cell: cmd.cell };
      return OK;
    }
    case 'nuke': {
      const a = findArmy(s, cmd.army);
      if (!a || a.owner !== n || !a.units.some((u) => u.type === 'nuclearMissile')) return fail('Select a nuclear missile');
      if (!validCell(s, cmd.cell) || !s.provinces[cmd.cell]) return fail('Invalid target');
      const p = s.provinces[cmd.cell]!;
      if (!isAtWar(s, n, p.owner)) return fail('You can only strike nations you are at war with');
      const b = s.map.cells[a.base];
      const c = s.map.cells[cmd.cell];
      if (dist(b.x, b.y, c.x, c.y) > UNITS.nuclearMissile.airRange) return fail('Out of range');
      if (a.units.length > 1) {
        // launch a single missile
        const m = a.units.find((u) => u.type === 'nuclearMissile')!;
        a.units = a.units.filter((u) => u !== m);
        const na = makeArmy(s, n, a.base, [m]);
        na.x = a.x;
        na.y = a.y;
        na.order = { kind: 'nuke', cell: cmd.cell };
      } else a.order = { kind: 'nuke', cell: cmd.cell };
      return OK;
    }
    case 'build': {
      if (!validCell(s, cmd.cell) || !BUILDING_TYPES.includes(cmd.building)) return fail('Invalid building');
      const chk = canBuild(s, n, cmd.cell, cmd.building);
      if (!chk.ok) return fail(chk.reason!);
      const cost = buildingCostFor(s, n, cmd.building, chk.level);
      const miss = missingRes(nat.res, cost);
      if (miss.length) return fail(costText(miss));
      pay(nat.res, cost);
      const t = Math.round(buildingTime(cmd.building, chk.level) * GAME_HOUR);
      s.provinces[cmd.cell]!.construction = { building: cmd.building, level: chk.level, remaining: t, total: t };
      return OK;
    }
    case 'cancelBuild': {
      if (!validCell(s, cmd.cell)) return fail('Invalid province');
      const p = s.provinces[cmd.cell];
      if (!p || p.owner !== n || !p.construction) return fail('Nothing to cancel');
      refund(nat.res, buildingCostFor(s, n, p.construction.building, p.construction.level), 0.8);
      p.construction = null;
      return OK;
    }
    case 'demolish': {
      if (!validCell(s, cmd.cell) || !BUILDING_TYPES.includes(cmd.building)) return fail('Invalid building');
      const p = s.provinces[cmd.cell];
      if (!p || p.owner !== n || !p.buildings[cmd.building]) return fail('Nothing to demolish');
      if (p.construction?.building === cmd.building) return fail('That building is being upgraded');
      p.buildings[cmd.building]! -= 1;
      if (!p.buildings[cmd.building]) delete p.buildings[cmd.building];
      if (cmd.building === 'airfield' && !p.buildings.airfield) for (const a of s.armies) if (a.domain === 'air' && a.base === cmd.cell && a.owner === n) rebaseAir(s, a);
      return OK;
    }
    case 'recruit': {
      if (!validCell(s, cmd.cell) || !UNIT_TYPES.includes(cmd.unit)) return fail('Invalid unit');
      const count = Math.max(1, Math.min(10, Math.floor(Number(cmd.count) || 1)));
      const chk = canRecruit(s, n, cmd.cell, cmd.unit);
      if (!chk.ok) return fail(chk.reason!);
      const p = s.provinces[cmd.cell]!;
      const room = 10 - p.queue.length;
      const k = Math.min(count, room);
      const cost = unitCost(s, n, cmd.unit);
      let made = 0;
      for (let i = 0; i < k; i++) {
        if (!canAfford(nat.res, cost)) break;
        pay(nat.res, cost);
        const t = unitBuildTime(s, cmd.cell, cmd.unit);
        p.queue.push({ unit: cmd.unit, level: nat.tech[cmd.unit]!, remaining: t, total: t });
        made++;
      }
      if (!made) return fail(costText(missingRes(nat.res, cost)));
      return OK;
    }
    case 'cancelRecruit': {
      if (!validCell(s, cmd.cell)) return fail('Invalid province');
      const p = s.provinces[cmd.cell];
      if (!p || p.owner !== n) return fail('Not your province');
      if (!Number.isInteger(cmd.index)) return fail('Nothing to cancel');
      const item = p.queue[cmd.index];
      if (!item) return fail('Nothing to cancel');
      p.queue.splice(cmd.index, 1);
      refund(nat.res, unitCost(s, n, item.unit), 0.9);
      return OK;
    }
    case 'research': {
      if (!UNIT_TYPES.includes(cmd.unit)) return fail('Invalid research');
      const chk = researchAvailable(s, n, cmd.unit);
      if (!chk.ok) return fail(chk.reason!);
      if (nat.research.length >= researchSlots(s)) return fail('All research slots are busy');
      const rc = researchCost(cmd.unit, chk.level);
      const miss = missingRes(nat.res, rc.cost);
      if (miss.length) return fail(costText(miss));
      pay(nat.res, rc.cost);
      const t = Math.round(rc.time * GAME_HOUR * (doctrineOf(nat)?.research ?? 1));
      nat.research.push({ unit: cmd.unit, level: chk.level, remaining: t, total: t });
      return OK;
    }
    case 'cancelResearch': {
      if (!Number.isInteger(cmd.index)) return fail('Nothing to cancel');
      const j = nat.research[cmd.index];
      if (!j) return fail('Nothing to cancel');
      nat.research.splice(cmd.index, 1);
      refund(nat.res, researchCost(j.unit, j.level).cost, 0.8);
      return OK;
    }
    case 'declareWar':
      if (!Number.isInteger(cmd.target) || !s.nations[cmd.target]) return fail('Invalid nation');
      return declareWar(s, n, cmd.target);
    case 'propose':
      if (!Number.isInteger(cmd.to) || !s.nations[cmd.to]) return fail('Invalid nation');
      return propose(s, n, cmd.to, cmd.kind, cmd.trade);
    case 'respond':
      return respond(s, n, cmd.proposal, !!cmd.accept);
    case 'revoke': {
      if (!Number.isInteger(cmd.target) || !s.nations[cmd.target] || cmd.target === n) return fail('Invalid nation');
      if (cmd.kind === 'rightOfWay') s.rightOfWay[n][cmd.target] = false;
      else if (cmd.kind === 'sharedVision') s.sharedVision[n][cmd.target] = false;
      else return fail('Invalid treaty');
      return OK;
    }
    case 'createCoalition':
      return createCoalition(s, n, String(cmd.name ?? ''));
    case 'leaveCoalition':
      return leaveCoalition(s, n);
    case 'marketBuy':
    case 'marketSell': {
      if (!['food', 'goods', 'metal', 'oil', 'rare', 'manpower'].includes(cmd.res)) return fail('Invalid resource');
      return marketTrade(s, n, cmd.res, Number(cmd.amount), cmd.type === 'marketBuy');
    }
    case 'hireSpy':
      return hireSpy(s, n);
    case 'spyAssign':
      if (!validCell(s, cmd.cell)) return fail('Invalid province');
      return assignSpy(s, n, cmd.spy, cmd.cell, cmd.mission);
    case 'spyRecall':
      return recallSpy(s, n, cmd.spy);
    case 'setDoctrine': {
      if (!DOCTRINE_IDS.includes(cmd.doctrine as DoctrineId)) return fail('Unknown doctrine');
      if (s.tick >= GAME_DAY) return fail('Doctrines can only be changed on day 1');
      nat.doctrine = cmd.doctrine as DoctrineId;
      return OK;
    }
    case 'chat': {
      if (typeof cmd.text !== 'string') return fail('Empty message');
      const text = cmd.text.replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 300);
      if (!text) return fail('Empty message');
      const to = Number.isInteger(cmd.to) && s.nations[cmd.to] ? cmd.to : -1;
      s.chat.push({ id: newId(s), tick: s.tick, from: n, to, text });
      if (s.chat.length > MAX_CHAT) s.chat.splice(0, s.chat.length - MAX_CHAT);
      return OK;
    }
    default:
      return fail('Unknown command');
  }
}

function canEnterLandProv(s: GameState, n: number, cell: number): boolean {
  const p = s.provinces[cell];
  if (!p) return false;
  return p.owner === n || p.owner < 0 || isAllied(s, n, p.owner) || s.rightOfWay[p.owner][n] || isAtWar(s, n, p.owner);
}

function splitOff(s: GameState, a: Army, units: Unit[]): Army {
  const na = makeArmy(s, a.owner, a.cell, units);
  na.x = a.x;
  na.y = a.y;
  na.domain = a.domain;
  na.embarked = a.embarked;
  na.base = a.base;
  na.delay = a.delay;
  na.inCombat = a.inCombat;
  na.nextRound = a.nextRound;
  na.lastCombat = a.lastCombat;
  return na;
}

function strike(s: GameState, a: Army, targetArmy: number | undefined, targetCell: number | undefined): CommandResult {
  if (a.units.some((u) => u.type === 'nuclearMissile')) return fail('Use the nuclear strike order');
  const b = s.map.cells[a.base];
  let tx: number;
  let ty: number;
  if (targetArmy !== undefined) {
    const t = findArmy(s, targetArmy);
    if (!t || !canSeeArmy(s, a.owner, t)) return fail('Target not visible');
    if (!isAtWar(s, a.owner, t.owner)) return fail('You are not at war with them');
    tx = t.x;
    ty = t.y;
  } else if (targetCell !== undefined && validCell(s, targetCell)) {
    const p = s.provinces[targetCell];
    const c = s.map.cells[targetCell];
    if (p && !isAtWar(s, a.owner, p.owner) && !s.armies.some((t) => isAtWar(s, a.owner, t.owner) && dist(t.x, t.y, c.x, c.y) < 20))
      return fail('No hostile target there');
    tx = c.x;
    ty = c.y;
  } else return fail('Invalid target');
  if (dist(b.x, b.y, tx, ty) > airRange(s, a)) return fail('Out of range');
  a.order = { kind: 'airStrike', targetArmy, targetCell: targetArmy === undefined ? targetCell : undefined, struck: false };
  return OK;
}

export { primaryBuilding, BUILDINGS };
