import { matchGuess, buildLexicon } from './match.js';
import {
  ROUNDS, SECONDS, MAX_DEPTH, shares, depthFor, zoneFor, pickPrompts, todayKey,
} from './rarity.js';

const $ = (sel) => document.querySelector(sel);
const fmt = (n) => Math.round(n).toLocaleString('en-US');
const FULL_DIVE = ROUNDS * MAX_DEPTH;
const STORE = 'fathom:v1';

/* ---------------- Storage ---------------- */
const load = () => {
  try { return JSON.parse(localStorage.getItem(STORE)) || { days: {} }; } catch { return { days: {} }; }
};
const save = () => { try { localStorage.setItem(STORE, JSON.stringify(store)); } catch { /* private mode */ } };
let store = load();

/* ---------------- State ---------------- */
let bank = [];
let byId = new Map();
let lexicon = null;
let dive = null; // { kind: 'daily'|'free', key, prompts, rounds: [], total }
let round = null; // { prompt, start, timer, misses: Set, locked }

/* ---------------- The sea ---------------- */
const art = document.createElement('img');
art.alt = '';
art.decoding = 'async';
art.src = '/img/hero.webp';
art.addEventListener('load', () => setDepth(currentDepth, true));
$('.sea__art').append(art);

let currentDepth = 0;
function setDepth(fathoms, instant = false) {
  currentDepth = fathoms;
  const t = Math.min(1, fathoms / FULL_DIVE);
  document.documentElement.style.setProperty('--dive', t.toFixed(4));
  const travel = Math.max(0, art.offsetHeight - innerHeight);
  if (instant) art.style.transition = 'none';
  art.style.setProperty('--pan', `${(-t * travel).toFixed(1)}px`);
  if (instant) requestAnimationFrame(() => { art.style.transition = ''; });
  countTo($('.gauge__value'), fathoms, 2000);
}
addEventListener('resize', () => setDepth(currentDepth, true));

// Gauge ticks every 1,000 fathoms
(() => {
  const ticks = $('.gauge__ticks');
  for (let f = 1000; f < FULL_DIVE; f += 1000) {
    const el = document.createElement('div');
    el.className = 'gauge__tick';
    el.style.top = `${(f / FULL_DIVE) * 100}%`;
    el.innerHTML = `<span>${fmt(f)}</span>`;
    ticks.append(el);
  }
})();

