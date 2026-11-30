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

# Deriv Stage B — Tick and historical data

## What it does

- **Tick history** (`GET /ticks?symbol=R_75&minutes=15` or `&count=1000`): pages through `ticks_history`. The live feed returns at most about 2,000 ticks per request (newest first) whatever count is asked, so paging continues back from the oldest tick received until the start time is reached (up to 50,000 ticks; bars built from ticks read at most 20,000). Ticks are sorted; invalid, repeated and conflicting ticks (same second, different price) are dropped and counted. The first tick received wins.
- **Gaps are reported, never filled.** A gap is spacing over 5× the instrument's own median tick interval (and at least 10 s). With trading hours known, a gap during which the market was shut is labelled "closed" instead of "missing".
- **Bars built from ticks** through `/candles`:
  - **Seconds bars** (`5S`, `10S`, `15S`, `30S`) sit on fixed UTC boundaries. A period with no ticks gets no bar.
  - **Tick bars** (`10T` to `1000T`) are counted from fixed UTC block boundaries (1 h up to 100T, 2 h for 250T, 3 h for 500T, 6 h for 1000T; sized after the live check showed 6-hour blocks left too few bars on 1-second indices), so the same ticks always give the same bars, however the window is fetched (no repainting). A block's last bar may hold fewer ticks; it is complete once the block has ended.
  - The bar still forming is always marked incomplete.
- **Reconnection:**
  - **Refill after a drop:** the feed reconnects with back-off. Each live subscription then refills the ticks missed while offline from tick history, in order and marked as refilled, before the live ticks that arrived meanwhile. A tick is never sent twice. If more than 5,000 were missed, the oldest can't be recovered: a gap event is sent (also on the live stream as `event: gap`) instead of inventing prices.
  - **Silent subscriptions:** a watchdog re-subscribes (and refills) a subscription that has gone 60 s with no tick while the connection looks healthy. Repeats back off up to 15 minutes, so a closed market isn't hammered.
- **Trading hours** (`GET /trading-times`): from the public `trading_times` call, fetched once a day and stored. The catalogue now shows each index's hours and whether it's open now.
- **Health** (`GET /ticks/health`): per live subscription, the last tick, its age, ticks refilled, re-subscriptions and the last gap.

## Verification against the real feed

At start-up the server:

- pulls two hours of Volatility 75 (1s) ticks (proves paging);
- builds 1-minute bars from 30 minutes of Volatility 75 ticks and compares them bar by bar with Deriv's own 1-minute candles;
- builds 100-tick bars;
- reads trading hours.

Results are in the self-check log.

# Deriv Stage C — Synthetic chart workspace

With the Deriv Synthetic market selected, Chart analysis becomes a workspace built for synthetics:

- **Picker grouped by family** (from the live catalogue), with closed or suspended indices marked. Your last index and timeframe are remembered on this device.
- **Timeframes in three groups:**
  - Time: M, W, D, 4H, 1H, **30M**, 15M, 5M, 1M;
  - Seconds: 30S, 15S, 10S, 5S;
  - Ticks: 1000T to 10T, plus a raw tick line.
- **Live updates** on every intraday timeframe, including tick bars. Live tick bars follow the server's rule (N ticks, restarting at fixed UTC boundaries: every 1 h up to 100T, 2 h for 250T, 3 h for 500T, 6 h for 1000T), and no tick is counted twice: each bar carries its last tick's time.
- **ICT overlays on tick and seconds bars**, from the same engine, using closed bars only. A note says strategies are not validated on these bars yet (Stages D–E).
- **Top-down view includes 30M** for synthetics.
- **Family card:** what to watch, cautions, symbol and decimals, today's hours and open/closed status, and a reminder that no Forex sessions or kill zones apply.
- **Past sudden moves** (on by default for Boom/Crash, Jump and Bull/Bear): bars whose range was at least 6× the median of the bars before them, marked with purple squares. Each bar is judged only on earlier bars. A banner says their timing is random and nothing predicts the next one.
- **Banners** for a closed market (the closed period is not filled), suspended indices, and stretches with no ticks.

Checked on a phone-sized screen (412 px) against a local mock feed with generated test ticks.

# Deriv Stage D — Synthetic-specific ICT detection and validation against history

## Rules for synthetics (engine 0.5.0)

Settings are chosen per family from the live catalogue; Forex and unlisted families keep the defaults.

| Family | Setting | Why |
|---|---|---|
| Boom/Crash, Jump | Volatility = median true range of recent bars | A single spike inflates the usual ATR for many bars, which would hide normal patterns |
| Boom/Crash, Jump, Bull/Bear | Bars ≥ 6× the usual range (judged on earlier bars only) are sudden moves; displacement, FVG, BPR, order block, breaker, BOS, MSS and CISD created by them are tagged `spikeDriven` | Spikes and jumps are random on these indices, not ICT displacement |
| Step | Gaps smaller than 3 price steps are ignored; the step is the greatest common divisor of all price differences | Step indices move in fixed increments; one-step gaps are noise |

