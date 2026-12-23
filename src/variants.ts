// Every variant of the indicator or its evaluation that has been replayed or shadow-logged (design.md §7, "count every
// variant tried"). Append-only: add a row BEFORE replaying a new variant, never remove one, so the multiple-testing
// hurdle below always reflects everything that was looked at.
export interface Variant {
  id: string;
  date: string;
  note: string;
  /** How many arms and registered splits this entry stands for (default 1); the hurdle counts them all. */
  arms?: number;
}

/** Total registered arms and splits: what the multiple-testing hurdle is computed over. */
export const totalArms = (vs: readonly Variant[] = VARIANTS_TRIED) => vs.reduce((a, v) => a + (v.arms ?? 1), 0);

export const VARIANTS_TRIED: readonly Variant[] = [
  { id: "v0-uncalibrated", date: "2026-11-27", note: "five ramps, weights 0.30/0.20/0.20/0.15/0.15, cut-offs 35/60, touch fills" },
  { id: "v1-uncalibrated", date: "2026-11-29", note: "moving-average components down-weighted: 0.10/0.10/0.25/0.25/0.30; trade-through fills (10 bps)" },
  { id: "v1-wait-5-10", date: "2026-11-29", note: "evaluation only: wait-length sensitivity at 5 and 10 sessions beside the 20-session default (full-text review: reversal lasts ~1-2 weeks)" },
  { id: "v1-p5-cell", date: "2026-11-29", note: "P5 conditional cell: top-decile run5_atr AND top-tercile VIX AND no news in 5 sessions AND sector-relative 5-day return > 0" },
  { id: "v1-placebo-did", date: "2026-11-29", note: "P6 placebo control: PREMIUM wait edge minus the same wait on FAIR decisions at matched ATR depth; motivated by run #3's test-period SPY drag" },
  { id: "data-contiguity", date: "2026-11-29", note: "Amendment 2: drop decisions whose lookback or 60-session window is not contiguous on the SPY calendar (reused tickers); a data fix, applied to every arm, not a hypothesis", arms: 0 },
  { id: "s-a-context", date: "2026-11-29", note: "S-A: descriptive context fields (mad, ret21, ret_2_6m, dist_high_252, burst_net_atr, month_end, dollar volume); no hypothesis", arms: 0 },
  { id: "s-d-diagnostics", date: "2026-11-29", note: "S-D: placebo decomposition (3 parts), Fama-MacBeth (2 models), horizon split (3 horizons) and a 3x3 double sort", arms: 8 },
  { id: "s-c-delay", date: "2026-11-29", note: "S-C: option (c). Delays d1/d3/d5/d10 vs d0 on the top sector-net-burst decile with placebo deciles 2-9; headline d5-d0; plus 8 descriptive splits", arms: 12 },
  { id: "s-e-entry", date: "2026-11-29", note: "S-E: entry mechanics of a caller's order rule on a proxy population. Arms A, B, C (3 depths x 3 windows x chase/skip = 18), D; headline B-A at 60 sessions; plus VIX-tercile and news-proxy splits", arms: 28 },
  { id: "extras-descriptive", date: "2026-11-29", note: "opt-in descriptive extras (multi-timeframe EMA/SMA/RSI, volume pressure and profile, top of book); never scored, no hypothesis", arms: 0 },
  { id: "s-f-loser-scan", date: "2026-12-03", note: "S-F: exploratory scan of ~30 indicators the gate does not use, against a caller's losing entries (loss vs a fixed bearish rule, Fisher + Spearman, Bonferroni bar). Hypothesis generation only; nothing is tuned and nothing feeds the score", arms: 0 },
  { id: "s-g-signals", date: "2026-12-03", note: "S-G: 26 literature signals plus the gate score baseline, each against 3 outcomes (20-session excess, 60-session excess, triple-barrier label); Romano-Wolf and CSCV reported on top", arms: 81 },
  { id: "s-h-trend-drawdown", date: "2026-12-04", note: "S-H: 4 trend-state and drawdown signals (MA21/MA200, pullback inside an uptrend, volatility-normalised drawdown from the 252-day high, the same inside a negative 12-month trend), each against the same 3 outcomes; the gate score is re-run as a baseline row and not counted again", arms: 12 },
  { id: "s-i-state-comovement", date: "2026-12-04", note: "S-I: 7 market-state, sector co-movement and explosive-price signals (panic-state beta and loser rank, sector correlation level and change, sector realised volatility, 5-day run against the name's own history, BSADF statistic), each against the same 3 outcomes; the gate score is re-run as a baseline and not counted again", arms: 21 },
  { id: "s-j-theme-basket", date: "2026-12-04", note: "S-J: 7 signals on a sub-industry peer basket (momentum, drawdown in volatility units, distance from the 200-day average, correlation level and change, stock against basket, basket volatility), each against the same 3 outcomes; the gate score is re-run as a baseline and not counted again", arms: 21 },
  { id: "s-k-earnings-proxy", date: "2026-12-04", note: "S-K: 5 earnings-cycle signals from a gap-and-volume event proxy (sessions since the last event, event gap in ATRs, return since the event, run-up inside the expected pre-announcement window, event volume ratio), each against the same 3 outcomes; the gate score is re-run as a baseline and not counted again", arms: 15 },
  { id: "s-l-short-volume", date: "2026-12-04", note: "S-L: 4 short sale volume ratio signals (5- and 21-session ratio of off-exchange short volume to total, and each as a z-score against the name's own prior 252 sessions), each against the same 3 outcomes; the gate score is re-run as a baseline and not counted again", arms: 12 },
  { id: "s-m-tradingview-technicals", date: "2026-12-04", note: "S-M: 4 signals from a replica of the TradingView Technicals rating on daily bars (summary, oscillators and moving-average vote averages, and the 5-session change of the summary), each against the same 3 outcomes; the gate score is re-run as a baseline and not counted again", arms: 12 },
  { id: "s-n-dip-forecast", date: "2026-12-23", note: "S-N: LightGBM quantile forecast of the 20-session dip as the limit price, quantiles 0.25 / 0.50 (primary) / 0.75, against buy-now, a constant-depth limit and the same depths permuted across names", arms: 3 },
  { id: "s-o-entry-ranking", date: "2026-12-23", note: "S-O: LightGBM ranking of entries by 60-session excess return over SPY, top 30% of each date against the rest, with volatility-only and shuffled-target controls", arms: 1 },
  { id: "s-p-exit-rules", date: "2026-12-23", note: "S-P: weekly sell-into-SPY rules on held members (LightGBM bottom 20%, 3-ATR trailing stop, below the 200-day average), 20 sessions, with volatility and shuffled-target controls", arms: 3 },
  { id: "s-q-earnings-reaction", date: "2026-12-23", note: "S-Q: 3-session member-relative reaction to an 8-K item 2.02 filing, top fifth as an entry and bottom fifth as an exit against the average member", arms: 2 },
];

