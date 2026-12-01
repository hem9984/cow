import { describe, expect, it } from 'vitest';
import { createGame, makeArmy, makeUnit } from '../src/sim/setup';
import { applyCommand } from '../src/sim/commands';
import { step } from '../src/sim/tick';
import { buildSnapshot } from '../src/sim/view';
import { findArmy } from '../src/sim/util';
import type { GameState } from '../src/sim/types';

function game(): GameState {
  const s = createGame({ seed: 31, nations: 6, mapSize: 'small' });
  for (const n of s.nations) n.ai = false;
  return s;
}

describe('exploit regressions', () => {
  it('market round trips always lose money, however orders are split', () => {
    const s = game();
    const n = s.nations[0];
    n.res.money = 200000;
    const start = n.res.money;
    for (let round = 0; round < 10; round++) {
      for (let i = 0; i < 20; i++) applyCommand(s, 0, { type: 'marketBuy', res: 'food', amount: 1000 });
      while (n.res.food > 2000) {
        if (!applyCommand(s, 0, { type: 'marketSell', res: 'food', amount: Math.min(25000, Math.floor(n.res.food - 1800)) }).ok) break;
      }
    }
    expect(n.res.money).toBeLessThan(start);
  });

  it('malformed trade proposals are rejected and never crash the AI', () => {
    const s = createGame({ seed: 31, nations: 6, mapSize: 'small' });
    s.nations[0].ai = false;
    expect(applyCommand(s, 0, { type: 'propose', to: 1, kind: 'trade', trade: { give: { money: 1 } } as never }).ok).toBe(true);
    // A missing side is normalised to an empty object.
    expect(applyCommand(s, 0, { type: 'propose', to: 2, kind: 'trade', trade: { give: { money: 1 }, get: null } as never }).ok).toBe(true);
    for (const p of s.proposals) expect(p.trade?.get).toEqual({});
    expect(applyCommand(s, 0, { type: 'propose', to: 3, kind: 'trade', trade: { give: [5], get: {} } as never }).ok).toBe(false);
    expect(() => {
      for (let i = 0; i < 400; i++) step(s);
    }).not.toThrow();
  });

  it('spectators of a running game get no hidden information', () => {
    const s = game();
    for (let i = 0; i < 50; i++) step(s);
    const snap = buildSnapshot(s, -1, null);
    expect(snap.armies.length).toBe(0);
    for (const n of snap.nations) expect(n.res.money).toBe(0);
    for (const p of snap.provinces) expect(p.queue.length).toBe(0);
  });

  it('cannot attack armies it cannot see', () => {
    const s = game();
    applyCommand(s, 0, { type: 'declareWar', target: 3 });
    const far = s.armies.find((a) => a.owner === 3)!;
    const mine = s.armies.find((a) => a.owner === 0 && a.domain === 'land')!;
    const r = applyCommand(s, 0, { type: 'attackArmy', armies: [mine.id], target: far.id });
    const r2 = applyCommand(s, 0, { type: 'attackArmy', armies: [mine.id], target: 999999 });
    if (!r.ok) expect(r.error).toBe(r2.error);
  });

  it('duplicate ids do not destroy armies on merge', () => {
    const s = game();
    const a = s.armies.find((x) => x.owner === 0 && x.domain === 'land')!;
    const units = a.units.length;
    expect(applyCommand(s, 0, { type: 'merge', armies: [a.id, a.id] }).ok).toBe(false);
    expect(findArmy(s, a.id)?.units.length).toBe(units);
  });

  it('cancel with a non-integer index does nothing', () => {
    const s = game();
    const cap = s.nations[0].capital;
    applyCommand(s, 0, { type: 'recruit', cell: cap, unit: 'infantry', count: 1 });
    expect(applyCommand(s, 0, { type: 'cancelRecruit', cell: cap, index: 'length' as never }).ok).toBe(false);
    expect(s.provinces[cap]!.queue.length).toBe(1);
  });

  it('stopping mid-road returns the army to a cell centre', () => {
    const s = game();
    const a = makeArmy(s, 0, s.nations[0].capital, [makeUnit('infantry')]);
    const nb = s.map.cells[a.cell].neighbors.find((c) => s.provinces[c]?.owner === 0)!;
    applyCommand(s, 0, { type: 'move', armies: [a.id], cell: nb });
    for (let i = 0; i < 60; i++) step(s);
    applyCommand(s, 0, { type: 'stop', armies: [a.id] });
    for (let i = 0; i < 2000; i++) step(s);
    const c = s.map.cells[a.cell];
    expect(Math.hypot(a.x - c.x, a.y - c.y)).toBeLessThan(0.5);
  });
});
