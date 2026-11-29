# entry-gate

An indicator service that answers, for any ticker at the moment you ask:

1. **Would buying now pay a premium on price action?** It returns `FAIR`, `STRETCHED` or `PREMIUM`.
2. **If so, what price range would be a better entry?** It returns `entry_zone.low` to `entry_zone.high`.

It uses price action only: no fundamentals and no news. It is built as pure TypeScript math with no look-ahead, a JSON CLI, an
append-only **shadow log** scored against what happened later, and a read-only Alpaca client that uses the data API and
never the trading API. On top of that it has a small HTTP API.

> **Status: shadow / uncalibrated (`params_version: v1-uncalibrated`).** Simple "wait for a pullback" rules often lose to
> buying immediately once the cost of missed rallies is counted. So this indicator's thresholds are untested starting guesses. Use `replay` and the
> shadow `report` to find out whether waiting for its zone beats buying now, before anything acts on it.

## Quick start

```bash
pnpm install
cp .env.example .env            # Alpaca keys (the data API is all it uses)
pnpm test && pnpm typecheck

node src/cli.ts snapshot NVDA                 # judge the latest trade
node src/cli.ts snapshot NVDA --history       # plus a ~2-year replay of this indicator on NVDA
node src/cli.ts snapshot NVDA --as-of 2026-11-26   # judge that day's close
pnpm start                                    # HTTP on :8787
```

Requires Node ≥ 22.18. Node runs the `.ts` files directly, and there are no runtime dependencies.

## HTTP API

| Route | |
|---|---|
| `GET /healthz` | always open |
| `GET /v1/entry/:ticker` | `?history=1` adds the per-ticker replay; `?as_of=YYYY-MM-DD` judges that close; `?sector_etf=XLK` and `?earnings=YYYY-MM-DD[:bmo\|amc]` fill the shadow-only `context` block |
| `GET /v1/entry?tickers=A,B,C` | up to 25 per request; `{results, errors}`; `sector_etfs=` and `earnings=` are comma lists aligned with `tickers` |
| `POST /v1/shadow/score` | body `{"lines":[…]}`: scores a shadow log the caller keeps (same lines `record` writes); stateless |

`/v1/*` requires `Authorization: Bearer <ENTRY_GATE_API_KEY>`. The server fails closed: until the Alpaca keys and
`ENTRY_GATE_API_KEY` are set it still starts (so `/healthz` answers, with `configured: false`) but every `/v1` route returns
503. For local use without a key, set `ENTRY_GATE_ALLOW_NO_AUTH=1`. Responses are cached per ticker for
`ENTRY_GATE_CACHE_TTL_S` seconds (default 60). Status codes: 400 bad input, 401 missing or wrong key, 404 unknown symbol,
422 too little history, 502 Alpaca failure.

Example from v0 (synthetic data, a +18% ten-day rally out of a range). v1 responses use the v1 weights and add a `context` block:

```json
{
  "ticker": "NVDA",
  "price": 153.28,
  "price_source": "latest_trade",
  "as_of": "2024-07-01",
  "verdict": "PREMIUM",
  "premium": true,
  "good_time_to_buy": false,
  "score": 97.7,
  "components": {
    "ext_ema20_atr": { "value": 6.146, "heat": 100, "weight": 0.3 },
    "ext_sma50_atr": { "value": 9.805, "heat": 100, "weight": 0.2 },
    "rsi14":         { "value": 90.174, "heat": 100, "weight": 0.2 },
    "z20":           { "value": 2.195, "heat": 84.7, "weight": 0.15 },
    "run5_atr":      { "value": 4.101, "heat": 100, "weight": 0.15 }
  },
  "entry_zone": { "low": 137.87, "high": 140.61, "premium_pct": 9, "pullback_pct": 8.26,
                  "basis": "fair ceiling (score < 35) down 1 ATR" },
  "levels": { "last_close": 151.758, "ema20": 136.43, "sma50": 126.40, "atr14": 2.74, "low_20d": 122.40, "high_20d": 152.26 },
  "params_version": "v0-uncalibrated",
  "summary": "PREMIUM (score 97.7): not a good time to buy at 153.28; ~9% above the fair ceiling. Better entry 137.87-140.61 (top is 8.26% below the current price)."
}
```

`as_of` is the date of the last **completed** bar the anchors came from. The judged price is the session after it.

## How it decides

The score runs from 0 to 100 and is a weighted mean of five "heat" sub-scores. Each sub-score is a linear ramp
on one component:

