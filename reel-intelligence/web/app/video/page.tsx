"use client";

import {
  CircleAlert,
  Clock,
  Download,
  ExternalLink,
  FileWarning,
  Layers,
  RotateCcw,
  ShieldAlert,
  Sparkles,
  Star,
  Trash2,
  TriangleAlert,
  User,
} from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { StageList } from "@/components/Pipeline";
import { PromptBuilder } from "@/components/PromptBuilder";
import { useTaxonomy } from "@/components/Taxonomy";
import { Badge, ChipInput, CopyButton, Empty, ErrorNote, ImplBadge, PlatformBadge, Skeleton, Thumb, useToast } from "@/components/ui";
import { api, errorMessage, videoExportUrl, videoMediaUrl } from "@/lib/api";
import { ASSESSMENT, IMPL_STATUS, cx, fmtDate, fmtDateTime, fmtDuration, fmtTimestamp } from "@/lib/format";
import { useLive } from "@/lib/live";
import type { Analysis, ImplStatus, Project, Prompt, RelatedItem, VideoDetail } from "@/lib/types";

export default function VideoPage() {
  return (
    <Suspense fallback={<VideoSkeleton />}>
      <VideoView />
    </Suspense>
  );
}

function VideoSkeleton() {
  return (
    <div className="content">
      <div className="video-layout">
        <div className="stack-lg">
          <Skeleton w="60%" h={22} />
          <Skeleton w="40%" h={12} />
          <Skeleton h={120} style={{ marginTop: 16 }} />
          <Skeleton h={200} />
        </div>
        <Skeleton h={420} />
      </div>
    </div>
  );
}

const SECTIONS = [
  ["summary", "Summary"],
  ["breakdown", "Breakdown"],
  ["takeaways", "Takeaways"],
  ["tools", "Tools"],
  ["steps", "Implementation"],
  ["claims", "Claims"],
  ["visuals", "Visuals"],
  ["transcript", "Transcript"],
  ["relevance", "Projects"],
  ["prompts", "Prompts"],
  ["processing", "Processing"],
  ["related", "Related"],
] as const;

