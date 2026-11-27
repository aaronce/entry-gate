import type { Bar } from "./indicators.ts";
import { computeAnchors, evaluateWithAnchors } from "./premium.ts";
import { replayTicker, scoreDecision, spyCloses, stat, summarise, DEFAULT_REPLAY } from "./replay.ts";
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

  it("fills at the first touch, values both legs at the horizon close", () => {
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
  it("mean / se / t in bps", () => {
    expect(stat([])).toEqual({ n: 0, mean_bps: null, se_bps: null, t: null });
    const s = stat([0.01, 0.03]);
    expect(s.mean_bps).toBe(200);
    expect(s.se_bps).toBe(100);
    expect(s.t).toBe(2);
  });
});
