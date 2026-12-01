import { describe, expect, it } from 'vitest';
import { createGame } from '../src/sim/setup';
import { applyCommand } from '../src/sim/commands';
import { step } from '../src/sim/tick';
import { buildSnapshot } from '../src/sim/view';
import { armyVisible, computeVision, viewers } from '../src/sim/vision';
import { findArmy } from '../src/sim/util';
import type { GameState } from '../src/sim/types';
import { army, clearArmies, game, neighbours, war } from './helpers';

function g(): GameState {
  const s = createGame({ seed: 31, nations: 6, mapSize: 'small' });
  for (const n of s.nations) n.ai = false;
  return s;
}

describe('exploit regressions', () => {
  it('market round trips always lose money, however orders are split', () => {
    const s = g();
    const nat = s.nations[0];
    const money0 = nat.res.money;
    for (let i = 0; i < 20; i++) applyCommand(s, 0, { type: 'marketBuy', res: 'oil', amount: 50 });
    const bought = nat.res.oil;
    applyCommand(s, 0, { type: 'marketSell', res: 'oil', amount: 1000 });
    expect(nat.res.money).toBeLessThan(money0);
    expect(nat.res.oil).toBeLessThanOrEqual(bought);
  });

  it('malformed trade proposals are rejected and never crash the AI', () => {
    const s = g();
    expect(applyCommand(s, 0, { type: 'propose', to: 1, kind: 'trade', trade: { give: { money: Infinity }, get: {} } } as never).ok).toBe(false);
    expect(applyCommand(s, 0, { type: 'propose', to: 1, kind: 'trade', trade: { give: { __proto__: 5 }, get: {} } } as never).ok).toBe(false);
    for (const n of s.nations) n.ai = true;
    for (let i = 0; i < 200; i++) step(s);
  });

  it('spectators of a running game get no hidden information', () => {
    const s = g();
    const snap = buildSnapshot(s, -1, null, false);
    expect(snap.armies.length).toBe(0);
    for (const n of snap.nations) expect(n.res.money).toBe(0);
  });

  it('cannot attack armies it cannot see (same error as missing)', () => {
    const s = g();
    const [a, b] = neighbours(s);
    war(s, a, b);
    const hidden = s.armies.find((x) => x.owner === b && !armyVisible(s, a, x, computeVision(s, a, false), new Set(viewers(s, a)), false));
    const mine = s.armies.find((x) => x.owner === a && x.domain === 'land')!;
    if (!hidden) return;
    const r1 = applyCommand(s, a, { type: 'attackArmy', armies: [mine.id], target: hidden.id });
    const r2 = applyCommand(s, a, { type: 'attackArmy', armies: [mine.id], target: 999999 });
    expect(r1.ok).toBe(false);
    expect(r1.code).toBe(r2.code);
  });

  it('duplicate ids do not destroy armies on merge', () => {
    const s = g();
    const a = s.armies.find((x) => x.owner === 0)!;
    const n = a.units.length;
    applyCommand(s, 0, { type: 'merge', armies: [a.id, a.id] });
    expect(findArmy(s, a.id)?.units.length).toBe(n);
  });

  it('stopping mid-road returns the army to a cell centre', () => {
    const s = game(9);
    clearArmies(s);
    const cap = s.nations[0].capital;
    const a = army(s, 0, cap, [['infantry', 1]]);
    const target = s.map.cells[cap].neighbors.find((x) => s.provinces[x]?.owner === 0)!;
    applyCommand(s, 0, { type: 'move', armies: [a.id], cell: target });
    for (let i = 0; i < 40; i++) step(s);
    applyCommand(s, 0, { type: 'stop', armies: [a.id] });
    for (let i = 0; i < 3000; i++) step(s);
    const c = s.map.cells[a.cell];
    expect(Math.hypot(a.x - c.x, a.y - c.y)).toBeLessThan(0.6);
  });

  it('hidden units do not leak through effects', () => {
    const s = game(10);
    clearArmies(s);
    const [a, b] = neighbours(s);
    war(s, a, b);
    const sea = s.map.cells.find((c) => !c.land && c.neighbors.some((n) => s.provinces[n]?.owner === b))!;
    const sub = army(s, a, sea.id, [['submarine', 2]]);
    const ship = army(s, b, sea.id, [['troopTransport', 1]]);
    ship.x += 3;
    for (let i = 0; i < 120; i++) step(s);
    const snap = buildSnapshot(s, b, null);
    expect(snap.armies.some((x) => x.id === sub.id)).toBe(false);
    for (const f of snap.fx) {
      expect(f.src).not.toBe(sub.id);
      if (f.fx !== undefined) expect(Math.hypot(f.fx - sub.x, f.fy! - sub.y)).toBeGreaterThan(1);
    }
  });

  it('a player cannot command another nation through forged ids or cid replay', () => {
    const s = g();
    const enemyArmy = s.armies.find((x) => x.owner === 1)!;
    const r = applyCommand(s, 0, { type: 'disband', army: enemyArmy.id, cid: 'x' });
    expect(r.ok).toBe(false);
    // cid memory is per nation: nation 1 can still use the same cid.
    expect(applyCommand(s, 1, { type: 'hireSpy', cid: 'x' }).duplicate).toBeUndefined();
  });

  it('chat is rate limited and coalition messages stay private', () => {
    const s = g();
    for (let i = 0; i < 5; i++) expect(applyCommand(s, 0, { type: 'chat', to: -1, text: 'hi ' + i }).ok).toBe(true);
    expect(applyCommand(s, 0, { type: 'chat', to: -1, text: 'spam' }).code).toBe('rate_limited');
    applyCommand(s, 1, { type: 'createCoalition', name: 'Secret' });
    expect(applyCommand(s, 1, { type: 'chat', to: -1, coalition: true, text: 'plans' }).ok).toBe(true);
    expect(buildSnapshot(s, 2, null).chat.some((c) => c.text === 'plans')).toBe(false);
    expect(buildSnapshot(s, 1, null).chat.some((c) => c.text === 'plans')).toBe(true);
  });
});
