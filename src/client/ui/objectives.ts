// Guided tutorial and early-game objectives. Objectives are guidance only:
// they read the game state and the player's selection, never change rules.

import type { GameState } from '../../sim/types';
import { nationStars } from '../../sim/util';
import { h } from '../dom';

export interface ObjectiveCtx {
  s: GameState;
  me: number;
  selectedCell: number;
  selectedArmies: number[];
  openWindow: string | null;
  /** Order types the player has issued successfully this session. */
  ordersSent?: ReadonlySet<string>;
}

/** Owns a major city that was not originally its own. */
const tookCity = (c: ObjectiveCtx) => c.s.provinces.some((p) => p && p.owner === c.me && p.core !== c.me && c.s.map.cells[p.id].stars > 0);

export interface Objective {
  id: string;
  title: string;
  hint: string;
  done(c: ObjectiveCtx): boolean;
  /** CSS selector of the control to highlight while this step is active. */
  highlight?: string;
}

const own = (c: ObjectiveCtx) => c.s.provinces.filter((p) => p && p.owner === c.me) as NonNullable<GameState['provinces'][number]>[];

/** Step-by-step first match. */
export const TUTORIAL: Objective[] = [
  {
    id: 't-capital',
    title: 'Select your capital',
    hint: 'Tap the ★ city in your territory (or select the army standing on it and press 📍). Its details open in the panel: output, production and buildings.',
    done: (c) => c.selectedCell >= 0 && c.s.nations[c.me]?.capital === c.selectedCell,
  },
  {
    id: 't-produce',
    title: 'Train infantry',
    hint: 'In the capital panel, open Production and press +1 next to Infantry. Units are built in the facility shown (Barracks).',
    done: (c) => own(c).some((p) => p.queue.length > 0) || (c.s.nations[c.me]?.stats.unitsBuilt ?? 0) > 0,
  },
  {
    id: 't-build',
    title: 'Construct a building',
    hint: 'Still in the province panel, scroll to Buildings and press Build or ↑ on an Industrial Complex — it raises all output.',
    done: (c) => own(c).some((p) => p.construction !== null) || c.s.events.some((e) => e.kind === 'construction' && e.to.includes(c.me)),
  },
  {
    id: 't-research',
    title: 'Start research',
    hint: 'Open Research from the menu and research any available item (for example Industrial Efficiency).',
    highlight: '#rail button[data-win="research"]',
    done: (c) => (c.s.nations[c.me]?.research.length ?? 0) > 0 || (c.s.nations[c.me]?.done.length ?? 0) > 15,
  },
  {
    id: 't-army',
    title: 'Select your army',
    hint: 'Close the dialog and tap the army marker (your nation code and a unit count) on your capital.',
    done: (c) => c.selectedArmies.some((id) => c.s.armies.find((a) => a.id === id)?.owner === c.me),
  },
  {
    id: 't-move',
    title: 'Move toward the border',
    hint: 'Desktop: right-click a province. Touch: tap Move in the bottom bar, tap a province, then Confirm. Units travel along the roads.',
    highlight: '#strip .orders button.primary',
    // Requires an actual order: other starting armies may already stand off the capital.
    done: (c) => !!c.ordersSent?.has('move') || c.s.armies.some((a) => a.owner === c.me && a.domain === 'land' && a.path.length > 0),
  },
  {
    id: 't-war',
    title: 'Declare war',
    hint: 'Open Diplomacy, expand your neighbour and press Declare war. (Moving into their land will also offer it.)',
    highlight: '#rail button[data-win="diplomacy"]',
    done: (c) => c.s.relations[c.me]?.some((r) => r === 'war') ?? false,
  },
  {
    id: 't-capture',
    title: 'Capture an enemy province',
    hint: 'Send infantry or tanks into an undefended enemy province. Capture happens when they reach its centre.',
    done: (c) => (c.s.nations[c.me]?.stats.provincesCaptured ?? 0) > 0,
  },
  {
    id: 't-city',
    title: 'Take an enemy city (+10★)',
    hint: 'Major cities are worth 10 victory stars. Attack one with a strong army — artillery behind your front helps.',
    done: tookCity,
  },
];

