// Counterfactual scoring: was waiting for the suggested zone actually better than buying now? (design.md §6)
//
// One decision = (ticker, decision day t, verdict, zone top L). Judged price = close[t]; anchors from bars before t
// (premium.ts convention), so a decision on day t is knowable at t's close and acts from the next session.
//
//   BUY NOW   enter at open[t+1].
//   WAIT      a limit at L rests for `waitSessions` sessions from t+1. It fills on the first session k where
//               open[k] <= L                        (gapped through: filled at the open), or
//               low[k]  <  L * (1 - fillThroughBps) (traded through: filled at L).
//             fillThroughBps = 0 is the old touch rule (low <= L); a touch is a poor proxy for a real fill (Lo, MacKinlay &
//             Zhang 2002), so the default needs the price to trade 10 bps through. Every summary also reports fill rate and
//             edge at 0 / 10 / 25 / 50 bps. While waiting the money sits in SPY, so the wait leg is credited SPY's move from
//             close[t] to close[fill-1].
//               chase: if it never fills, buy at open[t+waitSessions+1] anyway
//               skip:  if it never fills, stay in SPY to the horizon
//   Both legs are valued at close[t+horizon]: edge = r_wait - r_buy_now.
//
// Statistics (stat()): decisions overlap heavily in time and same-day decisions share market shocks, so the headline
// standard error and t come from calendar-time blocks of ~60 sessions (87 calendar days): one mean per block, t across
// blocks. Date-clustered and i.i.d. SEs and a block bootstrap are reported alongside for comparison.
import { day, type Bar } from "./indicators.ts";
import {
  computeAnchors, evaluateWithAnchors, rawComponents, MIN_BARS, DEFAULT_PARAMS,
  type ComponentKey, type Params, type Verdict,
} from "./premium.ts";
import { tHurdle, totalArms } from "./variants.ts";
import { LOOKBACK_CHECK, contiguous } from "./contiguity.ts";
import { dailySeries, dailyStat, hurdleP, tRequired, type DailyPath, type DailyStat } from "./calendar.ts";

export const HORIZONS = [5, 20, 60, 120, 250] as const;
export const FILL_THROUGH_SENSITIVITY_BPS = [0, 10, 25, 50] as const;
/** Wait lengths reported alongside the main one: the verified literature supports waiting ~1-2 weeks at most (design.md §2). */
export const WAIT_SENSITIVITY_SESSIONS = [5, 10, 20] as const;
/** P6 placebo: limit depths below the price, in ATRs, applied to FAIR decisions (design.md §7). */
export const PLACEBO_DEPTHS_ATR = [0.5, 1, 1.5, 2, 3, 4, 6] as const;
export const COMPONENT_KEYS: readonly ComponentKey[] = ["ext_ema20_atr", "ext_sma50_atr", "rsi14", "z20", "run5_atr"];
export const VERDICTS: readonly Verdict[] = ["FAIR", "STRETCHED", "PREMIUM"];
/** ~60 sessions in calendar days: the block length for clustered statistics. */
export const BLOCK_DAYS = 87;

export interface ReplayOptions {
  waitSessions: number;
  horizon: number;
  /** Sample every Nth session (consecutive days overlap almost entirely; 5 = weekly). */
  every: number;
  params: Params;
  /** How far below the limit the low must trade for a fill, in bps (0 = touch). */
  fillThroughBps: number;
}

export const DEFAULT_REPLAY: ReplayOptions = { waitSessions: 20, horizon: 60, every: 5, params: DEFAULT_PARAMS, fillThroughBps: 10 };

export type Closes = Map<string, number>;
/** Kept for callers that predate sector benchmarks. */
export type SpyCloses = Closes;

export function closesOf(bars: Bar[]): Closes {
  return new Map(bars.map((b) => [day(b), b.c] as const));
}
export const spyCloses = closesOf;

export interface FillResult {
  filled: boolean;
  sessions_to_fill: number | null;
  edge_chase: number;
  edge_skip: number;
}

export interface DecisionOutcome extends FillResult {
  ticker?: string;
  date: string;
  verdict: Verdict;
  price: number;
  zone_high: number;
  /** Raw component values at the decision (null when a shadow line predates them). */
  components: Record<ComponentKey, number> | null;
  r_now: number;
  /** Buy-now excess over SPY at the main horizon (kept for compatibility; equals excess[horizon]). */
  excess_now: number | null;
  /** Buy-now excess over SPY / over the sector ETF at each horizon in HORIZONS (null past the data or without a benchmark). */
  excess: Record<number, number | null>;
  excess_sector: Record<number, number | null> | null;
  /** Filled only: return from the fill minus the average return of buying at each open in the wait window (sweep credited). */
  timing_vs_window: number | null;
  /** Fill and chase edge under each FILL_THROUGH_SENSITIVITY_BPS margin. */
  fill_sensitivity: Record<number, { filled: boolean; edge_chase: number }>;
  /** Fill and chase edge for each WAIT_SENSITIVITY_SESSIONS wait length (same fill margin and horizon). */
  wait_sensitivity: Record<number, { filled: boolean; edge_chase: number }>;
  /** Diagnostics (E6): chase / skip edge valued at shorter horizons (W+5, 40) as well as the main one. */
  edge_by_horizon: Record<number, { chase: number; skip: number }>;
  /** Daily paired-return paths (wait arm minus buy-now), for the calendar-time series (E1). Only for wait verdicts. */
  path_chase?: DailyPath;
  path_skip?: DailyPath;
  /** Wait verdicts: zone depth below the price in ATRs (for matching the P6 placebo). */
  depth_atr?: number | null;
  /** FAIR only (P6): the same wait mechanics with a limit k ATRs below the price, per k in PLACEBO_DEPTHS_ATR. */
  placebo?: Record<number, { chase: number; skip: number }>;
  placebo_paths?: Record<number, DailyPath>;
  vix: number | null;
  /** P5 cell inputs (design.md §7): news in the 5 sessions to the decision, and the 5-day return net of the sector ETF. */
  news5: boolean | null;
  ret5_ex_sector: number | null;
}

