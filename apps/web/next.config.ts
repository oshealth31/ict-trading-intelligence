import type { NextConfig } from "next";

const config: NextConfig = {
  transpilePackages: ["@ict/core", "@ict/demo-data"],
  poweredByHeader: false,
};

export default config;
