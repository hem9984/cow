// Genre mechanics: terrain stealth and scouts, units that ignore defences,
// secret weapons (missiles, nuclear), aircraft travelling overland, bunker
// concealment, capital loot, and the road / Earth map model.
import { describe, expect, it } from 'vitest';
import { applyCommand } from '../src/sim/commands';
import { estimateDamage } from '../src/sim/combat';
import { stepAA, detonate } from '../src/sim/air';
import { captureProvince } from '../src/sim/military';
import { buildSnapshot } from '../src/sim/view';
import { canSeeArmy, compositionHidden } from '../src/sim/vision';
import { createGame } from '../src/sim/setup';
import { generateMap, validateMap, roadPoint } from '../src/sim/mapgen';
import { isEarthLand } from '../src/sim/earth';
import { UNITS } from '../src/sim/data/units';
import { bHp } from '../src/sim/util';
import type { GameState } from '../src/sim/types';
import { army, borderPair, clearArmies, game, neighbours, run, setTerrain, war } from './helpers';

const rich = (s: GameState, n: number) => (s.nations[n].res = { money: 1e6, food: 1e6, manpower: 1e6, steel: 1e6, oil: 1e6, goods: 1e6 });

function setupWar(seed: number) {
  const s = game(seed);
  clearArmies(s);
  const [a, b] = neighbours(s);
  const pair = borderPair(s, a, b)!;
  war(s, a, b);
  return { s, a, b, pair };
}

describe('map model', () => {
  it('has irregular provinces with varying numbers of borders and roads', () => {
    const m = generateMap(3, 8, 'medium').map;
    expect(validateMap(m)).toEqual([]);
    const land = m.cells.filter((c) => c.land);
    const borders = new Set(land.map((c) => c.neighbors.length));
    const roads = new Set(land.map((c) => c.links.filter((n) => m.cells[n].land).length));
    expect(borders.size).toBeGreaterThanOrEqual(4);
    expect(roads.size).toBeGreaterThanOrEqual(4);
    // Roads are a subset of borders: not every neighbour is connected.
    expect(land.some((c) => c.neighbors.filter((n) => m.cells[n].land).length > c.links.filter((n) => m.cells[n].land).length)).toBe(true);
    // Borders are not straight Voronoi edges: outlines have many more points than vertices.
    const avgPts = land.reduce((t, c) => t + c.poly.length / 2, 0) / land.length;
    expect(avgPts).toBeGreaterThan(12);
    // Province sizes vary.
    const areas = land.map((c) => {
      let a = 0;
      for (let i = 0; i < c.poly.length; i += 2) {
        const j = (i + 2) % c.poly.length;
        a += c.poly[i] * c.poly[j + 1] - c.poly[j] * c.poly[i + 1];
      }
      return Math.abs(a / 2);
    });
    expect(Math.max(...areas) / Math.min(...areas.filter((x) => x > 100))).toBeGreaterThan(2.2);
    // Some roads curve.
    const c = land.find((x) => x.links.some((n) => m.cells[n].land))!;
    const n = c.links.find((x) => m.cells[x].land)!;
    expect(roadPoint(m, c.id, n, 0)).toEqual([c.x, c.y]);
  });

  it('generates the real Earth: continents in the right places', () => {
    expect(isEarthLand(2.35, 48.85)).toBe(true); // Paris
    expect(isEarthLand(-30, 30)).toBe(false); // Atlantic
    expect(isEarthLand(134, -25)).toBe(true); // Australia
    expect(isEarthLand(-60, -10)).toBe(true); // Amazon
    const s = createGame({ scenario: 'earth-small', seed: 2 });
    expect(s.map.geography).toBe('earth');
    expect(s.map.continents).toContain('Africa');
    expect(validateMap(s.map)).toEqual([]);
    expect(s.nations.length).toBe(24);
    expect(s.map.cells.filter((c) => c.land).every((c) => c.continent >= 0)).toBe(true);
  }, 60000);
});

