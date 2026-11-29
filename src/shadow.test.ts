import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { day } from "./indicators.ts";
import { parseRecordInput, readShadowLog, record, scoreLog } from "./shadow.ts";
import { barsFromCloses, FakeData, flatThenRally, walk } from "./test-helpers.ts";

const tmp = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), "entry-gate-")), "shadow.jsonl");

describe("shadow log", () => {
  const closes = [...flatThenRally(120, 10, 0.18), ...walk(80, 3, 118)];
  const bars = barsFromCloses(closes);
  const spy = barsFromCloses(walk(closes.length, 8, 400));
  const asOf = day(bars[129]);

  it("parses and validates record input", () => {
    expect(parseRecordInput({ as_of: "2026-11-27", tickers: ["nvda", { ticker: "AAPL", bought: true }] }).tickers).toEqual([
      { ticker: "NVDA" }, { ticker: "AAPL", bought: true },
    ]);
    expect(() => parseRecordInput({ as_of: "x", tickers: [] })).toThrow(/as_of/);
    expect(() => parseRecordInput({ as_of: "2026-11-27", tickers: ["A", "a"] })).toThrow(/duplicate/);
    expect(() => parseRecordInput({ as_of: "2026-11-27", tickers: [{ ticker: "A", bought: "yes" }] })).toThrow(/boolean/);
  });

  it("record appends once per (as_of, ticker) and reports errors per ticker", async () => {
    const file = tmp();
    const md = new FakeData({ NVDA: bars, SPY: spy });
    const input = parseRecordInput({ as_of: asOf, tickers: [{ ticker: "NVDA", bought: true }, "NOPE"] });
    const r1 = await record(md, input, file);
    expect(r1.written).toHaveLength(1);
    expect(r1.written[0]).toMatchObject({ kind: "entry", ticker: "NVDA", as_of: asOf, bought: true });
    expect(Object.keys(r1.written[0].components!)).toHaveLength(5);
    expect(r1.written[0].levels!.atr14).toBeGreaterThan(0);
    expect(r1.written[0].context).toBeTruthy();
    expect(r1.errors.map((e) => e.ticker)).toEqual(["NOPE"]);
    const r2 = await record(md, input, file);
    expect(r2.written).toHaveLength(0);
    expect(r2.skipped_existing).toEqual(["NVDA"]);
    expect(readShadowLog(file)).toHaveLength(1);
  });

  it("scores elapsed lines with the replay scorer and counts the rest as pending", async () => {
    const file = tmp();
    const md = new FakeData({ NVDA: bars, SPY: spy });
    await record(md, parseRecordInput({ as_of: asOf, tickers: [{ ticker: "NVDA", bought: true }] }), file);
    await record(md, parseRecordInput({ as_of: day(bars.at(-5)!), tickers: ["NVDA"] }), file);
    const lines = readShadowLog(file);
    const rep = scoreLog(lines, { NVDA: bars }, spy);
    expect(rep.lines).toBe(2);
    expect(rep.scored).toBe(1);
    expect(rep.pending).toBe(1);
    const v = lines[0].verdict;
    expect(rep.all.by_verdict[v].n).toBe(1);
    expect(rep.bought.by_verdict[v].n).toBe(1);
    expect(scoreLog([{ ...lines[0], as_of: "1990-01-02" }], { NVDA: bars }, spy).unscorable).toHaveLength(1);
  });

  it("skips torn lines", () => {
    const file = tmp();
    fs.writeFileSync(file, '{"kind":"entry","as_of":"2026-01-02","ticker":"A"}\n{"kind":"ent\n\n');
    expect(readShadowLog(file)).toHaveLength(1);
  });

  it("parseScoreLines keeps only SPDR sector ETFs", async () => {
    const { parseScoreLines } = await import("./shadow.ts");
    const base = { as_of: "2026-01-02", ticker: "a", verdict: "FAIR", zone_high: 10 };
    const [ok, bad] = parseScoreLines({ lines: [{ ...base, sector_etf: "xlk" }, { ...base, sector_etf: "TSLA" }] });
    expect(ok.sector_etf).toBe("XLK");
    expect(bad.sector_etf).toBeNull();
    expect(ok.ticker).toBe("A");
  });

  it("P5 inputs from a line: earnings reaction within 5 sessions is news; missing context is unknown", async () => {
    const { lineNews5, lineRet5ExSector } = await import("./shadow.ts");
    const base: any = { as_of: "2026-01-02", ticker: "A", verdict: "PREMIUM", zone_high: 1 };
    expect(lineNews5({ ...base, context: { earnings: { reaction_date: "2026-01-01", sessions_since: 1 } } })).toBe(true);
    expect(lineNews5({ ...base, context: { earnings: { reaction_date: "2025-11-01", sessions_since: 40 } } })).toBe(false);
    expect(lineNews5({ ...base, context: { earnings: { reaction_date: null, sessions_since: null } } })).toBe(false);
    expect(lineNews5({ ...base, context: { earnings: null } })).toBeNull();
    expect(lineNews5(base)).toBeNull();
    expect(lineRet5ExSector({ ...base, context: { ret5_ex_sector_pct: 2.5 } })).toBeCloseTo(0.025, 12);
    expect(lineRet5ExSector(base)).toBeNull();
  });
});

