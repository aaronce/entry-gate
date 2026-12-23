// S-P decisions: like export.ts but needing only 20 later bars, with the two rule flags known at the close of t.
import { readFileSync, writeFileSync } from "node:fs";
import { day } from "../../src/indicators.ts";
import { MIN_BARS, computeAnchors } from "../../src/premium.ts";
import { LOOKBACK_CHECK, contiguous, spyIndexOf } from "../../src/contiguity.ts";
import { closesOf, scoreDecision } from "../../src/replay.ts";
import { isMemberOn, parseMembershipCsv } from "../../src/universe.ts";
import { DIR, bars, universe } from "./load.ts";

const spells = parseMembershipCsv(readFileSync("universe/sp500_membership.csv", "utf8"));
const spy = bars("SPY");
const spyIndex = spyIndexOf(spy);
const spyClose = closesOf(spy);
const sample = new Set(spy.map(day).filter((_, i) => i % 5 === 0));
const { tickers, sectors } = universe();
const rows = ["ticker,sector,date,t,close,atr14,end20,x20,trail,trend"];
for (const ticker of tickers) {
  const b = bars(ticker);
  const dates = b.map(day);
  for (let t = MIN_BARS; t + 20 < b.length; t++) {
    const date = dates[t];
    if (!sample.has(date) || !isMemberOn(spells, ticker, date)) continue;
    if (!contiguous(dates, t - Math.min(t, LOOKBACK_CHECK), t, spyIndex) || !contiguous(dates, t, t + 20, spyIndex)) continue;
    const atr = computeAnchors(b.slice(0, t)).atr14;
    const x20 = scoreDecision(b, spyClose, t, b[t].c, { waitSessions: 5, horizon: 20 })!.excess[20];
    if (!(atr > 0) || x20 === null) continue;
    const high60 = Math.max(...b.slice(Math.max(0, t - 59), t + 1).map((x) => x.c));
    const trail = b[t].c < high60 - 3 * atr ? 1 : 0;
    const trend = t >= 199 && b[t].c < b.slice(t - 199, t + 1).reduce((a, x) => a + x.c, 0) / 200 ? 1 : 0;
    rows.push([ticker, sectors[ticker] ?? "", date, t, b[t].c, atr, dates[t + 20], x20, trail, trend].join(","));
  }
}
writeFileSync(`${DIR}/exit-decisions.csv`, rows.join("\n") + "\n");
console.log(`${rows.length - 1} decisions`);
