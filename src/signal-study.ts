// Registered study S-G (design.md §9): the per-decision records, the per-date information coefficients, the training/test
// summaries, a Romano-Wolf stepdown and the probability of backtest overfitting (CSCV). Pure functions over `SigRec`.
import { day, type Bar } from "./indicators.ts";
import { contiguous, LOOKBACK_CHECK } from "./contiguity.ts";
import { computeAnchors, evaluateWithAnchors, DEFAULT_PARAMS } from "./premium.ts";
import { packSeries, signalsAt, signalsAtH, signalsAtI, signalsAtJ, signalsAtK, signalsAtL, signalsAtM, SIGNAL_NAMES, SIGNAL_NAMES_H, SIGNAL_NAMES_I, SIGNAL_NAMES_J, SIGNAL_NAMES_K, SIGNAL_NAMES_L, SIGNAL_NAMES_M, SIGNAL_WARMUP, type SeriesPack } from "./signals.ts";
import { spearman } from "./scan-stats.ts";
import { TEST_FROM, tHurdle } from "./variants.ts";

export const SIG_H = 60;
export const TB_H = 20;
export const TB_ATR = 2;
export const SIGNALS = [...SIGNAL_NAMES, "gate_score"] as const;
export type SigName = string;
export const SIGNALS_H = [...SIGNAL_NAMES_H, "gate_score"] as const;

/** A registered signal suite: which numbers a decision record carries. `gate_score` (the baseline) is always the last name. */
export interface Suite { id: "S-G" | "S-H" | "S-I" | "S-J" | "S-K" | "S-L" | "S-M"; names: readonly string[]; at: (s: SeriesPack, t: number) => Record<string, number> }
export const SUITE_G: Suite = { id: "S-G", names: SIGNALS, at: signalsAt };
export const SIGNALS_I = [...SIGNAL_NAMES_I, "gate_score"] as const;
export const SUITE_I: Suite = { id: "S-I", names: SIGNALS_I, at: signalsAtI };
export const SIGNALS_J = [...SIGNAL_NAMES_J, "gate_score"] as const;
export const SUITE_J: Suite = { id: "S-J", names: SIGNALS_J, at: signalsAtJ };
export const SIGNALS_K = [...SIGNAL_NAMES_K, "gate_score"] as const;
export const SUITE_K: Suite = { id: "S-K", names: SIGNALS_K, at: signalsAtK };
export const SIGNALS_M = [...SIGNAL_NAMES_M, "gate_score"] as const;
export const SUITE_M: Suite = { id: "S-M", names: SIGNALS_M, at: signalsAtM };
export const SIGNALS_L = [...SIGNAL_NAMES_L, "gate_score"] as const;
export const SUITE_L: Suite = { id: "S-L", names: SIGNALS_L, at: signalsAtL };
export const SUITE_H: Suite = { id: "S-H", names: SIGNALS_H, at: signalsAtH };
export const OUTCOMES = ["ex20", "ex60", "tb20"] as const;
export type OutcomeName = (typeof OUTCOMES)[number];

export interface SigRec {
  ticker: string;
  date: string;
  sig: Float32Array;
  ex20: number;
  ex60: number;
  tb20: number;
}

type Closes = Map<string, number>;

/** Triple-barrier label from the entry price: +1 upper first, -1 lower first (or both in one bar), 0 neither within TB_H. */
export function tripleBarrier(bars: Bar[], t: number, entry: number, atr: number): number {
  const up = entry + TB_ATR * atr, dn = entry - TB_ATR * atr;
  for (let k = t + 1; k <= Math.min(bars.length - 1, t + TB_H); k++) {
    const hitDn = bars[k].l <= dn, hitUp = bars[k].h >= up;
    if (hitDn) return -1;
    if (hitUp) return 1;
  }
  return 0;
}

export interface SigInputs {
  spy: Closes;
  sector: Closes | null;
  isMember?: (date: string) => boolean;
  sampleDates: Set<string>;
  spyIndex: Map<string, number>;
  /** S-L only: this ticker's daily short and total volume by date. */
  short?: Map<string, { s: number; t: number }>;
}

