// Assemble a snapshot for one ticker from a MarketData source. Shared by the CLI and the HTTP server.
//
// Which bars are "completed" is decided by the judged price's session, never by the wall clock: anchors are every daily
// bar dated strictly before the session the price belongs to. Intraday that drops today's partial bar; after the close
// today's bar is dropped too and the latest trade (~ the close) is judged against yesterday's anchors; on a weekend the
// latest trade is Friday's, judged against Thursday's anchors. Same convention as a replay at Friday's close.
import { day, round, type Bar } from "./indicators.ts";
import { etDate, type MarketData } from "./market-data.ts";
import { evaluate, MIN_BARS, DEFAULT_PARAMS, type Evaluation, type Params } from "./premium.ts";
import { DEFAULT_REPLAY, replayTicker, spyCloses, summarise, type ReplaySummary } from "./replay.ts";

export const TICKER_RE = /^[A-Z][A-Z0-9.]{0,9}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Sessions fetched: anchors only need MIN_BARS; history needs ~2 years plus the replay horizon. */
export const SNAPSHOT_SESSIONS = MIN_BARS + 40;
export const HISTORY_SESSIONS = 504 + DEFAULT_REPLAY.horizon + MIN_BARS;

export interface SnapshotOptions {
  /** Judge the close of this date instead of the latest trade (replays, End-of-Day records). */
  asOf?: string;
  /** Include the per-ticker replay of the indicator over ~2 years. */
  history?: boolean;
  params?: Params;
}

export interface Snapshot extends Evaluation {
  ticker: string;
  price_source: "latest_trade" | "close";
  price_time: string | null;
  history?: ReplaySummary;
}

export function normaliseTicker(raw: string): string {
  const t = String(raw ?? "").trim().toUpperCase();
  if (!TICKER_RE.test(t)) throw new InputError(`invalid ticker "${raw}"`);
  return t;
}

export class InputError extends Error {}

export async function snapshot(md: MarketData, rawTicker: string, opts: SnapshotOptions = {}): Promise<Snapshot> {
  const ticker = normaliseTicker(rawTicker);
  if (opts.asOf !== undefined && !DATE_RE.test(opts.asOf)) throw new InputError("as_of must be YYYY-MM-DD");
  const params = opts.params ?? DEFAULT_PARAMS;
  const sessions = opts.history ? HISTORY_SESSIONS : SNAPSHOT_SESSIONS;
  const [bars, spyBars, trade] = await Promise.all([
    md.dailyBars(ticker, opts.asOf ? sessions + sessionsSince(opts.asOf) : sessions),
    opts.history ? md.dailyBars("SPY", sessions) : Promise.resolve([] as Bar[]),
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
  const snap: Snapshot = { ticker, price_source: source, price_time: priceTime, ...ev, price: round(price, 4) };
  if (opts.history) {
    const outcomes = replayTicker(completed, spyCloses(spyBars), { ...DEFAULT_REPLAY, params });
    snap.history = summarise(outcomes, { ...DEFAULT_REPLAY, params });
  }
  return snap;
}

/** Rough session count from a past date to today, so an as-of fetch still has a full lookback behind it. */
function sessionsSince(date: string): number {
  const days = (Date.now() - new Date(`${date}T00:00:00Z`).getTime()) / 86_400_000;
  return Math.max(0, Math.ceil(days * 0.72));
}
