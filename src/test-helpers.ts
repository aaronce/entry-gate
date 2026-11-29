// Synthetic bars and a fake MarketData for tests. Not imported by runtime code.
import type { Bar } from "./indicators.ts";
import type { IntradayFrame, LatestQuote, LatestTrade, MarketData } from "./market-data.ts";

/** Deterministic PRNG (mulberry32). */
export function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Weekday dates starting at `start` (UTC), `n` of them. */
export function sessions(start: string, n: number): string[] {
  const out: string[] = [];
  const d = new Date(`${start}T00:00:00Z`);
  while (out.length < n) {
    const wd = d.getUTCDay();
    if (wd !== 0 && wd !== 6) out.push(d.toISOString().slice(0, 10));
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return out;
}

/** Bars from a close path: open = previous close, high/low = max/min(open, close) +/- `range`. */
export function barsFromCloses(closes: number[], start = "2024-01-02", range = 0.5): Bar[] {
  const ds = sessions(start, closes.length);
  return closes.map((c, i) => {
    const o = i === 0 ? c : closes[i - 1];
    return { t: `${ds[i]}T05:00:00Z`, o, h: Math.max(o, c) + range, l: Math.min(o, c) - range, c, v: 1e6 };
  });
}

/** Random walk with drift (per-session log return mean `mu`, sd `sigma`). */
export function walk(n: number, seed: number, start = 100, mu = 0.0003, sigma = 0.015): number[] {
  const r = rng(seed);
  const out = [start];
  for (let i = 1; i < n; i++) {
    // Box-Muller
    const z = Math.sqrt(-2 * Math.log(r() + 1e-12)) * Math.cos(2 * Math.PI * r());
    out.push(out[i - 1] * Math.exp(mu + sigma * z));
  }
  return out;
}

/** Sideways chop for `flat` sessions, then a steady rally of `rallyPct` total over `rally` sessions. */
export function flatThenRally(flat: number, rally: number, rallyPct: number, seed = 1): number[] {
  const base = walk(flat, seed, 100, 0, 0.01);
  const last = base[base.length - 1];
  const step = Math.pow(1 + rallyPct, 1 / rally);
  for (let i = 1; i <= rally; i++) base.push(last * Math.pow(step, i));
  return base;
}

export class FakeData implements MarketData {
  calls = { bars: 0, trade: 0 };
  private readonly bars: Record<string, Bar[]>;
  private readonly trades: Record<string, LatestTrade | null>;
  /** Optional intraday bars keyed `SYMBOL|frame`, and quotes keyed by symbol. */
  intraday: Record<string, Bar[]> = {};
  quotes: Record<string, LatestQuote | null> = {};
  constructor(bars: Record<string, Bar[]>, trades: Record<string, LatestTrade | null> = {}) {
    this.bars = bars;
    this.trades = trades;
  }
  async intradayBars(symbol: string, frame: IntradayFrame, _startIso: string): Promise<Bar[]> {
    return this.intraday[`${symbol}|${frame}`] ?? [];
  }
  async latestQuote(symbol: string): Promise<LatestQuote | null> {
    return this.quotes[symbol] ?? null;
  }
  async dailyBars(symbol: string, _sessions: number): Promise<Bar[]> {
    this.calls.bars++;
    return this.bars[symbol] ?? [];
  }
  async latestTrade(symbol: string): Promise<LatestTrade | null> {
    this.calls.trade++;
    return this.trades[symbol] ?? null;
  }
}
