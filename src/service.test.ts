import { day } from "./indicators.ts";
import { etDate } from "./market-data.ts";
import { evaluate } from "./premium.ts";
import { snapshot } from "./service.ts";
import { barsFromCloses, FakeData, flatThenRally, walk } from "./test-helpers.ts";

describe("snapshot", () => {
  const bars = barsFromCloses(flatThenRally(120, 10, 0.18)); // last bar is "today" (partial)
  const today = day(bars.at(-1)!);
  const yesterday = day(bars.at(-2)!);

  it("intraday: judges the latest trade against bars strictly before its session (drops today's partial bar)", async () => {
    const md = new FakeData({ NVDA: bars }, { NVDA: { price: 123.45, t: `${today}T15:30:00Z` } });
    const s = await snapshot(md, "nvda");
    expect(s.ticker).toBe("NVDA");
    expect(s.price_source).toBe("latest_trade");
    expect(s.as_of).toBe(yesterday);
    expect(s.price).toBe(123.45);
    expect(s.score).toBe(evaluate(bars.slice(0, -1), 123.45).score);
  });

  it("weekend / no fresh bar: the trade's session decides, so the last bar is excluded too", async () => {
    const md = new FakeData({ X: bars }, { X: { price: bars.at(-1)!.c, t: `${today}T20:59:00Z` } });
    expect((await snapshot(md, "X")).as_of).toBe(yesterday);
  });

  it("no latest trade: judges the last close against the bars before it", async () => {
    const md = new FakeData({ X: bars }, { X: null });
    const s = await snapshot(md, "X");
    expect(s.price_source).toBe("close");
    expect(s.price).toBe(Math.round(bars.at(-1)!.c * 1e4) / 1e4);
    expect(s.as_of).toBe(yesterday);
  });

  it("as_of judges that day's close and never asks for a trade", async () => {
    const md = new FakeData({ X: bars });
    const target = day(bars[100]);
    const s = await snapshot(md, "X", { asOf: target });
    expect(s.as_of).toBe(day(bars[99]));
    expect(s.score).toBe(evaluate(bars.slice(0, 100), bars[100].c).score);
    expect(md.calls.trade).toBe(0);
    await expect(snapshot(md, "X", { asOf: "1999-01-04" })).rejects.toThrow(/no bar/);
  });

  it("history attaches a replay summary", async () => {
    const long = barsFromCloses(walk(400, 5));
    const md = new FakeData({ X: long, SPY: barsFromCloses(walk(400, 6, 400)) });
    const s = await snapshot(md, "X", { history: true });
    expect(s.history?.by_verdict).toBeDefined();
    expect(s.history!.options.horizon).toBe(60);
  });

  it("validates input", async () => {
    const md = new FakeData({});
    await expect(snapshot(md, "not a ticker")).rejects.toThrow(/invalid ticker/);
    await expect(snapshot(md, "ZZZZ")).rejects.toThrow(/no bars/);
    await expect(snapshot(md, "X", { asOf: "27/11/2026" })).rejects.toThrow(/as_of/);
  });

  it("etDate is the New York calendar date", () => {
    expect(etDate("2026-11-27T03:00:00Z")).toBe("2026-11-26");
    expect(etDate("2026-11-27T15:00:00Z")).toBe("2026-11-27");
  });
});
