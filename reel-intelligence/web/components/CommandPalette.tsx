"use client";

import {
  ArrowRight,
  FolderGit2,
  LayoutDashboard,
  Library,
  ListVideo,
  Search,
  Settings,
  Sparkles,
  Film,
  Upload,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { useLive } from "@/lib/live";
import type { VideoSummary } from "@/lib/types";
import { summarizeIngest } from "./Submit";
import { useToast } from "./ui";

interface Item {
  id: string;
  group: string;
  label: string;
  hint?: string;
  icon: React.ReactNode;
  run: () => void;
}

const URL_RE = /https?:\/\/\S+/i;

export function CommandPalette({ open, onClose, onUpload }: { open: boolean; onClose: () => void; onUpload: () => void }) {
  const router = useRouter();
  const toast = useToast();
  const { refresh } = useLive();
  const [q, setQ] = useState("");
  const [sel, setSel] = useState(0);
  const [videos, setVideos] = useState<VideoSummary[]>([]);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (open) {
      setQ("");
      setSel(0);
      setVideos([]);
      setTimeout(() => inputRef.current?.focus(), 10);
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const term = q.trim();
    if (!term || URL_RE.test(term)) {
      setVideos([]);
      return;
    }
    const t = setTimeout(() => {
      api.videos({ q: term, limit: 6 }).then((r) => setVideos(r.items), () => setVideos([]));
    }, 140);
    return () => clearTimeout(t);
  }, [q, open]);

  const go = (href: string) => () => {
    onClose();
    router.push(href);
  };

  const items = useMemo<Item[]>(() => {
    const term = q.trim();
    const out: Item[] = [];
    const url = term.match(URL_RE)?.[0];
    if (url) {
      out.push({
        id: "submit",
        group: "Actions",
        label: `Analyze ${url.length > 60 ? url.slice(0, 57) + "…" : url}`,
        hint: "Enter",
        icon: <ArrowRight size={15} />,
        run: async () => {
          onClose();
          try {
            const r = await api.ingest({ text: term });
            const s = summarizeIngest(r);
            toast(s.text, s.kind);
            refresh();
            router.push("/queue/");
          } catch (e) {
            toast(errorMessage(e), "error");
          }
        },
      });
    }
    for (const v of videos) {
      out.push({ id: `v${v.id}`, group: "Videos", label: v.title, icon: <Film size={15} />, run: go(`/video/?id=${v.id}`) });
    }
    if (term && !url) {
      out.push({ id: "search", group: "Videos", label: `Semantic search for “${term}”`, icon: <Search size={15} />, run: go(`/search/?q=${encodeURIComponent(term)}`) });
    }
    const nav: Item[] = [
      { id: "n-overview", group: "Navigate", label: "Overview", icon: <LayoutDashboard size={15} />, run: go("/"), hint: "G O" },
      { id: "n-library", group: "Navigate", label: "Library", icon: <Library size={15} />, run: go("/library/"), hint: "G L" },
      { id: "n-queue", group: "Navigate", label: "Processing queue", icon: <ListVideo size={15} />, run: go("/queue/"), hint: "G Q" },
      { id: "n-search", group: "Navigate", label: "Search", icon: <Search size={15} />, run: go("/search/"), hint: "G S" },
      { id: "n-prompts", group: "Navigate", label: "Prompts", icon: <Sparkles size={15} />, run: go("/prompts/"), hint: "G P" },
      { id: "n-projects", group: "Navigate", label: "Projects", icon: <FolderGit2 size={15} />, run: go("/projects/") },
      { id: "n-settings", group: "Navigate", label: "Settings", icon: <Settings size={15} />, run: go("/settings/") },
      { id: "a-upload", group: "Actions", label: "Upload a video or screen recording", icon: <Upload size={15} />, run: () => (onClose(), onUpload()) },
      { id: "a-combine", group: "Actions", label: "New combined Claude prompt", icon: <Sparkles size={15} />, run: go("/prompts/?new=1") },
    ];
    const lower = term.toLowerCase();
    out.push(...(url ? [] : nav.filter((n) => !lower || n.label.toLowerCase().includes(lower))));
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, videos]);

  useEffect(() => setSel(0), [q, videos.length]);

  useEffect(() => {
    const el = listRef.current?.querySelector('[aria-selected="true"]');
    el?.scrollIntoView({ block: "nearest" });
  }, [sel]);

  if (!open) return null;

  let lastGroup = "";
  return (
    <>
      <div className="scrim" onClick={onClose} />
      <div className="palette" role="dialog" aria-modal="true" aria-label="Command palette">
        <div className="palette-input">
          <Search size={16} className="faint" />
          <input
            ref={inputRef}
            autoFocus
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search videos, paste a link, or jump to…"
            aria-label="Command"
            autoComplete="off"
            spellCheck={false}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setSel((s) => Math.min(items.length - 1, s + 1));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setSel((s) => Math.max(0, s - 1));
              } else if (e.key === "Enter") {
                e.preventDefault();
                items[sel]?.run();
              } else if (e.key === "Escape") {
                onClose();
              }
            }}
          />
          <span className="kbd">Esc</span>
        </div>
        <div className="palette-list" ref={listRef} role="listbox">
          {items.length === 0 && <div className="palette-group">No results</div>}
          {items.map((it, i) => {
            const header = it.group !== lastGroup ? <div className="palette-group">{it.group}</div> : null;
            lastGroup = it.group;
            return (
              <div key={it.id}>
                {header}
                <div className="palette-item" role="option" aria-selected={i === sel} onMouseMove={() => setSel(i)} onClick={() => it.run()}>
                  {it.icon}
                  <span className="truncate">{it.label}</span>
                  {it.hint && <span className="hint">{it.hint}</span>}
                </div>
              </div>
            );
          })}
        </div>
        <div className="palette-foot hide-sm">
          <span>
            <span className="kbd">↑</span> <span className="kbd">↓</span> navigate
          </span>
          <span>
            <span className="kbd">↵</span> select
          </span>
          <span>Paste a reel link to analyze it</span>
        </div>
      </div>
    </>
  );
}
