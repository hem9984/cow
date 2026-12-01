// Per-nation filtered snapshots for networked play. The server only sends
// what a nation is allowed to know (fog of war, private economy data).

import type { Army, ChatMessage, GameEvent, GameState, Nation, Province } from './types';
import { armyVisible, computeVision, viewers } from './vision';

export interface Snapshot {
  tick: number;
  me: number;
  full: boolean;
  settings: GameState['settings'];
  provinces: Province[]; // changed provinces only (or all when full)
  armies: Army[];
  nations: Nation[];
  relations: GameState['relations'];
  rightOfWay: GameState['rightOfWay'];
  sharedVision: GameState['sharedVision'];
  warSince: GameState['warSince'];
  coalitions: GameState['coalitions'];
  proposals: GameState['proposals'];
  events: GameEvent[];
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
}

export function newSnapshotCache(): SnapshotCache {
  return { provinces: new Map(), lastEvent: 0, lastChat: 0 };
}

function encodeBits(v: Uint8Array): string {
  const bytes = new Uint8Array(Math.ceil(v.length / 8));
  for (let i = 0; i < v.length; i++) if (v[i]) bytes[i >> 3] |= 1 << (i & 7);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

export function decodeBits(b64: string, length: number): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(length);
  for (let i = 0; i < length; i++) out[i] = (bin.charCodeAt(i >> 3) >> (i & 7)) & 1;
  return out;
}

function publicNation(n: Nation): Nation {
  return {
    ...n,
    res: { money: 0, food: 0, goods: 0, metal: 0, oil: 0, rare: 0, manpower: 0 },
    tech: {},
    research: [],
    spies: [],
    shortage: [],
    aggression: 0,
    lastActive: 0,
  };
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
    if (spectator || own.has(p.owner)) out = p;
    else if (vis[p.id]) out = { ...p, construction: null, queue: [] };
    else out = { ...p, buildings: {}, construction: null, queue: [], morale: -1 };
    if (cache) {
      const key = JSON.stringify(out);
      if (cache.provinces.get(p.id) === key) continue;
      cache.provinces.set(p.id, key);
    }
    provinces.push(out);
  }
  const armies: Army[] = [];
  for (const a of s.armies) {
    if (!armyVisible(s, me, a, vis, own, allowSpectator)) continue;
    if (own.has(a.owner) || spectator) armies.push(a);
    else {
      const o = a.order.kind === 'patrol' || a.order.kind === 'airStrike' ? { kind: a.order.kind } : { kind: 'idle' };
      armies.push({ ...a, path: a.path.slice(0, 1), order: o as Army['order'], name: undefined, base: -1, delay: 0, nextRound: 0 });
    }
  }
  const nations = s.nations.map((n) => (spectator || n.id === me ? n : publicNation(n)));
  const evFrom = cache ? cache.lastEvent : 0;
  const chFrom = cache ? cache.lastChat : 0;
  const events = s.events.filter((e) => e.id > evFrom && (spectator || !e.to.length || e.to.includes(me)));
  const chat = s.chat.filter((c) => c.id > chFrom && (c.to === -1 || c.to === me || c.from === me));
  if (cache) {
    if (s.events.length) cache.lastEvent = s.events[s.events.length - 1].id;
    if (s.chat.length) cache.lastChat = s.chat[s.chat.length - 1].id;
  }
  return {
    tick: s.tick,
    me,
    full,
    settings: s.settings,
    provinces,
    armies,
    nations,
    relations: s.relations,
    // Only treaties involving this nation are disclosed.
    rightOfWay: spectator ? s.rightOfWay : s.rightOfWay.map((row, i) => row.map((v, j) => v && (i === me || j === me))),
    sharedVision: spectator ? s.sharedVision : s.sharedVision.map((row, i) => row.map((v, j) => v && (i === me || j === me))),
    warSince: s.warSince,
    coalitions: s.coalitions,
    proposals: s.proposals.filter((p) => spectator || p.from === me || p.to === me),
    events,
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
  local.settings = snap.settings;
  for (const p of snap.provinces) local.provinces[p.id] = p;
  local.armies = snap.armies;
  local.nations = snap.nations;
  local.relations = snap.relations;
  local.rightOfWay = snap.rightOfWay;
  local.sharedVision = snap.sharedVision;
  local.warSince = snap.warSince;
  local.coalitions = snap.coalitions;
  local.proposals = snap.proposals;
  if (snap.full) {
    local.events = snap.events;
    local.chat = snap.chat;
  } else {
    local.events.push(...snap.events);
    local.chat.push(...snap.chat);
    if (local.events.length > 400) local.events.splice(0, local.events.length - 400);
    if (local.chat.length > 300) local.chat.splice(0, local.chat.length - 300);
  }
  local.market = snap.market;
  local.over = snap.over;
  local.winner = snap.winner;
  return decodeBits(snap.visible, local.map.cells.length);
}
