// S-Q (design.md §9): the 3-session, member-relative reaction to an 8-K item 2.02 filing, as an entry and an exit.
import { readFileSync, writeFileSync } from "node:fs";
import { day, type Bar } from "../../src/indicators.ts";
import { scoreDecision } from "../../src/replay.ts";
import { LOOKBACK_CHECK, contiguous, spyIndexOf } from "../../src/contiguity.ts";
import { dailySeries, dailyStat, type DailyPath } from "../../src/calendar.ts";
import { isMemberOn, parseMembershipCsv } from "../../src/universe.ts";
import { TEST_FROM, tHurdle } from "../../src/variants.ts";
import { DIR, bars, universe } from "../ml-entry/load.ts";

const COST = 0.002, HORIZONS = [60, 20] as const, GAP_DAYS = 45;
const spells = parseMembershipCsv(readFileSync("universe/sp500_membership.csv", "utf8"));
const filings: Record<string, string[]> = JSON.parse(readFileSync(`${DIR}/filings.json`, "utf8"));
const spy = bars("SPY");
const cal = spy.map(day);
const spyIndex = spyIndexOf(spy);
const { tickers } = universe();
const series = new Map<string, { b: Bar[]; dates: string[]; at: Map<string, number> }>();
for (const t of tickers) {
  const b = bars(t), dates = b.map(day);
  series.set(t, { b, dates, at: new Map(dates.map((d, i) => [d, i])) });
}

// Equal-weight index of the members of each day (daily rebalanced).
const sum = new Float64Array(cal.length), count = new Int32Array(cal.length);
for (const [t, s] of series) for (let i = 1; i < s.b.length; i++) {
  const k = spyIndex.get(s.dates[i]);
  if (k === undefined || k === 0 || s.dates[i - 1] !== cal[k - 1] || !isMemberOn(spells, t, cal[k])) continue;
  sum[k] += s.b[i].c / s.b[i - 1].c - 1;
  count[k]++;
}
const level = [1];
for (let k = 1; k < cal.length; k++) level.push(level[k - 1] * (1 + (count[k] ? sum[k] / count[k] : 0)));
const index = new Map(cal.map((d, k) => [d, level[k]]));

const ny = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const local = (iso: string) => {
  const p = Object.fromEntries(ny.formatToParts(new Date(iso)).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, minute: Number(p.hour) * 60 + Number(p.minute) };
};
/** First session on or after `date` (strictly after when `after`). */
const sessionFrom = (date: string, after: boolean) => {
  let lo = 0, hi = cal.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (cal[m] < date || (after && cal[m] === date)) lo = m + 1; else hi = m; }
  return lo;
};

interface Ev { ticker: string; date: string; quarter: string; timing: string; reaction: number; x: Record<number, number>; path: Record<number, DailyPath> }
const events: Ev[] = [];
const dropped = { not_member: 0, no_bars: 0, repeat: 0 };
for (const [ticker, list] of Object.entries(filings)) {
  const s = series.get(ticker)!;
  let last = -Infinity;
  for (const iso of list) {
    const when = Date.parse(iso);
    if (when - last < GAP_DAYS * 86400e3) { dropped.repeat++; continue; }
    last = when;
    const { date, minute } = local(iso);
    const trading = spyIndex.has(date);
    const k = sessionFrom(date, minute >= 16 * 60);
    if (k < 1 || k >= cal.length) continue;
    const R = cal[k];
    if (!isMemberOn(spells, ticker, R)) { dropped.not_member++; continue; }
    const i = s.at.get(R);
    const t = i === undefined ? -1 : i + 1; // decision: close of R+1
    if (i === undefined || i < 1 || t + 60 >= s.b.length || !contiguous(s.dates, i - Math.min(i, LOOKBACK_CHECK), t, spyIndex) || !contiguous(s.dates, t, t + 60, spyIndex)) { dropped.no_bars++; continue; }
    const reaction = s.b[t].c / s.b[i - 1].c - 1 - (level[k + 1] / level[k - 1] - 1);
    const x: Ev["x"] = {}, path: Ev["path"] = {};
    for (const h of HORIZONS) {
      x[h] = scoreDecision(s.b, index, t, s.b[t].c, { waitSessions: 5, horizon: h })!.excess[h]!;
      const values = new Float32Array(h);
      for (let j = 0; j < h; j++) {
        const n = t + 1 + j, m = k + 2 + j;
        const stock = j === 0 ? s.b[n].c / s.b[n].o - 1 : s.b[n].c / s.b[n - 1].c - 1;
        values[j] = stock - (level[m] / level[m - 1] - 1);
      }
      path[h] = { dates: s.dates, offset: t + 1, values };
    }
    const timing = !trading ? "non-session" : minute >= 16 * 60 ? "after close" : minute < 9 * 60 + 30 ? "pre-market" : "market hours";
    events.push({ ticker, date: R, quarter: `${R.slice(0, 4)}Q${Math.ceil(Number(R.slice(5, 7)) / 3)}`, timing, reaction, x, path });
  }
}

