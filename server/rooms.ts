// Authoritative match rooms (spec 13): lobby → running → finished. Commands
// are queued and applied in order at the start of each server tick, then the
// simulation advances. Every state change is appended to an ordered command
// log; snapshots are saved periodically and recovery replays the log on top
// of the last snapshot, reproducing the authoritative state exactly.

import { randomBytes, randomUUID } from 'node:crypto';
import { appendFile, mkdir, readdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { WebSocket } from 'ws';
import { applyCommand } from '../src/sim/commands';
import { DOCTRINE_IDS, type DoctrineId } from '../src/sim/data/doctrines';
import { SCENARIO_BY_ID, VICTORY_MODE_NAMES, validateVictory, type VictoryMode } from '../src/sim/data/scenarios';
import { GAME_DAY, SERVER_TICK_MS, SPEED_NAMES, SPEED_TPS } from '../src/sim/constants';
import { createGame, deserializeState, serializeState, type CreateOptions } from '../src/sim/setup';
import { step, touchPlayer } from '../src/sim/tick';
import type { Command, CommandResult, Difficulty, GameSettings, GameState, MapSize, SpeedPreset } from '../src/sim/types';
import { RES_KEYS } from '../src/sim/types';
import { nationStars, provinceCount, totalStars } from '../src/sim/util';
import { buildSnapshot, newSnapshotCache, type SnapshotCache } from '../src/sim/view';
import { log } from './log';

/** Extra speed multiplier for testing (GAME_SPEED=10 runs ten times faster). */
const SPEED_MULT = Math.max(0.01, Math.min(1000, Number(process.env.GAME_SPEED ?? 1)));
const SNAPSHOT_EVERY = Math.max(1, Number(process.env.SNAPSHOT_EVERY ?? 2)); // server ticks between state pushes
const EMPTY_GAME_TTL = 2 * 3600_000;
const FINISHED_TTL = 12 * 3600_000;
const CHECKPOINT_TICKS = 8; // server ticks between log checkpoints

export type RoomStatus = 'lobby' | 'running' | 'finished';

interface Player {
  nation: number;
  name: string;
}

interface Client {
  ws: WebSocket;
  nation: number;
  cache: SnapshotCache;
  bytes: number;
}

interface Queued {
  clientId: number;
  seq: unknown;
  nation: number;
  cmd: Command;
}

export type LogEntry =
  | { s: number; t: number; k: 'cmd'; n: number; c: Command }
  | { s: number; t: number; k: 'join'; n: number; name: string; doctrine?: string; tok?: string }
  | { s: number; t: number; k: 'touch'; n: number }
  | { s: number; t: number; k: 'start' }
  | { s: number; t: number; k: 'cp' };

type DistOmit<T, K extends keyof T> = T extends unknown ? Omit<T, K> : never;

export interface RoomMetrics {
  tickMs: number[];
  bytesOut: number;
  messagesOut: number;
  commands: number;
  rejected: number;
  errors: number;
  maxQueue: number;
}

function sanitizeName(v: unknown, max: number, fallback: string): string {
  const s = String(v ?? '')
    .replace(/[\u0000-\u001f<>]/g, '')
    .trim()
    .slice(0, max);
  return s || fallback;
}

/** Apply a logged entry. Used identically for live play and for replay. */
export function applyEntry(s: GameState, e: LogEntry): CommandResult | null {
  switch (e.k) {
    case 'cmd': {
      const r = applyCommand(s, e.n, e.c);
      touchPlayer(s, e.n);
      return r;
    }
    case 'join': {
      const nat = s.nations[e.n];
      if (!nat) return null;
      nat.player = e.name;
      nat.ai = false;
      nat.passive = false;
      if (s.settings.features.doctrines && DOCTRINE_IDS.includes(e.doctrine as DoctrineId)) nat.doctrine = e.doctrine as DoctrineId;
      touchPlayer(s, e.n);
      return null;
    }
    case 'touch':
      touchPlayer(s, e.n);
      return null;
    default:
      return null;
  }
}

export class Room {
  players = new Map<string, Player>();
  clients = new Map<number, Client>();
  private nextClient = 1;
  dirty = true;
  lastClientAt = Date.now();
  finishedAt = 0;
  status: RoomStatus = 'lobby';
  hostToken = '';
  /** Last log sequence number applied (persisted with snapshots). */
  seq = 0;
  private queue: Queued[] = [];
  private mapJson: string | null = null;
  private acc = 0;
  private serverTicks = 0;
  /** Sink for log entries (set by the store to append to disk). */
  onLog: ((e: LogEntry) => void) | null = null;
  metrics: RoomMetrics = { tickMs: [], bytesOut: 0, messagesOut: 0, commands: 0, rejected: 0, errors: 0, maxQueue: 0 };

  constructor(
    public id: string,
    public state: GameState,
    public createdAt: number,
  ) {}

  get tps(): number {
    return SPEED_TPS[this.state.settings.speed] * SPEED_MULT;
  }

  private record(e: DistOmit<LogEntry, 's'>): LogEntry {
    const entry = { ...e, s: ++this.seq } as LogEntry;
    this.onLog?.(entry);
    this.dirty = true;
    return entry;
  }

  info() {
    const s = this.state;
    const taken = new Set([...this.players.values()].map((p) => p.nation));
    return {
      id: this.id,
      name: s.settings.name,
      status: this.status,
      day: Math.floor(s.tick / GAME_DAY) + 1,
      over: s.over,
      settings: s.settings,
      totalStars: totalStars(s),
      players: [...this.players.values()].map((p) => ({ nation: p.nation, name: p.name })),
      nations: s.nations.map((n) => ({
        id: n.id,
        name: n.name,
        color: n.color,
        taken: taken.has(n.id),
        player: n.player,
        provinces: provinceCount(s, n.id),
        stars: nationStars(s, n.id),
        alive: n.alive,
        capital: n.capital,
      })),
    };
  }

  mapInfo() {
    return { map: this.state.map, owners: this.state.map.cells.map((c) => this.state.provinces[c.id]?.owner ?? -1) };
  }

  summary() {
    const s = this.state;
    return {
      id: this.id,
      name: s.settings.name,
      status: this.status,
      day: Math.floor(s.tick / GAME_DAY) + 1,
      nations: s.nations.length,
      humans: this.players.size,
      playerCap: s.settings.playerCap,
      over: s.over,
      scenario: s.settings.scenario,
      speed: s.settings.speed,
      mode: s.settings.coalitions ? 'coalitions' : 'free-for-all',
      createdAt: this.createdAt,
    };
  }

  /** Claim a country (lobby or running). A country cannot be selected twice. */
  claim(body: Record<string, unknown>): { token: string; nation: number } | { error: string } {
    const s = this.state;
    if (this.status === 'finished' || s.over) return { error: 'This match has finished' };
    const nation = Number(body.nation);
    const nat = s.nations[nation];
    if (!Number.isInteger(nation) || !nat) return { error: 'Invalid country' };
    if (!nat.alive) return { error: 'That country has been eliminated' };
    if ([...this.players.values()].some((p) => p.nation === nation)) return { error: 'That country is already taken' };
    if (this.players.size >= s.settings.playerCap) return { error: 'The match is full' };
    const token = randomUUID();
    const name = sanitizeName(body.name, 20, 'Commander');
    this.players.set(token, { nation, name });
    const doctrine = typeof body.doctrine === 'string' ? body.doctrine : undefined;
    applyEntry(s, this.record({ t: s.tick, k: 'join', n: nation, name, doctrine, tok: token }));
    log('info', 'country claimed', { game: this.id, nation, players: this.players.size });
    if (this.status === 'lobby' && this.players.size >= s.settings.playerCap) this.start();
    return { token, nation };
  }

  start(): void {
    if (this.status !== 'lobby') return;
    this.status = 'running';
    this.record({ t: this.state.tick, k: 'start' });
    log('info', 'match started', { game: this.id, players: this.players.size });
  }

  connect(ws: WebSocket, msg: Record<string, unknown>): { clientId: number; nation: number } | { error: string } {
    const s = this.state;
    let nation = -1;
    let token = '';
    if (msg.type === 'rejoin') {
      const p = this.players.get(String(msg.token));
      if (!p) return { error: 'Unknown player token for this game' };
      nation = p.nation;
      token = String(msg.token);
    } else if (msg.type !== 'spectate') return { error: 'Bad request' };
    if (this.status === 'lobby') return { error: 'The match has not started yet' };
    const clientId = this.nextClient++;
    const cache = newSnapshotCache();
    this.clients.set(clientId, { ws, nation, cache, bytes: 0 });
    this.lastClientAt = Date.now();
    // Reconnect restores the same country, orders, queues and fog: everything lives in the authoritative state.
    if (nation >= 0) applyEntry(s, this.record({ t: s.tick, k: 'touch', n: nation }));
    const snapshot = buildSnapshot(s, nation, cache);
    const head = JSON.stringify({ type: 'joined', gameId: this.id, nation, token, tps: this.tps });
    // The static map is large. Clients that already fetched it over (compressed) HTTP, and reconnects, pass noMap.
    let mapPart = '';
    if (msg.noMap !== true) {
      this.mapJson ??= JSON.stringify(s.map); // serialise once per room
      mapPart = `,"map":${this.mapJson}`;
    }
    this.sendRaw(this.clients.get(clientId)!, `${head.slice(0, -1)}${mapPart},"snapshot":${JSON.stringify({ ...snapshot, full: true })}}`);
    return { clientId, nation };
  }

  disconnect(clientId: number): void {
    this.clients.delete(clientId);
    this.lastClientAt = Date.now();
  }

  /** Queue a command; it is validated and applied at the start of the next tick. */
  command(clientId: number, seq: unknown, cmd: unknown): void {
    const c = this.clients.get(clientId);
    if (!c) return;
    if (c.nation < 0) {
      this.sendRaw(c, JSON.stringify({ type: 'result', seq, result: { ok: false, code: 'spectator', error: 'Spectators cannot give orders' } }));
      return;
    }
    if (!cmd || typeof cmd !== 'object' || Array.isArray(cmd)) {
      this.sendRaw(c, JSON.stringify({ type: 'result', seq, result: { ok: false, code: 'bad_command', error: 'Bad command' } }));
      return;
    }
    this.queue.push({ clientId, seq, nation: c.nation, cmd: cmd as Command });
    this.metrics.maxQueue = Math.max(this.metrics.maxQueue, this.queue.length);
  }

  /** Apply queued commands in arrival order (spec 13: validate ordered commands first). */
  processQueue(): void {
    const q = this.queue;
    this.queue = [];
    const touched = new Set<number>();
    for (const item of q) {
      let result: CommandResult;
      try {
        // Logged before application so replay applies exactly the same sequence.
        const entry = this.record({ t: this.state.tick, k: 'cmd', n: item.nation, c: item.cmd });
        result = applyEntry(this.state, entry)!;
      } catch (e) {
        this.metrics.errors++;
        result = { ok: false, code: 'internal', error: 'Internal error' };
        log('error', 'command failed', { game: this.id, error: String(e) });
      }
      this.metrics.commands++;
      if (!result.ok) this.metrics.rejected++;
      const c = this.clients.get(item.clientId);
      if (c) {
        this.sendRaw(c, JSON.stringify({ type: 'result', seq: item.seq, result }));
        if (result.ok) touched.add(item.clientId);
      }
    }
    // Push fresh state right away so the issuing player sees the effect.
    for (const id of touched) {
      const c = this.clients.get(id);
      if (c) this.sendState(c);
    }
  }

  private sendRaw(c: Client, data: string): void {
    if (c.ws.readyState !== 1) return;
    c.ws.send(data);
    c.bytes += data.length;
    this.metrics.bytesOut += data.length;
    this.metrics.messagesOut++;
  }

  private sendState(c: Client): void {
    if (c.ws.readyState !== 1) return;
    if (c.ws.bufferedAmount > 2_000_000) return; // slow client: skip a frame
    const snap = buildSnapshot(this.state, c.nation, c.cache);
    this.sendRaw(c, JSON.stringify({ type: 'state', snapshot: snap }));
  }

  /** One server tick: commands → simulation steps → checkpoint → publish filtered deltas. */
  tick(dtMs = SERVER_TICK_MS): void {
    const s = this.state;
    const t0 = performance.now();
    if (this.status === 'running' && !s.over) {
      this.processQueue();
      this.acc += (this.tps * dtMs) / 1000;
      let n = Math.floor(this.acc);
      this.acc -= n;
      n = Math.min(n, 400);
      for (let i = 0; i < n; i++) {
        step(s);
        if (s.over) break;
      }
      if (n > 0) this.dirty = true;
      this.serverTicks++;
      if (this.serverTicks % CHECKPOINT_TICKS === 0) this.checkpoint();
      if (s.over && !this.finishedAt) {
        this.finishedAt = Date.now();
        this.status = 'finished';
        this.checkpoint();
        log('info', 'game finished', { game: this.id, winner: s.winner });
      }
    } else if (this.status !== 'running') {
      // Commands are not accepted outside a running match.
      for (const item of this.queue.splice(0)) {
        const c = this.clients.get(item.clientId);
        if (c) this.sendRaw(c, JSON.stringify({ type: 'result', seq: item.seq, result: { ok: false, code: 'not_running', error: 'The match is not running' } }));
      }
    }
    const simMs = performance.now() - t0;
    if (this.serverTicks % SNAPSHOT_EVERY === 0 || s.over) for (const c of this.clients.values()) this.sendState(c);
    const total = performance.now() - t0;
    this.metrics.tickMs.push(total);
    if (this.metrics.tickMs.length > 400) this.metrics.tickMs.splice(0, this.metrics.tickMs.length - 400);
    void simMs;
  }

  /** Mark how far the simulation has advanced (replay steps up to the last checkpoint). */
  checkpoint(): void {
    this.record({ t: this.state.tick, k: 'cp' });
  }

  metricsSummary() {
    const t = [...this.metrics.tickMs].sort((a, b) => a - b);
    const avg = t.length ? t.reduce((a, b) => a + b, 0) / t.length : 0;
    let units = 0;
    for (const a of this.state.armies) units += a.units.length;
    let negative = 0;
    for (const n of this.state.nations) for (const k of RES_KEYS) if (n.res[k] < -1e-6) negative++;
    return {
      id: this.id,
      status: this.status,
      tick: this.state.tick,
      tps: this.tps,
      clients: this.clients.size,
      players: this.players.size,
      armies: this.state.armies.length,
      units,
      tickMsAvg: +avg.toFixed(2),
      tickMsP95: +(t[Math.floor(t.length * 0.95)] ?? 0).toFixed(2),
      tickMsMax: +(t[t.length - 1] ?? 0).toFixed(2),
      bytesOut: this.metrics.bytesOut,
      messagesOut: this.metrics.messagesOut,
      commands: this.metrics.commands,
      rejected: this.metrics.rejected,
      errors: this.metrics.errors,
      maxQueue: this.metrics.maxQueue,
      negativeBalances: negative,
    };
  }

  serialize(): string {
    return JSON.stringify({
      id: this.id,
      createdAt: this.createdAt,
      finishedAt: this.finishedAt,
      status: this.status,
      hostToken: this.hostToken,
      seq: this.seq,
      players: [...this.players.entries()],
      state: serializeState(this.state),
    });
  }

  static deserialize(json: string): Room {
    const raw = JSON.parse(json);
    const room = new Room(raw.id, deserializeState(raw.state), raw.createdAt);
    room.players = new Map(raw.players);
    room.finishedAt = raw.finishedAt ?? 0;
    room.status = raw.status ?? (room.state.over ? 'finished' : 'running');
    room.hostToken = raw.hostToken ?? '';
    room.seq = raw.seq ?? 0;
    return room;
  }

  /**
   * Replay log entries recorded after the snapshot. Steps the simulation to each
   * entry's tick, applies it, and finishes at the last checkpoint.
   */
  replay(entries: LogEntry[]): number {
    let applied = 0;
    for (const e of entries) {
      if (e.s <= this.seq) continue;
      while (this.state.tick < e.t && !this.state.over) step(this.state);
      if (e.k === 'start') this.status = 'running';
      if (e.k === 'join' && e.tok) this.players.set(e.tok, { nation: e.n, name: e.name });
      applyEntry(this.state, e);
      this.seq = e.s;
      applied++;
    }
    if (this.state.over) this.status = 'finished';
    return applied;
  }
}

export interface CreateBody {
  name?: unknown;
  scenario?: unknown;
  speed?: unknown;
  mode?: unknown;
  difficulty?: unknown;
  nations?: unknown;
  mapSize?: unknown;
  geography?: unknown;
  coalitionCap?: unknown;
  startForces?: unknown;
  startResources?: unknown;
  unclaimed?: unknown;
  victory?: unknown;
  features?: unknown;
  seed?: unknown;
  playerCap?: unknown;
}

/** Validate untrusted match settings from the lobby. */
export function settingsFromBody(body: CreateBody): CreateOptions | { error: string } {
  const scenario = SCENARIO_BY_ID[String(body.scenario ?? 'continental')];
  if (!scenario) return { error: 'Unknown scenario' };
  const speed = String(body.speed ?? scenario.speed) as SpeedPreset;
  if (!(speed in SPEED_NAMES)) return { error: 'Unknown speed' };
  const mode = String(body.mode ?? 'standard') as VictoryMode;
  if (!(mode in VICTORY_MODE_NAMES)) return { error: 'Unknown victory mode' };
  const difficulty = (['easy', 'normal', 'hard'].includes(String(body.difficulty)) ? String(body.difficulty) : 'normal') as Difficulty;
  const opts: CreateOptions = {
    name: sanitizeName(body.name, 40, 'World War'),
    scenario: scenario.id,
    speed,
    mode,
    difficulty,
    unclaimed: body.unclaimed === 'neutral' ? 'neutral' : 'ai',
    aiTakeover: true,
    seed: Number.isInteger(body.seed) ? Math.abs(Number(body.seed)) % 1_000_000_000 : randomBytes(4).readUInt32LE(0) % 1_000_000_000,
  };
  if (mode === 'ffa') opts.coalitions = false;
  if (mode === 'custom') {
    const nations = Math.round(Number(body.nations ?? scenario.nations));
    if (!(nations >= 2 && nations <= 100)) return { error: 'Nations must be between 2 and 100' };
    const mapSize = String(body.mapSize ?? scenario.mapSize) as MapSize;
    if (!['tiny', 'small', 'medium', 'large', 'world'].includes(mapSize)) return { error: 'Unknown map size' };
    const cap = Math.round(Number(body.coalitionCap ?? 10));
    if (!(cap >= 2 && cap <= 100)) return { error: 'Coalition cap must be between 2 and 100' };
    opts.nations = nations;
    opts.mapSize = mapSize;
    opts.geography = body.geography === 'earth' ? 'earth' : 'random';
    opts.coalitionCap = cap;
    opts.playerCap = Math.max(1, Math.min(nations, Math.round(Number(body.playerCap ?? nations)) || nations));
    opts.startForces = (['none', 'light', 'standard', 'heavy'].includes(String(body.startForces)) ? String(body.startForces) : 'standard') as GameSettings['startForces'];
    const r = Number(body.startResources ?? 1);
    opts.startResources = Number.isFinite(r) ? Math.max(0.25, Math.min(4, r)) : 1;
    const f = body.features && typeof body.features === 'object' ? (body.features as Record<string, unknown>) : {};
    opts.features = {
      doctrines: f.doctrines !== false,
      espionage: f.espionage !== false,
      insurgency: f.insurgency !== false,
      market: f.market !== false,
      implicitTransports: f.implicitTransports !== false,
      secretWeapons: f.secretWeapons !== false,
    };
    const v = body.victory && typeof body.victory === 'object' ? (body.victory as Record<string, unknown>) : {};
    const num = (x: unknown, d: number) => (typeof x === 'number' && Number.isFinite(x) ? x : d);
    opts.victory = {
      starThreshold: Math.round(num(v.starThreshold, -1)),
      coalitionThreshold: Math.round(num(v.coalitionThreshold, -1)),
      totalConquest: v.totalConquest !== false,
      timeLimitDays: Math.max(0, Math.min(200, Math.round(num(v.timeLimitDays, 24)))),
      tieRule: v.tieRule === 'draw' ? 'draw' : 'lowestId',
    };
  }
  return opts;
}

export class GameStore {
  rooms = new Map<string, Room>();
  private logQueues = new Map<string, Promise<void>>();

  constructor(
    private dir: string,
    private maxGames: number,
  ) {}

  list() {
    return [...this.rooms.values()].map((r) => r.summary()).sort((a, b) => Number(a.over) - Number(b.over) || b.createdAt - a.createdAt);
  }

  create(body: CreateBody): { id: string; hostToken: string } | { error: string } {
    const active = [...this.rooms.values()].filter((r) => !r.state.over).length;
    if (active >= this.maxGames) return { error: 'The server is full. Join an existing match or try again later.' };
    const opts = settingsFromBody(body);
    if ('error' in opts) return opts;
    const state = createGame(opts);
    const err = validateVictory(state.settings, totalStars(state));
    if (err) return { error: err };
    const id = randomBytes(5).toString('hex');
    const room = new Room(id, state, Date.now());
    room.hostToken = randomUUID();
    this.attach(room);
    this.rooms.set(id, room);
    log('info', 'game created', { game: id, scenario: state.settings.scenario, nations: state.nations.length });
    return { id, hostToken: room.hostToken };
  }

  private logFile(id: string): string {
    return join(this.dir, `${id}.log.jsonl`);
  }

  /** Route a room's log entries to an append-only file (serialised writes). */
  attach(room: Room): void {
    let buffer: string[] = [];
    room.onLog = (e) => {
      buffer.push(JSON.stringify(e));
      if (buffer.length === 1) {
        const prev = this.logQueues.get(room.id) ?? Promise.resolve();
        const next = prev.then(async () => {
          const lines = buffer;
          buffer = [];
          if (lines.length) await appendFile(this.logFile(room.id), lines.join('\n') + '\n').catch((err) => log('error', 'log append failed', { game: room.id, error: String(err) }));
        });
        this.logQueues.set(room.id, next);
      }
    };
  }

  /** Wait until all pending log writes have reached disk. */
  async flushLogs(): Promise<void> {
    await Promise.all([...this.logQueues.values()]);
  }

  async loadAll(): Promise<void> {
    await mkdir(this.dir, { recursive: true });
    for (const f of await readdir(this.dir)) {
      if (f.endsWith('.tmp')) {
        await unlink(join(this.dir, f)).catch(() => {});
        continue;
      }
      if (!f.endsWith('.json')) continue;
      try {
        const room = Room.deserialize(await readFile(join(this.dir, f), 'utf8'));
        const lf = this.logFile(room.id);
        if (existsSync(lf)) {
          const entries = readFileSync(lf, 'utf8')
            .split('\n')
            .filter(Boolean)
            .map((l) => {
              try {
                return JSON.parse(l) as LogEntry;
              } catch {
                return null; // torn final line after a crash
              }
            })
            .filter((e): e is LogEntry => !!e);
          const n = room.replay(entries);
          if (n) log('info', 'replayed command log', { game: room.id, entries: n, tick: room.state.tick });
        }
        this.attach(room);
        this.rooms.set(room.id, room);
      } catch (e) {
        log('error', 'failed to load game', { file: f, error: String(e) });
      }
    }
    log('info', 'games loaded', { count: this.rooms.size });
  }

  private saving: Promise<void> = Promise.resolve();

  /** Snapshot a room and start a fresh log (entries up to room.seq are in the snapshot). */
  async save(room: Room): Promise<void> {
    await this.flushLogs();
    const file = join(this.dir, `${room.id}.json`);
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    const seqAtSnapshot = room.seq;
    const data = room.serialize();
    room.dirty = false;
    try {
      await writeFile(tmp, data);
      await rename(tmp, file);
      // Older entries are now folded into the snapshot; keep only newer ones.
      await this.flushLogs();
      const lf = this.logFile(room.id);
      if (existsSync(lf)) {
        const keep = readFileSync(lf, 'utf8')
          .split('\n')
          .filter((l) => {
            if (!l) return false;
            try {
              return (JSON.parse(l) as LogEntry).s > seqAtSnapshot;
            } catch {
              return false;
            }
          });
        await writeFile(lf, keep.length ? keep.join('\n') + '\n' : '');
      }
    } catch (e) {
      room.dirty = true;
      await unlink(tmp).catch(() => {});
      throw e;
    }
  }

  /** Saves are serialised so periodic and shutdown saves never interleave. */
  saveAll(): Promise<void> {
    this.saving = this.saving.then(() => this.saveAllNow());
    return this.saving;
  }

  private async saveAllNow(): Promise<void> {
    for (const r of this.rooms.values()) {
      if (!r.dirty) continue;
      try {
        await this.save(r);
      } catch (e) {
        log('error', 'save failed', { game: r.id, error: String(e) });
      }
    }
  }

  private async cleanup(): Promise<void> {
    const now = Date.now();
    for (const r of [...this.rooms.values()]) {
      const expiredEmpty = r.players.size === 0 && r.clients.size === 0 && now - r.lastClientAt > EMPTY_GAME_TTL;
      const expiredDone = r.state.over && r.finishedAt && now - r.finishedAt > FINISHED_TTL && r.clients.size === 0;
      if (!expiredEmpty && !expiredDone) continue;
      this.rooms.delete(r.id);
      await unlink(join(this.dir, `${r.id}.json`)).catch(() => {});
      await unlink(this.logFile(r.id)).catch(() => {});
      log('info', 'game removed', { game: r.id });
    }
  }

  metrics() {
    return { rooms: [...this.rooms.values()].map((r) => r.metricsSummary()), memoryMb: Math.round(process.memoryUsage().rss / 1e6) };
  }

  start(): void {
    let last = performance.now();
    setInterval(() => {
      const now = performance.now();
      const dt = Math.min(2000, now - last);
      last = now;
      for (const r of this.rooms.values()) {
        try {
          r.tick(dt);
        } catch (e) {
          r.metrics.errors++;
          log('error', 'tick failed', { game: r.id, error: String((e as Error).stack ?? e) });
        }
      }
    }, SERVER_TICK_MS);
    setInterval(() => {
      void this.saveAll().then(() => this.cleanup());
    }, 30_000);
  }
}
