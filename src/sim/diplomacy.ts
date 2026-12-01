// Diplomacy and coalitions (spec 12). Bilateral war/peace is mutual; right of
// way and intelligence sharing are directional permissions. Coalition joins
// are transactional: the member cap is checked at the moment of joining.

import { GAME_HOUR, NAP_NOTICE_HOURS, PEACE_TRUCE_HOURS, PROPOSAL_TTL } from './constants';
import type { CommandResult, GameState, Proposal, ProposalKind, Resources, TradeOffer } from './types';
import { RES_KEYS } from './types';
import { addEvent, canAfford, dist, isAllied, isAtWar, newId } from './util';

const fail = (code: string, error: string): CommandResult => ({ ok: false, code, error });
const OK: CommandResult = { ok: true };

export function coalitionCap(s: GameState): number {
  return s.settings.coalitionCap || 10;
}

export function napInForce(s: GameState, a: number, b: number): boolean {
  const v = s.nap[a]?.[b] ?? 0;
  return v === -1 || v > s.tick;
}

export function warAllowed(s: GameState, a: number, b: number): { ok: boolean; code?: string; reason?: string } {
  if (a === b) return { ok: false, code: 'self', reason: 'Cannot declare war on yourself' };
  const na = s.nations[a];
  const nb = s.nations[b];
  if (!na?.alive || !nb?.alive) return { ok: false, code: 'inactive', reason: 'Nation not active' };
  if (s.relations[a][b] === 'war') return { ok: false, code: 'already_war', reason: 'Already at war' };
  if (isAllied(s, a, b)) return { ok: false, code: 'ally', reason: 'Cannot attack a coalition partner' };
  if (napInForce(s, a, b)) {
    const v = s.nap[a][b];
    return { ok: false, code: 'nap', reason: v === -1 ? 'Non-aggression pact in force — cancel it first' : 'Non-aggression pact still in force (notice period)' };
  }
  if (s.tick - s.warSince[a][b] < PEACE_TRUCE_HOURS * GAME_HOUR) return { ok: false, code: 'truce', reason: 'Peace treaty still in force' };
  return { ok: true };
}

export function declareWar(s: GameState, a: number, b: number): CommandResult {
  const chk = warAllowed(s, a, b);
  if (!chk.ok) return fail(chk.code!, chk.reason!);
  s.relations[a][b] = s.relations[b][a] = 'war';
  s.rightOfWay[a][b] = s.rightOfWay[b][a] = false;
  s.sharedVision[a][b] = s.sharedVision[b][a] = false;
  s.nap[a][b] = s.nap[b][a] = 0;
  s.warSince[a][b] = s.warSince[b][a] = s.tick;
  s.proposals = s.proposals.filter((p) => !((p.from === a && p.to === b) || (p.from === b && p.to === a)) || p.kind === 'peace');
  addEvent(s, 'war', `${s.nations[a].name} has declared war on ${s.nations[b].name}!`);
  return OK;
}

export function makePeace(s: GameState, a: number, b: number): void {
  s.relations[a][b] = s.relations[b][a] = 'peace';
  s.warSince[a][b] = s.warSince[b][a] = s.tick;
  // Cancel air-drops heading into the other side's territory (they return home).
  for (const army of s.armies) {
    if (army.order.kind === 'airdrop' && (army.owner === a || army.owner === b) && army.domain === 'land') {
      const tgt = s.provinces[army.order.cell];
      if (tgt && (tgt.owner === a || tgt.owner === b) && tgt.owner !== army.owner) {
        const home = s.map.cells[army.cell];
        army.x = home.x;
        army.y = home.y;
        army.order = { kind: 'idle' };
      }
    }
  }
  // Expel armies standing in the other side's territory.
  for (const army of s.armies) {
    if (army.domain !== 'land' || army.carriedBy !== undefined || (army.owner !== a && army.owner !== b)) continue;
    const other = army.owner === a ? b : a;
    const p = s.provinces[army.cell];
    const inOther = (p && p.owner === other) || (army.path.length && s.provinces[army.path[0]]?.owner === other);
    if (!inOther) continue;
    let best = -1;
    let bestD = Infinity;
    for (const q of s.provinces) {
      if (!q || q.owner !== army.owner) continue;
      const c = s.map.cells[q.id];
      const d = dist(c.x, c.y, army.x, army.y);
      if (d < bestD) {
        bestD = d;
        best = q.id;
      }
    }
    if (best >= 0) {
      const c = s.map.cells[best];
      army.x = c.x;
      army.y = c.y;
      army.cell = best;
      army.path = [];
      army.waypoints = [];
      army.embarked = false;
      army.order = { kind: 'idle' };
      army.inCombat = false;
    } else {
      army.units = [];
    }
  }
  s.armies = s.armies.filter((x) => x.units.length);
  addEvent(s, 'peace', `${s.nations[a].name} and ${s.nations[b].name} have signed a peace treaty.`);
}

const isPlainObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;

/** Validates and normalises a trade offer; returns null when invalid. */
export function normaliseTrade(t: unknown): TradeOffer | null {
  if (!isPlainObject(t)) return null;
  const out: TradeOffer = { give: {}, get: {} };
  let any = false;
  for (const side of ['give', 'get'] as const) {
    const src = t[side] ?? {};
    if (!isPlainObject(src)) return null;
    for (const k of Object.keys(src)) {
      if (!RES_KEYS.includes(k as keyof Resources)) return null;
      const v = src[k];
      if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 1e6) return null;
      if (v > 0) {
        out[side][k as keyof Resources] = Math.floor(v);
        any = true;
      }
    }
  }
  return any ? out : null;
}

export function proposalLabel(k: ProposalKind): string {
  return { peace: 'peace', rightOfWay: 'right of way', sharedVision: 'shared intelligence', nap: 'non-aggression', coalition: 'coalition', trade: 'trade' }[k];
}

export function propose(s: GameState, from: number, to: number, kind: ProposalKind, trade?: TradeOffer): CommandResult {
  if (from === to) return fail('invalid_target', 'Invalid target');
  const nt = s.nations[to];
  if (!nt?.alive || !s.nations[from]?.alive) return fail('inactive', 'Nation not active');
  const war = isAtWar(s, from, to);
  switch (kind) {
    case 'peace':
      if (!war) return fail('not_war', 'Not at war');
      break;
    case 'rightOfWay':
      if (war) return fail('at_war', 'At war');
      if (s.rightOfWay[from][to] && s.rightOfWay[to][from]) return fail('already', 'Already granted');
      break;
    case 'sharedVision':
      if (war) return fail('at_war', 'At war');
      if (s.sharedVision[from][to] && s.sharedVision[to][from]) return fail('already', 'Already shared');
      break;
    case 'nap':
      if (war) return fail('at_war', 'At war');
      if (napInForce(s, from, to)) return fail('already', 'Pact already in force');
      break;
    case 'coalition':
      return invite(s, from, to);
    case 'trade': {
      if (war) return fail('at_war', 'At war');
      const t = normaliseTrade(trade);
      if (!t) return fail('invalid_trade', 'Invalid trade');
      if (!canAfford(s.nations[from].res, t.give)) return fail('insufficient', 'You cannot afford that offer');
      trade = t;
      break;
    }
    default:
      return fail('unknown', 'Unknown proposal');
  }
  if (s.proposals.some((p) => p.from === from && p.to === to && p.kind === kind)) return fail('pending', 'Proposal already pending');
  const p: Proposal = { id: newId(s), from, to, kind, trade: kind === 'trade' ? trade : undefined, createdAt: s.tick, expiresAt: s.tick + PROPOSAL_TTL };
  s.proposals.push(p);
  addEvent(s, 'diplomacy', `${s.nations[from].name} sent a ${proposalLabel(kind)} proposal to ${nt.name}.`, [from, to]);
  return OK;
}

