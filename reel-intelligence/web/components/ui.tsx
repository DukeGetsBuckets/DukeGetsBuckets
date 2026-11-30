"use client";

import { Check, Copy, Film, X } from "lucide-react";
import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { copyText } from "@/lib/clipboard";
import { PLATFORM_LABEL, cx, implLabel, type Tone } from "@/lib/format";
import type { ImplStatus, JobStatus } from "@/lib/types";

/* ---------------- toast ---------------- */

type Toast = { id: number; text: string; kind: "ok" | "error" };
const ToastCtx = createContext<(text: string, kind?: "ok" | "error") => void>(() => {});
export const useToast = () => useContext(ToastCtx);

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const seq = useRef(0);
  const push = useCallback((text: string, kind: "ok" | "error" = "ok") => {
    const id = ++seq.current;
    setToasts((t) => [...t.slice(-2), { id, text, kind }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), kind === "error" ? 5000 : 2200);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="toasts" role="status" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={cx("toast", t.kind === "error" && "error")}>
            {t.kind === "ok" ? <Check size={14} /> : <X size={14} />}
            {t.text}
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}

/* ---------------- copy ---------------- */

export function CopyButton({
  text,
  label = "Copy",
  toastText = "Copied",
  className,
  size = "sm",
  iconOnly = false,
  primary = false,
}: {
  text: string | (() => string);
  label?: string;
  toastText?: string;
  className?: string;
  size?: "sm" | "md";
  iconOnly?: boolean;
  primary?: boolean;
}) {
  const toast = useToast();
  const [done, setDone] = useState(false);
  const onClick = async () => {
    const value = typeof text === "function" ? text() : text;
    const ok = await copyText(value);
    if (ok) {
      setDone(true);
      toast(toastText);
      setTimeout(() => setDone(false), 1500);
    } else toast("Copy failed — select the text manually", "error");
  };
  return (
    <button
      type="button"
      className={cx("btn", size === "sm" && "btn-sm", iconOnly && "btn-icon", primary ? "btn-primary" : !iconOnly && "", className)}
      onClick={onClick}
      title={label}
      aria-label={label}
    >
      {done ? <Check size={13} /> : <Copy size={13} />}
      {!iconOnly && label}
    </button>
  );
}

/* ---------------- switch ---------------- */

export function Switch({
  checked,
  onChange,
  label,
  disabled,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      className="switch"
      disabled={disabled}
      onClick={() => onChange(!checked)}
    />
  );
}

/* ---------------- chip input ---------------- */

export function ChipInput({
  value,
  onChange,
  placeholder,
  suggestions,
  hash,
  ariaLabel,
}: {
  value: string[];
  onChange: (v: string[]) => void;
  placeholder?: string;
  suggestions?: string[];
  hash?: boolean;
  ariaLabel: string;
}) {
  const [draft, setDraft] = useState("");
  const listId = useRef(`chips-${Math.random().toString(36).slice(2)}`).current;
  const add = (raw: string) => {
    const v = raw.trim().replace(/^#/, "");
    if (!v) return;
    if (!value.includes(v)) onChange([...value, v]);
    setDraft("");
  };
  return (
    <div className="chip-input">
      {value.map((v) => (
        <span key={v} className={cx("chip", hash && "hash")}>
          {v}
          <button type="button" aria-label={`Remove ${v}`} onClick={() => onChange(value.filter((x) => x !== v))}>
            <X size={11} />
          </button>
        </span>
      ))}
      <input
        aria-label={ariaLabel}
        value={draft}
        placeholder={value.length ? "" : placeholder}
        list={suggestions ? listId : undefined}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === ",") {
            e.preventDefault();
            add(draft);
          } else if (e.key === "Backspace" && !draft && value.length) {
            onChange(value.slice(0, -1));
          }
        }}
        onBlur={() => add(draft)}
      />
      {suggestions && (
        <datalist id={listId}>
          {suggestions.filter((s) => !value.includes(s)).map((s) => (
            <option key={s} value={s} />
          ))}
        </datalist>
      )}
    </div>
  );
}

/* ---------------- badges ---------------- */

export function Badge({ tone = "neutral", children, dot }: { tone?: Tone; children: React.ReactNode; dot?: boolean }) {
  return (
    <span className={cx("badge", `tone-${tone}`)}>
      {dot && <span className="dot" />}
      {children}
    </span>
  );
}

