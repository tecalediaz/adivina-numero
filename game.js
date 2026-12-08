'use strict';

const crypto = require('node:crypto');

const MIN = 0;
const MAX = 1000;
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; // sin I ni O para no confundir
const ROOM_TTL_MS = 2 * 60 * 60 * 1000;

const rooms = new Map();

function randomSecret() {
  return crypto.randomInt(MIN, MAX + 1);
}

function newCode() {
  let code;
  do {
    code = Array.from({ length: 4 }, () => CODE_CHARS[crypto.randomInt(CODE_CHARS.length)]).join('');
  } while (rooms.has(code));
  return code;
}

function cleanName(name, fallback) {
  const n = String(name || '').trim().slice(0, 16);
  return n || fallback;
}

function newPlayer(name) {
  return { id: crypto.randomUUID(), name, rematch: false, clients: new Set() };
}

function touch(room) {
  room.updatedAt = Date.now();
}

// El que arranca se alterna en cada ronda: ronda 1 el que creó la partida, ronda 2 el otro, etc.
function starterFor(room) {
  return room.players[(room.round - 1) % room.players.length].id;
}

function createRoom(name) {
  const host = newPlayer(cleanName(name, 'Jugador 1'));
  const room = {
    code: newCode(),
    secret: randomSecret(),
    status: 'waiting', // waiting | playing | finished
    players: [host],
    history: [], // { by: playerId, n, hint } — compartido por los dos
    rounds: [], // rondas terminadas: { round, winner, secret, attempts, winnerAttempts }
    turn: null,
    winner: null,
    round: 1,
    updatedAt: Date.now(),
  };
  rooms.set(room.code, room);
  return { room, player: host };
}

function getRoom(code) {
  return rooms.get(String(code || '').trim().toUpperCase()) || null;
}

function getPlayer(room, playerId) {
  return room.players.find((p) => p.id === playerId) || null;
}

function joinRoom(code, name) {
  const room = getRoom(code);
  if (!room) throw new GameError('No existe una partida con ese código', 404);
  if (room.players.length >= 2) throw new GameError('La partida ya está llena', 409);
  const player = newPlayer(cleanName(name, 'Jugador 2'));
  room.players.push(player);
  room.status = 'playing';
  room.turn = starterFor(room);
  touch(room);
  return { room, player };
}

function guess(room, player, value) {
  if (room.status !== 'playing') throw new GameError('La partida no está en juego', 409);
  if (room.turn !== player.id) throw new GameError('Esperá tu turno', 409);
  const n = Number(value);
  if (!Number.isInteger(n) || n < MIN || n > MAX) {
    throw new GameError(`Ingresá un número entero entre ${MIN} y ${MAX}`, 400);
  }
  let hint;
  if (n === room.secret) hint = 'correcto';
  else if (n < room.secret) hint = 'mayor';
  else hint = 'menor';
  room.history.push({ by: player.id, n, hint });
  if (hint === 'correcto') {
    room.status = 'finished';
    room.winner = player.id;
    room.turn = null;
    room.rounds.push({
      round: room.round,
      winner: player.id,
      secret: room.secret,
      attempts: room.history.length,
      winnerAttempts: room.history.filter((g) => g.by === player.id).length,
    });
  } else {
    room.turn = room.players.find((p) => p !== player).id;
  }
  touch(room);
  return hint;
}

function rematch(room, player) {
  if (room.status !== 'finished') throw new GameError('La partida todavía no terminó', 409);
  player.rematch = true;
  if (room.players.length === 2 && room.players.every((p) => p.rematch)) {
    room.secret = randomSecret();
    room.status = 'playing';
    room.winner = null;
    room.round += 1;
    room.history = [];
    room.turn = starterFor(room);
    for (const p of room.players) p.rematch = false;
  }
  touch(room);
}

function rangeFor(history) {
  let low = MIN;
  let high = MAX;
  for (const g of history) {
    if (g.hint === 'mayor' && g.n + 1 > low) low = g.n + 1;
    if (g.hint === 'menor' && g.n - 1 < high) high = g.n - 1;
  }
  return { low, high };
}

function winsOf(room, player) {
  return room.rounds.filter((r) => r.winner === player.id).length;
}

function attemptsOf(room, player) {
  return room.history.filter((g) => g.by === player.id).length;
}

// Estado que ve cada jugador: nunca incluye el secreto salvo al terminar.
function viewFor(room, player) {
  const opp = room.players.find((p) => p !== player) || null;
  const who = (id) => (id === player.id ? 'me' : 'opponent');
  return {
    code: room.code,
    status: room.status,
    round: room.round,
    min: MIN,
    max: MAX,
    turn: room.turn ? who(room.turn) : null,
    history: room.history.map((g) => ({ by: who(g.by), n: g.n, hint: g.hint })),
    range: rangeFor(room.history),
    rounds: room.rounds.map((r) => ({ ...r, winner: who(r.winner) })),
    me: {
      name: player.name,
      attempts: attemptsOf(room, player),
      wins: winsOf(room, player),
      rematch: player.rematch,
    },
    opponent: opp && {
      name: opp.name,
      attempts: attemptsOf(room, opp),
      wins: winsOf(room, opp),
      connected: opp.clients.size > 0,
      rematch: opp.rematch,
    },
    winner: room.winner ? who(room.winner) : null,
    secret: room.status === 'finished' ? room.secret : null,
  };
}

function cleanupRooms(now = Date.now()) {
  for (const [code, room] of rooms) {
    const connected = room.players.some((p) => p.clients.size > 0);
    if (!connected && now - room.updatedAt > ROOM_TTL_MS) rooms.delete(code);
  }
}

class GameError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

module.exports = {
  MIN, MAX, rooms, createRoom, getRoom, getPlayer, joinRoom, guess, rematch, viewFor, rangeFor, cleanupRooms, GameError,
};
