// Per-nation filtered snapshots for networked play (spec 12/13). The server
// only sends what a nation is allowed to know: fog of war, private economy
// data, hidden submarines and cargo, and effects of unseen units.

import type { Army, ChatMessage, Fx, GameEvent, GameState, Nation, Province } from './types';
import { decodeBits, encodeBits } from './util';
import { armyVisible, computeVision, nearestCell, viewers } from './vision';

export interface Snapshot {
  tick: number;
  me: number;
  full: boolean;
  matchId: string;
  settings: GameState['settings'];
  provinces: Province[]; // changed provinces only (or all when full)
  armies: Army[];
  nations: Nation[];
  relations: GameState['relations'];
  rightOfWay: GameState['rightOfWay'];
  sharedVision: GameState['sharedVision'];
  nap: GameState['nap'];
  warSince: GameState['warSince'];
  coalitions: GameState['coalitions'];
  proposals: GameState['proposals'];
  events: GameEvent[];
  fx: Fx[];
  chat: ChatMessage[];
  market: GameState['market'];
  over: boolean;
  winner: GameState['winner'];
  visible: string; // base64 bitset
}

export interface SnapshotCache {
  provinces: Map<number, string>;
  lastEvent: number;
  lastChat: number;
  lastFx: number;
}

export function newSnapshotCache(): SnapshotCache {
  return { provinces: new Map(), lastEvent: 0, lastChat: 0, lastFx: 0 };
}

export { decodeBits, encodeBits };

function publicNation(n: Nation): Nation {
  return {
    ...n,
    res: { money: 0, food: 0, manpower: 0, steel: 0, oil: 0, goods: 0 },
    done: [],
    tech: {},
    research: [],
    spies: [],
    shortage: [],
    aggression: 0,
    lastActive: 0,
    explored: '',
  };
}

function provinceKey(p: Province): string {
  // Cheap change signature (avoids stringifying whole provinces every frame).
  let k = `${p.owner}|${Math.round(p.morale)}|${p.capturedAt}|${p.construction ? p.construction.id + ':' + Math.ceil(p.construction.remaining / 15) : ''}|`;
  for (const b in p.buildings) k += b + (p.buildings as Record<string, number>)[b] + ':' + Math.round((p.bhp as Record<string, number>)[b] ?? -1) + ',';
  k += '|';
  for (const q of p.queue) k += q.id + ':' + Math.ceil(q.remaining / 15) + ',';
  return k;
}

/**
 * @param allowSpectator give non-players / eliminated nations an omniscient view. Networked games pass
 * false while the game is running so spectating can't be used as a map hack.
 */
