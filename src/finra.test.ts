import { describe, expect, it } from "vitest";
import { fetchShortVolume, finraSymbol, finraUrl, mergeVenues, parseFinra } from "./finra.ts";
import { packSeries, signalsAtL } from "./signals.ts";
import type { Bar } from "./indicators.ts";

const HDR = "Date|Symbol|ShortVolume|ShortExemptVolume|TotalVolume|Market\n";

describe("finra parsing", () => {
  it("parses rows, maps class shares, skips header and junk", () => {
    const m = parseFinra(HDR + "20190315|BF/B|40|0|100|Q\n20190315|AAPL|30|1|60|Q\nbad|line\n20190315|ZERO|0|0|0|Q\n");
    expect(m.get("BF.B")).toEqual({ s: 40, t: 100 });
    expect(m.get("AAPL")).toEqual({ s: 30, t: 60 });
    expect(m.has("ZERO")).toBe(false);
    expect(parseFinra(HDR + "20190315|AAPL|30|1|60|Q\n", new Set(["MSFT"])).size).toBe(0);
    expect(finraSymbol(" brk/b ")).toBe("BRK.B");
    expect(finraUrl("FNSQ", "2019-03-15")).toMatch(/FNSQshvol20190315\.txt$/);
  });
  it("sums venues", () => {
    const a = parseFinra(HDR + "20190315|AAPL|30|0|60|Q\n"), b = parseFinra(HDR + "20190315|AAPL|10|0|40|N\n");
    expect(mergeVenues([a, b]).get("AAPL")).toEqual({ s: 40, t: 100 });
  });
  it("fetch treats 403/404 as missing day, retries other failures, reports exhausted errors", async () => {
    let calls = 0;
    const get = async (u: string) => {
      calls++;
      if (u.includes("20190101")) return { status: 403, text: async () => "" };
      if (u.includes("20190103") && u.includes("FNYX")) return { status: 500, text: async () => "" };
      return { status: 200, text: async () => HDR + `${u.match(/(\d{8})\.txt/)![1]}|AAPL|5|0|10|Q\n` };
    };
    const r = await fetchShortVolume(["2019-01-01", "2019-01-02", "2019-01-03"], new Set(["AAPL"]), get, 2, 1);
    expect(r.stats.missing_days).toBe(1);
    expect(r.stats.errors.length).toBe(1);
    expect(r.byTicker.get("AAPL")!.get("2019-01-02")).toEqual({ s: 10, t: 20 });
    expect(r.byTicker.get("AAPL")!.get("2019-01-03")).toEqual({ s: 5, t: 10 });
  });
});

describe("S-L signals", () => {
  const n = 320;
  const bars: Bar[] = Array.from({ length: n }, (_, i) => ({ t: `2019-01-01T00:00:00Z`, o: 100, h: 101, l: 99, c: 100 + Math.sin(i), v: 1e6 }) as Bar);
  const spy = bars.map((b) => b.c);
  const mk = (f: (i: number) => number) => packSeries(bars, spy, null, { sv: Array.from({ length: n }, (_, i) => f(i) * 100), tv: Array.from({ length: n }, () => 100) });
  it("ratios use only data up to t (no look-ahead)", () => {
    const a = mk((i) => 0.4 + 0.05 * Math.sin(i));
    const b = mk((i) => (i <= 300 ? 0.4 + 0.05 * Math.sin(i) : 0.9));
    const x = signalsAtL(a, 300), y = signalsAtL(b, 300);
    for (const k of Object.keys(x) as (keyof typeof x)[]) expect(y[k]).toBeCloseTo(x[k], 12);
  });
  it("a high recent ratio gives a positive abnormal score; no short data gives NaN", () => {
    const p = mk((i) => (i > 295 ? 0.7 : 0.4 + 0.02 * Math.sin(i)));
    const s = signalsAtL(p, 300);
    expect(s.svr_5).toBeCloseTo(0.7, 9);
    expect(s.svr_abn_5).toBeGreaterThan(3);
    const none = signalsAtL(packSeries(bars, spy, null), 300);
    expect(Object.values(none).every(Number.isNaN)).toBe(true);
  });
});
