'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { createServer } = require('../server');
const game = require('../game');

function startServer() {
  return new Promise((resolve) => {
    const server = createServer().listen(0, () => resolve(server));
  });
}

function post(base, path, body) {
  return fetch(base + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }).then(async (r) => ({ status: r.status, body: await r.json() }));
}

// Lee eventos SSE y devuelve el primero que cumpla la condición.
async function openEvents(base, code, playerId) {
  const ctrl = new AbortController();
  const res = await fetch(`${base}/api/events?code=${code}&playerId=${playerId}`, { signal: ctrl.signal });
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  return {
    async next(pred) {
      for (;;) {
        let idx;
        while ((idx = buf.indexOf('\n\n')) !== -1) {
          const chunk = buf.slice(0, idx);
          buf = buf.slice(idx + 2);
          const line = chunk.split('\n').find((l) => l.startsWith('data: '));
          if (line) {
            const state = JSON.parse(line.slice(6));
            if (pred(state)) return state;
          }
        }
        const { value, done } = await reader.read();
        if (done) throw new Error('stream cerrado');
        buf += decoder.decode(value, { stream: true });
      }
    },
    close: () => ctrl.abort(),
  };
}

test('partida completa entre dos jugadores', async () => {
  const server = await startServer();
  const base = `http://localhost:${server.address().port}`;
  try {
    const a = await post(base, '/api/create', { name: 'Ana' });
    assert.strictEqual(a.status, 200);
    assert.match(a.body.code, /^[A-Z]{4}$/);

    const evA = await openEvents(base, a.body.code, a.body.playerId);
    const waiting = await evA.next(() => true);
    assert.strictEqual(waiting.status, 'waiting');
    assert.strictEqual(waiting.secret, null);

    const b = await post(base, '/api/join', { code: a.body.code.toLowerCase(), name: 'Beto' });
    assert.strictEqual(b.status, 200);
    const evB = await openEvents(base, a.body.code, b.body.playerId);

    const playingA = await evA.next((s) => s.status === 'playing');
    assert.strictEqual(playingA.opponent.name, 'Beto');
    assert.strictEqual(playingA.secret, null, 'el secreto no se filtra');

    // Tercer jugador rechazado
    const c = await post(base, '/api/join', { code: a.body.code, name: 'Caro' });
    assert.strictEqual(c.status, 409);

    // Número inválido
    const bad = await post(base, '/api/guess', { ...a.body, guess: 1001 });
    assert.strictEqual(bad.status, 400);

    // Beto adivina por búsqueda binaria
    let low = 0;
    let high = 1000;
    let hint;
    let tries = 0;
    do {
      const mid = Math.floor((low + high) / 2);
      const r = await post(base, '/api/guess', { ...b.body, guess: mid });
      hint = r.body.hint;
      if (hint === 'mayor') low = mid + 1;
      if (hint === 'menor') high = mid - 1;
      tries += 1;
    } while (hint !== 'correcto' && tries < 20);
    assert.strictEqual(hint, 'correcto');
    assert.ok(tries <= 10);

    const endA = await evA.next((s) => s.status === 'finished');
    assert.strictEqual(endA.winner, 'opponent');
    assert.strictEqual(endA.opponent.attempts, tries);
    assert.strictEqual(typeof endA.secret, 'number');

    // No se puede seguir adivinando
    const late = await post(base, '/api/guess', { ...a.body, guess: 1 });
    assert.strictEqual(late.status, 409);

    // Revancha: necesita a los dos
    await post(base, '/api/rematch', a.body);
    const half = await evB.next((s) => s.opponent.rematch === true);
    assert.strictEqual(half.status, 'finished');
    await post(base, '/api/rematch', b.body);
    const r2 = await evA.next((s) => s.round === 2);
    assert.strictEqual(r2.status, 'playing');
    assert.strictEqual(r2.me.attempts, 0);
    assert.strictEqual(r2.opponent.attempts, 0);

    evA.close();
    evB.close();
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test('código inexistente y jugador ajeno', async () => {
  const server = await startServer();
  const base = `http://localhost:${server.address().port}`;
  try {
    const r = await post(base, '/api/join', { code: 'ZZZZ', name: 'X' });
    assert.strictEqual(r.status, 404);
    const a = await post(base, '/api/create', { name: 'Ana' });
    const g = await post(base, '/api/guess', { code: a.body.code, playerId: 'trucho', guess: 5 });
    assert.strictEqual(g.status, 403);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test('rango se achica con las pistas', () => {
  const p = { guesses: [{ n: 500, hint: 'mayor' }, { n: 750, hint: 'menor' }, { n: 600, hint: 'mayor' }] };
  assert.deepStrictEqual(game.rangeFor(p), { low: 601, high: 749 });
});
