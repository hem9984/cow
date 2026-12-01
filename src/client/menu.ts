import { createGame } from '../sim/setup';
import { DOCTRINES, DOCTRINE_IDS, type DoctrineId } from '../sim/data/doctrines';
import type { Difficulty, GameSettings, GameState, MapData } from '../sim/types';
import { nationVP, provinceCount } from '../sim/util';
import type { Snapshot } from '../sim/view';
import { GameApp } from './app';
import { clear, h } from './dom';
import { deleteSave, LocalSession, loadSaveMeta, RemoteSession, type ServerHello } from './session';
import { helpWindow } from './ui/windows';
import { swatch } from './ui/common';

const TITLE = 'IRON FRONT 24';
const NAME_KEY = 'ironfront24.playerName';
const TOKENS_KEY = 'ironfront24.tokens';

let screen: HTMLElement | null = null;
let app: GameApp | null = null;
let connecting = false;

function show(el: HTMLElement): void {
  screen?.remove();
  screen = h('div', { class: 'screen' }, h('div', { class: 'wrap' }, el));
  document.body.append(screen);
}

function header(): HTMLElement {
  return h('div', null, h('h1', { class: 'title' }, TITLE), h('div', { class: 'subtitle' }, 'Real-time world war grand strategy — one full war in 24 hours.'));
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
        meta
          ? h(
              'button',
              { class: 'primary', onclick: continueGame },
              `Continue: ${meta.nation} (day ${meta.day})`,
              h('div', { class: 'small muted' }, `saved ${new Date(meta.savedAt).toLocaleString()}`),
            )
          : null,
        h('button', { class: meta ? '' : 'primary', onclick: newGameScreen }, 'New single-player game'),
        h('button', { onclick: lobbyScreen }, 'Multiplayer'),
        h('button', { onclick: () => helpScreen() }, 'How to play'),
      ),
      h(
        'div',
        { class: 'card small muted' },
        'Command a nation in a procedurally generated world. Build an economy, research weapons, forge coalitions and conquer victory points before the 24 days run out. ',
        'Single-player games pause when you close the tab and can be sped up; multiplayer games run on the server in real time.',
      ),
    ),
  );
}

function helpScreen(): void {
  show(h('div', null, header(), h('div', { class: 'card' }, helpWindow()), h('button', { onclick: mainMenu }, '← Back')));
}

function continueGame(): void {
  const sess = LocalSession.load();
  if (!sess) {
    alert('The saved game could not be loaded.');
    deleteSave();
    mainMenu();
    return;
  }
  startApp(sess);
}

function startApp(session: LocalSession | RemoteSession): void {
  app?.dispose();
  screen?.remove();
  screen = null;
  app = new GameApp(session, () => mainMenu());
  // Test/debug hook.
  if (import.meta.env.DEV || location.search.includes('debug')) (window as unknown as { __app: GameApp }).__app = app;
}

// ---------------------------------------------------------------------------
// Single-player setup

function newGameScreen(): void {
  const nations = h('select', null, ...[4, 6, 8, 10, 12].map((n) => h('option', { value: n }, `${n} nations`))) as HTMLSelectElement;
  nations.value = '8';
  const size = h('select', null, h('option', { value: 'small' }, 'Small'), h('option', { value: 'medium' }, 'Medium'), h('option', { value: 'large' }, 'Large')) as HTMLSelectElement;
  size.value = 'medium';
  const diff = h('select', null, h('option', { value: 'easy' }, 'Easy'), h('option', { value: 'normal' }, 'Normal'), h('option', { value: 'hard' }, 'Hard')) as HTMLSelectElement;
  diff.value = 'normal';
  const share = h('select', null, ...[0.5, 0.6, 0.7].map((v) => h('option', { value: v }, `${v * 100}% of VP`))) as HTMLSelectElement;
  share.value = '0.6';
  const days = h('select', null, h('option', { value: 24 }, '24 days (standard, 24 h at 1×)'), h('option', { value: 12 }, '12 days (short)'), h('option', { value: 6 }, '6 days (skirmish)')) as HTMLSelectElement;
  const seed = h('input', { type: 'number', value: Math.floor(Math.random() * 1e6) }) as HTMLInputElement;
  show(
    h(
      'div',
      null,
      header(),
      h(
        'div',
        { class: 'card' },
        h('h3', null, 'New single-player game'),
        h(
          'div',
          { class: 'form-grid' },
          h('label', null, 'Nations'),
          nations,
          h('label', null, 'Map size'),
          size,
          h('label', null, 'AI difficulty'),
          diff,
          h('label', null, 'Victory target'),
          share,
          h('label', null, 'Game length'),
          days,
          h('label', null, 'Map seed'),
          seed,
        ),
        h(
          'div',
          { class: 'row', style: 'margin-top:14px' },
          h('button', { onclick: mainMenu }, '← Back'),
          h(
            'button',
            {
              class: 'primary',
              onclick: () => {
                const settings: Partial<GameSettings> = {
                  name: 'Single-player',
                  seed: Math.abs(Math.floor(Number(seed.value) || 1)),
                  nations: Number(nations.value),
                  mapSize: size.value as GameSettings['mapSize'],
                  difficulty: diff.value as Difficulty,
                  victoryShare: Number(share.value),
                  days: Number(days.value),
                };
                const st = createGame(settings);
                pickNationScreen(st);
              },
            },
            'Generate world →',
          ),
        ),
      ),
    ),
  );
}

