import { describe, expect, it } from "vitest";
import { MIN_PEERS, parseSubIndustry, themeIndices } from "./theme.ts";
import { SIGNAL_NAMES_J, packSeries, signalsAtJ } from "./signals.ts";
import { barsFromCloses, walk } from "./test-helpers.ts";
import { day } from "./indicators.ts";

const mk = (seed: number, n = 60) => barsFromCloses(walk(n, seed, 100, 0.0004, 0.015), "2024-01-02");

describe("theme baskets", () => {
  it("parses sub-industries from the constituents file", () => {
    const m = parseSubIndustry({ members: [{ ticker: "nvda", sub_industry: "Semiconductors" }, { ticker: "BRK-B", sub_industry: "Multi-Sector Holdings" }, { ticker: "X" }] });
    expect(m.get("NVDA")).toBe("Semiconductors");
    expect(m.get("BRK.B")).toBe("Multi-Sector Holdings");
    expect(m.has("X")).toBe(false);
  });
  it("leaves the name itself out: changing its bars never moves its own basket, and moves its peers'", () => {
    const names = ["A", "B", "C", "D", "E"], bars = new Map(names.map((t, i) => [t, mk(i + 1)]));
    const sub = new Map(names.map((t) => [t, "S"] as const));
    const before = themeIndices(bars, sub);
    const altered = new Map(bars);
    altered.set("A", bars.get("A")!.map((b, i) => ({ ...b, c: b.c * (1 + 0.02 * i) })));
    const after = themeIndices(altered, sub);
    const d = day(bars.get("A")![40]);
    expect(after.get("A")!.get(d)).toBeCloseTo(before.get("A")!.get(d)!, 9);
    expect(after.get("B")!.get(d)).not.toBeCloseTo(before.get("B")!.get(d)!, 3);
  });
  it("equals the equal-weight mean of the peers' log returns", () => {
    const names = ["A", "B", "C", "D"], bars = new Map(names.map((t, i) => [t, mk(i + 10)]));
    const th = themeIndices(bars, new Map(names.map((t) => [t, "S"] as const))).get("A")!;
    const d0 = day(bars.get("B")![10]), d1 = day(bars.get("B")![11]);
    const lr = (t: string) => Math.log(bars.get(t)![11].c / bars.get(t)![10].c);
    expect(Math.log(th.get(d1)! / th.get(d0)!)).toBeCloseTo((lr("B") + lr("C") + lr("D")) / 3, 9);
  });
  it("skips a sub-industry with fewer than the minimum peers", () => {
    const bars = new Map([["A", mk(1)], ["B", mk(2)], ["C", mk(3)]]);
    expect(MIN_PEERS).toBe(3);
    expect(themeIndices(bars, new Map([["A", "S"], ["B", "S"], ["C", "S"]])).size).toBe(0);
  });
});

describe("S-J signals", () => {
  const stock = mk(7, 520), peers = mk(8, 520);
  it("are NaN without a basket and finite with one, and never change when later bars change", () => {
    const spy = mk(9, 520).map((b) => b.c);
    expect(Object.values(signalsAtJ(packSeries(stock, spy, null), 450)).every(Number.isNaN)).toBe(true);
    const s = signalsAtJ(packSeries(stock, spy, peers.map((b) => b.c)), 450);
    for (const n of SIGNAL_NAMES_J) expect(Number.isFinite(s[n]), n).toBe(true);
    const alt = peers.map((b, i) => (i > 450 ? b.c * 3 : b.c));
    const s2 = signalsAtJ(packSeries(stock, spy, alt), 450);
    for (const n of SIGNAL_NAMES_J) expect(s2[n]).toBeCloseTo(s[n], 9);
    expect(s.theme_ma_dist).toBeGreaterThan(0);
    expect(s.theme_corr_63).toBeLessThanOrEqual(1);
  });
});
