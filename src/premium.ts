// Entry-premium indicator (design: docs/design.md).
//
// Question it answers: "if I bought TICKER right now, would I be paying a premium on price action alone, and if so what
// price range would be a fairer entry?" It looks ONLY at price action (no fundamentals, no news): how far the price sits
// above its own short and medium trend, in units of the stock's own volatility (ATR), plus short-term momentum heat.
//
// Convention (the key to keeping it monotone and replayable): every ANCHOR (EMA20, SMA50, ATR14, 20-day mean/std, the
// close five sessions back, the Wilder RSI averages) comes from COMPLETED daily bars only. The price being judged, `p`,
// is "today": the latest trade intraday, or today's close when judged after the close / in a replay. Every component is
// then non-decreasing in `p`, so the fair-entry ceiling is found by bisection on `p` (fairCeiling).
//
// Nothing here is calibrated. The weights, ramps and verdict cut-offs are priors (PARAMS_VERSION carries "uncalibrated").
// Simple pullback-waiting rules often fail to beat buying immediately, so treat the verdict as a hypothesis until
// replay.ts / shadow.ts say otherwise.
import {
  atr, clamp, ema, floorCents, mean, ramp, round, rsiWithNext, sma, std1, wilderRsiState, day,
  type Bar, type RsiState,
} from "./indicators.ts";

/**
 * v1 (2026-11-29): the two moving-average extension components keep their place but carry the least weight (0.10 each);
 * RSI and z20 0.25 each, the five-session burst 0.30. Literature review (docs/design.md §2): distance above the moving
 * averages tends to precede continuation, not reversal, at 1-6 months, while the short burst is the only component with
 * some support for near-term reversal. Ramps and cut-offs unchanged. v0 was 0.30 / 0.20 / 0.20 / 0.15 / 0.15.
 */
export const PARAMS_VERSION = "v1-uncalibrated";

/** Completed bars required: SMA50 plus slack for the ATR/RSI seeds to settle. */
export const MIN_BARS = 60;

export type Verdict = "FAIR" | "STRETCHED" | "PREMIUM";

export type ComponentKey = "ext_ema20_atr" | "ext_sma50_atr" | "rsi14" | "z20" | "run5_atr";

export interface Params {
  /** Each component maps its raw value to a 0..100 "heat" sub-score by a linear ramp [lo, hi], then a weighted mean. */
  components: Record<ComponentKey, { lo: number; hi: number; weight: number }>;
  /** score < fairBelow => FAIR; score >= premiumAt => PREMIUM; in between STRETCHED. */
  fairBelow: number;
  premiumAt: number;
  /** Width of the suggested entry zone below the fair ceiling, in ATRs. */
  zoneWidthAtr: number;
  /** Narrowest zone allowed after flooring at SMA50, in ATRs. */
  minZoneWidthAtr: number;
}

export const DEFAULT_PARAMS: Params = {
  components: {
    // (price - EMA20) / ATR14: the main "how far has it run from its short trend" measure.
    ext_ema20_atr: { lo: 0.5, hi: 3.0, weight: 0.1 },
    // (price - SMA50) / ATR14: distance from the medium trend.
    ext_sma50_atr: { lo: 1.0, hi: 6.0, weight: 0.1 },
    // Wilder RSI14 with `p` as the provisional close.
    rsi14: { lo: 55, hi: 80, weight: 0.25 },
    // (price - 20-day mean) / 20-day std: Bollinger z.
    z20: { lo: 0.5, hi: 2.5, weight: 0.25 },
    // (price - close 5 sessions back) / ATR14: a short burst.
    run5_atr: { lo: 0.5, hi: 4.0, weight: 0.3 },
  },
  fairBelow: 35,
  premiumAt: 60,
  zoneWidthAtr: 1.0,
  minZoneWidthAtr: 0.25,
};

