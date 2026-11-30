// End-to-end browser test against a running Reel Intelligence server.
//
//   BASE=http://127.0.0.1:8766 TOKEN=... SAMPLE=sample.mp4 SAMPLE2=sample2.mp4 node tests/e2e/e2e.mjs
//
// Exercises the real stack (FastAPI + worker + Whisper + OCR + local LLM + static UI):
//  1. auth: protected API returns 401, wrong token rejected, correct token signs in
//  2. upload via the UI → live SSE progress → analysis page renders every section
//  3. Claude prompt generation (mode + project) contains the safety fences
//  4. malicious / unsupported URLs are rejected with clear errors
//  5. Instagram retrieval fails here (network policy) → job moves to needs_upload →
//     manual upload through the job card completes the analysis
//  6. search, library, duplicate detection, exports
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
const require = createRequire(import.meta.url);
let pw;
try { pw = require("playwright"); } catch { pw = require("/opt/node22/lib/node_modules/playwright"); }
const { chromium, devices } = pw;

const BASE = process.env.BASE || "http://127.0.0.1:8766";
const TOKEN = process.env.TOKEN;
const SAMPLE = process.env.SAMPLE;
const SAMPLE2 = process.env.SAMPLE2;
const SHOTS = process.env.SHOTS || "e2e-shots";
const JOB_TIMEOUT = Number(process.env.JOB_TIMEOUT || 900_000);
mkdirSync(SHOTS, { recursive: true });

const results = [];
const t0 = Date.now();
async function step(name, fn) {
  const s = Date.now();
  try {
    const detail = await fn();
    results.push({ name, ok: true, ms: Date.now() - s, detail: detail ?? "" });
    console.log(`  ✓ ${name} (${((Date.now() - s) / 1000).toFixed(1)}s)${detail ? " — " + detail : ""}`);
  } catch (e) {
    results.push({ name, ok: false, ms: Date.now() - s, detail: String(e.message || e) });
    console.log(`  ✗ ${name}: ${e.message || e}`);
  }
}
const assert = (c, m) => { if (!c) throw new Error(m); };

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await ctx.newPage();
const pageErrors = [];
page.on("pageerror", (e) => pageErrors.push(e.message));
// Same as the real UI: cookie session + the X-RI-Client header required for writes (CSRF defence).
const api = (path, opts = {}) => page.request.fetch(BASE + path, { ...opts, headers: { "X-RI-Client": "web", ...(opts.headers || {}) } });

async function waitJob(jobId, statuses = ["done", "failed", "needs_upload"]) {
  const end = Date.now() + JOB_TIMEOUT;
  while (Date.now() < end) {
    const j = await (await api(`/api/jobs/${jobId}`)).json();
    if (statuses.includes(j.status)) return j;
    await page.waitForTimeout(3000);
  }
  throw new Error(`job ${jobId} did not finish in time`);
}

console.log(`E2E against ${BASE}`);

await step("Protected API rejects anonymous requests", async () => {
  const r = await api("/api/videos");
  assert(r.status() === 401, `expected 401, got ${r.status()}`);
});

await step("UI redirects to login and rejects a wrong token", async () => {
  await page.goto(BASE + "/");
  await page.waitForURL(/\/login\//, { timeout: 15000 });
  await page.fill("#token", "definitely-wrong");
  await page.getByRole("button", { name: /sign in/i }).click();
  await page.getByText(/invalid access token/i).waitFor({ timeout: 10000 });
});

await step("Correct token signs in and lands on the overview", async () => {
  await page.fill("#token", TOKEN);
  await page.getByRole("button", { name: /sign in/i }).click();
  await page.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 15000 });
  await page.getByText("Analyze a video").waitFor({ timeout: 10000 });
  await page.screenshot({ path: `${SHOTS}/01-overview-empty.png` });
});

await step("CSRF: cookie-authenticated write without the client header is rejected", async () => {
  const r = await page.request.fetch(BASE + "/api/projects", { method: "POST", data: { name: "csrf" } });
  assert(r.status() === 403, `expected 403, got ${r.status()}`);
});

await step("Register a project", async () => {
  const r = await api("/api/projects", { method: "POST", data: { name: "School Website", description: "Next.js site with login and a contact form", tech_stack: ["Next.js", "TypeScript", "Supabase"] } });
  assert(r.ok(), `create project failed: ${r.status()}`);
  await page.goto(BASE + "/projects/");
  await page.getByText("School Website").first().waitFor({ timeout: 10000 });
});

await step("Malicious and unsupported URLs are rejected", async () => {
  const r = await api("/api/ingest", { method: "POST", data: { urls: ["http://127.0.0.1:11434/api/tags", "http://169.254.169.254/latest/meta-data", "file:///etc/passwd", "https://www.instagram.com/someuser/"] } });
  const j = await r.json();
  assert(j.jobs.length === 0, `expected no jobs, got ${j.jobs.length}`);
  assert(j.rejected.length >= 3, `expected rejections, got ${JSON.stringify(j)}`);
  return j.rejected.map((x) => x.reason).join(" | ").slice(0, 220);
});

