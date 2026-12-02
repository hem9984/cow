// Server-side acceptance: lobby, ordered command processing, reconnect and
// crash recovery from snapshot + command log (spec 13/15).
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { GameStore, Room } from '../server/rooms';
import { serializeState } from '../src/sim/setup';
import { buildSnapshot } from '../src/sim/view';
import type { Snapshot } from '../src/sim/view';

class FakeSocket {
  readyState = 1;
  bufferedAmount = 0;
  sent: Record<string, unknown>[] = [];
  send(data: string): void {
    this.sent.push(JSON.parse(data));
  }
  last(type: string): Record<string, unknown> | undefined {
    for (let i = this.sent.length - 1; i >= 0; i--) if (this.sent[i].type === type) return this.sent[i];
    return undefined;
  }
}

let dir = '';
beforeAll(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  dir = mkdtempSync(join(tmpdir(), 'if24-'));
});
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

function newRoom(store: GameStore, body: Record<string, unknown> = {}): Room {
  const r = store.create({ scenario: 'skirmish', speed: 'blitz', seed: 4242, name: 'Test', ...body });
  if ('error' in r) throw new Error(r.error);
  return store.rooms.get(r.id)!;
}

describe('lobby', () => {
  it('validates settings, prevents double country selection and enforces the player cap', () => {
    const store = new GameStore(dir, 10);
    expect('error' in store.create({ scenario: 'nope' })).toBe(true);
    expect('error' in store.create({ scenario: 'duel', mode: 'custom', victory: { starThreshold: 999999 } })).toBe(true);
    const room = newRoom(store);
    expect(room.status).toBe('lobby');
    const a = room.claim({ nation: 0, name: 'Alice' });
    expect('token' in a).toBe(true);
    expect('error' in room.claim({ nation: 0, name: 'Mallory' })).toBe(true);
    // Cannot connect before the host starts.
    expect('error' in room.connect(new FakeSocket() as never, { type: 'rejoin', token: (a as { token: string }).token })).toBe(true);
    room.start();
    expect(room.status).toBe('running');
    const ws = new FakeSocket();
    const c = room.connect(ws as never, { type: 'rejoin', token: (a as { token: string }).token });
    expect('clientId' in c && c.nation).toBe(0);
    expect(ws.last('joined')).toBeTruthy();
    // Unclaimed countries stay AI-controlled; the claimed one is human.
    expect(room.state.nations[0].ai).toBe(false);
    expect(room.state.nations[1].ai).toBe(true);
  });

  it('auto-starts when every player slot is filled', () => {
    const store = new GameStore(dir, 10);
    const room = newRoom(store, { scenario: 'duel', mode: 'custom', nations: 2, playerCap: 2 });
    room.claim({ nation: 0, name: 'A' });
    expect(room.status).toBe('lobby');
    room.claim({ nation: 1, name: 'B' });
    expect(room.status).toBe('running');
  });

  it('omits the static map from the join message when the client asks for noMap', () => {
    const store = new GameStore(dir, 10);
    const room = newRoom(store);
    const t = room.claim({ nation: 0, name: 'A' }) as { token: string };
    room.start();
    const full = new FakeSocket();
    room.connect(full as never, { type: 'rejoin', token: t.token });
    const lean = new FakeSocket();
    room.connect(lean as never, { type: 'rejoin', token: t.token, noMap: true });
    const a = full.last('joined') as { map?: unknown; snapshot: unknown };
    const b = lean.last('joined') as { map?: unknown; snapshot: unknown; nation: number };
    expect(a.map).toEqual(room.mapInfo().map);
    expect(b.map).toBeUndefined();
    expect(b.nation).toBe(0);
    expect(b.snapshot).toBeTruthy();
  });
});

describe('ordered commands', () => {
  it('queues commands until the next tick, answers with stable codes and de-duplicates by id', () => {
    const store = new GameStore(dir, 10);
    const room = newRoom(store);
    const t = room.claim({ nation: 0, name: 'A' }) as { token: string };
    room.start();
    const ws = new FakeSocket();
    const { clientId } = room.connect(ws as never, { type: 'rejoin', token: t.token }) as { clientId: number };
    const cap = room.state.nations[0].capital;
    const money0 = room.state.nations[0].res.money;
    const cmd = { type: 'produce', cell: cap, unit: 'infantry', count: 1, cid: 'dup-1' };
    room.command(clientId, 'a', cmd);
    room.command(clientId, 'b', cmd);
    room.command(clientId, 'c', { type: 'declareWar', target: 0 });
    expect(room.state.nations[0].res.money).toBe(money0); // not applied yet
    room.tick(250);
    const results = ws.sent.filter((m) => m.type === 'result') as { seq: string; result: { ok: boolean; code?: string; duplicate?: boolean } }[];
    expect(results.find((r) => r.seq === 'a')!.result.ok).toBe(true);
    expect(results.find((r) => r.seq === 'b')!.result.duplicate).toBe(true);
    expect(results.find((r) => r.seq === 'c')!.result.code).toBe('self');
    expect(room.state.provinces[cap]!.queue.length).toBe(1);
    // Spectators cannot command.
    const spec = new FakeSocket();
    const sc = room.connect(spec as never, { type: 'spectate' }) as { clientId: number };
    room.command(sc.clientId, 1, { type: 'hireSpy' });
    expect((spec.last('result') as { result: { code: string } }).result.code).toBe('spectator');
  });
});

