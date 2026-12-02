import { createGame, prepareTutorial, type CreateOptions } from '../sim/setup';
import { DOCTRINES, DOCTRINE_IDS, type DoctrineId } from '../sim/data/doctrines';
import { SCENARIOS, SCENARIO_BY_ID, VICTORY_MODE_NAMES, validateVictory, type VictoryMode } from '../sim/data/scenarios';
import { SPEED_NAMES } from '../sim/constants';
import type { Difficulty, GameSettings, GameState, MapData, SpeedPreset } from '../sim/types';
import { nationStars, provinceCount, totalStars } from '../sim/util';
import type { Snapshot } from '../sim/view';
import { GameApp } from './app';
import { clear, h } from './dom';
import { deleteSave, LocalSession, loadSaveMeta, RemoteSession, type ServerHello } from './session';
import { helpWindow } from './ui/windows';
import { swatch } from './ui/common';

const TITLE = 'IRON FRONT 24';
const NAME_KEY = 'ironfront24.playerName';
const TOKENS_KEY = 'ironfront24.tokens.v2';

let screen: HTMLElement | null = null;
let app: GameApp | null = null;
let connecting = false;
let pollTimer = 0;

function show(el: HTMLElement): void {
  window.clearInterval(pollTimer);
  screen?.remove();
  screen = h('div', { class: 'screen' }, h('div', { class: 'wrap' }, el));
  document.body.append(screen);
  screen.scrollTop = 0;
}

function header(): HTMLElement {
  return h('div', null, h('h1', { class: 'title' }, TITLE), h('div', { class: 'subtitle' }, 'Real-time WWII-era grand strategy — from 40-minute blitzes to multi-day campaigns.'));
}

export function mainMenu(): void {
  app = null;
  connecting = false;
  const meta = loadSaveMeta();
  show(
    h(
      'div',
      null,
      header(),
      h(
        'div',
        { class: 'card menu-buttons' },
        meta ? h('button', { class: 'primary', onclick: continueGame }, `Continue: ${meta.nation} (day ${meta.day})`, h('div', { class: 'small muted' }, `saved ${new Date(meta.savedAt).toLocaleString()}`)) : null,
        h('button', { class: meta ? '' : 'primary', onclick: startTutorial }, 'Tutorial (first match)', h('div', { class: 'small muted' }, 'A guided match against one passive neighbour.')),
        h('button', { onclick: newGameScreen }, 'New single-player game'),
        h('button', { onclick: () => lobbyScreen() }, 'Multiplayer'),
        h('button', { onclick: () => helpScreen() }, 'How to play'),
      ),
      h(
        'div',
        { class: 'card small muted' },
        'Command a nation in a procedurally generated world: build an economy, research equipment, forge coalitions and capture major cities — each worth 10 victory stars. ',
        'Single-player games pause when you leave and can be sped up; multiplayer matches run on the server for up to 100 players.',
      ),
    ),
  );
}

/** Guided first match: two nations on a tiny map; the neighbour never starts a war. */
function startTutorial(): void {
  const st = createGame({ scenario: 'duel', name: 'Tutorial', seed: 3, speed: 'rapid', difficulty: 'easy', tutorial: true, mode: 'standard' });
  const me = 0;
  prepareTutorial(st, me);
  const nat = st.nations[me];
  nat.player = localStorage.getItem(NAME_KEY) || 'Commander';
  deleteSave();
  const sess = new LocalSession(st, me);
  sess.save();
  startApp(sess);
}

function helpScreen(): void {
  show(h('div', null, header(), h('div', { class: 'card' }, helpWindow()), h('button', { onclick: mainMenu }, '← Back')));
}

function continueGame(): void {
  const sess = LocalSession.load();
  if (!sess) {
    alert('The saved game could not be loaded (it may be from an older version).');
    deleteSave();
    mainMenu();
    return;
  }
  startApp(sess);
}

function startApp(session: LocalSession | RemoteSession): void {
  app?.dispose();
  window.clearInterval(pollTimer);
  screen?.remove();
  screen = null;
  app = new GameApp(session, () => mainMenu());
  if (import.meta.env.DEV || location.search.includes('debug')) (window as unknown as { __app: GameApp }).__app = app;
}

// ---------------------------------------------------------------------------
// Match settings form (shared by single-player and hosting)

