// Acceptance tests required by spec section 15.
import { describe, expect, it } from 'vitest';
import { applyCommand } from '../src/sim/commands';
import { createGame } from '../src/sim/setup';
import { estimateDamage, fortProtection } from '../src/sim/combat';
import { stepAA, launch } from '../src/sim/air';
import { captureProvince } from '../src/sim/military';
import { checkVictory } from '../src/sim/victory';
import { buildSnapshot } from '../src/sim/view';
import { canSeeArmy } from '../src/sim/vision';
import { step } from '../src/sim/tick';
import { buildingMaxHp } from '../src/sim/data/buildings';
import { AA_COOLDOWN, CITY_STARS } from '../src/sim/constants';
import { bEff, bHp, damageBuilding, nationStars, starCells } from '../src/sim/util';
import type { GameState } from '../src/sim/types';
import { army, borderPair, clearArmies, fight, game, neighbours, run, setTerrain, war } from './helpers';

function cityOf(s: GameState, owner: number, notCapital = true): number {
  const id = starCells(s).find((c) => s.provinces[c]?.owner === owner && (!notCapital || s.nations[owner].capital !== c));
  if (id === undefined) throw new Error('no city');
  return id;
}

describe('victory stars (spec 03)', () => {
  it('capturing a major city transfers exactly 10 stars; recapture does not duplicate points', () => {
    const s = game(11);
    const [a, b] = neighbours(s);
    war(s, a, b);
    const city = cityOf(s, b);
    const sa = nationStars(s, a);
    const sb = nationStars(s, b);
    captureProvince(s, city, a);
    expect(nationStars(s, a)).toBe(sa + CITY_STARS);
    expect(nationStars(s, b)).toBe(sb - CITY_STARS);
    // Capturing it again (already owned) and back does not accumulate.
    captureProvince(s, city, b);
    captureProvince(s, city, a);
    captureProvince(s, city, a);
    expect(nationStars(s, a)).toBe(sa + CITY_STARS);
    expect(nationStars(s, b)).toBe(sb - CITY_STARS);
    // Ordinary provinces award no stars.
    const rural = s.provinces.find((p) => p && p.owner === b && !s.map.cells[p.id].isCity)!;
    captureProvince(s, rural.id, a);
    expect(nationStars(s, a)).toBe(sa + CITY_STARS);
  });

  it('reaching the threshold ends the match exactly once', () => {
    const s = game(12);
    const [a, b] = neighbours(s);
    war(s, a, b);
    const top = Math.max(...s.nations.map((n) => nationStars(s, n.id)));
    s.settings.victory.starThreshold = top + CITY_STARS;
    checkVictory(s);
    expect(s.over).toBe(false);
    while (nationStars(s, a) < top + CITY_STARS) captureProvince(s, cityOf(s, b, false), a);
    checkVictory(s);
    expect(s.over).toBe(true);
    expect(s.winner?.nations).toEqual([a]);
    const victories = () => s.events.filter((e) => e.kind === 'victory').length;
    expect(victories()).toBe(1);
    checkVictory(s);
    step(s);
    expect(victories()).toBe(1);
    // Commands are frozen.
    expect(applyCommand(s, a, { type: 'hireSpy' }).code).toBe('match_over');
  });

  it('coalition conquest sums current members without double counting', () => {
    const s = game(13);
    const [a, b] = neighbours(s);
    expect(applyCommand(s, a, { type: 'createCoalition', name: 'Axis' }).ok).toBe(true);
    expect(applyCommand(s, a, { type: 'invite', target: b }).ok).toBe(true);
    const co = s.coalitions[0];
    expect(applyCommand(s, b, { type: 'joinCoalition', coalition: co.id }).ok).toBe(true);
    const sum = nationStars(s, a) + nationStars(s, b);
    s.settings.victory.coalitionThreshold = sum;
    s.settings.victory.starThreshold = 0;
    checkVictory(s);
    expect(s.over).toBe(true);
    expect(new Set(s.winner!.nations)).toEqual(new Set([a, b]));
  });
});

describe('victory threshold sanity', () => {
  it('no nation starts at or near the star threshold, even on uneven small maps', () => {
    for (const seed of [2024, 1, 2, 3, 4, 5, 6, 7]) {
      const s = createGame({ scenario: 'duel', seed });
      const best = Math.max(...s.nations.map((n) => nationStars(s, n.id)));
      expect(s.settings.victory.starThreshold).toBeGreaterThanOrEqual(best + 2 * CITY_STARS);
      step(s);
      expect(s.over).toBe(false);
    }
  });
});

