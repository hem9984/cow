import { GAME_DAY, GAME_HOUR, WAR_GRACE_DAYS } from '../constants';
import { BUILDINGS, buildingCost, NUCLEAR_FACILITY_DAY } from '../data/buildings';
import { UNITS, researchCost } from '../data/units';
import { applyCommand, researchAvailable } from '../commands';
import { buildingCostFor, canBuild, canRecruit, nationIncome, nationUpkeep, unitCost, type TradeRes } from '../economy';
import { airRange, armyRange } from '../military';
import { findPath } from '../path';
import { stateRandom } from '../rng';
import type { Army, BuildingType, GameState, Nation, Proposal, Resources, ResKey, UnitType } from '../types';
import { RES_KEYS } from '../types';
import { armyPower, canAfford, currentDay, dist, isAllied, isAtWar, researchSlots } from '../util';
import { warAllowed } from '../diplomacy';
import { BASE_PRICES } from '../setup';

const AI_PERIOD = 30;

interface Ctx {
  s: GameState;
  n: number;
  nat: Nation;
  day: number;
  myProvinces: number[];
  myArmies: Army[];
  enemies: number[];
  power: number[];
  /** Enemy land power near each cell (cached lazily). */
  threat: Map<number, number>;
  borders: Set<number>; // nations we border
}

function rand(s: GameState): number {
  return stateRandom(s);
}

function nationPower(s: GameState): number[] {
  const p = s.nations.map(() => 0);
  for (const a of s.armies) if (a.owner >= 0) p[a.owner] += armyPower(a);
  return p;
}

function buildCtx(s: GameState, n: number, power: number[]): Ctx {
  const nat = s.nations[n];
  const myProvinces: number[] = [];
  const borders = new Set<number>();
  for (const p of s.provinces) {
    if (!p || p.owner !== n) continue;
    myProvinces.push(p.id);
    for (const nb of s.map.cells[p.id].neighbors) {
      const q = s.provinces[nb];
      if (q && q.owner !== n && q.owner >= 0) borders.add(q.owner);
    }
  }
  const enemies: number[] = [];
  for (let i = 0; i < s.nations.length; i++) if (i !== n && s.nations[i].alive && s.relations[n][i] === 'war') enemies.push(i);
  return {
    s,
    n,
    nat,
    day: currentDay(s),
    myProvinces,
    myArmies: s.armies.filter((a) => a.owner === n),
    enemies,
    power,
    threat: new Map(),
    borders,
  };
}

function threatAt(ctx: Ctx, cell: number): number {
  const cached = ctx.threat.get(cell);
  if (cached !== undefined) return cached;
  const c = ctx.s.map.cells[cell];
  let t = 0;
  for (const a of ctx.s.armies) {
    if (a.domain === 'air' || !isAtWar(ctx.s, ctx.n, a.owner)) continue;
    const d = dist(a.x, a.y, c.x, c.y);
    if (d < 130) t += armyPower(a) * (d < 60 ? 1 : 0.5);
  }
  ctx.threat.set(cell, t);
  return t;
}

function cmd(ctx: Ctx, c: Parameters<typeof applyCommand>[2]): boolean {
  return applyCommand(ctx.s, ctx.n, c).ok;
}

/** Keeps a reserve so the AI doesn't starve unit production. */
function affordableWithReserve(res: Resources, cost: Partial<Resources>, reserve: number): boolean {
  for (const k of RES_KEYS) if ((cost[k] ?? 0) > res[k] - (k === 'manpower' ? 0 : reserve)) return false;
  return true;
}

// ---------------------------------------------------------------------------
// Research

const RESEARCH_PRIORITY: UnitType[] = [
  'infantry', 'lightTank', 'artillery', 'motorized', 'mediumTank', 'antiAir', 'fighter', 'tacBomber', 'antiTank',
  'armoredCar', 'spArtillery', 'tankDestroyer', 'heavyTank', 'mechanized', 'destroyer', 'cruiser', 'navalBomber',
  'stratBomber', 'spAntiAir', 'rocketArtillery', 'submarine', 'battleship', 'commando', 'carrier', 'nuclearMissile',
  'militia', 'paratrooper',
];