interface SettingsForm {
  el: HTMLElement;
  read(): CreateOptions & { mode: VictoryMode };
}

function settingsForm(multiplayer: boolean): SettingsForm {
  const scenario = h('select', { 'aria-label': 'Scenario' }, ...SCENARIOS.map((s) => h('option', { value: s.id }, s.name))) as HTMLSelectElement;
  scenario.value = multiplayer ? 'continental' : 'regional';
  const desc = h('div', { class: 'small muted' });
  const speed = h('select', null, ...(Object.keys(SPEED_NAMES) as SpeedPreset[]).map((k) => h('option', { value: k }, SPEED_NAMES[k]))) as HTMLSelectElement;
  const mode = h('select', null, ...(Object.keys(VICTORY_MODE_NAMES) as VictoryMode[]).map((k) => h('option', { value: k }, VICTORY_MODE_NAMES[k]))) as HTMLSelectElement;
  const diff = h('select', null, h('option', { value: 'easy' }, 'Easy'), h('option', { value: 'normal' }, 'Normal'), h('option', { value: 'hard' }, 'Hard')) as HTMLSelectElement;
  diff.value = 'normal';
  const seed = h('input', { type: 'number', value: Math.floor(Math.random() * 1e6), inputmode: 'numeric' }) as HTMLInputElement;
  // Custom-mode controls.
  const nations = h('input', { type: 'number', min: 2, max: 100, value: 8, inputmode: 'numeric' }) as HTMLInputElement;
  const size = h('select', null, ...['tiny', 'small', 'medium', 'large', 'world'].map((v) => h('option', { value: v }, v[0].toUpperCase() + v.slice(1)))) as HTMLSelectElement;
  const geo = h('select', null, h('option', { value: 'random' }, 'Random continents'), h('option', { value: 'earth' }, 'Earth (real continents)')) as HTMLSelectElement;
  const starT = h('input', { type: 'number', min: 0, step: 10, placeholder: 'auto', inputmode: 'numeric' }) as HTMLInputElement;
  const coalT = h('input', { type: 'number', min: 0, step: 10, placeholder: 'auto', inputmode: 'numeric' }) as HTMLInputElement;
  const days = h('input', { type: 'number', min: 0, max: 200, value: 24, inputmode: 'numeric' }) as HTMLInputElement;
  const cap = h('input', { type: 'number', min: 2, max: 100, value: 10, inputmode: 'numeric' }) as HTMLInputElement;
  const forces = h('select', null, h('option', { value: 'light' }, 'Light'), h('option', { value: 'standard' }, 'Standard'), h('option', { value: 'heavy' }, 'Heavy'), h('option', { value: 'none' }, 'None')) as HTMLSelectElement;
  forces.value = 'standard';
  const res = h('select', null, h('option', { value: 0.5 }, '×0.5'), h('option', { value: 1 }, '×1'), h('option', { value: 2 }, '×2')) as HTMLSelectElement;
  res.value = '1';
  const unclaimed = h('select', null, h('option', { value: 'ai' }, 'AI controllers'), h('option', { value: 'neutral' }, 'Neutral (defend only)')) as HTMLSelectElement;
  const feats: [keyof GameSettings['features'], string][] = [
    ['doctrines', 'Military doctrines'],
    ['espionage', 'Espionage'],
    ['insurgency', 'Morale-driven insurgency'],
    ['market', 'Resource market'],
    ['implicitTransports', 'Landing craft at any coast'],
    ['secretWeapons', 'Secret weapons (rockets, nuclear)'],
  ];
  const featBoxes = feats.map(([k, label]) => {
    const cb = h('input', { type: 'checkbox', checked: true }) as HTMLInputElement;
    return { k, cb, el: h('label', { class: 'setting inline' }, cb, label) };
  });
  const custom = h(
    'div',
    { class: 'form-grid custom' },
    h('label', null, 'Nations'),
    nations,
    h('label', null, 'Map size'),
    size,
    h('label', null, 'Geography'),
    geo,
    h('label', null, 'Star threshold'),
    starT,
    h('label', null, 'Coalition threshold'),
    coalT,
    h('label', null, 'Time limit (days, 0 = none)'),
    days,
    h('label', null, 'Coalition size cap'),
    cap,
    h('label', null, 'Starting forces'),
    forces,
    h('label', null, 'Starting resources'),
    res,
    h('label', null, 'Optional features'),
    h('div', null, ...featBoxes.map((f) => f.el)),
  );
  const sync = () => {
    const sc = SCENARIO_BY_ID[scenario.value];
    desc.textContent = sc.description;
    speed.value = sc.speed;
    nations.value = String(sc.nations);
    size.value = sc.mapSize;
    geo.value = sc.geography ?? 'random';
  };
  scenario.addEventListener('change', sync);
  const toggle = () => (custom.style.display = mode.value === 'custom' ? '' : 'none');
  mode.addEventListener('change', toggle);
  sync();
  toggle();
  const el = h(
    'div',
    null,
    h(
      'div',
      { class: 'form-grid' },
      h('label', null, 'Scenario'),
      h('div', null, scenario, desc),
      h('label', null, 'Speed'),
      speed,
      h('label', null, 'Victory'),
      mode,
      h('label', null, 'AI difficulty'),
      diff,
      multiplayer ? h('label', null, 'Unclaimed countries') : null,
      multiplayer ? unclaimed : null,
      h('label', null, 'Map seed'),
      seed,
    ),
    custom,
  );
  return {
    el,
    read() {
      const m = mode.value as VictoryMode;
      const opts: CreateOptions & { mode: VictoryMode } = {
        scenario: scenario.value,
        speed: speed.value as SpeedPreset,
        mode: m,
        difficulty: diff.value as Difficulty,
        seed: Math.abs(Math.floor(Number(seed.value) || 1)),
        unclaimed: unclaimed.value as 'ai' | 'neutral',
      };
      if (m === 'ffa') opts.coalitions = false;
      if (m === 'custom') {
        opts.nations = Math.max(2, Math.min(100, Number(nations.value) || 8));
        opts.mapSize = size.value as GameSettings['mapSize'];
        opts.geography = geo.value as GameSettings['geography'];
        opts.coalitionCap = Math.max(2, Number(cap.value) || 10);
        opts.startForces = forces.value as GameSettings['startForces'];
        opts.startResources = Number(res.value);
        opts.features = Object.fromEntries(featBoxes.map((f) => [f.k, f.cb.checked])) as unknown as GameSettings['features'];
        opts.victory = {
          starThreshold: starT.value === '' ? -1 : Math.max(0, Number(starT.value)),
          coalitionThreshold: coalT.value === '' ? -1 : Math.max(0, Number(coalT.value)),
          totalConquest: true,
          timeLimitDays: Math.max(0, Number(days.value) || 0),
          tieRule: 'lowestId',
        };
        opts.playerCap = opts.nations;
      }
      return opts;
    },
  };
}

