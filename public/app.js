'use strict';

const $ = (id) => document.getElementById(id);
const SESSION_KEY = 'adivina-session';
const NAME_KEY = 'adivina-name';

let session = loadSession();
let source = null;
let lastRound = null;
let lastAttempts = 0;

function loadSession() {
  try { return JSON.parse(localStorage.getItem(SESSION_KEY)); } catch { return null; }
}
function saveSession(s) {
  session = s;
  if (s) localStorage.setItem(SESSION_KEY, JSON.stringify(s));
  else localStorage.removeItem(SESSION_KEY);
}

async function api(path, body) {
  const res = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Algo salió mal');
  return data;
}

function show(screen) {
  for (const id of ['home', 'waiting', 'game']) $(id).hidden = id !== screen;
}

/* ---------- Inicio ---------- */

function playerName() {
  const n = $('name').value.trim();
  localStorage.setItem(NAME_KEY, n);
  return n;
}

$('btn-create').addEventListener('click', async () => {
  $('home-error').textContent = '';
  try {
    const data = await api('/api/create', { name: playerName() });
    startSession(data);
  } catch (e) {
    $('home-error').textContent = e.message;
  }
});

$('join-form').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  $('home-error').textContent = '';
  const code = $('join-code').value.trim().toUpperCase();
  if (code.length !== 4) {
    $('home-error').textContent = 'El código tiene 4 letras';
    return;
  }
  try {
    const data = await api('/api/join', { code, name: playerName() });
    startSession(data);
  } catch (e) {
    $('home-error').textContent = e.message;
  }
});

$('join-code').addEventListener('input', (ev) => {
  ev.target.value = ev.target.value.toUpperCase().replace(/[^A-Z]/g, '');
});

$('btn-share').addEventListener('click', async () => {
  const url = `${location.origin}/?c=${session.code}`;
  const text = `¡Te desafío a adivinar el número! Código: ${session.code}`;
  try {
    if (navigator.share) {
      await navigator.share({ title: 'Adiviná el número', text, url });
    } else {
      await navigator.clipboard.writeText(`${text}\n${url}`);
      $('btn-share').textContent = '¡Copiado!';
      setTimeout(() => { $('btn-share').textContent = 'Compartir invitación'; }, 1500);
    }
  } catch { /* el usuario canceló */ }
});

for (const btn of document.querySelectorAll('.js-leave')) {
  btn.addEventListener('click', leave);
}

function leave() {
  if (source) source.close();
  source = null;
  saveSession(null);
  lastRound = null;
  history.replaceState(null, '', '/');
  show('home');
}

/* ---------- Conexión en tiempo real ---------- */

function startSession(data) {
  saveSession({ code: data.code, playerId: data.playerId });
  history.replaceState(null, '', '/');
  connect();
}

function connect() {
  if (source) source.close();
  const qs = new URLSearchParams({ code: session.code, playerId: session.playerId });
  source = new EventSource(`/api/events?${qs}`);
  source.onmessage = (ev) => render(JSON.parse(ev.data));
  source.onerror = () => {
    // Si el servidor respondió con error (partida inexistente) el EventSource queda cerrado.
    if (source && source.readyState === EventSource.CLOSED) {
      leave();
      $('home-error').textContent = 'La partida terminó o ya no existe';
    }
  };
}

/* ---------- Pintar estado ---------- */

