"use client";

import { ChevronDown, ChevronRight, ExternalLink, RotateCcw, Square, Trash2 } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { cx, fmtDuration, fmtRelative } from "@/lib/format";
import { useLive } from "@/lib/live";
import type { Job } from "@/lib/types";
import { PipelineBar, StageList, currentStageLabel } from "./Pipeline";
import { DropZone, summarizeIngest } from "./Submit";
import { JobStatusBadge, PlatformBadge, Thumb, useToast } from "./ui";

function useTick(active: boolean) {
  const [, set] = useState(0);
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => set((x) => x + 1), 1000);
    return () => clearInterval(t);
  }, [active]);
}

function elapsed(job: Job): number | null {
  if (!job.started_at) return null;
  const start = new Date(job.started_at).getTime();
  const end = job.finished_at ? new Date(job.finished_at).getTime() : Date.now();
  if (isNaN(start) || isNaN(end)) return null;
  return Math.max(0, (end - start) / 1000);
}

export function jobTitle(job: Job): string {
  if (job.video_title) return job.video_title;
  if (job.source_url) {
    try {
      const u = new URL(job.source_url);
      return u.hostname.replace(/^www\./, "") + u.pathname;
    } catch {
      return job.source_url;
    }
  }
  return `Upload #${job.video_id}`;
}

export function JobCard({ job, defaultOpen = false, autoExpand = true, id }: { job: Job; defaultOpen?: boolean; autoExpand?: boolean; id?: string }) {
  const [open, setOpen] = useState(defaultOpen || (autoExpand && (job.status === "running" || job.status === "needs_upload")));
  const [busy, setBusy] = useState(false);
  const { upsertJob, removeJob, refresh } = useLive();
  const toast = useToast();
  const running = job.status === "running";
  useTick(running);

  useEffect(() => {
    if (autoExpand && (job.status === "running" || job.status === "needs_upload")) setOpen(true);
  }, [job.status, autoExpand]);

  const act = async (fn: () => Promise<Job | { ok: boolean }>, msg: string, del = false) => {
    setBusy(true);
    try {
      const r = await fn();
      if (del) removeJob(job.id);
      else if (r && "id" in r) upsertJob(r);
      toast(msg);
    } catch (e) {
      toast(errorMessage(e), "error");
    } finally {
      setBusy(false);
    }
  };

  const upload = async (files: File[]) => {
    setBusy(true);
    try {
      const r = await api.upload(files.slice(0, 1), { job_id: job.id, source_url: job.source_url ?? undefined });
      const s = summarizeIngest(r);
      toast(s.text === "1 queued" ? "Upload received — processing resumed" : s.text, s.kind);
      refresh();
    } catch (e) {
      toast(errorMessage(e), "error");
    } finally {
      setBusy(false);
    }
  };

  const el = elapsed(job);
  const pct = Math.round((job.progress ?? 0) * 100);

  return (
    <div className="job" id={id}>
      <div
        className="job-head"
        role="button"
        tabIndex={0}
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), setOpen((o) => !o))}
      >
        <span className="faint" style={{ display: "flex" }}>
          {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
        </span>
        <Thumb src={job.thumbnail_url} alt="" size="sm" />
        <div className="grow stack gap-4" style={{ gap: 5 }}>
          <div className="row" style={{ minWidth: 0 }}>
            <span className="medium truncate">{jobTitle(job)}</span>
          </div>
          <div className="row small" style={{ minWidth: 0 }}>
            <PlatformBadge platform={job.platform} />
            <span className={cx("truncate", job.status === "failed" ? "" : "faint")} style={job.status === "failed" ? { color: "var(--red)" } : undefined}>
              {currentStageLabel(job)}
            </span>
          </div>
          {(running || job.status === "queued") && <PipelineBar stages={job.stages} />}
        </div>
        <div className="stack hide-sm" style={{ alignItems: "flex-end", gap: 4, flex: "none" }}>
          <JobStatusBadge status={job.status} />
          <span className="tiny faint tabular">
            {running ? `${pct}% · ${fmtDuration(el)}` : job.status === "done" && el != null ? fmtDuration(el) : fmtRelative(job.created_at)}
          </span>
        </div>
        <div className="mobile-only" style={{ flex: "none" }}>
          <JobStatusBadge status={job.status} />
        </div>
      </div>
      {open && (
        <div className="job-body stack-lg">
          {job.status === "needs_upload" && (
            <div className="stack">
              <div className="callout warn">
                <CloudIcon />
                <div>
                  <div className="callout-title">Couldn&apos;t retrieve this video automatically</div>
                  <div className="muted">
                    {job.error_hint ||
                      job.error ||
                      "The platform didn't allow anonymous download. Save the reel (or screen-record it) and upload the file here — the original link is kept."}
                  </div>
                </div>
              </div>
              <DropZone onFiles={upload} busy={busy} multiple={false} title="Upload the video for this link" hint="Saved reel, downloaded file or screen recording" />
            </div>
          )}
          {job.status === "failed" && (job.error || job.error_hint) && (
            <div className="callout danger">
              <span />
              <div>
                <div className="callout-title">{job.error}</div>
                {job.error_hint && <div className="muted">{job.error_hint}</div>}
                <div className="tiny faint" style={{ marginTop: 4 }}>
                  Attempt {job.attempts} of {job.max_attempts}
                </div>
              </div>
            </div>
          )}
          {job.status === "queued" && job.next_attempt_at && (
            <div className="callout info small">
              <RotateCcw size={13} />
              <div>
                Retrying automatically {fmtRelative(job.next_attempt_at)} (attempt {job.attempts + 1} of {job.max_attempts}).
                {job.error && <span className="faint"> Last error: {job.error}</span>}
              </div>
            </div>
          )}
          <StageList stages={job.stages} />
          <div className="row wrap">
            {job.status === "done" && (
              <Link href={`/video/?id=${job.video_id}`} className="btn btn-sm btn-primary">
                Open analysis
              </Link>
            )}
            {(job.status === "failed" || job.status === "cancelled") && (
              <button className="btn btn-sm" disabled={busy} onClick={() => act(() => api.retryJob(job.id), "Retry queued")}>
                <RotateCcw size={13} /> Retry
              </button>
            )}
            {(job.status === "queued" || job.status === "running" || job.status === "needs_upload") && (
              <button className="btn btn-sm" disabled={busy} onClick={() => act(() => api.cancelJob(job.id), "Cancelled")}>
                <Square size={12} /> Cancel
              </button>
            )}
            {job.source_url && (
              <a className="btn btn-sm btn-ghost" href={job.source_url} target="_blank" rel="noopener noreferrer">
                <ExternalLink size={13} /> Source
              </a>
            )}
            <span className="spacer" />
            <span className="tiny faint mono hide-sm">job #{job.id}</span>
            {job.status !== "running" && (
              <button
                className="btn btn-sm btn-ghost btn-danger"
                disabled={busy}
                onClick={() => {
                  if (confirm("Remove this job from the queue? The analyzed video (if any) stays in the library.")) act(() => api.deleteJob(job.id), "Job removed", true);
                }}
              >
                <Trash2 size={13} /> <span className="hide-sm">Remove</span>
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function CloudIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M12 9v4" />
      <path d="M12 17h.01" />
      <path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z" />
    </svg>
  );
}