/** Horizons for the E6 edge diagnostics, given the wait length and the main horizon. */
export const edgeHorizons = (W: number, H: number) => [...new Set([W + 5, 40, H])].filter((h) => h >= W + 1 && h <= H).sort((a, b) => a - b);

export function simulateWait(bars: Bar[], t: number, L: number, W: number, H: number, throughBps: number, growth: (a: number, b: number) => number, rNow: number, spyEnd: number): FillResult & { fillDay: number; fill: number } {
  const threshold = L * (1 - throughBps / 1e4);
  const end = t + H;
  const endClose = bars[end].c;
  let fillDay = -1;
  let fill = NaN;
  for (let k = t + 1; k <= t + W; k++) {
    const b = bars[k];
    if (b.o <= L) {
      fillDay = k;
      fill = b.o;
      break;
    }
    if (throughBps === 0 ? b.l <= L : b.l < threshold) {
      fillDay = k;
      fill = L;
      break;
    }
  }
  if (fillDay >= 0) {
    const r = growth(t, fillDay - 1) * (endClose / fill) - 1;
    return { filled: true, sessions_to_fill: fillDay - t, edge_chase: r - rNow, edge_skip: r - rNow, fillDay, fill };
  }
  const k = t + W + 1;
  const chase = growth(t, k - 1) * (endClose / bars[k].o) - 1;
  return { filled: false, sessions_to_fill: null, edge_chase: chase - rNow, edge_skip: spyEnd - rNow, fillDay, fill };
}

/**
 * Score one decision at index t of `bars`. Returns null when the main horizon has not elapsed yet. A benchmark missing a
 * date credits no sweep return for that leg (growth 1) and leaves that excess null rather than failing.
 */
export function scoreDecision(
  bars: Bar[], spy: Closes, t: number, zoneHigh: number,
  opts: Pick<ReplayOptions, "waitSessions" | "horizon"> & Partial<Pick<ReplayOptions, "fillThroughBps">>,
  sector?: Closes | null,
  more: { dates?: readonly string[]; paths?: boolean; placebo?: { atr: number }; validHorizon?: (h: number) => boolean } = {},
): Omit<DecisionOutcome, "verdict" | "price" | "zone_high" | "date" | "components" | "vix" | "ticker" | "news5" | "ret5_ex_sector"> | null {
  const { waitSessions: W, horizon: H } = opts;
  const through = opts.fillThroughBps ?? DEFAULT_REPLAY.fillThroughBps;
  if (H < W + 1) throw new Error("horizon must be at least waitSessions + 1");
  const end = t + H;
  if (end >= bars.length) return null;
  const at = (m: Closes, k: number) => m.get(day(bars[k]));
  const growth = (from: number, to: number) => {
    const a = at(spy, from);
    const b = at(spy, to);
    return a && b ? b / a : 1;
  };
  const nowEntry = bars[t + 1].o;
  const rNow = bars[end].c / nowEntry - 1;
  const spyEnd = growth(t, end) - 1;

  const main = simulateWait(bars, t, zoneHigh, W, H, through, growth, rNow, spyEnd);
  const fill_sensitivity: DecisionOutcome["fill_sensitivity"] = {};
  for (const bps of FILL_THROUGH_SENSITIVITY_BPS) {
    const r = bps === through ? main : simulateWait(bars, t, zoneHigh, W, H, bps, growth, rNow, spyEnd);
    fill_sensitivity[bps] = { filled: r.filled, edge_chase: r.edge_chase };
  }

  const wait_sensitivity: DecisionOutcome["wait_sensitivity"] = {};
  for (const w of WAIT_SENSITIVITY_SESSIONS) {
    if (H < w + 1) continue;
    const r = w === W ? main : simulateWait(bars, t, zoneHigh, w, H, through, growth, rNow, spyEnd);
    wait_sensitivity[w] = { filled: r.filled, edge_chase: r.edge_chase };
  }

  let timing: number | null = null;
  if (main.filled) {
    const endClose = bars[end].c;
    let sum = 0;
    for (let k = t + 1; k <= t + W; k++) sum += growth(t, k - 1) * (endClose / bars[k].o) - 1;
    timing = growth(t, main.fillDay - 1) * (endClose / main.fill) - 1 - sum / W;
  }

  const edge_by_horizon: DecisionOutcome["edge_by_horizon"] = {};
  for (const h of edgeHorizons(W, H)) {
    const e = t + h;
    const rn = bars[e].c / nowEntry - 1;
    const r = h === H ? main : simulateWait(bars, t, zoneHigh, W, h, through, growth, rn, growth(t, e) - 1);
    edge_by_horizon[h] = { chase: r.edge_chase, skip: r.edge_skip };
  }

  const dates = more.dates ?? (more.paths || more.placebo ? bars.map(day) : []);
  const spyR = (k: number) => {
    const a = at(spy, k - 1);
    const b = at(spy, k);
    return a && b ? b / a - 1 : 0;
  };
  /** Daily (wait arm − buy now) for one simulated wait; `skip` keeps unfilled money in SPY to the horizon. */
  const pathsFor = (w: { filled: boolean; fillDay: number; fill: number }) => {
    const f = w.filled ? w.fillDay : t + W + 1;
    const F = w.filled ? w.fill : bars[t + W + 1].o;
    const chase = new Float32Array(H);
    const skip = new Float32Array(H);
    for (let j = 0; j < H; j++) {
      const k = t + 1 + j;
      const now = j === 0 ? bars[k].c / bars[k].o - 1 : bars[k].c / bars[k - 1].c - 1;
      const inStock = k < f ? spyR(k) : k === f ? bars[k].c / F - 1 : bars[k].c / bars[k - 1].c - 1;
      chase[j] = inStock - now;
      skip[j] = (w.filled ? inStock : spyR(k)) - now;
    }
    return { chase: { dates, offset: t + 1, values: chase } as DailyPath, skip: { dates, offset: t + 1, values: skip } as DailyPath };
  };
  let path_chase: DailyPath | undefined;
  let path_skip: DailyPath | undefined;
  if (more.paths) ({ chase: path_chase, skip: path_skip } = pathsFor(main));

  let placebo: DecisionOutcome["placebo"];
  let placebo_paths: DecisionOutcome["placebo_paths"];
  if (more.placebo && more.placebo.atr > 0) {
    placebo = {};
    placebo_paths = {};
    for (const k of PLACEBO_DEPTHS_ATR) {
      const L = bars[t].c - k * more.placebo.atr;
      if (!(L > 0)) continue;
      const w = simulateWait(bars, t, L, W, H, through, growth, rNow, spyEnd);
      placebo[k] = { chase: w.edge_chase, skip: w.edge_skip };
      placebo_paths[k] = pathsFor(w).chase;
    }
  }

  const excessVs = (m: Closes) => {
    const out: Record<number, number | null> = {};
    for (const h of HORIZONS) {
      const e = t + h;
      const a = at(m, t);
      const b = e < bars.length ? at(m, e) : undefined;
      out[h] = e < bars.length && a && b && (more.validHorizon?.(h) ?? true) ? bars[e].c / nowEntry - 1 - (b / a - 1) : null;
    }
    return out;
  };
  const excess = excessVs(spy);
  if (!(H in excess)) excess[H] = at(spy, t) && at(spy, end) ? rNow - spyEnd : null; // a horizon outside HORIZONS
  return {
    filled: main.filled,
    sessions_to_fill: main.sessions_to_fill,
    edge_chase: main.edge_chase,
    edge_skip: main.edge_skip,
    r_now: rNow,
    excess_now: excess[H] ?? null,
    excess,
    excess_sector: sector ? excessVs(sector) : null,
    timing_vs_window: timing,
    fill_sensitivity,
    wait_sensitivity,
    edge_by_horizon,
    ...(path_chase ? { path_chase, path_skip } : {}),
    ...(placebo ? { placebo, placebo_paths } : {}),
  };
}

