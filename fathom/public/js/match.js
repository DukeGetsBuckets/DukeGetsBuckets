// Lenient answer matching.
// A guess is accepted when it is an exact match after normalisation, a
// singular/plural variant, a close misspelling (Damerau–Levenshtein, scaled
// to word length), or an unambiguous surname for prompts about people.

const LEADING_ARTICLES = /^(the|a|an)\s+/;

export function normalize(input) {
  return String(input)
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '') // strip accents: Pokémon -> pokemon
    .replace(/&/g, ' and ')
    .replace(/#/g, ' sharp ') // C# and C are different answers
    .replace(/♀/g, ' female').replace(/♂/g, ' male') // Nidoran♀ / Nidoran♂
    .replace(/-\s*$/, ' minus') // O- (blood type) is not O
    .replace(/['’`".]/g, '') // drop apostrophes and dots: St. Louis -> st louis
    .replace(/[^a-z0-9+]+/g, ' ') // any other punctuation becomes a space
    .trim()
    .replace(LEADING_ARTICLES, '')
    .replace(/\s+/g, ' ');
}

// Spaces are ignored when comparing, so "sponge bob" equals "spongebob".
export const compact = (s) => normalize(s).replace(/ /g, '');

// Cheap English singularisation, applied to both sides of a comparison.
export function singular(k) {
  if (k.length > 4 && k.endsWith('ies')) return k.slice(0, -3) + 'y';
  if (k.length > 4 && /(ches|shes|sses|xes|zes|oes)$/.test(k)) return k.slice(0, -2);
  if (k.length > 3 && k.endsWith('s') && !k.endsWith('ss') && !k.endsWith('us') && !k.endsWith('is')) return k.slice(0, -1);
  return k;
}

// Optimal string alignment distance (Damerau–Levenshtein with adjacent
// transpositions), so "dgo" -> "dog" costs 1.
export function editDistance(a, b, max = Infinity) {
  const n = a.length;
  const m = b.length;
  if (Math.abs(n - m) > max) return max + 1;
  if (!n) return m;
  if (!m) return n;
  let prev2 = new Array(m + 1).fill(0);
  let prev = Array.from({ length: m + 1 }, (_, j) => j);
  let cur = new Array(m + 1).fill(0);
  for (let i = 1; i <= n; i++) {
    cur[0] = i;
    let rowMin = cur[0];
    for (let j = 1; j <= m; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        v = Math.min(v, prev2[j - 2] + 1);
      }
      cur[j] = v;
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > max) return max + 1;
    [prev2, prev, cur] = [prev, cur, prev2];
  }
  return prev[m];
}

// How many typos a key of this length tolerates.
export function tolerance(len) {
  if (len <= 2) return 0;
  if (len <= 4) return 1;
  if (len <= 8) return 2;
  if (len <= 12) return 3;
  return 4;
}

// Build the lookup index for one prompt. Cached on the prompt object.
export function indexPrompt(prompt) {
  if (prompt._index) return prompt._index;
  // key -> { answer, rank }. rank 2: a listed name, 1: its singular form, 0: a derived surname.
  // A higher rank always wins; equal ranks from different answers make the key ambiguous (-1).
  const seen = new Map();
  const ambiguous = new Map(); // key -> answer indexes it could mean
  const put = (key, answer, rank) => {
    const cur = seen.get(key);
    if (!cur || rank > cur.rank) seen.set(key, { answer, rank });
    else if (rank === cur.rank && cur.answer !== answer) {
      ambiguous.set(key, [...new Set([...(ambiguous.get(key) || [cur.answer]), answer])].filter((a) => a >= 0));
      cur.answer = -1;
    }
  };
  const add = (text, answer, derived = false) => {
    const k = compact(text);
    if (!k) return;
    put(k, answer, derived ? 0 : 2);
    const s = singular(k);
    if (s !== k) put(s, answer, derived ? 0 : 1);
  };

  prompt.a.forEach((names, i) => names.forEach((n) => add(n, i)));

  // For prompts about people, accept a surname when no other answer shares it.
  if (prompt.p) {
    const surnames = new Map();
    prompt.a.forEach((names, i) => {
      const parts = normalize(names[0]).split(' ').filter((w) => !/^(jr|sr|ii|iii|iv)$/.test(w));
      if (parts.length < 2) return;
      const last = parts[parts.length - 1];
      if (!surnames.has(last)) surnames.set(last, new Set());
      surnames.get(last).add(i);
    });
    for (const [last, owners] of surnames) {
      if (last.length < 3) continue;
      if (owners.size === 1) add(last, [...owners][0], true);
      else if (!seen.has(last)) ambiguous.set(last, [...owners]);
    }
  }

  const exact = new Map();
  const keys = [];
  for (const [key, { answer }] of seen) {
    if (answer < 0) continue;
    exact.set(key, answer);
    keys.push({ key, answer });
  }
  prompt._index = { keys, exact, ambiguous };
  return prompt._index;
}

// Returns { answer: index, how: 'exact' | 'typo' | 'prefix' }, { ambiguous: [indexes] }
// when the guess could mean more than one answer (e.g. "Bush"), or null.
//
// lexicon (optional): a Set of compact keys for every answer in the whole bank.
// A guess that is itself a known answer elsewhere ("Mali" on a Europe prompt) is a
// different thing, not a typo, so it is never stretched to a near neighbour ("Malta").
export function buildLexicon(bank) {
  const lex = new Set();
  for (const p of bank) for (const names of p.a) for (const n of names) {
    const k = compact(n);
    lex.add(k);
    lex.add(singular(k));
  }
  return lex;
}

export function matchGuess(prompt, guess, lexicon) {
  const g = compact(guess);
  if (!g) return null;
  const { keys, exact, ambiguous } = indexPrompt(prompt);

  if (exact.has(g)) return { answer: exact.get(g), how: 'exact' };
  const gs = singular(g);
  if (exact.has(gs)) return { answer: exact.get(gs), how: 'exact' };
  if (ambiguous.has(g)) return { ambiguous: ambiguous.get(g) };

  if (g.length < 3) return null;
  if (lexicon && (lexicon.has(g) || lexicon.has(gs))) return null;

  let best = null;
  for (const { key, answer } of keys) {
    const tol = Math.min(tolerance(key.length), tolerance(g.length));
    if (!tol) continue;
    const d = Math.min(editDistance(g, key, tol), editDistance(gs, key, tol));
    if (d > tol) continue;
    const score = d / key.length;
    if (!best || score < best.score || (score === best.score && answer < best.answer)) {
      best = { answer, score, d };
    }
  }
  // A misspelled shared name ("obamma" when two Obamas are listed) asks "Which one?"
  // just as the correct spelling does, unless a single answer is a closer fit.
  for (const [key, list] of ambiguous) {
    const tol = Math.min(tolerance(key.length), tolerance(g.length));
    if (!tol) continue;
    const d = Math.min(editDistance(g, key, tol), editDistance(gs, key, tol));
    if (d <= tol && (!best || d / key.length < best.score)) return { ambiguous: list };
  }
  if (best) return { answer: best.answer, how: 'typo' };

  // Long unfinished words: "tyrannosaur" -> "tyrannosaurus".
  if (g.length >= 6) {
    for (const { key, answer } of keys) {
      if (key.startsWith(g) && g.length / key.length >= 0.75) return { answer, how: 'prefix' };
    }
  }
  return null;
}
