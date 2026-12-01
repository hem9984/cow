import { GAME_HOUR, PEACE_TRUCE_HOURS, PROPOSAL_TTL } from './constants';
import type { CommandResult, GameState, Proposal, ProposalKind, Resources, TradeOffer } from './types';
import { RES_KEYS } from './types';
import { abortAirdrop } from './military';
import { addEvent, canAfford, dist, isAllied, isAtWar, newId } from './util';

export const MAX_COALITION = 4;

export function warAllowed(s: GameState, a: number, b: number): { ok: boolean; reason?: string } {
  if (a === b) return { ok: false, reason: 'Cannot declare war on yourself' };
  const na = s.nations[a];
  const nb = s.nations[b];
  if (!na?.alive || !nb?.alive) return { ok: false, reason: 'Nation not active' };
  if (s.relations[a][b] === 'war') return { ok: false, reason: 'Already at war' };
  if (isAllied(s, a, b)) return { ok: false, reason: 'Cannot attack a coalition partner' };
  if (s.tick - s.warSince[a][b] < PEACE_TRUCE_HOURS * GAME_HOUR) return { ok: false, reason: 'Peace treaty still in force' };
  return { ok: true };
}

export function declareWar(s: GameState, a: number, b: number): CommandResult {
  const chk = warAllowed(s, a, b);
  if (!chk.ok) return { ok: false, error: chk.reason };
  s.relations[a][b] = s.relations[b][a] = 'war';
  s.rightOfWay[a][b] = s.rightOfWay[b][a] = false;
  s.sharedVision[a][b] = s.sharedVision[b][a] = false;
  s.warSince[a][b] = s.warSince[b][a] = s.tick;
  s.proposals = s.proposals.filter((p) => !((p.from === a && p.to === b) || (p.from === b && p.to === a)) || p.kind === 'peace');
  addEvent(s, 'war', `${s.nations[a].name} has declared war on ${s.nations[b].name}!`);
  return { ok: true };
}

