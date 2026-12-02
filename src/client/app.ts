import { GAME_DAY, GAME_HOUR } from '../sim/constants';
import { RES_NAMES } from '../sim/data/terrain';
import { nationIncome, nationUpkeep } from '../sim/economy';
import { RESEARCH_BY_ID } from '../sim/data/research';
import { isAirborne } from '../sim/air';
import type { Army, Command, CommandResult, GameEvent } from '../sim/types';
import { RES_KEYS } from '../sim/types';
import { isAtWar, nationStars, totalStars } from '../sim/util';
import { findPath, pathTime } from '../sim/path';
import { roadPoint } from '../sim/mapgen';
import { CONTINENT_COLORS } from './render/renderer';
import { clear, fmt, fmtSigned, h, hasFocusWithin } from './dom';
import { MapRenderer } from './render/renderer';
import type { GameSession } from './session';
import { play, unlockAudio } from './sound';
import { durationText, flag, gameClock, LAYERS, RES_ICON, RES_SHORT, saveSettings, settings, type MapLayer, type UICtx } from './ui/common';
import { armyPanel, armyStatus, armyTitle, orderButtons, provincePanel } from './ui/panels';
import { earlyGoals, ObjectivesPanel, TUTORIAL } from './ui/objectives';
import {
  coalitionWindow,
  constructionWindow,
  diplomacyWindow,
  economyWindow,
  helpWindow,
  intelWindow,
  marketWindow,
  newsWindow,
  productionWindow,
  rankingWindow,
  researchWindow,
  settingsWindow,
  tradeWindow,
  victoryText,
  type LastKnown,
} from './ui/windows';

const SPEEDS = [0.5, 1, 2, 4, 8];
const IMPORTANT_PUBLIC: GameEvent['kind'][] = ['war', 'peace', 'eliminated', 'victory', 'capital'];

const RAIL: [string, string, string][] = [
  ['construction', '🏗', 'Build'],
  ['production', '🏭', 'Produce'],
  ['research', '🔬', 'Research'],
  ['diplomacy', '🤝', 'Diplomacy'],
  ['coalition', '⚑', 'Coalition'],
  ['intel', '👁', 'Intel'],
  ['ranking', '★', 'Rankings'],
  ['market', '⚖', 'Market'],
  ['news', '📰', 'News'],
];

const TITLES: Record<string, string> = {
  construction: 'Construction',
  production: 'Production',
  research: 'Research',
  diplomacy: 'Diplomacy',
  coalition: 'Coalition',
  intel: 'Intelligence',
  ranking: 'Rankings',
  market: 'Market',
  news: 'News & messages',
  help: 'How to play',
  economy: 'Economy',
  trade: 'Trade offer',
  menu: 'Menu',
  settings: 'Settings',
  gameover: 'Match over',
  war: 'Declare war?',
};

interface Targeting {
  kind: string;
  armies: number[];
  extra?: Record<string, unknown>;
}

interface Pending {
  t: Targeting;
  army: Army | null;
  cell: number;
  wx: number;
  wy: number;
}

export class GameApp implements UICtx {
  private root: HTMLElement;
  private canvas: HTMLCanvasElement;
  private renderer: MapRenderer;
  private topbar: HTMLElement;
  private rail: HTMLElement;
  private side: HTMLElement;
  private strip: HTMLElement;
  private corner: HTMLElement;
  private toasts: HTMLElement;
  private banner: HTMLElement;
  private modalRoot: HTMLElement;
  private minimap: HTMLCanvasElement;
  private legend: HTMLElement;
  private minimapBase: HTMLCanvasElement | null = null;
  private minimapAt = 0;

  private selectedArmies = new Set<number>();
  private selectedCell = -1;
  private hoverCell = -1;
  private mouseWorld: [number, number] | null = null;
  private box: [number, number, number, number] | null = null;
  private preview: { points: [number, number][]; eta: string; attack: boolean; label?: string } | null = null;
  private previewKey = '';
  private targeting: Targeting | null = null;
  private pending: Pending | null = null;
  private modal: { name: string; arg?: unknown; el: HTMLElement; body: HTMLElement } | null = null;
  private lastEventId = 0;
  private unread = 0;
  private lastPanelRender = 0;
  private lastTopbar = 0;
  private raf = 0;
  private keys = new Set<string>();
  private gameOverShown = false;
  private disposed = false;
  private layer: MapLayer = 'political';
  private lastKnown = new Map<number, LastKnown>();
  private sheetOpen = true;
  private objectives: ObjectivesPanel | null = null;
  private stripSig = '';

  constructor(
    public session: GameSession,
    private onExit: () => void,
  ) {
    this.root = h('div', { id: 'app' });
    this.canvas = h('canvas', { id: 'map', 'aria-label': 'Strategic map' });
    this.topbar = h('header', { id: 'topbar' });
    this.rail = h('nav', { id: 'rail', 'aria-label': 'Command menu' });
    this.side = h('aside', { id: 'side', 'aria-label': 'Selection details' });
    this.strip = h('div', { id: 'strip', role: 'toolbar' });
    this.toasts = h('div', { id: 'toasts', 'aria-live': 'polite' });
    this.banner = h('div', { id: 'banner', role: 'status' });
    this.modalRoot = h('div');
    this.minimap = h('canvas', { width: 400, height: 250, 'aria-label': 'Minimap' });
    this.legend = h('div', { class: 'legend' });
    this.corner = h('div', { id: 'corner' });
    this.buildCorner();
    this.buildRail();
    if (session.me >= 0 && session.state.nations[session.me]) {
      const tut = !!session.state.settings.tutorial;
      this.objectives = new ObjectivesPanel(tut ? TUTORIAL : earlyGoals(session.state), tut ? 'tutorial' : 'goals', `${session.state.matchId}:${session.me}`);
    }
    this.root.append(this.canvas, this.topbar, this.rail, this.side, this.strip, this.corner, this.toasts, this.banner, this.modalRoot);
    if (this.objectives) this.root.append(this.objectives.el);
    document.body.append(this.root);

    this.renderer = new MapRenderer(this.canvas, session.state.map);
    this.renderer.resize();
    this.renderer.cam.fit(session.state.map.width, session.state.map.height);
    const nat = session.state.nations[session.me];
    if (nat) {
      const cap = session.state.map.cells[nat.capital];
      // Start zoom follows local province size (dense regions such as Europe on Earth maps zoom in further).
      const nd = cap.neighbors.map((n) => Math.hypot(session.state.map.cells[n].x - cap.x, session.state.map.cells[n].y - cap.y));
      const local = nd.length ? nd.reduce((t, d) => t + d, 0) / nd.length : 60;
      this.renderer.cam.zoom = Math.max(this.renderer.cam.zoom, Math.min(2.2, Math.max(0.9, (0.9 * 60) / local)));
      this.renderer.cam.centerOn(cap.x, cap.y);
      this.selectedCell = session.state.settings.tutorial ? -1 : nat.capital;
      this.sheetOpen = !matchMedia('(max-width: 760px)').matches;
    }
    const evs = session.state.events;
    this.lastEventId = evs.length ? evs[evs.length - 1].id : 0;

    session.onUpdate = () => this.onUpdate();
    session.onStatus = (st) => (this.banner.textContent = st);
    this.bindInput();
    window.addEventListener('blur', this.onBlur);
    window.addEventListener('pointerup', this.onPointerUp);
    for (const el of [this.side, this.modalRoot, this.strip]) {
      el.addEventListener('pointerdown', () => {
        this.pointerIn = el === this.modalRoot ? (this.modal?.body ?? null) : el;
        this.pointerAt = performance.now();
        unlockAudio();
      });
    }
    this.loop();
    this.renderTopbar();
    this.renderSide();
    this.renderStrip(true);
    if (session.local && session.state.tick === 0 && !session.state.settings.tutorial) this.openWindow('help');
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    window.removeEventListener('blur', this.onBlur);
    window.removeEventListener('pointerup', this.onPointerUp);
    cancelAnimationFrame(this.raf);
    window.removeEventListener('resize', this.onResize);
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    this.objectives?.dispose();
    this.session.dispose();
    this.root.remove();
  }

