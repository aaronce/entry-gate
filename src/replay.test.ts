import type { Bar } from "./indicators.ts";
import { computeAnchors, evaluateWithAnchors } from "./premium.ts";
import { replayTicker, scoreDecision, spyCloses, splitSummary, stat, summarise, DEFAULT_REPLAY } from "./replay.ts";
import { barsFromCloses, flatThenRally, sessions, walk } from "./test-helpers.ts";

const OPTS = { waitSessions: 3, horizon: 6 };

/** Hand-built bars: index 0 = decision day t. */
function hand(rows: [number, number, number, number][]): Bar[] {
  const ds = sessions("2025-03-03", rows.length);
  return rows.map(([o, h, l, c], i) => ({ t: ds[i], o, h, l, c, v: 1 }));
}
const flatSpy = (bars: Bar[]) => spyCloses(bars.map((b) => ({ ...b, c: 100 })));

describe("scoreDecision", () => {
  const rows: [number, number, number, number][] = [
    [100, 101, 99, 100], // t
    [101, 102, 100, 101], // t+1: buy-now entry at open 101
    [101, 101, 98, 99], // t+2: low 98 reaches a 98.5 limit -> fills at min(open 101, 98.5) = 98.5
    [99, 100, 98, 99],
    [99, 100, 98, 100],
    [100, 104, 100, 103],
    [103, 111, 103, 110], // t+6 = horizon close 110
  ];

  it("fills on the first session trading through the limit, values both legs at the horizon close", () => {
    const bars = hand(rows);
    const s = scoreDecision(bars, flatSpy(bars), 0, 98.5, OPTS)!;
    expect(s.filled).toBe(true);
    expect(s.sessions_to_fill).toBe(2);
    expect(s.r_now).toBeCloseTo(110 / 101 - 1, 12);
    expect(s.edge_chase).toBeCloseTo(110 / 98.5 - 110 / 101, 12);
    expect(s.edge_skip).toBeCloseTo(s.edge_chase, 12);
    expect(s.excess_now).toBeCloseTo(110 / 101 - 1, 12); // SPY flat
  });

  it("fills at the open when it gaps through the limit", () => {
    const r = rows.map((x) => [...x] as [number, number, number, number]);
    r[2] = [97, 99, 96, 98];
    const bars = hand(r);
    const s = scoreDecision(bars, flatSpy(bars), 0, 98.5, OPTS)!;
    expect(s.edge_chase).toBeCloseTo(110 / 97 - 110 / 101, 12);
  });

  it("unfilled: chase buys at open[t+W+1]; skip stays in SPY", () => {
    const bars = hand(rows);
    const spy = spyCloses(bars.map((b, i) => ({ ...b, c: i === 6 ? 105 : 100 }))); // SPY +5% to the horizon
    const s = scoreDecision(bars, spy, 0, 90, OPTS)!;
    expect(s.filled).toBe(false);
    expect(s.sessions_to_fill).toBeNull();
    expect(s.edge_chase).toBeCloseTo(110 / 99 - 110 / 101, 12); // open of t+4 = 99
    expect(s.edge_skip).toBeCloseTo(0.05 - (110 / 101 - 1), 12);
  });

  it("credits the SPY sweep while waiting", () => {
    const bars = hand(rows);
    const spy = spyCloses(bars.map((b, i) => ({ ...b, c: i >= 1 ? 102 : 100 }))); // +2% by the day before the fill
    const s = scoreDecision(bars, spy, 0, 98.5, OPTS)!;
    expect(s.edge_chase).toBeCloseTo(1.02 * (110 / 98.5) - 110 / 101, 12);
  });

  it("returns null until the horizon has elapsed, and rejects horizon <= wait", () => {
    const bars = hand(rows.slice(0, 6));
    expect(scoreDecision(bars, flatSpy(bars), 0, 98.5, OPTS)).toBeNull();
    expect(() => scoreDecision(bars, flatSpy(bars), 0, 98.5, { waitSessions: 6, horizon: 6 })).toThrow();
  });
});