function drawPreview(canvas: HTMLCanvasElement, map: MapData, owners: (n: number) => number, colors: (n: number) => string, capitals: number[], selected: number): void {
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
    ctx.globalAlpha = selected < 0 || o === selected ? 1 : 0.55;
    ctx.fill();
    ctx.globalAlpha = 1;
  }
  for (const cap of capitals) {
    const c = map.cells[cap];
    ctx.fillStyle = '#ffd54a';
    ctx.strokeStyle = '#000';
    ctx.beginPath();
    ctx.arc(ox + c.x * sc, oy + c.y * sc, 6, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }
  canvas.onclick = null;
  void H;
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
    if (d < bd) {
      bd = d;
      best = c.id;
    }
  }
  return best;
}

function doctrinePicker(): { el: HTMLElement; value: () => DoctrineId } {
  const sel = h('select', null, ...DOCTRINE_IDS.map((d) => h('option', { value: d }, DOCTRINES[d].name))) as HTMLSelectElement;
  const desc = h('span', { class: 'small muted' }, DOCTRINES[sel.value as DoctrineId].summary);
  sel.addEventListener('change', () => (desc.textContent = DOCTRINES[sel.value as DoctrineId].summary));
  return { el: h('div', { class: 'row', style: 'margin-top:10px' }, h('b', null, 'Doctrine:'), sel, desc), value: () => sel.value as DoctrineId };
}

function pickNationScreen(st: GameState): void {
  let selected = -1;
  const doctrine = doctrinePicker();
  const canvas = h('canvas', { class: 'preview' }) as HTMLCanvasElement;
  const list = h('div', { class: 'nation-list' });
  const startBtn = h('button', { class: 'primary', disabled: true }, 'Start game') as HTMLButtonElement;
  const render = () => {
    drawPreview(canvas, st.map, (id) => st.provinces[id]?.owner ?? -1, (n) => st.nations[n].color, st.nations.map((n) => n.capital), selected);
    clear(list);
    for (const n of st.nations) {
      const coastal = st.map.cells[n.capital].coastal;
      list.append(
        h(
          'div',
          { class: 'nation-pick' + (selected === n.id ? ' sel' : ''), onclick: () => ((selected = n.id), render()) },
          h('div', { class: 'row' }, swatch(n.color), h('b', null, n.name)),
          h('div', { class: 'small muted' }, `${provinceCount(st, n.id)} provinces · ${nationVP(st, n.id)} VP · capital ${st.map.cells[n.capital].name}${coastal ? ' (coastal)' : ''}`),
        ),
      );
    }
    startBtn.disabled = selected < 0;
  };
  canvas.addEventListener('click', (e) => {
    const c = previewCellAt(canvas, st.map, e);
    const o = st.provinces[c]?.owner;
    if (o !== undefined && o >= 0) {
      selected = o;
      render();
    }
  });
  startBtn.onclick = () => {
    if (selected < 0) return;
    const nat = st.nations[selected];
    nat.ai = false;
    nat.player = localStorage.getItem(NAME_KEY) || 'Commander';
    nat.doctrine = doctrine.value();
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
      h('div', { class: 'card' }, h('h3', null, 'Choose your nation'), canvas, h('div', { style: 'margin-top:10px' }, list), doctrine.el),
      h('div', { class: 'row' }, h('button', { onclick: newGameScreen }, '← Back'), startBtn),
    ),
  );
  requestAnimationFrame(render);
}

// ---------------------------------------------------------------------------
// Multiplayer

