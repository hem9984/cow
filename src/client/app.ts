import { GAME_DAY } from '../sim/constants';
import { RES_NAMES } from '../sim/data/terrain';
import { nationIncome, nationUpkeep } from '../sim/economy';
import type { Army, Command, GameEvent } from '../sim/types';
import { RES_KEYS } from '../sim/types';
import { isAtWar } from '../sim/util';
import { findPath, pathTime } from '../sim/path';
import { clear, fmt, fmtSigned, h, hasFocusWithin } from './dom';
import { MapRenderer } from './render/renderer';
import type { GameSession } from './session';
import { durationText, gameClock, RES_ICON, swatch, type UICtx } from './ui/common';
import { armyPanel, provincePanel } from './ui/panels';
import {
  diplomacyWindow,
  economyWindow,
  helpWindow,
  marketWindow,
  newsWindow,
  rankingWindow,
  researchWindow,
  spiesWindow,
  tradeWindow,
} from './ui/windows';

const SPEEDS = [1, 2, 4, 8, 16, 32];

const IMPORTANT_PUBLIC: GameEvent['kind'][] = ['war', 'peace', 'eliminated', 'nuke', 'victory', 'capital'];

export class GameApp implements UICtx {
  private root: HTMLElement;
  private canvas: HTMLCanvasElement;
  private renderer: MapRenderer;
  private topbar: HTMLElement;
  private side: HTMLElement;
  private toasts: HTMLElement;
  private banner: HTMLElement;
  private hint: HTMLElement;
  private modalRoot: HTMLElement;
  private minimap: HTMLCanvasElement;
  private minimapBase: HTMLCanvasElement | null = null;
  private minimapAt = 0;

  private selectedArmies = new Set<number>();
  private selectedCell = -1;
  private hoverCell = -1;
  private mouseWorld: [number, number] | null = null;
  private box: [number, number, number, number] | null = null;
  private preview: { points: [number, number][]; eta: string; attack: boolean } | null = null;
  private previewKey = '';
  private targeting: { kind: string; armies: number[]; extra?: Record<string, unknown> } | null = null;
  private modal: { name: string; arg?: unknown; el: HTMLElement; body: HTMLElement } | null = null;
  private lastEventId = 0;
  private lastPanelRender = 0;
  private lastTopbar = 0;
  private raf = 0;
  private keys = new Set<string>();
  private gameOverShown = false;
  private disposed = false;

  constructor(
    public session: GameSession,
    private onExit: () => void,
  ) {
    this.root = h('div', { id: 'app' });
    this.canvas = h('canvas', { id: 'map' });
    this.topbar = h('div', { id: 'topbar' });
    this.side = h('div', { id: 'side' });
    this.toasts = h('div', { id: 'toasts' });
    this.banner = h('div', { id: 'banner' });
    this.hint = h('div', { id: 'hint' });
    this.modalRoot = h('div');
    this.minimap = h('canvas', { width: 480, height: 300 });
    const mm = h('div', { id: 'minimap', title: 'Minimap' }, this.minimap);
    this.root.append(this.canvas, this.topbar, this.side, this.toasts, this.banner, this.hint, mm, this.modalRoot);
    document.body.append(this.root);

    this.renderer = new MapRenderer(this.canvas, session.state.map);
    this.renderer.resize();
    this.renderer.cam.fit(session.state.map.width, session.state.map.height);
    const nat = session.state.nations[session.me];
    if (nat) {
      const cap = session.state.map.cells[nat.capital];
      this.renderer.cam.zoom = Math.max(this.renderer.cam.zoom, 0.9);
      this.renderer.cam.centerOn(cap.x, cap.y);
      this.selectedCell = nat.capital;
    }
    // Do not toast historic events.
    const evs = session.state.events;
    this.lastEventId = evs.length ? evs[evs.length - 1].id : 0;

    session.onUpdate = () => this.onUpdate();
    session.onStatus = (st) => (this.banner.textContent = st);
    this.bindInput();
    window.addEventListener('blur', this.onBlur);
    window.addEventListener('pointerup', this.onPointerUp);
    for (const el of [this.side, this.modalRoot]) {
      el.addEventListener('pointerdown', (e) => {
        this.pointerIn = el === this.modalRoot ? (this.modal?.body ?? null) : el;
        this.pointerAt = performance.now();
        void e;
      });
    }
    mm.addEventListener('pointerdown', (e) => this.minimapClick(e));
    this.loop();
    this.renderTopbar();
    this.renderSide();
    if (session.local && session.state.tick === 0) this.openWindow('help');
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
    this.session.dispose();
    this.root.remove();
  }

