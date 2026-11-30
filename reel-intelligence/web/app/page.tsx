"use client";

import { ArrowRight, Clock, Film, Inbox, ListVideo, Smartphone, Sparkles } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { JobCard } from "@/components/JobCard";
import { QuickSubmit } from "@/components/Submit";
import { useTaxonomy } from "@/components/Taxonomy";
import { Empty, ErrorNote, ImplBadge, PlatformBadge, Skeleton, SkeletonRows, Thumb, implColor } from "@/components/ui";
import { api, errorMessage } from "@/lib/api";
import { IMPL_STATUS, fmtDuration, fmtRelative } from "@/lib/format";
import { useLive } from "@/lib/live";
import type { Stats, VideoSummary } from "@/lib/types";

export default function OverviewPage() {
  const { jobs, videoVersion } = useLive();
  const { label } = useTaxonomy();
  const [stats, setStats] = useState<Stats | null>(null);
  const [recent, setRecent] = useState<VideoSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    Promise.all([api.stats(), api.videos({ limit: 8, sort: "recent" })]).then(
      ([s, v]) => {
        setStats(s);
        setRecent(v.items);
        setError(null);
      },
      (e) => setError(errorMessage(e)),
    );
  }, [videoVersion]);

  const activeJobs = jobs.filter((j) => j.status === "running" || j.status === "queued" || j.status === "needs_upload");
  const cats = stats ? Object.entries(stats.by_category).sort((a, b) => b[1] - a[1]).slice(0, 8) : [];
  const maxCat = Math.max(1, ...cats.map((c) => c[1]));
  const statusTotal = stats ? Object.values(stats.by_status).reduce((a, b) => a + (b ?? 0), 0) : 0;

  return (
    <div className="content">
      <div className="stack-xl">
        <div className="panel">
          <div className="panel-body stack">
            <div className="row">
              <h2 className="grow">Analyze a video</h2>
              <span className="tiny faint hide-sm">
                or press <span className="kbd">⌘K</span> anywhere and paste
              </span>
            </div>
            <QuickSubmit />
          </div>
        </div>

        <ErrorNote error={error} />

        <div className="stats">
          <Stat label="Videos analyzed" value={stats?.videos_total} sub={stats ? `${stats.favorites} favorited` : undefined} />
          <Stat label="This week" value={stats?.videos_this_week} sub="added in the last 7 days" />
          <Stat
            label="Implemented"
            value={stats ? stats.by_status.implemented ?? 0 : undefined}
            sub={stats ? `${(stats.by_status.planned ?? 0) + (stats.by_status.in_progress ?? 0)} planned or in progress` : undefined}
          />
          <Stat
            label="Avg. processing"
            value={stats ? fmtDuration(stats.avg_processing_seconds) : undefined}
            sub={stats?.avg_realtime_factor != null ? `${stats.avg_realtime_factor.toFixed(2)}× video length` : "per video, end to end"}
          />
        </div>

        <div className="overview-grid">
          <div className="stack-xl" style={{ minWidth: 0 }}>
            <section className="panel">
              <div className="panel-head">
                <ListVideo size={14} className="faint" />
                <h2 className="grow">
                  Processing <span className="faint">{activeJobs.length || ""}</span>
                </h2>
                <Link href="/queue/" className="btn btn-ghost btn-sm">
                  Queue <ArrowRight size={13} />
                </Link>
              </div>
              {activeJobs.length === 0 ? (
                <div className="panel-body row small muted" style={{ padding: "14px" }}>
                  <Clock size={14} className="faint" />
                  Nothing in progress. New submissions appear here with live stage-by-stage progress.
                </div>
              ) : (
                <div>
                  {activeJobs.slice(0, 4).map((j) => (
                    <JobCard key={j.id} job={j} autoExpand={false} />
                  ))}
                </div>
              )}
            </section>

            <section className="panel">
              <div className="panel-head">
                <Film size={14} className="faint" />
                <h2 className="grow">Recent analyses</h2>
                <Link href="/library/" className="btn btn-ghost btn-sm">
                  Library <ArrowRight size={13} />
                </Link>
              </div>
              {!recent ? (
                <SkeletonRows rows={5} />
              ) : recent.length === 0 ? (
                <Empty icon={<Inbox size={16} />} title="Your library is empty">
                  Paste a reel link above, upload a screen recording, or share straight from Instagram on your iPhone using the{" "}
                  <Link className="link" href="/settings/#iphone">
                    Reel Intelligence shortcut
                  </Link>
                  .
                </Empty>
              ) : (
                <div className="list">
                  {recent.map((v) => (
                    <Link key={v.id} href={`/video/?id=${v.id}`} className="list-row">
                      <Thumb src={v.thumbnail_url} alt="" size="sm" />
                      <div className="grow" style={{ minWidth: 0 }}>
                        <div className="row">
                          <span className="medium truncate">{v.title}</span>
                        </div>
                        <div className="small faint truncate">{v.summary ?? (v.status === "processing" ? "Processing…" : "")}</div>
                      </div>
                      <div className="stack hide-sm" style={{ alignItems: "flex-end", gap: 4, flex: "none" }}>
                        <ImplBadge status={v.implementation_status} />
                        <span className="tiny faint row gap-4">
                          <PlatformBadge platform={v.platform} /> · {fmtRelative(v.processed_at ?? v.created_at)}
                        </span>
                      </div>
                    </Link>
                  ))}
                </div>
              )}
            </section>
          </div>

          <div className="stack-xl" style={{ minWidth: 0 }}>
            <section className="panel">
              <div className="panel-head">
                <h2 className="grow">Categories</h2>
              </div>
              <div className="panel-body">
                {!stats ? (
                  <div className="stack">
                    {Array.from({ length: 5 }).map((_, i) => (
                      <Skeleton key={i} h={10} />
                    ))}
                  </div>
                ) : cats.length === 0 ? (
                  <div className="small faint">Videos are categorized automatically — AI, software development, cybersecurity, and more.</div>
                ) : (
                  <div className="bars">
                    {cats.map(([k, n]) => (
                      <Link key={k} href={`/library/?category=${encodeURIComponent(k)}`} className="bar-row">
                        <span className="label">{label(k)}</span>
                        <span className="bar-track">
                          <span className="bar-fill" style={{ width: `${(n / maxCat) * 100}%`, display: "block" }} />
                        </span>
                        <span className="val">{n}</span>
                      </Link>
                    ))}
                  </div>
                )}
              </div>
            </section>

            <section className="panel">
              <div className="panel-head">
                <h2 className="grow">Implementation</h2>
              </div>
              <div className="panel-body stack-lg">
                {stats && statusTotal > 0 ? (
                  <>
                    <div className="stackbar" aria-hidden>
                      {IMPL_STATUS.map((s) => {
                        const n = stats.by_status[s.key] ?? 0;
                        return n ? <span key={s.key} style={{ width: `${(n / statusTotal) * 100}%`, background: implColor(s.key) }} /> : null;
                      })}
                    </div>
                    <div className="stack gap-4">
                      {IMPL_STATUS.map((s) => (
                        <Link key={s.key} href={`/library/?status=${s.key}`} className="row small" style={{ padding: "2px 0" }}>
                          <span style={{ width: 8, height: 8, borderRadius: 2, background: implColor(s.key), flex: "none" }} />
                          <span className="grow muted">{s.label}</span>
                          <span className="tabular faint">{stats.by_status[s.key] ?? 0}</span>
                        </Link>
                      ))}
                    </div>
                  </>
                ) : stats ? (
                  <div className="small faint">Track each idea from New → Planned → Implemented on its analysis page.</div>
                ) : (
                  <Skeleton h={8} />
                )}
              </div>
            </section>

            <section className="panel">
              <div className="panel-body stack">
                <div className="row">
                  <Smartphone size={14} className="faint" />
                  <h3 className="grow">Share from your iPhone</h3>
                </div>
                <p className="small muted">Instagram → Share → Reel Intelligence. The shortcut sends the link here and processing starts automatically.</p>
                <div className="row">
                  <Link href="/settings/#iphone" className="btn btn-sm">
                    Set up shortcut
                  </Link>
                  <Link href="/prompts/?new=1" className="btn btn-sm btn-ghost">
                    <Sparkles size={13} /> Combine insights
                  </Link>
                </div>
              </div>
            </section>
          </div>
        </div>
      </div>
    </div>
  );
}

function Stat({ label, value, sub }: { label: string; value: number | string | undefined; sub?: string }) {
  return (
    <div className="stat">
      <div className="stat-label">{label}</div>
      <div className="stat-value">{value === undefined ? <Skeleton w={48} h={20} style={{ marginTop: 4 }} /> : value}</div>
      {sub && <div className="stat-sub truncate">{sub}</div>}
    </div>
  );
}