interface LobbyGame {
  id: string;
  name: string;
  day: number;
  nations: number;
  humans: number;
  maxHumans: number;
  over: boolean;
  mapSize: string;
  difficulty: string;
}

interface StoredToken {
  token: string;
  nation: number;
  name: string;
  gameName: string;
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
  all[gameId] = t;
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

async function lobbyScreen(): Promise<void> {
  const nameInput = h('input', { value: localStorage.getItem(NAME_KEY) || '', placeholder: 'Your commander name', maxlength: 20 }) as HTMLInputElement;
  nameInput.addEventListener('change', () => localStorage.setItem(NAME_KEY, nameInput.value.trim().slice(0, 20)));
  const listEl = h('div', null, h('div', { class: 'muted' }, 'Loading games…'));
  const mine = tokens();
  const createCard = h('div', { class: 'card' });
  const gName = h('input', { placeholder: 'Game name', maxlength: 40, value: 'World War' }) as HTMLInputElement;
  const gNations = h('select', null, ...[4, 6, 8, 10, 12].map((n) => h('option', { value: n }, `${n}`))) as HTMLSelectElement;
  gNations.value = '10';
  const gSize = h('select', null, h('option', { value: 'small' }, 'Small'), h('option', { value: 'medium' }, 'Medium'), h('option', { value: 'large' }, 'Large')) as HTMLSelectElement;
  gSize.value = 'medium';
  const gDiff = h('select', null, h('option', { value: 'easy' }, 'Easy AI'), h('option', { value: 'normal' }, 'Normal AI'), h('option', { value: 'hard' }, 'Hard AI')) as HTMLSelectElement;
  gDiff.value = 'normal';
  createCard.append(
    h('h3', null, 'Create a game'),
    h('div', { class: 'form-grid' }, h('label', null, 'Name'), gName, h('label', null, 'Nations'), gNations, h('label', null, 'Map'), gSize, h('label', null, 'AI'), gDiff),
    h(
      'button',
      {
        class: 'primary',
        style: 'margin-top:10px',
        onclick: async () => {
          try {
            const r = await api<{ id: string }>('/api/games', {
              method: 'POST',
              body: JSON.stringify({ name: gName.value, nations: Number(gNations.value), mapSize: gSize.value, difficulty: gDiff.value }),
            });
            joinScreen(r.id);
          } catch (e) {
            alert((e as Error).message);
          }
        },
      },
      'Create game',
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
            h('h3', null, 'Your games'),
            ...Object.entries(mine).map(([id, t]) =>
              h('div', { class: 'spread', style: 'margin:4px 0' }, h('span', null, `${t.gameName} — playing as ${t.name}`), h('button', { class: 'primary small', onclick: () => connect({ type: 'rejoin', gameId: id, token: t.token }) }, 'Rejoin')),
            ),
          )
        : null,
      h('div', { class: 'card' }, h('div', { class: 'spread' }, h('h3', null, 'Open games'), h('button', { class: 'small', onclick: lobbyScreen }, 'Refresh')), listEl),
      createCard,
      h('button', { onclick: mainMenu }, '← Back'),
    ),
  );
  try {
    const games = await api<LobbyGame[]>('/api/games');
    clear(listEl);
    if (!games.length) listEl.append(h('div', { class: 'muted' }, 'No games yet — create one below.'));
    const table = h('table', { style: 'width:100%' });
    for (const g of games) {
      table.append(
        h(
          'tr',
          null,
          h('td', null, h('b', null, g.name), h('div', { class: 'small muted' }, `${g.mapSize} map · ${g.difficulty} AI`)),
          h('td', null, g.over ? 'Finished' : `Day ${g.day}`),
          h('td', null, `${g.humans}/${g.maxHumans} players`),
          h('td', null, h('button', { class: 'small primary', disabled: g.over || g.humans >= g.maxHumans, onclick: () => joinScreen(g.id) }, 'Join'), ' ', h('button', { class: 'small', onclick: () => connect({ type: 'spectate', gameId: g.id }) }, 'Watch')),
        ),
      );
    }
    if (games.length) listEl.append(table);
  } catch (e) {
    clear(listEl);
    listEl.append(h('div', { class: 'bad' }, `Multiplayer server unavailable: ${(e as Error).message}. Single-player works offline.`));
  }
}

interface GameInfo {
  id: string;
  name: string;
  day: number;
  nations: { id: number; name: string; color: string; taken: boolean; provinces: number; vp: number; alive: boolean; capital: number }[];
}