function render(s) {
  if (s.status === 'waiting') {
    $('wait-code').textContent = s.code;
    show('waiting');
    return;
  }
  show('game');

  if (s.round !== lastRound) {
    lastRound = s.round;
    lastAttempts = 0;
    $('guess').value = '';
    setHint('Escribí un número y probá suerte', '');
  }

  $('game-code').textContent = s.code;
  $('round').textContent = `Ronda ${s.round}`;
  $('me-name').textContent = s.me.name;
  $('me-attempts').textContent = s.me.attempts;
  $('opp-name').textContent = s.opponent ? s.opponent.name : 'Rival';
  $('opp-attempts').textContent = s.opponent ? s.opponent.attempts : 0;
  $('opp-dot').classList.toggle('on', !!(s.opponent && s.opponent.connected));

  const { low, high } = s.me.range;
  $('low').textContent = low;
  $('high').textContent = high;
  const span = s.max - s.min;
  $('bar-fill').style.left = `${((low - s.min) / span) * 100}%`;
  $('bar-fill').style.right = `${((s.max - high) / span) * 100}%`;

  const hist = $('history');
  hist.innerHTML = '';
  for (const g of [...s.me.history].reverse()) {
    const li = document.createElement('li');
    li.className = g.hint;
    li.textContent = g.n;
    hist.appendChild(li);
  }

  if (s.me.attempts > lastAttempts) {
    const last = s.me.history[s.me.history.length - 1];
    if (last.hint === 'mayor') setHint(`Más alto que ${last.n} ⬆`, 'up');
    else if (last.hint === 'menor') setHint(`Más bajo que ${last.n} ⬇`, 'down');
    else setHint(`¡${last.n} es el número!`, 'ok');
    lastAttempts = s.me.attempts;
  }

  const playing = s.status === 'playing';
  $('guess').disabled = !playing;
  $('btn-guess').disabled = !playing;

  renderResult(s);
}

function setHint(text, kind) {
  const h = $('hint');
  h.textContent = text;
  h.className = `hint ${kind}`;
  void h.offsetWidth; // reinicia la animación
  if (kind) h.classList.add('pop');
}

function renderResult(s) {
  const box = $('result');
  if (s.status !== 'finished') {
    box.hidden = true;
    return;
  }
  box.hidden = false;
  const won = s.winner === 'me';
  const oppName = s.opponent ? s.opponent.name : 'Tu rival';
  $('result-emoji').textContent = won ? '🏆' : '😵';
  $('result-title').textContent = won ? '¡Ganaste!' : `Ganó ${oppName}`;
  $('result-secret').textContent = s.secret;
  const mine = s.me.attempts;
  const theirs = s.opponent ? s.opponent.attempts : 0;
  $('result-detail').textContent = won
    ? `Lo encontraste en ${mine} ${mine === 1 ? 'intento' : 'intentos'} (${oppName} llevaba ${theirs}).`
    : `${oppName} lo encontró en ${theirs} ${theirs === 1 ? 'intento' : 'intentos'}. Vos llevabas ${mine}.`;

  const btn = $('btn-rematch');
  btn.disabled = s.me.rematch || !s.opponent || !s.opponent.connected;
  let status = '';
  if (s.me.rematch) status = `Esperando que ${oppName} acepte…`;
  else if (s.opponent && s.opponent.rematch) status = `${oppName} quiere la revancha`;
  else if (s.opponent && !s.opponent.connected) status = `${oppName} se desconectó`;
  $('rematch-status').textContent = status;
}

$('btn-rematch').addEventListener('click', async () => {
  try {
    await api('/api/rematch', session);
  } catch (e) {
    $('rematch-status').textContent = e.message;
  }
});

$('guess-form').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  $('game-error').textContent = '';
  const input = $('guess');
  const raw = input.value.trim();
  if (!/^\d+$/.test(raw) || Number(raw) > 1000) {
    $('game-error').textContent = 'Ingresá un número entre 0 y 1000';
    return;
  }
  $('btn-guess').disabled = true;
  input.value = '';
  try {
    await api('/api/guess', { ...session, guess: Number(raw) });
  } catch (e) {
    $('game-error').textContent = e.message;
    if (!input.value) input.value = raw;
  } finally {
    $('btn-guess').disabled = false;
    input.focus();
  }
});

$('guess').addEventListener('input', (ev) => {
  ev.target.value = ev.target.value.replace(/\D/g, '');
});

/* ---------- Arranque ---------- */

$('name').value = localStorage.getItem(NAME_KEY) || '';
const invited = new URLSearchParams(location.search).get('c');
if (invited) $('join-code').value = invited.toUpperCase().slice(0, 4);

if (session) connect();
else show('home');
