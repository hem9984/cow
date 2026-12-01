// Economy and military production (spec 09–11).

import { BASE_SECOND, GAME_DAY, GAME_HOUR, REFUND_RATE } from './constants';
import { BUILDINGS, buildingCost, buildingMaxHp, buildingTime } from './data/buildings';
import { doctrineOf } from './data/doctrines';
import { RESEARCH_BY_ID, bonusLevel, researchTicks, techFromDone, type ResearchNode } from './data/research';
import { BASE_MANPOWER, BASE_MONEY, BASE_PRODUCTION } from './data/terrain';
import { UNITS, unitCostAt } from './data/units';
import { airfieldCapacity, aircraftAt } from './air';
import { makeArmy, makeUnit, BASE_PRICES } from './setup';
import { stateRandom } from './rng';
import type { BuildingType, GameState, Nation, Province, Resources, ResKey, UnitType } from './types';
import { RES_KEYS } from './types';
import { addEvent, bActive, bCondition, bEff, bHp, bLevel, clamp, currentDay, dist, emptyRes, isAtWar, newId, scaleRes } from './util';

const INCOME_STEP = 15; // ticks between income applications

/** Daily output of a province: base yield × morale × industry × occupation. */
export function provinceOutput(s: GameState, p: Province): Resources {
  const out = emptyRes();
  if (p.owner < 0) return out;
  const nat = s.nations[p.owner];
  const c = s.map.cells[p.id];
  const moraleF = clamp(p.morale / 100, 0.05, 1);
  const occupation = p.core === p.owner ? 1 : 0.3;
  const industry = (1 + 0.2 * bEff(p, 'industry') + 0.05 * bEff(p, 'transport')) * (1 + 0.05 * bonusLevel(nat, 'output'));
  const doc = s.settings.features.doctrines ? doctrineOf(nat) : null;
  const f = moraleF * occupation * (doc?.production ?? 1);
  out[c.resource] += (c.isCity ? BASE_PRODUCTION.city : BASE_PRODUCTION.rural) * f * industry;
  const isCap = nat.capital === p.id;
  out.money += (isCap ? BASE_MONEY.capital : c.isCity ? BASE_MONEY.city : BASE_MONEY.rural) * f * industry;
  out.manpower += (c.isCity ? BASE_MANPOWER.city : BASE_MANPOWER.rural) * moraleF * occupation * (1 + 0.25 * bEff(p, 'recruitment')) * (doc?.manpower ?? 1);
  if (c.isCity) out.goods += 30 * f * industry; // cities always produce some goods
  out.food += (c.isCity ? 30 : 14) * f; // subsistence farming everywhere
  return out;
}

/** Daily upkeep for all of a nation's units. */
export function nationUpkeep(s: GameState, n: number): Resources {
  const out = emptyRes();
  for (const a of s.armies) {
    if (a.owner !== n) continue;
    for (const u of a.units) {
      const up = UNITS[u.type].upkeep;
      for (const k of Object.keys(up) as ResKey[]) out[k] += up[k]!;
    }
  }
  return out;
}

export function nationIncome(s: GameState, n: number): Resources {
  const out = emptyRes();
  for (const p of s.provinces) {
    if (!p || p.owner !== n) continue;
    const o = provinceOutput(s, p);
    for (const k of RES_KEYS) out[k] += o[k];
  }
  return out;
}

/** Income and expenditure breakdown for the UI. */
export function incomeBreakdown(s: GameState, n: number): { income: Resources; upkeep: Resources; net: Resources; byProvince: { id: number; out: Resources }[] } {
  const income = emptyRes();
  const byProvince: { id: number; out: Resources }[] = [];
  for (const p of s.provinces) {
    if (!p || p.owner !== n) continue;
    const o = provinceOutput(s, p);
    byProvince.push({ id: p.id, out: o });
    for (const k of RES_KEYS) income[k] += o[k];
  }
  const upkeep = nationUpkeep(s, n);
  const net = emptyRes();
  for (const k of RES_KEYS) net[k] = income[k] - upkeep[k];
  return { income, upkeep, net, byProvince };
}

