// Mirrors docs/API.md — keep in sync with the backend contract.

export type JobStatus = "queued" | "running" | "done" | "failed" | "needs_upload" | "cancelled";
export type StageStatus = "pending" | "running" | "done" | "skipped" | "failed";

export interface Stage {
  key: string;
  label: string;
  status: StageStatus;
  started_at: string | null;
  finished_at: string | null;
  duration_s: number | null;
  detail: string | null;
  progress: number | null;
}

export interface Job {
  id: number;
  video_id: number;
  status: JobStatus;
  source_type: "url" | "upload";
  source_url: string | null;
  platform: string;
  attempts: number;
  max_attempts: number;
  error: string | null;
  error_hint: string | null;
  created_at: string;
  updated_at: string;
  started_at: string | null;
  finished_at: string | null;
  next_attempt_at: string | null;
  current_stage: string | null;
  progress: number;
  stages: Stage[];
  video_title: string | null;
  thumbnail_url: string | null;
}

export interface IngestResult {
  job_id: number | null;
  video_id: number;
  status: string;
  duplicate_of: number | null;
  message: string;
}

export interface IngestResponse {
  jobs: IngestResult[];
  rejected: { input: string; reason: string }[];
}

export type ImplStatus = "new" | "planned" | "in_progress" | "implemented" | "dismissed";
export type Platform = "instagram" | "tiktok" | "youtube" | "web" | "upload";

export interface VideoSummary {
  id: number;
  title: string;
  platform: Platform;
  source_url: string | null;
  thumbnail_url: string | null;
  duration_s: number | null;
  created_at: string;
  processed_at: string | null;
  creator: string | null;
  summary: string | null;
  categories: string[];
  tags: string[];
  favorite: boolean;
  implementation_status: ImplStatus;
  project_ids: number[];
  status: "processing" | "ready" | "failed" | "needs_upload";
  duplicate_of: number | null;
}

export interface Segment {
  start: number;
  end: number;
  text: string;
}

export interface Frame {
  index: number;
  t: number;
  image_url: string;
  ocr_text: string;
  vision: string | null;
}

export type ClaimAssessment =
  | "creator_claim"
  | "likely_accurate"
  | "questionable"
  | "likely_inaccurate"
  | "outdated"
  | "unverifiable";

export interface Analysis {
  summary: string;
  detailed_breakdown: { concept: string; explanation: string; timestamp: number | null }[];
  key_takeaways: string[];
  tools: {
    name: string;
    kind: "tool" | "website" | "technology" | "library" | "service" | "other";
    url: string | null;
    context: string;
    timestamp: number | null;
  }[];
  timestamps: { t: number; label: string }[];
  visual_information: { t: number | null; description: string; source: "ocr" | "vision" | "both" }[];
  implementation_steps: { title: string; details: string }[];
  claims: { claim: string; timestamp: number | null; assessment: ClaimAssessment; note: string }[];
  concerns: { issue: string; severity: "low" | "medium" | "high"; explanation: string }[];
  categories: string[];
  tags: string[];
  project_relevance: { project_id: number; project_name: string; score: number; reason: string }[];
  model: { name: string; generated_at: string };
  degraded: boolean;
  limitations: string[];
}

export interface InjectionFlag {
  pattern: string;
  excerpt: string;
  source: "transcript" | "ocr" | "metadata";
}

export interface VideoDetail extends VideoSummary {
  notes: string;
  transcript: { language: string | null; text: string; segments: Segment[] } | null;
  frames: Frame[];
  analysis: Analysis | null;
  processing: { job_id: number | null; stages: Stage[]; total_s: number | null; models: Record<string, string> };
  metadata: Record<string, string | number | null>;
  warnings: string[];
  injection_flags: InjectionFlag[];
}

export interface RelatedItem {
  video: VideoSummary;
  score: number;
  reason: string;
}

export interface Project {
  id: number;
  name: string;
  description: string;
  tech_stack: string[];
  repo_path: string | null;
  repo_url: string | null;
  authorized: boolean;
  notes: string;
  created_at: string;
  video_count: number;
}

export type ProjectInput = Omit<Project, "id" | "created_at" | "video_count">;

export interface PromptMode {
  key: string;
  label: string;
  description: string;
}

export interface Prompt {
  id: number;
  mode: string;
  mode_label: string;
  title: string;
  content: string;
  video_ids: number[];
  project_ids: number[];
  status: "draft" | "approved" | "used";
  starred: boolean;
  created_at: string;
  char_count: number;
}

export interface SearchResult {
  video: VideoSummary;
  score: number;
  match: "semantic" | "keyword" | "hybrid";
  snippets: { field: string; text: string }[];
}

export interface Category {
  key: string;
  label: string;
  count?: number;
}

export interface Settings {
  storage_dir: string;
  keep_videos: boolean;
  max_duration_s: number;
  max_upload_mb: number;
  whisper_model: string;
  whisper_device: string;
  whisper_compute_type: string;
  whisper_language: string | null;
  llm_base_url: string;
  text_model: string;
  vision_model: string;
  embed_model: string;
  enable_vision: boolean;
  max_keyframes: number;
  llm_context_tokens: number;
  low_vram_mode: boolean;
  max_attempts: number;
  allow_direct_urls: boolean;
  user_profile: string;
  categories: { key: string; label: string }[];
}

export interface Gpu {
  name: string;
  vram_total_mb: number | null;
  vram_free_mb: number | null;
  driver: string | null;
  compute_capability: string | null;
}

export interface SystemInfo {
  version: string;
  hardware: {
    os: string;
    cpu: { model: string; cores: number | null; threads: number | null };
    ram_gb: number | null;
    gpus: Gpu[];
  };
  models: {
    whisper: { model: string; device: string; compute_type: string; loaded: boolean };
    llm: {
      provider: string;
      base_url: string;
      reachable: boolean;
      text_model: string;
      vision_model: string;
      embed_model: string;
      available: string[];
    };
    ocr: { engine: string; available: boolean };
    ffmpeg: { version: string | null; available: boolean };
    ytdlp: { version: string | null };
  };
  storage: { dir: string; used_bytes: number; free_bytes: number };
  queue: { queued: number; running: number; failed: number; needs_upload: number };
  recommendations: string[];
}

export interface Stats {
  videos_total: number;
  videos_this_week: number;
  favorites: number;
  prompts_total: number;
  by_category: Record<string, number>;
  by_status: Partial<Record<ImplStatus, number>>;
  by_platform: Record<string, number>;
  avg_processing_seconds: number | null;
  avg_realtime_factor: number | null;
}

export interface SelfTestResult {
  name: string;
  ok: boolean;
  detail: string;
  seconds: number;
}
