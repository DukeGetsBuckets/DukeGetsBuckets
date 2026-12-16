// Ranked ladder. A win fills 25% of your rank bar, a loss drains 5%.
// A full bar promotes you; dropping below empty sends you back a rank.
export const WIN_STEP = 25;
export const LOSS_STEP = 5;
export const RANKS = [
  { name: 'Minnow' },
  { name: 'Sardine' },
  { name: 'Barracuda' },
  { name: 'Manta' },
  { name: 'Hammerhead' },
  { name: 'Orca' },
  { name: 'Leviathan' },
];

export function applyResult({ rank, progress }, result) {
  let r = rank;
  let p = progress + (result === 'win' ? WIN_STEP : result === 'loss' ? -LOSS_STEP : 0);
  if (p >= 100) {
    if (r < RANKS.length - 1) { r += 1; p -= 100; } else p = 100;
  } else if (p < 0) {
    if (r > 0) { r -= 1; p += 100; } else p = 0;
  }
  return { rank: r, progress: p };
}
