"use client";

import { FolderGit2, Lock, LoaderCircle, Pencil, Plus, ScanSearch, ShieldCheck, Trash2, Unlock } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { Badge, ChipInput, Empty, ErrorNote, Sheet, SkeletonRows, Switch, useToast } from "@/components/ui";
import { ApiError, api, errorMessage } from "@/lib/api";
import type { Project, ProjectInput } from "@/lib/types";

const BLANK: ProjectInput = { name: "", description: "", tech_stack: [], repo_path: "", repo_url: "", authorized: false, notes: "" };

const STACK_SUGGESTIONS = [
  "Next.js", "React", "TypeScript", "Node.js", "Python", "FastAPI", "Django", "Flask", "Tailwind CSS", "PostgreSQL", "SQLite", "Supabase",
  "Firebase", "Prisma", "Docker", "Cloudflare", "Vercel", "Stripe", "Unity", "Godot", "Swift", "Kotlin", "Go", "Rust", "Ollama",
];

export default function ProjectsPage() {
  const toast = useToast();
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ id: number | null; data: ProjectInput } | null>(null);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [scanning, setScanning] = useState<number | null>(null);

  const load = useCallback(() => {
    api.projects().then(
      (r) => {
        setProjects(r.projects);
        setError(null);
      },
      (e) => setError(errorMessage(e)),
    );
  }, []);
  useEffect(load, [load]);

  const save = async () => {
    if (!editing) return;
    if (!editing.data.name.trim()) {
      setFormError("Name is required.");
      return;
    }
    setSaving(true);
    setFormError(null);
    const body: ProjectInput = {
      ...editing.data,
      name: editing.data.name.trim(),
      repo_path: editing.data.repo_path?.trim() || null,
      repo_url: editing.data.repo_url?.trim() || null,
    };
    try {
      if (editing.id == null) await api.createProject(body);
      else await api.updateProject(editing.id, body);
      toast(editing.id == null ? "Project added" : "Project saved");
      setEditing(null);
      load();
    } catch (e) {
      setFormError(errorMessage(e));
    } finally {
      setSaving(false);
    }
  };

  const scan = async (p: Project) => {
    setScanning(p.id);
    try {
      const np = await api.scanProject(p.id);
      setProjects((list) => list?.map((x) => (x.id === p.id ? np : x)) ?? null);
      toast(np.tech_stack.length ? `Detected: ${np.tech_stack.slice(0, 5).join(", ")}${np.tech_stack.length > 5 ? "…" : ""}` : "No manifest files found");
    } catch (e) {
      toast(e instanceof ApiError && e.status === 403 ? "Authorize this repository before scanning it" : errorMessage(e), "error");
    } finally {
      setScanning(null);
    }
  };

  const remove = async (p: Project) => {
    if (!confirm(`Remove “${p.name}” from the registry? Videos keep their analysis.`)) return;
    try {
      await api.deleteProject(p.id);
      toast("Project removed");
      load();
    } catch (e) {
      toast(errorMessage(e), "error");
    }
  };

  const set = <K extends keyof ProjectInput>(k: K, v: ProjectInput[K]) => setEditing((e) => (e ? { ...e, data: { ...e.data, [k]: v } } : e));

  return (
    <div className="content">
      <div className="page-head">
        <div className="grow">
          <h1>Projects</h1>
          <p>Your project registry. Analyses score relevance against these, and Claude prompts reference their stack and location.</p>
        </div>
        <button className="btn btn-primary btn-sm" onClick={() => { setFormError(null); setEditing({ id: null, data: { ...BLANK } }); }}>
          <Plus size={13} /> Add project
        </button>
      </div>

      <div className="callout small" style={{ marginBottom: 16 }}>
        <ShieldCheck size={14} style={{ color: "var(--accent-text)" }} />
        <div className="muted">
          <span className="strong" style={{ color: "var(--text)" }}>Only authorized repositories may be inspected.</span> Reel Intelligence reads manifest files
          (package.json, pyproject.toml, …) only when you press Scan on an authorized project, and generated prompts tell Claude Code not to open unauthorized
          repositories. Nothing in your projects is ever modified by this app.
        </div>
      </div>

      <ErrorNote error={error} />

      <div className="panel">
        {!projects ? (
          <SkeletonRows rows={3} />
        ) : projects.length === 0 ? (
          <Empty
            icon={<FolderGit2 size={16} />}
            title="No projects yet"
            action={
              <button className="btn btn-sm btn-primary" onClick={() => setEditing({ id: null, data: { ...BLANK } })}>
                Add your first project
              </button>
            }
          >
            Register the apps, sites and games you&apos;re building. Each analysis then tells you which project an idea applies to.
          </Empty>
        ) : (
          <div className="list">
            {projects.map((p) => (
              <div key={p.id} className="list-row" style={{ alignItems: "flex-start", padding: "12px 14px" }}>
                <div style={{ marginTop: 2 }} className="faint">
                  <FolderGit2 size={16} />
                </div>
                <div className="grow stack" style={{ gap: 4, minWidth: 0 }}>
                  <div className="row wrap">
                    <span className="strong">{p.name}</span>
                    {p.authorized ? (
                      <Badge tone="green">
                        <Unlock size={10} /> Authorized
                      </Badge>
                    ) : (
                      <Badge>
                        <Lock size={10} /> Not authorized
                      </Badge>
                    )}
                    {p.video_count > 0 && (
                      <Link href={`/library/?project_id=${p.id}`} className="tiny link">
                        {p.video_count} video{p.video_count === 1 ? "" : "s"}
                      </Link>
                    )}
                  </div>
                  {p.description && <div className="small muted">{p.description}</div>}
                  {p.tech_stack.length > 0 && (
                    <div className="row wrap gap-4">
                      {p.tech_stack.map((t) => (
                        <span key={t} className="chip">
                          {t}
                        </span>
                      ))}
                    </div>
                  )}
                  {(p.repo_path || p.repo_url) && (
                    <div className="tiny faint mono truncate">
                      {p.repo_path}
                      {p.repo_path && p.repo_url ? " · " : ""}
                      {p.repo_url}
                    </div>
                  )}
                </div>
                <div className="row gap-4" style={{ flex: "none" }}>
                  <button
                    className="btn btn-sm"
                    onClick={() => scan(p)}
                    disabled={!p.authorized || !p.repo_path || scanning === p.id}
                    title={!p.authorized ? "Authorize the repository first" : !p.repo_path ? "Set a local repository path first" : "Detect tech stack from manifest files"}
                  >
                    {scanning === p.id ? <LoaderCircle size={13} className="spin" /> : <ScanSearch size={13} />}
                    <span className="hide-sm">Scan stack</span>
                  </button>
                  <button className="btn btn-sm btn-ghost btn-icon" onClick={() => { setFormError(null); setEditing({ id: p.id, data: { name: p.name, description: p.description, tech_stack: p.tech_stack, repo_path: p.repo_path ?? "", repo_url: p.repo_url ?? "", authorized: p.authorized, notes: p.notes } }); }} aria-label={`Edit ${p.name}`}>
                    <Pencil size={13} />
                  </button>
                  <button className="btn btn-sm btn-ghost btn-icon btn-danger" onClick={() => remove(p)} aria-label={`Delete ${p.name}`}>
                    <Trash2 size={13} />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <Sheet
        open={!!editing}
        onClose={() => setEditing(null)}
        title={editing?.id == null ? "Add project" : "Edit project"}
        footer={
          <>
            <span className="spacer" />
            <button className="btn" onClick={() => setEditing(null)}>
              Cancel
            </button>
            <button className="btn btn-primary" onClick={save} disabled={saving}>
              {saving && <LoaderCircle size={13} className="spin" />} Save
            </button>
          </>
        }
      >
        {editing && (
          <form className="stack-lg" onSubmit={(e) => { e.preventDefault(); save(); }}>
            <div className="field">
              <label htmlFor="p-name">Name</label>
              <input id="p-name" className="input" value={editing.data.name} onChange={(e) => set("name", e.target.value)} placeholder="School website" autoFocus />
            </div>
            <div className="field">
              <label htmlFor="p-desc">Description</label>
              <textarea id="p-desc" className="textarea" rows={3} value={editing.data.description} onChange={(e) => set("description", e.target.value)} placeholder="What it is, who it's for, and what you want to improve." />
            </div>
            <div className="field">
              <span className="field-label">Tech stack</span>
              <ChipInput ariaLabel="Add technology" value={editing.data.tech_stack} onChange={(v) => set("tech_stack", v)} placeholder="Type and press Enter" suggestions={STACK_SUGGESTIONS} />
            </div>
            <div className="field">
              <label htmlFor="p-path">Local repository path</label>
              <input id="p-path" className="input mono" value={editing.data.repo_path ?? ""} onChange={(e) => set("repo_path", e.target.value)} placeholder="C:\Users\you\code\school-site" spellCheck={false} />
            </div>
            <div className="field">
              <label htmlFor="p-url">Repository URL</label>
              <input id="p-url" className="input mono" value={editing.data.repo_url ?? ""} onChange={(e) => set("repo_url", e.target.value)} placeholder="https://github.com/you/school-site" spellCheck={false} />
            </div>
            <div className="panel">
              <div className="panel-body row-top" style={{ gap: 12 }}>
                <div style={{ paddingTop: 2 }}>
                  <Switch checked={editing.data.authorized} onChange={(v) => set("authorized", v)} label="Authorize repository inspection" />
                </div>
                <div>
                  <div className="medium">Authorize repository inspection</div>
                  <div className="small faint">
                    Only authorized repositories may be inspected — by the Scan button here, and by Claude Code when it follows a generated prompt. Leave off for
                    projects you only want referenced by description.
                  </div>
                </div>
              </div>
            </div>
            <div className="field">
              <label htmlFor="p-notes">Notes</label>
              <textarea id="p-notes" className="textarea" rows={2} value={editing.data.notes} onChange={(e) => set("notes", e.target.value)} placeholder="Constraints, priorities, conventions…" />
            </div>
            <ErrorNote error={formError} />
            <button type="submit" hidden />
          </form>
        )}
      </Sheet>
    </div>
  );
}