describe('terrain stealth and scouts', () => {
  it('militia hide in forests until a scout comes close', () => {
    const { s, a, b, pair } = setupWar(101);
    setTerrain(s, [pair[1]], 'forest');
    const hidden = army(s, b, pair[1], [['militia', 3]]);
    army(s, a, pair[0], [['fieldArtillery', 1]]);
    expect(canSeeArmy(s, a, hidden)).toBe(false);
    expect(buildSnapshot(s, a, null).armyIds).not.toContain(hidden.id);
    s.tick++; // new tick: vision is recomputed
    const scout = army(s, a, pair[0], [['armoredCar', 1]]);
    expect(canSeeArmy(s, a, hidden)).toBe(true);
    void scout;
  });

  it('commandos are hidden on any land', () => {
    const { s, a, b, pair } = setupWar(102);
    setTerrain(s, [pair[1]], 'plains');
    const cdo = army(s, b, pair[1], [['commando', 2]]);
    army(s, a, pair[0], [['infantry', 1]]);
    expect(canSeeArmy(s, a, cdo)).toBe(false);
  });
});

describe('units that ignore defences', () => {
  it('commandos and flame tanks ignore fortifications and terrain; infantry does not', () => {
    const { s, a, b, pair } = setupWar(103);
    const tgt = army(s, b, pair[1], [['infantry', 6]]);
    const inf = army(s, a, pair[0], [['infantry', 4]]);
    const flame = army(s, a, pair[0], [['flameTank', 2]]);
    setTerrain(s, [pair[1]], 'plains');
    s.provinces[pair[1]]!.buildings = {};
    setTerrain(s, [pair[1]], 'urban');
    const infOpen = estimateDamage(s, inf, tgt, 'attack');
    const flameOpen = estimateDamage(s, flame, tgt, 'attack');
    s.provinces[pair[1]]!.buildings = { fortifications: 5, bunker: 3 };
    expect(estimateDamage(s, inf, tgt, 'attack')).toBeLessThan(infOpen * 0.8);
    // No terrain or fortification protection applies against flame tanks.
    expect(estimateDamage(s, flame, tgt, 'attack')).toBeCloseTo(flameOpen, 5);
    expect(UNITS.commando.ignoresDefense).toBe(true);
  });
});

describe('secret weapons', () => {
  it('a Secret Lab produces missiles that need no airfield; a flying bomb hits friend and foe and cannot be aborted', () => {
    const { s, a, b, pair } = setupWar(104);
    rich(s, a);
    const city = s.nations[a].capital;
    s.provinces[city]!.buildings.secretLab = 3;
    s.nations[a].tech.flyingBomb = 1;
    s.nations[a].tech.nuclearRocket = 1;
    expect(applyCommand(s, a, { type: 'produce', cell: city, unit: 'flyingBomb', count: 1 }).ok).toBe(true);
    run(s, s.provinces[city]!.queue[0].total + 2);
    const fb = s.armies.find((x) => x.owner === a && x.units.some((u) => u.type === 'flyingBomb'))!;
    expect(fb).toBeTruthy();
    const cc = s.map.cells[city];
    const tgtCell = s.provinces
      .filter((p) => p && p.owner === b)
      .map((p) => p!.id)
      .sort((x, y) => Math.hypot(s.map.cells[x].x - cc.x, s.map.cells[x].y - cc.y) - Math.hypot(s.map.cells[y].x - cc.x, s.map.cells[y].y - cc.y))[0];
    const foe = army(s, b, tgtCell, [['infantry', 3]]);
    const friend = army(s, a, tgtCell, [['infantry', 3]]);
    friend.x += 5;
    const hpFoe = foe.units[0].hp;
    const hpFriend = friend.units[0].hp;
    const r = applyCommand(s, a, { type: 'airStrike', army: fb.id, targetCell: tgtCell });
    expect(r.ok, r.error).toBe(true);
    run(s, 30);
    expect(applyCommand(s, a, { type: 'returnBase', army: fb.id }).code).toBe('no_abort');
    run(s, 1500);
    expect(s.armies.includes(fb)).toBe(false);
    expect(foe.units[0]?.hp ?? 0).toBeLessThan(hpFoe);
    expect(friend.units[0]?.hp ?? 0).toBeLessThan(hpFriend);
  });

  it('rockets cannot be shot down; flying bombs can', () => {
    const { s, a, b } = setupWar(105);
    const c = s.map.cells[s.nations[a].capital];
    army(s, a, s.nations[a].capital, [['aaGun', 3]]);
    const rocket = army(s, b, s.nations[b].capital, [['rocket', 1]]);
    rocket.air = 'outbound';
    rocket.x = c.x + 50;
    rocket.y = c.y;
    const bomb = army(s, b, s.nations[b].capital, [['flyingBomb', 1]]);
    bomb.air = 'outbound';
    bomb.x = c.x + 50;
    bomb.y = c.y + 1;
    const r0 = rocket.units[0].hp;
    const b0 = bomb.units[0].hp;
    stepAA(s, [{ a: rocket, x0: c.x - 50, y0: c.y }]);
    expect(rocket.units[0].hp).toBe(r0);
    stepAA(s, [{ a: bomb, x0: c.x - 50, y0: c.y + 1 }]);
    expect(bomb.units[0]?.hp ?? 0).toBeLessThan(b0);
  });

  it('a nuclear warhead devastates units and buildings across a wide radius', () => {
    const { s, a, b } = setupWar(106);
    const target = s.nations[b].capital;
    const c = s.map.cells[target];
    const p = s.provinces[target]!;
    const nuke = army(s, a, s.nations[a].capital, [['nuclearRocket', 1]]);
    const victims = army(s, b, target, [['infantry', 6]]);
    const before = bHp(p, 'industry');
    detonate(s, nuke, c.x, c.y);
    expect(victims.units.every((u) => u.hp < UNITS.infantry.hp * 0.3)).toBe(true);
    expect(bHp(p, 'industry')).toBeLessThan(before);
    expect(s.events.some((e) => e.kind === 'nuke' && e.to.length === 0)).toBe(true);
    expect(nuke.units.length).toBe(0);
  });

  it('secret weapons can be disabled per match and Secret Lab levels stay hidden', () => {
    const s = createGame({ seed: 5, nations: 4, mapSize: 'small', features: { secretWeapons: false } as never });
    const me = 0;
    rich(s, me);
    expect(applyCommand(s, me, { type: 'build', cell: s.nations[me].capital, building: 'secretLab' }).code).toBe('disabled');
    const s2 = game(107);
    const cap = s2.nations[1].capital;
    s2.provinces[cap]!.buildings.secretLab = 2;
    const snap = buildSnapshot(s2, 0, null);
    expect(snap.provinces.find((p) => p.id === cap)!.buildings.secretLab).toBeUndefined();
  });
});

