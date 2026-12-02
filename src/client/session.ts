import { applyCommand } from '../sim/commands';
import { GAME_DAY, SPEED_TPS, STATE_VERSION } from '../sim/constants';
import { deserializeState, serializeState } from '../sim/setup';
import { step, touchPlayer } from '../sim/tick';
import type { Army, Command, CommandResult, GameState, MapData } from '../sim/types';
import { decodeBits } from '../sim/util';
import { applySnapshot, type Snapshot } from '../sim/view';
import { armyVisible, computeVision, viewers } from '../sim/vision';

export interface GameSession {
  readonly local: boolean;
  state: GameState;
  me: number;
  visible: Uint8Array;
  /** Cells this nation has ever seen. */
  explored: Uint8Array;
  /** Speed multiplier relative to the match's speed preset (local only). */
  speed: number;
  paused: boolean;
  /** Simulation ticks per real second right now. */
  readonly tps: number;
  send(cmd: Command): Promise<CommandResult>;
  isArmyVisible(a: Army): boolean;
  setSpeed(speed: number): void;
  setPaused(p: boolean): void;
  onUpdate: (() => void) | null;
  /** Called with a status string when the connection state changes (remote only). */
  onStatus: ((status: string) => void) | null;
  save(): void;
  dispose(): void;
}

export const SAVE_KEY = 'ironfront24.save.v2';
export const SAVE_META_KEY = 'ironfront24.saveMeta.v2';

export interface SaveMeta {
  name: string;
  nation: string;
  day: number;
  savedAt: number;
}

let cidCounter = 0;
/** Unique command id so retries are never applied twice. */
export function newCid(): string {
  cidCounter = (cidCounter + 1) % 1e9;
  return `${Date.now().toString(36)}-${Math.floor(Math.random() * 1e9).toString(36)}-${cidCounter}`;
}

export class LocalSession implements GameSession {
  readonly local = true;
  visible: Uint8Array;
  explored: Uint8Array;
  speed = 1;
  paused = false;
  onUpdate: (() => void) | null = null;
  onStatus: ((status: string) => void) | null = null;
  private timer: number;
  private acc = 0;
  private last = performance.now();
  private lastSave = Date.now();
  private visibleArmies = new Set<number>();
  private ownSet = new Set<number>();
  private onHide = () => this.save();

  constructor(
    public state: GameState,
    public me: number,
  ) {
    this.visible = computeVision(state, me);
    this.explored = new Uint8Array(state.map.cells.length);
    this.refreshVision();
    this.timer = window.setInterval(() => this.loop(), 100);
    window.addEventListener('pagehide', this.onHide);
    document.addEventListener('visibilitychange', this.onHide);
  }

  get tps(): number {
    return (SPEED_TPS[this.state.settings.speed] ?? 1) * this.speed;
  }

  private refreshVision(): void {
    this.visible = computeVision(this.state, this.me);
    const nat = this.state.nations[this.me];
    this.explored = nat ? decodeBits(nat.explored, this.state.map.cells.length) : new Uint8Array(this.state.map.cells.length).fill(1);
    for (let i = 0; i < this.visible.length; i++) if (this.visible[i]) this.explored[i] = 1;
    this.ownSet = new Set(viewers(this.state, this.me));
    this.visibleArmies.clear();
    for (const a of this.state.armies) if (armyVisible(this.state, this.me, a, this.visible, this.ownSet)) this.visibleArmies.add(a.id);
  }

  private loop(): void {
    const now = performance.now();
    const dt = Math.min(1, (now - this.last) / 1000);
    this.last = now;
    if (!this.paused && !this.state.over) {
      this.acc += dt * this.tps;
      let n = Math.floor(this.acc);
      this.acc -= n;
      n = Math.min(n, 96);
      for (let i = 0; i < n; i++) {
        step(this.state);
        if (this.state.over) break;
      }
      if (n > 0) touchPlayer(this.state, this.me);
    }
    this.refreshVision();
    if (Date.now() - this.lastSave > 30000) this.save();
    this.onUpdate?.();
  }

  async send(cmd: Command): Promise<CommandResult> {
    const r = applyCommand(this.state, this.me, { ...cmd, cid: cmd.cid ?? newCid() });
    touchPlayer(this.state, this.me);
    this.refreshVision();
    this.onUpdate?.();
    return r;
  }

  isArmyVisible(a: Army): boolean {
    return this.visibleArmies.has(a.id) || this.ownSet.has(a.owner);
  }

  setSpeed(speed: number): void {
    this.speed = speed;
    this.paused = false;
  }

  setPaused(p: boolean): void {
    this.paused = p;
  }

  save(): void {
    try {
      localStorage.setItem(SAVE_KEY, JSON.stringify({ me: this.me, state: serializeState(this.state) }));
      const meta: SaveMeta = {
        name: this.state.settings.name,
        nation: this.state.nations[this.me]?.name ?? '',
        day: Math.floor(this.state.tick / GAME_DAY) + 1,
        savedAt: Date.now(),
      };
      localStorage.setItem(SAVE_META_KEY, JSON.stringify(meta));
      this.lastSave = Date.now();
    } catch {
      // storage full or unavailable: autosave is best-effort
    }
  }

  dispose(): void {
    window.clearInterval(this.timer);
    window.removeEventListener('pagehide', this.onHide);
    document.removeEventListener('visibilitychange', this.onHide);
  }

