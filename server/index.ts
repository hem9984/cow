// Iron Front 24 multiplayer server: serves the built client, a small JSON API
// for the lobby, and a WebSocket endpoint that runs authoritative games.

import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, isAbsolute, join, normalize, relative, resolve } from 'node:path';
import { WebSocketServer, type WebSocket } from 'ws';
import { GameStore, type Room } from './rooms';
import { log } from './log';

const PORT = Number(process.env.PORT ?? 8787);
const STATIC_DIR = resolve(process.env.STATIC_DIR ?? join(process.cwd(), 'dist'));
const DATA_DIR = resolve(process.env.DATA_DIR ?? join(process.cwd(), 'data'));
const MAX_GAMES = Number(process.env.MAX_GAMES ?? 12);
const CORS_ORIGIN = process.env.CORS_ORIGIN ?? '';

const store = new GameStore(DATA_DIR, MAX_GAMES);

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

function send(res: ServerResponse, status: number, body: unknown): void {
  const data = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', ...corsHeaders() });
  res.end(data);
}

function corsHeaders(): Record<string, string> {
  return CORS_ORIGIN ? { 'access-control-allow-origin': CORS_ORIGIN, 'access-control-allow-headers': 'content-type', 'access-control-allow-methods': 'GET,POST,OPTIONS' } : {};
}

async function readBody(req: IncomingMessage, limit = 4096): Promise<unknown> {
  return new Promise((resolveBody, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > limit) {
        reject(new Error('Body too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      try {
        resolveBody(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {});
      } catch {
        reject(new Error('Invalid JSON'));
      }
    });
    req.on('error', reject);
  });
}

const TRUST_PROXY = process.env.TRUST_PROXY === '1';
function clientIp(req: IncomingMessage): string {
  const fwd = req.headers['x-forwarded-for'];
  if (TRUST_PROXY && typeof fwd === 'string' && fwd) return fwd.split(',')[0].trim();
  return req.socket.remoteAddress ?? '?';
}

// Simple per-IP token bucket for game creation.
const createLimits = new Map<string, { count: number; reset: number }>();
function allowCreate(ip: string): boolean {
  const now = Date.now();
  if (createLimits.size > 10000) for (const [k, v] of createLimits) if (v.reset < now) createLimits.delete(k);
  const e = createLimits.get(ip);
  if (!e || e.reset < now) {
    createLimits.set(ip, { count: 1, reset: now + 3600_000 });
    return true;
  }
  e.count++;
  return e.count <= 5;
}

async function serveStatic(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const url = new URL(req.url ?? '/', 'http://x');
  let p: string;
  try {
    p = decodeURIComponent(url.pathname);
  } catch {
    res.writeHead(400).end();
    return;
  }
  if (p.includes('\0') || p.split(/[\\/]/).includes('..')) {
    res.writeHead(403).end();
    return;
  }
  if (p.endsWith('/')) p += 'index.html';
  const file = normalize(join(STATIC_DIR, p));
  const rel = relative(STATIC_DIR, file);
  if (rel.startsWith('..') || isAbsolute(rel)) {
    res.writeHead(403).end();
    return;
  }
  let target = file;
  try {
    const st = await stat(target);
    if (!st.isFile()) throw new Error('not file');
  } catch {
    target = join(STATIC_DIR, 'index.html'); // SPA fallback
  }
  try {
    const data = await readFile(target);
    const ext = extname(target);
    const immutable = target.includes(`${join(STATIC_DIR, 'assets')}`);
    res.writeHead(200, {
      'content-type': MIME[ext] ?? 'application/octet-stream',
      'cache-control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'same-origin',
    });
    res.end(req.method === 'HEAD' ? undefined : data);
  } catch {
    res.writeHead(404, { 'content-type': 'text/plain' }).end('Not found (did you run `npm run build`?)');
  }
}

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? '/', 'http://x');
    const path = url.pathname;
    if (req.method === 'OPTIONS') {
      res.writeHead(204, corsHeaders()).end();
      return;
    }
    if (path === '/healthz') return send(res, 200, { ok: true, games: store.rooms.size });
    if (path === '/api/games' && req.method === 'GET') return send(res, 200, store.list());
    if (path === '/api/games' && req.method === 'POST') {
      if (!allowCreate(clientIp(req))) return send(res, 429, { error: 'Too many games created, try again later' });
      let body: unknown;
      try {
        body = await readBody(req);
      } catch (e) {
        return send(res, 400, { error: (e as Error).message });
      }
      if (!body || typeof body !== 'object' || Array.isArray(body)) return send(res, 400, { error: 'Invalid request' });
      const r = store.create(body as Record<string, unknown>);
      if ('error' in r) return send(res, 400, r);
      return send(res, 201, r);
    }
    const m = path.match(/^\/api\/games\/([a-z0-9-]{1,40})(\/map)?$/);
    if (m && req.method === 'GET') {
      const room = store.rooms.get(m[1]);
      if (!room) return send(res, 404, { error: 'Game not found' });
      return send(res, 200, m[2] ? room.mapInfo() : room.info());
    }
    if (path.startsWith('/api/')) return send(res, 404, { error: 'Not found' });
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405).end();
      return;
    }
    await serveStatic(req, res);
  } catch (e) {
    log('error', 'request failed', { error: String(e) });
    if (!res.headersSent) send(res, 500, { error: 'Internal error' });
  }
});

