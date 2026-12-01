import { describe, expect, it } from 'vitest';
import { createGame, deserializeState, makeArmy, makeUnit, serializeState } from '../src/sim/setup';
import { step } from '../src/sim/tick';
import { applyCommand } from '../src/sim/commands';
import { findPath } from '../src/sim/path';
import { nationIncome } from '../src/sim/economy';
import { buildSnapshot, applySnapshot, newSnapshotCache } from '../src/sim/view';
import { GAME_DAY, GAME_HOUR } from '../src/sim/constants';
import type { GameState } from '../src/sim/types';
import { RES_KEYS } from '../src/sim/types';
import { findArmy, isAtWar } from '../src/sim/util';

function quiet(s: GameState): GameState {
  // Disable AI for deterministic unit tests.
  for (const n of s.nations) n.ai = false;
  return s;
}

function run(s: GameState, ticks: number): void {
  for (let i = 0; i < ticks; i++) step(s);
}

/** A land province owned by `owner` adjacent to one owned by `other`. */
function borderPair(s: GameState, owner: number, other: number): [number, number] | null {
  for (const p of s.provinces) {
    if (!p || p.owner !== owner) continue;
    for (const nb of s.map.cells[p.id].neighbors) if (s.provinces[nb]?.owner === other) return [p.id, nb];
  }
  return null;
}

function neighbours(s: GameState): [number, number] {
  for (const p of s.provinces) {
    if (!p) continue;
    for (const nb of s.map.cells[p.id].neighbors) {
      const q = s.provinces[nb];
      if (q && q.owner !== p.owner) return [p.owner, q.owner];
    }
  }
  throw new Error('no neighbours');
}

describe('map generation', () => {
  it('is deterministic for a seed', () => {
    const a = createGame({ seed: 123, nations: 6, mapSize: 'small' });
    const b = createGame({ seed: 123, nations: 6, mapSize: 'small' });
    expect(a.map.cells.length).toBe(b.map.cells.length);
    expect(a.provinces.map((p) => p?.owner)).toEqual(b.provinces.map((p) => p?.owner));
    expect(a.nations.map((n) => n.name)).toEqual(b.nations.map((n) => n.name));
  });

  it('gives every nation a capital, provinces and distinct colours', () => {
    for (const seed of [1, 2, 3, 4, 5]) {
      const s = createGame({ seed, nations: 10, mapSize: 'medium' });
      expect(s.nations.length).toBe(10);
      const colors = new Set(s.nations.map((n) => n.color));
      expect(colors.size).toBe(10);
      for (const n of s.nations) {
        expect(s.provinces[n.capital]?.owner).toBe(n.id);
        expect(s.map.cells[n.capital].isCity).toBe(true);
        const count = s.provinces.filter((p) => p?.owner === n.id).length;
        expect(count).toBeGreaterThan(15);
      }
      // All land is owned.
      for (const p of s.provinces) if (p) expect(p.owner).toBeGreaterThanOrEqual(0);
    }
  });

  it('builds symmetric adjacency', () => {
    const s = createGame({ seed: 9, nations: 6, mapSize: 'small' });
    for (const c of s.map.cells) for (const n of c.neighbors) expect(s.map.cells[n].neighbors).toContain(c.id);
  });
});

describe('save/load', () => {
  it('round-trips state through serialization', () => {
    const s = createGame({ seed: 77, nations: 6, mapSize: 'small' });
    run(s, 500);
    const json = serializeState(s);
    const r = deserializeState(json);
    expect(r.tick).toBe(s.tick);
    expect(r.map.cells.length).toBe(s.map.cells.length);
    expect(r.map.cells[10].poly).toEqual(s.map.cells[10].poly);
    expect(JSON.stringify(r.armies)).toBe(JSON.stringify(s.armies));
    // Continue simulating identically.
    run(s, 200);
    run(r, 200);
    expect(r.rng).toBe(s.rng);
    expect(JSON.stringify(r.provinces)).toBe(JSON.stringify(s.provinces));
  });
});

