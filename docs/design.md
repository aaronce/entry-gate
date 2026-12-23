# Entry-premium indicator — design

_Status: shadow, `v1-uncalibrated`, 2026-11-29 (v0 2026-11-27)._

## 1. Problem

A stock-selection score decides **what** to buy, usually from fundamentals. It rarely decides **when**. A candidate
that qualifies gets bought at the next session even if the stock has just run several ATRs in a few days, and a limit
cap on the order only guards against an overnight gap, not against a stretched trend.

This service gives a second opinion on a ticker at the time it is checked. It says whether the price is stretched
relative to the stock's own recent behaviour, and it suggests a price range that would not be.

## 2. Prior evidence (read first)

Simple "wait for a pullback" rules (for example, buy only when the price is near its 50-day average) have a poor record
in backtests: once the cost of missed rallies is counted, they often lose to buying immediately. This indicator differs
from such rules in three ways:

- it normalises by the stock's own volatility (ATR, 20-day σ) rather than in raw percent;
- it adds short-horizon heat (RSI, five-session burst) to medium-term extension;
- it is measured with an explicit wait-or-buy-now counterfactual over 60 sessions.

None of those differences is evidence that it works. They are the reasons it is worth testing, which is why it ships in
shadow mode.

**Literature review (2026-11-29).** A review of the academic and practitioner evidence found little support for the
core premise in US large caps over a 60-session horizon:

- **Slow trend continues; fast extension inside a trend reverses.**
  - **Slow trend:** Avramov, Kaplanski & Subrahmanyam find a slow moving-average ratio (the 21-day over the 200-day
    average) predicts *higher* returns over 1–12 months. So does nearness to the 52-week high (George & Hwang 2004).
  - **Fast extension:** holding that slow ratio fixed, the same paper finds fast extension predicts *lower* next-month
    returns. Last month's return has slope −2.47 (t −7.13); price above the 200-day average −0.19 (t −2.74).
  - **For the gate:** its components (EMA20/SMA50 distance in ATRs, RSI, z-score, 5-day burst) are fast measures.
  - **History:** this was misread as "extension predicts continuation" until the 2026-11-29 cover-to-cover read. P1
    was built on that misreading. George & Hwang's results are equal-weighted only, and a
  value-weighted replication (Hou, Xue & Zhang) mostly fails to reproduce them.
- **Waiting for a dip costs money.** AQR's "Hold the Dip" (2025) tested 196 dip-buying variants on the S&P 500;
  they trail buy-and-hold by about 1.1% a year. That figure is a footnote on price-index returns; with dividends
  included (1989–2025) dip-buying does worse still. Estrada (2026) finds returns after S&P 500 dips no higher than
  after an average month.
- **Short-term reversal survives only in a narrow corner.** It holds over days to about two weeks, on returns net of
  the market or industry (Blitz et al. 2013; Da, Liu & Schaumburg 2014). It shows up in no-news moves and is
  stronger when the VIX is high (Nagel 2012). It is concentrated in low-turnover stocks, but among the largest 500
  stocks the low-turnover reversal is about zero (Medhat & Schmeling 2022). It is reported to be much weaker after
  earnings (unverified: secondary source only).
- **Full-text check (2026-11-29).**
  - **Large caps, short horizons.** Among the largest 500 stocks, high-turnover short-term momentum is +0.42%/month
    (t = 4.91), and the low-turnover reversal is about zero (Medhat & Schmeling, Table III).
  - **Large caps, weekly reversal.** Large-cap weekly reversal is about 0.1%/day, and only when the VIX is high (Nagel).
    Above-median-size stocks reverse in week 1, then continue (Gutierrez & Kelley).
  - **Momentum horizon.** Jegadeesh & Titman's first-month reversal is not significant, and the winner-minus-loser
    spread is +2.16% by month 3.
  - **Overbought signals.** No full-text source shows RSI or Bollinger "overbought" readings preceding lower returns in
    US large caps. The one Dow-30 event study finds the opposite.
  - **Supported wait.** Evidence for waiting covers about 1–2 weeks at most, not 20–60 sessions.
- **The fixed thresholds are conventions, not findings.** RSI 70/30, 2σ bands and 2–3 ATR have no out-of-sample
  support in US large caps.

v1 responds by keeping the two moving-average components but giving them the least weight (§4). Every other change is
to the evaluation and to the logging (§6–§8), so the shadow log can test the narrow case rather than assume it.

## 3. Convention: anchors versus judged price

- **Anchors** (EMA20, SMA50, ATR14, the 20-day mean and std, the close five sessions back, and the Wilder RSI averages)
  come from **completed** daily bars strictly before the judged price's session.
- **Judged price `p`** is the latest trade when the service is queried live. In a replay, an `as_of` query or a shadow
  record, it is that day's close.
- Which bars are "completed" is decided by `p`'s New York session date, not by the wall clock. Intraday, today's partial
  bar is dropped. After the close and on weekends, the latest trade still belongs to the last session, so that session's
  bar is dropped too. A live query after Friday's close therefore equals a replay at Friday's close.

With anchors fixed, every component is non-decreasing in `p`. The RSI component uses `p` as a provisional next close, and
a higher `p` means a larger gain or a smaller loss. So the score is monotone in `p`, the fair ceiling can be found by
bisection, and changing bars after `t` cannot change the verdict at `t`. A test pins that property
(`replay.test.ts`, "no look-ahead").

## 4. Score

See the README table. Each component is linearly ramped to a 0–100 heat value, and the score is their weighted mean.

The v1 weights are:

| Component | Weight |
|---|---|
| `ext_ema20_atr` | 0.10 |
| `ext_sma50_atr` | 0.10 |
| `rsi14` | 0.25 |
| `z20` | 0.25 |
| `run5_atr` | 0.30 |

So each moving-average extension component weighs less than every other component. The v0 weights were 0.30 / 0.20 /
0.20 / 0.15 / 0.15. The five-session burst carries the most weight because it is the only component with some support
for near-term reversal (§2). The ramps and cut-offs are unchanged from v0, and both are still priors.
The cut-offs are: below 35 `FAIR`, 35 up to 60 `STRETCHED`, 60 or more `PREMIUM`.
A flat 20-day window (σ = 0) has z = 0. A zero ATR is refused, because no normalisation is possible.

`premium` is true only for `PREMIUM`, and `good_time_to_buy` is true only for `FAIR`. `STRETCHED` is neither: the stock is buyable, but a limit inside the zone is preferable.

## 5. Entry zone

- `high` is the fair ceiling: the highest price at or below `p` with a score under `fairBelow`, found by 60-step
  bisection and floored to the cent. If `p` itself scores `FAIR`, then `high = p`.
- `low` is `high − zoneWidthAtr × ATR14`. If the SMA50 lies inside that band, `low` is raised to the SMA50, keeping at
  least `minZoneWidthAtr × ATR` of width. The reason: buying below the 50-day average is buying a technical
  breakdown, not a bargain.
- `premium_pct` is `p / ceiling − 1`, and `pullback_pct` is `1 − ceiling / p`.

The zone is a **price** target, not a time target. It does not say the stock will get there. The replay's `fill_rate`
and `median_sessions_to_fill` show how often it did historically.

