import { describe, expect, it } from 'vitest';
import { applyCommand } from '../src/sim/commands';
import { createGame, prepareTutorial } from '../src/sim/setup';
import { step } from '../src/sim/tick';
import { GAME_HOUR } from '../src/sim/constants';
import { earlyGoals, TUTORIAL } from '../src/client/ui/objectives';

const tutorialGame = () => {
  const st = createGame({ scenario: 'duel', name: 'Tutorial', seed: 3, speed: 'rapid', difficulty: 'easy', tutorial: true, mode: 'standard' });
  prepareTutorial(st, 0);
  return st;
};

describe('tutorial', () => {
  it('starts even, with a passive token-garrison neighbour', () => {
    const st = tutorialGame();
    expect(st.over).toBe(false);
    expect(st.nations[0].ai).toBe(false);
    expect(st.nations[1].passive).toBe(true);
    for (const a of st.armies) if (a.owner === 1 && a.domain === 'land') expect(a.units.length).toBe(1);
  });

  it('a naive player takes a province and a city within the first game day', () => {
    const st = tutorialGame();
    const me = 0;
    const en = 1;
    expect(applyCommand(st, me, { type: 'declareWar', target: en, cid: 'w' }).ok).toBe(true);
    let province = -1;
    let city = -1;
    const enemyUnits0 = st.armies.filter((a) => a.owner === en).reduce((t, a) => t + a.units.length, 0);
    for (let t = 0; t < GAME_HOUR * 36 && city < 0; t++) {
      if (t % GAME_HOUR === 0) {
        // What a beginner does: send every idle army at the nearest enemy city.
        const cities = st.map.cells.filter((c) => c.stars > 0 && st.provinces[c.id]?.owner === en);
        for (const a of st.armies.filter((x) => x.owner === me && x.domain === 'land' && !x.path.length && !x.inCombat)) {
          const c = [...cities].sort((u, v) => Math.hypot(u.x - a.x, u.y - a.y) - Math.hypot(v.x - a.x, v.y - a.y))[0];
          if (c) applyCommand(st, me, { type: 'move', armies: [a.id], cell: c.id, cid: `m${t}:${a.id}` });
        }
      }
      step(st);
      if (province < 0 && st.nations[me].stats.provincesCaptured > 0) province = st.tick;
      if (st.provinces.some((p) => p && p.owner === me && p.core !== me && st.map.cells[p.id].stars > 0)) city = st.tick;
    }
    expect(province).toBeGreaterThan(0);
    expect(province).toBeLessThan(GAME_HOUR * 24);
    expect(city).toBeGreaterThan(0);
    expect(city).toBeLessThan(GAME_HOUR * 30);
    // The sparring partner never grows its army.
    expect(st.armies.filter((a) => a.owner === en).reduce((t, a) => t + a.units.length, 0)).toBeLessThanOrEqual(enemyUnits0);
  });

  it('objectives complete in order from state alone', () => {
    const st = tutorialGame();
    const ctx = { s: st, me: 0, selectedCell: -1, selectedArmies: [] as number[], openWindow: null, ordersSent: new Set<string>() };
    expect(TUTORIAL.map((o) => o.done(ctx))).toEqual(TUTORIAL.map(() => false));
    ctx.selectedCell = st.nations[0].capital;
    expect(TUTORIAL[0].done(ctx)).toBe(true);
    ctx.ordersSent.add('move');
    expect(TUTORIAL.find((o) => o.id === 't-move')!.done(ctx)).toBe(true);
    expect(earlyGoals(st).length).toBeGreaterThanOrEqual(5);
  });
});
