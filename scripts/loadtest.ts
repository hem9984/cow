// Load test (spec 13/15): 100 simulated clients on a 100-nation world with
// ~10,000 unit entities. Records server tick latency, bandwidth, failures and
// command queue depth, and checks that no hidden state leaks to clients and no
// balance goes negative.
//
// In-process (default):   npx tsx scripts/loadtest.ts [clients=100] [seconds=60] [units=10000]
// Against a real server:  npx tsx scripts/loadtest.ts --server http://localhost:8787 [clients] [seconds]

import { WebSocket } from 'ws';
import { GameStore, type Room } from '../server/rooms';
import { makeArmy, makeUnit } from '../src/sim/setup';
import { UNITS, UNIT_TYPES } from '../src/sim/data/units';
import { SERVER_TICK_MS } from '../src/sim/constants';
import { RES_KEYS } from '../src/sim/types';
import type { Command, GameState, UnitType } from '../src/sim/types';
import { armyVisible, computeVision, viewers } from '../src/sim/vision';
import type { Snapshot } from '../src/sim/view';

const args = process.argv.slice(2);
const serverIdx = args.indexOf('--server');
const serverUrl = serverIdx >= 0 ? args.splice(serverIdx, 2)[1] : '';
const CLIENTS = Number(args[0] ?? 100);
const SECONDS = Number(args[1] ?? 60);
const UNITS_TARGET = Number(args[2] ?? 10000);

/** Commands a busy human might issue. */
function randomCommand(s: GameState, n: number, rnd: () => number): Command {
  const mine = s.armies.filter((a) => a.owner === n && a.domain === 'land');
  const own = s.provinces.filter((p) => p && p.owner === n) as NonNullable<GameState['provinces'][number]>[];
  const r = rnd();
  if (r < 0.45 && mine.length && own.length) {
    const a = mine[Math.floor(rnd() * mine.length)];
    const p = own[Math.floor(rnd() * own.length)];
    return { type: 'move', armies: [a.id], cell: p.id };
  }
  if (r < 0.65) return { type: 'produce', cell: s.nations[n].capital, unit: 'infantry', count: 1 };
  if (r < 0.75) return { type: 'research', node: 'output@1' };
  if (r < 0.85 && own.length) return { type: 'build', cell: own[Math.floor(rnd() * own.length)].id, building: 'fortifications' };
  if (r < 0.95) return { type: 'chat', to: -1, text: 'load test' };
  return { type: 'stop', armies: mine.slice(0, 1).map((a) => a.id) };
}

function rng(seed: number): () => number {
  let x = seed >>> 0;
  return () => ((x = (Math.imul(x ^ (x >>> 15), 0x2c1b3c6d) + 0x6d2b79f5) >>> 0) / 4294967296);
}

function pct(v: number[], p: number): number {
  const s = [...v].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(s.length * p))] ?? 0;
}

/** Pad the world with extra garrison armies until the unit count reaches the target. */
function padUnits(s: GameState, target: number): void {
  let units = s.armies.reduce((t, a) => t + a.units.length, 0);
  const land = UNIT_TYPES.filter((t) => UNITS[t].domain === 'land');
  let i = 0;
  const provs = s.provinces.filter((p) => p && p.owner >= 0) as NonNullable<GameState['provinces'][number]>[];
  while (units < target) {
    const p = provs[i++ % provs.length];
    const t: UnitType = land[i % land.length];
    makeArmy(s, p.owner, p.id, Array.from({ length: 5 }, () => makeUnit(t)));
    units += 5;
  }
}

class Sink {
  readyState = 1;
  bufferedAmount = 0;
  bytes = 0;
  messages = 0;
  lastSnapshot: Snapshot | null = null;
  send(data: string): void {
    this.bytes += data.length;
    this.messages++;
    if (data.startsWith('{"type":"state"') || data.startsWith('{"type":"joined"')) this.lastSnapshot = JSON.parse(data).snapshot;
  }
}

