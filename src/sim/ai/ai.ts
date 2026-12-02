// AI-controlled countries (spec 12). Bots use the same commands, resources and
// visibility rules as humans: they only react to armies they can see and get
// no free resources. Difficulty changes decision quality, not hidden bonuses.

import { GAME_DAY, GAME_HOUR, WAR_GRACE_DAYS } from '../constants';
import { BUILDINGS } from '../data/buildings';
import { RESEARCH_BY_ID, unitNodeId } from '../data/research';
import { UNITS } from '../data/units';
import { applyCommand } from '../commands';
import {
  buildingCostFor,
  canBuild,
  canRecruit,
  nationIncome,
  nationUpkeep,
  repairQuote,
  researchAvailable,
  unitCost,
  TRADE_RES,
  type TradeRes,
} from '../economy';
import { airRange, basePos, baseValid, hasWarhead, isAirborne } from '../air';
import { estimateDamage } from '../combat';
import { armyRange } from '../military';
import { stateRandom } from '../rng';
import type { Army, BuildingType, Command, GameState, Nation, Proposal, Resources, ResKey, UnitType } from '../types';
import { RES_KEYS } from '../types';
import { armyPower, bCondition, bLevel, canAfford, currentDay, dist, isAllied, isAtWar, researchSlots } from '../util';
import { napInForce, warAllowed } from '../diplomacy';
import { BASE_PRICES } from '../setup';
import { armyVisible, isStealthy, visionOf } from '../vision';

const AI_PERIOD = 30;

interface Ctx {
  s: GameState;
  n: number;
  nat: Nation;
  day: number;
  myProvinces: number[];
  myArmies: Army[];
  /** Hostile armies this nation can currently see. */
  seenEnemies: Army[];
  enemies: number[];
  power: number[];
  threat: Map<number, number>;
  borders: Set<number>;
  /** Decision quality 0..1 (easy .45, normal .75, hard 1). */
  skill: number;
}

function rand(s: GameState): number {
  return stateRandom(s);
}

/** Public territory size per nation (the political map is public knowledge). */
function territory(s: GameState): number[] {
  const p = s.nations.map(() => 0);
  for (const q of s.provinces) if (q && q.owner >= 0) p[q.owner]++;
  return p;
}

/**
 * Power estimate from this nation's point of view: exact for itself, and for
 * others only what it can see plus a guess from their (public) territory.
 */
function estimatePower(s: GameState, n: number, terr: number[], seen: Army[]): number[] {
  const p = terr.map((t, i) => (i === n ? 0 : t * 4));
  for (const a of s.armies) if (a.owner === n) p[n] += armyPower(a);
  for (const a of seen) if (a.owner >= 0 && a.owner !== n) p[a.owner] += armyPower(a) * 0.5;
  return p;
}

function buildCtx(s: GameState, n: number, terr: number[]): Ctx {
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
  const v = visionOf(s, n);
  const seen = s.armies.filter((a) => a.owner !== n && armyVisible(s, n, a, v.vis, v.own, false));
  const seenEnemies = seen.filter((a) => isAtWar(s, n, a.owner));
  const power = estimatePower(s, n, terr, seen);
  return {
    s,
    n,
    nat,
    day: currentDay(s),
    myProvinces,
    myArmies: s.armies.filter((a) => a.owner === n),
    seenEnemies,
    enemies,
    power,
    threat: new Map(),
    borders,
    skill: nat.difficulty === 'easy' ? 0.45 : nat.difficulty === 'hard' ? 1 : 0.75,
  };
}

function threatAt(ctx: Ctx, cell: number): number {
  const cached = ctx.threat.get(cell);
  if (cached !== undefined) return cached;
  const c = ctx.s.map.cells[cell];
  let t = 0;
  for (const a of ctx.seenEnemies) {
    if (a.domain === 'air') continue;
    const d = dist(a.x, a.y, c.x, c.y);
    if (d < 130) t += armyPower(a) * (d < 60 ? 1 : 0.5);
  }
  ctx.threat.set(cell, t);
  return t;
}

