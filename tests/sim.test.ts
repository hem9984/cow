import { describe, expect, it } from 'vitest';
import { createGame, deserializeState, makeArmy, makeUnit, serializeState } from '../src/sim/setup';
import { step } from '../src/sim/tick';
import { applyCommand } from '../src/sim/commands';
import { findPath } from '../src/sim/path';
import { nationIncome } from '../src/sim/economy';
import { generateMap, validateMap, edgeType } from '../src/sim/mapgen';
import { buildSnapshot, applySnapshot, newSnapshotCache } from '../src/sim/view';
import { validateResearchGraph, RESEARCH, unitNodeId } from '../src/sim/data/research';
import { UNITS, UNIT_TYPES } from '../src/sim/data/units';
import { BUILDING_TYPES } from '../src/sim/data/buildings';
import { SCENARIOS } from '../src/sim/data/scenarios';
import { GAME_DAY, GAME_HOUR } from '../src/sim/constants';
import type { GameState } from '../src/sim/types';
import { RES_KEYS, TARGET_CLASSES } from '../src/sim/types';
import { findArmy, isAtWar, totalStars } from '../src/sim/util';
import { army, borderPair, clearArmies, game, neighbours, quiet, run, war } from './helpers';

const rich = (s: GameState, n: number) => (s.nations[n].res = { money: 1e5, food: 1e5, manpower: 1e5, steel: 1e5, oil: 1e5, goods: 1e5 });

describe('data contracts', () => {
  it('defines the full unit catalogue with tables for all six target classes', () => {
    expect(UNIT_TYPES.length).toBeGreaterThanOrEqual(49);
    for (const t of UNIT_TYPES) {
      const d = UNITS[t];
      for (const c of TARGET_CLASSES) {
        expect(d.attack[c]).toBeGreaterThanOrEqual(0);
        expect(d.defense[c]).toBeGreaterThanOrEqual(0);
      }
      expect(d.hp).toBeGreaterThan(0);
      expect(d.time).toBeGreaterThan(0);
      expect(d.protection).toBeLessThanOrEqual(0.75);
      for (const k of Object.keys(d.cost)) expect(RES_KEYS).toContain(k);
    }
    expect(BUILDING_TYPES).toEqual(expect.arrayContaining(['barracks', 'tankFactory', 'ordnanceFactory', 'aircraftFactory', 'shipyard', 'airfield', 'navalBase', 'industry', 'transport', 'fortifications', 'bunker', 'coastalBattery', 'aaEmplacement']));
    // Spec example values.
    expect(UNITS.infantry.attack).toMatchObject({ soft: 8, light: 3, heavy: 1 });
    expect(UNITS.mediumTank.attack).toMatchObject({ soft: 18, light: 14, heavy: 10 });
    expect(UNITS.fighter.attack.air).toBe(20);
    expect(UNITS.destroyer.attack).toMatchObject({ air: 5, surface: 9, sub: 22 });
    expect(UNITS.infantry.cost).toEqual({ money: 100, food: 80, manpower: 100, steel: 20 });
  });

  it('research graph is a DAG with five levels for main units', () => {
    expect(validateResearchGraph()).toEqual([]);
    expect(RESEARCH.some((n) => n.id === unitNodeId('mediumTank', 5))).toBe(true);
    expect(validateResearchGraph([...RESEARCH, { ...RESEARCH[0], id: 'x', prereqs: ['y'] }, { ...RESEARCH[0], id: 'y', prereqs: ['x'] }]).some((e) => e.startsWith('cycle'))).toBe(true);
  });

  it('scenarios include a 100-player world', () => {
    expect(SCENARIOS.find((s) => s.id === 'world')!.nations).toBe(100);
  });
});