export interface ReplayExtras {
  ticker?: string;
  sector?: Closes | null;
  vix?: Map<string, number> | null;
  /** Point-in-time membership: decisions only on dates the ticker was in the universe. */
  isMember?: (date: string) => boolean;
  /** SPY calendar index: when given, decisions whose windows are not contiguous with it are dropped (contiguity.ts). */
  spyIndex?: Map<string, number>;
}

/** Replay the indicator over one ticker's history: every `every`-th session from MIN_BARS until the horizon runs out. */
export function replayTicker(bars: Bar[], spy: Closes, opts: ReplayOptions = DEFAULT_REPLAY, extras: ReplayExtras = {}): DecisionOutcome[] {
  const out: DecisionOutcome[] = [];
  const dates = bars.map(day);
  for (let t = MIN_BARS; t + opts.horizon < bars.length; t += opts.every) {
    const date = day(bars[t]);
    if (extras.isMember && !extras.isMember(date)) continue;
    if (extras.spyIndex && (!contiguous(dates, t - Math.min(t, LOOKBACK_CHECK), t, extras.spyIndex) || !contiguous(dates, t, t + opts.horizon, extras.spyIndex))) continue;
    const a = computeAnchors(bars.slice(0, t));
    const ev = evaluateWithAnchors(a, bars[t].c, opts.params);
    const fair = ev.verdict === "FAIR";
    const si = extras.spyIndex;
    const s = scoreDecision(bars, spy, t, ev.entry_zone.high, opts, extras.sector, {
      dates, paths: !fair, placebo: fair ? { atr: a.atr14 } : undefined,
      validHorizon: si ? (h) => t + h < bars.length && contiguous(dates, t, t + h, si) : undefined,
    });
    if (!s) continue;
    // P5 replay proxy for "news": an opening gap of >= 1.5 ATR in the 5 sessions to the decision (no earnings dates here).
    let news5 = false;
    for (let k = Math.max(1, t - 4); k <= t; k++) if (Math.abs(bars[k].o - bars[k - 1].c) >= 1.5 * a.atr14) news5 = true;
    let ret5ExSector: number | null = null;
    if (extras.sector) {
      const s0 = extras.sector.get(dates[t - 5]);
      const s1 = extras.sector.get(dates[t]);
      if (s0 && s1) ret5ExSector = bars[t].c / bars[t - 5].c - 1 - (s1 / s0 - 1);
    }
    out.push({
      ticker: extras.ticker,
      date,
      verdict: ev.verdict,
      price: bars[t].c,
      zone_high: ev.entry_zone.high,
      components: rawComponents(bars[t].c, a),
      vix: extras.vix ? nearestOnOrBefore(extras.vix, date) : null,
      news5,
      ret5_ex_sector: ret5ExSector,
      depth_atr: fair ? null : (bars[t].c - ev.entry_zone.high) / a.atr14,
      ...s,
    });
  }
  return out;
}

/** Latest value dated on or before `date` within 7 calendar days (FRED skips holidays). */
export function nearestOnOrBefore(m: Map<string, number>, date: string): number | null {
  const d = new Date(`${date}T00:00:00Z`);
  for (let i = 0; i < 7; i++) {
    const k = d.toISOString().slice(0, 10);
    const v = m.get(k);
    if (v !== undefined) return v;
    d.setUTCDate(d.getUTCDate() - 1);
  }
  return null;
}

// ---------------------------------------------------------------------------------------------------------------------
// statistics
// ---------------------------------------------------------------------------------------------------------------------
export interface Point {
  v: number;
  date: string;
}

export interface Stat {
  n: number;
  /** Pooled mean over decisions. */
  mean_bps: number | null;
  /** Headline: calendar-time blocks (~60 sessions): SE of the mean of block means (the larger of the plain and the
   *  lag-1 Newey-West estimate, since adjacent blocks overlap through the horizon), and its t. */
  se_bps: number | null;
  /** The two block SEs behind se_bps. */
  se_block_plain_bps: number | null;
  se_block_nw1_bps: number | null;
  t: number | null;
  n_blocks: number;
  block_mean_bps: number | null;
  /** For comparison: decision-date-clustered and i.i.d. SEs of the pooled mean, and a block bootstrap. */
  se_date_bps: number | null;
  se_iid_bps: number | null;
  se_boot_bps: number | null;
}

