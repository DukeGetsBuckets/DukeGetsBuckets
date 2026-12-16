# DukeDive

A daily trivia dive. Seven open-ended prompts, 25 seconds of air each. Every
valid answer lands in one of seven rarity tiers, worth 1 to 7 points:
Splash, Shallows, Reef, Open water, Twilight, Deep cut and, rarest of all,
1 in DukeDive. A perfect dive scores 49. The ocean artwork follows you down as
you play, through three painted levels to the trench floor.

- **Lenient spelling.** Typos, swapped letters, plurals, accents, a missing
  "the" and spacing are all forgiven ("dgo" counts as dog). For prompts about
  people, a surname is enough when only one answer has it.
- **Live rarity.** Every answer is counted in Cloudflare D1. Scores start from
  an estimate based on how commonly each answer is given, and sharpen as real
  divers play.
- **Daily dive, free dive, past 14 days**, streaks and a shareable result.

## Layout

| Path | What it is |
| --- | --- |
| `data/*.json` | The question bank, one file per topic (format in `data/SPEC.md`) |
| `scripts/build-questions.mjs` | Validates the bank and writes `public/data/questions.json` |
| `scripts/test.mjs` | Matching, scoring and bank checks |
| `public/` | The game: plain HTML, CSS and ES modules |
| `src/worker.js` | Cloudflare Worker: `/api/answer` and `/api/counts`, plus the static files packed by `scripts/build-static.mjs` |

## Develop

```bash
npm install
npm run dev
```

## Deploy

The D1 database `fathom` already exists and is set in `wrangler.jsonc`; the
table is created on first request.

With a logged-in Wrangler:

```bash
npm run deploy
```

Or from the Cloudflare dashboard (Workers & Pages, Create, Import a
repository): pick this repository, set the root directory to `fathom`, the
build command to `npm run build` and the deploy command to `npx wrangler deploy`.

Artwork generated with Higgsfield. Type: Bricolage Grotesque (SIL Open Font License).
