# Risk management (Stage 7)

The risk engine (`packages/risk`) has the final say. A setup the models confirm is shown as **NO TRADE** if it breaks any of your rules. The failing rule is listed as "Your risk rules", and the AI analyst sees the same result.

## Position size (Forex)

```
lots = (balance × risk %) ÷ (stop distance in pips × pip value per lot)
```

- Pip size comes from each pair's specification: 0.0001, or 0.01 for JPY pairs. The contract size is 100,000.
- Pip value is converted to your account currency with **live Deriv prices**. If the needed rate is unavailable, no size is calculated.

| Pair type | Pip value per lot (USD account) |
| --- | --- |
| USD quote (EUR/USD) | $10 |
| USD base (USD/JPY) | ¥1,000 ÷ USD/JPY price |
| Cross (EUR/GBP) | £10 × GBP/USD |
| JPY cross (EUR/JPY) | ¥1,000 ÷ USD/JPY |

- Lots are rounded **down** to 0.01, so the actual risk never exceeds the budget.
- If even 0.01 lots would exceed the risk budget, the trade is not allowed.
- All money maths uses decimal arithmetic (`decimal.js`).

## Protections

| Rule | Default | Blocks when |
| --- | --- | --- |
| Risk per trade | 0.5% | — (used for sizing) |
| Hard cap per trade | 2% | A trade would risk more |
| Reward : risk | ≥ 2 | Below the minimum or no target |
| Daily loss | 2% | Today's losses + open risk + this trade would exceed it |
| Weekly loss | 5% | The same for the week |
| Overtrading | 3 trades/day | The limit is reached |
| Revenge-trading cooldown | 30 min | A loss closed less than 30 minutes ago |
| Losing streak | 2 in a row | 2 losses in a row today ends trading for the day |
| Correlated positions | 1.5% combined | Open positions sharing the same currency exposure (e.g. long EUR/USD + long GBP/USD are both short USD) would exceed it; below it, a warning |
| News window | — | Inside a restricted window (calendar connects in Stage 8; until then a warning) |

"Today" and "this week" use your time zone (default Africa/Gaborone; weeks start Monday).

## Trade log

The system never places trades. Log trades you place yourself (`POST /trades`, or the Risk page) and close them with the exit price. P&L is converted at the close. The loss limits, cooldown and streak use this log. The full journal arrives in Stage 9.

## Synthetic indices

Not sized yet. Contract-based sizing with verified Deriv specifications comes in Deriv Stage F. Until then, confirmed synthetic setups carry a note instead of a position size.
