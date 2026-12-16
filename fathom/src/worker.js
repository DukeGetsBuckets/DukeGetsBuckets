// Fathom API: records which answer each diver gave so rarity reflects real players.
// Static files in /public are packed into static.gen.js by `npm run build` and served from memory.
import bank from '../public/data/questions.json';
import files from './static.gen.js';

const decoded = new Map();
function serveStatic(request, url) {
  let path = url.pathname;
  if (!files[path]) {
    if (/\.[a-z0-9]+$/i.test(path)) return new Response('Not found', { status: 404 });
    path = '/index.html'; // any page path opens the game
  }
  const file = files[path];
  const etag = `"${file.b64.length.toString(36)}-${file.b64.slice(-12).replace(/[^a-z0-9]/gi, '')}"`;
  if (request.headers.get('if-none-match') === etag) return new Response(null, { status: 304, headers: { etag } });
  if (!decoded.has(path)) decoded.set(path, Uint8Array.from(atob(file.b64), (c) => c.charCodeAt(0)));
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
  return serveStatic(request, url);
}
