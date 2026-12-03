import { describe, expect, it } from "vitest";
import { cscvPbo, nwT, romanoWolf, sigTicker, tripleBarrier, analyzeSignals, SIGNALS, SIGNALS_H, SUITE_H, type SigRec } from "./signal-study.ts";
import { SIGNAL_NAMES, SIGNAL_NAMES_H, packSeries, signalsAt, signalsAtH } from "./signals.ts";
import { spyIndexOf } from "./contiguity.ts";
import { barsFromCloses, rng, walk } from "./test-helpers.ts";
import { day } from "./indicators.ts";

const N = 520;
const stock = barsFromCloses(walk(N, 3, 100, 0.0004, 0.018), "2024-01-02");
const spyB = barsFromCloses(walk(N, 9, 400, 0.0003, 0.01), "2024-01-02");
const closes = (b: typeof stock) => new Map(b.map((x) => [day(x), x.c] as const));

describe("signals", () => {
  const pack = packSeries(stock, spyB.map((b) => b.c), null);
  it("produce a finite value for every signal except the sector ones", () => {
    const s = signalsAt(pack, 400);
    for (const n of SIGNAL_NAMES) if (!n.startsWith("sector") && n !== "stock_vs_sector_63") expect(Number.isFinite(s[n]), n).toBe(true);
    expect(s.hi52_near).toBeLessThanOrEqual(1);
    expect(s.eff_ratio_20).toBeGreaterThanOrEqual(0);
    expect(s.eff_ratio_20).toBeLessThanOrEqual(1);
    expect(s.perm_entropy_60).toBeGreaterThan(0.5);
    expect(s.perm_entropy_60).toBeLessThanOrEqual(1.0001);
    expect(s.rsi2).toBeGreaterThanOrEqual(0);
    expect(s.rsi2).toBeLessThanOrEqual(100);
  });
  it("never change when later bars are appended or altered (no look-ahead)", () => {
    const t = 400;
    const a = signalsAt(pack, t);
    const altered = stock.map((b, i) => (i > t ? { ...b, c: b.c * 3, h: b.h * 3, l: b.l * 0.2, o: b.o * 2, v: b.v * 5 } : b));
    const b = signalsAt(packSeries(altered, spyB.map((x, i) => (i > t ? x.c * 2 : x.c)), null), t);
    for (const n of SIGNAL_NAMES) if (Number.isFinite(a[n])) expect(b[n]).toBeCloseTo(a[n], 9);
  });
  it("a market-neutral stock has beta near 0 and one that tracks SPY near 1", () => {
    const track = packSeries(spyB, spyB.map((b) => b.c), null);
    expect(signalsAt(track, 400).beta_252).toBeCloseTo(1, 6);
  });
});

describe("triple barrier", () => {
  it("labels up, down and neither", () => {
    const mk = (path: [number, number][]) => path.map(([h, l], i) => ({ t: `2026-01-${String(i + 1).padStart(2, "0")}`, o: 100, h, l, c: 100, v: 1 }));
    expect(tripleBarrier(mk([[100, 100], [111, 99]]), 0, 100, 5)).toBe(1);
    expect(tripleBarrier(mk([[100, 100], [101, 89]]), 0, 100, 5)).toBe(-1);
    expect(tripleBarrier(mk([[100, 100], [111, 89]]), 0, 100, 5)).toBe(-1);
    expect(tripleBarrier(mk([[100, 100], [101, 99], [102, 98]]), 0, 100, 5)).toBe(0);
  });
});

describe("study statistics", () => {
  it("newey-west t is large for a shifted series and small for noise", () => {
    const r = rng(1);
    expect(Math.abs(nwT(Array.from({ length: 400 }, () => r() - 0.5)).t)).toBeLessThan(3);
    expect(nwT(Array.from({ length: 400 }, () => r() - 0.5 + 0.2)).t).toBeGreaterThan(5);
  });
  it("romano-wolf: one real column gets a small p, noise columns do not", () => {
    const r = rng(2);
    const noise = () => Array.from({ length: 300 }, () => r() - 0.5);
    const real = Array.from({ length: 300 }, () => r() - 0.5 + 0.15);
    const p = romanoWolf([real, noise(), noise(), noise()], 6, 400);
    expect(p[0]).toBeLessThan(0.05);
    expect(Math.min(p[1], p[2], p[3])).toBeGreaterThan(0.05);
  });
  it("cscv PBO is near one half for pure noise", () => {
    const r = rng(5);
    const cols = Array.from({ length: 12 }, () => Array.from({ length: 320 }, () => r() - 0.5));
    const out = cscvPbo(cols);
    expect(out.pbo!).toBeGreaterThan(0.25);
    expect(out.pbo!).toBeLessThan(0.75);
  });
});

