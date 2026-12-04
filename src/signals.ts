// Registered study S-G (design.md §9): literature signals the gate does not use. DESCRIPTIVE / RESEARCH ONLY: nothing
// here feeds the score, the verdict or the entry zone (AGENTS.md rule 8). Every definition below is fixed in the
// pre-registration; none may change after results are seen.
//
// Convention: signals at decision index t use bars[0..t] (the decision day's close included), so appending later bars never
// changes a value. `spy` and `sector` are close series aligned to `bars` by index (NaN where a date is missing).
import { tvSeries, type TvSeries } from "./tvrating.ts";
import { atr, mean, std1, type Bar } from "./indicators.ts";

export const SIGNAL_NAMES = [
  "hi52_near", "overnight_21", "intraday_21", "on_minus_id_63", "beta_252", "resid_rev_5", "resid_rev_21", "resid_mom_12_1",
  "mom_12_1", "id_value", "mom_x_smooth", "ret5_x_relvol", "tsmom_vs", "eff_ratio_20", "chop_14", "variance_ratio_4",
  "perm_entropy_60", "avwap_dist_low252", "avwap_dist_maxvol63", "rsi2", "connors_rsi", "williams_vix_fix", "amihud_21",
  "vol_shock_5_250", "skew_21", "max_ret_21", "idio_vol_63", "sector_mom_63", "stock_vs_sector_63",
] as const;
export type SignalName = (typeof SIGNAL_NAMES)[number];

/** Warm-up: the deepest lookback (252-day high and beta) plus slack. */
export const SIGNAL_WARMUP = 260;

export interface SeriesPack {
  bars: Bar[];
  /** Log returns: close to close, close(prev) to open, open to close. Index 0 is NaN. */
  lr: number[];
  on: number[];
  id: number[];
  /** SPY log return aligned to bars (NaN when either date is missing). */
  sr: number[];
  spyC: number[];
  sectorC: number[] | null;
  atr14: number[];
  /** Short and total volume aligned to bars (NaN where a day has no record). Present only for study S-L. */
  sv?: number[];
  tv?: number[];
}

export function packSeries(bars: Bar[], spyC: number[], sectorC: number[] | null, shorts?: { sv: number[]; tv: number[] }): SeriesPack {
  const n = bars.length;
  const lr = new Array<number>(n).fill(NaN), on = new Array<number>(n).fill(NaN), id = new Array<number>(n).fill(NaN), sr = new Array<number>(n).fill(NaN);
  for (let k = 1; k < n; k++) {
    lr[k] = Math.log(bars[k].c / bars[k - 1].c);
    on[k] = Math.log(bars[k].o / bars[k - 1].c);
    id[k] = Math.log(bars[k].c / bars[k].o);
    sr[k] = Math.log(spyC[k] / spyC[k - 1]);
  }
  return { bars, lr, on, id, sr, spyC, sectorC, atr14: atr(bars, 14), sv: shorts?.sv, tv: shorts?.tv };
}

const sum = (a: number[], from: number, to: number) => { let s = 0; for (let k = from; k <= to; k++) s += a[k]; return s; };

function beta(lr: number[], sr: number[], t: number, n: number): number {
  let sx = 0, sy = 0, sxx = 0, sxy = 0, m = 0;
  for (let k = t - n + 1; k <= t; k++) {
    const x = sr[k], y = lr[k];
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    sx += x; sy += y; sxx += x * x; sxy += x * y; m++;
  }
  if (m < n * 0.9) return NaN;
  const vx = sxx / m - (sx / m) ** 2;
  return vx > 0 ? (sxy / m - (sx / m) * (sy / m)) / vx : NaN;
}

/** Wilder RSI over the last bars of a close array (n periods). */
function rsiLast(c: number[], n: number): number {
  if (c.length < n + 1) return NaN;
  let ag = 0, al = 0;
  for (let k = 1; k <= n; k++) { const d = c[k] - c[k - 1]; if (d > 0) ag += d; else al -= d; }
  ag /= n; al /= n;
  for (let k = n + 1; k < c.length; k++) { const d = c[k] - c[k - 1]; ag = (ag * (n - 1) + (d > 0 ? d : 0)) / n; al = (al * (n - 1) + (d < 0 ? -d : 0)) / n; }
  return al === 0 ? (ag > 0 ? 100 : 50) : 100 - 100 / (1 + ag / al);
}