function cmd(ctx: Ctx, c: Command): boolean {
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
  'infantry', 'lightTank', 'fieldArtillery', 'motorized', 'mediumTank', 'aaGun', 'fighter', 'tacBomber', 'antiTankGun',
  'attackAircraft', 'spArtillery', 'tankDestroyer', 'heavyTank', 'mechanized', 'destroyer', 'mobileAA', 'heavyArtillery',
  'lightCruiser', 'navalBomber', 'stratBomber', 'rocketArtillery', 'submarine', 'assaultGun', 'heavyCruiser', 'battleship',
  'mountainInfantry', 'marine', 'carrier', 'reconTank', 'heavyFighter', 'jetFighter', 'militia', 'commando',
  'flameTank', 'flyingBomb', 'rocketFighter', 'railroadGun', 'rocket', 'nuclearBomber', 'nuclearRocket',
];

function aiResearch(ctx: Ctx): void {
  const { s, nat, n } = ctx;
  if (nat.research.length >= researchSlots(s)) return;
  const naval = needsNavy(ctx);
  const options: string[] = [];
  // Industry research first when the economy is small; skilled AIs value it more.
  if (rand(s) < 0.25 * ctx.skill) for (const b of ['output', 'construction', 'logistics', 'medicine']) for (let l = 1; l <= 3; l++) options.push(`${b}@${l}`);
  for (const u of RESEARCH_PRIORITY) {
    if (!naval && UNITS[u].domain === 'sea' && u !== 'destroyer') continue;
    const next = (nat.tech[u] ?? 0) + 1;
    if (next > UNITS[u].maxLevel) continue;
    options.push(unitNodeId(u, next));
  }
  for (const id of options) {
    if (nat.research.length >= researchSlots(s)) break;
    if (!RESEARCH_BY_ID[id]) continue;
    const chk = researchAvailable(s, n, id);
    if (!chk.ok) continue;
    if (!affordableWithReserve(nat.res, chk.node!.cost, 400)) continue;
    if (rand(s) > 0.5 + ctx.skill * 0.5) continue; // weaker AIs research erratically
    cmd(ctx, { type: 'research', node: id });
  }
}