  // -------------------------------------------------------------------------
  // UICtx

  async send(cmd: Command, okMsg?: string): Promise<boolean> {
    const r = await this.session.send(cmd);
    if (!r.ok) {
      if (r.code === 'no_access' && typeof r.data?.nation === 'number') {
        this.confirmWar(r.data.nation as number, () => void this.send(cmd, okMsg));
      } else this.toast(r.error ?? 'Order rejected', 'bad');
    } else if (okMsg) this.toast(okMsg, 'good');
    if (r.ok) play('ui', 0.6);
    if (r.ok) this.ordersSent.add(cmd.type);
    this.refresh();
    return r.ok;
  }

  /** Order types the player issued successfully this session (tutorial). */
  private ordersSent = new Set<string>();

  private async sendRaw(cmd: Command): Promise<CommandResult> {
    const r = await this.session.send(cmd);
    if (r.ok) this.ordersSent.add(cmd.type);
    return r;
  }

  confirmWar(nation: number, then: () => void): void {
    const s = this.session.state;
    const n = s.nations[nation];
    this.openWindow('war', {
      nation,
      body: h(
        'div',
        null,
        h('p', null, 'This order requires war with ', flag(s, nation), ` ${n.name}. ${n.player ? `It is controlled by ${n.player}.` : ''}`),
        h('p', { class: 'small muted' }, 'Declaring war cancels passage and intelligence agreements with them. Peace treaties impose a 12-hour truce before war can be declared again.'),
        h(
          'div',
          { class: 'row' },
          h(
            'button',
            {
              class: 'danger',
              onclick: async () => {
                const r = await this.sendRaw({ type: 'declareWar', target: nation });
                this.closeWindow();
                if (!r.ok) return this.toast(r.error ?? 'Cannot declare war', 'bad');
                this.toast(`War declared on ${n.name}`, 'warn');
                then();
              },
            },
            `Declare war on ${n.name}`,
          ),
          h('button', { onclick: () => this.closeWindow() }, 'Cancel'),
        ),
      ),
    });
  }

  selectArmies(ids: number[]): void {
    this.selectedArmies = new Set(ids);
    this.cancelTargeting();
    this.sheetOpen = true;
    this.refresh();
  }

  selectCell(id: number): void {
    this.selectedCell = id;
    this.selectedArmies.clear();
    this.sheetOpen = true;
    this.refresh();
  }

  startTargeting(kind: string, armies: number[], hint: string, extra?: Record<string, unknown>): void {
    this.targeting = { kind, armies, extra };
    this.pending = null;
    this.preview = null;
    this.hintText = hint;
    if (kind === 'spy') this.closeWindow();
    if (matchMedia('(max-width: 760px)').matches) this.sheetOpen = false;
    this.renderStrip(true);
    this.renderSide();
  }

  private hintText = '';

  private cancelTargeting(): void {
    this.targeting = null;
    this.pending = null;
    this.preview = null;
    this.previewKey = '';
    this.hintText = '';
    this.renderStrip(true);
  }

  centerOn(x: number, y: number): void {
    this.renderer.cam.centerOn(x, y);
    if (this.renderer.cam.zoom < 1) this.renderer.cam.zoom = 1.2;
  }

  setLayer(layer: MapLayer): void {
    this.layer = layer;
    this.renderer.invalidateColors();
    this.minimapBase = null;
    this.renderLegend();
  }

  toast(text: string, kind: 'bad' | 'good' | 'warn' | '' = '', cell?: number): void {
    const t = h('div', { class: 'toast ' + kind, role: kind === 'bad' ? 'alert' : 'status' }, text);
    t.addEventListener('click', () => {
      if (cell !== undefined) {
        const c = this.session.state.map.cells[cell];
        this.centerOn(c.x, c.y);
        this.selectCell(cell);
      }
      t.remove();
    });
    this.toasts.prepend(t);
    while (this.toasts.childElementCount > 4) this.toasts.lastElementChild?.remove();
    setTimeout(() => t.remove(), kind === 'bad' ? 6000 : 4000);
  }

  refresh(): void {
    this.pointerIn = null;
    this.forceSide = true;
    this.lastPanelRender = 0;
    this.lastTopbar = 0;
    this.stripSig = '';
    if (this.modal) this.renderModal();
  }

  private forceSide = false;