/** Connors RSI: mean of RSI(3) of the close, RSI(2) of the up/down streak, and the 100-day percent rank of the 1-day return. */
function connorsRsi(c: number[]): number {
  const w = c.slice(-110);
  if (w.length < 105) return NaN;
  const streak: number[] = [0];
  for (let k = 1; k < w.length; k++) streak.push(w[k] > w[k - 1] ? Math.max(1, streak[k - 1] + 1) : w[k] < w[k - 1] ? Math.min(-1, streak[k - 1] - 1) : 0);
  const rocs = w.map((x, k) => (k ? x / w[k - 1] - 1 : NaN));
  const now = rocs[rocs.length - 1], prior = rocs.slice(-101, -1);
  const rank = (100 * prior.filter((x) => x < now).length) / prior.length;
  return (rsiLast(w, 3) + rsiLast(streak, 2) + rank) / 3;
}

/** Normalised permutation entropy (order 3) of the last `n` closes. */
function permEntropy(c: number[], n: number): number {
  const w = c.slice(-n);
  if (w.length < n) return NaN;
  const counts = new Array(8).fill(0);
  let total = 0;
  for (let k = 0; k + 2 < w.length; k++) {
    const [a, b, d] = [w[k], w[k + 1], w[k + 2]];
    const code = (a < b ? 1 : 0) * 4 + (b < d ? 1 : 0) * 2 + (a < d ? 1 : 0);
    counts[code]++; total++;
  }
  let h = 0;
  for (const x of counts) if (x) h -= (x / total) * Math.log(x / total);
  return h / Math.log(6);
}

function avwap(bars: Bar[], from: number, to: number): number {
  let pv = 0, v = 0;
  for (let k = from; k <= to; k++) { pv += ((bars[k].h + bars[k].l + bars[k].c) / 3) * bars[k].v; v += bars[k].v; }
  return v > 0 ? pv / v : NaN;
}