describe('reconnect and recovery', () => {
  it('disconnect and reconnect restore the same resources, units, orders, timers and fog', () => {
    const store = new GameStore(dir, 10);
    const room = newRoom(store);
    const t = room.claim({ nation: 0, name: 'A' }) as { token: string };
    room.start();
    const ws1 = new FakeSocket();
    const c1 = room.connect(ws1 as never, { type: 'rejoin', token: t.token }) as { clientId: number };
    const s = room.state;
    const army = s.armies.find((a) => a.owner === 0 && a.domain === 'land')!;
    const target = s.provinces.find((p) => p && p.owner === 0 && p.id !== army.cell)!.id;
    room.command(c1.clientId, 1, { type: 'move', armies: [army.id], cell: target });
    room.command(c1.clientId, 2, { type: 'research', node: 'output@1' });
    for (let i = 0; i < 20; i++) room.tick(250);
    const before = buildSnapshot(s, 0, null);
    room.disconnect(c1.clientId);
    const ws2 = new FakeSocket();
    room.connect(ws2 as never, { type: 'rejoin', token: t.token });
    const after = (ws2.last('joined') as { snapshot: Snapshot }).snapshot;
    expect(after.tick).toBe(before.tick);
    expect(after.nations[0].res).toEqual(before.nations[0].res);
    expect(after.nations[0].research).toEqual(before.nations[0].research);
    expect(after.nations[0].explored).toBe(before.nations[0].explored);
    expect(after.visible).toBe(before.visible);
    const mine = (x: Snapshot) => x.armies.filter((a) => a.owner === 0).map((a) => [a.id, a.units.length, a.path, a.order.kind, a.x, a.y]);
    expect(mine(after)).toEqual(mine(before));
    expect(after.provinces.filter((p) => p.owner === 0)).toEqual(before.provinces.filter((p) => p.owner === 0));
  });

  it('restarting the server recovers the identical authoritative state from snapshot + command log', async () => {
    const store = new GameStore(dir, 10);
    const room = newRoom(store, { seed: 777 });
    const t = room.claim({ nation: 0, name: 'A' }) as { token: string };
    room.start();
    const ws = new FakeSocket();
    const { clientId } = room.connect(ws as never, { type: 'rejoin', token: t.token }) as { clientId: number };
    const s = room.state;
    const cap = s.nations[0].capital;
    for (let i = 0; i < 40; i++) room.tick(250);
    await store.save(room); // periodic snapshot
    // More activity after the snapshot: only in the command log.
    room.command(clientId, 1, { type: 'produce', cell: cap, unit: 'infantry', count: 2, cid: 'p1' });
    room.command(clientId, 2, { type: 'build', cell: cap, building: 'bunker', cid: 'p2' });
    for (let i = 0; i < 30; i++) room.tick(250);
    const army = s.armies.find((a) => a.owner === 0 && a.domain === 'land')!;
    room.command(clientId, 3, { type: 'move', armies: [army.id], cell: s.map.cells[cap].neighbors.find((n) => s.provinces[n]?.owner === 0)!, cid: 'p3' });
    for (let i = 0; i < 25; i++) room.tick(250);
    room.checkpoint();
    await store.flushLogs();
    const expected = serializeState(s);
    const tick = s.tick;
    // "Crash": a fresh store loads the snapshot and replays the log.
    const recovered = new GameStore(dir, 10);
    await recovered.loadAll();
    const r2 = recovered.rooms.get(room.id)!;
    expect(r2.state.tick).toBe(tick);
    expect(serializeState(r2.state)).toBe(expected);
    expect(r2.players.size).toBe(1);
    expect(r2.status).toBe('running');
    // A duplicate of an already-applied command is still recognised after recovery.
    const ws2 = new FakeSocket();
    const c2 = r2.connect(ws2 as never, { type: 'rejoin', token: t.token }) as { clientId: number };
    const money = r2.state.nations[0].res.money;
    r2.command(c2.clientId, 9, { type: 'produce', cell: cap, unit: 'infantry', count: 2, cid: 'p1' });
    r2.tick(250);
    expect((ws2.last('result') as { result: { duplicate: boolean } }).result.duplicate).toBe(true);
    expect(r2.state.nations[0].res.money).toBeGreaterThanOrEqual(money);
  });
});
