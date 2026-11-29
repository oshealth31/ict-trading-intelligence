# Market data (Stage 3)

## Source

Deriv's public market-data WebSocket (`DERIV_PUBLIC_WS_URL`, default `wss://api.derivws.com/trading/v1/options/ws/public`). No API key is needed for market data. The client sends only `active_symbols`, `ticks`, `ticks_history`, `forget` and `ping`; it has no code path for trading calls, and a test checks that none are ever sent.

Deriv quotes, including Forex pairs such as `frxEURUSD`, are Deriv's own prices, not interbank data.

## Data kinds (never mixed or relabelled)

| Kind | Meaning | Shown as |
| --- | --- | --- |
| `historical` | Candles returned by Deriv for a native width | HISTORICAL |
| `aggregated` | Candles we built (Weekly/Monthly from daily; ticks to candles) | AGGREGATED |
| `ticks` | Raw tick history | RAW TICKS |
| live tick | Streamed tick under 60 s old | LIVE |
| stored fallback | Bars from our database while the feed is down | STALE |
| none | Feed down and nothing stored | UNAVAILABLE (HTTP 503) |

## Timeframes

Native Deriv candle widths: 1M, 2M, 3M, 5M, 10M, 15M, 30M, 1H, 2H, 4H, 8H, D. Weekly and Monthly are aggregated from daily candles: weeks start Monday 00:00 UTC, months are UTC calendar months.

**Limitation:** Forex weekly candles in ICT practice often open Sunday 17:00 New York time. The Monday-UTC convention is a documented simplification, to be revisited in Stage 4.

## Validation rules

Each series is checked before use:

- Removed and reported: non-finite values, high below max(open, close), low above min(open, close), duplicate timestamps, out-of-order timestamps.
- Reported as warnings, never filled: gaps (more than one bar width between bars). Forex weekends produce expected gaps.
- The bar still forming at fetch time is marked `complete: false`. Only complete bars are stored, and later analysis must use only complete bars (no look-ahead, no repainting).
- The database also rejects impossible bars with a CHECK constraint.

## Connection handling

- Reconnects with exponential backoff (1 s doubling to 30 s) and re-subscribes to every stream after reconnecting.
- Reports `connecting`, `connected`, `reconnecting`, `unavailable` (after 5 failed attempts; retries continue) or `closed`.
- Once `unavailable`, requests fail immediately instead of hanging.
- Ping every 30 s keeps the connection alive.

## Instrument discovery

`active_symbols` is fetched at most every 6 hours (or on demand) and stored. Forex: only the 13 supported pairs are kept. Synthetics: everything in a synthetic market is kept and assigned a family by display name (Volatility, Volatility 1s, Boom/Crash, Step, Multi Step, Skew Step, Jump, Range Break, DEX, Drift Switching, Trek, Hybrid, otherwise "other").

**Assumption to verify in Stage A:** the documentation does not list `market` / `submarket` codes, so synthetics are recognised by `market` containing "synthetic" (or "derived") and families by name. This will be checked against the live response and adjusted.

## Not yet verified live

The development sandbox cannot reach Deriv's servers. The client is built to the documented message formats and tested against a mock of them. The first live run (on Render or locally) must confirm the instrument list, candle responses and tick stream.