## 6. Counterfactual scoring (`replay.ts`)

For a decision at index `t` with zone top `L` and fill margin `ε` (`fillThroughBps`, default 10 bps):

| leg | entry | carry while waiting |
|---|---|---|
| buy now | `open[t+1]` | — |
| wait | the first `k ∈ [t+1, t+W]` with `open[k] ≤ L` (filled at the open) or `low[k] < L·(1−ε)` (filled at `L`) | SPY `close[t] → close[k−1]` |
| wait, unfilled, chase | `open[t+W+1]` | SPY `close[t] → close[t+W]` |
| wait, unfilled, skip | never; stays in SPY until `t+H` | SPY `close[t] → close[t+H]` |

Both legs are valued at `close[t+H]`. Defaults: `W = 20`, `H = 60`, and replays sample every fifth session.
`edge = r_wait − r_now`. The same function scores the historical replay, the per-ticker `history` in a snapshot, and
the live shadow log.

**Fills need a trade-through.** A touch (`low ≤ L`, which was v0's rule and is ε = 0 here) is a poor proxy for a real
fill (Lo, MacKinlay & Zhang 2002). Every summary therefore also reports `fill_sensitivity`: fill rate and `edge_chase`
at ε = 0, 10, 25 and 50 bps.

**Statistics.** Consecutive decisions overlap by about 55 of their 60 sessions, and decisions on the same day share
market shocks. So the headline `se_bps` / `t` come from **calendar-time blocks**: decisions are grouped into blocks of
87 calendar days (about 60 sessions), one mean is taken per block, and t is computed across the block means. For
comparison each `Stat` also carries the date-clustered SE, the i.i.d. SE and a 500-draw block bootstrap. Even the block
SE would be somewhat optimistic, because adjacent blocks still overlap through the 60-session horizon. So the headline
SE is the larger of the plain block SE and a lag-1 Newey-West estimate over calendar-adjacent blocks. Britten-Jones,
Neuberger & Nolte (2011) show that Hansen-Hodrick and Newey-West intervals on overlapping data under-cover badly at long
horizons. Their remedy, rewriting the problem as non-overlapping, is what the blocks approximate.

**Outputs, per verdict:**
- `edge_chase` and `edge_skip`, also split into filled and unfilled decisions.
- `timing_vs_window`: the fill's return minus the average return of buying at each open in the same wait window. A
  negative value means adverse selection.
- `excess_by_horizon`: buy-now excess over SPY at 5, 20, 60, 120 and 250 sessions.
- `excess_sector_by_horizon`: the same over the sector ETF, when one is known.
- `fill_sensitivity`.
- `wait_sensitivity`: fill rate and `edge_chase` for 5-, 10- and 20-session waits. The full-text review (§2) found
  short-term reversal in large caps lasts about 1–2 weeks at most, so a 20-session wait is longer than the evidence
  supports.

**Outputs, across all decisions:**
- `component_deciles`: buy-now excess by decile of each raw component.
- `component_correlations`: the five-by-five correlation matrix.
- `verdict_rate_by_year` and `verdict_rate_by_vix`: how often PREMIUM and STRETCHED fire.
- `preregistered`: the §7 predictions and whether the data agree with them.
- `promotion`: the §7 test.

## 7. Path to anything live

**Pre-registered predictions** (written 2026-11-29, before any v1 replay was run). The literature predicts:

- **P1:** PREMIUM's buy-now excess return at 60 sessions is **at least** FAIR's.
- **P2:** PREMIUM's `edge_chase` is **negative**.
- **P3:** skip does worse than chase.
- **P4:** fills are adversely selected (`timing_vs_window` < 0). This is the weakest prior of the four: Handa &
  Schwartz (1996) found no systematic adverse selection for shallow limits over 3 days, so a P4 failure would not
  contradict them.

- **P5 (pre-registered 2026-11-29, before any v1 replay):** waiting helps only in a narrow cell. Within PREMIUM
  decisions, `edge_chase` is **positive inside** the cell and **≤ 0 outside** it. A decision is in the cell when all
  four of these hold:
  1. **Extreme burst:** its `run5_atr` is in the top decile of all decisions in the summary.
  2. **High VIX:** the VIX close is in the top tercile of decisions with a VIX value.
  3. **No news in the burst window:**
     - In the shadow log: no earnings reaction in the last 5 sessions.
     - In a replay, which has no earnings dates, a proxy: no opening gap of 1.5 ATR or more in the last 5 sessions.
  4. **Sector-relative:** the 5-day return net of the sector ETF is positive.

  The cell comes from the verified full-text evidence (Gutierrez & Kelley, Nagel, Da, Liu & Schaumburg). It is
  registered as variant `v1-p5-cell`.

- **P6 (pre-registered 2026-11-29, after replay run #3 and before any placebo run):** the wait edge carries no timing
  information beyond the placebo. The wait edge is the difference-in-differences: PREMIUM's wait edge minus a
  **placebo** wait edge, both measured per calendar block and per day. P6 predicts that it is **≤ 0**.

  **The placebo.** The same 20-session limit mechanics are applied to FAIR decisions. The limit sits k ATRs below the
  price, for k ∈ {0.5, 1, 1.5, 2, 3, 4, 6}. The k values are weighted by the distribution of PREMIUM's own zone depths
  in ATRs (each depth snapped to the nearest k).

  **Why it exists.** Waiting money sits in SPY. In any period where SPY beats the average stock, every wait looks
  good. Run #3's test period showed that (FAIR −158 bps vs SPY). **This control was motivated by the test data**, which
  is why it is registered as its own variant (`v1-placebo-did`).

Every summary reports whether the data agree with each one. Promotion needs the data to *overturn* P1 and P2.

**Headline tests (2026-11-29, full-text follow-up).**
- **Daily series (Britten-Jones, Neuberger & Nolte 2011).** For each verdict and each fallback (chase, skip), the
  replay builds a daily calendar-time series:
  - each open decision contributes its daily *wait-arm minus buy-now* return;
  - each day's value is the average over the decisions open that day;
  - the headline t uses Newey-West errors with 5 lags on that series, and White errors are reported alongside.
  
  The 60-session block t stays as a cross-check.
- **The hurdle as a p-value.** `tHurdle()` is turned into its two-sided p-value. For the block cross-check that p is
  converted back to a t under t(n_blocks − 1), because with about 15 blocks t = 3 is only p ≈ 0.01. Every test also
  reports the minimum detectable effect: the hurdle times the SE.
- **Deflated Sharpe ratio (Bailey & López de Prado 2014)** on the daily PREMIUM chase series. The number of trials is
  every registered variant × 2 verdicts × 2 fallbacks × 3 wait lengths. PBO is deferred until about 20 synchronous
  variants exist.
- **Promotion** needs both the daily-series t and the block t to clear their hurdles, on train **and** test. Since P6
  it also needs the **placebo difference-in-differences** daily t to clear the hurdle: an edge that is just SPY beating
  the average stock does not count.
- **Diagnostics only:**
  - `edge_chase` and `edge_skip` at horizons W+5, 40 and 60 sessions;
  - edges and fill timing split by fill week (1, 2, 3–4);
  - PREMIUM's buy-now excess by horizon, reported as the headline measure of the winner side.

Nothing should read the shadow log to make a trade decision until all of the following hold:

1. **Replay.** A replay over the point-in-time S&P 500 universe (`--membership`) clears both of these on the
   held-out test period (`TEST_FROM` = 2023-01-01 in `src/variants.ts`; nothing may be tuned on data from that date
   on) **and** on the train period:
   - `PREMIUM.edge_chase` is positive, with a **block t ≥ `tHurdle()`**. The hurdle is at least 3 (Harvey, Liu & Zhu
     2016), raised to the Bonferroni bound once enough variants have been tried.
   - `PREMIUM.excess_now` is below `FAIR.excess_now`.

   `promotion.passes` in a summary reports this test.
2. **Variant registry.** Every variant replayed or shadow-logged is a row in `VARIANTS_TRIED`, added *before* it is
   run and never removed, so the hurdle counts everything that was looked at. Any parameter change bumps
   `PARAMS_VERSION`. A deflated-Sharpe or PBO check across variants is not implemented yet: it needs per-variant
   return series from at least a few registered variants.
3. **Live shadow log.** At least 60 scored `PREMIUM`/`STRETCHED` lines of the current `PARAMS_VERSION` agree in sign
   with the replay.
4. **Human decision.** A human decides to wire it in. The likely first use is capping the limit price on a new entry
   at the zone top, and only in the conditional case (§2): no recent news, high VIX. It would never block a buy.

**Survivorship.** The replay scores a name only on dates it was a member. A delisted name is included only if the
market-data source still serves its bars. The output's `coverage.no_bars` counts the ones it could not get, and
delisting returns are never included. This is a known, reported gap.

## 8. Context fields (shadow only) and what is still missing

Each snapshot carries a `context` block (`src/context.ts`) that is **never an input to the score**:
- the 5-day return, and the same net of SPY and of the stock's sector ETF (given with `sector_etf`);
- the largest one-day return over 21 sessions;
- the largest opening gap over 20 sessions, in ATRs;
- the 20-day average volume and its ratio to the 250-day average;
- given `earnings=YYYY-MM-DD[:bmo|amc]`, the reaction session, the sessions since it, and its gap in percent and ATRs.

The client adds the VIX close. Together these let the shadow log isolate the news, residual, VIX, turnover and spike
cases from §2.

### Opt-in extras (2026-11-29, `src/extras.ts`)

`?include=timeframes,flow,book` adds an `extras` block, also descriptive and never an input (AGENTS.md rule 8), registered
in `VARIANTS_TRIED` as `extras-descriptive` with zero arms because it states no hypothesis:
- `timeframes`: EMA20/EMA50/SMA50/SMA200/RSI14 on 1Hour, 1Day, 1Week and 1Month. The in-progress bar's close is the judged
  price (the same convention as §3). Weekly and monthly bars are aggregated from daily bars; monthly SMA200 needs 200
  months and is `null` on the IEX feed's history.
- `flow`: up and down volume by bar direction (5-minute bars: close above open; daily: close above prior close), a
  money-flow percentage, and a volume-at-price profile (point of control, 70% value area, volume above and below the
  price). These describe what has traded, not what is resting.
- `book`: the best bid and ask and their sizes. Alpaca has no depth of book for US stocks (crypto only), so resting
  orders beyond the top of the book are not available from this data source. On the IEX feed the quote is IEX's own book.

None of these has been tested for any link to later returns. Read them as context, not as signals.

Still missing:
- Intraday bars feed only the opt-in `extras`. ATR and the anchors are daily; only the price is live.
- Volume is from the configured feed. The free IEX feed is a small slice of consolidated volume, so only the ratio is
  comparable across stocks, not true turnover.
- No earnings dates of its own. The caller supplies them.

## 9. Registered studies (2026-11-29, written before any of them was run)

Source: a review of eight key papers read cover to cover (kept outside this repository). Everything below is
registered **before** the code that computes it exists. It is the only thing the next replay may report as a result;
anything else is descriptive. Train is 2017-08 to 2022-12, test is 2023-01 onward. **No design choice may be made
from test data.** All registered arms and splits are counted in `VARIANTS_TRIED` (field `arms`), and the t hurdle is
the larger of 3 and the Bonferroni bound over that total.

**Population for all studies.** Point-in-time S&P 500 names (`universe/`), decisions on every 5th session of the SPY
calendar (the same dates for every ticker, so cross-sections are comparable), anchors from completed bars only,
entry at the next open, everything valued at a common end date, SPY as the waiting asset.

### S-A: descriptive context fields (no hypothesis)
Added to the snapshot `context` (and so to every shadow line): the slow trend ratio `mad` (21-day average over
200-day average of closes), `ret21_pct`, `ret_2_6m_pct` (return from 126 to 21 sessions back), `dist_high_252_pct`,
`burst_net_atr` (5-day return net of the sector ETF, in ATRs of the stock), `month_end` (judged date within the last
3 weekdays of its month; holidays ignored), `dollar_volume_20d` and the existing volume ratio. Turnover proper needs
shares outstanding, which Alpaca does not serve: the volume ratio is the proxy, and that is a stated limitation.

### S-D: diagnostics (descriptive; predictions are what the papers imply, not promotion tests)
- **D1 placebo decomposition.** Every decision is run through one fixed wait: a limit 1 ATR below the close, 20
  sessions, chase on non-fill. The edge is split into SPY carry `(G-1)`, entry advantage `(F-S)` and the cross term
  `(G-1)(F-1)`, where G is SPY growth to the fill (or to the chase entry), F is the stock's gross return from the fill
  to the end date and S its gross return from the next open. Reported by verdict, period, VIX bucket and year.
  *Prediction:* carry is a positive share of the test-period edge and near zero in train; the entry advantage is
  similar across verdicts (the verdict has no timing information).
- **D2 Fama-MacBeth.** Per date, cross-sectional OLS of 60-session buy-now excess on z-scored regressors. Model 1: the
  five components. Model 2: model 1 plus `ret21`, `mad`, `ret_2_6m`, `dist_high_252`. Slopes averaged over dates,
  Newey-West t with 12 lags (60-session outcomes on 5-session spacing). *Prediction (AKS, Appendix B/D10):* the
  component slopes shrink toward zero and lose significance in model 2, while `ret21` carries a negative slope. If so,
  the gate is a repackaged short-term reversal signal.
- **D3 horizon split.** Decile tables of buy-now excess over sessions 1-5, 1-21 and 22-60, and a 3x3 double sort of
  `run5_atr` against `mad`. *Prediction:* the negative heat slope sits in sessions 1-21 and fades in 22-60; the best
  cell is high `mad` with low heat.

### S-C: option (c), the delay test (run once)
- **Event.** On each decision date, the top decile of `burst_net_atr` across the S&P 500 names with a value (at least
  50 names that date). The raw `run5_atr` decile is recorded as a second, descriptive event definition.
- **Arms.** Buy at the next open (`d0`), or after 1, 3, 5 or 10 sessions (`d1`, `d3`, `d5`, `d10`) with the money in
  SPY meanwhile and no limit price. All valued at `d0` entry + 60 sessions.
- **Headline.** `d5 - d0`, event decisions, **net of the placebo**: the same difference for decile 2-9 decisions on the
  same dates. Statistic: the daily calendar-time series of the net difference with Newey-West (5 lags), and a
  block-t cross-check.
- **Predictions.** `d5 - d0 > 0`; `d10 ≈ d5`; `d10` no better than `d5`. Larger for no-news bursts (news proxy: an
  opening gap of at least 1.5 ATR in the last 5 sessions) and for low volume ratio; near zero for month-end-free
  bursts; none of these splits is a promotion test.
- **Decision rule.** Promote the cell only if the headline net daily t reaches the hurdle in **both** train and test.
  If it fails in both periods the verdict is retired (option b, below).
- **Expected size (inference):** tens of bps, below the replay's 75-132 bps minimum detectable effect. A failure is
  the expected outcome, and a pass would need explaining before anyone believes it.

### S-E: entry mechanics of a caller's order rule (proxy population)
The service's caller may enter with a limit order a small fixed cap *above* the decision close, cancelled if unfilled
(the "status quo" rule, with cap `c` supplied by the caller). This study asks whether a limit at or *below* the close
does better. The caller's own details live with the caller; only the generic design is registered here.
- **Population caveat, stated up front.** A caller's real entries are selected by its own research, which this
  service cannot reconstruct historically. The population is therefore *all* point-in-time S&P 500 decisions.
  Research-driven entries are often news-driven, which is where the papers say limits do worst (Handa & Schwartz,
  Gutierrez & Kelley), so results are suggestive only; the news proxy split is the only handle on that.
- **Arms.** A (status quo): buy limit at close x (1 + c), one session, skip on non-fill (money stays in SPY). B: limit
  at the close, one session, skip. C: limit at close - k x ATR, k in {0.25, 0.5, 1}, resting N in {1, 3, 5}
  sessions, with chase and skip variants (18 arms). D: market at the next open (the reference every edge is
  measured against). SPY while waiting. For the replay `c` is 150 bps (`STATUS_QUO_CAP_BPS`), overridable with
  `--cap-bps`.
- **Headline.** `B - A` at 60 sessions, daily calendar-time series, Newey-West t, **and** t at least the hurdle in
  train and test. Every other arm, horizon (3, 20, 250) and split is descriptive.
- **Predictions (competing, from the papers).** Nagel: `B - A` and `C - A` are positive only in the top VIX tercile
  (terciles from train-period decision dates). Handa & Schwartz and Gutierrez & Kelley: `C - A` is negative where the
  news proxy is true. Medhat & Schmeling: high volume ratio names continue, so skipping them costs.
- **Measures (Handa & Schwartz Tables 1-6 analogues).** Fill rate; filled minus buy-now; unfilled minus buy-now;
  unconditional difference.
- **Decision rule.** Keep the status quo unless `B - A` (or the best pre-named arm in the top VIX tercile) clears the
  hurdle in train and test. Changing any caller's entry rule is that caller's decision.

### Amendments (written before the first run of S-D, S-C or S-E)
- **S-E decision rule.** The clause "or the best pre-named arm in the top VIX tercile" is **void**: no arm other than
  `B - A` was named, and one cannot be named after seeing results. Only `B - A` can change the recommendation.
- **S-E status-quo cap.** `c` is `STATUS_QUO_CAP_BPS` in `src/study.ts` (150 bps), hard-coded on the owner's explicit
  instruction. An earlier amendment, written before any run, had planned to read it from a CI secret instead;
  `--cap-bps` or `$STUDY_CAP_BPS` still override it. A run with no cap at all (an explicit `null` in code) leaves arm A
  and the `B - A` headline not computed, and the S-E decision is then "keep the status quo".
- **Decision rules are applied mechanically.** `src/study-report.ts` evaluates them from the output: a headline passes
  only if both its daily Newey-West t and its block t reach the hurdle, in train **and** test.
- **Tercile cut points** (VIX, relative volume) come from train-period decisions only.
- **Boundary rule for events.** The top group is `x >= p90`, the placebo group `p10 < x < p90`; the name exactly at
  `p10` belongs to neither.

### Amendment 2: contiguity rule (written after study run 1, before its replacement run)
- **What happened.** Study run 1 (commit f659289) produced a B - A daily series (6.8 bps/day) inconsistent with its
  block result (15 bps per decision). A data-quality report then showed 61 of 252,136 decisions with one-day paths of
  50% or more: **reused tickers** (CSRA, APC, FB, PARA, DD, ...), where the vendor serves an old company's bars joined to
  a new company's years later, so "60 bars ahead" crosses a gap of years and picks up a fake jump (+274% for CSRA).
- **What was read before this amendment.** Only the *train* section of run 1, plus its coverage. The test section was
  not read, so this decision cannot have been influenced by test results.
- **The rule.** A decision counts only if its lookback (up to 252 bars) and its forward 60-session window are
  contiguous on the SPY calendar (`src/contiguity.ts`); horizon-specific returns (120/250 sessions, the 250-session arm
  edges) need their own span to be contiguous. It applies to every arm, verdict and period alike.
- **What it supersedes.** Study run 1, and the earlier replays (runs #3 and #4, `docs/replays/`), which used the same
  index arithmetic. Their numbers are kept in the record but are not to be quoted; the replay and the study are
  rerun with the rule.
- **Remaining suspect prices.** Large one-day moves *inside* a contiguous series (a possible unadjusted split, a real
  event) are **not** removed. They stay in the primary numbers and are listed in `data_quality`; no winsorising.
  The digest flags their count.

### Option (b): retirement
If S-C's headline fails in both periods, retire the verdict (set `ENTRY_PREMIUM_DISABLED=1`, stop developing the
score). The service and the descriptive context fields stay, as a record of how stretched S&P 500 names behave.

### S-F: exploratory scan of indicators the gate does not use (written 2026-12-03, before it was run)
- **Why.** Scoring a caller's recorded entries as of their decision dates showed that most of the losing ones were FAIR,
  and that no gate component or context field separated losers from winners. This asks whether any *other* common technical
  indicator was already bearish on those losers.
- **What.** `src/scan.ts`: MACD histogram, ADX/DI, Aroon, Ichimoku cloud, Supertrend, 50/200 and 200-day-slope state, rate
  of change at 5/21/63/126 sessions, Stochastic, CCI, RSI slope, Bollinger %B and width, Donchian and 52-week position,
  distance below the 20-day high, ATR expansion, OBV slope, Chaikin money flow, MFI, up/down volume, volume trend, and
  relative strength against SPY. Each has one textbook bearish rule, fixed here and in the code before any result is seen.
- **Outcomes.** Loss = return below 0 over the next 20 sessions (entries with fewer than 20 sessions after them are left
  out), and a second pass on return to date. Excess return is against SPY over the same window.
- **Statistics.** For each rule: loss rate when flagged and when not, the share of losers it flagged, mean excess return,
  and a two-sided Fisher exact p; for each continuous reading: Spearman rho with excess return. A result counts as
  noteworthy only below the Bonferroni bar printed with the results (0.05 over every test made).
- **What it cannot show.** A small set of overlapping, correlated entries in one market regime. A pass would be a
  *hypothesis*, not a finding: it would need its own registered study on the full S&P 500 history with a held-out period.
  Nothing is tuned on these entries, no rule may be changed after seeing them, and no indicator enters the score, the
  verdict or the entry zone. The caller's entries and the scan output stay with the caller, not in this repo.
- **Decision rule.** Nothing is adopted from this scan. An indicator that clears the Bonferroni bar and agrees in both
  outcomes earns a registered replay (new `VARIANTS_TRIED` row) and no more.

### S-G: candidate signals from the literature, tested on the full universe (written 2026-12-03, before it was run)
- **Question.** Does any signal the gate does not use predict the next 20 sessions' excess return on S&P 500 names, in a
  training period and in the untouched test period? The gate's own score is run as a baseline row.
- **Data.** The point-in-time S&P 500 universe, daily bars only (Alpaca), the same contiguity rule as the other studies,
  decisions every 5th session from 2017, one decision per name per date. Train is before `TEST_FROM`, test from it.
  Signals use bars up to and including the decision day's close. Entry is the next session's open.
- **Signals (26, each a single number per decision, definitions in `src/signals.ts`, fixed here).** `hi52_near` (close over
  the 252-day high), `overnight_21` and `intraday_21` (sums of close-to-open and open-to-close log returns), `on_minus_id_63`,
  `beta_252`, `resid_rev_5` and `resid_rev_21` (sum of market-residual returns), `resid_mom_12_1`, `mom_12_1`,
  `id_value` and `mom_x_smooth` (information discreteness, Da, Gurun and Warachka), `ret5_x_relvol` (5-day return times
  relative volume), `tsmom_vs` (12-1 return over its own volatility), `eff_ratio_20` (Kaufman), `chop_14`,
  `variance_ratio_4` (Lo-MacKinlay; a stand-in for the Hurst exponent, not rescaled-range), `perm_entropy_60`,
  `avwap_dist_low252` and `avwap_dist_maxvol63` (anchored VWAP), `rsi2`, `connors_rsi`, `williams_vix_fix`,
  `amihud_21`, `vol_shock_5_250`, `skew_21`, `max_ret_21`, `idio_vol_63`, `sector_mom_63` and `stock_vs_sector_63`.
  `gate_score` is the baseline.
- **Outcomes.** Primary: excess return over SPY over the next 20 sessions from the next open. Secondary (reported, same
  hurdle arithmetic): the same over 60 sessions, and the triple-barrier label (+1 if the close-to-close path touches
  entry plus 2 ATR first, -1 if entry minus 2 ATR first, 0 if neither in 20 sessions; a bar touching both counts -1).
- **Statistic.** On each sample date with at least 50 names, the cross-sectional Spearman correlation (IC) of the signal
  with the outcome; the IC series' mean and Newey-West t (5 lags), per period. Also the top-quintile minus bottom-quintile
  mean outcome per date. Two-sided: the sign is reported, not assumed.
- **Counting.** 27 signal rows by 3 outcomes = 81 arms, registered in `VARIANTS_TRIED`; the hurdle is `tHurdle()` over all
  registered arms. Beyond that: Romano-Wolf stepdown adjusted p-values (moving-block bootstrap of the IC series, block 6,
  2000 draws) for the 27 primary rows, and the probability of backtest overfitting by combinatorially symmetric
  cross-validation (16 blocks, signals and their negatives as strategies) on the primary IC matrix.
- **Decision rule, applied mechanically.** A signal is a *candidate* only if its primary-outcome IC t reaches the hurdle
  with the same sign in train **and** test, and its Romano-Wolf adjusted p in the test period is below 0.05. A candidate
  earns a further registered study of how a caller would use it; it is not wired into anything. Everything else is
  reported as no detectable effect. No signal is tuned, re-signed or re-defined after seeing results.
- **Not tested here, and why.** Post-earnings drift and analyst revisions, options-implied signals and short interest need
  data this service does not have. A gradient-boosted joint model and regime models (HMM, change-point) need a modelling
  stack this repo does not carry; they are left for a later registered study.

### S-H: trend-state and drawdown signals (written 2026-12-04, before it was run)
- **Why.** A full read of the nine papers behind the next round of ideas (moving-average distance, drawdown and dip
  evidence, momentum-crash states, reversal, earnings-cycle effects) gave no ready signal for "this was a bad price", but
  two price-only families are cheap to test on the S-G machinery. Moving-average distance (Avramov, Kaplanski and
  Subrahmanyam) predicts *higher* returns for names far above their long average and the lowest for names far below it,
  which runs against reading distance above a short average as heat. The dip literature (Estrada; AQR "Hold the Dip")
  finds no reliable edge from buying drawdowns and frames dips as sitting against short-horizon trend.
- **Question.** Does any of four trend-state or drawdown signals predict the next 20 sessions' excess return on S&P 500
  names, in the training period and in the untouched test period? Same data, sample dates, contiguity rule, entry,
  outcomes, statistic and decision rule as S-G (all of that section applies unchanged).
- **Signals (4, definitions in `src/signals.ts` `signalsAtH`, fixed here).**
  - `mad_21_200`: mean close over the last 21 sessions over mean close over the last 200.
  - `pb_in_uptrend`: minus the 21-session log return, defined only where `mad_21_200` > 1 (NaN elsewhere, so the
    cross-section on a date is the names in an uptrend). A larger value is a deeper pullback inside an uptrend.
  - `dd_vn`: log of the close over the 252-session high, divided by the 63-session standard deviation of daily log returns
    times the square root of 21. A more negative value is a deeper drawdown in volatility units.
  - `dd_vn_negtrend`: `dd_vn`, defined only where the 252-session log return is negative (NaN elsewhere).
- **Predictions (stated before the run, from the papers; the test is two-sided).** All four ICs positive: a name above its
  long average does better (continuation), a deeper pullback inside an uptrend does better, and a deeper drawdown, most of
  all inside a negative trend, does worse. A signal that clears the rule with the opposite sign is reported with its sign
  as a hypothesis, not as support for the prediction.
- **Counting.** 4 signals by 3 outcomes = 12 new arms, registered in `VARIANTS_TRIED` (hurdle 3.58 over all registered
  arms). The gate score is re-run in the same suite as a baseline row and is not counted again. The Romano-Wolf stepdown
  and the CSCV overfitting probability are computed over this suite's five rows only, so they are weaker than S-G's and the
  registry hurdle carries the multiplicity across studies. The decision rule is S-G's: hurdle in train and test with one
  sign, Romano-Wolf adjusted p below 0.05 in test.
- **Overlap with S-G, stated honestly.** `hi52_near`, `mom_12_1`, `tsmom_vs` and the 21-day return components already
  cover parts of this ground and showed no detectable effect. These rows add the 200-day average, the state-conditioned
  cross-sections and the volatility-normalised depth, so a null here would be no surprise.
- **Not tested here.** The remaining hypotheses from the reading (market panic state, theme co-movement, earnings-cycle
  proxies, extreme one-week runs, explosive-price detection) each need their own registration; none is in this study.

### S-I: market-state, sector co-movement and explosive-price signals (written 2026-12-04, before it was run)
- **Why.** The same reading as S-H: momentum-crash states (Daniel and Moskowitz), crowding and its price-based proxies
  (Barroso, Edelen and Karehnke: realised volatility and return dispersion predicted crash risk, institutional crowding
  did not), the short-horizon run-up evidence (Gutierrez and Kelley) and explosive-price detection (Phillips, Shi and Yu).
  Each is a price-only construction that can be placed in the S-G machinery.
- **Question, data, sample, outcomes, statistic, decision rule.** Exactly S-G's, unchanged.
- **Signals (7, definitions in `src/signals.ts` `signalsAtI`, fixed here).**
  - `panic_beta`: the 126-session beta to SPY, defined only on dates when SPY's 252-session log return is negative (NaN
    otherwise, so only bear-state dates enter). The paper uses 24 months; 12 is used here because the 24-month lookback
    would cost two of the nine years of history.
  - `panic_loser`: minus the 12-1 month log return, defined only on the same bear-state dates. A higher value is a worse
    prior loser.
  - `sector_corr_63`: correlation of the name's daily log returns with its sector ETF's over 63 sessions.
  - `sector_corr_chg`: that correlation minus the same correlation over the 252 sessions ending 63 sessions earlier. A
    price-only stand-in for rising co-movement with a theme.
  - `sector_rv_21`: annualised 21-session standard deviation of the sector ETF's daily log returns (the same value for
    every name in a sector on a date, so it is a cross-sector signal).
  - `ret5_z_own`: the 5-session log return over the name's own 252-session daily standard deviation times the square root
    of 5.
  - `bsadf_252`: the backward-sup Dickey-Fuller t statistic of log closes (intercept, no lags): for end point t, the
    maximum over start points from t-251 to t-35 of the right-tail t on the autoregressive coefficient minus one. The
    statistic is used as a continuous signal, so no critical values (which the source paper leaves to simulation) are needed.