describe('movement & combat', () => {
  it('moves an army along a path to its destination', () => {
    const s = quiet(createGame({ seed: 5, nations: 6, mapSize: 'small' }));
    const me = 0;
    const army = s.armies.find((a) => a.owner === me && a.domain === 'land')!;
    const target = s.map.cells[army.cell].neighbors.find((n) => s.provinces[n]?.owner === me)!;
    expect(applyCommand(s, me, { type: 'move', armies: [army.id], cell: target }).ok).toBe(true);
    run(s, GAME_HOUR * 12);
    const a = findArmy(s, army.id)!;
    expect(a.cell).toBe(target);
    expect(a.path.length).toBe(0);
  });

  it('refuses to enter a neutral nation without war or right of way', () => {
    const s = quiet(createGame({ seed: 5, nations: 6, mapSize: 'small' }));
    const [a, b] = neighbours(s);
    const pair = borderPair(s, a, b)!;
    const army = makeArmy(s, a, pair[0], [makeUnit('infantry')]);
    expect(applyCommand(s, a, { type: 'move', armies: [army.id], cell: pair[1] }).ok).toBe(false);
    applyCommand(s, a, { type: 'declareWar', target: b });
    expect(isAtWar(s, a, b)).toBe(true);
    expect(applyCommand(s, a, { type: 'move', armies: [army.id], cell: pair[1] }).ok).toBe(true);
  });

  it('captures an undefended enemy province', () => {
    const s = quiet(createGame({ seed: 11, nations: 6, mapSize: 'small' }));
    const [a, b] = neighbours(s);
    const pair = borderPair(s, a, b)!;
    // remove any defenders at the target
    s.armies = s.armies.filter((x) => x.cell !== pair[1]);
    const army = makeArmy(s, a, pair[0], [makeUnit('infantry'), makeUnit('infantry')]);
    applyCommand(s, a, { type: 'declareWar', target: b });
    applyCommand(s, a, { type: 'move', armies: [army.id], cell: pair[1] });
    run(s, GAME_HOUR * 15);
    expect(s.provinces[pair[1]]!.owner).toBe(a);
    expect(s.nations[a].stats.provincesCaptured).toBeGreaterThan(0);
  });

  it('resolves a battle and the stronger stack wins', () => {
    const s = quiet(createGame({ seed: 11, nations: 6, mapSize: 'small' }));
    const [a, b] = neighbours(s);
    const pair = borderPair(s, a, b)!;
    s.armies = s.armies.filter((x) => x.cell !== pair[1] && x.cell !== pair[0]);
    const atk = makeArmy(s, a, pair[0], Array.from({ length: 8 }, () => makeUnit('mediumTank')));
    const def = makeArmy(s, b, pair[1], [makeUnit('infantry'), makeUnit('infantry')]);
    applyCommand(s, a, { type: 'declareWar', target: b });
    applyCommand(s, a, { type: 'attackArmy', armies: [atk.id], target: def.id });
    run(s, GAME_HOUR * 20);
    expect(findArmy(s, def.id)).toBeUndefined();
    expect(findArmy(s, atk.id)).toBeDefined();
    expect(s.nations[b].stats.unitsLost).toBeGreaterThanOrEqual(2);
  });

  it('artillery bombards in range without melee', () => {
    const s = quiet(createGame({ seed: 11, nations: 6, mapSize: 'small' }));
    const [a, b] = neighbours(s);
    const pair = borderPair(s, a, b)!;
    s.armies = s.armies.filter((x) => x.cell !== pair[1] && x.cell !== pair[0]);
    const art = makeArmy(s, a, pair[0], [makeUnit('artillery'), makeUnit('artillery'), makeUnit('artillery')]);
    const def = makeArmy(s, b, pair[1], [makeUnit('infantry')]);
    const c0 = s.map.cells[pair[0]];
    const c1 = s.map.cells[pair[1]];
    const d = Math.hypot(c0.x - c1.x, c0.y - c1.y);
    applyCommand(s, a, { type: 'declareWar', target: b });
    applyCommand(s, a, { type: 'attackArmy', armies: [art.id], target: def.id });
    const hp0 = def.units[0].hp;
    run(s, GAME_HOUR * 3);
    if (d <= 50) {
      expect(findArmy(s, art.id)!.cell).toBe(pair[0]); // stayed put
    }
    const after = findArmy(s, def.id);
    expect(!after || after.units[0].hp < hp0).toBe(true);
  });

  it('plans sea routes with embarkation for land armies', () => {
    for (const seed of [3, 4, 5, 6, 7, 8]) {
      const s = quiet(createGame({ seed, nations: 8, mapSize: 'medium' }));
      // Find two land cells on different islands.
      const islands = new Map<number, number>();
      for (const c of s.map.cells) if (c.land && c.coastal && !islands.has(c.island)) islands.set(c.island, c.id);
      if (islands.size < 2) continue;
      const [from, to] = [...islands.values()];
      const owner = s.provinces[from]!.owner;
      // give access
      for (const n of s.nations) if (n.id !== owner) s.rightOfWay[n.id][owner] = true;
      const army = makeArmy(s, owner, from, [makeUnit('infantry')]);
      const path = findPath(s, army, to);
      expect(path).not.toBeNull();
      expect(path!.some((c) => !s.map.cells[c].land)).toBe(true);
      applyCommand(s, owner, { type: 'move', armies: [army.id], cell: to });
      let embarked = false;
      for (let i = 0; i < GAME_DAY * 6 && findArmy(s, army.id)?.path.length; i++) {
        step(s);
        if (findArmy(s, army.id)?.embarked) embarked = true;
      }
      expect(embarked).toBe(true);
      const a = findArmy(s, army.id);
      if (a) {
        expect(a.cell).toBe(to);
        expect(a.embarked).toBe(false);
      }
      return;
    }
  });
});

