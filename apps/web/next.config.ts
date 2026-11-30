import type { NextConfig } from "next";

const rawApi = process.env.API_URL ?? "http://localhost:4000";
const API_URL = (/^https?:\/\//.test(rawApi) ? rawApi : `http://${rawApi}`).replace(/\/$/, "");

const dev = process.env.NODE_ENV !== "production";

// Next.js needs inline scripts for hydration; everything else is same-origin only.
const CSP = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${dev ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  `connect-src 'self'${dev ? " ws: wss:" : ""}`,
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

const config: NextConfig = {
  transpilePackages: ["@ict/core", "@ict/demo-data", "@ict/market-data", "@ict/ict-engine", "@ict/ict-models", "@ict/ai-analyst", "@ict/risk", "@ict/calendar", "@ict/backtest"],
  poweredByHeader: false,
  // The browser talks to the API through the web origin, so the session
  // cookie stays first-party and httpOnly.
  async rewrites() {
    return [{ source: "/api/:path*", destination: `${API_URL}/:path*` }];
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Content-Security-Policy", value: CSP },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(), usb=()" },
          ...(dev ? [] : [{ key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains" }]),
        ],
      },
    ];
  },
};

export default config;
