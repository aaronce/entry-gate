// Opt-in descriptive blocks: indicators on several timeframes, volume pressure and a volume-at-price profile, and the
// top of the book. DESCRIPTIVE ONLY (AGENTS.md rule 8): nothing here feeds the score, the verdict or the entry zone,
// and nothing here is a registered hypothesis. Pure functions; service.ts does the fetching.
//
// What this can and cannot say about "where orders are sitting": Alpaca's stock data has no depth of book (only crypto
// does). The `book` block is the top of the book: the best bid and ask and their sizes. On the free IEX feed that is IEX's
// own book, a few percent of US volume, so read the imbalance as a weak hint. The volume blocks are traded volume (what
// already happened), not resting orders.
import { ema, sma, wilderRsi, day, round, type Bar } from "./indicators.ts";
import { etDate, type LatestQuote } from "./market-data.ts";

export const EXTRA_PARTS = ["timeframes", "flow", "book"] as const;
export type ExtraPart = (typeof EXTRA_PARTS)[number];

/** `include=timeframes,flow,book` or `all`. Unknown words are rejected so a typo never silently returns less. */
export function parseInclude(raw: string | null | undefined): Set<ExtraPart> | null {
  const words = (raw ?? "").split(",").map((w) => w.trim().toLowerCase()).filter(Boolean);
  if (words.length === 0) return null;
  const out = new Set<ExtraPart>();
  for (const w of words) {
    if (w === "all") for (const p of EXTRA_PARTS) out.add(p);
    else if ((EXTRA_PARTS as readonly string[]).includes(w)) out.add(w as ExtraPart);
    else throw new Error(`include must be a comma list of ${EXTRA_PARTS.join(", ")} or all, got "${w}"`);
  }
  return out;
}

const nn = (x: number | undefined, dp = 4): number | null => (x === undefined || !Number.isFinite(x) ? null : round(x, dp));
const last = (x: number[]) => x[x.length - 1];

// ---------------------------------------------------------------------------------------------------------------------
// Multiple timeframes

export type Frame = "1Hour" | "1Day" | "1Week" | "1Month";

export interface FrameBlock {
  /** Bars in the series, the in-progress one included. */
  bars: number;
  /** Close of the in-progress bar: the judged price. */
  close: number;
  ema20: number | null;
  ema50: number | null;
  sma50: number | null;
  sma200: number | null;
  rsi14: number | null;
  pct_vs_ema20: number | null;
  pct_vs_sma50: number | null;
  pct_vs_sma200: number | null;
  /** ema20 > sma50 > sma200 = bullish, the reverse = bearish, else mixed; null when any is missing. */
  ma_stack: "bullish" | "bearish" | "mixed" | null;
}

/** Indicators on a close series whose last value is the live (in-progress bar) close. */
export function frameBlock(closes: number[]): FrameBlock | null {
  if (closes.length === 0) return null;
  const px = last(closes);
  const e20 = last(ema(closes, 20));
  const e50 = last(ema(closes, 50));
  const s50 = last(sma(closes, 50));
  const s200 = last(sma(closes, 200));
  const rsi = last(wilderRsi(closes, 14));
  const pct = (m: number) => (Number.isFinite(m) && m > 0 ? round((px / m - 1) * 100, 3) : null);
  const stack = [e20, s50, s200].every(Number.isFinite) ? (e20 > s50 && s50 > s200 ? "bullish" : e20 < s50 && s50 < s200 ? "bearish" : "mixed") : null;
  return {
    bars: closes.length,
    close: round(px, 4),
    ema20: nn(e20), ema50: nn(e50), sma50: nn(s50), sma200: nn(s200), rsi14: nn(rsi, 2),
    pct_vs_ema20: pct(e20), pct_vs_sma50: pct(s50), pct_vs_sma200: pct(s200),
    ma_stack: stack,
  };
}

/** Monday of the week containing a YYYY-MM-DD date. */
export function weekKey(d: string): string {
  const x = new Date(`${d}T00:00:00Z`);
  x.setUTCDate(x.getUTCDate() - ((x.getUTCDay() + 6) % 7));
  return x.toISOString().slice(0, 10);
}

