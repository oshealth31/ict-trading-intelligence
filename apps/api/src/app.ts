import Fastify from "fastify";
import { MARKET_FEATURES, isMarketKind } from "@ict/core";

/**
 * Stage 2 API skeleton. It reports honestly that no market-data provider
 * is connected yet; Stage 3 adds the Deriv adapter. It never returns
 * prices it does not have.
 */
export function buildApp() {
  const app = Fastify({ logger: false });

  app.get("/health", async () => ({
    status: "ok",
    stage: 2,
    mode: "analysis-only",
    providers: {
      deriv: { state: "not_configured", detail: "Deriv market data is integrated in Stage 3." },
    },
  }));

  app.get<{ Params: { market: string } }>("/markets/:market/features", async (req, reply) => {
    const { market } = req.params;
    if (!isMarketKind(market)) {
      return reply.code(400).send({ error: "market must be 'forex' or 'deriv'" });
    }
    return MARKET_FEATURES[market];
  });

  app.get("/prices/:instrument", async (_req, reply) =>
    reply.code(503).send({ provenance: "unavailable", error: "No market-data provider is connected yet (Stage 3)." }),
  );

  return app;
}