- **Predictions (from the papers; the test is two-sided).** `panic_beta` and `panic_loser` positive (in a bear state the
  high-beta, prior-loser names rebound); `sector_corr_chg` and `sector_rv_21` negative (rising co-movement and a volatile
  sector are the risk states); `ret5_z_own` negative (a short-run extreme gives some back); `bsadf_252` negative (an
  explosive run is the chase). `sector_corr_63` has no stated sign. An opposite-signed pass is a hypothesis, not support.
- **Counting.** 7 signals by 3 outcomes = 21 new arms in `VARIANTS_TRIED` (hurdle 3.62 over all registered arms). The
  gate-score baseline is not counted again. Romano-Wolf and CSCV are over this suite's eight rows only; the registry
  hurdle carries the multiplicity across studies. The two state-gated signals have a shorter date range (bear states
  only), so their power is lower and their results are reported with their date counts.
- **Not tested here.** Earnings-cycle proxies need an earnings calendar this service does not have and are left for a
  separate registration with a gap-and-volume proxy.

### S-J: sub-industry theme signals (written 2026-12-04, before it was run)
- **Why.** The per-name signals in S-G, S-H and S-I look at one name's own price. A caller's losing entries, scored only by
  where they were bought, did not separate on any of them, while a look at the same entries by group showed the outcomes
  piling up in one sub-industry. A per-name gate cannot see that. This asks whether the state of a name's *theme* (the
  other members of its sub-industry) predicts the name's next 20 sessions, which is the price-only counterpart of the
  co-movement and crowding ideas in the literature (Barroso, Edelen and Karehnke on price-based crowding proxies;
  industry momentum).