/**
 * Income tick: balances never go negative and resources are never created
 * from nothing. Upkeep that cannot be paid is skipped and the resource is
 * flagged as a shortage, which applies a readiness penalty in combat.
 */
function applyIncome(s: GameState): void {
  if (s.tick % INCOME_STEP !== 0) return;
  const frac = INCOME_STEP / GAME_DAY;
  for (const nat of s.nations) {
    if (!nat.alive) continue;
    const inc = nationIncome(s, nat.id);
    const up = nationUpkeep(s, nat.id);
    const short: ResKey[] = [];
    for (const k of RES_KEYS) {
      const gain = inc[k] * frac;
      const cost = up[k] * frac;
      const available = nat.res[k] + gain;
      if (cost > available + 1e-9) {
        short.push(k);
        nat.res[k] = 0; // pay what we can; the rest of the upkeep is paused
      } else nat.res[k] = available - cost;
    }
    nat.shortage = short;
  }
}

// ---------------------------------------------------------------------------
// Morale & insurgency

export function moraleTarget(s: GameState, p: Province): number {
  if (p.owner < 0) return 50;
  const nat = s.nations[p.owner];
  const c = s.map.cells[p.id];
  let t = p.core === p.owner ? 72 : 45;
  t += 6 * bEff(p, 'propaganda');
  if (nat.capital === p.id) t += 15;
  const cap = s.map.cells[nat.capital];
  t -= Math.min(20, dist(c.x, c.y, cap.x, cap.y) / 30);
  let wars = 0;
  for (let i = 0; i < s.nations.length; i++) if (i !== p.owner && s.nations[i].alive && s.relations[p.owner][i] === 'war') wars++;
  t -= Math.min(12, wars * 3);
  if (nat.shortage.includes('food')) t -= 15;
  if (s.tick - p.capturedAt < GAME_DAY) t -= 10;
  if (nat.capital !== nat.originalCapital) t -= 5;
  return clamp(t, 5, 100);
}

function updateMorale(s: GameState): void {
  if (s.tick % GAME_HOUR !== 0) return;
  const threatened = new Set<number>();
  for (const a of s.armies) {
    if (a.domain !== 'land' || a.embarked) continue;
    const p = s.provinces[a.cell];
    if (p && isAtWar(s, a.owner, p.owner)) threatened.add(p.id);
  }
  for (const p of s.provinces) {
    if (!p || p.owner < 0) continue;
    let target = moraleTarget(s, p);
    if (threatened.has(p.id)) target -= 10;
    const diff = target - p.morale;
    p.morale = clamp(p.morale + clamp(diff, -2, 2), 0, 100);
  }
}

function insurgency(s: GameState): void {
  if (!s.settings.features.insurgency || s.tick % GAME_HOUR !== 0) return;
  for (const p of s.provinces) {
    if (!p || p.owner < 0 || p.morale >= 30) continue;
    const nat = s.nations[p.owner];
    if (nat.capital === p.id) continue;
    const c = s.map.cells[p.id];
    const garrison = s.armies.some((a) => a.owner === p.owner && a.domain === 'land' && dist(a.x, a.y, c.x, c.y) < 12);
    if (garrison) continue;
    if (s.armies.some((a) => a.owner < 0 && a.cell === p.id)) continue;
    const chance = ((30 - p.morale) / 30) * 0.04;
    if (stateRandom(s) < chance) {
      const units = [makeUnit('militia'), makeUnit('militia')];
      if (c.isCity) units.push(makeUnit('militia'), makeUnit('infantry'));
      makeArmy(s, -1, p.id, units);
      addEvent(s, 'revolt', `Insurgents have risen up in ${c.name}!`, [p.owner], p.id);
    }
  }
}