describe('map generation', () => {
  it('is deterministic for a seed and valid', () => {
    const a = generateMap(5, 6, 'small');
    const b = generateMap(5, 6, 'small');
    expect(JSON.stringify(a.map)).toBe(JSON.stringify(b.map));
    expect(validateMap(a.map)).toEqual([]);
  });

  it('awards exactly 10 stars per major city and none elsewhere', () => {
    const s = game(3);
    for (const c of s.map.cells) expect(c.stars).toBe(c.isCity ? 10 : 0);
    for (const n of s.nations) expect(s.map.cells[n.capital].stars).toBe(10);
    expect(totalStars(s)).toBe(s.map.cells.filter((c) => c.isCity).length * 10);
  });

  it('gives every nation a capital, provinces and distinct colours and codes', () => {
    const s = game(4, 8, 'medium');
    expect(new Set(s.nations.map((n) => n.color)).size).toBe(8);
    expect(new Set(s.nations.map((n) => n.code)).size).toBe(8);
    for (const n of s.nations) expect(s.provinces[n.capital]?.owner).toBe(n.id);
  });

  it('classifies edges (land, sea, embarkation, strait)', () => {
    const m = generateMap(9, 6, 'medium').map;
    const kinds = new Set<string>();
    for (const c of m.cells) for (const nb of [...c.neighbors, ...(c.straits ?? [])]) kinds.add(edgeType(m, c.id, nb)!);
    expect(kinds.has('land')).toBe(true);
    expect(kinds.has('sea')).toBe(true);
    expect(kinds.has('embarkation')).toBe(true);
  });

  it('supports a 100-nation world map', () => {
    const s = createGame({ scenario: 'world', seed: 1 });
    expect(s.nations.length).toBe(100);
    expect(validateMap(s.map)).toEqual([]);
    expect(s.settings.coalitionCap).toBe(10);
    expect(s.settings.victory.starThreshold).toBeLessThanOrEqual(totalStars(s));
    expect(new Set(s.nations.map((n) => n.code)).size).toBe(100);
  }, 60000);
});

describe('save/load', () => {
  it('round-trips state through serialization', () => {
    const s = game(8);
    run(s, 200);
    const back = deserializeState(serializeState(s));
    expect(serializeState(back)).toBe(serializeState(s));
    step(s);
    step(back);
    expect(serializeState(back)).toBe(serializeState(s));
  });
});

