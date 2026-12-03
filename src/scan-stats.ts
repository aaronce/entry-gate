// Statistics for the S-F scan (scan.ts): per-indicator loser/winner comparison with an exact test and rank correlation,
// reported next to a Bonferroni-corrected bar so a lucky indicator among ~30 is not mistaken for a finding.
import type { BuyScan } from "./scan.ts";

const lf: number[] = [0];
function logFact(n: number): number {
  for (let i = lf.length; i <= n; i++) lf[i] = lf[i - 1] + Math.log(i);
  return lf[n];
}
const logC = (n: number, k: number) => logFact(n) - logFact(k) - logFact(n - k);

/** Two-sided Fisher exact p for [[a,b],[c,d]] (sum of tables no more likely than the observed one). */
export function fisherExact(a: number, b: number, c: number, d: number): number {
  const r1 = a + b, r2 = c + d, c1 = a + c, n = r1 + r2;
  const lp = (x: number) => logC(r1, x) + logC(r2, c1 - x) - logC(n, c1);
  const obs = lp(a);
  let p = 0;
  for (let x = Math.max(0, c1 - r2); x <= Math.min(r1, c1); x++) if (lp(x) <= obs + 1e-9) p += Math.exp(lp(x));
  return Math.min(1, p);
}

function ranks(v: number[]): number[] {
  const idx = v.map((x, i) => [x, i] as const).sort((p, q) => p[0] - q[0]);
  const r = new Array<number>(v.length);
  for (let i = 0; i < idx.length; ) {
    let j = i;
    while (j + 1 < idx.length && idx[j + 1][0] === idx[i][0]) j++;
    for (let k = i; k <= j; k++) r[idx[k][1]] = (i + j) / 2;
    i = j + 1;
  }
  return r;
}

/** Spearman rho and a two-sided normal-approximation p (adequate for n >= 20; this scan is a screen, not a test). */
export function spearman(x: number[], y: number[]): { rho: number; p: number; n: number } {
  const n = x.length;
  if (n < 5) return { rho: NaN, p: NaN, n };
  const rx = ranks(x), ry = ranks(y), m = (n - 1) / 2;
  let num = 0, dx = 0, dy = 0;
  for (let i = 0; i < n; i++) { num += (rx[i] - m) * (ry[i] - m); dx += (rx[i] - m) ** 2; dy += (ry[i] - m) ** 2; }
  const rho = dx && dy ? num / Math.sqrt(dx * dy) : 0;
  const z = Math.abs(rho) * Math.sqrt(n - 1);
  return { rho, p: Math.min(1, 2 * (1 - normCdf(z))), n };
}

function normCdf(z: number): number {
  const t = 1 / (1 + 0.2316419 * z), d = 0.3989423 * Math.exp((-z * z) / 2);
  const p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
  return 1 - p;
}

export type Outcome = "fwd" | "now";

export interface IndicatorResult {
  indicator: string;
  rule: string;
  n: number;
  /** Bearish flag: counts and loss rates. */
  flagged: number;
  loss_rate_flagged: number | null;
  loss_rate_unflagged: number | null;
  /** Share of all losing buys that this indicator flagged bearish. */
  recall_of_losers: number | null;
  mean_excess_flagged: number | null;
  mean_excess_unflagged: number | null;
  fisher_p: number | null;
  /** Rank correlation of the continuous reading with excess return (negative = higher reading, worse outcome). */
  rho: number | null;
  rho_p: number | null;
}

const meanOf = (v: number[]) => (v.length ? v.reduce((a, b) => a + b, 0) / v.length : null);
const round = (x: number | null, dp = 3) => (x === null || !Number.isFinite(x) ? null : Math.round(x * 10 ** dp) / 10 ** dp);

export interface ScanSummary {
  outcome: Outcome;
  buys: number;
  losers: number;
  /** p below this, per test, after Bonferroni over every indicator tested on this outcome (two tests each). */
  bonferroni_p: number;
  results: IndicatorResult[];
  /** The count of bearish flags per buy: do losers raise more of them? */
  flag_count: { losers_mean: number | null; winners_mean: number | null; rho: number | null; rho_p: number | null };
  per_loser: { ticker: string; date: string; excess: number | null; bearish_count: number; bearish_of: number; flagged: string[] }[];
}

export function summariseScan(scans: BuyScan[], outcome: Outcome): ScanSummary {
  const pick = (s: BuyScan) => (outcome === "fwd" ? { ret: s.ret_fwd, ex: s.ex_fwd } : { ret: s.ret_now, ex: s.ex_now });
  const rows = scans.map((s) => ({ s, ...pick(s) })).filter((r) => r.ret !== null && r.ex !== null) as { s: BuyScan; ret: number; ex: number }[];
  const loser = (r: { ret: number }) => r.ret < 0;
  const losers = rows.filter(loser);
  const names = [...new Set(rows.flatMap((r) => Object.keys(r.s.indicators)))].sort();
  const results: IndicatorResult[] = [];
  for (const k of names) {
    const have = rows.filter((r) => r.s.indicators[k]);
    if (have.length < 10) continue;
    const dir = have.filter((r) => r.s.indicators[k].bearish !== null);
    const fl = dir.filter((r) => r.s.indicators[k].bearish), un = dir.filter((r) => !r.s.indicators[k].bearish);
    const sp = spearman(have.map((r) => r.s.indicators[k].value), have.map((r) => r.ex));
    const fa = fl.filter(loser).length, ua = un.filter(loser).length;
    results.push({
      indicator: k, rule: have[0].s.indicators[k].rule, n: have.length,
      flagged: fl.length,
      loss_rate_flagged: fl.length ? round(fa / fl.length) : null,
      loss_rate_unflagged: un.length ? round(ua / un.length) : null,
      recall_of_losers: dir.filter(loser).length ? round(fa / dir.filter(loser).length) : null,
      mean_excess_flagged: round(meanOf(fl.map((r) => r.ex)), 2),
      mean_excess_unflagged: round(meanOf(un.map((r) => r.ex)), 2),
      fisher_p: fl.length && un.length ? round(fisherExact(fa, fl.length - fa, ua, un.length - ua), 4) : null,
      rho: round(sp.rho), rho_p: round(sp.p, 4),
    });
  }
  const tests = results.length * 2;
  const cnt = rows.map((r) => r.s.bearish_count);
  const sp = spearman(cnt, rows.map((r) => r.ex));
  results.sort((a, b) => (a.fisher_p ?? 1) - (b.fisher_p ?? 1));
  return {
    outcome, buys: rows.length, losers: losers.length,
    bonferroni_p: tests ? round(0.05 / tests, 5)! : 0.05,
    results,
    flag_count: { losers_mean: round(meanOf(losers.map((r) => r.s.bearish_count)), 2), winners_mean: round(meanOf(rows.filter((r) => !loser(r)).map((r) => r.s.bearish_count)), 2), rho: round(sp.rho), rho_p: round(sp.p, 4) },
    per_loser: losers.sort((a, b) => a.ex - b.ex).map((r) => ({
      ticker: r.s.ticker, date: r.s.date, excess: round(r.ex, 1), bearish_count: r.s.bearish_count, bearish_of: r.s.bearish_of,
      flagged: Object.entries(r.s.indicators).filter(([, v]) => v.bearish).map(([k]) => k),
    })),
  };
}