describe("replayTicker", () => {
  it("has no look-ahead: rewriting the future does not change a past verdict", () => {
    const closes = flatThenRally(150, 15, 0.2).concat(walk(120, 9, 120));
    const bars = barsFromCloses(closes);
    const t = 160;
    const before = evaluateWithAnchors(computeAnchors(bars.slice(0, t)), bars[t].c);
    const mutated = bars.map((b, i) => (i > t ? { ...b, c: b.c * 3, h: b.h * 3, l: b.l * 3, o: b.o * 3 } : b));
    const after = evaluateWithAnchors(computeAnchors(mutated.slice(0, t)), mutated[t].c);
    expect(after).toEqual(before);
  });

  it("produces decisions of every verdict on a trending, choppy path and summarises them", () => {
    const closes = [...walk(300, 11, 100, 0.0008, 0.02), ...flatThenRally(80, 12, 0.25, 4).map((c) => c * 1.3)];
    const bars = barsFromCloses(closes);
    const spy = spyCloses(barsFromCloses(walk(closes.length, 99, 400, 0.0004, 0.01)));
    const out = replayTicker(bars, spy, DEFAULT_REPLAY);
    expect(out.length).toBeGreaterThan(30);
    const s = summarise(out);
    expect(s.by_verdict.FAIR.n + s.by_verdict.STRETCHED.n + s.by_verdict.PREMIUM.n).toBe(out.length);
    expect(s.by_verdict.PREMIUM.n).toBeGreaterThan(0);
    expect(s.by_verdict.FAIR.edge_chase.n).toBe(0); // FAIR has no wait leg
    for (const o of out) if (o.verdict === "FAIR") expect(o.zone_high).toBeCloseTo(Math.floor(o.price * 100) / 100, 6);
  });
});

describe("stat", () => {
  it("headline SE and t come from calendar blocks, not decisions", () => {
    expect(stat([])).toMatchObject({ n: 0, mean_bps: null, se_bps: null, t: null, n_blocks: 0 });
    // Two blocks ~100 days apart: two decisions each. Block means 0.01 and 0.03.
    const s = stat([
      { v: 0.01, date: "2024-01-02" }, { v: 0.01, date: "2024-01-03" },
      { v: 0.03, date: "2024-05-01" }, { v: 0.03, date: "2024-05-02" },
    ]);
    expect(s.n).toBe(4);
    expect(s.n_blocks).toBe(2);
    expect(s.mean_bps).toBe(200);
    expect(s.block_mean_bps).toBe(200);
    expect(s.se_block_plain_bps).toBe(100);
    expect(s.se_bps).toBe(Math.max(s.se_block_plain_bps!, s.se_block_nw1_bps!));
    expect(s.t).toBe(2); // the two blocks are not calendar-adjacent, so NW adds nothing
    expect(s.se_iid_bps).toBeLessThan(s.se_bps!); // i.i.d. understates
    expect(s.se_boot_bps).toBeGreaterThan(0);
  });

  it("date clustering: identical same-day values give the same SE as one value per date", () => {
    const one = stat([{ v: 0.01, date: "2024-01-02" }, { v: 0.03, date: "2024-01-03" }]);
    const dup = stat([{ v: 0.01, date: "2024-01-02" }, { v: 0.01, date: "2024-01-02" }, { v: 0.03, date: "2024-01-03" }, { v: 0.03, date: "2024-01-03" }]);
    expect(dup.se_date_bps).toBe(one.se_date_bps);
    expect(dup.se_iid_bps!).toBeLessThan(one.se_iid_bps!);
  });
});

describe("fill rule", () => {
  // t, then 3 wait sessions, horizon 6. Limit 98.5; session t+2 has low exactly 98.5.
  const rows: [number, number, number, number][] = [
    [100, 101, 99, 100], [101, 102, 100, 101], [101, 101, 98.5, 99], [99.5, 100, 99, 99.6],
    [99.6, 100, 99, 100], [100, 104, 100, 103], [103, 111, 103, 110],
  ];
  it("a touch fills only under the 0 bps (touch) rule; trading through is needed otherwise", () => {
    const bars = hand(rows);
    const touch = scoreDecision(bars, flatSpy(bars), 0, 98.5, { ...OPTS, fillThroughBps: 0 })!;
    const through = scoreDecision(bars, flatSpy(bars), 0, 98.5, { ...OPTS, fillThroughBps: 10 })!;
    expect(touch.filled).toBe(true);
    expect(through.filled).toBe(false);
    expect(through.fill_sensitivity[0].filled).toBe(true);
    expect(through.fill_sensitivity[10].filled).toBe(false);
    expect(Object.keys(through.fill_sensitivity).map(Number)).toEqual([0, 10, 25, 50]);
  });

  it("timing_vs_window compares the fill with buying at each open in the window", () => {
    const bars = hand(rows);
    const s = scoreDecision(bars, flatSpy(bars), 0, 98.5, { ...OPTS, fillThroughBps: 0 })!;
    const avg = (110 / 101 + 110 / 101 + 110 / 99.5) / 3 - 1;
    expect(s.timing_vs_window).toBeCloseTo(110 / 98.5 - 1 - avg, 12);
  });

  it("excess at each horizon, null past the data; sector-relative when given", () => {
    const bars = hand(rows);
    const sector = spyCloses(bars.map((b, i) => ({ ...b, c: 100 + i })));
    const s = scoreDecision(bars, flatSpy(bars), 0, 98.5, { ...OPTS, fillThroughBps: 0 }, sector)!;
    expect(s.excess[5]).toBeCloseTo(103 / 101 - 1, 12);
    expect(s.excess[20]).toBeNull();
    expect(s.excess_sector![5]).toBeCloseTo(103 / 101 - 1 - 0.05, 12);
  });
});

