import type { ReactNode } from "react";
import { AppShell } from "@/components/shell";
import { MarketProvider } from "@/lib/market-context";

export default function AppLayout({ children }: { children: ReactNode }) {
  return (
    <MarketProvider>
      <AppShell>{children}</AppShell>
    </MarketProvider>
  );
}