// ---------------------------------------------------------------------------
// Construction

export interface BuildCheck {
  ok: boolean;
  code?: string;
  reason?: string;
  level: number;
}

export function canBuild(s: GameState, nation: number, cell: number, b: BuildingType): BuildCheck {
  const p = s.provinces[cell];
  const c = s.map.cells[cell];
  const def = BUILDINGS[b];
  if (!def) return { ok: false, code: 'invalid', reason: 'Unknown building', level: 0 };
  if (!p || p.owner !== nation) return { ok: false, code: 'not_owner', reason: 'Not your province', level: 0 };
  const level = (p.buildings[b] ?? 0) + 1;
  if (p.construction) return { ok: false, code: 'slot_busy', reason: 'Construction slot busy (one per province)', level };
  const max = c.isCity ? def.maxLevel : def.maxLevelRural;
  if (max === 0) return { ok: false, code: 'city_only', reason: 'Cities only', level };
  if (level > max) return { ok: false, code: 'max_level', reason: c.isCity ? 'Maximum level' : 'Maximum level outside cities', level };
  if (def.coastalOnly && !c.coastal) return { ok: false, code: 'coastal_only', reason: 'Coastal provinces only', level };
  for (const [rb, rl] of Object.entries(def.requires ?? {}) as [BuildingType, number][]) {
    if (bLevel(p, rb) < rl) return { ok: false, code: 'requires', reason: `Requires ${BUILDINGS[rb].name} level ${rl}`, level };
  }
  if (p.owner !== p.core && (b === 'industry' || b === 'recruitment') && level > 1) return { ok: false, code: 'occupied', reason: 'Occupied provinces: level 1 only', level };
  if (b === 'secretLab' && !s.settings.features.secretWeapons) return { ok: false, code: 'disabled', reason: 'Secret weapons are disabled in this match', level };
  if (bCondition(p, b) > 0 && bCondition(p, b) < 0.75) return { ok: false, code: 'damaged', reason: 'Repair the building before upgrading', level };
  return { ok: true, level };
}

/** Building cost for a nation, after doctrine modifiers. */
export function buildingCostFor(s: GameState, n: number, b: BuildingType, level: number): Partial<Resources> {
  const base = buildingCost(b, level);
  const m = s.settings.features.doctrines ? doctrineOf(s.nations[n])?.buildingCost?.[b] ?? 1 : 1;
  return m === 1 ? base : scaleRes(base, m);
}

function constructionMult(s: GameState, n: number): number {
  return 1 - 0.1 * bonusLevel(s.nations[n], 'construction');
}

/** Construction duration in ticks. */
export function buildTicks(s: GameState, n: number, b: BuildingType, level: number): number {
  return Math.round(buildingTime(b, level) * BASE_SECOND * constructionMult(s, n));
}

/** Repair: cost and time scale with missing HP (half of the level's build cost/time when fully destroyed). */
export function repairQuote(s: GameState, n: number, p: Province, b: BuildingType): { cost: Partial<Resources>; ticks: number; missing: number } | null {
  const lvl = p.buildings[b] ?? 0;
  if (!lvl) return null;
  const max = buildingMaxHp(b, lvl);
  const missing = 1 - bHp(p, b) / max;
  if (missing <= 0.01) return null;
  return {
    cost: scaleRes(buildingCostFor(s, n, b, lvl), 0.5 * missing),
    ticks: Math.max(GAME_HOUR / 3, Math.round(buildTicks(s, n, b, lvl) * 0.5 * missing)),
    missing,
  };
}