describe("summarise", () => {
  const closes = [...walk(300, 11, 100, 0.0008, 0.02), ...flatThenRally(80, 12, 0.25, 4).map((c) => c * 1.3)];
  const bars = barsFromCloses(closes);
  const spy = spyCloses(barsFromCloses(walk(closes.length, 99, 400, 0.0004, 0.01)));
  const vix = new Map(bars.map((b, i) => [b.t.slice(0, 10), 12 + (i % 25)] as const));
  const out = replayTicker(bars, spy, DEFAULT_REPLAY, { ticker: "X", vix });

  it("reports deciles, correlations, rates by year and VIX, pre-registered checks and the promotion hurdle", () => {
    const s = summarise(out, DEFAULT_REPLAY, "v1-test");
    expect(s.options).toMatchObject({ fill_through_bps: 10, params_version: "v1-test" });
    expect(s.component_deciles.run5_atr.length).toBe(10);
    expect(s.component_correlations!.matrix[0][0]).toBe(1);
    expect(Object.keys(s.verdict_rate_by_year).length).toBeGreaterThan(0);
    expect(Object.keys(s.verdict_rate_by_vix!).sort()).toEqual(["a <15", "b 15-20", "c 20-30", "d >=30"]);
    expect(s.preregistered.map((p) => p.id)).toEqual(["P1", "P2", "P3", "P4"]);
    expect(s.promotion.t_hurdle).toBeGreaterThanOrEqual(3);
    expect(s.by_verdict.PREMIUM.fill_sensitivity.map((r) => r.through_bps)).toEqual([0, 10, 25, 50]);
    expect(s.by_verdict.FAIR.excess_by_horizon[5].n).toBeGreaterThan(0);
  });

  it("membership filter skips non-member dates; splitSummary partitions at test_from", () => {
    const mid = out[Math.floor(out.length / 2)].date;
    const member = replayTicker(bars, spy, DEFAULT_REPLAY, { isMember: (d) => d >= mid });
    expect(member.every((o) => o.date >= mid)).toBe(true);
    expect(member.length).toBeLessThan(out.length);
    const split = splitSummary(out, mid);
    expect(split.train.n + split.test.n).toBe(out.length);
    expect(split.test.date_range![0] >= mid).toBe(true);
  });
});

describe("stat: adjacent-block correlation", () => {
  it("positively correlated neighbouring blocks raise the headline SE above the plain block SE", () => {
    // Eight consecutive blocks (87 days apart), values trending so neighbours co-move.
    const start = Date.parse("2020-01-01T00:00:00Z");
    const pts = [0.01, 0.012, 0.014, 0.016, 0.018, 0.02, 0.022, 0.024].map((v, i) => ({ v, date: new Date(start + i * 87 * 86_400_000).toISOString().slice(0, 10) }));
    const s = stat(pts);
    expect(s.n_blocks).toBe(8);
    expect(s.se_block_nw1_bps!).toBeGreaterThan(s.se_block_plain_bps!);
    expect(s.se_bps).toBe(s.se_block_nw1_bps);
  });
});

describe("wait sensitivity", () => {
  it("reports 5-, 10- and 20-session waits per decision and in the summary", () => {
    const closes = [...walk(300, 11, 100, 0.0008, 0.02), ...flatThenRally(80, 12, 0.25, 4).map((c) => c * 1.3)];
    const bars = barsFromCloses(closes);
    const spy = spyCloses(barsFromCloses(walk(closes.length, 99, 400, 0.0004, 0.01)));
    const out = replayTicker(bars, spy, DEFAULT_REPLAY);
    for (const o of out) {
      expect(Object.keys(o.wait_sensitivity).map(Number)).toEqual([5, 10, 20]);
      expect(o.wait_sensitivity[20]).toEqual({ filled: o.filled, edge_chase: o.edge_chase });
      // A longer wait can only add fill chances.
      if (o.wait_sensitivity[5].filled) expect(o.wait_sensitivity[10].filled).toBe(true);
    }
    const s = summarise(out);
    expect(s.by_verdict.PREMIUM.wait_sensitivity.map((w) => w.wait_sessions)).toEqual([5, 10, 20]);
  });
});

