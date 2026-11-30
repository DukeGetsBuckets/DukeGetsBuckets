"use client";

import {
  Command,
  FolderGit2,
  LayoutDashboard,
  Library,
  ListVideo,
  MoreHorizontal,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Search,
  Settings,
  Sparkles,
} from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { cx } from "@/lib/format";
import { LiveProvider, useLive } from "@/lib/live";
import { applyTheme, getThemePref } from "@/lib/theme";
import { CommandPalette } from "./CommandPalette";
import { DropZone, QuickSubmit, summarizeIngest } from "./Submit";
import { TaxonomyProvider } from "./Taxonomy";
import { Sheet, ToastProvider, useToast } from "./ui";

const NAV = [
  { href: "/", label: "Overview", icon: LayoutDashboard, hotkey: "o" },
  { href: "/library/", label: "Library", icon: Library, hotkey: "l" },
  { href: "/queue/", label: "Queue", icon: ListVideo, hotkey: "q" },
  { href: "/search/", label: "Search", icon: Search, hotkey: "s" },
  { href: "/prompts/", label: "Prompts", icon: Sparkles, hotkey: "p" },
  { href: "/projects/", label: "Projects", icon: FolderGit2, hotkey: "j" },
  { href: "/settings/", label: "Settings", icon: Settings, hotkey: "," },
];

const TITLES: Record<string, string> = {
  "/": "Overview",
  "/library/": "Library",
  "/queue/": "Processing queue",
  "/search/": "Search",
  "/prompts/": "Prompts",
  "/projects/": "Projects",
  "/settings/": "Settings",
  "/video/": "Analysis",
  "/share/": "Submit",
};

function norm(p: string) {
  return p.endsWith("/") ? p : p + "/";
}

export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = norm(usePathname() || "/");
  const bare = pathname.startsWith("/login/");
  const [authed, setAuthed] = useState<boolean | null>(null);

  useEffect(() => {
    applyTheme(getThemePref());
    if ("serviceWorker" in navigator && window.isSecureContext) {
      navigator.serviceWorker.register("/sw.js").catch(() => {});
    }
  }, []);

  useEffect(() => {
    if (bare) return;
    let cancelled = false;
    api.authStatus().then(
      (r) => {
        if (cancelled) return;
        if (!r.authenticated) {
          window.location.href = `/login/?next=${encodeURIComponent(window.location.pathname + window.location.search)}`;
        } else setAuthed(true);
      },
      () => !cancelled && setAuthed(true), // server unreachable: let pages show their own errors
    );
    return () => {
      cancelled = true;
    };
  }, [bare]);

  if (bare) return <ToastProvider>{children}</ToastProvider>;

  return (
    <ToastProvider>
      <LiveProvider enabled={authed === true}>
        <TaxonomyProvider enabled={authed === true}>
          <Shell pathname={pathname}>{children}</Shell>
        </TaxonomyProvider>
      </LiveProvider>
    </ToastProvider>
  );
}

function readCollapsed(): boolean {
  try {
    return localStorage.getItem("ri-sidebar") === "collapsed";
  } catch {
    return false;
  }
}

