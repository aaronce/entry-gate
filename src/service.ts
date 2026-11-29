// Assemble a snapshot for one ticker from a MarketData source. Shared by the CLI and the HTTP server.
//
// Which bars are "completed" is decided by the judged price's session, never by the wall clock: anchors are every daily
// bar dated strictly before the session the price belongs to. Intraday that drops today's partial bar; after the close
// today's bar is dropped too and the latest trade (~ the close) is judged against yesterday's anchors; on a weekend the
// latest trade is Friday's, judged against Thursday's anchors. Same convention as a replay at Friday's close.
import { computeContext, type Benchmark, type Context, type EarningsInput } from "./context.ts";
import { day, round, type Bar } from "./indicators.ts";
import { etDate, type MarketData } from "./market-data.ts";
import { evaluate, MIN_BARS, DEFAULT_PARAMS, PARAMS_VERSION, type Evaluation, type Params } from "./premium.ts";
import { DEFAULT_REPLAY, replayTicker, closesOf, summarise, type ReplaySummary } from "./replay.ts";

export const TICKER_RE = /^[A-Z][A-Z0-9.]{0,9}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Sessions fetched: 250 for the context's volume ratio plus slack (anchors alone need MIN_BARS). */
export const SNAPSHOT_SESSIONS = 270;
export const HISTORY_SESSIONS = 504 + DEFAULT_REPLAY.horizon + MIN_BARS;

/** SPDR sector ETFs the context accepts as a sector benchmark. */
export const SECTOR_ETFS = new Set(["XLK", "XLF", "XLV", "XLY", "XLC", "XLI", "XLP", "XLE", "XLU", "XLRE", "XLB"]);

export interface SnapshotOptions {
  /** Judge the close of this date instead of the latest trade (replays, End-of-Day records). */
  asOf?: string;
  /** Include the per-ticker replay of the indicator over ~2 years. */
  history?: boolean;
  params?: Params;
  /** Shadow-only context: the stock's sector ETF (one of SECTOR_ETFS) and its last earnings announcement. */
  sectorEtf?: string;
  earnings?: EarningsInput | null;
}

export interface Snapshot extends Evaluation {
  ticker: string;
  price_source: "latest_trade" | "close";
  price_time: string | null;
  /** Descriptive only, never an input to the score (context.ts). */
  context: Context | null;
  history?: ReplaySummary;
}

export function normaliseTicker(raw: string): string {
  const t = String(raw ?? "").trim().toUpperCase();
  if (!TICKER_RE.test(t)) throw new InputError(`invalid ticker "${raw}"`);
  return t;
}

export function parseEarnings(raw: string | undefined | null): EarningsInput | null {
  if (!raw) return null;
  const [date, hour] = raw.split(":");
  if (!DATE_RE.test(date)) throw new InputError(`earnings must be YYYY-MM-DD[:bmo|amc], got "${raw}"`);
  return hour ? { date, hour } : { date };
}

export class InputError extends Error {}

export async function snapshot(md: MarketData, rawTicker: string, opts: SnapshotOptions = {}): Promise<Snapshot> {
  const ticker = normaliseTicker(rawTicker);
  if (opts.asOf !== undefined && !DATE_RE.test(opts.asOf)) throw new InputError("as_of must be YYYY-MM-DD");
  const sectorEtf = opts.sectorEtf ? opts.sectorEtf.trim().toUpperCase() : undefined;
  if (sectorEtf && !SECTOR_ETFS.has(sectorEtf)) throw new InputError(`sector_etf must be one of ${[...SECTOR_ETFS].join(", ")}`);
  const params = opts.params ?? DEFAULT_PARAMS;
  const sessions = (opts.history ? HISTORY_SESSIONS : SNAPSHOT_SESSIONS) + (opts.asOf ? sessionsSince(opts.asOf) : 0);
  const [bars, trade] = await Promise.all([
    md.dailyBars(ticker, sessions),
    opts.asOf ? Promise.resolve(null) : md.latestTrade(ticker),
  ]);
  if (bars.length === 0) throw new InputError(`no bars for ${ticker}`);

  let price: number;
  let session: string;
  let source: Snapshot["price_source"];
  let priceTime: string | null = null;
  if (opts.asOf) {
    const bar = bars.find((b) => day(b) === opts.asOf);
    if (!bar) throw new InputError(`${ticker} has no bar on ${opts.asOf} (not a session, or before its history)`);
    price = bar.c;
    session = opts.asOf;
    source = "close";
  } else if (trade) {
    price = trade.price;
    session = etDate(trade.t);
    source = "latest_trade";
    priceTime = trade.t;
  } else {
    const last = bars[bars.length - 1];
    price = last.c;
    session = day(last);
    source = "close";
  }
  const completed = bars.filter((b) => day(b) < session);
  const ev = evaluate(completed, price, params);

  // Benchmarks for the context and the history replay. A failure here never fails the verdict.
  const bench = async (symbol: string): Promise<Benchmark | undefined> => {
    try {
      const bb = await md.dailyBars(symbol, opts.history ? HISTORY_SESSIONS : 30 + (opts.asOf ? sessionsSince(opts.asOf) : 0));
      let p: number | null = bb.find((b) => day(b) === session)?.c ?? null;
      if (!opts.asOf) {
        const tr = await md.latestTrade(symbol);
        p = tr && etDate(tr.t) === session ? tr.price : p;
      }
      return { symbol, bars: bb, price: p };
    } catch {
      return undefined;
    }
  };
  const [spy, sector] = await Promise.all([bench("SPY"), sectorEtf ? bench(sectorEtf) : Promise.resolve(undefined)]);
  let context: Context | null = null;
  try {
    context = computeContext(completed, price, ev.levels.atr14, {
      session, withSession: bars.filter((b) => day(b) <= session), spy, sector, earnings: opts.earnings ?? null,
    });
    if (!spy) context.notes.push("SPY bars unavailable");
    if (sectorEtf && !sector) context.notes.push(`${sectorEtf} bars unavailable`);
  } catch {
    context = null;
  }

  const snap: Snapshot = { ticker, price_source: source, price_time: priceTime, ...ev, price: round(price, 4), context };
  if (opts.history) {
    const replayOpts = { ...DEFAULT_REPLAY, params };
    const outcomes = replayTicker(completed, closesOf(spy?.bars ?? []), replayOpts, { ticker, sector: sector ? closesOf(sector.bars) : null });
    snap.history = summarise(outcomes, replayOpts, PARAMS_VERSION);
  }
  return snap;
}

/** Rough session count from a past date to today, so an as-of fetch still has a full lookback behind it. */
function sessionsSince(date: string): number {
  const days = (Date.now() - new Date(`${date}T00:00:00Z`).getTime()) / 86_400_000;
  return Math.max(0, Math.ceil(days * 0.72));
}