async function joinScreen(gameId: string): Promise<void> {
  let info: GameInfo;
  let map: MapData;
  let owners: number[];
  try {
    [info, { map, owners }] = await Promise.all([api<GameInfo>(`/api/games/${gameId}`), api<{ map: MapData; owners: number[] }>(`/api/games/${gameId}/map`)]);
  } catch (e) {
    alert((e as Error).message);
    return lobbyScreen();
  }
  let selected = -1;
  const doctrine = doctrinePicker();
  const canvas = h('canvas', { class: 'preview' }) as HTMLCanvasElement;
  const list = h('div', { class: 'nation-list' });
  const joinBtn = h('button', { class: 'primary', disabled: true }, 'Join game') as HTMLButtonElement;
  const render = () => {
    drawPreview(canvas, map, (id) => owners[id], (n) => info.nations[n]?.color ?? '#777', info.nations.filter((n) => n.alive).map((n) => n.capital), selected);
    clear(list);
    for (const n of info.nations) {
      const ok = !n.taken && n.alive;
      list.append(
        h(
          'div',
          { class: 'nation-pick' + (selected === n.id ? ' sel' : '') + (ok ? '' : ' taken'), onclick: () => ok && ((selected = n.id), render()) },
          h('div', { class: 'row' }, swatch(n.color), h('b', null, n.name)),
          h('div', { class: 'small muted' }, `${n.provinces} provinces · ${n.vp} VP${n.taken ? ' · taken' : ''}${n.alive ? '' : ' · eliminated'}`),
        ),
      );
    }
    joinBtn.disabled = selected < 0;
  };
  canvas.addEventListener('click', (e) => {
    const c = previewCellAt(canvas, map, e);
    const o = owners[c];
    const n = info.nations[o];
    if (n && !n.taken && n.alive) {
      selected = o;
      render();
    }
  });
  joinBtn.onclick = () => {
    const name = (localStorage.getItem(NAME_KEY) || '').trim() || 'Commander';
    connect({ type: 'join', gameId, nation: selected, name, doctrine: doctrine.value() });
  };
  show(
    h(
      'div',
      null,
      header(),
      h('div', { class: 'card' }, h('h3', null, `${info.name} — day ${info.day}: choose your nation`), canvas, h('div', { style: 'margin-top:10px' }, list), doctrine.el),
      h('div', { class: 'row' }, h('button', { onclick: lobbyScreen }, '← Back'), joinBtn),
    ),
  );
  requestAnimationFrame(render);
}

function openSocket(hello: Record<string, unknown>): Promise<{ ws: WebSocket; msg: ServerHello }> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl());
    const timer = setTimeout(() => {
      ws.close();
      reject(new Error('Connection timed out'));
    }, 15000);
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
  return {
    version: 1,
    settings: snap.settings,
    map,
    tick: snap.tick,
    rng: 0,
    nextId: 0,
    provinces: map.cells.map(() => null),
    nations: snap.nations,
    armies: [],
    relations: snap.relations,
    rightOfWay: snap.rightOfWay,
    sharedVision: snap.sharedVision,
    coalitions: [],
    proposals: [],
    events: [],
    chat: [],
    market: snap.market,
    over: snap.over,
    winner: snap.winner,
    warSince: snap.warSince,
  };
}

async function connect(hello: Record<string, unknown>): Promise<void> {
  if (connecting) return;
  connecting = true;
  let res: { ws: WebSocket; msg: ServerHello };
  try {
    res = await openSocket(hello);
  } catch (e) {
    connecting = false;
    alert((e as Error).message);
    return lobbyScreen();
  }
  connecting = false;
  const { ws, msg } = res;
  if (msg.token) {
    saveToken(msg.gameId, { token: msg.token, nation: msg.nation, name: msg.snapshot.nations[msg.nation]?.name ?? '', gameName: msg.snapshot.settings.name });
  }
  const state = stateFromSnapshot(msg.map, msg.snapshot);
  const rejoin = msg.token ? { type: 'rejoin', gameId: msg.gameId, token: msg.token } : { type: 'spectate', gameId: msg.gameId };
  const session = new RemoteSession(ws, state, msg.nation, async () => {
    const r = await openSocket(rejoin);
    return { ws: r.ws, snapshot: r.msg.snapshot };
  });
  session.applyInitial(msg.snapshot);
  startApp(session);
}

export function currentApp(): GameApp | null {
  return app;
}
