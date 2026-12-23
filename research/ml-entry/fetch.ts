// S-N data: daily bars for SPY, the sector ETFs and every point-in-time member, one JSON file each under data/ml-entry/bars.
// Run: NODE_USE_ENV_PROXY=1 ALPACA_API_KEY=.. ALPACA_SECRET_KEY=.. ALPACA_DATA_FEED=sip node research/ml-entry/fetch.ts
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { AlpacaData } from "../../src/market-data.ts";
import { SECTOR_ETF_BY_GICS, parseMembershipCsv, parseSectorMap, tickersInWindow } from "../../src/universe.ts";

const DIR = "data/ml-entry/bars";
mkdirSync(DIR, { recursive: true });
const spells = parseMembershipCsv(readFileSync("universe/sp500_membership.csv", "utf8"));
const sectors = parseSectorMap(JSON.parse(readFileSync("universe/sp500-members.json", "utf8")));
const tickers = tickersInWindow(spells, "2017-01-01", "2026-12-31");
const data = AlpacaData.fromEnv();
const failed: string[] = [];
const all = [...new Set(["SPY", ...Object.values(SECTOR_ETF_BY_GICS), ...tickers])];
for (const [i, t] of all.entries()) {
  const path = `${DIR}/${t}.json`;
  if (existsSync(path)) continue;
  try {
    writeFileSync(path, JSON.stringify(await data.dailyBars(t, 11 * 252)));
  } catch (e: any) {
    failed.push(`${t}: ${e?.message ?? e}`);
  }
  if (i % 100 === 0) console.log(`${i}/${all.length}`);
}
writeFileSync("data/ml-entry/universe.json", JSON.stringify({ tickers, sectors: Object.fromEntries(sectors), failed }, null, 1));
console.log(`done, ${all.length} symbols, ${failed.length} failed`, failed.slice(0, 5));
