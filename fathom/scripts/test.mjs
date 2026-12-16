// Run with: npm test
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { matchGuess, editDistance, buildLexicon } from '../public/js/match.js';
import { tierFor, tierForRank, pickPrompts, shares, TIERS, ROUNDS, MAX_METERS } from '../public/js/rarity.js';

let passed = 0;
const t = (name, fn) => { fn(); passed++; };
const name = (p, g) => { const m = matchGuess(p, g); return m && !m.ambiguous ? p.a[m.answer][0] : null; };

const animals = { id: 't1', q: 'Name an animal', cat: 'Nature', a: [['Dog'], ['Cat'], ['Horse'], ['Elephant'], ['Giraffe'], ['Hippopotamus', 'Hippo'], ['Mouse'], ['Moose'], ['Octopus'], ['Butterfly']] };
const states = { id: 't2', q: 'Name a US state', cat: 'Geography', a: [['California'], ['Mississippi'], ['New York'], ['North Carolina'], ['South Carolina'], ['Iowa'], ['Ohio'], ['Utah'], ['Texas']] };
const people = { id: 't3', q: 'Name a president', cat: 'History', p: 1, a: [['Abraham Lincoln', 'Abe Lincoln'], ['George Washington'], ['John Adams'], ['John Quincy Adams'], ['Theodore Roosevelt', 'Teddy Roosevelt'], ['Franklin D. Roosevelt', 'FDR'], ['Barack Obama'], ['Andrew Jackson']] };
const teams = { id: 't4', q: 'Name an NBA team', cat: 'Sports', a: [['Los Angeles Lakers', 'Lakers'], ['Golden State Warriors', 'Warriors'], ['Boston Celtics', 'Celtics', 'Boston'], ['Philadelphia 76ers', '76ers', 'Sixers'], ['Chicago Bulls', 'Bulls'], ['Miami Heat', 'Heat'], ['Utah Jazz', 'Jazz'], ['Orlando Magic', 'Magic']] };

t('transposed letters', () => assert.equal(name(animals, 'dgo'), 'Dog'));
t('case and whitespace', () => assert.equal(name(animals, '  DOG  '), 'Dog'));
t('plural', () => assert.equal(name(animals, 'horses'), 'Horse'));
t('article', () => assert.equal(name(animals, 'the elephant'), 'Elephant'));
t('typo in long word', () => assert.equal(name(animals, 'hipopotamus'), 'Hippopotamus'));
t('alias', () => assert.equal(name(animals, 'hippo'), 'Hippopotamus'));
t('two typos', () => assert.equal(name(animals, 'giraf'), 'Giraffe'));
t('mouse vs moose exact', () => { assert.equal(name(animals, 'moose'), 'Moose'); assert.equal(name(animals, 'mouse'), 'Mouse'); });
t('prefix', () => assert.equal(name(animals, 'butterfl'), 'Butterfly'));
t('rejects nonsense', () => assert.equal(name(animals, 'xylophone'), null));
t('rejects too-short fuzzy', () => assert.equal(name(animals, 'do'), null));
t('missisipi', () => assert.equal(name(states, 'missisipi'), 'Mississippi'));
t('spaces ignored', () => assert.equal(name(states, 'newyork'), 'New York'));
t('carolinas stay apart', () => { assert.equal(name(states, 'north carolna'), 'North Carolina'); assert.equal(name(states, 'south carolina'), 'South Carolina'); });
t('ohio not iowa', () => { assert.equal(name(states, 'ohio'), 'Ohio'); assert.equal(name(states, 'iowa'), 'Iowa'); });
t('unique surname', () => assert.equal(name(people, 'lincoln'), 'Abraham Lincoln'));
t('surname typo', () => assert.equal(name(people, 'obamma'), 'Barack Obama'));
t('shared surname asks which', () => assert.deepEqual(matchGuess(people, 'roosevelt').ambiguous.sort(), [4, 5]));
t('shared surname adams asks which', () => assert.deepEqual(matchGuess(people, 'adams').ambiguous.sort(), [2, 3]));
t('initials alias', () => assert.equal(name(people, 'fdr'), 'Franklin D. Roosevelt'));
t('punctuation', () => assert.equal(name(people, 'franklin d roosevelt'), 'Franklin D. Roosevelt'));
t('team nickname', () => assert.equal(name(teams, 'lakers'), 'Los Angeles Lakers'));
t('team digits', () => assert.equal(name(teams, '76ers'), 'Philadelphia 76ers'));
t('accent stripping', () => assert.equal(name({ id: 'x', a: [['Pokémon'], ['Zelda'], ['Mario'], ['Kirby'], ['Metroid'], ['Halo'], ['Doom'], ['Tetris']] }, 'pokemon'), 'Pokémon'));
t('edit distance', () => { assert.equal(editDistance('dgo', 'dog'), 1); assert.equal(editDistance('kitten', 'sitting'), 3); });