/** Respond to a proposal. A proposal can be accepted at most once (it is removed atomically). */
export function respond(s: GameState, nation: number, proposalId: number, accept: boolean): CommandResult {
  const p = s.proposals.find((x) => x.id === proposalId);
  if (!p || p.to !== nation) return fail('no_proposal', 'No such proposal (already answered or expired)');
  s.proposals = s.proposals.filter((x) => x !== p);
  const a = p.from;
  const b = p.to;
  if (!accept) {
    addEvent(s, 'diplomacy', `${s.nations[b].name} declined the ${proposalLabel(p.kind)} proposal from ${s.nations[a].name}.`, [a, b]);
    return OK;
  }
  if (!s.nations[a].alive || !s.nations[b].alive) return fail('inactive', 'Nation not active');
  switch (p.kind) {
    case 'peace':
      if (!isAtWar(s, a, b)) return fail('not_war', 'Not at war');
      makePeace(s, a, b);
      return OK;
    case 'rightOfWay':
      if (isAtWar(s, a, b)) return fail('at_war', 'At war');
      s.rightOfWay[a][b] = s.rightOfWay[b][a] = true;
      break;
    case 'sharedVision':
      if (isAtWar(s, a, b)) return fail('at_war', 'At war');
      s.sharedVision[a][b] = s.sharedVision[b][a] = true;
      break;
    case 'nap':
      if (isAtWar(s, a, b)) return fail('at_war', 'At war');
      s.nap[a][b] = s.nap[b][a] = -1;
      break;
    case 'trade': {
      const t = p.trade!;
      if (!canAfford(s.nations[a].res, t.give)) return fail('insufficient', 'Offering nation can no longer afford the trade');
      if (!canAfford(s.nations[b].res, t.get)) return fail('insufficient', 'You cannot afford the trade');
      // Atomic transfer.
      for (const k of RES_KEYS) {
        const g = t.give[k] ?? 0;
        const r = t.get[k] ?? 0;
        s.nations[a].res[k] += r - g;
        s.nations[b].res[k] += g - r;
      }
      break;
    }
    default:
      return fail('unknown', 'Unknown proposal');
  }
  addEvent(s, 'diplomacy', `${s.nations[b].name} accepted the ${proposalLabel(p.kind)} proposal from ${s.nations[a].name}.`, [a, b]);
  return OK;
}

/** Unilaterally grant or revoke a directional permission. */
export function grantAccess(s: GameState, n: number, target: number, kind: 'rightOfWay' | 'sharedVision', grant: boolean): CommandResult {
  if (target === n || !s.nations[target]) return fail('invalid_target', 'Invalid nation');
  if (grant && isAtWar(s, n, target)) return fail('at_war', 'Cannot grant permissions to an enemy');
  if (kind === 'rightOfWay') s.rightOfWay[n][target] = grant;
  else if (kind === 'sharedVision') s.sharedVision[n][target] = grant;
  else return fail('invalid', 'Invalid permission');
  addEvent(s, 'diplomacy', `${s.nations[n].name} ${grant ? 'granted' : 'revoked'} ${kind === 'rightOfWay' ? 'right of way' : 'shared intelligence'} ${grant ? 'to' : 'from'} ${s.nations[target].name}.`, [n, target]);
  return OK;
}

export function cancelNap(s: GameState, n: number, target: number): CommandResult {
  if (!s.nations[target] || s.nap[n][target] !== -1) return fail('no_pact', 'No pact to cancel');
  const ends = s.tick + NAP_NOTICE_HOURS * GAME_HOUR;
  s.nap[n][target] = s.nap[target][n] = ends;
  addEvent(s, 'diplomacy', `${s.nations[n].name} gave notice on its non-aggression pact with ${s.nations[target].name}.`, [n, target]);
  return OK;
}

// ---------------------------------------------------------------------------
// Coalitions

