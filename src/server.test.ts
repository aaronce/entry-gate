import * as http from "node:http";
import type { AddressInfo } from "node:net";
import { day } from "./indicators.ts";
import { MarketDataError, type MarketData } from "./market-data.ts";
import { configProblem, createHandler, MAX_BATCH } from "./server.ts";
import { barsFromCloses, FakeData, flatThenRally } from "./test-helpers.ts";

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
      expect(md.calls.bars).toBe(1); // second call served from cache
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
});