t('six tiers with the requested points', () => {
  assert.deepEqual(TIERS.map((t) => [t.name, t.points]), [
    ['Plankton', 10], ['Clever', 15], ['Scholar', 30], ['Rare', 60], ['Deep cut', 85], ['One in a Duke', 100],
  ]);
  assert.equal(MAX_METERS, 7000);
});
t('tiers follow the prompt list order', () => {
  for (let i = 1; i < animals.a.length; i++) {
    assert.ok(tierFor(animals, i, {}).level >= tierFor(animals, i - 1, {}).level);
  }
  assert.equal(tierFor(animals, 0, {}).name, 'Plankton');
  assert.equal(tierFor(animals, animals.a.length - 1, {}).name, 'One in a Duke');
});
t('every list size can reach every tier', () => {
  for (const n of [8, 10, 13, 25, 51, 120, 230]) {
    const seen = new Set(Array.from({ length: n }, (_, r) => tierForRank(r, n).level));
    assert.equal(seen.size, 6, `n=${n}`);
  }
});
t('One in a Duke is only the rarest one or two answers', () => {
  for (const n of [8, 13, 19, 20, 51, 230]) {
    const dukes = Array.from({ length: n }, (_, r) => tierForRank(r, n).level).filter((l) => l === 6).length;
    assert.equal(dukes, n >= 20 ? 2 : 1, `n=${n}`);
  }
});
t('live counts move rarity', () => {
  const big = { id: 'b', a: Array.from({ length: 200 }, (_, i) => [`x${i}`]) };
  assert.equal(tierFor(big, 199, {}).name, 'One in a Duke');
  assert.equal(tierFor(big, 199, { 199: 5000 }).name, 'Plankton');
});
t('shares sum to 1', () => assert.ok(Math.abs(shares(animals, { 2: 7, '-1': 4 }).reduce((a, b) => a + b, 0) - 1) < 1e-9));

const bank = JSON.parse(readFileSync(new URL('../public/data/questions.json', import.meta.url)));
t('bank size', () => assert.ok(bank.length >= 500, `only ${bank.length} prompts`));
t('broad bank: everyday typos still count', () => {
  const lex2 = buildLexicon(bank);
  const hit = (id, g) => { const p = bank.find((x) => x.id === id); const m = matchGuess(p, g, lex2); return m && (m.ambiguous ? 'ambiguous' : p.a[m.answer][0]); };
  assert.equal(hit('mix-animals', 'elefant'), 'Elephant');
  assert.equal(hit('mix-foods', 'brocoli'), 'Broccoli');
  assert.equal(hit('mix-famous-people', 'einstien'), 'Albert Einstein');
  assert.equal(hit('mix-famous-people', 'obamma'), 'ambiguous');
  assert.equal(hit('mix-brands', 'addidas'), 'Adidas');
  assert.equal(hit('world-cities', 'nyc'), 'New York City');
});
t('daily pick is deterministic and distinct', () => {
  const a = pickPrompts(bank, 'fathom:2026-12-16').map((p) => p.id);
  const b = pickPrompts(bank, 'fathom:2026-12-16').map((p) => p.id);
  assert.deepEqual(a, b);
  assert.equal(new Set(a).size, ROUNDS);
  assert.notDeepEqual(a, pickPrompts(bank, 'fathom:2026-12-17').map((p) => p.id));
});

const lex = buildLexicon(bank);
const real = (id, g) => { const p = bank.find((x) => x.id === id); const m = matchGuess(p, g, lex); return m && !m.ambiguous ? p.a[m.answer][0] : null; };
t('real wrong answer is not a typo', () => {
  const europe = bank.find((p) => /country in Europe/.test(p.q)).id;
  assert.equal(real(europe, 'mali'), null);
  assert.equal(real(europe, 'malta'), 'Malta');
  assert.equal(real(europe, 'frnace'), 'France');
});
t('typos still work with lexicon', () => {
  const dogs = bank.find((p) => /dog breed/i.test(p.q)).id;
  assert.equal(real(dogs, 'poodel'), 'Poodle');
  const states = bank.find((p) => p.q === 'Name a US state').id;
  assert.equal(real(states, 'missisipi'), 'Mississippi');
  assert.equal(real(states, 'texsa'), 'Texas');
});

console.log(`${passed} checks passed.`);
