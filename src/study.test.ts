import type { Bar } from "./indicators.ts";
import { day } from "./indicators.ts";
import { spyIndexOf } from "./contiguity.ts";
import { closesOf, simulateWait } from "./replay.ts";
import {
  ARMS, DELAYS, HOR, H, analyzeStudy, delayPath, entryArms, netBlocks, rankEvents, sampleDatesOf, studyTicker, waitPath,
  type Rec,
} from "./study.ts";
import { barsFromCloses, rng, sessions, walk } from "./test-helpers.ts";

const compound = (v: Float32Array) => Array.from(v).reduce((a, x) => a * (1 + x), 1) - 1;

describe("daily paths reproduce the arm returns (the identities the headline tests rely on)", () => {
  // t = 0 decision close 100. Opens/closes chosen so every number is checkable by hand.
  const ds = sessions("2025-03-03", 9);
  const rows: [number, number, number, number][] = [
    [100, 101, 99, 100], [101, 102, 100, 101], [101, 101, 97, 99], [99, 100, 98, 99],
    [99, 100, 98, 100], [100, 104, 100, 103], [103, 111, 103, 110], [110, 112, 109, 111], [111, 113, 110, 112],
  ];
  const bars: Bar[] = rows.map(([o, h, l, c], i) => ({ t: ds[i], o, h, l, c, v: 1 }));
  const spyC = [100, 100, 101, 101, 102, 103, 103, 104, 105];
  const spy = closesOf(bars.map((b, i) => ({ ...b, c: spyC[i] })));
  const at = (k: number) => spy.get(day(bars[k]))!;
  const spyR = (k: number) => at(k) / at(k - 1) - 1;
  const growth = (a: number, b: number) => at(b) / at(a);
  const Hn = 6;
  const nowEntry = bars[1].o;
  const rNow = bars[Hn].c / nowEntry - 1;
  const spyEnd = growth(0, Hn) - 1;

  it("buy-now path compounds to end / open[t+1] - 1", () => {
    expect(compound(delayPath(bars, 0, Hn, 0, spyR))).toBeCloseTo(rNow, 5);
  });

  it("a delay-n path compounds to growth(t, t+n) x end / open[t+1+n] - 1", () => {
    for (const n of [1, 3, 5]) {
      expect(compound(delayPath(bars, 0, Hn, n, spyR))).toBeCloseTo(growth(0, n) * (bars[Hn].c / bars[1 + n].o) - 1, 5);
    }
  });

  it("a filled wait path compounds to the skip return; an unfilled one is SPY all the way", () => {
    const filled = simulateWait(bars, 0, 98, 3, Hn, 10, growth, rNow, spyEnd); // low 97 on session 2 trades through 98
    expect(filled.filled).toBe(true);
    expect(compound(waitPath(bars, 0, Hn, filled, spyR))).toBeCloseTo(filled.edge_skip + rNow, 5);
    const unfilled = simulateWait(bars, 0, 80, 3, Hn, 10, growth, rNow, spyEnd);
    expect(unfilled.filled).toBe(false);
    expect(compound(waitPath(bars, 0, Hn, unfilled, spyR))).toBeCloseTo(spyEnd, 5);
    expect(unfilled.edge_skip).toBeCloseTo(spyEnd - rNow, 5);
  });

  it("the arm list is A, B, then 18 C arms; a limit above the close fills at the open", () => {
    const arms = entryArms();
    expect(arms).toHaveLength(20);
    expect(arms.slice(0, 2).map((a) => a.id)).toEqual(["A", "B"]);
    // Status quo A: close x 1.015 = 101.5 >= open[1] = 101 -> filled at the open, same as buy-now.
    const a = simulateWait(bars, 0, 101.5, 1, Hn, 10, growth, rNow, spyEnd);
    expect(a.filled).toBe(true);
    expect(a.fill).toBe(101);
    expect(a.edge_skip).toBeCloseTo(0, 10);
  });
});

describe("rankEvents", () => {
  it("marks the top decile 2 and deciles 2-9 as 1 per date; thin dates stay 0", () => {
    const mk = (date: string, burst: number): Rec => ({ date, burst, evt: 0 } as unknown as Rec);
    const full = Array.from({ length: 100 }, (_, i) => mk("2024-01-02", i));
    const thin = Array.from({ length: 10 }, (_, i) => mk("2024-01-09", i));
    rankEvents([...full, ...thin], (r) => r.burst, (r, v) => (r.evt = v), 50);
    expect(full.filter((r) => r.evt === 2).length).toBe(10);
    // Boundary rule: the top group is x >= p90, the middle group is p10 < x < p90, so the name sitting exactly at p10
    // belongs to the bottom group (11 names) and the middle holds 79.
    expect(full.filter((r) => r.evt === 1).length).toBe(79);
    expect(full.filter((r) => r.evt === 0).length).toBe(11);
    expect(thin.every((r) => r.evt === 0)).toBe(true);
    expect(Math.min(...full.filter((r) => r.evt === 2).map((r) => r.burst))).toBe(90);
  });

  it("non-finite measures are never ranked", () => {
    const rs = [{ date: "d", burst: NaN, evt: 0 }, ...Array.from({ length: 60 }, (_, i) => ({ date: "d", burst: i, evt: 0 }))] as unknown as Rec[];
    rankEvents(rs, (r) => r.burst, (r, v) => (r.evt = v), 50);
    expect(rs[0].evt).toBe(0);
  });
});

