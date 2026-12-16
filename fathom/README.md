# DukeDive

A daily trivia dive. Seven open-ended prompts, 25 seconds of air each. Every
valid answer lands in one of six tiers, decided by where it sits in that
prompt's answer list:

| Tier | Points | Depth |
| --- | --- | --- |
| Plankton | 10 | 100 m |
| Clever | 15 | 150 m |
| Scholar | 30 | 300 m |
| Rare | 60 | 600 m |
| Deep cut | 85 | 850 m |
| One in a Duke | 100 | 1,000 m |

One in a Duke is only the rarest one answer on a prompt (two on lists of 20 or
more). Each answer pops up in the middle of the screen: a Deep cut turns the
screen purple, a One in a Duke turns the whole screen gold. Every point takes
you 10 m deeper, so a perfect dive reaches 7,000 m, and the animated ocean
follows you down.

- **Broad questions.** 500 everyday prompts ("Name an animal", "Name something
  you'd find in a fridge", "Name a word that rhymes with blue") with about
  97,000 accepted answers, so the obvious answer is easy and the rare ones are
  out there to find.
- **Lenient spelling.** Typos, swapped letters, plurals, accents, a missing
  "the" and spacing are all forgiven ("dgo" counts as dog). For prompts about
  people, a surname is enough when only one answer has it.
- **Live rarity.** Every answer is counted in Cloudflare D1. Scores start from
  an estimate based on how commonly each answer is given, and sharpen as real
  divers play.
- **Daily dive, free dive, past 14 days**, streaks and a shareable result.
- **Ranked.** Find a match and dive the same seven prompts as another player's
  stored dive (or the house bot, clearly labelled, when nobody near your rank
  has played yet). The deeper dive wins. A win fills your rank bar by 25%, a
  loss takes 5%, across seven ranks from Minnow to Leviathan. Scoring happens
  on the server.

## Layout

| Path | What it is |
| --- | --- |
| `data/*.json` | The question bank, one file per topic (format in `data/SPEC.md`); `mixed.json` holds broad prompts merged from several lists |
| `scripts/build-questions.mjs` | Validates the bank and writes `public/data/questions.json` |
| `scripts/test.mjs` | Matching, scoring and bank checks |
| `public/` | The game: plain HTML, CSS and ES modules |
| `src/worker.js` | Cloudflare Worker: `/api/answer`, `/api/counts`, `/api/ranked/*`, plus the static files packed by `scripts/build-static.mjs` |

## Develop

```bash
npm install
npm run dev
```

## Deploy

The D1 database `fathom` already exists and is set in `wrangler.jsonc`; the
tables are created on first request.

With a logged-in Wrangler:

```bash
npm run deploy
```

Or from the Cloudflare dashboard (Workers & Pages, Create, Import a
repository): pick this repository, set the root directory to `fathom`, the
build command to `npm run build` and the deploy command to `npx wrangler deploy`.

Artwork generated with Higgsfield. Type: Bricolage Grotesque (SIL Open Font License).