describe('movement', () => {
  it('moves an army along a path to its destination', () => {
    const s = game(1);
    clearArmies(s);
    const cap = s.nations[0].capital;
    const target = s.provinces.find((p) => p && p.owner === 0 && p.id !== cap && findPath(s, makeArmy(s, 0, cap, [makeUnit('infantry')]), p.id)?.length === 2)!.id;
    s.armies = [];
    const a = army(s, 0, cap, [['infantry', 1]]);
    expect(applyCommand(s, 0, { type: 'move', armies: [a.id], cell: target }).ok).toBe(true);
    run(s, 3000);
    expect(a.cell).toBe(target);
    expect(a.order.kind).toBe('idle');
  });

  it('queues waypoints after the current route', () => {
    const s = game(1);
    clearArmies(s);
    const cap = s.nations[0].capital;
    const own = s.provinces.filter((p) => p && p.owner === 0 && p.id !== cap).map((p) => p!.id);
    const a = army(s, 0, cap, [['infantry', 1]]);
    expect(applyCommand(s, 0, { type: 'move', armies: [a.id], cell: own[0] }).ok).toBe(true);
    expect(applyCommand(s, 0, { type: 'move', armies: [a.id], cell: own[1], append: true }).ok).toBe(true);
    expect(a.waypoints).toEqual([own[1]]);
    run(s, 12000);
    expect(a.cell).toBe(own[1]);
  });

  it('refuses peaceful foreign territory without access, with a stable error code', () => {
    const s = game(2);
    const [x, y] = neighbours(s);
    const pair = borderPair(s, x, y)!;
    const a = army(s, x, pair[0], [['infantry', 1]]);
    const r = applyCommand(s, x, { type: 'move', armies: [a.id], cell: pair[1] });
    expect(r.ok).toBe(false);
    expect(r.code).toBe('no_access');
    expect(r.data?.nation).toBe(y);
    // Granting right of way (directional) allows it.
    expect(applyCommand(s, y, { type: 'grantAccess', target: x, kind: 'rightOfWay', grant: true }).ok).toBe(true);
    expect(applyCommand(s, x, { type: 'move', armies: [a.id], cell: pair[1] }).ok).toBe(true);
    // Revoking it revalidates the order.
    applyCommand(s, y, { type: 'grantAccess', target: x, kind: 'rightOfWay', grant: false });
    run(s, 2000);
    expect(s.provinces[a.cell]!.owner).toBe(x);
  });

  it('captures an undefended enemy province only with an eligible ground formation', () => {
    const s = game(5);
    clearArmies(s);
    const [x, y] = neighbours(s);
    const pair = borderPair(s, x, y)!;
    war(s, x, y);
    const arty = army(s, x, pair[0], [['fieldArtillery', 2]]);
    applyCommand(s, x, { type: 'move', armies: [arty.id], cell: pair[1] });
    run(s, 3000);
    expect(s.provinces[pair[1]]!.owner).toBe(y); // support units cannot capture
    const inf = army(s, x, pair[0], [['infantry', 2]]);
    applyCommand(s, x, { type: 'move', armies: [inf.id], cell: pair[1] });
    run(s, 3000);
    expect(s.provinces[pair[1]]!.owner).toBe(x);
  });

  it('defenders stop capture and trigger combat', () => {
    const s = game(6);
    clearArmies(s);
    const [x, y] = neighbours(s);
    const pair = borderPair(s, x, y)!;
    war(s, x, y);
    const atk = army(s, x, pair[0], [['infantry', 1]]);
    army(s, y, pair[1], [['infantry', 4]]);
    applyCommand(s, x, { type: 'move', armies: [atk.id], cell: pair[1] });
    run(s, 2500);
    expect(s.provinces[pair[1]]!.owner).toBe(y);
    expect(s.events.some((e) => e.kind === 'battle')).toBe(true);
  });

  it('artillery bombards in range without entering the province or capturing it', () => {
    const s = game(7);
    clearArmies(s);
    const [x, y] = neighbours(s);
    const pair = borderPair(s, x, y)!;
    war(s, x, y);
    const art = army(s, x, pair[0], [['fieldArtillery', 3]]);
    const def = army(s, y, pair[1], [['infantry', 1]]);
    const hp = def.units[0].hp;
    expect(applyCommand(s, x, { type: 'bombard', armies: [art.id], target: def.id }).ok).toBe(true);
    run(s, GAME_HOUR * 2);
    expect(art.cell).toBe(pair[0]);
    expect(art.inCombat).toBe(false);
    expect(findArmy(s, def.id)?.units[0]?.hp ?? 0).toBeLessThan(hp);
    expect(s.provinces[pair[1]]!.owner).toBe(y);
  });

  it('plans sea routes with embarkation for land armies when no land route exists', () => {
    for (let seed = 1; seed < 30; seed++) {
      const s = quiet(createGame({ seed, nations: 4, mapSize: 'small' }));
      const islands = new Set(s.map.cells.filter((c) => c.land).map((c) => c.island));
      if (islands.size < 2) continue;
      const own = s.provinces.find((p) => p && p.owner === 0)!;
      const other = s.map.cells.find((c) => c.land && c.island !== s.map.cells[own.id].island && s.provinces[c.id]?.owner === 0);
      if (!other) continue;
      const a = makeArmy(s, 0, own.id, [makeUnit('infantry')]);
      const path = findPath(s, a, other.id);
      if (!path) continue;
      expect(path.some((c) => !s.map.cells[c].land) || path.some((c, i) => i > 0 && s.map.cells[path[i - 1]].straits?.includes(c))).toBe(true);
      return;
    }
  });
});

describe('troop transports', () => {
  it('embarks, carries and disembarks; cargo is lost when the transports sink', () => {
    for (let seed = 1; seed < 40; seed++) {
      const s = game(seed);
      clearArmies(s);
      const coast = s.provinces.find((p) => p && p.owner === 0 && s.map.cells[p.id].coastal);
      if (!coast) continue;
      const sea = s.map.cells[coast.id].neighbors.find((n) => !s.map.cells[n].land)!;
      const fleet = army(s, 0, sea, [['troopTransport', 1]]);
      const troops = army(s, 0, coast.id, [['infantry', 3]]);
      expect(applyCommand(s, 0, { type: 'embark', army: troops.id, fleet: fleet.id }).ok).toBe(true);
      expect(troops.carriedBy).toBe(fleet.id);
      // Capacity is enforced.
      const big = army(s, 0, coast.id, [['infantry', 6]]);
      expect(applyCommand(s, 0, { type: 'embark', army: big.id, fleet: fleet.id }).code).toBe('capacity');
      run(s, GAME_HOUR * 2);
      // Disembark back to the same coast.
      expect(applyCommand(s, 0, { type: 'disembark', army: troops.id, cell: coast.id }).ok).toBe(true);
      run(s, GAME_HOUR * 5);
      expect(troops.carriedBy).toBeUndefined();
      expect(troops.cell).toBe(coast.id);
      // Re-embark and sink the transport.
      expect(applyCommand(s, 0, { type: 'embark', army: troops.id, fleet: fleet.id }).ok).toBe(true);
      fleet.units = [];
      run(s, 2);
      expect(s.armies.includes(troops)).toBe(false);
      return;
    }
    throw new Error('no coastal province found');
  });
});