// Cut-offs from the previous calendar quarter only.
const byQ = new Map<string, number[]>();
for (const e of events) (byQ.get(e.quarter) ?? byQ.set(e.quarter, []).get(e.quarter)!).push(e.reaction);
const prev = (q: string) => (q.endsWith("Q1") ? `${Number(q.slice(0, 4)) - 1}Q4` : `${q.slice(0, 5)}${Number(q.slice(5)) - 1}`);
const quantile = (v: number[], p: number) => { const s = [...v].sort((a, b) => a - b); return s[Math.floor(p * (s.length - 1))]; };
const fifth = (e: Ev): number | null => {
  const base = byQ.get(prev(e.quarter));
  if (!base || base.length < 50) return null;
  let f = 1;
  for (const p of [0.2, 0.4, 0.6, 0.8]) if (e.reaction > quantile(base, p)) f++;
  return f;
};
const scored = events.map((e) => ({ ...e, fifth: fifth(e) })).filter((e) => e.fifth !== null);

const hurdle = tHurdle();
const mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length;
const bps = (v: number) => +(v * 1e4).toFixed(1);
const arm = (es: typeof scored, sign: 1 | -1, h: number) => {
  const paths = es.map((e) => {
    const v = Float32Array.from(e.path[h].values, (x) => sign * x);
    v[0] -= COST;
    return { ...e.path[h], values: v };
  });
  const d = dailyStat(dailySeries(paths).values, hurdle);
  const q = new Map<string, number[]>();
  for (const e of es) (q.get(e.quarter) ?? q.set(e.quarter, []).get(e.quarter)!).push(sign * e.x[h] - COST);
  const qm = [...q.values()].map(mean);
  const m = mean(qm), sd = Math.sqrt(qm.reduce((a, v) => a + (v - m) ** 2, 0) / (qm.length - 1));
  return { n: es.length, per_event_bps: bps(mean(es.map((e) => sign * e.x[h] - COST))), bps_day: d.mean_bps_day, t: d.t_nw, quarters: qm.length, t_quarter: +(m / (sd / Math.sqrt(qm.length))).toFixed(2) };
};
const result: any = { hurdle, events: events.length, scored: scored.length, dropped, periods: {}, byYear: {}, byTiming: {} };
for (const period of ["train", "test"]) {
  const es = scored.filter((e) => (e.date < TEST_FROM) === (period === "train"));
  const top = es.filter((e) => e.fifth === 5), bot = es.filter((e) => e.fifth === 1);
  result.periods[period] = Object.fromEntries(HORIZONS.map((h) => [h, {
    entry: arm(top, 1, h), exit: arm(bot, -1, h),
    excess_by_fifth_bps: [1, 2, 3, 4, 5].map((f) => bps(mean(es.filter((e) => e.fifth === f).map((e) => e.x[h])))),
  }]));
}
for (const y of [...new Set(scored.map((e) => e.date.slice(0, 4)))].sort()) {
  const es = scored.filter((e) => e.date.startsWith(y));
  result.byYear[y] = { n: es.length, ...Object.fromEntries([["top", 5], ["bottom", 1]].map(([k, f]) => [k, bps(mean(es.filter((e) => e.fifth === f).map((e) => e.x[60])))])) };
}
for (const k of ["pre-market", "after close", "market hours", "non-session"]) {
  const es = scored.filter((e) => e.timing === k);
  if (es.length) result.byTiming[k] = { n: es.length, ...Object.fromEntries([["top", 5], ["bottom", 1]].map(([n, f]) => { const v = es.filter((e) => e.fifth === f).map((e) => e.x[60]); return [n, v.length ? bps(mean(v)) : null]; })) };
}
result.pass = Object.fromEntries(["entry", "exit"].map((a) => {
  const te = result.periods.test[60][a], tr = result.periods.train[60][a];
  return [a, te.bps_day > 0 && te.t >= hurdle && tr.bps_day > 0];
}));
writeFileSync(`${DIR}/earnings-result.json`, JSON.stringify(result, null, 1));
console.log(JSON.stringify(result));