function aiResearch(ctx: Ctx): void {
  const { s, nat } = ctx;
  if (nat.research.length >= researchSlots(s)) return;
  const naval = needsNavy(ctx);
  for (const u of RESEARCH_PRIORITY) {
    if (nat.research.length >= researchSlots(s)) break;
    if (!naval && UNITS[u].domain === 'sea' && u !== 'destroyer') continue;
    if (u === 'nuclearMissile' && nat.difficulty === 'easy') continue;
    const chk = researchAvailable(s, ctx.n, u);
    if (!chk.ok) continue;
    const rc = researchCost(u, chk.level);
    if (!affordableWithReserve(nat.res, rc.cost, 400)) continue;
    cmd(ctx, { type: 'research', unit: u });
  }
}

function needsNavy(ctx: Ctx): boolean {
  const { s } = ctx;
  const cap = s.map.cells[ctx.nat.capital];
  if (!cap) return false;
  // Navy matters if we own coastal land or enemies live on other islands.
  const islands = new Set(ctx.myProvinces.map((id) => s.map.cells[id].island));
  for (const p of s.provinces) {
    if (!p || p.owner < 0 || p.owner === ctx.n) continue;
    if (!islands.has(s.map.cells[p.id].island)) return true;
  }
  return islands.size > 1;
}

// ---------------------------------------------------------------------------
// Construction

function aiBuild(ctx: Ctx): void {
  const { s, nat, n } = ctx;
  let started = 0;
  const maxStarts = nat.difficulty === 'easy' ? 1 : 2;
  const candidates: { cell: number; b: BuildingType; score: number }[] = [];
  const capital = nat.capital;
  const income = nationIncome(s, n);
  for (const id of ctx.myProvinces) {
    const p = s.provinces[id]!;
    if (p.construction) continue;
    const c = s.map.cells[id];
    const core = p.core === n;
    const lvl = (b: BuildingType) => p.buildings[b] ?? 0;
    const add = (b: BuildingType, score: number) => {
      if (score <= 0) return;
      if (!canBuild(s, n, id, b).ok) return;
      candidates.push({ cell: id, b, score });
    };
    if (core) add('industry', (c.isCity ? 6 : 2) - lvl('industry') * 1.2);
    if (core && c.isCity) add('recruitment', 3 - lvl('recruitment'));
    if (id === capital) {
      const t = nat.tech;
      if ((t.motorized || t.mechanized) && lvl('barracks') < 3) add('barracks', 4);
      if (t.mediumTank && lvl('tankFactory') < 2) add('tankFactory', 5);
      if (t.heavyTank && lvl('tankFactory') < 3) add('tankFactory', 4);
      if (t.spArtillery && lvl('armsFactory') < 2) add('armsFactory', 3);
      if (t.rocketArtillery && lvl('armsFactory') < 3) add('armsFactory', 2.5);
      if (t.tacBomber && lvl('airfield') < 2) add('airfield', 3.5);
      if (t.stratBomber && lvl('airfield') < 3) add('airfield', 2);
      if (t.cruiser && lvl('navalBase') < 2 && needsNavy(ctx)) add('navalBase', 2.5);
      if (ctx.day >= NUCLEAR_FACILITY_DAY && nat.difficulty !== 'easy' && nat.res.rare > 1500) add('nuclearFacility', 3);
    } else if (c.isCity && core) {
      if (lvl('tankFactory') < 1 && ctx.day >= 3) add('tankFactory', 2);
      if (lvl('armsFactory') < 1 && ctx.day >= 2) add('armsFactory', 1.5);
      if (lvl('airfield') < 1 && ctx.day >= 3) add('airfield', 1.2);
      if (c.coastal && lvl('navalBase') < 1 && needsNavy(ctx)) add('navalBase', 1.5);
    }
    // Fortify threatened frontier provinces.
    const th = threatAt(ctx, id);
    if (th > 15 && lvl('fortifications') < 3) add('fortifications', 2 + th / 30 + (c.isCity ? 1 : 0));
    if (p.morale < 40 && c.isCity) add('propaganda', 2);
    if (!core && p.morale < 35) add('propaganda', 1);
  }
  candidates.sort((a, b) => b.score - a.score);
  const reserve = 500 + ctx.myProvinces.length * 8;
  for (const cand of candidates) {
    if (started >= maxStarts) break;
    const cost = buildingCostFor(s, n, cand.b, (s.provinces[cand.cell]!.buildings[cand.b] ?? 0) + 1);
    if (!affordableWithReserve(nat.res, cost, reserve)) continue;
    // Don't build industry if income is badly negative in money.
    if (cand.b === 'industry' && income.money < 50) continue;
    if (cmd(ctx, { type: 'build', cell: cand.cell, building: cand.b })) started++;
  }
  void BUILDINGS;
}

