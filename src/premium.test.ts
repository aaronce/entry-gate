import { computeAnchors, DEFAULT_PARAMS, evaluate, fairCeiling, MIN_BARS, PARAMS_VERSION, scoreAt } from "./premium.ts";
import { barsFromCloses, flatThenRally, walk } from "./test-helpers.ts";

describe("premium indicator", () => {
  it("score is non-decreasing in price (what makes the ceiling bisection valid)", () => {
    for (const seed of [1, 2, 3, 4, 5]) {
      const a = computeAnchors(barsFromCloses(walk(200, seed)));
      let prev = -1;
      for (let p = a.last_close * 0.7; p <= a.last_close * 1.3; p += a.last_close * 0.005) {
        const s = scoreAt(p, a);
        expect(s).toBeGreaterThanOrEqual(prev - 1e-9);
        prev = s;
      }
    }
  });

  it("a sharp rally after a range reads PREMIUM with a zone below the price", () => {
    const bars = barsFromCloses(flatThenRally(120, 10, 0.18));
    const price = bars.at(-1)!.c * 1.01;
    const ev = evaluate(bars, price);
    expect(ev.verdict).toBe("PREMIUM");
    expect(ev.premium).toBe(true);
    expect(ev.good_time_to_buy).toBe(false);
    expect(ev.entry_zone.high).toBeLessThan(price);
    expect(ev.entry_zone.low).toBeLessThan(ev.entry_zone.high);
    expect(ev.entry_zone.premium_pct).toBeGreaterThan(0);
    expect(ev.summary).toMatch(/^PREMIUM/);
  });

  it("the zone top is the tight fair ceiling: FAIR at it, not FAIR a little above", () => {
    const bars = barsFromCloses(flatThenRally(120, 10, 0.18));
    const a = computeAnchors(bars);
    const p = bars.at(-1)!.c;
    const ceiling = fairCeiling(p, a);
    expect(scoreAt(ceiling, a)).toBeLessThan(DEFAULT_PARAMS.fairBelow);
    expect(scoreAt(ceiling + a.atr14 * 0.01, a)).toBeGreaterThanOrEqual(DEFAULT_PARAMS.fairBelow - 1e-6);
  });

  it("the zone never reaches below SMA50 when SMA50 sits under the ceiling", () => {
    const bars = barsFromCloses(flatThenRally(120, 10, 0.18));
    const ev = evaluate(bars, bars.at(-1)!.c);
    if (ev.levels.sma50 < ev.entry_zone.high) expect(ev.entry_zone.low).toBeGreaterThanOrEqual(Math.floor(ev.levels.sma50 * 100) / 100 - 0.01);
  });

  it("a stock that has sold off reads FAIR and its zone top is the price", () => {
    const closes = walk(120, 3, 100, 0, 0.01);
    const last = closes.at(-1)!;
    for (let i = 1; i <= 10; i++) closes.push(last * (1 - 0.01 * i));
    const bars = barsFromCloses(closes);
    const price = bars.at(-1)!.c * 0.99;
    const ev = evaluate(bars, price);
    expect(ev.verdict).toBe("FAIR");
    expect(ev.good_time_to_buy).toBe(true);
    expect(ev.entry_zone.high).toBe(Math.floor(price * 100) / 100);
    expect(ev.entry_zone.premium_pct).toBe(0);
  });

  it("STRETCHED sits between the cut-offs", () => {
    const bars = barsFromCloses(flatThenRally(120, 10, 0.18));
    const a = computeAnchors(bars);
    const ceiling = fairCeiling(bars.at(-1)!.c, a);
    // walk up from the ceiling until the verdict changes; the first non-FAIR price must be STRETCHED, not PREMIUM
    let p = ceiling + 0.01;
    while (scoreAt(p, a) < DEFAULT_PARAMS.fairBelow) p += 0.01;
    expect(evaluate(bars, p).verdict).toBe("STRETCHED");
  });

  it("refuses too little history and non-positive prices", () => {
    const bars = barsFromCloses(walk(MIN_BARS - 1, 1));
    expect(() => evaluate(bars, 100)).toThrow(/at least/);
    expect(() => evaluate(barsFromCloses(walk(100, 1)), 0)).toThrow(/positive/);
  });

  it("v1 weights: each moving-average component weighs less than every other component", () => {
    const c = DEFAULT_PARAMS.components;
    const ma = Math.max(c.ext_ema20_atr.weight, c.ext_sma50_atr.weight);
    for (const k of ["rsi14", "z20", "run5_atr"] as const) expect(c[k].weight).toBeGreaterThan(ma);
    expect(Object.values(c).reduce((a, x) => a + x.weight, 0)).toBeCloseTo(1, 12);
    expect(PARAMS_VERSION).toBe("v1-uncalibrated");
  });
});
