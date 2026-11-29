// Calendar-time statistics for the headline tests (design.md §7, "Headline tests").
//
// The daily series follows Britten-Jones, Neuberger & Nolte (2011): instead of overlapping 60-session outcomes, each open
// decision contributes its DAILY paired return (wait arm minus buy-now arm) on each day it is open, and each calendar day
// is the average over the decisions open that day. That series has little overlap left, so White and short-lag
// Newey-West errors on its mean are close to valid; it is also the per-period return series a deflated Sharpe ratio
// (Bailey & López de Prado 2014) needs.
import { normInv, tHurdle, VARIANTS_TRIED } from "./variants.ts";

/** A decision's daily paired-return path: values[j] belongs to dates[offset + j]. `dates` is shared per ticker. */
export interface DailyPath {
  dates: readonly string[];
  offset: number;
  values: Float32Array;
}

/** Newey-West lag for the daily series (a week of trading days). */
export const NW_LAG = 5;
/** Trials behind the deflated Sharpe: registered variants x 2 verdicts x 2 fallbacks x 3 wait lengths. */
export const trialsForDsr = () => VARIANTS_TRIED.length * 2 * 2 * 3;

/** Average the paths into one value per calendar day, ascending by date. */
export function dailySeries(paths: DailyPath[]): { dates: string[]; values: number[] } {
  const acc = new Map<string, { s: number; n: number }>();
  for (const p of paths) {
    for (let j = 0; j < p.values.length; j++) {
      const d = p.dates[p.offset + j];
      if (d === undefined) continue;
      const v = p.values[j];
      if (!Number.isFinite(v)) continue;
      const a = acc.get(d);
      if (a) {
        a.s += v;
        a.n++;
      } else acc.set(d, { s: v, n: 1 });
    }
  }
  const dates = [...acc.keys()].sort();
  return { dates, values: dates.map((d) => acc.get(d)!.s / acc.get(d)!.n) };
}

/** Standard normal CDF (Abramowitz-Stegun 7.1.26 erf, |error| < 1.5e-7). */
export function normCdf(x: number): number {
  const t = 1 / (1 + 0.3275911 * (Math.abs(x) / Math.SQRT2));
  const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-(x * x) / 2);
  return x >= 0 ? (1 + y) / 2 : (1 - y) / 2;
}

/**
 * Student-t quantile by Hill's (1970) expansion around the normal quantile. Accurate to ~1e-3 for df >= 5; below that
 * it understates, so callers treat df < 5 as "not enough blocks" anyway.
 */
export function tQuantile(p: number, df: number): number {
  const z = normInv(p);
  if (!Number.isFinite(df) || df > 1e6) return z;
  const z3 = z ** 3, z5 = z ** 5, z7 = z ** 7, z9 = z ** 9;
  return z + (z3 + z) / (4 * df) + (5 * z5 + 16 * z3 + 3 * z) / (96 * df ** 2)
    + (3 * z7 + 19 * z5 + 17 * z3 - 15 * z) / (384 * df ** 3)
    + (79 * z9 + 776 * z7 + 1482 * z5 - 1920 * z3 - 945 * z) / (92160 * df ** 4);
}

/** Two-sided p-value implied by tHurdle() under the normal distribution. */
export const hurdleP = (h = tHurdle()) => 2 * (1 - normCdf(h));

/** The t a test with `df` degrees of freedom needs to match the hurdle's p-value (design.md §7, E2). */
export const tRequired = (df: number, h = tHurdle()) => (df >= 1 ? tQuantile(1 - hurdleP(h) / 2, df) : Infinity);

