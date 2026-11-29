// Point-in-time universe and sector inputs for replays (design.md §7: no survivorship-by-construction).
//
// Membership CSV: `ticker,date_added,date_removed` with an empty date_removed for a current member and one row per spell
// (re-additions repeat the ticker); `#` lines are comments. The S&P 500 history kept by github.com/fja05680/sp500 is in
// this shape. Delisted names are replayed only if the market-data source still serves their bars; the replay reports
// how many it could not get, and delisting returns are never included (a known, reported gap).

/** GICS sector name -> SPDR sector ETF. */
export const SECTOR_ETF_BY_GICS: Record<string, string> = {
  "Information Technology": "XLK", Financials: "XLF", "Health Care": "XLV", "Consumer Discretionary": "XLY",
  "Communication Services": "XLC", Industrials: "XLI", "Consumer Staples": "XLP", Energy: "XLE",
  Utilities: "XLU", "Real Estate": "XLRE", Materials: "XLB",
};

export type Spells = Map<string, [string, string | null][]>;

export function parseMembershipCsv(text: string): Spells {
  const out: Spells = new Map();
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#") || /^ticker\s*,/i.test(line)) continue;
    const [t, from, to] = line.split(",").map((x) => x?.trim() ?? "");
    if (!t || !/^\d{4}-\d{2}-\d{2}$/.test(from)) continue;
    const ticker = t.toUpperCase().replace("-", ".");
    if (!out.has(ticker)) out.set(ticker, []);
    out.get(ticker)!.push([from, /^\d{4}-\d{2}-\d{2}$/.test(to) ? to : null]);
  }
  return out;
}

/** Member on `date`: added on or before it and not yet removed (removal date exclusive). */
export function isMemberOn(spells: Spells, ticker: string, date: string): boolean {
  return (spells.get(ticker) ?? []).some(([from, to]) => from <= date && (to === null || date < to));
}

/** Every ticker with a membership spell overlapping [from, to]. */
export function tickersInWindow(spells: Spells, from: string, to: string): string[] {
  return [...spells.entries()]
    .filter(([, ss]) => ss.some(([a, b]) => a <= to && (b === null || b > from)))
    .map(([t]) => t)
    .sort();
}

/**
 * Ticker -> sector ETF from either `{"NVDA":"XLK",...}` or a members file `{"members":[{"ticker","sector"}]}` whose
 * sector is a GICS name.
 */
export function parseSectorMap(json: unknown): Map<string, string> {
  const out = new Map<string, string>();
  const o = json as any;
  if (Array.isArray(o?.members)) {
    for (const m of o.members) {
      const etf = SECTOR_ETF_BY_GICS[m?.sector];
      if (typeof m?.ticker === "string" && etf) out.set(m.ticker.toUpperCase(), etf);
    }
  } else if (o && typeof o === "object") {
    for (const [k, v] of Object.entries(o)) if (typeof v === "string") out.set(k.toUpperCase(), v.toUpperCase());
  }
  return out;
}
