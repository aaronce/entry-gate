// Statistics helpers for the registered studies (design.md §9): least squares, Fama-MacBeth, quantiles, Newey-West.
import { tQuantile } from "./calendar.ts";

/** Solve A x = b by Gaussian elimination with partial pivoting; null when singular. */
export function solveLinear(A: number[][], b: number[]): number[] | null {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[piv][c])) piv = r;
    if (Math.abs(M[piv][c]) < 1e-12) return null;
    [M[c], M[piv]] = [M[piv], M[c]];
    for (let r = c + 1; r < n; r++) {
      const f = M[r][c] / M[c][c];
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  const x = new Array<number>(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let s = M[r][n];
    for (let k = r + 1; k < n; k++) s -= M[r][k] * x[k];
    x[r] = s / M[r][r];
  }
  return x;
}

/** OLS with an intercept. Returns [intercept, ...slopes], or null (too few rows or a singular design). */
export function ols(X: number[][], y: number[]): number[] | null {
  const n = y.length;
  const k = X[0]?.length ?? 0;
  if (n < k + 3) return null;
  const p = k + 1;
  const A = Array.from({ length: p }, () => new Array<number>(p).fill(0));
  const b = new Array<number>(p).fill(0);
  for (let i = 0; i < n; i++) {
    const row = [1, ...X[i]];
    for (let a = 0; a < p; a++) {
      b[a] += row[a] * y[i];
      for (let c = 0; c < p; c++) A[a][c] += row[a] * row[c];
    }
  }
  return solveLinear(A, b);
}

export const mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length;

/** Cross-sectional z-score (population sd); zero-variance columns become zeros. */
export function zscore(v: number[]): number[] {
  const m = mean(v);
  const sd = Math.sqrt(v.reduce((a, x) => a + (x - m) ** 2, 0) / v.length);
  return sd > 0 ? v.map((x) => (x - m) / sd) : v.map(() => 0);
}

/** Newey-West t of the mean of `v` with Bartlett weights up to `lag`. */
export function nwMean(v: number[], lag: number): { mean: number; se: number; t: number | null; n: number } {
  const n = v.length;
  if (n < 3) return { mean: n ? mean(v) : NaN, se: NaN, t: null, n };
  const m = mean(v);
  const e = v.map((x) => x - m);
  let lr = e.reduce((a, x) => a + x * x, 0) / n;
  for (let k = 1; k <= Math.min(lag, n - 1); k++) {
    let g = 0;
    for (let i = k; i < n; i++) g += e[i] * e[i - k];
    lr += 2 * (1 - k / (lag + 1)) * (g / n);
  }
  const se = Math.sqrt(Math.max(lr, 0) / n);
  return { mean: m, se, t: se > 0 ? m / se : null, n };
}

export interface FmResult {
  names: string[];
  n_dates: number;
  mean_rows: number;
  /** Per regressor: mean slope (in units of the dependent per 1 sd of the regressor), Newey-West t. */
  slopes: { name: string; mean: number; t: number | null }[];
  mean_r2: number | null;
}

/**
 * Fama-MacBeth: per date, OLS of `y` on z-scored regressors; slopes averaged over dates with Newey-West errors.
 * Rows with any non-finite value are dropped; dates with fewer than `minRows` rows are skipped.
 */
export function famaMacBeth(
  rows: { date: string; y: number; x: number[] }[], names: string[], opts: { minRows?: number; lag?: number } = {},
): FmResult {
  const minRows = opts.minRows ?? 30;
  const lag = opts.lag ?? 12;
  const byDate = new Map<string, { y: number; x: number[] }[]>();
  for (const r of rows) {
    if (!Number.isFinite(r.y) || r.x.some((v) => !Number.isFinite(v))) continue;
    if (!byDate.has(r.date)) byDate.set(r.date, []);
    byDate.get(r.date)!.push(r);
  }
  const dates = [...byDate.keys()].sort();
  const slopes: number[][] = names.map(() => []);
  const r2s: number[] = [];
  let rowSum = 0;
  for (const d of dates) {
    const g = byDate.get(d)!;
    if (g.length < minRows) continue;
    const Z = names.map((_, j) => zscore(g.map((r) => r.x[j])));
    const X = g.map((_, i) => Z.map((col) => col[i]));
    const y = g.map((r) => r.y);
    const beta = ols(X, y);
    if (!beta) continue;
    rowSum += g.length;
    beta.slice(1).forEach((b, j) => slopes[j].push(b));
    const my = mean(y);
    const sst = y.reduce((a, v) => a + (v - my) ** 2, 0);
    const sse = y.reduce((a, v, i) => a + (v - beta[0] - X[i].reduce((s, xv, j) => s + xv * beta[j + 1], 0)) ** 2, 0);
    if (sst > 0) r2s.push(1 - sse / sst);
  }
  const n = slopes[0]?.length ?? 0;
  return {
    names,
    n_dates: n,
    mean_rows: n ? Math.round(rowSum / n) : 0,
    slopes: names.map((name, j) => {
      const s = nwMean(slopes[j], lag);
      return { name, mean: s.mean, t: s.t === null ? null : Math.round(s.t * 100) / 100 };
    }),
    mean_r2: r2s.length ? Math.round(mean(r2s) * 1e4) / 1e4 : null,
  };
}

/** q-quantile (0..1) of the finite values, or null. */
export function quantile(xs: number[], q: number): number | null {
  const v = xs.filter(Number.isFinite).sort((a, b) => a - b);
  return v.length ? v[Math.min(v.length - 1, Math.max(0, Math.floor(q * v.length)))] : null;
}

/** Student-t two-sided critical value, re-exported for reports. */
export const tCrit = (df: number, p = 0.975) => tQuantile(p, df);
