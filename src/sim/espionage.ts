import { GAME_HOUR, MAX_SPIES } from './constants';
import { stateRandom } from './rng';
import type { CommandResult, GameState, Spy } from './types';
import { addEvent, bEff, damageBuilding, newId } from './util';
import type { BuildingType } from './types';

export function spyCost(count: number): number {
  return Math.round(300 * (1 + count * 0.5));
}

export function hireSpy(s: GameState, n: number): CommandResult {
  const nat = s.nations[n];
  if (nat.spies.length >= MAX_SPIES) return { ok: false, code: 'max_spies', error: `Maximum ${MAX_SPIES} spies` };
  const cost = spyCost(nat.spies.length);
  if (nat.res.money < cost) return { ok: false, code: 'insufficient', error: 'Not enough money' };
  nat.res.money -= cost;
  nat.spies.push({ id: newId(s), cell: -1, mission: 'intel', arriveAt: 0 });
  return { ok: true };
}

export function assignSpy(s: GameState, n: number, spyId: number, cell: number, mission: Spy['mission']): CommandResult {
  const nat = s.nations[n];
  const spy = nat.spies.find((x) => x.id === spyId);
  if (!spy) return { ok: false, code: 'no_spy', error: 'No such spy' };
  const p = s.provinces[cell];
  if (!p) return { ok: false, code: 'invalid_target', error: 'Spies can only operate in provinces' };
  if (!['intel', 'sabotage', 'demoralize', 'counter'].includes(mission)) return { ok: false, code: 'invalid', error: 'Invalid mission' };
  if (mission === 'counter' && p.owner !== n) return { ok: false, code: 'invalid_target', error: 'Counter-intelligence only in your own provinces' };
  if (mission !== 'counter' && p.owner === n) return { ok: false, code: 'invalid_target', error: 'Choose a foreign province' };
  spy.cell = cell;
  spy.mission = mission;
  spy.arriveAt = s.tick + GAME_HOUR * 2;
  return { ok: true };
}

export function recallSpy(s: GameState, n: number, spyId: number): CommandResult {
  const spy = s.nations[n].spies.find((x) => x.id === spyId);
  if (!spy) return { ok: false, code: 'no_spy', error: 'No such spy' };
  spy.cell = -1;
  return { ok: true };
}

export function stepEspionage(s: GameState): void {
  if (s.tick % GAME_HOUR !== 0) return;
  // Counter-intel coverage, keyed by the defending nation and only over its own provinces.
  const counter = new Map<string, number>();
  const bump = (owner: number, cell: number, v: number) => {
    if (s.provinces[cell]?.owner !== owner) return;
    const k = owner + ':' + cell;
    counter.set(k, (counter.get(k) ?? 0) + v);
  };
  for (const nat of s.nations) {
    if (!nat.alive) continue;
    for (const sp of nat.spies) {
      if (sp.mission !== 'counter' || sp.cell < 0) continue;
      if (s.provinces[sp.cell]?.owner !== nat.id) {
        sp.cell = -1; // province lost: agent returns home
        continue;
      }
      if (sp.arriveAt > s.tick) continue;
      bump(nat.id, sp.cell, 2);
      for (const nb of s.map.cells[sp.cell].neighbors) bump(nat.id, nb, 1);
    }
  }
  for (const nat of s.nations) {
    if (!nat.alive) continue;
    const lost: number[] = [];
    for (const sp of nat.spies) {
      if (sp.cell < 0 || sp.arriveAt > s.tick || sp.mission === 'counter') continue;
      const p = s.provinces[sp.cell];
      if (!p || p.owner === nat.id) {
        sp.cell = -1;
        continue;
      }
      const c = s.map.cells[sp.cell];
      const detect = 0.02 + 0.05 * (counter.get(p.owner + ':' + sp.cell) ?? 0) + 0.02 * bEff(p, 'radar') + (sp.mission === 'intel' ? 0 : 0.02);
      if (p.owner >= 0 && stateRandom(s) < detect) {
        lost.push(sp.id);
        addEvent(s, 'spy', `A ${nat.adjective} spy was captured in ${c.name}.`, [nat.id, p.owner], sp.cell);
        continue;
      }
      if (sp.mission === 'sabotage' && stateRandom(s) < 0.15) {
        const keys = Object.keys(p.buildings).filter((k) => (p.buildings as Record<string, number>)[k] > 0) as (keyof typeof p.buildings)[];
        if (p.construction && stateRandom(s) < 0.4) {
          p.construction.remaining += GAME_HOUR * 3;
          addEvent(s, 'spy', `Saboteurs delayed construction in ${c.name}.`, [nat.id, p.owner].filter((x) => x >= 0), sp.cell);
        } else if (keys.length) {
          const b = keys[Math.floor(stateRandom(s) * keys.length)] as BuildingType;
          damageBuilding(p, b, 40);
          addEvent(s, 'spy', `Saboteurs damaged a building in ${c.name}.`, [nat.id, p.owner].filter((x) => x >= 0), sp.cell);
        } else if (p.queue.length) {
          p.queue[0].remaining += GAME_HOUR * 2;
        }
      } else if (sp.mission === 'demoralize') {
        p.morale = Math.max(0, p.morale - 3);
        for (const nb of c.neighbors) {
          const q = s.provinces[nb];
          if (q && q.owner === p.owner) q.morale = Math.max(0, q.morale - 1);
        }
      }
    }
    if (lost.length) nat.spies = nat.spies.filter((x) => !lost.includes(x.id));
  }
}