export function sigTicker(ticker: string, bars: Bar[], inp: SigInputs, suite: Suite = SUITE_G): { recs: SigRec[]; dropped_gap: number } {
  const dates = bars.map(day);
  const spyC = dates.map((d) => inp.spy.get(d) ?? NaN);
  const secC = inp.sector ? dates.map((d) => inp.sector!.get(d) ?? NaN) : null;
  const shorts = inp.short ? { sv: dates.map((d) => inp.short!.get(d)?.s ?? NaN), tv: dates.map((d) => inp.short!.get(d)?.t ?? NaN) } : undefined;
  const pack = packSeries(bars, spyC, secC, shorts);
  const recs: SigRec[] = [];
  let dropped_gap = 0;
  for (let t = SIGNAL_WARMUP; t + SIG_H < bars.length; t++) {
    const date = dates[t];
    if (!inp.sampleDates.has(date)) continue;
    if (inp.isMember && !inp.isMember(date)) continue;
    if (!contiguous(dates, t - LOOKBACK_CHECK, t, inp.spyIndex) || !contiguous(dates, t, t + SIG_H, inp.spyIndex)) { dropped_gap++; continue; }
    const sg = suite.at(pack, t);
    const a = computeAnchors(bars.slice(0, t));
    const gate = evaluateWithAnchors(a, bars[t].c, DEFAULT_PARAMS).score;
    const entry = bars[t + 1].o, s0 = spyC[t];
    const ex = (h: number) => bars[t + h].c / entry - 1 - (spyC[t + h] / s0 - 1);
    const sig = new Float32Array(suite.names.length);
    suite.names.slice(0, -1).forEach((n, i) => { sig[i] = sg[n]; });
    sig[suite.names.length - 1] = gate;
    recs.push({ ticker, date, sig, ex20: ex(20), ex60: ex(SIG_H), tb20: tripleBarrier(bars, t, entry, pack.atr14[t]) });
  }
  return { recs, dropped_gap };
}

/** Newey-West t of the mean of a series (Bartlett weights). */
export function nwT(x: number[], lags = 5): { mean: number; t: number; n: number } {
  const n = x.length;
  if (n < 10) return { mean: NaN, t: NaN, n };
  const m = x.reduce((a, b) => a + b, 0) / n;
  const d = x.map((v) => v - m);
  let v = d.reduce((a, b) => a + b * b, 0) / n;
  for (let l = 1; l <= Math.min(lags, n - 1); l++) {
    let g = 0;
    for (let i = l; i < n; i++) g += d[i] * d[i - l];
    v += 2 * (1 - l / (lags + 1)) * (g / n);
  }
  return { mean: m, t: m / Math.sqrt(Math.max(v, 1e-18) / n), n };
}

export interface SigStat { ic: number; t: number; n_dates: number; spread: number; spread_t: number }

export const MIN_NAMES = 50;

/** Per-date IC and top-minus-bottom-quintile spread for one signal and outcome, as parallel date-ordered series. */
export function icSeries(recs: SigRec[], si: number, out: OutcomeName): { dates: string[]; ic: number[]; spread: number[] } {
  const byDate = new Map<string, SigRec[]>();
  for (const r of recs) (byDate.get(r.date) ?? byDate.set(r.date, []).get(r.date)!).push(r);
  const dates: string[] = [], ic: number[] = [], spread: number[] = [];
  for (const d of [...byDate.keys()].sort()) {
    const rs = byDate.get(d)!.filter((r) => Number.isFinite(r.sig[si]) && Number.isFinite(r[out]));
    if (rs.length < MIN_NAMES) continue;
    const x = rs.map((r) => r.sig[si]), y = rs.map((r) => r[out]);
    const sp = spearman(x, y);
    const order = rs.map((_, i) => i).sort((a, b) => x[a] - x[b]);
    const q = Math.floor(rs.length / 5);
    const lo = order.slice(0, q), hi = order.slice(-q);
    const mean = (ix: number[]) => ix.reduce((a, i) => a + y[i], 0) / ix.length;
    dates.push(d); ic.push(sp.rho); spread.push(mean(hi) - mean(lo));
  }
  return { dates, ic, spread };
}

const round = (x: number, dp = 4) => (Number.isFinite(x) ? Math.round(x * 10 ** dp) / 10 ** dp : null);

export function statOf(s: { ic: number[]; spread: number[] }): SigStat {
  const a = nwT(s.ic), b = nwT(s.spread);
  return { ic: round(a.mean) as number, t: round(a.t, 2) as number, n_dates: a.n, spread: round(b.mean) as number, spread_t: round(b.t, 2) as number };
}

/** Romano-Wolf stepdown adjusted p-values for a dates-by-signals matrix of IC (two-sided, moving-block bootstrap). */
export function romanoWolf(cols: number[][], block = 6, draws = 2000, seed = 7): number[] {
  const K = cols.length, n = cols[0].length;
  const obs = cols.map((c) => Math.abs(nwT(c).t));
  const centred = cols.map((c) => { const m = c.reduce((a, b) => a + b, 0) / n; return c.map((v) => v - m); });
  let st = seed >>> 0;
  const rnd = () => { st = (st + 0x6d2b79f5) >>> 0; let x = Math.imul(st ^ (st >>> 15), st | 1); x ^= x + Math.imul(x ^ (x >>> 7), x | 61); return ((x ^ (x >>> 14)) >>> 0) / 4294967296; };
  const stats: number[][] = Array.from({ length: draws }, () => new Array(K));
  for (let d = 0; d < draws; d++) {
    const idx: number[] = [];
    while (idx.length < n) { const s0 = Math.floor(rnd() * n); for (let j = 0; j < block && idx.length < n; j++) idx.push((s0 + j) % n); }
    for (let k = 0; k < K; k++) stats[d][k] = Math.abs(nwT(idx.map((i) => centred[k][i])).t);
  }
  const order = obs.map((_, i) => i).sort((a, b) => obs[b] - obs[a]);
  const adj = new Array<number>(K).fill(1);
  let prev = 0;
  order.forEach((k, pos) => {
    const rest = order.slice(pos);
    let cnt = 0;
    for (let d = 0; d < draws; d++) { let mx = 0; for (const j of rest) mx = Math.max(mx, stats[d][j]); if (mx >= obs[k]) cnt++; }
    const p = Math.max(prev, (cnt + 1) / (draws + 1));
    adj[k] = Math.min(1, p); prev = adj[k];
  });
  return adj;
}

