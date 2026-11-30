# Backtesting and trading journal (Stage 9)

## Backtesting

`packages/backtest` replays history one 5-minute bar at a time.

### What the models see

At the close of each 5-minute bar, every timeframe (5M, 15M, 1H, 4H, D) is cut to the bars that **had closed by then**, in windows of the same size the live analysis uses (300 bars). Weekly and monthly bars are built from the daily bars closed by then; the forming week or month is excluded. Key levels are rebuilt from the 1H bars closed by then. This is exactly what the live system would have seen.

Proof: `backtest.test.ts` runs the replay on full data and on data cut at 60%. Every decision before the cut is identical, and every trade that finished before the cut finished identically. Any use of future bars would break this test.

### How trades are simulated

| Rule | Convention |
| --- | --- |
| Signal | A model reaching **Confirmed setup** with a full plan. Each setup is traded once; one position per model at a time. |
| Entry | Limit order at the plan's refined entry, from the next bar on. |
| Not filled | Target reached first → *missed*. Not filled in 36 bars (3 h) → *expired*. Neither counts as a trade. |
| Exit | Stop or TP1. If both are inside one bar, the **stop** is assumed. On the fill bar only the stop is checked. |
| Time exit | After 288 bars (1 day) at the close. |
| Costs | Spread + slippage per trade (Forex: pips, default 1; synthetics: price points, default 0), subtracted from every filled trade. |
| Result | In R: (exit − entry) ÷ (entry − stop), after costs. |

All conventions are conservative: they make results look worse, never better.

### Not modelled

- Historical news windows (the free calendar has upcoming events only).
- 1-minute data; partial exits at TP2/TP3; swap/financing; variable spreads.
- Deriv contract-based payouts (synthetic results are price moves in R; contract sizing arrives in Deriv Stage F).
- History is limited to what the Deriv public API returns: up to 10,000 five-minute bars (about 5 weeks) per run.

### Statistics and validation

Win rate, expectancy (average R), its 95% confidence interval, total R, profit factor, maximum drawdown in R, longest losing streak, and breakdowns by model, session (at fill) and direction.

A model is marked **validated on an instrument** only when the latest backtest shows:

1. at least 30 closed trades,
2. a 95% confidence interval for expectancy entirely above 0,
3. positive expectancy in the most recent 30% of trades (held out).

Otherwise it is *too few trades*, *no edge* or *inconclusive*. The verdict is stored per instrument and model, shown on the live signal cards ("Validated by backtest" or "setup confirmed ≠ strategy validated"), and removed if the run is deleted. Validation describes past data only.

### Running

Backtests run in the API process, one at a time, and hand control back to the server every 10 bars so it stays responsive. Typical speed: 1–3 ms per bar (about 10–30 s for 10,000 bars). A run interrupted by a restart is marked failed.

### Replay and drawing tools

Each finished run can be replayed on the Backtesting page:

- **Player:** play/pause, 1–50 bars per second, one bar forward or back, jump to the next trade, back to start, and a position slider.
- **Views:** 5M, 15M or 1H (higher timeframes are built from the same 5-minute bars).
- **Trades as they happen:** an arrow when a model confirmed a setup, entry/stop/TP1 lines while it is pending or open, and a circle with the result (in R, or missed/expired) at the exit. The running total counts only trades closed by the current bar.
- **Drawing tools:** horizontal line, trend line, zone (rectangle) and note, in six colours, with undo, delete and clear. Drawings are saved with the run and stay in place when you change timeframe.
- **Shortcuts:** space play/pause, ← → one bar, Esc stops drawing.

The replay uses the exact bars stored with the run (runs made before this feature need to be run again). It replays what the backtest already decided; it does not re-run the models.

## Trading journal

Built on the trade log from Stage 7. For each trade you can record:

- whether you followed your plan,
- how you felt before and after (presets or your own words),
- mistakes (presets or your own),
- an execution rating (1–5), notes and the lesson,
- up to 4 screenshots (PNG, JPEG or WebP, 2 MB each, checked by file signature, stored in Postgres).

Statistics use the same code as backtests, in R (P/L ÷ amount risked): overall, by model, session, weekday (your time zone), plan followed vs not, each mistake, and feeling before the trade.

Synthetic-index trades can be journaled once they can be logged (Deriv Stage F).
