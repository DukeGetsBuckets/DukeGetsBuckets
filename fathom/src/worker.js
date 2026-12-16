// Fathom API: records which answer each diver gave so rarity reflects real players.
// Static files in /public are packed into static.gen.js by `npm run build` and served from memory.
import bank from '../public/data/questions.json';
import files from './static.gen.js';
import { ROUNDS, tierFor, priorShares, pickPrompts } from '../public/js/rarity.js';
import { RANKS, WIN_STEP, LOSS_STEP, applyResult } from '../public/js/ranks.js';

const decoded = new Map();
function serveStatic(request, url) {
  let path = url.pathname;
  if (!files[path]) {
    if (/\.[a-z0-9]+$/i.test(path)) return new Response('Not found', { status: 404 });
    path = '/index.html'; // any page path opens the game
  }
  const file = files[path];
  const etag = file.bank ? `"${file.tag}"` : `"${file.b64.length.toString(36)}-${file.b64.slice(-12).replace(/[^a-z0-9]/gi, '')}"`;
  if (request.headers.get('if-none-match') === etag) return new Response(null, { status: 304, headers: { etag } });
  if (!decoded.has(path)) {
    decoded.set(path, file.bank ? new TextEncoder().encode(JSON.stringify(bank)) : Uint8Array.from(atob(file.b64), (c) => c.charCodeAt(0)));
  }
  const long = /^\/(fonts|img)\//.test(path);
  return new Response(request.method === 'HEAD' ? null : decoded.get(path), {
    headers: {
      'content-type': file.type,
      etag,
      'cache-control': long ? 'public, max-age=604800' : 'public, max-age=0, must-revalidate',
      'x-content-type-options': 'nosniff',
    },
  });
}

const sizes = new Map(bank.map((p) => [p.id, p.a.length]));
const byId = new Map(bank.map((p) => [p.id, p]));

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });

// Create the tables on first use so a fresh database works without a manual migration.
const SCHEMA = [
  'CREATE TABLE IF NOT EXISTS answer_counts (qid TEXT NOT NULL, aid INTEGER NOT NULL, n INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (qid, aid))',
  `CREATE TABLE IF NOT EXISTS players (id TEXT PRIMARY KEY, token TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
    rank INTEGER NOT NULL DEFAULT 0, progress INTEGER NOT NULL DEFAULT 0, wins INTEGER NOT NULL DEFAULT 0,
    losses INTEGER NOT NULL DEFAULT 0, ties INTEGER NOT NULL DEFAULT 0, updated INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS dives (id INTEGER PRIMARY KEY AUTOINCREMENT, player_id TEXT NOT NULL, name TEXT NOT NULL,
    rank INTEGER NOT NULL, prompts TEXT NOT NULL, answers TEXT NOT NULL, points TEXT NOT NULL, total INTEGER NOT NULL,
    bot INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL)`,
  'CREATE INDEX IF NOT EXISTS dives_rank ON dives (bot, rank)',
  `CREATE TABLE IF NOT EXISTS matches (id TEXT PRIMARY KEY, player_id TEXT NOT NULL, dive_id INTEGER NOT NULL,
    created INTEGER NOT NULL, done INTEGER NOT NULL DEFAULT 0)`,
];
let ready = null;
const ensureSchema = (db) =>
  (ready ??= db.batch(SCHEMA.map((q) => db.prepare(q))).catch((err) => { ready = null; throw err; }));

async function countsFor(db, qid) {
  await ensureSchema(db);
  const { results } = await db.prepare('SELECT aid, n FROM answer_counts WHERE qid = ?').bind(qid).all();
  const counts = {};
  for (const r of results) counts[r.aid] = r.n;
  return counts;
}

export default {
  async fetch(request, env) {
    try {
      return await handle(request, env);
    } catch (err) {
      console.error(err);
      // The game still works without live counts; it falls back to estimated rarity.
      return json({ error: 'Answer counts are unavailable right now' }, 503);
    }
  },
};

