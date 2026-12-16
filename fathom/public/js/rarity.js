// Rarity and depth scoring.
//
// Every answer has a prior popularity taken from its position in the answer
// list (lists are ordered from most to least commonly given). Live answer
// counts from other divers are blended in as they arrive, so the scores
// sharpen as more people play.

export const ROUNDS = 7;
export const SECONDS = 25;
export const MAX_DEPTH = 850; // fathoms per answer; 7 x 850 = 5,950, about the floor of the Challenger Deep
export const MIN_DEPTH = 50; // the most common valid answer still gets you under the surface
const PRIOR_WEIGHT = 40; // how many imaginary divers the prior is worth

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

export function depthFor(prompt, answerIndex, counts) {
  const s = shares(prompt, counts);
  const max = Math.max(...s);
  const rel = s[answerIndex] / max; // 1 for the most common answer, -> 0 for the rarest
  return Math.round(MIN_DEPTH + (MAX_DEPTH - MIN_DEPTH) * (1 - Math.pow(rel, 0.4)));
}

// Real ocean zones, converted to fathoms (1 fathom = 6 ft = 1.8288 m).
export const ZONES = [
  { name: 'Sunlight zone', to: 109 },
  { name: 'Twilight zone', to: 547 },
  { name: 'Midnight zone', to: 2187 },
  { name: 'Abyssal zone', to: 3281 },
  { name: 'Hadal zone', to: Infinity },
];
export const zoneFor = (fathoms) => ZONES.find((z) => fathoms < z.to) || ZONES[ZONES.length - 1];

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
