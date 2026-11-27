// Counterfactual scoring: was waiting for the suggested zone actually better than buying now?
//
// One decision = (ticker, decision day t, verdict, zone top). Judged price = close[t]; anchors from bars before t
// (premium.ts convention), so a decision on day t is knowable at t's close and acts from the next session.
//
//   BUY NOW   enter at open[t+1].
//   WAIT      a limit at the zone top rests for `waitSessions` sessions from t+1; fills on the first session whose low
//             reaches it, at min(open, limit). While waiting the money sits in SPY (as a cash sweep would hold it), so the wait
//             leg is credited SPY's move from close[t] to close[fill-1].
//               chase: if it never fills, buy at open[t+waitSessions+1] anyway (what a patient-then-capitulating buyer does)
//               skip:  if it never fills, stay in SPY to the horizon (never buy the name)
//   Both legs are valued at close[t+horizon], so edge = r_wait - r_buy_now is the value of waiting, sweep included.
//
// The open question is whether PREMIUM / STRETCHED edges are positive at all: simple "wait for a pullback" rules have
// a poor record in published backtests. This module is how that gets asked for this indicator.
import { day, type Bar } from "./indicators.ts";
import { computeAnchors, evaluateWithAnchors, MIN_BARS, DEFAULT_PARAMS, type Params, type Verdict } from "./premium.ts";

export interface ReplayOptions {
  waitSessions: number;
  horizon: number;
  /** Sample every Nth session (consecutive days overlap almost entirely; 5 = weekly). */
  every: number;
  params: Params;
}

export const DEFAULT_REPLAY: ReplayOptions = { waitSessions: 20, horizon: 60, every: 5, params: DEFAULT_PARAMS };

export interface DecisionOutcome {
  date: string;
  verdict: Verdict;
  price: number;
  zone_high: number;
  filled: boolean;
  sessions_to_fill: number | null;
  /** Forward return of buying now, and its excess over SPY from close[t]. */
  r_now: number;
  excess_now: number | null;
  edge_chase: number;
  edge_skip: number;
}

export type SpyCloses = Map<string, number>;

export function spyCloses(spyBars: Bar[]): SpyCloses {
  return new Map(spyBars.map((b) => [day(b), b.c] as const));
}

/**
 * Score one decision at index t of `bars`. Returns null when the horizon has not elapsed yet. `spy` missing a date
 * credits no sweep return for that leg (growth 1) rather than failing.
 */
export function scoreDecision(
  bars: Bar[], spy: SpyCloses, t: number, zoneHigh: number, opts: Pick<ReplayOptions, "waitSessions" | "horizon">,
): Omit<DecisionOutcome, "verdict" | "price" | "zone_high" | "date"> | null {
  const { waitSessions: W, horizon: H } = opts;
  if (H < W + 1) throw new Error("horizon must be at least waitSessions + 1");
  const end = t + H;
  if (end >= bars.length) return null;
  const spyAt = (k: number) => spy.get(day(bars[k]));
  const growth = (from: number, to: number) => {
    const a = spyAt(from);
    const b = spyAt(to);
    return a && b ? b / a : 1;
  };
  const endClose = bars[end].c;
  const nowEntry = bars[t + 1].o;
  const rNow = endClose / nowEntry - 1;
  const spyEnd = growth(t, end) - 1;

  let fillDay = -1;
  let fill = NaN;
  for (let k = t + 1; k <= t + W; k++) {
    if (bars[k].l <= zoneHigh) {
      fillDay = k;
      fill = Math.min(bars[k].o, zoneHigh);
      break;
    }
  }
  const filled = fillDay >= 0;
  let rWaitChase: number;
  let rWaitSkip: number;
  if (filled) {
    rWaitChase = rWaitSkip = growth(t, fillDay - 1) * (endClose / fill) - 1;
  } else {
    const k = t + W + 1;
    rWaitChase = growth(t, k - 1) * (endClose / bars[k].o) - 1;
    rWaitSkip = spyEnd;
  }
  return {
    filled,
    sessions_to_fill: filled ? fillDay - t : null,
    r_now: rNow,
    excess_now: spyAt(t) && spyAt(end) ? rNow - spyEnd : null,
    edge_chase: rWaitChase - rNow,
    edge_skip: rWaitSkip - rNow,
  };
}

