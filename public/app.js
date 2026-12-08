'use strict';

const $ = (id) => document.getElementById(id);
const SESSION_KEY = 'adivina-session';
const NAME_KEY = 'adivina-name';
const MUTE_KEY = 'adivina-muted';

let session = loadSession();
let source = null;
let prev = null; // último estado recibido, para detectar cambios y sonar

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

/* ---------- Sonido (sintetizado con Web Audio, sin archivos) ---------- */

const sound = {
  ctx: null,
  muted: localStorage.getItem(MUTE_KEY) === '1',

  // Los navegadores de celular solo permiten audio después de un toque del usuario.
  unlock() {
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      this.ctx = new AC();
    }
    if (this.ctx.state === 'suspended') this.ctx.resume();
  },

  tone(freq, start, dur, type = 'sine', vol = 0.2) {
    if (this.muted || !this.ctx) return;
    const t = this.ctx.currentTime + start;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t);
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(vol, t + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    osc.connect(gain).connect(this.ctx.destination);
    osc.start(t);
    osc.stop(t + dur + 0.05);
  },

  seq(notes, type, vol) {
    for (const [freq, start, dur] of notes) this.tone(freq, start, dur, type, vol);
  },

  send() { this.tone(720, 0, 0.07, 'square', 0.06); },
  higher() { this.seq([[392, 0, 0.14], [587, 0.12, 0.22]], 'triangle', 0.22); },
  lower() { this.seq([[587, 0, 0.14], [392, 0.12, 0.22]], 'triangle', 0.22); },
  yourTurn() { this.seq([[880, 0, 0.16], [1175, 0.13, 0.3]], 'sine', 0.16); },
  join() { this.seq([[523, 0, 0.12], [659, 0.1, 0.12], [784, 0.2, 0.25]], 'triangle', 0.18); },
  error() { this.seq([[180, 0, 0.12], [150, 0.1, 0.18]], 'sawtooth', 0.07); },
  win() {
    this.seq([[523, 0, 0.15], [659, 0.14, 0.15], [784, 0.28, 0.15], [1047, 0.42, 0.5]], 'triangle', 0.24);
    this.seq([[262, 0.42, 0.5], [392, 0.42, 0.5]], 'sine', 0.1);
  },
  lose() { this.seq([[392, 0, 0.25], [370, 0.25, 0.25], [349, 0.5, 0.25], [330, 0.75, 0.6]], 'triangle', 0.2); },
};

function vibrate(pattern) {
  if (!sound.muted && navigator.vibrate) navigator.vibrate(pattern);
}

function paintSoundButton() {
  const b = $('btn-sound');
  b.textContent = sound.muted ? '🔇' : '🔊';
  b.setAttribute('aria-pressed', String(sound.muted));
  b.setAttribute('aria-label', sound.muted ? 'Activar sonido' : 'Silenciar sonido');
}

$('btn-sound').addEventListener('click', () => {
  sound.muted = !sound.muted;
  localStorage.setItem(MUTE_KEY, sound.muted ? '1' : '0');
  paintSoundButton();
  sound.unlock();
  if (!sound.muted) sound.send();
});

for (const ev of ['pointerdown', 'keydown', 'touchstart']) {
  window.addEventListener(ev, () => sound.unlock(), { passive: true });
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
    sound.error();
  }
});

$('join-form').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  $('home-error').textContent = '';
  const code = $('join-code').value.trim().toUpperCase();
  if (code.length !== 4) {
    $('home-error').textContent = 'El código tiene 4 letras';
    sound.error();
    return;
  }
  try {
    const data = await api('/api/join', { code, name: playerName() });
    startSession(data);
  } catch (e) {
    $('home-error').textContent = e.message;
    sound.error();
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
  prev = null;
  saveSession(null);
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
  source.onmessage = (ev) => {
    const state = JSON.parse(ev.data);
    playSounds(prev, state);
    render(state);
    prev = state;
  };
  source.onerror = () => {
    // El EventSource queda cerrado si el servidor respondió con error, pero también al
    // recargar la página: antes de abandonar, se confirma que la partida ya no existe.
    if (source && source.readyState === EventSource.CLOSED) checkRoom();
  };
}

