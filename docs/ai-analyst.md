# AI trading analyst (Stage 6)

The AI explains what the analysis engine found. It is never the source of a price, a level or a setup.

## Flow

1. The API evaluates the instrument: multi-timeframe analysis plus all seven models (closed bars only).
2. It builds a **fact sheet**: numbered facts (bias, ranges, liquidity, recent sweeps, unfilled FVGs, every model's status, missing conditions and plan). Every price on the sheet goes into an allow-list.
3. Claude receives only the fact sheet, the question, recent chat turns and the system prompt (`packages/ai-analyst/src/analyst.ts`). It must reply through a forced tool with `answer`, `citedFacts` and `recommendModelId`.
4. **Guardrails** run on every reply (`guardrails.ts`):
   - Any price-like number not on the allow-list is replaced with "[unverified price removed]". Times, percentages and R multiples are ignored.
   - Guarantee language ("guaranteed", "risk-free", …) is removed.
   - On synthetic indices, claims that banks or institutions manipulate prices are removed.
   - If no model is confirmed, the answer must end with "NO TRADE — The required ICT conditions have not been confirmed." (appended if missing).
   - `recommendModelId` is accepted only if that model's engine status is Confirmed setup or Active trade. The plan shown is always the engine's, never the AI's text.
   - Cited fact ids that do not exist are dropped.
5. Each exchange is stored in `ai_messages` for audit. Rate limit: 20 AI requests per 10 minutes per user.

## Without an API key

`/ai/ask` returns an automatic engine summary (`summary.ts`), built only from fact-sheet text, labelled "Engine summary". Demo mode uses the same summary on demo candles.

## Screenshots

`/ai/screenshot` sends the image to Claude with a separate prompt. The result is always:

- `provenance: "ai-estimate"` and labelled **AI VISUAL ESTIMATE**;
- `signalStatus: "Not a confirmed signal"`;
- levels prefixed with ≈;
- shown with fixed caveats.

Words like "confirmed setup" and "guaranteed" are removed. Screenshot readings never feed the models or recommendations.

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `ANTHROPIC_API_KEY` | (unset) | Enables the AI; kept server-side only |
| `ANTHROPIC_MODEL` | `claude-sonnet-5-5` | Claude model used |

## Limitations

- Not yet exercised against the live Claude API from this build environment (blocked network). Tests use a stand-in model plus a request-shape test of the client.
- The guardrails check prices and phrasing, not reasoning quality. An answer can still be unhelpful; it just cannot invent numbers or setups.
