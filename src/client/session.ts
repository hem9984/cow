import { applyCommand } from '../sim/commands';
import { GAME_DAY } from '../sim/constants';
import { deserializeState, serializeState } from '../sim/setup';
import { step, touchPlayer } from '../sim/tick';
import type { Army, Command, CommandResult, GameState, MapData } from '../sim/types';
import { applySnapshot, type Snapshot } from '../sim/view';
import { armyVisible, computeVision, viewers } from '../sim/vision';

export interface GameSession {
  readonly local: boolean;
  state: GameState;
  me: number;
  visible: Uint8Array;
  speed: number;
  paused: boolean;
  send(cmd: Command): Promise<CommandResult>;
  isArmyVisible(a: Army): boolean;
  setSpeed(speed: number): void;
  setPaused(p: boolean): void;
  onUpdate: (() => void) | null;
  /** Called with an error string when the connection drops (remote only). */
  onStatus: ((status: string) => void) | null;
  save(): void;
  dispose(): void;
}

export const SAVE_KEY = 'ironfront24.save';
export const SAVE_META_KEY = 'ironfront24.saveMeta';

export interface SaveMeta {
  name: string;
  nation: string;
  day: number;
  savedAt: number;
}

export class LocalSession implements GameSession {
  readonly local = true;
  visible: Uint8Array;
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

  constructor(public state: GameState, public me: number) {
    this.visible = computeVision(state, me);
    this.refreshVision();
    this.timer = window.setInterval(() => this.loop(), 100);
    window.addEventListener('pagehide', this.onHide);
    document.addEventListener('visibilitychange', this.onHide);
  }

  private refreshVision(): void {
    this.visible = computeVision(this.state, this.me);
    this.ownSet = new Set(viewers(this.state, this.me));
    this.visibleArmies.clear();
    for (const a of this.state.armies) if (armyVisible(this.state, this.me, a, this.visible, this.ownSet)) this.visibleArmies.add(a.id);
  }

  private loop(): void {
    const now = performance.now();
    const dt = Math.min(1, (now - this.last) / 1000);
    this.last = now;
    if (!this.paused && !this.state.over) {
      this.acc += dt * this.speed;
      let n = Math.floor(this.acc);
      this.acc -= n;
      n = Math.min(n, 64);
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
    const r = applyCommand(this.state, this.me, cmd);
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
      // storage full or unavailable: ignore, autosave is best-effort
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
  map: MapData;
  snapshot: Snapshot;
}

export class RemoteSession implements GameSession {
  readonly local = false;
  visible: Uint8Array;
  speed = 1;
  paused = false;
  onUpdate: (() => void) | null = null;
  onStatus: ((status: string) => void) | null = null;
  private pending = new Map<number, (r: CommandResult) => void>();
  private seq = 1;
  private closed = false;
  private retry = 0;

  constructor(
    private ws: WebSocket,
    public state: GameState,
    public me: number,
    private reconnect: () => Promise<{ ws: WebSocket; snapshot: Snapshot }>,
  ) {
    this.visible = new Uint8Array(state.map.cells.length);
    this.attach(ws);
  }

  private attach(ws: WebSocket): void {
    this.ws = ws;
    ws.onmessage = (ev) => this.handle(ev.data);
    ws.onclose = () => {
      if (this.closed || ws !== this.ws) return;
      this.onStatus?.('Connection lost — reconnecting…');
      for (const r of this.pending.values()) r({ ok: false, error: 'Disconnected' });
      this.pending.clear();
      this.scheduleReconnect();
    };
  }

  private scheduleReconnect(): void {
    const delay = Math.min(15000, 1000 * 2 ** this.retry++);
    window.setTimeout(() => {
      if (this.closed) return;
      this.reconnect().then(
        ({ ws: nws, snapshot }) => {
          if (this.closed) {
            nws.close();
            return;
          }
          this.retry = 0;
          this.onStatus?.('');
          // The server starts a fresh delta cache on join, so apply its full snapshot.
          this.visible = applySnapshot(this.state, { ...snapshot, full: true });
          this.attach(nws);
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

  applyInitial(snap: Snapshot): void {
    this.visible = applySnapshot(this.state, snap);
  }

  private handle(data: unknown): void {
    let msg: { type: string; [k: string]: unknown };
    try {
      msg = JSON.parse(String(data));
    } catch {
      return;
    }
    if (msg.type === 'state') {
      this.visible = applySnapshot(this.state, msg.snapshot as Snapshot);
      this.onUpdate?.();
    } else if (msg.type === 'result') {
      const cb = this.pending.get(msg.seq as number);
      if (cb) {
        this.pending.delete(msg.seq as number);
        cb(msg.result as CommandResult);
      }
    } else if (msg.type === 'joined') {
      const hello = msg as unknown as ServerHello;
      this.visible = applySnapshot(this.state, hello.snapshot);
      this.onUpdate?.();
    } else if (msg.type === 'error') {
      this.onStatus?.(String(msg.message ?? 'Server error'));
    }
  }

  send(cmd: Command): Promise<CommandResult> {
    if (this.ws.readyState !== WebSocket.OPEN) return Promise.resolve({ ok: false, error: 'Not connected' });
    const seq = this.seq++;
    return new Promise((resolve) => {
      this.pending.set(seq, resolve);
      this.ws.send(JSON.stringify({ type: 'command', seq, command: cmd }));
      window.setTimeout(() => {
        if (this.pending.has(seq)) {
          this.pending.delete(seq);
          resolve({ ok: false, error: 'Timed out' });
        }
      }, 10000);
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
