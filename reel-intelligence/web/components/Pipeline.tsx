"use client";

import { CircleCheck, CircleDashed, CircleMinus, CircleX, LoaderCircle } from "lucide-react";
import { cx, fmtDuration } from "@/lib/format";
import type { Job, Stage } from "@/lib/types";

export const STAGE_KEYS = ["validate", "fetch", "probe", "audio", "transcribe", "scenes", "ocr", "vision", "analyze", "index", "finalize"];
export const STAGE_LABELS: Record<string, string> = {
  validate: "Validate input",
  fetch: "Retrieve video",
  probe: "Inspect media",
  audio: "Extract audio",
  transcribe: "Transcribe speech",
  scenes: "Detect scenes & keyframes",
  ocr: "Read on-screen text",
  vision: "Describe visuals",
  analyze: "Analyze with local LLM",
  index: "Index & detect duplicates",
  finalize: "Finalize",
};

export function normalizeStages(stages: Stage[] | undefined): Stage[] {
  if (stages && stages.length) return stages;
  return STAGE_KEYS.map((key) => ({
    key,
    label: STAGE_LABELS[key],
    status: "pending" as const,
    started_at: null,
    finished_at: null,
    duration_s: null,
    detail: null,
    progress: null,
  }));
}

/** Thin segmented bar: one segment per stage. */
export function PipelineBar({ stages }: { stages: Stage[] }) {
  const s = normalizeStages(stages);
  return (
    <div className="pipe" style={{ gridTemplateColumns: `repeat(${s.length}, minmax(0, 1fr))` }} aria-hidden>
      {s.map((st) => (
        <div key={st.key} className={cx("pipe-seg", st.status)} title={`${st.label}: ${st.status}`} />
      ))}
    </div>
  );
}

function StageIcon({ status }: { status: Stage["status"] }) {
  switch (status) {
    case "done":
      return <CircleCheck size={15} />;
    case "running":
      return <LoaderCircle size={15} className="spin" />;
    case "failed":
      return <CircleX size={15} />;
    case "skipped":
      return <CircleMinus size={15} />;
    default:
      return <CircleDashed size={15} />;
  }
}

function liveElapsed(st: Stage): number | null {
  if (st.duration_s != null) return st.duration_s;
  if (st.status === "running" && st.started_at) {
    const t = new Date(st.started_at).getTime();
    if (!isNaN(t)) return Math.max(0, (Date.now() - t) / 1000);
  }
  return null;
}

/** Vertical stepper with per-stage detail — the "under the hood" view. */
export function StageList({ stages, compact }: { stages: Stage[]; compact?: boolean }) {
  const s = normalizeStages(stages);
  return (
    <div className="stages">
      {s.map((st) => {
        const el = liveElapsed(st);
        return (
          <div key={st.key} className={cx("stage", st.status)}>
            <div className="stage-icon">
              <StageIcon status={st.status} />
            </div>
            <div style={{ minWidth: 0 }}>
              <div className="stage-label">{st.label || STAGE_LABELS[st.key] || st.key}</div>
              {st.detail && !(compact && st.status === "pending") && <div className="stage-detail">{st.detail}</div>}
              {st.status === "running" && (
                <div className={cx("progress", st.progress == null && "indeterminate")}>
                  <span style={{ width: `${Math.round((st.progress ?? 0) * 100)}%` }} />
                </div>
              )}
            </div>
            <div className="stage-time">
              {st.status === "skipped" ? "skipped" : el != null ? fmtDuration(el) : ""}
            </div>
          </div>
        );
      })}
    </div>
  );
}

export function currentStageLabel(job: Job): string {
  if (job.status === "queued") return job.next_attempt_at ? "Waiting to retry" : "Waiting in queue";
  if (job.status === "needs_upload") return "Waiting for a manual upload";
  if (job.status === "failed") return job.error ?? "Failed";
  if (job.status === "cancelled") return "Cancelled";
  if (job.status === "done") return "Complete";
  const st = job.stages?.find((x) => x.key === job.current_stage) ?? job.stages?.find((x) => x.status === "running");
  if (!st) return "Starting…";
  return st.detail ? `${st.label} — ${st.detail}` : st.label;
}