export interface LoadResult { [k: string]: unknown; leaks: number; negativeBalances: number; failures: number; tickMs: { avg: number; p95: number; max: number; budget: number } }

export async function runLoad(CLIENTS: number, SECONDS: number, UNITS_TARGET: number, quiet = false): Promise<LoadResult> {
  const quietLog = console.log;
  console.log = () => {};
  const store = new GameStore('/tmp/if24-loadtest-' + process.pid, 50);
  await store.loadAll();
  const created = store.create({ scenario: 'world', speed: 'standard', name: 'Load test', seed: 1234 });
  console.log = quietLog;
  if ('error' in created) throw new Error(created.error);
  const room = store.rooms.get(created.id)! as Room;
  const s = room.state;
  padUnits(s, UNITS_TARGET);
  const clients: { id: number; nation: number; ws: Sink }[] = [];
  for (let n = 0; n < CLIENTS && n < s.nations.length; n++) {
    console.log = () => {};
    const t = room.claim({ nation: n, name: `Bot ${n}` });
    console.log = quietLog;
    if ('error' in t) throw new Error(t.error);
    clients.push({ id: -1, nation: n, ws: new Sink() });
  }
  console.log = () => {};
  room.start();
  console.log = quietLog;
  for (const c of clients) {
    const token = [...room.players.entries()].find(([, p]) => p.nation === c.nation)![0];
    const r = room.connect(c.ws as never, { type: 'rejoin', token });
    if ('error' in r) throw new Error(r.error);
    c.id = r.clientId;
  }
  const units = s.armies.reduce((t, a) => t + a.units.length, 0);
  if (!quiet) console.log(`world: ${s.map.cells.length} cells, ${s.nations.length} nations, ${s.armies.length} armies, ${units} units, ${clients.length} clients, tps=${room.tps}`);
  const rnd = rng(99);
  const ticks = Math.round((SECONDS * 1000) / SERVER_TICK_MS);
  const tickMs: number[] = [];
  const bytes0 = clients.reduce((t, c) => t + c.ws.bytes, 0);
  let errors = 0;
  const wall0 = performance.now();
  for (let i = 0; i < ticks; i++) {
    // Each client issues a command roughly every two seconds.
    for (const c of clients) if (rnd() < SERVER_TICK_MS / 2000) room.command(c.id, i, randomCommand(s, c.nation, rnd));
    const t0 = performance.now();
    try {
      room.tick(SERVER_TICK_MS);
    } catch (e) {
      errors++;
      console.error(e);
    }
    tickMs.push(performance.now() - t0);
  }
  const wall = (performance.now() - wall0) / 1000;
  // Leakage check: every army sent to a client must be visible to that client.
  let leaks = 0;
  let checked = 0;
  for (const c of clients) {
    const snap = c.ws.lastSnapshot;
    if (!snap) continue;
    const vis = computeVision(s, c.nation, false);
    const own = new Set(viewers(s, c.nation));
    const byId = new Map(s.armies.map((a) => [a.id, a]));
    for (const id of snap.armyIds) {
      const real = byId.get(id);
      checked++;
      if (real && !armyVisible(s, c.nation, real, vis, own, false)) leaks++;
    }
    for (const a of snap.armies) if (a.owner !== c.nation && !own.has(a.owner) && (a.path.length > 1 || a.waypoints.length || a.base !== -1)) leaks++;
    for (const n of snap.nations) if (n.id !== c.nation && (n.res.money !== 0 || n.research.length)) leaks++;
  }
  let negative = 0;
  for (const n of s.nations) for (const k of RES_KEYS) if (n.res[k] < -1e-6) negative++;
  const bytes = clients.reduce((t, c) => t + c.ws.bytes, 0) - bytes0;
  const m = room.metricsSummary();
  const result = {
        simulatedSeconds: SECONDS,
        wallSeconds: +wall.toFixed(1),
        serverTicks: ticks,
        simTicks: s.tick,
        tickMs: { avg: +(tickMs.reduce((a, b) => a + b, 0) / tickMs.length).toFixed(2), p95: +pct(tickMs, 0.95).toFixed(2), max: +Math.max(...tickMs).toFixed(2), budget: SERVER_TICK_MS },
        bandwidth: { totalMB: +(bytes / 1e6).toFixed(1), perClientKBps: +(bytes / clients.length / SECONDS / 1000).toFixed(2) },
        commands: m.commands,
        rejected: m.rejected,
        maxQueueDepth: m.maxQueue,
        failures: errors + m.errors,
        leakChecks: checked,
        leaks,
        negativeBalances: negative,
        units: s.armies.reduce((t, a) => t + a.units.length, 0),
  };
  return result;
}