  // -------------------------------------------------------------------------
  // UICtx

  async send(cmd: Command, okMsg?: string): Promise<boolean> {
    const r = await this.session.send(cmd);
    if (!r.ok) this.toast(r.error ?? 'Order failed', 'bad');
    else if (okMsg) this.toast(okMsg, 'good');
    this.refresh();
    return r.ok;
  }

  selectArmies(ids: number[]): void {
    this.selectedArmies = new Set(ids);
    this.preview = null;
    this.previewKey = '';
    this.targeting = null;
    this.hint.textContent = '';
    this.refresh();
  }

  selectCell(id: number): void {
    this.selectedCell = id;
    this.selectedArmies.clear();
    this.refresh();
  }

  startTargeting(kind: string, armies: number[], hint: string, extra?: Record<string, unknown>): void {
    this.targeting = { kind, armies, extra };
    this.hint.textContent = hint + ' (Esc to cancel)';
    if (kind === 'spy') this.closeModal();
  }

  centerOn(x: number, y: number): void {
    this.renderer.cam.centerOn(x, y);
    if (this.renderer.cam.zoom < 1) this.renderer.cam.zoom = 1.2;
  }

  toast(text: string, kind: 'bad' | 'good' | 'warn' | '' = '', cell?: number): void {
    const t = h('div', { class: 'toast ' + kind }, text);
    t.addEventListener('click', () => {
      if (cell !== undefined) {
        const c = this.session.state.map.cells[cell];
        this.centerOn(c.x, c.y);
        this.selectCell(cell);
      }
      t.remove();
    });
    this.toasts.prepend(t);
    while (this.toasts.childElementCount > 6) this.toasts.lastElementChild?.remove();
    setTimeout(() => t.remove(), kind === 'bad' ? 7000 : 5000);
  }

  refresh(): void {
    // An explicit refresh follows a completed action, so rebuild even with ticked boxes.
    this.pointerIn = null;
    this.forceSide = true;
    this.lastPanelRender = 0;
    this.lastTopbar = 0;
    if (this.modal) this.renderModal();
  }

  private forceSide = false;

  openWindow(name: string, arg?: unknown): void {
    const titles: Record<string, string> = {
      research: 'Research',
      diplomacy: 'Diplomacy',
      market: 'Market',
      spies: 'Espionage',
      news: 'Newspaper',
      ranking: 'Ranking',
      help: 'How to play',
      economy: 'Economy',
      trade: 'Trade offer',
      menu: 'Menu',
      gameover: 'Game over',
    };
    this.closeModal();
    const body = h('div', { class: 'body' });
    const el = h(
      'div',
      { class: 'modal-back', onclick: (e: Event) => e.target === el && this.closeModal() },
      h('div', { class: 'modal', role: 'dialog' }, h('header', null, h('h2', null, titles[name] ?? name), h('button', { onclick: () => this.closeModal(), 'aria-label': 'Close' }, '✕')), body),
    );
    this.modalRoot.append(el);
    this.modal = { name, arg, el, body };
    this.renderModal();
  }

  private closeModal(): void {
    this.modal?.el.remove();
    this.modal = null;
  }

  private renderModal(): void {
    if (!this.modal) return;
    const { name, arg, body } = this.modal;
    if (this.busy(body)) return;
    const scroll = body.scrollTop;
    clear(body);
    const me = this.session.state.nations[this.session.me];
    if (!me && !['help', 'ranking', 'news', 'menu', 'gameover'].includes(name)) return;
    switch (name) {
      case 'research':
        body.append(researchWindow(this));
        break;
      case 'diplomacy':
        body.append(diplomacyWindow(this, arg as number | undefined));
        break;
      case 'market':
        body.append(marketWindow(this));
        break;
      case 'spies':
        body.append(spiesWindow(this, arg as number | undefined));
        break;
      case 'news':
        body.append(newsWindow(this, (arg as object) ?? {}));
        break;
      case 'ranking':
        body.append(rankingWindow(this));
        break;
      case 'help':
        body.append(helpWindow());
        break;
      case 'economy':
        body.append(economyWindow(this));
        break;
      case 'trade':
        body.append(tradeWindow(this, arg as number));
        break;
      case 'menu':
        body.append(this.menuWindow());
        break;
      case 'gameover':
        body.append(this.gameOverWindow());
        break;
    }
    body.scrollTop = scroll;
  }

