import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { WebSocket } from 'ws';
import { applyCommand } from '../src/sim/commands';
import { DOCTRINE_IDS, type DoctrineId } from '../src/sim/data/doctrines';
import { GAME_DAY } from '../src/sim/constants';
import { createGame, deserializeState, serializeState } from '../src/sim/setup';
import { step, touchPlayer } from '../src/sim/tick';
import type { Command, Difficulty, GameState } from '../src/sim/types';
import { nationVP, provinceCount } from '../src/sim/util';
import { buildSnapshot, newSnapshotCache, type SnapshotCache } from '../src/sim/view';
import { log } from './log';

const SPEED = Math.max(1, Math.min(600, Number(process.env.GAME_SPEED ?? 1)));
const EMPTY_GAME_TTL = 2 * 3600_000; // delete never-joined games after 2h
const FINISHED_TTL = 12 * 3600_000;

interface Player {
  nation: number;
  name: string;
}

interface Client {
  ws: WebSocket;
  nation: number;
  cache: SnapshotCache;
}

function sanitizeName(v: unknown, max: number, fallback: string): string {
  const s = String(v ?? '')
    .replace(/[\u0000-\u001f<>]/g, '')
    .trim()
    .slice(0, max);
  return s || fallback;
}

export class Room {
  players = new Map<string, Player>();
  clients = new Map<number, Client>();
  private nextClient = 1;
  dirty = true;
  lastClientAt = Date.now();
  finishedAt = 0;

  constructor(
    public id: string,
    public state: GameState,
    public createdAt: number,
  ) {}

