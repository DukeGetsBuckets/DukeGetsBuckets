# Reel Intelligence — web UI

Next.js 15 (App Router, TypeScript) compiled to a **static export** in `out/`.
The Python backend serves `out/` and `/api/*` from the same origin, so the UI
has no Node runtime in production. The API contract lives in `../docs/API.md`;
types mirror it in `lib/types.ts` and the typed client is `lib/api.ts`.

## Commands

```bash
npm install
npm run build        # → out/ (served by the backend)
npm run typecheck    # tsc --noEmit
npm run dev          # http://localhost:3000, proxies /api to http://127.0.0.1:8765 (override with RI_BACKEND)
```

## Mock backend (UI work without the Python server)

```bash
npm run build
node scripts/mock-api.mjs 8790          # serves out/ + fake /api, incl. a live SSE job
node scripts/screenshots.mjs http://127.0.0.1:8790 ./screens   # desktop + iPhone 15, dark + light
```

`scripts/make-icons.mjs` regenerates the PWA icons in `public/icons/` (uses the
preinstalled Playwright Chromium).

## Layout

- `app/` — pages: `/` overview, `/library/`, `/queue/`, `/video/?id=`, `/prompts/`, `/projects/`,
  `/search/`, `/settings/`, `/login/`, `/share/?url=&text=` (iPhone shortcut / share target landing)
- `components/` — `AppShell` (sidebar, mobile tab bar, ⌘K palette, auth gate), `Pipeline` (stage stepper),
  `JobCard`, `PromptBuilder`, `Submit` (quick submit + drop zone), `ui` (toast, copy, chips, sheet…)
- `lib/` — `api.ts`, `types.ts`, `live.tsx` (SSE store with polling fallback), `format.ts`, `theme.ts`
- `public/` — `manifest.webmanifest`, `sw.js` (app-shell cache only, never `/api/`), icons

Keyboard: `⌘K`/`Ctrl+K` or `/` command palette, `c` new analysis, `g` then `o/l/q/s/p/j` to navigate.