/** Resolve "auto" (-1) thresholds and validate them against the map's stars. */
function finalizeVictory(opts: CreateOptions & { mode: VictoryMode }): CreateOptions {
  if (!opts.victory) return opts;
  const v = { ...opts.victory };
  const auto = createGame({ ...opts, victory: undefined, mode: 'standard' }).settings.victory;
  if (v.starThreshold < 0) v.starThreshold = auto.starThreshold;
  if (v.coalitionThreshold < 0) v.coalitionThreshold = auto.coalitionThreshold;
  return { ...opts, victory: v };
}

function rulesSummary(s: GameSettings, stars: number): HTMLElement {
  const v = s.victory;
  const items: string[] = [];
  if (v.starThreshold) items.push(`Individual victory at ★${v.starThreshold} of ${stars}`);
  if (v.coalitionThreshold && s.coalitions) items.push(`Coalition victory at ★${v.coalitionThreshold}`);
  if (v.totalConquest) items.push('Total conquest wins');
  if (v.timeLimitDays) items.push(`Time limit: ${v.timeLimitDays} game days (most stars wins)`);
  items.push(s.coalitions ? `Coalitions up to ${s.coalitionCap} members` : 'Free-for-all: no formal coalitions');
  items.push(`Speed: ${SPEED_NAMES[s.speed]}`);
  const FEAT: Record<string, string> = { doctrines: 'doctrines', espionage: 'espionage', insurgency: 'insurgency', market: 'market', implicitTransports: 'landing craft', secretWeapons: 'secret weapons' };
  const f = Object.entries(s.features).filter(([, on]) => on).map(([k]) => FEAT[k] ?? k);
  items.push(`Features: ${f.join(', ') || 'core rules only'}`);
  return h('ul', { class: 'small rules' }, ...items.map((t) => h('li', null, t)));
}

