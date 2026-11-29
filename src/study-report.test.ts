import { closesOf } from "./replay.ts";
import { analyzeStudy, sampleDatesOf, studyTicker, type Rec } from "./study.ts";
import { decide, studyMarkdown } from "./study-report.ts";
import { day } from "./indicators.ts";
import { spyIndexOf } from "./contiguity.ts";
import { barsFromCloses, walk } from "./test-helpers.ts";

describe("study digest", () => {
  const len = 420;
  const start = "2021-01-04";
  const spyBars = barsFromCloses(walk(len, 99, 400, 0.0004, 0.01), start);
  const spy = closesOf(spyBars);
  const vix = new Map(spyBars.map((b, i) => [day(b), 14 + ((i * 7) % 18)] as const));
  const sampleDates = sampleDatesOf(spyBars);
  const recs: Rec[] = [];
  for (let i = 0; i < 6; i++) recs.push(...studyTicker(`T${i}`, barsFromCloses(walk(len, i + 1, 100, 0.0005, 0.02), start), { spy, spyIndex: spyIndexOf(spyBars), sector: null, vix, sampleDates, capBps: 150, testFrom: "2022-01-01" }));
  const res = { params_version: "v1", window: ["a", "b"], coverage: { requested: 6, studied: 6 }, notes: [], ...analyzeStudy(recs, { minNames: 3, testFrom: "2022-01-01" }) };

  it("renders every registered block and the mechanical decisions", () => {
    const md = studyMarkdown(res);
    for (const s of ["Pre-registered decisions", "S-D1", "S-D2 Fama-MacBeth", "S-D3", "S-C delay test", "Headline B - A", "### Train", "### Test"]) expect(md).toContain(s);
    expect(md).toMatch(/Keep the status quo|raise it with the caller/);
  });

  it("decision rules: promote only if the headline clears the hurdle in both periods; retire only if neither", () => {
    const mk = (a: number | null, b: number | null) => ({ options: { hurdle: 3 }, train: { delay: { headline_d5_minus_d0_net: { daily: { t_nw: a }, block: { t: a } } } }, test: { delay: { headline_d5_minus_d0_net: { daily: { t_nw: b }, block: { t: b } } } } });
    expect(decide(mk(3.5, 3.4)).sC).toMatchObject({ promote: true, retire: false });
    expect(decide(mk(3.5, 1)).sC).toMatchObject({ promote: false, retire: false });
    expect(decide(mk(1, 2.9)).sC).toMatchObject({ promote: false, retire: true });
    expect(decide(mk(null, null)).sC.retire).toBe(true);
    // Both the daily t and the block t must clear: a daily pass alone is not enough.
    const split = { options: { hurdle: 3 }, train: { delay: { headline_d5_minus_d0_net: { daily: { t_nw: 4 }, block: { t: 2 } } } }, test: { delay: { headline_d5_minus_d0_net: { daily: { t_nw: 4 }, block: { t: 2 } } } } };
    expect(decide(split).sC.promote).toBe(false);
  });

  it("a run without a cap leaves A and B-A empty without breaking", () => {
    const noCap: Rec[] = [];
    for (let i = 0; i < 4; i++) noCap.push(...studyTicker(`U${i}`, barsFromCloses(walk(len, i + 11, 100, 0.0005, 0.02), start), { spy, spyIndex: spyIndexOf(spyBars), sector: null, vix, sampleDates, capBps: null, testFrom: "2022-01-01" }));
    const r = { params_version: "v1", coverage: {}, notes: [], ...analyzeStudy(noCap, { minNames: 3, testFrom: "2022-01-01" }) };
    expect(noCap[0].armFilled[0]).toBe(0);
    expect(Number.isNaN(noCap[0].armEdge[0])).toBe(true);
    expect(studyMarkdown(r)).toContain("Headline B - A");
    expect(decide(r).sE.changeEntry).toBe(false);
  });

  it("a failed run is reported plainly", () => {
    expect(studyMarkdown({ error: "no SPY bars" })).toMatch(/\*\*Failed:\*\* no SPY bars/);
  });
});