  static load(): LocalSession | null {
    try {
      const raw = localStorage.getItem(SAVE_KEY);
      if (!raw) return null;
      const { me, state } = JSON.parse(raw);
      return new LocalSession(deserializeState(state), me);
    } catch {
      return null;
    }
  }
}

export function loadSaveMeta(): SaveMeta | null {
  try {
    const raw = localStorage.getItem(SAVE_META_KEY);
    return raw && localStorage.getItem(SAVE_KEY) ? (JSON.parse(raw) as SaveMeta) : null;
  } catch {
    return null;
  }
}

export function deleteSave(): void {
  try {
    localStorage.removeItem(SAVE_KEY);
    localStorage.removeItem(SAVE_META_KEY);
  } catch {
    /* ignore */
  }
}

// ---------------------------------------------------------------------------
// Remote session over WebSocket

export interface ServerHello {
  type: 'joined';
  gameId: string;
  nation: number;
  token: string;
  tps: number;
  /** Omitted when the client asked for noMap (it fetched the map over HTTP, or is reconnecting). */
  map?: MapData;
  snapshot: Snapshot;
}

interface Pending {
  cmd: Command;
  resolve: (r: CommandResult) => void;
  sentAt: number;
}

export class RemoteSession implements GameSession {
  readonly local = false;
  visible: Uint8Array;
  explored: Uint8Array;
  speed = 1;
  paused = false;
  tps = 1;
  onUpdate: (() => void) | null = null;
  onStatus: ((status: string) => void) | null = null;
  private pending = new Map<string, Pending>();
  private closed = false;
  private retry = 0;

  constructor(
    private ws: WebSocket,
    public state: GameState,
    public me: number,
    private reconnect: () => Promise<{ ws: WebSocket; snapshot: Snapshot; tps: number }>,
  ) {
    this.visible = new Uint8Array(state.map.cells.length);
    this.explored = new Uint8Array(state.map.cells.length);
    this.attach(ws);
  }

  private attach(ws: WebSocket): void {
    this.ws = ws;
    ws.onmessage = (ev) => this.handle(ev.data);
    ws.onclose = () => {
      if (this.closed || ws !== this.ws) return;
      this.onStatus?.('Connection lost — reconnecting…');
      this.scheduleReconnect();
    };
  }

  private scheduleReconnect(): void {
    const delay = Math.min(15000, 1000 * 2 ** this.retry++);
    window.setTimeout(() => {
      if (this.closed) return;
      this.reconnect().then(
        ({ ws: nws, snapshot, tps }) => {
          if (this.closed) {
            nws.close();
            return;
          }
          this.retry = 0;
          this.tps = tps;
          this.onStatus?.('');
          // The server starts a fresh delta cache on join, so apply its full snapshot.
          this.absorb({ ...snapshot, full: true });
          this.attach(nws);
          // Re-send commands that never got an answer; the server de-duplicates by cid.
          for (const [cid, p] of this.pending) this.ws.send(JSON.stringify({ type: 'command', seq: cid, command: p.cmd }));
          this.onUpdate?.();
        },
        (e: Error) => {
          if (this.closed) return;
          const msg = e?.message ?? '';
          if (/not found|Unknown player/i.test(msg)) {
            this.onStatus?.(`Disconnected: ${msg}. Return to the menu.`);
            return;
          }
          this.onStatus?.('Connection lost — reconnecting…');
          this.scheduleReconnect();
        },
      );
    }, delay);
  }

  private absorb(snap: Snapshot): void {
    this.visible = applySnapshot(this.state, snap);
    const nat = this.state.nations[this.me];
    if (nat?.explored) this.explored = decodeBits(nat.explored, this.state.map.cells.length);
    for (let i = 0; i < this.visible.length; i++) if (this.visible[i]) this.explored[i] = 1;
  }

  applyInitial(snap: Snapshot, tps: number): void {
    this.tps = tps;
    this.absorb(snap);
  }

  private handle(data: unknown): void {
    let msg: { type: string; [k: string]: unknown };
    try {
      msg = JSON.parse(String(data));
    } catch {
      return;
    }
    if (msg.type === 'state') {
      this.absorb(msg.snapshot as Snapshot);
      this.onUpdate?.();
    } else if (msg.type === 'result') {
      const p = this.pending.get(String(msg.seq));
      if (p) {
        this.pending.delete(String(msg.seq));
        p.resolve(msg.result as CommandResult);
      }
    } else if (msg.type === 'error') {
      this.onStatus?.(String(msg.message ?? 'Server error'));
      window.setTimeout(() => this.onStatus?.(''), 4000);
    }
  }

  send(cmd: Command): Promise<CommandResult> {
    const cid = cmd.cid ?? newCid();
    const full = { ...cmd, cid, v: STATE_VERSION };
    return new Promise((resolve) => {
      this.pending.set(cid, { cmd: full, resolve, sentAt: Date.now() });
      if (this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ type: 'command', seq: cid, command: full }));
      window.setTimeout(() => {
        if (this.pending.has(cid)) {
          this.pending.delete(cid);
          resolve({ ok: false, code: 'timeout', error: 'No answer from the server — your order may still apply when the connection recovers' });
        }
      }, 15000);
    });
  }

  isArmyVisible(): boolean {
    return true; // server already filtered
  }

  setSpeed(): void {}
  setPaused(): void {}
  save(): void {}

  dispose(): void {
    this.closed = true;
    try {
      this.ws.close();
    } catch {
      /* ignore */
    }
  }
}
