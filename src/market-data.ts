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
