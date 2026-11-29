# ICT trading models (Stage 5)

Generated from `packages/ict-models` (run `pnpm --filter @ict/ict-models docs`). Each model is a checklist over the engine's detections. **None has been statistically validated yet** (backtesting arrives in Stage 9), so a confirmed setup means the conditions were met, not that the model is profitable.

## How status is decided

| Status | When |
| --- | --- |
| No trade | Any required condition fails (e.g. no bias, R:R below minimum, window closed) |
| Waiting for setup | Gates pass, nothing has triggered |
| Potential setup | The trigger happened (usually a liquidity sweep). A sweep alone is never a reversal |
| Awaiting confirmation | Structure confirmed (displacement MSS) but the entry or plan is incomplete |
| Confirmed setup | Every required condition passes, including R:R |
| Active trade | After confirmation, price returned to the entry zone (analysis only: you execute manually) |
| Target reached / Stop loss reached | After entry, TP1 or the stop was hit (stop assumed first if both in one bar) |
| Setup invalidated | Stop level breached, or target reached, before any return to the entry zone |

On Deriv, statuses collapse to Monitoring / Confirmed setup / No trade.

## Defaults

Minimum R:R 2 · lookback 48 entry-timeframe bars · displacement required for MSS: yes · stop buffer 0.1 × ATR(14). All configurable per model.

## ICT Silver Bullet

A one-hour window (03:00–04:00, 10:00–11:00, 14:00–15:00 New York) in which a liquidity raid is followed by displacement and an FVG entry.

Markets: forex · entry timeframe 1M–5M · confirmation 5M

**Conditions (in order)**

1. Inside (or just after) a Silver Bullet window
2. Higher-timeframe bias defined
3. Liquidity swept from up to 60 minutes before the window
4. Displacement MSS inside the window
5. FVG formed inside the window, still unfilled
6. Reward-to-risk meets your minimum

**Stop:** Beyond the sweep extreme plus a small ATR buffer.

**Targets:** Nearest opposing liquidity, then the draw on liquidity.

**Invalidation:** The window closes without an FVG, or price closes beyond the sweep extreme.

## ICT 2022 Mentorship Model

External liquidity (previous day/week, Asian range or equal highs/lows) is raided, displacement shifts structure, and the entry is an FVG in the discount (longs) or premium (shorts) of that displacement leg.

Markets: forex, deriv · entry timeframe 5M · confirmation 5M

**Conditions (in order)**

1. Higher-timeframe bias defined
2. A draw on liquidity exists in the bias direction
3. External liquidity swept (PDH/PDL, PWH/PWL, Asian range, equal highs/lows)
4. Displacement MSS after the sweep
5. Unfilled FVG from the displacement
6. FVG entry sits in the discount (longs) / premium (shorts) of the displacement leg
7. Reward-to-risk meets your minimum

**Stop:** Beyond the sweep extreme plus a small ATR buffer.

**Targets:** Nearest opposing liquidity, then the higher-timeframe draw on liquidity.

**Invalidation:** A close beyond the sweep extreme.

## ICT Judas Swing

Around the London or New York open, price makes a false move against the daily bias beyond the Asian range, then reverses with a structure shift.

Markets: forex · entry timeframe 5M · confirmation 5M

**Conditions (in order)**

1. Daily bias is bullish or bearish
2. Inside (or just after) the London or New York kill zone
3. False move beyond the Asian range against the bias (Asian high for bearish, Asian low for bullish)
4. Displacement MSS back in the bias direction
5. Unfilled FVG or order block for entry
6. Reward-to-risk meets your minimum

**Stop:** Beyond the false-move (sweep) extreme plus a small ATR buffer.

**Targets:** Opposite side of the Asian range / nearest opposing liquidity, then the draw on liquidity.

**Invalidation:** Price closes beyond the false-move extreme.

## ICT Unicorn Model

After a liquidity sweep, a failed order block becomes a breaker, and an FVG overlaps it. The overlap is the entry.

Markets: forex, deriv · entry timeframe 5M · confirmation 5M

**Conditions (in order)**

1. Higher-timeframe bias defined
2. Liquidity swept against the bias
3. A breaker block in the bias direction forms after the sweep
4. An unfilled FVG in the same direction overlaps the breaker
5. Reward-to-risk meets your minimum

**Stop:** Beyond the sweep extreme plus a small ATR buffer.

**Targets:** Nearest opposing liquidity, then the draw on liquidity.

**Invalidation:** A close through the far side of the breaker.

## ICT Optimal Trade Entry

After a displacement leg in the bias direction, price retraces into the 62–79% zone of that leg, ideally into an FVG or order block.

Markets: forex, deriv · entry timeframe 15M · confirmation 5M

**Conditions (in order)**

1. Higher-timeframe bias defined
2. Latest leg on the setup timeframe runs in the bias direction with a confirmed break
3. Price has retraced into the 62–79% OTE zone without passing 100%
4. An FVG or order block overlaps the OTE zone
5. Reward-to-risk meets your minimum

**Stop:** Beyond the leg origin (100%) plus a small ATR buffer.

**Targets:** The leg extreme (0%), then the −27% and −62% extensions.

**Invalidation:** Price retraces beyond 100% of the leg (its origin).

## ICT Power of Three (AMD)

The day accumulates, then manipulates against the daily bias (beyond the daily open, taking liquidity), then distributes in the bias direction.

Markets: forex, deriv · entry timeframe 5M · confirmation 15M

**Conditions (in order)**

1. Daily bias is bullish or bearish
2. Manipulation: price trades beyond the daily open against the bias and sweeps liquidity
3. Distribution begins: displacement MSS in the bias direction
4. Price is back on the bias side of the daily open
5. Unfilled FVG or order block for entry
6. Reward-to-risk meets your minimum

**Stop:** Beyond the manipulation (sweep) extreme plus a small ATR buffer.

**Targets:** Nearest opposing liquidity (e.g. previous day high/low), then the draw on liquidity.

**Invalidation:** Price closes beyond the manipulation extreme.

## Liquidity Sweep + MSS

Liquidity is taken against the higher-timeframe bias, then price shifts structure with displacement and leaves an entry array.

Markets: forex, deriv · entry timeframe 5M · confirmation 5M

**Conditions (in order)**

1. Higher-timeframe bias is bullish or bearish
2. Opposite-side liquidity is swept (wick beyond, close back inside)
3. A displacement MSS in the bias direction follows the sweep
4. An unfilled FVG or order block from that move gives the entry
5. Reward-to-risk to the first liquidity target meets your minimum

**Stop:** Beyond the sweep extreme plus a small ATR buffer.

**Targets:** Nearest untouched opposing liquidity (context, then entry timeframe), then the higher-timeframe draw on liquidity; R multiples only when no pool exists.

**Invalidation:** A close beyond the sweep extreme, or the entry array being filled through before entry.