export interface Anchors {
  as_of: string; // date of the last completed bar
  last_close: number;
  ema20: number;
  sma50: number;
  mean20: number;
  std20: number;
  atr14: number;
  close_5_back: number;
  low_20d: number;
  high_20d: number;
  rsi: RsiState;
}

/** Anchors from completed bars (ascending). Throws when there is not enough history. */
export function computeAnchors(bars: Bar[]): Anchors {
  if (bars.length < MIN_BARS) throw new Error(`need at least ${MIN_BARS} completed daily bars, got ${bars.length}`);
  const closes = bars.map((b) => b.c);
  const last = bars.length - 1;
  const last20 = closes.slice(-20);
  const rsi = wilderRsiState(closes, 14);
  const a: Anchors = {
    as_of: day(bars[last]),
    last_close: closes[last],
    ema20: ema(closes, 20)[last],
    sma50: sma(closes, 50)[last],
    mean20: mean(last20),
    std20: std1(last20),
    atr14: atr(bars, 14)[last],
    // `p` is "today" (index last+1), so five sessions before it is index last-4.
    close_5_back: closes[last - 4],
    low_20d: Math.min(...bars.slice(-20).map((b) => b.l)),
    high_20d: Math.max(...bars.slice(-20).map((b) => b.h)),
    rsi: rsi!,
  };
  for (const [k, v] of Object.entries(a)) {
    if (typeof v === "number" && !Number.isFinite(v)) throw new Error(`anchor ${k} is not finite (bad bars?)`);
  }
  if (!(a.atr14 > 0)) throw new Error("ATR14 is zero; cannot normalise");
  return a;
}

export function rawComponents(p: number, a: Anchors): Record<ComponentKey, number> {
  return {
    ext_ema20_atr: (p - a.ema20) / a.atr14,
    ext_sma50_atr: (p - a.sma50) / a.atr14,
    rsi14: rsiWithNext(a.rsi, p),
    // A flat 20-day window (std 0) carries no stretch information.
    z20: a.std20 > 0 ? (p - a.mean20) / a.std20 : 0,
    run5_atr: (p - a.close_5_back) / a.atr14,
  };
}

export function scoreAt(p: number, a: Anchors, params: Params = DEFAULT_PARAMS): number {
  const raw = rawComponents(p, a);
  let s = 0;
  let w = 0;
  for (const k of Object.keys(params.components) as ComponentKey[]) {
    const c = params.components[k];
    s += c.weight * ramp(raw[k], c.lo, c.hi);
    w += c.weight;
  }
  return s / w;
}

export function verdictFor(score: number, params: Params = DEFAULT_PARAMS): Verdict {
  if (score < params.fairBelow) return "FAIR";
  if (score >= params.premiumAt) return "PREMIUM";
  return "STRETCHED";
}

/**
 * Highest price <= `p` at which the score is below `fairBelow` (bisection; the score is non-decreasing in price).
 * Returns `p` itself when `p` is already FAIR.
 */
export function fairCeiling(p: number, a: Anchors, params: Params = DEFAULT_PARAMS): number {
  if (scoreAt(p, a, params) < params.fairBelow) return p;
  let lo = Math.min(p, a.sma50) - 5 * a.atr14;
  if (lo <= 0) lo = p * 0.01;
  if (scoreAt(lo, a, params) >= params.fairBelow) return lo; // pathological; never seen with sane params
  let hi = p;
  for (let i = 0; i < 60 && hi - lo > 1e-4; i++) {
    const mid = (lo + hi) / 2;
    if (scoreAt(mid, a, params) < params.fairBelow) lo = mid;
    else hi = mid;
  }
  return lo;
}

export interface EntryZone {
  low: number;
  high: number;
  /** How much above the zone's top the judged price is (0 when already inside or below). */
  premium_pct: number;
  /** Distance from the judged price down to the zone's top. */
  pullback_pct: number;
  basis: string;
}

