"use client";

import { Info, LoaderCircle, Search } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useRef, useState } from "react";
import { useTaxonomy } from "@/components/Taxonomy";
import { Badge, Empty, ErrorNote, ImplBadge, PlatformBadge, Thumb } from "@/components/ui";
import { api, errorMessage } from "@/lib/api";
import type { SearchResult } from "@/lib/types";

export default function SearchPage() {
  return (
    <Suspense fallback={null}>
      <SearchView />
    </Suspense>
  );
}

const EXAMPLES = ["how to secure an API", "prompt engineering tips", "marketing on TikTok", "local LLM setup", "React performance"];

function Highlight({ text, q }: { text: string; q: string }) {
  const terms = q.split(/\s+/).filter((t) => t.length > 2).map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  if (!terms.length) return <>{text}</>;
  const re = new RegExp(`(${terms.join("|")})`, "gi");
  const isTerm = new RegExp(`^(?:${terms.join("|")})$`, "i");
  return (
    <>
      {text.split(re).map((part, i) =>
        isTerm.test(part) ? (
          <mark key={i} style={{ background: "var(--accent-soft)", color: "var(--text)", borderRadius: 2, padding: "0 1px" }}>
            {part}
          </mark>
        ) : (
          <span key={i}>{part}</span>
        ),
      )}
    </>
  );
}

function SearchView() {
  const params = useSearchParams();
  const router = useRouter();
  const { label } = useTaxonomy();
  const [q, setQ] = useState(params.get("q") ?? "");
  const [results, setResults] = useState<SearchResult[] | null>(null);
  const [semantic, setSemantic] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ran, setRan] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  const run = async (term: string) => {
    const t = term.trim();
    if (!t) return;
    setBusy(true);
    setError(null);
    router.replace(`/search/?q=${encodeURIComponent(t)}`, { scroll: false });
    try {
      const r = await api.search(t, 25);
      setResults(r.results);
      setSemantic(r.semantic_available);
      setRan(t);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    const initial = params.get("q");
    if (initial) run(initial);
    else inputRef.current?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="content" style={{ maxWidth: 900 }}>
      <div className="page-head">
        <div className="grow">
          <h1>Search</h1>
          <p>Search your library by meaning — transcripts, on-screen text, summaries, tools and tags.</p>
        </div>
      </div>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          run(q);
        }}
        className="row"
        style={{ marginBottom: 16 }}
      >
        <div className="input-wrap grow">
          <Search size={15} />
          <input ref={inputRef} className="input" style={{ height: 38, fontSize: 14 }} value={q} onChange={(e) => setQ(e.target.value)} placeholder="What was that video about rate limiting?" aria-label="Search query" />
        </div>
        <button className="btn btn-primary" style={{ height: 38 }} disabled={busy || !q.trim()}>
          {busy ? <LoaderCircle size={14} className="spin" /> : "Search"}
        </button>
      </form>

      {!semantic && results && (
        <div className="callout small" style={{ marginBottom: 12 }}>
          <Info size={14} className="faint" />
          <div className="muted">
            Semantic search is unavailable (no embedding model reachable) — showing keyword matches. Configure an embedding model in{" "}
            <Link className="link" href="/settings/">Settings</Link>.
          </div>
        </div>
      )}
      <ErrorNote error={error} />

      {!results ? (
        <div className="stack" style={{ marginTop: 8 }}>
          <div className="small faint">Try</div>
          <div className="row wrap gap-4">
            {EXAMPLES.map((ex) => (
              <button key={ex} className="chip" style={{ cursor: "pointer" }} onClick={() => { setQ(ex); run(ex); }}>
                {ex}
              </button>
            ))}
          </div>
        </div>
      ) : results.length === 0 ? (
        <div className="panel">
          <Empty icon={<Search size={16} />} title={`No results for “${ran}”`}>
            Try different words — semantic search matches meaning, not just exact phrases.
          </Empty>
        </div>
      ) : (
        <div className="stack">
          <div className="small faint">
            {results.length} result{results.length === 1 ? "" : "s"}
          </div>
          <div className="panel list">
            {results.map((r) => (
              <Link key={r.video.id} href={`/video/?id=${r.video.id}`} className="list-row" style={{ alignItems: "flex-start", padding: "12px 14px" }}>
                <Thumb src={r.video.thumbnail_url} alt="" />
                <div className="grow stack" style={{ gap: 5, minWidth: 0 }}>
                  <div className="row">
                    <span className="medium truncate grow">{r.video.title}</span>
                    <Badge tone={r.match === "semantic" ? "accent" : r.match === "hybrid" ? "blue" : "neutral"}>{r.match}</Badge>
                    <span className="tiny faint tabular hide-sm">{Math.round(r.score * 100)}%</span>
                  </div>
                  {r.snippets.slice(0, 2).map((s, i) => (
                    <div key={i} className="small muted clamp-2">
                      <span className="faint">{s.field}: </span>
                      <Highlight text={s.text} q={ran} />
                    </div>
                  ))}
                  {!r.snippets.length && r.video.summary && <div className="small muted clamp-2">{r.video.summary}</div>}
                  <div className="row wrap gap-4 tiny">
                    <PlatformBadge platform={r.video.platform} />
                    <ImplBadge status={r.video.implementation_status} />
                    {r.video.categories.slice(0, 2).map((c) => (
                      <span key={c} className="chip">
                        {label(c)}
                      </span>
                    ))}
                  </div>
                </div>
              </Link>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
