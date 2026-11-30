# Reel Intelligence — HTTP API contract

Single process: FastAPI (Python) serves both `/api/*` and the statically exported
Next.js UI on one port (default `8765`). All `/api/*` routes except
`/api/health`, `/api/auth/*` require authentication:

* Browser / PWA: httpOnly cookie `ri_session` set by `POST /api/auth/login`.
* iOS Shortcut / scripts: `Authorization: Bearer <access token>`.

Media URLs (`/api/media/...`) are authenticated by the same cookie.
All timestamps are ISO-8601 UTC strings. Times inside a video are seconds (float).
Errors: `{"detail": "human readable message"}` with a 4xx/5xx status.

## Auth
| Method | Path | Body | Response |
|---|---|---|---|
| POST | `/api/auth/login` | `{token}` | `{ok:true}` + cookie, 401 on bad token, 429 when rate limited |
| POST | `/api/auth/logout` | – | `{ok:true}` |
| GET | `/api/auth/status` | – | `{authenticated:boolean}` |

## System
* `GET /api/health` → `{ok:true, version}` (no auth)
* `GET /api/system` →
```jsonc
{
  "version": "1.0.0",
  "hardware": {
    "os": "Windows-11-10.0.26100", "cpu": {"model": "AMD Ryzen 7 7700X", "cores": 8, "threads": 16},
    "ram_gb": 31.9,
    "gpus": [{"name": "NVIDIA GeForce RTX 5060 Ti", "vram_total_mb": 16311, "vram_free_mb": 15000, "driver": "580.xx", "compute_capability": "12.0"}]
  },
  "models": {
    "whisper": {"model": "large-v3-turbo", "device": "cuda", "compute_type": "float16", "loaded": false},
    "llm": {"provider": "ollama", "base_url": "http://127.0.0.1:11434", "reachable": true,
             "text_model": "qwen3.5:9b", "vision_model": "qwen3.5:9b", "embed_model": "qwen3-embedding:0.6b",
             "available": ["qwen3.5:9b", "..."]},
    "ocr": {"engine": "rapidocr-onnxruntime", "available": true},
    "ffmpeg": {"version": "7.1", "available": true},
    "ytdlp": {"version": "2026.11.23"}
  },
  "storage": {"dir": "D:/ReelIntelligence", "used_bytes": 123, "free_bytes": 456},
  "queue": {"queued": 0, "running": 1, "failed": 0, "needs_upload": 0},
  "recommendations": ["..."]
}
```
* `POST /api/system/selftest` → `{results:[{name, ok, detail, seconds}]}`
* `GET /api/stats` →
```jsonc
{ "videos_total": 42, "videos_this_week": 7, "favorites": 5, "prompts_total": 12,
  "by_category": {"ai": 10, "software_development": 8},
  "by_status": {"new": 30, "planned": 5, "in_progress": 3, "implemented": 4, "dismissed": 0},
  "by_platform": {"instagram": 20, "tiktok": 5, "youtube": 10, "upload": 7},
  "avg_processing_seconds": 48.2, "avg_realtime_factor": 0.4 }
```

