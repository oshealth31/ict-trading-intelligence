# ICT detection rules (engine v0.4.0)

ICT is a discretionary method. These are the precise, testable rules this system uses. They are one interpretation, not the only one, and every threshold is configurable (`EngineParams`). **No rule implies a profitable trade.** Each one should be tested historically (Stage 9) before you rely on it.

## Principles

- **Closed bars only.** The engine never sees a forming bar.
- **Known when confirmed.** Every detection has `confirmedAt`, the bar whose close proved it. Later changes (tapped, swept, invalidated…) are stamped with the bar that caused them.
- **No repainting.** Analysing any prefix of history gives exactly what the full analysis says was known at that time. This is enforced by a bar-by-bar replay test on four random series and four timeframes.
- **Evidence on every label.** Each detection lists the rule, thresholds, the bars used and measured values.

## Defaults

| Parameter | Default | Meaning |
| --- | --- | --- |
| `atrPeriod` | 14 | Wilder ATR used to scale thresholds |
| `swingStrength` | 2 intraday, 3 on 4H+ | Bars each side for a fractal swing |
| `displacementAtr` | 1.5 | Body ≥ 1.5 × ATR |
| `displacementBodyRatio` | 0.6 | Body ≥ 60% of the bar's range |
| `fvgMinAtr` | 0.25 | FVG at least 0.25 × ATR |
| `equalTolAtr` | 0.1 | Equal highs/lows within 0.1 × ATR |
| `sweepCloseBackBars` | 1 | Extra bars allowed to close back inside |
| `cisdMinRun` / `cisdMinRunAtr` | 2 / 1.0 | Opposing run: ≥ 2 candles, ≥ 1 × ATR |
| `obLookback` | 5 | Bars searched back from the leg extreme |
| `equilibriumBand` | 0.05 | ±5% of range around 50% counts as equilibrium |

## Rules

| Concept | Rule | Confirmed at | Limitations |
| --- | --- | --- | --- |
| Swing high / low | High (low) strictly beyond the n bars before it and not exceeded by the n bars after it (a flat top counts once, at its first bar) | n bars after the swing bar | — |
| Displacement | Body ≥ 1.5 × ATR and ≥ 60% of range | Close of the candle | Single-candle measure; multi-candle displacement legs are not merged |
| BOS | Close beyond the most recent confirmed, unbroken swing, in the trend direction (or the first break) | Close of the breaking candle | Wicks never count |
| MSS | Close beyond the most recent confirmed swing against the current trend. Tagged `withDisplacement` (displacement in the last 3 bars) and `afterSweep` (opposite-side sweep since the broken swing) | Close of the breaking candle | The tags are facts; models decide which are required |
| CISD | After a run of ≥ 2 same-direction candles spanning ≥ 1 × ATR, a close beyond the open of the run's first candle | That close | Fires often; meaningful mainly at PD arrays |
| FVG | Bullish: low[3] > high[1]. Bearish: high[3] < low[1]. Size ≥ 0.25 × ATR. CE = 50% | Close of candle 3 | — |
| FVG states | open → tapped → ce → filled; **inverted** when a close passes the far edge (becomes an IFVG) | Each on its causing bar | IFVGs are not tracked further yet |
| BPR | Overlap of a new FVG with an earlier, not-yet-inverted opposite FVG | Close of the newer FVG's candle 3 | — |
| Order block | For a BOS/MSS, the last opposite-close candle at or within 5 bars before the leg extreme; zone = its high–low; mean threshold = 50% of its body | The break bar | Not known before the break proves it |
| OB states | active → mitigated (price returns into the zone) → invalidated (close beyond the far edge) | Each on its causing bar | — |
| Breaker | An invalidated order block, now acting in the opposite direction | The invalidating bar | "After taking liquidity" is not yet required |
| Liquidity pools | Every confirmed swing high (buy-side) and low (sell-side); the 50 most recent per side are tracked | Swing confirmation | On synthetics these are chart levels, not orders |
| Equal highs / lows | A new swing within 0.1 × ATR of an earlier swing that has not been taken (a wick sweep still counts) | The new swing's confirmation | — |
| Liquidity sweep | A wick beyond a level, then a close back inside (same bar or within 1 more bar) | The close back inside | **Not a reversal signal on its own** |
| Taken | A close beyond the level that stays beyond | The bar that stays beyond | — |
| PDH / PDL | Highest / lowest of the previous trading day. Forex day = 17:00–17:00 New York (DST-aware); synthetics use UTC days | First bar of the new day | Exact only with bars of 1H or less (the API builds them from 1H) |
| PWH / PWL | Same for the trading week (Forex week opens Sunday 17:00 NY) | First bar of the new week | — |
| Asian range | High / low of 20:00–00:00 New York (Forex only) | First bar after 00:00 NY | Window is configurable later |
| Dealing range | Between the most recent confirmed swing high and swing low | Last bar | Uses the latest pair even if they are close together |
| Premium / discount | Above / below 50%; within ±5% = equilibrium | Last bar | — |
| OTE | 62–79% retracement of the latest leg (70.5% marked); longs if the leg was up | Last bar | — |

## Multi-timeframe bias

- **Per-timeframe bias:** the direction of that timeframe's last BOS/MSS (neutral if none).
- **Higher-timeframe bias:** weighted Monthly 1, Weekly 2, Daily 3. It needs ≥ 50% net agreement, otherwise it is neutral.
- **Intraday bias:** 4H and 1H, weighted equally. "Aligned" means intraday bias matches higher-timeframe bias.
- **Draw on liquidity:** the nearest untouched pool in the bias direction, on Daily first, then 4H, then 1H.
- **Top-down process:** steps 1–4 (bias, liquidity, premium/discount, dealing range) are evaluated here. Steps 5–10 belong to the trading models (Stage 5) and the risk engine (Stage 7).

## Synthetic indices

The same rules run on Deriv synthetics with UTC days and no sessions. Liquidity there is chart-based only. Synthetic-specific profiles and validation come in Deriv Stage D.
