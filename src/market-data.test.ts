import { AlpacaData, CachedMarketData, MarketDataError, parseFredCsv } from "./market-data.ts";

function fakeFetch(pages: Record<string, unknown>, seen: URL[], status = 200): typeof fetch {
  return (async (input: any, init: any) => {
    const url = new URL(String(input));
    seen.push(url);
    expect(init.headers["APCA-API-KEY-ID"]).toBe("k");
    expect(init.headers["APCA-API-SECRET-KEY"]).toBe("s");
    const body = pages[url.searchParams.get("page_token") ?? (url.pathname.endsWith("/latest") ? "latest" : "first")];
    return new Response(JSON.stringify(body), { status });
  }) as typeof fetch;
}

describe("AlpacaData", () => {
  const now = () => new Date("2026-11-27T12:00:00Z");

  it("follows next_page_token and requests adjusted daily bars on the configured feed", async () => {
    const seen: URL[] = [];
    const md = new AlpacaData({
      keyId: "k", secretKey: "s", feed: "sip", now,
      fetchImpl: fakeFetch({
        first: { bars: [{ t: "2026-11-24T05:00:00Z", o: 1, h: 2, l: 0.5, c: 1.5, v: 10 }], next_page_token: "p2" },
        p2: { bars: [{ t: "2026-11-25T05:00:00Z", o: 1.5, h: 2, l: 1, c: 1.8, v: 11 }], next_page_token: null },
      }, seen),
    });
    const bars = await md.dailyBars("BRK.B", 100);
    expect(bars.map((b) => b.c)).toEqual([1.5, 1.8]);
    expect(seen).toHaveLength(2);
    expect(seen[0].pathname).toBe("/v2/stocks/BRK.B/bars");
    expect(seen[0].searchParams.get("adjustment")).toBe("all");
    expect(seen[0].searchParams.get("feed")).toBe("sip");
    expect(seen[0].searchParams.get("timeframe")).toBe("1Day");
    expect(seen[0].searchParams.get("start")! < "2026-07-01").toBe(true);
  });

  it("latest trade, and errors carry the HTTP status", async () => {
    const seen: URL[] = [];
    const ok = new AlpacaData({ keyId: "k", secretKey: "s", now, fetchImpl: fakeFetch({ latest: { trade: { p: 101.5, t: "2026-11-27T15:00:00Z" } } }, seen) });
    expect(await ok.latestTrade("NVDA")).toEqual({ price: 101.5, t: "2026-11-27T15:00:00Z" });
    const bad = new AlpacaData({ keyId: "k", secretKey: "s", now, fetchImpl: fakeFetch({ latest: { message: "nope" } }, [], 422) });
    await expect(bad.latestTrade("NVDA")).rejects.toBeInstanceOf(MarketDataError);
    await expect(bad.latestTrade("NVDA")).rejects.toMatchObject({ status: 422 });
  });

  it("refuses to start without keys", () => {
    expect(() => AlpacaData.fromEnv({})).toThrow(/required/);
  });

  it("CachedMarketData shares in-flight and recent requests, rounds lookbacks, and does not cache failures", async () => {
    let calls = 0;
    let fail = true;
    const inner = {
      dailyBars: async (_s: string, n: number) => { calls++; if (fail) throw new Error("x"); return [{ t: String(n), o: 1, h: 1, l: 1, c: 1, v: 1 }]; },
      latestTrade: async () => null,
    };
    let now = 0;
    const md = new CachedMarketData(inner, 1000, () => now);
    await expect(md.dailyBars("SPY", 30)).rejects.toThrow();
    fail = false;
    const [a, b] = await Promise.all([md.dailyBars("SPY", 30), md.dailyBars("SPY", 45)]);
    expect(a).toBe(b);
    expect(a[0].t).toBe("50");
    expect(calls).toBe(2);
    now = 2000;
    await md.dailyBars("SPY", 30);
    expect(calls).toBe(3);
  });

  it("parseFredCsv drops holidays and bad rows", () => {
    const m = parseFredCsv("observation_date,VIXCLS\n2026-11-25,16.2\n2026-11-26,.\n2026-11-27,15.9\nbad,1\n");
    expect([...m.entries()]).toEqual([["2026-11-25", 16.2], ["2026-11-27", 15.9]]);
  });
});