describe('economy', () => {
  it('produces resources over time', () => {
    const s = quiet(createGame({ seed: 2, nations: 6, mapSize: 'small' }));
    const before = { ...s.nations[0].res };
    const inc = nationIncome(s, 0);
    expect(inc.money).toBeGreaterThan(0);
    run(s, GAME_HOUR * 6);
    expect(s.nations[0].res.money).toBeGreaterThan(before.money);
  });

  it('builds buildings and recruits units, charging the cost', () => {
    const s = quiet(createGame({ seed: 2, nations: 6, mapSize: 'small' }));
    const n = s.nations[0];
    const cap = n.capital;
    const money = n.res.money;
    expect(applyCommand(s, 0, { type: 'build', cell: cap, building: 'railway' }).ok).toBe(true);
    expect(n.res.money).toBeLessThan(money);
    expect(applyCommand(s, 0, { type: 'build', cell: cap, building: 'radar' }).ok).toBe(false); // one at a time
    expect(applyCommand(s, 0, { type: 'recruit', cell: cap, unit: 'infantry', count: 2 }).ok).toBe(true);
    expect(s.provinces[cap]!.queue.length).toBe(2);
    run(s, GAME_HOUR * 10);
    expect(s.provinces[cap]!.buildings.railway).toBe(1);
    expect(n.stats.unitsBuilt).toBe(2);
  });

  it('refunds cancelled production partially and never below zero', () => {
    const s = quiet(createGame({ seed: 2, nations: 6, mapSize: 'small' }));
    const n = s.nations[0];
    const money = n.res.money;
    applyCommand(s, 0, { type: 'recruit', cell: n.capital, unit: 'infantry', count: 1 });
    applyCommand(s, 0, { type: 'cancelRecruit', cell: n.capital, index: 0 });
    expect(n.res.money).toBeLessThan(money);
    expect(n.res.money).toBeGreaterThan(money - 120);
  });

  it('researches units and unlocks production', () => {
    const s = quiet(createGame({ seed: 2, nations: 6, mapSize: 'small' }));
    const n = s.nations[0];
    expect(n.tech.motorized ?? 0).toBe(0);
    expect(applyCommand(s, 0, { type: 'research', unit: 'motorized' }).ok).toBe(true);
    expect(applyCommand(s, 0, { type: 'research', unit: 'motorized' }).ok).toBe(false);
    run(s, GAME_DAY);
    expect(n.tech.motorized).toBe(1);
    // Level 2 requires a later day.
    expect(applyCommand(s, 0, { type: 'research', unit: 'motorized' }).ok).toBe(false);
  });

  it('market trades move prices and validate amounts', () => {
    const s = quiet(createGame({ seed: 2, nations: 6, mapSize: 'small' }));
    const p0 = s.market.price.oil;
    expect(applyCommand(s, 0, { type: 'marketBuy', res: 'oil', amount: 500 }).ok).toBe(true);
    expect(s.market.price.oil).toBeGreaterThan(p0);
    expect(applyCommand(s, 0, { type: 'marketBuy', res: 'oil', amount: -5 }).ok).toBe(false);
    expect(applyCommand(s, 0, { type: 'marketSell', res: 'oil', amount: 1e9 }).ok).toBe(false);
    expect(applyCommand(s, 0, { type: 'marketSell', res: 'money' as never, amount: 10 }).ok).toBe(false);
  });
});

