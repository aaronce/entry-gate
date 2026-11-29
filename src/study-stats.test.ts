import { famaMacBeth, nwMean, ols, quantile, solveLinear, zscore } from "./study-stats.ts";
import { rng } from "./test-helpers.ts";

describe("least squares", () => {
  it("solves a linear system and flags a singular one", () => {
    expect(solveLinear([[2, 1], [1, 3]], [5, 10])!.map((x) => Math.round(x * 1e9) / 1e9)).toEqual([1, 3]);
    expect(solveLinear([[1, 2], [2, 4]], [1, 2])).toBeNull();
  });

  it("ols recovers an exact line and multiple slopes", () => {
    const X = [[1, 0], [2, 1], [3, 0], [4, 2], [5, 1], [6, 3]];
    const y = X.map(([a, b]) => 0.5 + 2 * a - 3 * b);
    const beta = ols(X, y)!;
    [0.5, 2, -3].forEach((v, i) => expect(beta[i]).toBeCloseTo(v, 8));
    expect(ols([[1], [2]], [1, 2])).toBeNull(); // too few rows
  });
});

describe("Newey-West mean", () => {
  it("matches the plain SE for i.i.d. data and corrects a smoothed series", () => {
    const r = rng(5);
    const iid = Array.from({ length: 1500 }, () => r() - 0.5 + 0.02);
    const smooth = iid.map((_, i) => iid.slice(Math.max(0, i - 9), i + 1).reduce((a, b) => a + b, 0) / Math.min(10, i + 1));
    // The naive SE (lag 0) of the smoothed series is far too small; Newey-West restores about the i.i.d. level
    // (a moving average of i.i.d. noise has the same long-run variance as the noise).
    expect(nwMean(smooth, 12).se).toBeGreaterThan(nwMean(smooth, 0).se * 2);
    expect(nwMean(smooth, 12).se / nwMean(iid, 12).se).toBeGreaterThan(0.7);
    expect(nwMean(smooth, 12).se / nwMean(iid, 12).se).toBeLessThan(1.4);
    expect(Math.abs(nwMean(iid, 12).t! - nwMean(iid, 0).t!)).toBeLessThan(0.5);
  });
});

describe("Fama-MacBeth", () => {
  it("recovers a planted slope per 1 sd, and a null regressor gets none", () => {
    const r = rng(11);
    const rows: { date: string; y: number; x: number[] }[] = [];
    for (let d = 0; d < 80; d++) {
      const date = `2024-${String(1 + Math.floor(d / 28)).padStart(2, "0")}-${String((d % 28) + 1).padStart(2, "0")}`;
      for (let i = 0; i < 120; i++) {
        const a = (r() - 0.5) * 4;
        const b = (r() - 0.5) * 4;
        rows.push({ date, y: 0.5 * a + (r() - 0.5) * 0.2, x: [a, b] });
      }
    }
    const fm = famaMacBeth(rows, ["a", "b"]);
    expect(fm.n_dates).toBe(80);
    const sdA = Math.sqrt(16 / 12); // sd of a uniform(-2, 2)
    expect(fm.slopes[0].mean).toBeCloseTo(0.5 * sdA, 1);
    expect(fm.slopes[0].t!).toBeGreaterThan(20);
    expect(Math.abs(fm.slopes[1].t!)).toBeLessThan(3);
    expect(fm.mean_r2!).toBeGreaterThan(0.8);
  });

  it("skips thin dates and non-finite rows", () => {
    const rows = [
      ...Array.from({ length: 40 }, (_, i) => ({ date: "2024-01-02", y: i, x: [i % 7] })),
      ...Array.from({ length: 5 }, (_, i) => ({ date: "2024-01-03", y: i, x: [i] })),
      { date: "2024-01-02", y: NaN, x: [1] },
    ];
    expect(famaMacBeth(rows, ["x"], { minRows: 30 }).n_dates).toBe(1);
  });
});

describe("helpers", () => {
  it("zscore and quantile", () => {
    expect(zscore([1, 2, 3]).map((x) => Math.round(x * 1e6) / 1e6)).toEqual([-1.224745, 0, 1.224745]);
    expect(zscore([4, 4, 4])).toEqual([0, 0, 0]);
    expect(quantile([5, 1, 3, 2, 4, NaN], 0.5)).toBe(3);
    expect(quantile([], 0.5)).toBeNull();
  });
});
