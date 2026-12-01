import { GAME_DAY, GAME_HOUR } from './constants';
import { BUILDINGS, NUCLEAR_FACILITY_DAY, buildingCost } from './data/buildings';
import { doctrineOf } from './data/doctrines';
import { BASE_MANPOWER, BASE_MONEY, BASE_PRODUCTION } from './data/terrain';
import { UNITS, levelMult, unitMaxHp } from './data/units';
import { makeArmy, makeUnit, BASE_PRICES } from './setup';
import { stateRandom } from './rng';
import type { BuildingType, GameState, Nation, Province, Resources, ResKey, UnitType } from './types';
import { RES_KEYS } from './types';
import { addEvent, clamp, dist, emptyRes, isAllied, isAtWar, currentDay } from './util';

const INCOME_STEP = 15; // ticks between income applications

export function difficultyEconMult(n: Nation): number {
  if (!n.ai || n.player) return 1;
  return n.difficulty === 'easy' ? 0.8 : n.difficulty === 'hard' ? 1.25 : 1;
}

/** Daily output of a province. */
export function provinceOutput(s: GameState, p: Province): Resources {
  const out = emptyRes();
  if (p.owner < 0) return out;
  const nat = s.nations[p.owner];
  const c = s.map.cells[p.id];
  const moraleF = clamp(p.morale / 100, 0.05, 1);
  const coreF = p.core === p.owner ? 1 : 0.3;
  const ind = 1 + 0.2 * (p.buildings.industry ?? 0) + 0.05 * (p.buildings.railway ?? 0);
  const dm = difficultyEconMult(nat);
  const doc = doctrineOf(nat);
  const f = moraleF * coreF * dm * (doc?.production ?? 1);
  out[c.resource] += (c.isCity ? BASE_PRODUCTION.city : BASE_PRODUCTION.rural) * f * ind;
  const isCap = nat.capital === p.id;
  out.money += (isCap ? BASE_MONEY.capital : c.isCity ? BASE_MONEY.city : BASE_MONEY.rural) * f * ind;
  out.manpower += ((c.isCity ? BASE_MANPOWER.city : BASE_MANPOWER.rural) * f * (1 + 0.25 * (p.buildings.recruitment ?? 0)) * (doc?.manpower ?? 1)) / (doc?.production ?? 1);
  if (c.isCity) out.goods += 25 * f * ind; // cities always produce some goods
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
      for (const k of Object.keys(up) as ResKey[]) out[k] += up[k]! * (k === 'food' ? 0.75 : 1);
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

function applyIncome(s: GameState): void {
  if (s.tick % INCOME_STEP !== 0) return;
  const frac = INCOME_STEP / GAME_DAY;
  for (const nat of s.nations) {
    if (!nat.alive) continue;
    const inc = nationIncome(s, nat.id);
    const up = nationUpkeep(s, nat.id);
    const short: ResKey[] = [];
    for (const k of RES_KEYS) {
      nat.res[k] += (inc[k] - up[k]) * frac;
      if (nat.res[k] < 0) {
        nat.res[k] = 0;
        if (up[k] > inc[k]) short.push(k);
      }
    }
    nat.shortage = short;
  }
}

function attrition(s: GameState): void {
  if (s.tick % GAME_HOUR !== 0) return;
  for (const a of s.armies) {
    if (a.owner < 0) continue;
    const nat = s.nations[a.owner];
    if (!nat.shortage.length) continue;
    for (const u of a.units) {
      const up = UNITS[u.type].upkeep;
      if (nat.shortage.some((k) => (up[k] ?? 0) > 0)) u.hp -= unitMaxHp(u.type, u.level) * 0.02;
    }
    a.units = a.units.filter((u) => u.hp > 0);
  }
}

// ---------------------------------------------------------------------------
// Morale & insurgency

export function moraleTarget(s: GameState, p: Province): number {
  if (p.owner < 0) return 50;
  const nat = s.nations[p.owner];
  const c = s.map.cells[p.id];
  let t = p.core === p.owner ? 72 : 45;
  t += 6 * (p.buildings.propaganda ?? 0);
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
  // Enemy presence lowers morale.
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
  if (s.tick % GAME_HOUR !== 0) return;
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
// Construction, production and research

export interface BuildCheck {
  ok: boolean;
  reason?: string;
  level: number;
}

export function canBuild(s: GameState, nation: number, cell: number, b: BuildingType): BuildCheck {
  const p = s.provinces[cell];
  const c = s.map.cells[cell];
  const def = BUILDINGS[b];
  if (!p || p.owner !== nation) return { ok: false, reason: 'Not your province', level: 0 };
  const level = (p.buildings[b] ?? 0) + 1;
  if (p.construction) return { ok: false, reason: 'Already constructing', level };
  const max = c.isCity ? def.maxLevel : def.maxLevelRural;
  if (max === 0) return { ok: false, reason: 'Cities only', level };
  if (level > max) return { ok: false, reason: c.isCity ? 'Max level' : 'Max level (city required for more)', level };
  if (def.coastalOnly && !c.coastal) return { ok: false, reason: 'Coastal provinces only', level };
  if (b === 'nuclearFacility') {
    if (currentDay(s) < NUCLEAR_FACILITY_DAY) return { ok: false, reason: `Available from day ${NUCLEAR_FACILITY_DAY}`, level };
    if (p.core !== nation) return { ok: false, reason: 'Core provinces only', level };
  }
  if (p.owner !== p.core && (b === 'industry' || b === 'recruitment')) {
    if (level > 1) return { ok: false, reason: 'Occupied provinces: level 1 only', level };
  }
  return { ok: true, level };
}

function stepConstruction(s: GameState): void {
  for (const p of s.provinces) {
    if (!p || p.owner < 0) continue;
    const nat = s.nations[p.owner];
    if (p.construction) {
      p.construction.remaining -= difficultyEconMult(nat);
      if (p.construction.remaining <= 0) {
        const b = p.construction.building;
        p.buildings[b] = p.construction.level;
        p.construction = null;
        addEvent(s, 'construction', `${BUILDINGS[b].name} (level ${p.buildings[b]}) completed in ${s.map.cells[p.id].name}.`, [p.owner], p.id);
      }
    }
    if (p.queue.length) {
      const item = p.queue[0];
      item.remaining -= difficultyEconMult(nat);
      if (item.remaining <= 0) {
        p.queue.shift();
        spawnUnit(s, p.owner, p.id, item.unit, item.level);
      }
    }
  }
}

/** Primary building that determines production speed for a unit. */
export function primaryBuilding(type: UnitType): BuildingType | null {
  const req = UNITS[type].requires;
  const order: BuildingType[] = ['tankFactory', 'armsFactory', 'navalBase', 'airfield', 'barracks', 'nuclearFacility'];
  for (const b of order) if (req[b]) return b;
  return null;
}

export function unitBuildTime(s: GameState, cell: number, type: UnitType): number {
  const p = s.provinces[cell]!;
  const b = primaryBuilding(type);
  // Each level of the matching production building cuts build time by 10%.
  const lvl = b ? (p.buildings[b] ?? 0) : 0;
  const doc = doctrineOf(s.nations[p.owner]);
  const dm = doc?.buildTime?.[UNITS[type].category] ?? 1;
  return Math.round(UNITS[type].time * GAME_HOUR * Math.max(0.5, 1 - 0.1 * lvl) * dm);
}

/** Unit cost for a nation, after doctrine modifiers. */
export function unitCost(s: GameState, n: number, type: UnitType): Partial<Resources> {
  const base = UNITS[type].cost;
  const m = doctrineOf(s.nations[n])?.cost?.[UNITS[type].category] ?? 1;
  if (m === 1) return base;
  const out: Partial<Resources> = {};
  for (const k of Object.keys(base) as ResKey[]) out[k] = Math.round(base[k]! * m);
  return out;
}

/** Building cost for a nation, after doctrine modifiers. */
export function buildingCostFor(s: GameState, n: number, b: BuildingType, level: number): Partial<Resources> {
  const base = buildingCost(b, level);
  const m = doctrineOf(s.nations[n])?.buildingCost?.[b] ?? 1;
  if (m === 1) return base;
  const out: Partial<Resources> = {};
  for (const k of Object.keys(base) as ResKey[]) out[k] = Math.round(base[k]! * m);
  return out;
}

export function canRecruit(s: GameState, nation: number, cell: number, type: UnitType): { ok: boolean; reason?: string } {
  const p = s.provinces[cell];
  const c = s.map.cells[cell];
  if (!p || p.owner !== nation) return { ok: false, reason: 'Not your province' };
  const nat = s.nations[nation];
  const lvl = nat.tech[type] ?? 0;
  if (lvl <= 0) return { ok: false, reason: 'Not researched' };
  const def = UNITS[type];
  // Any city you hold can produce units; production buildings only make it faster.
  if (!c.isCity) return { ok: false, reason: 'Units are produced in cities' };
  if (def.domain === 'sea' && !c.coastal) return { ok: false, reason: 'Coastal city required' };
  if (type === 'nuclearMissile' && !p.buildings.nuclearFacility) return { ok: false, reason: `Requires ${BUILDINGS.nuclearFacility.name}` };
  if (p.queue.length >= 10) return { ok: false, reason: 'Queue full' };
  return { ok: true };
}

export function spawnUnit(s: GameState, owner: number, cell: number, type: UnitType, level: number): void {
  const def = UNITS[type];
  const c = s.map.cells[cell];
  const unit = makeUnit(type, level);
  let spawnCell = cell;
  if (def.domain === 'sea') {
    const sea = c.neighbors.find((n) => !s.map.cells[n].land);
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
      (def.domain === 'air' ? a.base === cell && a.x === sc.x && a.y === sc.y : a.x === sc.x && a.y === sc.y) &&
      // keep nukes separate
      (type === 'nuclearMissile') === a.units.some((u) => u.type === 'nuclearMissile'),
  );
  if (existing && type !== 'nuclearMissile') existing.units.push(unit);
  else makeArmy(s, owner, spawnCell, [unit]);
  s.nations[owner].stats.unitsBuilt++;
  addEvent(s, 'built', `${def.name} (L${level}) ready in ${c.name}.`, [owner], cell);
}

function stepResearch(s: GameState): void {
  for (const nat of s.nations) {
    if (!nat.alive || !nat.research.length) continue;
    const m = difficultyEconMult(nat);
    for (const job of nat.research) job.remaining -= m;
    const done = nat.research.filter((j) => j.remaining <= 0);
    if (!done.length) continue;
    nat.research = nat.research.filter((j) => j.remaining > 0);
    for (const j of done) {
      nat.tech[j.unit] = Math.max(nat.tech[j.unit] ?? 0, j.level);
      addEvent(s, 'research', `Research complete: ${UNITS[j.unit].name} level ${j.level}.`, [nat.id]);
    }
  }
}

// ---------------------------------------------------------------------------
// Market

export type TradeRes = Exclude<ResKey, 'money'>;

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

export function marketTrade(s: GameState, nation: number, r: TradeRes, amount: number, buy: boolean): { ok: boolean; error?: string } {
  const nat = s.nations[nation];
  amount = Math.floor(amount);
  if (!(amount > 0) || amount > 100000) return { ok: false, error: 'Invalid amount' };
  const q = marketQuote(s, r, amount, buy);
  if (amount > q.max) return { ok: false, error: q.max > 0 ? `The market can only absorb ${q.max} right now` : 'The market cannot absorb more right now' };
  if (buy) {
    if (nat.res.money < q.total) return { ok: false, error: 'Not enough money' };
    nat.res.money -= q.total;
    nat.res[r] += amount;
  } else {
    if (nat.res[r] < amount) return { ok: false, error: 'Not enough ' + r };
    nat.res[r] -= amount;
    nat.res.money += q.total;
  }
  s.market.price[r] = q.newPrice;
  return { ok: true };
}

function marketDrift(s: GameState): void {
  if (s.tick % GAME_HOUR !== 0) return;
  for (const r of Object.keys(s.market.price) as TradeRes[]) {
    const base = BASE_PRICES[r];
    const noise = (stateRandom(s) - 0.5) * 0.02 * base;
    s.market.price[r] = clamp(s.market.price[r] + (base - s.market.price[r]) * 0.05 + noise, base * PRICE_MIN, base * PRICE_MAX);
  }
}

export function stepEconomy(s: GameState): void {
  applyIncome(s);
  attrition(s);
  updateMorale(s);
  insurgency(s);
  stepConstruction(s);
  stepResearch(s);
  marketDrift(s);
}

export { isAllied, levelMult };