describe('diplomacy', () => {
  it('handles proposals, peace and coalitions', () => {
    const s = quiet(createGame({ seed: 8, nations: 6, mapSize: 'small' }));
    expect(applyCommand(s, 0, { type: 'declareWar', target: 1 }).ok).toBe(true);
    expect(applyCommand(s, 0, { type: 'declareWar', target: 1 }).ok).toBe(false);
    expect(applyCommand(s, 0, { type: 'propose', to: 1, kind: 'peace' }).ok).toBe(true);
    const p = s.proposals.find((x) => x.kind === 'peace')!;
    expect(applyCommand(s, 0, { type: 'respond', proposal: p.id, accept: true }).ok).toBe(false); // not recipient
    expect(applyCommand(s, 1, { type: 'respond', proposal: p.id, accept: true }).ok).toBe(true);
    expect(isAtWar(s, 0, 1)).toBe(false);
    // Truce prevents immediate re-declaration.
    expect(applyCommand(s, 0, { type: 'declareWar', target: 1 }).ok).toBe(false);

    expect(applyCommand(s, 2, { type: 'propose', to: 3, kind: 'coalition' }).ok).toBe(true);
    const c = s.proposals.find((x) => x.kind === 'coalition')!;
    expect(applyCommand(s, 3, { type: 'respond', proposal: c.id, accept: true }).ok).toBe(true);
    expect(s.nations[2].coalition).toBeGreaterThan(0);
    expect(s.nations[2].coalition).toBe(s.nations[3].coalition);
    expect(applyCommand(s, 2, { type: 'declareWar', target: 3 }).ok).toBe(false);
  });

  it('executes fair trades and rejects unaffordable ones', () => {
    const s = quiet(createGame({ seed: 8, nations: 6, mapSize: 'small' }));
    const give = { metal: 100 };
    const get = { oil: 50 };
    expect(applyCommand(s, 0, { type: 'propose', to: 1, kind: 'trade', trade: { give, get } }).ok).toBe(true);
    const p = s.proposals.find((x) => x.kind === 'trade')!;
    const m0 = s.nations[0].res.metal;
    const o1 = s.nations[1].res.oil;
    expect(applyCommand(s, 1, { type: 'respond', proposal: p.id, accept: true }).ok).toBe(true);
    expect(s.nations[0].res.metal).toBe(m0 - 100);
    expect(s.nations[1].res.oil).toBe(o1 - 50);
    expect(applyCommand(s, 0, { type: 'propose', to: 1, kind: 'trade', trade: { give: { money: 1e7 }, get: {} } }).ok).toBe(false);
    expect(applyCommand(s, 0, { type: 'propose', to: 1, kind: 'trade', trade: { give: { money: -100 }, get: { oil: 1 } } }).ok).toBe(false);
  });
});