const wss = new WebSocketServer({ noServer: true, maxPayload: 32 * 1024, perMessageDeflate: { threshold: 1024 } });

server.on('upgrade', (req, socket, head) => {
  const url = new URL(req.url ?? '/', 'http://x');
  if (url.pathname !== '/ws') {
    socket.destroy();
    return;
  }
  wss.handleUpgrade(req, socket, head, (ws) => onConnection(ws, req));
});

function onConnection(ws: WebSocket, req: IncomingMessage): void {
  const ip = clientIp(req);
  let room: Room | null = null;
  let clientId = -1;
  let tokens = 30;
  let lastRefill = Date.now();
  const alive = { v: true };
  ws.on('pong', () => (alive.v = true));
  const ping = setInterval(() => {
    if (!alive.v) {
      ws.terminate();
      return;
    }
    alive.v = false;
    ws.ping();
  }, 30000);

  ws.on('message', (raw) => {
    const now = Date.now();
    tokens = Math.min(30, tokens + ((now - lastRefill) / 1000) * 15);
    lastRefill = now;
    if (tokens < 1) {
      ws.send(JSON.stringify({ type: 'error', message: 'Slow down' }));
      return;
    }
    tokens -= 1;
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(String(raw));
    } catch {
      return;
    }
    if (!msg || typeof msg !== 'object') return;
    if (!room) {
      if (msg.type !== 'join' && msg.type !== 'rejoin' && msg.type !== 'spectate') return;
      const r = store.rooms.get(String(msg.gameId));
      if (!r) {
        ws.send(JSON.stringify({ type: 'error', message: 'Game not found' }));
        return;
      }
      const res = r.connect(ws, msg);
      if ('error' in res) {
        ws.send(JSON.stringify({ type: 'error', message: res.error }));
        return;
      }
      room = r;
      clientId = res.clientId;
      log('info', 'client joined', { game: r.id, ip, nation: res.nation });
      return;
    }
    if (msg.type === 'command') room.command(clientId, Number(msg.seq) || 0, msg.command);
  });
  ws.on('close', () => {
    clearInterval(ping);
    room?.disconnect(clientId);
  });
  ws.on('error', () => ws.terminate());
}

await store.loadAll();
store.start();
server.listen(PORT, () => log('info', `Iron Front 24 server listening on :${PORT}`, { static: STATIC_DIR, data: DATA_DIR }));

let shuttingDown = false;
async function shutdown(sig: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  log('info', `received ${sig}, saving games`);
  try {
    await store.saveAll();
  } finally {
    process.exit(0);
  }
}
process.on('uncaughtException', (e) => {
  log('error', 'uncaught exception', { error: String(e?.stack ?? e) });
  void shutdown('uncaughtException');
});
process.on('unhandledRejection', (e) => log('error', 'unhandled rejection', { error: String(e) }));
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
