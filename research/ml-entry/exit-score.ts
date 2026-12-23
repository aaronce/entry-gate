// S-P scoring: gain from selling into SPY, and separation between kept and sold names, as daily series.
import { readFileSync, writeFileSync } from "node:fs";
import { day } from "../../src/indicators.ts";
import { dailySeries, dailyStat, type DailyPath } from "../../src/calendar.ts";
import { TEST_FROM, tHurdle } from "../../src/variants.ts";
import { DIR, bars } from "./load.ts";

const RULES = ["model", "trail", "trend", "vol", "shuffled"] as const;
const H = 20, COST = 1e-3, SHARE = 0.2;
const [head, ...lines] = readFileSync(`${DIR}/exit.csv`, "utf8").trim().split("\n");
const cols = head.split(",");
const rows = lines.map((l) => {
  const o: any = Object.fromEntries(l.split(",").map((v, i) => [cols[i], v]));
  for (const k of ["t", "x20", ...RULES]) o[k] = Number(o[k]);
  return o;
});

// Ranked rules sell a fixed share of each date: the lowest model / shuffled scores, the highest volatility.
const byDate = new Map<string, any[]>();
for (const r of rows) (byDate.get(r.date) ?? byDate.set(r.date, []).get(r.date)!).push(r);
for (const g of byDate.values()) for (const [rule, sign] of [["model", 1], ["shuffled", 1], ["vol", -1]] as const) {
  [...g].sort((a, b) => sign * (a[rule] - b[rule])).forEach((r, i) => (r[`sell_${rule}`] = i < SHARE * g.length));
}
for (const r of rows) { r.sell_trail = r.trail === 1; r.sell_trend = r.trend === 1; }

const spy = bars("SPY");
const spyAt = new Map(spy.map((b, i) => [day(b), i]));
const paths = new Map<string, DailyPath[]>();
const push = (k: string, p: DailyPath) => (paths.get(k) ?? paths.set(k, []).get(k)!).push(p);
const tally = new Map<string, { n: number; sum: number; beat: number }>();
let cur = "", b = spy, dates: string[] = [];
for (const r of rows) {
  if (r.ticker !== cur) { cur = r.ticker; b = bars(cur); dates = b.map(day); }
  if (dates[r.t] !== r.date) throw new Error(`misaligned ${cur} ${r.date}`);
  const stock = new Float32Array(H), gain = new Float32Array(H);
  const s0 = spyAt.get(r.date)!;
  for (let j = 0; j < H; j++) {
    const k = r.t + 1 + j, m = s0 + 1 + j;
    stock[j] = j === 0 ? b[k].c / b[k].o - 1 : b[k].c / b[k - 1].c - 1;
    const bench = j === 0 ? spy[m].c / spy[m].o - 1 : spy[m].c / spy[m - 1].c - 1;
    gain[j] = bench - stock[j] - (j === 0 ? COST : 0);
  }
  const period = r.date < TEST_FROM ? "train" : "test";
  for (const rule of RULES) {
    const sold = r[`sell_${rule}`];
    push(`${rule} ${period} ${sold}`, { dates, offset: r.t + 1, values: stock });
    if (sold) push(`${rule} ${period} gain`, { dates, offset: r.t + 1, values: gain });
    const k = `${rule} ${period} ${sold}`;
    const a = tally.get(k) ?? tally.set(k, { n: 0, sum: 0, beat: 0 }).get(k)!;
    a.n++; a.sum += r.x20; a.beat += r.x20 < 0 ? 1 : 0;
  }
}

const hurdle = tHurdle();
const stat = (v: number[]) => { const s = dailyStat(v, hurdle); return { bps_day: s.mean_bps_day, t: s.t_nw }; };
const separation = (rule: string, period: string) => {
  const kept = dailySeries(paths.get(`${rule} ${period} false`)!), sold = dailySeries(paths.get(`${rule} ${period} true`)!);
  const other = new Map(sold.dates.map((d, i) => [d, sold.values[i]]));
  return new Map(kept.dates.flatMap((d, i) => (other.has(d) ? [[d, kept.values[i] - other.get(d)!] as const] : [])));
};
const cell = (k: string) => {
  const a = tally.get(k)!;
  return { n: a.n, excess20_bps: +((a.sum / a.n) * 1e4).toFixed(1), lagged_spy_pct: +((a.beat / a.n) * 100).toFixed(1) };
};
const result: any = { hurdle, rules: {} };
for (const rule of RULES) for (const period of ["train", "test"]) {
  const sep = separation(rule, period);
  const vs = (c: string) => { const o = separation(c, period); return stat([...sep].flatMap(([d, v]) => (o.has(d) ? [v - o.get(d)!] : []))); };
  result.rules[`${rule} ${period}`] = {
    sold: cell(`${rule} ${period} true`), kept: cell(`${rule} ${period} false`),
    gain: stat(dailySeries(paths.get(`${rule} ${period} gain`)!).values),
    separation: stat([...sep.values()]),
    ...(rule === "model" ? { vs_vol: vs("vol"), vs_shuffled: vs("shuffled") } : {}),
  };
}
const R = result.rules;
const base = (rule: string) => ["gain", "separation"].every((k) => R[`${rule} test`][k].bps_day > 0 && R[`${rule} test`][k].t >= hurdle && R[`${rule} train`][k].bps_day > 0);
result.pass = {
  model: base("model") && ["vs_vol", "vs_shuffled"].every((k) => R["model test"][k].bps_day > 0 && R["model test"][k].t >= hurdle && R["model train"][k].bps_day > 0),
  trail: base("trail"), trend: base("trend"),
};
writeFileSync(`${DIR}/exit-result.json`, JSON.stringify(result, null, 1));
console.log(JSON.stringify(result));