export interface DailyStat {
  n_days: number;
  /** Mean daily paired return, in bps per day. */
  mean_bps_day: number | null;
  /** SE of that mean: White (heteroskedasticity-robust; for a mean it is the plain SE) and Newey-West with NW_LAG lags. */
  se_white_bps_day: number | null;
  se_nw_bps_day: number | null;
  t_white: number | null;
  /** Headline t (Newey-West). */
  t_nw: number | null;
  /** Annualised Sharpe of the paired series (sqrt 252). */
  sharpe_ann: number | null;
  skew: number | null;
  /** Kurtosis (not excess). */
  kurtosis: number | null;
  /** Minimum detectable effect at the hurdle: tHurdle() x the Newey-West SE, bps per day. */
  mde_bps_day: number | null;
  /** Deflated Sharpe ratio: probability the true Sharpe exceeds the best expected from trialsForDsr() null trials. */
  dsr: number | null;
  dsr_trials: number;
}

const r2 = (x: number) => Math.round(x * 100) / 100;
const r4 = (x: number) => Math.round(x * 1e4) / 1e4;

export function dailyStat(values: number[], hurdle = tHurdle(), trials = trialsForDsr()): DailyStat {
  const n = values.length;
  const out: DailyStat = {
    n_days: n, mean_bps_day: null, se_white_bps_day: null, se_nw_bps_day: null, t_white: null, t_nw: null,
    sharpe_ann: null, skew: null, kurtosis: null, mde_bps_day: null, dsr: null, dsr_trials: trials,
  };
  if (n === 0) return out;
  const m = values.reduce((a, b) => a + b, 0) / n;
  out.mean_bps_day = r2(m * 1e4);
  if (n < 3) return out;
  const e = values.map((v) => v - m);
  const g = (k: number) => {
    let s = 0;
    for (let i = k; i < n; i++) s += e[i] * e[i - k];
    return s / n;
  };
  const g0 = g(0);
  if (!(g0 > 0)) return out;
  const seWhite = Math.sqrt(g0 / n * (n / (n - 1)));
  let lr = g0;
  for (let k = 1; k <= Math.min(NW_LAG, n - 1); k++) lr += 2 * (1 - k / (NW_LAG + 1)) * g(k);
  const seNw = Math.sqrt(Math.max(lr, 0) / n * (n / (n - 1)));
  out.se_white_bps_day = r2(seWhite * 1e4);
  out.se_nw_bps_day = r2(seNw * 1e4);
  out.t_white = r2(m / seWhite);
  out.t_nw = seNw > 0 ? r2(m / seNw) : null;
  out.mde_bps_day = r2(hurdle * seNw * 1e4);
  const sd = Math.sqrt(g0 * n / (n - 1));
  const sr = m / sd; // per-day Sharpe
  out.sharpe_ann = r2(sr * Math.sqrt(252));
  const skew = e.reduce((a, x) => a + x ** 3, 0) / n / g0 ** 1.5;
  const kurt = e.reduce((a, x) => a + x ** 4, 0) / n / g0 ** 2;
  out.skew = r2(skew);
  out.kurtosis = r2(kurt);
  out.dsr = r4(deflatedSharpe(sr, n, skew, kurt, trials));
  return out;
}

/**
 * Deflated Sharpe ratio (Bailey & López de Prado 2014, eq. 2): Φ((SR − SR0)·√(T−1) / √(1 − γ3·SR + (γ4−1)/4·SR²)), with
 * SR0 the expected maximum of `trials` null Sharpe ratios. The cross-trial variance of SR is approximated by its null
 * sampling variance 1/T (the trials are not all run in one replay), which is stated in the design doc.
 */
export function deflatedSharpe(sr: number, T: number, skew: number, kurt: number, trials: number): number {
  const euler = 0.5772156649;
  const N = Math.max(2, trials);
  const sr0 = Math.sqrt(1 / T) * ((1 - euler) * normInv(1 - 1 / N) + euler * normInv(1 - 1 / (N * Math.E)));
  const denom = Math.sqrt(Math.max(1e-12, 1 - skew * sr + ((kurt - 1) / 4) * sr * sr));
  return normCdf(((sr - sr0) * Math.sqrt(T - 1)) / denom);
}