// ---------------------------------------------------------------------------
// Recruitment

function bestOf(nat: Nation, types: UnitType[]): UnitType | null {
  for (const t of types) if ((nat.tech[t] ?? 0) > 0) return t;
  return null;
}

function pickUnit(ctx: Ctx, cell: number): UnitType | null {
  const { s, nat, n } = ctx;
  const options: [UnitType | null, number][] = [
    [bestOf(nat, ['infantry', 'militia']), 30],
    [bestOf(nat, ['mechanized', 'motorized']), 10],
    [bestOf(nat, ['heavyTank', 'mediumTank', 'lightTank']), 22],
    [bestOf(nat, ['rocketArtillery', 'spArtillery', 'artillery']), 12],
    [bestOf(nat, ['tankDestroyer', 'antiTank']), 7],
    [bestOf(nat, ['spAntiAir', 'antiAir']), 6],
    [bestOf(nat, ['armoredCar']), 3],
    [bestOf(nat, ['fighter']), 6],
    [bestOf(nat, ['tacBomber']), 6],
    [bestOf(nat, ['stratBomber']), 2],
    [bestOf(nat, ['commando']), 2],
  ];
  if (needsNavy(ctx)) {
    options.push([bestOf(nat, ['destroyer']), 5], [bestOf(nat, ['cruiser']), 3], [bestOf(nat, ['battleship', 'carrier']), 2], [bestOf(nat, ['submarine']), 2]);
    options.push([bestOf(nat, ['navalBomber']), 2]);
  }
  if (ctx.day >= 16 && nat.difficulty !== 'easy') options.push([bestOf(nat, ['nuclearMissile']), 3]);
  const valid = options.filter(([t]) => t && canRecruit(s, n, cell, t).ok) as [UnitType, number][];
  if (!valid.length) return null;
  const total = valid.reduce((t, [, w]) => t + w, 0);
  let r = rand(s) * total;
  for (const [t, w] of valid) {
    r -= w;
    if (r <= 0) return t;
  }
  return valid[0][0];
}

function aiRecruit(ctx: Ctx): void {
  const { s, nat, n } = ctx;
  const up = nationUpkeep(s, n);
  const inc = nationIncome(s, n);
  // Don't overextend upkeep.
  if (up.food > inc.food * 1.3 + nat.res.food / 6) return;
  const prodCells = ctx.myProvinces
    .filter((id) => {
      const p = s.provinces[id]!;
      return p.queue.length < 2 && s.map.cells[id].isCity;
    })
    .sort((a, b) => threatAt(ctx, b) - threatAt(ctx, a));
  let made = 0;
  const maxPerRun = nat.difficulty === 'hard' ? 5 : nat.difficulty === 'easy' ? 2 : 3;
  for (const cell of prodCells) {
    if (made >= maxPerRun) break;
    const t = pickUnit(ctx, cell);
    if (!t) continue;
    const def = UNITS[t];
    const cost = unitCost(s, n, t);
    if (!canAfford(nat.res, cost)) continue;
    if (!affordableWithReserve(nat.res, cost, 150)) continue;
    if (cmd(ctx, { type: 'recruit', cell, unit: t, count: 1 })) made++;
  }
  // Emergency militia when a core province is under heavy threat.
  for (const id of ctx.myProvinces) {
    const p = s.provinces[id]!;
    if (p.core !== n || p.queue.length) continue;
    if (threatAt(ctx, id) > 30 && s.map.cells[id].isCity && canAfford(nat.res, unitCost(s, n, 'militia'))) cmd(ctx, { type: 'recruit', cell: id, unit: 'militia', count: 2 });
  }
}