/** Early goals shown in every new match. */
export function earlyGoals(s: GameState): Objective[] {
  const goals: Objective[] = [
    { id: 'g-produce', title: 'Queue units in a city', hint: 'Select one of your cities and use Production.', done: (c) => own(c).some((p) => p.queue.length > 0) || (c.s.nations[c.me]?.stats.unitsBuilt ?? 0) > 0 },
    { id: 'g-build', title: 'Start a construction', hint: 'Industrial Complexes raise output; fortifications protect borders.', done: (c) => own(c).some((p) => p.construction !== null) },
    { id: 'g-research', title: 'Research something', hint: 'Open Research.', highlight: '#rail button[data-win="research"]', done: (c) => (c.s.nations[c.me]?.research.length ?? 0) > 0 },
    { id: 'g-capture', title: 'Capture a province', hint: 'Declare war and march into undefended land.', done: (c) => (c.s.nations[c.me]?.stats.provincesCaptured ?? 0) > 0 },
    { id: 'g-city', title: 'Capture your first city (+10★)', hint: 'Major cities are worth 10 stars each.', done: tookCity },
  ];
  if (s.settings.coalitions) goals.push({ id: 'g-coalition', title: 'Found or join a coalition', hint: 'Open Coalition: allies share intelligence and passage.', highlight: '#rail button[data-win="coalition"]', done: (c) => (c.s.nations[c.me]?.coalition ?? 0) !== 0 });
  const target = s.settings.victory.starThreshold;
  if (target) {
    const quarter = Math.ceil(target / 40) * 10;
    goals.push({ id: 'g-quarter', title: `Hold ★${quarter} (a quarter of victory)`, hint: 'Keep taking cities.', done: (c) => nationStars(c.s, c.me) >= quarter });
  }
  return goals;
}

const KEY = 'ironfront24.objectives.';

/** Objectives checklist (tutorial = one step at a time with highlights). */
export class ObjectivesPanel {
  readonly el: HTMLElement;
  private done = new Set<string>();
  private collapsed = false;
  private highlighted: Element | null = null;

  constructor(
    private steps: Objective[],
    private mode: 'tutorial' | 'goals',
    private storageId: string,
  ) {
    this.el = h('section', { class: 'objectives' + (mode === 'tutorial' ? ' tutorial' : ''), 'aria-label': mode === 'tutorial' ? 'Tutorial' : 'Objectives' });
    try {
      const raw = localStorage.getItem(KEY + storageId);
      if (raw) {
        const v = JSON.parse(raw);
        for (const id of v.done ?? []) this.done.add(id);
        this.collapsed = !!v.collapsed;
      }
    } catch {
      /* storage unavailable */
    }
  }

  get finished(): boolean {
    return this.steps.every((st) => this.done.has(st.id));
  }

  get completed(): string[] {
    return this.steps.filter((st) => this.done.has(st.id)).map((st) => st.id);
  }

  private save(): void {
    try {
      localStorage.setItem(KEY + this.storageId, JSON.stringify({ done: [...this.done], collapsed: this.collapsed }));
    } catch {
      /* ignore */
    }
  }

  /** Re-evaluate objectives; returns titles that were just completed. */
  update(c: ObjectiveCtx): string[] {
    const newly: string[] = [];
    for (const st of this.steps) {
      if (this.done.has(st.id)) continue;
      // Tutorial steps complete in order; goals in any order.
      if (this.mode === 'tutorial' && st !== this.current()) break;
      if (st.done(c)) {
        this.done.add(st.id);
        newly.push(st.title);
      } else if (this.mode === 'tutorial') break;
    }
    if (newly.length) this.save();
    this.render();
    return newly;
  }

  private current(): Objective | undefined {
    return this.steps.find((st) => !this.done.has(st.id));
  }

  private render(): void {
    const cur = this.current();
    // Highlight the control for the active tutorial step.
    const sel = this.mode === 'tutorial' ? cur?.highlight : undefined;
    const target = sel ? document.querySelector(sel) : null;
    if (target !== this.highlighted) {
      this.highlighted?.classList.remove('tut-highlight');
      target?.classList.add('tut-highlight');
      this.highlighted = target;
    }
    const n = this.done.size;
    const total = this.steps.length;
    const head = h(
      'button',
      { class: 'obj-head', 'aria-expanded': String(!this.collapsed), onclick: () => ((this.collapsed = !this.collapsed), this.save(), this.render()) },
      h('b', null, this.mode === 'tutorial' ? 'Tutorial' : 'Objectives'),
      h('span', { class: 'tiny muted' }, ` ${Math.min(n, total)}/${total} ${this.collapsed ? '▸' : '▾'}`),
    );
    const body = h('div', { class: 'obj-body' });
    if (!this.collapsed) {
      if (this.mode === 'tutorial') {
        if (cur) {
          body.append(h('div', { class: 'obj-step' }, h('div', null, h('b', null, `Step ${n + 1}: ${cur.title}`)), h('div', { class: 'small' }, cur.hint)));
        } else body.append(h('div', { class: 'small good' }, 'Tutorial complete! Keep conquering — or start a full match from the menu.'));
      } else {
        for (const st of this.steps) {
          const ok = this.done.has(st.id);
          body.append(h('div', { class: 'obj-item small' + (ok ? ' ok' : ''), title: st.hint }, ok ? '✓ ' : '○ ', st.title));
        }
      }
    }
    this.el.replaceChildren(head, body);
    this.el.style.display = this.mode === 'goals' && this.finished ? 'none' : '';
  }

  dispose(): void {
    this.highlighted?.classList.remove('tut-highlight');
  }
}