- **Question, data, sample, outcomes, statistic, decision rule.** Exactly S-G's, unchanged.
- **Theme basket (`src/theme.ts`).** The equal-weight index of the *other* members of the name's sub-industry: on each
  date, the mean daily log return of the peers that have one, requiring at least 3 peers; the name itself is excluded so
  its own move never feeds its signals. Sub-industries with fewer than 4 studied names have no basket and the name drops
  out of S-J. **Known biases, stated in advance:** the sub-industry labels are today's (committed constituents file) and
  are applied to the whole history, so a name is placed in a theme it may not have belonged to earlier, and names that
  left the index have no label and no basket. The peers are whichever studied names carry the label, including dates
  before they joined the index.
- **Signals (7, `signalsAtJ`, fixed here), all on the basket index `th`.**
  - `theme_mom_63`: `th[t]` over `th[t-63]` minus one.
  - `theme_dd_vn`: log of `th[t]` over its 252-session high, divided by the basket's 63-session standard deviation of daily
    log returns times the square root of 21.
  - `theme_ma_dist`: mean of the last 21 basket levels over the mean of the last 200.
  - `theme_corr_63`: correlation of the name's daily log returns with the basket's over 63 sessions.
  - `theme_corr_chg`: that correlation minus the same over the 252 sessions ending 63 sessions earlier.
  - `stock_vs_theme_63`: the name's 63-session simple return minus the basket's.
  - `theme_rv_21`: annualised 21-session standard deviation of the basket's daily log returns.
