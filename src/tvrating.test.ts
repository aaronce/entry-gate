import { describe, expect, it } from "vitest";
import { ratingWord, tvSeries, MA_NAMES, OSC_NAMES } from "./tvrating.ts";
import { signalsAtM, packSeries } from "./signals.ts";
import { barsFromCloses, walk } from "./test-helpers.ts";

describe("tradingview replica", () => {
  const closes = walk(400, 7);
  const bars = barsFromCloses(closes);
  it("is causal: appending bars never changes an earlier value or vote", () => {
    const a = tvSeries(bars.slice(0, 330)), b = tvSeries(bars);
    for (const k of [...OSC_NAMES, ...MA_NAMES]) for (const i of [260, 300, 329]) {
      expect(b.votes[k][i]).toBe(a.votes[k][i]);
      if (Number.isFinite(a.values[k][i])) expect(b.values[k][i]).toBeCloseTo(a.values[k][i], 8);
    }
    expect(b.sum[329]).toBeCloseTo(a.sum[329], 12);
  });
  it("moving-average votes follow price versus the average; a steady uptrend rates buy on moving averages", () => {
    const up = barsFromCloses(Array.from({ length: 320 }, (_, i) => 50 + i * 0.5));
    const s = tvSeries(up);
    expect(s.ma[319]).toBeGreaterThan(0.5);
    const dn = tvSeries(barsFromCloses(Array.from({ length: 320 }, (_, i) => 300 - i * 0.5)));
    expect(dn.ma[319]).toBeLessThan(-0.5);
  });
  it("rating words use TradingView thresholds", () => {
    expect([0.6, 0.2, 0, -0.2, -0.6].map(ratingWord)).toEqual(["Strong buy", "Buy", "Neutral", "Sell", "Strong sell"]);
    expect(ratingWord(-14 / 26)).toBe("Strong sell");
  });
  it("suite signals are NaN before warm-up and finite after", () => {
    const pack = packSeries(bars, bars.map((b) => b.c), null);
    expect(Number.isNaN(signalsAtM(pack, 100).tv_sum)).toBe(true);
    expect(Number.isFinite(signalsAtM(pack, 320).tv_sum_chg5)).toBe(true);
  });
});