export function signalsAt(s: SeriesPack, t: number): Record<SignalName, number> {
  const b = s.bars, c = (k: number) => b[k].c;
  const out = {} as Record<SignalName, number>;
  const hi252 = Math.max(...b.slice(t - 251, t + 1).map((x) => x.h));
  out.hi52_near = c(t) / hi252;
  out.overnight_21 = sum(s.on, t - 20, t);
  out.intraday_21 = sum(s.id, t - 20, t);
  out.on_minus_id_63 = sum(s.on, t - 62, t) - sum(s.id, t - 62, t);
  const bt = beta(s.lr, s.sr, t, 252);
  out.beta_252 = bt;
  const resid = (k: number) => s.lr[k] - bt * s.sr[k];
  const rs = (from: number, to: number) => { let a = 0; for (let k = from; k <= to; k++) a += resid(k); return a; };
  out.resid_rev_5 = rs(t - 4, t);
  out.resid_rev_21 = rs(t - 20, t);
  out.resid_mom_12_1 = rs(t - 251, t - 21);
  const pret = sum(s.lr, t - 251, t - 21);
  out.mom_12_1 = pret;
  let neg = 0, pos = 0, m = 0;
  for (let k = t - 251; k <= t - 21; k++) { if (s.lr[k] < 0) neg++; else if (s.lr[k] > 0) pos++; m++; }
  const idv = Math.sign(pret) * ((neg - pos) / m);
  out.id_value = idv;
  out.mom_x_smooth = pret * -idv;
  const v5 = mean(b.slice(t - 4, t + 1).map((x) => x.v)), v60 = mean(b.slice(t - 59, t + 1).map((x) => x.v));
  out.ret5_x_relvol = sum(s.lr, t - 4, t) * (v60 > 0 ? v5 / v60 - 1 : NaN);
  out.tsmom_vs = pret / (std1(s.lr.slice(t - 251, t + 1)) * Math.sqrt(231));
  let path = 0;
  for (let k = t - 19; k <= t; k++) path += Math.abs(c(k) - c(k - 1));
  out.eff_ratio_20 = path > 0 ? Math.abs(c(t) - c(t - 20)) / path : NaN;
  let trs = 0, mx = -Infinity, mn = Infinity;
  for (let k = t - 13; k <= t; k++) {
    trs += Math.max(b[k].h - b[k].l, Math.abs(b[k].h - b[k - 1].c), Math.abs(b[k].l - b[k - 1].c));
    mx = Math.max(mx, b[k].h); mn = Math.min(mn, b[k].l);
  }
  out.chop_14 = mx > mn ? (100 * Math.log10(trs / (mx - mn))) / Math.log10(14) : NaN;
  const r1 = s.lr.slice(t - 99, t + 1), r4: number[] = [];
  for (let k = 3; k < r1.length; k++) r4.push(r1[k] + r1[k - 1] + r1[k - 2] + r1[k - 3]);
  out.variance_ratio_4 = std1(r4) ** 2 / (4 * std1(r1) ** 2);
  out.perm_entropy_60 = permEntropy(b.slice(0, t + 1).map((x) => x.c), 60);
  let lowIdx = t - 251, volIdx = t - 62;
  for (let k = t - 251; k <= t; k++) if (b[k].l < b[lowIdx].l) lowIdx = k;
  for (let k = t - 62; k <= t; k++) if (b[k].v > b[volIdx].v) volIdx = k;
  out.avwap_dist_low252 = c(t) / avwap(b, lowIdx, t) - 1;
  out.avwap_dist_maxvol63 = c(t) / avwap(b, volIdx, t) - 1;
  const closes = b.slice(t - 120, t + 1).map((x) => x.c);
  out.rsi2 = rsiLast(closes, 2);
  out.connors_rsi = connorsRsi(closes);
  const hc22 = Math.max(...b.slice(t - 21, t + 1).map((x) => x.c));
  out.williams_vix_fix = (100 * (hc22 - b[t].l)) / hc22;
  let am = 0;
  for (let k = t - 20; k <= t; k++) am += Math.abs(s.lr[k]) / (c(k) * b[k].v || NaN);
  out.amihud_21 = Math.log((am / 21) * 1e6);
  const v250 = mean(b.slice(t - 249, t + 1).map((x) => x.v));
  out.vol_shock_5_250 = v250 > 0 && v5 > 0 ? Math.log(v5 / v250) : NaN;
  const r21 = s.lr.slice(t - 20, t + 1), mu = mean(r21), sd = std1(r21);
  out.skew_21 = sd > 0 ? mean(r21.map((x) => ((x - mu) / sd) ** 3)) : NaN;
  out.max_ret_21 = Math.max(...r21);
  const rr: number[] = [];
  for (let k = t - 62; k <= t; k++) rr.push(resid(k));
  out.idio_vol_63 = std1(rr);
  const sec = s.sectorC;
  out.sector_mom_63 = sec ? sec[t] / sec[t - 63] - 1 : NaN;
  out.stock_vs_sector_63 = sec ? c(t) / c(t - 63) - sec[t] / sec[t - 63] : NaN;
  return out;
}

// Registered study S-H (design.md §9): trend-state and drawdown signals. Same conventions and the same rule as above:
// DESCRIPTIVE / RESEARCH ONLY, definitions fixed in the pre-registration, none may change after results are seen.
// A signal that applies only inside a state is NaN outside it, so the cross-section on that date is the names in the state.
export const SIGNAL_NAMES_H = ["mad_21_200", "pb_in_uptrend", "dd_vn", "dd_vn_negtrend"] as const;
export type SignalNameH = (typeof SIGNAL_NAMES_H)[number];

