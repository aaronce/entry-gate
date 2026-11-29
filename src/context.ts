// Context fields for the shadow log (design.md §8). DESCRIPTIVE ONLY: nothing here feeds the score, the verdict or the
// entry zone. They exist so the shadow log can test the conditional cases the literature points to: no-news vs news
// moves (earnings reaction, largest gap), residual vs total moves (return net of SPY and of the sector ETF), lottery-like
// spikes (max one-day return; Bali, Cakici & Whitelaw 2011) and liquidity (volume, relative to the stock's own history).
//
// Same convention as premium.ts: everything is measured with completed bars before the judged session plus the judged
// price `p`; the benchmark price at the judged session comes from the caller (close in an as_of query, latest trade live).
import { day, round, type Bar } from "./indicators.ts";

export interface Benchmark {
  symbol: string;
  /** Daily bars, ascending; any range covering the stock's last 6 sessions. */
  bars: Bar[];
  /** The benchmark's price at the judged session (same basis as `p`). */
  price: number | null;
}

export interface EarningsInput {
  /** Announcement date YYYY-MM-DD. */
  date: string;
  /** "bmo" (before open), "amc" (after close), anything else = unknown. */
  hour?: string;
}

export interface EarningsContext {
  date: string;
  hour: string | null;
  /** The session whose open first reflects the announcement (null when it has not traded yet). */
  reaction_date: string | null;
  /** Sessions from the reaction session to the judged session (0 = the judged session is the reaction day). */
  sessions_since: number | null;
  /** Reaction-day open vs prior close. */
  gap_pct: number | null;
  gap_atr: number | null;
}

/** Shadow-only features registered as study S-A (design.md §9). All use completed bars plus the judged price `p`. */
export interface Features {
  /** 21-day average over 200-day average of completed closes (the slow trend of Avramov, Kaplanski & Subrahmanyam). */
  mad: number | null;
  /** Return from 21 completed sessions back to p. */
  ret21_pct: number | null;
  /** Return from 126 to 21 sessions back (the intermediate-term trend). */
  ret_2_6m_pct: number | null;
  /** p against the highest close of the last 252 completed sessions. */
  dist_high_252_pct: number | null;
  /** 5-day return net of the sector ETF's, scaled by the stock's ATR and the 5-sessions-back close; null without a sector. */
  burst_net_atr: number | null;
  /** Average daily dollar volume over 20 completed sessions (volume x close). */
  dollar_volume_20d: number;
}

const mean_ = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length;

/** Pure: the S-A features at judged price `p` from completed `bars`. `sectorRet5` is the sector ETF's 5-day return (fraction). */
export function heatFeatures(bars: Bar[], p: number, atr14: number, sectorRet5: number | null): Features {
  const n = bars.length;
  const c = (k: number) => bars[n - k].c; // k sessions back (1 = the latest completed bar)
  const ma = (m: number) => mean_(bars.slice(-m).map((b) => b.c));
  const back5 = n >= 5 ? c(5) : null;
  return {
    mad: n >= 200 ? round(ma(21) / ma(200), 4) : null,
    ret21_pct: n >= 21 ? pct(p / c(21) - 1) : null,
    ret_2_6m_pct: n >= 126 ? pct(c(21) / c(126) - 1) : null,
    dist_high_252_pct: n >= 252 ? pct(p / Math.max(...bars.slice(-252).map((b) => b.c)) - 1) : null,
    burst_net_atr: back5 !== null && sectorRet5 !== null && atr14 > 0 ? round(((p - back5) - sectorRet5 * back5) / atr14, 3) : null,
    dollar_volume_20d: Math.round(mean_(bars.slice(-20).map((b) => b.c * b.v))),
  };
}

/** True when `date` is within the last 3 weekdays of its month (holidays ignored). */
export function isMonthEnd(date: string): boolean {
  const d = new Date(`${date}T00:00:00Z`);
  let weekdaysLeft = 0;
  const month = d.getUTCMonth();
  for (let x = new Date(d); x.getUTCMonth() === month; x.setUTCDate(x.getUTCDate() + 1)) {
    const wd = x.getUTCDay();
    if (wd !== 0 && wd !== 6) weekdaysLeft++;
  }
  // weekdaysLeft counts `date` itself if it is a weekday: the last weekday has 1, the third from last has 3.
  return weekdaysLeft <= 3;
}

export interface Context {
  features: Features;
  month_end: boolean;
  ret5_pct: number;
  spy_ret5_pct: number | null;
  sector_etf: string | null;
  sector_ret5_pct: number | null;
  ret5_ex_spy_pct: number | null;
  ret5_ex_sector_pct: number | null;
  /** Largest single-session close-to-close return over the last 21 sessions, the judged session included. */
  max_ret_21d_pct: number;
  /** Largest |open vs prior close| gap over the last 20 completed sessions, in ATRs, and its date. */
  max_gap_20d_atr: number;
  max_gap_20d_date: string;
  /** Average daily share volume over 20 sessions, and vs the 250-session average (feed-invariant ratio). */
  volume_avg_20d: number;
  volume_ratio_20_250: number | null;
  earnings: EarningsContext | null;
  notes: string[];
}

