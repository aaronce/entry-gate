// Pure numeric helpers (pandas semantics):
// series are number[] with NaN for "not enough history yet", every value at index t uses data up to and including t only.

export interface Bar {
  /** ISO timestamp or date; only the first 10 chars (YYYY-MM-DD) are used. */
  t: string;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
}

export type Series = number[];

export const day = (b: Bar) => b.t.slice(0, 10);

export const mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length;

/** Sample standard deviation (ddof=1, pandas default). */
export function std1(v: number[]): number {
  if (v.length < 2) return NaN;
  const m = mean(v);
  return Math.sqrt(v.reduce((a, b) => a + (b - m) * (b - m), 0) / (v.length - 1));
}

/** Simple moving average; NaN until `n` values exist. */
export function sma(x: Series, n: number): Series {
  const out = new Array<number>(x.length).fill(NaN);
  let sum = 0;
  for (let t = 0; t < x.length; t++) {
    sum += x[t];
    if (t >= n) sum -= x[t - n];
    if (t >= n - 1) out[t] = sum / n;
  }
  return out;
}

/** pandas ewm(span=n, adjust=False, min_periods=n).mean(): seeded with x[0], NaN until n observations. */
export function ema(x: Series, n: number): Series {
  const a = 2 / (n + 1);
  const out = new Array<number>(x.length).fill(NaN);
  let y = NaN;
  for (let t = 0; t < x.length; t++) {
    y = t === 0 ? x[0] : (1 - a) * y + a * x[t];
    if (t >= n - 1) out[t] = y;
  }
  return out;
}

/** One more EMA step: what the EMA would be if `next` were appended. */
export function emaStep(prev: number, next: number, n: number): number {
  const a = 2 / (n + 1);
  return (1 - a) * prev + a * next;
}

/** Wilder RSI (SMA seed over the first n changes, then (prev*(n-1)+x)/n), as risk-gate.ts wilderRsi. */
export function wilderRsi(c: Series, n = 14): Series {
  const out = new Array<number>(c.length).fill(NaN);
  const st = wilderRsiState(c, n);
  if (!st) return out;
  for (const [t, v] of st.history) out[t] = v;
  return out;
}

export interface RsiState {
  avgGain: number;
  avgLoss: number;
  lastClose: number;
  n: number;
  history: [number, number][];
}

/** Final Wilder averages after consuming `c`, so a provisional next close can be evaluated in O(1) (rsiWithNext). */
export function wilderRsiState(c: Series, n = 14): RsiState | null {
  if (c.length <= n) return null;
  let ag = 0;
  let al = 0;
  for (let k = 1; k <= n; k++) {
    const d = c[k] - c[k - 1];
    if (d > 0) ag += d;
    else al -= d;
  }
  ag /= n;
  al /= n;
  const history: [number, number][] = [[n, rsiFrom(ag, al)]];
  for (let k = n + 1; k < c.length; k++) {
    const d = c[k] - c[k - 1];
    ag = (ag * (n - 1) + (d > 0 ? d : 0)) / n;
    al = (al * (n - 1) + (d < 0 ? -d : 0)) / n;
    history.push([k, rsiFrom(ag, al)]);
  }
  return { avgGain: ag, avgLoss: al, lastClose: c[c.length - 1], n, history };
}

export function rsiFrom(ag: number, al: number): number {
  return al === 0 ? (ag > 0 ? 100 : 50) : 100 - 100 / (1 + ag / al);
}

/** RSI if `next` were the next close. Monotone non-decreasing in `next`. */
export function rsiWithNext(st: RsiState, next: number): number {
  const d = next - st.lastClose;
  const ag = (st.avgGain * (st.n - 1) + (d > 0 ? d : 0)) / st.n;
  const al = (st.avgLoss * (st.n - 1) + (d < 0 ? -d : 0)) / st.n;
  return rsiFrom(ag, al);
}

/** Wilder ATR: true range, SMA seed over the first n TRs, then Wilder smoothing. NaN until n TRs exist. */
export function atr(bars: Bar[], n = 14): Series {
  const out = new Array<number>(bars.length).fill(NaN);
  if (bars.length <= n) return out;
  const tr = (k: number) => {
    const b = bars[k];
    const pc = bars[k - 1].c;
    return Math.max(b.h - b.l, Math.abs(b.h - pc), Math.abs(b.l - pc));
  };
  let a = 0;
  for (let k = 1; k <= n; k++) a += tr(k);
  a /= n;
  out[n] = a;
  for (let k = n + 1; k < bars.length; k++) {
    a = (a * (n - 1) + tr(k)) / n;
    out[k] = a;
  }
  return out;
}

export const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));

/** Linear ramp: 0 at or below `lo`, 100 at or above `hi`. */
export function ramp(x: number, lo: number, hi: number): number {
  return clamp(((x - lo) / (hi - lo)) * 100, 0, 100);
}

/** Floor to the cent (a limit derived from this never exceeds the computed level). */
export const floorCents = (x: number) => Math.floor(x * 100 + 1e-9) / 100;
export const round = (x: number, dp = 4) => Math.round(x * 10 ** dp) / 10 ** dp;
