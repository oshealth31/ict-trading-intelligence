# Economic calendar, news blackout and alerts (Stage 8)

Everything here uses **free sources only**. No paid data, no subscriptions, no API keys.

## Where events come from

| Source | What | How | Licence |
| --- | --- | --- | --- |
| Federal Reserve, ECB, Bank of England, Bank of Japan | Rate decision dates and announcement times | Stored in `packages/calendar/src/schedules.ts` with the page each came from and the date checked (`SCHEDULES_CHECKED_ON`) | Public schedules |
| U.S. Bureau of Labor Statistics | NFP + unemployment, CPI, PPI, JOLTS, ECI, import prices | Official calendar file `bls.ics`, downloaded every 6 h | U.S. Government work |
| U.S. Bureau of Economic Analysis | GDP (advance/second/third), personal income & PCE prices, trade balance | Official calendar file, downloaded every 6 h | U.S. Government work |
| BLS Public Data API v1 | Published payrolls, unemployment rate, CPI index → *previous* and *actual* | Keyless, at most once a day (limit 25/day) | U.S. Government work |
| You | Anything else (other countries' CPI, speeches, holidays) | "Add your own event" on the calendar page | Yours |

Each event shows its provenance: **Official file** (downloaded just now), **Official schedule** (stored copy of the publisher's dates) or **Added by you**, plus a link to the publisher's page.

### Fallbacks, in order

1. Fresh download (≤ 6 h old).
2. Last good download kept in Postgres (`source_cache`), labelled `cached` with its date.
3. Stored snapshot of the agencies' schedules (checked 2026-11-30), labelled `snapshot`. Some months are missing from the snapshot; the live file fills them.

A downloaded file is only accepted if it contains recognised releases, so an error page is never cached.

### What is deliberately *not* shown

- **Forecasts / consensus.** No free official source publishes them. The column stays "—" unless you type a value into your own event.
- **Direction.** The calendar shows *when* releases happen, never which way the market will move.
- **Forex Factory, Investing.com, TradingView calendars.** Their terms prohibit copying or redistribution, and they have no official free API.

### Computed values

BLS v1 returns levels, not changes. Payroll change is computed as this month's level minus last month's; CPI m/m from the seasonally adjusted index. Both are marked "computed" on the event, and the CPI figure can differ from the official rounded number by 0.1. BLS makes values available about a day after release.

### Coverage gaps

Only US data releases are automatic. UK, euro-area, Japanese, Canadian, Australian, Swiss and New Zealand data releases (CPI, GDP, employment) are not yet included: add the ones you trade around as your own events. Central-bank decisions for the Fed, ECB, BoE and BoJ are included; SNB, BoC, RBA and RBNZ are not yet.

The Bank of Japan has no fixed announcement time. Its events cover 09:00–15:00 JST and the blackout spans the whole window.

## News blackout

Rules per impact level (defaults: high 30 min before/after, medium 15/15, low none), editable on the calendar page and saved per user.

The risk engine's news check:

| Situation | Result |
| --- | --- |
| Deriv synthetic | pass, not applicable |
| Calendar could not be loaded | **warn**: never treated as clear |
| Inside a window for either currency of the pair | **fail**: confirmed setups become NO TRADE, sizing fails |
| A window starts within 60 min | warn |
| Otherwise | pass |

Windows apply by currency: a US release blocks EUR/USD, USD/JPY and XAU/USD but not EUR/GBP.

## Alerts

The server watches up to 5 instruments (Forex or Deriv) on one structure timeframe (5M, 15M or 1H):

| Alert | Fires when |
| --- | --- |
| Price approaching important liquidity | Last close within *N* ATR (default 0.5) of the nearest untaken liquidity above or below. Once per level. |
| Liquidity sweep | A sweep is confirmed on a closed bar. The text says it is not a confirmed reversal. |
| Market structure shift confirmed | An MSS is confirmed. |
| Valid fair value gap formed | A new FVG is confirmed and still open. |
| Selected ICT setup becomes valid | A model moves to Confirmed setup, or its conditions are met but your risk rules block it (sent as NO TRADE). |
| Entry zone reached | Forex: a model moves to Active trade. |
| Setup invalidated | Forex: a model moves to Setup invalidated. |
| Major economic event approaching | A high (or medium) event in a watched pair's currency is within the lead time (default 30 min). |

Rules that keep alerts honest:

- Detections never repaint and carry the bar that confirmed them, so "new" means confirmed after the last check.
- The first check of an instrument only records a baseline. Nothing historical is sent.
- No alerts are produced while the feed is down and only stored bars exist.
- Each alert has a dedupe key and is stored once (`notifications` table, unique per user and key).
- Deriv setups only alert on Confirmed setup, matching the Deriv status set.

### Delivery

- **In-app**: always on. Bell icon with unread count, polled every 30 s.
- **Telegram**: free. Create a bot with @BotFather, send it a message, then set `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` on the API service and tick Telegram in Settings → Alerts.
- **Email**: interface present, not connected (needs an email-sending service).

New channels implement `AlertChannel` in `apps/api/src/alerts/channels.ts`.

### Hosting note

The watcher runs inside the API process (`ALERTS_WATCHER`, `ALERTS_INTERVAL_SECONDS`). On Render's free plan the API sleeps after about 15 minutes without requests, and the watcher sleeps with it. A free uptime pinger hitting `/health` every 10 minutes keeps it awake. This is decided in Stage 10.