// ---------------------------------------------------------------------------
// Single-player setup

function newGameScreen(): void {
  const form = settingsForm(false);
  const err = h('div', { class: 'bad small' });
  show(
    h(
      'div',
      null,
      header(),
      h(
        'div',
        { class: 'card' },
        h('h3', null, 'New single-player game'),
        form.el,
        err,
        h(
          'div',
          { class: 'row', style: 'margin-top:14px' },
          h('button', { onclick: mainMenu }, '← Back'),
          h(
            'button',
            {
              class: 'primary',
              onclick: () => {
                try {
                  const opts = finalizeVictory(form.read());
                  const st = createGame({ ...opts, name: 'Single-player' });
                  const problem = validateVictory(st.settings, totalStars(st));
                  if (problem) throw new Error(problem);
                  pickNationScreen(st);
                } catch (e) {
                  err.textContent = (e as Error).message;
                }
              },
            },
            'Generate world →',
          ),
        ),
      ),
    ),
  );
}

function drawPreview(canvas: HTMLCanvasElement, map: MapData, owners: (n: number) => number, colors: (n: number) => string, capitals: number[], selected: number, taken: Set<number> = new Set()): void {
  const ctx = canvas.getContext('2d')!;
  const W = (canvas.width = canvas.clientWidth * 2 || 900);
  const H = (canvas.height = canvas.clientHeight * 2 || 340);
  const sc = Math.min(W / map.width, H / map.height);
  const ox = (W - map.width * sc) / 2;
  const oy = (H - map.height * sc) / 2;
  ctx.fillStyle = '#24496a';
  ctx.fillRect(0, 0, W, H);
  for (const c of map.cells) {
    if (!c.land) continue;
    const o = owners(c.id);
    ctx.beginPath();
    for (let i = 0; i < c.poly.length; i += 2) {
      const x = ox + c.poly[i] * sc;
      const y = oy + c.poly[i + 1] * sc;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.closePath();
    ctx.fillStyle = o >= 0 ? colors(o) : '#777';
    ctx.globalAlpha = selected < 0 || o === selected ? (taken.has(o) && o !== selected ? 0.35 : 1) : 0.45;
    ctx.fill();
    ctx.globalAlpha = 1;
  }
  for (const cap of capitals) {
    const c = map.cells[cap];
    ctx.fillStyle = '#ffd54a';
    ctx.strokeStyle = '#000';
    ctx.beginPath();
    ctx.arc(ox + c.x * sc, oy + c.y * sc, capitals.length > 30 ? 3 : 6, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }
}

function previewCellAt(canvas: HTMLCanvasElement, map: MapData, e: MouseEvent): number {
  const r = canvas.getBoundingClientRect();
  const W = canvas.width;
  const H = canvas.height;
  const sc = Math.min(W / map.width, H / map.height);
  const ox = (W - map.width * sc) / 2;
  const oy = (H - map.height * sc) / 2;
  const x = ((e.clientX - r.left) * (W / r.width) - ox) / sc;
  const y = ((e.clientY - r.top) * (H / r.height) - oy) / sc;
  let best = -1;
  let bd = Infinity;
  for (const c of map.cells) {
    const d = (c.x - x) ** 2 + (c.y - y) ** 2;
    if (d < bd) ((bd = d), (best = c.id));
  }
  return best;
}

function doctrinePicker(enabled = true): { el: HTMLElement; value: () => DoctrineId } {
  const sel = h('select', null, ...DOCTRINE_IDS.map((d) => h('option', { value: d }, DOCTRINES[d].name))) as HTMLSelectElement;
  const desc = h('span', { class: 'small muted' }, DOCTRINES[sel.value as DoctrineId].summary);
  sel.addEventListener('change', () => (desc.textContent = DOCTRINES[sel.value as DoctrineId].summary));
  return { el: enabled ? h('div', { class: 'row', style: 'margin-top:10px' }, h('b', null, 'Doctrine:'), sel, desc) : h('span'), value: () => sel.value as DoctrineId };
}

interface PickItem {
  id: number;
  name: string;
  color: string;
  info: string;
  ok: boolean;
}

function nationPicker(items: () => PickItem[], onPick: (id: number) => void): { el: HTMLElement; render: (selected: number) => void } {
  const filter = h('input', { placeholder: 'Search countries…', class: 'filter' }) as HTMLInputElement;
  const list = h('div', { class: 'nation-list' });
  let sel = -1;
  const render = (selected: number) => {
    sel = selected;
    clear(list);
    const q = filter.value.trim().toLowerCase();
    for (const n of items()) {
      if (q && !n.name.toLowerCase().includes(q)) continue;
      list.append(
        h(
          'button',
          { class: 'nation-pick' + (sel === n.id ? ' sel' : '') + (n.ok ? '' : ' taken'), disabled: !n.ok, onclick: () => n.ok && onPick(n.id) },
          h('div', { class: 'row' }, swatch(n.color), h('b', null, n.name)),
          h('div', { class: 'small muted' }, n.info),
        ),
      );
    }
  };
  filter.addEventListener('input', () => render(sel));
  return { el: h('div', null, filter, list), render };
}

function pickNationScreen(st: GameState): void {
  let selected = -1;
  const doctrine = doctrinePicker(st.settings.features.doctrines);
  const canvas = h('canvas', { class: 'preview' }) as HTMLCanvasElement;
  const startBtn = h('button', { class: 'primary', disabled: true }, 'Start game') as HTMLButtonElement;
  const picker = nationPicker(
    () =>
      st.nations.map((n) => ({
        id: n.id,
        name: n.name,
        color: n.color,
        ok: true,
        info: `${provinceCount(st, n.id)} provinces · ★${nationStars(st, n.id)} · capital ${st.map.cells[n.capital].name}${st.map.cells[n.capital].coastal ? ' (coastal)' : ''}`,
      })),
    (id) => ((selected = id), render()),
  );
  const render = () => {
    drawPreview(canvas, st.map, (id) => st.provinces[id]?.owner ?? -1, (n) => st.nations[n].color, st.nations.map((n) => n.capital), selected);
    picker.render(selected);
    startBtn.disabled = selected < 0;
  };
  canvas.addEventListener('click', (e) => {
    const o = st.provinces[previewCellAt(canvas, st.map, e)]?.owner;
    if (o !== undefined && o >= 0) ((selected = o), render());
  });
  startBtn.onclick = () => {
    if (selected < 0) return;
    const nat = st.nations[selected];
    nat.ai = false;
    nat.passive = false;
    nat.player = localStorage.getItem(NAME_KEY) || 'Commander';
    if (st.settings.features.doctrines) nat.doctrine = doctrine.value();
    deleteSave();
    const sess = new LocalSession(st, selected);
    sess.save();
    startApp(sess);
  };
  show(
    h(
      'div',
      null,
      header(),
      h('div', { class: 'card' }, h('h3', null, 'Choose your country'), canvas, h('div', { style: 'margin-top:10px' }, picker.el), doctrine.el),
      h('div', { class: 'card' }, h('h3', null, 'Match rules'), rulesSummary(st.settings, totalStars(st))),
      h('div', { class: 'row sticky-actions' }, h('button', { onclick: newGameScreen }, '← Back'), startBtn),
    ),
  );
  requestAnimationFrame(render);
}

// ---------------------------------------------------------------------------
// Multiplayer

interface LobbyGame {
  id: string;
  name: string;
  status: 'lobby' | 'running' | 'finished';
  day: number;
  nations: number;
  humans: number;
  playerCap: number;
  speed: SpeedPreset;
  scenario: string;
  mode: string;
}

interface StoredToken {
  token: string;
  nation: number;
  name: string;
  gameName: string;
  host?: string;
}

function tokens(): Record<string, StoredToken> {
  try {
    return JSON.parse(localStorage.getItem(TOKENS_KEY) || '{}');
  } catch {
    return {};
  }
}

function saveToken(gameId: string, t: StoredToken): void {
  const all = tokens();
  all[gameId] = { ...all[gameId], ...t };
  localStorage.setItem(TOKENS_KEY, JSON.stringify(all));
}

function forgetToken(gameId: string): void {
  const all = tokens();
  delete all[gameId];
  localStorage.setItem(TOKENS_KEY, JSON.stringify(all));
}

function apiBase(): string {
  return (import.meta.env.VITE_SERVER_URL as string | undefined) ?? '';
}

function wsUrl(): string {
  const base = apiBase();
  if (base) return base.replace(/^http/, 'ws') + '/ws';
  return `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`;
}

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const r = await fetch(apiBase() + path, { ...init, headers: { 'content-type': 'application/json' } });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(body.error || `Request failed (${r.status})`);
  return body as T;
}

function playerName(): string {
  return (localStorage.getItem(NAME_KEY) || '').trim() || 'Commander';
}

async function lobbyScreen(): Promise<void> {
  const nameInput = h('input', { value: localStorage.getItem(NAME_KEY) || '', placeholder: 'Your commander name', maxlength: 20, autocomplete: 'nickname' }) as HTMLInputElement;
  nameInput.addEventListener('change', () => localStorage.setItem(NAME_KEY, nameInput.value.trim().slice(0, 20)));
  const listEl = h('div', null, h('div', { class: 'muted' }, 'Loading games…'));
  const mine = tokens();
  const form = settingsForm(true);
  const gName = h('input', { placeholder: 'Match name', maxlength: 40, value: 'World War' }) as HTMLInputElement;
  const err = h('div', { class: 'bad small' });
  const createCard = h(
    'div',
    { class: 'card' },
    h('h3', null, 'Host a match'),
    h('div', { class: 'form-grid' }, h('label', null, 'Name'), gName),
    form.el,
    err,
    h(
      'button',
      {
        class: 'primary',
        style: 'margin-top:10px',
        onclick: async () => {
          err.textContent = '';
          try {
            localStorage.setItem(NAME_KEY, nameInput.value.trim().slice(0, 20));
            const r = await api<{ id: string; hostToken: string }>('/api/games', { method: 'POST', body: JSON.stringify({ ...form.read(), name: gName.value }) });
            saveToken(r.id, { token: '', nation: -1, name: '', gameName: gName.value, host: r.hostToken });
            gameLobby(r.id);
          } catch (e) {
            err.textContent = (e as Error).message;
          }
        },
      },
      'Create lobby',
    ),
  );
  show(
    h(
      'div',
      null,
      header(),
      h('div', { class: 'card' }, h('div', { class: 'form-grid' }, h('label', null, 'Commander name'), nameInput)),
      Object.keys(mine).length
        ? h(
            'div',
            { class: 'card' },
            h('h3', null, 'Your matches'),
            ...Object.entries(mine).map(([id, t]) =>
              h(
                'div',
                { class: 'spread', style: 'margin:4px 0' },
                h('span', null, `${t.gameName}${t.name ? ' — ' + t.name : ''}`),
                h('span', { class: 'row' }, h('button', { class: 'primary small', onclick: () => gameLobby(id) }, 'Open'), h('button', { class: 'small', onclick: () => (forgetToken(id), lobbyScreen()) }, 'Forget')),
              ),
            ),
          )
        : null,
      h('div', { class: 'card' }, h('div', { class: 'spread' }, h('h3', null, 'Open matches'), h('button', { class: 'small', onclick: () => lobbyScreen() }, 'Refresh')), listEl),
      createCard,
      h('button', { onclick: mainMenu }, '← Back'),
    ),
  );
  try {
    const games = await api<LobbyGame[]>('/api/games');
    clear(listEl);
    if (!games.length) listEl.append(h('div', { class: 'muted' }, 'No matches yet — host one below.'));
    for (const g of games) {
      listEl.append(
        h(
          'div',
          { class: 'game-row' },
          h('div', null, h('b', null, g.name), h('div', { class: 'small muted' }, `${SCENARIO_BY_ID[g.scenario]?.name ?? g.scenario} · ${SPEED_NAMES[g.speed] ?? g.speed} · ${g.mode}`)),
          h('div', { class: 'small' }, g.status === 'lobby' ? 'In lobby' : g.status === 'finished' ? 'Finished' : `Day ${g.day}`, h('div', { class: 'muted' }, `${g.humans}/${g.playerCap} players`)),
          h('div', { class: 'row' }, h('button', { class: 'small primary', disabled: g.status === 'finished', onclick: () => gameLobby(g.id) }, g.status === 'lobby' ? 'Join lobby' : 'Join'), h('button', { class: 'small', onclick: () => connect({ type: 'spectate', gameId: g.id }) }, 'Watch')),
        ),
      );
    }
  } catch (e) {
    clear(listEl);
    listEl.append(h('div', { class: 'bad' }, `Multiplayer server unavailable: ${(e as Error).message}. Single-player works offline.`));
  }
}

interface GameInfo {
  id: string;
  name: string;
  status: 'lobby' | 'running' | 'finished';
  day: number;
  settings: GameSettings;
  totalStars: number;
  players: { nation: number; name: string }[];
  nations: { id: number; name: string; color: string; taken: boolean; provinces: number; stars: number; alive: boolean; capital: number }[];
}

/** Waiting room: review settings, claim a country, host starts the match. */
async function gameLobby(gameId: string): Promise<void> {
  let info: GameInfo;
  let map: MapData;
  let owners: number[];
  try {
    [info, { map, owners }] = await Promise.all([api<GameInfo>(`/api/games/${gameId}`), api<{ map: MapData; owners: number[] }>(`/api/games/${gameId}/map`)]);
  } catch (e) {
    alert((e as Error).message);
    return lobbyScreen();
  }
  const tk = tokens()[gameId];
  if (tk?.token && info.status === 'running') return connect({ type: 'rejoin', gameId, token: tk.token });
  let selected = -1;
  const doctrine = doctrinePicker(info.settings.features.doctrines);
  const canvas = h('canvas', { class: 'preview' }) as HTMLCanvasElement;
  const status = h('div', { class: 'small' });
  const claimBtn = h('button', { class: 'primary', disabled: true }, 'Claim country') as HTMLButtonElement;
  const startBtn = h('button', { class: 'primary' }, 'Start match') as HTMLButtonElement;
  const players = h('div', { class: 'small' });
  const picker = nationPicker(
    () => info.nations.map((n) => ({ id: n.id, name: n.name, color: n.color, ok: !n.taken && n.alive, info: `${n.provinces} provinces · ★${n.stars}${n.taken ? ' · taken' : ''}${n.alive ? '' : ' · eliminated'}` })),
    (id) => ((selected = id), render()),
  );
  const render = () => {
    const taken = new Set(info.nations.filter((n) => n.taken).map((n) => n.id));
    drawPreview(canvas, map, (id) => owners[id], (n) => info.nations[n]?.color ?? '#777', info.nations.filter((n) => n.alive).map((n) => n.capital), selected, taken);
    const mineTk = tokens()[gameId];
    claimBtn.disabled = selected < 0 || !!mineTk?.token;
    claimBtn.textContent = mineTk?.token ? `You command ${info.nations[mineTk.nation]?.name}` : 'Claim country';
    picker.render(selected);
    status.textContent = info.status === 'lobby' ? `Waiting for the host to start · ${info.players.length}/${info.settings.playerCap} players` : info.status === 'running' ? `Match in progress (day ${info.day})` : 'Match finished';
    players.replaceChildren(...info.players.map((p) => h('div', null, swatch(info.nations[p.nation]?.color ?? '#777'), ` ${p.name} — ${info.nations[p.nation]?.name}`)));
    startBtn.style.display = mineTk?.host && info.status === 'lobby' ? '' : 'none';
  };
  canvas.addEventListener('click', (e) => {
    const o = owners[previewCellAt(canvas, map, e)];
    const n = info.nations[o];
    if (n && !n.taken && n.alive) ((selected = o), render());
  });
  claimBtn.onclick = async () => {
    try {
      const r = await api<{ token: string; nation: number }>(`/api/games/${gameId}/claim`, { method: 'POST', body: JSON.stringify({ nation: selected, name: playerName(), doctrine: doctrine.value() }) });
      saveToken(gameId, { token: r.token, nation: r.nation, name: info.nations[r.nation].name, gameName: info.name });
      info = await api<GameInfo>(`/api/games/${gameId}`);
      if (info.status === 'running') return connect({ type: 'rejoin', gameId, token: r.token });
      render();
    } catch (e) {
      alert((e as Error).message);
    }
  };
  startBtn.onclick = async () => {
    try {
      await api(`/api/games/${gameId}/start`, { method: 'POST', body: JSON.stringify({ hostToken: tokens()[gameId]?.host }) });
    } catch (e) {
      alert((e as Error).message);
    }
  };
  show(
    h(
      'div',
      null,
      header(),
      h('div', { class: 'card' }, h('h3', null, info.name), status, canvas, h('div', { style: 'margin-top:10px' }, picker.el), doctrine.el),
      h('div', { class: 'card' }, h('h3', null, 'Match rules'), rulesSummary(info.settings, info.totalStars)),
      h('div', { class: 'card' }, h('h3', null, 'Players'), players),
      h('div', { class: 'row sticky-actions' }, h('button', { onclick: () => lobbyScreen() }, '← Back'), claimBtn, startBtn),
    ),
  );
  requestAnimationFrame(render);
  pollTimer = window.setInterval(async () => {
    try {
      info = await api<GameInfo>(`/api/games/${gameId}`);
      const t = tokens()[gameId];
      if (info.status === 'running' && t?.token) return connect({ type: 'rejoin', gameId, token: t.token });
      render();
    } catch {
      /* transient */
    }
  }, 2000);
}

function openSocket(hello: Record<string, unknown>): Promise<{ ws: WebSocket; msg: ServerHello }> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl());
    const timer = setTimeout(() => {
      ws.close();
      reject(new Error('Connection timed out'));
    }, 60000);
    ws.onopen = () => ws.send(JSON.stringify(hello));
    ws.onerror = () => {
      clearTimeout(timer);
      reject(new Error('Could not connect to the server'));
    };
    ws.onmessage = (ev) => {
      let msg: { type: string; message?: string };
      try {
        msg = JSON.parse(String(ev.data));
      } catch {
        return;
      }
      if (msg.type === 'joined') {
        clearTimeout(timer);
        ws.onmessage = null;
        ws.onerror = null;
        resolve({ ws, msg: msg as unknown as ServerHello });
      } else if (msg.type === 'error') {
        clearTimeout(timer);
        ws.close();
        reject(new Error(msg.message || 'Server error'));
      }
    };
  });
}

