// Runs the API and the web app in one Render service (one free instance
// instead of two). The API listens only on localhost; the web app serves the
// public port and forwards /api/* to it. If either process stops, both stop,
// and Render restarts the service.
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const port = process.env.PORT ?? "10000";
const apiPort = process.env.API_PORT ?? "4001";
const heap = (mb) => `--max-old-space-size=${mb}`;
const apiEnv = { ...process.env, API_PORT: apiPort, API_HOST: "127.0.0.1" };
delete apiEnv.PORT; // PORT belongs to the web app

const children = [
  spawn(process.execPath, [heap(process.env.API_HEAP_MB ?? 256), "--enable-source-maps", join(root, "apps/api/dist/server.mjs")], {
    stdio: "inherit",
    env: apiEnv,
  }),
  spawn(process.execPath, [heap(process.env.WEB_HEAP_MB ?? 160), join(root, "apps/web/node_modules/next/dist/bin/next"), "start", "-p", port, "-H", "0.0.0.0"], {
    stdio: "inherit",
    cwd: join(root, "apps/web"),
    env: process.env,
  }),
];

let stopping = false;
const stopAll = (code) => {
  if (stopping) return;
  stopping = true;
  for (const c of children) if (c.exitCode === null) c.kill("SIGTERM");
  setTimeout(() => process.exit(code), 8000).unref();
};
for (const c of children) c.on("exit", (code) => stopAll(code ?? 1));
for (const sig of ["SIGTERM", "SIGINT"]) process.on(sig, () => stopAll(0));
