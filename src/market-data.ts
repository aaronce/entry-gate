// Market data. Alpaca's DATA API only (bars + latest trade); this service has no trading client at all.
// Bars are split/dividend adjusted (`adjustment=all`).
import type { Bar } from "./indicators.ts";

export interface LatestTrade {
  price: number;
  /** ISO timestamp of the trade. */
  t: string;
}

export interface MarketData {
  /** Daily bars, ascending, covering roughly the last `sessions` sessions (may include today's partial bar). */
  dailyBars(symbol: string, sessions: number): Promise<Bar[]>;
  latestTrade(symbol: string): Promise<LatestTrade | null>;
}

const DATA_URL = "https://data.alpaca.markets";

export interface AlpacaDataOptions {
  keyId: string;
  secretKey: string;
  feed?: string;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  /** Clock for the lookback window (tests). */
  now?: () => Date;
}

export class AlpacaData implements MarketData {
  private readonly o: Required<Omit<AlpacaDataOptions, "fetchImpl" | "now">> & { fetchImpl: typeof fetch; now: () => Date };

  constructor(opts: AlpacaDataOptions) {
    if (!opts.keyId || !opts.secretKey) throw new Error("ALPACA_API_KEY and ALPACA_SECRET_KEY are required");
    this.o = {
      feed: "iex",
      baseUrl: DATA_URL,
      fetchImpl: globalThis.fetch,
      now: () => new Date(),
      ...opts,
    } as any;
  }

  static fromEnv(env: NodeJS.ProcessEnv = process.env): AlpacaData {
    return new AlpacaData({
      keyId: env.ALPACA_API_KEY ?? "",
      secretKey: env.ALPACA_SECRET_KEY ?? "",
      feed: env.ALPACA_DATA_FEED || "iex",
    });
  }

  private async get(path: string, params: Record<string, string>): Promise<any> {
    const url = new URL(path, this.o.baseUrl);
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
    const res = await this.o.fetchImpl(url, {
      headers: { "APCA-API-KEY-ID": this.o.keyId, "APCA-API-SECRET-KEY": this.o.secretKey, accept: "application/json" },
    });
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw new MarketDataError(`Alpaca ${res.status} on ${url.pathname}: ${body.slice(0, 200)}`, res.status);
    }
    return res.json();
  }

  async dailyBars(symbol: string, sessions: number): Promise<Bar[]> {
    // ~1.45 calendar days per session plus holiday slack.
    const start = new Date(this.o.now().getTime() - (Math.ceil(sessions * 1.45) + 10) * 86_400_000).toISOString().slice(0, 10);
    const bars: Bar[] = [];
    let pageToken: string | undefined;
    do {
      const params: Record<string, string> = { timeframe: "1Day", start, adjustment: "all", feed: this.o.feed, limit: "10000" };
      if (pageToken) params.page_token = pageToken;
      const j = await this.get(`/v2/stocks/${encodeURIComponent(symbol)}/bars`, params);
      for (const b of j.bars ?? []) bars.push({ t: b.t, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v });
      pageToken = j.next_page_token || undefined;
    } while (pageToken);
    return bars;
  }

  async latestTrade(symbol: string): Promise<LatestTrade | null> {
    const j = await this.get(`/v2/stocks/${encodeURIComponent(symbol)}/trades/latest`, { feed: this.o.feed });
    const tr = j.trade;
    return tr && tr.p > 0 ? { price: tr.p, t: tr.t } : null;
  }
}

export class MarketDataError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

const ET_DATE = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" });

/** The New York calendar date (YYYY-MM-DD) of an instant. */
export function etDate(iso: string | Date): string {
  return ET_DATE.format(typeof iso === "string" ? new Date(iso) : iso);
}

/**
 * Memoises dailyBars / latestTrade for `ttlMs`, so a batch request fetches SPY and each sector ETF once instead of once
 * per ticker. In-flight promises are shared; failures are not cached.
 */
export class CachedMarketData implements MarketData {
  private readonly cache = new Map<string, { exp: number; value: Promise<any> }>();
  private readonly inner: MarketData;
  private readonly ttlMs: number;
  private readonly now: () => number;

  constructor(inner: MarketData, ttlMs = 60_000, now: () => number = Date.now) {
    this.inner = inner;
    this.ttlMs = ttlMs;
    this.now = now;
  }

  private memo<T>(key: string, f: () => Promise<T>): Promise<T> {
    const hit = this.cache.get(key);
    if (hit && hit.exp > this.now()) return hit.value;
    const value = f();
    this.cache.set(key, { exp: this.now() + this.ttlMs, value });
    value.catch(() => this.cache.delete(key));
    if (this.cache.size > 5000) for (const [k, v] of this.cache) if (v.exp <= this.now()) this.cache.delete(k);
    return value;
  }

  dailyBars(symbol: string, sessions: number): Promise<Bar[]> {
    // Round the lookback up so near-identical requests share an entry; callers slice by date anyway.
    const s = Math.ceil(sessions / 50) * 50;
    return this.memo(`bars|${symbol}|${s}`, () => this.inner.dailyBars(symbol, s));
  }

  latestTrade(symbol: string): Promise<LatestTrade | null> {
    return this.memo(`trade|${symbol}`, () => this.inner.latestTrade(symbol));
  }
}

/** FRED VIXCLS (CBOE VIX close) as date -> value. Descriptive context for replays; callers treat failure as "no VIX". */
export const FRED_VIX_URL = "https://fred.stlouisfed.org/graph/fredgraph.csv?id=VIXCLS";

export function parseFredCsv(text: string): Map<string, number> {
  const out = new Map<string, number>();
  for (const line of text.split(/\r?\n/).slice(1)) {
    const [d, v] = line.split(",");
    const x = Number(v);
    if (/^\d{4}-\d{2}-\d{2}$/.test(d ?? "") && v !== "." && v !== "" && Number.isFinite(x)) out.set(d, x);
  }
  return out;
}

export async function fetchVixCloses(fetchImpl: typeof fetch = globalThis.fetch): Promise<Map<string, number>> {
  const res = await fetchImpl(FRED_VIX_URL, { signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`FRED HTTP ${res.status}`);
  return parseFredCsv(await res.text());
}