// ---------------------------------------------------------------------------
// Market

function aiMarket(ctx: Ctx): void {
  const { s, nat } = ctx;
  const tradables: TradeRes[] = ['food', 'goods', 'metal', 'oil', 'rare'];
  for (const r of tradables) {
    if (nat.res[r] > 3500) cmd(ctx, { type: 'marketSell', res: r, amount: Math.floor((nat.res[r] - 2500) / 2) });
  }
  for (const r of [...tradables, 'manpower' as TradeRes]) {
    if (nat.res[r] < 500 && nat.res.money > 1200) cmd(ctx, { type: 'marketBuy', res: r, amount: Math.min(600, Math.floor((nat.res.money - 800) / (s.market.price[r] * 1.15))) });
  }
  void s;
}

// ---------------------------------------------------------------------------
// Military

function isIdle(a: Army): boolean {
  return !a.path.length && !a.inCombat && a.delay <= 0 && !a.embarked && (a.order.kind === 'idle' || a.order.kind === 'move');
}

function aiMerge(ctx: Ctx): void {
  const groups = new Map<string, Army[]>();
  for (const a of ctx.myArmies) {
    if (a.domain === 'air') {
      if (a.order.kind !== 'idle' || a.units.some((u) => u.type === 'nuclearMissile')) continue;
      const k = 'air' + a.base;
      groups.set(k, [...(groups.get(k) ?? []), a]);
      continue;
    }
    if (!isIdle(a)) continue;
    const k = `${a.domain}:${Math.round(a.x)}:${Math.round(a.y)}`;
    groups.set(k, [...(groups.get(k) ?? []), a]);
  }
  for (const g of groups.values()) {
    if (g.length < 2) continue;
    cmd(ctx, { type: 'merge', armies: g.map((a) => a.id) });
  }
  ctx.myArmies = ctx.s.armies.filter((a) => a.owner === ctx.n);
}

interface Target {
  cell: number;
  defense: number;
  value: number;
}

function enemyTargets(ctx: Ctx): Target[] {
  const { s, n } = ctx;
  const out: Target[] = [];
  const seen = new Set<number>();
  for (const id of ctx.myProvinces) {
    for (const nb of s.map.cells[id].neighbors) {
      if (seen.has(nb)) continue;
      seen.add(nb);
      const q = s.provinces[nb];
      if (!q || q.owner === n || !isAtWar(s, n, q.owner)) continue;
      const c = s.map.cells[nb];
      let def = (q.buildings.fortifications ?? 0) * 3;
      for (const a of s.armies) {
        if (a.domain !== 'land' || !isAtWar(s, n, a.owner)) continue;
        const d = dist(a.x, a.y, c.x, c.y);
        if (d < 15) def += armyPower(a) * (1 + 0.1 * (q.buildings.fortifications ?? 0));
        else if (d < 70) def += armyPower(a) * 0.3;
      }
      out.push({ cell: nb, defense: def, value: c.vp + (q.owner < 0 ? 1 : 0) });
    }
  }
  return out;
}

function overseasTargets(ctx: Ctx): Target[] {
  // When no land border with an enemy exists, look for enemy coastal provinces.
  const { s, n } = ctx;
  const out: Target[] = [];
  for (const p of s.provinces) {
    if (!p || !isAtWar(s, n, p.owner) || p.owner === n) continue;
    const c = s.map.cells[p.id];
    if (!c.coastal) continue;
    let def = (p.buildings.fortifications ?? 0) * 3;
    for (const a of s.armies) if (a.domain === 'land' && isAtWar(s, n, a.owner) && dist(a.x, a.y, c.x, c.y) < 60) def += armyPower(a);
    out.push({ cell: p.id, defense: def, value: c.vp });
  }
  return out.sort((a, b) => a.defense - b.defense).slice(0, 6);
}