const bps = (x: number) => Math.round(x * 1e4);
export const epochBlock = (date: string) => Math.floor(new Date(`${date}T00:00:00Z`).getTime() / 86_400_000 / BLOCK_DAYS);

function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function stat(pts: Point[], opts: { bootstrap?: number } = {}): Stat {
  const n = pts.length;
  const empty: Stat = {
    n, mean_bps: null, se_bps: null, se_block_plain_bps: null, se_block_nw1_bps: null, t: null, n_blocks: 0,
    block_mean_bps: null, se_date_bps: null, se_iid_bps: null, se_boot_bps: null,
  };
  if (n === 0) return empty;
  const m = pts.reduce((a, p) => a + p.v, 0) / n;
  const out: Stat = { ...empty, mean_bps: bps(m) };
  if (n >= 2) out.se_iid_bps = bps(Math.sqrt(pts.reduce((a, p) => a + (p.v - m) ** 2, 0) / (n - 1) / n));

  const byDate = new Map<string, number>();
  for (const p of pts) byDate.set(p.date, (byDate.get(p.date) ?? 0) + (p.v - m));
  if (byDate.size >= 2) out.se_date_bps = bps(Math.sqrt([...byDate.values()].reduce((a, s) => a + s * s, 0)) / n);

  const blocks = new Map<number, number[]>();
  for (const p of pts) {
    const b = epochBlock(p.date);
    if (!blocks.has(b)) blocks.set(b, []);
    blocks.get(b)!.push(p.v);
  }
  const ordered = [...blocks.entries()].sort(([a], [b]) => a - b);
  const means = ordered.map(([, vs]) => vs.reduce((a, b) => a + b, 0) / vs.length);
  out.n_blocks = means.length;
  const bm = means.reduce((a, b) => a + b, 0) / means.length;
  out.block_mean_bps = bps(bm);
  if (means.length >= 2) {
    const nb = means.length;
    const plain = Math.sqrt(means.reduce((a, x) => a + (x - bm) ** 2, 0) / (nb - 1) / nb);
    // Newey-West, Bartlett weight 1/2 at lag 1; only calendar-adjacent blocks count as neighbours.
    const g0 = means.reduce((a, x) => a + (x - bm) ** 2, 0) / nb;
    let g1 = 0;
    for (let i = 1; i < nb; i++) if (ordered[i][0] - ordered[i - 1][0] === 1) g1 += (means[i] - bm) * (means[i - 1] - bm);
    g1 /= nb;
    const nw = Math.sqrt(Math.max(0, (g0 + g1) / nb) * (nb / (nb - 1)));
    const se = Math.max(plain, nw);
    out.se_block_plain_bps = bps(plain);
    out.se_block_nw1_bps = bps(nw);
    out.se_bps = bps(se);
    out.t = se > 0 ? Math.round((bm / se) * 100) / 100 : null;

    const reps = opts.bootstrap ?? 500;
    const groups = ordered.map(([, vs]) => vs);
    const r = rng(12345);
    const boot: number[] = [];
    for (let i = 0; i < reps; i++) {
      let s = 0;
      let c = 0;
      for (let j = 0; j < groups.length; j++) {
        const g = groups[Math.floor(r() * groups.length)];
        for (const v of g) s += v;
        c += g.length;
      }
      boot.push(s / c);
    }
    const bmean = boot.reduce((a, b) => a + b, 0) / reps;
    out.se_boot_bps = bps(Math.sqrt(boot.reduce((a, b) => a + (b - bmean) ** 2, 0) / (reps - 1)));
  }
  return out;
}

const pts = (xs: DecisionOutcome[], f: (o: DecisionOutcome) => number | null | undefined): Point[] =>
  xs.flatMap((o) => {
    const v = f(o);
    return v === null || v === undefined || !Number.isFinite(v) ? [] : [{ v, date: o.date }];
  });

export function pearson(a: number[], b: number[]): number | null {
  const n = a.length;
  if (n < 3) return null;
  const ma = a.reduce((x, y) => x + y, 0) / n;
  const mb = b.reduce((x, y) => x + y, 0) / n;
  let sab = 0;
  let saa = 0;
  let sbb = 0;
  for (let i = 0; i < n; i++) {
    sab += (a[i] - ma) * (b[i] - mb);
    saa += (a[i] - ma) ** 2;
    sbb += (b[i] - mb) ** 2;
  }
  return saa > 0 && sbb > 0 ? Math.round((sab / Math.sqrt(saa * sbb)) * 1000) / 1000 : null;
}

// ---------------------------------------------------------------------------------------------------------------------
// summary
// ---------------------------------------------------------------------------------------------------------------------
export interface VerdictSummary {
  n: number;
  fill_rate: number | null;
  median_sessions_to_fill: number | null;
  /** Value of waiting vs buying now (positive = waiting was better), all decisions, then split by fill. */
  edge_chase: Stat;
  edge_skip: Stat;
  edge_chase_filled: Stat;
  edge_chase_unfilled: Stat;
  /** Filled decisions: fill vs buying at a random open in the same window (negative = adverse selection). */
  timing_vs_window: Stat;
  /** Buy-now excess over SPY at the main horizon, and at every horizon; and over the sector ETF. */
  excess_now: Stat;
  excess_by_horizon: Record<number, Stat>;
  excess_sector_by_horizon: Record<number, Stat>;
  fill_sensitivity: { through_bps: number; fill_rate: number | null; edge_chase: Stat }[];
  wait_sensitivity: { wait_sessions: number; fill_rate: number | null; edge_chase: Stat }[];
  /** E1: calendar-time daily series of (wait arm − buy now), chase and skip fallbacks. Headline t is daily_*.t_nw. */
  daily_chase: DailyStat | null;
  daily_skip: DailyStat | null;
  /** E5: by the week the limit filled (sessions 1-5, 6-10, 11+), plus never filled. */
  by_fill_week: Record<"w1" | "w2" | "w3_4" | "unfilled", { n: number; edge_chase: Stat; timing_vs_window: Stat }>;
  sessions_to_fill_hist: Record<number, number>;
  /** E6 diagnostics: chase / skip edge at shorter horizons. */
  edge_by_horizon: Record<number, { chase: Stat; skip: Stat }>;
  /** P6: this verdict's wait edge minus the same wait on FAIR decisions at matched ATR depth. Null for FAIR. */
  placebo: PlaceboDid | null;
}

