import { GAME_DAY } from './constants';
import type { GameState } from './types';
import { addEvent, nationVP, totalVP } from './util';

export interface Standing {
  key: string;
  name: string;
  nations: number[];
  coalition: number;
  vp: number;
}

export function standings(s: GameState): Standing[] {
  const groups = new Map<string, Standing>();
  for (const n of s.nations) {
    if (!n.alive) continue;
    const key = n.coalition ? 'c' + n.coalition : 'n' + n.id;
    let g = groups.get(key);
    if (!g) {
      const co = s.coalitions.find((c) => c.id === n.coalition);
      g = { key, name: co ? co.name : n.name, nations: [], coalition: n.coalition, vp: 0 };
      groups.set(key, g);
    }
    g.nations.push(n.id);
    g.vp += nationVP(s, n.id);
  }
  return [...groups.values()].sort((a, b) => b.vp - a.vp);
}

export function victoryTarget(s: GameState): number {
  return Math.ceil(totalVP(s) * s.settings.victoryShare);
}

export function checkVictory(s: GameState): void {
  if (s.over || s.tick % 30 !== 0) return;
  const st = standings(s);
  if (!st.length) return;
  const target = victoryTarget(s);
  let reason = '';
  let win = st[0];
  if (st.length === 1) reason = 'last nation standing';
  else if (st[0].vp >= target) reason = `controls ${st[0].vp} of ${totalVP(s)} victory points`;
  else if (s.tick >= s.settings.days * GAME_DAY) reason = `held the most victory points when time expired`;
  if (!reason) return;
  win = st[0];
  s.over = true;
  s.winner = { nations: win.nations, coalition: win.coalition, reason };
  addEvent(s, 'victory', `${win.name} wins the war: ${reason}!`);
}
