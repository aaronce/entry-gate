// Shadow log + report. Nothing here blocks or changes a trade.
//
// `record` (End-of-Day, at or after the close): judges each candidate at that day's close and appends one line per
// ticker saying what the indicator said. Idempotent per (as_of, ticker, params_version).
// `report`: once each line's horizon has elapsed, scores "wait for the zone" against "buy now" with replay.ts's
// scoreDecision, so the live log and the historical replay are measured by the same code.
//
// Log: env ENTRY_GATE_SHADOW_PATH, default data/entry-shadow.jsonl (created by the first record).
import * as fs from "node:fs";
import * as path from "node:path";
import { day, type Bar } from "./indicators.ts";
import type { MarketData } from "./market-data.ts";
import type { Context } from "./context.ts";
import { PARAMS_VERSION, type ComponentKey, type Verdict } from "./premium.ts";
import {
  COMPONENT_KEYS, DEFAULT_REPLAY, closesOf, scoreDecision, summarise,
  type DecisionOutcome, type ReplayOptions, type ReplaySummary,
} from "./replay.ts";
import { normaliseTicker, snapshot, InputError, SECTOR_ETFS, type Snapshot } from "./service.ts";

export const DEFAULT_SHADOW_PATH = path.join(import.meta.dirname, "../data/entry-shadow.jsonl");
export const shadowPath = () => process.env.ENTRY_GATE_SHADOW_PATH || DEFAULT_SHADOW_PATH;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export interface RecordTicker {
  ticker: string;
  /** Was it actually bought this run? Lets the report split "indicator said PREMIUM and we bought anyway". */
  bought?: boolean;
  buy_readiness?: number;
}
export interface RecordInput {
  as_of: string;
  tickers: RecordTicker[];
}

export interface EntryLine {
  kind: "entry";
  ts: string;
  as_of: string;
  ticker: string;
  verdict: Verdict;
  score: number;
  price: number;
  zone_low: number;
  zone_high: number;
  premium_pct: number;
  params_version: string;
  bought?: boolean;
  buy_readiness?: number;
  /** Optional shadow-analysis fields (design.md §8); older lines lack them and are still scored. */
  components?: Partial<Record<ComponentKey, { value: number; heat: number; weight: number }>>;
  levels?: Record<string, number>;
  context?: Context | null;
  /** The stock's sector ETF (a sector-relative excess needs it) and the VIX close at the decision. */
  sector_etf?: string | null;
  vix_close?: number | null;
}

export function parseRecordInput(raw: unknown): RecordInput {
  const o = raw as any;
  const usage = 'input must be {"as_of":"YYYY-MM-DD","tickers":["NVDA", {"ticker":"AAPL","bought":true,"buy_readiness":76}]}';
  if (!o || typeof o !== "object" || !Array.isArray(o.tickers)) throw new InputError(usage);
  if (typeof o.as_of !== "string" || !DATE_RE.test(o.as_of)) throw new InputError("as_of must be YYYY-MM-DD");
  const seen = new Set<string>();
  const tickers = o.tickers.map((x: any): RecordTicker => {
    const r: RecordTicker = typeof x === "string" ? { ticker: x } : { ...x };
    r.ticker = normaliseTicker(r.ticker);
    if (seen.has(r.ticker)) throw new InputError(`duplicate ticker ${r.ticker}`);
    seen.add(r.ticker);
    if (r.bought !== undefined && typeof r.bought !== "boolean") throw new InputError(`bought for ${r.ticker} must be boolean`);
    if (r.buy_readiness !== undefined && typeof r.buy_readiness !== "number") throw new InputError(`buy_readiness for ${r.ticker} must be a number`);
    return r;
  });
  return { as_of: o.as_of, tickers };
}

export function readShadowLog(file: string): EntryLine[] {
  if (!fs.existsSync(file)) return [];
  const out: EntryLine[] = [];
  for (const raw of fs.readFileSync(file, "utf8").split("\n")) {
    if (!raw.trim()) continue;
    try {
      const j = JSON.parse(raw);
      if (j?.kind === "entry") out.push(j);
    } catch {
      // a torn line is skipped, never fatal (append-only log, merge=union friendly)
    }
  }
  return out;
}

const key = (l: Pick<EntryLine, "as_of" | "ticker" | "params_version">) => `${l.as_of}|${l.ticker}|${l.params_version}`;

