# ICT Trading Intelligence

Analysis-only trading intelligence for **Forex** and **Deriv synthetic indices**, built on Inner Circle Trader (ICT) concepts.

> **This system never places, modifies or closes trades.** It analyses, recommends, calculates and notifies. Nothing here is financial advice or a promise of profit.

## Live

**https://ict-trading-intelligence.onrender.com** — free Render web service (API and web app together) with a free Neon Postgres database. See [docs/deployment.md](docs/deployment.md) for the architecture, free-plan limits, keep-awake schedule and settings.

## Status

| Stage | Scope | Status |
| --- | --- | --- |
| 1 | Audit and architecture | Done |
| 2 | UI/UX foundation with labelled demo data | Done |
| 3 | Market data (Deriv), storage, sign-in | Done |
| 4 | ICT analysis engine, overlays, multi-timeframe | Done |
| 5 | Seven ICT trading models with status tracking | Done |
| 6 | AI trading analyst with guardrails, screenshot reading | Done |
| 7 | Risk management: sizing, limits, protections, trade log | Done |
| 8 | Economic calendar (free official sources), news blackout, alerts | Done |
| 9 | Backtesting without look-ahead, per-instrument validation, trading journal, replay and drawing tools | Done |
| 10 | Hardening, optimisation and free deployment on Render | Done |
| A | Deriv API research and dynamic instrument discovery ([notes](docs/deriv-api-research.md)) | Done |
| B | Tick history, tick-built bars, refill after reconnect, trading hours | Done |
| C | Synthetic chart workspace: family picker, tick/seconds bars live, 30M, sudden-move markers | Done |
| D | Synthetic engine settings (spike-driven tagging, median volatility, step size) and concept validation against history | Done |
| E | Per-family strategy engine: 9 synthetic strategies, recommendation gate (validated per index), 2022 and Silver Bullet evaluated only | Done |
| F | Contract-based risk for synthetics: multiplier sizing from live Deriv terms, sudden-move buffers, quote check, synthetic trade log | Done |
| G | Synthetic backtests on real ticks as Deriv contracts, results by volatility regime | Done |
| H | Unified live dashboard: Forex and synthetics side by side, each by its own rules | **Done (awaiting approval)** |

## Demo data policy

Screens not yet built for real data use generated demo data from `packages/demo-data`. Every record is tagged `provenance: "demo"` (enforced by tests), every page shows a **DEMO DATA — not real prices** banner, and charts carry a watermark. Features that would need real data or verified instrument specs (position sizing, AI answers, backtests) are visibly switched off until their stage.

Session and kill-zone times are **not** demo: they are computed from configured windows in their home time zones, with daylight saving handled per date.

## Structure

```
apps/
  web/          Next.js interface (FOREX | DERIV SYNTHETIC switcher, 11 sections)
  api/          Fastify API: sign-in, instruments, candles, ticks, live stream (SSE)
packages/
  core/         Shared types: markets, instruments, pip maths, provenance, sessions
  market-data/  Deriv client, validation, aggregation, instrument discovery
  ict-engine/   ICT detection rules, dealing range, multi-timeframe bias (no UI)
  ict-models/   Seven ICT trading models as checklists with trade plans (no UI)
  ai-analyst/   Fact sheet, prompts, guardrails and Claude client for the AI analyst
  risk/         Position sizing, pip values, loss limits and trading protections
  calendar/     Official release schedules, iCalendar reader, news blackout windows
  backtest/     Walk-forward replay, trade simulation, statistics and validation
  demo-data/    Seeded demo datasets for interface design only
docs/           Data rules, assumptions and limitations
```

Trading logic lives in packages and never depends on the UI.

## Run locally

Requires Node 22+ and pnpm 10.

```bash
pnpm install
pnpm test        # unit tests (set TEST_DATABASE_URL to include Postgres tests)
pnpm typecheck

# API (port 4000): set ADMIN_EMAIL, ADMIN_PASSWORD_HASH, SESSION_SECRET, optionally DATABASE_URL
pnpm --filter @ict/api hash-password -- "a long password"
pnpm --filter @ict/api dev
# Web (port 3000): set SESSION_SECRET (same value) and API_URL
pnpm --filter @ict/web dev
```

Screens that already use real data (Live Market, Chart Analysis, ICT Trading Signals, AI Analyst, Risk Management) switch to Deriv data once you are signed in and the API is running; otherwise they show labelled demo data. See [docs/market-data.md](docs/market-data.md) [docs/ict-detection-rules.md](docs/ict-detection-rules.md) and [docs/ict-models.md](docs/ict-models.md) and [docs/ai-analyst.md](docs/ai-analyst.md) and [docs/risk-management.md](docs/risk-management.md).

Copy `.env.example` to `.env` for later stages. **Never commit `.env`** — this repository is public.

## Data sources

- **Deriv API**: public market-data WebSocket for ticks, tick/candle history and the instrument list. No key is needed, and no trading calls exist in the code.
- **Claude API** (optional, `ANTHROPIC_API_KEY`): AI analyst explanations over engine-computed facts, and chart screenshot reading. Without it, the analyst gives an automatic engine summary.

## Licence

MIT. See [LICENSE](LICENSE). The licence covers this code only; it is not trading advice.