| Component | Meaning | Ramp (0 → 100) | Weight |
|---|---|---|---|
| `ext_ema20_atr` | (price − EMA20) / ATR14 | 0.5 → 3.0 | 0.10 |
| `ext_sma50_atr` | (price − SMA50) / ATR14 | 1.0 → 6.0 | 0.10 |
| `rsi14` | Wilder RSI with the price as a provisional close | 55 → 80 | 0.25 |
| `z20` | (price − 20-day mean) / 20-day std | 0.5 → 2.5 | 0.25 |
| `run5_atr` | (price − close 5 sessions back) / ATR14 | 0.5 → 4.0 | 0.30 |

The two moving-average components carry the least weight: in v1 each counts for less than every other component. A
literature review (`docs/design.md` §2) found that distance above the moving averages tends to come before
continuation, not reversal. They stay in the score but at low weight. The verdict comes from the score: below 35 is `FAIR`, 35 up to 60 is `STRETCHED`, and 60 or more is `PREMIUM`. Measuring in ATRs makes a 5%
move mean "a lot" for a utility and "not much" for a high-volatility semiconductor.

**Entry zone.** Every component rises with price, so the score never falls as price goes up. That makes it possible to
bisect for the **fair ceiling**: the highest price at or below the current one that would score `FAIR`. That ceiling is
`entry_zone.high`. `entry_zone.low` is one ATR lower, but it is floored at the SMA50: a close below the 50-day average is
a technical breakdown, not a bargain. When the verdict is `FAIR`, the zone's top is the
current price.

See [`docs/design.md`](docs/design.md) for the full spec, including the no-look-ahead convention.

## Measuring whether it works

```bash
# Point-in-time S&P 500 universe (ticker,date_added,date_removed CSV), sector-relative excess, VIX from FRED:
# Or in GitHub Actions: Actions -> replay -> Run workflow (needs ALPACA_API_KEY / ALPACA_SECRET_KEY repository secrets).
# It replays universe/sp500_membership.csv with universe/sp500-members.json and posts a digest to the job summary.
# A full-universe replay keeps ~6.5 KB per decision (~1.7 GB for the S&P 500 at --every 5): give Node room.
NODE_OPTIONS=--max-old-space-size=4096 node src/cli.ts replay --membership sp500_membership.csv --sectors sp500-members.json --years 9
node src/cli.ts replay NVDA AAPL MSFT AMZN --years 8 --every 5 --fill-through-bps 25
node src/cli.ts record '{"as_of":"2026-11-27","tickers":["NVDA",{"ticker":"AAPL","bought":true,"buy_readiness":76}]}'
node src/cli.ts report
```

Replay, the per-ticker `history`, and the shadow `report` all use the same scorer (`src/replay.ts`). For each decision it
compares two strategies:

- **Buy now:** buy at the next session's open.
- **Wait:** place a limit at the zone top for 20 sessions. While waiting, the money sits in SPY, as a cash
  sweep would hold it. If the limit never fills, there are two variants: **chase** buys at the next open, and **skip**
  stays in SPY.

Both strategies are valued at the close 60 sessions after the decision. `edge_*` is `r_wait − r_now` in bps, and a positive
number means waiting was better. `excess_now` asks the underlying question: do `PREMIUM` entries actually underperform
SPY more than `FAIR` ones?

The headline test is a daily calendar-time series: on each day, the average over open decisions of the wait arm's
return minus buy-now's. Its t uses Newey-West errors with 5 lags. The ~60-session blocks are kept as a cross-check, with
the hurdle converted to the same p-value under t(n_blocks − 1). Each summary also reports:

- a deflated Sharpe ratio;
- the minimum detectable effects;
- edges by fill week and at horizons of 25 and 40 sessions;
- PREMIUM's buy-now excess return by horizon (`headline`);
- the pre-registered P5 cell (`p5`).

P5 needs `--sectors` for the sector-relative leg; without it every PREMIUM decision is "unknown". Fills require the
price to trade 10 bps through the limit, not just touch it. The headline t-stats use
calendar-time blocks of about 60 sessions rather than single decisions, because decisions overlap. The replay reports
separate train and test summaries, split at 2023-01-01. Each summary also reports the pre-registered predictions and
whether the §7 promotion test passes. Read `docs/design.md` §6–§7 before drawing conclusions from any number.

## Layout

```
src/indicators.ts   SMA / EMA / Wilder RSI / Wilder ATR (pandas semantics, as risk-gate.ts)
src/premium.ts      the indicator: anchors, score, verdict, fair ceiling, entry zone
src/replay.ts       counterfactual scorer + historical replay + summary stats
src/service.ts      snapshot(): picks the judged price and the completed bars
src/market-data.ts  Alpaca data API client (bars, latest trade)
src/shadow.ts       record / report over data/entry-shadow.jsonl
src/server.ts       HTTP API
src/cli.ts          CLI
```
