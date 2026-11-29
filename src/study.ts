// Registered studies (design.md §9): diagnostics (S-D), the delay test (S-C) and entry mechanics (S-E), one pass.
//
// `studyTicker` turns one ticker's bars into per-decision records on the shared decision dates; `analyzeStudy` reads
// them. Everything uses the replay's own wait mechanics (`simulateWait`: a fill needs the low to trade through the
// limit by THROUGH_BPS), anchors from completed bars only, entry at the next open and a common end date per decision.
import { day, type Bar } from "./indicators.ts";
import { MIN_BARS, computeAnchors, evaluateWithAnchors, rawComponents, DEFAULT_PARAMS, type Params, type Verdict } from "./premium.ts";
import { heatFeatures, isMonthEnd } from "./context.ts";
import { COMPONENT_KEYS, epochBlock, nearestOnOrBefore, simulateWait, stat, type Closes, type Point, type Stat } from "./replay.ts";
import { dailySeries, dailyStat, type DailyPath, type DailyStat } from "./calendar.ts";
import { TEST_FROM, tHurdle, totalArms } from "./variants.ts";
import { famaMacBeth, mean, quantile, type FmResult } from "./study-stats.ts";
import { LOOKBACK_CHECK, contiguous } from "./contiguity.ts";

export const H = 60;
export const HOR = [3, 20, 60, 250] as const;
export const DELAYS = [0, 1, 3, 5, 10] as const;
export const D1_K = 1;
export const D1_W = 20;
export const THROUGH_BPS = 10;
export const GAP_NEWS_ATR = 1.5;
export const SAMPLE_EVERY = 5;
/** The status-quo entry cap above the close, in bps. Hard-coded by the owner's decision (2026-11-29); `--cap-bps` overrides it. */
export const STATUS_QUO_CAP_BPS = 150;

export interface Arm {
  id: string;
  kind: "A" | "B" | "C";
  k: number | null;
  W: number;
  mode: "skip" | "chase";
}

/** A (status quo cap), B (limit at the close), then C: 3 depths x 3 windows x chase/skip. D (market) is the reference. */
export function entryArms(): Arm[] {
  const arms: Arm[] = [
    { id: "A", kind: "A", k: null, W: 1, mode: "skip" },
    { id: "B", kind: "B", k: 0, W: 1, mode: "skip" },
  ];
  for (const k of [0.25, 0.5, 1]) for (const W of [1, 3, 5]) for (const mode of ["chase", "skip"] as const) arms.push({ id: `C k${k} N${W} ${mode}`, kind: "C", k, W, mode });
  return arms;
}
export const ARMS = entryArms();
const IA = 0;
const IB = 1;

export interface Rec {
  ticker: string;
  date: string;
  period: "train" | "test";
  verdict: Verdict;
  /** Raw component values in COMPONENT_KEYS order. */
  comps: number[];
  mad: number;
  ret21: number;
  ret26: number;
  dist52: number;
  /** ATR-scaled 5-day return net of the sector ETF (S-C event measure). */
  burst: number;
  relvol: number;
  vix: number;
  news5: boolean;
  monthEnd: boolean;
  /** Buy-now excess over SPY at 5, 21, 60 sessions, and over sessions 22-60 only. */
  e5: number;
  e21: number;
  e60: number;
  e22_60: number;
  /** D1: [filled, chase edge, SPY carry, entry advantage, cross term] for a 1-ATR limit, 20-session wait. */
  d1: Float32Array;
  /** Returns of entering after DELAYS sessions, valued at the common end date (H). */
  rDelay: Float32Array;
  /** Edge of each arm vs buying at the next open, per HOR (ARMS.length x HOR.length); NaN where unavailable. */
  armEdge: Float32Array;
  armFilled: Uint8Array;
  /** Daily paired paths over H sessions: B minus A, and delay-5 minus delay-0. */
  pBA: DailyPath;
  pD5: DailyPath;
  /** S-C membership, set by the cross-sectional ranking: 2 = top decile of burst, 1 = deciles 2-9, 0 otherwise. */
  evt: 0 | 1 | 2;
  evtRaw: 0 | 1 | 2;
}