export function PlatformBadge({ platform }: { platform: string }) {
  return (
    <span className={cx("platform", `p-${platform}`)}>
      <i />
      {PLATFORM_LABEL[platform] ?? platform}
    </span>
  );
}

const IMPL_TONE: Record<ImplStatus, Tone> = {
  new: "neutral",
  planned: "blue",
  in_progress: "amber",
  implemented: "green",
  dismissed: "neutral",
};
export function ImplBadge({ status }: { status: ImplStatus }) {
  return (
    <Badge tone={IMPL_TONE[status] ?? "neutral"} dot>
      {implLabel(status)}
    </Badge>
  );
}
export const implColor = (s: ImplStatus) =>
  ({ new: "var(--text-3)", planned: "var(--blue)", in_progress: "var(--amber)", implemented: "var(--green)", dismissed: "var(--border-strong)" })[s];

const JOB_TONE: Record<JobStatus, Tone> = {
  queued: "neutral",
  running: "accent",
  done: "green",
  failed: "red",
  needs_upload: "amber",
  cancelled: "neutral",
};
const JOB_LABEL: Record<JobStatus, string> = {
  queued: "Queued",
  running: "Processing",
  done: "Done",
  failed: "Failed",
  needs_upload: "Needs upload",
  cancelled: "Cancelled",
};
export function JobStatusBadge({ status }: { status: JobStatus }) {
  return (
    <Badge tone={JOB_TONE[status]} dot>
      {JOB_LABEL[status] ?? status}
    </Badge>
  );
}

/* ---------------- thumb ---------------- */

export function Thumb({ src, alt, size }: { src: string | null; alt: string; size?: "sm" | "lg" }) {
  const [broken, setBroken] = useState(false);
  return (
    <div className={cx("thumb", size === "sm" && "thumb-sm", size === "lg" && "thumb-lg")}>
      {src && !broken ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={src} alt={alt} loading="lazy" onError={() => setBroken(true)} />
      ) : (
        <Film size={size === "sm" ? 13 : 16} />
      )}
    </div>
  );
}

/* ---------------- empty & skeleton ---------------- */

export function Empty({
  icon,
  title,
  children,
  action,
}: {
  icon: React.ReactNode;
  title: string;
  children?: React.ReactNode;
  action?: React.ReactNode;
}) {
  return (
    <div className="empty">
      <div className="empty-icon">{icon}</div>
      <h3>{title}</h3>
      {children && <p>{children}</p>}
      {action && <div style={{ marginTop: 6 }}>{action}</div>}
    </div>
  );
}

export function Skeleton({ w = "100%", h = 12, style }: { w?: number | string; h?: number; style?: React.CSSProperties }) {
  return <div className="skeleton" style={{ width: w, height: h, ...style }} />;
}

export function SkeletonRows({ rows = 5 }: { rows?: number }) {
  return (
    <div className="list">
      {Array.from({ length: rows }).map((_, i) => (
        <div className="list-row" key={i}>
          <Skeleton w={32} h={40} />
          <div className="stack grow gap-4">
            <Skeleton w={`${55 - (i % 3) * 10}%`} h={11} />
            <Skeleton w={`${30 + (i % 2) * 15}%`} h={9} />
          </div>
        </div>
      ))}
    </div>
  );
}

/* ---------------- sheet ---------------- */

export function Sheet({
  open,
  onClose,
  title,
  children,
  footer,
}: {
  open: boolean;
  onClose: () => void;
  title: React.ReactNode;
  children: React.ReactNode;
  footer?: React.ReactNode;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = prev;
    };
  }, [open, onClose]);
  if (!open) return null;
  return (
    <>
      <div className="scrim" onClick={onClose} />
      <div className="sheet" role="dialog" aria-modal="true">
        <div className="sheet-head">
          <div className="strong grow truncate">{title}</div>
          <button className="btn btn-ghost btn-icon btn-sm" onClick={onClose} aria-label="Close">
            <X size={15} />
          </button>
        </div>
        <div className="sheet-body">{children}</div>
        {footer && <div className="sheet-foot">{footer}</div>}
      </div>
    </>
  );
}

export function ErrorNote({ error }: { error: string | null }) {
  if (!error) return null;
  return (
    <div className="callout danger" role="alert">
      <X size={14} />
      <div>{error}</div>
    </div>
  );
}