function stepConstruction(s: GameState): void {
  // Engineers in friendly provinces speed up work there.
  const engineers = new Set<number>();
  for (const a of s.armies) if (a.domain === 'land' && a.owner >= 0 && a.units.some((u) => UNITS[u.type].engineer)) engineers.add(a.cell);
  for (const p of s.provinces) {
    if (!p || p.owner < 0) continue;
    if (p.construction) {
      const k = p.construction;
      k.remaining -= engineers.has(p.id) ? 1.25 : 1;
      if (k.remaining <= 0) {
        const b = k.building;
        const name = s.map.cells[p.id].name;
        if (k.kind === 'repair') {
          delete p.bhp[b];
          addEvent(s, 'construction', `${BUILDINGS[b].name} repaired in ${name}.`, [p.owner], p.id);
        } else {
          p.buildings[b] = k.level;
          delete p.bhp[b];
          addEvent(s, 'construction', `${BUILDINGS[b].name} (level ${k.level}) completed in ${name}.`, [p.owner], p.id);
        }
        p.construction = null;
      }
    }
    if (p.queue.length) stepProduction(s, p);
  }
}

// ---------------------------------------------------------------------------
// Production: one production slot per facility in each province.

export interface RecruitCheck {
  ok: boolean;
  code?: string;
  reason?: string;
}

export function unitCost(s: GameState, n: number, type: UnitType, level?: number): Partial<Resources> {
  const nat = s.nations[n];
  const lvl = level ?? Math.max(1, nat?.tech[type] ?? 1);
  const base = unitCostAt(type, lvl);
  const m = s.settings.features.doctrines ? doctrineOf(nat)?.cost?.[UNITS[type].category] ?? 1 : 1;
  return m === 1 ? base : scaleRes(base, m);
}

/** Production time in ticks at a province (faster with facility levels above the requirement). */
export function unitBuildTime(s: GameState, cell: number, type: UnitType): number {
  const p = s.provinces[cell]!;
  const d = UNITS[type];
  const extra = Math.max(0, bEff(p, d.facility) - d.facilityLevel);
  const doc = s.settings.features.doctrines ? doctrineOf(s.nations[p.owner]) : null;
  const dm = doc?.buildTime?.[d.category] ?? 1;
  return Math.round(d.time * BASE_SECOND * Math.max(0.5, 1 - 0.1 * extra) * dm);
}

export function canRecruit(s: GameState, nation: number, cell: number, type: UnitType): RecruitCheck {
  const p = s.provinces[cell];
  const c = s.map.cells[cell];
  const def = UNITS[type];
  if (!def) return { ok: false, code: 'invalid', reason: 'Unknown unit' };
  if (!p || p.owner !== nation) return { ok: false, code: 'not_owner', reason: 'Not your province' };
  const nat = s.nations[nation];
  if ((nat.tech[type] ?? 0) <= 0) return { ok: false, code: 'not_researched', reason: 'Not researched' };
  const fl = bLevel(p, def.facility);
  if (fl < def.facilityLevel) return { ok: false, code: 'facility', reason: `Requires ${BUILDINGS[def.facility].name} level ${def.facilityLevel}` };
  if (!bActive(p, def.facility)) return { ok: false, code: 'facility_disabled', reason: `${BUILDINGS[def.facility].name} is disabled — repair it first` };
  if (def.domain === 'sea' && !c.coastal) return { ok: false, code: 'coastal', reason: 'Coastal province required' };
  if (def.facility === 'secretLab' && !s.settings.features.secretWeapons) return { ok: false, code: 'disabled', reason: 'Secret weapons are disabled in this match' };
  if (def.domain === 'air' && !def.missile) {
    if (!bActive(p, 'airfield')) return { ok: false, code: 'airfield', reason: 'Requires an active airfield in the province' };
    const queued = p.queue.filter((q) => UNITS[q.unit].domain === 'air').length;
    if (aircraftAt(s, cell) + queued + 1 > airfieldCapacity(s, cell)) return { ok: false, code: 'capacity', reason: 'Airfield capacity reached — expand the airfield or rebase aircraft' };
  }
  if (p.queue.filter((q) => q.facility === def.facility).length >= 10) return { ok: false, code: 'queue_full', reason: 'Queue full' };
  return { ok: true };
}

