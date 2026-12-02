// Iron Front 24 multiplayer server: serves the built client, a small JSON API
// for the lobby, and a WebSocket endpoint that runs authoritative games.

import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { brotliCompressSync, constants as zlibConstants, gzipSync } from 'node:zlib';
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
  const { data, headers } = encode(res.req, Buffer.from(JSON.stringify(body)), 5);
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers, ...corsHeaders() });
  res.end(data);
}

// Hosts on a slow uplink (a laptop behind a tunnel) are bound by bytes sent, so compress anything sizeable.
// Tunnels such as cloudflared strip WebSocket permessage-deflate, which makes HTTP the place to compress.
type Encoding = 'br' | 'gzip';
function pickEncoding(req: IncomingMessage | undefined): Encoding | null {
  const ae = String(req?.headers['accept-encoding'] ?? '');
  return /\bbr\b/.test(ae) ? 'br' : /\bgzip\b/.test(ae) ? 'gzip' : null;
}
function compress(data: Buffer, enc: Encoding, quality: number): Buffer {
  return enc === 'br' ? brotliCompressSync(data, { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: quality } }) : gzipSync(data, { level: Math.min(9, quality + 1) });
}
function encode(req: IncomingMessage | undefined, data: Buffer, quality: number): { data: Buffer; headers: Record<string, string> } {
  const enc = data.length >= 1024 ? pickEncoding(req) : null;
  if (!enc) return { data, headers: {} };
  return { data: compress(data, enc, quality), headers: { 'content-encoding': enc, vary: 'accept-encoding' } };
}
/** Static files never change while the server runs (a rebuild changes their hashed names), so compress each once. */
const staticCache = new Map<string, Buffer>();

function corsHeaders(): Record<string, string> {
  return CORS_ORIGIN ? { 'access-control-allow-origin': CORS_ORIGIN, 'access-control-allow-headers': 'content-type', 'access-control-allow-methods': 'GET,POST,OPTIONS' } : {};
}

async function readBody(req: IncomingMessage, limit = 8192): Promise<unknown> {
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

const ADMIN_TOKEN = process.env.ADMIN_TOKEN ?? '';
const ACTION_RATE = Number(process.env.ACTION_RATE ?? 30); // lobby actions per IP per minute
const CREATE_RATE = Number(process.env.CREATE_RATE ?? 5); // games created per IP per hour

// Per-IP limit for lobby actions (claims, starts).
const actionLimits = new Map<string, { count: number; reset: number }>();
function allowAction(ip: string): boolean {
  const now = Date.now();
  if (actionLimits.size > 10000) for (const [k, v] of actionLimits) if (v.reset < now) actionLimits.delete(k);
  const e = actionLimits.get(ip);
  if (!e || e.reset < now) {
    actionLimits.set(ip, { count: 1, reset: now + 60_000 });
    return true;
  }
  return ++e.count <= ACTION_RATE;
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
  return e.count <= CREATE_RATE;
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
    let data: Buffer = await readFile(target);
    const ext = extname(target);
    const immutable = target.includes(`${join(STATIC_DIR, 'assets')}`);
    const enc = data.length >= 1024 && /\.(js|css|html|json|svg|map|txt)$/.test(ext) ? pickEncoding(req) : null;
    if (enc) {
      const key = `${enc}:${target}:${data.length}`;
      let z = staticCache.get(key);
      if (!z) staticCache.set(key, (z = compress(data, enc, 11)));
      data = z;
    }
    res.writeHead(200, {
      'content-type': MIME[ext] ?? 'application/octet-stream',
      'cache-control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'same-origin',
      ...(enc ? { 'content-encoding': enc, vary: 'accept-encoding' } : {}),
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
    if (path === '/metrics') {
      if (ADMIN_TOKEN && req.headers.authorization !== `Bearer ${ADMIN_TOKEN}`) return send(res, 401, { error: 'Unauthorized' });
      return send(res, 200, store.metrics());
    }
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
    const m = path.match(/^\/api\/games\/([a-z0-9-]{1,40})(\/(map|claim|start|reports))?$/);
    if (m) {
      const room = store.rooms.get(m[1]);
      if (!room) return send(res, 404, { error: 'Game not found' });
      const sub = m[3];
      if (req.method === 'GET' && !sub) return send(res, 200, room.info());
      if (req.method === 'GET' && sub === 'map') return send(res, 200, room.mapInfo());
      if (req.method === 'GET' && sub === 'reports') {
        if (!ADMIN_TOKEN || req.headers.authorization !== `Bearer ${ADMIN_TOKEN}`) return send(res, 401, { error: 'Unauthorized' });
        return send(res, 200, room.state.reports);
      }
      if (req.method === 'POST' && (sub === 'claim' || sub === 'start')) {
        if (!allowAction(clientIp(req))) return send(res, 429, { error: 'Too many requests, slow down' });
        let body: unknown;
        try {
          body = await readBody(req);
        } catch (e) {
          return send(res, 400, { error: (e as Error).message });
        }
        if (!body || typeof body !== 'object' || Array.isArray(body)) return send(res, 400, { error: 'Invalid request' });
        const b = body as Record<string, unknown>;
        if (sub === 'claim') {
          const r = room.claim(b);
          return 'error' in r ? send(res, 409, r) : send(res, 201, r);
        }
        if (typeof b.hostToken !== 'string' || b.hostToken !== room.hostToken) return send(res, 403, { error: 'Only the host can start the match' });
        if (room.status !== 'lobby') return send(res, 409, { error: 'The match has already started' });
        room.start();
        return send(res, 200, { ok: true });
      }
      return send(res, 405, { error: 'Method not allowed' });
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
      if (msg.type !== 'rejoin' && msg.type !== 'spectate') return;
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
    if (msg.type === 'command') {
      const seq = typeof msg.seq === 'string' ? msg.seq.slice(0, 80) : Number(msg.seq) || 0;
      room.command(clientId, seq, msg.command);
    }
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
    for (const r of store.rooms.values()) if (r.status === 'running') r.checkpoint();
    await store.flushLogs();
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
