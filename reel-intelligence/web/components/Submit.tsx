"use client";

import { ArrowRight, CloudUpload, Link2, LoaderCircle } from "lucide-react";
import Link from "next/link";
import { useRef, useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { cx } from "@/lib/format";
import { useLive } from "@/lib/live";
import type { IngestResponse } from "@/lib/types";
import { useToast } from "./ui";

export const ACCEPT_MEDIA = "video/*,audio/*,.mp4,.mov,.m4v,.webm,.mkv,.avi,.mp3,.m4a,.wav";

export function summarizeIngest(r: IngestResponse): { text: string; kind: "ok" | "error" } {
  const queued = r.jobs.filter((j) => j.job_id != null).length;
  const dups = r.jobs.filter((j) => j.duplicate_of != null && j.job_id == null).length;
  const parts: string[] = [];
  if (queued) parts.push(`${queued} queued`);
  if (dups) parts.push(`${dups} already in library`);
  if (r.rejected.length) parts.push(`${r.rejected.length} rejected`);
  return { text: parts.join(" · ") || "Nothing submitted", kind: queued || dups ? "ok" : "error" };
}

export function IngestResultList({ result }: { result: IngestResponse }) {
  return (
    <div className="stack gap-4 small">
      {result.jobs.map((j, i) => (
        <div key={i} className="row">
          <span className={cx("badge", j.duplicate_of != null && j.job_id == null ? "tone-blue" : "tone-green")}>
            {j.duplicate_of != null && j.job_id == null ? "Duplicate" : "Queued"}
          </span>
          <span className="muted grow truncate">{j.message}</span>
          <Link className="link nowrap" href={j.job_id != null ? `/queue/#job-${j.job_id}` : `/video/?id=${j.duplicate_of ?? j.video_id}`}>
            {j.job_id != null ? "View job" : "Open"}
          </Link>
        </div>
      ))}
      {result.rejected.map((r, i) => (
        <div key={`r${i}`} className="row-top">
          <span className="badge tone-red">Rejected</span>
          <span className="muted grow" style={{ overflowWrap: "anywhere" }}>
            <span className="mono">{r.input}</span> — {r.reason}
          </span>
        </div>
      ))}
    </div>
  );
}

/** Single-line URL / share-text submit with an upload button. */
export function QuickSubmit({ autoFocus }: { autoFocus?: boolean }) {
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<IngestResponse | null>(null);
  const toast = useToast();
  const { refresh } = useLive();
  const fileRef = useRef<HTMLInputElement>(null);

  const submit = async () => {
    const text = value.trim();
    if (!text) return;
    setBusy(true);
    try {
      const r = await api.ingest({ text });
      const s = summarizeIngest(r);
      toast(s.text, s.kind);
      setResult(r);
      if (r.jobs.length) setValue("");
      refresh();
    } catch (e) {
      toast(errorMessage(e), "error");
    } finally {
      setBusy(false);
    }
  };

  const upload = async (files: FileList | null) => {
    if (!files?.length) return;
    setBusy(true);
    try {
      const r = await api.upload(Array.from(files));
      const s = summarizeIngest(r);
      toast(s.text, s.kind);
      setResult(r);
      refresh();
    } catch (e) {
      toast(errorMessage(e), "error");
    } finally {
      setBusy(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  };

  return (
    <div className="stack">
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <div className="input-wrap grow">
          <Link2 size={14} />
          <input
            className="input"
            placeholder="Paste an Instagram, TikTok or YouTube Shorts link…"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            autoFocus={autoFocus}
            aria-label="Video link"
            inputMode="url"
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
          />
        </div>
        <button className="btn btn-primary" type="submit" disabled={busy || !value.trim()}>
          {busy ? <LoaderCircle size={14} className="spin" /> : <ArrowRight size={14} />}
          <span className="hide-sm">Analyze</span>
        </button>
        <button type="button" className="btn" onClick={() => fileRef.current?.click()} disabled={busy} title="Upload a video or screen recording">
          <CloudUpload size={14} />
          <span className="hide-sm">Upload</span>
        </button>
        <input ref={fileRef} type="file" accept={ACCEPT_MEDIA} multiple hidden onChange={(e) => upload(e.target.files)} />
      </form>
      {result && (result.rejected.length > 0 || result.jobs.some((j) => j.duplicate_of != null)) && <IngestResultList result={result} />}
    </div>
  );
}

/** Drag-and-drop zone. Calls onFiles with the dropped/selected files. */
export function DropZone({
  onFiles,
  busy,
  title = "Drop videos or screen recordings",
  hint = "MP4, MOV, WebM, MKV — or click to choose files",
  multiple = true,
}: {
  onFiles: (files: File[]) => void;
  busy?: boolean;
  title?: string;
  hint?: string;
  multiple?: boolean;
}) {
  const [over, setOver] = useState(false);
  const ref = useRef<HTMLInputElement>(null);
  return (
    <div
      className={cx("dropzone", over && "over")}
      role="button"
      tabIndex={0}
      onClick={() => ref.current?.click()}
      onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && ref.current?.click()}
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        const files = Array.from(e.dataTransfer.files);
        if (files.length) onFiles(multiple ? files : files.slice(0, 1));
      }}
    >
      <div className="dz-icon">{busy ? <LoaderCircle size={16} className="spin" /> : <CloudUpload size={16} />}</div>
      <div className="grow">
        <div className="medium" style={{ color: "var(--text)" }}>
          {busy ? "Uploading…" : title}
        </div>
        <div className="small faint">{hint}</div>
      </div>
      <input
        ref={ref}
        type="file"
        hidden
        accept={ACCEPT_MEDIA}
        multiple={multiple}
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          if (files.length) onFiles(files);
          e.target.value = "";
        }}
      />
    </div>
  );
}
