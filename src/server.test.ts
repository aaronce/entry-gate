import * as http from "node:http";
import type { AddressInfo } from "node:net";
import { day } from "./indicators.ts";
import { MarketDataError, type MarketData } from "./market-data.ts";
import { PARAMS_VERSION } from "./premium.ts";
import { configProblem, createHandler, MAX_BATCH } from "./server.ts";
import { barsFromCloses, FakeData, flatThenRally, walk } from "./test-helpers.ts";

const bars = barsFromCloses(flatThenRally(120, 10, 0.18));
const today = day(bars.at(-1)!);

async function serve(md: MarketData, opts = {}) {
  const server = http.createServer(createHandler(md, opts));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { base, close: () => new Promise<void>((r) => server.close(() => r())) };
}

describe("server", () => {
  const fake = () => new FakeData({ NVDA: bars, AAPL: bars }, { NVDA: { price: 130, t: `${today}T15:00:00Z` } });

  it("healthz, single ticker, batch, cache", async () => {
    const md = fake();
    const s = await serve(md);
    try {
      expect((await fetch(`${s.base}/healthz`)).status).toBe(200);
      const one: any = await (await fetch(`${s.base}/v1/entry/nvda`)).json();
      expect(one).toMatchObject({ ticker: "NVDA", price: 130, price_source: "latest_trade" });
      expect(["FAIR", "STRETCHED", "PREMIUM"]).toContain(one.verdict);
      expect(one.entry_zone.high).toBeLessThanOrEqual(130);
      await fetch(`${s.base}/v1/entry/NVDA`);
      expect(md.calls.bars).toBe(2); // the ticker + SPY (context benchmark); the second call is served from cache
      const batch: any = await (await fetch(`${s.base}/v1/entry?tickers=NVDA,AAPL,bad%20one`)).json();
      expect(batch.results.map((r: any) => r.ticker)).toEqual(["NVDA", "AAPL"]);
      expect(batch.errors).toHaveLength(1);
    } finally {
      await s.close();
    }
  });

  it("errors map to status codes", async () => {
    const s = await serve(fake());
    try {
      expect((await fetch(`${s.base}/v1/entry/not$valid`)).status).toBe(400);
      expect((await fetch(`${s.base}/v1/entry`)).status).toBe(400);
      const many = Array.from({ length: MAX_BATCH + 1 }, (_, i) => `T${i}`).join(",");
      expect((await fetch(`${s.base}/v1/entry?tickers=${many}`)).status).toBe(400);
      expect((await fetch(`${s.base}/nope`)).status).toBe(404);
      expect((await fetch(`${s.base}/v1/entry/NVDA`, { method: "POST" })).status).toBe(405);
    } finally {
      await s.close();
    }
  });

  it("upstream errors: unknown symbol 404, outage 502, and failures are not cached", async () => {
    let fail = 422;
    const md: MarketData = {
      dailyBars: async () => {
        if (fail) throw new MarketDataError("x", fail);
        return bars;
      },
      latestTrade: async () => null,
    };
    const s = await serve(md);
    try {
      expect((await fetch(`${s.base}/v1/entry/ZZZ`)).status).toBe(404);
      fail = 503;
      expect((await fetch(`${s.base}/v1/entry/ZZZ`)).status).toBe(502);
      fail = 0;
      expect((await fetch(`${s.base}/v1/entry/ZZZ`)).status).toBe(200);
    } finally {
      await s.close();
    }
  });

  it("requires the bearer key when configured", async () => {
    const s = await serve(fake(), { apiKey: "sekret" });
    try {
      expect((await fetch(`${s.base}/v1/entry/NVDA`)).status).toBe(401);
      expect((await fetch(`${s.base}/v1/entry/NVDA`, { headers: { authorization: "Bearer wrong" } })).status).toBe(401);
      expect((await fetch(`${s.base}/v1/entry/NVDA`, { headers: { authorization: "Bearer sekret" } })).status).toBe(200);
      expect((await fetch(`${s.base}/healthz`)).status).toBe(200); // health stays open
    } finally {
      await s.close();
    }
  });

  it("fails closed without an API key", () => {
    const alpaca = { ALPACA_API_KEY: "k", ALPACA_SECRET_KEY: "s" };
    expect(configProblem({})).toMatch(/ALPACA/);
    expect(configProblem(alpaca)).toMatch(/ENTRY_GATE_API_KEY/);
    expect(configProblem({ ...alpaca, ENTRY_GATE_API_KEY: "x" })).toBeNull();
    expect(configProblem({ ...alpaca, ENTRY_GATE_ALLOW_NO_AUTH: "1" })).toBeNull();
  });

  it("POST /v1/shadow/score scores caller-supplied lines statelessly", async () => {
    const closes = [...flatThenRally(120, 10, 0.18), ...walk(80, 3, 118)];
    const long = barsFromCloses(closes);
    const md = new FakeData({ NVDA: long, SPY: barsFromCloses(walk(closes.length, 8, 400)) });
    const s = await serve(md, { apiKey: "k" });
    const auth = { authorization: "Bearer k", "content-type": "application/json" };
    const line = { kind: "entry", as_of: day(long[129]), ticker: "NVDA", verdict: "PREMIUM", score: 80, price: long[129].c, zone_low: 1, zone_high: long[129].c * 0.95, premium_pct: 5, params_version: PARAMS_VERSION, bought: true };
    try {
      const r: any = await (await fetch(`${s.base}/v1/shadow/score`, { method: "POST", headers: auth, body: JSON.stringify({ lines: [line] }) })).json();
      expect(r).toMatchObject({ lines: 1, scored: 1, pending: 0 });
      expect(r.bought.by_verdict.PREMIUM.n).toBe(1);
      // An older params_version is summarised separately, never pooled with the current one.
      const old: any = await (await fetch(`${s.base}/v1/shadow/score`, { method: "POST", headers: auth, body: JSON.stringify({ lines: [line, { ...line, params_version: "v0-uncalibrated" }] }) })).json();
      expect(old.all.by_verdict.PREMIUM.n).toBe(1);
      expect(Object.keys(old.by_params_version).sort()).toEqual(["v0-uncalibrated", PARAMS_VERSION].sort());
      expect((await fetch(`${s.base}/v1/shadow/score`, { method: "POST", headers: auth, body: "{nope" })).status).toBe(400);
      expect((await fetch(`${s.base}/v1/shadow/score`, { method: "POST", headers: auth, body: JSON.stringify({ lines: [{ ...line, verdict: "MEH" }] }) })).status).toBe(400);
      expect((await fetch(`${s.base}/v1/shadow/score`, { method: "POST", body: "{}" })).status).toBe(401);
      expect((await fetch(`${s.base}/v1/shadow/score`, { headers: auth })).status).toBe(405);
    } finally {
      await s.close();
    }
  });

  it("passes sector ETF and earnings through to the context, per ticker in a batch", async () => {
    const md = new FakeData({ NVDA: bars, AAPL: bars, SPY: bars, XLK: bars }, { NVDA: { price: 130, t: `${today}T15:00:00Z` } });
    const s = await serve(md);
    try {
      const earn = day(bars.at(-10)!);
      const one: any = await (await fetch(`${s.base}/v1/entry/NVDA?sector_etf=xlk&earnings=${earn}:bmo`)).json();
      expect(one.context.sector_etf).toBe("XLK");
      expect(one.context.earnings).toMatchObject({ date: earn, hour: "bmo", reaction_date: earn });
      expect((await fetch(`${s.base}/v1/entry/NVDA?sector_etf=QQQ`)).status).toBe(400);
      expect((await fetch(`${s.base}/v1/entry/NVDA?earnings=soon`)).status).toBe(400);
      const batch: any = await (await fetch(`${s.base}/v1/entry?tickers=NVDA,AAPL&sector_etfs=XLK,&earnings=,bad`)).json();
      expect(batch.results.map((r: any) => [r.ticker, r.context.sector_etf])).toEqual([["NVDA", "XLK"]]);
      expect(batch.errors.map((e: any) => e.ticker)).toEqual(["AAPL"]);
    } finally {
      await s.close();
    }
  });
});

