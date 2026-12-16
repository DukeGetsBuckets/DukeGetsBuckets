import { matchGuess, buildLexicon } from './match.js';
import {
  ROUNDS, SECONDS, TIERS, MAX_SCORE, shares, tierFor, tierForShare, overallTier, pickPrompts, todayKey,
} from './rarity.js';

const $ = (sel) => document.querySelector(sel);
const fmt = (n) => Math.round(n).toLocaleString('en-US');
const STORE = 'dukedive:v2';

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
// The ocean is three stacked paintings, shown zoomed in. It follows the diver down:
// every round sinks you a little, and rarer answers sink you further.
const STEP_START = 0.5; // when a prompt appears
const STEP_ANSWER = 0.5; // plus the tier level when it's answered
const FULL_DIVE = ROUNDS * (STEP_START + STEP_ANSWER + TIERS.length); // 56

const column = document.createElement('div');
column.className = 'sea__column';
for (const src of ['/img/hero.webp', '/img/deep-1.webp', '/img/deep-2.webp']) {
  const img = document.createElement('img');
  img.alt = '';
  img.decoding = 'async';
  img.src = src;
  img.addEventListener('load', () => setDepth(currentDepth, true));
  column.append(img);
}
$('.sea__art').append(column);

let currentDepth = 0;
function setDepth(progress, instant = false) {
  currentDepth = progress;
  const t = Math.min(1, progress / FULL_DIVE);
  document.documentElement.style.setProperty('--dive', t.toFixed(4));
  const travel = Math.max(0, column.offsetHeight - innerHeight);
  if (instant) column.style.transition = 'none';
  column.style.setProperty('--pan', `${(-t * travel).toFixed(1)}px`);
  if (instant) requestAnimationFrame(() => { column.style.transition = ''; });
  const level = [...TIERS].reverse().find((tier) => t >= levelMark(tier.level));
  $('#gauge-level').textContent = t === 0 ? 'Surface' : level ? level.name : 'Surface';
}
addEventListener('resize', () => setDepth(currentDepth, true));

// Where a level begins: a finished dive whose answers average this tier
// (rounded, as overallTier does) comes to rest at or below this mark.
const levelMark = (level) => (ROUNDS * (STEP_START + STEP_ANSWER + level - 0.5)) / FULL_DIVE;

const progressOf = (rounds, started = false) =>
  rounds.reduce((sum, r) => sum + STEP_START + STEP_ANSWER + r.level, 0) + (started ? STEP_START : 0);

