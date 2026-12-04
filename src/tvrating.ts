// Registered study S-M (design.md §9): a replica of the TradingView "Technicals" rating on daily bars: 11 oscillators and
// 15 moving averages, each voting buy (+1), neutral (0) or sell (-1), averaged into Oscillators, Moving Averages and Summary.
// RESEARCH ONLY: nothing here feeds the score, the verdict or the entry zone (AGENTS.md rule 8). Every value at index i uses
// bars up to and including i, so appending bars never changes an earlier value (tested). Vote rules follow TradingView's
// published method as recalled by open replicas; the values are checked against a TradingView panel screenshot (design.md §9).
import { type Bar } from "./indicators.ts";

const nan = (n: number) => new Array<number>(n).fill(NaN);

function smaS(x: number[], n: number): number[] {
  const o = nan(x.length);
  let s = 0, k = 0;
  for (let i = 0; i < x.length; i++) {
    if (Number.isFinite(x[i])) { s += x[i]; k++; } else { s = 0; k = 0; }
    if (i >= n && Number.isFinite(x[i - n])) { s -= x[i - n]; k--; }
    if (k >= n) o[i] = s / n;
  }
  return o;
}
/** EMA seeded with the SMA of the first n valid values, as charting platforms do. */
function emaS(x: number[], n: number): number[] {
  const o = nan(x.length), a = 2 / (n + 1);
  let start = x.findIndex((v) => Number.isFinite(v));
  if (start < 0 || start + n > x.length) return o;
  let p = 0;
  for (let i = start; i < start + n; i++) p += x[i];
  p /= n;
  o[start + n - 1] = p;
  for (let i = start + n; i < x.length; i++) { p = a * x[i] + (1 - a) * p; o[i] = p; }
  return o;
}
function wmaS(x: number[], n: number): number[] {
  const o = nan(x.length), d = (n * (n + 1)) / 2;
  for (let i = n - 1; i < x.length; i++) { let s = 0; for (let k = 0; k < n; k++) s += x[i - k] * (n - k); o[i] = s / d; }
  return o;
}
const rma = (x: number[], n: number): number[] => {
  const o = nan(x.length);
  let s = 0;
  for (let i = 0; i < x.length; i++) {
    if (i < n) { s += x[i]; if (i === n - 1) o[i] = s / n; } else o[i] = (o[i - 1] * (n - 1) + x[i]) / n;
  }
  return o;
};
const hh = (x: number[], n: number, i: number) => { let m = -Infinity; for (let k = i - n + 1; k <= i; k++) m = Math.max(m, x[k]); return m; };
const ll = (x: number[], n: number, i: number) => { let m = Infinity; for (let k = i - n + 1; k <= i; k++) m = Math.min(m, x[k]); return m; };

export const OSC_NAMES = ["rsi14", "stoch_k", "cci20", "adx14", "ao", "mom10", "macd", "stochrsi", "willr14", "bbp", "uo"] as const;
export const MA_NAMES = ["ema10", "sma10", "ema20", "sma20", "ema30", "sma30", "ema50", "sma50", "ema100", "sma100", "ema200", "sma200", "ichimoku", "vwma20", "hma9"] as const;

export interface TvSeries {
  values: Record<string, number[]>;
  votes: Record<string, number[]>;
  osc: number[];
  ma: number[];
  sum: number[];
}