- **Predictions (from the literature; the test is two-sided).** `theme_mom_63` and `theme_ma_dist` positive (industry
  momentum continues); `theme_dd_vn` positive (a deeper theme drawdown is worse); `theme_corr_chg` and `theme_rv_21`
  negative (rising co-movement and a volatile theme are the risk states); `stock_vs_theme_63` negative (a name running ahead
  of its theme gives some back). `theme_corr_63` has no stated sign. An opposite-signed pass is a hypothesis, not support.
- **Counting.** 7 signals by 3 outcomes = 21 new arms in `VARIANTS_TRIED` (hurdle 3.65 over all registered arms). The
  gate-score baseline is not counted again. Romano-Wolf and CSCV are over this suite's eight rows only.
- **What a pass would and would not mean.** A pass would be a candidate for a registered study of how a caller could use a
  theme-level state, for example when sizing or timing entries across names in one theme. It would not be evidence about any
  one name's entry price.

### S-K: an earnings-cycle proxy (written 2026-12-04, before it was run)
- **Why.** The literature read for S-H to S-J also covers the earnings cycle: stocks with a strong run into an announcement
  tend to give some back after it (Linnainmaa and Zhang; extrapolative-beliefs evidence), and an earnings-day move that
  outruns the fundamental surprise partly reverses over months (Ben-Rephael, Hitzemann and Xiao). The surprise itself needs
  analyst estimates this service does not have, and there is no earnings calendar either, so this registers only the
  price-and-volume part, with an inferred event day.
