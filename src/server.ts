// HTTP front end. Zero dependencies (node:http).
//
//   GET /healthz
//   GET /v1/entry/:ticker            ?history=1   include the ~2-year per-ticker replay
//                                    ?as_of=YYYY-MM-DD   judge that day's close instead of the latest trade
//                                    ?sector_etf=XLK   ?earnings=YYYY-MM-DD[:bmo|amc]   shadow-only context inputs
//                                    ?include=timeframes,flow,book|all   opt-in descriptive extras (extras.ts); live-only parts
//                                    are skipped with as_of
//   GET /v1/entry?tickers=A,B,C      up to MAX_BATCH tickers, same query flags; sector_etfs= and earnings= are
//                                    comma lists aligned with tickers (blank entries allowed)
//   POST /v1/scan                    body {"buys":[{"ticker","date"}]}: the S-F indicator scan (scan.ts); stateless
//   POST /v1/shadow/score            body {"lines":[...]}: score a caller-kept shadow log (stateless; see shadow.ts)
//
// Auth: when ENTRY_GATE_API_KEY is set every /v1 route needs "Authorization: Bearer <key>".
// Responses are cached per (ticker, flags) for ENTRY_GATE_CACHE_TTL_S seconds (default 60).
import * as http from "node:http";
import { timingSafeEqual } from "node:crypto";
import { AlpacaData, CachedMarketData, MarketDataError, type MarketData } from "./market-data.ts";
import { PARAMS_VERSION } from "./premium.ts";
import { parseInclude } from "./extras.ts";
import { isMain } from "./is-main.ts";
import { InputError, parseEarnings, snapshot, type Snapshot, type SnapshotOptions } from "./service.ts";
import { parseScoreLines, reportLines } from "./shadow.ts";
import { parseBuys, runScan } from "./scan.ts";
import { summariseScan } from "./scan-stats.ts";

export const MAX_BATCH = 25;
/** POST body limit for /v1/shadow/score. */
export const MAX_BODY_BYTES = 4 * 1024 * 1024;

export interface AppOptions {
  apiKey?: string;
  cacheTtlMs?: number;
  now?: () => number;
}

type Handler = (req: http.IncomingMessage, res: http.ServerResponse) => void;

export function createHandler(rawMd: MarketData, opts: AppOptions = {}): Handler {
  const ttl = opts.cacheTtlMs ?? 60_000;
  const now = opts.now ?? Date.now;
  // Shared bars across one batch: SPY and each sector ETF are fetched once, not once per ticker.
  const md = new CachedMarketData(rawMd, ttl, now);
  const cache = new Map<string, { exp: number; value: Promise<Snapshot> }>();

  const cached = (ticker: string, so: SnapshotOptions): Promise<Snapshot> => {
    const k = `${ticker.toUpperCase()}|${so.history ? 1 : 0}|${so.asOf ?? ""}|${so.sectorEtf ?? ""}|${so.earnings ? `${so.earnings.date}:${so.earnings.hour ?? ""}` : ""}|${so.include ? [...so.include].sort().join("+") : ""}`;
    const hit = cache.get(k);
    if (hit && hit.exp > now()) return hit.value;
    const value = snapshot(md, ticker, so);
    cache.set(k, { exp: now() + ttl, value });
    value.catch(() => cache.delete(k)); // never cache a failure
    if (cache.size > 2000) for (const [kk, v] of cache) if (v.exp <= now()) cache.delete(kk);
    return value;
  };

  return (req, res) => {
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(JSON.stringify(body));
    };
    const url = new URL(req.url ?? "/", "http://localhost");
    if (url.pathname === "/healthz" && req.method === "GET") return send(200, { ok: true, params_version: PARAMS_VERSION });
    if (!url.pathname.startsWith("/v1/")) return send(req.method === "GET" ? 404 : 405, { error: req.method === "GET" ? "not found" : "method not allowed" });
    if (opts.apiKey && !bearerOk(req.headers.authorization, opts.apiKey)) return send(401, { error: "unauthorized" });
    if (url.pathname === "/v1/shadow/score") {
      if (req.method !== "POST") return send(405, { error: "method not allowed" });
      readJson(req)
        .then((body) => reportLines(md, parseScoreLines(body)))
        .then((r) => send(200, r), (e) => sendError(send, e));
      return;
    }
    if (url.pathname === "/v1/scan") {
      // Registered exploratory scan S-F (design.md §9). Stateless: the caller's buys are in the body and never stored.
      if (req.method !== "POST") return send(405, { error: "method not allowed" });
      readJson(req)
        .then((body) => { try { return parseBuys(body); } catch (e) { throw new InputError(String((e as Error).message)); } })
        .then((buys) => runScan(md, buys).then(({ scans, skipped }) => ({ params_version: PARAMS_VERSION, buys: buys.length, scanned: scans.length, skipped, forward_20: summariseScan(scans, "fwd"), to_date: summariseScan(scans, "now") })))
        .then((r) => send(200, r), (e) => sendError(send, e));
      return;
    }
    if (req.method !== "GET") return send(405, { error: "method not allowed" });

    let include: SnapshotOptions["include"];
    try {
      include = parseInclude(url.searchParams.get("include"));
    } catch (e) {
      return sendError(send, new InputError(String((e as Error).message)));
    }
    const so: SnapshotOptions = {
      history: ["1", "true"].includes(url.searchParams.get("history") ?? ""),
      asOf: url.searchParams.get("as_of") ?? undefined,
      include,
    };
    const one = url.pathname.match(/^\/v1\/entry\/([^/]+)$/);
    if (one) {
      let per: SnapshotOptions;
      try {
        per = { ...so, sectorEtf: url.searchParams.get("sector_etf") || undefined, earnings: parseEarnings(url.searchParams.get("earnings")) };
      } catch (e) {
        return sendError(send, e);
      }
      cached(decodeURIComponent(one[1]), per).then((s) => send(200, s), (e) => sendError(send, e));
      return;
    }
    if (url.pathname === "/v1/entry") {
      const tickers = (url.searchParams.get("tickers") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
      if (tickers.length === 0) return send(400, { error: "tickers query parameter required, e.g. ?tickers=NVDA,AAPL" });
      if (tickers.length > MAX_BATCH) return send(400, { error: `at most ${MAX_BATCH} tickers per request` });
      const etfs = (url.searchParams.get("sector_etfs") ?? "").split(",");
      const earns = (url.searchParams.get("earnings") ?? "").split(",");
      const one = (t: string, i: number): Promise<Snapshot> => {
        try {
          return cached(t, { ...so, sectorEtf: etfs[i]?.trim() || undefined, earnings: parseEarnings(earns[i]?.trim()) });
        } catch (e) {
          return Promise.reject(e);
        }
      };
      Promise.allSettled(tickers.map(one)).then((rs) => {
        const results: Snapshot[] = [];
        const errors: { ticker: string; error: string }[] = [];
        rs.forEach((r, i) => (r.status === "fulfilled" ? results.push(r.value) : errors.push({ ticker: tickers[i], error: String(r.reason?.message ?? r.reason) })));
        send(200, { results, errors });
      });
      return;
    }
    send(404, { error: "not found" });
  };
}

