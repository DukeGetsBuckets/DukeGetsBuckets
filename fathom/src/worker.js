// Fathom API: records which answer each diver gave so rarity reflects real players.
// Static files in /public are served by Workers Assets before this code runs.
import bank from '../public/data/questions.json';

const sizes = new Map(bank.map((p) => [p.id, p.a.length]));

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });

// Create the table on first use so a fresh database works without a manual migration.
let ready = null;
const ensureSchema = (db) =>
  (ready ??= db
    .prepare('CREATE TABLE IF NOT EXISTS answer_counts (qid TEXT NOT NULL, aid INTEGER NOT NULL, n INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (qid, aid))')
    .run()
    .catch((err) => { ready = null; throw err; }));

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

  if (url.pathname.startsWith('/api/')) return json({ error: 'Not found' }, 404);
  return env.ASSETS.fetch(request);
}