describe('economy', () => {
  it('produces resources over time and never goes negative', () => {
    const s = game(10);
    const before = s.nations[0].res.money;
    expect(nationIncome(s, 0).money).toBeGreaterThan(0);
    run(s, GAME_HOUR * 4);
    expect(s.nations[0].res.money).toBeGreaterThan(before);
    s.nations[0].res.food = 0;
    for (let i = 0; i < 150; i++) army(s, 0, s.nations[0].capital, [['infantry', 10]]);
    run(s, 200);
    for (const k of RES_KEYS) expect(s.nations[0].res[k]).toBeGreaterThanOrEqual(0);
    expect(s.nations[0].shortage).toContain('food');
  });

  it('builds buildings and produces units at facilities, charging the cost', () => {
    const s = game(11);
    const me = 0;
    rich(s, me);
    const cap = s.nations[me].capital;
    const money = s.nations[me].res.money;
    expect(applyCommand(s, me, { type: 'build', cell: cap, building: 'transport' }).ok).toBe(true);
    expect(s.nations[me].res.money).toBeLessThan(money);
    expect(applyCommand(s, me, { type: 'build', cell: cap, building: 'bunker' }).code).toBe('slot_busy');
    run(s, s.provinces[cap]!.construction!.total + 1);
    expect(s.provinces[cap]!.buildings.transport).toBe(1);
    // Parallel production: one slot per facility.
    expect(applyCommand(s, me, { type: 'produce', cell: cap, unit: 'infantry', count: 1 }).ok).toBe(true);
    expect(applyCommand(s, me, { type: 'produce', cell: cap, unit: 'lightTank', count: 1 }).ok).toBe(true);
    const units0 = s.armies.filter((a) => a.owner === me).reduce((t, a) => t + a.units.length, 0);
    run(s, 2000);
    const units1 = s.armies.filter((a) => a.owner === me).reduce((t, a) => t + a.units.length, 0);
    expect(units1 - units0).toBe(2);
  });

  it('requires the right facility and level for each unit', () => {
    const s = game(12);
    const me = 0;
    rich(s, me);
    const rural = s.provinces.find((p) => p && p.owner === me && !s.map.cells[p.id].isCity)!.id;
    expect(applyCommand(s, me, { type: 'produce', cell: rural, unit: 'infantry', count: 1 }).code).toBe('facility');
    const cap = s.nations[me].capital;
    s.nations[me].done.push(unitNodeId('heavyTank', 1));
    s.nations[me].tech.heavyTank = 1;
    expect(applyCommand(s, me, { type: 'produce', cell: cap, unit: 'heavyTank', count: 1 }).code).toBe('facility');
  });

  it('cancelling refunds 50% of the unspent value', () => {
    const s = game(13);
    const me = 0;
    const cap = s.nations[me].capital;
    const money0 = s.nations[me].res.money;
    applyCommand(s, me, { type: 'produce', cell: cap, unit: 'infantry', count: 1 });
    const job = s.provinces[cap]!.queue[0];
    const spent = money0 - s.nations[me].res.money;
    const m1 = s.nations[me].res.money;
    expect(applyCommand(s, me, { type: 'cancelJob', job: job.id }).ok).toBe(true);
    expect(s.nations[me].res.money - m1).toBeCloseTo(spent * 0.5, 0);
    expect(applyCommand(s, me, { type: 'cancelJob', job: job.id }).code).toBe('no_job');
  });

  it('researches nodes along the DAG and unlocks production of that level only', () => {
    const s = game(14);
    const me = 0;
    rich(s, me);
    expect(applyCommand(s, me, { type: 'research', node: unitNodeId('infantry', 2) }).code).toBe('too_early');
    s.tick = GAME_DAY * 9;
    expect(applyCommand(s, me, { type: 'research', node: unitNodeId('heavyTank', 1) }).code).toBe('prereq');
    expect(applyCommand(s, me, { type: 'research', node: unitNodeId('infantry', 2) }).ok).toBe(true);
    expect(applyCommand(s, me, { type: 'research', node: unitNodeId('infantry', 2) }).code).toBe('in_progress');
    const inf = army(s, me, s.nations[me].capital, [['infantry', 1]]);
    run(s, s.nations[me].research[0].total + 2);
    expect(s.nations[me].tech.infantry).toBe(2);
    expect(inf.units[0].level).toBe(1); // deployed forces are not upgraded automatically
    // Upgrading takes time and keeps HP percentage.
    inf.units[0].hp /= 2;
    inf.lastCombat = s.tick + GAME_HOUR * 10; // suppress healing for the check
    expect(applyCommand(s, me, { type: 'upgrade', army: inf.id }).ok).toBe(true);
    expect(inf.units[0].level).toBe(1);
    run(s, GAME_HOUR * 2 + 2);
    expect(inf.units[0].level).toBe(2);
    expect(inf.units[0].hp / (UNITS.infantry.hp * 1.12)).toBeCloseTo(0.5, 1);
  });

  it('market trades move prices and validate amounts', () => {
    const s = game(15);
    const p0 = s.market.price.oil;
    expect(applyCommand(s, 0, { type: 'marketBuy', res: 'oil', amount: 500 }).ok).toBe(true);
    expect(s.market.price.oil).toBeGreaterThan(p0);
    expect(applyCommand(s, 0, { type: 'marketBuy', res: 'oil', amount: -5 }).ok).toBe(false);
  });

  it('strategic damage disables buildings and repairs restore them', () => {
    const s = game(16);
    const me = 0;
    rich(s, me);
    const cap = s.nations[me].capital;
    const p = s.provinces[cap]!;
    p.bhp.barracks = 0;
    expect(applyCommand(s, me, { type: 'produce', cell: cap, unit: 'infantry', count: 1 }).code).toBe('facility_disabled');
    expect(applyCommand(s, me, { type: 'repair', cell: cap, building: 'barracks' }).ok).toBe(true);
    run(s, p.construction!.total + 1);
    expect(p.bhp.barracks).toBeUndefined();
    expect(applyCommand(s, me, { type: 'produce', cell: cap, unit: 'infantry', count: 1 }).ok).toBe(true);
  });
});

