# Entry-premium indicator — design

_Status: shadow, `v0-uncalibrated`, 2026-11-27._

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

For a decision at index `t` with zone top `L`:

| leg | entry | carry while waiting |
|---|---|---|
| buy now | `open[t+1]` | — |
| wait | first `k ∈ [t+1, t+W]` with `low[k] ≤ L`, at `min(open[k], L)` | SPY `close[t] → close[k−1]` |
| wait, unfilled, chase | `open[t+W+1]` | SPY `close[t] → close[t+W]` |
| wait, unfilled, skip | never; stays in SPY to `t+H` | SPY `close[t] → close[t+H]` |

Both legs are valued at `close[t+H]`. Defaults: `W = 20`, `H = 60`, and replays sample every fifth session.
`edge = r_wait − r_now`. The same function scores the historical replay, the per-ticker `history` in a snapshot, and the
live shadow log, so all three answer the same question in the same way.

## 7. Path to anything live

Nothing should read the shadow log to make a trade decision until all of the following hold:

1. A multi-name replay over a broad universe (at least 8 years) shows `PREMIUM.edge_chase` > 0 with t > 2 **and**
   `PREMIUM.excess_now` below `FAIR.excess_now`, on both a train and a test split. Any parameter change bumps
   `PARAMS_VERSION`.
2. The live shadow log has at least 60 scored `PREMIUM`/`STRETCHED` lines agreeing in sign with the replay.
3. A human decides to wire it in. The likely first use is capping the limit price on a new entry at the zone top,
   not blocking the buy.

## 8. Not in v0

- No intraday bars. ATR and anchors are daily, and only the price is live.
- No earnings-gap awareness. A post-earnings gap will read `PREMIUM`, which may or may not be right.
- No sector or market-relative stretch. The whole market being stretched is the risk gate's job.