function needsNavy(ctx: Ctx): boolean {
  const { s } = ctx;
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
  const maxStarts = ctx.skill < 0.5 ? 1 : ctx.skill < 0.9 ? 2 : 3;
  const candidates: { cell: number; b: BuildingType; score: number; repair?: boolean }[] = [];
  const capital = nat.capital;
  const income = nationIncome(s, n);
  const t = nat.tech;
  for (const id of ctx.myProvinces) {
    const p = s.provinces[id]!;
    if (p.construction) continue;
    const c = s.map.cells[id];
    const core = p.core === n;
    const lvl = (b: BuildingType) => bLevel(p, b);
    const add = (b: BuildingType, score: number) => {
      if (score <= 0) return;
      if (!canBuild(s, n, id, b).ok) return;
      candidates.push({ cell: id, b, score });
    };
    // Repair damaged buildings first.
    for (const b of Object.keys(p.buildings) as BuildingType[]) {
      const cond = bCondition(p, b);
      if (cond < 0.75 && repairQuote(s, n, p, b)) candidates.push({ cell: id, b, score: 6 + (1 - cond) * 4, repair: true });
    }
    if (core) add('industry', (c.isCity ? 6 : 2) - lvl('industry') * 1.2);
    if (core && c.isCity) add('recruitment', 3 - lvl('recruitment'));
    if (id === capital) {
      if ((t.motorized || t.marine || t.mountainInfantry) && lvl('barracks') < 2) add('barracks', 4);
      if (t.mechanized !== undefined && lvl('barracks') < 3) add('barracks', 3);
      if (t.mediumTank && lvl('tankFactory') < 2) add('tankFactory', 5);
      if (t.heavyTank && lvl('tankFactory') < 3) add('tankFactory', 4);
      if ((t.spArtillery || t.heavyArtillery || t.mobileAA) && lvl('ordnanceFactory') < 2) add('ordnanceFactory', 3);
      if (t.tacBomber && lvl('aircraftFactory') < 2) add('aircraftFactory', 3.5);
      if (lvl('airfield') < 2 && ctx.day >= 2) add('airfield', 2.5);
      if (t.stratBomber && lvl('aircraftFactory') < 3) add('aircraftFactory', 2);
      if (t.lightCruiser && lvl('shipyard') < 2 && needsNavy(ctx)) add('shipyard', 2.5);
      if (ctx.day >= 3) add('aaEmplacement', 1.5 - lvl('aaEmplacement') * 0.7);
      if (ctx.day >= 7 && s.settings.features.secretWeapons && ctx.skill > 0.5) add('secretLab', 2.2 - lvl('secretLab') * 0.6);
    } else if (c.isCity && core) {
      if (lvl('tankFactory') < 1 && ctx.day >= 3) add('tankFactory', 2);
      if (lvl('ordnanceFactory') < 1 && ctx.day >= 2) add('ordnanceFactory', 1.5);
      if (lvl('airfield') < 1 && ctx.day >= 3) add('airfield', 1.2);
      if (lvl('airfield') >= 1 && lvl('aircraftFactory') < 1 && ctx.day >= 5) add('aircraftFactory', 1);
      if (c.coastal && lvl('shipyard') < 1 && needsNavy(ctx)) add('shipyard', 1.5);
      if (c.coastal && lvl('navalBase') < 1 && needsNavy(ctx)) add('navalBase', 1);
    }
    // Fortify threatened frontier provinces.
    const th = threatAt(ctx, id);
    if (th > 15 && lvl('fortifications') < 3) add('fortifications', 2 + th / 30 + (c.isCity ? 1 : 0));
    if (th > 40 && c.isCity && lvl('bunker') < 2) add('bunker', 1.5 + th / 60);
    if (c.coastal && c.isCity && th > 20 && ctx.skill > 0.6) add('coastalBattery', 1);
    if (p.morale < 40 && c.isCity) add('propaganda', 2);
    if (!core && p.morale < 35) add('propaganda', 1);
  }
  candidates.sort((a, b) => b.score - a.score);
  const reserve = 500 + ctx.myProvinces.length * 8;
  for (const cand of candidates) {
    if (started >= maxStarts) break;
    if (s.provinces[cand.cell]!.construction) continue;
    if (cand.repair) {
      if (cmd(ctx, { type: 'repair', cell: cand.cell, building: cand.b })) started++;
      continue;
    }
    const cost = buildingCostFor(s, n, cand.b, bLevel(s.provinces[cand.cell], cand.b) + 1);
    if (!affordableWithReserve(nat.res, cost, reserve)) continue;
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
  // Counter what we see: lots of enemy armour → more anti-tank; enemy air → more AA.
  let enemyArmor = 0;
  let enemyAir = 0;
  for (const e of ctx.seenEnemies) {
    for (const u of e.units) {
      const cls = UNITS[u.type].cls;
      if (cls === 'heavy' || cls === 'light') enemyArmor++;
      if (cls === 'air') enemyAir++;
    }
  }
  const k = ctx.skill;
  const options: [UnitType | null, number][] = [
    [bestOf(nat, ['infantry', 'militia']), 30],
    [bestOf(nat, ['mechanized', 'motorized']), 10],
    [bestOf(nat, ['heavyTank', 'mediumTank', 'lightTank']), 22],
    [bestOf(nat, ['rocketArtillery', 'spArtillery', 'heavyArtillery', 'fieldArtillery']), 12],
    [bestOf(nat, ['tankDestroyer', 'mobileAntiTank', 'antiTankGun']), 7 + enemyArmor * 0.4 * k],
    [bestOf(nat, ['mobileAA', 'aaGun']), 5 + enemyAir * 0.6 * k],
    [bestOf(nat, ['reconTank', 'armoredCar']), 3],
    [bestOf(nat, ['jetFighter', 'fighter']), 6 + enemyAir * 0.3 * k],
    [bestOf(nat, ['tacBomber']), 5],
    [bestOf(nat, ['attackAircraft']), 3 + enemyArmor * 0.2 * k],
    [bestOf(nat, ['stratBomber']), 2],
    [bestOf(nat, ['mountainInfantry', 'commando']), 2],
    [bestOf(nat, ['engineers']), 1],
    [bestOf(nat, ['nuclearRocket', 'nuclearBomber', 'rocket', 'flyingBomb']), ctx.enemies.length ? 2 : 0],
    [bestOf(nat, ['flameTank']), 2],
    [bestOf(nat, ['railroadGun']), 1],
  ];
  if (needsNavy(ctx)) {
    options.push([bestOf(nat, ['destroyer']), 5], [bestOf(nat, ['heavyCruiser', 'lightCruiser']), 3], [bestOf(nat, ['battleship', 'battlecruiser']), 2]);
    options.push([bestOf(nat, ['longRangeSub', 'submarine']), 2], [bestOf(nat, ['navalBomber']), 2], [bestOf(nat, ['troopTransport']), 1]);
  }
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
  if (up.money > inc.money * 0.9 + nat.res.money / 8) return;
  const prodCells = ctx.myProvinces
    .filter((id) => s.provinces[id]!.queue.length < 3 && s.map.cells[id].isCity)
    .sort((a, b) => threatAt(ctx, b) - threatAt(ctx, a));
  let made = 0;
  const maxPerRun = ctx.skill >= 1 ? 5 : ctx.skill < 0.5 ? 2 : 3;
  for (const cell of prodCells) {
    if (made >= maxPerRun) break;
    const t = pickUnit(ctx, cell);
    if (!t) continue;
    const cost = unitCost(s, n, t);
    if (!canAfford(nat.res, cost)) continue;
    if (!affordableWithReserve(nat.res, cost, 150)) continue;
    if (cmd(ctx, { type: 'produce', cell, unit: t, count: 1 })) made++;
  }
  // Emergency militia when a core city is under heavy threat.
  for (const id of ctx.myProvinces) {
    const p = s.provinces[id]!;
    if (p.core !== n || p.queue.length) continue;
    if (threatAt(ctx, id) > 30 && s.map.cells[id].isCity && canAfford(nat.res, unitCost(s, n, 'militia'))) cmd(ctx, { type: 'produce', cell: id, unit: 'militia', count: 2 });
  }
}

// ---------------------------------------------------------------------------
// Market

function aiMarket(ctx: Ctx): void {
  const { s, nat } = ctx;
  if (!s.settings.features.market) return;
  for (const r of TRADE_RES) {
    if (r !== 'manpower' && nat.res[r] > 3500) cmd(ctx, { type: 'marketSell', res: r, amount: Math.floor((nat.res[r] - 2500) / 2) });
  }
  for (const r of TRADE_RES) {
    if (nat.res[r] < 400 && nat.res.money > 1200) cmd(ctx, { type: 'marketBuy', res: r, amount: Math.min(600, Math.floor((nat.res.money - 800) / (s.market.price[r] * 1.15))) });
  }
}

// ---------------------------------------------------------------------------
// Military

function isIdle(a: Army): boolean {
  return !a.path.length && !a.inCombat && a.delay <= 0 && !a.embarked && a.carriedBy === undefined && (a.order.kind === 'idle' || a.order.kind === 'move');
}

function aiMerge(ctx: Ctx): void {
  const groups = new Map<string, Army[]>();
  for (const a of ctx.myArmies) {
    if (a.domain === 'air') {
      if (a.air !== 'grounded' || a.order.kind !== 'idle') continue;
      const k = 'air' + a.base + ':' + (a.carrier ?? '');
      groups.set(k, [...(groups.get(k) ?? []), a]);
      continue;
    }
    if (!isIdle(a)) continue;
    if (a.domain === 'sea' && ctx.s.armies.some((x) => x.carriedBy === a.id)) continue;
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
      let def = bLevel(q, 'fortifications') * 3 + bLevel(q, 'bunker') * 5;
      for (const a of ctx.seenEnemies) {
        if (a.domain !== 'land') continue;
        const d = dist(a.x, a.y, c.x, c.y);
        if (d < 15) def += armyPower(a) * (1 + 0.1 * bLevel(q, 'fortifications'));
        else if (d < 70) def += armyPower(a) * 0.3;
      }
      out.push({ cell: nb, defense: def, value: c.stars / 5 + 1 + (q.owner < 0 ? 1 : 0) });
    }
  }
  return out;
}

