import type { NextConfig } from "next";

const rawApi = process.env.API_URL ?? "http://localhost:4000";
const API_URL = (/^https?:\/\//.test(rawApi) ? rawApi : `http://${rawApi}`).replace(/\/$/, "");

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
        ],
      },
    ];
  },
};

export default config;