Spike-driven patterns stay visible on the chart with an explanation, but the setup models never use them as evidence. The no-look-ahead property still holds (tested by comparing a prefix run with the full run).

## Validation against history

`GET /validations/concepts?symbol=R_75&tf=5M` (1M, 5M, 15M, 30M, 1H, 4H), shown as **History check** in the synthetic workspace. On up to 5,000 closed bars (candle history is paged; the live feed returns about 2,000 candles per request), each concept is checked after it was confirmed, against 5 random placements per event with the same geometry (same side, same distance and size measured in volatility units) at random bars of the same history:

| Concept | Question |
|---|---|
| Fair value gaps | Does price reach the gap's midpoint within 20 bars? |
| Swing highs/lows | Is the level traded through within 50 bars? |
| Breaks of structure | Does price move 1× volatility with the break before 1× against, within 30 bars? |
| Order blocks | On return to the block, does price move 1× volatility away before closing through it? |
| Liquidity sweeps | Does price reverse 1× volatility before continuing 1×, within 30 bars? |

- **Verdicts:**
  - "Differs from random" needs at least 30 events, a 95% interval for the difference that excludes zero, and the most recent 30% of history pointing the same way.
  - Otherwise: "no measurable difference", "worse than random" or "not enough data".
- **Conservative rules:** a bar that reaches both levels counts against the concept, and only events with a complete outcome window count.
- **Repeatable:** random placements are seeded per symbol and timeframe, so a run can be repeated.
- **Caching:** results are kept for 6 hours and apply only to that instrument and timeframe.
- **Sanity check:** on a pure random walk, all five concepts come out "no measurable difference" (every 95% range crosses zero). A concept built to work is detected as "differs from random".

# Deriv Stage E — Per-family strategy engine

The nine synthetic strategies (chosen 30 Nov 2026) and the rules around them are generated into `docs/ict-models.md` from the strategy code. In short:

| Strategy | Role | Families |
|---|---|---|
| Structure continuation | May recommend once validated | All |
| Liquidity Sweep + MSS | May recommend once validated | All |
| Displacement + FVG | May recommend once validated | All except Boom/Crash |
| Order-block retest | May recommend once validated | All |
| OTE retracement | May recommend once validated | All |
| Unicorn | May recommend once validated | All except Boom/Crash and Jump |
| Post-spike structure | May recommend once validated | Boom/Crash and Jump |
| ICT 2022 Model | Evaluated only | All |
| Silver Bullet (15:00–16:00 UTC) | Evaluated only | All |

- **Recommendation gate** (API, alerts and AI analyst alike): a recommendation needs a confirmed setup **and** a strategy validated by its own backtest on that index, and never comes from an evaluated-only strategy. Otherwise the setup is labelled "study only" with the reason, and no BUY/SELL wording is used.
- **Boom/Crash direction rule (approved 30 Nov 2026):** every strategy, not just post-spike structure, may only sell on Boom and only buy on Crash. Trading towards the next spike would mean predicting its timing; a setup the other way becomes No trade with that reason.
- **Stop buffers:** 1.5× ATR on Boom/Crash, 1× on Jump, 0.3× on Step, 0.2× elsewhere. Contract-level buffers follow in Stage F.
- **Backtests:** synthetic backtests run the family's strategies with the same engine and strategy settings as live analysis.

# Deriv Stage F — Contract-specific risk with sudden-move buffers

## Deriv's multiplier rules (verified 30 Nov 2026)

Deriv's documentation: profit/loss = stake × multiplier × price change − commission; the commission is charged on opening and varies by asset; a stop loss closes the contract once the loss reaches the set amount; the stop out closes it when the loss reaches the stake, so the loss never exceeds the stake.

Checked against Deriv's own read-only quote (public `proposal`, never bought):

| Index, contract | Stake × multiplier | Commission | Stop loss −3 at | Stop out at | Take profit +6 at |
|---|---|---|---|---|---|
| Volatility 75, Up | 10 × 100 | 0.29 | 41,974.64 (−3.00 by our formula) | 41,680.02 (−10.00) | 42,353.44 (+6.00) |
| Boom 1000, Down | 10 × 100 | 0.09 | 15,792.87 (−3.00) | 15,887.35 (−9.00: 90% of stake) | — |

The request field is `underlying_symbol` (`symbol` is rejected). Stop-loss limits come back in `validation_params`.

## How sizing works