export interface PlaceboDid {
  /** Weight on each placebo depth k (ATRs), from this verdict's own zone depths. */
  weights: Record<number, number>;
  /** The matched placebo's chase edge (FAIR decisions), and this verdict's chase edge net of it. */
  placebo_edge_chase: Stat;
  did_block: Stat;
  did_daily: DailyStat | null;
}

/** Snap a depth to the nearest placebo grid point. */
export function nearestDepth(d: number): number {
  let best: number = PLACEBO_DEPTHS_ATR[0];
  for (const k of PLACEBO_DEPTHS_ATR) if (Math.abs(k - d) < Math.abs(best - d)) best = k;
  return best;
}

/** P6 difference-in-differences: `xs` (one wait verdict) vs FAIR decisions run through the same wait at matched depth. */
export function placeboDid(xs: DecisionOutcome[], fair: DecisionOutcome[]): PlaceboDid | null {
  const depths = xs.flatMap((o) => (typeof o.depth_atr === "number" && Number.isFinite(o.depth_atr) ? [nearestDepth(o.depth_atr)] : []));
  const fairP = fair.filter((o) => o.placebo);
  if (!depths.length || !fairP.length) return null;
  const weights: Record<number, number> = {};
  for (const k of depths) weights[k] = (weights[k] ?? 0) + 1 / depths.length;
  const ks = Object.keys(weights).map(Number);
  /** Weighted placebo edge of a set of FAIR decisions (null if a weighted depth is missing in it). */
  const placeboMean = (set: DecisionOutcome[]) => {
    let acc = 0;
    let wsum = 0;
    for (const k of ks) {
      const v = set.flatMap((o) => (o.placebo?.[k] ? [o.placebo[k].chase] : []));
      if (!v.length) continue;
      acc += weights[k] * (v.reduce((a, b) => a + b, 0) / v.length);
      wsum += weights[k];
    }
    return wsum > 0 ? acc / wsum : null;
  };
  // Block level: one difference per calendar block that has both.
  const byBlock = (os: DecisionOutcome[]) => {
    const m = new Map<number, DecisionOutcome[]>();
    for (const o of os) {
      const b = epochBlock(o.date);
      if (!m.has(b)) m.set(b, []);
      m.get(b)!.push(o);
    }
    return m;
  };
  const xb = byBlock(xs);
  const fb = byBlock(fairP);
  const diffs: Point[] = [];
  const placeboPts: Point[] = [];
  for (const [b, os] of xb) {
    const f = fb.get(b);
    if (!f) continue;
    const pm = placeboMean(f);
    if (pm === null) continue;
    const em = os.reduce((a, o) => a + o.edge_chase, 0) / os.length;
    diffs.push({ v: em - pm, date: os[0].date });
    placeboPts.push({ v: pm, date: os[0].date });
  }
  // Daily level: the verdict's daily chase series minus the weighted placebo series, on common days.
  const own = dailySeries(xs.flatMap((o) => (o.path_chase ? [o.path_chase] : [])));
  const per = ks.map((k) => ({ k, s: dailySeries(fairP.flatMap((o) => (o.placebo_paths?.[k] ? [o.placebo_paths[k]] : []))) }));
  const maps = per.map(({ k, s }) => ({ k, m: new Map(s.dates.map((d, i) => [d, s.values[i]] as const)) }));
  const d: number[] = [];
  own.dates.forEach((date, i) => {
    let acc = 0;
    let wsum = 0;
    for (const { k, m } of maps) {
      const v = m.get(date);
      if (v === undefined) continue;
      acc += weights[k] * v;
      wsum += weights[k];
    }
    if (wsum > 0) d.push(own.values[i] - acc / wsum);
  });
  return {
    weights: Object.fromEntries(ks.sort((a, b) => a - b).map((k) => [k, Math.round(weights[k] * 1000) / 1000])),
    placebo_edge_chase: stat(placeboPts),
    did_block: stat(diffs),
    did_daily: d.length ? dailyStat(d) : null,
  };
}

export interface DecileRow {
  decile: number;
  n: number;
  lo: number;
  hi: number;
  excess_bps: number | null;
}

export interface Prediction {
  id: string;
  claim: string;
  /** true = the data agree with the literature's prediction; null = not enough data. */
  observed: boolean | null;
  detail: string;
}

export interface ReplaySummary {
  options: { wait_sessions: number; horizon: number; every: number; fill_through_bps: number; params_version?: string };
  n: number;
  date_range: [string, string] | null;
  by_verdict: Record<Verdict, VerdictSummary>;
  /** Buy-now excess (main horizon) by decile of each component's raw value. */
  component_deciles: Record<ComponentKey, DecileRow[]>;
  component_correlations: { keys: readonly ComponentKey[]; matrix: (number | null)[][] } | null;
  verdict_rate_by_year: Record<string, { n: number; premium_pct: number; stretched_pct: number }>;
  verdict_rate_by_vix: Record<string, { n: number; premium_pct: number; stretched_pct: number }> | null;
  preregistered: Prediction[];
  /** E8: the winner-side measurement the literature lacks — PREMIUM's buy-now excess by horizon, vs FAIR's. */
  headline: {
    premium_excess_by_horizon: Record<number, Stat>;
    fair_excess_by_horizon: Record<number, Stat>;
    premium_minus_fair_bps: Record<number, number | null>;
  };
  p5: P5Result;
  promotion: {
    t_hurdle: number;
    /** Two-sided p-value the hurdle stands for, and the block t that matches it under t(n_blocks - 1) (E2). */
    p_hurdle: number;
    t_required_blocks: number | null;
    variants_tried: number;
    premium_edge_chase_t: number | null;
    premium_edge_chase_n_blocks: number;
    /** Headline: Newey-West t of the daily PREMIUM chase series (E1), its deflated Sharpe (E3) and minimum detectable effects. */
    premium_daily_t_nw: number | null;
    premium_daily_dsr: number | null;
    mde_blocks_bps: number | null;
    mde_daily_bps_day: number | null;
    premium_excess_below_fair: boolean | null;
    /** P6: Newey-West t of the daily placebo difference-in-differences. */
    premium_did_t_nw: number | null;
    passes: boolean;
  };
  caveats: string[];
}