export function buildLine(s: Snapshot, t: RecordTicker, as_of: string, ts: string): EntryLine {
  const line: EntryLine = {
    kind: "entry", ts, as_of, ticker: s.ticker, verdict: s.verdict, score: s.score, price: s.price,
    zone_low: s.entry_zone.low, zone_high: s.entry_zone.high, premium_pct: s.entry_zone.premium_pct, params_version: s.params_version,
  };
  line.components = s.components;
  line.levels = s.levels;
  line.context = s.context;
  line.sector_etf = s.context?.sector_etf ?? null;
  if (t.bought !== undefined) line.bought = t.bought;
  if (t.buy_readiness !== undefined) line.buy_readiness = t.buy_readiness;
  return line;
}

export interface RecordResult {
  as_of: string;
  written: EntryLine[];
  skipped_existing: string[];
  errors: { ticker: string; error: string }[];
}

export async function record(md: MarketData, input: RecordInput, file = shadowPath(), now = new Date()): Promise<RecordResult> {
  const existing = new Set(readShadowLog(file).map(key));
  const res: RecordResult = { as_of: input.as_of, written: [], skipped_existing: [], errors: [] };
  for (const t of input.tickers) {
    if (existing.has(key({ as_of: input.as_of, ticker: t.ticker, params_version: PARAMS_VERSION }))) {
      res.skipped_existing.push(t.ticker);
      continue;
    }
    try {
      const s = await snapshot(md, t.ticker, { asOf: input.as_of });
      res.written.push(buildLine(s, t, input.as_of, now.toISOString()));
    } catch (e: any) {
      res.errors.push({ ticker: t.ticker, error: String(e?.message ?? e) });
    }
  }
  if (res.written.length) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, res.written.map((l) => JSON.stringify(l) + "\n").join(""));
  }
  return res;
}

export interface ShadowReport {
  lines: number;
  scored: number;
  pending: number;
  unscorable: { ticker: string; as_of: string; reason: string }[];
  params_version: string;
  /** Lines of the CURRENT params_version only (verdicts from different versions are never pooled). */
  all: ReplaySummary;
  /** Same, only lines recorded with bought: true. */
  bought: ReplaySummary;
  /** Every params_version in the log, each summarised on its own. */
  by_params_version: Record<string, { lines: number; scored: number; all: ReplaySummary }>;
}

/** The raw component values a line carries, or null if it predates them / is incomplete. */
function lineComponents(l: EntryLine): Record<ComponentKey, number> | null {
  const c = l.components;
  if (!c) return null;
  const out = {} as Record<ComponentKey, number>;
  for (const k of COMPONENT_KEYS) {
    const v = c[k]?.value;
    if (typeof v !== "number" || !Number.isFinite(v)) return null;
    out[k] = v;
  }
  return out;
}

/**
 * P5 "news" in the shadow log: an earnings reaction within the 5 sessions up to the decision. Unknown (null) when the
 * line carries no earnings context — never guessed to "no news".
 */
export function lineNews5(l: EntryLine): boolean | null {
  const e = (l.context as any)?.earnings;
  if (!e || typeof e !== "object") return null;
  if (e.reaction_date === null || e.sessions_since === null || e.sessions_since === undefined) return false; // announced, not yet traded
  return e.sessions_since <= 4;
}

/** The 5-day return net of the sector ETF as a fraction, or null. */
export function lineRet5ExSector(l: EntryLine): number | null {
  const v = (l.context as any)?.ret5_ex_sector_pct;
  return typeof v === "number" && Number.isFinite(v) ? v / 100 : null;
}