- **Question, data, sample, outcomes, statistic, decision rule.** Exactly S-G's, unchanged.
- **Event proxy (`lastEvent` in `src/signals.ts`, fixed here).** An *event day* is a session whose opening gap from the
  prior close is at least 1 ATR (the prior day's ATR14) and whose volume is at least 2.5 times the mean of the prior 60
  sessions. The event used on decision day t is the most recent one in the 120 sessions up to and including t; none gives NaN
  for every S-K signal. **Known limits, stated in advance:** it misses announcements that move the price little, flags some
  non-earnings news, and an event older than 120 sessions is not seen, so the signals describe names with a recent big
  gap-and-volume event, not every name.
- **Signals (5, `signalsAtK`, fixed here).**
  - `sess_since_event`: sessions from the event day to t.
  - `event_gap_atr`: the event's opening gap in ATRs (signed).
  - `ret_since_event`: log return from the event day's close to t's close.
  - `runup_pre_window`: the 30-session log return to t, defined only when at least 50 sessions have passed since the event
    (the window in which the next announcement is expected; NaN otherwise).
  - `event_vol_ratio`: the event day's volume over its prior 60-session mean.
- **Predictions (from the papers; the test is two-sided).** `runup_pre_window` negative (a run into the expected announcement
  gives back); `event_gap_atr` and `ret_since_event` positive (drift continues after a move backed by news; the reversal in
  the paper applies only to the part of a move that outruns the surprise, which this proxy cannot isolate, so this is the
  weak prediction). `sess_since_event` and `event_vol_ratio` have no stated sign.
- **Counting.** 5 signals by 3 outcomes = 15 new arms in `VARIANTS_TRIED` (hurdle 3.67 over all registered arms). The
  gate-score baseline is not counted again. Romano-Wolf and CSCV are over this suite's six rows only. Because each signal
  exists only for names with a recent event, the cross-section on a date is smaller than in the other studies; a date with
  fewer than 50 names is skipped, as in S-G, and the digest reports the date counts.

### S-L: FINRA short sale volume (written 2026-12-04, before it was run)
- **Why.** Every study so far used past price. Short sellers are informed about near-term returns (Boehmer, Jones and Zhang;
  Diether, Lee and Werner), and FINRA publishes each day's short sale volume per symbol for free. Heavy shorting in a name
  is a forward-looking expectation held by other participants, not a function of its own price path. This is the first
  registered study of such a measure here.
- **Question, data, sample, outcomes, statistic, decision rule.** Exactly S-G's, unchanged.
- **Data (`src/finra.ts`, fixed here).** The daily files `FNSQshvol` and `FNYXshvol` (Nasdaq and NYSE trade reporting
  facilities) from `cdn.finra.org/equity/regsho/daily`, summed per symbol, class shares mapped (`BF/B` to `BF.B`). These two
  exist under one definition over the whole window; the consolidated file starts only in 2018-08. **Known limits, stated in
  advance:** off-exchange volume only, short volume includes market-maker hedging and is not short interest, and a day with
  no file (holiday) is simply missing. Symbols that never appear give NaN for every S-L signal.
- **Signals (4, `signalsAtL`, fixed here).** Short volume over total volume of the two venues, summed over a window:
  `svr_5` (last 5 sessions, at least 4 present), `svr_21` (last 21, at least 17), and `svr_abn_5`, `svr_abn_21`, each the
  window ratio minus the mean of that name's daily ratios over the 252 sessions ending just before the window, divided by their
  standard deviation (at least 200 days present).
- **Predictions (from the papers; the test is two-sided).** All four negative: heavy shorting precedes underperformance. The
  abnormal versions are the primary prediction, since the raw ratio differs structurally by name.
- **Counting.** 4 signals by 3 outcomes = 12 new arms in `VARIANTS_TRIED` (hurdle 3.68 over all registered arms). The
  gate-score baseline is not counted again. Romano-Wolf and CSCV are over this suite's five rows. The run fails loudly
  (note `INCOMPLETE`) if any file fetch is exhausted by retries, and must not be interpreted then.

### S-M: a replica of the TradingView Technicals rating (written 2026-12-04, before it was run)
- **Why.** A user reads a charting platform's Technicals panel (11 oscillators and 15 moving averages, each voting Buy, Neutral or
  Sell, rolled into Oscillators, Moving Averages and Summary ratings) and asks whether a Sell or Strong Sell there would have
  warned against the entries that lost money. The gate uses about 3 of those 26 indicators and does not vote. This tests the
  replicated rating directly, as a vote count.
