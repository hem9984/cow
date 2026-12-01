import { RES_NAMES } from '../../sim/data/terrain';
import { GAME_DAY, GAME_HOUR } from '../../sim/constants';
import type { Command, Resources, ResKey } from '../../sim/types';
import { RES_KEYS } from '../../sim/types';
import { fmt, h } from '../dom';
import type { GameSession } from '../session';

export const RES_SHORT: Record<ResKey, string> = {
  money: 'Money',
  food: 'Food',
  goods: 'Goods',
  metal: 'Metal',
  oil: 'Oil',
  rare: 'Rare',
  manpower: 'Manpower',
};

export const RES_ICON: Record<ResKey, string> = {
  money: '$',
  food: '🌾',
  goods: '⚙',
  metal: '⛏',
  oil: '🛢',
  rare: '💎',
  manpower: '👥',
};

export interface UICtx {
  session: GameSession;
  send(cmd: Command, okMsg?: string): Promise<boolean>;
  selectArmies(ids: number[]): void;
  selectCell(id: number): void;
  startTargeting(kind: string, armies: number[], hint: string, extra?: Record<string, unknown>): void;
  centerOn(x: number, y: number): void;
  openWindow(name: string, arg?: unknown): void;
  toast(text: string, kind?: 'bad' | 'good' | 'warn' | '', cell?: number): void;
  refresh(): void;
}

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

/** Game-time duration (in ticks) formatted as game hours, with real time. */
export function durationText(ticks: number): string {
  const gh = ticks / GAME_HOUR;
  const real = Math.round(ticks);
  const rm = Math.floor(real / 60);
  const rs = real % 60;
  const realTxt = rm >= 60 ? `${Math.floor(rm / 60)}h${(rm % 60).toString().padStart(2, '0')}m` : `${rm}m${rs.toString().padStart(2, '0')}s`;
  return gh >= 1 ? `${gh.toFixed(gh < 10 ? 1 : 0)} game h (${realTxt})` : realTxt;
}

export function gameClock(tick: number): string {
  const day = Math.floor(tick / GAME_DAY) + 1;
  const hour = Math.floor((tick % GAME_DAY) / GAME_HOUR);
  const min = Math.floor((((tick % GAME_DAY) % GAME_HOUR) / GAME_HOUR) * 60);
  return `Day ${day} · ${hour.toString().padStart(2, '0')}:${min.toString().padStart(2, '0')}`;
}

export function progressBar(frac: number, cls = 'progress'): HTMLElement {
  return h('div', { class: 'bar ' + cls }, h('div', { style: `width:${Math.max(0, Math.min(1, frac)) * 100}%` }));
}

export function swatch(color: string): HTMLElement {
  return h('span', { class: 'swatch', style: `background:${color}` });
}