function stepProduction(s: GameState, p: Province): void {
  const progressed = new Set<BuildingType>();
  const done: number[] = [];
  for (const item of p.queue) {
    if (progressed.has(item.facility)) continue;
    progressed.add(item.facility);
    // Disabled facilities stop production.
    if (!bActive(p, item.facility)) continue;
    item.remaining -= 1;
    if (item.remaining <= 0) done.push(item.id);
  }
  if (!done.length) return;
  for (const id of done) {
    const idx = p.queue.findIndex((q) => q.id === id);
    const item = p.queue[idx];
    p.queue.splice(idx, 1);
    spawnUnit(s, p.owner, p.id, item.unit, item.level);
  }
}

export function spawnUnit(s: GameState, owner: number, cell: number, type: UnitType, level: number): void {
  const def = UNITS[type];
  const c = s.map.cells[cell];
  const unit = makeUnit(type, level);
  let spawnCell = cell;
  if (def.domain === 'sea') {
    const sea = c.links.find((n) => !s.map.cells[n].land) ?? c.neighbors.find((n) => !s.map.cells[n].land);
    if (sea === undefined) return;
    spawnCell = sea;
  }
  const sc = s.map.cells[spawnCell];
  const existing = s.armies.find(
    (a) =>
      a.owner === owner &&
      a.domain === def.domain &&
      !a.path.length &&
      !a.inCombat &&
      a.order.kind === 'idle' &&
      !a.embarked &&
      a.carriedBy === undefined &&
      a.delay <= 0 &&
      (def.domain === 'air' ? a.base === cell && a.carrier === undefined && a.air === 'grounded' : a.x === sc.x && a.y === sc.y),
  );
  if (existing) existing.units.push(unit);
  else makeArmy(s, owner, spawnCell, [unit]);
  s.nations[owner].stats.unitsBuilt++;
  addEvent(s, 'built', `${def.name} (L${level}) ready in ${c.name}.`, [owner], cell);
}

// ---------------------------------------------------------------------------
// Research

export interface ResearchCheck {
  ok: boolean;
  code?: string;
  reason?: string;
  node?: ResearchNode;
}

export function researchAvailable(s: GameState, n: number, id: string): ResearchCheck {
  const nat = s.nations[n];
  const node = RESEARCH_BY_ID[id];
  if (!node) return { ok: false, code: 'invalid', reason: 'Unknown research' };
  if (nat.done.includes(id)) return { ok: false, code: 'done', reason: 'Already researched', node };
  if (nat.research.some((j) => j.node === id)) return { ok: false, code: 'in_progress', reason: 'Already in progress', node };
  if (node.unlocks.unit && UNITS[node.unlocks.unit].facility === 'secretLab' && !s.settings.features.secretWeapons) return { ok: false, code: 'disabled', reason: 'Secret weapons are disabled in this match', node };
  if (currentDay(s) < node.day) return { ok: false, code: 'too_early', reason: `Available on day ${node.day}`, node };
  for (const p of node.prereqs) {
    if (!nat.done.includes(p)) return { ok: false, code: 'prereq', reason: `Requires ${RESEARCH_BY_ID[p]?.name ?? p}`, node };
  }
  return { ok: true, node };
}

export function researchDuration(s: GameState, n: number, node: ResearchNode): number {
  const doc = s.settings.features.doctrines ? doctrineOf(s.nations[n]) : null;
  return researchTicks(node, doc?.research ?? 1);
}

function stepResearch(s: GameState): void {
  for (const nat of s.nations) {
    if (!nat.alive || !nat.research.length) continue;
    for (const job of nat.research) job.remaining -= 1;
    const done = nat.research.filter((j) => j.remaining <= 0);
    if (!done.length) continue;
    nat.research = nat.research.filter((j) => j.remaining > 0);
    for (const j of done) {
      if (!nat.done.includes(j.node)) nat.done.push(j.node);
      addEvent(s, 'research', `Research complete: ${RESEARCH_BY_ID[j.node]?.name ?? j.node}.`, [nat.id]);
    }
    nat.tech = techFromDone(nat.done);
  }
}