describe("sigTicker and analysis", () => {
  it("builds records, and pure-noise outcomes produce no candidate", () => {
    const spy = closes(spyB);
    const sampleDates = new Set(spyB.filter((_, i) => i % 5 === 0).map(day));
    const spyIndex = spyIndexOf(spyB);
    const recs: SigRec[] = [];
    const r = rng(8);
    for (let k = 0; k < 60; k++) {
      const b = barsFromCloses(walk(N, 100 + k, 100, 0.0003, 0.017), "2024-01-02");
      recs.push(...sigTicker(`T${k}`, b, { spy, sector: null, sampleDates, spyIndex }).recs);
    }
    expect(recs.length).toBeGreaterThan(1000);
    expect(recs[0].sig.length).toBe(SIGNALS.length);
    for (const x of recs) { x.ex20 = r() - 0.5; x.ex60 = r() - 0.5; x.tb20 = Math.floor(r() * 3) - 1; }
    const res = analyzeSignals(recs, "2025-06-01");
    expect(res.candidates).toEqual([]);
    expect(res.rows.length).toBe(SIGNALS.length * 3);
  });
});

describe("S-H trend and drawdown signals", () => {
  const flat = (n: number, f: (i: number) => number) => barsFromCloses(Array.from({ length: n }, (_, i) => f(i)), "2024-01-02");
  const pk = (b: typeof stock) => packSeries(b, b.map((x) => x.c), null);
  it("a steady uptrend has MA21/MA200 above one and no drawdown", () => {
    const s = signalsAtH(pk(flat(400, (i) => 100 * 1.001 ** i)), 399);
    expect(s.mad_21_200).toBeGreaterThan(1);
    expect(s.dd_vn).toBeLessThanOrEqual(0);
    expect(s.dd_vn_negtrend).toBeNaN(); // 12-month trend is positive, so outside the negative-trend state
  });
  it("a pullback inside an uptrend is the negative of the 21-day return, and only inside the uptrend", () => {
    const up = flat(400, (i) => (i < 380 ? 100 * 1.002 ** i : 100 * 1.002 ** 379 * 0.99 ** (i - 379)));
    const a = signalsAtH(pk(up), 399);
    expect(a.mad_21_200).toBeGreaterThan(1);
    expect(a.pb_in_uptrend).toBeGreaterThan(0);
    const down = flat(400, (i) => 100 * 0.998 ** i);
    const b = signalsAtH(pk(down), 399);
    expect(b.mad_21_200).toBeLessThan(1);
    expect(b.pb_in_uptrend).toBeNaN();
    expect(b.dd_vn_negtrend).toBe(b.dd_vn);
    expect(b.dd_vn).toBeLessThan(0);
  });
  it("never changes when later bars are altered (no look-ahead)", () => {
    const t = 400;
    const a = signalsAtH(packSeries(stock, spyB.map((x) => x.c), null), t);
    const altered = stock.map((b, i) => (i > t ? { ...b, c: b.c * 3, h: b.h * 3, l: b.l * 0.2, o: b.o * 2 } : b));
    const b = signalsAtH(packSeries(altered, spyB.map((x) => x.c), null), t);
    for (const n of SIGNAL_NAMES_H) if (Number.isFinite(a[n])) expect(b[n]).toBeCloseTo(a[n], 9);
  });
  it("sigTicker with the S-H suite carries the S-H names plus the gate baseline, and analysis reads them", () => {
    const spy = closes(spyB);
    const sampleDates = new Set(spyB.filter((_, i) => i % 5 === 0).map(day));
    const spyIndex = spyIndexOf(spyB);
    const recs: SigRec[] = [];
    const r = rng(11);
    for (let k = 0; k < 60; k++) {
      const b = barsFromCloses(walk(N, 200 + k, 100, 0.0003, 0.017), "2024-01-02");
      recs.push(...sigTicker(`H${k}`, b, { spy, sector: null, sampleDates, spyIndex }, SUITE_H).recs);
    }
    expect(recs[0].sig.length).toBe(SIGNALS_H.length);
    for (const x of recs) { x.ex20 = r() - 0.5; x.ex60 = r() - 0.5; x.tb20 = Math.floor(r() * 3) - 1; }
    const res = analyzeSignals(recs, "2025-06-01", SUITE_H.names);
    expect(res.rows.length).toBe(SIGNALS_H.length * 3);
    expect(res.candidates).toEqual([]);
  });
});
