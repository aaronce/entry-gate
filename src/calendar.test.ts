import { dailySeries, dailyStat, deflatedSharpe, hurdleP, normCdf, tQuantile, tRequired } from "./calendar.ts";
import { rng } from "./test-helpers.ts";
import { tHurdle } from "./variants.ts";

describe("calendar-time series", () => {
  it("averages overlapping decision paths per calendar day", () => {
    const dates = ["d1", "d2", "d3", "d4"];
    const s = dailySeries([
      { dates, offset: 0, values: new Float32Array([0.01, 0.02]) },
      { dates, offset: 1, values: new Float32Array([0.04, 0.06]) },
    ]);
    expect(s.dates).toEqual(["d1", "d2", "d3"]);
    expect(s.values.map((v) => Math.round(v * 1e4))).toEqual([100, 300, 600]);
  });

  it("White t on i.i.d. data, Newey-West SE larger when the series is autocorrelated", () => {
    const r = rng(3);
    const iid = Array.from({ length: 2000 }, () => (r() - 0.5) * 0.02 + 0.0005);
    const s = dailyStat(iid);
    expect(s.n_days).toBe(2000);
    expect(Math.abs(s.t_nw! - s.t_white!)).toBeLessThan(0.6);
    // Smooth the noise (moving average of 5): strong positive autocorrelation.
    const ar = iid.map((_, i) => iid.slice(Math.max(0, i - 4), i + 1).reduce((a, b) => a + b, 0) / Math.min(5, i + 1));
    const a = dailyStat(ar);
    expect(a.se_nw_bps_day!).toBeGreaterThan(a.se_white_bps_day! * 1.5);
    // The MDE is the promotion hurdle times the SE; the hurdle grows with every registered arm (variants.ts).
    expect(a.mde_bps_day).toBeCloseTo(tHurdle() * a.se_nw_bps_day!, 0);
  });

  it("degenerate inputs", () => {
    expect(dailyStat([]).mean_bps_day).toBeNull();
    expect(dailyStat([0.01, 0.01, 0.01]).t_nw).toBeNull(); // zero variance
  });
});

describe("distributions and the hurdle as a p-value (E2)", () => {
  it("normal CDF and Student-t quantiles", () => {
    expect(normCdf(1.959964)).toBeCloseTo(0.975, 5);
    expect(normCdf(-3)).toBeCloseTo(0.00135, 5);
    expect(tQuantile(0.975, 10)).toBeCloseTo(2.228, 2);
    expect(tQuantile(0.975, 30)).toBeCloseTo(2.042, 2);
    expect(tQuantile(0.995, 20)).toBeCloseTo(2.845, 2);
  });

  it("t = 3 stands for p ~ 0.0027; with 14 degrees of freedom the same p needs t ~ 3.6-3.7", () => {
    expect(hurdleP(3)).toBeCloseTo(0.0027, 4);
    const t14 = tRequired(14, 3);
    expect(t14).toBeGreaterThan(3.55);
    expect(t14).toBeLessThan(3.8);
    expect(tRequired(500, 3)).toBeCloseTo(3.0, 1);
  });
});

describe("deflated Sharpe (E3)", () => {
  it("falls with more trials and rises with a higher Sharpe", () => {
    const base = deflatedSharpe(0.05, 1250, 0, 3, 10);
    expect(deflatedSharpe(0.05, 1250, 0, 3, 100)).toBeLessThan(base);
    expect(deflatedSharpe(0.08, 1250, 0, 3, 10)).toBeGreaterThan(base);
    expect(deflatedSharpe(0, 1250, 0, 3, 10)).toBeLessThan(0.5); // zero skill never looks real
  });

  it("negative skew and fat tails deflate it", () => {
    expect(deflatedSharpe(0.05, 1250, -3, 10, 10)).toBeLessThan(deflatedSharpe(0.05, 1250, 0, 3, 10));
  });
});