function VideoView() {
  const params = useSearchParams();
  const id = Number(params.get("id"));
  const router = useRouter();
  const toast = useToast();
  const { jobs, onVideoEvent, upsertJob } = useLive();
  const { label, categories } = useTaxonomy();
  const [video, setVideo] = useState<VideoDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  const [related, setRelated] = useState<{ related: RelatedItem[]; duplicates: RelatedItem[] } | null>(null);
  const [prompts, setPrompts] = useState<Prompt[]>([]);
  const [builder, setBuilder] = useState(false);
  const [notes, setNotes] = useState("");
  const [playerOk, setPlayerOk] = useState(true);
  const [currentT, setCurrentT] = useState(0);
  const [activeSection, setActiveSection] = useState("summary");
  const videoRef = useRef<HTMLVideoElement>(null);

  const load = useCallback(() => {
    if (!id) return;
    api.video(id).then(
      (v) => {
        setVideo(v);
        setNotes(v.notes ?? "");
        setError(null);
      },
      (e) => setError(errorMessage(e)),
    );
    api.related(id).then(setRelated, () => setRelated({ related: [], duplicates: [] }));
    api.prompts(id).then((r) => setPrompts(r.prompts), () => {});
  }, [id]);

  useEffect(() => {
    load();
    api.projects().then((r) => setProjects(r.projects), () => {});
  }, [load]);

  useEffect(() => onVideoEvent((e) => e.id === id && (e.action === "deleted" ? router.push("/library/") : load())), [onVideoEvent, id, load, router]);

  const liveJob = useMemo(
    () => jobs.find((j) => j.video_id === id && (j.status === "running" || j.status === "queued" || j.status === "needs_upload")),
    [jobs, id],
  );

  // refresh once the live job completes
  const prevJobStatus = useRef<string | undefined>(undefined);
  useEffect(() => {
    const latest = jobs.find((j) => j.video_id === id);
    if (prevJobStatus.current && prevJobStatus.current !== "done" && latest?.status === "done") load();
    prevJobStatus.current = latest?.status;
  }, [jobs, id, load]);

  // scroll-spy for the sub navigation
  useEffect(() => {
    if (!video) return;
    const els = SECTIONS.map(([k]) => document.getElementById(k)).filter(Boolean) as HTMLElement[];
    const io = new IntersectionObserver(
      (entries) => {
        const vis = entries.filter((e) => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
        if (vis[0]) setActiveSection(vis[0].target.id);
      },
      { rootMargin: "-100px 0px -60% 0px" },
    );
    els.forEach((el) => io.observe(el));
    return () => io.disconnect();
  }, [video]);

  const patch = async (p: Parameters<typeof api.updateVideo>[1]) => {
    if (!video) return;
    const prev = video;
    setVideo({ ...video, ...p } as VideoDetail);
    try {
      const v = await api.updateVideo(video.id, p);
      setVideo(v);
    } catch (e) {
      setVideo(prev);
      toast(errorMessage(e), "error");
    }
  };

  const seek = (t: number | null) => {
    if (t == null) return;
    const el = videoRef.current;
    if (el && playerOk) {
      el.currentTime = t;
      el.play().catch(() => {});
      el.scrollIntoView({ block: "nearest", behavior: "smooth" });
    } else toast("The original video isn't stored locally — open the source link to watch", "error");
  };

  const reanalyze = async (scope: "analysis" | "full") => {
    try {
      const job = await api.reanalyze(id, scope);
      upsertJob(job);
      toast(scope === "full" ? "Full reprocessing queued" : "Re-analysis queued");
    } catch (e) {
      toast(errorMessage(e), "error");
    }
  };

  const remove = async () => {
    if (!confirm("Delete this video, its analysis and stored media? This cannot be undone.")) return;
    try {
      await api.deleteVideo(id);
      toast("Video deleted");
      router.push("/library/");
    } catch (e) {
      toast(errorMessage(e), "error");
    }
  };

  if (!id) return <div className="content"><ErrorNote error="Missing video id." /></div>;
  if (error && !video)
    return (
      <div className="content">
        <ErrorNote error={error} />
        <Link className="btn btn-sm" href="/library/" style={{ marginTop: 12 }}>
          Back to library
        </Link>
      </div>
    );
  if (!video) return <VideoSkeleton />;

  const a = video.analysis;
  const projectName = (pid: number) => projects.find((p) => p.id === pid)?.name ?? `Project ${pid}`;

  return (
    <div className="content">
      <div className="stack video-head">
            <div className="row wrap gap-4">
              <PlatformBadge platform={video.platform} />
              {video.categories.map((c) => (
                <Link key={c} href={`/library/?category=${c}`} className="chip">
                  {label(c)}
                </Link>
              ))}
            </div>
            <h1 className="video-title">{video.title}</h1>
            <div className="meta-line">
              {video.creator && (
                <span>
                  <User size={12} /> {video.creator}
                </span>
              )}
              {video.duration_s != null && (
                <span>
                  <Clock size={12} /> {fmtTimestamp(video.duration_s)}
                </span>
              )}
              <span>Processed {fmtDate(video.processed_at ?? video.created_at)}</span>
              {video.source_url && (
                <a href={video.source_url} target="_blank" rel="noopener noreferrer" className="link">
                  <ExternalLink size={12} /> Original
                </a>
              )}
              {video.duplicate_of && (
                <Link href={`/video/?id=${video.duplicate_of}`} className="link">
                  <Layers size={12} /> Duplicate of #{video.duplicate_of}
                </Link>
              )}
            </div>
          </div>

      <div className="video-layout">
        <div className="stack-xl" style={{ minWidth: 0 }}>
          {video.injection_flags.length > 0 && (
            <div className="callout warn">
              <ShieldAlert size={15} />
              <div className="stack gap-4" style={{ minWidth: 0 }}>
                <div className="callout-title">This video contains text that looks like instructions to an AI. It was treated as untrusted data.</div>
                <div className="muted small">Nothing from the video was executed. Generated prompts quote it as untrusted content and require your review.</div>
                <div className="stack gap-4">
                  {video.injection_flags.slice(0, 4).map((f, i) => (
                    <div key={i} className="mono small muted" style={{ overflowWrap: "anywhere" }}>
                      <span className="faint">[{f.source}]</span> “{f.excerpt}”
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}
          {a?.degraded && (
            <div className="callout warn small">
              <TriangleAlert size={14} />
              <div>
                <div className="callout-title">Partial analysis</div>
                <div className="muted">
                  The local language model was unavailable or returned an unusable response, so this analysis was built from the transcript and on-screen text
                  without AI reasoning. Re-run analysis once the model is available.
                </div>
                {a.limitations.length > 0 && <div className="faint" style={{ marginTop: 4 }}>{a.limitations.join(" · ")}</div>}
              </div>
            </div>
          )}
          {video.warnings.length > 0 && (
            <div className="callout small">
              <FileWarning size={14} className="faint" />
              <div className="stack gap-4">
                {video.warnings.map((w, i) => (
                  <div key={i} className="muted">
                    {w}
                  </div>
                ))}
              </div>
            </div>
          )}

          {liveJob && (
            <div className="panel">
              <div className="panel-head">
                <h2 className="grow">{liveJob.status === "needs_upload" ? "Waiting for upload" : "Processing"}</h2>
                <Link href={`/queue/#job-${liveJob.id}`} className="btn btn-ghost btn-sm">
                  Open in queue
                </Link>
              </div>
              <div className="panel-body">
                <StageList stages={liveJob.stages} />
              </div>
            </div>
          )}

          {!a && !liveJob && video.status !== "processing" && (
            <div className="panel">
              <Empty
                icon={<CircleAlert size={16} />}
                title={video.status === "needs_upload" ? "Video needs to be uploaded" : video.status === "failed" ? "Processing failed" : "No analysis yet"}
                action={
                  <div className="row">
                    {video.status === "needs_upload" ? (
                      <Link href="/queue/" className="btn btn-sm btn-primary">
                        Upload in queue
                      </Link>
                    ) : (
                      <button className="btn btn-sm btn-primary" onClick={() => reanalyze("full")}>
                        <RotateCcw size={13} /> Process again
                      </button>
                    )}
                  </div>
                }
              >
                {video.processing.stages.find((s) => s.status === "failed")?.detail ?? "Run processing to generate the breakdown."}
              </Empty>
            </div>
          )}

          {a && (
            <>
              <nav className="subnav" aria-label="Sections">
                {SECTIONS.map(([k, l]) => (
                  <a key={k} href={`#${k}`} className={cx(activeSection === k && "active")}>
                    {l}
                  </a>
                ))}
              </nav>
              <AnalysisSections a={a} video={video} seek={seek} />
            </>
          )}

          {video.transcript && (
            <section id="transcript" className="vsection">
              <div className="vsection-head">
                <h2>Transcript</h2>
                <span className="count">
                  {video.transcript.segments.length} segments{video.transcript.language ? ` · ${video.transcript.language}` : ""}
                </span>
                <span className="spacer" />
                <CopyButton text={video.transcript.text} label="Copy transcript" toastText="Transcript copied" />
              </div>
              {video.transcript.segments.length === 0 ? (
                <div className="small faint">No speech detected.</div>
              ) : (
                <div className="transcript">
                  {video.transcript.segments.map((s, i) => (
                    <div key={i} className={cx("seg-row", playerOk && currentT >= s.start && currentT < s.end && "current")}>
                      <button className="ts" onClick={() => seek(s.start)}>
                        {fmtTimestamp(s.start)}
                      </button>
                      <span>{s.text}</span>
                    </div>
                  ))}
                </div>
              )}
            </section>
          )}

          {a && (
            <section id="relevance" className="vsection">
              <div className="vsection-head">
                <h2>Project relevance</h2>
              </div>
              {a.project_relevance.length === 0 ? (
                <div className="small faint">
                  No registered project matched. <Link className="link" href="/projects/">Register your projects</Link> to get relevance scoring.
                </div>
              ) : (
                <div className="items">
                  {[...a.project_relevance].sort((x, y) => y.score - x.score).map((r) => (
                    <div key={r.project_id} className="item">
                      <div className="grow">
                        <div className="row">
                          <span className="item-title grow">{r.project_name}</span>
                          <span className="score">
                            <span className="score-track">
                              <span style={{ width: `${Math.round(r.score * 100)}%` }} />
                            </span>
                            {Math.round(r.score * 100)}%
                          </span>
                        </div>
                        <div className="item-body">{r.reason}</div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>
          )}

          <section id="prompts" className="vsection">
            <div className="vsection-head">
              <h2>Claude Code prompts</h2>
              <span className="count">{prompts.length || ""}</span>
              <span className="spacer" />
              <button className="btn btn-sm" onClick={() => setBuilder(true)} disabled={!a}>
                <Sparkles size={13} /> New prompt
              </button>
            </div>
            {prompts.length === 0 ? (
              <div className="small faint">Generate a prompt to turn this video into an investigation, implementation, or audit task for Claude Code.</div>
            ) : (
              <div className="items">
                {prompts.map((p) => (
                  <div key={p.id} className="item" style={{ alignItems: "center" }}>
                    <div className="grow" style={{ minWidth: 0 }}>
                      <div className="row">
                        <span className="item-title truncate">{p.mode_label}</span>
                        {p.status !== "draft" && <Badge tone={p.status === "approved" ? "green" : "blue"}>{p.status === "approved" ? "Approved" : "Used"}</Badge>}
                      </div>
                      <div className="tiny faint">
                        {fmtDateTime(p.created_at)} · {p.char_count.toLocaleString()} chars
                        {p.project_ids.length > 0 && ` · ${p.project_ids.map(projectName).join(", ")}`}
                      </div>
                    </div>
                    <Link href={`/prompts/?id=${p.id}`} className="btn btn-sm btn-ghost">
                      View
                    </Link>
                    <CopyButton text={p.content} label="Copy" toastText="Prompt copied" />
                  </div>
                ))}
              </div>
            )}
          </section>

          <section id="processing" className="vsection">
            <div className="vsection-head">
              <h2>Processing</h2>
              <span className="count">{video.processing.total_s != null ? `${fmtDuration(video.processing.total_s)} total` : ""}</span>
            </div>
            <div className="grid-2">
              <div className="panel">
                <div className="panel-body">
                  <StageList stages={video.processing.stages} compact />
                </div>
              </div>
              <div className="stack-lg">
                {Object.keys(video.processing.models).length > 0 && (
                  <div className="panel">
                    <div className="panel-head">
                      <h3>Models</h3>
                    </div>
                    <dl className="kv panel-body">
                      {Object.entries(video.processing.models).map(([k, v]) => (
                        <FragmentKV key={k} k={k} v={v} />
                      ))}
                    </dl>
                  </div>
                )}
                {Object.keys(video.metadata).length > 0 && (
                  <div className="panel">
                    <div className="panel-head">
                      <h3>Media</h3>
                    </div>
                    <dl className="kv panel-body">
                      {Object.entries(video.metadata)
                        .filter(([, v]) => v != null && v !== "" && String(v).length < 300)
                        .map(([k, v]) => (
                          <FragmentKV key={k} k={k} v={String(v)} />
                        ))}
                    </dl>
                  </div>
                )}
              </div>
            </div>
          </section>

          <section id="related" className="vsection">
            <div className="vsection-head">
              <h2>Related & duplicates</h2>
            </div>
            {!related ? (
              <Skeleton h={60} />
            ) : related.duplicates.length + related.related.length === 0 ? (
              <div className="small faint">No related videos yet — connections appear as your library grows.</div>
            ) : (
              <div className="items">
                {[...related.duplicates.map((r) => ({ ...r, dup: true })), ...related.related.map((r) => ({ ...r, dup: false }))].map((r) => (
                  <Link key={`${r.dup}-${r.video.id}`} href={`/video/?id=${r.video.id}`} className="item" style={{ alignItems: "center" }}>
                    <Thumb src={r.video.thumbnail_url} alt="" size="sm" />
                    <div className="grow" style={{ minWidth: 0 }}>
                      <div className="row">
                        <span className="medium truncate">{r.video.title}</span>
                        {r.dup && <Badge tone="amber">Possible duplicate</Badge>}
                      </div>
                      <div className="tiny faint truncate">{r.reason}</div>
                    </div>
                    <span className="score hide-sm">
                      <span className="score-track">
                        <span style={{ width: `${Math.round(r.score * 100)}%` }} />
                      </span>
                      {Math.round(r.score * 100)}%
                    </span>
                  </Link>
                ))}
              </div>
            )}
          </section>
        </div>

        {/* aside */}
        <aside className="video-aside">
          {playerOk && video.status !== "needs_upload" ? (
            <video
              ref={videoRef}
              className="player"
              src={videoMediaUrl(video.id)}
              poster={video.thumbnail_url ?? undefined}
              controls
              playsInline
              preload="metadata"
              onError={() => setPlayerOk(false)}
              onTimeUpdate={(e) => setCurrentT((e.target as HTMLVideoElement).currentTime)}
            />
          ) : (
            <Thumb src={video.thumbnail_url} alt={video.title} size="lg" />
          )}

          <button className="btn btn-primary btn-lg" onClick={() => setBuilder(true)} disabled={!a}>
            <Sparkles size={15} /> Generate Claude prompt
          </button>

          <div className="row">
            <button className={cx("btn grow", video.favorite && "on")} onClick={() => patch({ favorite: !video.favorite })} aria-pressed={video.favorite}>
              <Star size={14} fill={video.favorite ? "currentColor" : "none"} /> {video.favorite ? "Favorited" : "Favorite"}
            </button>
            <select
              className="select grow"
              value={video.implementation_status}
              onChange={(e) => patch({ implementation_status: e.target.value as ImplStatus })}
              aria-label="Implementation status"
            >
              {IMPL_STATUS.map((s) => (
                <option key={s.key} value={s.key}>
                  {s.label}
                </option>
              ))}
            </select>
          </div>

          <div className="panel">
            <div className="panel-body stack-lg">
              <div className="field">
                <span className="field-label">Categories</span>
                <div className="row wrap gap-4">
                  {Array.from(new Set([...categories.map((c) => c.key), ...video.categories])).map((k) => {
                    const on = video.categories.includes(k);
                    return (
                      <button
                        key={k}
                        type="button"
                        className="chip toggle-chip"
                        aria-pressed={on}
                        onClick={() => patch({ categories: on ? video.categories.filter((x) => x !== k) : [...video.categories, k] })}
                      >
                        {label(k)}
                      </button>
                    );
                  })}
                </div>
              </div>
              <div className="field">
                <span className="field-label">Tags</span>
                <ChipInput ariaLabel="Add tag" value={video.tags} onChange={(v) => patch({ tags: v })} placeholder="Add tag" hash />
              </div>
              <div className="field">
                <span className="field-label">Projects</span>
                {projects.length === 0 ? (
                  <span className="small faint">
                    <Link className="link" href="/projects/">Add projects</Link> to associate this video.
                  </span>
                ) : (
                  <div className="row wrap gap-4">
                    {projects.map((p) => {
                      const on = video.project_ids.includes(p.id);
                      return (
                        <button
                          key={p.id}
                          type="button"
                          className="chip toggle-chip"
                          aria-pressed={on}
                          onClick={() => patch({ project_ids: on ? video.project_ids.filter((x) => x !== p.id) : [...video.project_ids, p.id] })}
                        >
                          {p.name}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
              <div className="field">
                <label className="field-label" htmlFor="notes">
                  Notes
                </label>
                <textarea
                  id="notes"
                  className="textarea"
                  rows={3}
                  value={notes}
                  placeholder="Your own notes…"
                  onChange={(e) => setNotes(e.target.value)}
                  onBlur={() => notes !== video.notes && patch({ notes })}
                />
              </div>
            </div>
          </div>

          <div className="row wrap">
            {a && <CopyButton text={a.summary} label="Summary" toastText="Summary copied" />}
            <a className="btn btn-sm" href={videoExportUrl(video.id, "md")} download>
              <Download size={13} /> MD
            </a>
            <a className="btn btn-sm" href={videoExportUrl(video.id, "json")} download>
              <Download size={13} /> JSON
            </a>
            <button className="btn btn-sm" onClick={() => reanalyze("analysis")} title="Re-run the LLM analysis using the stored transcript and frames">
              <RotateCcw size={13} /> Re-analyze
            </button>
            <button className="btn btn-sm btn-ghost btn-danger" onClick={remove} aria-label="Delete video">
              <Trash2 size={13} />
            </button>
          </div>
          {a && (
            <div className="tiny faint">
              Analyzed by {a.model.name} · {fmtDateTime(a.model.generated_at)}
            </div>
          )}
        </aside>
      </div>

      <PromptBuilder open={builder} onClose={() => { setBuilder(false); api.prompts(id).then((r) => setPrompts(r.prompts), () => {}); }} videoIds={[video.id]} defaultProjectIds={video.project_ids} />
    </div>
  );
}

function FragmentKV({ k, v }: { k: string; v: string }) {
  return (
    <>
      <dt>{k.replace(/_/g, " ")}</dt>
      <dd className="mono" style={{ fontSize: 11.5 }}>
        {v}
      </dd>
    </>
  );
}

function Ts({ t, seek }: { t: number | null; seek: (t: number | null) => void }) {
  if (t == null) return null;
  return (
    <button className="ts" onClick={() => seek(t)}>
      {fmtTimestamp(t)}
    </button>
  );
}

function AnalysisSections({ a, video, seek }: { a: Analysis; video: VideoDetail; seek: (t: number | null) => void }) {
  return (
    <>
      <section id="summary" className="vsection">
        <div className="vsection-head">
          <h2>Summary</h2>
          <span className="spacer" />
          <CopyButton text={a.summary} label="Copy" toastText="Summary copied" />
        </div>
        <div className="prose">
          {a.summary.split(/\n{2,}/).map((p, i) => (
            <p key={i}>{p}</p>
          ))}
        </div>
      </section>

      {a.key_takeaways.length > 0 && (
        <section id="takeaways" className="vsection">
          <div className="vsection-head">
            <h2>Key takeaways</h2>
          </div>
          <ul className="takeaways">
            {a.key_takeaways.map((t, i) => (
              <li key={i}>{t}</li>
            ))}
          </ul>
        </section>
      )}

      <section id="breakdown" className="vsection">
        <div className="vsection-head">
          <h2>Detailed breakdown</h2>
          <span className="count">{a.detailed_breakdown.length}</span>
        </div>
        {a.detailed_breakdown.length === 0 ? (
          <div className="small faint">No distinct concepts identified.</div>
        ) : (
          <div className="items">
            {a.detailed_breakdown.map((b, i) => (
              <div key={i} className="item">
                <span className="item-num">{i + 1}</span>
                <div className="grow">
                  <div className="row">
                    <span className="item-title grow">{b.concept}</span>
                    <Ts t={b.timestamp} seek={seek} />
                  </div>
                  <div className="item-body">{b.explanation}</div>
                </div>
              </div>
            ))}
          </div>
        )}
        {a.timestamps.length > 0 && (
          <div className="panel" style={{ marginTop: 12 }}>
            <div className="panel-head">
              <h3>Timestamps</h3>
            </div>
            <div className="list">
              {a.timestamps.map((t, i) => (
                <div key={i} className="list-row" style={{ padding: "6px 14px" }}>
                  <Ts t={t.t} seek={seek} />
                  <span className="small">{t.label}</span>
                </div>
              ))}
            </div>
          </div>
        )}
      </section>

      <section id="tools" className="vsection">
        <div className="vsection-head">
          <h2>Tools, websites & technologies</h2>
          <span className="count">{a.tools.length}</span>
        </div>
        {a.tools.length === 0 ? (
          <div className="small faint">No tools or technologies mentioned.</div>
        ) : (
          <div className="items">
            {a.tools.map((t, i) => (
              <div key={i} className="item">
                <div className="grow" style={{ minWidth: 0 }}>
                  <div className="row wrap">
                    <span className="item-title">{t.name}</span>
                    <Badge>{t.kind}</Badge>
                    {t.url && (
                      <a href={t.url} target="_blank" rel="noopener noreferrer nofollow" className="link small truncate" style={{ maxWidth: 260 }}>
                        {t.url.replace(/^https?:\/\//, "")}
                      </a>
                    )}
                    <span className="spacer" />
                    <Ts t={t.timestamp} seek={seek} />
                  </div>
                  {t.context && <div className="item-body">{t.context}</div>}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      <section id="steps" className="vsection">
        <div className="vsection-head">
          <h2>Implementation steps</h2>
          <span className="count">{a.implementation_steps.length}</span>
          <span className="spacer" />
          {a.implementation_steps.length > 0 && (
            <CopyButton
              text={a.implementation_steps.map((s, i) => `${i + 1}. ${s.title}\n   ${s.details}`).join("\n")}
              label="Copy"
              toastText="Steps copied"
            />
          )}
        </div>
        {a.implementation_steps.length === 0 ? (
          <div className="small faint">This video doesn&apos;t describe anything actionable.</div>
        ) : (
          <div className="items">
            {a.implementation_steps.map((s, i) => (
              <div key={i} className="item">
                <span className="item-num">{i + 1}</span>
                <div className="grow">
                  <div className="item-title">{s.title}</div>
                  <div className="item-body pre">{s.details}</div>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      <section id="claims" className="vsection">
        <div className="vsection-head">
          <h2>Claims & accuracy</h2>
          <span className="count">{a.claims.length}</span>
        </div>
        <div className="callout info small" style={{ marginBottom: 10 }}>
          <ShieldAlert size={14} />
          <div>
            <span className="strong">Not independently verified.</span> “Creator claim” means the statement is reported as said in the video. Other labels are a
            local model&apos;s assessment from its own training knowledge — they can be wrong or out of date. Use the{" "}
            <span className="strong">Research &amp; verify claims</span> prompt mode to have Claude Code check them against primary sources.
          </div>
        </div>
        {a.claims.length === 0 ? (
          <div className="small faint">No factual claims extracted.</div>
        ) : (
          <div className="items">
            {a.claims.map((c, i) => {
              const meta = ASSESSMENT[c.assessment] ?? ASSESSMENT.unverifiable;
              return (
                <div key={i} className="item">
                  <div className="grow" style={{ minWidth: 0 }}>
                    <div className="row-top">
                      <span className="grow" style={{ fontSize: 13 }}>
                        “{c.claim}”
                      </span>
                      <Ts t={c.timestamp} seek={seek} />
                    </div>
                    <div className="row wrap" style={{ marginTop: 6 }}>
                      <Badge tone={meta.tone}>{c.assessment === "creator_claim" ? "Creator claim" : `Model: ${meta.label}`}</Badge>
                      {c.note && <span className="small muted">{c.note}</span>}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
        {a.concerns.length > 0 && (
          <div className="stack" style={{ marginTop: 16 }}>
            <div className="section-title">
              <TriangleAlert size={13} /> Potential inaccuracies & concerns
            </div>
            <div className="items">
              {a.concerns.map((c, i) => (
                <div key={i} className="item">
                  <Badge tone={c.severity === "high" ? "red" : c.severity === "medium" ? "amber" : "neutral"}>{c.severity}</Badge>
                  <div className="grow">
                    <div className="item-title">{c.issue}</div>
                    <div className="item-body">{c.explanation}</div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </section>

      <section id="visuals" className="vsection">
        <div className="vsection-head">
          <h2>Visual information</h2>
          <span className="count">{video.frames.length} keyframes</span>
        </div>
        {a.visual_information.length > 0 && (
          <div className="items" style={{ marginBottom: 12 }}>
            {a.visual_information.map((v, i) => (
              <div key={i} className="item">
                <Badge tone={v.source === "ocr" ? "blue" : v.source === "vision" ? "accent" : "neutral"}>
                  {v.source === "ocr" ? "On-screen text" : v.source === "vision" ? "Visual" : "Text + visual"}
                </Badge>
                <div className="grow small">{v.description}</div>
                <Ts t={v.t} seek={seek} />
              </div>
            ))}
          </div>
        )}
        {video.frames.length > 0 ? (
          <div className="frames">
            {video.frames.map((f) => (
              <div key={f.index} className="frame">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={f.image_url} alt={`Keyframe at ${fmtTimestamp(f.t)}`} loading="lazy" />
                <div className="frame-body">
                  <div className="row">
                    <button className="ts" onClick={() => seek(f.t)}>
                      {fmtTimestamp(f.t)}
                    </button>
                    <span className="spacer" />
                    {f.ocr_text && <CopyButton text={f.ocr_text} iconOnly label="Copy on-screen text" toastText="Text copied" />}
                  </div>
                  {f.vision && <div className="small muted">{f.vision}</div>}
                  {f.ocr_text && <div className="frame-ocr">{f.ocr_text}</div>}
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="small faint">No keyframes stored.</div>
        )}
      </section>
    </>
  );
}