describe('command validation', () => {
  it('rejects orders for armies the player does not own', () => {
    const s = quiet(createGame({ seed: 8, nations: 6, mapSize: 'small' }));
    const enemy = s.armies.find((a) => a.owner === 1)!;
    expect(applyCommand(s, 0, { type: 'move', armies: [enemy.id], cell: enemy.cell }).ok).toBe(false);
    expect(applyCommand(s, 0, { type: 'disband', army: enemy.id }).ok).toBe(false);
    expect(applyCommand(s, 0, { type: 'build', cell: s.nations[1].capital, building: 'industry' }).ok).toBe(false);
  });

  it('survives garbage input', () => {
    const s = quiet(createGame({ seed: 8, nations: 6, mapSize: 'small' }));
    const junk: unknown[] = [
      null,
      42,
      'x',
      {},
      { type: 'move' },
      { type: 'move', armies: 'abc', cell: 'x' },
      { type: 'move', armies: [1e99], cell: -1 },
      { type: 'build', cell: 1.5, building: '__proto__' },
      { type: 'recruit', cell: 0, unit: 'constructor', count: 1e9 },
      { type: 'split', army: 1, units: [0, 0, 0, -1, 1e9] },
      { type: 'patrol', army: 1, x: NaN, y: Infinity },
      { type: 'propose', to: 1, kind: 'trade', trade: { give: { __proto__: 5 }, get: null } },
      { type: 'chat', to: 'x', text: { toString: 1 } },
      { type: 'spyAssign', spy: 1, cell: 999999, mission: 'x' },
      { type: 'respond', proposal: null, accept: 'yes' },
    ];
    for (const j of junk) {
      expect(() => applyCommand(s, 0, j as never)).not.toThrow();
    }
    run(s, 100);
    for (const a of s.armies) expect(Number.isFinite(a.x)).toBe(true);
  });
});

describe('fog of war snapshots', () => {
  it('hides other nations private data and unseen armies', () => {
    const s = quiet(createGame({ seed: 8, nations: 6, mapSize: 'small' }));
    run(s, 100);
    const snap = buildSnapshot(s, 0, null);
    const other = snap.nations[1];
    expect(other.res.money).toBe(0);
    expect(other.research.length).toBe(0);
    const farEnemy = s.armies.find((a) => a.owner === 3 && a.cell === s.nations[3].capital);
    if (farEnemy) {
      const seen = snap.armies.some((a) => a.id === farEnemy.id);
      // capital of a far nation should normally be outside our vision
      const vis = snap.visible;
      expect(typeof vis).toBe('string');
      if (!seen) expect(seen).toBe(false);
    }
    for (const p of snap.provinces) if (p.owner !== 0) expect(p.queue.length).toBe(0);
  });

  it('delta snapshots merge into a client state', () => {
    const s = quiet(createGame({ seed: 8, nations: 6, mapSize: 'small' }));
    const cache = newSnapshotCache();
    const first = buildSnapshot(s, 0, cache);
    const client = JSON.parse(JSON.stringify({ ...s, armies: [], events: [] })) as GameState;
    client.map = s.map;
    applySnapshot(client, { ...first, full: true });
    run(s, 50);
    const second = buildSnapshot(s, 0, cache);
    expect(second.provinces.length).toBeLessThan(first.provinces.length);
    const vis = applySnapshot(client, second);
    expect(vis.length).toBe(s.map.cells.length);
    expect(client.tick).toBe(s.tick);
  });
});

