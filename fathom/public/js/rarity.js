// Rarity tiers.
//
// Every answer has a prior popularity taken from its position in the answer
// list (lists are ordered from most to least commonly given). Live answer
// counts from other divers are blended in as they arrive, so the tiers
// sharpen as more people play.

export const ROUNDS = 7;
export const SECONDS = 25;
const PRIOR_WEIGHT = 1500; // how many imaginary divers the prior is worth: tiers shift gradually as real dives come in

export function priorShares(n) {
  const w = Array.from({ length: n }, (_, r) => 1 / Math.pow(r + 1.6, 1.25));
  const sum = w.reduce((a, b) => a + b, 0);
  return w.map((x) => x / sum);
}

// counts: { [answerIndex]: n } from the live server (may be empty)
export function shares(prompt, counts = {}) {
  const prior = priorShares(prompt.a.length);
  let total = 0;
  for (const [k, v] of Object.entries(counts)) if (+k >= 0) total += v;
  return prior.map((p, i) => ((counts[i] || 0) + PRIOR_WEIGHT * p) / (total + PRIOR_WEIGHT));
}

// Six tiers, decided by where an answer sits in its own prompt's list, ranked
// from most to least said. `cut` is the share of the list (from the top) that
// the tier and every tier above it cover. One in a Duke is not a share: it is only
// ever the single rarest answer, or the rarest two on lists of 20 or more.
export const TIERS = [
  { level: 1, name: 'Plankton', points: 10, cut: 0.08, blurb: 'One of the first answers anyone thinks of' },
  { level: 2, name: 'Clever', points: 15, cut: 0.2, blurb: 'Popular, but not the obvious pick' },
  { level: 3, name: 'Scholar', points: 30, cut: 0.4, blurb: 'Shows you know the subject' },
  { level: 4, name: 'Rare', points: 60, cut: 0.65, blurb: 'Most divers never think of it' },
  { level: 5, name: 'Deep cut', points: 85, cut: 1, blurb: 'Very few divers find it' },
  { level: 6, name: 'One in a Duke', points: 100, cut: 1, blurb: 'The rarest one or two answers on the list' },
];
export const dukeCount = (n) => (n >= 20 ? 2 : 1);
export const METERS_PER_POINT = 10; // 10 points = 100 m
export const MAX_POINTS = ROUNDS * 100; // 700 points
export const MAX_METERS = MAX_POINTS * METERS_PER_POINT; // 7,000 m

// rank: 0 for the most said answer; n: answers in the list.
export function tierForRank(rank, n) {
  if (rank >= n - dukeCount(n)) return TIERS[5];
  if (rank < Math.max(1, Math.round(TIERS[0].cut * n))) return TIERS[0];
  for (const t of TIERS.slice(1, 5)) if (rank < t.cut * n) return t;
  return TIERS[4];
}

// Answer indexes ordered from most to least said (ties keep list order).
export function ranking(prompt, counts) {
  const s = shares(prompt, counts);
  return { s, order: s.map((_, i) => i).sort((a, b) => s[b] - s[a] || a - b) };
}

export function tierFor(prompt, answerIndex, counts) {
  const { s, order } = ranking(prompt, counts);
  return { ...tierForRank(order.indexOf(answerIndex), prompt.a.length), share: s[answerIndex] };
}

// Seeded PRNG so every diver gets the same daily prompts.
export function seeded(str) {
  let h = 1779033703 ^ str.length;
  for (let i = 0; i < str.length; i++) {
    h = Math.imul(h ^ str.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  return () => {
    h = Math.imul(h ^ (h >>> 16), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    h ^= h >>> 16;
    return (h >>> 0) / 4294967296;
  };
}

// Pick ROUNDS prompts with no category repeated, deterministic for a seed.
export function pickPrompts(bank, seed) {
  const rand = seeded(seed);
  const order = bank.map((_, i) => i);
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  const picked = [];
  const cats = new Set();
  for (const i of order) {
    if (cats.has(bank[i].cat)) continue;
    picked.push(bank[i]);
    cats.add(bank[i].cat);
    if (picked.length === ROUNDS) return picked;
  }
  for (const i of order) {
    if (picked.length === ROUNDS) break;
    if (!picked.includes(bank[i])) picked.push(bank[i]);
  }
  return picked;
}

export function todayKey(d = new Date()) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}
