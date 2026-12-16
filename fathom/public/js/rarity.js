// Rarity tiers.
//
// Every answer has a prior popularity taken from its position in the answer
// list (lists are ordered from most to least commonly given). Live answer
// counts from other divers are blended in as they arrive, so the tiers
// sharpen as more people play.

export const ROUNDS = 7;
export const SECONDS = 25;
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

// Seven rarity tiers, from what nearly everyone says to what almost nobody does.
// An answer lands in the rarest tier whose `under` is above its share of divers.
export const TIERS = [
  { level: 1, name: 'Splash', under: Infinity, blurb: 'Plenty of divers say this' },
  { level: 2, name: 'Shallows', under: 0.18, blurb: 'A popular pick' },
  { level: 3, name: 'Reef', under: 0.1, blurb: 'Off the obvious path' },
  { level: 4, name: 'Open water', under: 0.05, blurb: 'Most divers miss this' },
  { level: 5, name: 'Twilight', under: 0.025, blurb: 'Getting rare' },
  { level: 6, name: 'Deep cut', under: 0.01, blurb: 'Very few divers find this' },
  { level: 7, name: '1 in DukeDive', under: 0.004, blurb: 'Almost nobody says this' },
];
export const MAX_SCORE = ROUNDS * TIERS.length; // 49

export function tierForShare(share) {
  let tier = TIERS[0];
  for (const t of TIERS) if (share < t.under) tier = t;
  return tier;
}

export function tierFor(prompt, answerIndex, counts) {
  const share = shares(prompt, counts)[answerIndex];
  return { ...tierForShare(share), share };
}

// Overall rating for a finished dive: the tier of the average answer.
export function overallTier(score, rounds = ROUNDS) {
  const avg = Math.min(TIERS.length, Math.max(1, Math.round(score / rounds)));
  return TIERS[avg - 1];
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
