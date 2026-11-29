import Link from "next/link";
import { BarChart3 } from "lucide-react";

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
        <form className="space-y-3">
          <label className="block">
            <span className="text-xs text-muted">Email</span>
            <input type="email" disabled className="mt-1 w-full rounded-lg border border-line bg-navy-950 px-3 py-2 text-sm" />
          </label>
          <label className="block">
            <span className="text-xs text-muted">Password</span>
            <input type="password" disabled className="mt-1 w-full rounded-lg border border-line bg-navy-950 px-3 py-2 text-sm" />
          </label>
          <button type="button" disabled className="w-full rounded-lg bg-navy-700 py-2 text-sm font-medium text-faint">Sign in</button>
        </form>
        <p className="mt-4 rounded-lg border border-dashed border-line-strong p-3 text-xs text-muted">
          Preview only. Sign-in is not active yet; secure accounts are added with the backend in Stage 3.{" "}
          <Link href="/dashboard" className="text-accent">Continue to the demo interface →</Link>
        </p>
      </div>
    </main>
  );
}
