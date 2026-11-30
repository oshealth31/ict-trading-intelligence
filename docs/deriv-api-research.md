# Deriv Stage A — API research and instrument discovery

Analysis only. The system reads public market data; it never places, modifies or closes Deriv trades, and it holds no Deriv account token.

## What the documentation says (checked 2026-11-30)

Source: https://developers.deriv.com/llms/api-overview.md

- Public market-data WebSocket: `wss://api.derivws.com/trading/v1/options/ws/public`, no authentication.
- Calls documented as working without authentication: `ticks`, `active_symbols`, `proposal`, `time`, `trading_times`.
- `contracts_for` is listed only in the rate-limit table; the page does not say whether it works without an account (probed at start-up, see below).
- Rate limits (unauthenticated connections are limited per IP): most calls, including `contracts_for`, share a 220-per-minute bucket; `ticks_history` requests reaching back more than 60 days also count against a stricter bucket; `ping`/`forget` are exempt.
- The page does not document the `active_symbols` fields, so the fields below come from the live response.

## What the live feed returned (2026-11-30, from the Render server)

`active_symbols` returned 95 items. Both `brief` and `full` returned the same nine fields:

`underlying_symbol`, `underlying_symbol_name`, `market`, `submarket`, `subgroup`, `pip_size`, `exchange_is_open`, `is_trading_suspended`, `trade_count`

Markets present: forex (major, minor), commodities, cryptocurrency, stock indices (OTC), and `synthetic_index` with eight submarkets. 52 synthetics:

| Submarket code | Family in this system | Count | Examples |
|---|---|---|---|
| `random_index` | Volatility / Volatility (1s) | 5 + 8 | R_75, 1HZ75V |
| `crash_index` | Boom and Crash | 20 | BOOM1000, CRASH500 |
| `jump_index` | Jump | 5 | JD25 |
| `step_index` | Step | 5 | stpRNG |
| `range_index` | Range Break | 2 | RB100 |
| `random_daily` | Bull and Bear Market | 2 | RDBULL, RDBEAR |
| `forex_basket` | Forex Basket | 4 | WLDEUR |
| `commodity_basket` | Commodity Basket | 1 | WLDXAU |

Not offered on this feed today: DEX, Drift Switching, Multi Step, Skew Step, Trek, Hybrid. Their profiles stay in the code; they appear automatically if Deriv lists them.

`pip_size` varies inside a family (Boom 150 is 0.00001, other Booms 0.001), so display decimals always come from the feed, never from a Forex rule.

## How discovery works now

- **Classification**: the submarket code decides the family. The display name only splits a submarket (1s vs standard volatility, multi/skew step) and is the fallback for codes Deriv adds later. Anything unrecognised is listed as "New, not yet profiled" and is analysed without family rules.
- **Dynamic list**: `active_symbols` runs at start-up and when the stored list is older than 6 hours (or on `?refresh=1`).
- **Changes**: each run is compared with the stored list. Added, no-longer-listed, suspended and resumed symbols are recorded. The first run is a baseline and reports nothing.
- **Never deleted**: a symbol that disappears is kept and marked unlisted, so stored candles and journal entries stay explainable. It is hidden from the picker.
- **Fail-safe**: if the feed is down or returns an empty list, the stored list is kept and the response says so.
- **Read-only research calls**: the client exposes only `contracts_for` and `trading_times` for research. Any other call name is rejected in code.

## Endpoints

- `GET /instruments?market=deriv[&refresh=1][&all=1]` — picker list (listed only unless `all=1`).
- `GET /instruments/catalogue` — families with counts, open/suspended, cautions, unclassified, unlisted, last change, not-offered families.

## Start-up probes (live, 2026-11-30)

- **`contracts_for` works without an account.** For R_75 it returned 65 contract entries (35 types, including MULTUP/MULTDOWN multipliers, CALL/PUT, ACCU, TURBOS, vanillas). Fields include `min_stake`, `max_stake`, `default_stake`, `min_contract_duration`, `max_contract_duration`, `multiplier_range` and `cancellation_range` (multiplier example: multipliers 50/100/200/300/500, default stake 2). Stage F can read contract specifications from the feed instead of asking you to type them in.
- **`trading_times` works without an account.** It lists the Derived market's submarkets with open/close times and trading days (e.g. Volatility 10 (1s): 00:00:00–23:59:59, every day). Stage B/C can use it to tell "closed" from "missing data" for the basket indices.

These are read-only facts about contracts; the system still has no way to buy or sell.