describe("include query", () => {
  it("rejects an unknown include word with 400 and returns extras when asked", async () => {
    const closes = walk(320, 11, 100);
    const bars = barsFromCloses(closes, "2025-06-02");
    const md = new FakeData({ NVDA: bars });
    const { base, close } = await serve(md);
    try {
      const bad = await fetch(`${base}/v1/entry/NVDA?include=nope`);
      expect(bad.status).toBe(400);
      const ok: any = await (await fetch(`${base}/v1/entry/NVDA?include=timeframes`)).json();
      expect(ok.extras.requested).toEqual(["timeframes"]);
      const plain: any = await (await fetch(`${base}/v1/entry/NVDA`)).json();
      expect(plain.extras).toBeUndefined();
    } finally {
      close();
    }
  });
});

describe("POST /v1/scan", () => {
  it("scans the posted buys statelessly and rejects a bad body", async () => {
    const mk = (n: number, start: number, step: number) => barsFromCloses(Array.from({ length: n }, (_, i) => start + i * step + Math.sin(i / 3)), "2025-01-02");
    const stock = mk(320, 100, 0.4), spy = mk(320, 400, 0.1);
    const md = new FakeData({ AAA: stock, SPY: spy });
    const { base, close } = await serve(md);
    try {
      const date = stock[290].t.slice(0, 10);
      const ok: any = await (await fetch(`${base}/v1/scan`, { method: "POST", body: JSON.stringify({ buys: [{ ticker: "aaa", date }] }) })).json();
      expect(ok.scanned).toBe(1);
      expect(ok.forward_20.buys).toBe(1);
      expect((await fetch(`${base}/v1/scan`, { method: "POST", body: JSON.stringify({ buys: [] }) })).status).toBe(400);
      expect((await fetch(`${base}/v1/scan`)).status).toBe(405);
    } finally {
      await close();
    }
  });
});
