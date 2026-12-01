// Per-nation filtered snapshots for networked play (spec 12/13). The server
// only sends what a nation is allowed to know: fog of war, private economy
// data, hidden submarines and cargo, and effects of unseen units. Snapshots
// are deltas against what the client already has (interest management):
// provinces, armies and nations are only re-sent when they change, and the
// diplomacy matrices travel as sparse lists.

import type { Army, ChatMessage, Fx, GameEvent, GameState, Nation, Province, Relation } from './types';
import { decodeBits, encodeBits } from './util';
import { armyVisible, compositionHidden, computeVision, nearestCell, viewers, visionOf } from './vision';

export interface Snapshot {
  tick: number;
  me: number;
  full: boolean;
  matchId: string;
  settings?: GameState['settings'];
  provinces: Province[]; // changed provinces only (or all when full)
  armies: Army[]; // changed visible armies
  armyIds: number[]; // every visible army (others are removed client-side)
  nations: Nation[]; // changed nations
  nationCount: number;
  /** War pairs [a, b, a, b, ...]. */
  wars: number[];
  /** Sparse directed treaties [a, b, rightOfWay(a→b), sharedVision(a→b), nap(a,b)] involving this nation. */
  treaties: number[][];
  /** Sparse [a, b, warSinceTick] involving this nation. */
  warSince: number[][];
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
  armies: Map<number, string>;
  nations: string[];
  settings: string;
  lastEvent: number;
  lastChat: number;
  lastFx: number;
}

export function newSnapshotCache(): SnapshotCache {
  return { provinces: new Map(), armies: new Map(), nations: [], settings: '', lastEvent: 0, lastChat: 0, lastFx: 0 };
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
  let k = `${p.owner}|${Math.round(p.morale)}|${p.capturedAt}|${p.construction ? p.construction.id + ':' + Math.ceil(p.construction.remaining / 15) : ''}|`;
  for (const b in p.buildings) k += b + (p.buildings as Record<string, number>)[b] + ':' + Math.round((p.bhp as Record<string, number>)[b] ?? -1) + ',';
  k += '|';
  for (const q of p.queue) k += q.id + ':' + Math.ceil(q.remaining / 15) + ',';
  return k;
}

function armyKey(a: Army): string {
  let hp = 0;
  let lv = 0;
  for (const u of a.units) {
    hp += u.hp;
    lv += u.level;
  }
  return `${Math.round(a.x * 2)}:${Math.round(a.y * 2)}:${a.cell}:${a.units.length}:${Math.round(hp)}:${lv}:${a.order.kind}:${a.path[0] ?? -1}:${a.path.length}:${a.air ?? ''}:${a.inCombat ? 1 : 0}:${a.embarked ? 1 : 0}:${a.delay > 0 ? 1 : 0}:${a.lastCombat > 0 ? Math.floor(a.lastCombat / 20) : 0}:${a.order.kind === 'patrol' ? a.order.x + ',' + a.order.y : ''}`;
}

/** Per-tick memo of data shared by every client's snapshot. */
interface TickMemo {
  tick: number;
  provKeys: string[];
  pubNations: string[];
  wars: number[];
  settings: string;
}
const memos = new WeakMap<GameState, TickMemo>();
function memo(s: GameState): TickMemo {
  let m = memos.get(s);
  if (m && m.tick === s.tick) return m;
  const provKeys: string[] = [];
  for (const p of s.provinces) if (p) provKeys[p.id] = provinceKey(p);
  const wars: number[] = [];
  for (let a = 0; a < s.relations.length; a++) for (let b = a + 1; b < s.relations.length; b++) if (s.relations[a][b] === 'war') wars.push(a, b);
  m = { tick: s.tick, provKeys, pubNations: s.nations.map((n) => JSON.stringify(publicNation(n))), wars, settings: JSON.stringify(s.settings) };
  memos.set(s, m);
  return m;
}