/** Close of each period (last close in it), in order. `dates` and `closes` are parallel, ascending. */
export function periodCloses(dates: string[], closes: number[], key: (d: string) => string): number[] {
  const out: number[] = [];
  let cur = "";
  for (let i = 0; i < dates.length; i++) {
    const k = key(dates[i]);
    if (k === cur) out[out.length - 1] = closes[i];
    else {
      out.push(closes[i]);
      cur = k;
    }
  }
  return out;
}

export interface TimeframeInput {
  /** Daily bars strictly before the judged session, ascending (long history: monthly SMA200 needs 200 months). */
  completed: Bar[];
  price: number;
  session: string;
  /** Hourly bars up to now (live queries only), and the time of the judged price. */
  hourly?: Bar[] | null;
  priceTime?: string | null;
}

export function multiTimeframe(inp: TimeframeInput): { frames: Record<Frame, FrameBlock | null>; notes: string[] } {
  const notes: string[] = [];
  const dates = [...inp.completed.map(day), inp.session];
  const closes = [...inp.completed.map((b) => b.c), inp.price];
  const frames: Record<Frame, FrameBlock | null> = {
    "1Hour": null,
    "1Day": frameBlock(closes),
    "1Week": frameBlock(periodCloses(dates, closes, weekKey)),
    "1Month": frameBlock(periodCloses(dates, closes, (d) => d.slice(0, 7))),
  };
  if (inp.hourly && inp.hourly.length) {
    const hc = inp.hourly.map((b) => b.c);
    const lastBar = inp.hourly[inp.hourly.length - 1];
    const priceMs = inp.priceTime ? Date.parse(inp.priceTime) : NaN;
    const barEnd = Date.parse(lastBar.t) + 3_600_000;
    if (Number.isFinite(priceMs) && priceMs >= barEnd) hc.push(inp.price);
    else hc[hc.length - 1] = inp.price;
    frames["1Hour"] = frameBlock(hc);
  } else notes.push("1Hour: not available (hourly bars are live-only and none came back)");
  for (const f of ["1Hour", "1Day", "1Week", "1Month"] as Frame[]) {
    const b = frames[f];
    if (!b) continue;
    const missing = (["ema20", "ema50", "sma50", "sma200", "rsi14"] as const).filter((k) => b[k] === null);
    if (missing.length) notes.push(`${f}: ${missing.join(", ")} need more history than the data source returned (${b.bars} bars)`);
  }
  return { frames, notes };
}

// ---------------------------------------------------------------------------------------------------------------------
// Volume pressure and volume-at-price

export interface FlowBlock {
  bars: number;
  volume: number;
  up_pct: number;
  down_pct: number;
  /** (up - down) / total volume, in percent: positive = more volume traded on rising bars. */
  net_pct: number;
  /** Chaikin-style money flow: volume weighted by where each bar closed in its range, / total volume, -100..100. */
  money_flow_pct: number | null;
  lean: "up" | "down" | "balanced";
}

/** |net_pct| above this reads as a lean; descriptive, not calibrated. */
export const LEAN_NET_PCT = 10;

function flowOf(bars: Bar[], up: (b: Bar, i: number) => number): FlowBlock | null {
  let vol = 0, upV = 0, downV = 0, mf = 0, mfVol = 0;
  bars.forEach((b, i) => {
    if (!(b.v > 0)) return;
    vol += b.v;
    const d = up(b, i);
    if (d > 0) upV += b.v;
    else if (d < 0) downV += b.v;
    if (b.h > b.l) {
      mf += b.v * ((2 * b.c - b.h - b.l) / (b.h - b.l));
      mfVol += b.v;
    }
  });
  if (vol === 0) return null;
  const net = ((upV - downV) / vol) * 100;
  return {
    bars: bars.length,
    volume: Math.round(vol),
    up_pct: round((upV / vol) * 100, 2),
    down_pct: round((downV / vol) * 100, 2),
    net_pct: round(net, 2),
    money_flow_pct: mfVol > 0 ? round((mf / mfVol) * 100, 2) : null,
    lean: net > LEAN_NET_PCT ? "up" : net < -LEAN_NET_PCT ? "down" : "balanced",
  };
}