describe('diplomacy', () => {
  it('handles proposals, peace and non-aggression pacts', () => {
    const s = game(20);
    const [a, b] = neighbours(s);
    expect(applyCommand(s, a, { type: 'propose', to: b, kind: 'nap' }).ok).toBe(true);
    const p = s.proposals.find((x) => x.kind === 'nap')!;
    expect(applyCommand(s, b, { type: 'respond', proposal: p.id, accept: true }).ok).toBe(true);
    expect(applyCommand(s, a, { type: 'declareWar', target: b }).code).toBe('nap');
    expect(applyCommand(s, a, { type: 'cancelNap', target: b }).ok).toBe(true);
    expect(applyCommand(s, a, { type: 'declareWar', target: b }).code).toBe('nap');
    run(s, GAME_HOUR * 13);
    expect(applyCommand(s, a, { type: 'declareWar', target: b }).ok).toBe(true);
    expect(isAtWar(s, a, b)).toBe(true);
    expect(applyCommand(s, a, { type: 'offerPeace', target: b }).ok).toBe(true);
    const peace = s.proposals.find((x) => x.kind === 'peace')!;
    expect(applyCommand(s, b, { type: 'respond', proposal: peace.id, accept: true }).ok).toBe(true);
    expect(isAtWar(s, a, b)).toBe(false);
    expect(applyCommand(s, a, { type: 'declareWar', target: b }).code).toBe('truce');
  });

  it('shares intelligence directionally', () => {
    const s = game(21);
    const [a, b] = [0, 1];
    expect(applyCommand(s, a, { type: 'grantAccess', target: b, kind: 'sharedVision', grant: true }).ok).toBe(true);
    expect(s.sharedVision[a][b]).toBe(true);
    expect(s.sharedVision[b][a]).toBe(false);
  });

  it('supports coalition invite, kick, leadership transfer and dissolve; FFA disables coalitions', () => {
    const s = game(22);
    expect(applyCommand(s, 0, { type: 'createCoalition', name: 'Entente' }).ok).toBe(true);
    const co = s.coalitions[0];
    expect(applyCommand(s, 0, { type: 'invite', target: 1 }).ok).toBe(true);
    expect(applyCommand(s, 1, { type: 'joinCoalition', coalition: co.id }).ok).toBe(true);
    expect(applyCommand(s, 1, { type: 'invite', target: 2 }).code).toBe('not_leader');
    expect(applyCommand(s, 0, { type: 'transferLeadership', target: 1 }).ok).toBe(true);
    expect(applyCommand(s, 1, { type: 'kick', target: 0 }).ok).toBe(true);
    expect(s.nations[0].coalition).toBe(0);
    expect(applyCommand(s, 1, { type: 'dissolveCoalition' }).ok).toBe(true);
    expect(s.coalitions.length).toBe(0);
    const f = quiet(createGame({ seed: 3, nations: 4, mapSize: 'small', mode: 'ffa' }));
    expect(f.settings.coalitions).toBe(false);
    expect(applyCommand(f, 0, { type: 'createCoalition', name: 'No' }).code).toBe('ffa');
  });
});

