import { atr, ema, ramp, rsiWithNext, sma, wilderRsi, wilderRsiState, floorCents } from "./indicators.ts";
import { barsFromCloses, walk } from "./test-helpers.ts";

describe("indicators", () => {
  it("sma", () => {
    expect(sma([1, 2, 3, 4, 5], 3)).toEqual([NaN, NaN, 2, 3, 4]);
  });

  it("ema matches pandas ewm(adjust=False) seeded with x[0]", () => {
    const e = ema([1, 2, 3, 4], 3); // a = 0.5: 1, 1.5, 2.25, 3.125
    expect(e.slice(0, 2).every(Number.isNaN)).toBe(true);
    expect(e[2]).toBeCloseTo(2.25, 12);
    expect(e[3]).toBeCloseTo(3.125, 12);
  });

  it("wilder RSI: all gains -> 100, all losses -> 0, flat -> 50", () => {
    expect(wilderRsi(Array.from({ length: 20 }, (_, i) => 100 + i)).at(-1)).toBe(100);
    expect(wilderRsi(Array.from({ length: 20 }, (_, i) => 100 - i)).at(-1)).toBe(0);
    expect(wilderRsi(new Array(20).fill(100)).at(-1)).toBe(50);
  });

  it("rsiWithNext equals the RSI of the series with that close appended, and is monotone", () => {
    const c = walk(80, 7);
    const st = wilderRsiState(c)!;
    for (const p of [90, 100, 110, 120]) expect(rsiWithNext(st, p)).toBeCloseTo(wilderRsi([...c, p]).at(-1)!, 10);
    expect(rsiWithNext(st, 101)).toBeGreaterThanOrEqual(rsiWithNext(st, 100));
  });

  it("atr of constant-range bars equals the range", () => {
    const bars = barsFromCloses(new Array(30).fill(50), "2024-01-02", 1);
    expect(atr(bars, 14).at(-1)).toBeCloseTo(2, 12);
  });

  it("ramp and floorCents", () => {
    expect(ramp(0, 1, 3)).toBe(0);
    expect(ramp(2, 1, 3)).toBe(50);
    expect(ramp(9, 1, 3)).toBe(100);
    expect(floorCents(10.019)).toBe(10.01);
    expect(floorCents(10.1)).toBe(10.1);
  });
});