export function stateFromSnapshot(map: MapData, snap: Snapshot): GameState {
  // Matrices, nations and armies are filled in by applySnapshot().
  return {
    version: 2,
    matchId: snap.matchId,
    settings: snap.settings!,
    map,
    tick: snap.tick,
    rng: 0,
    nextId: 0,
    provinces: map.cells.map(() => null),
    nations: [],
    armies: [],
    relations: [],
    rightOfWay: [],
    sharedVision: [],
    nap: [],
    coalitions: [],
    proposals: [],
    events: [],
    fx: [],
    chat: [],
    market: snap.market,
    over: snap.over,
    winner: snap.winner,
    warSince: [],
    cmdSeen: {},
    reports: [],
  };
}

async function connect(hello: Record<string, unknown>): Promise<void> {
  if (connecting) return;
  connecting = true;
  window.clearInterval(pollTimer);
  let res: { ws: WebSocket; msg: ServerHello };
  let map: MapData;
  try {
    // Fetch the static map over HTTP first (compressed: ~5x smaller), so the join message stays small.
    // If that fetch fails, fall back to having the server embed the map in the join message.
    const gameId = String(hello.gameId);
    const viaHttp = await api<{ map: MapData }>(`/api/games/${encodeURIComponent(gameId)}/map`).then((r) => r.map, () => null);
    res = await openSocket(viaHttp ? { ...hello, noMap: true } : hello);
    const m = viaHttp ?? res.msg.map;
    if (!m) throw new Error('The server did not send the map');
    map = m;
  } catch (e) {
    connecting = false;
    alert((e as Error).message);
    if (/Unknown player/i.test((e as Error).message) && typeof hello.gameId === 'string') forgetToken(hello.gameId);
    return lobbyScreen();
  }
  connecting = false;
  const { ws, msg } = res;
  const state = stateFromSnapshot(map, msg.snapshot);
  // Reconnects only need a fresh snapshot; the map never changes.
  const rejoin = msg.token ? { type: 'rejoin', gameId: msg.gameId, token: msg.token, noMap: true } : { type: 'spectate', gameId: msg.gameId, noMap: true };
  const session = new RemoteSession(ws, state, msg.nation, async () => {
    const r = await openSocket(rejoin);
    return { ws: r.ws, snapshot: r.msg.snapshot, tps: r.msg.tps };
  });
  session.applyInitial(msg.snapshot, msg.tps);
  startApp(session);
}

export function currentApp(): GameApp | null {
  return app;
}
