import { contiguous, spyIndexOf } from "./contiguity.ts";
import { day } from "./indicators.ts";
import { closesOf, DEFAULT_REPLAY, replayTicker } from "./replay.ts";
import { sampleDatesOf, studyTickerDetailed } from "./study.ts";
import { barsFromCloses, walk } from "./test-helpers.ts";

describe("contiguity", () => {
  const len = 700;
  const spyBars = barsFromCloses(walk(len, 99, 400, 0.0004, 0.01), "2019-01-02");
  const spyIdx = spyIndexOf(spyBars);
  const spy = closesOf(spyBars);

  // A reused ticker: the old company trades for 250 sessions, the new one starts 300 sessions later, at a far higher price.
  const old = spyBars.slice(0, 250).map((b, i) => ({ ...b, o: 50 + i * 0.05, h: 51 + i * 0.05, l: 49 + i * 0.05, c: 50 + i * 0.05 }));
  const young = spyBars.slice(550).map((b, i) => ({ ...b, o: 200 + i * 0.05, h: 201 + i * 0.05, l: 199 + i * 0.05, c: 200 + i * 0.05 }));
  const glued = [...old, ...young];
  const dates = glued.map(day);

  it("detects a gap between two bars that the index arithmetic treats as adjacent", () => {
    expect(contiguous(dates, 0, 100, spyIdx)).toBe(true);
    expect(contiguous(dates, 240, 260, spyIdx)).toBe(false); // old company's last bars to the new company's first
    expect(contiguous(dates, 260, 390, spyIdx)).toBe(true);
    expect(contiguous(["1999-01-04", "2019-01-02"], 0, 1, spyIdx)).toBe(false); // a date SPY never had
  });

  it("without the rule the gap produces a fake jump; with it no decision straddles the gap", () => {
    const sd = sampleDatesOf(spyBars);
    const inp = { spy, sector: null, vix: null, sampleDates: sd, capBps: 150 as number | null, testFrom: "2022-01-01" };
    // The rule is switched off by giving every date its own consecutive index, as the old code implicitly assumed.
    const naiveIdx = new Map(dates.map((d, i) => [d, i] as const));
    const naive = studyTickerDetailed("REUSED", glued, { ...inp, spyIndex: naiveIdx });
    const worstNaive = Math.max(...naive.recs.map((r) => Math.max(...Array.from(r.pD5.values).map(Math.abs).filter(Number.isFinite))));
    expect(worstNaive).toBeGreaterThan(2); // a +300% "day": the old company's price to the new one's

    const fixed = studyTickerDetailed("REUSED", glued, { ...inp, spyIndex: spyIdx });
    expect(fixed.dropped_gap).toBeGreaterThan(0);
    const worstFixed = Math.max(0, ...fixed.recs.map((r) => Math.max(...Array.from(r.pD5.values).map(Math.abs).filter(Number.isFinite))));
    expect(worstFixed).toBeLessThan(0.5);
    // Every surviving decision has 60 contiguous sessions ahead and behind.
    const idx = new Map(dates.map((d, i) => [d, i] as const));
    for (const r of fixed.recs) {
      const t = idx.get(r.date)!;
      expect(contiguous(dates, t, t + 60, spyIdx)).toBe(true);
    }
  });

  it("the replay applies the same rule when given the SPY index", () => {
    const naive = replayTicker(glued, spy, DEFAULT_REPLAY, { spyIndex: new Map(dates.map((d, i) => [d, i] as const)) });
    const fixed = replayTicker(glued, spy, DEFAULT_REPLAY, { spyIndex: spyIdx });
    expect(Math.max(...naive.map((o) => Math.abs(o.r_now)))).toBeGreaterThan(2);
    expect(Math.max(...fixed.map((o) => Math.abs(o.r_now)))).toBeLessThan(1);
    expect(fixed.length).toBeLessThan(naive.length);
  });
});