async function handle(request, env) {
  const url = new URL(request.url);

  if (url.pathname === '/api/counts' && request.method === 'GET') {
    const qid = url.searchParams.get('q') || '';
    if (!sizes.has(qid)) return json({ error: 'Unknown prompt' }, 404);
    return json({ counts: await countsFor(env.DB, qid) });
  }

  if (url.pathname === '/api/answer' && request.method === 'POST') {
    let body;
    try {
      body = await request.json();
    } catch {
      return json({ error: 'Send JSON: { q, a }' }, 400);
    }
    const qid = String(body?.q ?? '');
    const aid = Number(body?.a);
    const size = sizes.get(qid);
    if (size === undefined) return json({ error: 'Unknown prompt' }, 404);
    if (!Number.isInteger(aid) || aid < -1 || aid >= size) return json({ error: 'Unknown answer' }, 400);
    // Read the counts before this answer, so a diver's own pick doesn't make it look commoner.
    const counts = await countsFor(env.DB, qid);
    await env.DB.prepare(
      'INSERT INTO answer_counts (qid, aid, n) VALUES (?, ?, 1) ON CONFLICT (qid, aid) DO UPDATE SET n = n + 1'
    )
      .bind(qid, aid)
      .run();
    return json({ counts });
  }

  if (url.pathname.startsWith('/api/ranked/')) return ranked(request, env, url);
  if (url.pathname.startsWith('/api/')) return json({ error: 'Not found' }, 404);
  return serveStatic(request, url);
}