  info() {
    const s = this.state;
    const taken = new Set([...this.players.values()].map((p) => p.nation));
    return {
      id: this.id,
      name: s.settings.name,
      day: Math.floor(s.tick / GAME_DAY) + 1,
      over: s.over,
      nations: s.nations.map((n) => ({
        id: n.id,
        name: n.name,
        color: n.color,
        taken: taken.has(n.id),
        player: n.player,
        provinces: provinceCount(s, n.id),
        vp: nationVP(s, n.id),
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
      day: Math.floor(s.tick / GAME_DAY) + 1,
      nations: s.nations.length,
      humans: this.players.size,
      maxHumans: s.nations.length,
      over: s.over,
      mapSize: s.settings.mapSize,
      difficulty: s.settings.difficulty,
      createdAt: this.createdAt,
    };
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
    } else if (msg.type === 'join') {
      if (s.over) return { error: 'This game has finished' };
      nation = Number(msg.nation);
      const nat = s.nations[nation];
      if (!Number.isInteger(nation) || !nat) return { error: 'Invalid nation' };
      if (!nat.alive) return { error: 'That nation has been eliminated' };
      if ([...this.players.values()].some((p) => p.nation === nation)) return { error: 'That nation is already taken' };
      token = randomUUID();
      const name = sanitizeName(msg.name, 20, 'Commander');
      this.players.set(token, { nation, name });
      nat.player = name;
      nat.ai = false;
      if (DOCTRINE_IDS.includes(msg.doctrine as DoctrineId)) nat.doctrine = msg.doctrine as DoctrineId;
      touchPlayer(s, nation);
      this.dirty = true;
    } else if (msg.type !== 'spectate') return { error: 'Bad request' };

    const clientId = this.nextClient++;
    const cache = newSnapshotCache();
    this.clients.set(clientId, { ws, nation, cache });
    this.lastClientAt = Date.now();
    if (nation >= 0) touchPlayer(s, nation);
    const snapshot = buildSnapshot(s, nation, cache);
    ws.send(JSON.stringify({ type: 'joined', gameId: this.id, nation, token, map: s.map, snapshot: { ...snapshot, full: true } }));
    return { clientId, nation };
  }

  disconnect(clientId: number): void {
    this.clients.delete(clientId);
    this.lastClientAt = Date.now();
  }

  command(clientId: number, seq: number, cmd: unknown): void {
    const c = this.clients.get(clientId);
    if (!c) return;
    let result;
    if (c.nation < 0) result = { ok: false, error: 'Spectators cannot give orders' };
    else {
      result = applyCommand(this.state, c.nation, cmd as Command);
      touchPlayer(this.state, c.nation);
      this.dirty = true;
    }
    c.ws.send(JSON.stringify({ type: 'result', seq, result }));
    // Push fresh state right away so the issuing player sees the effect.
    if (result.ok) this.sendState(c);
  }

  private sendState(c: Client): void {
    if (c.ws.readyState !== 1) return;
    if (c.ws.bufferedAmount > 2_000_000) return; // slow client: skip a frame
    const snap = buildSnapshot(this.state, c.nation, c.cache);
    c.ws.send(JSON.stringify({ type: 'state', snapshot: snap }));
  }

  tick(): void {
    const s = this.state;
    if (!s.over) {
      for (let i = 0; i < SPEED; i++) {
        step(s);
        if (s.over) break;
      }
      this.dirty = true;
      if (s.over && !this.finishedAt) {
        this.finishedAt = Date.now();
        log('info', 'game finished', { game: this.id, winner: s.winner });
      }
    }
    for (const c of this.clients.values()) this.sendState(c);
  }

  serialize(): string {
    return JSON.stringify({ id: this.id, createdAt: this.createdAt, finishedAt: this.finishedAt, players: [...this.players.entries()], state: serializeState(this.state) });
  }

  static deserialize(json: string): Room {
    const raw = JSON.parse(json);
    const room = new Room(raw.id, deserializeState(raw.state), raw.createdAt);
    room.players = new Map(raw.players);
    room.finishedAt = raw.finishedAt ?? 0;
    return room;
  }
}

export class GameStore {
  rooms = new Map<string, Room>();

  constructor(
    private dir: string,
    private maxGames: number,
  ) {}

  list() {
    return [...this.rooms.values()].map((r) => r.summary()).sort((a, b) => Number(a.over) - Number(b.over) || b.createdAt - a.createdAt);
  }

  create(body: Record<string, unknown>): { id: string } | { error: string } {
    const active = [...this.rooms.values()].filter((r) => !r.state.over).length;
    if (active >= this.maxGames) return { error: 'The server is full. Join an existing game or try again later.' };
    const nations = Math.round(Number(body.nations ?? 10));
    if (!(nations >= 4 && nations <= 12)) return { error: 'Nations must be between 4 and 12' };
    const mapSize = ['small', 'medium', 'large'].includes(String(body.mapSize)) ? (String(body.mapSize) as 'small') : 'medium';
    const difficulty = (['easy', 'normal', 'hard'].includes(String(body.difficulty)) ? String(body.difficulty) : 'normal') as Difficulty;
    const id = randomBytes(5).toString('hex');
    const state = createGame({
      name: sanitizeName(body.name, 40, 'World War'),
      seed: randomBytes(4).readUInt32LE(0) % 1_000_000_000,
      nations,
      mapSize,
      difficulty,
      victoryShare: 0.6,
      days: 24,
      aiTakeover: true,
    });
    const room = new Room(id, state, Date.now());
    this.rooms.set(id, room);
    log('info', 'game created', { game: id, nations, mapSize });
    return { id };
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
        this.rooms.set(room.id, room);
      } catch (e) {
        log('error', 'failed to load game', { file: f, error: String(e) });
      }
    }
    log('info', 'games loaded', { count: this.rooms.size });
  }

  private saving: Promise<void> = Promise.resolve();

  async save(room: Room): Promise<void> {
    const file = join(this.dir, `${room.id}.json`);
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    const data = room.serialize();
    room.dirty = false; // changes made during the write mark it dirty again
    try {
      await writeFile(tmp, data);
      await rename(tmp, file);
    } catch (e) {
      room.dirty = true;
      await unlink(tmp).catch(() => {});
      throw e;
    }
  }

  /** Saves are serialized so periodic and shutdown saves never interleave. */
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
      log('info', 'game removed', { game: r.id });
    }
  }

  start(): void {
    setInterval(() => {
      for (const r of this.rooms.values()) {
        try {
          r.tick();
        } catch (e) {
          log('error', 'tick failed', { game: r.id, error: String((e as Error).stack ?? e) });
        }
      }
    }, 1000);
    setInterval(() => {
      void this.saveAll().then(() => this.cleanup());
    }, 30_000);
  }
}