// Marine snow: slow organic particles that rush upward when you sink.
const snow = (() => {
  const canvas = $('.sea__snow');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (reduced) return { burst() {} };
  const ctx = canvas.getContext('2d');
  let w = 0; let h = 0; let flakes = []; let rush = 0;
  const dpr = Math.min(2, devicePixelRatio || 1);
  const resize = () => {
    w = canvas.clientWidth; h = canvas.clientHeight;
    canvas.width = w * dpr; canvas.height = h * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const n = Math.round((w * h) / 9000);
    flakes = Array.from({ length: n }, () => ({
      x: Math.random() * w, y: Math.random() * h,
      r: Math.random() * 1.4 + 0.3, s: Math.random() * 0.25 + 0.05,
      a: Math.random() * 0.5 + 0.15, p: Math.random() * Math.PI * 2,
      glow: Math.random() < 0.06,
    }));
  };
  resize();
  addEventListener('resize', resize);
  let last = performance.now();
  const frame = (now) => {
    const dt = Math.min(50, now - last) / 16.7; last = now;
    rush *= 0.965;
    ctx.clearRect(0, 0, w, h);
    for (const f of flakes) {
      f.p += 0.01 * dt;
      f.y += (f.s - rush * (f.r + 0.4)) * dt;
      f.x += Math.sin(f.p) * 0.15 * dt;
      if (f.y > h + 4) { f.y = -4; f.x = Math.random() * w; }
      if (f.y < -4) { f.y = h + 4; f.x = Math.random() * w; }
      ctx.beginPath();
      ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
      ctx.fillStyle = f.glow ? `rgba(159,242,220,${f.a + 0.3})` : `rgba(230,242,238,${f.a})`;
      if (f.glow) { ctx.shadowBlur = 8; ctx.shadowColor = 'rgba(159,242,220,0.9)'; }
      ctx.fill();
      ctx.shadowBlur = 0;
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
  return { burst(strength) { rush = Math.min(6, rush + strength); } };
})();

/* ---------------- Helpers ---------------- */
function show(view) {
  document.body.dataset.screen = view;
  for (const s of document.querySelectorAll('.screen')) s.classList.toggle('is-active', s.dataset.view === view);
  scrollTo({ top: 0 });
}

function countTo(el, target, ms = 1200) {
  const from = Number(el.dataset.value || 0);
  el.dataset.value = target;
  if (matchMedia('(prefers-reduced-motion: reduce)').matches || from === target) { el.textContent = fmt(target); return; }
  const t0 = performance.now();
  const step = (now) => {
    const k = Math.min(1, (now - t0) / ms);
    const e = 1 - Math.pow(1 - k, 3);
    el.textContent = fmt(from + (target - from) * e);
    if (k < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('is-on');
  clearTimeout(toast.t);
  toast.t = setTimeout(() => t.classList.remove('is-on'), 2200);
}

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

async function api(path, body) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 2500);
  try {
    const res = await fetch(path, {
      method: body ? 'POST' : 'GET',
      headers: body ? { 'content-type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      signal: ctrl.signal,
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null; // offline or local preview: fall back to estimated rarity
  } finally {
    clearTimeout(timer);
  }
}

function oneIn(share) {
  const n = Math.max(1, Math.round(1 / share));
  return n <= 1 ? 'Most divers say this.' : `About 1 in ${fmt(n)} divers says this.`;
}

function dayLabel(key) {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
}

/* ---------------- Home ---------------- */
function streak() {
  let n = 0;
  const d = new Date();
  if (!store.days[todayKey(d)]?.done) d.setDate(d.getDate() - 1);
  while (store.days[todayKey(d)]?.done) { n++; d.setDate(d.getDate() - 1); }
  return n;
}

function renderHome() {
  const key = todayKey();
  const today = store.days[key];
  const done = Boolean(today?.done);
  $('#home-done').hidden = !done;
  $('.screen--home > .home__actions').hidden = done;
  const playBtn = $('#play-daily');
  playBtn.textContent = today && !done ? `Continue today’s dive (${today.rounds.length + 1} of ${ROUNDS})` : 'Start today’s dive';
  if (done) {
    $('#home-depth').textContent = fmt(today.total);
    $('#home-zone').textContent = zoneFor(today.total).name.toLowerCase();
  }
  const played = Object.values(store.days).filter((d) => d.done);
  $('#record').hidden = !played.length;
  $('#rec-streak').textContent = streak();
  $('#rec-best').textContent = fmt(Math.max(0, ...played.map((d) => d.total), store.bestFree || 0));
  $('#rec-days').textContent = played.length;
  setDepth(0);
  show('home');
}

function tickCountdown() {
  const now = new Date();
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  const s = Math.max(0, Math.floor((next - now) / 1000));
  const p = (n) => String(n).padStart(2, '0');
  $('#countdown').textContent = `${p(Math.floor(s / 3600))}:${p(Math.floor((s % 3600) / 60))}:${p(s % 60)}`;
  if (s === 0 && document.body.dataset.screen === 'home') renderHome();
}
setInterval(tickCountdown, 1000);
tickCountdown();

/* ---------------- Dive flow ---------------- */
function startDaily(key = todayKey()) {
  const saved = store.days[key] || { rounds: [], total: 0 };
  store.days[key] = saved;
  dive = { kind: 'daily', key, prompts: pickPrompts(bank, `fathom:${key}`), rounds: saved.rounds, total: saved.total };
  if (saved.done) return showEnd();
  // A round left mid-way counts as surfaced without an answer.
  if (saved.started === saved.rounds.length && saved.rounds.length < ROUNDS) {
    const p = dive.prompts[saved.rounds.length];
    saved.rounds.push({ q: p.id, guess: null, aid: -1, depth: 0 });
  }
  save();
  setDepth(dive.total, true);
  nextRound();
}

function startFree() {
  dive = { kind: 'free', key: null, prompts: pickPrompts(bank, `free:${Date.now()}:${Math.random()}`), rounds: [], total: 0 };
  setDepth(0);
  nextRound();
}

function nextRound() {
  const i = dive.rounds.length;
  if (i >= ROUNDS) return finish();
  const prompt = dive.prompts[i];
  if (dive.kind === 'daily') { store.days[dive.key].started = i; save(); }
  round = { prompt, misses: new Set(), locked: false, start: performance.now() };

  $('#round-n').textContent = i + 1;
  $('#round-cat').textContent = prompt.cat;
  $('#prompt').textContent = prompt.q;
  $('#misses').innerHTML = '';
  const input = $('#answer');
  input.value = '';
  input.disabled = false;
  $('.air').classList.remove('is-low');
  show('round');
  input.focus({ preventScroll: true });
  runAir();
}

function runAir() {
  const fill = $('#air-fill');
  const secs = $('#air-secs');
  const air = $('.air');
  const tick = () => {
    if (!round || round.locked) return;
    const left = Math.max(0, SECONDS - (performance.now() - round.start) / 1000);
    fill.style.transform = `scaleX(${left / SECONDS})`;
    secs.textContent = Math.ceil(left);
    air.classList.toggle('is-low', left <= 6);
    if (left <= 0) return lockIn(null, null, 'air');
    round.raf = requestAnimationFrame(tick);
  };
  tick();
}

$('#answer-form').addEventListener('submit', (e) => {
  e.preventDefault();
  if (!round || round.locked) return;
  const input = $('#answer');
  const guess = input.value.trim();
  if (!guess) return;
  const m = matchGuess(round.prompt, guess, lexicon);
  const form = $('#answer-form');
  if (m?.ambiguous) {
    const names = m.ambiguous.map((i) => round.prompt.a[i][0]);
    const list = names.length > 3 ? `${names.slice(0, 3).join(', ')} and others` : names.join(' or ');
    toast(`Which one? ${list}`);
    input.select();
    return;
  }
  if (!m) {
    const k = guess.toLowerCase();
    if (!round.misses.has(k)) {
      round.misses.add(k);
      const li = document.createElement('li');
      li.textContent = guess;
      $('#misses').append(li);
    }
    form.classList.remove('is-miss');
    void form.offsetWidth;
    form.classList.add('is-miss');
    input.select();
    return;
  }
  form.classList.remove('is-hit');
  void form.offsetWidth;
  form.classList.add('is-hit');
  lockIn(guess, m);
});

$('#answer').addEventListener('input', () => $('#answer-form').classList.remove('is-miss'));

$('#skip').addEventListener('click', () => round && !round.locked && lockIn(null, null, 'skip'));

async function lockIn(guess, match, reason = 'answer') {
  round.locked = true;
  cancelAnimationFrame(round.raf);
  $('#answer').disabled = true;
  const p = round.prompt;
  const aid = match ? match.answer : -1;
  const res = await api('/api/answer', { q: p.id, a: aid });
  const counts = res?.counts || {};
  const depth = match ? depthFor(p, aid, counts) : 0;
  const entry = { q: p.id, guess, aid, depth, typo: Boolean(match) && match.how !== 'exact', reason };
  dive.rounds.push(entry);
  dive.total += depth;
  if (dive.kind === 'daily') {
    const d = store.days[dive.key];
    d.rounds = dive.rounds; d.total = dive.total; delete d.started;
    save();
  }
  reveal(entry, counts);
}

function reveal(entry, counts) {
  const p = byId.get(entry.q);
  const s = shares(p, counts);
  const order = p.a.map((_, i) => i).sort((a, b) => s[b] - s[a]);
  const i = dive.rounds.length;
  $('#rev-n').textContent = i;
  $('#rev-cat').textContent = p.cat;
  $('#rev-prompt').textContent = p.q;

  const c = $('#catch');
  c.classList.toggle('is-empty', entry.aid < 0);
  if (entry.aid < 0) {
    $('#rev-answer').textContent = entry.reason === 'air' ? 'Out of air' : 'Surfaced';
    $('#rev-note').textContent = 'No answer this time. You hold your depth.';
  } else {
    const name = p.a[entry.aid][0];
    $('#rev-answer').textContent = name;
    const counted = entry.typo ? `Counted “${entry.guess}” as ${name}. ` : '';
    $('#rev-note').textContent = counted + oneIn(s[entry.aid]);
  }
  const d = $('#rev-depth');
  d.dataset.value = 0;
  d.textContent = '0';
  countTo(d, entry.depth, 1400);

  const max = s[order[0]];
  const row = (idx) => `<li class="${idx === entry.aid ? 'is-yours' : ''}"><span>${esc(p.a[idx][0])}</span><span class="bar"><i style="transform:scaleX(${Math.max(0.02, s[idx] / max).toFixed(3)})"></i></span></li>`;
  $('#rev-common').innerHTML = order.slice(0, 3).map(row).join('');
  $('#rev-rare').innerHTML = order.slice(-3).reverse().map(row).join('');
  const rank = order.indexOf(entry.aid) + 1;
  $('#rev-total').textContent = entry.aid < 0
    ? `${fmt(p.a.length)} answers would have counted.`
    : `${fmt(p.a.length)} answers counted. Yours ranks ${fmt(rank)} of ${fmt(p.a.length)} by how often it’s said.`;

  $('#next').textContent = i >= ROUNDS ? 'See your dive' : 'Dive deeper';
  show('reveal');
  $('#next').focus({ preventScroll: true });
  setDepth(dive.total);
  if (entry.depth) snow.burst(1 + (entry.depth / MAX_DEPTH) * 4);
}

$('#next').addEventListener('click', () => (dive.rounds.length >= ROUNDS ? finish() : nextRound()));

function finish() {
  if (dive.kind === 'daily') {
    const d = store.days[dive.key];
    d.done = true; d.total = dive.total; d.rounds = dive.rounds;
  } else {
    store.bestFree = Math.max(store.bestFree || 0, dive.total);
  }
  save();
  showEnd();
}

function showEnd() {
  const zone = zoneFor(dive.total);
  $('#end-kind').textContent = dive.kind === 'free' ? 'Free dive'
    : dive.key === todayKey() ? 'Today’s dive' : `Dive for ${dayLabel(dive.key)}`;
  const el = $('#end-depth');
  el.dataset.value = 0;
  countTo(el, dive.total, 1800);
  $('#end-zone').textContent = dive.total >= FULL_DIVE ? 'You touched the floor of the Challenger Deep.' : `You reached the ${zone.name.toLowerCase()}.`;

  $('#log').innerHTML = dive.rounds.map((r, i) => {
    const p = byId.get(r.q);
    const ans = r.aid >= 0 ? esc(p.a[r.aid][0]) : 'No answer';
    const all = p.a.map((names, k) => `<li class="${k === r.aid ? 'is-yours' : ''}">${esc(names[0])}</li>`).join('');
    return `<li><details>
      <summary>
        <span class="log__q">${i + 1}. ${esc(p.q)}</span>
        <span class="log__a ${r.aid < 0 ? 'is-empty' : ''}">${ans}</span>
        <span class="log__d">${r.depth ? fmt(r.depth) : '0'}</span>
        <span class="log__bar"><i style="transform:scaleX(${(r.depth / MAX_DEPTH).toFixed(3)});animation-delay:${0.15 * i}s"></i></span>
      </summary>
      <p class="log__hint">All ${fmt(p.a.length)} accepted answers, most said first</p>
      <ul class="log__all">${all}</ul>
    </details></li>`;
  }).join('');
  $('#again').textContent = dive.kind === 'free' ? 'Dive again' : 'Free dive';
  setDepth(dive.total);
  show('end');
}

function shareText() {
  const bars = '▁▂▃▄▅▆▇█';
  const line = dive.rounds.map((r) => (r.aid < 0 ? '·' : bars[Math.min(7, Math.floor((r.depth / MAX_DEPTH) * 8))])).join('');
  const head = dive.kind === 'daily' ? `Duke’s Fathom, ${dayLabel(dive.key)}` : 'Duke’s Fathom free dive';
  return `${head}\n${fmt(dive.total)} fathoms, ${zoneFor(dive.total).name.toLowerCase()}\n${line}\n${location.origin}`;
}

$('#share').addEventListener('click', async () => {
  const text = shareText();
  try {
    if (navigator.share && matchMedia('(pointer: coarse)').matches) await navigator.share({ text });
    else { await navigator.clipboard.writeText(text); toast('Result copied'); }
  } catch { /* share sheet dismissed */ }
});

/* ---------------- Wiring ---------------- */
$('#play-daily').addEventListener('click', () => startDaily());
$('#view-today').addEventListener('click', () => startDaily());
$('#play-free').addEventListener('click', startFree);
$('#play-free-2').addEventListener('click', startFree);
$('#again').addEventListener('click', startFree);
$('#home').addEventListener('click', renderHome);
$('#quit').addEventListener('click', () => {
  if (round) { round.locked = true; cancelAnimationFrame(round.raf); }
  renderHome();
});

for (const b of document.querySelectorAll('[data-open]')) {
  b.addEventListener('click', () => {
    if (b.dataset.open === 'archive') renderArchive();
    $(`#${b.dataset.open}`).showModal();
  });
}

function renderArchive() {
  const list = $('#archive-list');
  list.innerHTML = '';
  for (let k = 0; k < 14; k++) {
    const d = new Date();
    d.setDate(d.getDate() - k);
    const key = todayKey(d);
    const rec = store.days[key];
    const li = document.createElement('li');
    const btn = document.createElement('button');
    const status = rec?.done ? `${fmt(rec.total)} fathoms` : rec ? 'In progress' : 'Not dived';
    btn.innerHTML = `<span>${k === 0 ? 'Today' : esc(dayLabel(key))}</span><span class="done">${status}</span>`;
    btn.addEventListener('click', () => { $('#archive').close(); startDaily(key); });
    li.append(btn);
    list.append(li);
  }
}

addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && document.body.dataset.screen === 'reveal' && document.activeElement?.id !== 'next') {
    e.preventDefault();
    $('#next').click();
  }
});

/* ---------------- Boot ---------------- */
(async () => {
  try {
    const res = await fetch('/data/questions.json');
    bank = await res.json();
    byId = new Map(bank.map((p) => [p.id, p]));
    lexicon = buildLexicon(bank);
  } catch {
    toast('Couldn’t load the prompts. Check your connection and reload.');
    return;
  }
  // Drop saved dives that reference prompts that no longer exist.
  for (const [k, d] of Object.entries(store.days)) {
    if (d.rounds?.some((r) => !byId.has(r.q))) delete store.days[k];
  }
  save();
  renderHome();
})();