export function signalsAtH(s: SeriesPack, t: number): Record<SignalNameH, number> {
  const b = s.bars;
  const out = {} as Record<SignalNameH, number>;
  const mad = mean(b.slice(t - 20, t + 1).map((x) => x.c)) / mean(b.slice(t - 199, t + 1).map((x) => x.c));
  out.mad_21_200 = mad;
  const ret21 = sum(s.lr, t - 20, t);
  out.pb_in_uptrend = mad > 1 ? -ret21 : NaN;
  const hi252 = Math.max(...b.slice(t - 251, t + 1).map((x) => x.h));
  const dd = Math.log(b[t].c / hi252) / (std1(s.lr.slice(t - 62, t + 1)) * Math.sqrt(21));
  out.dd_vn = dd;
  out.dd_vn_negtrend = sum(s.lr, t - 251, t) < 0 ? dd : NaN;
  return out;
}

// Registered study S-I (design.md §9): market-state, sector co-movement and explosive-price signals. Same rules as above.
export const SIGNAL_NAMES_I = ["panic_beta", "panic_loser", "sector_corr_63", "sector_corr_chg", "sector_rv_21", "ret5_z_own", "bsadf_252"] as const;
export type SignalNameI = (typeof SIGNAL_NAMES_I)[number];

function corr(x: number[], y: number[], from: number, to: number): number {
  let sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0, m = 0;
  for (let k = from; k <= to; k++) {
    if (!Number.isFinite(x[k]) || !Number.isFinite(y[k])) continue;
    sx += x[k]; sy += y[k]; sxx += x[k] * x[k]; syy += y[k] * y[k]; sxy += x[k] * y[k]; m++;
  }
  if (m < (to - from + 1) * 0.9) return NaN;
  const vx = sxx / m - (sx / m) ** 2, vy = syy / m - (sy / m) ** 2;
  return vx > 0 && vy > 0 ? (sxy / m - (sx / m) * (sy / m)) / Math.sqrt(vx * vy) : NaN;
}

/** Backward-sup Dickey-Fuller t-statistic (Phillips, Shi and Yu BSADF) of log closes: intercept, no lags, window ends at t, starts from t-251 to t-35. */
export function bsadf(c: number[], t: number): number {
  const lo = t - 251, minW = 36;
  const x: number[] = [];
  for (let k = lo; k <= t; k++) x.push(Math.log(c[k]));
  const n = x.length, P = (f: (i: number) => number) => { const a = new Array<number>(n + 1).fill(0); for (let i = 1; i < n; i++) a[i + 1] = a[i] + f(i); return a; };
  const Sy = P((i) => x[i]), Sx = P((i) => x[i - 1]), Sxx = P((i) => x[i - 1] ** 2), Sxy = P((i) => x[i - 1] * x[i]), Syy = P((i) => x[i] ** 2);
  let best = -Infinity;
  for (let s = 0; s <= n - minW; s++) {
    const a = s + 1, b = n; // observations i = a..n-1, so the prefix index runs a..n
    const m = n - a, sy = Sy[b] - Sy[a], sx = Sx[b] - Sx[a], sxx = Sxx[b] - Sxx[a], sxy = Sxy[b] - Sxy[a], syy = Syy[b] - Syy[a];
    const vx = sxx - (sx * sx) / m;
    if (!(vx > 0) || m < 4) continue;
    const slope = (sxy - (sx * sy) / m) / vx, icpt = (sy - slope * sx) / m;
    const sse = syy - 2 * icpt * sy - 2 * slope * sxy + m * icpt * icpt + 2 * icpt * slope * sx + slope * slope * sxx;
    const se = Math.sqrt(Math.max(sse, 1e-18) / (m - 2) / vx);
    best = Math.max(best, (slope - 1) / se);
  }
  return best === -Infinity ? NaN : best;
}