function Shell({ pathname, children }: { pathname: string; children: React.ReactNode }) {
  const router = useRouter();
  const toast = useToast();
  const { jobs, mode, refresh } = useLive();
  const [collapsed, setCollapsed] = useState(false);
  const [palette, setPalette] = useState(false);
  const [submitOpen, setSubmitOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [uploading, setUploading] = useState(false);
  const gPending = useRef(false);

  useEffect(() => setCollapsed(readCollapsed()), []);
  const toggleCollapsed = () => {
    setCollapsed((c) => {
      try {
        localStorage.setItem("ri-sidebar", c ? "open" : "collapsed");
      } catch {
        /* ignore */
      }
      return !c;
    });
  };

  const active = jobs.filter((j) => j.status === "running" || j.status === "queued").length;
  const needsUpload = jobs.filter((j) => j.status === "needs_upload").length;

  const onKey = useCallback(
    (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const typing = !!target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable);
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPalette((p) => !p);
        return;
      }
      if (typing || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "/") {
        e.preventDefault();
        setPalette(true);
        return;
      }
      if (gPending.current) {
        gPending.current = false;
        const item = NAV.find((n) => n.hotkey === e.key.toLowerCase());
        if (item) router.push(item.href);
        return;
      }
      if (e.key === "g") {
        gPending.current = true;
        setTimeout(() => (gPending.current = false), 900);
      } else if (e.key === "c") {
        setSubmitOpen(true);
      }
    },
    [router],
  );
  useEffect(() => {
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onKey]);

  useEffect(() => {
    setMoreOpen(false);
    setSubmitOpen(false);
  }, [pathname]);

  const isActive = (href: string) => (href === "/" ? pathname === "/" : pathname.startsWith(href));
  const title = TITLES[pathname] ?? "";

  const uploadFiles = async (files: File[]) => {
    setUploading(true);
    try {
      const r = await api.upload(files);
      const s = summarizeIngest(r);
      toast(s.text, s.kind);
      refresh();
      setSubmitOpen(false);
      router.push("/queue/");
    } catch (e) {
      toast(errorMessage(e), "error");
    } finally {
      setUploading(false);
    }
  };

  return (
    <div className="app">
      <aside className={cx("sidebar", collapsed && "collapsed")} aria-label="Primary">
        <div className="sidebar-head">
          <Link href="/" className="brand" aria-label="Reel Intelligence home">
            <span className="brand-mark">
              <BrandGlyph />
            </span>
            <span className="brand-text truncate">Reel Intelligence</span>
          </Link>
          <span className="spacer" />
          <button className="btn btn-ghost btn-icon btn-sm brand-text" onClick={toggleCollapsed} aria-label="Collapse sidebar" title="Collapse sidebar">
            <PanelLeftClose size={15} />
          </button>
        </div>
        {collapsed ? (
          <div className="nav" style={{ marginBottom: 6 }}>
            <button className="nav-item" style={{ border: 0, background: "none", cursor: "pointer" }} onClick={toggleCollapsed} aria-label="Expand sidebar" title="Expand sidebar">
              <PanelLeftOpen size={16} />
            </button>
          </div>
        ) : (
          <button className="btn sidebar-search" style={{ justifyContent: "flex-start", color: "var(--text-3)" }} onClick={() => setPalette(true)}>
            <Search size={13} />
            <span className="grow" style={{ textAlign: "left" }}>
              Search or paste link
            </span>
            <span className="kbd">
              <Command size={10} />K
            </span>
          </button>
        )}
        <nav className="nav">
          {NAV.slice(0, 3).map((n) => (
            <NavItem key={n.href} {...n} active={isActive(n.href)} count={n.href === "/queue/" ? { active, needsUpload } : undefined} />
          ))}
          <div className="nav-section">Knowledge</div>
          {NAV.slice(3, 6).map((n) => (
            <NavItem key={n.href} {...n} active={isActive(n.href)} />
          ))}
          <div className="nav-section">System</div>
          {NAV.slice(6).map((n) => (
            <NavItem key={n.href} {...n} active={isActive(n.href)} />
          ))}
        </nav>
        <div className="sidebar-foot" title={mode === "live" ? "Live updates connected" : mode === "polling" ? "Live stream unavailable — polling" : "Connecting"}>
          <span style={{ width: 7, height: 7, borderRadius: "50%", flex: "none", background: mode === "live" ? "var(--green)" : mode === "polling" ? "var(--amber)" : "var(--text-3)" }} />
          <span className="sidebar-foot-text">{mode === "live" ? "Live" : mode === "polling" ? "Polling" : "Connecting…"} · local</span>
        </div>
      </aside>

      <div className="main">
        <header className="topbar">
          <div className="topbar-title">
            <span className="mobile-only" style={{ display: undefined }}>
              <span className="brand-mark" style={{ width: 18, height: 18 }}>
                <BrandGlyph />
              </span>
            </span>
            {pathname === "/video/" && (
              <>
                <Link href="/library/" className="crumb">
                  Library
                </Link>
                <span className="crumb">/</span>
              </>
            )}
            <span className="truncate">{title}</span>
          </div>
          <div className="topbar-actions">
            <button className="btn btn-ghost btn-icon mobile-only" onClick={() => setPalette(true)} aria-label="Search">
              <Search size={16} />
            </button>
            <button className="btn btn-sm desktop-only" onClick={() => setSubmitOpen(true)} title="New analysis (C)">
              <Plus size={13} /> New analysis
            </button>
          </div>
        </header>
        <main id="main">{children}</main>
      </div>

      <nav className="tabbar" aria-label="Tabs">
        <TabLink href="/" label="Overview" icon={<LayoutDashboard size={19} />} active={isActive("/")} />
        <TabLink href="/library/" label="Library" icon={<Library size={19} />} active={isActive("/library/")} />
        <button className="tab tab-submit" onClick={() => setSubmitOpen(true)} aria-label="Submit a video">
          <span className="tab-submit-icon">
            <Plus size={18} />
          </span>
          Submit
        </button>
        <TabLink href="/queue/" label="Queue" icon={<ListVideo size={19} />} active={isActive("/queue/")} badge={active + needsUpload} />
        <button className={cx("tab", ["/search/", "/prompts/", "/projects/", "/settings/"].some((p) => pathname.startsWith(p)) && "active")} onClick={() => setMoreOpen(true)}>
          <MoreHorizontal size={19} />
          More
        </button>
      </nav>

      <CommandPalette open={palette} onClose={() => setPalette(false)} onUpload={() => setSubmitOpen(true)} />

      <Sheet open={submitOpen} onClose={() => setSubmitOpen(false)} title="New analysis">
        <div className="stack-lg">
          <div className="stack">
            <div className="field-label">Link or share text</div>
            <QuickSubmit autoFocus />
            <div className="tiny faint">Instagram Reels, TikTok, YouTube Shorts, or a direct video URL. Paste several at once from the Queue page.</div>
          </div>
          <div className="stack">
            <div className="field-label">Or upload a file</div>
            <DropZone onFiles={uploadFiles} busy={uploading} />
          </div>
        </div>
      </Sheet>

      <Sheet open={moreOpen} onClose={() => setMoreOpen(false)} title="More">
        <div className="list panel">
          {NAV.slice(3).map((n) => (
            <Link key={n.href} href={n.href} className="list-row" style={{ minHeight: 48 }}>
              <n.icon size={17} className="faint" />
              <span className="medium grow">{n.label}</span>
            </Link>
          ))}
        </div>
      </Sheet>
    </div>
  );
}