export interface StudyInputs {
  spy: Closes;
  sector: Closes | null;
  vix: Map<string, number> | null;
  isMember?: (date: string) => boolean;
  sampleDates: Set<string>;
  /** Date -> SPY calendar index; decisions whose windows are not contiguous with it are dropped (contiguity.ts). */
  spyIndex: Map<string, number>;
  /** The caller's status-quo cap above the close, in bps. Null = not supplied: arm A and the B-A headline are skipped. */
  capBps: number | null;
  params?: Params;
  testFrom?: string;
}

/** Every SAMPLE_EVERY-th date of the SPY calendar from the first session with MIN_BARS of history. */
export function sampleDatesOf(spyBars: Bar[], every = SAMPLE_EVERY): Set<string> {
  const out = new Set<string>();
  for (let i = MIN_BARS; i < spyBars.length; i += every) out.add(day(spyBars[i]));
  return out;
}

const NaNf = Number.NaN;

/**
 * Daily return of a wait arm over `Hn` sessions from the decision at `t`: SPY while waiting (and for the rest of the
 * horizon if unfilled), then the stock from the fill. `spyR(k)` is SPY's return on session k.
 */
export function waitPath(bars: Bar[], t: number, Hn: number, w: { filled: boolean; fillDay: number; fill: number }, spyR: (k: number) => number): Float32Array {
  const v = new Float32Array(Hn);
  const fd = w.filled ? w.fillDay : Infinity;
  for (let j = 0; j < Hn; j++) {
    const k = t + 1 + j;
    v[j] = k < fd ? spyR(k) : k === fd ? bars[k].c / w.fill - 1 : bars[k].c / bars[k - 1].c - 1;
  }
  return v;
}

/** Daily return of entering at the open `n` sessions after the decision (SPY until then). n = 0 is buy-now. */
export function delayPath(bars: Bar[], t: number, Hn: number, n: number, spyR: (k: number) => number): Float32Array {
  const v = new Float32Array(Hn);
  for (let j = 0; j < Hn; j++) {
    const k = t + 1 + j;
    v[j] = k <= t + n ? spyR(k) : k === t + n + 1 ? bars[k].c / bars[k].o - 1 : bars[k].c / bars[k - 1].c - 1;
  }
  return v;
}

export function studyTicker(ticker: string, bars: Bar[], inp: StudyInputs): Rec[] {
  return studyTickerDetailed(ticker, bars, inp).recs;
}

