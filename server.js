'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const game = require('./game');

const PUBLIC_DIR = path.join(__dirname, 'public');
const STATIC = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/index.html': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
};

function sendJson(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (chunk) => {
      data += chunk;
      if (data.length > 10_000) {
        reject(new game.GameError('Pedido demasiado grande', 413));
        req.destroy();
      }
    });
    req.on('end', () => {
      try {
        resolve(data ? JSON.parse(data) : {});
      } catch {
        reject(new game.GameError('JSON inválido', 400));
      }
    });
    req.on('error', reject);
  });
}

function broadcast(room) {
  for (const p of room.players) {
    const payload = `data: ${JSON.stringify(game.viewFor(room, p))}\n\n`;
    for (const res of p.clients) res.write(payload);
  }
}

function requireSeat(body) {
  const room = game.getRoom(body.code);
  if (!room) throw new game.GameError('La partida ya no existe', 404);
  const player = game.getPlayer(room, body.playerId);
  if (!player) throw new game.GameError('No sos parte de esta partida', 403);
  return { room, player };
}

function handleEvents(req, res, url) {
  const room = game.getRoom(url.searchParams.get('code'));
  const player = room && game.getPlayer(room, url.searchParams.get('playerId'));
  if (!room || !player) return sendJson(res, 404, { error: 'La partida ya no existe' });

  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write('retry: 2000\n\n');
  player.clients.add(res);
  broadcast(room);

  const ping = setInterval(() => res.write(': ping\n\n'), 20_000);
  req.on('close', () => {
    clearInterval(ping);
    player.clients.delete(res);
    broadcast(room);
  });
}

async function handleApi(req, res, url) {
  const body = await readBody(req);
  switch (url.pathname) {
    case '/api/create': {
      const { room, player } = game.createRoom(body.name);
      return sendJson(res, 200, { code: room.code, playerId: player.id });
    }
    case '/api/join': {
      const { room, player } = game.joinRoom(body.code, body.name);
      broadcast(room);
      return sendJson(res, 200, { code: room.code, playerId: player.id });
    }
    case '/api/guess': {
      const { room, player } = requireSeat(body);
      const hint = game.guess(room, player, body.guess);
      broadcast(room);
      return sendJson(res, 200, { hint });
    }
    case '/api/rematch': {
      const { room, player } = requireSeat(body);
      game.rematch(room, player);
      broadcast(room);
      return sendJson(res, 200, { ok: true });
    }
    default:
      return sendJson(res, 404, { error: 'No encontrado' });
  }
}

function createServer() {
  return http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    try {
      if (req.method === 'GET' && url.pathname === '/api/events') return handleEvents(req, res, url);
      if (req.method === 'GET' && url.pathname === '/healthz') return sendJson(res, 200, { ok: true });
      if (req.method === 'GET' && url.pathname === '/api/room') {
        const room = game.getRoom(url.searchParams.get('code'));
        const ok = !!(room && game.getPlayer(room, url.searchParams.get('playerId')));
        return sendJson(res, ok ? 200 : 404, { ok });
      }
      if (req.method === 'POST' && url.pathname.startsWith('/api/')) return await handleApi(req, res, url);
      if (req.method === 'GET' && STATIC[url.pathname]) {
        const [file, type] = STATIC[url.pathname];
        const content = await fs.promises.readFile(path.join(PUBLIC_DIR, file));
        res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-cache' });
        return res.end(content);
      }
      sendJson(res, 404, { error: 'No encontrado' });
    } catch (err) {
      if (err instanceof game.GameError) return sendJson(res, err.status, { error: err.message });
      console.error(err);
      sendJson(res, 500, { error: 'Error del servidor' });
    }
  });
}

if (require.main === module) {
  const port = Number(process.env.PORT) || 3000;
  createServer().listen(port, () => console.log(`Adiviná el número escuchando en http://localhost:${port}`));
  setInterval(() => game.cleanupRooms(), 10 * 60 * 1000).unref();
}

module.exports = { createServer };