function overseasTargets(ctx: Ctx): Target[] {
  // When no land border with an enemy exists, look for enemy coastal provinces.
  const { s, n } = ctx;
  if (!s.settings.features.implicitTransports) return [];
  const out: Target[] = [];
  for (const p of s.provinces) {
    if (!p || !isAtWar(s, n, p.owner) || p.owner === n) continue;
    const c = s.map.cells[p.id];
    if (!c.coastal) continue;
    let def = bLevel(p, 'fortifications') * 3;
    for (const a of ctx.seenEnemies) if (a.domain === 'land' && dist(a.x, a.y, c.x, c.y) < 60) def += armyPower(a);
    out.push({ cell: p.id, defense: def, value: c.stars / 5 + 1 });
  }
  return out.sort((a, b) => a.defense - b.defense).slice(0, 6);
}

function aiLand(ctx: Ctx): void {
  const { s, n, nat } = ctx;
  const idle = ctx.myArmies.filter((a) => a.domain === 'land' && isIdle(a) && a.units.length);
  if (!idle.length) return;
  const used = new Set<number>();
  const capCell = s.map.cells[nat.capital];

  // 1. Deal with insurgents in our land.
  for (const a of ctx.seenEnemies) {
    if (a.owner >= 0) continue;
    const p = s.provinces[a.cell];
    if (!p || (p.owner !== n && p.core !== n)) continue;
    const best = nearestArmy(idle, used, a.x, a.y, armyPower(a) * 1.3);
    if (best && cmd(ctx, { type: 'attackArmy', armies: [best.id], target: a.id })) used.add(best.id);
  }
  for (const p of s.provinces) {
    if (!p || p.owner >= 0 || p.core !== n) continue;
    const c = s.map.cells[p.id];
    const best = nearestArmy(idle, used, c.x, c.y, 5);
    if (best && cmd(ctx, { type: 'move', armies: [best.id], cell: p.id })) used.add(best.id);
  }

  // 2. Defend threatened provinces (capital first).
  // Only cities (stars) get reinforced reactively; rural ground is traded for tempo.
  const threatened = ctx.myProvinces
    .filter((id) => s.map.cells[id].isCity)
    .map((id) => ({ id, t: threatAt(ctx, id) * (id === nat.capital ? 2 : 1.2) }))
    .filter((x) => x.t > 8)
    .sort((a, b) => b.t - a.t)
    .slice(0, 4);
  for (const th of threatened) {
    const c = s.map.cells[th.id];
    let have = 0;
    for (const a of ctx.myArmies) if (a.domain === 'land' && dist(a.x, a.y, c.x, c.y) < 12) have += armyPower(a);
    if (have >= th.t * 0.9) {
      for (const a of ctx.myArmies) if (dist(a.x, a.y, c.x, c.y) < 12) used.add(a.id);
      continue;
    }
    const cands = idle.filter((a) => !used.has(a.id) && dist(a.x, a.y, c.x, c.y) < 260).sort((a, b) => dist(a.x, a.y, c.x, c.y) - dist(b.x, b.y, c.x, c.y));
    for (const a of cands) {
      if (have >= th.t) break;
      if (dist(a.x, a.y, capCell.x, capCell.y) < 5 && th.id !== nat.capital && threatAt(ctx, nat.capital) > 0) continue;
      if (cmd(ctx, { type: 'move', armies: [a.id], cell: th.id })) {
        used.add(a.id);
        have += armyPower(a);
      }
    }
  }

  // 3. Offensive operations: estimate each battle with the real combat model and
  //    commit a concentrated force when it should win; otherwise mass at the border.
  if (ctx.enemies.length || s.provinces.some((p) => p && p.owner < 0)) {
    let targets = enemyTargets(ctx);
    if (!targets.length) targets = overseasTargets(ctx);
    // Required odds: skilled and aggressive AIs accept narrower margins.
    const need = 1.45 - nat.aggression * 0.35 - (ctx.skill >= 1 ? 0.1 : 0) + (ctx.skill < 0.5 ? 0.25 : 0);
    const scored = targets.map((t) => ({ t, defenders: ctx.seenEnemies.filter((e) => e.domain === 'land' && !e.embarked && dist(e.x, e.y, s.map.cells[t.cell].x, s.map.cells[t.cell].y) < 15) }));
    // Cities (stars) first, then weakly defended ground.
    scored.sort((a, b) => b.t.value - a.t.value || a.t.defense - b.t.defense);
    for (const { t, defenders } of scored.slice(0, 10)) {
      const c = s.map.cells[t.cell];
      const cands = idle
        .filter((a) => !used.has(a.id))
        .filter((a) => !(dist(a.x, a.y, capCell.x, capCell.y) < 5 && garrisonNeeded(ctx)))
        .filter((a) => dist(a.x, a.y, c.x, c.y) < 260)
        .sort((a, b) => dist(a.x, a.y, c.x, c.y) - dist(b.x, b.y, c.x, c.y));
      if (!cands.length) continue;
      const group: Army[] = [];
      let odds = 0;
      for (const a of cands.slice(0, 6)) {
        group.push(a);
        odds = defenders.length ? battleOdds(s, group, defenders, t.cell) : Infinity;
        if (odds >= need + 0.3) break;
      }
      if (odds >= need) {
        for (const a of group) {
          const ranged = a.units.every((u) => UNITS[u.type].range > 0);
          if (ranged && defenders.length) {
            if (cmd(ctx, { type: 'attackArmy', armies: [a.id], target: defenders[0].id })) used.add(a.id);
            continue;
          }
          if (cmd(ctx, { type: 'move', armies: [a.id], cell: t.cell })) used.add(a.id);
        }
      } else if (t.value > 1 && odds > need * 0.4) {
        // Not strong enough yet: gather the group in our border province next to the target.
        const stage = s.map.cells[t.cell].neighbors.find((nb) => s.provinces[nb]?.owner === n);
        if (stage === undefined) continue;
        for (const a of group) {
          if (a.cell === stage) {
            used.add(a.id); // already waiting at the staging point
            continue;
          }
          if (cmd(ctx, { type: 'move', armies: [a.id], cell: stage })) used.add(a.id);
        }
      }
    }
  }

  // 4. Consolidate: idle armies deep inside move toward the front.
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

/**
 * Estimated battle outcome with the real combat model: how many rounds our
 * group survives divided by how many rounds the defenders survive (>1 = we win).
 */
function battleOdds(s: GameState, attackers: Army[], defenders: Army[], cell: number): number {
  const c = s.map.cells[cell];
  const atk: Army = { ...attackers[0], units: attackers.flatMap((a) => a.units), path: [cell], order: { kind: 'move' }, landedAt: undefined };
  const def: Army = { ...defenders[0], units: defenders.flatMap((a) => a.units), x: c.x, y: c.y, cell, path: [], order: { kind: 'idle' } };
  const ourDmg = estimateDamage(s, atk, def, 'attack');
  const theirDmg = estimateDamage(s, def, atk, 'defense');
  const ourHp = atk.units.reduce((t, u) => t + u.hp, 0);
  const theirHp = def.units.reduce((t, u) => t + u.hp, 0);
  if (ourDmg <= 0) return 0;
  if (theirDmg <= 0) return Infinity;
  return ourHp / theirDmg / (theirHp / ourDmg);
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
  const { s } = ctx;
  for (const a of ctx.myArmies) {
    if (a.domain !== 'air' || !a.units.length) continue;
    if (a.air !== 'grounded' && a.order.kind !== 'patrol') continue;
    if (!baseValid(s, a)) continue;
    const hpFrac = a.units.reduce((t, u) => t + u.hp, 0) / a.units.reduce((t, u) => t + UNITS[u.type].hp, 0);
    if (hpFrac < 0.5) {
      if (a.order.kind === 'patrol') cmd(ctx, { type: 'returnBase', army: a.id });
      continue;
    }
    const fighters = a.units.filter((u) => UNITS[u.type].attack.air >= 15).length;
    if (!ctx.enemies.length) {
      // Peacetime: fighters stand on interception duty.
      if (fighters && a.order.kind === 'idle' && a.air === 'grounded') cmd(ctx, { type: 'intercept', army: a.id });
      continue;
    }
    if (hasWarhead(a)) {
      if (a.air === 'grounded') aiStrikeWithWarhead(ctx, a);
      continue;
    }
    if (a.air === 'grounded' && a.units.length < (ctx.day >= 4 ? 3 : 2)) {
      if (fighters && a.order.kind === 'idle') cmd(ctx, { type: 'intercept', army: a.id });
      continue;
    }
    const home = basePos(s, a)!;
    const range = airRange(s, a);
    const bombers = a.units.length - fighters;
    if (bombers > fighters) {
      if (a.air !== 'grounded') continue;
      let best: Army | null = null;
      let bv = 0;
      for (const e of ctx.seenEnemies) {
        if (e.domain === 'air' || isAirborne(e) || dist(home.x, home.y, e.x, e.y) > range) continue;
        if (isStealthy(e)) continue;
        const v = armyPower(e) * (e.inCombat ? 1.5 : 1);
        if (v > bv) {
          bv = v;
          best = e;
        }
      }
      if (best) cmd(ctx, { type: 'airStrike', army: a.id, targetArmy: best.id });
      else if (a.units.some((u) => UNITS[u.type].infraDamage)) {
        const city = s.provinces.find((p) => p && isAtWar(s, ctx.n, p.owner) && p.owner >= 0 && s.map.cells[p.id].isCity && dist(home.x, home.y, s.map.cells[p.id].x, s.map.cells[p.id].y) < range);
        if (city) cmd(ctx, { type: 'airStrike', army: a.id, targetCell: city.id });
      }
    } else {
      // Fighters patrol over the most threatened own province within range, else intercept.
      let best = -1;
      let bv = 5;
      for (const id of ctx.myProvinces) {
        const c = s.map.cells[id];
        if (dist(home.x, home.y, c.x, c.y) > range) continue;
        const v = threatAt(ctx, id);
        if (v > bv) {
          bv = v;
          best = id;
        }
      }
      if (best >= 0) {
        const c = s.map.cells[best];
        if (a.order.kind !== 'patrol' || dist(a.order.x, a.order.y, c.x, c.y) > 40) cmd(ctx, { type: 'patrol', army: a.id, x: c.x, y: c.y });
      } else if (a.order.kind === 'patrol') cmd(ctx, { type: 'returnBase', army: a.id });
      else if (a.order.kind === 'idle') cmd(ctx, { type: 'intercept', army: a.id });
    }
  }
}

/** One-use weapons: hit the strongest visible enemy concentration in range, never near our own forces. */
function aiStrikeWithWarhead(ctx: Ctx, a: Army): void {
  const { s } = ctx;
  const home = basePos(s, a);
  if (!home) return;
  const range = airRange(s, a);
  let radius = 0;
  for (const u of a.units) radius = Math.max(radius, UNITS[u.type].warhead?.radius ?? 0);
  let best: Army | null = null;
  let bv = 8;
  for (const e of ctx.seenEnemies) {
    if (e.domain === 'air' || dist(home.x, home.y, e.x, e.y) > range) continue;
    if (ctx.myArmies.some((m) => m.domain !== 'air' && dist(m.x, m.y, e.x, e.y) < radius + 10)) continue;
    const v = armyPower(e);
    if (v > bv) ((bv = v), (best = e));
  }
  if (best) cmd(ctx, { type: 'airStrike', army: a.id, targetArmy: best.id });
}

function aiNavy(ctx: Ctx): void {
  const { s } = ctx;
  for (const a of ctx.myArmies) {
    if (a.domain !== 'sea' || a.inCombat || a.path.length) continue;
    if (!ctx.enemies.length) continue;
    if (a.units.every((u) => UNITS[u.type].transportCapacity)) continue; // transports stay home
    let best: Army | null = null;
    let bd = 350;
    for (const e of ctx.seenEnemies) {
      if (!(e.domain === 'sea' || e.embarked)) continue;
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
    if (armyRange(a) > 0) {
      const tgt = ctx.seenEnemies.find((e) => e.domain === 'land' && dist(a.x, a.y, e.x, e.y) < 220);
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
      accept = losing || nat.passive || (manyWars && warAge > GAME_DAY) || (warAge > GAME_DAY * 3 && rand(s) < 0.5);
      if (myP > theirP * 1.5 && nat.aggression > 0.5 && !nat.passive) accept = false;
      break;
    }
    case 'rightOfWay':
      accept = !ctx.borders.has(other) || theirP < myP * 0.8 || isAllied(s, n, other);
      break;
    case 'sharedVision':
      accept = rand(s) < 0.6 || isAllied(s, n, other);
      break;
    case 'nap':
      accept = nat.passive || theirP > myP * 0.8 || rand(s) < 0.4;
      break;
    case 'trade': {
      const t = p.trade;
      accept = !!t && canAfford(nat.res, t.get ?? {}) && tradeValue(s, t.give ?? {}, true) >= tradeValue(s, t.get ?? {}) * 1.1;
      break;
    }
    default:
      break;
  }
  applyCommand(s, n, { type: 'respond', proposal: p.id, accept });
}

function aiDiplomacy(ctx: Ctx): void {
  const { s, n, nat } = ctx;
  for (const p of s.proposals.filter((x) => x.to === n && s.tick - x.createdAt > 20)) aiRespond(ctx, p);
  // Coalition invitations: join when it shares an enemy or protects us.
  for (const co of s.coalitions) {
    if (!co.invites.includes(n) || nat.coalition) continue;
    const leader = co.leader;
    const sharedEnemy = ctx.enemies.some((e) => s.relations[leader][e] === 'war');
    if (sharedEnemy || (ctx.power[n] < ctx.power[leader] && rand(s) < 0.5)) cmd(ctx, { type: 'joinCoalition', coalition: co.id });
  }
  const myP = ctx.power[n] + 1;

  for (const e of ctx.enemies) {
    const theirP = ctx.power[e] + 1;
    if ((myP < theirP * 0.55 || nat.passive) && s.tick - s.warSince[n][e] > GAME_DAY / 2 && rand(s) < 0.3) cmd(ctx, { type: 'offerPeace', target: e });
  }

  // Neutral controllers never start wars.
  if (nat.passive || ctx.day <= WAR_GRACE_DAYS) return;
  const maxWars = nat.aggression > 0.7 ? 2 : 1;
  if (ctx.enemies.filter((e) => e >= 0).length >= maxWars) return;
  if (rand(s) > 0.12 + nat.aggression * 0.25) return;
  let best = -1;
  let bestScore = 0;
  for (const o of ctx.borders) {
    if (!s.nations[o].alive || !warAllowed(s, n, o).ok || napInForce(s, n, o)) continue;
    const ratio = myP / (ctx.power[o] + 1);
    const need = 1.35 - nat.aggression * 0.4;
    if (ratio < need) continue;
    const busy = s.nations.filter((x) => x.alive && s.relations[o][x.id] === 'war').length;
    const score = ratio + busy * 0.3 * ctx.skill + rand(s) * 0.3;
    if (score > bestScore) {
      bestScore = score;
      best = o;
    }
  }
  if (best >= 0) cmd(ctx, { type: 'declareWar', target: best });

  // Occasionally build coalitions against a common enemy.
  if (s.settings.coalitions && ctx.enemies.length && rand(s) < 0.1) {
    const e = ctx.enemies[0];
    const friend = s.nations.find((x) => x.alive && x.id !== n && !x.coalition && s.relations[x.id][e] === 'war' && !isAtWar(s, n, x.id));
    if (friend) cmd(ctx, { type: 'invite', target: friend.id });
  }
}

// ---------------------------------------------------------------------------

export function stepAI(s: GameState): void {
  if (s.over) return;
  const slot = s.tick % AI_PERIOD;
  let terr: number[] | null = null;
  for (const nat of s.nations) {
    if (!nat.alive || !nat.ai) continue;
    if ((nat.id * 7) % AI_PERIOD !== slot) continue;
    terr ??= territory(s);
    try {
      const ctx = buildCtx(s, nat.id, terr);
      const phase = Math.floor(s.tick / AI_PERIOD) % 4;
      // Tutorial neighbours only defend what they have: no economy, no new units.
      const sparring = !!s.settings.tutorial && nat.passive;
      aiMerge(ctx);
      aiLand(ctx);
      aiAir(ctx);
      aiNavy(ctx);
      if (phase === 0 && !sparring) aiResearch(ctx);
      if (phase === 1 && !sparring) aiBuild(ctx);
      if ((phase === 2 || phase === 0) && !sparring) aiRecruit(ctx);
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
}

export type { ResKey };
