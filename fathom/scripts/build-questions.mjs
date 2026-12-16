// Merge data/*.json into public/data/questions.json and fail on any problem.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compact, matchGuess } from '../public/js/match.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = join(root, 'data');
const errors = [];
const bank = [];
const ids = new Set();

for (const file of readdirSync(dataDir).filter((f) => f.endsWith('.json')).sort()) {
  const { prompts } = JSON.parse(readFileSync(join(dataDir, file), 'utf8'));
  for (const p of prompts) {
    const where = `${file} ${p.id}`;
    if (!p.id || ids.has(p.id)) errors.push(`${where}: missing or duplicate id`);
    ids.add(p.id);
    if (!p.q || !p.cat) errors.push(`${where}: missing q or cat`);
    if (!Array.isArray(p.answers) || p.answers.length < 8) errors.push(`${where}: fewer than 8 answers`);
    const owner = new Map();
    const a = [];
    for (const [i, names] of (p.answers || []).entries()) {
      const clean = [...new Set(names.map((n) => String(n).trim()).filter(Boolean))];
      if (!clean.length) { errors.push(`${where}: empty answer #${i}`); continue; }
      for (const [j, n] of clean.entries()) {
        const k = compact(n);
        // An alias may be shared (the game then asks "Which one?"); a display name may not.
        if (j === 0 && owner.has(k) && owner.get(k) !== i) {
          errors.push(`${where}: "${n}" is shared by "${p.answers[owner.get(k)][0]}" and "${clean[0]}"`);
        }
        owner.set(k, i);
      }
      a.push(clean);
    }
    const out = { id: p.id, q: p.q.trim().replace(/[?.]$/, ''), cat: p.cat, a };
    if (p.people) out.p = 1;
    // Every listed name must resolve to its own answer.
    a.forEach((names, i) => {
      for (const [j, n] of names.entries()) {
        const m = matchGuess(out, n);
        if (m && m.answer === i) continue;
        if (j > 0 && m?.ambiguous?.includes(i)) continue;
        const got = !m ? 'nothing' : m.ambiguous ? `several: ${m.ambiguous.map((k) => a[k][0]).join(' | ')}` : `"${a[m.answer][0]}"`;
        errors.push(`${where}: "${n}" resolves to ${got}`);
      }
    });
    delete out._index;
    bank.push(out);
  }
}

if (errors.length) {
  console.error(errors.join('\n'));
  console.error(`\n${errors.length} problem(s). Nothing written.`);
  process.exit(1);
}
writeFileSync(join(root, 'public/data/questions.json'), JSON.stringify(bank));
const answers = bank.reduce((s, p) => s + p.a.length, 0);
console.log(`Wrote ${bank.length} prompts with ${answers} answers.`);