// Gauge: the seven levels of the dive, from Splash near the top to 1 in DukeDive on the floor.
(() => {
  const ticks = $('.gauge__ticks');
  for (const tier of TIERS) {
    const el = document.createElement('div');
    el.className = `gauge__tick t${tier.level}`;
    el.style.top = `${levelMark(tier.level) * 100}%`;
    el.innerHTML = `<span>${tier.name}</span>`;
    ticks.append(el);
  }
  $('#legend').innerHTML = TIERS.slice().reverse()
    .map((t) => `<li class="t${t.level}"><b>${t.name}</b><span>${t.blurb}</span></li>`).join('');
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
    $('#home-score').textContent = today.total;
    $('#home-tier').textContent = overallTier(today.total).name;
  }
  const played = Object.values(store.days).filter((d) => d.done);
  $('#record').hidden = !played.length;
  $('#rec-streak').textContent = streak();
  $('#rec-best').textContent = Math.max(0, ...played.map((d) => d.total), store.bestFree || 0);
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
    saved.rounds.push({ q: p.id, guess: null, aid: -1, level: 0 });
  }
  save();
  setDepth(progressOf(dive.rounds), true);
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
  setDepth(progressOf(dive.rounds, true));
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
  const level = match ? tierFor(p, aid, counts).level : 0;
  const entry = { q: p.id, guess, aid, level, typo: Boolean(match) && match.how !== 'exact', reason };
  dive.rounds.push(entry);
  dive.total += level;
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
    $('#rev-note').textContent = 'No answer this time, so no points.';
  } else {
    const name = p.a[entry.aid][0];
    $('#rev-answer').textContent = name;
    const counted = entry.typo ? `Counted “${entry.guess}” as ${name}. ` : '';
    $('#rev-note').textContent = counted + oneIn(s[entry.aid]);
  }
  const tier = $('#rev-tier');
  tier.className = `tier t${entry.level}`;
  $('#rev-tier-name').textContent = entry.level ? TIERS[entry.level - 1].name : 'No points';
  tier.querySelectorAll('.tier__pips li').forEach((li, k) => {
    li.classList.toggle('is-on', k < entry.level);
    li.style.animationDelay = `${0.25 + k * 0.09}s`;
  });

  const max = s[order[0]];
  const row = (idx) => `<li class="${idx === entry.aid ? 'is-yours' : ''}"><span>${esc(p.a[idx][0])} <em class="t${tierForShare(s[idx]).level}">${tierForShare(s[idx]).name}</em></span><span class="bar"><i style="transform:scaleX(${Math.max(0.02, s[idx] / max).toFixed(3)})"></i></span></li>`;
  $('#rev-common').innerHTML = order.slice(0, 3).map(row).join('');
  $('#rev-rare').innerHTML = order.slice(-3).reverse().map(row).join('');
  const rank = order.indexOf(entry.aid) + 1;
  $('#rev-total').textContent = entry.aid < 0
    ? `${fmt(p.a.length)} answers would have counted.`
    : `${fmt(p.a.length)} answers counted. Yours ranks ${fmt(rank)} of ${fmt(p.a.length)} by how often it’s said.`;

  $('#next').textContent = i >= ROUNDS ? 'See your dive' : 'Dive deeper';
  show('reveal');
  $('#next').focus({ preventScroll: true });
  setDepth(progressOf(dive.rounds));
  if (entry.level) snow.burst(entry.level * 0.8);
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
  const overall = overallTier(dive.total);
  $('#end-kind').textContent = dive.kind === 'free' ? 'Free dive'
    : dive.key === todayKey() ? 'Today’s dive' : `Dive for ${dayLabel(dive.key)}`;
  const el = $('#end-score');
  el.dataset.value = 0;
  countTo(el, dive.total, 1600);
  const title = $('#end-title');
  title.textContent = overall.name;
  title.className = `end__tier t${overall.level}`;

  $('#log').innerHTML = dive.rounds.map((r, i) => {
    const p = byId.get(r.q);
    const ans = r.aid >= 0 ? esc(p.a[r.aid][0]) : 'No answer';
    const all = p.a.map((names, k) => `<li class="${k === r.aid ? 'is-yours' : ''}">${esc(names[0])}</li>`).join('');
    return `<li><details>
      <summary>
        <span class="log__q">${i + 1}. ${esc(p.q)}</span>
        <span class="log__a ${r.aid < 0 ? 'is-empty' : ''}">${ans}</span>
        <span class="log__d t${r.level}">${r.level ? TIERS[r.level - 1].name : 'No points'}</span>
        <span class="log__bar t${r.level}"><i style="transform:scaleX(${(r.level / TIERS.length).toFixed(3)});animation-delay:${0.15 * i}s"></i></span>
      </summary>
      <p class="log__hint">All ${fmt(p.a.length)} accepted answers, most said first</p>
      <ul class="log__all">${all}</ul>
    </details></li>`;
  }).join('');
  $('#again').textContent = dive.kind === 'free' ? 'Dive again' : 'Free dive';
  setDepth(progressOf(dive.rounds));
  show('end');
}

function shareText() {
  const bars = '▁▂▃▄▅▆▇█';
  const line = dive.rounds.map((r) => (r.level ? bars[r.level] : '·')).join('');
  const head = dive.kind === 'daily' ? `DukeDive, ${dayLabel(dive.key)}` : 'DukeDive free dive';
  const best = Math.max(0, ...dive.rounds.map((r) => r.level));
  const bestLine = best ? `\nBest catch: ${TIERS[best - 1].name}` : '';
  return `${head}\n${dive.total}/${MAX_SCORE}, rated ${overallTier(dive.total).name}${bestLine}\n${line}\n${location.origin}`;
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
    const status = rec?.done ? `${rec.total} of ${MAX_SCORE}` : rec ? 'In progress' : 'Not dived';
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