export interface ProfileBlock {
  sessions: number;
  low: number;
  high: number;
  /** Mid-price of the highest-volume bin (point of control) and its distance from the price. */
  poc: number;
  price_vs_poc_pct: number;
  /** Range holding 70% of the volume, grown out from the point of control. */
  value_area_low: number;
  value_area_high: number;
  volume_above_price_pct: number;
  volume_below_price_pct: number;
  /** Highest-volume bin above and below the price, with its share of the window's volume. */
  heaviest_above: { price: number; volume_pct: number } | null;
  heaviest_below: { price: number; volume_pct: number } | null;
}

export const PROFILE_BINS = 24;

/** Volume by typical price (high+low+close)/3 of each bar, in PROFILE_BINS equal bins between the window's low and high. */
export function volumeProfile(bars: Bar[], price: number, sessions: number): ProfileBlock | null {
  const usable = bars.filter((b) => b.v > 0 && b.h >= b.l);
  if (usable.length === 0) return null;
  const lo = Math.min(...usable.map((b) => b.l));
  const hi = Math.max(...usable.map((b) => b.h));
  if (!(hi > lo)) return null;
  const w = (hi - lo) / PROFILE_BINS;
  const vols = new Array<number>(PROFILE_BINS).fill(0);
  let total = 0;
  for (const b of usable) {
    const tp = (b.h + b.l + b.c) / 3;
    vols[Math.min(PROFILE_BINS - 1, Math.max(0, Math.floor((tp - lo) / w)))] += b.v;
    total += b.v;
  }
  const mid = (i: number) => lo + (i + 0.5) * w;
  let poc = 0;
  vols.forEach((v, i) => { if (v > vols[poc]) poc = i; });
  let a = poc, z = poc, acc = vols[poc];
  while (acc < 0.7 * total && (a > 0 || z < PROFILE_BINS - 1)) {
    const left = a > 0 ? vols[a - 1] : -1;
    const right = z < PROFILE_BINS - 1 ? vols[z + 1] : -1;
    if (left >= right) acc += vols[--a];
    else acc += vols[++z];
  }
  let above = 0, below = 0, bestUp = -1, bestDn = -1;
  vols.forEach((v, i) => {
    if (mid(i) > price) {
      above += v;
      if (bestUp < 0 || v > vols[bestUp]) bestUp = i;
    } else {
      below += v;
      if (bestDn < 0 || v > vols[bestDn]) bestDn = i;
    }
  });
  const node = (i: number) => (i < 0 || vols[i] === 0 ? null : { price: round(mid(i), 2), volume_pct: round((vols[i] / total) * 100, 2) });
  return {
    sessions,
    low: round(lo, 2), high: round(hi, 2),
    poc: round(mid(poc), 2),
    price_vs_poc_pct: round((price / mid(poc) - 1) * 100, 2),
    value_area_low: round(lo + a * w, 2),
    value_area_high: round(lo + (z + 1) * w, 2),
    volume_above_price_pct: round((above / total) * 100, 2),
    volume_below_price_pct: round((below / total) * 100, 2),
    heaviest_above: node(bestUp),
    heaviest_below: node(bestDn),
  };
}

export interface FlowInput {
  /** Daily bars strictly before the judged session. */
  completed: Bar[];
  /** 5-minute bars covering the last few sessions up to now (live queries only). */
  intraday?: Bar[] | null;
  session: string;
  price: number;
}

export const FLOW_PROFILE_SESSIONS = 5;

