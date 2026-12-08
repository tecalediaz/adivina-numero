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

    // Arranca el que creó la partida: Beto no puede jugar todavía
    assert.strictEqual(playingA.turn, 'me');
    const early = await post(base, '/api/guess', { ...b.body, guess: 500 });
    assert.strictEqual(early.status, 409);
    assert.match(early.body.error, /turno/);

    // Se turnan con búsqueda binaria hasta que alguien acierta
    const seats = [a.body, b.body];
    let low = 0;
    let high = 1000;
    let hint;
    let tries = 0;
    let lastSeat;
    do {
      lastSeat = seats[tries % 2];
      const mid = Math.floor((low + high) / 2);
      const r = await post(base, '/api/guess', { ...lastSeat, guess: mid });
      assert.strictEqual(r.status, 200);
      hint = r.body.hint;
      if (hint === 'mayor') low = mid + 1;
      if (hint === 'menor') high = mid - 1;
      tries += 1;
      // El mismo jugador no puede jugar dos veces seguidas
      if (hint !== 'correcto') {
        const twice = await post(base, '/api/guess', { ...lastSeat, guess: low });
        assert.strictEqual(twice.status, 409);
      }
    } while (hint !== 'correcto' && tries < 20);
    assert.strictEqual(hint, 'correcto');

    const endA = await evA.next((s) => s.status === 'finished');
    assert.strictEqual(endA.winner, lastSeat === a.body ? 'me' : 'opponent');
    assert.strictEqual(endA.history.length, tries);
    assert.strictEqual(endA.history[0].by, 'me');
    assert.strictEqual(endA.me.attempts + endA.opponent.attempts, tries);
    assert.strictEqual(typeof endA.secret, 'number');
    // Marcador e historial de rondas
    assert.strictEqual(endA.rounds.length, 1);
    assert.strictEqual(endA.rounds[0].winner, endA.winner);
    assert.strictEqual(endA.rounds[0].secret, endA.secret);
    assert.strictEqual(endA.rounds[0].attempts, tries);
    assert.strictEqual(endA.me.wins + endA.opponent.wins, 1);
    assert.strictEqual(endA.winner === 'me' ? endA.me.wins : endA.opponent.wins, 1);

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
    assert.strictEqual(r2.history.length, 0);
    assert.strictEqual(r2.turn, 'opponent', 'en la ronda 2 arranca el otro jugador');
    assert.strictEqual(r2.rounds.length, 1, 'el historial de rondas se conserva');
    assert.strictEqual(r2.me.wins + r2.opponent.wins, 1);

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
  const history = [{ n: 500, hint: 'mayor' }, { n: 750, hint: 'menor' }, { n: 600, hint: 'mayor' }];
  assert.deepStrictEqual(game.rangeFor(history), { low: 601, high: 749 });
});

test('consulta de partida para reconectar', async () => {
  const server = await startServer();
  const base = `http://localhost:${server.address().port}`;
  try {
    const a = await post(base, '/api/create', { name: 'Ana' });
    const ok = await fetch(`${base}/api/room?code=${a.body.code}&playerId=${a.body.playerId}`);
    assert.strictEqual(ok.status, 200);
    const gone = await fetch(`${base}/api/room?code=ZZZZ&playerId=x`);
    assert.strictEqual(gone.status, 404);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});
