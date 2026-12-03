// Registered exploratory scan S-F (design.md §9): which indicators the gate does NOT use were already bearish on names a
// caller then bought and lost money on? Hypothesis generation only. Nothing here feeds the score, the verdict or the
// entry zone (AGENTS.md rule 8), and nothing is tuned: every bearish rule is the textbook convention, fixed before the run.
//
// All indicators are measured with daily bars up to and including the decision date's close (the caller decides after the
// close), so a run on the same bars is reproducible and appending later bars never changes a value (tested).
import { ema, mean, sma, std1, atr, wilderRsi, type Bar } from "./indicators.ts";

const last = <T>(x: T[]) => x[x.length - 1];
/** EMA seeded with the first value and no warm-up gate (MACD needs a full-length series). */
function emaFull(x: number[], n: number): number[] {
  const a = 2 / (n + 1);
  const out: number[] = [];
  for (let i = 0; i < x.length; i++) out.push(i === 0 ? x[0] : (1 - a) * out[i - 1] + a * x[i]);
  return out;
}
const hi = (b: Bar[], n: number) => Math.max(...b.slice(-n).map((x) => x.h));
const lo = (b: Bar[], n: number) => Math.min(...b.slice(-n).map((x) => x.l));
const roc = (c: number[], n: number) => (c.length > n ? c[c.length - 1] / c[c.length - 1 - n] - 1 : NaN);

/** MACD(12,26,9) histogram at the end. */
export function macdHist(c: number[]): number {
  if (c.length < 40) return NaN;
  const e12 = emaFull(c, 12), e26 = emaFull(c, 26);
  const macd = e12.map((v, i) => v - e26[i]);
  const sig = emaFull(macd, 9);
  return last(macd) - last(sig);
}

/** Wilder ADX(14), +DI and -DI at the end. */
export function adx(b: Bar[], n = 14): { adx: number; plus: number; minus: number } {
  if (b.length < 2 * n + 2) return { adx: NaN, plus: NaN, minus: NaN };
  let tr = 0, pdm = 0, mdm = 0;
  const dx: number[] = [];
  for (let i = 1; i < b.length; i++) {
    const up = b[i].h - b[i - 1].h, dn = b[i - 1].l - b[i].l;
    const t = Math.max(b[i].h - b[i].l, Math.abs(b[i].h - b[i - 1].c), Math.abs(b[i].l - b[i - 1].c));
    const p = up > dn && up > 0 ? up : 0, m = dn > up && dn > 0 ? dn : 0;
    if (i <= n) { tr += t; pdm += p; mdm += m; } else { tr = tr - tr / n + t; pdm = pdm - pdm / n + p; mdm = mdm - mdm / n + m; }
    if (i >= n) {
      const pdi = (100 * pdm) / tr, mdi = (100 * mdm) / tr;
      dx.push(pdi + mdi === 0 ? 0 : (100 * Math.abs(pdi - mdi)) / (pdi + mdi));
    }
  }
  let a = mean(dx.slice(0, n));
  for (let i = n; i < dx.length; i++) a = (a * (n - 1) + dx[i]) / n;
  return { adx: a, plus: (100 * pdm) / tr, minus: (100 * mdm) / tr };
}

/** Aroon oscillator(25): -100..100. */
export function aroonOsc(b: Bar[], n = 25): number {
  if (b.length < n + 1) return NaN;
  const w = b.slice(-(n + 1));
  let hi_ = 0, lo_ = 0;
  w.forEach((x, i) => { if (x.h >= w[hi_].h) hi_ = i; if (x.l <= w[lo_].l) lo_ = i; });
  return ((hi_ - lo_) / n) * 100;
}

/** Ichimoku cloud position of the last close: -1 below, 0 inside, 1 above (spans projected 26 sessions, as charted). */
export function ichimokuPos(b: Bar[]): number {
  if (b.length < 52 + 26) return NaN;
  const past = b.slice(0, b.length - 26);
  const mid = (x: Bar[], n: number) => (hi(x, n) + lo(x, n)) / 2;
  const a = (mid(past, 9) + mid(past, 26)) / 2, bb = mid(past, 52);
  const top = Math.max(a, bb), bot = Math.min(a, bb), c = last(b).c;
  return c > top ? 1 : c < bot ? -1 : 0;
}