function verdictSummary(xs: DecisionOutcome[], v: Verdict, H: number): VerdictSummary {
  const waits = v !== "FAIR";
  const fills = xs.filter((o) => o.filled).map((o) => o.sessions_to_fill!).sort((a, b) => a - b);
  const rate = (k: number) => Math.round(k * 1000) / 10;
  const byH = (f: (o: DecisionOutcome) => Record<number, number | null> | null) =>
    Object.fromEntries(HORIZONS.map((h) => [h, stat(pts(xs, (o) => f(o)?.[h]))]));
  return {
    n: xs.length,
    fill_rate: waits && xs.length ? rate(fills.length / xs.length) : null,
    median_sessions_to_fill: waits && fills.length ? fills[(fills.length - 1) >> 1] : null,
    edge_chase: stat(waits ? pts(xs, (o) => o.edge_chase) : []),
    edge_skip: stat(waits ? pts(xs, (o) => o.edge_skip) : []),
    edge_chase_filled: stat(waits ? pts(xs.filter((o) => o.filled), (o) => o.edge_chase) : []),
    edge_chase_unfilled: stat(waits ? pts(xs.filter((o) => !o.filled), (o) => o.edge_chase) : []),
    timing_vs_window: stat(waits ? pts(xs, (o) => o.timing_vs_window) : []),
    excess_now: stat(pts(xs, (o) => o.excess[H] ?? o.excess_now)),
    excess_by_horizon: byH((o) => o.excess),
    excess_sector_by_horizon: byH((o) => o.excess_sector),
    fill_sensitivity: FILL_THROUGH_SENSITIVITY_BPS.map((b) => {
      const ws = waits ? xs.filter((o) => o.fill_sensitivity?.[b]) : [];
      return {
        through_bps: b,
        fill_rate: ws.length ? rate(ws.filter((o) => o.fill_sensitivity[b].filled).length / ws.length) : null,
        edge_chase: stat(pts(ws, (o) => o.fill_sensitivity[b].edge_chase)),
      };
    }),
    wait_sensitivity: WAIT_SENSITIVITY_SESSIONS.map((w) => {
      const ws = waits ? xs.filter((o) => o.wait_sensitivity?.[w]) : [];
      return {
        wait_sessions: w,
        fill_rate: ws.length ? rate(ws.filter((o) => o.wait_sensitivity[w].filled).length / ws.length) : null,
        edge_chase: stat(pts(ws, (o) => o.wait_sensitivity[w].edge_chase)),
      };
    }),
    daily_chase: waits ? dailyStat(dailySeries(xs.flatMap((o) => (o.path_chase ? [o.path_chase] : []))).values) : null,
    daily_skip: waits ? dailyStat(dailySeries(xs.flatMap((o) => (o.path_skip ? [o.path_skip] : []))).values) : null,
    by_fill_week: Object.fromEntries((["w1", "w2", "w3_4", "unfilled"] as const).map((wk) => {
      const g = waits ? xs.filter((o) => fillWeek(o) === wk) : [];
      return [wk, { n: g.length, edge_chase: stat(pts(g, (o) => o.edge_chase)), timing_vs_window: stat(pts(g, (o) => o.timing_vs_window)) }];
    })) as VerdictSummary["by_fill_week"],
    sessions_to_fill_hist: waits ? fills.reduce((h, k) => ((h[k] = (h[k] ?? 0) + 1), h), {} as Record<number, number>) : {},
    edge_by_horizon: Object.fromEntries(
      [...new Set(xs.flatMap((o) => Object.keys(o.edge_by_horizon ?? {}).map(Number)))].sort((a, b) => a - b).map((h) => [h, {
        chase: stat(waits ? pts(xs, (o) => o.edge_by_horizon?.[h]?.chase) : []),
        skip: stat(waits ? pts(xs, (o) => o.edge_by_horizon?.[h]?.skip) : []),
      }]),
    ),
    placebo: null, // filled in by summarise(), which has the FAIR decisions
  };
}

export function fillWeek(o: Pick<DecisionOutcome, "filled" | "sessions_to_fill">): "w1" | "w2" | "w3_4" | "unfilled" {
  if (!o.filled || o.sessions_to_fill === null) return "unfilled";
  return o.sessions_to_fill <= 5 ? "w1" : o.sessions_to_fill <= 10 ? "w2" : "w3_4";
}

function quantile(xs: number[], q: number): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(q * s.length))];
}

export interface P5Result {
  thresholds: { run5_atr_p90: number | null; vix_p67: number | null };
  in_cell: Stat;
  out_of_cell: Stat;
  n_unknown: number;
}

/** P5 (design.md §7): PREMIUM edge_chase inside vs outside the pre-registered cell. */
export function p5Cell(outcomes: DecisionOutcome[]): P5Result {
  const run5 = quantile(outcomes.flatMap((o) => (o.components ? [o.components.run5_atr] : [])), 0.9);
  const vix = quantile(outcomes.flatMap((o) => (o.vix !== null && o.vix !== undefined ? [o.vix] : [])), 2 / 3);
  const inCell: DecisionOutcome[] = [];
  const outCell: DecisionOutcome[] = [];
  let unknown = 0;
  for (const o of outcomes) {
    if (o.verdict !== "PREMIUM") continue;
    const r = o.components?.run5_atr;
    if (r === undefined || run5 === null || vix === null || o.vix === null || o.vix === undefined || o.news5 === null || o.news5 === undefined || o.ret5_ex_sector === null || o.ret5_ex_sector === undefined) {
      // Not knowable on every input: count it, never guess it into a side.
      unknown++;
      continue;
    }
    (r >= run5 && o.vix >= vix && o.news5 === false && o.ret5_ex_sector > 0 ? inCell : outCell).push(o);
  }
  return {
    thresholds: { run5_atr_p90: run5 === null ? null : Math.round(run5 * 1000) / 1000, vix_p67: vix },
    in_cell: stat(pts(inCell, (o) => o.edge_chase)),
    out_of_cell: stat(pts(outCell, (o) => o.edge_chase)),
    n_unknown: unknown,
  };
}

