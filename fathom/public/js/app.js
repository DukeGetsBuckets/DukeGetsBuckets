import { matchGuess, buildLexicon } from './match.js';
import { RANKS } from './ranks.js';
import {
  ROUNDS, SECONDS, TIERS, MAX_METERS, METERS_PER_POINT, tierFor, tierForRank, ranking, pickPrompts, todayKey,
} from './rarity.js';

const $ = (sel) => document.querySelector(sel);
const fmt = (n) => Math.round(n).toLocaleString('en-US');
const STORE = 'dukedive:v3';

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
// The ocean is three stacked paintings, shown zoomed in. It follows the diver
// down: every point you score sinks you 10 meters, to the trench floor at 7,000 m.
const column = document.createElement('div');
column.className = 'sea__column';
const drift = document.createElement('div');
drift.className = 'sea__drift';
for (const src of ['/img/hero.webp', '/img/deep-1.webp', '/img/deep-2.webp']) {
  const img = document.createElement('img');
  img.alt = '';
  img.decoding = 'async';
  img.src = src;
  img.addEventListener('load', () => setDepth(currentDepth, true));
  drift.append(img);
}
const rays = document.createElement('div');
rays.className = 'sea__rays';
drift.append(rays);
column.append(drift);
$('.sea__art').append(column);

let currentDepth = 0;
function setDepth(meters, instant = false) {
  currentDepth = meters;
  const t = Math.min(1, meters / MAX_METERS);
  document.documentElement.style.setProperty('--dive', t.toFixed(4));
  const travel = Math.max(0, column.offsetHeight - innerHeight);
  if (instant) column.style.transition = 'none';
  column.style.setProperty('--pan', `${(-t * travel).toFixed(1)}px`);
  if (instant) requestAnimationFrame(() => { column.style.transition = ''; });
  const label = $('#gauge-level');
  if (instant) { label.dataset.value = meters; label.textContent = `${fmt(meters)} m`; } else countTo(label, meters, 2400, ' m');
}
addEventListener('resize', () => setDepth(currentDepth, true));

const metersOf = (rounds) => rounds.reduce((sum, r) => sum + (r.points || 0), 0) * METERS_PER_POINT;

// Gauge: a depth tape. The marker stays put and a 1,000 m window of the ruler
// scrolls under it, a mark every 50 m and a label every 100 m.
(() => {
  const ticks = $('.gauge__ticks');
  for (let m = 0; m <= MAX_METERS; m += 50) {
    const el = document.createElement('div');
    el.className = `gauge__tick${m % 100 ? ' is-minor' : ''}${m % 1000 ? '' : ' is-major'}`;
    el.style.top = `${(m / MAX_METERS) * 100}%`;
    if (m % 100 === 0) el.innerHTML = `<span>${m ? `${fmt(m)} m` : 'Surface'}</span>`;
    ticks.append(el);
  }
  $('#legend').innerHTML = TIERS.slice().reverse()
    .map((t) => `<li class="t${t.level}"><b>${t.name}</b><span>${t.points} points, ${fmt(t.points * METERS_PER_POINT)} m</span></li>`).join('');
})();

