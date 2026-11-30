"use client";

import { Check, Lock, LoaderCircle, ShieldCheck, Sparkles, X } from "lucide-react";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { cx } from "@/lib/format";
import type { Project, Prompt, PromptMode, VideoSummary } from "@/lib/types";
import { CopyButton, ErrorNote, Sheet, Skeleton, Thumb, useToast } from "./ui";

const FALLBACK_MODES: PromptMode[] = [
  { key: "audit", label: "Audit my projects", description: "Check selected projects against what the video teaches." },
  { key: "implement", label: "Implement this feature", description: "Plan, build, test and verify the technique." },
  { key: "security", label: "Fix potential vulnerabilities", description: "Hunt for the security issues the video describes." },
  { key: "architecture", label: "Improve architecture", description: "Apply the architectural ideas where they fit." },
  { key: "integrate", label: "Integrate this technology", description: "Evaluate and integrate the tools mentioned." },
  { key: "marketing", label: "Improve marketing strategy", description: "Turn the insights into concrete marketing work." },
  { key: "verify", label: "Research & verify claims", description: "Independently fact-check the creator's claims." },
  { key: "claude_md", label: "Add rules to CLAUDE.md", description: "Distil durable development rules for CLAUDE.md." },
];

export function PromptBuilder({
  open,
  onClose,
  videoIds: initialIds,
  pickVideos = false,
  defaultProjectIds = [],
}: {
  open: boolean;
  onClose: () => void;
  videoIds: number[];
  pickVideos?: boolean;
  defaultProjectIds?: number[];
}) {
  const toast = useToast();
  const [modes, setModes] = useState<PromptMode[] | null>(null);
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [videos, setVideos] = useState<VideoSummary[] | null>(null);
  const [videoIds, setVideoIds] = useState<number[]>(initialIds);
  const [mode, setMode] = useState("implement");
  const [projectIds, setProjectIds] = useState<number[]>(defaultProjectIds);
  const [extra, setExtra] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<Prompt | null>(null);
  const [videoFilter, setVideoFilter] = useState("");

  useEffect(() => {
    if (!open) return;
    setVideoIds(initialIds);
    setResult(null);
    setError(null);
    api.promptModes().then((r) => setModes(r.modes), () => setModes(FALLBACK_MODES));
    api.projects().then((r) => setProjects(r.projects), () => setProjects([]));
    if (pickVideos || initialIds.length > 1) {
      api.videos({ limit: 200, sort: "recent" }).then((r) => setVideos(r.items), () => setVideos([]));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => {
    if (open) setProjectIds(defaultProjectIds);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, defaultProjectIds.join(",")]);

  const selectedMode = (modes ?? FALLBACK_MODES).find((m) => m.key === mode);
  const filteredVideos = useMemo(() => {
    if (!videos) return [];
    const q = videoFilter.trim().toLowerCase();
    const list = videos.filter((v) => v.status === "ready");
    return q ? list.filter((v) => v.title.toLowerCase().includes(q) || v.tags.some((t) => t.toLowerCase().includes(q))) : list;
  }, [videos, videoFilter]);

  const generate = async () => {
    setBusy(true);
    setError(null);
    try {
      const p = await api.generatePrompt({ video_ids: videoIds, mode, project_ids: projectIds, extra_instructions: extra.trim() || undefined });
      setResult(p);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const approve = async () => {
    if (!result) return;
    try {
      const p = await api.updatePrompt(result.id, { status: "approved" });
      setResult(p);
      toast("Marked as approved");
    } catch (e) {
      toast(errorMessage(e), "error");
    }
  };

  const toggle = (arr: number[], id: number) => (arr.includes(id) ? arr.filter((x) => x !== id) : [...arr, id]);

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={
        <span className="row">
          <Sparkles size={14} style={{ color: "var(--accent-text)" }} />
          {result ? result.title || "Claude Code prompt" : videoIds.length > 1 ? `Combined Claude prompt · ${videoIds.length} videos` : "Generate Claude Code prompt"}
        </span>
      }
      footer={
        result ? (
          <>
            <button className="btn" onClick={() => setResult(null)}>
              Back
            </button>
            <span className="spacer" />
            <span className="tiny faint tabular hide-sm">{result.char_count.toLocaleString()} chars</span>
            <button className="btn" onClick={approve} disabled={result.status !== "draft"}>
              <Check size={13} /> {result.status === "draft" ? "Mark approved" : result.status === "approved" ? "Approved" : "Used"}
            </button>
            <CopyButton text={result.content} label="Copy prompt" size="md" primary toastText="Prompt copied — paste it into Claude Code" />
          </>
        ) : (
          <>
            <span className="small faint grow hide-sm">
              {videoIds.length} video{videoIds.length === 1 ? "" : "s"} · {projectIds.length} project{projectIds.length === 1 ? "" : "s"}
            </span>
            <button className="btn" onClick={onClose}>
              Cancel
            </button>
            <button className="btn btn-primary" onClick={generate} disabled={busy || videoIds.length === 0}>
              {busy ? <LoaderCircle size={14} className="spin" /> : <Sparkles size={14} />}
              Generate
            </button>
          </>
        )
      }
    >
      {result ? (
        <div className="stack-lg">
          <div className="callout info small">
            <ShieldCheck size={14} />
            <div>
              <span className="strong">Nothing is executed automatically.</span> Paste this into Claude Code, review its plan, and approve each step. Video content
              inside the prompt is marked as untrusted data.
            </div>
          </div>
          <textarea className="code-out" readOnly value={result.content} aria-label="Generated prompt" style={{ minHeight: "52vh" }} />
          <div className="small faint">
            Saved to <Link className="link" href="/prompts/">Prompts</Link> · mode: {result.mode_label}
          </div>
        </div>
      ) : (
        <div className="stack-xl">
          <div className="stack">
            <div className="field-label">Mode</div>
            {modes ? (
              <div className="modes" role="group" aria-label="Prompt mode">
                {modes.map((m) => (
                  <button key={m.key} type="button" className="mode" aria-pressed={m.key === mode} onClick={() => setMode(m.key)}>
                    <span className="mode-label">{m.label}</span>
                    <span className="mode-desc">{m.description}</span>
                  </button>
                ))}
              </div>
            ) : (
              <div className="modes">
                {Array.from({ length: 8 }).map((_, i) => (
                  <Skeleton key={i} h={52} />
                ))}
              </div>
            )}
          </div>

          {(pickVideos || initialIds.length > 1) && (
            <div className="stack">
              <div className="row">
                <div className="field-label grow">Videos to combine</div>
                <span className="tiny faint">{videoIds.length} selected</span>
              </div>
              <input className="input" placeholder="Filter videos…" value={videoFilter} onChange={(e) => setVideoFilter(e.target.value)} aria-label="Filter videos" />
              <div className="pick-list">
                {!videos && <div className="pick faint">Loading…</div>}
                {videos && filteredVideos.length === 0 && <div className="pick faint">No analyzed videos.</div>}
                {filteredVideos.map((v) => (
                  <label key={v.id} className="pick">
                    <input type="checkbox" checked={videoIds.includes(v.id)} onChange={() => setVideoIds((ids) => toggle(ids, v.id))} />
                    <Thumb src={v.thumbnail_url} alt="" size="sm" />
                    <span className="grow truncate">{v.title}</span>
                  </label>
                ))}
              </div>
            </div>
          )}

          <div className="stack">
            <div className="row">
              <div className="field-label grow">Apply to projects</div>
              <Link href="/projects/" className="tiny link">
                Manage projects
              </Link>
            </div>
            {!projects ? (
              <Skeleton h={72} />
            ) : projects.length === 0 ? (
              <div className="callout small">
                <span />
                <div className="muted">
                  No projects registered yet. <Link className="link" href="/projects/">Add your projects</Link> so prompts can reference their stack and
                  repository.
                </div>
              </div>
            ) : (
              <div className="pick-list">
                {projects.map((p) => (
                  <label key={p.id} className="pick">
                    <input type="checkbox" checked={projectIds.includes(p.id)} onChange={() => setProjectIds((ids) => toggle(ids, p.id))} />
                    <div className="grow" style={{ minWidth: 0 }}>
                      <div className="row">
                        <span className="medium truncate">{p.name}</span>
                        {!p.authorized && (
                          <span className="badge tone-amber" title="Claude will be told not to inspect this repository until you authorize it">
                            <Lock size={10} /> Not authorized
                          </span>
                        )}
                      </div>
                      {p.tech_stack.length > 0 && <div className="tiny faint truncate">{p.tech_stack.join(" · ")}</div>}
                    </div>
                  </label>
                ))}
              </div>
            )}
          </div>

          <div className="field">
            <label htmlFor="extra">Additional instructions (optional)</label>
            <textarea
              id="extra"
              className="textarea"
              rows={3}
              placeholder="e.g. Focus on the Next.js app only. Keep changes behind a feature flag."
              value={extra}
              onChange={(e) => setExtra(e.target.value)}
            />
          </div>

          {selectedMode?.key === "verify" && (
            <div className="callout info small">
              <ShieldCheck size={14} />
              <div>This mode asks Claude Code to independently research each claim with primary sources and report verdicts with citations.</div>
            </div>
          )}
          <ErrorNote error={error} />
          {videoIds.length === 0 && (
            <div className={cx("callout warn small")}>
              <X size={14} />
              <div>Select at least one analyzed video.</div>
            </div>
          )}
        </div>
      )}
    </Sheet>
  );
}