export function flowAndProfile(inp: FlowInput): {
  flow: { today: FlowBlock | null; last_5_sessions: FlowBlock | null; daily_20: FlowBlock | null; method: string };
  volume_profile: ProfileBlock | null;
  notes: string[];
} {
  const notes: string[] = [];
  const dailyTail = inp.completed.slice(-21);
  const daily20 = flowOf(dailyTail.slice(1), (b, i) => b.c - dailyTail[i].c);
  let today: FlowBlock | null = null;
  let five: FlowBlock | null = null;
  let profile: ProfileBlock | null = null;
  if (inp.intraday && inp.intraday.length) {
    const byDay = new Map<string, Bar[]>();
    for (const b of inp.intraday) {
      const d = etDate(b.t);
      if (d > inp.session) continue;
      (byDay.get(d) ?? byDay.set(d, []).get(d)!).push(b);
    }
    const days = [...byDay.keys()].sort().slice(-FLOW_PROFILE_SESSIONS);
    const window = days.flatMap((d) => byDay.get(d)!);
    const bar = (b: Bar) => b.c - b.o;
    today = days.includes(inp.session) ? flowOf(byDay.get(inp.session)!, bar) : null;
    five = flowOf(window, bar);
    profile = volumeProfile(window, inp.price, days.length);
    if (!today) notes.push(`flow.today: no 5-minute bars for ${inp.session} yet`);
  } else notes.push("flow.today, flow.last_5_sessions and volume_profile: no 5-minute bars (live-only; none came back)");
  return {
    flow: {
      today, last_5_sessions: five, daily_20: daily20,
      method: "5-minute windows: a bar counts as up when it closed above its open; daily_20: up when the close is above the prior close. Traded volume on the feed's venues, not resting orders.",
    },
    volume_profile: profile,
    notes,
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Top of book

export interface BookBlock {
  bid: number;
  ask: number;
  bid_size: number;
  ask_size: number;
  size_unit: "round_lots";
  spread: number;
  spread_bps: number;
  mid: number;
  /** (bid size - ask size) / (bid size + ask size), -1..1: positive = more size waiting to buy at the best bid. */
  imbalance: number;
  /** Size-weighted price (bid*ask_size + ask*bid_size)/(sizes): leans towards the thinner side. */
  microprice: number;
  microprice_vs_mid_bps: number;
  /** null when the quote is stale (see `stale`): an old or very wide quote says nothing about the book now. */
  lean: "bid" | "ask" | "balanced" | null;
  /** True when the quote is older than STALE_QUOTE_S before the judged price, or wider than STALE_SPREAD_BPS. */
  stale: boolean;
  quote_time: string;
  /** Seconds from the quote to the judged price's trade (null when unknown). */
  quote_age_s: number | null;
  scope: string;
}

export const BOOK_LEAN = 0.2;
export const STALE_QUOTE_S = 300;
export const STALE_SPREAD_BPS = 200;

export function bookBlock(q: LatestQuote | null, priceTime: string | null, feed: string): { book: BookBlock | null; notes: string[] } {
  if (!q) return { book: null, notes: ["book: no quote came back"] };
  if (!(q.bid > 0 && q.ask > 0 && q.ask >= q.bid) || !(q.bidSize + q.askSize > 0)) {
    return { book: null, notes: ["book: the quote is empty or crossed (market closed or no two-sided quote)"] };
  }
  const mid = (q.bid + q.ask) / 2;
  const tot = q.bidSize + q.askSize;
  const imb = (q.bidSize - q.askSize) / tot;
  const micro = (q.bid * q.askSize + q.ask * q.bidSize) / tot;
  const age = priceTime ? Math.round((Date.parse(priceTime) - Date.parse(q.t)) / 1000) : null;
  const spreadBps = ((q.ask - q.bid) / mid) * 1e4;
  const stale = (age !== null && Number.isFinite(age) && age > STALE_QUOTE_S) || spreadBps > STALE_SPREAD_BPS;
  return {
    book: {
      bid: round(q.bid, 4), ask: round(q.ask, 4), bid_size: q.bidSize, ask_size: q.askSize, size_unit: "round_lots",
      spread: round(q.ask - q.bid, 4), spread_bps: round(((q.ask - q.bid) / mid) * 1e4, 2), mid: round(mid, 4),
      imbalance: round(imb, 3), microprice: round(micro, 4), microprice_vs_mid_bps: round(((micro - mid) / mid) * 1e4, 2),
      lean: stale ? null : imb > BOOK_LEAN ? "bid" : imb < -BOOK_LEAN ? "ask" : "balanced",
      stale,
      quote_time: q.t, quote_age_s: age !== null && Number.isFinite(age) ? age : null,
      scope: feed === "sip"
        ? "national best bid and offer only; Alpaca provides no depth of book for US stocks"
        : "the IEX exchange's own best bid and offer only (a few percent of US volume); Alpaca provides no depth of book for US stocks",
    },
    notes: stale ? [`book: the quote is stale (older than ${STALE_QUOTE_S}s before the judged price, or wider than ${STALE_SPREAD_BPS} bps), typical after the close on the IEX feed; lean withheld`] : [],
  };
}
