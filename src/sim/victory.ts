// Victory rules (spec 03). Score = 10 × eligible cities currently owned;
// evaluated at the end of every simulation tick.

import { GAME_DAY } from './constants';
import type { GameState } from './types';
import { addEvent, nationStars, starCells, totalStars } from './util';

export interface Standing {
  key: string;
  name: string;
  nations: number[];
  coalition: number;
  stars: number;
  provinces: number;
}

/** Per-nation star totals in one pass. */
export function starsByNation(s: GameState): number[] {
  const out = s.nations.map(() => 0);
  for (const id of starCells(s)) {
    const o = s.provinces[id]?.owner ?? -1;
    if (o >= 0) out[o] += s.map.cells[id].stars;
  }
  return out;
}

/** Rankings: coalitions sum current members' stars (no double counting). */
export function standings(s: GameState, groupCoalitions = true): Standing[] {
  const stars = starsByNation(s);
  const prov = s.nations.map(() => 0);
  for (const p of s.provinces) if (p && p.owner >= 0) prov[p.owner]++;
  const groups = new Map<string, Standing>();
  for (const n of s.nations) {
    if (!n.alive) continue;
    const key = groupCoalitions && n.coalition ? 'c' + n.coalition : 'n' + n.id;
    let g = groups.get(key);
    if (!g) {
      const co = groupCoalitions ? s.coalitions.find((c) => c.id === n.coalition) : undefined;
      g = { key, name: co ? co.name : n.name, nations: [], coalition: co ? co.id : 0, stars: 0, provinces: 0 };
      groups.set(key, g);
    }
    g.nations.push(n.id);
    g.stars += stars[n.id];
    g.provinces += prov[n.id];
  }
  return [...groups.values()].sort((a, b) => b.stars - a.stars || b.provinces - a.provinces || Math.min(...a.nations) - Math.min(...b.nations));
}

export function victoryTarget(s: GameState): number {
  return s.settings.victory.starThreshold;
}

interface Candidate {
  nations: number[];
  coalition: number;
  score: number;
  reason: string;
  name: string;
}

export function checkVictory(s: GameState): void {
  if (s.over) return;
  const v = s.settings.victory;
  const alive = s.nations.filter((n) => n.alive);
  const cands: Candidate[] = [];
  const total = totalStars(s);

  if (alive.length <= 1) {
    if (alive.length === 1) cands.push({ nations: [alive[0].id], coalition: 0, score: nationStars(s, alive[0].id), reason: 'last nation standing', name: alive[0].name });
    else return declare(s, null, 'no nations remain');
  }
  // Standard conquest: individual star threshold.
  if (v.starThreshold > 0) {
    const stars = starsByNation(s);
    for (const n of alive) if (stars[n.id] >= v.starThreshold) cands.push({ nations: [n.id], coalition: 0, score: stars[n.id], reason: `holds ${stars[n.id]} of ${total} stars`, name: n.name });
  }
  // Coalition conquest: separate threshold on the sum of current members.
  if (v.coalitionThreshold > 0 && s.settings.coalitions) {
    for (const g of standings(s)) {
      if (!g.coalition || g.nations.length < 2) continue;
      if (g.stars >= v.coalitionThreshold) cands.push({ nations: g.nations, coalition: g.coalition, score: g.stars, reason: `coalition holds ${g.stars} of ${total} stars`, name: g.name });
    }
  }
  // Total conquest: own every land province, individually or as a coalition.
  if (v.totalConquest) {
    const owners = new Set<number>();
    let unowned = false;
    for (const p of s.provinces) {
      if (!p) continue;
      if (p.owner < 0) unowned = true;
      else owners.add(p.owner);
    }
    if (!unowned && owners.size) {
      const list = [...owners];
      const co = s.nations[list[0]].coalition;
      if (list.length === 1) cands.push({ nations: list, coalition: 0, score: nationStars(s, list[0]), reason: 'total conquest', name: s.nations[list[0]].name });
      else if (co && s.settings.coalitions && list.every((n) => s.nations[n].coalition === co)) {
        const c = s.coalitions.find((x) => x.id === co)!;
        cands.push({ nations: c.members, coalition: co, score: total, reason: 'total conquest by coalition', name: c.name });
      }
    }
  }
  // Time limit: highest score wins.
  if (!cands.length && v.timeLimitDays > 0 && s.tick >= v.timeLimitDays * GAME_DAY) {
    const st = standings(s, s.settings.coalitions);
    if (!st.length) return declare(s, null, 'time limit reached');
    if (st.length > 1 && st[0].stars === st[1].stars && v.tieRule === 'draw') return declare(s, null, 'time limit reached with tied scores');
    const g = st[0];
    cands.push({ nations: g.nations, coalition: g.coalition, score: g.stars, reason: `held the most stars (${g.stars}) when time expired`, name: g.name });
  }
  if (!cands.length) return;
  // Simultaneous qualifiers: higher score wins, then the configured stable tie rule.
  cands.sort((a, b) => b.score - a.score || Math.min(...a.nations) - Math.min(...b.nations));
  if (cands.length > 1 && cands[0].score === cands[1].score && v.tieRule === 'draw') return declare(s, null, 'simultaneous victory with tied scores');
  declare(s, cands[0], cands[0].reason);
}

function declare(s: GameState, c: Candidate | null, reason: string): void {
  if (s.over) return; // match ends exactly once
  s.over = true;
  if (!c) {
    s.winner = { nations: [], coalition: 0, reason, draw: true, tick: s.tick };
    addEvent(s, 'victory', `The war ends in a draw: ${reason}.`);
    return;
  }
  s.winner = { nations: [...c.nations], coalition: c.coalition, reason, tick: s.tick };
  addEvent(s, 'victory', `${c.name} wins the war: ${reason}!`);
}
