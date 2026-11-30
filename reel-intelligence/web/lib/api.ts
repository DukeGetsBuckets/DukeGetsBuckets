import type {
  Category,
  IngestResponse,
  Job,
  Project,
  ProjectInput,
  Prompt,
  PromptMode,
  RelatedItem,
  SearchResult,
  SelfTestResult,
  Settings,
  Stats,
  SystemInfo,
  VideoDetail,
  VideoSummary,
} from "./types";

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function redirectToLogin() {
  if (typeof window === "undefined") return;
  if (window.location.pathname.startsWith("/login")) return;
  const next = window.location.pathname + window.location.search;
  window.location.href = `/login/?next=${encodeURIComponent(next)}`;
}

async function parseError(res: Response): Promise<string> {
  try {
    const body = await res.json();
    if (typeof body?.detail === "string") return body.detail;
    if (Array.isArray(body?.detail)) {
      return body.detail.map((d: { msg?: string }) => d.msg ?? JSON.stringify(d)).join("; ");
    }
    return JSON.stringify(body);
  } catch {
    return res.statusText || `Request failed (${res.status})`;
  }
}

export async function request<T>(path: string, init: RequestInit = {}, opts: { noRedirect?: boolean } = {}): Promise<T> {
  const headers = new Headers(init.headers);
  // CSRF defence: the backend requires this header on cookie-authenticated writes.
  headers.set("X-RI-Client", "web");
  if (init.body && !(init.body instanceof FormData) && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  let res: Response;
  try {
    res = await fetch(path, { ...init, headers, credentials: "same-origin" });
  } catch {
    throw new ApiError(0, "Cannot reach the Reel Intelligence server. Is it running?");
  }
  if (res.status === 401 && !opts.noRedirect) {
    redirectToLogin();
    throw new ApiError(401, "Authentication required");
  }
  if (!res.ok) throw new ApiError(res.status, await parseError(res));
  if (res.status === 204) return undefined as T;
  const ct = res.headers.get("content-type") || "";
  if (ct.includes("application/json")) return (await res.json()) as T;
  return (await res.text()) as unknown as T;
}

const json = (body: unknown) => JSON.stringify(body);

function qs(params: Record<string, string | number | boolean | null | undefined>) {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === "" || v === false) continue;
    sp.set(k, v === true ? "1" : String(v));
  }
  const s = sp.toString();
  return s ? `?${s}` : "";
}

export interface VideoQuery {
  q?: string;
  category?: string;
  tag?: string;
  status?: string;
  favorite?: boolean;
  project_id?: number | string;
  platform?: string;
  sort?: "recent" | "oldest" | "title" | "duration";
  limit?: number;
  offset?: number;
}