describe('ground combat balance (spec 07)', () => {
  function duel(defUnits: [Parameters<typeof army>[3][number][0], number][]): { winner: number; attacker: number; defender: number } {
    const s = game(21);
    clearArmies(s);
    const [a, b] = neighbours(s);
    const pair = borderPair(s, a, b)!;
    setTerrain(s, pair, 'plains');
    for (const c of pair) s.provinces[c]!.buildings = {};
    war(s, a, b);
    const atk = army(s, a, pair[0], [['mediumTank', 4]]);
    const def = army(s, b, pair[1], defUnits);
    expect(applyCommand(s, a, { type: 'attackArmy', armies: [atk.id], target: def.id }).ok).toBe(true);
    return { winner: fight(s, atk, def), attacker: a, defender: b };
  }

  it('a tank force beats weaker unsupported infantry in open terrain', () => {
    const r = duel([['infantry', 4]]);
    expect(r.winner).toBe(r.attacker);
  });

  it('sufficient infantry with anti-tank support reverses the outcome', () => {
    const r = duel([
      ['infantry', 6],
      ['antiTankGun', 4],
    ]);
    expect(r.winner).toBe(r.defender);
  });

  it('applies stacking efficiency and clamps protection', () => {
    const s = game(22);
    clearArmies(s);
    const [a, b] = neighbours(s);
    const pair = borderPair(s, a, b)!;
    setTerrain(s, pair, 'plains');
    war(s, a, b);
    const tgt = army(s, b, pair[1], [['infantry', 10]]);
    const ten = army(s, a, pair[0], [['infantry', 10]]);
    const twenty = army(s, a, pair[0], [['infantry', 20]]);
    // 20 infantry are no stronger per round than 10 (efficiency = min(1, 10 / units)).
    expect(estimateDamage(s, twenty, tgt, 'attack')).toBeCloseTo(estimateDamage(s, ten, tgt, 'attack'), 5);
    // Protection never exceeds 75%: heavy fortification + bunker + mountains.
    const p = s.provinces[pair[1]]!;
    p.buildings = { fortifications: 5, bunker: 3 };
    setTerrain(s, [pair[1]], 'mountains');
    expect(fortProtection(s, tgt)).toBeLessThanOrEqual(0.5);
    const dmg = estimateDamage(s, ten, tgt, 'attack');
    expect(dmg).toBeGreaterThan(0);
  });
});

describe('air roles (spec 07/08)', () => {
  function setup() {
    const s = game(31);
    clearArmies(s);
    const [a, b] = neighbours(s);
    const pair = borderPair(s, a, b)!;
    setTerrain(s, pair, 'plains');
    war(s, a, b);
    return { s, a, b, pair };
  }

  it('fighters are strongest against aircraft', () => {
    const { s, a, b, pair } = setup();
    const target = army(s, b, pair[1], [['tacBomber', 3]]);
    const per = (t: Parameters<typeof army>[3][number][0]) => estimateDamage(s, army(s, a, pair[0], [[t, 1]]), target, 'attack');
    const fighter = per('fighter');
    for (const other of ['attackAircraft', 'tacBomber', 'stratBomber', 'navalBomber'] as const) expect(fighter).toBeGreaterThan(per(other));
  });

  it('attack aircraft beat tactical bombers against armour; tactical bombers win against unarmoured targets', () => {
    const { s, a, b, pair } = setup();
    const tanks = army(s, b, pair[1], [['mediumTank', 3]]);
    const infantry = army(s, b, pair[1], [['infantry', 3]]);
    const attack = army(s, a, pair[0], [['attackAircraft', 1]]);
    const tac = army(s, a, pair[0], [['tacBomber', 1]]);
    expect(estimateDamage(s, attack, tanks, 'attack')).toBeGreaterThan(estimateDamage(s, tac, tanks, 'attack'));
    expect(estimateDamage(s, tac, infantry, 'attack')).toBeGreaterThan(estimateDamage(s, attack, infantry, 'attack'));
  });

  it('strategic bombers damage buildings', () => {
    const { s, a, b } = setup();
    const target = cityOf(s, b, false);
    const p = s.provinces[target]!;
    p.buildings.industry = 3;
    delete p.bhp.industry;
    const base = s.nations[a].capital;
    const bombers = army(s, a, base, [['stratBomber', 4]]);
    const r = applyCommand(s, a, { type: 'airStrike', army: bombers.id, targetCell: target });
    expect(r.ok, r.error).toBe(true);
    const before = bHp(p, 'industry');
    run(s, 2000);
    expect(bHp(p, 'industry')).toBeLessThan(before);
  });
});

