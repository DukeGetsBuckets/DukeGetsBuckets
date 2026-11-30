"use client";

import { Download, Inbox, Search, Sparkles, Star, X } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useMemo, useState } from "react";
import { PromptBuilder } from "@/components/PromptBuilder";
import { useTaxonomy } from "@/components/Taxonomy";
import { Empty, ErrorNote, ImplBadge, PlatformBadge, SkeletonRows, Thumb } from "@/components/ui";
import { api, errorMessage, exportUrl, type VideoQuery } from "@/lib/api";
import { IMPL_STATUS, PLATFORM_LABEL, cx, fmtDate, fmtTimestamp } from "@/lib/format";
import { useLive } from "@/lib/live";
import type { Project, VideoSummary } from "@/lib/types";

const PAGE = 50;

export default function LibraryPage() {
  return (
    <Suspense fallback={<div className="content"><SkeletonRows rows={8} /></div>}>
      <Library />
    </Suspense>
  );
}

function Library() {
  const params = useSearchParams();
  const router = useRouter();
  const { videoVersion } = useLive();
  const { categories, label } = useTaxonomy();
  const [q, setQ] = useState(params.get("q") ?? "");
  const [debouncedQ, setDebouncedQ] = useState(q);
  const [filters, setFilters] = useState({
    category: params.get("category") ?? "",
    tag: params.get("tag") ?? "",
    platform: params.get("platform") ?? "",
    status: params.get("status") ?? "",
    project_id: params.get("project_id") ?? "",
    favorite: params.get("favorite") === "1",
    sort: ((params.get("sort") as VideoQuery["sort"]) ?? "recent") as NonNullable<VideoQuery["sort"]>,
  });
  const [items, setItems] = useState<VideoSummary[] | null>(null);
  const [total, setTotal] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<number[]>([]);
  const [builder, setBuilder] = useState(false);
  const [tags, setTags] = useState<{ tag: string; count: number }[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [loadingMore, setLoadingMore] = useState(false);

  useEffect(() => {
    const t = setTimeout(() => setDebouncedQ(q), 200);
    return () => clearTimeout(t);
  }, [q]);

  useEffect(() => {
    api.tags().then((r) => setTags(r.tags), () => {});
    api.projects().then((r) => setProjects(r.projects), () => {});
  }, []);

  const query = useMemo<VideoQuery>(
    () => ({
      q: debouncedQ.trim() || undefined,
      category: filters.category || undefined,
      tag: filters.tag || undefined,
      platform: filters.platform || undefined,
      status: filters.status || undefined,
      project_id: filters.project_id || undefined,
      favorite: filters.favorite || undefined,
      sort: filters.sort,
    }),
    [debouncedQ, filters],
  );

  useEffect(() => {
    let cancelled = false;
    api.videos({ ...query, limit: PAGE, offset: 0 }).then(
      (r) => {
        if (cancelled) return;
        setItems(r.items);
        setTotal(r.total);
        setError(null);
      },
      (e) => !cancelled && setError(errorMessage(e)),
    );
    // keep URL shareable
    const sp = new URLSearchParams();
    Object.entries(query).forEach(([k, v]) => v && !(k === "sort" && v === "recent") && sp.set(k, v === true ? "1" : String(v)));
    const s = sp.toString();
    router.replace(`/library/${s ? "?" + s : ""}`, { scroll: false });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, videoVersion]);

  const loadMore = async () => {
    if (!items) return;
    setLoadingMore(true);
    try {
      const r = await api.videos({ ...query, limit: PAGE, offset: items.length });
      setItems([...items, ...r.items]);
      setTotal(r.total);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setLoadingMore(false);
    }
  };

  const setF = <K extends keyof typeof filters>(k: K, v: (typeof filters)[K]) => setFilters((f) => ({ ...f, [k]: v }));
  const activeFilters = !!(filters.category || filters.tag || filters.platform || filters.status || filters.project_id || filters.favorite || debouncedQ);
  const toggleSel = (id: number) => setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));
  const allSelected = !!items?.length && items.every((v) => selected.includes(v.id));

  const toggleFavorite = async (v: VideoSummary) => {
    setItems((list) => list?.map((x) => (x.id === v.id ? { ...x, favorite: !v.favorite } : x)) ?? null);
    try {
      await api.updateVideo(v.id, { favorite: !v.favorite });
    } catch {
      setItems((list) => list?.map((x) => (x.id === v.id ? { ...x, favorite: v.favorite } : x)) ?? null);
    }
  };

  return (
    <div className="content wide" style={{ maxWidth: 1400 }}>
      <div className="page-head">
        <div className="grow">
          <h1>Library</h1>
          <p>{items ? `${total} video${total === 1 ? "" : "s"}${activeFilters ? " match" : ""}` : "Loading…"}</p>
        </div>
        <a className="btn btn-sm" href={exportUrl("md")} download>
          <Download size={13} /> Markdown
        </a>
        <a className="btn btn-sm" href={exportUrl("json")} download>
          <Download size={13} /> JSON
        </a>
      </div>

      <div className="stack" style={{ marginBottom: 12 }}>
        <div className="filters">
          <div className="input-wrap" style={{ flex: "1 1 220px", maxWidth: 340 }}>
            <Search size={14} />
            <input className="input input-sm" placeholder="Filter by title, tag, tool…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Filter" />
          </div>
          <select className="select select-sm" value={filters.category} onChange={(e) => setF("category", e.target.value)} aria-label="Category">
            <option value="">All categories</option>
            {categories.map((c) => (
              <option key={c.key} value={c.key}>
                {c.label}
                {c.count != null ? ` (${c.count})` : ""}
              </option>
            ))}
          </select>
          <select className="select select-sm" value={filters.status} onChange={(e) => setF("status", e.target.value)} aria-label="Implementation status">
            <option value="">Any status</option>
            {IMPL_STATUS.map((s) => (
              <option key={s.key} value={s.key}>
                {s.label}
              </option>
            ))}
          </select>
          <select className="select select-sm" value={filters.platform} onChange={(e) => setF("platform", e.target.value)} aria-label="Platform">
            <option value="">All sources</option>
            {Object.entries(PLATFORM_LABEL).map(([k, l]) => (
              <option key={k} value={k}>
                {l}
              </option>
            ))}
          </select>
          {tags.length > 0 && (
            <select className="select select-sm hide-sm" value={filters.tag} onChange={(e) => setF("tag", e.target.value)} aria-label="Tag">
              <option value="">Any tag</option>
              {tags.slice(0, 100).map((t) => (
                <option key={t.tag} value={t.tag}>
                  #{t.tag} ({t.count})
                </option>
              ))}
            </select>
          )}
          {projects.length > 0 && (
            <select className="select select-sm hide-sm" value={filters.project_id} onChange={(e) => setF("project_id", e.target.value)} aria-label="Project">
              <option value="">Any project</option>
              {projects.map((p) => (
                <option key={p.id} value={String(p.id)}>
                  {p.name}
                </option>
              ))}
            </select>
          )}
          <button className={cx("btn btn-sm", filters.favorite && "on")} aria-pressed={filters.favorite} onClick={() => setF("favorite", !filters.favorite)}>
            <Star size={13} fill={filters.favorite ? "currentColor" : "none"} /> Favorites
          </button>
          <span className="spacer" />
          <select className="select select-sm" value={filters.sort} onChange={(e) => setF("sort", e.target.value as NonNullable<VideoQuery["sort"]>)} aria-label="Sort">
            <option value="recent">Newest first</option>
            <option value="oldest">Oldest first</option>
            <option value="title">Title</option>
            <option value="duration">Duration</option>
          </select>
          {activeFilters && (
            <button
              className="btn btn-ghost btn-sm"
              onClick={() => {
                setQ("");
                setFilters({ category: "", tag: "", platform: "", status: "", project_id: "", favorite: false, sort: filters.sort });
              }}
            >
              <X size={13} /> Clear
            </button>
          )}
        </div>
      </div>

      <ErrorNote error={error} />

      <div className="panel">
        {!items ? (
          <SkeletonRows rows={8} />
        ) : items.length === 0 ? (
          activeFilters ? (
            <Empty icon={<Search size={16} />} title="No videos match these filters">
              Try clearing a filter, or use semantic search to find ideas by meaning.
            </Empty>
          ) : (
            <Empty
              icon={<Inbox size={16} />}
              title="Nothing analyzed yet"
              action={
                <Link className="btn btn-primary btn-sm" href="/queue/">
                  Submit videos
                </Link>
              }
            >
              Paste reel links on the Queue page, upload screen recordings, or share from Instagram on your iPhone with the Reel Intelligence shortcut. Every
              analysis lands here — searchable, categorized and ready to turn into Claude Code prompts.
            </Empty>
          )
        ) : (
          <>
            <table className="table lib-table">
              <thead>
                <tr>
                  <th style={{ width: 34 }}>
                    <input
                      type="checkbox"
                      aria-label="Select all"
                      checked={allSelected}
                      onChange={() => setSelected(allSelected ? [] : items.map((v) => v.id))}
                    />
                  </th>
                  <th>Video</th>
                  <th className="hide-md">Categories</th>
                  <th>Status</th>
                  <th className="hide-md">Source</th>
                  <th style={{ textAlign: "right" }}>Processed</th>
                  <th style={{ width: 34 }} />
                </tr>
              </thead>
              <tbody>
                {items.map((v) => (
                  <tr key={v.id} className={cx(selected.includes(v.id) && "selected")}>
                    <td>
                      <input type="checkbox" aria-label={`Select ${v.title}`} checked={selected.includes(v.id)} onChange={() => toggleSel(v.id)} />
                    </td>
                    <td style={{ maxWidth: 0, width: "50%" }}>
                      <Link href={`/video/?id=${v.id}`} className="row" style={{ gap: 12 }}>
                        <Thumb src={v.thumbnail_url} alt="" size="sm" />
                        <div style={{ minWidth: 0 }}>
                          <div className="medium truncate">{v.title}</div>
                          <div className="small faint truncate">
                            {v.status !== "ready" ? <span style={{ color: v.status === "failed" ? "var(--red)" : "var(--amber)" }}>{v.status === "processing" ? "Processing…" : v.status === "needs_upload" ? "Needs upload" : "Failed"}</span> : v.summary}
                          </div>
                        </div>
                      </Link>
                    </td>
                    <td className="hide-md">
                      <div className="row gap-4" style={{ flexWrap: "nowrap" }}>
                        {v.categories.slice(0, 1).map((c) => (
                          <span key={c} className="chip">
                            {label(c)}
                          </span>
                        ))}
                        {v.categories.length > 1 && (
                          <span className="tiny faint" title={v.categories.slice(1).map(label).join(", ")}>
                            +{v.categories.length - 1}
                          </span>
                        )}
                      </div>
                    </td>
                    <td>
                      <ImplBadge status={v.implementation_status} />
                    </td>
                    <td className="hide-md">
                      <div className="stack" style={{ gap: 1 }}>
                        <PlatformBadge platform={v.platform} />
                        <span className="tiny faint tabular">{fmtTimestamp(v.duration_s)}</span>
                      </div>
                    </td>
                    <td className="small faint nowrap tabular" style={{ textAlign: "right" }}>
                      {fmtDate(v.processed_at ?? v.created_at)}
                    </td>
                    <td>
                      <button className={cx("btn btn-ghost btn-icon btn-sm", v.favorite && "on")} aria-label={v.favorite ? "Unfavorite" : "Favorite"} onClick={() => toggleFavorite(v)}>
                        <Star size={14} fill={v.favorite ? "currentColor" : "none"} />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="list lib-card" style={{ flexDirection: "column" }}>
              {items.map((v) => (
                <div key={v.id} className={cx("list-row", selected.includes(v.id) && "selected")} style={{ alignItems: "flex-start" }}>
                  <input type="checkbox" aria-label={`Select ${v.title}`} checked={selected.includes(v.id)} onChange={() => toggleSel(v.id)} style={{ marginTop: 22, width: 18, height: 18 }} />
                  <Link href={`/video/?id=${v.id}`} className="row-top grow" style={{ gap: 12, minWidth: 0 }}>
                    <Thumb src={v.thumbnail_url} alt="" />
                    <div className="grow stack" style={{ gap: 4, minWidth: 0 }}>
                      <div className="medium clamp-2">{v.title}</div>
                      <div className="row wrap gap-4 small">
                        <ImplBadge status={v.implementation_status} />
                        <PlatformBadge platform={v.platform} />
                        {v.favorite && <Star size={12} fill="currentColor" style={{ color: "var(--amber)" }} />}
                      </div>
                      <div className="tiny faint">
                        {v.categories.slice(0, 2).map(label).join(" · ")} {v.categories.length ? "·" : ""} {fmtDate(v.processed_at ?? v.created_at)}
                      </div>
                    </div>
                  </Link>
                </div>
              ))}
            </div>
          </>
        )}
      </div>

      {items && items.length < total && (
        <div className="row" style={{ justifyContent: "center", marginTop: 12 }}>
          <button className="btn btn-sm" onClick={loadMore} disabled={loadingMore}>
            {loadingMore ? "Loading…" : `Load more (${total - items.length} remaining)`}
          </button>
        </div>
      )}

      {selected.length > 0 && (
        <div className="selection-bar">
          <span className="medium">{selected.length} selected</span>
          <button className="btn btn-ghost btn-sm" onClick={() => setSelected([])}>
            Clear
          </button>
          <span className="spacer" />
          <button className="btn btn-primary btn-sm" onClick={() => setBuilder(true)}>
            <Sparkles size={13} /> {selected.length > 1 ? "Combine into Claude prompt" : "Generate Claude prompt"}
          </button>
        </div>
      )}

      <PromptBuilder open={builder} onClose={() => setBuilder(false)} videoIds={selected} pickVideos={selected.length > 1} />
    </div>
  );
}