export function createCoalition(s: GameState, n: number, name: string): CommandResult {
  if (!s.settings.coalitions) return fail('ffa', 'Formal coalitions are disabled in this match');
  const nat = s.nations[n];
  if (nat.coalition) return fail('in_coalition', 'Already in a coalition');
  const clean = String(name).replace(/[^\p{L}\p{N} '\-]/gu, '').trim().slice(0, 32) || `${nat.adjective} Pact`;
  if (s.coalitions.some((c) => c.name.toLowerCase() === clean.toLowerCase())) return fail('name_taken', 'That name is taken');
  const co = { id: newId(s), name: clean, members: [n], leader: n, invites: [] };
  s.coalitions.push(co);
  nat.coalition = co.id;
  addEvent(s, 'coalition', `${nat.name} founded the ${co.name}.`);
  return OK;
}

export function invite(s: GameState, n: number, target: number): CommandResult {
  if (!s.settings.coalitions) return fail('ffa', 'Formal coalitions are disabled in this match');
  const nat = s.nations[n];
  const t = s.nations[target];
  if (!t?.alive || target === n) return fail('invalid_target', 'Invalid nation');
  if (isAtWar(s, n, target)) return fail('at_war', 'At war');
  if (t.coalition && t.coalition === nat.coalition) return fail('already_member', 'Already in your coalition');
  if (t.coalition) return fail('other_coalition', 'Already in another coalition');
  let co = s.coalitions.find((c) => c.id === nat.coalition);
  if (!co) {
    const r = createCoalition(s, n, `${nat.adjective} Pact`);
    if (!r.ok) return r;
    co = s.coalitions.find((c) => c.id === nat.coalition)!;
  }
  if (co.leader !== n) return fail('not_leader', 'Only the coalition leader can invite');
  if (co.members.length >= coalitionCap(s)) return fail('full', `Coalition is full (${coalitionCap(s)} members)`);
  if (co.invites.includes(target)) return fail('pending', 'Invitation already sent');
  co.invites.push(target);
  addEvent(s, 'coalition', `${nat.name} invited ${t.name} to join the ${co.name}.`, [n, target]);
  return OK;
}

/** Accept an invitation. Transactional: the cap is re-checked at join time. */
export function joinCoalition(s: GameState, n: number, coalitionId: number): CommandResult {
  if (!s.settings.coalitions) return fail('ffa', 'Formal coalitions are disabled in this match');
  const nat = s.nations[n];
  const co = s.coalitions.find((c) => c.id === coalitionId);
  if (!co || !co.invites.includes(n)) return fail('no_invite', 'No invitation from that coalition');
  if (nat.coalition) return fail('in_coalition', 'Leave your current coalition first');
  if (co.members.length >= coalitionCap(s)) {
    co.invites = co.invites.filter((x) => x !== n);
    return fail('full', `Coalition is full (${coalitionCap(s)} members)`);
  }
  if (co.members.some((m) => isAtWar(s, m, n))) return fail('at_war', 'At war with a coalition member');
  co.invites = co.invites.filter((x) => x !== n);
  co.members.push(n);
  nat.coalition = co.id;
  // A country belongs to at most one coalition: drop other invitations.
  for (const other of s.coalitions) if (other !== co) other.invites = other.invites.filter((x) => x !== n);
  addEvent(s, 'coalition', `${nat.name} joined the ${co.name}.`);
  return OK;
}

export function leaveCoalition(s: GameState, n: number): CommandResult {
  const nat = s.nations[n];
  const co = s.coalitions.find((c) => c.id === nat.coalition);
  if (!co) return fail('not_member', 'Not in a coalition');
  co.members = co.members.filter((m) => m !== n);
  nat.coalition = 0;
  if (co.leader === n && co.members.length) co.leader = co.members[0];
  s.coalitions = s.coalitions.filter((c) => c.members.length > 0);
  addEvent(s, 'coalition', `${nat.name} left the ${co.name}.`);
  return OK;
}

export function kickMember(s: GameState, n: number, target: number): CommandResult {
  const co = s.coalitions.find((c) => c.id === s.nations[n].coalition);
  if (!co || co.leader !== n) return fail('not_leader', 'Only the coalition leader can remove members');
  if (target === n || !co.members.includes(target)) return fail('not_member', 'Not a member');
  co.members = co.members.filter((m) => m !== target);
  s.nations[target].coalition = 0;
  addEvent(s, 'coalition', `${s.nations[target].name} was removed from the ${co.name}.`);
  return OK;
}

export function transferLeadership(s: GameState, n: number, target: number): CommandResult {
  const co = s.coalitions.find((c) => c.id === s.nations[n].coalition);
  if (!co || co.leader !== n) return fail('not_leader', 'Only the leader can transfer leadership');
  if (!co.members.includes(target)) return fail('not_member', 'Not a member');
  co.leader = target;
  addEvent(s, 'coalition', `${s.nations[target].name} now leads the ${co.name}.`, co.members);
  return OK;
}

export function dissolveCoalition(s: GameState, n: number): CommandResult {
  const co = s.coalitions.find((c) => c.id === s.nations[n].coalition);
  if (!co || co.leader !== n) return fail('not_leader', 'Only the leader can dissolve the coalition');
  for (const m of co.members) s.nations[m].coalition = 0;
  s.coalitions = s.coalitions.filter((c) => c !== co);
  addEvent(s, 'coalition', `The ${co.name} has been dissolved.`);
  return OK;
}

export function expireProposals(s: GameState): void {
  if (s.tick % 60 !== 0) return;
  s.proposals = s.proposals.filter((p) => s.tick < (p.expiresAt ?? p.createdAt + PROPOSAL_TTL));
  // Lapsed non-aggression pacts.
  for (let i = 0; i < s.nap.length; i++) for (let j = 0; j < s.nap.length; j++) if (s.nap[i][j] > 0 && s.nap[i][j] <= s.tick) s.nap[i][j] = 0;
}
