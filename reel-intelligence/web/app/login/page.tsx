"use client";

import { KeyRound, LoaderCircle } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { BrandGlyph } from "@/components/AppShell";
import { ErrorNote } from "@/components/ui";
import { api, errorMessage } from "@/lib/api";

export default function LoginPage() {
  return (
    <Suspense fallback={null}>
      <Login />
    </Suspense>
  );
}

function safeNext(raw: string | null): string {
  if (!raw || !raw.startsWith("/") || raw.startsWith("//") || raw.startsWith("/login")) return "/";
  return raw;
}

function Login() {
  const params = useSearchParams();
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await api.login(token.trim());
      window.location.href = safeNext(params.get("next"));
    } catch (err) {
      setError(errorMessage(err) === "Authentication required" ? "That access token isn't valid." : errorMessage(err));
      setBusy(false);
    }
  };

  return (
    <div className="login-wrap">
      <form className="login-card stack-lg" onSubmit={submit}>
        <div className="row" style={{ gap: 10 }}>
          <span className="brand-mark" style={{ width: 26, height: 26, borderRadius: 6 }}>
            <BrandGlyph />
          </span>
          <div>
            <h1 style={{ fontSize: 15 }}>Reel Intelligence</h1>
            <div className="small faint">Sign in to your local instance</div>
          </div>
        </div>
        <div className="field">
          <label htmlFor="token">Access token</label>
          <div className="input-wrap">
            <KeyRound size={14} />
            <input
              id="token"
              className="input mono"
              type="password"
              autoComplete="current-password"
              autoFocus
              value={token}
              onChange={(e) => setToken(e.target.value)}
              placeholder="Paste your access token"
            />
          </div>
          <div className="field-help">
            The token is printed by the start script and saved in <span className="mono">access-token.txt</span> in your data folder. You stay signed in on this
            device for 90 days.
          </div>
        </div>
        <ErrorNote error={error} />
        <button className="btn btn-primary btn-lg" disabled={busy || !token.trim()}>
          {busy && <LoaderCircle size={14} className="spin" />} Sign in
        </button>
      </form>
    </div>
  );
}
