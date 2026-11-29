import type { ReactNode } from "react";
import { AppShell } from "@/components/shell";
import { MarketProvider } from "@/lib/market-context";
import { DataModeProvider } from "@/lib/data-mode";

export default function AppLayout({ children }: { children: ReactNode }) {
  return (
    <DataModeProvider>
      <MarketProvider>
        <AppShell>{children}</AppShell>
      </MarketProvider>
    </DataModeProvider>
  );
}