/**
 * @param allowSpectator give non-players / eliminated nations an omniscient view. Networked games pass
 * false while the game is running so spectating can't be used as a map hack.
 */
export function buildSnapshot(s: GameState, me: number, cache: SnapshotCache | null, allowSpectator = false): Snapshot {
  const alive = me >= 0 && !!s.nations[me]?.alive;
  const spectator = s.over || (!alive && allowSpectator);
  const mm = memo(s);
  let vis: Uint8Array;
  let own: Set<number>;
  if (alive && !spectator && !allowSpectator) {
    const v = visionOf(s, me);
    vis = v.vis;
    own = v.own;
  } else {
    vis = computeVision(s, me, allowSpectator);
    own = new Set(spectator ? s.nations.map((n) => n.id) : alive ? viewers(s, me) : []);
  }
  const full = !cache;
  const provinces: Province[] = [];
  for (const p of s.provinces) {
    if (!p) continue;
    let key: string;
    if (spectator || own.has(p.owner)) key = 'o' + mm.provKeys[p.id];
    else if (vis[p.id]) key = 'v' + mm.provKeys[p.id];
    else key = 'h' + p.owner;
    if (cache) {
      if (cache.provinces.get(p.id) === key) continue;
      cache.provinces.set(p.id, key);
    }
    let prov: Province;
    if (key[0] === 'o') prov = p;
    else if (key[0] === 'v') {
      // Secret Lab levels are never disclosed to other nations.
      const { secretLab: _lab, ...rest } = p.buildings;
      prov = { ...p, buildings: rest, construction: null, queue: [] };
    } else prov = { ...p, buildings: {}, bhp: {}, construction: null, queue: [], morale: -1 };
    provinces.push(prov);
  }
  const armies: Army[] = [];
  const armyIds: number[] = [];
  const visibleIds = new Set<number>();
  for (const a of s.armies) {
    if (!armyVisible(s, me, a, vis, own, allowSpectator)) continue;
    visibleIds.add(a.id);
    armyIds.push(a.id);
    const mine = own.has(a.owner) || spectator;
    if (cache) {
      const hidden = !mine && compositionHidden(s, me, a);
    const key = mine ? 'm' + JSON.stringify(a) : (hidden ? 'h' : 'f') + armyKey(a);
      if (cache.armies.get(a.id) === key) continue;
      cache.armies.set(a.id, key);
    }
    if (mine) armies.push(a);
    else {
      const o = a.order.kind === 'patrol' ? { kind: 'patrol', x: a.order.x, y: a.order.y, r: a.order.r } : a.order.kind === 'airStrike' ? { kind: 'airStrike' } : { kind: 'idle' };
      const out: Army = { ...a, path: a.path.slice(0, 1), waypoints: [], order: o as Army['order'], name: undefined, base: -1, carrier: undefined, delay: 0, nextRound: 0, aaReady: 0, upgradeTo: undefined };
      // Level-3 bunkers / fortifications hide the composition from non-scouts.
      if (compositionHidden(s, me, a)) {
        out.concealed = a.units.length;
        out.units = [];
      }
      armies.push(out);
    }
  }
  if (cache && cache.armies.size > armyIds.length * 2 + 64) {
    const keep = new Set(armyIds);
    for (const id of cache.armies.keys()) if (!keep.has(id)) cache.armies.delete(id);
  }
  const nations: Nation[] = [];
  s.nations.forEach((n, i) => {
    const pub = spectator || n.id === me;
    const key = pub ? JSON.stringify(n) : mm.pubNations[i];
    if (cache) {
      if (cache.nations[i] === key) return;
      cache.nations[i] = key;
    }
    nations.push(pub ? n : publicNation(n));
  });
  const evFrom = cache ? cache.lastEvent : 0;
  const chFrom = cache ? cache.lastChat : 0;
  const fxFrom = cache ? cache.lastFx : 0;
  const myCo = me >= 0 ? s.nations[me]?.coalition ?? 0 : 0;
  const events = s.events.filter((e) => e.id > evFrom && (spectator || !e.to.length || e.to.includes(me)));
  const chat = s.chat.filter((c) => c.id > chFrom && (c.coalition ? c.coalition === myCo || c.from === me : c.to === -1 || c.to === me || c.from === me));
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
  let settings: GameState['settings'] | undefined;
  if (!cache || cache.settings !== mm.settings) {
    settings = s.settings;
    if (cache) cache.settings = mm.settings;
  }
  if (cache) {
    if (s.events.length) cache.lastEvent = s.events[s.events.length - 1].id;
    if (s.chat.length) cache.lastChat = s.chat[s.chat.length - 1].id;
    if (s.fx.length) cache.lastFx = s.fx[s.fx.length - 1].id;
  }
  // Sparse diplomacy: only treaties involving this nation are disclosed.
  const treaties: number[][] = [];
  const warSince: number[][] = [];
  const N = s.nations.length;
  const pairs = spectator ? [...Array(N).keys()] : me >= 0 ? [me] : [];
  for (const a of pairs) {
    for (let b = 0; b < N; b++) {
      if (a === b) continue;
      for (const [x, y] of spectator ? [[a, b]] : [[a, b], [b, a]]) {
        const row = s.rightOfWay[x][y] ? 1 : 0;
        const sv = s.sharedVision[x][y] ? 1 : 0;
        const nap = s.nap[x][y];
        if (row || sv || nap) treaties.push([x, y, row, sv, nap]);
      }
      if (s.warSince[a][b] > -1e8) warSince.push([a, b, s.warSince[a][b]]);
    }
  }
  const coalitions = s.coalitions.map((c) => (spectator || c.members.includes(me) ? c : { ...c, invites: c.invites.filter((x) => x === me) }));
  return {
    tick: s.tick,
    me,
    full,
    matchId: s.matchId,
    settings,
    provinces,
    armies,
    armyIds,
    nations,
    nationCount: N,
    wars: mm.wars,
    treaties,
    warSince,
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
  if (snap.settings) local.settings = snap.settings;
  for (const p of snap.provinces) local.provinces[p.id] = p;
  // Armies: replace changed ones, drop those no longer visible.
  const byId = new Map(snap.full ? [] : local.armies.map((a) => [a.id, a] as const));
  for (const a of snap.armies) byId.set(a.id, a);
  local.armies = snap.armyIds.map((id) => byId.get(id)).filter((a): a is Army => !!a);
  // Nations: changed ones only.
  if (snap.full || local.nations.length !== snap.nationCount) local.nations = new Array(snap.nationCount);
  for (const n of snap.nations) local.nations[n.id] = n;
  // Diplomacy matrices from sparse lists.
  const N = snap.nationCount;
  const rel: Relation[][] = Array.from({ length: N }, () => new Array<Relation>(N).fill('peace'));
  for (let i = 0; i < snap.wars.length; i += 2) rel[snap.wars[i]][snap.wars[i + 1]] = rel[snap.wars[i + 1]][snap.wars[i]] = 'war';
  local.relations = rel;
  const row = Array.from({ length: N }, () => new Array<boolean>(N).fill(false));
  const sv = Array.from({ length: N }, () => new Array<boolean>(N).fill(false));
  const nap = Array.from({ length: N }, () => new Array<number>(N).fill(0));
  for (const [a, b, r, v, p] of snap.treaties) {
    row[a][b] = !!r;
    sv[a][b] = !!v;
    nap[a][b] = p;
  }
  local.rightOfWay = row;
  local.sharedVision = sv;
  local.nap = nap;
  const ws = Array.from({ length: N }, () => new Array<number>(N).fill(-1e9));
  for (const [a, b, t] of snap.warSince) ws[a][b] = ws[b][a] = t;
  local.warSince = ws;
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