  private menuWindow(): HTMLElement {
    const s = this.session;
    return h(
      'div',
      { class: 'menu-buttons' },
      h('button', { class: 'primary', onclick: () => this.closeModal() }, 'Resume'),
      s.local ? h('button', { onclick: () => (s.save(), this.toast('Game saved', 'good')) }, 'Save game') : null,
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
        s.local ? 'Save & quit to menu' : 'Leave game (you can rejoin later)',
      ),
    );
  }

  private gameOverWindow(): HTMLElement {
    const s = this.session.state;
    const w = s.winner;
    const won = !!w && w.nations.includes(this.session.me);
    return h(
      'div',
      null,
      h('h2', { class: won ? 'good' : 'bad' }, won ? 'Victory!' : 'Defeat'),
      w ? h('p', null, w.nations.map((n) => s.nations[n].name).join(', '), ` won — ${w.reason}.`) : null,
      rankingWindow(this),
      h(
        'div',
        { class: 'row', style: 'margin-top:12px' },
        h('button', { onclick: () => this.closeModal() }, 'Keep viewing the map'),
        h('button', { class: 'primary', onclick: () => (this.dispose(), this.onExit()) }, 'Main menu'),
      ),
    );
  }

  // -------------------------------------------------------------------------
  // Update / render

  private onUpdate(): void {
    const s = this.session.state;
    // Toast new events relevant to the player.
    for (const e of s.events) {
      if (e.id <= this.lastEventId) continue;
      this.lastEventId = e.id;
      const mine = e.to.includes(this.session.me);
      if (!mine && !IMPORTANT_PUBLIC.includes(e.kind) && !(e.kind === 'capture' && e.to.length === 0)) continue;
      const kind = e.kind === 'war' || e.kind === 'attacked' || e.kind === 'revolt' || e.kind === 'nuke' || e.kind === 'eliminated' ? 'bad' : e.kind === 'built' || e.kind === 'research' || e.kind === 'construction' ? 'good' : '';
      if (e.kind === 'built' && s.events.filter((x) => x.kind === 'built' && x.id > e.id - 5).length > 3) continue;
      this.toast(e.text, kind, e.cell);
    }
    // Drop selections that no longer exist.
    if (this.selectedArmies.size) {
      const alive = new Set(s.armies.map((a) => a.id));
      for (const id of [...this.selectedArmies]) if (!alive.has(id)) this.selectedArmies.delete(id);
    }
    if (s.over && !this.gameOverShown) {
      this.gameOverShown = true;
      this.openWindow('gameover');
      if (this.session.local) this.session.save();
    }
  }

  private loop = (): void => {
    if (this.disposed) return;
    this.raf = requestAnimationFrame(this.loop);
    const cam = this.renderer.cam;
    const step = 12 / cam.zoom;
    if (this.keys.has('ArrowLeft') || this.keys.has('a')) cam.pan(step * cam.zoom, 0);
    if (this.keys.has('ArrowRight') || this.keys.has('d')) cam.pan(-step * cam.zoom, 0);
    if (this.keys.has('ArrowUp') || this.keys.has('w')) cam.pan(0, step * cam.zoom);
    if (this.keys.has('ArrowDown') || this.keys.has('s')) cam.pan(0, -step * cam.zoom);
    this.renderer.draw(this.session, {
      selectedArmies: this.selectedArmies,
      selectedCell: this.selectedArmies.size ? -1 : this.selectedCell,
      hoverCell: this.hoverCell,
      targeting: this.targeting,
      mouseWorld: this.mouseWorld,
      box: this.box,
      preview: this.preview,
    });
    this.drawMinimap();
    const now = performance.now();
    if (now - this.lastTopbar > 500) {
      this.lastTopbar = now;
      this.renderTopbar();
    }
    if (now - this.lastPanelRender > 700) {
      this.lastPanelRender = now;
      this.renderSide();
      if (this.modal && this.modal.name !== 'help' && this.modal.name !== 'trade' && this.modal.name !== 'menu') {
        if (!(this.modal.name === 'news' && (this.modal.arg as { tab?: number } | undefined)?.tab === 99 && this.session.state.chat.length === 0)) this.renderModal();
      }
    }
  };

  private renderTopbar(): void {
    const s = this.session.state;
    const me = s.nations[this.session.me];
    clear(this.topbar);
    if (me) {
      const inc = nationIncome(s, me.id);
      const up = nationUpkeep(s, me.id);
      const res = h('div', { class: 'res', onclick: () => this.openWindow('economy'), style: 'cursor:pointer' });
      for (const k of RES_KEYS) {
        const net = inc[k] - up[k];
        const short = me.shortage.includes(k);
        res.append(
          h(
            'div',
            { class: 'res-item', title: `${RES_NAMES[k]}\nProduction ${fmt(inc[k])}/day\nUpkeep ${fmt(up[k])}/day` },
            h('span', { class: 'label' }, `${RES_ICON[k]} ${k === 'manpower' ? 'Men' : k === 'rare' ? 'Rare' : RES_NAMES[k]}`),
            h('span', { class: 'val' + (short ? ' bad' : '') }, fmt(me.res[k])),
            h('span', { class: 'rate ' + (net < 0 ? 'bad' : 'muted') }, fmtSigned(net) + '/d'),
          ),
        );
      }
      this.topbar.append(h('div', { class: 'nation-chip', title: me.alive ? '' : 'Eliminated' }, swatch(me.color), me.name, !me.alive ? h('span', { class: 'bad small' }, '(eliminated)') : null), res);
    } else {
      this.topbar.append(h('div', { class: 'nation-chip' }, 'Spectating'));
    }
    const remaining = Math.max(0, s.settings.days * GAME_DAY - s.tick);
    const rh = Math.floor(remaining / 3600);
    const rm = Math.floor((remaining % 3600) / 60);
    const clock = h('div', { class: 'clock' }, h('div', null, h('b', null, gameClock(s.tick))), h('div', { class: 'small muted' }, `${rh}h ${rm.toString().padStart(2, '0')}m left`));
    this.topbar.append(clock);
    if (this.session.local) {
      const sp = h('div', { class: 'row' });
      sp.append(h('button', { class: 'small' + (this.session.paused ? ' active' : ''), onclick: () => (this.session.setPaused(!this.session.paused), this.refresh()), title: 'Pause (Space)' }, this.session.paused ? '▶' : '⏸'));
      for (const v of SPEEDS) sp.append(h('button', { class: 'small' + (!this.session.paused && this.session.speed === v ? ' active' : ''), onclick: () => (this.session.setSpeed(v), this.refresh()) }, `${v}×`));
      this.topbar.append(sp);
    }
    const incoming = me ? s.proposals.filter((p) => p.to === me.id).length : 0;
    const btn = (label: string, win: string, badge = 0) => h('button', { class: 'small', onclick: () => this.openWindow(win) }, label, badge ? h('span', { class: 'badge' }, String(badge)) : null);
    this.topbar.append(
      h(
        'div',
        { class: 'menu' },
        me ? btn('Research', 'research') : null,
        me ? btn('Diplomacy', 'diplomacy', incoming) : null,
        me ? btn('Market', 'market') : null,
        me ? btn('Spies', 'spies') : null,
        btn('News', 'news'),
        btn('Ranking', 'ranking'),
        btn('☰', 'menu'),
      ),
    );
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
    // let the click event fire before allowing re-render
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
    if (!this.session.state.nations[this.session.me] && !this.selectedArmies.size && this.selectedCell < 0) return;
    if (this.selectedArmies.size) this.side.append(armyPanel(this, [...this.selectedArmies]));
    else if (this.selectedCell >= 0) this.side.append(provincePanel(this, this.selectedCell));
    if (this.side.childElementCount) {
      this.side.prepend(h('div', { style: 'float:right' }, h('button', { class: 'small', onclick: () => (this.selectedArmies.clear(), (this.selectedCell = -1), this.refresh()), 'aria-label': 'Close panel' }, '✕')));
    }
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
          ctx.fillStyle = 'rgba(0,0,0,0.3)';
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
    const x = ((e.clientX - r.left) / r.width) * s.map.width;
    const y = ((e.clientY - r.top) / r.height) * s.map.height;
    this.renderer.cam.centerOn(x, y);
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
      if (this.targeting) {
        this.targeting = null;
        this.hint.textContent = '';
      } else if (this.modal) this.closeModal();
      else {
        this.selectedArmies.clear();
        this.selectedCell = -1;
      }
      this.refresh();
    } else if (k === ' ' && this.session.local) {
      this.session.setPaused(!this.session.paused);
      this.refresh();
      e.preventDefault();
    } else if (this.session.local && /^[1-6]$/.test(k)) {
      this.session.setSpeed(SPEEDS[Number(k) - 1]);
      this.refresh();
    }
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
    c.addEventListener('wheel', (e) => {
      e.preventDefault();
      const r = c.getBoundingClientRect();
      this.renderer.cam.zoomAt(e.clientX - r.left, e.clientY - r.top, Math.exp(-e.deltaY * 0.0015));
    }, { passive: false });

    const pointers = new Map<number, { x: number; y: number }>();
    let down: { x: number; y: number; button: number; moved: boolean; shift: boolean } | null = null;
    let pinchDist = 0;
    c.addEventListener('pointerdown', (e) => {
      c.setPointerCapture(e.pointerId);
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pointers.size === 2) {
        const [a, b] = [...pointers.values()];
        pinchDist = Math.hypot(a.x - b.x, a.y - b.y);
        down = null;
        return;
      }
      down = { x: e.clientX, y: e.clientY, button: e.button, moved: false, shift: e.shiftKey };
    });
    c.addEventListener('pointermove', (e) => {
      const r = c.getBoundingClientRect();
      const sx = e.clientX - r.left;
      const sy = e.clientY - r.top;
      this.mouseWorld = this.renderer.cam.toWorld(sx, sy);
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
        const dx = e.clientX - prev.x;
        const dy = e.clientY - prev.y;
        if (Math.abs(e.clientX - down.x) + Math.abs(e.clientY - down.y) > 6) down.moved = true;
        if (down.moved && down.shift && down.button === 0) {
          const r0 = c.getBoundingClientRect();
          this.box = [down.x - r0.left, down.y - r0.top, e.clientX - r0.left, e.clientY - r0.top];
        } else if (down.moved && down.button !== 2) this.renderer.cam.pan(dx, dy);
      } else {
        const [wx, wy] = this.renderer.cam.toWorld(sx, sy);
        this.hoverCell = this.renderer.cellAt(this.session.state, wx, wy);
        this.updatePreview(sx, sy);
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
      this.click(e.clientX - r.left, e.clientY - r.top, d.button === 2, d.shift);
    };
    c.addEventListener('pointerup', end);
    c.addEventListener('pointercancel', (e) => {
      pointers.delete(e.pointerId);
      down = null;
    });
    c.addEventListener('pointerleave', () => (this.hoverCell = -1));
  }

  /** Select every own army whose marker lies inside the dragged rectangle. */
  private boxSelect([x0, y0, x1, y1]: [number, number, number, number]): void {
    const [ax, bx] = [Math.min(x0, x1), Math.max(x0, x1)];
    const [ay, by] = [Math.min(y0, y1), Math.max(y0, y1)];
    const ids = this.renderer.badges
      .filter((b) => b.army.owner === this.session.me && this.session.me >= 0)
      .filter((b) => b.x + b.w >= ax && b.x <= bx && b.y + b.h >= ay && b.y <= by)
      .map((b) => b.army.id);
    if (ids.length) this.selectArmies(ids);
  }

  /** Preview the road route (and ETA) the selected armies would take to the hovered province. */
  private updatePreview(sx: number, sy: number): void {
    const s = this.session.state;
    const me = this.session.me;
    const lead = [...this.selectedArmies].map((id) => s.armies.find((a) => a.id === id)).find((a) => a && a.owner === me && me >= 0 && a.domain !== 'air');
    if (!lead || this.hoverCell < 0) {
      this.preview = null;
      this.previewKey = '';
      return;
    }
    const enemy = this.renderer.armyAt(sx, sy);
    const target = enemy && enemy.owner !== me && enemy.domain !== 'air' ? enemy.cell : this.hoverCell;
    const key = `${lead.id}:${lead.cell}:${target}`;
    if (key === this.previewKey) return;
    this.previewKey = key;
    const path = findPath(s, lead, target);
    if (!path || !path.length) {
      this.preview = null;
      return;
    }
    const pts: [number, number][] = [[lead.x, lead.y], ...path.map((c) => [s.map.cells[c].x, s.map.cells[c].y] as [number, number])];
    const attack = !!enemy && enemy.owner !== me;
    this.preview = { points: pts, eta: durationText(pathTime(s, lead, path)), attack };
  }

  private click(sx: number, sy: number, right: boolean, shift: boolean): void {
    const s = this.session.state;
    const [wx, wy] = this.renderer.cam.toWorld(sx, sy);
    const army = this.renderer.armyAt(sx, sy);
    const cell = this.renderer.cellAt(s, wx, wy);
    if (this.targeting) {
      const t = this.targeting;
      this.targeting = null;
      this.hint.textContent = '';
      void this.executeTarget(t, army, cell, wx, wy);
      return;
    }
    if (right) {
      const own = [...this.selectedArmies].filter((id) => s.armies.find((a) => a.id === id)?.owner === this.session.me && this.session.me >= 0);
      if (own.length) void this.executeTarget({ kind: 'auto', armies: own }, army, cell, wx, wy);
      return;
    }
    if (army) {
      if (shift && army.owner === this.session.me) {
        if (this.selectedArmies.has(army.id)) this.selectedArmies.delete(army.id);
        else this.selectedArmies.add(army.id);
      } else this.selectedArmies = new Set([army.id]);
      this.refresh();
      return;
    }
    if (cell >= 0) this.selectCell(cell);
  }

  private async executeTarget(t: { kind: string; armies: number[]; extra?: Record<string, unknown> }, army: Army | null, cell: number, wx: number, wy: number): Promise<void> {
    // The order replaces the preview; the army's own route line takes over.
    this.preview = null;
    this.previewKey = `ordered:${t.armies.join(',')}:${cell}`;
    const s = this.session.state;
    const me = this.session.me;
    const enemy = army && (army.owner < 0 || isAtWar(s, me, army.owner)) ? army : null;
    const armies = t.armies.map((id) => s.armies.find((a) => a.id === id)).filter((a): a is Army => !!a);
    switch (t.kind) {
      case 'auto':
      case 'move': {
        const ground = armies.filter((a) => a.domain !== 'air');
        const air = armies.filter((a) => a.domain === 'air');
        if (ground.length) {
          if (enemy && enemy.domain !== 'air') await this.send({ type: 'attackArmy', armies: ground.map((a) => a.id), target: enemy.id });
          else if (cell >= 0) await this.send({ type: 'move', armies: ground.map((a) => a.id), cell });
        }
        for (const a of air) {
          if (a.units.some((u) => u.type === 'nuclearMissile')) continue;
          if (enemy) await this.send({ type: 'airStrike', army: a.id, targetArmy: enemy.id });
          else await this.send({ type: 'patrol', army: a.id, x: wx, y: wy });
        }
        break;
      }
      case 'patrol':
        for (const a of armies) await this.send({ type: 'patrol', army: a.id, x: wx, y: wy });
        break;
      case 'strike':
        for (const a of armies) {
          if (enemy) await this.send({ type: 'airStrike', army: a.id, targetArmy: enemy.id });
          else if (cell >= 0) await this.send({ type: 'airStrike', army: a.id, targetCell: cell });
        }
        break;
      case 'relocate':
        for (const a of armies) if (cell >= 0) await this.send({ type: 'relocate', army: a.id, cell }, 'Relocating');
        break;
      case 'airdrop':
        for (const a of armies) if (cell >= 0) await this.send({ type: 'airdrop', army: a.id, cell }, 'Paratroopers away');
        break;
      case 'nuke':
        for (const a of armies) if (cell >= 0 && confirm(`Launch a nuclear strike on ${s.map.cells[cell].name}?`)) await this.send({ type: 'nuke', army: a.id, cell }, 'Missile launched');
        break;
      case 'spy':
        if (cell >= 0) await this.send({ type: 'spyAssign', spy: t.extra!.spy as number, cell, mission: t.extra!.mission as 'intel' }, 'Spy dispatched');
        this.openWindow('spies');
        break;
    }
  }
}