/** Supertrend(10, 3) direction at the end: 1 up, -1 down. */
export function supertrendDir(b: Bar[], n = 10, m = 3): number {
  const a = atr(b, n);
  let dir = 1, fu = NaN, fl = NaN, started = false;
  for (let i = 0; i < b.length; i++) {
    if (!Number.isFinite(a[i])) continue;
    const mid = (b[i].h + b[i].l) / 2;
    const bu = mid + m * a[i], bl = mid - m * a[i];
    if (!started) { fu = bu; fl = bl; started = true; continue; }
    const pc = b[i - 1].c;
    fu = bu < fu || pc > fu ? bu : fu;
    fl = bl > fl || pc < fl ? bl : fl;
    if (dir === 1 && b[i].c < fl) dir = -1;
    else if (dir === -1 && b[i].c > fu) dir = 1;
  }
  return started ? dir : NaN;
}

/** Stochastic %K(14) and its 3-day mean %D. */
export function stoch(b: Bar[], n = 14): { k: number; d: number } {
  if (b.length < n + 3) return { k: NaN, d: NaN };
  const ks: number[] = [];
  for (let e = b.length - 3; e <= b.length; e++) {
    const w = b.slice(e - n, e);
    const h = Math.max(...w.map((x) => x.h)), l = Math.min(...w.map((x) => x.l));
    ks.push(h === l ? 50 : (100 * (w[w.length - 1].c - l)) / (h - l));
  }
  const k = last(ks);
  return { k, d: mean(ks.slice(-3)) };
}

export function cci(b: Bar[], n = 20): number {
  if (b.length < n) return NaN;
  const tp = b.slice(-n).map((x) => (x.h + x.l + x.c) / 3);
  const m = mean(tp), md = mean(tp.map((v) => Math.abs(v - m)));
  return md === 0 ? 0 : (last(tp) - m) / (0.015 * md);
}

export function bollinger(c: number[], n = 20): { pctB: number; bandwidth: number } {
  if (c.length < n) return { pctB: NaN, bandwidth: NaN };
  const w = c.slice(-n), m = mean(w), s = std1(w);
  return { pctB: s === 0 ? 0.5 : (last(c) - (m - 2 * s)) / (4 * s), bandwidth: m === 0 ? NaN : (4 * s) / m };
}

/** On-balance volume change over n sessions, over those sessions' volume (-1..1). */
export function obvSlope(b: Bar[], n = 20): number {
  if (b.length < n + 1) return NaN;
  let s = 0, v = 0;
  for (let i = b.length - n; i < b.length; i++) {
    const d = b[i].c - b[i - 1].c;
    s += d > 0 ? b[i].v : d < 0 ? -b[i].v : 0;
    v += b[i].v;
  }
  return v === 0 ? NaN : s / v;
}

/** Chaikin money flow (20): close-location-weighted volume over volume. */
export function cmf(b: Bar[], n = 20): number {
  if (b.length < n) return NaN;
  let s = 0, v = 0;
  for (const x of b.slice(-n)) {
    if (x.h > x.l) s += x.v * ((2 * x.c - x.h - x.l) / (x.h - x.l));
    v += x.v;
  }
  return v === 0 ? NaN : s / v;
}

export function mfi(b: Bar[], n = 14): number {
  if (b.length < n + 1) return NaN;
  let pos = 0, neg = 0;
  for (let i = b.length - n; i < b.length; i++) {
    const tp = (b[i].h + b[i].l + b[i].c) / 3, pt = (b[i - 1].h + b[i - 1].l + b[i - 1].c) / 3;
    if (tp > pt) pos += tp * b[i].v; else if (tp < pt) neg += tp * b[i].v;
  }
  return neg === 0 ? 100 : 100 - 100 / (1 + pos / neg);
}

/** Volume on up days over volume on down days (20 sessions); 1 = balanced. */
export function upDownVolume(b: Bar[], n = 20): number {
  if (b.length < n + 1) return NaN;
  let u = 0, d = 0;
  for (let i = b.length - n; i < b.length; i++) { if (b[i].c > b[i - 1].c) u += b[i].v; else if (b[i].c < b[i - 1].c) d += b[i].v; }
  return d === 0 ? NaN : u / d;
}

export interface IndicatorRow {
  /** Continuous reading (for rank correlation). */
  value: number;
  /** Conventional bearish rule, fixed in advance; null when the indicator has no directional convention. */
  bearish: boolean | null;
  rule: string;
}

