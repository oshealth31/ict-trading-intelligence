"use client";

import clsx from "clsx";
import { NotificationBell } from "./notification-bell";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { ChevronsLeft, ChevronsRight, LogOut, Menu, TriangleAlert, X } from "lucide-react";
import { MARKET_LABEL, type MarketKind } from "@ict/core";
import { BRAND_ICON, NAV } from "@/lib/nav";
import { useMarket } from "@/lib/market-context";
import { useDataMode, showsDemo } from "@/lib/data-mode";
import { api } from "@/lib/api";

function MarketSwitcher() {
  const { market, setMarket } = useMarket();
  const options: MarketKind[] = ["forex", "deriv"];
  return (
    <div role="radiogroup" aria-label="Market" className="flex rounded-lg border border-line-strong bg-navy-950 p-0.5">
      {options.map((m) => (
        <button
          key={m}
          role="radio"
          aria-checked={market === m}
          onClick={() => setMarket(m)}
          className={clsx(
            "rounded-md px-3 py-1.5 text-xs font-semibold tracking-wider transition-colors sm:px-4",
            market === m ? (m === "forex" ? "bg-accent text-white" : "bg-gold text-navy-950") : "text-muted hover:text-ink",
          )}
        >
          {MARKET_LABEL[m]}
        </button>
      ))}
    </div>
  );
}

const FEED_LABEL: Record<string, { text: string; dot: string }> = {
  connected: { text: "Feed: live", dot: "bg-bull" },
  connecting: { text: "Feed: connecting", dot: "bg-gold" },
  reconnecting: { text: "Feed: reconnecting", dot: "bg-gold" },
  unavailable: { text: "Feed: unavailable", dot: "bg-bear" },
  idle: { text: "Feed: idle", dot: "bg-line-strong" },
  closed: { text: "Feed: closed", dot: "bg-bear" },
};

function FeedStatus() {
  const { health, feed, mode } = useDataMode();
  const info = !health ? { text: "API offline", dot: "bg-bear" } : (FEED_LABEL[feed?.state ?? "idle"] ?? FEED_LABEL.idle!);
  const title = !health
    ? "The API server cannot be reached. Screens show demo data."
    : `Deriv feed: ${feed?.state}${feed?.lastError ? ` (${feed.lastError})` : ""}. ${mode === "live" ? "Signed in." : "Not signed in: screens show demo data."}`;
  return (
    <div className="hidden items-center gap-2 rounded-lg border border-line px-2.5 py-1.5 text-xs text-muted md:flex" title={title}>
      <span className={clsx("h-2 w-2 rounded-full", info.dot)} />
      {info.text}
    </div>
  );
}

function UserMenu() {
  const { user, refresh } = useDataMode();
  const router = useRouter();
  if (!user) {
    return (
      <Link href="/login" className="hidden rounded-lg border border-line px-2.5 py-1.5 text-xs text-muted hover:text-ink sm:block">
        Sign in
      </Link>
    );
  }
  return (
    <button
      onClick={async () => {
        await api.logout();
        refresh();
        router.push("/login");
      }}
      title={`${user.email} · sign out`}
      className="hidden h-8 items-center gap-1.5 rounded-full bg-navy-700 pl-1 pr-2.5 text-xs sm:flex"
    >
      <span className="grid h-6 w-6 place-items-center rounded-full bg-accent-soft text-[10px] font-semibold text-accent">{user.email.slice(0, 2).toUpperCase()}</span>
      <LogOut className="h-3.5 w-3.5 text-muted" />
    </button>
  );
}

const LIVE_HINT: Record<string, string> = {
  "/dashboard": "Sign in with the API running to see your watchlist analysed live.",
  "/live-market": "Sign in with the API running to see real Deriv prices.",
  "/chart-analysis": "Sign in with the API running to see real Deriv candles.",
  "/ai-analyst": "Answers here are the engine summary on demo candles. Sign in with the API running for real analysis.",
  "/risk": "The calculator is real; balance, rates and trades here are demo. Sign in with the API running for your own profile and live rates.",
  "/signals": "The models are real; the candles are demo. Sign in with the API running to evaluate Deriv data.",
};

export function DemoBanner() {
  const pathname = usePathname();
  const { mode } = useDataMode();
  if (!showsDemo(pathname, mode)) return null;
  return (
    <div className="flex items-center justify-center gap-2 border-b border-gold/30 bg-gold-soft px-4 py-1.5 text-center text-[12px] font-medium text-gold">
      <TriangleAlert className="h-3.5 w-3.5 shrink-0" />
      <span>DEMO DATA — not real prices.<span className="hidden sm:inline"> {LIVE_HINT[pathname] ?? "This screen uses generated data until its build stage."}</span></span>
    </div>
  );
}