/** Refund for cancelling a job: configurable share of the unspent value. */
export function refundFor(paid: Partial<Resources>, remaining: number, total: number): Partial<Resources> {
  const unspent = total > 0 ? clamp(remaining / total, 0, 1) : 1;
  return scaleRes(paid, REFUND_RATE * unspent);
}

// ---------------------------------------------------------------------------
// Market (optional feature)

export type TradeRes = Exclude<ResKey, 'money'>;
export const TRADE_RES: TradeRes[] = ['food', 'manpower', 'steel', 'oil', 'goods'];

export function buyPrice(s: GameState, r: TradeRes): number {
  return s.market.price[r] * 1.15;
}
export function sellPrice(s: GameState, r: TradeRes): number {
  return s.market.price[r] * 0.85;
}

/** Market depth: trading this many units moves the price by a factor of e. */
export const MARKET_DEPTH = 20000;
const PRICE_MIN = 0.25;
const PRICE_MAX = 5;

/**
 * Prices follow exp(net volume / depth), and every trade is charged the integral
 * of the price curve plus a spread, so round trips always lose money regardless
 * of how orders are split up.
 */
export function marketQuote(s: GameState, r: TradeRes, amount: number, buy: boolean): { total: number; newPrice: number; max: number } {
  const p = s.market.price[r];
  const base = BASE_PRICES[r];
  const max = Math.max(0, Math.floor(MARKET_DEPTH * (buy ? Math.log((base * PRICE_MAX) / p) : Math.log(p / (base * PRICE_MIN)))));
  const newPrice = p * Math.exp(((buy ? 1 : -1) * amount) / MARKET_DEPTH);
  const integral = MARKET_DEPTH * Math.abs(newPrice - p);
  return { total: integral * (buy ? 1.15 : 0.85), newPrice, max };
}

export function marketTrade(s: GameState, nation: number, r: TradeRes, amount: number, buy: boolean): { ok: boolean; code?: string; error?: string } {
  const nat = s.nations[nation];
  amount = Math.floor(amount);
  if (!(amount > 0) || amount > 100000) return { ok: false, code: 'invalid_amount', error: 'Invalid amount' };
  const q = marketQuote(s, r, amount, buy);
  if (amount > q.max) return { ok: false, code: 'market_depth', error: q.max > 0 ? `The market can only absorb ${q.max} right now` : 'The market cannot absorb more right now' };
  if (buy) {
    if (nat.res.money < q.total) return { ok: false, code: 'insufficient', error: 'Not enough money' };
    nat.res.money -= q.total;
    nat.res[r] += amount;
  } else {
    if (nat.res[r] < amount) return { ok: false, code: 'insufficient', error: 'Not enough ' + r };
    nat.res[r] -= amount;
    nat.res.money += q.total;
  }
  s.market.price[r] = q.newPrice;
  return { ok: true };
}

function marketDrift(s: GameState): void {
  if (s.tick % GAME_HOUR !== 0) return;
  for (const r of TRADE_RES) {
    const base = BASE_PRICES[r];
    const noise = (stateRandom(s) - 0.5) * 0.02 * base;
    s.market.price[r] = clamp(s.market.price[r] + (base - s.market.price[r]) * 0.05 + noise, base * PRICE_MIN, base * PRICE_MAX);
  }
}

export function stepEconomy(s: GameState): void {
  applyIncome(s);
  updateMorale(s);
  insurgency(s);
  stepConstruction(s);
  stepResearch(s);
  marketDrift(s);
}

export function nationOf(s: GameState, n: number): Nation | undefined {
  return s.nations[n];
}

export { newId, buildingCost };
