"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { api } from "./api";
import type { Job } from "./types";

type VideoEvent = { id: number; action: "created" | "updated" | "deleted" };
type Mode = "connecting" | "live" | "polling" | "offline";

interface LiveCtx {
  jobs: Job[];
  mode: Mode;
  upsertJob: (job: Job) => void;
  removeJob: (id: number) => void;
  refresh: () => Promise<void>;
  onVideoEvent: (fn: (e: VideoEvent) => void) => () => void;
  /** Increments on every video event; handy as a dependency to refetch lists. */
  videoVersion: number;
}

const Ctx = createContext<LiveCtx | null>(null);

export function useLive(): LiveCtx {
  const v = useContext(Ctx);
  if (!v) throw new Error("useLive outside LiveProvider");
  return v;
}

export function LiveProvider({ children, enabled }: { children: React.ReactNode; enabled: boolean }) {
  const [jobsById, setJobsById] = useState<Record<number, Job>>({});
  const [mode, setMode] = useState<Mode>("connecting");
  const [videoVersion, setVideoVersion] = useState(0);
  const listeners = useRef(new Set<(e: VideoEvent) => void>());

  const upsertJob = useCallback((job: Job) => {
    setJobsById((prev) => {
      const old = prev[job.id];
      if (old && old.updated_at > job.updated_at) return prev;
      return { ...prev, [job.id]: job };
    });
  }, []);

  const removeJob = useCallback((id: number) => {
    setJobsById((prev) => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
  }, []);

  const refresh = useCallback(async () => {
    try {
      const { jobs } = await api.jobs({ limit: 100 });
      setJobsById(Object.fromEntries(jobs.map((j) => [j.id, j])));
    } catch {
      /* surfaced by mode */
    }
  }, []);

  useEffect(() => {
    if (!enabled) return;
    let es: EventSource | null = null;
    let pollTimer: ReturnType<typeof setInterval> | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let failures = 0;
    let disposed = false;

    const startPolling = () => {
      if (pollTimer) return;
      setMode("polling");
      pollTimer = setInterval(refresh, 3000);
    };
    const stopPolling = () => {
      if (pollTimer) clearInterval(pollTimer);
      pollTimer = null;
    };

    const connect = () => {
      if (disposed) return;
      if (typeof EventSource === "undefined") {
        startPolling();
        return;
      }
      es = new EventSource("/api/events", { withCredentials: true });
      es.addEventListener("open", () => {
        failures = 0;
        stopPolling();
        setMode("live");
        refresh();
      });
      es.addEventListener("job", (ev) => {
        try {
          upsertJob(JSON.parse((ev as MessageEvent).data) as Job);
        } catch {
          /* ignore malformed */
        }
      });
      es.addEventListener("video", (ev) => {
        try {
          const data = JSON.parse((ev as MessageEvent).data) as VideoEvent;
          setVideoVersion((v) => v + 1);
          listeners.current.forEach((fn) => fn(data));
        } catch {
          /* ignore */
        }
      });
      es.addEventListener("error", () => {
        es?.close();
        es = null;
        failures++;
        startPolling();
        const delay = Math.min(30000, 1000 * 2 ** Math.min(failures, 5));
        retryTimer = setTimeout(connect, delay);
      });
    };

    refresh();
    connect();
    return () => {
      disposed = true;
      es?.close();
      stopPolling();
      if (retryTimer) clearTimeout(retryTimer);
    };
  }, [enabled, refresh, upsertJob]);

  const onVideoEvent = useCallback((fn: (e: VideoEvent) => void) => {
    listeners.current.add(fn);
    return () => {
      listeners.current.delete(fn);
    };
  }, []);

  const jobs = useMemo(
    () => Object.values(jobsById).sort((a, b) => (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : b.id - a.id)),
    [jobsById],
  );

  const value = useMemo(
    () => ({ jobs, mode, upsertJob, removeJob, refresh, onVideoEvent, videoVersion }),
    [jobs, mode, upsertJob, removeJob, refresh, onVideoEvent, videoVersion],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export const ACTIVE_STATUSES = new Set(["queued", "running"]);