function Sidebar({ collapsed, onToggle, mobileOpen, onClose }: { collapsed: boolean; onToggle: () => void; mobileOpen: boolean; onClose: () => void }) {
  const pathname = usePathname();
  const Brand = BRAND_ICON;
  const { features } = useMarket();
  return (
    <>
      {mobileOpen && <div className="fixed inset-0 z-30 bg-black/60 lg:hidden" onClick={onClose} />}
      <aside
        className={clsx(
          "fixed inset-y-0 left-0 z-40 flex flex-col border-r border-line bg-navy-900 transition-all duration-200 lg:sticky lg:top-0 lg:h-screen lg:translate-x-0",
          collapsed ? "lg:w-16" : "lg:w-60",
          mobileOpen ? "w-64 translate-x-0" : "w-64 -translate-x-full",
        )}
      >
        <div className="flex h-14 items-center gap-2.5 border-b border-line px-4">
          <div className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-accent-soft text-accent">
            <Brand className="h-4 w-4" />
          </div>
          {(!collapsed || mobileOpen) && (
            <div className="min-w-0 leading-tight">
              <div className="truncate text-sm font-semibold">ICT Intelligence</div>
              <div className="text-[10px] uppercase tracking-widest text-faint">Analysis only</div>
            </div>
          )}
          <button className="ml-auto text-muted lg:hidden" onClick={onClose} aria-label="Close menu">
            <X className="h-5 w-5" />
          </button>
        </div>
        <nav className="flex-1 space-y-0.5 overflow-y-auto p-2">
          {NAV.map((item) => {
            const active = pathname === item.href;
            const Icon = item.icon;
            const disabled = item.href === "/calendar" && !features.economicCalendar;
            return (
              <Link
                key={item.href}
                href={item.href}
                onClick={onClose}
                title={collapsed ? item.label : undefined}
                className={clsx(
                  "flex items-center gap-3 rounded-lg px-3 py-2 text-[13px] transition-colors",
                  active ? "bg-accent-soft text-ink" : "text-muted hover:bg-navy-800 hover:text-ink",
                  disabled && "opacity-50",
                )}
              >
                <Icon className={clsx("h-4 w-4 shrink-0", active && "text-accent")} />
                {(!collapsed || mobileOpen) && <span className="truncate">{item.label}</span>}
              </Link>
            );
          })}
        </nav>
        <button
          onClick={onToggle}
          className="hidden items-center gap-2 border-t border-line px-5 py-3 text-xs text-faint hover:text-ink lg:flex"
          aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
        >
          {collapsed ? <ChevronsRight className="h-4 w-4" /> : <><ChevronsLeft className="h-4 w-4" />Collapse</>}
        </button>
      </aside>
    </>
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const pathname = usePathname();
  const current = NAV.find((n) => n.href === pathname);

  useEffect(() => {
    try {
      setCollapsed(window.localStorage.getItem("ict.sidebar") === "collapsed");
    } catch {
      /* ignore */
    }
  }, []);

  const toggle = () => {
    setCollapsed((c) => {
      try {
        window.localStorage.setItem("ict.sidebar", c ? "open" : "collapsed");
      } catch {
        /* ignore */
      }
      return !c;
    });
  };

  return (
    <div className="flex min-h-screen">
      <Sidebar collapsed={collapsed} onToggle={toggle} mobileOpen={mobileOpen} onClose={() => setMobileOpen(false)} />
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="sticky top-0 z-20">
          <header className="flex h-14 items-center gap-3 border-b border-line bg-navy-950/95 px-4 backdrop-blur">
            <button className="text-muted lg:hidden" onClick={() => setMobileOpen(true)} aria-label="Open menu">
              <Menu className="h-5 w-5" />
            </button>
            <div className="hidden truncate text-sm text-muted sm:block">{current?.label}</div>
            <div className="mx-auto sm:mx-0 sm:ml-auto">
              <MarketSwitcher />
            </div>
            <FeedStatus />
            <NotificationBell />
            <UserMenu />
          </header>
          <DemoBanner />
        </div>
        <main className="mx-auto w-full max-w-[1400px] flex-1 p-4 sm:p-6">{children}</main>
        <footer className="border-t border-line px-6 py-3 text-[11px] text-faint">
          Analysis-only. This system never places, modifies or closes trades. Nothing here is financial advice or a promise of profit.
        </footer>
      </div>
    </div>
  );
}