describe("netBlocks", () => {
  it("subtracts the placebo block by block, over blocks present in both", () => {
    const m = (date: string, v: number) => ({ date, v }) as unknown as Rec;
    const ev = [m("2024-01-02", 3), m("2024-01-03", 5), m("2024-05-01", 8), m("2025-01-02", 100)];
    const pl = [m("2024-01-02", 1), m("2024-05-01", 2)];
    const r = netBlocks(ev, pl, (x) => (x as unknown as { v: number }).v);
    expect(r.n_blocks).toBe(2); // 2025 has no placebo
    expect(r.mean_bps).toBe(Math.round(((4 - 1) + (8 - 2)) / 2 * 1e4));
  });
});

describe("studyTicker and analyzeStudy on a synthetic universe", () => {
  const N = 6;
  const len = 420;
  const start = "2021-01-04";
  const spyBars = barsFromCloses(walk(len, 99, 400, 0.0004, 0.01), start);
  const spy = closesOf(spyBars);
  const sector = closesOf(barsFromCloses(walk(len, 98, 100, 0.0004, 0.012), start));
  const r0 = rng(7);
  const vix = new Map(spyBars.map((b, i) => [day(b), 14 + ((i * 7) % 18) + r0()] as const));
  const sampleDates = sampleDatesOf(spyBars);
  const recs: Rec[] = [];
  for (let i = 0; i < N; i++) {
    recs.push(...studyTicker(`T${i}`, barsFromCloses(walk(len, i + 1, 100, 0.0005, 0.02), start), { spy, spyIndex: spyIndexOf(spyBars), sector, vix, sampleDates, capBps: 150, testFrom: "2022-01-01" }));
  }

  it("produces decisions on the shared dates with every field populated", () => {
    expect(recs.length).toBeGreaterThan(N * 30);
    expect(new Set(recs.map((r) => r.date)).size).toBeLessThanOrEqual(sampleDates.size);
    const r = recs[0];
    expect(r.comps).toHaveLength(5);
    expect(r.armEdge).toHaveLength(ARMS.length * HOR.length);
    expect(r.rDelay).toHaveLength(DELAYS.length);
    expect(r.pBA.values).toHaveLength(H);
    expect(recs.some((x) => x.period === "train") && recs.some((x) => x.period === "test")).toBe(true);
    expect(recs.every((x) => Number.isFinite(x.e60) && Number.isFinite(x.vix) && Number.isFinite(x.burst))).toBe(true);
  });

  it("D1 identity: edge = carry + entry + cross", () => {
    for (const r of recs) expect(r.d1[1]).toBeCloseTo(r.d1[2] + r.d1[3] + r.d1[4], 4);
  });

  it("excess and delay returns match an independent recomputation from the bars and SPY", () => {
    const bars = barsFromCloses(walk(len, 1, 100, 0.0005, 0.02), start);
    const idx = new Map(bars.map((b, i) => [day(b), i] as const));
    const g = (a: number, b: number) => spy.get(day(bars[b]))! / spy.get(day(bars[a]))!;
    const mine = recs.filter((r) => r.ticker === "T0").slice(0, 25);
    expect(mine.length).toBeGreaterThan(10);
    for (const r of mine) {
      const t = idx.get(r.date)!;
      const rNow = bars[t + H].c / bars[t + 1].o - 1;
      expect(r.rDelay[0]).toBeCloseTo(rNow, 5);
      expect(r.e60).toBeCloseTo(rNow - (g(t, t + H) - 1), 5);
      expect(r.rDelay[DELAYS.indexOf(5 as never)]).toBeCloseTo(g(t, t + 5) * (bars[t + H].c / bars[t + 6].o) - 1, 5);
      expect(r.e22_60).toBeCloseTo(bars[t + H].c / bars[t + 21].c - 1 - (g(t + 21, t + H) - 1), 5);
    }
  });

  it("an arm with a limit at the close fills at least as often as one 0.25 ATR below, and A fills at least as often as B", () => {
    const rate = (ai: number) => recs.reduce((a, r) => a + r.armFilled[ai], 0) / recs.length;
    const id = (s: string) => ARMS.findIndex((a) => a.id === s);
    expect(rate(0)).toBeGreaterThanOrEqual(rate(1));
    expect(rate(1)).toBeGreaterThanOrEqual(rate(id("C k0.25 N1 chase")));
    expect(rate(id("C k0.25 N3 chase"))).toBeGreaterThanOrEqual(rate(id("C k0.25 N1 chase")));
    expect(rate(id("C k1 N5 skip"))).toBeLessThanOrEqual(rate(id("C k0.25 N5 skip")));
  });

  it("analyzeStudy returns every registered block for both periods", () => {
    const res = analyzeStudy(recs, { minNames: 3, testFrom: "2022-01-01" });
    expect(res.options.arms_registered).toBeGreaterThanOrEqual(53);
    for (const part of [res.train, res.test]) {
      expect(part.n).toBeGreaterThan(0);
      expect(Object.keys(part.d1)).toEqual(["FAIR", "STRETCHED", "PREMIUM"]);
      expect(part.d2.model2_e60.names).toHaveLength(9);
      expect(Object.keys(part.d3.horizon_deciles)).toHaveLength(5);
      expect(Object.keys(part.d3.double_sort_e60)).toHaveLength(9);
      expect(Object.keys(part.delay)).toContain("headline_d5_minus_d0_net");
      expect((part.entry.arms as unknown[]).length).toBe(ARMS.length);
      expect(Object.keys(part.entry.headline_B_minus_A as object)).toEqual(["all", "vix_t1", "vix_t2", "vix_t3", "news", "no_news"]);
    }
    expect((res.train.delay as { n_events: number }).n_events).toBeGreaterThan(0);
  });

  it("the status-quo arm is nearly a market order: most decisions fill", () => {
    const fills = recs.reduce((a, r) => a + r.armFilled[0], 0) / recs.length;
    expect(fills).toBeGreaterThan(0.9);
  });
});
