"use client";

import { CircleCheck, CircleX, Cpu, HardDrive, KeyRound, LoaderCircle, LogOut, Monitor, Moon, Plus, Smartphone, Sun, Trash2 } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useTaxonomy } from "@/components/Taxonomy";
import { Badge, CopyButton, ErrorNote, Skeleton, Switch, useToast } from "@/components/ui";
import { api, errorMessage } from "@/lib/api";
import { cx, fmtBytes, fmtDuration } from "@/lib/format";
import { getThemePref, setThemePref, type ThemePref } from "@/lib/theme";
import type { SelfTestResult, Settings, SystemInfo } from "@/lib/types";

const WHISPER_MODELS = ["tiny", "base", "small", "medium", "large-v3", "large-v3-turbo", "distil-large-v3"];
const SECTIONS = [
  ["system", "System"],
  ["models", "Models"],
  ["processing", "Processing"],
  ["storage", "Storage"],
  ["profile", "About me"],
  ["categories", "Categories"],
  ["iphone", "iPhone"],
  ["security", "Security"],
  ["appearance", "Appearance"],
] as const;

export default function SettingsPage() {
  const toast = useToast();
  const { reload: reloadTaxonomy } = useTaxonomy();
  const [settings, setSettings] = useState<Settings | null>(null);
  const [draft, setDraft] = useState<Settings | null>(null);
  const [system, setSystem] = useState<SystemInfo | null>(null);
  const [systemError, setSystemError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [tests, setTests] = useState<SelfTestResult[] | null>(null);
  const [testing, setTesting] = useState(false);
  const [newToken, setNewToken] = useState<string | null>(null);
  const [theme, setTheme] = useState<ThemePref>("system");
  const [origin, setOrigin] = useState("");

  useEffect(() => {
    setTheme(getThemePref());
    setOrigin(window.location.origin);
    api.settings().then(
      (s) => {
        setSettings(s);
        setDraft(s);
      },
      (e) => setError(errorMessage(e)),
    );
    api.system().then(setSystem, (e) => setSystemError(errorMessage(e)));
  }, []);

  const dirty = useMemo(() => {
    if (!settings || !draft) return {};
    const d: Partial<Settings> = {};
    (Object.keys(draft) as (keyof Settings)[]).forEach((k) => {
      if (JSON.stringify(draft[k]) !== JSON.stringify(settings[k])) (d as Record<string, unknown>)[k] = draft[k];
    });
    return d;
  }, [settings, draft]);
  const dirtyCount = Object.keys(dirty).length;

  const set = <K extends keyof Settings>(k: K, v: Settings[K]) => setDraft((d) => (d ? { ...d, [k]: v } : d));

  const save = async () => {
    if (!dirtyCount) return;
    setSaving(true);
    try {
      const s = await api.updateSettings(dirty);
      setSettings(s);
      setDraft(s);
      toast("Settings saved");
      if ("categories" in dirty) reloadTaxonomy();
      api.system().then(setSystem, () => {});
    } catch (e) {
      toast(errorMessage(e), "error");
    } finally {
      setSaving(false);
    }
  };

  const selftest = async () => {
    setTesting(true);
    setTests(null);
    try {
      const r = await api.selftest();
      setTests(r.results);
    } catch (e) {
      toast(errorMessage(e), "error");
    } finally {
      setTesting(false);
    }
  };

  const rotate = async () => {
    if (!confirm("Generate a new access token? The old one stops working immediately — update your iPhone shortcut afterwards.")) return;
    try {
      const r = await api.rotateToken();
      setNewToken(r.token);
    } catch (e) {
      toast(errorMessage(e), "error");
    }
  };

  const available = system?.models.llm.available ?? [];

  return (
    <div className="content" style={{ maxWidth: 1080 }}>
      <div className="page-head">
        <div className="grow">
          <h1>Settings</h1>
          <p>Everything runs on this machine. Changes apply to new jobs.</p>
        </div>
        {dirtyCount > 0 && (
          <button className="btn btn-ghost btn-sm" onClick={() => setDraft(settings)}>
            Discard
          </button>
        )}
        <button className={cx("btn btn-sm", dirtyCount > 0 && "btn-primary")} onClick={save} disabled={!dirtyCount || saving}>
          {saving && <LoaderCircle size={13} className="spin" />}
          {dirtyCount ? `Save ${dirtyCount} change${dirtyCount === 1 ? "" : "s"}` : "Saved"}
        </button>
      </div>

      <ErrorNote error={error} />

      <div className="settings-layout">
        <nav className="settings-nav hide-sm" aria-label="Settings sections">
          {SECTIONS.map(([k, l]) => (
            <a key={k} href={`#${k}`}>
              {l}
            </a>
          ))}
        </nav>

        <div className="stack-xl" style={{ minWidth: 0 }}>
          {/* System */}
          <section id="system" className="vsection panel">
            <div className="panel-head">
              <Cpu size={14} className="faint" />
              <h2 className="grow">System</h2>
              <button className="btn btn-sm" onClick={selftest} disabled={testing}>
                {testing ? <LoaderCircle size={13} className="spin" /> : <CircleCheck size={13} />} Run self-test
              </button>
            </div>
            <div className="panel-body stack-lg">
              <ErrorNote error={systemError} />
              {!system && !systemError ? (
                <div className="stack">
                  <Skeleton h={12} w="60%" />
                  <Skeleton h={12} w="40%" />
                  <Skeleton h={12} w="50%" />
                </div>
              ) : system ? (
                <>
                  <div className="grid-2">
                    <dl className="kv">
                      <dt>GPU</dt>
                      <dd>
                        {system.hardware.gpus.length === 0 ? (
                          <span className="faint">No NVIDIA GPU detected — CPU mode</span>
                        ) : (
                          system.hardware.gpus.map((g, i) => (
                            <div key={i}>
                              {g.name}
                              <div className="tiny faint">
                                {g.vram_total_mb != null && `${(g.vram_total_mb / 1024).toFixed(1)} GB VRAM`}
                                {g.vram_free_mb != null && ` · ${(g.vram_free_mb / 1024).toFixed(1)} GB free`}
                                {g.driver && ` · driver ${g.driver}`}
                                {g.compute_capability && ` · sm ${g.compute_capability}`}
                              </div>
                            </div>
                          ))
                        )}
                      </dd>
                      <dt>CPU</dt>
                      <dd>
                        {system.hardware.cpu.model}
                        {system.hardware.cpu.cores != null && (
                          <span className="faint">
                            {" "}
                            · {system.hardware.cpu.cores}C/{system.hardware.cpu.threads}T
                          </span>
                        )}
                      </dd>
                      <dt>Memory</dt>
                      <dd>{system.hardware.ram_gb != null ? `${system.hardware.ram_gb.toFixed(1)} GB` : "–"}</dd>
                      <dt>OS</dt>
                      <dd>{system.hardware.os}</dd>
                    </dl>
                    <dl className="kv">
                      <dt>Transcription</dt>
                      <dd>
                        faster-whisper {system.models.whisper.model}
                        <div className="tiny faint">
                          {system.models.whisper.device} · {system.models.whisper.compute_type} · {system.models.whisper.loaded ? "loaded" : "loads on demand"}
                        </div>
                      </dd>
                      <dt>Local LLM</dt>
                      <dd>
                        <span className="row gap-4">
                          <StatusDot ok={system.models.llm.reachable} />
                          {system.models.llm.provider} {system.models.llm.reachable ? "reachable" : "unreachable"}
                        </span>
                        <div className="tiny faint mono">{system.models.llm.base_url}</div>
                      </dd>
                      <dt>OCR</dt>
                      <dd className="row gap-4">
                        <StatusDot ok={system.models.ocr.available} /> {system.models.ocr.engine}
                      </dd>
                      <dt>FFmpeg</dt>
                      <dd className="row gap-4">
                        <StatusDot ok={system.models.ffmpeg.available} /> {system.models.ffmpeg.version ?? "not found"}
                      </dd>
                      <dt>yt-dlp</dt>
                      <dd>{system.models.ytdlp.version ?? "–"}</dd>
                    </dl>
                  </div>
                  <hr />
                  <div className="row wrap" style={{ gap: 16 }}>
                    <span className="row small">
                      <HardDrive size={13} className="faint" /> {fmtBytes(system.storage.used_bytes)} used · {fmtBytes(system.storage.free_bytes)} free
                    </span>
                    <span className="small faint">
                      Queue: {system.queue.running} running · {system.queue.queued} queued · {system.queue.needs_upload} need upload · {system.queue.failed} failed
                    </span>
                    <span className="small faint">v{system.version}</span>
                  </div>
                  {system.recommendations.length > 0 && (
                    <div className="callout info small">
                      <ul className="steps-list" style={{ paddingLeft: 16 }}>
                        {system.recommendations.map((r, i) => (
                          <li key={i} style={{ color: "var(--text)" }}>
                            {r}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </>
              ) : null}
              {tests && (
                <div className="items">
                  {tests.map((t) => (
                    <div key={t.name} className="item" style={{ alignItems: "center" }}>
                      {t.ok ? <CircleCheck size={15} style={{ color: "var(--green)" }} /> : <CircleX size={15} style={{ color: "var(--red)" }} />}
                      <div className="grow" style={{ minWidth: 0 }}>
                        <div className="medium">{t.name}</div>
                        <div className="tiny faint mono" style={{ overflowWrap: "anywhere" }}>
                          {t.detail}
                        </div>
                      </div>
                      <span className="tiny faint tabular">{fmtDuration(t.seconds)}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </section>

          {!draft ? (
            <Skeleton h={300} />
          ) : (
            <>
              <Section id="models" title="Models" desc="Local inference. Ollama (or any OpenAI-compatible server such as LM Studio) provides the Qwen models.">
                <div className="grid-2">
                  <Field label="Whisper model" help="large-v3-turbo is the best speed/accuracy trade-off on a 16 GB GPU.">
                    <select className="select" value={draft.whisper_model} onChange={(e) => set("whisper_model", e.target.value)}>
                      {Array.from(new Set([...WHISPER_MODELS, draft.whisper_model])).map((m) => (
                        <option key={m}>{m}</option>
                      ))}
                    </select>
                  </Field>
                  <Field label="Language" help="Leave empty to auto-detect.">
                    <input className="input" value={draft.whisper_language ?? ""} placeholder="auto" onChange={(e) => set("whisper_language", e.target.value.trim() || null)} />
                  </Field>
                  <Field label="Device">
                    <select className="select" value={draft.whisper_device} onChange={(e) => set("whisper_device", e.target.value)}>
                      <option value="auto">Auto (GPU if available)</option>
                      <option value="cuda">CUDA GPU</option>
                      <option value="cpu">CPU</option>
                    </select>
                  </Field>
                  <Field label="Compute type">
                    <select className="select" value={draft.whisper_compute_type} onChange={(e) => set("whisper_compute_type", e.target.value)}>
                      {["auto", "float16", "int8_float16", "int8", "float32"].map((c) => (
                        <option key={c}>{c}</option>
                      ))}
                    </select>
                  </Field>
                </div>
                <Field label="LLM server URL" help="Kept on localhost — never exposed to the network.">
                  <input className="input mono" value={draft.llm_base_url} onChange={(e) => set("llm_base_url", e.target.value)} spellCheck={false} />
                </Field>
                <div className="grid-3">
                  <ModelSelect label="Text model" value={draft.text_model} options={available} resolved={system?.models.llm.text_model} onChange={(v) => set("text_model", v)} />
                  <ModelSelect label="Vision model" value={draft.vision_model} options={available} resolved={system?.models.llm.vision_model} onChange={(v) => set("vision_model", v)} />
                  <ModelSelect label="Embedding model" value={draft.embed_model} options={available} resolved={system?.models.llm.embed_model} onChange={(v) => set("embed_model", v)} />
                </div>
                <div className="grid-2">
                  <Field label="Max keyframes" help="Frames sent to OCR and the vision model.">
                    <input className="input" type="number" min={1} max={48} value={draft.max_keyframes} onChange={(e) => set("max_keyframes", Number(e.target.value))} />
                  </Field>
                  <Field label="LLM context (tokens)">
                    <input className="input" type="number" min={2048} step={1024} value={draft.llm_context_tokens} onChange={(e) => set("llm_context_tokens", Number(e.target.value))} />
                  </Field>
                </div>
                <Toggle label="Visual analysis" help="Describe keyframes with the vision model (slower, catches unspoken visual content)." checked={draft.enable_vision} onChange={(v) => set("enable_vision", v)} />
                <Toggle label="Low VRAM mode" help="Unload each model as soon as its stage finishes. Use if other GPU apps are running." checked={draft.low_vram_mode} onChange={(v) => set("low_vram_mode", v)} />
              </Section>

              <Section id="processing" title="Processing">
                <div className="grid-2">
                  <Field label="Max attempts" help="Transient failures retry automatically with backoff.">
                    <input className="input" type="number" min={1} max={10} value={draft.max_attempts} onChange={(e) => set("max_attempts", Number(e.target.value))} />
                  </Field>
                  <Field label="Max video duration (seconds)">
                    <input className="input" type="number" min={10} value={draft.max_duration_s} onChange={(e) => set("max_duration_s", Number(e.target.value))} />
                  </Field>
                </div>
                <Toggle
                  label="Allow direct video URLs"
                  help="Accept links to .mp4 files on other sites. Private and local network addresses are always blocked."
                  checked={draft.allow_direct_urls}
                  onChange={(v) => set("allow_direct_urls", v)}
                />
              </Section>

              <Section id="storage" title="Storage">
                <Field label="Storage folder" help="Videos, keyframes and the database live here.">
                  <input className="input mono" value={draft.storage_dir} onChange={(e) => set("storage_dir", e.target.value)} spellCheck={false} />
                </Field>
                <Field label="Max upload size (MB)">
                  <input className="input" type="number" min={10} value={draft.max_upload_mb} onChange={(e) => set("max_upload_mb", Number(e.target.value))} style={{ maxWidth: 200 }} />
                </Field>
                <Toggle label="Keep original videos" help="Needed for in-app playback and full reprocessing. Turn off to save space — keyframes and transcripts are always kept." checked={draft.keep_videos} onChange={(v) => set("keep_videos", v)} />
              </Section>

              <Section id="profile" title="About me" desc="Used to personalise analysis, relevance scoring and prompts.">
                <textarea
                  className="textarea"
                  rows={5}
                  value={draft.user_profile}
                  onChange={(e) => set("user_profile", e.target.value)}
                  placeholder="e.g. Student developer building school websites and games. Learning Next.js and Python. Interested in AI tools, game dev and starting a small business."
                />
              </Section>

              <Section id="categories" title="Categories" desc="Videos are auto-categorized into these. Keys are stable identifiers; labels are what you see.">
                <div className="stack">
                  {draft.categories.map((c, i) => (
                    <div key={i} className="row">
                      <input
                        className="input mono"
                        style={{ maxWidth: 220 }}
                        value={c.key}
                        aria-label="Category key"
                        onChange={(e) =>
                          set(
                            "categories",
                            draft.categories.map((x, j) => (j === i ? { ...x, key: e.target.value.toLowerCase().replace(/[^a-z0-9_]+/g, "_") } : x)),
                          )
                        }
                      />
                      <input
                        className="input"
                        value={c.label}
                        aria-label="Category label"
                        onChange={(e) => set("categories", draft.categories.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)))}
                      />
                      <button className="btn btn-ghost btn-icon btn-danger" aria-label={`Remove ${c.label}`} onClick={() => set("categories", draft.categories.filter((_, j) => j !== i))}>
                        <Trash2 size={13} />
                      </button>
                    </div>
                  ))}
                  <div>
                    <button className="btn btn-sm" onClick={() => set("categories", [...draft.categories, { key: "", label: "" }])}>
                      <Plus size={13} /> Add category
                    </button>
                  </div>
                </div>
              </Section>
            </>
          )}

          <Section id="iphone" title="iPhone" icon={<Smartphone size={14} className="faint" />} desc="Share reels straight from Instagram, TikTok or YouTube.">
            <Field label="Server URL for the shortcut" help="Use your Tailscale HTTPS address when you're away from home.">
              <div className="row">
                <input className="input mono" readOnly value={origin} />
                <CopyButton text={origin} iconOnly label="Copy URL" toastText="URL copied" size="md" />
              </div>
            </Field>
            <ol className="steps-list">
              <li>Open the Shortcuts app → tap + → name it “Reel Intelligence”.</li>
              <li>Tap ⓘ → enable “Show in Share Sheet”, accept URLs and Text.</li>
              <li>
                Add “Get Contents of URL”: <span className="mono">{origin || "https://your-pc"}/api/ingest</span>, method POST, header{" "}
                <span className="mono">Authorization: Bearer &lt;your token&gt;</span>, JSON body <span className="mono">text</span> = Shortcut Input.
              </li>
              <li>Add “Show Notification” with the result’s “message”.</li>
              <li>In Instagram: Share → Reel Intelligence. Processing starts automatically.</li>
            </ol>
            <div className="small faint">
              No-token alternative: an “Open URLs” action pointing to <span className="mono">{origin}/share/?url=</span> + Shortcut Input opens this app and submits
              using your signed-in session. Full guide: <span className="mono">docs/IPHONE.md</span> in the project folder.
            </div>
          </Section>

          <Section id="security" title="Security" icon={<KeyRound size={14} className="faint" />}>
            <p className="small muted">
              All access requires your token. The local AI server, your files and your repositories are never exposed. For access outside your home network use
              Tailscale rather than port forwarding.
            </p>
            {newToken && (
              <div className="callout warn">
                <KeyRound size={14} />
                <div className="stack grow" style={{ minWidth: 0 }}>
                  <div className="callout-title">New access token — copy it now, it won&apos;t be shown again</div>
                  <div className="row">
                    <input className="input mono" readOnly value={newToken} onFocus={(e) => e.target.select()} />
                    <CopyButton text={newToken} iconOnly label="Copy token" toastText="Token copied" size="md" />
                  </div>
                  <div className="tiny muted">Update the Authorization header in your iPhone shortcut.</div>
                </div>
              </div>
            )}
            <div className="row">
              <button className="btn btn-sm" onClick={rotate}>
                <KeyRound size={13} /> Rotate access token
              </button>
              <button
                className="btn btn-sm btn-ghost"
                onClick={async () => {
                  await api.logout().catch(() => {});
                  window.location.href = "/login/";
                }}
              >
                <LogOut size={13} /> Sign out
              </button>
            </div>
          </Section>

          <Section id="appearance" title="Appearance">
            <div className="seg" role="group" aria-label="Theme">
              {(
                [
                  ["system", "System", <Monitor key="m" size={13} />],
                  ["light", "Light", <Sun key="s" size={13} />],
                  ["dark", "Dark", <Moon key="d" size={13} />],
                ] as const
              ).map(([k, l, icon]) => (
                <button
                  key={k}
                  aria-pressed={theme === k}
                  onClick={() => {
                    setTheme(k);
                    setThemePref(k);
                  }}
                >
                  {icon} {l}
                </button>
              ))}
            </div>
          </Section>
        </div>
      </div>
    </div>
  );
}

function StatusDot({ ok }: { ok: boolean }) {
  return <span style={{ width: 7, height: 7, borderRadius: "50%", background: ok ? "var(--green)" : "var(--red)", display: "inline-block", flex: "none" }} />;
}

function Section({ id, title, desc, icon, children }: { id: string; title: string; desc?: string; icon?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section id={id} className="vsection panel">
      <div className="panel-head">
        {icon}
        <h2>{title}</h2>
      </div>
      <div className="panel-body stack-lg">
        {desc && <p className="small faint" style={{ marginTop: -4 }}>{desc}</p>}
        {children}
      </div>
    </section>
  );
}

function Field({ label, help, children }: { label: string; help?: string; children: React.ReactNode }) {
  return (
    <label className="field">
      <span className="field-label">{label}</span>
      {children}
      {help && <span className="field-help">{help}</span>}
    </label>
  );
}

function Toggle({ label, help, checked, onChange }: { label: string; help?: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <div className="row-top" style={{ gap: 12 }}>
      <div style={{ paddingTop: 2 }}>
        <Switch checked={checked} onChange={onChange} label={label} />
      </div>
      <div>
        <div className="medium">{label}</div>
        {help && <div className="small faint">{help}</div>}
      </div>
    </div>
  );
}

function ModelSelect({ label, value, options, resolved, onChange }: { label: string; value: string; options: string[]; resolved?: string | null; onChange: (v: string) => void }) {
  const [custom, setCustom] = useState(false);
  // "auto" is always valid: the backend picks the best installed model that fits in VRAM.
  const opts = Array.from(new Set(["auto", value, ...options].filter(Boolean)));
  const missing = value && value !== "auto" && options.length > 0 && !options.includes(value);
  return (
    <div className="field">
      <span className="field-label row">
        <span className="grow">{label}</span>
        {options.length > 0 && (
          <button type="button" className="tiny link" style={{ border: 0, background: "none", cursor: "pointer", padding: 0 }} onClick={() => setCustom((c) => !c)}>
            {custom ? "choose" : "type"}
          </button>
        )}
      </span>
      {custom || options.length === 0 ? (
        <input className={cx("input mono")} value={value} onChange={(e) => onChange(e.target.value)} spellCheck={false} aria-label={label} />
      ) : (
        <select className="select" value={value} onChange={(e) => onChange(e.target.value)} aria-label={label}>
          {opts.map((m) => (
            <option key={m} value={m}>
              {m === "auto" ? `auto${resolved ? ` → ${resolved}` : " (none installed)"}` : m}
              {m !== "auto" && !options.includes(m) ? " (not installed)" : ""}
            </option>
          ))}
        </select>
      )}
      {missing && <Badge tone="amber">Not installed in Ollama</Badge>}
      {value === "auto" && !resolved && options.length > 0 && <Badge tone="amber">No suitable model installed</Badge>}
    </div>
  );
}