- **Question, data, sample, outcomes, statistic, decision rule.** Exactly S-G's, unchanged (daily bars, decision date's close).
- **Replica (`src/tvrating.ts`, fixed here).** Oscillators: RSI(14), Stochastic %K(14,3,3), CCI(20), ADX(14), Awesome
  Oscillator, Momentum(10), MACD(12,26), Stochastic RSI Fast(3,3,14,14), Williams %R(14), Bull Bear Power, Ultimate
  Oscillator(7,14,28). Moving averages: EMA and SMA at 10, 20, 30, 50, 100, 200; Ichimoku base line(9,26,52,26); VWMA(20); Hull
  MA(9). Moving-average vote: price above the average buys, below sells. Oscillator votes follow the platform's published
  conventions (for example RSI buys below 30 and rising, sells above 70 and falling). Rating: mean vote; above 0.5 Strong
  buy, above 0.1 Buy, to -0.1 Neutral, to -0.5 Sell, below Strong sell.
- **Calibration, before any outcome was looked at.** The replica was checked against a screenshot of the panel for one name on
  2026-12-03 (daily): all 11 oscillator values and 13 of 15 moving averages matched to the cent (the EMA200 differed by 2.5
  because a 400-bar fetch has not converged, and fetches in the study have longer history). Two votes disagreed and the rules for
  Bull Bear Power and Ichimoku were changed (Elder's rule; Ichimoku votes only on a conversion/base cross, because the panel
  showed Neutral with price far below every Ichimoku line, so a level rule is wrong and the platform's exact rule is unpublished) so the panel
  tallies agree (Oscillators 1 sell, 9 neutral, 1 buy; Moving Averages 14 sell, 1 neutral, 0 buy; Summary 15, 10, 1).
  Calibration used only that panel, never returns.
- **Signals (4, `signalsAtM`).** `tv_sum` (Summary vote mean), `tv_osc`, `tv_ma`, and `tv_sum_chg5` (Summary now minus five
  sessions ago). Individual indicators are not tested here: registering all 26 would raise the hurdle for little gain.
  Weekly, monthly and intraday timeframes of the platform are not replicated.
- **Predictions.** The platform's reading implies positive IC (Buy ratings outperform) on all three outcomes. The momentum
  literature that found nothing for S-G to S-K suggests no edge, and bearish ratings after a fall can be followed by a rebound,
  so the test is two-sided. The rating-bucket table (Strong sell to Strong buy, mean excess return and share of 60-day losers,
  train and test) is descriptive and not a test.
- **Counting.** 4 signals by 3 outcomes = 12 new arms in `VARIANTS_TRIED`. The gate-score baseline is not counted again.

### Status after S-G to S-M (2026-12-04)
None of the registered follow-up studies produced a candidate under the rule in section 7. The score, the verdict and the
entry zone remain uncalibrated and unvalidated; no component has demonstrated entry-timing value. The closest result (S-L,
FINRA short sale volume: predicted sign in both periods, test |t| 2.59 against a hurdle of 3.68) is a hypothesis for a new
registered study, not a finding. Do not wire any verdict into a buy decision.

### S-N: a learned dip forecast as the limit price (LightGBM) (written 2026-12-23, before any model was fitted)
- **Question.** At a decision day's close, is a 20-session limit placed from a LightGBM forecast of the coming dip better
  than buying at the next open? And is it better than limits that carry no name-specific forecast?
- **Data.** Point-in-time S&P 500, Alpaca SIP daily bars (`adjustment=all`), 2016 on. Decisions every 5th SPY session,
  members only, contiguity rule, at least 60 prior bars.
- **Model.** Target: `(close[t] - lowest low over t+1..t+20) / ATR14`, floored at 0. ATR14 is the gate's own anchor.
  LightGBM quantile regression on price, volume, SPY and sector inputs known at the close of t
  (`research/ml-entry/features.py`). Settings are fixed in `research/ml-entry/model.py`; nothing is searched. Average of
  5 seeds. Limit = `close[t] - predicted depth x ATR14`.
- **Arms (3).** Quantile 0.50 is the primary. 0.25 (shallower) and 0.75 (deeper) are reported and cannot pass on their own.
- **Training.** Years 2019 to 2022 are each predicted by a model fitted on decisions whose 20-session window closed before
  that year. Everything from `TEST_FROM` on is predicted by one model fitted only on windows closed before `TEST_FROM`.
- **Controls, per quantile.** *Constant depth:* the training set's quantile of the same target, one number for every
  name, so it is volatility scaling alone. *Permuted depth:* the model's own depths shuffled across the names of the same
  decision date (seeded), so depth distribution and market timing are kept and only the name-specific part is removed.
- **Scoring.** `replay.ts` `scoreDecision`, 10 bps trade-through fills, chase at the next open if unfilled, 60-session
  horizon, money in SPY while waiting. The wait arm is charged 5 bps per decision for the SPY round trip in the
  against-buy-now comparison only. Statistic: the daily calendar-time paired series, Newey-West t.
- **Pass rule (primary arm).** In the test period all three mean differences (model minus buy-now, minus constant depth,
  minus permuted depth) are positive with t at or above the hurdle from `tHurdle()`, and all three are positive in
  2019 to 2022. Anything else is a fail.
- **Reported either way.** Fill rates, mean depth, pinball loss of the model against the constant, results by year, the
  skip variant, and input importance. A better pinball loss with no edge is a fail.
- **What a pass would mean.** A lead only: the test period has been read by many earlier studies here. Next would be
  forward shadow logging. Nothing is wired into the score, verdict or entry zone by this study.
- **Result (2026-12-23).** Fail. `docs/replays/2026-12-23-signals-n.md`.

### S-O: a learned entry ranking (LightGBM) (written 2026-12-23, after S-N, before this model was fitted)
- **Question.** Do the entries a LightGBM model ranks highest go on to beat the other entries of the same date?
- **Data, inputs, settings, folds.** As S-N (same decisions, `features.py`, tree settings, 5 seeds, years 2019 to 2022 walk
  forward, one model for everything from `TEST_FROM`), except that training windows must have closed 60 sessions ahead
  and the objective is squared error. No input or setting was changed after seeing S-N.
- **Target (1 arm).** The decision's percentile rank, within its date, of `scoreDecision` excess over SPY at 60 sessions.
- **Selection.** On each date, the top 30% of predictions ("picks") against the other 70%.
- **Controls.** *Volatility:* the top 30% by ATR14 / close. *Shuffled:* the same model trained on targets shuffled within
  each date.
- **Statistic.** Daily calendar-time series: each day, the mean daily return of the open picks (bought at the next open,
  held 60 sessions) minus that of the open non-picks; Newey-West t.
- **Pass rule.** In the test period all three are positive with t at or above `tHurdle()`: picks minus non-picks, and that
  series minus the same series for each control. All three are positive in 2019 to 2022, and in both periods the picks'
  mean 60-session excess over SPY, less 5 bps, is above zero. Anything else is a fail.
- **Reported either way.** Mean excess and loss rate of picks and non-picks, excess by prediction decile, mean within-date
  rank correlation, results by year, input importance.
- **Limits.** A decision needs 60 later bars, so names that stop trading inside the window are missing. A pass would be a
  lead for forward shadow logging only.
- **Result (2026-12-23).** Fail. `docs/replays/2026-12-23-signals-o.md`.

### S-P: sell into SPY, or keep holding (written 2026-12-23, after S-N and S-O, before any outcome was computed)
- **Question.** At a weekly check on a held name, does selling at the next open and holding SPY instead beat keeping it
  for the next 20 sessions?
- **Population.** Every point-in-time member on every 5th SPY session, as if held. Contiguity rule, at least 60 prior
  bars, 20 later bars.
- **Sell rules (3 arms).** *Model:* the 20% of each date with the lowest LightGBM predicted rank of 20-session excess
  over SPY (`scoreDecision` excess; inputs, settings, seeds, folds as S-O with a 20-session purge). *Trailing stop:* close
  below the highest close of the last 60 sessions minus 3 ATR14. *Trend:* close below the 200-day average.
- **Controls for the model.** The same 20% share chosen by highest ATR14 / close, and by the model trained on targets
  shuffled within date.
- **Statistics.** Daily calendar-time series over each decision's next 20 sessions, Newey-West t. *Gain:* SPY minus the
  stock over the flagged names, less 10 bps a sale. *Separation:* mean stock return of the names not flagged minus that
  of the flagged names.
- **Pass rule (each arm judged alone).** In the test period gain and separation are positive with t at or above
  `tHurdle()`, and both are positive in 2019 to 2022. The model must also beat both controls' separation with t at or
  above the hurdle in the test period and be above them in 2019 to 2022.
- **Limits.** A name whose bars stop within 20 sessions is missing, so collapses and takeovers that end trading are
  under-counted; tax and the holder's own entry price are not modelled.
- **Result (2026-12-23).** All three fail. `docs/replays/2026-12-23-signals-p.md`.

### S-Q: the price reaction to an earnings release (written 2026-12-23, before any filing was joined to a return)
- **Question.** Do members with the strongest reaction to their results go on to beat the average member (entry), and do
  those with the weakest go on to lag it (exit)?
- **Events.** SEC 8-K (not 8-K/A) with item 2.02, from EDGAR's acceptance time; the first per company in any 45 days;
  the company a point-in-time member on the reaction session. Delisted companies are mapped to their SEC id by name.
- **Reaction session R.** Accepted before 16:00 New York time on a session: that session (09:30 to 16:00 is flagged and
  kept). At or after 16:00, or on a non-session day: the next session.
- **Signal.** Stock return from the close of R-1 to the close of R+1, minus the average member's over the same days.
  Top (entry) and bottom (exit) fifth are cut at the 80th and 20th percentile of all reactions in the previous calendar
  quarter.
- **Trade and scoring.** Decision at the close of R+1, in at the next open (the research report said "buy at the close of
  the day after"; the next open is this repo's convention and is what can be acted on). `replay.ts` `scoreDecision` with
  an equal-weight index of the current members as the benchmark. Horizon 60 sessions is primary, 20 is reported.
- **Costs.** 20 bps a round trip, charged on the first day, in both arms.
- **Statistic.** Daily calendar-time series over the open events (entry: stock minus index; exit: index minus stock),
  Newey-West t. A second t across calendar quarters of entry is reported.
- **Arms (2)**: entry and exit, each judged alone. **Pass:** at 60 sessions the test period's mean is positive with t at or
  above `tHurdle()`, and the mean in 2016 to 2022 is positive. Anything else is a fail.
- **Reported either way.** Events per year, coverage of members, results by fifth and by year, pre-market / after-close
  split, and the share of events with no filing found.
- **Limits.** The release can reach the market before the 8-K is accepted; a press release without a timely 8-K is missed;
  companies with no SEC match are missing.
- **Result (2026-12-23).** Both fail. `docs/replays/2026-12-23-signals-q.md`.