describe('proximity anti-air (spec 08)', () => {
  it('hostile aircraft crossing the radius between ticks is hit once per cooldown; friendly aircraft is not', () => {
    const s = game(41);
    clearArmies(s);
    const [a, b] = neighbours(s);
    war(s, a, b);
    const cell = s.nations[a].capital;
    const c = s.map.cells[cell];
    const aa = army(s, a, cell, [['aaGun', 2]]);
    const plane = army(s, b, s.nations[b].capital, [['fighter', 2]]);
    plane.air = 'mission';
    // Swept segment passes through the radius although both end points are outside it.
    plane.x = c.x + 60;
    plane.y = c.y;
    const hp0 = plane.units.reduce((t, u) => t + u.hp, 0);
    stepAA(s, [{ a: plane, x0: c.x - 60, y0: c.y }]);
    const hp1 = plane.units.reduce((t, u) => t + u.hp, 0);
    expect(hp1).toBeLessThan(hp0);
    expect(s.fx.filter((f) => f.kind === 'flak').length).toBe(1);
    // Within the cooldown: no second shot.
    s.tick += 1;
    stepAA(s, [{ a: plane, x0: c.x - 60, y0: c.y }]);
    expect(plane.units.reduce((t, u) => t + u.hp, 0)).toBe(hp1);
    expect(s.fx.filter((f) => f.kind === 'flak').length).toBe(1);
    // After the cooldown it fires again.
    s.tick += AA_COOLDOWN;
    stepAA(s, [{ a: plane, x0: c.x - 60, y0: c.y }]);
    expect(plane.units.reduce((t, u) => t + u.hp, 0)).toBeLessThan(hp1);
    // Friendly aircraft are unaffected.
    s.tick += AA_COOLDOWN;
    const own = army(s, a, cell, [['fighter', 1]]);
    own.air = 'mission';
    own.x = c.x + 60;
    const ownHp = own.units[0].hp;
    stepAA(s, [{ a: own, x0: c.x - 60, y0: c.y }]);
    expect(own.units[0].hp).toBe(ownHp);
    void aa;
  });

  it('AA engages aircraft during real flights in the simulation', () => {
    const s = game(42);
    clearArmies(s);
    const [a, b] = neighbours(s);
    war(s, a, b);
    const base = s.nations[b].capital;
    const bc = s.map.cells[base];
    // Nearest province of `a` to the bombers' base.
    let target = -1;
    let bd = Infinity;
    for (const p of s.provinces) {
      if (!p || p.owner !== a) continue;
      const c = s.map.cells[p.id];
      const d = Math.hypot(c.x - bc.x, c.y - bc.y);
      if (d < bd) ((bd = d), (target = p.id));
    }
    expect(bd).toBeLessThan(290);
    army(s, a, target, [['aaGun', 3]]);
    const bombers = army(s, b, base, [['tacBomber', 2]]);
    const r = applyCommand(s, b, { type: 'airStrike', army: bombers.id, targetCell: target });
    expect(r.ok, r.error).toBe(true);
    const hp0 = bombers.units.reduce((t, u) => t + u.hp, 0);
    run(s, 600);
    expect(s.fx.some((f) => f.kind === 'flak')).toBe(true);
    expect(bombers.units.reduce((t, u) => t + u.hp, 0)).toBeLessThan(hp0);
  });
});

describe('fortifications (spec 09)', () => {
  it('shows progress, protects only after completion and stops when destroyed', () => {
    const s = game(51);
    clearArmies(s);
    const me = 0;
    const cell = s.provinces.find((p) => p && p.owner === me && !p.buildings.fortifications && !s.map.cells[p.id].isCity)!.id;
    const def = army(s, me, cell, [['infantry', 2]]);
    expect(fortProtection(s, def)).toBe(0);
    s.nations[me].res = { money: 1e5, food: 1e5, manpower: 1e5, steel: 1e5, oil: 1e5, goods: 1e5 };
    expect(applyCommand(s, me, { type: 'build', cell, building: 'fortifications' }).ok).toBe(true);
    const k = s.provinces[cell]!.construction!;
    const total = k.total;
    run(s, 10);
    expect(s.provinces[cell]!.construction!.remaining).toBeLessThan(total); // progress
    expect(fortProtection(s, def)).toBe(0); // not yet
    // Other nations do not see it until complete.
    expect(buildSnapshot(s, 1, null).provinces.find((p) => p.id === cell)!.buildings.fortifications).toBeUndefined();
    run(s, total);
    const p = s.provinces[cell]!;
    expect(p.buildings.fortifications).toBe(1);
    expect(p.construction).toBeNull();
    expect(fortProtection(s, def)).toBeGreaterThan(0);
    damageBuilding(p, 'fortifications', buildingMaxHp('fortifications', 1));
    expect(bEff(p, 'fortifications')).toBe(0);
    expect(fortProtection(s, def)).toBe(0);
  });
});

