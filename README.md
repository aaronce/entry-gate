# entry-gate

An indicator service that answers, for any ticker at the moment you ask:

1. **Would buying now pay a premium on price action?** It returns `FAIR`, `STRETCHED` or `PREMIUM`.
2. **If so, what price range would be a better entry?** It returns `entry_zone.low` to `entry_zone.high`.

It uses price action only: no fundamentals and no news. It is built as pure TypeScript math with no look-ahead, a JSON CLI, an
append-only **shadow log** scored against what happened later, and a read-only Alpaca client that uses the data API and
never the trading API. On top of that it has a small HTTP API.

> **Status: tested, no detectable entry-timing value; retired by its own pre-registered rule (2026-11-29).**
> Over 2017-2026 on the point-in-time S&P 500, waiting for the suggested range earned about the same on FAIR stocks as
> on STRETCHED or PREMIUM ones (a placebo), and the one narrow case the literature supported failed in both train and
> test. Results and the rules applied: [`docs/replays/2026-11-29-study.md`](docs/replays/2026-11-29-study.md); design and
> predictions: [`docs/design.md`](docs/design.md) section 9. The service still runs and the code is kept as a record;
> do not act on its verdicts. `replay` and `study` reproduce the results.
>
> **Update 2026-12-04: nothing held up in the follow-up work either.** Studies S-G to S-M tested about 57 further
> indicators on the same point-in-time panel (2016-2026, about 144,000 train and 92,000 test decisions, a hurdle that
> rose from 3.56 to 3.69 as arms were registered): literature signals, trend and drawdown, market-state and co-movement,
> sub-industry themes, an earnings-cycle proxy, FINRA short sale volume, and a replica of a charting platform's Technicals
> rating. **No signal met the pre-registered rule** (a hurdle |t| in both train and test with the same sign, and a
> Romano-Wolf p under 0.05). The closest, FINRA short sale volume, kept its predicted sign in both periods but peaked at
> test |t| 2.59 against 3.68. A Sell or Strong Sell rating on the platform replica was followed by losing 60-day entries no
> more often than a Strong Buy rating. Results: [`docs/replays/`](docs/replays/) (`2026-12-04-signals-*.md`); design
> and predictions: [`docs/design.md`](docs/design.md) section 9. Treat the gate score as having no demonstrated value for
> deciding when to enter.
>
> **Update 2026-12-23: machine learning, sell rules and earnings reactions failed too.** Four more registered studies, each
> with its rule committed before the run, none passing:
> - **S-N:** a LightGBM forecast of the coming dip, used as the limit price. It forecast worse than a single constant.
> - **S-O:** a LightGBM ranking of entries. It ranked faintly, short of the hurdle, and from 2023 no better than sorting by volatility.
> - **S-P:** three rules for selling a held name into SPY (LightGBM, a trailing stop, the 200-day average).
> - **S-Q:** the price reaction to an earnings release, as an entry and as an exit.
>
> Results: [`docs/replays/`](docs/replays/) (`2026-12-23-signals-*.md`). Use the service as information only. Analyst
> estimate revisions are untested: that needs estimates saved from now on.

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
| `GET /v1/entry/:ticker` | `?history=1` adds the per-ticker replay; `?as_of=YYYY-MM-DD` judges that close; `?sector_etf=XLK` and `?earnings=YYYY-MM-DD[:bmo\|amc]` fill the shadow-only `context` block; `?include=timeframes,flow,book` (or `all`) adds the opt-in `extras` block |
| `GET /v1/entry?tickers=A,B,C` | up to 25 per request; `{results, errors}`; `sector_etfs=` and `earnings=` are comma lists aligned with `tickers` |
| `POST /v1/scan` | research only: body `{"buys":[{"ticker","date"}]}` (up to 200); the registered S-F indicator scan (`docs/design.md` section 9); stateless, nothing is stored |
| `POST /v1/shadow/score` | body `{"lines":[…]}`: scores a shadow log the caller keeps (same lines `record` writes); stateless |

`/v1/*` requires `Authorization: Bearer <ENTRY_GATE_API_KEY>`. The server fails closed: until the Alpaca keys and
`ENTRY_GATE_API_KEY` are set it still starts (so `/healthz` answers, with `configured: false`) but every `/v1` route returns
503. For local use without a key, set `ENTRY_GATE_ALLOW_NO_AUTH=1`. Responses are cached per ticker for
`ENTRY_GATE_CACHE_TTL_S` seconds (default 60). Status codes: 400 bad input, 401 missing or wrong key, 404 unknown symbol,
422 too little history, 502 Alpaca failure.

Example: a live response for `GET /v1/entry/NVDA?sector_etf=XLK&earnings=2026-11-19:amc` (27 Nov 2026, v1 weights;
pretty-printed here, the service returns one line). The `sector_etf` and `earnings` parameters only fill the `context` block.