async function checkRoom() {
  if (!session) return;
  const qs = new URLSearchParams({ code: session.code, playerId: session.playerId });
  try {
    const res = await fetch(`/api/room?${qs}`);
    if (res.status === 404) {
      leave();
      $('home-error').textContent = 'La partida terminó o ya no existe';
      return;
    }
  } catch { /* sin red: se reintenta */ }
  setTimeout(() => { if (session) connect(); }, 2000);
}

/* ---------- Sonidos según lo que cambió ---------- */

function playSounds(before, s) {
  if (!before) return; // primera carga o reconexión: silencio
  if (before.status === 'waiting' && s.status === 'playing') {
    sound.join();
    vibrate(120);
  }
  if (s.round !== before.round) {
    sound.join();
    if (s.turn === 'me') setTimeout(() => sound.yourTurn(), 450);
    return;
  }
  if (s.status === 'finished' && before.status !== 'finished') {
    if (s.winner === 'me') { sound.win(); vibrate([80, 60, 80, 60, 200]); } else { sound.lose(); vibrate(400); }
    return;
  }
  if (s.history.length > before.history.length) {
    const last = s.history[s.history.length - 1];
    if (last.hint === 'mayor') sound.higher();
    else if (last.hint === 'menor') sound.lower();
  }
  if (s.status === 'playing' && s.turn === 'me' && before.turn !== 'me') {
    setTimeout(() => sound.yourTurn(), 420);
    vibrate(70);
  }
}

/* ---------- Pintar estado ---------- */

function render(s) {
  if (s.status === 'waiting') {
    $('wait-code').textContent = s.code;
    show('waiting');
    return;
  }
  show('game');

  const newRound = !prev || prev.round !== s.round;
  const oppName = s.opponent ? s.opponent.name : 'Rival';

  $('game-code').textContent = s.code;
  $('round').textContent = `Ronda ${s.round}`;
  $('me-name').textContent = s.me.name;
  $('me-attempts').textContent = s.me.attempts;
  $('opp-name').textContent = oppName;
  $('opp-attempts').textContent = s.opponent ? s.opponent.attempts : 0;
  $('opp-dot').classList.toggle('on', !!(s.opponent && s.opponent.connected));
  $('me-wins').textContent = s.me.wins;
  $('opp-wins').textContent = s.opponent ? s.opponent.wins : 0;
  renderRounds(s, oppName);

  // Rango compartido
  const { low, high } = s.range;
  $('low').textContent = low;
  $('high').textContent = high;
  const span = s.max - s.min;
  $('bar-fill').style.left = `${((low - s.min) / span) * 100}%`;
  $('bar-fill').style.right = `${((s.max - high) / span) * 100}%`;

  // Turno
  const myTurn = s.status === 'playing' && s.turn === 'me';
  const turn = $('turn');
  if (s.status !== 'playing') {
    turn.textContent = 'Ronda terminada';
    turn.className = 'turn';
  } else if (myTurn) {
    turn.textContent = '🎯 ¡Tu turno!';
    turn.className = 'turn mine';
  } else if (s.opponent && !s.opponent.connected) {
    turn.textContent = `Turno de ${oppName} (desconectado)`;
    turn.className = 'turn theirs';
  } else {
    turn.textContent = `Turno de ${oppName}…`;
    turn.className = 'turn theirs';
  }
  $('guess').disabled = !myTurn;
  $('btn-guess').disabled = !myTurn;
  $('guess-form').classList.toggle('locked', !myTurn);

  // Pista del último intento (de cualquiera de los dos)
  if (newRound) $('guess').value = '';
  const last = s.history[s.history.length - 1];
  if (!last) {
    setHint(myTurn ? 'Arrancás vos: escribí un número' : `Arranca ${oppName}`, '', false);
  } else if (!prev || s.history.length !== prev.history.length || newRound) {
    const quien = last.by === 'me' ? '' : `${oppName} probó ${last.n}: `;
    if (last.hint === 'mayor') setHint(`${quien}más alto que ${last.n} ⬆`, 'up', true);
    else if (last.hint === 'menor') setHint(`${quien}más bajo que ${last.n} ⬇`, 'down', true);
    else setHint(`¡${last.n} es el número!`, 'ok', true);
  }

  // Historial: más reciente primero, con color según quién jugó
  const hist = $('history');
  hist.innerHTML = '';
  for (const g of [...s.history].reverse()) {
    const li = document.createElement('li');
    li.className = `${g.hint} by-${g.by}`;
    li.textContent = g.n;
    li.title = g.by === 'me' ? 'Vos' : oppName;
    hist.appendChild(li);
  }

  renderResult(s);
}

