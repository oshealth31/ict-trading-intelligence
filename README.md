# ICT Trading Intelligence

Analysis-only trading intelligence for **Forex** and **Deriv synthetic indices**, built on Inner Circle Trader (ICT) concepts.

> **This system never places, modifies or closes trades.** It analyses, recommends, calculates and notifies. Nothing here is financial advice or a promise of profit.

## Status

| Stage | Scope | Status |
| --- | --- | --- |
| 1 | Audit and architecture | Done |
| 2 | UI/UX foundation with labelled demo data | Done |
| 3 | Market data (Deriv) | Next |
| 4–10 | ICT engine, models, AI analyst, risk, calendar/alerts, backtesting/journal, hardening | Planned |
| A–H | Deriv synthetic extension | Planned, after Stage 5 |

## Demo data policy

Stage 2 screens use generated demo data from `packages/demo-data`. Every record is tagged `provenance: "demo"` (enforced by tests), every page shows a **DEMO DATA — not real prices** banner, and charts carry a watermark. Features that would need real data or verified instrument specs (position sizing, AI answers, backtests) are visibly switched off until their stage.

Session and kill-zone times are **not** demo: they are computed from configured windows in their home time zones, with daylight saving handled per date.

## Structure

```
apps/
  web/        Next.js interface (FOREX | DERIV SYNTHETIC switcher, 11 sections)
  api/        Fastify API skeleton (health, market features; no prices until Stage 3)
packages/
  core/       Shared types: markets, instruments, pip maths, provenance, sessions
  demo-data/  Seeded demo datasets for interface design only
```

Trading logic lives in packages and never depends on the UI.

## Run locally

Requires Node 22+ and pnpm 10.

```bash
pnpm install
pnpm test        # all unit tests
pnpm typecheck
pnpm dev         # web on http://localhost:3000, API via apps/api
```

Copy `.env.example` to `.env` for later stages. **Never commit `.env`** — this repository is public.

## Data sources

- **Deriv API** (Stage 3): public market-data WebSocket for ticks, tick/candle history and the instrument list. No key is needed for public market data, and no trading scopes are ever requested.
- **Claude API** (Stage 6): AI analyst explanations over engine-computed facts.

## Licence

MIT. See [LICENSE](LICENSE). The licence covers this code only; it is not trading advice.