## Settings
* `GET /api/settings` → settings object (never contains the access token):
```jsonc
{
  "storage_dir": "…", "keep_videos": true, "max_duration_s": 1200, "max_upload_mb": 2048,
  "whisper_model": "large-v3-turbo", "whisper_device": "auto", "whisper_compute_type": "auto", "whisper_language": null,
  "llm_base_url": "http://127.0.0.1:11434", "text_model": "qwen3.5:9b", "vision_model": "qwen3.5:9b",
  "embed_model": "qwen3-embedding:0.6b", "enable_vision": true, "max_keyframes": 12,
  "llm_context_tokens": 16384, "low_vram_mode": false,
  "max_attempts": 3, "allow_direct_urls": true,
  "user_profile": "Free text describing me: goals, skill level…",
  "categories": [{"key": "ai", "label": "AI"}, …]
}
```
* `PUT /api/settings` (partial object) → full settings
* `POST /api/settings/rotate-token` → `{token}` (old token immediately invalid; caller's cookie is re-issued)

## Jobs / processing queue
* `POST /api/ingest` — body `{url?: string, urls?: string[], text?: string, project_ids?: number[]}`.
  `text` may be arbitrary share-sheet text; URLs are extracted from it. Returns
  `{jobs: IngestResult[], rejected: [{input, reason}]}` where
  `IngestResult = {job_id: number|null, video_id: number, status: string, duplicate_of: number|null, message: string}`.
  If the URL was already analysed, no job is created: `job_id=null`, `duplicate_of=<video id>`.
* `POST /api/upload` — multipart: `files` (1..n video/audio files), optional `source_url`, optional `job_id`
  (attach a file to a job in `needs_upload` state). Returns the same shape as ingest.
* `GET /api/jobs?status=&limit=100` → `{jobs: Job[]}` (newest first)
* `GET /api/jobs/{id}` → `Job`
* `POST /api/jobs/{id}/retry` → `Job`; `POST /api/jobs/{id}/cancel` → `Job`; `DELETE /api/jobs/{id}` → `{ok:true}`

```ts
type JobStatus = "queued" | "running" | "done" | "failed" | "needs_upload" | "cancelled";
type StageStatus = "pending" | "running" | "done" | "skipped" | "failed";
interface Stage { key: string; label: string; status: StageStatus; started_at: string|null;
  finished_at: string|null; duration_s: number|null; detail: string|null; progress: number|null /*0..1*/ }
interface Job { id: number; video_id: number; status: JobStatus; source_type: "url"|"upload";
  source_url: string|null; platform: string; attempts: number; max_attempts: number;
  error: string|null; error_hint: string|null; created_at: string; updated_at: string;
  started_at: string|null; finished_at: string|null; next_attempt_at: string|null;
  current_stage: string|null; progress: number /*0..1 overall*/; stages: Stage[];
  video_title: string|null; thumbnail_url: string|null }
```
Stage keys, in order: `validate, fetch, probe, audio, scenes, ocr, transcribe, vision, analyze, index, finalize` (OCR runs before transcription so on-screen vocabulary can guide Whisper).

### Live updates — Server-Sent Events
`GET /api/events` (text/event-stream). Event types:
* `job` — data: full `Job` JSON (sent on every stage/progress change)
* `video` — data: `{id, action: "created"|"updated"|"deleted"}`
* `ping` — every 15 s

## Videos (library)
* `GET /api/videos?q=&category=&tag=&status=&favorite=1&project_id=&platform=&sort=recent|oldest|title|duration&limit=50&offset=0`
  → `{items: VideoSummary[], total}`
* `GET /api/videos/{id}` → `VideoDetail`
* `PATCH /api/videos/{id}` — any of `{favorite, implementation_status, categories, tags, project_ids, notes, title}` → `VideoDetail`
* `DELETE /api/videos/{id}` → `{ok:true}` (deletes stored media as well)
* `POST /api/videos/{id}/reanalyze` body `{scope: "analysis"|"full"}` → `Job`
* `GET /api/videos/{id}/related` → `{related: [{video: VideoSummary, score, reason}], duplicates: [{video: VideoSummary, score, reason}]}`
* `GET /api/videos/{id}/export?format=md|json` → file download
* `GET /api/export?format=md|json` → whole library download
* Media: `/api/media/{video_id}/thumbnail.jpg`, `/api/media/{video_id}/video`, `/api/media/{video_id}/frames/{index}.jpg`

```ts
type ImplStatus = "new" | "planned" | "in_progress" | "implemented" | "dismissed";
interface VideoSummary { id: number; title: string; platform: "instagram"|"tiktok"|"youtube"|"web"|"upload";
  source_url: string|null; thumbnail_url: string|null; duration_s: number|null; created_at: string;
  processed_at: string|null; creator: string|null; summary: string|null; categories: string[]; tags: string[];
  favorite: boolean; implementation_status: ImplStatus; project_ids: number[];
  status: "processing"|"ready"|"failed"|"needs_upload"; duplicate_of: number|null }
interface Segment { start: number; end: number; text: string }
interface Frame { index: number; t: number; image_url: string; ocr_text: string; vision: string|null }
interface Analysis {
  summary: string;
  detailed_breakdown: { concept: string; explanation: string; timestamp: number|null }[];
  key_takeaways: string[];
  tools: { name: string; kind: "tool"|"website"|"technology"|"library"|"service"|"other"; url: string|null; context: string; timestamp: number|null }[];
  timestamps: { t: number; label: string }[];
  visual_information: { t: number|null; description: string; source: "ocr"|"vision"|"both" }[];
  implementation_steps: { title: string; details: string }[];
  claims: { claim: string; timestamp: number|null;
    assessment: "creator_claim"|"likely_accurate"|"questionable"|"likely_inaccurate"|"outdated"|"unverifiable"; note: string }[];
  concerns: { issue: string; severity: "low"|"medium"|"high"; explanation: string }[];
  categories: string[]; tags: string[];
  project_relevance: { project_id: number; project_name: string; score: number /*0..1*/; reason: string }[];
  model: { name: string; generated_at: string }; degraded: boolean; limitations: string[] }
interface VideoDetail extends VideoSummary {
  notes: string; transcript: { language: string|null; text: string; segments: Segment[] } | null;
  frames: Frame[]; analysis: Analysis | null;
  processing: { job_id: number|null; stages: Stage[]; total_s: number|null; models: Record<string,string> };
  metadata: Record<string, string|number|null>;
  warnings: string[]; injection_flags: { pattern: string; excerpt: string; source: "transcript"|"ocr"|"metadata" }[] }
```

## Projects (registry)
* `GET /api/projects` → `{projects: Project[]}`
* `POST /api/projects` / `PUT /api/projects/{id}` body: `{name, description, tech_stack: string[], repo_path, repo_url, authorized, notes}`
* `DELETE /api/projects/{id}`
* `POST /api/projects/{id}/scan` → `Project` — reads manifest files (package.json, pyproject.toml, …) to detect the stack. **Refused (403) unless `authorized` is true.**
```ts
interface Project { id: number; name: string; description: string; tech_stack: string[]; repo_path: string|null;
  repo_url: string|null; authorized: boolean; notes: string; created_at: string; video_count: number }
```

## Claude Code prompts
* `GET /api/prompt-modes` → `{modes: [{key, label, description}]}` — keys:
  `audit, implement, security, architecture, integrate, marketing, verify, claude_md`
* `POST /api/prompts/generate` body `{video_ids: number[], mode, project_ids: number[], extra_instructions?: string}` → `Prompt`
* `GET /api/prompts?video_id=` → `{prompts: Prompt[]}`; `GET /api/prompts/{id}`; `DELETE /api/prompts/{id}`
* `PATCH /api/prompts/{id}` body `{status?: "draft"|"approved"|"used", starred?: boolean}`
```ts
interface Prompt { id: number; mode: string; mode_label: string; title: string; content: string;
  video_ids: number[]; project_ids: number[]; status: "draft"|"approved"|"used"; starred: boolean;
  created_at: string; char_count: number }
```

## Search & taxonomy
* `GET /api/search?q=&limit=20` → `{results: [{video: VideoSummary, score, match: "semantic"|"keyword"|"hybrid", snippets: [{field, text}]}], semantic_available: boolean}`
* `GET /api/categories` → `{categories: [{key, label, count}]}`
* `GET /api/tags` → `{tags: [{tag, count}]}`