/** Untouched test period: replays report it separately; nothing may be tuned on it (design.md §7). */
export const TEST_FROM = "2023-01-01";

/** Inverse standard normal CDF (Acklam's rational approximation, |error| < 1.2e-9). */
export function normInv(p: number): number {
  if (!(p > 0 && p < 1)) throw new Error("p must be in (0, 1)");
  const a = [-39.69683028665376, 220.9460984245205, -275.9285104469687, 138.357751867269, -30.66479806614716, 2.506628277459239];
  const b = [-54.47609879822406, 161.5858368580409, -155.6989798598866, 66.80131188771972, -13.28068155288572];
  const c = [-0.007784894002430293, -0.3223964580411365, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [0.007784695709041462, 0.3224671290700398, 2.445134137142996, 3.754408661907416];
  const lo = 0.02425;
  if (p < lo) {
    const q = Math.sqrt(-2 * Math.log(p));
    return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  }
  if (p > 1 - lo) return -normInv(1 - p);
  const q = p - 0.5;
  const r = q * q;
  return ((((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q) /
    (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
}

/**
 * The t-stat a promotion needs: at least 3 (Harvey, Liu & Zhu 2016), raised to the Bonferroni two-sided 5% bound when
 * enough variants have been tried to exceed it.
 */
export function tHurdle(variantsTried = totalArms()): number {
  const bonf = normInv(1 - 0.025 / Math.max(1, variantsTried));
  return Math.round(Math.max(3, bonf) * 100) / 100;
}
