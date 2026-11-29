import { computeContext, earningsContext } from "./context.ts";
import { day, type Bar } from "./indicators.ts";
import { barsFromCloses, walk } from "./test-helpers.ts";

const bench = (bars: Bar[], symbol: string, mult = 1) => ({
  symbol, bars: bars.map((b) => ({ ...b, c: b.c * mult })), price: null as number | null,
});

describe("computeContext", () => {
  const all = barsFromCloses(walk(300, 5));
  const completed = all.slice(0, -1);
  const session = day(all.at(-1)!);
  const p = all.at(-1)!.c;

  it("5-day return, net of SPY and sector, from the same start date", () => {
    const spy = { ...bench(all, "SPY"), price: completed.at(-5)!.c * 1.01 }; // SPY +1% on the same basis
    const xlk = { ...bench(all, "XLK"), price: completed.at(-5)!.c * 1.03 };
    const c = computeContext(completed, p, 2, { session, spy, sector: xlk });
    const r5 = p / completed.at(-5)!.c - 1;
    expect(c.ret5_pct).toBeCloseTo(r5 * 100, 2);
    expect(c.spy_ret5_pct).toBeCloseTo(1, 2);
    expect(c.ret5_ex_spy_pct).toBeCloseTo((r5 - 0.01) * 100, 2);
    expect(c.ret5_ex_sector_pct).toBeCloseTo((r5 - 0.03) * 100, 2);
    expect(c.sector_etf).toBe("XLK");
  });

  it("max one-day return includes the judged session; volume ratio needs 250 sessions", () => {
    const c = computeContext(completed, completed.at(-1)!.c * 1.2, 2, { session });
    expect(c.max_ret_21d_pct).toBeCloseTo(20, 3);
    expect(c.volume_ratio_20_250).toBe(1); // synthetic volume is constant
    const short = computeContext(completed.slice(-100), p, 2, { session });
    expect(short.volume_ratio_20_250).toBeNull();
    expect(short.notes.join()).toMatch(/250/);
  });

  it("missing benchmark prices leave the relative fields null with a note", () => {
    const c = computeContext(completed, p, 2, { session, spy: bench(all, "SPY") });
    expect(c.spy_ret5_pct).toBeNull();
    expect(c.notes.join()).toMatch(/SPY/);
  });
});

describe("earningsContext", () => {
  // Gap of +5 at index 10 open (after close on index 9's date).
  const closes = Array.from({ length: 20 }, (_, i) => 100 + i * 0.1);
  const bars = barsFromCloses(closes);
  bars[10] = { ...bars[10], o: bars[9].c + 5 };
  const session = day(bars[19]);

  it("amc reacts at the next session's open", () => {
    const e = earningsContext(bars, session, 2, { date: day(bars[9]), hour: "amc" });
    expect(e.reaction_date).toBe(day(bars[10]));
    expect(e.gap_atr).toBeCloseTo(2.5, 6);
    expect(e.sessions_since).toBe(9);
  });

  it("bmo reacts the same day; unknown timing picks the larger gap", () => {
    expect(earningsContext(bars, session, 2, { date: day(bars[10]), hour: "bmo" }).reaction_date).toBe(day(bars[10]));
    expect(earningsContext(bars, session, 2, { date: day(bars[9]) }).reaction_date).toBe(day(bars[10]));
  });

  it("an announcement that has not traded yet has no reaction", () => {
    const e = earningsContext(bars, session, 2, { date: "2099-01-02", hour: "bmo" });
    expect(e.reaction_date).toBeNull();
    expect(e.sessions_since).toBeNull();
  });
});
