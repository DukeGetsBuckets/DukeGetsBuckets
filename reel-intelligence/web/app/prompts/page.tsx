"use client";

import { Check, ChevronLeft, Plus, ShieldCheck, Sparkles, Star, Trash2 } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useMemo, useState } from "react";
import { PromptBuilder } from "@/components/PromptBuilder";
import { Badge, CopyButton, Empty, ErrorNote, SkeletonRows, useToast } from "@/components/ui";
import { api, errorMessage } from "@/lib/api";
import { cx, fmtDateTime, fmtRelative } from "@/lib/format";
import type { Project, Prompt, VideoSummary } from "@/lib/types";

export default function PromptsPage() {
  return (
    <Suspense fallback={<div className="content"><SkeletonRows /></div>}>
      <Prompts />
    </Suspense>
  );
}

const STATUS_TONE = { draft: "neutral", approved: "green", used: "blue" } as const;
const STATUS_LABEL = { draft: "Draft", approved: "Approved", used: "Used" } as const;

function Prompts() {
  const params = useSearchParams();
  const router = useRouter();
  const toast = useToast();
  const selectedId = params.get("id") ? Number(params.get("id")) : null;
  const [prompts, setPrompts] = useState<Prompt[] | null>(null);
  const [videos, setVideos] = useState<Record<number, VideoSummary>>({});
  const [projects, setProjects] = useState<Project[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [builder, setBuilder] = useState(params.get("new") === "1");
  const [filter, setFilter] = useState<"all" | "starred" | "draft" | "approved" | "used">("all");

  const load = useCallback(() => {
    api.prompts().then(
      (r) => {
        setPrompts(r.prompts);
        setError(null);
      },
      (e) => setError(errorMessage(e)),
    );
  }, []);

  useEffect(() => {
    load();
    api.videos({ limit: 200 }).then((r) => setVideos(Object.fromEntries(r.items.map((v) => [v.id, v]))), () => {});
    api.projects().then((r) => setProjects(r.projects), () => {});
  }, [load]);

  const selected = useMemo(() => prompts?.find((p) => p.id === selectedId) ?? null, [prompts, selectedId]);
  const shown = (prompts ?? []).filter((p) => (filter === "all" ? true : filter === "starred" ? p.starred : p.status === filter));

  const update = async (p: Prompt, patch: { status?: Prompt["status"]; starred?: boolean }) => {
    try {
      const np = await api.updatePrompt(p.id, patch);
      setPrompts((list) => list?.map((x) => (x.id === p.id ? np : x)) ?? null);
    } catch (e) {
      toast(errorMessage(e), "error");
    }
  };
  const remove = async (p: Prompt) => {
    if (!confirm("Delete this prompt?")) return;
    try {
      await api.deletePrompt(p.id);
      setPrompts((list) => list?.filter((x) => x.id !== p.id) ?? null);
      if (selectedId === p.id) router.push("/prompts/");
      toast("Prompt deleted");
    } catch (e) {
      toast(errorMessage(e), "error");
    }
  };

  const videoTitle = (id: number) => videos[id]?.title ?? `Video #${id}`;
  const projectName = (id: number) => projects.find((p) => p.id === id)?.name ?? `Project #${id}`;

  if (selectedId != null) {
    return (
      <div className="content">
        <Link href="/prompts/" className="btn btn-ghost btn-sm" style={{ marginBottom: 12 }}>
          <ChevronLeft size={14} /> All prompts
        </Link>
        {!prompts ? (
          <SkeletonRows rows={3} />
        ) : !selected ? (
          <ErrorNote error="Prompt not found." />
        ) : (
          <div className="stack-lg">
            <div className="page-head" style={{ marginBottom: 0 }}>
              <div className="grow" style={{ minWidth: 0 }}>
                <div className="row wrap gap-4" style={{ marginBottom: 4 }}>
                  <Badge tone="accent">{selected.mode_label}</Badge>
                  <Badge tone={STATUS_TONE[selected.status]} dot>
                    {STATUS_LABEL[selected.status]}
                  </Badge>
                </div>
                <h1>{selected.title}</h1>
                <p className="small">
                  {fmtDateTime(selected.created_at)} · {selected.char_count.toLocaleString()} characters
                </p>
              </div>
              <button className={cx("btn btn-sm btn-icon", selected.starred && "on")} onClick={() => update(selected, { starred: !selected.starred })} aria-label="Star">
                <Star size={14} fill={selected.starred ? "currentColor" : "none"} />
              </button>
              <select className="select select-sm" style={{ width: "auto" }} value={selected.status} onChange={(e) => update(selected, { status: e.target.value as Prompt["status"] })} aria-label="Status">
                <option value="draft">Draft</option>
                <option value="approved">Approved</option>
                <option value="used">Used</option>
              </select>
              <CopyButton text={selected.content} label="Copy prompt" size="md" primary toastText="Prompt copied — paste it into Claude Code" />
            </div>
            <div className="row wrap gap-4 small">
              <span className="faint">Videos:</span>
              {selected.video_ids.map((id) => (
                <Link key={id} href={`/video/?id=${id}`} className="chip">
                  {videoTitle(id)}
                </Link>
              ))}
              {selected.project_ids.length > 0 && <span className="faint" style={{ marginLeft: 8 }}>Projects:</span>}
              {selected.project_ids.map((id) => (
                <span key={id} className="chip">
                  {projectName(id)}
                </span>
              ))}
            </div>
            <div className="callout info small">
              <ShieldCheck size={14} />
              <div>Nothing runs automatically. Paste into Claude Code, review its plan, and approve changes step by step.</div>
            </div>
            <textarea className="code-out" readOnly value={selected.content} style={{ minHeight: "60vh" }} aria-label="Prompt content" />
            <div className="row">
              <span className="spacer" />
              <button className="btn btn-sm btn-ghost btn-danger" onClick={() => remove(selected)}>
                <Trash2 size={13} /> Delete
              </button>
            </div>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="content">
      <div className="page-head">
        <div className="grow">
          <h1>Prompts</h1>
          <p>Claude Code prompts generated from your library. Combine several videos into one implementation plan.</p>
        </div>
        <button className="btn btn-primary btn-sm" onClick={() => setBuilder(true)}>
          <Plus size={13} /> New combined prompt
        </button>
      </div>

      <div className="row" style={{ marginBottom: 10 }}>
        <div className="seg" role="group" aria-label="Filter prompts">
          {(["all", "starred", "draft", "approved", "used"] as const).map((f) => (
            <button key={f} aria-pressed={filter === f} onClick={() => setFilter(f)}>
              {f === "all" ? "All" : f === "starred" ? "Starred" : STATUS_LABEL[f]}
            </button>
          ))}
        </div>
      </div>

      <ErrorNote error={error} />

      <div className="panel">
        {!prompts ? (
          <SkeletonRows rows={5} />
        ) : shown.length === 0 ? (
          <Empty
            icon={<Sparkles size={16} />}
            title={prompts.length ? "No prompts match" : "No prompts yet"}
            action={
              !prompts.length && (
                <button className="btn btn-sm btn-primary" onClick={() => setBuilder(true)}>
                  Create one
                </button>
              )
            }
          >
            Open any analyzed video and press “Generate Claude prompt”, or select several videos in the Library to combine their insights.
          </Empty>
        ) : (
          <div className="list">
            {shown.map((p) => (
              <div key={p.id} className="list-row clickable" style={{ cursor: "pointer" }} onClick={() => router.push(`/prompts/?id=${p.id}`)}>
                <button
                  className={cx("btn btn-ghost btn-icon btn-sm", p.starred && "on")}
                  aria-label={p.starred ? "Unstar" : "Star"}
                  onClick={(e) => {
                    e.stopPropagation();
                    update(p, { starred: !p.starred });
                  }}
                >
                  <Star size={14} fill={p.starred ? "currentColor" : "none"} />
                </button>
                <div className="grow" style={{ minWidth: 0 }}>
                  <div className="row">
                    <span className="medium truncate">{p.title}</span>
                  </div>
                  <div className="small faint truncate">
                    {p.mode_label} · {p.video_ids.length === 1 ? videoTitle(p.video_ids[0]) : `${p.video_ids.length} videos combined`}
                  </div>
                </div>
                <Badge tone={STATUS_TONE[p.status]} dot>
                  {STATUS_LABEL[p.status]}
                </Badge>
                <span className="tiny faint nowrap hide-sm tabular" style={{ width: 64, textAlign: "right" }}>
                  {fmtRelative(p.created_at)}
                </span>
                <span onClick={(e) => e.stopPropagation()} className="row gap-4">
                  {p.status === "draft" && (
                    <button className="btn btn-sm btn-ghost hide-sm" onClick={() => update(p, { status: "approved" })} title="Mark approved">
                      <Check size={13} />
                    </button>
                  )}
                  <CopyButton text={p.content} iconOnly label="Copy prompt" toastText="Prompt copied" />
                </span>
              </div>
            ))}
          </div>
        )}
      </div>

      <PromptBuilder
        open={builder}
        onClose={() => {
          setBuilder(false);
          load();
          if (params.get("new")) router.replace("/prompts/");
        }}
        videoIds={[]}
        pickVideos
      />
    </div>
  );
}