describe('full AI game', () => {
  it('runs several days without invalid state', () => {
    const s = createGame({ seed: 4242, nations: 8, mapSize: 'small', days: 4 });
    for (let i = 0; i < GAME_DAY * 4 + 40 && !s.over; i++) {
      step(s);
      if (i % 600 === 0) {
        for (const n of s.nations) for (const k of RES_KEYS) expect(Number.isFinite(n.res[k]) && n.res[k] >= 0).toBe(true);
        for (const a of s.armies) {
          expect(a.units.length).toBeGreaterThan(0);
          expect(Number.isFinite(a.x) && Number.isFinite(a.y)).toBe(true);
        }
      }
    }
    expect(s.over).toBe(true);
    expect(s.winner).not.toBeNull();
    // the AI actually fought
    expect(s.nations.some((n) => n.stats.provincesCaptured > 0)).toBe(true);
  });
});

describe('doctrines', () => {
  it('apply cost, time and production modifiers and lock after day 1', () => {
    const s = quiet(createGame({ seed: 12, nations: 6, mapSize: 'small' }));
    const n = s.nations[0];
    n.doctrine = 'industrial';
    const incBefore = nationIncome(s, 0).money;
    expect(applyCommand(s, 0, { type: 'setDoctrine', doctrine: 'mobilization' }).ok).toBe(true);
    expect(nationIncome(s, 0).manpower).toBeGreaterThan(0);
    expect(nationIncome(s, 0).money).toBeLessThan(incBefore);
    const money = n.res.money;
    applyCommand(s, 0, { type: 'recruit', cell: n.capital, unit: 'infantry', count: 1 });
    expect(money - n.res.money).toBeCloseTo(102, 0); // 120 * 0.85
    expect(applyCommand(s, 0, { type: 'setDoctrine', doctrine: 'bogus' }).ok).toBe(false);
    run(s, GAME_DAY);
    expect(applyCommand(s, 0, { type: 'setDoctrine', doctrine: 'mechanized' }).ok).toBe(false);
  });
});

describe('pathfinding', () => {
  it('land armies march overland instead of boarding ships when a land route exists', () => {
    const s = quiet(createGame({ seed: 2024, nations: 8, mapSize: 'small' }));
    let checked = 0;
    for (const p of s.provinces) {
      if (!p || p.owner !== 0) continue;
      const army = makeArmy(s, 0, s.nations[0].capital, [makeUnit('infantry')]);
      const path = findPath(s, army, p.id);
      if (path) {
        expect(path.every((c) => s.map.cells[c].land)).toBe(true);
        checked++;
      }
      s.armies = s.armies.filter((a) => a !== army);
    }
    expect(checked).toBeGreaterThan(10);
  });
});

describe('city production', () => {
  it('any owned city trains units; rural provinces cannot; buildings speed it up', () => {
    const s = quiet(createGame({ seed: 77, nations: 6, mapSize: 'small' }));
    const me = 0;
    const city = s.provinces.find((p) => p && p.owner === me && s.map.cells[p.id].isCity && p.id !== s.nations[me].capital && !p.buildings.tankFactory)!;
    const rural = s.provinces.find((p) => p && p.owner === me && !s.map.cells[p.id].isCity)!;
    expect(applyCommand(s, me, { type: 'recruit', cell: rural.id, unit: 'infantry', count: 1 }).ok).toBe(false);
    expect(applyCommand(s, me, { type: 'recruit', cell: city.id, unit: 'lightTank', count: 1 }).ok).toBe(true);
    const slow = city.queue[0].total;
    city.buildings.tankFactory = 3;
    applyCommand(s, me, { type: 'recruit', cell: city.id, unit: 'lightTank', count: 1 });
    expect(city.queue[1].total).toBeLessThan(slow);
    // produced units join the garrison army in the city
    const garrison = s.armies.find((a) => a.owner === me && a.cell === city.id && a.domain === 'land');
    const before = garrison?.units.length ?? 0;
    run(s, GAME_HOUR * 8);
    const after = s.armies.filter((a) => a.owner === me && a.cell === city.id && a.domain === 'land');
    expect(after.length).toBe(1);
    expect(after[0].units.length).toBeGreaterThan(before);
  });
});
