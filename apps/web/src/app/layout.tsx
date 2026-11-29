import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import "./globals.css";

export const metadata: Metadata = {
  title: "ICT Trading Intelligence",
  description: "Analysis-only ICT trading intelligence for Forex and Deriv synthetic indices.",
};

export const viewport: Viewport = { themeColor: "#070c18", width: "device-width", initialScale: 1 };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className="dark">
      <body>{children}</body>
    </html>
  );
}
