import type { ClaimAssessment, ImplStatus } from "./types";

export function fmtTimestamp(s: number | null | undefined): string {
  if (s == null || !isFinite(s)) return "–";
  const total = Math.max(0, Math.floor(s));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const sec = total % 60;
  const mm = h ? String(m).padStart(2, "0") : String(m);
  return `${h ? h + ":" : ""}${mm}:${String(sec).padStart(2, "0")}`;
}

export function fmtDuration(s: number | null | undefined): string {
  if (s == null || !isFinite(s)) return "–";
  if (s < 1) return `${Math.round(s * 1000)}ms`;
  if (s < 10) return `${s.toFixed(1)}s`;
  if (s < 60) return `${Math.round(s)}s`;
  const m = Math.floor(s / 60);
  const sec = Math.round(s % 60);
  if (m < 60) return `${m}m ${sec}s`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}

export function fmtBytes(n: number | null | undefined): string {
  if (n == null || !isFinite(n)) return "–";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v >= 100 || i === 0 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}

export function fmtDate(iso: string | null | undefined): string {
  if (!iso) return "–";
  const d = new Date(iso);
  if (isNaN(d.getTime())) return "–";
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

export function fmtDateTime(iso: string | null | undefined): string {
  if (!iso) return "–";
  const d = new Date(iso);
  if (isNaN(d.getTime())) return "–";
  return d.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

export function fmtRelative(iso: string | null | undefined): string {
  if (!iso) return "–";
  const d = new Date(iso).getTime();
  if (isNaN(d)) return "–";
  const diff = (Date.now() - d) / 1000;
  if (diff < 0) {
    const f = -diff;
    if (f < 60) return `in ${Math.round(f)}s`;
    if (f < 3600) return `in ${Math.round(f / 60)}m`;
    return `in ${Math.round(f / 3600)}h`;
  }
  if (diff < 45) return "just now";
  if (diff < 3600) return `${Math.round(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.round(diff / 3600)}h ago`;
  if (diff < 86400 * 7) return `${Math.round(diff / 86400)}d ago`;
  return fmtDate(iso);
}

export const PLATFORM_LABEL: Record<string, string> = {
  instagram: "Instagram",
  tiktok: "TikTok",
  youtube: "YouTube",
  web: "Web",
  upload: "Upload",
};

export const IMPL_STATUS: { key: ImplStatus; label: string }[] = [
  { key: "new", label: "New" },
  { key: "planned", label: "Planned" },
  { key: "in_progress", label: "In progress" },
  { key: "implemented", label: "Implemented" },
  { key: "dismissed", label: "Dismissed" },
];

export const implLabel = (s: string) => IMPL_STATUS.find((x) => x.key === s)?.label ?? s;

export const ASSESSMENT: Record<ClaimAssessment, { label: string; tone: Tone }> = {
  creator_claim: { label: "Creator claim", tone: "neutral" },
  likely_accurate: { label: "Likely accurate", tone: "green" },
  questionable: { label: "Questionable", tone: "amber" },
  likely_inaccurate: { label: "Likely inaccurate", tone: "red" },
  outdated: { label: "Possibly outdated", tone: "amber" },
  unverifiable: { label: "Unverifiable", tone: "neutral" },
};

export type Tone = "neutral" | "accent" | "green" | "amber" | "red" | "blue";

export function humanizeKey(key: string): string {
  return key.replace(/[_-]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

let catMap: Record<string, string> = {};
export function setCategoryLabels(cats: { key: string; label: string }[]) {
  catMap = Object.fromEntries(cats.map((c) => [c.key, c.label]));
}
export function categoryLabel(key: string): string {
  return catMap[key] ?? humanizeKey(key);
}

export function cx(...parts: (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(" ");
}