export function signalsAtI(s: SeriesPack, t: number): Record<SignalNameI, number> {
  const out = {} as Record<SignalNameI, number>;
  const bear = Math.log(s.spyC[t] / s.spyC[t - 252]) < 0;
  out.panic_beta = bear ? beta(s.lr, s.sr, t, 126) : NaN;
  out.panic_loser = bear ? -sum(s.lr, t - 251, t - 21) : NaN;
  const sec = s.sectorC;
  if (sec) {
    const sl = sec.map((v, k) => (k ? Math.log(v / sec[k - 1]) : NaN));
    const c63 = corr(s.lr, sl, t - 62, t);
    out.sector_corr_63 = c63;
    out.sector_corr_chg = c63 - corr(s.lr, sl, t - 314, t - 63);
    out.sector_rv_21 = std1(sl.slice(t - 20, t + 1)) * Math.sqrt(252);
  } else {
    out.sector_corr_63 = out.sector_corr_chg = out.sector_rv_21 = NaN;
  }
  out.ret5_z_own = sum(s.lr, t - 4, t) / (std1(s.lr.slice(t - 251, t + 1)) * Math.sqrt(5));
  out.bsadf_252 = bsadf(s.bars.map((b) => b.c), t);
  return out;
}

// Registered study S-J (design.md §9): the same constructions as the sector signals, on a sub-industry peer basket instead
// of a sector ETF. `sectorC` of the pack carries the basket index here (see theme.ts).
export const SIGNAL_NAMES_J = ["theme_mom_63", "theme_dd_vn", "theme_ma_dist", "theme_corr_63", "theme_corr_chg", "stock_vs_theme_63", "theme_rv_21"] as const;
export type SignalNameJ = (typeof SIGNAL_NAMES_J)[number];

export function signalsAtJ(s: SeriesPack, t: number): Record<SignalNameJ, number> {
  const out = {} as Record<SignalNameJ, number>;
  const th = s.sectorC;
  if (!th || !Number.isFinite(th[t]) || !Number.isFinite(th[t - 251])) {
    for (const n of SIGNAL_NAMES_J) out[n] = NaN;
    return out;
  }
  const tl = th.map((v, k) => (k ? Math.log(v / th[k - 1]) : NaN));
  out.theme_mom_63 = th[t] / th[t - 63] - 1;
  const hi = Math.max(...th.slice(t - 251, t + 1));
  out.theme_dd_vn = Math.log(th[t] / hi) / (std1(tl.slice(t - 62, t + 1)) * Math.sqrt(21));
  out.theme_ma_dist = mean(th.slice(t - 20, t + 1)) / mean(th.slice(t - 199, t + 1));
  const c63 = corr(s.lr, tl, t - 62, t);
  out.theme_corr_63 = c63;
  out.theme_corr_chg = c63 - corr(s.lr, tl, t - 314, t - 63);
  out.stock_vs_theme_63 = s.bars[t].c / s.bars[t - 63].c - th[t] / th[t - 63];
  out.theme_rv_21 = std1(tl.slice(t - 20, t + 1)) * Math.sqrt(252);
  return out;
}

// Registered study S-K (design.md §9): an earnings-cycle proxy. The service has no earnings calendar, so an "event day" is
// inferred from price and volume alone: an opening gap of at least one ATR (of the prior day) on a volume at least 2.5 times
// the prior 60-session mean. It will miss quiet announcements and flag some non-earnings news; that is the proxy's cost.
export const SIGNAL_NAMES_K = ["sess_since_event", "event_gap_atr", "ret_since_event", "runup_pre_window", "event_vol_ratio"] as const;
export type SignalNameK = (typeof SIGNAL_NAMES_K)[number];
export const EVENT_LOOKBACK = 120, EVENT_GAP_ATR = 1, EVENT_VOL_X = 2.5, PRE_WINDOW_SESSIONS = 50;

/** Index of the most recent event day in [t-EVENT_LOOKBACK, t], with its volume ratio, or null. Uses bars up to t only. */
export function lastEvent(s: SeriesPack, t: number): { k: number; volRatio: number } | null {
  const b = s.bars;
  for (let k = t; k >= t - EVENT_LOOKBACK; k--) {
    const a = s.atr14[k - 1];
    if (!(a > 0) || Math.abs(b[k].o - b[k - 1].c) < EVENT_GAP_ATR * a) continue;
    const base = mean(b.slice(k - 60, k).map((x) => x.v));
    if (base > 0 && b[k].v / base >= EVENT_VOL_X) return { k, volRatio: b[k].v / base };
  }
  return null;
}