export function studyTickerDetailed(ticker: string, bars: Bar[], inp: StudyInputs): { recs: Rec[]; dropped_gap: number } {
  const params = inp.params ?? DEFAULT_PARAMS;
  const testFrom = inp.testFrom ?? TEST_FROM;
  const dates = bars.map(day);
  const out: Rec[] = [];
  let dropped_gap = 0;
  const at = (m: Closes, k: number) => m.get(dates[k]);
  const growth = (from: number, to: number) => {
    const a = at(inp.spy, from);
    const b = at(inp.spy, to);
    return a && b ? b / a : 1;
  };
  const spyR = (k: number) => {
    const a = at(inp.spy, k - 1);
    const b = at(inp.spy, k);
    return a && b ? b / a - 1 : 0;
  };
  for (let t = MIN_BARS; t + H < bars.length; t++) {
    const date = dates[t];
    if (!inp.sampleDates.has(date)) continue;
    if (inp.isMember && !inp.isMember(date)) continue;
    if (!contiguous(dates, t - Math.min(t, LOOKBACK_CHECK), t, inp.spyIndex) || !contiguous(dates, t, t + H, inp.spyIndex)) {
      dropped_gap++;
      continue;
    }
    const completed = bars.slice(0, t);
    const a = computeAnchors(completed);
    const p = bars[t].c;
    const ev = evaluateWithAnchors(a, p, params);
    const raw = rawComponents(p, a);
    const nowEntry = bars[t + 1].o;
    const sector = inp.sector;
    let sectorRet5: number | null = null;
    if (sector) {
      const s0 = sector.get(dates[t - 5]);
      const s1 = sector.get(dates[t]);
      if (s0 && s1) sectorRet5 = s1 / s0 - 1;
    }
    const f = heatFeatures(completed, p, a.atr14, sectorRet5);
    let relvol = NaNf;
    if (t >= 250) {
      const v20 = completed.slice(-20).reduce((s, b) => s + b.v, 0) / 20;
      const v250 = completed.slice(-250).reduce((s, b) => s + b.v, 0) / 250;
      if (v250 > 0) relvol = v20 / v250;
    }
    let news5 = false;
    for (let k = Math.max(1, t - 4); k <= t; k++) if (Math.abs(bars[k].o - bars[k - 1].c) >= GAP_NEWS_ATR * a.atr14) news5 = true;

    // Buy-now excess over SPY at several horizons.
    const s0 = at(inp.spy, t);
    const exc = (h: number) => {
      const sb = at(inp.spy, t + h);
      return s0 && sb ? bars[t + h].c / nowEntry - 1 - (sb / s0 - 1) : NaNf;
    };
    const s21 = at(inp.spy, t + 21);
    const s60 = at(inp.spy, t + H);
    const e22_60 = s21 && s60 ? bars[t + H].c / bars[t + 21].c - 1 - (s60 / s21 - 1) : NaNf;

    // D1: one fixed wait on every decision (1 ATR below the close, 20 sessions, chase), split into carry / entry / cross.
    const end = bars[t + H].c;
    const rNowH = end / nowEntry - 1;
    const spyEndH = growth(t, t + H) - 1;
    const w1 = simulateWait(bars, t, p - D1_K * a.atr14, D1_W, H, THROUGH_BPS, growth, rNowH, spyEndH);
    const S = 1 + rNowH;
    const G = w1.filled ? growth(t, w1.fillDay - 1) : growth(t, t + D1_W);
    const F = w1.filled ? end / w1.fill : end / bars[t + D1_W + 1].o;
    const d1 = Float32Array.of(w1.filled ? 1 : 0, G * F - S, G - 1, F - S, (G - 1) * (F - 1));

    // S-C: delayed entries valued at the common end date.
    const rDelay = new Float32Array(DELAYS.length);
    DELAYS.forEach((n, i) => (rDelay[i] = growth(t, t + n) * (end / bars[t + 1 + n].o) - 1));

    // S-E: every arm at every horizon, against buying at the next open.
    const armEdge = new Float32Array(ARMS.length * HOR.length).fill(NaNf);
    const armFilled = new Uint8Array(ARMS.length);
    const sims: ReturnType<typeof simulateWait>[] = [];
    ARMS.forEach((arm, ai) => {
      if (arm.kind === "A" && inp.capBps === null) return;
      const L = arm.kind === "A" ? p * (1 + (inp.capBps as number) / 1e4) : arm.kind === "B" ? p : p - (arm.k as number) * a.atr14;
      HOR.forEach((h, hi) => {
        const e = t + h;
        if (e >= bars.length || h < arm.W + 1 || !contiguous(dates, t, e, inp.spyIndex)) return;
        const rN = bars[e].c / nowEntry - 1;
        const w = simulateWait(bars, t, L, arm.W, h, THROUGH_BPS, growth, rN, growth(t, e) - 1);
        armEdge[ai * HOR.length + hi] = arm.mode === "chase" ? w.edge_chase : w.edge_skip;
        if (h === H) {
          armFilled[ai] = w.filled ? 1 : 0;
          sims[ai] = w;
        }
      });
    });

    // Daily paired paths (skip variants for waits; delay paths for S-C).
    const pBA = new Float32Array(H).fill(NaNf);
    if (sims[IA]) {
      const pa = waitPath(bars, t, H, sims[IA], spyR);
      const pb = waitPath(bars, t, H, sims[IB], spyR);
      for (let j = 0; j < H; j++) pBA[j] = pb[j] - pa[j];
    }
    const d0 = delayPath(bars, t, H, 0, spyR);
    const d5 = delayPath(bars, t, H, 5, spyR);
    const pD5 = new Float32Array(H);
    for (let j = 0; j < H; j++) pD5[j] = d5[j] - d0[j];

    out.push({
      ticker, date, period: date < testFrom ? "train" : "test", verdict: ev.verdict,
      comps: COMPONENT_KEYS.map((k) => raw[k]),
      mad: f.mad ?? NaNf, ret21: f.ret21_pct ?? NaNf, ret26: f.ret_2_6m_pct ?? NaNf, dist52: f.dist_high_252_pct ?? NaNf,
      burst: f.burst_net_atr ?? NaNf, relvol,
      vix: inp.vix ? (nearestOnOrBefore(inp.vix, date) ?? NaNf) : NaNf,
      news5, monthEnd: isMonthEnd(date),
      e5: exc(5), e21: exc(21), e60: exc(H), e22_60,
      d1, rDelay, armEdge, armFilled,
      pBA: { dates, offset: t + 1, values: pBA }, pD5: { dates, offset: t + 1, values: pD5 },
      evt: 0, evtRaw: 0,
    });
  }
  return { recs: out, dropped_gap };
}