export function makePeace(s: GameState, a: number, b: number): void {
  s.relations[a][b] = s.relations[b][a] = 'peace';
  s.warSince[a][b] = s.warSince[b][a] = s.tick;
  // Cancel air-drops heading into the other side's territory.
  for (const army of s.armies) {
    if (army.order.kind === 'airdrop' && (army.owner === a || army.owner === b)) {
      const tgt = s.provinces[army.order.cell];
      if (tgt && (tgt.owner === a || tgt.owner === b) && tgt.owner !== army.owner) abortAirdrop(s, army);
    }
  }
  // Expel armies standing in the other side's territory.
  for (const army of s.armies) {
    if (army.domain !== 'land' || (army.owner !== a && army.owner !== b)) continue;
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
function normaliseTrade(t: unknown): TradeOffer | null {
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

export function propose(s: GameState, from: number, to: number, kind: ProposalKind, trade?: TradeOffer): CommandResult {
  if (from === to) return { ok: false, error: 'Invalid target' };
  const nt = s.nations[to];
  if (!nt?.alive || !s.nations[from]?.alive) return { ok: false, error: 'Nation not active' };
  const war = isAtWar(s, from, to);
  switch (kind) {
    case 'peace':
      if (!war) return { ok: false, error: 'Not at war' };
      break;
    case 'rightOfWay':
      if (war) return { ok: false, error: 'At war' };
      if (s.rightOfWay[from][to] && s.rightOfWay[to][from]) return { ok: false, error: 'Already granted' };
      break;
    case 'sharedVision':
      if (war) return { ok: false, error: 'At war' };
      if (s.sharedVision[from][to] && s.sharedVision[to][from]) return { ok: false, error: 'Already shared' };
      break;
    case 'coalition': {
      if (war) return { ok: false, error: 'At war' };
      if (nt.coalition && nt.coalition === s.nations[from].coalition) return { ok: false, error: 'Already in your coalition' };
      if (nt.coalition) return { ok: false, error: 'Already in another coalition' };
      const co = s.coalitions.find((c) => c.id === s.nations[from].coalition);
      if (co && co.members.length >= MAX_COALITION) return { ok: false, error: 'Coalition is full' };
      break;
    }
    case 'trade': {
      if (war) return { ok: false, error: 'At war' };
      const t = normaliseTrade(trade);
      if (!t) return { ok: false, error: 'Invalid trade' };
      if (!canAfford(s.nations[from].res, t.give)) return { ok: false, error: 'You cannot afford that offer' };
      trade = t;
      break;
    }
    default:
      return { ok: false, error: 'Unknown proposal' };
  }
  if (s.proposals.some((p) => p.from === from && p.to === to && p.kind === kind)) return { ok: false, error: 'Proposal already pending' };
  const p: Proposal = { id: newId(s), from, to, kind, trade: kind === 'trade' ? trade : undefined, createdAt: s.tick };
  s.proposals.push(p);
  addEvent(s, 'diplomacy', `${s.nations[from].name} sent a ${proposalLabel(kind)} proposal to ${nt.name}.`, [from, to]);
  return { ok: true };
}

export function proposalLabel(k: ProposalKind): string {
  return { peace: 'peace', rightOfWay: 'right of way', sharedVision: 'shared intelligence', coalition: 'coalition', trade: 'trade' }[k];
}

export function respond(s: GameState, nation: number, proposalId: number, accept: boolean): CommandResult {
  const p = s.proposals.find((x) => x.id === proposalId);
  if (!p || p.to !== nation) return { ok: false, error: 'No such proposal' };
  s.proposals = s.proposals.filter((x) => x !== p);
  const a = p.from;
  const b = p.to;
  if (!accept) {
    addEvent(s, 'diplomacy', `${s.nations[b].name} declined the ${proposalLabel(p.kind)} proposal from ${s.nations[a].name}.`, [a, b]);
    return { ok: true };
  }
  if (!s.nations[a].alive || !s.nations[b].alive) return { ok: false, error: 'Nation not active' };
  switch (p.kind) {
    case 'peace':
      if (!isAtWar(s, a, b)) return { ok: false, error: 'Not at war' };
      makePeace(s, a, b);
      return { ok: true };
    case 'rightOfWay':
      if (isAtWar(s, a, b)) return { ok: false, error: 'At war' };
      s.rightOfWay[a][b] = s.rightOfWay[b][a] = true;
      break;
    case 'sharedVision':
      if (isAtWar(s, a, b)) return { ok: false, error: 'At war' };
      s.sharedVision[a][b] = s.sharedVision[b][a] = true;
      break;
    case 'coalition': {
      if (isAtWar(s, a, b)) return { ok: false, error: 'At war' };
      if (s.nations[b].coalition) return { ok: false, error: 'Already in a coalition' };
      let co = s.coalitions.find((c) => c.id === s.nations[a].coalition);
      if (!co) {
        co = { id: newId(s), name: `${s.nations[a].adjective} Pact`, members: [a], leader: a };
        s.coalitions.push(co);
        s.nations[a].coalition = co.id;
      }
      if (co.members.length >= MAX_COALITION) return { ok: false, error: 'Coalition is full' };
      // Coalition members may not be at war with each other.
      if (co.members.some((m) => isAtWar(s, m, b))) return { ok: false, error: 'At war with a coalition member' };
      co.members.push(b);
      s.nations[b].coalition = co.id;
      addEvent(s, 'diplomacy', `${s.nations[b].name} joined the ${co.name}.`);
      return { ok: true };
    }
    case 'trade': {
      const t = p.trade!;
      if (!canAfford(s.nations[a].res, t.give)) return { ok: false, error: 'Offering nation can no longer afford the trade' };
      if (!canAfford(s.nations[b].res, t.get)) return { ok: false, error: 'You cannot afford the trade' };
      for (const k of RES_KEYS) {
        const g = t.give[k] ?? 0;
        const r = t.get[k] ?? 0;
        s.nations[a].res[k] += r - g;
        s.nations[b].res[k] += g - r;
      }
      break;
    }
  }
  addEvent(s, 'diplomacy', `${s.nations[b].name} accepted the ${proposalLabel(p.kind)} proposal from ${s.nations[a].name}.`, [a, b]);
  return { ok: true };
}

export function createCoalition(s: GameState, n: number, name: string): CommandResult {
  const nat = s.nations[n];
  if (nat.coalition) return { ok: false, error: 'Already in a coalition' };
  const clean = name.replace(/[^\p{L}\p{N} '\-]/gu, '').trim().slice(0, 32) || `${nat.adjective} Pact`;
  const co = { id: newId(s), name: clean, members: [n], leader: n };
  s.coalitions.push(co);
  nat.coalition = co.id;
  addEvent(s, 'diplomacy', `${nat.name} founded the ${co.name}.`);
  return { ok: true };
}

export function leaveCoalition(s: GameState, n: number): CommandResult {
  const nat = s.nations[n];
  const co = s.coalitions.find((c) => c.id === nat.coalition);
  if (!co) return { ok: false, error: 'Not in a coalition' };
  co.members = co.members.filter((m) => m !== n);
  nat.coalition = 0;
  if (co.leader === n && co.members.length) co.leader = co.members[0];
  s.coalitions = s.coalitions.filter((c) => c.members.length > 0);
  addEvent(s, 'diplomacy', `${nat.name} left the ${co.name}.`);
  return { ok: true };
}

export function expireProposals(s: GameState): void {
  if (s.tick % 60 !== 0) return;
  s.proposals = s.proposals.filter((p) => s.tick - p.createdAt < PROPOSAL_TTL);
}
