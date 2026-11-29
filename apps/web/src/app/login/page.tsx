"use client";

import Link from "next/link";
import { Suspense, useState } from "react";
import { useSearchParams } from "next/navigation";
import { BarChart3 } from "lucide-react";
import { api } from "@/lib/api";

function LoginForm() {
  const params = useSearchParams();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const next = params.get("next");
  const target = next && next.startsWith("/") && !next.startsWith("//") ? next : "/dashboard";

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.login(email, password);
      // Full navigation: the client router may hold a cached pre-login redirect.
      window.location.assign(target);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Sign-in failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-3">
      <label className="block">
        <span className="text-xs text-muted">Email</span>
        <input type="email" required autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} className="mt-1 w-full rounded-lg border border-line bg-navy-950 px-3 py-2 text-sm outline-none focus:border-accent" />
      </label>
      <label className="block">
        <span className="text-xs text-muted">Password</span>
        <input type="password" required autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} className="mt-1 w-full rounded-lg border border-line bg-navy-950 px-3 py-2 text-sm outline-none focus:border-accent" />
      </label>
      {error && <p className="rounded-lg border border-bear/30 bg-bear-soft px-3 py-2 text-xs text-bear">{error}</p>}
      <button type="submit" disabled={busy} className="w-full rounded-lg bg-accent py-2 text-sm font-medium text-white disabled:opacity-60">
        {busy ? "Signing in…" : "Sign in"}
      </button>
    </form>
  );
}

export default function LoginPage() {
  return (
    <main className="grid min-h-screen place-items-center bg-navy-950 px-4">
      <div className="w-full max-w-sm rounded-2xl border border-line bg-navy-900 p-6">
        <div className="mb-6 flex items-center gap-2.5">
          <div className="grid h-9 w-9 place-items-center rounded-lg bg-accent-soft text-accent"><BarChart3 className="h-5 w-5" /></div>
          <div>
            <div className="font-semibold">ICT Intelligence</div>
            <div className="text-[11px] uppercase tracking-widest text-faint">Forex · Deriv synthetic</div>
          </div>
        </div>
        <Suspense>
          <LoginForm />
        </Suspense>
        <p className="mt-4 text-xs text-faint">
          Analysis only — this system never places trades.{" "}
          <Link href="/dashboard" prefetch={false} className="text-accent">Browse the demo interface</Link>
        </p>
      </div>
    </main>
  );
}