const pct = (x: number) => round(x * 100, 3);

/** Benchmark return from its close on `fromDate` to `price` (null when either is missing). */
function benchRet(b: Benchmark | undefined, fromDate: string): number | null {
  if (!b || !(b.price && b.price > 0)) return null;
  const from = b.bars.find((x) => day(x) === fromDate);
  return from && from.c > 0 ? b.price / from.c - 1 : null;
}

/**
 * `completed` are the stock's bars before the judged session (>= 21 needed, 250 for the volume ratio); `withSession`
 * additionally includes the judged session's own bar when it exists (an as_of query), used only for an earnings reaction
 * on the judged day itself.
 */
export function computeContext(
  completed: Bar[], p: number, atr14: number,
  opts: { session: string; withSession?: Bar[]; spy?: Benchmark; sector?: Benchmark; earnings?: EarningsInput | null },
): Context {
  const notes: string[] = [];
  const n = completed.length;
  const fromIdx = n - 5; // five sessions before the judged one (premium.ts close_5_back)
  const fromDate = day(completed[fromIdx]);
  const ret5 = p / completed[fromIdx].c - 1;
  const spyRet = benchRet(opts.spy, fromDate);
  const secRet = benchRet(opts.sector, fromDate);
  if (opts.spy && spyRet === null) notes.push(`SPY return unavailable from ${fromDate}`);
  if (opts.sector && secRet === null) notes.push(`${opts.sector.symbol} return unavailable from ${fromDate}`);

  let maxRet = p / completed[n - 1].c - 1;
  for (let k = Math.max(1, n - 20); k < n; k++) maxRet = Math.max(maxRet, completed[k].c / completed[k - 1].c - 1);

  let maxGap = 0;
  let maxGapDate = day(completed[n - 1]);
  for (let k = Math.max(1, n - 20); k < n; k++) {
    const g = Math.abs(completed[k].o - completed[k - 1].c);
    if (g > maxGap) {
      maxGap = g;
      maxGapDate = day(completed[k]);
    }
  }

  const avgVol = (m: number) => completed.slice(-m).reduce((a, b) => a + b.v, 0) / Math.min(m, n);
  const vol20 = avgVol(20);
  const ratio = n >= 250 ? vol20 / avgVol(250) : null;
  if (ratio === null) notes.push("fewer than 250 sessions: no volume ratio");

  return {
    features: heatFeatures(completed, p, atr14, secRet),
    month_end: isMonthEnd(opts.session),
    ret5_pct: pct(ret5),
    spy_ret5_pct: spyRet === null ? null : pct(spyRet),
    sector_etf: opts.sector?.symbol ?? null,
    sector_ret5_pct: secRet === null ? null : pct(secRet),
    ret5_ex_spy_pct: spyRet === null ? null : pct(ret5 - spyRet),
    ret5_ex_sector_pct: secRet === null ? null : pct(ret5 - secRet),
    max_ret_21d_pct: pct(maxRet),
    max_gap_20d_atr: round(maxGap / atr14, 3),
    max_gap_20d_date: maxGapDate,
    volume_avg_20d: Math.round(vol20),
    volume_ratio_20_250: ratio === null ? null : round(ratio, 3),
    earnings: opts.earnings ? earningsContext(opts.withSession ?? completed, opts.session, atr14, opts.earnings) : null,
    notes,
  };
}

/**
 * Locate the reaction session: "bmo" reacts at that day's open, "amc" at the next session's; unknown timing takes
 * whichever of the two has the larger opening gap.
 */
export function earningsContext(bars: Bar[], session: string, atr14: number, e: EarningsInput): EarningsContext {
  const hour = e.hour && e.hour.trim() ? e.hour.trim().toLowerCase() : null;
  const base: EarningsContext = { date: e.date, hour, reaction_date: null, sessions_since: null, gap_pct: null, gap_atr: null };
  const upTo = bars.filter((b) => day(b) <= session);
  const first = upTo.findIndex((b) => day(b) >= e.date);
  if (first < 1) return base; // announcement not yet traded, or before the history
  const gapAt = (k: number) => (k < upTo.length ? upTo[k].o / upTo[k - 1].c - 1 : null);
  const onDate = day(upTo[first]) === e.date;
  let k: number;
  if (hour === "bmo") k = first;
  else if (hour === "amc") k = onDate ? first + 1 : first;
  else {
    const a = gapAt(first);
    const b = onDate ? gapAt(first + 1) : null;
    k = b !== null && a !== null && Math.abs(b) > Math.abs(a) ? first + 1 : first;
  }
  if (k >= upTo.length) return base; // reaction session is still ahead
  const g = gapAt(k)!;
  const sessionIdx = upTo.length - (day(upTo[upTo.length - 1]) === session ? 1 : 0); // index the judged session has / would have
  return {
    ...base,
    reaction_date: day(upTo[k]),
    sessions_since: sessionIdx - k,
    gap_pct: pct(g),
    gap_atr: round(Math.abs(upTo[k].o - upTo[k - 1].c) / atr14, 3),
  };
}