function NavItem({
  href,
  label,
  icon: Icon,
  active,
  count,
}: {
  href: string;
  label: string;
  icon: React.ComponentType<{ size?: number }>;
  active: boolean;
  count?: { active: number; needsUpload: number };
}) {
  return (
    <Link href={href} className={cx("nav-item", active && "active")} title={label} aria-current={active ? "page" : undefined}>
      <Icon size={16} />
      <span className="nav-label">{label}</span>
      {count && count.needsUpload > 0 && (
        <span className="nav-count warn" title={`${count.needsUpload} need a manual upload`} style={{ display: "inline-flex", alignItems: "center", gap: 3 }}>
          <span style={{ width: 6, height: 6, borderRadius: "50%", background: "var(--amber)" }} />
          {count.needsUpload}
        </span>
      )}
      {count && count.active > 0 && (
        <span className="nav-count live" title={`${count.active} queued or processing`}>
          {count.active}
        </span>
      )}
    </Link>
  );
}

function TabLink({ href, label, icon, active, badge }: { href: string; label: string; icon: React.ReactNode; active: boolean; badge?: number }) {
  return (
    <Link href={href} className={cx("tab", active && "active")} aria-current={active ? "page" : undefined}>
      {icon}
      {label}
      {!!badge && <span className="tab-dot">{badge}</span>}
    </Link>
  );
}

export function BrandGlyph() {
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" aria-hidden>
      <rect x="4" y="3" width="16" height="18" rx="2.5" stroke="currentColor" strokeWidth="2.4" />
      <path d="M10 9.2v5.6l4.6-2.8L10 9.2z" fill="currentColor" />
    </svg>
  );
}