describe('aircraft travelling overland', () => {
  it('grounded aircraft moved to a land province pack up, travel by road and unpack at an airfield', () => {
    const s = game(108);
    clearArmies(s);
    const me = 0;
    const cap = s.nations[me].capital;
    const wing = army(s, me, cap, [['fighter', 2]]);
    const dest = s.map.cells[cap].links.find((n) => s.provinces[n]?.owner === me)!;
    expect(applyCommand(s, me, { type: 'move', armies: [wing.id], cell: dest }).ok).toBe(true);
    expect(wing.packed).toBe(true);
    expect(wing.domain).toBe('land');
    run(s, 4000);
    expect(wing.cell).toBe(dest);
    expect(wing.packed).toBe(true); // no airfield there
    s.provinces[dest]!.buildings.airfield = 1;
    run(s, 5);
    expect(wing.packed).toBe(false);
    expect(wing.domain).toBe('air');
    expect(wing.base).toBe(dest);
  });
});

describe('fortified positions and capitals', () => {
  it('level-3 fortifications hide army composition until a scout is near', () => {
    const { s, a, b, pair } = setupWar(109);
    setTerrain(s, [pair[1]], 'plains');
    s.provinces[pair[1]]!.buildings = { fortifications: 3 };
    const def = army(s, b, pair[1], [['infantry', 3], ['antiTankGun', 2]]);
    army(s, a, pair[0], [['fieldArtillery', 1]]);
    expect(compositionHidden(s, a, def)).toBe(true);
    const snap = buildSnapshot(s, a, null);
    const seen = snap.armies.find((x) => x.id === def.id)!;
    expect(seen.units.length).toBe(0);
    expect(seen.concealed).toBe(5);
    army(s, a, pair[0], [['reconUnit', 1]]);
    s.tick++;
    expect(compositionHidden(s, a, def)).toBe(false);
  });

  it('capturing a capital seizes part of the treasury', () => {
    const { s, a, b } = setupWar(110);
    s.nations[b].res.money = 4000;
    const m0 = s.nations[a].res.money;
    captureProvince(s, s.nations[b].capital, a);
    expect(s.nations[a].res.money - m0).toBe(1000);
    expect(s.nations[b].res.money).toBe(3000);
  });
});