function leaderText(s, oppName) {
  const mine = s.me.wins;
  const theirs = s.opponent ? s.opponent.wins : 0;
  if (mine === theirs) return `Empatados ${mine} a ${theirs}`;
  return mine > theirs ? `Vas ganando vos ${mine} a ${theirs}` : `Va ganando ${oppName} ${theirs} a ${mine}`;
}

function renderRounds(s, oppName) {
  $('rounds-box').hidden = s.rounds.length === 0;
  if (!s.rounds.length) return;

  // Mejor ronda: la que se ganó con menos intentos propios
  const best = s.rounds.reduce((a, r) => (r.winnerAttempts < a.winnerAttempts ? r : a));
  const bestName = best.winner === 'me' ? 'vos' : oppName;
  const leader = $('leader');
  leader.textContent = leaderText(s, oppName);
  const sub = document.createElement('span');
  sub.className = 'best';
  sub.textContent = `Mejor ronda: ${bestName} en ${best.winnerAttempts} ${best.winnerAttempts === 1 ? 'intento' : 'intentos'}`;
  leader.appendChild(sub);

  const list = $('rounds');
  list.innerHTML = '';
  for (const r of [...s.rounds].reverse()) {
    const li = document.createElement('li');
    li.className = `won-${r.winner}`;
    const quien = r.winner === 'me' ? 'Ganaste vos' : `Ganó ${oppName}`;
    li.innerHTML = '<span class="r-num"></span><span class="r-text"></span><span class="r-secret"></span>';
    li.children[0].textContent = `R${r.round}`;
    li.children[1].textContent = `${quien} · ${r.winnerAttempts} ${r.winnerAttempts === 1 ? 'intento' : 'intentos'} (${r.attempts} en total)`;
    li.children[2].textContent = r.secret;
    li.title = `El número era ${r.secret}`;
    list.appendChild(li);
  }
}

function setHint(text, kind, animate) {
  const h = $('hint');
  h.textContent = text.charAt(0).toUpperCase() + text.slice(1);
  h.className = `hint ${kind}`;
  if (animate) {
    void h.offsetWidth; // reinicia la animación
    h.classList.add('pop');
  }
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
  const total = s.history.length;
  $('result-detail').textContent = `Lo encontraron en ${total} ${total === 1 ? 'intento' : 'intentos'} entre los dos.`;
  $('result-score').textContent = leaderText(s, oppName);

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
    sound.error();
    return;
  }
  sound.send();
  $('btn-guess').disabled = true;
  input.value = '';
  try {
    await api('/api/guess', { ...session, guess: Number(raw) });
  } catch (e) {
    $('game-error').textContent = e.message;
    sound.error();
    if (!input.value) input.value = raw;
    if (prev && prev.turn === 'me') $('btn-guess').disabled = false;
  }
});

$('guess').addEventListener('input', (ev) => {
  ev.target.value = ev.target.value.replace(/\D/g, '');
});

/* ---------- Arranque ---------- */

paintSoundButton();
$('name').value = localStorage.getItem(NAME_KEY) || '';
const invited = new URLSearchParams(location.search).get('c');
if (invited) $('join-code').value = invited.toUpperCase().slice(0, 4);

if (session) connect();
else show('home');