// ---------------------------------------------------------------------------------------------------------------------
// S-C ranking
// ---------------------------------------------------------------------------------------------------------------------
/** Per date, mark the top decile of `measure` as 2 and deciles 2-9 as 1 (dates with fewer than `minNames` names stay 0). */
export function rankEvents(recs: Rec[], measure: (r: Rec) => number, set: (r: Rec, v: 0 | 1 | 2) => void, minNames = 50): void {
  const byDate = new Map<string, Rec[]>();
  for (const r of recs) {
    set(r, 0);
    if (!Number.isFinite(measure(r))) continue;
    if (!byDate.has(r.date)) byDate.set(r.date, []);
    byDate.get(r.date)!.push(r);
  }
  for (const g of byDate.values()) {
    if (g.length < minNames) continue;
    const xs = g.map(measure);
    const p10 = quantile(xs, 0.1) as number;
    const p90 = quantile(xs, 0.9) as number;
    for (const r of g) {
      const x = measure(r);
      set(r, x >= p90 ? 2 : x > p10 && x < p90 ? 1 : 0);
    }
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// analysis
// ---------------------------------------------------------------------------------------------------------------------
const blk = (r: { date: string }) => epochBlock(r.date);

/** Per calendar block mean of `f` for `ev` minus the same for `pl`, over blocks present in both. */
export function netBlocks(ev: Rec[], pl: Rec[], f: (r: Rec) => number): Stat {
  const means = (rs: Rec[]) => {
    const m = new Map<number, { s: number; n: number; date: string }>();
    for (const r of rs) {
      const v = f(r);
      if (!Number.isFinite(v)) continue;
      const b = blk(r);
      const x = m.get(b);
      if (x) {
        x.s += v;
        x.n++;
      } else m.set(b, { s: v, n: 1, date: r.date });
    }
    return m;
  };
  const e = means(ev);
  const p = means(pl);
  const pts: Point[] = [];
  for (const [b, x] of e) {
    const y = p.get(b);
    if (y) pts.push({ v: x.s / x.n - y.s / y.n, date: x.date });
  }
  return stat(pts);
}

/** Block statistic of `f` over `rs` alone (one mean per calendar block, t across blocks). */
export function blockStat(rs: Rec[], f: (r: Rec) => number): Stat {
  return stat(rs.flatMap((r) => (Number.isFinite(f(r)) ? [{ v: f(r), date: r.date }] : [])));
}

/** Daily event series minus daily placebo series on common days, as a DailyStat. */
export function netDaily(ev: Rec[], pl: Rec[], pick: (r: Rec) => DailyPath): DailyStat | null {
  const e = dailySeries(ev.map(pick));
  const p = dailySeries(pl.map(pick));
  const pm = new Map(p.dates.map((d, i) => [d, p.values[i]] as const));
  const vals: number[] = [];
  e.dates.forEach((d, i) => {
    const q = pm.get(d);
    if (q !== undefined) vals.push(e.values[i] - q);
  });
  return vals.length ? dailyStat(vals) : null;
}

const dailyOf = (rs: Rec[], pick: (r: Rec) => DailyPath): DailyStat | null => {
  const s = dailySeries(rs.map(pick));
  return s.values.length ? dailyStat(s.values) : null;
};

const bpsRound = (x: number) => (Number.isFinite(x) ? Math.round(x * 1e4) : null);
const fmeanBps = (rs: Rec[], f: (r: Rec) => number) => {
  const v = rs.map(f).filter(Number.isFinite);
  return { n: v.length, mean_bps: v.length ? bpsRound(mean(v)) : null };
};

function deciles(rs: Rec[], x: (r: Rec) => number, y: (r: Rec) => number) {
  const rows = rs.filter((r) => Number.isFinite(x(r)) && Number.isFinite(y(r))).map((r) => ({ x: x(r), y: y(r) })).sort((a, b) => a.x - b.x);
  if (rows.length < 30) return [];
  return Array.from({ length: 10 }, (_, d) => {
    const part = rows.slice(Math.floor((d * rows.length) / 10), Math.floor(((d + 1) * rows.length) / 10));
    return { decile: d + 1, n: part.length, mean_bps: bpsRound(mean(part.map((q) => q.y))) };
  });
}

function terciles(xs: number[]): [number, number] | null {
  const a = quantile(xs, 1 / 3);
  const b = quantile(xs, 2 / 3);
  return a === null || b === null ? null : [a, b];
}
const tercileOf = (x: number, cuts: [number, number] | null): 0 | 1 | 2 | null => (cuts === null || !Number.isFinite(x) ? null : x <= cuts[0] ? 0 : x <= cuts[1] ? 1 : 2);

export interface StudyOptions {
  testFrom: string;
  minNames: number;
  /** VIX cut points (from train-period decision dates). */
  vixCuts: [number, number] | null;
  /** Relative-volume cut points (from train decisions). */
  relvolCuts: [number, number] | null;
}

export interface PeriodStudy {
  n: number;
  d1: Record<string, unknown>;
  d2: { model1_e60: FmResult; model2_e60: FmResult; model2_e21: FmResult };
  d3: { horizon_deciles: Record<string, Record<string, ReturnType<typeof deciles>>>; double_sort_e60: Record<string, { n: number; mean_bps: number | null }> };
  delay: Record<string, unknown>;
  entry: Record<string, unknown>;
}

const VERDICTS: Verdict[] = ["FAIR", "STRETCHED", "PREMIUM"];

function d1Block(rs: Rec[], opts: StudyOptions) {
  const out: Record<string, unknown> = {};
  for (const v of VERDICTS) {
    const xs = rs.filter((r) => r.verdict === v);
    const g = (i: number) => blockStat(xs, (r) => r.d1[i]);
    const byVix: Record<string, unknown> = {};
    for (const q of [0, 1, 2] as const) {
      const ys = xs.filter((r) => tercileOf(r.vix, opts.vixCuts) === q);
      byVix[`t${q + 1}`] = { n: ys.length, edge_bps: fmeanBps(ys, (r) => r.d1[1]).mean_bps, carry_bps: fmeanBps(ys, (r) => r.d1[2]).mean_bps, entry_bps: fmeanBps(ys, (r) => r.d1[3]).mean_bps };
    }
    const byYear: Record<string, unknown> = {};
    for (const y of [...new Set(xs.map((r) => r.date.slice(0, 4)))].sort()) {
      const ys = xs.filter((r) => r.date.startsWith(y));
      byYear[y] = { n: ys.length, edge_bps: fmeanBps(ys, (r) => r.d1[1]).mean_bps, carry_bps: fmeanBps(ys, (r) => r.d1[2]).mean_bps, entry_bps: fmeanBps(ys, (r) => r.d1[3]).mean_bps };
    }
    out[v] = {
      n: xs.length,
      fill_rate: xs.length ? Math.round(mean(xs.map((r) => r.d1[0])) * 1000) / 10 : null,
      edge: g(1), carry: g(2), entry: g(3), cross: g(4),
      by_vix_tercile: byVix, by_year: byYear,
    };
  }
  return out;
}

function d2Block(rs: Rec[]) {
  const base = COMPONENT_KEYS as readonly string[];
  const rows = (y: (r: Rec) => number, x: (r: Rec) => number[]) => rs.map((r) => ({ date: r.date, y: y(r), x: x(r) }));
  const m1 = (r: Rec) => r.comps;
  const m2 = (r: Rec) => [...r.comps, r.ret21, r.mad, r.ret26, r.dist52];
  const names2 = [...base, "ret21", "mad", "ret_2_6m", "dist_high_252"];
  return {
    model1_e60: famaMacBeth(rows((r) => r.e60, m1), [...base]),
    model2_e60: famaMacBeth(rows((r) => r.e60, m2), names2),
    model2_e21: famaMacBeth(rows((r) => r.e21, m2), names2),
  };
}

function d3Block(rs: Rec[]) {
  const hz: Record<string, (r: Rec) => number> = { sessions_1_5: (r) => r.e5, sessions_1_21: (r) => r.e21, sessions_22_60: (r) => r.e22_60, sessions_1_60: (r) => r.e60 };
  const horizon_deciles: Record<string, Record<string, ReturnType<typeof deciles>>> = {};
  COMPONENT_KEYS.forEach((k, i) => {
    horizon_deciles[k] = {};
    for (const [name, y] of Object.entries(hz)) horizon_deciles[k][name] = deciles(rs, (r) => r.comps[i], y);
  });
  const ca = terciles(rs.map((r) => r.comps[4]));
  const cm = terciles(rs.map((r) => r.mad));
  const double_sort_e60: Record<string, { n: number; mean_bps: number | null }> = {};
  for (const a of [0, 1, 2] as const) {
    for (const m of [0, 1, 2] as const) {
      const xs = rs.filter((r) => tercileOf(r.comps[4], ca) === a && tercileOf(r.mad, cm) === m);
      double_sort_e60[`burst_t${a + 1}_mad_t${m + 1}`] = fmeanBps(xs, (r) => r.e60);
    }
  }
  return { horizon_deciles, double_sort_e60 };
}

function delayBlock(rs: Rec[], opts: StudyOptions) {
  const events = rs.filter((r) => r.evt === 2);
  const placebo = rs.filter((r) => r.evt === 1);
  const diff = (n: number) => (r: Rec) => r.rDelay[DELAYS.indexOf(n as never)] - r.rDelay[0];
  const delays: Record<string, unknown> = {};
  for (const n of [1, 3, 5, 10]) {
    delays[`d${n}`] = { event: blockStat(events, diff(n)), placebo: blockStat(placebo, diff(n)), net: netBlocks(events, placebo, diff(n)) };
  }
  const d5 = diff(5);
  const splitNet = (name: string, keep: (r: Rec) => boolean) => [name, { n_events: events.filter(keep).length, net_d5: netBlocks(events.filter(keep), placebo.filter(keep), d5) }] as const;
  const rv = opts.relvolCuts;
  const splits = Object.fromEntries([
    splitNet("news", (r) => r.news5),
    splitNet("no_news", (r) => !r.news5),
    splitNet("month_end", (r) => r.monthEnd),
    splitNet("not_month_end", (r) => !r.monthEnd),
    splitNet("low_relvol", (r) => tercileOf(r.relvol, rv) === 0),
    splitNet("high_relvol", (r) => tercileOf(r.relvol, rv) === 2),
  ]);
  const rawEvents = rs.filter((r) => r.evtRaw === 2);
  const rawPlacebo = rs.filter((r) => r.evtRaw === 1);
  return {
    n_events: events.length,
    n_placebo: placebo.length,
    delays,
    headline_d5_minus_d0_net: {
      block: netBlocks(events, placebo, d5),
      daily: netDaily(events, placebo, (r) => r.pD5),
      event_daily: dailyOf(events, (r) => r.pD5),
    },
    splits,
    raw_burst_event: { n_events: rawEvents.length, net_d5: netBlocks(rawEvents, rawPlacebo, d5) },
  };
}

function entryBlock(rs: Rec[], opts: StudyOptions) {
  const HI = HOR.indexOf(H as never);
  const col = (ai: number, hi: number) => (r: Rec) => r.armEdge[ai * HOR.length + hi];
  const arms = ARMS.map((arm, ai) => {
    const byHorizon: Record<string, unknown> = {};
    HOR.forEach((h, hi) => (byHorizon[`h${h}`] = blockStat(rs, col(ai, hi))));
    return {
      id: arm.id,
      fill_rate: rs.length ? Math.round(mean(rs.map((r) => r.armFilled[ai])) * 1000) / 10 : null,
      filled_edge: fmeanBps(rs.filter((r) => r.armFilled[ai] === 1), col(ai, HI)),
      unfilled_edge: fmeanBps(rs.filter((r) => r.armFilled[ai] === 0), col(ai, HI)),
      edge_vs_market: byHorizon,
    };
  });
  const ba = (r: Rec) => r.armEdge[IB * HOR.length + HI] - r.armEdge[IA * HOR.length + HI];
  const groups: Record<string, (r: Rec) => boolean> = {
    all: () => true,
    vix_t1: (r) => tercileOf(r.vix, opts.vixCuts) === 0,
    vix_t2: (r) => tercileOf(r.vix, opts.vixCuts) === 1,
    vix_t3: (r) => tercileOf(r.vix, opts.vixCuts) === 2,
    news: (r) => r.news5,
    no_news: (r) => !r.news5,
  };
  const headline: Record<string, unknown> = {};
  for (const [name, keep] of Object.entries(groups)) {
    const xs = rs.filter(keep);
    headline[name] = { n: xs.length, block: blockStat(xs, ba), daily: dailyOf(xs, (r) => r.pBA) };
  }
  // Every arm against A by VIX tercile and news split (descriptive).
  const against_A: Record<string, Record<string, unknown>> = {};
  ARMS.forEach((arm, ai) => {
    if (ai === IA) return;
    against_A[arm.id] = {};
    for (const [name, keep] of Object.entries(groups)) {
      against_A[arm.id][name] = fmeanBps(rs.filter(keep), (r) => r.armEdge[ai * HOR.length + HI] - r.armEdge[IA * HOR.length + HI]);
    }
  });
  return { n: rs.length, arms, headline_B_minus_A: headline, against_A };
}

/** One-day moves beyond this (fraction) in an S&P 500 stock are treated as suspect prices, not returns. */
export const BIG_DAY = 0.5;

/** Data-quality report: decisions whose daily paths or returns contain implausible values, worst first. */
export function dataQuality(all: Rec[]) {
  const worst = (v: Float32Array) => {
    let m = 0;
    let at = -1;
    for (let j = 0; j < v.length; j++) {
      const a = Math.abs(v[j]);
      if (Number.isFinite(a) && a > m) {
        m = a;
        at = j;
      }
    }
    return { m, at };
  };
  const rows = all.map((r) => {
    const a = worst(r.pBA.values);
    const b = worst(r.pD5.values);
    const big = a.m >= b.m ? a : b;
    const d = r.pD5.dates;
    return { ticker: r.ticker, date: r.date, max_abs_daily_path: Math.round(big.m * 1e4) / 1e4, day: big.at >= 0 ? d[r.pD5.offset + big.at] : null, max_abs_r60: Math.max(...Array.from(r.rDelay).map(Math.abs).filter(Number.isFinite), 0) };
  });
  const bad = rows.filter((x) => x.max_abs_daily_path >= BIG_DAY || x.max_abs_r60 > 5);
  return {
    n_decisions: all.length,
    n_suspect: bad.length,
    suspect_tickers: [...new Set(bad.map((x) => x.ticker))].sort(),
    worst: rows.sort((a, b) => b.max_abs_daily_path - a.max_abs_daily_path).slice(0, 10),
  };
}

export function analyzeStudy(all: Rec[], optsIn: Partial<StudyOptions> = {}) {
  const testFrom = optsIn.testFrom ?? TEST_FROM;
  const train = all.filter((r) => r.date < testFrom);
  const opts: StudyOptions = {
    testFrom,
    minNames: optsIn.minNames ?? 50,
    vixCuts: optsIn.vixCuts ?? terciles([...new Map(train.filter((r) => Number.isFinite(r.vix)).map((r) => [r.date, r.vix] as const)).values()]),
    relvolCuts: optsIn.relvolCuts ?? terciles(train.map((r) => r.relvol).filter(Number.isFinite)),
  };
  rankEvents(all, (r) => r.burst, (r, v) => (r.evt = v), opts.minNames);
  rankEvents(all, (r) => r.comps[4], (r, v) => (r.evtRaw = v), opts.minNames);
  const period = (rs: Rec[]): PeriodStudy => ({
    n: rs.length,
    d1: d1Block(rs, opts),
    d2: d2Block(rs),
    d3: d3Block(rs),
    delay: delayBlock(rs, opts),
    entry: entryBlock(rs, opts),
  });
  const result = { data_quality: dataQuality(all), options: { ...opts, hurdle: tHurdle(), arms_registered: totalArms() }, train: period(train), test: period(all.filter((r) => r.date >= testFrom)) };
  return result;
}