function aiLand(ctx: Ctx): void {
  const { s, n, nat } = ctx;
  const idle = ctx.myArmies.filter((a) => a.domain === 'land' && isIdle(a) && a.units.length);
  if (!idle.length) return;
  const used = new Set<number>();
  const capCell = s.map.cells[nat.capital];

  // 1. Retake provinces held by insurgents / deal with insurgent armies in our land.
  for (const a of s.armies) {
    if (a.owner >= 0) continue;
    const p = s.provinces[a.cell];
    if (!p || (p.owner !== n && p.core !== n)) continue;
    const best = nearestArmy(idle, used, a.x, a.y, armyPower(a) * 1.3);
    if (best && cmd(ctx, { type: 'attackArmy', armies: [best.id], target: a.id })) used.add(best.id);
  }
  for (const id of ctx.myProvinces) void id;
  for (const p of s.provinces) {
    if (!p || p.owner >= 0 || p.core !== n) continue;
    const c = s.map.cells[p.id];
    const best = nearestArmy(idle, used, c.x, c.y, 5);
    if (best && cmd(ctx, { type: 'move', armies: [best.id], cell: p.id })) used.add(best.id);
  }

  // 2. Defend threatened provinces (capital first).
  const threatened = ctx.myProvinces
    .map((id) => ({ id, t: threatAt(ctx, id) * (id === nat.capital ? 2 : s.map.cells[id].isCity ? 1.4 : 1) }))
    .filter((x) => x.t > 8)
    .sort((a, b) => b.t - a.t)
    .slice(0, 6);
  for (const th of threatened) {
    const c = s.map.cells[th.id];
    // Existing defenders at the spot.
    let have = 0;
    for (const a of ctx.myArmies) if (a.domain === 'land' && dist(a.x, a.y, c.x, c.y) < 12) have += armyPower(a);
    if (have >= th.t * 0.9) {
      for (const a of ctx.myArmies) if (dist(a.x, a.y, c.x, c.y) < 12) used.add(a.id);
      continue;
    }
    const cands = idle
      .filter((a) => !used.has(a.id) && dist(a.x, a.y, c.x, c.y) < 260)
      .sort((a, b) => dist(a.x, a.y, c.x, c.y) - dist(b.x, b.y, c.x, c.y));
    for (const a of cands) {
      if (have >= th.t) break;
      // Keep the capital garrison in place.
      if (dist(a.x, a.y, capCell.x, capCell.y) < 5 && th.id !== nat.capital && threatAt(ctx, nat.capital) > 0) continue;
      if (cmd(ctx, { type: 'move', armies: [a.id], cell: th.id })) {
        used.add(a.id);
        have += armyPower(a);
      }
    }
  }

  // 3. Offensive operations.
  if (ctx.enemies.length || s.provinces.some((p) => p && p.owner < 0)) {
    let targets = enemyTargets(ctx);
    if (!targets.length) targets = overseasTargets(ctx);
    const aggression = 1.5 - nat.aggression * 0.4 - (nat.difficulty === 'hard' ? 0.15 : 0);
    targets.sort((a, b) => a.defense / (a.value + 1) - b.defense / (b.value + 1));
    for (const t of targets.slice(0, 8)) {
      const c = s.map.cells[t.cell];
      const cands = idle
        .filter((a) => !used.has(a.id))
        .filter((a) => !(dist(a.x, a.y, capCell.x, capCell.y) < 5 && garrisonNeeded(ctx)))
        // Attack with proper armies; small detachments only take near-empty provinces.
        .filter((a) => a.units.length >= 3 || t.defense < 3)
        .sort((a, b) => dist(a.x, a.y, c.x, c.y) - dist(b.x, b.y, c.x, c.y))
        .slice(0, 6);
      let sum = 0;
      const group: Army[] = [];
      for (const a of cands) {
        if (dist(a.x, a.y, c.x, c.y) > 450) break;
        group.push(a);
        sum += armyPower(a);
        if (sum > t.defense * aggression + 4) break;
      }
      if (sum <= t.defense * aggression || !group.length) continue;
      for (const a of group) {
        // Ranged-only stacks stop in range; others march in.
        const ranged = a.units.every((u) => UNITS[u.type].range > 0);
        if (ranged) {
          const enemy = s.armies.find((e) => e.domain === 'land' && isAtWar(s, n, e.owner) && dist(e.x, e.y, c.x, c.y) < 15);
          if (enemy && cmd(ctx, { type: 'attackArmy', armies: [a.id], target: enemy.id })) used.add(a.id);
          continue;
        }
        if (cmd(ctx, { type: 'move', armies: [a.id], cell: t.cell })) used.add(a.id);
      }
    }
  }

  // 4. Consolidate: idle armies deep inside move toward the most threatened border or the front.
  if (ctx.enemies.length) {
    const front = ctx.myProvinces.filter((id) =>
      s.map.cells[id].neighbors.some((nb) => {
        const q = s.provinces[nb];
        return q && isAtWar(s, n, q.owner);
      }),
    );
    if (front.length) {
      for (const a of idle) {
        if (used.has(a.id)) continue;
        if (dist(a.x, a.y, capCell.x, capCell.y) < 5 && garrisonNeeded(ctx)) continue;
        const here = s.provinces[a.cell];
        if (here && front.includes(here.id)) continue;
        let best = front[0];
        let bd = Infinity;
        for (const f of front) {
          const c = s.map.cells[f];
          const d = dist(a.x, a.y, c.x, c.y);
          if (d < bd) {
            bd = d;
            best = f;
          }
        }
        if (rand(s) < 0.5 && cmd(ctx, { type: 'move', armies: [a.id], cell: best })) used.add(a.id);
      }
    }
  }
}

