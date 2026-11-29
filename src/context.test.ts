import { computeContext, earningsContext, heatFeatures, isMonthEnd } from "./context.ts";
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

describe("S-A features", () => {
  const closes = Array.from({ length: 300 }, (_, i) => 100 + i * 0.1);
  const bars = barsFromCloses(closes);

  it("mad is the 21-day over the 200-day average of completed closes", () => {
    const f = heatFeatures(bars, 140, 2, null);
    const m21 = closes.slice(-21).reduce((a, b) => a + b, 0) / 21;
    const m200 = closes.slice(-200).reduce((a, b) => a + b, 0) / 200;
    expect(f.mad).toBeCloseTo(m21 / m200, 4);
    expect(f.mad!).toBeGreaterThan(1); // a steady uptrend
  });

  it("returns and distance from the high", () => {
    const f = heatFeatures(bars, 135, 2, null);
    expect(f.ret21_pct).toBeCloseTo((135 / closes.at(-21)! - 1) * 100, 3);
    expect(f.ret_2_6m_pct).toBeCloseTo((closes.at(-21)! / closes.at(-126)! - 1) * 100, 3);
    expect(f.dist_high_252_pct).toBeCloseTo((135 / closes.at(-1)! - 1) * 100, 3); // the last completed close is the high
  });

  it("burst_net_atr nets the sector return and scales by ATR; null without a sector", () => {
    const f = heatFeatures(bars, 130, 2, 0.01);
    const back5 = closes.at(-5)!;
    expect(f.burst_net_atr).toBeCloseTo(((130 - back5) - 0.01 * back5) / 2, 3);
    expect(heatFeatures(bars, 130, 2, null).burst_net_atr).toBeNull();
  });

  it("short histories give nulls, not errors", () => {
    const f = heatFeatures(bars.slice(0, 30), 103, 2, null);
    expect(f.mad).toBeNull();
    expect(f.ret_2_6m_pct).toBeNull();
    expect(f.dist_high_252_pct).toBeNull();
    expect(f.ret21_pct).not.toBeNull();
    expect(f.dollar_volume_20d).toBeGreaterThan(0);
  });

  it("month_end: within the last 3 weekdays of the month", () => {
    expect(isMonthEnd("2026-11-30")).toBe(true); // Mon, the last weekday of Nov 2026
    expect(isMonthEnd("2026-11-26")).toBe(true); // Thu: Thu, Fri, Mon left
    expect(isMonthEnd("2026-11-25")).toBe(false);
    expect(isMonthEnd("2026-10-29")).toBe(true); // Thu: Thu, Fri left (Oct 31 is a Saturday)
    expect(isMonthEnd("2026-10-27")).toBe(false); // Tue: Tue, Wed, Thu, Fri left = 4
  });

  it("the live context carries the features and the month-end flag", () => {
    const c = computeContext(bars.slice(0, -1), bars.at(-1)!.c, 2, { session: day(bars.at(-1)!) });
    expect(c.features.mad).not.toBeNull();
    expect(typeof c.month_end).toBe("boolean");
  });
});