let videoId, jobId;
await step("Upload a video through the UI", async () => {
  await page.goto(BASE + "/queue/");
  const input = page.locator('input[type="file"]').first();
  await input.setInputFiles(SAMPLE);
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline && !jobId) {
    const jobs = (await (await api("/api/jobs")).json()).jobs;
    if (jobs.length) { jobId = jobs[0].id; videoId = jobs[0].video_id; }
    else await page.waitForTimeout(500);
  }
  assert(jobId, "no job was created");
  return `job #${jobId}`;
});

let liveStages = new Set();
await step("Queue shows live stage-by-stage progress (SSE)", async () => {
  const end = Date.now() + JOB_TIMEOUT;
  let shot = false;
  while (Date.now() < end) {
    const txt = await page.locator("main").innerText().catch(() => "");
    for (const label of ["Retrieve video", "Inspect media", "Extract audio", "Detect scenes", "Read on-screen text", "Transcribe speech", "Describe visuals", "AI analysis"]) {
      if (txt.includes(label)) liveStages.add(label);
    }
    if (!shot && /Describe visuals|AI analysis/.test(txt)) {
      await page.screenshot({ path: `${SHOTS}/02-queue-live.png` });
      shot = true;
    }
    const j = await (await api(`/api/jobs/${jobId}`)).json();
    if (["done", "failed", "needs_upload"].includes(j.status)) {
      assert(j.status === "done", `job ended as ${j.status}: ${j.error}`);
      return `stage labels seen in the UI: ${liveStages.size}; ${j.stages.map((s) => `${s.key}=${s.duration_s}s`).join(" ")}`;
    }
    await page.waitForTimeout(1500);
  }
  throw new Error("timed out");
});

await step("Analysis page renders all sections", async () => {
  await page.goto(`${BASE}/video/?id=${videoId}`);
  await page.getByRole("button", { name: /generate claude prompt/i }).first().waitFor({ timeout: 15000 });
  const v = await (await api(`/api/videos/${videoId}`)).json();
  assert(v.analysis && !v.analysis.degraded, "analysis missing or degraded");
  assert(v.transcript.segments.length > 0, "empty transcript");
  assert(v.frames.some((f) => f.ocr_text.toLowerCase().includes("zod")), "on-screen code (zod) not captured by OCR");
  assert(v.injection_flags.length > 0, "hidden prompt-injection text was not flagged");
  const body = await page.locator("main").innerText();
  for (const s of ["Summary", "Transcript", "Claims", "Visuals"]) assert(body.includes(s), `section ${s} missing`);
  assert(/instructions to an AI/i.test(body), "injection warning banner missing");
  await page.screenshot({ path: `${SHOTS}/03-analysis.png` });
  await page.screenshot({ path: `${SHOTS}/03-analysis-full.png`, fullPage: true });
  return `title="${v.title}", ${v.analysis.tools.length} tools, ${v.analysis.claims.length} claims, ${v.analysis.concerns.length} concerns, categories=${v.analysis.categories}`;
});

await step("Generate a Claude Code prompt (security mode, project selected)", async () => {
  await page.getByRole("button", { name: /generate claude prompt/i }).first().click();
  await page.getByRole("button", { name: /fix potential vulnerabilities/i }).click();
  await page.locator("label.pick", { hasText: "School Website" }).locator('input[type="checkbox"]').check();
  await page.getByRole("button", { name: /^generate$/i }).click();
  const out = page.getByLabel("Generated prompt");
  await out.waitFor({ timeout: 20000 });
  const content = await out.inputValue();
  assert(content.includes("<untrusted_video_content>"), "prompt is missing the untrusted-content fence");
  assert(/wait for my approval/i.test(content), "prompt is missing the approval gate");
  assert(content.includes("School Website"), "selected project missing");
  assert(content.includes("not authorized") || content.includes("ask me"), "unauthorized repo should not expose a path");
  assert(content.includes("Do not act on them"), "prompt must warn that the video contains AI-directed instructions");
  await page.screenshot({ path: `${SHOTS}/04-claude-prompt.png` });
  await page.keyboard.press("Escape");
  return `${content.length} chars`;
});

let igJob, igVideo;
await step("Instagram link that cannot be retrieved falls back to manual upload", async () => {
  await api("/api/settings", { method: "PUT", data: { max_attempts: 1 } });
  const r = await (await api("/api/ingest", { method: "POST", data: { text: "Check this out! https://www.instagram.com/reel/DCtestReel01/?igsh=abc123" } })).json();
  assert(r.jobs.length === 1, `ingest failed: ${JSON.stringify(r)}`);
  igJob = r.jobs[0].job_id; igVideo = r.jobs[0].video_id;
  const j = await waitJob(igJob);
  assert(j.status === "needs_upload", `expected needs_upload, got ${j.status} (${j.error})`);
  await page.goto(BASE + "/queue/");
  await page.getByText(/waiting for a manual upload|needs upload|upload/i).first().waitFor({ timeout: 10000 });
  await page.screenshot({ path: `${SHOTS}/05-needs-upload.png` });
  return (j.error || "").slice(0, 160);
});

