import { RES_NAMES } from '../../sim/data/terrain';
import { GAME_DAY, GAME_HOUR } from '../../sim/constants';
import type { Command, GameState, Resources, ResKey } from '../../sim/types';
import { RES_KEYS } from '../../sim/types';
import { isAllied, isAtWar } from '../../sim/util';
import { fmt, h } from '../dom';
import type { GameSession } from '../session';

export const RES_SHORT: Record<ResKey, string> = {
  money: 'Money',
  food: 'Food',
  manpower: 'Men',
  steel: 'Steel',
  oil: 'Oil',
  goods: 'Goods',
};

export const RES_ICON: Record<ResKey, string> = {
  money: '$',
  food: '🌾',
  manpower: '👥',
  steel: '⛏',
  oil: '🛢',
  goods: '⚙',
};

export type MapLayer = 'political' | 'continents' | 'terrain' | 'resources' | 'diplomacy' | 'infrastructure' | 'intelligence' | 'air' | 'naval';
export const LAYERS: [MapLayer, string][] = [
  ['political', 'Political'],
  ['continents', 'Continents'],
  ['terrain', 'Terrain'],
  ['resources', 'Resources'],
  ['diplomacy', 'Diplomacy'],
  ['infrastructure', 'Infrastructure'],
  ['intelligence', 'Intelligence'],
  ['air', 'Air'],
  ['naval', 'Naval'],
];

export interface UICtx {
  session: GameSession;
  send(cmd: Command, okMsg?: string): Promise<boolean>;
  selectArmies(ids: number[]): void;
  selectCell(id: number): void;
  startTargeting(kind: string, armies: number[], hint: string, extra?: Record<string, unknown>): void;
  centerOn(x: number, y: number): void;
  openWindow(name: string, arg?: unknown): void;
  closeWindow(): void;
  toast(text: string, kind?: 'bad' | 'good' | 'warn' | '', cell?: number): void;
  refresh(): void;
  setLayer(layer: MapLayer): void;
  /** Ask the player to confirm declaring war before an order that needs it. */
  confirmWar(nation: number, then: () => void): void;
}

// ---------------------------------------------------------------------------
// Client settings (persisted per browser)

export interface ClientSettings {
  reduceMotion: boolean;
  sound: boolean;
  volume: number;
  names: boolean;
  minimap: boolean;
  legend: boolean;
}

const SETTINGS_KEY = 'ironfront24.settings';
const prefersReduced = typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;
const narrow = typeof matchMedia !== 'undefined' && matchMedia('(max-width: 760px)').matches;

export const settings: ClientSettings = (() => {
  const d: ClientSettings = { reduceMotion: prefersReduced, sound: true, volume: 0.5, names: true, minimap: !narrow, legend: false };
  try {
    return { ...d, ...JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}') };
  } catch {
    return d;
  }
})();

export function saveSettings(): void {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    /* storage unavailable */
  }
}

// ---------------------------------------------------------------------------

export function costEl(cost: Partial<Resources>, have?: Resources, mult = 1): HTMLElement {
  const parts: (HTMLElement | string)[] = [];
  for (const k of RES_KEYS) {
    const v = (cost[k] ?? 0) * mult;
    if (!v) continue;
    const lack = have && have[k] < v;
    parts.push(h('span', { class: lack ? 'lack' : '', title: RES_NAMES[k] }, `${RES_ICON[k]}${fmt(v)} `));
  }
  return h('span', { class: 'cost' }, parts.length ? parts : 'free');
}

/** Duration (in ticks) as game time plus real time at the current speed. */
export function durationText(ticks: number, tps = 1): string {
  const gh = ticks / GAME_HOUR;
  const real = Math.round(ticks / Math.max(tps, 0.01));
  const rm = Math.floor(real / 60);
  const rs = real % 60;
  const realTxt = rm >= 60 ? `${Math.floor(rm / 60)}h${(rm % 60).toString().padStart(2, '0')}m` : rm > 0 ? `${rm}m${rs.toString().padStart(2, '0')}s` : `${rs}s`;
  return gh >= 1 ? `${gh.toFixed(gh < 10 ? 1 : 0)}h game · ${realTxt}` : realTxt;
}

export function gameClock(tick: number): string {
  const day = Math.floor(tick / GAME_DAY) + 1;
  const hour = Math.floor((tick % GAME_DAY) / GAME_HOUR);
  const min = Math.floor((((tick % GAME_DAY) % GAME_HOUR) / GAME_HOUR) * 60);
  return `Day ${day} · ${hour.toString().padStart(2, '0')}:${min.toString().padStart(2, '0')}`;
}

export function progressBar(frac: number, cls = 'progress'): HTMLElement {
  return h('div', { class: 'bar ' + cls, role: 'progressbar', 'aria-valuenow': Math.round(frac * 100), 'aria-valuemin': 0, 'aria-valuemax': 100 }, h('div', { style: `width:${Math.max(0, Math.min(1, frac)) * 100}%` }));
}

export function swatch(color: string): HTMLElement {
  return h('span', { class: 'swatch', style: `background:${color}` });
}

/** Colour plus a text code so ownership never relies on colour alone. */
export function flag(s: GameState, owner: number): HTMLElement {
  if (owner < 0) return h('span', { class: 'flag', style: 'background:#555' }, 'INS');
  const n = s.nations[owner];
  return h('span', { class: 'flag', style: `background:${n.color}`, title: n.name }, n.code);
}

export function relationTag(s: GameState, me: number, other: number): HTMLElement {
  if (other < 0) return h('span', { class: 'tag war' }, 'Insurgents');
  if (me < 0) return h('span', { class: 'tag' }, s.nations[other]?.alive ? 'Active' : 'Eliminated');
  if (other === me) return h('span', { class: 'tag ally' }, 'You');
  if (isAllied(s, me, other)) return h('span', { class: 'tag ally' }, 'Coalition');
  if (isAtWar(s, me, other)) return h('span', { class: 'tag war' }, 'War');
  return h('span', { class: 'tag peace' }, 'Peace');
}

/** Button that explains why it is disabled (tooltip + tap toast). */
export function actionButton(ui: UICtx, label: string, reason: string | null, onclick: () => void, cls = ''): HTMLElement {
  const b = h('button', { class: cls + (reason ? ' disabled' : ''), title: reason ?? '', 'aria-disabled': reason ? 'true' : undefined }, label);
  b.addEventListener('click', () => (reason ? ui.toast(reason, 'warn') : onclick()));
  return b;
}