- **Terms:** multipliers from `contracts_for`; stake limits, commission rate and stop-out level from a read-only quote (the live `contracts_for` omits stake limits on multiplier entries). Cached for 6 hours per index and direction. Without terms there is no sizing.
- **Stake:** chosen so the loss at the stop equals your planned risk: stake = risk ÷ (multiplier × (stop distance % + commission rate)). This is checked for every multiplier Deriv offers, and the highest that passes every check is picked (smallest stake, so the smallest worst case).
- **Checks:**
  - the stake is within Deriv's limits;
  - the stop is inside the stop out;
  - the stop sits at most 80% of the way to the stop out (50% on Boom/Crash and Jump: the **sudden-move buffer**);
  - the worst case (the full stake) is within your per-trade cap;
  - the commission alone does not reach the stop.
- **Limits:** on Boom/Crash and Jump, your daily and weekly limits count the full stake, because a spike can pass the stop.
- **Deriv's quote:** the chosen contract is priced by Deriv itself. The stop distance and commission it returns are shown next to the plan.
- **Opening price:** multipliers open at the current price (no limit order), so the app says to open only when price is at the entry zone.
- **Recommendations:** contract details appear only with a recommendation (validated strategy plus confirmed setup). Study-only setups don't show a stake.
- **Logging:** synthetic trades are logged with stake and multiplier (migration 009 stores the contract). On closing you give an exit price (P/L calculated, capped at the stake) or the actual P/L from your Deriv statement.

# Deriv Stage G — Synthetic backtesting on tick data, results by volatility regime

**Decisions** are unchanged from the bar backtest: closed 5-minute bars, with the same engine, family settings, strategies and Boom/Crash direction rule as live analysis (`replay` with `decisionsOnly`).

**Execution** of every decision is simulated on real Deriv ticks, as a multiplier contract (`simulateOnTicks`):

- **Opening:** at market, at the first tick that reaches the entry (multipliers have no limit orders). A setup expires after 3 hours, or is "missed" if price reaches the target first.
- **Sizing:** the multiplier is chosen with the live sizing rule and sudden-move buffer. The stake makes the planned loss at the stop exactly 1R, commission included.
- **Closing:** stop loss and take profit are amounts fixed when sizing (Deriv limit orders), measured from the actual fill. The contract closes at the first tick crossing them, at that tick's price. A spike that jumps the stop shows its real loss, which can be worse than −1R. The loss is capped at the stake (Deriv's stop out); otherwise the contract closes at market after 24 hours.
- **Costs:** Deriv's current commission and stop-out terms, read at run time.
- **One position per strategy at a time;** setups while one is open are "skipped".

**Volatility regimes:** realised volatility is the standard deviation of 1-minute returns in the hour before each decision, from ticks strictly before it. Trades are split into thirds (low, normal, high) across the run. This is descriptive only and never feeds decisions.

**Report:** overall and per-strategy statistics and validation (validations are recorded with `execution: "ticks"`), plus:

- results by regime, by direction and by UTC block;
- contract effects: average multiplier, commission per trade in R, stops jumped, stop outs and the worst trade.

**Limits:**

- 1–5 days of ticks per run, loaded in 12-hour windows with a pause between requests.
- Contract terms are today's terms, so past commission may have differed.

## Stage H — Unified dashboard

`GET /dashboard` summarises your watchlist in both markets. Each market keeps its own rules:

- **Forex.** The ICT model statuses for each pair, its HTF bias, any setups blocked by your risk rules, and news windows for the pairs' currencies (active and next), plus high-impact releases in the next 24 hours. Sessions and kill zones are calculated in the browser.
- **Synthetics.** Monitoring / Confirmed setup / No trade for each strategy that applies to the family. "Recommended", with a BUY or SELL word, appears only when the setup is confirmed **and** the strategy is validated on that index. Everything else is labelled study-only or evaluate-only. Boom/Crash and Jump show sudden moves already recorded on closed 1-minute bars, never a forecast. There are no sessions and no news.
- **Shared.** Risk for today (P&L, loss room, open trades by market), recent backtests, latest alerts and feed health.

**Watchlist.** `GET/PUT /dashboard/watchlist`, at most 6 per market (each symbol loads every timeframe). Symbols are checked against the feed's list, and each market accepts only its own kind.

**Cost.** The summary is built one symbol at a time (live, parallel loads made the feed drop the monthly and weekly requests, which changed the HTF bias; a symbol with a missing timeframe is retried twice after a pause; if a higher timeframe (M, W, D, 4H, 1H) is still missing, its statuses are hidden with the reason, because the bias would be worked out without it; no retry once Deriv reports its ticks_history rate limit). For analysis, closed bars of each timeframe are kept until that timeframe's next close (at most 30 minutes), so repeated views do not spend the feed's request allowance and cached for 90 seconds per user. `?refresh=1` rebuilds it. The start-up self-check builds it once, which also warms the cache.

**Deep links.** `/signals?symbol=…` and `/chart-analysis?symbol=…` open that instrument.
