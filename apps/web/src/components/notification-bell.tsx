"use client";

import clsx from "clsx";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { Bell } from "lucide-react";
import { useDataMode } from "@/lib/data-mode";
import { api, type NotificationRow } from "@/lib/api";

const DOT = { info: "bg-accent", warning: "bg-gold", important: "bg-bear" } as const;

function ago(t: number) {
  const s = Math.max(0, Math.floor(Date.now() / 1000) - t);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86400)} d ago`;
}

/** In-app alerts. Polls while signed in; nothing is shown in demo mode. */
export function NotificationBell() {
  const { mode } = useDataMode();
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<NotificationRow[]>([]);
  const [unread, setUnread] = useState(0);
  const ref = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    try {
      const r = await api.notifications(30);
      setItems(r.items);
      setUnread(r.unread);
    } catch {
      // Leave the last list; the feed status shows connectivity problems.
    }
  }, []);

  useEffect(() => {
    if (mode !== "live") return;
    void load();
    const t = setInterval(() => void load(), 30_000);
    return () => clearInterval(t);
  }, [mode, load]);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);

  if (mode !== "live") return null;

  async function markAll() {
    const r = await api.markRead("all");
    setUnread(r.unread);
    setItems((xs) => xs.map((x) => ({ ...x, readAt: x.readAt ?? Math.floor(Date.now() / 1000) })));
  }

  async function markOne(n: NotificationRow) {
    if (n.readAt) return;
    const r = await api.markRead([n.id]);
    setUnread(r.unread);
    setItems((xs) => xs.map((x) => (x.id === n.id ? { ...x, readAt: Math.floor(Date.now() / 1000) } : x)));
  }

  return (
    <div ref={ref} className="relative">
      <button onClick={() => { setOpen(!open); if (!open) void load(); }} className="relative grid h-8 w-8 place-items-center rounded-md text-muted hover:bg-navy-800 hover:text-ink" aria-label={`Notifications${unread ? `, ${unread} unread` : ""}`}>
        <Bell className="h-4 w-4" />
        {unread > 0 && <span className="num absolute -right-0.5 -top-0.5 min-w-4 rounded-full bg-bear px-1 text-center text-[10px] font-semibold leading-4 text-white">{unread > 99 ? "99+" : unread}</span>}
      </button>
      {open && (
        <div className="absolute right-0 top-10 z-40 w-[min(380px,calc(100vw-2rem))] rounded-lg border border-line bg-navy-900 shadow-xl">
          <div className="flex items-center justify-between border-b border-line px-3 py-2">
            <span className="text-[13px] font-medium">Alerts</span>
            <div className="flex gap-3 text-xs">
              {unread > 0 && <button onClick={markAll} className="text-accent hover:underline">Mark all read</button>}
              <Link href="/settings#alerts" onClick={() => setOpen(false)} className="text-muted hover:text-ink">Settings</Link>
            </div>
          </div>
          <ul className="max-h-[60vh] overflow-y-auto">
            {items.length === 0 && <li className="px-3 py-6 text-center text-[13px] text-muted">No alerts yet. Turn alerts on and choose a watchlist in Settings.</li>}
            {items.map((n) => (
              <li key={n.id} onClick={() => void markOne(n)} className={clsx("cursor-default border-b border-line/60 px-3 py-2.5 last:border-0", !n.readAt && "bg-navy-800/50")}>
                <div className="flex items-start gap-2">
                  <span className={clsx("mt-1.5 h-2 w-2 shrink-0 rounded-full", DOT[n.severity], n.readAt && "opacity-30")} />
                  <div className="min-w-0">
                    <div className="text-[13px] font-medium leading-snug">{n.title}</div>
                    <div className="mt-0.5 text-xs text-muted">{n.body}</div>
                    <div className="mt-1 text-[11px] text-faint">{ago(n.createdAt)}</div>
                  </div>
                </div>
              </li>
            ))}
          </ul>
          <div className="border-t border-line px-3 py-2 text-[11px] text-faint">Alerts describe what the engine detected. They are not trade instructions.</div>
        </div>
      )}
    </div>
  );
}