export function tvSeries(bars: Bar[]): TvSeries {
  const n = bars.length;
  const c = bars.map((b) => b.c), h = bars.map((b) => b.h), l = bars.map((b) => b.l), v = bars.map((b) => b.v);
  const val: Record<string, number[]> = {};
  const vote: Record<string, number[]> = {};
  for (const k of [...OSC_NAMES, ...MA_NAMES]) { val[k] = nan(n); vote[k] = new Array(n).fill(0); }

  // RSI(14) Wilder
  const up = nan(n), dn = nan(n);
  for (let i = 1; i < n; i++) { const d = c[i] - c[i - 1]; up[i] = Math.max(d, 0); dn[i] = Math.max(-d, 0); }
  const au = rma(up.slice(1), 14), ad = rma(dn.slice(1), 14);
  const rsi = nan(n);
  for (let i = 1; i < n; i++) { const u = au[i - 1], d = ad[i - 1]; if (Number.isFinite(u)) rsi[i] = d === 0 ? 100 : 100 - 100 / (1 + u / d); }
  val.rsi14 = rsi;

  // Stochastic %K(14,3,3), %D 3
  const raw = nan(n);
  for (let i = 13; i < n; i++) { const a = hh(h, 14, i), b = ll(l, 14, i); raw[i] = a === b ? 50 : (100 * (c[i] - b)) / (a - b); }
  const k = smaS(raw, 3), d = smaS(k, 3);
  val.stoch_k = k;

  // CCI(20)
  const tp = c.map((x, i) => (h[i] + l[i] + x) / 3), tps = smaS(tp, 20), cci = nan(n);
  for (let i = 19; i < n; i++) { let md = 0; for (let j = i - 19; j <= i; j++) md += Math.abs(tp[j] - tps[i]); md /= 20; cci[i] = md === 0 ? 0 : (tp[i] - tps[i]) / (0.015 * md); }
  val.cci20 = cci;

  // ADX(14), +DI, -DI
  const tr = nan(n), pdm = nan(n), mdm = nan(n);
  for (let i = 1; i < n; i++) {
    const u = h[i] - h[i - 1], dd = l[i - 1] - l[i];
    tr[i] = Math.max(h[i] - l[i], Math.abs(h[i] - c[i - 1]), Math.abs(l[i] - c[i - 1]));
    pdm[i] = u > dd && u > 0 ? u : 0; mdm[i] = dd > u && dd > 0 ? dd : 0;
  }
  const rt = rma(tr.slice(1), 14), rp = rma(pdm.slice(1), 14), rm = rma(mdm.slice(1), 14);
  const pdi = nan(n), mdi = nan(n), dx = nan(n);
  for (let i = 1; i < n; i++) if (Number.isFinite(rt[i - 1])) { pdi[i] = (100 * rp[i - 1]) / rt[i - 1]; mdi[i] = (100 * rm[i - 1]) / rt[i - 1]; dx[i] = pdi[i] + mdi[i] === 0 ? 0 : (100 * Math.abs(pdi[i] - mdi[i])) / (pdi[i] + mdi[i]); }
  const adx = nan(n);
  { const dxv = dx.slice(1), r = rma(dxv.map((x) => (Number.isFinite(x) ? x : 0)), 14); for (let i = 1; i < n; i++) if (i - 1 >= 27) adx[i] = r[i - 1]; }
  val.adx14 = adx;

  // Awesome Oscillator, Momentum(10), MACD(12,26,9)
  const med = h.map((x, i) => (x + l[i]) / 2), ao = nan(n), s5 = smaS(med, 5), s34 = smaS(med, 34);
  for (let i = 0; i < n; i++) ao[i] = s5[i] - s34[i];
  val.ao = ao;
  val.mom10 = c.map((x, i) => (i >= 10 ? x - c[i - 10] : NaN));
  const e12 = emaS(c, 12), e26 = emaS(c, 26), macd = e12.map((x, i) => x - e26[i]), sig = emaS(macd, 9);
  val.macd = macd;

  // Stochastic RSI Fast (3,3,14,14)
  const sr = nan(n);
  for (let i = 0; i < n; i++) if (i >= 27) { let a = -Infinity, b = Infinity, ok = true; for (let j = i - 13; j <= i; j++) { if (!Number.isFinite(rsi[j])) ok = false; a = Math.max(a, rsi[j]); b = Math.min(b, rsi[j]); } if (ok) sr[i] = a === b ? 50 : (100 * (rsi[i] - b)) / (a - b); }
  const srk = smaS(sr, 3), srd = smaS(srk, 3);
  val.stochrsi = srk;

  // Williams %R(14), Bull Bear Power, Ultimate Oscillator(7,14,28)
  val.willr14 = nan(n);
  for (let i = 13; i < n; i++) { const a = hh(h, 14, i), b = ll(l, 14, i); val.willr14[i] = a === b ? -50 : (-100 * (a - c[i])) / (a - b); }
  const e13 = emaS(c, 13);
  val.uo = nan(n);
  val.bbp = c.map((_, i) => h[i] - e13[i] + (l[i] - e13[i]));
  const bp = nan(n), trr = nan(n);
  for (let i = 1; i < n; i++) { const lo = Math.min(l[i], c[i - 1]), hi = Math.max(h[i], c[i - 1]); bp[i] = c[i] - lo; trr[i] = hi - lo; }
  const sbp = (m: number) => smaS(bp.slice(1), m), str = (m: number) => smaS(trr.slice(1), m);
  const [b7, b14, b28, t7, t14, t28] = [sbp(7), sbp(14), sbp(28), str(7), str(14), str(28)];
  for (let i = 1; i < n; i++) { const j = i - 1; if (Number.isFinite(b28[j]) && t7[j] > 0 && t14[j] > 0 && t28[j] > 0) val.uo[i] = (100 * (4 * (b7[j] / t7[j]) + 2 * (b14[j] / t14[j]) + b28[j] / t28[j])) / 7; }

  // Oscillator votes
  const at = (x: number[], i: number) => x[i];
  for (let i = 2; i < n; i++) {
    const f = (x: number[]) => Number.isFinite(x[i]) && Number.isFinite(x[i - 1]);
    const set = (name: string, b: boolean, s: boolean) => { vote[name][i] = b ? 1 : s ? -1 : 0; };
    if (f(rsi)) set("rsi14", rsi[i] < 30 && rsi[i - 1] < rsi[i], rsi[i] > 70 && rsi[i - 1] > rsi[i]);
    if (f(k) && f(d)) set("stoch_k", k[i] < 20 && d[i] < 20 && k[i] > d[i] && k[i - 1] < d[i - 1], k[i] > 80 && d[i] > 80 && k[i] < d[i] && k[i - 1] > d[i - 1]);
    if (f(cci)) set("cci20", cci[i] < -100 && cci[i] > cci[i - 1], cci[i] > 100 && cci[i] < cci[i - 1]);
    if (f(adx) && f(pdi) && f(mdi)) set("adx14", adx[i] > 20 && pdi[i - 1] < mdi[i - 1] && pdi[i] > mdi[i], adx[i] > 20 && pdi[i - 1] > mdi[i - 1] && pdi[i] < mdi[i]);
    if (f(ao) && Number.isFinite(ao[i - 2])) set("ao", (ao[i] > 0 && ao[i - 1] < 0) || (ao[i] > 0 && ao[i - 1] > 0 && ao[i] > ao[i - 1] && ao[i - 1] < ao[i - 2]), (ao[i] < 0 && ao[i - 1] > 0) || (ao[i] < 0 && ao[i - 1] < 0 && ao[i] < ao[i - 1] && ao[i - 1] > ao[i - 2]));
    if (f(val.mom10)) set("mom10", val.mom10[i] > val.mom10[i - 1], val.mom10[i] < val.mom10[i - 1]);
    if (Number.isFinite(macd[i]) && Number.isFinite(sig[i])) set("macd", macd[i] > sig[i], macd[i] < sig[i]);
    if (f(srk) && f(srd)) set("stochrsi", srk[i] < 20 && srd[i] < 20 && srk[i] > srd[i] && srk[i - 1] < srd[i - 1], srk[i] > 80 && srd[i] > 80 && srk[i] < srd[i] && srk[i - 1] > srd[i - 1]);
    if (f(val.willr14)) set("willr14", val.willr14[i] < -80 && val.willr14[i] > val.willr14[i - 1], val.willr14[i] > -20 && val.willr14[i] < val.willr14[i - 1]);
    if (Number.isFinite(e13[i - 1])) {
      // Elder's rule: buy in an uptrend (EMA13 rising) when bear power is below zero and rising; sell in a downtrend when bull power is above zero and falling
      const bull = h[i] - e13[i], bull1 = h[i - 1] - e13[i - 1], bear = l[i] - e13[i], bear1 = l[i - 1] - e13[i - 1];
      set("bbp", e13[i] > e13[i - 1] && bear < 0 && bear > bear1, e13[i] < e13[i - 1] && bull > 0 && bull < bull1);
    }
    if (Number.isFinite(val.uo[i])) set("uo", val.uo[i] > 70, val.uo[i] < 30);
  }

  // Moving averages: price above the average votes buy, below sells
  const put = (name: string, x: number[]) => { val[name] = x; for (let i = 0; i < n; i++) if (Number.isFinite(x[i])) vote[name][i] = c[i] > x[i] ? 1 : c[i] < x[i] ? -1 : 0; };
  for (const m of [10, 20, 30, 50, 100, 200]) { put(`ema${m}`, emaS(c, m)); put(`sma${m}`, smaS(c, m)); }
  const vw = nan(n);
  for (let i = 19; i < n; i++) { let a = 0, b = 0; for (let j = i - 19; j <= i; j++) { a += c[j] * v[j]; b += v[j]; } if (b > 0) vw[i] = a / b; }
  put("vwma20", vw);
  { const w1 = wmaS(c, 4), w2 = wmaS(c, 9), diff = c.map((_, i) => 2 * w1[i] - w2[i]); put("hma9", wmaS(diff, 3)); }
  // Ichimoku base line (26): votes only when conversion, cloud, price and the lagging comparison all agree
  const base = nan(n), conv = nan(n), spA = nan(n), spB = nan(n);
  for (let i = 51; i < n; i++) { base[i] = (hh(h, 26, i) + ll(l, 26, i)) / 2; conv[i] = (hh(h, 9, i) + ll(l, 9, i)) / 2; }
  for (let i = 77; i < n; i++) { spA[i] = (base[i - 26] + conv[i - 26]) / 2; spB[i] = (hh(h, 52, i - 26) + ll(l, 52, i - 26)) / 2; }
  val.ichimoku = base;
  val.ichi_conv = conv; val.ichi_spanA = spA; val.ichi_spanB = spB;
  for (let i = 77; i < n; i++) {
    // Four-part agreement: conversion vs base, the two spans, price vs the leading span, and price vs its close 26 sessions ago
    vote.ichimoku[i] = conv[i] > base[i] && spA[i] > spB[i] && c[i] > spA[i] && c[i] > c[i - 26] ? 1
      : conv[i] < base[i] && spA[i] < spB[i] && c[i] < spA[i] && c[i] < c[i - 26] ? -1 : 0;
  }

  const osc = nan(n), ma = nan(n), sum = nan(n);
  for (let i = 250; i < n; i++) {
    let o = 0, m = 0;
    for (const name of OSC_NAMES) o += vote[name][i];
    for (const name of MA_NAMES) m += vote[name][i];
    osc[i] = o / OSC_NAMES.length; ma[i] = m / MA_NAMES.length; sum[i] = (o + m) / (OSC_NAMES.length + MA_NAMES.length);
  }
  void at;
  return { values: val, votes: vote, osc, ma, sum };
}

/** TradingView's rating words from an average vote. */
export const ratingWord = (x: number) => (x > 0.5 ? "Strong buy" : x > 0.1 ? "Buy" : x >= -0.1 ? "Neutral" : x >= -0.5 ? "Sell" : "Strong sell");
