"use client";

import { CircleCheck, CircleX, LoaderCircle } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useRef, useState } from "react";
import { JobCard } from "@/components/JobCard";
import { DropZone, IngestResultList, QuickSubmit, summarizeIngest } from "@/components/Submit";
import { useToast } from "@/components/ui";
import { api, errorMessage } from "@/lib/api";
import { useLive } from "@/lib/live";
import type { IngestResponse } from "@/lib/types";

export default function SharePage() {
  return (
    <Suspense fallback={null}>
      <Share />
    </Suspense>
  );
}

function Share() {
  const params = useSearchParams();
  const toast = useToast();
  const { jobs, refresh } = useLive();
  const shared = [params.get("url"), params.get("text"), params.get("title")].filter(Boolean).join(" ").trim();
  const [state, setState] = useState<"idle" | "sending" | "done" | "error">(shared ? "sending" : "idle");
  const [result, setResult] = useState<IngestResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const sent = useRef(false);

  useEffect(() => {
    if (!shared || sent.current) return;
    sent.current = true;
    api.ingest({ text: shared }).then(
      (r) => {
        setResult(r);
        setState(r.jobs.length ? "done" : "error");
        if (!r.jobs.length) setError(r.rejected[0]?.reason ?? "No supported link found in the shared content.");
        refresh();
      },
      (e) => {
        setError(errorMessage(e));
        setState("error");
      },
    );
  }, [shared, refresh]);

  const upload = async (files: File[]) => {
    setUploading(true);
    try {
      const firstUrl = shared.match(/https?:\/\/\S+/)?.[0];
      const r = await api.upload(files, { source_url: firstUrl });
      const s = summarizeIngest(r);
      toast(s.text, s.kind);
      setResult(r);
      setState("done");
      setError(null);
      refresh();
    } catch (e) {
      toast(errorMessage(e), "error");
    } finally {
      setUploading(false);
    }
  };

  const jobIds = new Set(result?.jobs.map((j) => j.job_id).filter((x): x is number => x != null));
  const myJobs = jobs.filter((j) => jobIds.has(j.id));
  const needsUpload = myJobs.some((j) => j.status === "needs_upload");

  return (
    <div className="content" style={{ maxWidth: 640 }}>
      <div className="stack-xl">
        {state === "idle" && (
          <div className="stack-lg">
            <div>
              <h1 style={{ fontSize: 18 }}>Submit a video</h1>
              <p className="muted">Paste a link or upload a saved reel / screen recording.</p>
            </div>
            <QuickSubmit autoFocus />
            <DropZone onFiles={upload} busy={uploading} />
          </div>
        )}

        {state === "sending" && (
          <div className="panel">
            <div className="panel-body row" style={{ padding: 20 }}>
              <LoaderCircle size={18} className="spin" style={{ color: "var(--accent)" }} />
              <div>
                <div className="medium">Sending to Reel Intelligence…</div>
                <div className="small faint truncate" style={{ maxWidth: 480 }}>
                  {shared}
                </div>
              </div>
            </div>
          </div>
        )}

        {state === "done" && result && (
          <div className="stack-lg">
            <div className="row" style={{ gap: 10 }}>
              <CircleCheck size={20} style={{ color: "var(--green)" }} />
              <div>
                <h1 style={{ fontSize: 16 }}>
                  {result.jobs.every((j) => j.job_id == null && j.duplicate_of != null) ? "Already in your library" : "Queued for analysis"}
                </h1>
                <div className="small muted">Processing runs on your PC. You can close this — it continues in the background.</div>
              </div>
            </div>
            <div className="panel">
              <div className="panel-body">
                <IngestResultList result={result} />
              </div>
            </div>
            {myJobs.length > 0 && <div className="panel">{myJobs.map((j) => <JobCard key={j.id} job={j} />)}</div>}
            {!needsUpload && (
              <div className="row">
                <Link className="btn" href="/queue/">
                  Open queue
                </Link>
                <Link className="btn btn-ghost" href="/">
                  Overview
                </Link>
              </div>
            )}
          </div>
        )}

        {state === "error" && (
          <div className="stack-lg">
            <div className="row-top" style={{ gap: 10 }}>
              <CircleX size={20} style={{ color: "var(--red)", flex: "none" }} />
              <div>
                <h1 style={{ fontSize: 16 }}>Couldn&apos;t submit that link</h1>
                <div className="small muted">{error}</div>
              </div>
            </div>
            {result && result.rejected.length > 0 && (
              <div className="panel">
                <div className="panel-body">
                  <IngestResultList result={result} />
                </div>
              </div>
            )}
            <div className="stack">
              <div className="field-label">Upload the video instead</div>
              <DropZone onFiles={upload} busy={uploading} title="Choose the saved video or screen recording" hint="From Photos or Files" multiple={false} />
            </div>
            <div className="stack">
              <div className="field-label">Or try another link</div>
              <QuickSubmit />
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