function readJson(req: http.IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY_BYTES) {
        reject(new InputError(`body over ${MAX_BODY_BYTES} bytes`));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        reject(new InputError("body is not valid JSON"));
      }
    });
    req.on("error", reject);
  });
}

function bearerOk(header: string | undefined, key: string): boolean {
  const m = header?.match(/^Bearer (.+)$/);
  if (!m) return false;
  const a = Buffer.from(m[1]);
  const b = Buffer.from(key);
  return a.length === b.length && timingSafeEqual(a, b);
}

function sendError(send: (s: number, b: unknown) => void, e: any) {
  if (e instanceof InputError) return send(400, { error: e.message });
  if (e instanceof MarketDataError) {
    // Alpaca answers an unknown symbol with 4xx; anything else upstream is a gateway problem.
    return send(e.status === 404 || e.status === 422 || e.status === 400 ? 404 : 502, { error: e.message });
  }
  if (/need at least \d+ completed daily bars/.test(e?.message ?? "")) return send(422, { error: e.message });
  send(500, { error: String(e?.message ?? e) });
}

/**
 * Why the service cannot answer /v1 yet, or null when it can. Fails closed: without ENTRY_GATE_API_KEY it refuses to
 * serve /v1 at all (set ENTRY_GATE_ALLOW_NO_AUTH=1 for local use), so a public deploy is never left open by accident.
 */
export function configProblem(env: NodeJS.ProcessEnv): string | null {
  if (!env.ALPACA_API_KEY || !env.ALPACA_SECRET_KEY) return "ALPACA_API_KEY / ALPACA_SECRET_KEY not set";
  if (!env.ENTRY_GATE_API_KEY && env.ENTRY_GATE_ALLOW_NO_AUTH !== "1") return "ENTRY_GATE_API_KEY not set";
  return null;
}

export function main() {
  try {
    process.loadEnvFile(new URL("../.env", import.meta.url));
  } catch (err: any) {
    if (err?.code !== "ENOENT") throw err;
  }
  const port = Number(process.env.PORT || 8787);
  const problem = configProblem(process.env);
  // Still listen when misconfigured so the platform health check passes and the reason is visible.
  const handler: Handler = problem
    ? (req, res) => {
        const ok = new URL(req.url ?? "/", "http://localhost").pathname === "/healthz";
        res.writeHead(ok ? 200 : 503, { "content-type": "application/json" });
        res.end(JSON.stringify(ok ? { ok: true, configured: false, params_version: PARAMS_VERSION } : { error: `service not configured: ${problem}` }));
      }
    : createHandler(AlpacaData.fromEnv(), {
        apiKey: process.env.ENTRY_GATE_API_KEY || undefined,
        cacheTtlMs: Number(process.env.ENTRY_GATE_CACHE_TTL_S || 60) * 1000,
      });
  http.createServer(handler).listen(port, () => console.log(JSON.stringify({ listening: port, configured: !problem, problem, params_version: PARAMS_VERSION })));
}

if (isMain(import.meta.url)) main();
