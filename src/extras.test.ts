import { describe, expect, it } from "vitest";
import { bookBlock, flowAndProfile, frameBlock, multiTimeframe, parseInclude, periodCloses, volumeProfile, weekKey } from "./extras.ts";
import { snapshot } from "./service.ts";
import { barsFromCloses, FakeData, walk } from "./test-helpers.ts";
import type { Bar } from "./indicators.ts";

describe("parseInclude", () => {
  it("parses lists and all, rejects typos", () => {
    expect(parseInclude(undefined)).toBeNull();
    expect([...parseInclude("flow, book")!].sort()).toEqual(["book", "flow"]);
    expect(parseInclude("all")!.size).toBe(3);
    expect(() => parseInclude("flows")).toThrow(/include must be/);
  });
});

describe("frameBlock", () => {
  it("is null-safe on short series and full on long ones", () => {
    const short = frameBlock([1, 2, 3])!;
    expect(short.ema20).toBeNull();
    expect(short.sma200).toBeNull();
    expect(short.ma_stack).toBeNull();
    const up = frameBlock(Array.from({ length: 250 }, (_, i) => 100 + i))!;
    expect(up.rsi14).toBe(100);
    expect(up.ma_stack).toBe("bullish");
    expect(up.pct_vs_sma200!).toBeGreaterThan(0);
    const down = frameBlock(Array.from({ length: 250 }, (_, i) => 400 - i))!;
    expect(down.ma_stack).toBe("bearish");
  });
});

describe("periods", () => {
  it("groups by Monday-start week and month, closing on the last value", () => {
    expect(weekKey("2026-11-27")).toBe("2026-11-23");
    expect(weekKey("2026-11-29")).toBe("2026-11-23");
    const dates = ["2026-11-26", "2026-11-27", "2026-11-30", "2026-12-01"];
    expect(periodCloses(dates, [1, 2, 3, 4], weekKey)).toEqual([2, 4]);
    expect(periodCloses(dates, [1, 2, 3, 4], (d) => d.slice(0, 7))).toEqual([3, 4]);
  });
  it("uses the live price as the in-progress bar on every frame", () => {
    const completed = barsFromCloses(walk(300, 3, 100), "2025-01-02");
    const session = "2026-03-03";
    const { frames } = multiTimeframe({ completed, price: 150, session });
    expect(frames["1Day"]!.close).toBe(150);
    expect(frames["1Week"]!.close).toBe(150);
    expect(frames["1Month"]!.close).toBe(150);
    expect(frames["1Hour"]).toBeNull();
    expect(frames["1Day"]!.bars).toBe(301);
  });
  it("replaces the in-progress hourly close, appends after a finished one", () => {
    const completed = barsFromCloses(walk(60, 4, 100), "2025-01-02");
    const hourly: Bar[] = Array.from({ length: 30 }, (_, i) => ({ t: `2026-03-02T${String(10 + (i % 6)).padStart(2, "0")}:00:00Z`, o: 1, h: 2, l: 0.5, c: 1 + i * 0.01, v: 10 }));
    const lastT = hourly[hourly.length - 1].t;
    const during = multiTimeframe({ completed, price: 9, session: "2026-03-03", hourly, priceTime: new Date(Date.parse(lastT) + 600_000).toISOString() });
    expect(during.frames["1Hour"]!.bars).toBe(30);
    expect(during.frames["1Hour"]!.close).toBe(9);
    const later = multiTimeframe({ completed, price: 9, session: "2026-03-03", hourly, priceTime: new Date(Date.parse(lastT) + 2 * 3_600_000).toISOString() });
    expect(later.frames["1Hour"]!.bars).toBe(31);
  });
});

const bar = (t: string, o: number, h: number, l: number, c: number, v: number): Bar => ({ t, o, h, l, c, v });

describe("flow and profile", () => {
  it("splits volume by bar direction and reports the lean", () => {
    const completed = barsFromCloses(Array.from({ length: 30 }, (_, i) => 100 + i), "2026-01-02");
    const intraday = [
      bar("2026-03-03T15:00:00Z", 10, 11, 10, 11, 300),
      bar("2026-03-03T15:05:00Z", 11, 11, 10, 10, 100),
      bar("2026-03-03T15:10:00Z", 10, 10, 10, 10, 100),
    ];
    const r = flowAndProfile({ completed, intraday, session: "2026-03-03", price: 10.5 });
    expect(r.flow.today!.up_pct).toBe(60);
    expect(r.flow.today!.down_pct).toBe(20);
    expect(r.flow.today!.net_pct).toBe(40);
    expect(r.flow.today!.lean).toBe("up");
    expect(r.flow.daily_20!.up_pct).toBe(100);
  });
  it("degrades with a note when no intraday bars exist", () => {
    const completed = barsFromCloses(walk(40, 2, 100), "2026-01-02");
    const r = flowAndProfile({ completed, intraday: null, session: "2026-03-03", price: 100 });
    expect(r.flow.today).toBeNull();
    expect(r.volume_profile).toBeNull();
    expect(r.notes.length).toBe(1);
  });
  it("profile finds the heavy bin and splits volume around the price", () => {
    const bars = [bar("a", 10, 10.2, 9.8, 10, 1000), bar("b", 10, 10.2, 9.8, 10, 1000), bar("c", 12, 12.2, 11.8, 12, 100), bar("d", 8, 8.2, 7.8, 8, 100)];
    const p = volumeProfile(bars, 11, 1)!;
    expect(p.poc).toBeGreaterThan(9.5);
    expect(p.poc).toBeLessThan(10.5);
    expect(p.volume_below_price_pct + p.volume_above_price_pct).toBeCloseTo(100, 1);
    expect(p.volume_below_price_pct).toBeGreaterThan(90);
    expect(p.heaviest_above!.price).toBeGreaterThan(11);
    expect(p.value_area_low).toBeLessThanOrEqual(p.poc);
    expect(p.value_area_high).toBeGreaterThanOrEqual(p.poc);
  });
});

