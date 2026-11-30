import { DerivClient } from "@ict/market-data";
import { AnthropicLlm } from "@ict/ai-analyst";
import { buildApp } from "./app";
import { authConfigFromEnv } from "./auth";
import { createPgStore } from "./db";
import { createMemoryStore } from "./memory-store";
import { emailChannel, telegramChannel } from "./alerts/channels";

const env = process.env;
const port = Number(env.PORT ?? env.API_PORT ?? 4000);
const url = env.DERIV_PUBLIC_WS_URL ?? "wss://api.derivws.com/trading/v1/options/ws/public";

const provider = new DerivClient({ url });
const store = env.DATABASE_URL ? createPgStore(env.DATABASE_URL) : createMemoryStore();
const auth = authConfigFromEnv(env);
const llm = env.ANTHROPIC_API_KEY ? new AnthropicLlm({ apiKey: env.ANTHROPIC_API_KEY, model: env.ANTHROPIC_MODEL ?? "claude-sonnet-5-5" }) : null;
if (!llm) console.warn("ANTHROPIC_API_KEY not set: the AI analyst returns the automatic engine summary only.");

if (env.DATABASE_URL) {
  const applied = await store.migrate();
  if (applied.length) console.log(`Applied migrations: ${applied.join(", ")}`);
} else {
  console.warn("DATABASE_URL not set: using in-memory storage (nothing survives a restart).");
}
if (!auth) console.warn("Sign-in not configured: protected endpoints will return 503.");

// Connect in the background; status is reported honestly while it retries.
provider.connect().catch((e: Error) => console.warn(`Deriv feed not connected yet: ${e.message}`));
let lastState = "";
provider.onStatus((s) => {
  if (s.state === lastState) return;
  lastState = s.state;
  console.log(`[feed] ${s.state}${s.lastError ? ` (${s.lastError})` : ""}`);
});

const app = buildApp({
  provider,
  store,
  auth,
  storeKind: env.DATABASE_URL ? "postgres" : "memory",
  secureCookies: env.NODE_ENV === "production",
  llm,
  channels: [telegramChannel(env.TELEGRAM_BOT_TOKEN, env.TELEGRAM_CHAT_ID), emailChannel],
  startWatcher: env.ALERTS_WATCHER !== "off",
  alertsIntervalMs: Number(env.ALERTS_INTERVAL_SECONDS ?? 120) * 1000,
});

app
  .listen({ port, host: "0.0.0.0" })
  .then((addr) => console.log(`API listening on ${addr}`))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });

const shutdown = async () => {
  provider.close();
  await app.close();
  await store.close();
  process.exit(0);
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