function garrisonNeeded(ctx: Ctx): boolean {
  const { s, nat } = ctx;
  const c = s.map.cells[nat.capital];
  let here = 0;
  for (const a of ctx.myArmies) if (a.domain === 'land' && dist(a.x, a.y, c.x, c.y) < 6) here += a.units.length;
  return here <= 4 || threatAt(ctx, nat.capital) > 5;
}

function nearestArmy(list: Army[], used: Set<number>, x: number, y: number, minPower: number): Army | null {
  let best: Army | null = null;
  let bd = Infinity;
  for (const a of list) {
    if (used.has(a.id) || armyPower(a) < minPower) continue;
    const d = dist(a.x, a.y, x, y);
    if (d < bd && d < 400) {
      bd = d;
      best = a;
    }
  }
  return best;
}

function aiAir(ctx: Ctx): void {
  const { s, n } = ctx;
  for (const a of ctx.myArmies) {
    if (a.domain !== 'air' || !a.units.length) continue;
    const isNuke = a.units.some((u) => u.type === 'nuclearMissile');
    if (isNuke) {
      if (a.order.kind !== 'idle' || !ctx.enemies.length) continue;
      // Strike the enemy province with most enemy power in range.
      const b = s.map.cells[a.base];
      let best = -1;
      let bestV = 25;
      for (const p of s.provinces) {
        if (!p || !isAtWar(s, n, p.owner) || p.owner < 0) continue;
        const c = s.map.cells[p.id];
        if (dist(b.x, b.y, c.x, c.y) > UNITS.nuclearMissile.airRange) continue;
        let v = c.vp * 3;
        for (const e of s.armies) if (isAtWar(s, n, e.owner) && e.domain !== 'air' && dist(e.x, e.y, c.x, c.y) < 45) v += armyPower(e);
        if (v > bestV) {
          bestV = v;
          best = p.id;
        }
      }
      if (best >= 0) cmd(ctx, { type: 'nuke', army: a.id, cell: best });
      continue;
    }
    if (a.order.kind !== 'idle' && a.order.kind !== 'patrol') continue;
    const hpFrac = a.units.reduce((t, u) => t + u.hp, 0) / a.units.reduce((t, u) => t + UNITS[u.type].hp, 0);
    if (hpFrac < 0.5) {
      if (a.order.kind === 'patrol') cmd(ctx, { type: 'returnBase', army: a.id });
      continue;
    }
    if (!ctx.enemies.length) continue;
    // Wait for a proper squadron before sending aircraft out (avoids trickling single planes).
    if (a.order.kind === 'idle' && a.units.length < (ctx.day >= 4 ? 3 : 2)) continue;
    const b = s.map.cells[a.base];
    const range = airRange(s, a);
    const fighters = a.units.filter((u) => u.type === 'fighter').length;
    const bombers = a.units.length - fighters;
    if (bombers > fighters) {
      if (a.order.kind !== 'idle') continue;
      // Strike the strongest enemy army in range, preferring ones engaging us.
      let best: Army | null = null;
      let bv = 0;
      for (const e of s.armies) {
        if (e.domain === 'air' || !isAtWar(s, n, e.owner) || dist(b.x, b.y, e.x, e.y) > range) continue;
        if (e.units.every((u) => UNITS[u.type].stealth)) continue;
        const v = armyPower(e) * (e.inCombat ? 1.5 : 1);
        if (v > bv) {
          bv = v;
          best = e;
        }
      }
      if (best) cmd(ctx, { type: 'airStrike', army: a.id, targetArmy: best.id });
      else {
        // Strategic bombing of enemy cities in range.
        if (a.units.some((u) => u.type === 'stratBomber')) {
          const city = s.provinces.find((p) => p && isAtWar(s, n, p.owner) && p.owner >= 0 && s.map.cells[p.id].isCity && dist(b.x, b.y, s.map.cells[p.id].x, s.map.cells[p.id].y) < range);
          if (city) cmd(ctx, { type: 'airStrike', army: a.id, targetCell: city.id });
        }
      }
    } else {
      // Fighters patrol over the most threatened own province within range.
      let best = -1;
      let bv = 5;
      for (const id of ctx.myProvinces) {
        const c = s.map.cells[id];
        if (dist(b.x, b.y, c.x, c.y) > range) continue;
        const v = threatAt(ctx, id);
        if (v > bv) {
          bv = v;
          best = id;
        }
      }
      if (best >= 0) {
        const c = s.map.cells[best];
        if (a.order.kind !== 'patrol' || dist(a.order.x, a.order.y, c.x, c.y) > 40) cmd(ctx, { type: 'patrol', army: a.id, x: c.x, y: c.y });
      } else if (a.order.kind === 'patrol' && rand(s) < 0.2) cmd(ctx, { type: 'returnBase', army: a.id });
    }
  }
}