/* ---------------- Ranked ---------------- */
// Players are identified by a random secret their browser keeps; only its hash is stored.
async function sha256(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
const cleanName = (name) => String(name ?? '').replace(/[^\p{L}\p{N} _.'-]/gu, '').trim().slice(0, 18);
const view = (p) => ({
  name: p.name, rank: p.rank, rankName: RANKS[p.rank].name, progress: p.progress,
  wins: p.wins, losses: p.losses, ties: p.ties,
});

async function playerFor(db, token, name) {
  if (typeof token !== 'string' || token.length < 20 || token.length > 80) return null;
  const hash = await sha256(token);
  let p = await db.prepare('SELECT * FROM players WHERE token = ?').bind(hash).first();
  const wanted = cleanName(name);
  if (!p) {
    if (!wanted) return null;
    p = { id: crypto.randomUUID(), token: hash, name: wanted, rank: 0, progress: 0, wins: 0, losses: 0, ties: 0 };
    await db.prepare('INSERT INTO players (id, token, name, updated) VALUES (?, ?, ?, ?)').bind(p.id, hash, wanted, Date.now()).run();
  } else if (wanted && wanted !== p.name) {
    await db.prepare('UPDATE players SET name = ?, updated = ? WHERE id = ?').bind(wanted, Date.now(), p.id).run();
    p.name = wanted;
  }
  return p;
}

async function countsMap(db, ids) {
  const { results } = await db
    .prepare(`SELECT qid, aid, n FROM answer_counts WHERE qid IN (${ids.map(() => '?').join(',')})`)
    .bind(...ids)
    .all();
  const map = Object.fromEntries(ids.map((id) => [id, {}]));
  for (const r of results) map[r.qid][r.aid] = r.n;
  return map;
}

// When nobody near your rank has dived yet, you face the house diver: a bot whose
// answers are drawn from how often people give each one, a little rarer at higher ranks.
async function houseDive(db, rank) {
  const prompts = pickPrompts(bank, `house:${crypto.randomUUID()}`);
  const counts = await countsMap(db, prompts.map((p) => p.id));
  const answers = [];
  const points = [];
  for (const p of prompts) {
    if (Math.random() < 0.12 - rank * 0.01) { answers.push(-1); points.push(0); continue; }
    const w = priorShares(p.a.length).map((x) => Math.pow(x, 0.55 - rank * 0.04));
    let pick = Math.random() * w.reduce((a, b) => a + b, 0);
    let aid = 0;
    while (pick > w[aid] && aid < w.length - 1) pick -= w[aid++];
    answers.push(aid);
    points.push(tierFor(p, aid, counts[p.id]).points);
  }
  const total = points.reduce((a, b) => a + b, 0);
  const res = await db
    .prepare('INSERT INTO dives (player_id, name, rank, prompts, answers, points, total, bot, created) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)')
    .bind('house', 'House diver', rank, JSON.stringify(prompts.map((p) => p.id)), JSON.stringify(answers), JSON.stringify(points), total, Date.now())
    .run();
  return { id: res.meta.last_row_id, name: 'House diver', rank, bot: 1, prompts: JSON.stringify(prompts.map((p) => p.id)) };
}

async function ranked(request, env, url) {
  const db = env.DB;
  await ensureSchema(db);

  if (url.pathname === '/api/ranked/leaderboard' && request.method === 'GET') {
    const { results } = await db
      .prepare('SELECT name, rank, progress, wins, losses, ties FROM players WHERE wins + losses + ties > 0 ORDER BY rank DESC, progress DESC, wins DESC, updated ASC LIMIT 25')
      .all();
    return json({ players: results.map((p) => ({ ...p, rankName: RANKS[p.rank].name })) });
  }

  let body;
  try { body = await request.json(); } catch { return json({ error: 'Send JSON' }, 400); }
  if (request.method !== 'POST') return json({ error: 'Use POST' }, 405);

  if (url.pathname === '/api/ranked/me') {
    const p = await playerFor(db, body.token, body.name);
    return json({ player: p ? view(p) : null });
  }

  if (url.pathname === '/api/ranked/start') {
    const p = await playerFor(db, body.token, body.name);
    if (!p) return json({ error: 'Pick a diver name first' }, 400);
    // Prefer a real diver within one rank of you, then any real diver, then the house diver.
    // Skip stored dives whose prompts are no longer in the bank.
    const usable = (rows) => rows.find((r) => JSON.parse(r.prompts).every((q) => byId.has(q)));
    let opp = usable((await db
      .prepare('SELECT id, name, rank, bot, prompts FROM dives WHERE bot = 0 AND player_id != ? AND ABS(rank - ?) <= 1 ORDER BY RANDOM() LIMIT 25')
      .bind(p.id, p.rank).all()).results);
    opp ??= usable((await db
      .prepare('SELECT id, name, rank, bot, prompts FROM dives WHERE bot = 0 AND player_id != ? ORDER BY RANDOM() LIMIT 25')
      .bind(p.id).all()).results);
    opp ??= await houseDive(db, p.rank);
    const id = crypto.randomUUID();
    await db.prepare('INSERT INTO matches (id, player_id, dive_id, created) VALUES (?, ?, ?, ?)').bind(id, p.id, opp.id, Date.now()).run();
    return json({
      match: id,
      prompts: JSON.parse(opp.prompts),
      opponent: { name: opp.name, rank: opp.rank, rankName: RANKS[opp.rank].name, bot: Boolean(opp.bot) },
      player: view(p),
    });
  }

  if (url.pathname === '/api/ranked/finish') {
    const p = await playerFor(db, body.token);
    if (!p) return json({ error: 'Unknown diver' }, 403);
    const m = await db.prepare('SELECT * FROM matches WHERE id = ? AND player_id = ?').bind(String(body.match ?? ''), p.id).first();
    if (!m) return json({ error: 'Unknown match' }, 404);
    if (m.done) return json({ error: 'This match is already scored' }, 409);
    const opp = await db.prepare('SELECT * FROM dives WHERE id = ?').bind(m.dive_id).first();
    const ids = JSON.parse(opp.prompts);
    if (!ids.every((q) => byId.has(q))) return json({ error: 'This match used retired questions. Find a new match.' }, 410);
    const answers = Array.isArray(body.answers) ? body.answers.slice(0, ROUNDS).map(Number) : [];
    if (answers.length !== ids.length || answers.some((a, i) => !Number.isInteger(a) || a < -1 || a >= sizes.get(ids[i]))) {
      return json({ error: 'Send one answer per prompt' }, 400);
    }
    const counts = await countsMap(db, ids);
    // The client already recorded each answer during the round, and its pop showed the
    // tier from the counts before that. Take this player's own answer back out so the
    // server scores against the same counts the player saw.
    const points = answers.map((a, i) => {
      if (a < 0) return 0;
      const c = { ...(counts[ids[i]] || {}) };
      if (c[a] > 0) c[a] -= 1;
      return tierFor(byId.get(ids[i]), a, c).points;
    });
    const total = points.reduce((x, y) => x + y, 0);
    const result = total > opp.total ? 'win' : total < opp.total ? 'loss' : 'tie';
    const before = { rank: p.rank, progress: p.progress };
    const after = applyResult(before, result);
    const col = result === 'win' ? 'wins' : result === 'loss' ? 'losses' : 'ties';
    await db.batch([
      db.prepare(`UPDATE players SET rank = ?, progress = ?, ${col} = ${col} + 1, updated = ? WHERE id = ?`)
        .bind(after.rank, after.progress, Date.now(), p.id),
      db.prepare('UPDATE matches SET done = 1 WHERE id = ?').bind(m.id),
      db.prepare('INSERT INTO dives (player_id, name, rank, prompts, answers, points, total, bot, created) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)')
        .bind(p.id, p.name, p.rank, opp.prompts, JSON.stringify(answers), JSON.stringify(points), total, Date.now()),
    ]);
    p[col]++;
    Object.assign(p, after);
    return json({
      result,
      you: { total, points, answers },
      opponent: { name: opp.name, rankName: RANKS[opp.rank].name, bot: Boolean(opp.bot), total: opp.total, points: JSON.parse(opp.points), answers: JSON.parse(opp.answers) },
      before: { ...before, rankName: RANKS[before.rank].name },
      player: view(p),
      step: result === 'win' ? WIN_STEP : result === 'loss' ? -LOSS_STEP : 0,
    });
  }
  return json({ error: 'Not found' }, 404);
}