export function buildSnapshot(s: GameState, me: number, cache: SnapshotCache | null, allowSpectator = false): Snapshot {
  const alive = me >= 0 && !!s.nations[me]?.alive;
  const spectator = s.over || (!alive && allowSpectator);
  const vis = computeVision(s, me, allowSpectator);
  const own = new Set(spectator ? s.nations.map((n) => n.id) : alive ? viewers(s, me) : []);
  const full = !cache;
  const provinces: Province[] = [];
  for (const p of s.provinces) {
    if (!p) continue;
    let out: Province;
    let key: string;
    if (spectator || own.has(p.owner)) {
      out = p;
      key = 'o' + provinceKey(p);
    } else if (vis[p.id]) {
      out = { ...p, construction: null, queue: [] };
      key = 'v' + provinceKey(out);
    } else {
      out = { ...p, buildings: {}, bhp: {}, construction: null, queue: [], morale: -1 };
      key = 'h' + p.owner;
    }
    if (cache) {
      if (cache.provinces.get(p.id) === key) continue;
      cache.provinces.set(p.id, key);
    }
    provinces.push(out);
  }
  const armies: Army[] = [];
  const visibleIds = new Set<number>();
  for (const a of s.armies) {
    if (!armyVisible(s, me, a, vis, own, allowSpectator)) continue;
    visibleIds.add(a.id);
    if (own.has(a.owner) || spectator) armies.push(a);
    else {
      const o = a.order.kind === 'patrol' ? { kind: 'patrol', x: a.order.x, y: a.order.y, r: a.order.r } : a.order.kind === 'airStrike' ? { kind: 'airStrike' } : { kind: 'idle' };
      armies.push({
        ...a,
        path: a.path.slice(0, 1),
        waypoints: [],
        order: o as Army['order'],
        name: undefined,
        base: -1,
        carrier: undefined,
        delay: 0,
        nextRound: 0,
        aaReady: 0,
        upgradeTo: undefined,
      });
    }
  }
  const nations = s.nations.map((n) => (spectator || n.id === me ? n : publicNation(n)));
  const evFrom = cache ? cache.lastEvent : 0;
  const chFrom = cache ? cache.lastChat : 0;
  const fxFrom = cache ? cache.lastFx : 0;
  const myCo = me >= 0 ? s.nations[me]?.coalition ?? 0 : 0;
  const events = s.events.filter((e) => e.id > evFrom && (spectator || !e.to.length || e.to.includes(me)));
  const chat = s.chat.filter(
    (c) => c.id > chFrom && (c.coalition ? c.coalition === myCo || c.from === me : c.to === -1 || c.to === me || c.from === me),
  );
  const fx: Fx[] = [];
  for (const f of s.fx) {
    if (f.id <= fxFrom) continue;
    if (spectator) {
      fx.push(f);
      continue;
    }
    const tgtSeen = f.tgt !== undefined && visibleIds.has(f.tgt);
    const posSeen = !!vis[nearestCell(s, f.x, f.y)];
    if (!tgtSeen && !posSeen) continue;
    if (f.tgt !== undefined && !tgtSeen && f.kind !== 'destroyed' && f.kind !== 'bomb') continue;
    let out = f;
    // Never reveal the position of an unseen shooter.
    const srcSeen = f.src !== undefined ? visibleIds.has(f.src) : f.fx !== undefined && !!vis[nearestCell(s, f.fx, f.fy!)];
    if (f.fx !== undefined && !srcSeen) out = { ...f, fx: undefined, fy: undefined, src: undefined };
    fx.push(out);
  }
  if (cache) {
    if (s.events.length) cache.lastEvent = s.events[s.events.length - 1].id;
    if (s.chat.length) cache.lastChat = s.chat[s.chat.length - 1].id;
    if (s.fx.length) cache.lastFx = s.fx[s.fx.length - 1].id;
  }
  const coalitions = s.coalitions.map((c) => (spectator || c.members.includes(me) ? c : { ...c, invites: c.invites.filter((x) => x === me) }));
  return {
    tick: s.tick,
    me,
    full,
    matchId: s.matchId,
    settings: s.settings,
    provinces,
    armies,
    nations,
    relations: s.relations,
    // Only treaties involving this nation are disclosed.
    rightOfWay: spectator ? s.rightOfWay : s.rightOfWay.map((row, i) => row.map((v, j) => v && (i === me || j === me))),
    sharedVision: spectator ? s.sharedVision : s.sharedVision.map((row, i) => row.map((v, j) => v && (i === me || j === me))),
    nap: spectator ? s.nap : s.nap.map((row, i) => row.map((v, j) => (i === me || j === me ? v : 0))),
    warSince: s.warSince,
    coalitions,
    proposals: s.proposals.filter((p) => spectator || p.from === me || p.to === me),
    events,
    fx,
    chat,
    market: s.market,
    over: s.over,
    winner: s.winner,
    visible: encodeBits(vis),
  };
}

/** Merge a snapshot into a client-side state (which already has the map). */
export function applySnapshot(local: GameState, snap: Snapshot): Uint8Array {
  local.tick = snap.tick;
  local.matchId = snap.matchId;
  local.settings = snap.settings;
  for (const p of snap.provinces) local.provinces[p.id] = p;
  local.armies = snap.armies;
  local.nations = snap.nations;
  local.relations = snap.relations;
  local.rightOfWay = snap.rightOfWay;
  local.sharedVision = snap.sharedVision;
  local.nap = snap.nap;
  local.warSince = snap.warSince;
  local.coalitions = snap.coalitions;
  local.proposals = snap.proposals;
  if (snap.full) {
    local.events = snap.events;
    local.chat = snap.chat;
    local.fx = snap.fx;
  } else {
    local.events.push(...snap.events);
    local.chat.push(...snap.chat);
    local.fx.push(...snap.fx);
    if (local.events.length > 400) local.events.splice(0, local.events.length - 400);
    if (local.chat.length > 300) local.chat.splice(0, local.chat.length - 300);
    if (local.fx.length > 300) local.fx.splice(0, local.fx.length - 300);
  }
  local.market = snap.market;
  local.over = snap.over;
  local.winner = snap.winner;
  return decodeBits(snap.visible, local.map.cells.length);
}