  openWindow(name: string, arg?: unknown): void {
    this.closeWindow();
    unlockAudio();
    const body = h('div', { class: 'body' });
    const el = h(
      'div',
      { class: 'modal-back', onclick: (e: Event) => e.target === el && this.closeWindow() },
      h('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': TITLES[name] ?? name }, h('header', null, h('h2', null, TITLES[name] ?? name), h('button', { class: 'close', onclick: () => this.closeWindow(), 'aria-label': 'Close' }, '✕')), body),
    );
    this.modalRoot.append(el);
    this.modal = { name, arg, el, body };
    if (name === 'news') this.unread = 0;
    this.renderModal();
    for (const b of this.rail.querySelectorAll('button')) b.classList.toggle('active', (b as HTMLElement).dataset.win === name);
  }

  closeWindow(): void {
    this.modal?.el.remove();
    this.modal = null;
    for (const b of this.rail.querySelectorAll('button')) b.classList.remove('active');
  }

  private renderModal(): void {
    if (!this.modal) return;
    const { name, arg, body } = this.modal;
    if (this.busy(body)) return;
    const scroll = body.scrollTop;
    // Keep expanded/collapsed rows as the player left them across refreshes.
    const expanded = new Map<string, boolean>();
    for (const d of body.querySelectorAll<HTMLDetailsElement>('details[data-key]')) expanded.set(d.dataset.key!, d.open);
    clear(body);
    const me = this.session.state.nations[this.session.me];
    if (!me && !['help', 'ranking', 'news', 'menu', 'gameover', 'settings'].includes(name)) {
      body.append(h('p', { class: 'muted' }, 'Spectators cannot give orders.'));
      return;
    }
    const lk = [...this.lastKnown.values()];
    const views: Record<string, () => HTMLElement> = {
      construction: () => constructionWindow(this),
      production: () => productionWindow(this),
      research: () => researchWindow(this, arg as { cat?: never }),
      diplomacy: () => diplomacyWindow(this, arg as number | undefined),
      coalition: () => coalitionWindow(this),
      intel: () => intelWindow(this, arg as number | undefined, lk),
      market: () => marketWindow(this),
      news: () => newsWindow(this, (arg as object) ?? {}),
      ranking: () => rankingWindow(this),
      help: () => helpWindow(),
      economy: () => economyWindow(this),
      trade: () => tradeWindow(this, arg as number),
      settings: () => settingsWindow(this),
      menu: () => this.menuWindow(),
      gameover: () => this.gameOverWindow(),
      war: () => (arg as { body: HTMLElement }).body,
    };
    const v = views[name];
    if (v) body.append(v());
    for (const d of body.querySelectorAll<HTMLDetailsElement>('details[data-key]')) {
      const o = expanded.get(d.dataset.key!);
      if (o !== undefined) d.open = o;
    }
    body.scrollTop = scroll;
  }

  private menuWindow(): HTMLElement {
    const s = this.session;
    return h(
      'div',
      { class: 'menu-buttons' },
      h('button', { class: 'primary', onclick: () => this.closeWindow() }, 'Resume'),
      s.local ? h('button', { onclick: () => (s.save(), this.toast('Game saved', 'good')) }, 'Save game') : null,
      h('button', { onclick: () => this.openWindow('economy') }, 'Economy'),
      h('button', { onclick: () => this.openWindow('settings') }, 'Settings'),
      h('button', { onclick: () => this.openWindow('help') }, 'How to play'),
      h(
        'button',
        {
          class: 'danger',
          onclick: () => {
            if (s.local) s.save();
            this.dispose();
            this.onExit();
          },
        },
        s.local ? 'Save & quit to menu' : 'Leave match (you can rejoin later)',
      ),
    );
  }

  private gameOverWindow(): HTMLElement {
    const s = this.session.state;
    const w = s.winner;
    const won = !!w && w.nations.includes(this.session.me);
    const title = !w ? 'Match over' : w.draw ? 'Draw' : won ? 'Victory!' : this.session.me >= 0 ? 'Defeat' : 'Match over';
    return h(
      'div',
      null,
      h('h2', { class: won ? 'good' : w?.draw ? '' : 'bad' }, title),
      w ? h('p', null, w.draw ? `The war ended in a draw: ${w.reason}.` : `${w.nations.map((n) => s.nations[n].name).join(', ')} won — ${w.reason}.`) : null,
      rankingWindow(this),
      h(
        'div',
        { class: 'row', style: 'margin-top:12px' },
        h('button', { onclick: () => this.closeWindow() }, 'Keep viewing the map'),
        h('button', { class: 'primary', onclick: () => (this.dispose(), this.onExit()) }, 'Main menu'),
      ),
    );
  }

  // -------------------------------------------------------------------------
  // Update / render

  private onUpdate(): void {
    const s = this.session.state;
    for (const e of s.events) {
      if (e.id <= this.lastEventId) continue;
      this.lastEventId = e.id;
      const mine = e.to.includes(this.session.me);
      if (!mine && !IMPORTANT_PUBLIC.includes(e.kind) && !(e.kind === 'capture' && e.to.length === 0)) continue;
      this.unread++;
      const kind = ['war', 'attacked', 'revolt', 'eliminated', 'destroyed'].includes(e.kind) ? 'bad' : ['built', 'research', 'construction'].includes(e.kind) ? 'good' : '';
      if (e.kind === 'built' && s.events.filter((x) => x.kind === 'built' && x.id > e.id - 5).length > 3) continue;
      if (e.kind === 'aa' || e.kind === 'battle') continue;
      this.toast(e.text, kind, e.cell);
    }
    if (this.selectedArmies.size) {
      const alive = new Set(s.armies.map((a) => a.id));
      for (const id of [...this.selectedArmies]) if (!alive.has(id)) this.selectedArmies.delete(id);
    }
    this.updateLastKnown();
    if (s.over && !this.gameOverShown) {
      this.gameOverShown = true;
      this.openWindow('gameover');
      if (this.session.local) this.session.save();
    }
  }

  /** Remember where hostile forces were last seen (not guaranteed current). */
  private updateLastKnown(): void {
    const s = this.session.state;
    const me = this.session.me;
    if (me < 0) return;
    const seen = new Set<number>();
    for (const a of s.armies) {
      if (a.owner === me || !this.session.isArmyVisible(a) || a.carriedBy !== undefined) continue;
      if (a.owner >= 0 && !isAtWar(s, me, a.owner)) continue;
      seen.add(a.id);
      this.lastKnown.set(a.id, { id: a.id, owner: a.owner, x: a.x, y: a.y, units: a.units.length, domain: a.domain, tick: s.tick, cell: a.cell });
    }
    for (const [id, l] of this.lastKnown) {
      if (seen.has(id)) continue;
      // Drop the marker when we can see the spot again, or when it is very old.
      const cellVisible = this.session.visible[l.cell];
      if (cellVisible && s.tick - l.tick > 2 || s.tick - l.tick > GAME_DAY) this.lastKnown.delete(id);
    }
  }

  private ghostMarkers(): LastKnown[] {
    const s = this.session.state;
    const vis = new Set(s.armies.filter((a) => this.session.isArmyVisible(a)).map((a) => a.id));
    return [...this.lastKnown.values()].filter((l) => !vis.has(l.id));
  }

  private loop = (): void => {
    if (this.disposed) return;
    this.raf = requestAnimationFrame(this.loop);
    const cam = this.renderer.cam;
    const step = 12;
    if (this.keys.has('ArrowLeft') || this.keys.has('a')) cam.pan(step, 0);
    if (this.keys.has('ArrowRight') || this.keys.has('d')) cam.pan(-step, 0);
    if (this.keys.has('ArrowUp') || this.keys.has('w')) cam.pan(0, step);
    if (this.keys.has('ArrowDown') || this.keys.has('s')) cam.pan(0, -step);
    this.renderer.draw(this.session, {
      selectedArmies: this.selectedArmies,
      selectedCell: this.selectedArmies.size ? -1 : this.selectedCell,
      hoverCell: this.hoverCell,
      targeting: this.targeting,
      mouseWorld: this.mouseWorld,
      box: this.box,
      preview: this.preview,
      layer: this.layer,
      lastKnown: this.ghostMarkers(),
    });
    if (settings.minimap) this.drawMinimap();
    const now = performance.now();
    if (now - this.lastTopbar > 500) {
      this.lastTopbar = now;
      this.renderTopbar();
      this.renderStrip(false);
      this.updateObjectives();
    }
    if (now - this.lastPanelRender > 800) {
      this.lastPanelRender = now;
      this.renderSide();
      if (this.modal && !['help', 'trade', 'menu', 'war', 'settings', 'gameover'].includes(this.modal.name)) this.renderModal();
    }
  };

  private updateObjectives(): void {
    if (!this.objectives) return;
    const newly = this.objectives.update({
      s: this.session.state,
      me: this.session.me,
      selectedCell: this.selectedArmies.size ? -1 : this.selectedCell,
      selectedArmies: [...this.selectedArmies],
      openWindow: this.modal?.name ?? null,
      ordersSent: this.ordersSent,
    });
    for (const t of newly) this.toast(`Objective complete: ${t}`, 'good');
  }

  private renderTopbar(): void {
    const s = this.session.state;
    const me = s.nations[this.session.me];
    clear(this.topbar);
    if (me) {
      const inc = nationIncome(s, me.id);
      const up = nationUpkeep(s, me.id);
      const res = h('button', { class: 'res', onclick: () => this.openWindow('economy'), 'aria-label': 'Economy' });
      for (const k of RES_KEYS) {
        const net = inc[k] - up[k];
        const short = me.shortage.includes(k);
        res.append(
          h(
            'div',
            { class: 'res-item', title: `${RES_NAMES[k]}\nIncome ${fmt(inc[k])}/day\nUpkeep ${fmt(up[k])}/day` },
            h('span', { class: 'label' }, `${RES_ICON[k]} `, h('span', { class: 'lname' }, RES_SHORT[k])),
            h('span', { class: 'val' + (short ? ' bad' : '') }, fmt(me.res[k])),
            h('span', { class: 'rate ' + (net < 0 ? 'bad' : 'muted') }, fmtSigned(net)),
          ),
        );
      }
      this.topbar.append(h('div', { class: 'nation-chip', title: me.alive ? me.name : 'Eliminated' }, flag(s, me.id), h('span', { class: 'nname' }, me.name), !me.alive ? h('span', { class: 'bad small' }, ' (eliminated)') : null), res);
    } else this.topbar.append(h('div', { class: 'nation-chip' }, 'Spectating'));
    const v = s.settings.victory;
    const myStars = me ? nationStars(s, me.id) : 0;
    const remaining = v.timeLimitDays ? Math.max(0, v.timeLimitDays * GAME_DAY - s.tick) : 0;
    const realLeft = remaining / Math.max(this.session.tps, 0.01);
    this.topbar.append(
      h(
        'button',
        { class: 'stars-chip', onclick: () => this.openWindow('ranking'), title: victoryText(this) },
        h('b', null, `★ ${myStars}`),
        h('span', { class: 'tiny muted' }, v.starThreshold ? `/${v.starThreshold}` : `/${totalStars(s)}`),
      ),
    );
    const clock = h('div', { class: 'clock' }, h('div', null, h('b', null, gameClock(s.tick))), h('div', { class: 'tiny muted' }, remaining ? `${Math.floor(realLeft / 3600)}h ${Math.floor((realLeft % 3600) / 60).toString().padStart(2, '0')}m left` : 'no time limit'));
    this.topbar.append(clock);
    if (this.session.local) {
      const sp = h('div', { class: 'speed' });
      sp.append(h('button', { class: 'small' + (this.session.paused ? ' active' : ''), onclick: () => (this.session.setPaused(!this.session.paused), this.refresh()), title: 'Pause (Space)', 'aria-label': this.session.paused ? 'Resume' : 'Pause' }, this.session.paused ? '▶' : '⏸'));
      for (const v2 of SPEEDS) sp.append(h('button', { class: 'small' + (!this.session.paused && this.session.speed === v2 ? ' active' : ''), onclick: () => (this.session.setSpeed(v2), this.refresh()) }, `${v2}×`));
      this.topbar.append(sp);
    }
    const alerts = me ? s.proposals.filter((p) => p.to === me.id).length + s.coalitions.filter((c) => c.invites.includes(me.id)).length : 0;
    this.topbar.append(
      h('button', { class: 'icon-btn', onclick: () => this.openWindow(alerts ? 'diplomacy' : 'news'), 'aria-label': 'Alerts', title: 'Alerts' }, '🔔', alerts + this.unread ? h('span', { class: 'badge' }, String(Math.min(99, alerts + this.unread))) : null),
      h('button', { class: 'icon-btn', onclick: () => this.openWindow('menu'), 'aria-label': 'Menu' }, '☰'),
    );
    void GAME_HOUR;
  }

  private buildRail(): void {
    for (const [win, icon, label] of RAIL) {
      const b = h('button', { 'data-win': win, title: TITLES[win], onclick: () => (this.modal?.name === win ? this.closeWindow() : this.openWindow(win)) }, h('span', { class: 'ico', 'aria-hidden': 'true' }, icon), h('span', { class: 'lbl' }, label));
      (b as HTMLElement).dataset.win = win;
      this.rail.append(b);
    }
  }

  private buildCorner(): void {
    const zin = h('button', { class: 'icon-btn', 'aria-label': 'Zoom in', onclick: () => this.zoomBy(1.4) }, '+');
    const zout = h('button', { class: 'icon-btn', 'aria-label': 'Zoom out', onclick: () => this.zoomBy(1 / 1.4) }, '−');
    const home = h('button', { class: 'icon-btn', 'aria-label': 'Go to capital', title: 'Capital', onclick: () => this.goHome() }, '⌂');
    const sel = h('select', { 'aria-label': 'Map layer', class: 'layer-sel' }, ...LAYERS.map(([id, name]) => h('option', { value: id }, name))) as HTMLSelectElement;
    sel.addEventListener('change', () => this.setLayer(sel.value as MapLayer));
    const mmToggle = h('button', { class: 'icon-btn', 'aria-label': 'Toggle minimap', title: 'Minimap', onclick: () => ((settings.minimap = !settings.minimap), saveSettings(), this.applyCornerVisibility()) }, '▣');
    const lgToggle = h('button', { class: 'icon-btn', 'aria-label': 'Toggle legend', title: 'Legend', onclick: () => ((settings.legend = !settings.legend), saveSettings(), this.applyCornerVisibility()) }, 'ℹ');
    const mm = h('div', { class: 'minimap' }, this.minimap);
    mm.addEventListener('pointerdown', (e) => this.minimapClick(e));
    this.corner.append(h('div', { class: 'corner-buttons' }, zin, zout, home, mmToggle, lgToggle, sel), mm, this.legend);
    this.renderLegend();
    this.applyCornerVisibility();
  }

  private applyCornerVisibility(): void {
    this.corner.classList.toggle('no-minimap', !settings.minimap);
    this.corner.classList.toggle('no-legend', !settings.legend);
  }

  private renderLegend(): void {
    const row = (sw: string, label: string) => h('div', { class: 'legend-row' }, h('span', { class: 'lg-sw', style: sw }), label);
    const parts: HTMLElement[] = [h('b', null, LAYERS.find((l) => l[0] === this.layer)![1])];
    switch (this.layer) {
      case 'diplomacy':
        parts.push(row('background:#4f9a52', 'You'), row('background:#4a86c8', 'Coalition'), row('background:#b8433a', 'War'), row('background:#c8a83a', 'Non-aggression'), row('background:#7fae9c', 'Passage granted'), row('background:#8d8b80', 'Peace'));
        break;
      case 'continents':
        this.session.state.map.continents.forEach((n, i) => parts.push(row(`background:${CONTINENT_COLORS[i % CONTINENT_COLORS.length]}`, n)));
        break;
      case 'resources':
        parts.push(row('background:#b9c56b', 'Food'), row('background:#8d94a1', 'Steel'), row('background:#4a4440', 'Oil'), row('background:#c4904e', 'Industrial goods'));
        break;
      case 'terrain':
        parts.push(row('background:#a7b27c', 'Plains ×1.0'), row('background:#627f52', 'Forest ×0.7'), row('background:#8e877d', 'Mountain ×0.45'), row('background:#b4a797', 'Urban ×0.65'), row('background:#d3c08e', 'Desert ×0.8'), row('background:#7d8f74', 'Marsh ×0.5'));
        break;
      case 'intelligence':
        parts.push(row('background:transparent;border:1px solid #888', 'Visible'), row('background:rgba(10,14,24,0.5)', 'Explored (stale)'), row('background:rgba(4,6,10,0.9)', 'Unknown'), row('border:1px dashed #ccc', 'Last known position'));
        break;
      case 'air':
        parts.push(row('border:1px solid rgba(120,200,255,0.9)', 'Friendly AA radius'), row('border:1px solid rgba(255,90,70,0.9)', 'Hostile AA radius'), row('border:1px dashed rgba(160,220,255,0.9)', 'Patrol zone'));
        break;
      default:
        parts.push(row('background:#ffd54a;border-radius:50%', 'Capital (10★)'), row('background:#f4f1e8', 'Major city (10★)'), row('border:2px dashed #333', 'Fortified province'), row('border:1px dashed #ccc', 'Last known enemy'), h('div', { class: 'tiny muted' }, 'Markers: nation code + unit count. Red outline = enemy.'));
    }
    this.legend.replaceChildren(...parts);
  }

  private zoomBy(f: number): void {
    const cam = this.renderer.cam;
    cam.zoomAt(cam.width / 2, cam.height / 2, f);
  }

  private goHome(): void {
    const nat = this.session.state.nations[this.session.me];
    if (!nat) return;
    const c = this.session.state.map.cells[nat.capital];
    this.centerOn(c.x, c.y);
  }

  /** Bottom strip: selection summary, orders, route confirmation, progress and cancel. */
  private renderStrip(force: boolean): void {
    const s = this.session.state;
    const me = this.session.me;
    const own = [...this.selectedArmies].map((id) => s.armies.find((a) => a.id === id)).filter((a): a is Army => !!a && a.owner === me && me >= 0);
    const sig = `${this.targeting?.kind}|${this.pending ? this.pending.cell + ':' + this.preview?.eta : ''}|${own.map((a) => a.id + ':' + a.order.kind + ':' + a.path.length + ':' + a.air + ':' + a.units.length + ':' + a.stance + ':' + a.delay).join(',')}|${this.selectedCell}|${Math.floor(s.tick / 30)}`;
    if (!force && sig === this.stripSig) return;
    if (!force && this.busy(this.strip)) return;
    this.stripSig = sig;
    clear(this.strip);
    if (this.targeting) {
      const t = this.targeting;
      if (this.pending) {
        const lbl = this.preview ? `${this.preview.attack ? 'Attack' : 'Route'} · ETA ${this.preview.eta}` : `Target: ${this.pending.cell >= 0 ? s.map.cells[this.pending.cell].name : 'selected'}`;
        this.strip.append(
          h('div', { class: 'strip-info' }, h('b', null, lbl)),
          h('div', { class: 'strip-actions' }, h('button', { class: 'primary', onclick: () => this.confirmPending() }, 'Confirm'), h('button', { onclick: () => this.cancelTargeting() }, 'Cancel')),
        );
      } else {
        this.strip.append(h('div', { class: 'strip-info' }, h('span', { class: 'hint' }, this.hintText || 'Choose a target')), h('div', { class: 'strip-actions' }, h('button', { onclick: () => this.cancelTargeting() }, 'Cancel')));
      }
      void t;
      return;
    }
    if (own.length) {
      const units = own.reduce((t, a) => t + a.units.length, 0);
      const info = own.length === 1 ? `${armyTitle(own[0])} · ${units} units · ${armyStatus(s, own[0], this.session.tps)}` : `${own.length} formations · ${units} units`;
      this.strip.append(h('div', { class: 'strip-info' }, h('span', null, info)), h('div', { class: 'strip-actions scroll-x' }, orderButtons(this, own)));
      return;
    }
    // Idle: progress of jobs with cancel controls.
    const nat = s.nations[me];
    if (!nat) {
      this.strip.append(h('div', { class: 'strip-info muted' }, 'Spectating'));
      return;
    }
    const chips = h('div', { class: 'strip-actions scroll-x' });
    for (const j of nat.research) {
      const f = 1 - j.remaining / j.total;
      chips.append(h('button', { class: 'job-chip', onclick: () => this.openWindow('research'), title: 'Research' }, `🔬 ${RESEARCH_BY_ID[j.node]?.name ?? j.node} ${Math.round(f * 100)}%`));
    }
    let builds = 0;
    let queues = 0;
    for (const p of s.provinces) {
      if (!p || p.owner !== me) continue;
      if (p.construction) builds++;
      queues += p.queue.length;
    }
    chips.append(h('button', { class: 'job-chip', onclick: () => this.openWindow('construction') }, `🏗 ${builds} building`), h('button', { class: 'job-chip', onclick: () => this.openWindow('production') }, `🏭 ${queues} queued`));
    const idleArmies = s.armies.filter((a) => a.owner === me && a.domain === 'land' && !a.path.length && a.order.kind === 'idle' && !a.inCombat).length;
    this.strip.append(h('div', { class: 'strip-info muted small' }, `${idleArmies} idle land formations`), chips);
  }

  /** Avoid rebuilding a panel while the user is mid-click or has ticked boxes in it. */
  private busy(el: HTMLElement): boolean {
    if (hasFocusWithin(el)) return true;
    if (this.pointerIn === el && performance.now() - this.pointerAt < 1500) return true;
    return !!el.querySelector('input[type=checkbox]:checked');
  }

  private pointerIn: HTMLElement | null = null;
  private pointerAt = 0;
  private onPointerUp = () => {
    setTimeout(() => (this.pointerIn = null), 0);
  };
  private onBlur = () => this.keys.clear();

  private renderSide(): void {
    if (this.forceSide) {
      this.forceSide = false;
      if (hasFocusWithin(this.side)) return;
    } else if (this.busy(this.side)) return;
    const scroll = this.side.scrollTop;
    clear(this.side);
    const has = this.selectedArmies.size || this.selectedCell >= 0;
    this.root.classList.toggle('has-selection', !!has);
    this.root.classList.toggle('sheet-collapsed', !this.sheetOpen);
    if (!has) return;
    const handle = h(
      'div',
      { class: 'sheet-handle' },
      h('button', { class: 'grab', 'aria-label': this.sheetOpen ? 'Collapse panel' : 'Expand panel', onclick: () => ((this.sheetOpen = !this.sheetOpen), this.refresh()) }, this.sheetOpen ? '▾' : '▴'),
      h('button', { class: 'small', onclick: () => (this.selectedArmies.clear(), (this.selectedCell = -1), this.cancelTargeting(), this.refresh()), 'aria-label': 'Close panel' }, '✕'),
    );
    this.side.append(handle);
    const body = h('div', { class: 'side-body' });
    if (this.selectedArmies.size) body.append(armyPanel(this, [...this.selectedArmies]));
    else if (this.selectedCell >= 0) body.append(provincePanel(this, this.selectedCell));
    this.side.append(body);
    this.side.scrollTop = scroll;
  }

  private drawMinimap(): void {
    const s = this.session.state;
    const W = this.minimap.width;
    const H = this.minimap.height;
    const sx = W / s.map.width;
    const sy = H / s.map.height;
    const now = performance.now();
    if (!this.minimapBase || now - this.minimapAt > 2000) {
      this.minimapAt = now;
      const c = this.minimapBase ?? document.createElement('canvas');
      c.width = W;
      c.height = H;
      const ctx = c.getContext('2d')!;
      ctx.fillStyle = '#24496a';
      ctx.fillRect(0, 0, W, H);
      for (const cell of s.map.cells) {
        if (!cell.land) continue;
        const p = s.provinces[cell.id]!;
        ctx.fillStyle = p.owner >= 0 ? s.nations[p.owner].color : '#888';
        ctx.beginPath();
        for (let i = 0; i < cell.poly.length; i += 2) {
          const x = cell.poly[i] * sx;
          const y = cell.poly[i + 1] * sy;
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.closePath();
        ctx.fill();
        if (!this.session.visible[cell.id]) {
          ctx.fillStyle = this.session.explored[cell.id] ? 'rgba(0,0,0,0.25)' : 'rgba(0,0,0,0.55)';
          ctx.fill();
        }
      }
      this.minimapBase = c;
    }
    const ctx = this.minimap.getContext('2d')!;
    ctx.drawImage(this.minimapBase, 0, 0);
    const cam = this.renderer.cam;
    const [x0, y0] = cam.toWorld(0, 0);
    const [x1, y1] = cam.toWorld(cam.width, cam.height);
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 2;
    ctx.strokeRect(x0 * sx, y0 * sy, (x1 - x0) * sx, (y1 - y0) * sy);
  }

  private minimapClick(e: PointerEvent): void {
    const r = this.minimap.getBoundingClientRect();
    const s = this.session.state;
    this.renderer.cam.centerOn(((e.clientX - r.left) / r.width) * s.map.width, ((e.clientY - r.top) / r.height) * s.map.height);
  }

  // -------------------------------------------------------------------------
  // Input

  private onResize = () => this.renderer.resize();

  private onKeyDown = (e: KeyboardEvent) => {
    const tag = (e.target as HTMLElement)?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'w', 'a', 's', 'd'].includes(k)) {
      this.keys.add(k);
      e.preventDefault();
      return;
    }
    if (k === 'Escape') {
      if (this.targeting) this.cancelTargeting();
      else if (this.modal) this.closeWindow();
      else {
        this.selectedArmies.clear();
        this.selectedCell = -1;
      }
      this.refresh();
    } else if (k === ' ' && this.session.local) {
      this.session.setPaused(!this.session.paused);
      this.refresh();
      e.preventDefault();
    } else if (this.session.local && /^[1-5]$/.test(k)) {
      this.session.setSpeed(SPEEDS[Number(k) - 1]);
      this.refresh();
    } else if (k === '+' || k === '=') this.zoomBy(1.25);
    else if (k === '-') this.zoomBy(0.8);
  };

  private onKeyUp = (e: KeyboardEvent) => {
    const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    this.keys.delete(k);
  };

  private bindInput(): void {
    window.addEventListener('resize', this.onResize);
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    const c = this.canvas;
    c.addEventListener('contextmenu', (e) => e.preventDefault());
    c.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        const r = c.getBoundingClientRect();
        this.renderer.cam.zoomAt(e.clientX - r.left, e.clientY - r.top, Math.exp(-e.deltaY * 0.0015));
      },
      { passive: false },
    );
    const pointers = new Map<number, { x: number; y: number }>();
    let down: { x: number; y: number; button: number; moved: boolean; shift: boolean; touch: boolean } | null = null;
    let pinchDist = 0;
    c.addEventListener('pointerdown', (e) => {
      unlockAudio();
      c.setPointerCapture(e.pointerId);
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pointers.size === 2) {
        const [a, b] = [...pointers.values()];
        pinchDist = Math.hypot(a.x - b.x, a.y - b.y);
        down = null;
        return;
      }
      down = { x: e.clientX, y: e.clientY, button: e.button, moved: false, shift: e.shiftKey, touch: e.pointerType !== 'mouse' };
    });
    c.addEventListener('pointermove', (e) => {
      const r = c.getBoundingClientRect();
      const sx = e.clientX - r.left;
      const sy = e.clientY - r.top;
      if (e.pointerType === 'mouse') this.mouseWorld = this.renderer.cam.toWorld(sx, sy);
      const prev = pointers.get(e.pointerId);
      if (prev) pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pointers.size === 2 && prev) {
        const [a, b] = [...pointers.values()];
        const d = Math.hypot(a.x - b.x, a.y - b.y);
        if (pinchDist > 0) this.renderer.cam.zoomAt((a.x + b.x) / 2 - r.left, (a.y + b.y) / 2 - r.top, d / pinchDist);
        pinchDist = d;
        return;
      }
      if (down && prev) {
        const threshold = down.touch ? 10 : 6;
        if (Math.abs(e.clientX - down.x) + Math.abs(e.clientY - down.y) > threshold) down.moved = true;
        if (down.moved && down.shift && down.button === 0) this.box = [down.x - r.left, down.y - r.top, sx, sy];
        else if (down.moved && down.button !== 2) this.renderer.cam.pan(e.clientX - prev.x, e.clientY - prev.y);
      } else if (e.pointerType === 'mouse') {
        const [wx, wy] = this.renderer.cam.toWorld(sx, sy);
        this.hoverCell = this.renderer.cellAt(this.session.state, wx, wy);
        if (!this.pending) this.updateHoverPreview(sx, sy);
      }
    });
    const end = (e: PointerEvent) => {
      pointers.delete(e.pointerId);
      if (pointers.size < 2) pinchDist = 0;
      if (!down) return;
      const d = down;
      down = null;
      if (this.box) {
        this.boxSelect(this.box);
        this.box = null;
        return;
      }
      if (d.moved) return;
      const r = c.getBoundingClientRect();
      this.click(e.clientX - r.left, e.clientY - r.top, d.button === 2, d.shift, d.touch);
    };
    c.addEventListener('pointerup', end);
    c.addEventListener('pointercancel', (e) => {
      pointers.delete(e.pointerId);
      down = null;
    });
    c.addEventListener('pointerleave', () => (this.hoverCell = -1));
  }

  private boxSelect([x0, y0, x1, y1]: [number, number, number, number]): void {
    const [ax, bx] = [Math.min(x0, x1), Math.max(x0, x1)];
    const [ay, by] = [Math.min(y0, y1), Math.max(y0, y1)];
    const ids: number[] = [];
    for (const b of this.renderer.badges) {
      if (b.x + b.w < ax || b.x > bx || b.y + b.h < ay || b.y > by) continue;
      for (const a of b.cluster ?? [b.army]) if (a.owner === this.session.me && this.session.me >= 0) ids.push(a.id);
    }
    if (ids.length) this.selectArmies(ids);
  }

  /** Desktop hover: preview the route and ETA of the selected formations. */
  private updateHoverPreview(sx: number, sy: number): void {
    const s = this.session.state;
    const me = this.session.me;
    const lead = [...this.selectedArmies].map((id) => s.armies.find((a) => a.id === id)).find((a) => a && a.owner === me && me >= 0 && a.domain !== 'air' && a.carriedBy === undefined);
    const kind = this.targeting?.kind;
    if (!lead || this.hoverCell < 0 || (kind && !['move', 'waypoint', 'attack'].includes(kind))) {
      this.preview = null;
      this.previewKey = '';
      return;
    }
    const hit = this.renderer.armyAt(sx, sy);
    const enemy = hit && !hit.cluster && hit.army.owner !== me && hit.army.domain !== 'air' ? hit.army : null;
    const target = enemy ? enemy.cell : this.hoverCell;
    const waypoint = kind === 'waypoint' || this.keys.has('Shift');
    const key = `${lead.id}:${lead.cell}:${target}:${waypoint}`;
    if (key === this.previewKey) return;
    this.previewKey = key;
    this.preview = this.routePreview(lead, target, !!enemy, waypoint);
  }

  private routePreview(lead: Army, target: number, attack: boolean, waypoint: boolean): RenderPreview | null {
    const s = this.session.state;
    const from = waypoint && (lead.waypoints.length || lead.path.length) ? (lead.waypoints.length ? lead.waypoints[lead.waypoints.length - 1] : lead.path[lead.path.length - 1]) : lead.cell;
    const path = findPath(s, lead, target, 12000, from);
    if (!path || !path.length) return null;
    const start: [number, number] = waypoint && from !== lead.cell ? [s.map.cells[from].x, s.map.cells[from].y] : [lead.x, lead.y];
    // Sample the curved roads so the preview follows them.
    const pts: [number, number][] = [start];
    let prev = from;
    for (const c of path) {
      if (s.map.cells[prev].links.includes(c)) for (let k = 1; k <= 6; k++) pts.push(roadPoint(s.map, prev, c, k / 6));
      else pts.push([s.map.cells[c].x, s.map.cells[c].y]);
      prev = c;
    }
    const base = waypoint ? pathTime(s, lead, lead.path) : 0;
    return { points: pts, eta: durationText(base + pathTime(s, { ...lead, x: start[0], y: start[1], cell: from, delay: 0 }, path), this.session.tps), attack };
  }

  private click(sx: number, sy: number, right: boolean, shift: boolean, touch: boolean): void {
    const s = this.session.state;
    const [wx, wy] = this.renderer.cam.toWorld(sx, sy);
    const hit = this.renderer.armyAt(sx, sy, touch ? 5 : 2);
    if (hit?.cluster && hit.cluster.length > 1 && !this.targeting && !right) {
      // Clusters expand when tapped.
      this.renderer.cam.zoomAt(sx, sy, 2.2);
      return;
    }
    const army = hit ? hit.army : null;
    const cell = this.renderer.cellAt(s, wx, wy);
    if (this.targeting) {
      const t = this.targeting;
      if (touch) {
        // Touch: preview the route/target first, confirm in the bottom strip.
        this.pending = { t, army, cell, wx, wy };
        const lead = t.armies.map((id) => s.armies.find((a) => a.id === id)).find((a) => a && a.domain !== 'air');
        if (lead && ['move', 'waypoint', 'attack'].includes(t.kind)) {
          const enemy = army && army.owner !== this.session.me ? army : null;
          this.preview = this.routePreview(lead, enemy ? enemy.cell : cell, !!enemy, t.kind === 'waypoint');
          if (!this.preview && t.kind !== 'attack') this.toast('No route to that location', 'warn');
        } else this.preview = null;
        this.hoverCell = cell;
        this.renderStrip(true);
        return;
      }
      this.targeting = null;
      this.hintText = '';
      void this.executeTarget(t, army, cell, wx, wy);
      this.renderStrip(true);
      return;
    }
    if (right) {
      const own = [...this.selectedArmies].filter((id) => s.armies.find((a) => a.id === id)?.owner === this.session.me && this.session.me >= 0);
      if (own.length) void this.executeTarget({ kind: shift ? 'waypoint' : 'auto', armies: own }, army, cell, wx, wy);
      return;
    }
    if (army) {
      if (shift && army.owner === this.session.me) {
        if (this.selectedArmies.has(army.id)) this.selectedArmies.delete(army.id);
        else this.selectedArmies.add(army.id);
        this.sheetOpen = true;
        this.refresh();
      } else this.selectArmies(hit?.cluster ? hit.cluster.filter((a) => a.owner === army.owner).map((a) => a.id) : [army.id]);
      return;
    }
    if (cell >= 0) this.selectCell(cell);
  }

  private confirmPending(): void {
    const p = this.pending;
    if (!p) return;
    this.targeting = null;
    this.pending = null;
    this.hintText = '';
    void this.executeTarget(p.t, p.army, p.cell, p.wx, p.wy);
    this.renderStrip(true);
  }

  private async executeTarget(t: Targeting, army: Army | null, cell: number, wx: number, wy: number): Promise<void> {
    this.preview = null;
    this.previewKey = `ordered:${t.armies.join(',')}:${cell}`;
    const s = this.session.state;
    const me = this.session.me;
    const enemy = army && army.owner !== me && (army.owner < 0 || isAtWar(s, me, army.owner)) ? army : null;
    const foreign = army && army.owner !== me ? army : null;
    const armies = t.armies.map((id) => s.armies.find((a) => a.id === id)).filter((a): a is Army => !!a);
    const ground = armies.filter((a) => a.domain !== 'air');
    const air = armies.filter((a) => a.domain === 'air');
    const needWar = (o: number, retry: () => void) => this.confirmWar(o, retry);
    switch (t.kind) {
      case 'auto':
      case 'move':
      case 'attack': {
        if (ground.length) {
          if (foreign && foreign.domain !== 'air' && !isAirborne(foreign)) {
            if (!enemy && foreign.owner >= 0) needWar(foreign.owner, () => void this.send({ type: 'attackArmy', armies: ground.map((a) => a.id), target: foreign.id }));
            else await this.send({ type: 'attackArmy', armies: ground.map((a) => a.id), target: foreign.id });
          } else if (t.kind === 'attack') this.toast('Choose an enemy formation', 'warn');
          else if (cell >= 0) await this.send({ type: 'move', armies: ground.map((a) => a.id), cell });
        }
        for (const a of air) {
          if (foreign) await this.send({ type: 'airStrike', army: a.id, targetArmy: foreign.id });
          else if (t.kind === 'auto') await this.send({ type: 'patrol', army: a.id, x: wx, y: wy });
        }
        break;
      }
      case 'waypoint':
        if (cell >= 0 && ground.length) await this.send({ type: 'move', armies: ground.map((a) => a.id), cell, append: true }, 'Waypoint added');
        break;
      case 'bombard':
        if (foreign) await this.send({ type: 'bombard', armies: t.armies, target: foreign.id }, 'Bombarding');
        else if (cell >= 0) await this.send({ type: 'bombard', armies: t.armies, cell }, 'Bombarding province');
        break;
      case 'patrol':
        for (const a of armies) await this.send({ type: 'patrol', army: a.id, x: wx, y: wy });
        break;
      case 'strike':
        for (const a of armies) {
          if (foreign) await this.send({ type: 'airStrike', army: a.id, targetArmy: foreign.id });
          else if (cell >= 0) await this.send({ type: 'airStrike', army: a.id, targetCell: cell });
        }
        break;
      case 'rebase':
        for (const a of armies) {
          if (army && army.owner === me && army.domain === 'sea') await this.send({ type: 'rebase', army: a.id, carrier: army.id }, 'Rebasing to carrier');
          else if (cell >= 0) await this.send({ type: 'rebase', army: a.id, cell }, 'Rebasing');
        }
        break;
      case 'airdrop':
        for (const a of armies) if (cell >= 0) await this.send({ type: 'airdrop', army: a.id, cell }, 'Paratroopers away');
        break;
      case 'disembark':
        for (const a of armies) if (cell >= 0) await this.send({ type: 'disembark', army: a.id, cell }, 'Unloading');
        break;
      case 'spy':
        if (cell >= 0) await this.send({ type: 'spyAssign', spy: t.extra!.spy as number, cell, mission: t.extra!.mission as 'intel' }, 'Spy dispatched');
        this.openWindow('intel');
        break;
    }
  }
}

type RenderPreview = { points: [number, number][]; eta: string; attack: boolean; label?: string };
