// Bundles the API (and the workspace packages it uses, which are TypeScript
// source) into one file for production. Native and driver modules stay external.
import { build } from "esbuild";

await build({
  entryPoints: ["src/server.ts", "src/hash-password.ts"],
  outdir: "dist",
  outExtension: { ".js": ".mjs" },
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  sourcemap: true,
  external: ["@node-rs/argon2", "pg", "pg-native"],
  // Some bundled dependencies are CommonJS and call require().
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  logLevel: "warning",
});
// Migrations are read at startup from ../migrations relative to dist/, i.e. apps/api/migrations.
console.log("API bundled to dist/");