function aiNavy(ctx: Ctx): void {
  const { s, n } = ctx;
  for (const a of ctx.myArmies) {
    if (a.domain !== 'sea' || a.inCombat || a.path.length) continue;
    if (!ctx.enemies.length) continue;
    // Attack the nearest visible enemy fleet or transport within 350.
    let best: Army | null = null;
    let bd = 350;
    for (const e of s.armies) {
      if (!(e.domain === 'sea' || e.embarked) || !isAtWar(s, n, e.owner)) continue;
      if (e.units.every((u) => UNITS[u.type].stealth)) continue;
      const d = dist(a.x, a.y, e.x, e.y);
      if (d < bd && armyPower(e) < armyPower(a) * 1.3) {
        bd = d;
        best = e;
      }
    }
    if (best) {
      cmd(ctx, { type: 'attackArmy', armies: [a.id], target: best.id });
      continue;
    }
    // Ranged ships bombard enemy coastal armies in range.
    const r = armyRange(a);
    if (r > 0) {
      const tgt = s.armies.find((e) => e.domain === 'land' && isAtWar(s, n, e.owner) && dist(a.x, a.y, e.x, e.y) < 220);
      if (tgt) cmd(ctx, { type: 'attackArmy', armies: [a.id], target: tgt.id });
    }
  }
}

// ---------------------------------------------------------------------------
// Diplomacy

/** Conservative valuation: what we receive is valued low, what we pay is valued high. */
function tradeValue(s: GameState, r: Partial<Resources>, receiving = false): number {
  let v = 0;
  for (const k of RES_KEYS) {
    const amt = r[k] ?? 0;
    if (k === 'money') v += amt;
    else {
      const m = s.market.price[k as TradeRes];
      const b = BASE_PRICES[k as TradeRes];
      v += amt * (receiving ? Math.min(m, b) : Math.max(m, b));
    }
  }
  return v;
}

