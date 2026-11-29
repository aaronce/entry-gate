import { replayTicker, spyCloses, splitSummary, DEFAULT_REPLAY } from "./replay.ts";
import { replayMarkdown } from "./replay-report.ts";
import { barsFromCloses, flatThenRally, walk } from "./test-helpers.ts";

describe("replay markdown digest", () => {
  it("renders train and test sections, predictions and the promotion line", () => {
    const closes = [...walk(300, 11, 100, 0.0008, 0.02), ...flatThenRally(80, 12, 0.25, 4).map((c) => c * 1.3)];
    const bars = barsFromCloses(closes);
    const spy = spyCloses(barsFromCloses(walk(closes.length, 99, 400, 0.0004, 0.01)));
    const out = replayTicker(bars, spy, DEFAULT_REPLAY);
    const mid = out[Math.floor(out.length / 2)].date;
    const md = replayMarkdown({ params_version: "v1", window: ["a", "b"], coverage: { requested: 1, replayed: 1 }, notes: ["a note"], ...splitSummary(out, mid) });
    expect(md).toMatch(/## entry-gate replay — v1/);
    expect(md).toMatch(/### Train/);
    expect(md).toMatch(/### Test \(held out/);
    expect(md).toMatch(/\| P5 \|/);
    expect(md).toMatch(/\*\*Promotion \(design.md §7\): not met\.\*\*/);
    expect(md).toMatch(/- a note/);
  });

  it("flags an incomplete run in bold", () => {
    const md = replayMarkdown({ coverage: { requested: 10, replayed: 4, errors: ["X: Alpaca 429 on /v2/stocks/X/bars"] }, train: { n: 0 }, test: { n: 0 } });
    expect(md).toMatch(/\*\*INCOMPLETE RUN: 1 of 10 tickers failed to fetch\.\*\*/);
  });

  it("reports a failed run plainly", () => {
    expect(replayMarkdown({ error: "no SPY bars" })).toMatch(/\*\*Failed:\*\* no SPY bars/);
  });
});