```json
{
  "ticker": "NVDA",
  "price_source": "latest_trade",
  "price_time": "2026-11-27T18:57:08.605847373Z",
  "as_of": "2026-11-25",
  "price": 149.52,
  "verdict": "FAIR",
  "premium": false,
  "good_time_to_buy": true,
  "score": 0,
  "components": {
    "ext_ema20_atr":  { "value": -1.512, "heat": 0, "weight": 0.10 },
    "ext_sma50_atr":  { "value": -4.063, "heat": 0, "weight": 0.10 },
    "rsi14":          { "value": 37.567, "heat": 0, "weight": 0.25 },
    "z20":            { "value": -0.963, "heat": 0, "weight": 0.25 },
    "run5_atr":       { "value": 0.265,  "heat": 0, "weight": 0.30 }
  },
  "entry_zone": {
    "low": 136.19,
    "high": 149.52,
    "premium_pct": 0,
    "pullback_pct": 0,
    "basis": "fair ceiling (score < 35) down 1 ATR"
  },
  "levels": {
    "last_close": 149.32, "ema20": 169.6722, "sma50": 203.6711, "atr14": 13.3281,
    "mean20": 172.4995, "std20": 23.8663, "low_20d": 124.51, "high_20d": 215.32
  },
  "params_version": "v1-uncalibrated",
  "summary": "FAIR (score 0): 149.52 is not stretched on price action; buying now is reasonable.",
  "context": {
    "features": {
      "mad": 0.8614, "ret21_pct": -30.566, "ret_2_6m_pct": 2.217,
      "dist_high_252_pct": -37.484, "burst_net_atr": 0.299, "dollar_volume_20d": 2014116516
    },
    "month_end": true,
    "ret5_pct": 2.421, "spy_ret5_pct": 1.748,
    "sector_etf": "XLK", "sector_ret5_pct": -0.311,
    "ret5_ex_spy_pct": 0.674, "ret5_ex_sector_pct": 2.733,
    "max_ret_21d_pct": 31.464,
    "max_gap_20d_atr": 3.105, "max_gap_20d_date": "2026-11-23",
    "volume_avg_20d": 12208644, "volume_ratio_20_250": 2.57,
    "earnings": {
      "date": "2026-11-19", "hour": "amc", "reaction_date": "2026-11-20",
      "sessions_since": 4, "gap_pct": -1.689, "gap_atr": 0.185
    },
    "notes": []
  }
}
```

How to read it:

- **Verdict.** `verdict`, `premium` and `good_time_to_buy` all come from `score`: FAIR below 35, STRETCHED 35 to 60,
  PREMIUM 60 or more. Here NVDA sits well below its 20- and 50-day averages (-1.5 and -4.1 ATRs) with an RSI of 37.6, so
  every heat sub-score is 0.
- **`entry_zone`.** When the verdict is FAIR, `high` equals the price. For STRETCHED or PREMIUM it is the highest price
  that would still score FAIR, and `premium_pct` is how far above it the price is.
- **`as_of`.** The date of the last **completed** bar the anchors came from. The judged price is the next session's:
  here the 27 Nov latest trade, because 26 Nov was the Thanksgiving holiday.
- **`context`.** Descriptive only, never an input to the score. It carries the 5-day return net of SPY and of the sector
  ETF, the largest one-day move and opening gap, the volume ratio, and the earnings reaction when `earnings=` is given.
  `mad` is the 21-day over 200-day average of closes.

### Opt-in extras: timeframes, volume pressure, top of book

`?include=timeframes,flow,book` (CLI: `--include`) adds a descriptive `extras` block. Without it the payload is exactly as
above. Like `context`, it never feeds the score, the verdict or the entry zone.

| Part | What you get |
|---|---|
| `timeframes` | `extras.multi_timeframe` for `1Hour`, `1Day`, `1Week`, `1Month`: EMA20, EMA50, SMA50, SMA200, Wilder RSI14, the price's percent distance from EMA20, SMA50 and SMA200, and a `ma_stack` (EMA20 > SMA50 > SMA200 is bullish). The in-progress bar's close is the judged price. Weekly and monthly bars are built from the daily bars (Monday-start weeks, calendar months). A value is `null`, with a note, when the data source has too little history (the free IEX feed starts around 2016, so the monthly SMA200 is `null`). |
| `flow` | `extras.flow`: up and down volume and `net_pct` for today (5-minute bars), the last 5 sessions, and the last 20 daily bars, plus a money-flow percentage and a `lean` (up, down, balanced past ±10). `extras.volume_profile`: where the last 5 sessions' volume traded relative to the price: the point of control, a 70% value area, the share of volume above and below the price, and the heaviest level on each side. This is traded volume, not resting orders. |
| `book` | `extras.book`: best bid and ask, their sizes (round lots), spread, size imbalance, microprice, and a `lean` (bid, ask, balanced past ±0.2; `null` with `stale: true` when the quote is over 5 minutes old or wider than 200 bps, which the IEX feed shows after the close). **Top of book only.** Alpaca provides no depth of book for US stocks (only crypto has it), so "where the orders are sitting" beyond the best bid and ask cannot be answered from this data. On the free IEX feed the quote is IEX's own book, a few percent of US volume. |

`1Hour`, `flow.today`, `flow.last_5_sessions`, `volume_profile` and `book` are live-only: with `as_of` they are skipped and a
note says so. One part failing adds a note and never fails the response. `?include=` costs extra data requests per ticker
(up to four), so leave it off for batch calls that only want the verdict.

> **Not for trading decisions.** The registered studies found no detectable entry-timing value in the verdict once a
> placebo is subtracted, and the pre-registered rule retires it: see
> [`docs/replays/2026-11-29-study.md`](docs/replays/2026-11-29-study.md).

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
src/extras.ts       opt-in descriptive blocks: multi-timeframe indicators, volume pressure and profile, top of book
src/market-data.ts  Alpaca data API client (daily and intraday bars, latest trade, latest quote)
src/shadow.ts       record / report over data/entry-shadow.jsonl
src/server.ts       HTTP API
src/cli.ts          CLI
```