/** Every scanned indicator at the last bar of `b` (SPY aligned by date for the relative-strength rows). */
export function scanIndicators(b: Bar[], spy: Bar[] | null): Record<string, IndicatorRow> {
  const c = b.map((x) => x.c);
  const out: Record<string, IndicatorRow> = {};
  const add = (k: string, value: number, rule: string, bearish: ((v: number) => boolean) | null) => {
    if (Number.isFinite(value)) out[k] = { value, bearish: bearish ? bearish(value) : null, rule };
  };
  const a14 = last(atr(b, 14));
  add("macd_hist_atr", macdHist(c) / a14, "MACD(12,26,9) histogram below 0", (v) => v < 0);
  const ad = adx(b);
  add("adx", ad.adx, "trend strength; direction from DI (see di_spread)", null);
  add("di_spread", ad.plus - ad.minus, "-DI above +DI with ADX >= 20", (v) => v < 0 && ad.adx >= 20);
  add("aroon_osc", aroonOsc(b), "Aroon oscillator(25) below 0", (v) => v < 0);
  add("ichimoku_pos", ichimokuPos(b), "close below the Ichimoku cloud", (v) => v < 0);
  add("supertrend_dir", supertrendDir(b), "Supertrend(10,3) pointing down", (v) => v < 0);
  const s50 = last(sma(c, 50)), s200 = last(sma(c, 200));
  add("sma50_vs_sma200_pct", (s50 / s200 - 1) * 100, "50-day below 200-day (death-cross state)", (v) => v < 0);
  add("price_vs_sma200_pct", (last(c) / s200 - 1) * 100, "close below the 200-day average", (v) => v < 0);
  const s200s = sma(c, 200);
  add("sma200_slope_20d_pct", (last(s200s) / s200s[s200s.length - 21] - 1) * 100, "200-day average falling over 20 sessions", (v) => v < 0);
  const e20 = ema(c, 20);
  add("ema20_slope_5d_pct", (last(e20) / e20[e20.length - 6] - 1) * 100, "20-day EMA falling over 5 sessions", (v) => v < 0);
  for (const n of [5, 21, 63, 126]) add(`roc_${n}d_pct`, roc(c, n) * 100, `${n}-session return below 0`, (v) => v < 0);
  const st = stoch(b);
  add("stoch_k", st.k, "%K below %D and below 50", (v) => v < st.d && v < 50);
  add("cci20", cci(b), "CCI(20) below -100", (v) => v < -100);
  const rs = wilderRsi(c, 14);
  add("rsi_slope_5d", last(rs) - rs[rs.length - 6], "RSI(14) lower than 5 sessions ago", (v) => v < 0);
  const bb = bollinger(c);
  add("bollinger_pctb", bb.pctB, "close below the Bollinger midline (%B < 0.5)", (v) => v < 0.5);
  add("bollinger_bandwidth", bb.bandwidth, "band width; no direction", null);
  add("donchian20_pos", (last(c) - lo(b, 20)) / (hi(b, 20) - lo(b, 20)), "close in the lower 30% of the 20-day range", (v) => v < 0.3);
  add("pos_52w", (last(c) - lo(b, 252)) / (hi(b, 252) - lo(b, 252)), "close in the lower 30% of the 52-week range", (v) => v < 0.3);
  add("below_20d_high_atr", (hi(b, 20) - last(c)) / a14, "more than 3 ATRs below the 20-day high", (v) => v > 3);
  const aSeries = atr(b, 14);
  add("atr_expansion_50d", a14 / aSeries[aSeries.length - 51], "ATR(14) has risen 25% or more over 50 sessions", (v) => v >= 1.25);
  add("obv_slope_20d", obvSlope(b), "on-balance volume falling over 20 sessions", (v) => v < 0);
  add("cmf20", cmf(b), "Chaikin money flow below 0", (v) => v < 0);
  add("mfi14", mfi(b), "money flow index below 40", (v) => v < 40);
  add("up_down_volume_20d", upDownVolume(b), "more volume on down days than up days", (v) => v < 1);
  const v20 = mean(b.slice(-20).map((x) => x.v)), v100 = mean(b.slice(-100).map((x) => x.v));
  add("volume_trend_20_100", v20 / v100, "volume ratio; no direction", null);
  if (spy && spy.length >= 130) {
    const sc = alignCloses(b, spy);
    if (sc) {
      add("rs_63d_vs_spy_pct", (roc(c, 63) - roc(sc, 63)) * 100, "63-session return below SPY's", (v) => v < 0);
      const ratio = c.map((x, i) => x / sc[i]), rm = sma(ratio, 50);
      add("rs_line_vs_sma50_pct", (last(ratio) / last(rm) - 1) * 100, "relative-strength line below its 50-day average", (v) => v < 0);
    }
  }
  return out;
}