/** Replay the indicator over one ticker's history: every `every`-th session from MIN_BARS until the horizon runs out. */
export function replayTicker(bars: Bar[], spy: SpyCloses, opts: ReplayOptions = DEFAULT_REPLAY): DecisionOutcome[] {
  const out: DecisionOutcome[] = [];
  for (let t = MIN_BARS; t + opts.horizon < bars.length; t += opts.every) {
    const a = computeAnchors(bars.slice(0, t));
    const ev = evaluateWithAnchors(a, bars[t].c, opts.params);
    const s = scoreDecision(bars, spy, t, ev.entry_zone.high, opts);
    if (!s) continue;
    out.push({ date: day(bars[t]), verdict: ev.verdict, price: bars[t].c, zone_high: ev.entry_zone.high, ...s });
  }
  return out;
}

export interface Stat {
  n: number;
  mean_bps: number | null;
  se_bps: number | null;
  t: number | null;
}

export function stat(values: number[]): Stat {
  const n = values.length;
  if (n === 0) return { n, mean_bps: null, se_bps: null, t: null };
  const m = values.reduce((a, b) => a + b, 0) / n;
  if (n < 2) return { n, mean_bps: Math.round(m * 1e4), se_bps: null, t: null };
  const sd = Math.sqrt(values.reduce((a, b) => a + (b - m) ** 2, 0) / (n - 1));
  const se = sd / Math.sqrt(n);
  return { n, mean_bps: Math.round(m * 1e4), se_bps: Math.round(se * 1e4), t: se > 0 ? Math.round((m / se) * 100) / 100 : null };
}

export interface VerdictSummary {
  n: number;
  fill_rate: number | null;
  median_sessions_to_fill: number | null;
  /** Value of waiting vs buying now (positive = waiting was better). */
  edge_chase: Stat;
  edge_skip: Stat;
  /** Forward excess vs SPY of simply buying now: does a PREMIUM verdict actually precede worse returns? */
  excess_now: Stat;
}

export interface ReplaySummary {
  options: { wait_sessions: number; horizon: number; every: number };
  by_verdict: Record<Verdict, VerdictSummary>;
  caveats: string[];
}

export function summarise(outcomes: DecisionOutcome[], opts: ReplayOptions = DEFAULT_REPLAY): ReplaySummary {
  const by = {} as Record<Verdict, VerdictSummary>;
  for (const v of ["FAIR", "STRETCHED", "PREMIUM"] as Verdict[]) {
    const xs = outcomes.filter((o) => o.verdict === v);
    const fills = xs.filter((o) => o.filled).map((o) => o.sessions_to_fill!).sort((a, b) => a - b);
    by[v] = {
      n: xs.length,
      fill_rate: xs.length ? Math.round((fills.length / xs.length) * 1000) / 10 : null,
      median_sessions_to_fill: fills.length ? fills[(fills.length - 1) >> 1] : null,
      edge_chase: stat(v === "FAIR" ? [] : xs.map((o) => o.edge_chase)),
      edge_skip: stat(v === "FAIR" ? [] : xs.map((o) => o.edge_skip)),
      excess_now: stat(xs.flatMap((o) => (o.excess_now === null ? [] : [o.excess_now]))),
    };
  }
  return {
    options: { wait_sessions: opts.waitSessions, horizon: opts.horizon, every: opts.every },
    by_verdict: by,
    caveats: [
      "Decisions overlap in time (every-Nth sampling reduces, does not remove, it); SE is optimistic.",
      "Survivorship: only tickers that still have bars are replayed.",
      "FAIR has no wait leg (its zone top is the price); only excess_now applies.",
      `Params ${DEFAULT_PARAMS === opts.params ? "default" : "custom"} and uncalibrated.`,
    ],
  };
}