export const api = {
  // auth
  login: (token: string) =>
    request<{ ok: boolean }>("/api/auth/login", { method: "POST", body: json({ token }) }, { noRedirect: true }),
  logout: () => request<{ ok: boolean }>("/api/auth/logout", { method: "POST" }, { noRedirect: true }),
  authStatus: () => request<{ authenticated: boolean }>("/api/auth/status", {}, { noRedirect: true }),

  // system
  health: () => request<{ ok: boolean; version: string }>("/api/health", {}, { noRedirect: true }),
  system: () => request<SystemInfo>("/api/system"),
  selftest: () => request<{ results: SelfTestResult[] }>("/api/system/selftest", { method: "POST" }),
  stats: () => request<Stats>("/api/stats"),

  // settings
  settings: () => request<Settings>("/api/settings"),
  updateSettings: (patch: Partial<Settings>) => request<Settings>("/api/settings", { method: "PUT", body: json(patch) }),
  rotateToken: () => request<{ token: string }>("/api/settings/rotate-token", { method: "POST" }),

  // jobs
  ingest: (body: { url?: string; urls?: string[]; text?: string; project_ids?: number[] }) =>
    request<IngestResponse>("/api/ingest", { method: "POST", body: json(body) }),
  upload: (files: File[], extra: { source_url?: string; job_id?: number } = {}) => {
    const fd = new FormData();
    for (const f of files) fd.append("files", f, f.name);
    if (extra.source_url) fd.append("source_url", extra.source_url);
    if (extra.job_id != null) fd.append("job_id", String(extra.job_id));
    return request<IngestResponse>("/api/upload", { method: "POST", body: fd });
  },
  jobs: (params: { status?: string; limit?: number } = {}) => request<{ jobs: Job[] }>(`/api/jobs${qs({ ...params })}`),
  job: (id: number) => request<Job>(`/api/jobs/${id}`),
  retryJob: (id: number) => request<Job>(`/api/jobs/${id}/retry`, { method: "POST" }),
  cancelJob: (id: number) => request<Job>(`/api/jobs/${id}/cancel`, { method: "POST" }),
  deleteJob: (id: number) => request<{ ok: boolean }>(`/api/jobs/${id}`, { method: "DELETE" }),

  // videos
  videos: (q: VideoQuery = {}) =>
    request<{ items: VideoSummary[]; total: number }>(`/api/videos${qs({ ...q } as Record<string, string | number | boolean | undefined>)}`),
  video: (id: number) => request<VideoDetail>(`/api/videos/${id}`),
  updateVideo: (
    id: number,
    patch: Partial<Pick<VideoDetail, "favorite" | "implementation_status" | "categories" | "tags" | "project_ids" | "notes" | "title">>,
  ) => request<VideoDetail>(`/api/videos/${id}`, { method: "PATCH", body: json(patch) }),
  deleteVideo: (id: number) => request<{ ok: boolean }>(`/api/videos/${id}`, { method: "DELETE" }),
  reanalyze: (id: number, scope: "analysis" | "full") =>
    request<Job>(`/api/videos/${id}/reanalyze`, { method: "POST", body: json({ scope }) }),
  related: (id: number) => request<{ related: RelatedItem[]; duplicates: RelatedItem[] }>(`/api/videos/${id}/related`),

  // projects
  projects: () => request<{ projects: Project[] }>("/api/projects"),
  createProject: (p: ProjectInput) => request<Project>("/api/projects", { method: "POST", body: json(p) }),
  updateProject: (id: number, p: ProjectInput) => request<Project>(`/api/projects/${id}`, { method: "PUT", body: json(p) }),
  deleteProject: (id: number) => request<{ ok: boolean }>(`/api/projects/${id}`, { method: "DELETE" }),
  scanProject: (id: number) => request<Project>(`/api/projects/${id}/scan`, { method: "POST" }),

  // prompts
  promptModes: () => request<{ modes: PromptMode[] }>("/api/prompt-modes"),
  generatePrompt: (body: { video_ids: number[]; mode: string; project_ids: number[]; extra_instructions?: string }) =>
    request<Prompt>("/api/prompts/generate", { method: "POST", body: json(body) }),
  prompts: (videoId?: number) => request<{ prompts: Prompt[] }>(`/api/prompts${qs({ video_id: videoId })}`),
  prompt: (id: number) => request<Prompt>(`/api/prompts/${id}`),
  updatePrompt: (id: number, patch: { status?: Prompt["status"]; starred?: boolean }) =>
    request<Prompt>(`/api/prompts/${id}`, { method: "PATCH", body: json(patch) }),
  deletePrompt: (id: number) => request<{ ok: boolean }>(`/api/prompts/${id}`, { method: "DELETE" }),

  // search & taxonomy
  search: (q: string, limit = 20) =>
    request<{ results: SearchResult[]; semantic_available: boolean }>(`/api/search${qs({ q, limit })}`),
  categories: () => request<{ categories: Category[] }>("/api/categories"),
  tags: () => request<{ tags: { tag: string; count: number }[] }>("/api/tags"),
};

export const exportUrl = (format: "md" | "json") => `/api/export?format=${format}`;
export const videoExportUrl = (id: number, format: "md" | "json") => `/api/videos/${id}/export?format=${format}`;
export const videoMediaUrl = (id: number) => `/api/media/${id}/video`;

export function errorMessage(e: unknown): string {
  if (e instanceof Error) return e.message;
  return String(e);
}
