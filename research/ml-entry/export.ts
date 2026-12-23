// S-N: the decision list and the training target. ATR14 comes from the gate's own anchors (bars before t).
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
const rows = ["ticker,sector,date,t,close,atr14,end20,y,end60,x60"];
let noBars = 0, gap = 0;
for (const ticker of tickers) {
  const b = bars(ticker);
  if (!b.length) { noBars++; continue; }
  const dates = b.map(day);
  for (let t = MIN_BARS; t + 60 < b.length; t++) {
    const date = dates[t];
    if (!sample.has(date) || !isMemberOn(spells, ticker, date)) continue;
    if (!contiguous(dates, t - Math.min(t, LOOKBACK_CHECK), t, spyIndex) || !contiguous(dates, t, t + 60, spyIndex)) { gap++; continue; }
    const atr = computeAnchors(b.slice(0, t)).atr14;
    if (!(atr > 0)) continue;
    let low = Infinity;
    for (let k = t + 1; k <= t + 20; k++) low = Math.min(low, b[k].l);
    // S-O target: the shared scorer's 60-session excess over SPY (the limit passed here does not affect it).
    const x60 = scoreDecision(b, spyClose, t, b[t].c, { waitSessions: 20, horizon: 60 })!.excess[60];
    rows.push([ticker, sectors[ticker] ?? "", date, t, b[t].c, atr, dates[t + 20], Math.max(0, (b[t].c - low) / atr), dates[t + 60], x60 ?? ""].join(","));
  }
}
writeFileSync(`${DIR}/decisions.csv`, rows.join("\n") + "\n");
console.log(`${rows.length - 1} decisions; ${noBars} of ${tickers.length} tickers without bars; ${gap} dropped for gaps`);