describe('command validation', () => {
  it('rejects orders for armies the player does not own', () => {
    const s = game(30);
    const enemy = s.armies.find((a) => a.owner === 1)!;
    const r = applyCommand(s, 0, { type: 'move', armies: [enemy.id], cell: s.nations[0].capital });
    expect(r.ok).toBe(false);
    expect(r.code).toBeTruthy();
  });

  it('survives garbage input without mutating state', () => {
    const s = game(31);
    const before = serializeState(s);
    const junk: unknown[] = [null, 5, 'x', [], { type: 'move' }, { type: 'move', armies: 'all', cell: 1 }, { type: 'produce', cell: -1, unit: 'tank', count: 1e9 }, { type: 'build', cell: 1e9, building: '__proto__' }, { type: 'research', node: { a: 1 } }, { type: 'trade', to: 1, give: { money: -1 }, get: {} }, { type: 'chat', to: 1, text: 5 }, { type: 'joinCoalition', coalition: 'x' }, { type: 'patrol', army: 1, x: NaN, y: 0 }, { type: 'cancelJob', job: 1.5 }, { type: 'nope' }];
    for (const j of junk) {
      const r = applyCommand(s, 0, j as never);
      expect(r.ok).toBe(false);
      expect(typeof r.code).toBe('string');
    }
    expect(serializeState(s)).toBe(before);
  });
});

describe('fog of war snapshots', () => {
  it('hides other nations private data and unseen armies', () => {
    const s = game(40, 6, 'medium');
    const snap = buildSnapshot(s, 0, null);
    for (const n of snap.nations) if (n.id !== 0) expect(n.res.money).toBe(0);
    const far = s.armies.filter((a) => a.owner !== 0 && !snap.armies.some((x) => x.id === a.id));
    expect(far.length).toBeGreaterThan(0);
    // Unknown provinces disclose no buildings.
    const vis = s.provinces.filter((p) => p && p.owner !== 0 && snap.provinces.find((q) => q.id === p.id)?.morale === -1);
    for (const p of vis) expect(Object.keys(snap.provinces.find((q) => q.id === p!.id)!.buildings).length).toBe(0);
  });

  it('delta snapshots merge into a client state', () => {
    const s = game(41);
    const cache = newSnapshotCache();
    const full = buildSnapshot(s, 0, cache);
    const local = deserializeState(serializeState(s));
    applySnapshot(local, { ...full, full: true });
    run(s, 300);
    const delta = buildSnapshot(s, 0, cache);
    expect(delta.provinces.length).toBeLessThan(full.provinces.length);
    applySnapshot(local, delta);
    expect(local.tick).toBe(s.tick);
    expect(local.nations[0].res.money).toBeCloseTo(s.nations[0].res.money, 5);
  });

  it('tracks explored cells per nation', () => {
    const s = game(42);
    run(s, 60);
    expect(s.nations[0].explored.length).toBeGreaterThan(0);
  });
});

describe('full AI game', () => {
  it('runs several days without invalid state', () => {
    const s = createGame({ seed: 77, nations: 6, mapSize: 'small' });
    for (let i = 0; i < GAME_DAY * 3; i++) {
      step(s);
      if (i % 500 === 0) {
        for (const n of s.nations) for (const k of RES_KEYS) expect(n.res[k]).toBeGreaterThanOrEqual(0);
        for (const a of s.armies) {
          expect(a.units.length).toBeGreaterThan(0);
          expect(Number.isFinite(a.x) && Number.isFinite(a.y)).toBe(true);
          for (const u of a.units) expect(u.hp).toBeGreaterThan(0);
        }
      }
    }
    expect(s.armies.length).toBeGreaterThan(0);
    expect(s.nations.some((n) => n.stats.unitsBuilt > 0)).toBe(true);
  }, 120000);
});