/** SPY closes on the dates of `b`; null if a date is missing. */
function alignCloses(b: Bar[], spy: Bar[]): number[] | null {
  const m = new Map(spy.map((x) => [x.t.slice(0, 10), x.c]));
  const out: number[] = [];
  for (const x of b) {
    const v = m.get(x.t.slice(0, 10));
    if (v === undefined) return null;
    out.push(v);
  }
  return out;
}

export interface BuyInput { ticker: string; date: string }
export interface BuyScan {
  ticker: string;
  date: string;
  /** Forward return over the next `horizon` sessions and in excess of SPY; null when those sessions have not happened. */
  ret_fwd: number | null;
  ex_fwd: number | null;
  /** Return from the decision close to the last bar, and in excess of SPY. */
  ret_now: number;
  ex_now: number | null;
  indicators: Record<string, IndicatorRow>;
  bearish_count: number;
  bearish_of: number;
}

export const SCAN_HORIZON = 20;

/** Scan one buy from the ticker's and SPY's bars (ascending). Null when the bars cannot support the lookback. */
export function scanBuy(buy: BuyInput, bars: Bar[], spy: Bar[]): BuyScan | null {
  const i = bars.findIndex((x) => x.t.slice(0, 10) === buy.date);
  if (i < 260) return null;
  const upto = bars.slice(0, i + 1);
  const ind = scanIndicators(upto, spy);
  const flags = Object.values(ind).filter((r) => r.bearish !== null);
  const spyAt = (d: string) => spy.find((x) => x.t.slice(0, 10) === d)?.c;
  const s0 = spyAt(buy.date), c0 = bars[i].c;
  const fwdIdx = i + SCAN_HORIZON < bars.length ? i + SCAN_HORIZON : -1;
  const sNow = spy[spy.length - 1].c;
  const sF = fwdIdx >= 0 ? spyAt(bars[fwdIdx].t.slice(0, 10)) : undefined;
  const retF = fwdIdx >= 0 ? bars[fwdIdx].c / c0 - 1 : null;
  const retNow = bars[bars.length - 1].c / c0 - 1;
  return {
    ticker: buy.ticker, date: buy.date,
    ret_fwd: retF === null ? null : retF * 100, ex_fwd: retF !== null && sF && s0 ? (retF - (sF / s0 - 1)) * 100 : null,
    ret_now: retNow * 100, ex_now: s0 ? (retNow - (sNow / s0 - 1)) * 100 : null,
    indicators: ind,
    bearish_count: flags.filter((r) => r.bearish).length,
    bearish_of: flags.length,
  };
}

export const MAX_SCAN_BUYS = 200;

/** Fetch the bars and scan every buy. Returns the scans and the buys that could not be scanned. */
export async function runScan(
  md: { dailyBars(symbol: string, sessions: number): Promise<Bar[]> },
  buys: BuyInput[],
): Promise<{ scans: BuyScan[]; skipped: string[] }> {
  const spy = await md.dailyBars("SPY", 900);
  const bars = new Map<string, Bar[]>();
  const scans: BuyScan[] = [];
  const skipped: string[] = [];
  for (const b of buys) {
    if (!bars.has(b.ticker)) bars.set(b.ticker, await md.dailyBars(b.ticker, 900).catch(() => []));
    const s = scanBuy(b, bars.get(b.ticker)!, spy);
    if (s) scans.push(s);
    else skipped.push(`${b.ticker} ${b.date}`);
  }
  return { scans, skipped };
}

/** Validate a request body of {"buys":[{"ticker","date"}...]}. */
export function parseBuys(raw: unknown): BuyInput[] {
  const list = (raw as any)?.buys;
  if (!Array.isArray(list) || list.length === 0) throw new Error('body must be {"buys":[{"ticker":"NVDA","date":"YYYY-MM-DD"}]}');
  if (list.length > MAX_SCAN_BUYS) throw new Error(`at most ${MAX_SCAN_BUYS} buys per request`);
  return list.map((x: any, i: number) => {
    const ticker = String(x?.ticker ?? "").trim().toUpperCase();
    if (!/^[A-Z][A-Z0-9.]{0,9}$/.test(ticker)) throw new Error(`buy ${i}: invalid ticker`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(x?.date ?? ""))) throw new Error(`buy ${i}: date must be YYYY-MM-DD`);
    return { ticker, date: String(x.date) };
  });
}