describe('naval detection and air bases (spec 08)', () => {
  it('a destroyer detects a nearby submarine; an undetected submarine is never sent to other clients', () => {
    const s = game(61);
    clearArmies(s);
    const [a, b] = neighbours(s);
    war(s, a, b);
    const sea = s.map.cells.find((c) => !c.land && c.neighbors.some((n) => s.provinces[n]?.owner === b))!;
    const sub = army(s, a, sea.id, [['submarine', 1]]);
    // Coastal province view reaches the sea zone, but no sonar: the submarine stays hidden.
    expect(canSeeArmy(s, b, sub)).toBe(false);
    const snap = buildSnapshot(s, b, null);
    expect(snap.armies.some((x) => x.id === sub.id)).toBe(false);
    expect(snap.armyIds).not.toContain(sub.id);
    expect(snap.fx.some((f) => f.src === sub.id || f.tgt === sub.id)).toBe(false);
    // A destroyer in range detects it.
    army(s, b, sea.id, [['destroyer', 1]]);
    expect(canSeeArmy(s, b, sub)).toBe(true);
    expect(buildSnapshot(s, b, null).armies.some((x) => x.id === sub.id)).toBe(true);
  });

  it('aircraft cannot launch from a destroyed airfield', () => {
    const s = game(62);
    clearArmies(s);
    const me = 0;
    const cap = s.nations[me].capital;
    const wing = army(s, me, cap, [['fighter', 2]]);
    const c = s.map.cells[cap];
    expect(applyCommand(s, me, { type: 'patrol', army: wing.id, x: c.x + 20, y: c.y }).ok).toBe(true);
    applyCommand(s, me, { type: 'returnBase', army: wing.id });
    wing.air = 'grounded';
    wing.order = { kind: 'idle' };
    damageBuilding(s.provinces[cap]!, 'airfield', 1e6);
    const r = applyCommand(s, me, { type: 'patrol', army: wing.id, x: c.x + 20, y: c.y });
    expect(r.ok).toBe(false);
    expect(r.code).toBe('base_disabled');
    void launch;
  });
});

describe('transactions (spec 12/13)', () => {
  it('two concurrent joins into a coalition with nine members: only one succeeds', () => {
    const s = game(71, 12, 'medium');
    const leader = 0;
    expect(applyCommand(s, leader, { type: 'createCoalition', name: 'Grand Alliance' }).ok).toBe(true);
    const co = s.coalitions[0];
    for (let i = 1; i <= 8; i++) {
      for (const m of co.members) s.relations[m][i] = s.relations[i][m] = 'peace';
      expect(applyCommand(s, leader, { type: 'invite', target: i }).ok).toBe(true);
      expect(applyCommand(s, i, { type: 'joinCoalition', coalition: co.id }).ok).toBe(true);
    }
    expect(co.members.length).toBe(9);
    expect(applyCommand(s, leader, { type: 'invite', target: 9 }).ok).toBe(true);
    expect(applyCommand(s, leader, { type: 'invite', target: 10 }).ok).toBe(true);
    const r1 = applyCommand(s, 9, { type: 'joinCoalition', coalition: co.id });
    const r2 = applyCommand(s, 10, { type: 'joinCoalition', coalition: co.id });
    expect([r1.ok, r2.ok].filter(Boolean).length).toBe(1);
    expect(r2.code).toBe('full');
    expect(co.members.length).toBe(10);
  });

  it('a duplicate command does not spend twice', () => {
    const s = game(72);
    const me = 0;
    const cap = s.nations[me].capital;
    const money0 = s.nations[me].res.money;
    const cmd = { type: 'produce' as const, cell: cap, unit: 'infantry' as const, count: 1, cid: 'abc-123' };
    const r1 = applyCommand(s, me, cmd);
    expect(r1.ok).toBe(true);
    const spent = money0 - s.nations[me].res.money;
    expect(spent).toBeGreaterThan(0);
    const r2 = applyCommand(s, me, { ...cmd });
    expect(r2.duplicate).toBe(true);
    expect(money0 - s.nations[me].res.money).toBe(spent);
    expect(s.provinces[cap]!.queue.length).toBe(1);
  });

  it('a trade can be accepted only once and moves resources atomically', () => {
    const s = game(73);
    const [a, b] = [0, 1];
    s.relations[a][b] = s.relations[b][a] = 'peace';
    const before = { a: s.nations[a].res.steel, b: s.nations[b].res.steel };
    expect(applyCommand(s, a, { type: 'trade', to: b, give: { steel: 100 }, get: { oil: 50 } }).ok).toBe(true);
    const p = s.proposals[s.proposals.length - 1];
    expect(applyCommand(s, b, { type: 'respond', proposal: p.id, accept: true }).ok).toBe(true);
    expect(applyCommand(s, b, { type: 'respond', proposal: p.id, accept: true }).ok).toBe(false);
    expect(s.nations[a].res.steel).toBe(before.a - 100);
    expect(s.nations[b].res.steel).toBe(before.b + 100);
  });
});
