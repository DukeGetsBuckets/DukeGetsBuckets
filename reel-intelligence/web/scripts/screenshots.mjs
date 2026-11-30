// Takes UI screenshots against the mock server (node scripts/mock-api.mjs 8790).
// Usage: node scripts/screenshots.mjs [baseUrl] [outDir]
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
const require = createRequire(import.meta.url);
const { chromium, devices } = require("playwright");

const base = process.argv[2] || "http://127.0.0.1:8790";
const out = process.argv[3] || "screens";
mkdirSync(out, { recursive: true });
const pages = [
  ["overview", "/"],
  ["library", "/library/"],
  ["queue", "/queue/"],
  ["video", "/video/?id=1"],
  ["settings", "/settings/"],
  ["prompts", "/prompts/"],
  ["projects", "/projects/"],
  ["search", "/search/?q=secrets"],
];
const only = process.env.ONLY ? process.env.ONLY.split(",") : null;
const browser = await chromium.launch();
for (const scheme of ["dark", "light"]) {
  for (const [kind, ctxOpts] of [["desktop", { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 }], ["iphone", { ...devices["iPhone 15"] }]]) {
    const ctx = await browser.newContext({ ...ctxOpts, colorScheme: scheme });
    const page = await ctx.newPage();
    page.on("pageerror", (e) => console.error("PAGEERROR", kind, e.message));
    page.on("console", (m) => m.type() === "error" && console.error("CONSOLE", kind, m.text()));
    for (const [name, path] of pages) {
      if (only && !only.includes(name)) continue;
      await page.goto(base + path, { waitUntil: "networkidle" }).catch(() => {});
      await page.waitForTimeout(700);
      const file = `${out}/${name}-${kind}-${scheme}.png`;
      await page.screenshot({ path: file, fullPage: process.env.FULL === "1" });
      console.log(file);
    }
    await ctx.close();
  }
}
await browser.close();