export function signalsAtK(s: SeriesPack, t: number): Record<SignalNameK, number> {
  const out = {} as Record<SignalNameK, number>;
  const ev = lastEvent(s, t), b = s.bars;
  if (!ev) {
    for (const n of SIGNAL_NAMES_K) out[n] = NaN;
    return out;
  }
  const since = t - ev.k;
  out.sess_since_event = since;
  out.event_gap_atr = (b[ev.k].o - b[ev.k - 1].c) / s.atr14[ev.k - 1];
  out.ret_since_event = Math.log(b[t].c / b[ev.k].c);
  out.runup_pre_window = since >= PRE_WINDOW_SESSIONS ? Math.log(b[t].c / b[t - 30].c) : NaN;
  out.event_vol_ratio = ev.volRatio;
  return out;
}


// Registered study S-L (design.md §9): short sale volume ratio signals (see finra.ts). `sv` and `tv` of the pack carry the
// daily short and total volume of the two off-exchange venues.
export const SIGNAL_NAMES_L = ["svr_5", "svr_21", "svr_abn_5", "svr_abn_21"] as const;
export type SignalNameL = (typeof SIGNAL_NAMES_L)[number];

function svrWindow(sv: number[], tv: number[], from: number, to: number, minDays: number): number {
  let a = 0, b = 0, n = 0;
  for (let k = from; k <= to; k++) if (Number.isFinite(sv[k]) && Number.isFinite(tv[k]) && tv[k] > 0) { a += sv[k]; b += tv[k]; n++; }
  return n >= minDays && b > 0 ? a / b : NaN;
}

/** Daily ratios over [from, to], mean and sample std, needing at least `minDays` of them. */
function dailySvr(sv: number[], tv: number[], from: number, to: number, minDays: number): { mean: number; sd: number } | null {
  const r: number[] = [];
  for (let k = from; k <= to; k++) if (Number.isFinite(sv[k]) && Number.isFinite(tv[k]) && tv[k] > 0) r.push(sv[k] / tv[k]);
  return r.length >= minDays ? { mean: mean(r), sd: std1(r) } : null;
}

export function signalsAtL(s: SeriesPack, t: number): Record<SignalNameL, number> {
  const out = {} as Record<SignalNameL, number>;
  if (!s.sv || !s.tv) { for (const n of SIGNAL_NAMES_L) out[n] = NaN; return out; }
  const sv = s.sv, tv = s.tv;
  out.svr_5 = svrWindow(sv, tv, t - 4, t, 4);
  out.svr_21 = svrWindow(sv, tv, t - 20, t, 17);
  const b5 = dailySvr(sv, tv, t - 256, t - 5, 200), b21 = dailySvr(sv, tv, t - 272, t - 21, 200);
  out.svr_abn_5 = b5 && b5.sd > 0 ? (out.svr_5 - b5.mean) / b5.sd : NaN;
  out.svr_abn_21 = b21 && b21.sd > 0 ? (out.svr_21 - b21.mean) / b21.sd : NaN;
  return out;
}


// Registered study S-M (design.md §9): the TradingView technicals replica (src/tvrating.ts) as signals.
export const SIGNAL_NAMES_M = ["tv_sum", "tv_osc", "tv_ma", "tv_sum_chg5"] as const;
export type SignalNameM = (typeof SIGNAL_NAMES_M)[number];
const tvCache = new WeakMap<object, TvSeries>();

export function signalsAtM(s: SeriesPack, t: number): Record<SignalNameM, number> {
  let tv = tvCache.get(s.bars);
  if (!tv) { tv = tvSeries(s.bars); tvCache.set(s.bars, tv); }
  return { tv_sum: tv.sum[t], tv_osc: tv.osc[t], tv_ma: tv.ma[t], tv_sum_chg5: tv.sum[t] - tv.sum[t - 5] };
}
