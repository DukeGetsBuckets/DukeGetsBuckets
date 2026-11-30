"use client";

import { ArrowRight, ListVideo, LoaderCircle } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { JobCard } from "@/components/JobCard";
import { DropZone, IngestResultList, summarizeIngest } from "@/components/Submit";
import { Empty, SkeletonRows, useToast } from "@/components/ui";
import { api, errorMessage } from "@/lib/api";
import { useLive } from "@/lib/live";
import type { IngestResponse, JobStatus } from "@/lib/types";

type Filter = "all" | "active" | "needs_upload" | "failed" | "done";
const FILTERS: { key: Filter; label: string; match: (s: JobStatus) => boolean }[] = [
  { key: "all", label: "All", match: () => true },
  { key: "active", label: "Active", match: (s) => s === "running" || s === "queued" },
  { key: "needs_upload", label: "Needs upload", match: (s) => s === "needs_upload" },
  { key: "failed", label: "Failed", match: (s) => s === "failed" || s === "cancelled" },
  { key: "done", label: "Done", match: (s) => s === "done" },
];

const URL_RE = /https?:\/\/[^\s<>"']+/gi;

export default function QueuePage() {
  const { jobs, mode, refresh } = useLive();
  const toast = useToast();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [result, setResult] = useState<IngestResponse | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const [loaded, setLoaded] = useState(false);
  const [hashJob, setHashJob] = useState<number | null>(null);

  useEffect(() => {
    refresh().finally(() => setLoaded(true));
    const m = window.location.hash.match(/job-(\d+)/);
    if (m) setHashJob(Number(m[1]));
  }, [refresh]);

  useEffect(() => {
    if (hashJob == null || !loaded) return;
    const el = document.getElementById(`job-${hashJob}`);
    el?.scrollIntoView({ block: "center" });
  }, [hashJob, loaded]);

  const urlCount = useMemo(() => new Set(text.match(URL_RE) ?? []).size, [text]);

  const submit = async () => {
    const urls = Array.from(new Set(text.match(URL_RE) ?? []));
    if (!urls.length) {
      toast("No links found — paste one URL per line", "error");
      return;
    }
    setBusy(true);
    try {
      const r = await api.ingest({ urls });
      const s = summarizeIngest(r);
      toast(s.text, s.kind);
      setResult(r);
      if (!r.rejected.length) setText("");
      refresh();
    } catch (e) {
      toast(errorMessage(e), "error");
    } finally {
      setBusy(false);
    }
  };

  const upload = async (files: File[]) => {
    setUploading(true);
    try {
      const r = await api.upload(files);
      const s = summarizeIngest(r);
      toast(s.text, s.kind);
      setResult(r);
      refresh();
    } catch (e) {
      toast(errorMessage(e), "error");
    } finally {
      setUploading(false);
    }
  };

  const counts = useMemo(() => Object.fromEntries(FILTERS.map((f) => [f.key, jobs.filter((j) => f.match(j.status)).length])), [jobs]);
  const shown = jobs.filter((j) => FILTERS.find((f) => f.key === filter)!.match(j.status));

  return (
    <div className="content">
      <div className="page-head">
        <div className="grow">
          <h1>Processing queue</h1>
          <p>
            Every stage runs locally on this machine.{" "}
            <span className="faint">{mode === "live" ? "Live updates on." : mode === "polling" ? "Live stream unavailable — refreshing every 3s." : ""}</span>
          </p>
        </div>
      </div>

      <div className="grid-2" style={{ marginBottom: 24 }}>
        <div className="panel">
          <div className="panel-head">
            <h2 className="grow">Batch submit links</h2>
            <span className="tiny faint">{urlCount ? `${urlCount} link${urlCount === 1 ? "" : "s"}` : "one per line"}</span>
          </div>
          <div className="panel-body stack">
            <textarea
              className="textarea mono"
              rows={5}
              placeholder={"https://www.instagram.com/reel/…\nhttps://www.tiktok.com/@creator/video/…\nhttps://youtube.com/shorts/…"}
              value={text}
              onChange={(e) => setText(e.target.value)}
              aria-label="Links to analyze"
              spellCheck={false}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === "Enter") submit();
              }}
            />
            <div className="row">
              <span className="tiny faint grow hide-sm">Already-analyzed links are detected and skipped. ⌘↵ to submit.</span>
              <button className="btn btn-primary btn-sm" onClick={submit} disabled={busy || !urlCount}>
                {busy ? <LoaderCircle size={13} className="spin" /> : <ArrowRight size={13} />}
                Queue {urlCount > 1 ? `${urlCount} videos` : "video"}
              </button>
            </div>
          </div>
        </div>
        <div className="panel">
          <div className="panel-head">
            <h2 className="grow">Upload files</h2>
            <span className="tiny faint">fallback when a link can&apos;t be retrieved</span>
          </div>
          <div className="panel-body stack">
            <DropZone onFiles={upload} busy={uploading} />
            <p className="tiny faint">
              Screen recordings work too. Files are stored only in your configured storage folder and never leave this machine.
            </p>
          </div>
        </div>
      </div>

      {result && (result.rejected.length > 0 || result.jobs.some((j) => j.duplicate_of != null)) && (
        <div className="panel" style={{ marginBottom: 16 }}>
          <div className="panel-body">
            <IngestResultList result={result} />
          </div>
        </div>
      )}

      <div className="row" style={{ marginBottom: 10, overflowX: "auto" }}>
        <div className="seg" role="group" aria-label="Filter jobs">
          {FILTERS.map((f) => (
            <button key={f.key} aria-pressed={filter === f.key} onClick={() => setFilter(f.key)}>
              {f.label}
              <span className="faint tabular">{counts[f.key] || ""}</span>
            </button>
          ))}
        </div>
      </div>

      <div className="panel">
        {!loaded && jobs.length === 0 ? (
          <SkeletonRows rows={4} />
        ) : shown.length === 0 ? (
          <Empty icon={<ListVideo size={16} />} title={filter === "all" ? "The queue is empty" : "No jobs here"}>
            {filter === "all"
              ? "Submitted videos show each processing stage here in real time: retrieval, transcription, scene detection, OCR, visual analysis and local LLM analysis."
              : "Jobs matching this filter will appear here."}
          </Empty>
        ) : (
          shown.map((j) => <JobCard key={j.id} job={j} id={`job-${j.id}`} defaultOpen={j.id === hashJob} />)
        )}
      </div>
    </div>
  );
}