function deciles(xs: DecisionOutcome[], k: ComponentKey, H: number): DecileRow[] {
  const rows = xs
    .filter((o) => o.components && Number.isFinite(o.components[k]) && (o.excess[H] ?? o.excess_now) !== null)
    .map((o) => ({ x: o.components![k], y: (o.excess[H] ?? o.excess_now)! }))
    .sort((a, b) => a.x - b.x);
  if (rows.length < 10) return [];
  const out: DecileRow[] = [];
  for (let d = 0; d < 10; d++) {
    const part = rows.slice(Math.floor((d * rows.length) / 10), Math.floor(((d + 1) * rows.length) / 10));
    if (!part.length) continue;
    out.push({
      decile: d + 1,
      n: part.length,
      lo: Math.round(part[0].x * 1000) / 1000,
      hi: Math.round(part[part.length - 1].x * 1000) / 1000,
      excess_bps: bps(part.reduce((a, r) => a + r.y, 0) / part.length),
    });
  }
  return out;
}

function rates(xs: DecisionOutcome[], key: (o: DecisionOutcome) => string | null) {
  const g = new Map<string, DecisionOutcome[]>();
  for (const o of xs) {
    const k = key(o);
    if (k === null) continue;
    if (!g.has(k)) g.set(k, []);
    g.get(k)!.push(o);
  }
  const pct = (a: number, b: number) => Math.round((a / b) * 1000) / 10;
  return Object.fromEntries(
    [...g.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, os]) => [
      k,
      { n: os.length, premium_pct: pct(os.filter((o) => o.verdict === "PREMIUM").length, os.length), stretched_pct: pct(os.filter((o) => o.verdict === "STRETCHED").length, os.length) },
    ]),
  );
}

export const vixBucket = (v: number | null) => (v === null ? null : v < 15 ? "a <15" : v < 20 ? "b 15-20" : v < 30 ? "c 20-30" : "d >=30");