/** Pure scoring of log lines against bars already fetched (barsByTicker must cover as_of + horizon; sector ETFs too). */
export function scoreLog(
  lines: EntryLine[], barsByTicker: Record<string, Bar[]>, spyBars: Bar[], opts: ReplayOptions = DEFAULT_REPLAY,
): ShadowReport {
  const spy = closesOf(spyBars);
  const sectorCloses = new Map<string, Map<string, number>>();
  const datesByTicker = new Map<string, string[]>();
  const scored: (DecisionOutcome & { bought?: boolean; params_version: string })[] = [];
  const unscorable: ShadowReport["unscorable"] = [];
  let pending = 0;
  for (const l of lines) {
    const bars = barsByTicker[l.ticker] ?? [];
    const t = bars.findIndex((b) => day(b) === l.as_of);
    if (t < 0) {
      unscorable.push({ ticker: l.ticker, as_of: l.as_of, reason: "no bar on as_of" });
      continue;
    }
    let sector: Map<string, number> | null = null;
    if (l.sector_etf && barsByTicker[l.sector_etf]) {
      if (!sectorCloses.has(l.sector_etf)) sectorCloses.set(l.sector_etf, closesOf(barsByTicker[l.sector_etf]));
      sector = sectorCloses.get(l.sector_etf)!;
    }
    if (!datesByTicker.has(l.ticker)) datesByTicker.set(l.ticker, bars.map(day));
    const atr = typeof l.levels?.atr14 === "number" && l.levels.atr14 > 0 ? l.levels.atr14 : null;
    const fair = l.verdict === "FAIR";
    const s = scoreDecision(bars, spy, t, l.zone_high, opts, sector, {
      dates: datesByTicker.get(l.ticker), paths: !fair, placebo: fair && atr ? { atr } : undefined,
    });
    if (!s) {
      pending++;
      continue;
    }
    scored.push({
      ticker: l.ticker, date: l.as_of, verdict: l.verdict, price: l.price, zone_high: l.zone_high, bought: l.bought,
      components: lineComponents(l), vix: typeof l.vix_close === "number" ? l.vix_close : null,
      news5: lineNews5(l), ret5_ex_sector: lineRet5ExSector(l),
      depth_atr: !fair && atr ? (l.price - l.zone_high) / atr : null,
      params_version: l.params_version ?? "unknown", ...s,
    });
  }
  const versions = [...new Set(lines.map((l) => l.params_version ?? "unknown"))].sort();
  const current = scored.filter((o) => o.params_version === PARAMS_VERSION);
  return {
    lines: lines.length,
    scored: scored.length,
    pending,
    unscorable,
    params_version: PARAMS_VERSION,
    all: summarise(current, opts, PARAMS_VERSION),
    bought: summarise(current.filter((o) => o.bought === true), opts, PARAMS_VERSION),
    by_params_version: Object.fromEntries(versions.map((v) => {
      const xs = scored.filter((o) => o.params_version === v);
      return [v, { lines: lines.filter((l) => (l.params_version ?? "unknown") === v).length, scored: xs.length, all: summarise(xs, opts, v) }];
    })),
  };
}

export async function report(md: MarketData, file = shadowPath(), opts: ReplayOptions = DEFAULT_REPLAY): Promise<ShadowReport> {
  return reportLines(md, readShadowLog(file), opts);
}

/** Maximum lines POST /v1/shadow/score accepts (about two years of a dozen candidates a day). */
export const MAX_SCORE_LINES = 10_000;

/** Validate caller-supplied shadow lines (the trader keeps its own log and posts it here). */
export function parseScoreLines(raw: unknown): EntryLine[] {
  const lines = (raw as any)?.lines;
  if (!Array.isArray(lines)) throw new InputError('body must be {"lines":[<entry lines>]}');
  if (lines.length > MAX_SCORE_LINES) throw new InputError(`at most ${MAX_SCORE_LINES} lines per request`);
  return lines.map((l: any, i: number): EntryLine => {
    const bad = (f: string) => new InputError(`line ${i}: ${f}`);
    if (!l || typeof l !== "object") throw bad("not an object");
    if (typeof l.as_of !== "string" || !DATE_RE.test(l.as_of)) throw bad("as_of must be YYYY-MM-DD");
    if (!["FAIR", "STRETCHED", "PREMIUM"].includes(l.verdict)) throw bad("verdict must be FAIR / STRETCHED / PREMIUM");
    if (typeof l.zone_high !== "number" || !(l.zone_high > 0)) throw bad("zone_high must be a positive number");
    const etf = typeof l.sector_etf === "string" ? l.sector_etf.toUpperCase() : null;
    // Only the SPDR sector ETFs: a posted line must not make the service fetch arbitrary symbols.
    return { ...l, kind: "entry", ticker: normaliseTicker(l.ticker), sector_etf: etf && SECTOR_ETFS.has(etf) ? etf : null };
  });
}

/** Score supplied lines: fetch each ticker's bars (and SPY) far enough back to cover the earliest as_of. */
export async function reportLines(md: MarketData, lines: EntryLine[], opts: ReplayOptions = DEFAULT_REPLAY): Promise<ShadowReport> {
  if (lines.length === 0) return scoreLog([], {}, [], opts);
  const earliest = lines.reduce((m, l) => (l.as_of < m ? l.as_of : m), lines[0].as_of);
  const sessions = Math.ceil(((Date.now() - new Date(`${earliest}T00:00:00Z`).getTime()) / 86_400_000) * 0.72) + 10;
  const tickers = [...new Set([...lines.map((l) => l.ticker), ...lines.flatMap((l) => (l.sector_etf ? [l.sector_etf] : []))])];
  const barsByTicker: Record<string, Bar[]> = {};
  for (const t of tickers) barsByTicker[t] = await md.dailyBars(t, sessions);
  const spyBars = await md.dailyBars("SPY", sessions);
  return scoreLog(lines, barsByTicker, spyBars, opts);
}