async function inProcess(): Promise<void> {
  const r = await runLoad(CLIENTS, SECONDS, UNITS_TARGET);
  console.log(JSON.stringify(r, null, 2));
  if (r.leaks || r.negativeBalances || r.failures) process.exitCode = 1;
}

async function againstServer(): Promise<void> {
  const api = async (path: string, init?: RequestInit) => {
    const r = await fetch(serverUrl + path, { ...init, headers: { 'content-type': 'application/json' } });
    const b = await r.json();
    if (!r.ok) throw new Error(b.error);
    return b;
  };
  const g = await api('/api/games', { method: 'POST', body: JSON.stringify({ scenario: 'world', speed: 'standard', name: 'Load test' }) });
  const tokens: { token: string; nation: number }[] = [];
  for (let n = 0; n < CLIENTS; n++) tokens.push(await api(`/api/games/${g.id}/claim`, { method: 'POST', body: JSON.stringify({ nation: n, name: `Bot ${n}` }) }));
  if (CLIENTS < 100) await api(`/api/games/${g.id}/start`, { method: 'POST', body: JSON.stringify({ hostToken: g.hostToken }) });
  const wsUrl = serverUrl.replace(/^http/, 'ws') + '/ws';
  let bytes = 0;
  let failures = 0;
  const rtt: number[] = [];
  const sockets = await Promise.all(
    tokens.map(
      (t) =>
        new Promise<WebSocket>((resolve, reject) => {
          const ws = new WebSocket(wsUrl);
          const sent = new Map<string, number>();
          ws.on('open', () => ws.send(JSON.stringify({ type: 'rejoin', gameId: g.id, token: t.token })));
          ws.on('message', (d) => {
            bytes += (d as Buffer).length;
            const msg = JSON.parse(String(d));
            if (msg.type === 'joined') resolve(ws);
            if (msg.type === 'result') {
              const s0 = sent.get(String(msg.seq));
              if (s0) rtt.push(performance.now() - s0);
            }
          });
          ws.on('error', (e) => {
            failures++;
            reject(e);
          });
          (ws as unknown as { sent: Map<string, number> }).sent = sent;
        }),
    ),
  );
  const t0 = Date.now();
  let seq = 0;
  while (Date.now() - t0 < SECONDS * 1000) {
    for (const ws of sockets) {
      if (Math.random() < 0.5) {
        const id = String(++seq);
        (ws as unknown as { sent: Map<string, number> }).sent.set(id, performance.now());
        ws.send(JSON.stringify({ type: 'command', seq: id, command: { type: 'chat', to: -1, text: 'ping' } }));
      }
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  const metrics = await fetch(serverUrl + '/metrics', { headers: process.env.ADMIN_TOKEN ? { authorization: `Bearer ${process.env.ADMIN_TOKEN}` } : {} }).then((r) => r.json());
  for (const ws of sockets) ws.close();
  console.log(JSON.stringify({ clients: sockets.length, seconds: SECONDS, perClientKBps: +(bytes / sockets.length / SECONDS / 1000).toFixed(2), commandRttMs: { p50: +pct(rtt, 0.5).toFixed(1), p95: +pct(rtt, 0.95).toFixed(1) }, failures, server: metrics.rooms.find((r: { id: string }) => r.id === g.id) }, null, 2));
}

if (process.argv[1]?.endsWith('loadtest.ts')) {
  (serverUrl ? againstServer() : inProcess()).catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