export function entryZone(p: number, a: Anchors, params: Params = DEFAULT_PARAMS): EntryZone {
  const ceiling = fairCeiling(p, a, params);
  const high = floorCents(ceiling);
  let low = ceiling - params.zoneWidthAtr * a.atr14;
  let basis = `fair ceiling (score < ${params.fairBelow}) down ${params.zoneWidthAtr} ATR`;
  // Below the 50-day average is "technical breakdown" territory, not a bargain: floor there.
  if (a.sma50 < ceiling && a.sma50 > low) {
    low = Math.min(a.sma50, ceiling - params.minZoneWidthAtr * a.atr14);
    basis += ", floored at SMA50";
  }
  const lowC = floorCents(Math.max(low, 0.01));
  return {
    low: lowC,
    high,
    premium_pct: round(Math.max(0, p / ceiling - 1) * 100, 2),
    pullback_pct: round(Math.max(0, 1 - ceiling / p) * 100, 2),
    basis,
  };
}

export interface ComponentView {
  value: number;
  heat: number;
  weight: number;
}

export interface Evaluation {
  as_of: string;
  price: number;
  verdict: Verdict;
  /** true only for PREMIUM: buying now pays a premium on price action. */
  premium: boolean;
  /** true only for FAIR. STRETCHED is neither: buyable, but a limit inside the zone is better. */
  good_time_to_buy: boolean;
  score: number;
  components: Record<ComponentKey, ComponentView>;
  entry_zone: EntryZone;
  levels: { last_close: number; ema20: number; sma50: number; atr14: number; mean20: number; std20: number; low_20d: number; high_20d: number };
  params_version: string;
  summary: string;
}

/** Judge price `p` against completed `bars` (ascending, ending the session before `p`'s). */
export function evaluate(bars: Bar[], p: number, params: Params = DEFAULT_PARAMS): Evaluation {
  if (!(p > 0)) throw new Error("price must be positive");
  const a = computeAnchors(bars);
  return evaluateWithAnchors(a, p, params);
}

export function evaluateWithAnchors(a: Anchors, p: number, params: Params = DEFAULT_PARAMS): Evaluation {
  const raw = rawComponents(p, a);
  const components = {} as Record<ComponentKey, ComponentView>;
  for (const k of Object.keys(params.components) as ComponentKey[]) {
    const c = params.components[k];
    components[k] = { value: round(raw[k], 3), heat: round(ramp(raw[k], c.lo, c.hi), 1), weight: c.weight };
  }
  const score = round(clamp(scoreAt(p, a, params), 0, 100), 1);
  const verdict = verdictFor(score, params);
  const zone = entryZone(p, a, params);
  return {
    as_of: a.as_of,
    price: round(p, 4),
    verdict,
    premium: verdict === "PREMIUM",
    good_time_to_buy: verdict === "FAIR",
    score,
    components,
    entry_zone: zone,
    levels: {
      last_close: round(a.last_close, 4),
      ema20: round(a.ema20, 4),
      sma50: round(a.sma50, 4),
      atr14: round(a.atr14, 4),
      mean20: round(a.mean20, 4),
      std20: round(a.std20, 4),
      low_20d: round(a.low_20d, 4),
      high_20d: round(a.high_20d, 4),
    },
    params_version: PARAMS_VERSION,
    summary: summarise(verdict, score, p, zone),
  };
}

function summarise(v: Verdict, score: number, p: number, z: EntryZone): string {
  const px = (x: number) => x.toFixed(2);
  if (v === "FAIR") return `FAIR (score ${score}): ${px(p)} is not stretched on price action; buying now is reasonable.`;
  const head = v === "PREMIUM" ? `PREMIUM (score ${score}): not a good time to buy at ${px(p)}` : `STRETCHED (score ${score}): buyable at ${px(p)} but extended`;
  return `${head}; ~${z.premium_pct}% above the fair ceiling. Better entry ${px(z.low)}-${px(z.high)} (top is ${z.pullback_pct}% below the current price).`;
}