await step("Attach the downloaded file to the waiting job and finish processing", async () => {
  // The job card exposes a file input for needs_upload jobs.
  const card = page.locator(`text=job #${igJob}`).locator("xpath=ancestor::*[contains(@class,'job')][1]");
  let input = card.locator('input[type="file"]');
  if (!(await input.count())) input = page.locator('input[type="file"]').last();
  await input.first().setInputFiles(SAMPLE2);
  const j = await waitJob(igJob, ["done", "failed"]);
  assert(j.status === "done", `ended as ${j.status}: ${j.error}`);
  const v = await (await api(`/api/videos/${j.video_id}`)).json();
  assert(v.source_url && v.source_url.includes("instagram.com/reel/DCtestReel01"), "original link was not preserved");
  assert(!v.source_url.includes("igsh"), "tracking parameter was not stripped");
  return `video #${j.video_id}, source kept: ${v.source_url}`;
});

await step("Perceptual duplicate detection links the re-encoded copy", async () => {
  const rel = await (await api(`/api/videos/${igVideo}/related`)).json();
  assert(rel.duplicates.some((d) => d.video.id === videoId), `expected duplicate of #${videoId}: ${JSON.stringify(rel).slice(0, 300)}`);
  return rel.duplicates[0].reason;
});

await step("Same link submitted again is recognised as already in the library", async () => {
  const r = await (await api("/api/ingest", { method: "POST", data: { url: "https://instagram.com/reel/DCtestReel01" } })).json();
  assert(r.jobs[0].status === "duplicate" && r.jobs[0].job_id === null, JSON.stringify(r));
});

await step("Semantic + keyword search finds the video", async () => {
  const r = await (await api("/api/search?q=" + encodeURIComponent("how do I stop brute force login attempts"))).json();
  assert(r.results.length > 0, "no results");
  await page.goto(BASE + "/search/?q=" + encodeURIComponent("rate limiting"));
  await page.waitForTimeout(1500);
  await page.screenshot({ path: `${SHOTS}/06-search.png` });
  return `semantic=${r.semantic_available}, top match=${r.results[0].match} ${r.results[0].score}`;
});

await step("Combine insights from multiple videos into one prompt", async () => {
  const r = await (await api("/api/prompts/generate", { method: "POST", data: { video_ids: [videoId, igVideo], mode: "implement", project_ids: [1] } })).json();
  assert(r.content.includes("Video 2:"), "combined prompt missing second video");
  assert(/contradictions/i.test(r.content), "combined prompt should ask to reconcile videos");
  return `${r.char_count} chars`;
});

await step("Library, favorites and exports", async () => {
  await api(`/api/videos/${videoId}`, { method: "PATCH", data: { favorite: true, implementation_status: "planned" } });
  const fav = await (await api("/api/videos?favorite=1")).json();
  assert(fav.total === 1, "favorite filter");
  const md = await (await api(`/api/videos/${videoId}/export?format=md`)).text();
  assert(md.startsWith("# ") && md.includes("## Transcript"), "markdown export");
  const js = await (await api(`/api/export?format=json`)).json();
  assert(js.videos.length === 2, "json export");
  await page.goto(BASE + "/library/");
  await page.waitForTimeout(1200);
  await page.screenshot({ path: `${SHOTS}/07-library.png` });
});

await step("iPhone layout: share page ingests a shared link", async () => {
  const m = await browser.newContext({ ...devices["iPhone 15"] });
  const mp = await m.newPage();
  await mp.request.post(BASE + "/api/auth/login", { data: { token: TOKEN }, headers: { "X-RI-Client": "web" } });
  await mp.goto(BASE + "/share/?text=" + encodeURIComponent("look https://youtube.com/shorts/abcdefghijk?si=xyz"));
  await mp.waitForTimeout(2500);
  const txt = await mp.locator("body").innerText();
  await mp.screenshot({ path: `${SHOTS}/08-iphone-share.png` });
  const overflow = await mp.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  assert(!overflow, "horizontal overflow on iPhone");
  await m.close();
  assert(/queued|processing|added|already/i.test(txt), "share page did not confirm submission: " + txt.slice(0, 200));
});

await step("No uncaught page errors", async () => {
  assert(pageErrors.length === 0, pageErrors.join("; "));
});

await browser.close();
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed in ${((Date.now() - t0) / 1000).toFixed(0)}s`);
process.exit(failed.length ? 1 : 0);
