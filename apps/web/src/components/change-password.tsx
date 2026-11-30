"use client";

import { useState } from "react";
import { api } from "@/lib/api";
import { Card } from "./ui";

const input = "w-full rounded-md border border-line bg-navy-950 px-2 py-1.5 text-[13px] outline-none focus:border-accent";

export function ChangePasswordCard() {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [repeat, setRepeat] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setMsg(null);
    if (next !== repeat) return setMsg({ ok: false, text: "The new passwords don't match." });
    if (next.length < 12) return setMsg({ ok: false, text: "Use at least 12 characters." });
    setBusy(true);
    try {
      await api.changePassword(current, next);
      setCurrent("");
      setNext("");
      setRepeat("");
      setMsg({ ok: true, text: "Password changed. Any other signed-in browsers have been signed out." });
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card title="Change password">
      <form onSubmit={submit} className="space-y-2.5">
        <input type="password" autoComplete="current-password" placeholder="Current password" value={current} onChange={(e) => setCurrent(e.target.value)} className={input} />
        <input type="password" autoComplete="new-password" placeholder="New password (12+ characters)" value={next} onChange={(e) => setNext(e.target.value)} className={input} />
        <input type="password" autoComplete="new-password" placeholder="Repeat new password" value={repeat} onChange={(e) => setRepeat(e.target.value)} className={input} />
        <div className="flex items-center gap-3">
          <button type="submit" disabled={busy || !current || !next} className="rounded-md bg-accent px-3 py-1.5 text-[13px] font-medium text-navy-950 disabled:opacity-50">Change password</button>
          {msg && <span className={`text-xs ${msg.ok ? "text-bull" : "text-bear"}`}>{msg.text}</span>}
        </div>
        <p className="text-[11px] text-faint">A long passphrase of several words is easiest to remember and hardest to guess.</p>
      </form>
    </Card>
  );
}