function aiRespond(ctx: Ctx, p: Proposal): void {
  const { s, n, nat } = ctx;
  const other = p.from;
  const myP = ctx.power[n] + 1;
  const theirP = ctx.power[other] + 1;
  let accept = false;
  switch (p.kind) {
    case 'peace': {
      const warAge = s.tick - s.warSince[n][other];
      const losing = myP < theirP * 0.8;
      const manyWars = ctx.enemies.length > 1;
      accept = losing || (manyWars && warAge > GAME_DAY) || (warAge > GAME_DAY * 3 && rand(s) < 0.5);
      if (myP > theirP * 1.5 && nat.aggression > 0.5) accept = false;
      break;
    }
    case 'rightOfWay':
      accept = !ctx.borders.has(other) || theirP < myP * 0.8 || isAllied(s, n, other);
      break;
    case 'sharedVision':
      accept = rand(s) < 0.6 || isAllied(s, n, other);
      break;
    case 'coalition': {
      const sharedEnemy = ctx.enemies.some((e) => s.relations[other][e] === 'war');
      accept = sharedEnemy || (myP < theirP && rand(s) < 0.5);
      break;
    }
    case 'trade': {
      const t = p.trade;
      accept = !!t && canAfford(nat.res, t.get ?? {}) && tradeValue(s, t.give ?? {}, true) >= tradeValue(s, t.get ?? {}) * 1.1;
      break;
    }
  }
  applyCommand(s, n, { type: 'respond', proposal: p.id, accept });
}

function aiDiplomacy(ctx: Ctx): void {
  const { s, n, nat } = ctx;
  for (const p of s.proposals.filter((x) => x.to === n && s.tick - x.createdAt > 20)) aiRespond(ctx, p);
  const myP = ctx.power[n] + 1;

  // Seek peace when clearly losing.
  for (const e of ctx.enemies) {
    const theirP = ctx.power[e] + 1;
    if (myP < theirP * 0.55 && s.tick - s.warSince[n][e] > GAME_DAY / 2 && rand(s) < 0.3) cmd(ctx, { type: 'propose', to: e, kind: 'peace' });
  }

  // Consider starting a war.
  if (ctx.day <= WAR_GRACE_DAYS) return;
  const maxWars = nat.aggression > 0.7 ? 2 : 1;
  if (ctx.enemies.filter((e) => e >= 0).length >= maxWars) return;
  if (rand(s) > 0.12 + nat.aggression * 0.25) return;
  let best = -1;
  let bestScore = 0;
  for (const o of ctx.borders) {
    if (!s.nations[o].alive || !warAllowed(s, n, o).ok) continue;
    const ratio = myP / (ctx.power[o] + 1);
    const need = 1.35 - nat.aggression * 0.4;
    if (ratio < need) continue;
    // Prefer weak neighbours who are already busy elsewhere.
    const busy = s.nations.filter((x) => x.alive && s.relations[o][x.id] === 'war').length;
    const score = ratio + busy * 0.3 + rand(s) * 0.3;
    if (score > bestScore) {
      bestScore = score;
      best = o;
    }
  }
  if (best >= 0) cmd(ctx, { type: 'declareWar', target: best });

  // Occasionally build coalitions against a common enemy.
  if (ctx.enemies.length && rand(s) < 0.1) {
    const e = ctx.enemies[0];
    const friend = s.nations.find((x) => x.alive && x.id !== n && !x.coalition && s.relations[x.id][e] === 'war' && !isAtWar(s, n, x.id));
    if (friend) cmd(ctx, { type: 'propose', to: friend.id, kind: 'coalition' });
  }
}

// ---------------------------------------------------------------------------

export function stepAI(s: GameState): void {
  if (s.over) return;
  const slot = s.tick % AI_PERIOD;
  let power: number[] | null = null;
  for (const nat of s.nations) {
    if (!nat.alive || !nat.ai) continue;
    if ((nat.id * 7) % AI_PERIOD !== slot) continue;
    power ??= nationPower(s);
    try {
      const ctx = buildCtx(s, nat.id, power);
      const phase = Math.floor(s.tick / AI_PERIOD) % 4;
      aiMerge(ctx);
      aiLand(ctx);
      aiAir(ctx);
      aiNavy(ctx);
      if (phase === 0) aiResearch(ctx);
      if (phase === 1) aiBuild(ctx);
      if (phase === 2 || phase === 0) aiRecruit(ctx);
      if (phase === 3) {
        aiMarket(ctx);
        aiDiplomacy(ctx);
      }
    } catch (e) {
      // Never let one nation's AI break the game loop.
      if (typeof console !== 'undefined') console.error('AI error for nation', nat.id, e);
    }
  }
  void GAME_HOUR;
  void findPath;
}

export type { ResKey };
