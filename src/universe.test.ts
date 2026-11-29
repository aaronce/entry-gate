import { isMemberOn, parseMembershipCsv, parseSectorMap, tickersInWindow } from "./universe.ts";
import { normInv, tHurdle, totalArms, VARIANTS_TRIED } from "./variants.ts";

describe("universe", () => {
  const csv = "# provenance\nticker,date_added,date_removed\nAAA,2010-01-04,\nBBB,2015-03-02,2019-06-03\nBBB,2021-01-04,\nBRK-B,2008-02-01,\n";
  const spells = parseMembershipCsv(csv);

  it("parses spells, re-additions and comments", () => {
    expect(spells.get("BBB")).toEqual([["2015-03-02", "2019-06-03"], ["2021-01-04", null]]);
    expect(spells.has("BRK.B")).toBe(true);
  });

  it("membership is point-in-time, removal date exclusive", () => {
    expect(isMemberOn(spells, "BBB", "2019-06-02")).toBe(true);
    expect(isMemberOn(spells, "BBB", "2019-06-03")).toBe(false);
    expect(isMemberOn(spells, "BBB", "2020-06-01")).toBe(false);
    expect(isMemberOn(spells, "BBB", "2022-01-03")).toBe(true);
    expect(isMemberOn(spells, "ZZZ", "2022-01-03")).toBe(false);
  });

  it("tickers in a window include ones removed during it", () => {
    expect(tickersInWindow(spells, "2019-01-01", "2020-12-31")).toEqual(["AAA", "BBB", "BRK.B"]);
    expect(tickersInWindow(spells, "2005-01-01", "2007-01-01")).toEqual([]);
  });

  it("sector map from a ticker->ETF object or a members file with GICS names", () => {
    expect(parseSectorMap({ nvda: "xlk" }).get("NVDA")).toBe("XLK");
    const m = parseSectorMap({ members: [{ ticker: "JPM", sector: "Financials" }, { ticker: "X", sector: "Nope" }] });
    expect(m.get("JPM")).toBe("XLF");
    expect(m.has("X")).toBe(false);
  });
});

describe("variants", () => {
  it("normInv matches known quantiles", () => {
    expect(normInv(0.975)).toBeCloseTo(1.959964, 5);
    expect(normInv(0.5)).toBeCloseTo(0, 9);
    expect(normInv(0.001)).toBeCloseTo(-3.090232, 5);
  });

  it("the hurdle is at least 3 and rises with the number of registered arms", () => {
    expect(tHurdle(5)).toBe(3);
    expect(tHurdle(1000)).toBeGreaterThan(3.9);
    expect(totalArms()).toBeGreaterThanOrEqual(53);
    expect(tHurdle()).toBeGreaterThan(3.2);
  });

  it("the registry includes the live params version", async () => {
    const { PARAMS_VERSION } = await import("./premium.ts");
    expect(VARIANTS_TRIED.map((v) => v.id)).toContain(PARAMS_VERSION);
  });
});