describe("bookBlock", () => {
  it("computes imbalance, microprice and lean", () => {
    const { book } = bookBlock({ bid: 99.9, ask: 100.1, bidSize: 30, askSize: 10, t: "2026-03-03T15:00:00Z" }, "2026-03-03T15:00:05Z", "iex");
    expect(book!.imbalance).toBe(0.5);
    expect(book!.lean).toBe("bid");
    expect(book!.stale).toBe(false);
    expect(book!.mid).toBe(100);
    expect(book!.microprice).toBeCloseTo(100.05, 4);
    expect(book!.spread_bps).toBe(20);
    expect(book!.quote_age_s).toBe(5);
    expect(book!.scope).toMatch(/IEX/);
  });
  it("withholds the lean for an old or very wide quote", () => {
    const old = bookBlock({ bid: 99.9, ask: 100.1, bidSize: 30, askSize: 10, t: "2026-03-03T14:00:00Z" }, "2026-03-03T15:00:00Z", "iex");
    expect(old.book!.stale).toBe(true);
    expect(old.book!.lean).toBeNull();
    expect(old.notes[0]).toMatch(/stale/);
    const wide = bookBlock({ bid: 90, ask: 110, bidSize: 30, askSize: 10, t: "2026-03-03T15:00:00Z" }, "2026-03-03T15:00:01Z", "iex");
    expect(wide.book!.stale).toBe(true);
  });
  it("refuses empty or crossed quotes", () => {
    expect(bookBlock({ bid: 0, ask: 0, bidSize: 0, askSize: 0, t: "x" }, null, "iex").book).toBeNull();
    expect(bookBlock({ bid: 101, ask: 100, bidSize: 1, askSize: 1, t: "x" }, null, "iex").book).toBeNull();
    expect(bookBlock(null, null, "iex").notes[0]).toMatch(/no quote/);
  });
});

describe("snapshot extras", () => {
  const closes = walk(320, 11, 100);
  const bars = barsFromCloses(closes, "2025-06-02");
  const lastDay = bars[bars.length - 1].t.slice(0, 10);
  const next = new Date(`${lastDay}T00:00:00Z`);
  do next.setUTCDate(next.getUTCDate() + 1); while ([0, 6].includes(next.getUTCDay()));
  const session = next.toISOString().slice(0, 10);

  it("leaves the default payload unchanged and the verdict untouched by extras", async () => {
    const md = new FakeData({ NVDA: bars }, { NVDA: { price: 130, t: `${session}T15:00:00Z` } });
    const plain = await snapshot(md, "NVDA");
    expect(plain.extras).toBeUndefined();
    md.intraday["NVDA|5Min"] = [bar(`${session}T15:00:00Z`, 129, 131, 128, 130, 500)];
    md.quotes.NVDA = { bid: 129.9, ask: 130.1, bidSize: 5, askSize: 5, t: `${session}T15:00:00Z` };
    const withX = await snapshot(md, "NVDA", { include: parseInclude("all") });
    expect(withX.extras!.requested.sort()).toEqual(["book", "flow", "timeframes"]);
    expect(withX.extras!.multi_timeframe!["1Day"]!.close).toBe(130);
    expect(withX.extras!.book!.lean).toBe("balanced");
    const { extras, ...rest } = withX;
    const { extras: _e, ...plainRest } = plain as any;
    expect(rest).toEqual(plainRest);
  });
  it("one failing part adds a note and does not fail the response", async () => {
    const md = new FakeData({ NVDA: bars }, { NVDA: { price: 130, t: `${session}T15:00:00Z` } });
    md.latestQuote = async () => { throw new Error("boom"); };
    const s = await snapshot(md, "NVDA", { include: parseInclude("book,timeframes") });
    expect(s.extras!.book).toBeNull();
    expect(s.extras!.notes.some((n) => n.startsWith("book: quote: unavailable"))).toBe(true);
    expect(s.extras!.multi_timeframe!["1Week"]).not.toBeNull();
  });
  it("as_of skips the live-only parts with notes", async () => {
    const md = new FakeData({ NVDA: bars });
    const s = await snapshot(md, "NVDA", { asOf: lastDay, include: parseInclude("all") });
    expect(s.extras!.book).toBeUndefined();
    expect(s.extras!.notes.some((n) => n.includes("live-only"))).toBe(true);
    expect(s.extras!.multi_timeframe!["1Day"]!.close).toBeCloseTo(bars[bars.length - 1].c, 3);
  });
});
