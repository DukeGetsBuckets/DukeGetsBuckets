# Reel Intelligence

Turn Instagram Reels, TikToks, YouTube Shorts and screen recordings into organised, searchable,
actionable knowledge, processed **locally on your PC** with no subscriptions or cloud AI.

Share a reel from your iPhone and it is downloaded (or uploaded by you), transcribed, read
frame by frame, analysed by your local Qwen model, filed into your library, and turned into
ready-to-paste **Claude Code prompts** for your own projects.

![Analysis page](docs/screenshots/analysis.png)

## What it does

| Stage | Technology | What happens |
|---|---|---|
| Retrieve | yt-dlp (anonymous, no cookies) | Public video download; falls back to manual upload when a platform blocks it |
| Inspect / audio | FFmpeg | Probe, thumbnail, 16 kHz mono audio |
| Scenes & keyframes | PySceneDetect + perceptual hashing | Shot cuts plus periodic samples, de-duplicated |
| On-screen text | RapidOCR (PP-OCR on ONNX Runtime) | Code, captions, URLs, slides that are never spoken |
| Transcribe | Faster-Whisper `large-v3-turbo` (CUDA float16) | On-screen terms are fed in as a glossary to fix names like "Zod" and "Upstash" |
| Visuals | Qwen 3.5 (multimodal) via Ollama | Describes UI, diagrams and code in keyframes |
| Analysis | Qwen 3.5 via Ollama, schema-constrained JSON | Summary, breakdown, takeaways, tools, timestamps, steps, claims, concerns, categories, project relevance |
| Index | SQLite FTS5 + Qwen3 embeddings | Hybrid semantic/keyword search, related videos, duplicate detection |

Every stage is shown live in the UI with its duration and what it did (model, device, word
counts, realtime factor), so you can see exactly what happens under the hood.

**Accuracy safeguards.** Tools and URLs the model mentions are kept only if they appear in the
transcript, on-screen text or metadata; anything else is removed and listed under the analysis's
limitations. Claims are labelled as the creator's claims with a *local model assessment*, never
presented as verified fact. Real verification is done by the **Research & verify** Claude prompt,
which has web access.

**Security model.**
- Video content is treated as untrusted data. It is fenced and sanitised, scanned for
  prompt-injection and dangerous commands, and never executed.
- Generated Claude prompts require your approval before any change is made.
- Only repositories you mark as *authorized* are inspected, and even then only manifest files.
- The app needs an access token (or a signed session cookie) and is protected against CSRF and
  SSRF. Only http(s) links to public hosts are accepted, and uploads are validated.
- Ollama stays on `127.0.0.1`. Remote access goes through Tailscale (private tailnet with HTTPS)
  and never the public internet.

## Install (Windows 11)

Prerequisites are installed automatically with `winget`: Python 3.12, Node.js LTS, FFmpeg and Ollama.

```powershell
git clone https://github.com/DukeGetsBuckets/DukeGetsBuckets.git
cd DukeGetsBuckets\reel-intelligence
powershell -ExecutionPolicy Bypass -File scripts\install.ps1
powershell -ExecutionPolicy Bypass -File scripts\start.ps1
```

`install.ps1` verifies your actual GPU, VRAM and driver, installs CUDA runtime wheels for
Blackwell GPUs, builds the UI, picks Qwen models that fit your VRAM (keeping any Qwen model
you already have), pre-downloads Whisper, and runs a self-test.

Then open <http://127.0.0.1:8765> and sign in with the token printed by the start script
(also saved in `%USERPROFILE%\ReelIntelligence\access-token.txt`).

| Script | Purpose |
|---|---|
| `scripts\start.ps1` | Run the app on localhost (`-Lan` to allow devices on your home Wi-Fi) |
| `scripts\tailscale.ps1` | Private HTTPS access from your iPhone anywhere |
| `scripts\autostart.ps1` | Start automatically at Windows sign-in |

**iPhone:** see [docs/IPHONE.md](docs/IPHONE.md) for the share-sheet shortcut.

### Recommended models for an RTX 5060 Ti (16 GB)

| Role | Model | VRAM |
|---|---|---|
| Transcription | faster-whisper `large-v3-turbo`, float16 | ~1.6 GB |
| Text and vision | `qwen3.5:9b` (natively multimodal) | ~6.6 GB + context |
| Embeddings | `qwen3-embedding:0.6b` | ~0.6 GB |

Everything fits in VRAM at the same time. The pipeline serialises GPU work and releases models
between phases when **Low-VRAM mode** is on. If CUDA fails (driver, cuDNN, out of memory),
transcription falls back to CPU automatically and the reason is shown in Settings.

## Data

Everything lives in `%USERPROFILE%\ReelIntelligence` (override with `RI_DATA_DIR`):
`library.db` (SQLite), `media\vNNNNNN\` (video, thumbnail, keyframes), `settings.json`,
`secret.json`, `logs\`. Video storage can be moved to another drive in **Settings**.
Exports are available in Markdown and JSON, per video or for the whole library.

## Development

```bash
cd backend
python -m venv .venv && . .venv/bin/activate   # Windows: .venv\Scripts\activate
pip install -r requirements-dev.txt
python -m pytest -m "not slow"        # unit + API integration tests (~10 s)
python -m pytest                      # + real FFmpeg/OCR/Whisper pipeline on a generated video
RI_TEST_LLM_URL=http://127.0.0.1:11434 python -m pytest   # + full local-LLM analysis
python -m reel_intel serve            # API + UI on :8765

cd ../web && npm ci && npm run dev    # UI dev server (proxies /api to :8765)

# Browser end-to-end test against a running server
BASE=http://127.0.0.1:8765 TOKEN=... SAMPLE=a.mp4 SAMPLE2=b.mp4 node tests/e2e/e2e.mjs
```

`backend/tests/make_sample.py` generates the license-free narrated test reel. It includes
on-screen code that is never spoken, an exaggerated claim, and a hidden prompt-injection line,
so every safeguard is exercised.

API reference: [docs/API.md](docs/API.md).