/** Probability of backtest overfitting by combinatorially symmetric cross-validation over `S` time blocks. */
export function cscvPbo(cols: number[][], S = 16): { pbo: number | null; splits: number } {
  const n = cols[0].length, per = Math.floor(n / S);
  if (per < 2) return { pbo: null, splits: 0 };
  const strat = [...cols, ...cols.map((c) => c.map((v) => -v))];
  const blockMean = strat.map((c) => Array.from({ length: S }, (_, b) => { let a = 0; for (let i = b * per; i < (b + 1) * per; i++) a += c[i]; return a / per; }));
  let bad = 0, total = 0;
  const pick = (mask: number) => Array.from({ length: S }, (_, b) => b).filter((b) => (mask >> b) & 1);
  for (let mask = 0; mask < 1 << S; mask++) {
    let pc = 0, m = mask; while (m) { pc += m & 1; m >>= 1; }
    if (pc !== S / 2) continue;
    const ins = pick(mask), oos = pick(~mask & ((1 << S) - 1));
    const isPerf = blockMean.map((bm) => ins.reduce((a, b) => a + bm[b], 0) / ins.length);
    const osPerf = blockMean.map((bm) => oos.reduce((a, b) => a + bm[b], 0) / oos.length);
    let best = 0; isPerf.forEach((v, i) => { if (v > isPerf[best]) best = i; });
    const rank = osPerf.filter((v) => v < osPerf[best]).length / (strat.length - 1);
    if (rank <= 0.5) bad++;
    total++;
  }
  return { pbo: round(bad / total, 3), splits: total };
}

export interface SigRow {
  signal: SigName;
  outcome: OutcomeName;
  train: SigStat;
  test: SigStat;
  /** Primary outcome only: Romano-Wolf adjusted p in the train and test periods. */
  rw_train?: number;
  rw_test?: number;
  candidate: boolean;
}

export function analyzeSignals(all: SigRec[], testFrom = TEST_FROM, names: readonly string[] = SIGNALS) {
  const hurdle = tHurdle();
  const train = all.filter((r) => r.date < testFrom), test = all.filter((r) => r.date >= testFrom);
  const rows: SigRow[] = [];
  // Align every signal's date grid so the bootstrap and CSCV resample the same dates.
  const series = new Map<string, ReturnType<typeof icSeries>>();
  names.forEach((sn, si) => OUTCOMES.forEach((o) => {
    series.set(`${sn}|${o}|a`, icSeries(train, si, o));
    series.set(`${sn}|${o}|b`, icSeries(test, si, o));
  }));
  const common = (period: "a" | "b") => {
    const sets = names.map((sn) => new Set(series.get(`${sn}|ex20|${period}`)!.dates));
    return [...sets[0]].filter((d) => sets.every((x) => x.has(d))).sort();
  };
  const cols = (period: "a" | "b", dates: string[]) => names.map((sn) => {
    const s = series.get(`${sn}|ex20|${period}`)!;
    const m = new Map(s.dates.map((d, i) => [d, s.ic[i]] as const));
    return dates.map((d) => m.get(d)!);
  });
  const dTrain = common("a"), dTest = common("b");
  const mTrain = cols("a", dTrain), mTest = cols("b", dTest);
  const rwTrain = dTrain.length >= 10 ? romanoWolf(mTrain) : null;
  const rwTest = dTest.length >= 10 ? romanoWolf(mTest) : null;
  names.forEach((sn, si) => OUTCOMES.forEach((o) => {
    const tr = statOf(series.get(`${sn}|${o}|a`)!), te = statOf(series.get(`${sn}|${o}|b`)!);
    const row: SigRow = { signal: sn, outcome: o, train: tr, test: te, candidate: false };
    if (o === "ex20") {
      row.rw_train = rwTrain ? round(rwTrain[si], 4) as number : undefined;
      row.rw_test = rwTest ? round(rwTest[si], 4) as number : undefined;
      row.candidate = Math.abs(tr.t) >= hurdle && Math.abs(te.t) >= hurdle && Math.sign(tr.ic) === Math.sign(te.ic) && (row.rw_test ?? 1) < 0.05;
    }
    rows.push(row);
  }));
  const pbo = dTrain.length + dTest.length >= 32 ? cscvPbo(mTrain.map((c, i) => [...c, ...mTest[i]])) : { pbo: null, splits: 0 };
  return {
    hurdle, train_decisions: train.length, test_decisions: test.length, test_from: testFrom,
    candidates: rows.filter((r) => r.candidate).map((r) => r.signal),
    pbo,
    rows,
  };
}
