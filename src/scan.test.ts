import { describe, expect, it } from "vitest";
import { adx, aroonOsc, cmf, ichimokuPos, macdHist, scanBuy, scanIndicators, supertrendDir } from "./scan.ts";
import { fisherExact, spearman, summariseScan } from "./scan-stats.ts";
import { barsFromCloses } from "./test-helpers.ts";

const up = barsFromCloses(Array.from({ length: 320 }, (_, i) => 100 + i * 0.5 + Math.sin(i / 3)), "2025-01-02");
const down = barsFromCloses(Array.from({ length: 320 }, (_, i) => 300 - i * 0.5 + Math.sin(i / 3)), "2025-01-02");
const spyUp = barsFromCloses(Array.from({ length: 320 }, (_, i) => 400 + i * 0.1), "2025-01-02");

describe("indicators", () => {
  it("read bullish on a steady uptrend and bearish on a steady downtrend", () => {
    const uc = up.map((b) => b.c), dc = down.map((b) => b.c);
    expect(macdHist(uc)).toBeGreaterThan(-1);
    expect(adx(up).plus).toBeGreaterThan(adx(up).minus);
    expect(adx(down).minus).toBeGreaterThan(adx(down).plus);
    expect(aroonOsc(up)).toBeGreaterThan(0);
    expect(aroonOsc(down)).toBeLessThan(0);
    expect(ichimokuPos(up)).toBe(1);
    expect(ichimokuPos(down)).toBe(-1);
    expect(supertrendDir(up)).toBe(1);
    expect(supertrendDir(down)).toBe(-1);
    expect(Number.isFinite(cmf(up))).toBe(true);
  });
  it("flags more bearish rules on the downtrend than on the uptrend", () => {
    const f = (b: typeof up) => Object.values(scanIndicators(b, spyUp)).filter((r) => r.bearish).length;
    expect(f(down)).toBeGreaterThan(f(up) + 8);
  });
  it("never changes a value when later bars are appended (no look-ahead)", () => {
    const cut = 280;
    const a = scanIndicators(up.slice(0, cut + 1), spyUp);
    const bScan = scanBuy({ ticker: "X", date: up[cut].t.slice(0, 10) }, up, spyUp)!;
    for (const k of Object.keys(a)) expect(bScan.indicators[k].value).toBeCloseTo(a[k].value, 9);
  });
});

describe("stats", () => {
  it("fisher exact matches a known table", () => {
    expect(fisherExact(3, 1, 1, 3)).toBeCloseTo(0.4857, 3);
    expect(fisherExact(5, 5, 5, 5)).toBe(1);
  });
  it("spearman is 1 for a monotone relation", () => {
    expect(spearman([1, 2, 3, 4, 5, 6], [10, 20, 30, 40, 50, 60]).rho).toBeCloseTo(1, 9);
    expect(spearman([1, 2, 3, 4, 5, 6], [6, 5, 4, 3, 2, 1]).rho).toBeCloseTo(-1, 9);
  });
  it("summarise splits losers and winners and applies a Bonferroni bar", () => {
    const buys = [{ ticker: "UP", date: up[290].t.slice(0, 10) }, { ticker: "DN", date: down[290].t.slice(0, 10) }];
    const scans = buys.map((b, i) => scanBuy(b, i ? down : up, spyUp)!);
    expect(scans.every(Boolean)).toBe(true);
    const s = summariseScan(scans.concat(scans, scans, scans, scans, scans), "now");
    expect(s.buys).toBe(12);
    expect(s.bonferroni_p).toBeLessThan(0.002);
    expect(s.per_loser.every((l) => l.excess !== null)).toBe(true);
  });
});