export function summarise(outcomes: DecisionOutcome[], opts: ReplayOptions = DEFAULT_REPLAY, paramsVersion?: string): ReplaySummary {
  const H = opts.horizon;
  const by = {} as Record<Verdict, VerdictSummary>;
  for (const v of VERDICTS) by[v] = verdictSummary(outcomes.filter((o) => o.verdict === v), v, H);
  const fairOutcomes = outcomes.filter((o) => o.verdict === "FAIR");
  for (const v of ["STRETCHED", "PREMIUM"] as const) by[v].placebo = placeboDid(outcomes.filter((o) => o.verdict === v), fairOutcomes);

  const withComp = outcomes.filter((o) => o.components);
  const component_deciles = Object.fromEntries(COMPONENT_KEYS.map((k) => [k, deciles(outcomes, k, H)])) as Record<ComponentKey, DecileRow[]>;
  const component_correlations = withComp.length >= 3
    ? { keys: COMPONENT_KEYS, matrix: COMPONENT_KEYS.map((a) => COMPONENT_KEYS.map((b) => pearson(withComp.map((o) => o.components![a]), withComp.map((o) => o.components![b])))) }
    : null;
  const anyVix = outcomes.some((o) => o.vix !== null && o.vix !== undefined);

  const prem = by.PREMIUM;
  const fair = by.FAIR;
  const premEx = prem.excess_now.mean_bps;
  const fairEx = fair.excess_now.mean_bps;
  const preregistered: Prediction[] = [
    {
      id: "P1",
      claim: "PREMIUM buy-now excess over SPY at the main horizon is at least FAIR's (continuation, not reversal)",
      observed: premEx === null || fairEx === null ? null : premEx >= fairEx,
      detail: `PREMIUM ${premEx ?? "n/a"} bps (n=${prem.excess_now.n}) vs FAIR ${fairEx ?? "n/a"} bps (n=${fair.excess_now.n})`,
    },
    {
      id: "P2",
      claim: "Waiting then chasing loses to buying now for PREMIUM (edge_chase < 0)",
      observed: prem.edge_chase.mean_bps === null ? null : prem.edge_chase.mean_bps < 0,
      detail: `PREMIUM edge_chase ${prem.edge_chase.mean_bps ?? "n/a"} bps, block t ${prem.edge_chase.t ?? "n/a"}`,
    },
    {
      id: "P3",
      claim: "Skip does worse than chase for PREMIUM (unfilled names keep running)",
      observed: prem.edge_skip.mean_bps === null || prem.edge_chase.mean_bps === null ? null : prem.edge_skip.mean_bps < prem.edge_chase.mean_bps,
      detail: `skip ${prem.edge_skip.mean_bps ?? "n/a"} vs chase ${prem.edge_chase.mean_bps ?? "n/a"} bps`,
    },
    {
      id: "P4",
      claim: "Fills are adversely selected: a fill does worse than a random entry in the same window (timing_vs_window < 0)",
      observed: prem.timing_vs_window.mean_bps === null ? null : prem.timing_vs_window.mean_bps < 0,
      detail: `PREMIUM timing_vs_window ${prem.timing_vs_window.mean_bps ?? "n/a"} bps (n=${prem.timing_vs_window.n})`,
    },
  ];

  const p5 = p5Cell(outcomes);
  preregistered.push({
    id: "P5",
    claim: "Within PREMIUM, edge_chase is positive inside the pre-registered cell and <= 0 outside it",
    observed: p5.in_cell.n < 2 || p5.out_of_cell.n < 2 ? null : (p5.in_cell.mean_bps ?? 0) > 0 && (p5.out_of_cell.mean_bps ?? 0) <= 0,
    detail: `in cell ${p5.in_cell.mean_bps ?? "n/a"} bps (n=${p5.in_cell.n}, t ${p5.in_cell.t ?? "n/a"}); outside ${p5.out_of_cell.mean_bps ?? "n/a"} bps (n=${p5.out_of_cell.n}); unknown ${p5.n_unknown}`,
  });

  const did = prem.placebo;
  preregistered.push({
    id: "P6",
    claim: "PREMIUM's wait edge net of the matched FAIR placebo is <= 0 (no timing information beyond SPY beating the average stock)",
    observed: did?.did_block.mean_bps === null || did?.did_block.mean_bps === undefined ? null : did.did_block.mean_bps <= 0,
    detail: did
      ? `DiD ${did.did_block.mean_bps ?? "n/a"} bps (block t ${did.did_block.t ?? "n/a"}, ${did.did_block.n_blocks} blocks); daily ${did.did_daily?.mean_bps_day ?? "n/a"} bps/day (NW t ${did.did_daily?.t_nw ?? "n/a"}); placebo edge ${did.placebo_edge_chase.mean_bps ?? "n/a"} bps`
      : "no placebo decisions",
  });

  const hurdle = tHurdle();
  const premT = prem.edge_chase.t;
  const premBelow = premEx === null || fairEx === null ? null : premEx < fairEx;
  const nb = prem.edge_chase.n_blocks;
  const tReqBlocks = nb >= 6 ? Math.round(tRequired(nb - 1, hurdle) * 100) / 100 : null;
  const daily = prem.daily_chase;
  const headline: ReplaySummary["headline"] = {
    premium_excess_by_horizon: prem.excess_by_horizon,
    fair_excess_by_horizon: fair.excess_by_horizon,
    premium_minus_fair_bps: Object.fromEntries(HORIZONS.map((h) => {
      const a = prem.excess_by_horizon[h]?.mean_bps;
      const b = fair.excess_by_horizon[h]?.mean_bps;
      return [h, a === null || a === undefined || b === null || b === undefined ? null : a - b];
    })),
  };
  const dates = outcomes.map((o) => o.date).sort();
  return {
    options: { wait_sessions: opts.waitSessions, horizon: H, every: opts.every, fill_through_bps: opts.fillThroughBps, ...(paramsVersion ? { params_version: paramsVersion } : {}) },
    n: outcomes.length,
    date_range: dates.length ? [dates[0], dates[dates.length - 1]] : null,
    by_verdict: by,
    component_deciles,
    component_correlations,
    verdict_rate_by_year: rates(outcomes, (o) => o.date.slice(0, 4)),
    verdict_rate_by_vix: anyVix ? rates(outcomes, (o) => vixBucket(o.vix ?? null)) : null,
    preregistered,
    headline,
    p5,
    promotion: {
      t_hurdle: hurdle,
      p_hurdle: Number(hurdleP(hurdle).toPrecision(3)),
      t_required_blocks: tReqBlocks,
      variants_tried: totalArms(),
      premium_edge_chase_t: premT,
      premium_edge_chase_n_blocks: nb,
      premium_daily_t_nw: daily?.t_nw ?? null,
      premium_daily_dsr: daily?.dsr ?? null,
      mde_blocks_bps: tReqBlocks !== null && prem.edge_chase.se_bps !== null ? Math.round(tReqBlocks * prem.edge_chase.se_bps) : null,
      mde_daily_bps_day: daily?.mde_bps_day ?? null,
      premium_excess_below_fair: premBelow,
      premium_did_t_nw: did?.did_daily?.t_nw ?? null,
      passes:
        (did?.did_daily?.t_nw ?? -Infinity) >= hurdle &&
        premT !== null && tReqBlocks !== null && premT >= tReqBlocks &&
        daily?.t_nw !== null && daily?.t_nw !== undefined && daily.t_nw >= hurdle &&
        premBelow === true,
    },
    caveats: [
      "Headline se_bps / t use ~60-session calendar blocks (one mean per block), taking the larger of the plain and lag-1 Newey-West block SE because adjacent blocks overlap through the horizon; se_date_bps / se_iid_bps / se_boot_bps are for comparison.",
      "wait_sensitivity reports 5- and 10-session waits: the verified literature supports short-term reversal over about 1-2 weeks only (design.md §2).",
      "Survivorship: only tickers the data source still serves are replayed; delisting returns are not included.",
      "FAIR has no wait leg (its zone top is the price); only the excess fields apply.",
      `Fills need the low to trade ${opts.fillThroughBps} bps through the limit (or an open at or below it); see fill_sensitivity.`,
      "Stock legs are measured from the next open; the SPY / sector legs from the decision close.",
      `Params ${opts.params === DEFAULT_PARAMS ? "default" : "custom"} and uncalibrated. Promotion needs the daily-series Newey-West t >= ${hurdle} and the block t >= t_required_blocks (the same p-value under t(n_blocks - 1)), on train and on the held-out test period (design.md §7).`,
      "Deflated Sharpe approximates the cross-trial variance of Sharpe ratios by its null sampling variance 1/T; trials = registered variants x 2 verdicts x 2 fallbacks x 3 wait lengths. PBO is not computed until ~20 synchronous variants exist.",
      "P5 thresholds are pooled over the decisions in this summary; in a replay 'news' is proxied by an opening gap >= 1.5 ATR in the 5 sessions to the decision.",
    ],
  };
}

/** Split outcomes at `testFrom` (design.md §7 held-out period) and summarise each part. */
export function splitSummary(outcomes: DecisionOutcome[], testFrom: string, opts: ReplayOptions = DEFAULT_REPLAY, paramsVersion?: string) {
  return {
    test_from: testFrom,
    train: summarise(outcomes.filter((o) => o.date < testFrom), opts, paramsVersion),
    test: summarise(outcomes.filter((o) => o.date >= testFrom), opts, paramsVersion),
  };
}