// Marine snow: slow organic particles that rush upward when you sink.
const snow = (() => {
  const canvas = $('.sea__snow');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (reduced) return { burst() {} };
  const ctx = canvas.getContext('2d');
  let w = 0; let h = 0; let flakes = []; let bubbles = []; let rush = 0;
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
    bubbles = [];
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
      const tw = f.glow ? 0.55 + 0.45 * Math.sin(now / 700 + f.p * 9) : 1; // bioluminescent specks pulse
      ctx.fillStyle = f.glow ? `rgba(159,242,220,${(f.a + 0.3) * tw})` : `rgba(230,242,238,${f.a})`;
      if (f.glow) { ctx.shadowBlur = 8; ctx.shadowColor = 'rgba(159,242,220,0.9)'; }
      ctx.fill();
      ctx.shadowBlur = 0;
    }
    // Rising bubbles: a few wobbling rings drifting up, more while you sink.
    if (bubbles.length < 14 && Math.random() < 0.02 + rush * 0.05) {
      bubbles.push({ x: Math.random() * w, y: h + 10, r: Math.random() * 3 + 1.5, v: Math.random() * 0.6 + 0.5, p: Math.random() * 6 });
    }
    ctx.lineWidth = 1;
    for (const b of bubbles) {
      b.y -= (b.v + rush * 0.8) * dt;
      b.p += 0.06 * dt;
      b.x += Math.sin(b.p) * 0.4 * dt;
      ctx.beginPath();
      ctx.arc(b.x, b.y, b.r, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(230,242,238,0.35)';
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(b.x - b.r * 0.35, b.y - b.r * 0.35, b.r * 0.25, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(230,242,238,0.4)';
      ctx.fill();
    }
    bubbles = bubbles.filter((b) => b.y > -10);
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

function countTo(el, target, ms = 1200, suffix = '') {
  const from = Number(el.dataset.value || 0);
  el.dataset.value = target;
  if (matchMedia('(prefers-reduced-motion: reduce)').matches || from === target) { el.textContent = fmt(target) + suffix; return; }
  const t0 = performance.now();
  const step = (now) => {
    const k = Math.min(1, (now - t0) / ms);
    const e = 1 - Math.pow(1 - k, 3);
    el.textContent = fmt(from + (target - from) * e) + suffix;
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

async function api(path, body, ms = 2500) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    const res = await fetch(path, {
      method: body ? 'POST' : 'GET',
      headers: body ? { 'content-type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      signal: ctrl.signal,
    });
    if (!res.ok) return ms > 2500 ? { error: (await res.json().catch(() => ({}))).error || 'Something went wrong' } : null;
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
  document.body.classList.remove('is-golden', 'is-purple');
  const key = todayKey();
  const today = store.days[key];
  const done = Boolean(today?.done);
  $('#home-done').hidden = !done;
  $('.screen--home > .home__actions').hidden = done;
  const playBtn = $('#play-daily');
  playBtn.textContent = today && !done ? `Continue today’s dive (${today.rounds.length + 1} of ${ROUNDS})` : 'Start today’s dive';
  if (done) {
    $('#home-depth').textContent = `${fmt(today.total * METERS_PER_POINT)} m`;
    $('#home-points').textContent = fmt(today.total);
  }
  const played = Object.values(store.days).filter((d) => d.done);
  $('#record').hidden = !played.length;
  $('#rec-streak').textContent = streak();
  $('#rec-best').textContent = `${fmt(Math.max(0, ...played.map((d) => d.total), store.bestFree || 0) * METERS_PER_POINT)} m`;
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
    saved.rounds.push({ q: p.id, guess: null, aid: -1, level: 0, points: 0 });
  }
  save();
  setDepth(metersOf(dive.rounds), true);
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
  document.body.classList.remove('is-golden', 'is-purple');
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
  const tier = match ? tierFor(p, aid, counts) : null;
  const entry = {
    q: p.id, guess, aid, level: tier ? tier.level : 0, points: tier ? tier.points : 0,
    typo: Boolean(match) && match.how !== 'exact', reason,
  };
  dive.rounds.push(entry);
  dive.total += entry.points;
  if (dive.kind === 'daily') {
    const d = store.days[dive.key];
    d.rounds = dive.rounds; d.total = dive.total; delete d.started;
    save();
  }
  await pop(entry);
  if (dive.rounds.at(-1) === entry) reveal(entry, counts);
}

// The result pops up in the middle of the screen before the reveal.
function pop(entry) {
  const el = $('#pop');
  el.className = `pop t${entry.level}`;
  $('#pop-name').textContent = entry.level ? TIERS[entry.level - 1].name : entry.reason === 'air' ? 'Out of air' : 'No answer';
  $('#pop-points').textContent = entry.points ? `+${entry.points}` : '0';
  $('#pop-meters').textContent = entry.points ? `${fmt(entry.points * METERS_PER_POINT)} m deeper` : 'No points this time';
  $('#pop-answer').textContent = entry.aid >= 0 ? byId.get(entry.q).a[entry.aid][0] : '';
  // Confetti for the two rarest tiers: gold coins and sparks, or purple sparks.
  const burst = $('#pop-burst');
  burst.innerHTML = '';
  if (entry.level >= 5 && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
    const gold = entry.level === 6;
    const colors = gold ? ['#fff6c4', '#ffd84a', '#ffffff', '#ffb200', '#fff'] : ['#e9dcff', '#c19bff', '#ffffff', '#9d6bff'];
    const n = gold ? 90 : 40;
    const reach = Math.max(innerWidth, innerHeight) * (gold ? 0.75 : 0.5);
    for (let k = 0; k < n; k++) {
      const a = Math.random() * Math.PI * 2;
      const dist = reach * (0.35 + Math.random() * 0.65);
      const i = document.createElement('i');
      i.style.cssText = `--dx:${(Math.cos(a) * dist).toFixed(0)}px;--dy:${(Math.sin(a) * dist + 120).toFixed(0)}px;`
        + `--r:${Math.round(Math.random() * 720 - 360)}deg;--s:${(gold ? 6 : 4) + Math.random() * (gold ? 12 : 7)}px;`
        + `--c:${colors[k % colors.length]};--t:${(1.1 + Math.random() * 1.1).toFixed(2)}s;--d:${(Math.random() * (gold ? 0.6 : 0.3)).toFixed(2)}s;`
        + (Math.random() < 0.4 ? '--round:2px;' : '');
      burst.append(i);
    }
    // A second wave for gold
    if (gold) setTimeout(() => { for (const i of [...burst.children].slice(0, 45)) { i.style.animation = 'none'; void i.offsetWidth; i.style.animation = ''; i.style.setProperty('--d', '0s'); } }, 1300);
  }
  el.hidden = false;
  void el.offsetWidth;
  el.classList.add('is-on');
  document.body.classList.toggle('is-golden', entry.level === 6);
  document.body.classList.toggle('is-purple', entry.level === 5);
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      removeEventListener('keydown', key);
      el.removeEventListener('click', done);
      el.classList.remove('is-on');
      setTimeout(() => { el.hidden = true; }, 300);
      resolve();
    };
    const key = (e) => { if (e.key === 'Enter' || e.key === ' ' || e.key === 'Escape') { e.preventDefault(); done(); } };
    const timer = setTimeout(done, entry.level === 6 ? 3200 : entry.level === 5 ? 2500 : 1600);
    el.addEventListener('click', done);
    setTimeout(() => addEventListener('keydown', key), 250);
  });
}

function reveal(entry, counts) {
  const p = byId.get(entry.q);
  const { s, order } = ranking(p, counts);
  const tierAt = (idx) => tierForRank(order.indexOf(idx), p.a.length);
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
  $('#rev-tier-gain').textContent = entry.points
    ? `+${entry.points} points, ${fmt(entry.points * METERS_PER_POINT)} m deeper`
    : 'You stay at this depth.';
  tier.querySelectorAll('.tier__pips li').forEach((li, k) => {
    li.classList.toggle('is-on', k < entry.level);
    li.style.animationDelay = `${0.25 + k * 0.09}s`;
  });

  const max = s[order[0]];
  const row = (idx) => `<li class="${idx === entry.aid ? 'is-yours' : ''}"><span>${esc(p.a[idx][0])} <em class="t${tierAt(idx).level}">${tierAt(idx).name}</em></span><span class="bar"><i style="transform:scaleX(${Math.max(0.02, s[idx] / max).toFixed(3)})"></i></span></li>`;
  $('#rev-common').innerHTML = order.slice(0, 3).map(row).join('');
  $('#rev-rare').innerHTML = order.slice(-3).reverse().map(row).join('');
  const rank = order.indexOf(entry.aid) + 1;
  $('#rev-total').textContent = entry.aid < 0
    ? `${fmt(p.a.length)} answers would have counted.`
    : `${fmt(p.a.length)} answers counted. Yours ranks ${fmt(rank)} of ${fmt(p.a.length)} by how often it’s said.`;

  $('#next').textContent = i < ROUNDS ? 'Dive deeper' : dive.kind === 'ranked' ? 'See who won' : 'See your dive';
  show('reveal');
  $('#next').focus({ preventScroll: true });
  setDepth(metersOf(dive.rounds));
  if (entry.level) snow.burst(entry.level * 0.9);
}

$('#next').addEventListener('click', () => (dive.rounds.length >= ROUNDS ? finish() : nextRound()));

function finish() {
  if (dive.kind === 'ranked') return finishRanked();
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
  document.body.classList.remove('is-golden', 'is-purple');
  $('#end-kind').textContent = dive.kind === 'free' ? 'Free dive'
    : dive.key === todayKey() ? 'Today’s dive' : `Dive for ${dayLabel(dive.key)}`;
  const el = $('#end-depth');
  el.dataset.value = 0;
  countTo(el, dive.total * METERS_PER_POINT, 2000);
  const best = Math.max(0, ...dive.rounds.map((r) => r.level));
  $('#end-points').textContent = fmt(dive.total);
  $('#end-best').textContent = best ? `Best catch: ${TIERS[best - 1].name}.` : '';

  $('#log').innerHTML = dive.rounds.map((r, i) => {
    const p = byId.get(r.q);
    if (!p) {
      return `<li><div class="log__retired"><span class="log__q">${i + 1}. A retired question</span>
        <span class="log__d t${r.level}">${r.level ? `${TIERS[r.level - 1].name} +${r.points}` : 'No points'}</span></div></li>`;
    }
    const ans = r.aid >= 0 ? esc(p.a[r.aid][0]) : 'No answer';
    const all = p.a.map((names, k) => `<li class="${k === r.aid ? 'is-yours' : ''}">${esc(names[0])}</li>`).join('');
    return `<li><details>
      <summary>
        <span class="log__q">${i + 1}. ${esc(p.q)}</span>
        <span class="log__a ${r.aid < 0 ? 'is-empty' : ''}">${ans}</span>
        <span class="log__d t${r.level}">${r.level ? `${TIERS[r.level - 1].name} +${r.points}` : 'No points'}</span>
        <span class="log__bar t${r.level}"><i style="transform:scaleX(${(r.points / 100).toFixed(3)});animation-delay:${0.15 * i}s"></i></span>
      </summary>
      <p class="log__hint">All ${fmt(p.a.length)} accepted answers, most said first</p>
      <ul class="log__all">${all}</ul>
    </details></li>`;
  }).join('');
  $('#again').textContent = dive.kind === 'free' ? 'Dive again' : 'Free dive';
  setDepth(metersOf(dive.rounds));
  show('end');
}

function shareText() {
  const bars = '▁▂▃▄▅▆▇█';
  const line = dive.rounds.map((r) => (r.level ? bars[r.level + (r.level === 6 ? 1 : 0)] : '·')).join('');
  const head = dive.kind === 'daily' ? `DukeDive, ${dayLabel(dive.key)}` : 'DukeDive free dive';
  const best = Math.max(0, ...dive.rounds.map((r) => r.level));
  const bestLine = best ? `\nBest catch: ${TIERS[best - 1].name}` : '';
  return `${head}\nDove ${fmt(dive.total * METERS_PER_POINT)} m (${fmt(dive.total)} points)${bestLine}\n${line}\n${location.origin}`;
}

$('#share').addEventListener('click', async () => {
  const text = shareText();
  try {
    if (navigator.share && matchMedia('(pointer: coarse)').matches) await navigator.share({ text });
    else { await navigator.clipboard.writeText(text); toast('Result copied'); }
  } catch { /* share sheet dismissed */ }
});

/* ---------------- Ranked ---------------- */
const TOKEN_KEY = 'dukedive:token';
const token = () => {
  let t = localStorage.getItem(TOKEN_KEY);
  if (!t) { t = crypto.randomUUID() + crypto.randomUUID(); localStorage.setItem(TOKEN_KEY, t); }
  return t;
};
let me = null;

function renderRank(p) {
  const rank = p ? p.rank : 0;
  const progress = p ? p.progress : 0;
  $('#ranked-title').textContent = RANKS[rank].name;
  $('#ranked-title').className = `rank__name r${rank}`;
  $('#rank-player').textContent = p ? p.name : 'New diver';
  $('#rankbar-fill').style.transform = `scaleX(${progress / 100})`;
  $('#rankbar').setAttribute('aria-valuenow', progress);
  $('#rank-progress').textContent = `${progress}%`;
  $('#rank-next').textContent = rank < RANKS.length - 1 ? RANKS[rank + 1].name : 'the top';
  $('#rank-record').textContent = p && p.wins + p.losses + p.ties ? `. Record ${p.wins}–${p.losses}${p.ties ? `–${p.ties}` : ''}` : '';
}

async function loadBoard() {
  const res = await api('/api/ranked/leaderboard', null, 8000);
  const board = $('#board');
  if (!res?.players) { board.innerHTML = '<li class="board__empty">The leaderboard needs a connection.</li>'; return; }
  if (!res.players.length) { board.innerHTML = '<li class="board__empty">No ranked matches yet. Be the first diver on the board.</li>'; return; }
  board.innerHTML = res.players.map((p, i) => `<li class="${me && p.name === me.name ? 'is-you' : ''}">
    <span class="board__pos">${i + 1}</span><span class="board__name">${esc(p.name)}</span>
    <span class="board__rank r${p.rank}">${esc(p.rankName)} ${p.progress}%</span>
    <span class="board__rec">${p.wins}–${p.losses}</span></li>`).join('');
}

function askName() {
  const sheet = $('#name-sheet');
  $('#name-input').value = me?.name || '';
  sheet.showModal();
  return new Promise((resolve) => {
    sheet.addEventListener('close', () => {
      const name = $('#name-input').value.trim();
      resolve(sheet.returnValue === 'save' && name ? name : null);
    }, { once: true });
  });
}

async function openRanked() {
  show('ranked');
  setDepth(0);
  renderRank(me);
  loadBoard();
  const res = await api('/api/ranked/me', { token: token() }, 8000);
  if (res && !res.error) { me = res.player; renderRank(me); }
}

async function ensureName() {
  if (me) return true;
  const name = await askName();
  if (!name) return false;
  const res = await api('/api/ranked/me', { token: token(), name }, 8000);
  if (!res?.player) { toast(res?.error || 'Couldn’t save your name. Check your connection.'); return false; }
  me = res.player;
  renderRank(me);
  return true;
}

$('#rename').addEventListener('click', async () => {
  const name = await askName();
  if (!name) return;
  const res = await api('/api/ranked/me', { token: token(), name }, 8000);
  if (res?.player) { me = res.player; renderRank(me); loadBoard(); }
});

async function findMatch() {
  if (!(await ensureName())) return;
  const btn = $('#find-match');
  btn.disabled = true;
  btn.textContent = 'Finding a diver';
  const res = await api('/api/ranked/start', { token: token() }, 10000);
  btn.disabled = false;
  btn.textContent = 'Find a match';
  if (!res?.match) { toast(res?.error || 'Ranked needs a connection. Try again.'); return; }
  me = res.player;
  dive = {
    kind: 'ranked', key: null, match: res.match, opponent: res.opponent,
    prompts: res.prompts.map((id) => byId.get(id)), rounds: [], total: 0,
  };
  $('#vs-you').textContent = me.name;
  $('#vs-them').textContent = res.opponent.name;
  $('#vs-rank').textContent = res.opponent.bot ? `${res.opponent.rankName}, house bot` : res.opponent.rankName;
  show('versus');
  setDepth(0);
  setTimeout(nextRound, 2200);
}
$('#find-match').addEventListener('click', findMatch);

async function finishRanked() {
  document.body.classList.remove('is-golden', 'is-purple');
  const answers = dive.rounds.map((r) => r.aid);
  let res = null;
  for (let tries = 0; tries < 3 && !res?.result; tries++) {
    res = await api('/api/ranked/finish', { token: token(), match: dive.match, answers }, 10000);
    if (res?.error) break;
  }
  if (!res?.result) { toast(res?.error || 'Couldn’t score the match. Check your connection.'); openRanked(); return; }
  me = res.player;
  const sheet = $('#ranked-result');
  const titles = { win: 'You won', loss: 'You lost', tie: 'Dead even' };
  $('#rr-title').textContent = titles[res.result];
  $('#rr-title').className = `result__title is-${res.result}`;
  $('#rr-you').textContent = fmt(res.you.total);
  $('#rr-them').textContent = fmt(res.opponent.total);
  $('#rr-name').textContent = res.opponent.bot ? `${res.opponent.name} (house bot)` : res.opponent.name;
  $('#rr-them-head').textContent = res.opponent.name;
  const cell = (p, aid, pts, other) => {
    const name = aid >= 0 ? esc(p.a[aid][0]) : '<span class="muted">No answer</span>';
    return `<td class="${pts > other ? 'is-better' : ''}">${name}<b>+${pts}</b></td>`;
  };
  $('#rr-rows').innerHTML = dive.prompts.map((p, i) => `<tr><th scope="row">${esc(p.q)}</th>
    ${cell(p, res.you.answers[i], res.you.points[i], res.opponent.points[i])}
    ${cell(p, res.opponent.answers[i], res.opponent.points[i], res.you.points[i])}</tr>`).join('');

  const fill = $('#rr-fill');
  const promoted = me.rank > res.before.rank;
  const demoted = me.rank < res.before.rank;
  fill.style.transition = 'none';
  fill.style.transform = `scaleX(${res.before.progress / 100})`;
  fill.className = `rankbar__fill is-${res.result}`;
  const sign = res.step > 0 ? `+${res.step}%` : res.step < 0 ? `−${-res.step}%` : 'No change';
  $('#rr-rank').textContent = promoted ? `${sign}. Promoted to ${me.rankName}!`
    : demoted ? `${sign}. Dropped to ${me.rankName}.`
    : `${sign}. ${me.rankName}, ${me.progress}% to ${me.rank < RANKS.length - 1 ? RANKS[me.rank + 1].name : 'the top'}.`;
  sheet.showModal();
  requestAnimationFrame(() => {
    fill.style.transition = '';
    fill.style.transform = `scaleX(${promoted ? 1 : demoted ? 0 : me.progress / 100})`;
    if (promoted || demoted) setTimeout(() => {
      fill.style.transition = 'none';
      fill.style.transform = `scaleX(${promoted ? 0 : 1})`;
      requestAnimationFrame(() => { fill.style.transition = ''; fill.style.transform = `scaleX(${me.progress / 100})`; });
    }, 1300);
  });
  if (res.result === 'win') snow.burst(5);
  sheet.addEventListener('close', () => (sheet.returnValue === 'again' ? findMatch() : openRanked()), { once: true });
}

/* ---------------- Wiring ---------------- */
for (const b of document.querySelectorAll('[data-go]')) {
  b.addEventListener('click', () => (b.dataset.go === 'ranked' ? openRanked() : renderHome()));
}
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
    const status = rec?.done ? `${fmt(rec.total * METERS_PER_POINT)} m` : rec ? 'In progress' : 'Not dived';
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
  // When the question bank changes, an unfinished day may no longer match that day's
  // prompts: start it fresh. Finished days stay, so streaks and records survive.
  for (const [k, d] of Object.entries(store.days)) {
    if (d.done) continue;
    const picks = pickPrompts(bank, `fathom:${k}`);
    if (d.rounds?.some((r, i) => r.q !== picks[i]?.id)) delete store.days[k];
  }
  save();
  renderHome();
})();
