// S-O scoring: picks (top 30% of each date) against the rest, as daily calendar-time series.
import { readFileSync, writeFileSync } from "node:fs";
import { day } from "../../src/indicators.ts";
import { dailySeries, dailyStat, type DailyPath } from "../../src/calendar.ts";
import { TEST_FROM, tHurdle } from "../../src/variants.ts";
import { DIR, bars } from "./load.ts";

const RULES = ["model", "vol", "shuffled"] as const;
const H = 60;
const [head, ...lines] = readFileSync(`${DIR}/ranking.csv`, "utf8").trim().split("\n");
const cols = head.split(",");
const rows = lines.map((l) => {
  const o: any = Object.fromEntries(l.split(",").map((v, i) => [cols[i], v]));
  for (const k of ["t", "x60", ...RULES]) o[k] = Number(o[k]);
  return o;
});

// Percentile (0..1] of each score within its date.
const byDate = new Map<string, any[]>();
for (const r of rows) (byDate.get(r.date) ?? byDate.set(r.date, []).get(r.date)!).push(r);
for (const g of byDate.values()) for (const k of [...RULES, "x60"]) {
  [...g].sort((a, b) => a[k] - b[k]).forEach((r, i) => (r[`p_${k}`] = (i + 1) / g.length));
}

const paths = new Map<string, DailyPath[]>(); // `${rule} ${period} ${picked}`
const tally = new Map<string, { n: number; sum: number; lost: number }>();
const add = (k: string, x: number) => {
  const a = tally.get(k) ?? tally.set(k, { n: 0, sum: 0, lost: 0 }).get(k)!;
  a.n++; a.sum += x; a.lost += x < 0 ? 1 : 0;
};
let cur = "", b = bars("SPY"), dates: string[] = [];
for (const r of rows) {
  if (r.ticker !== cur) { cur = r.ticker; b = bars(cur); dates = b.map(day); }
  if (dates[r.t] !== r.date) throw new Error(`misaligned ${cur} ${r.date}`);
  const values = new Float32Array(H);
  for (let j = 0; j < H; j++) {
    const k = r.t + 1 + j;
    values[j] = j === 0 ? b[k].c / b[k].o - 1 : b[k].c / b[k - 1].c - 1;
  }
  const period = r.date < TEST_FROM ? "train" : "test";
  for (const rule of RULES) {
    const picked = r[`p_${rule}`] > 0.7;
    const key = `${rule} ${period} ${picked}`;
    (paths.get(key) ?? paths.set(key, []).get(key)!).push({ dates, offset: r.t + 1, values });
    add(key, r.x60);
  }
  add(`decile ${period} ${Math.ceil(r.p_model * 10 - 1e-9)}`, r.x60);
  add(`year ${r.date.slice(0, 4)} ${r.p_model > 0.7}`, r.x60);
}

const hurdle = tHurdle();
const spread = (rule: string, period: string) => {
  const a = dailySeries(paths.get(`${rule} ${period} true`)!);
  const c = dailySeries(paths.get(`${rule} ${period} false`)!);
  const other = new Map(c.dates.map((d, i) => [d, c.values[i]]));
  return new Map(a.dates.flatMap((d, i) => (other.has(d) ? [[d, a.values[i] - other.get(d)!] as const] : [])));
};
const stat = (v: number[]) => { const s = dailyStat(v, hurdle); return { bps_day: s.mean_bps_day, t: s.t_nw }; };
const cell = (k: string) => {
  const a = tally.get(k)!;
  return { n: a.n, excess60_bps: +((a.sum / a.n) * 1e4).toFixed(1), lost_pct: +((a.lost / a.n) * 100).toFixed(1) };
};
const result: any = { hurdle, periods: {}, byYear: {} };
for (const period of ["train", "test"]) {
  const m = spread("model", period);
  const vs = (rule: string) => { const c = spread(rule, period); return stat([...m].flatMap(([d, v]) => (c.has(d) ? [v - c.get(d)!] : []))); };
  // Mean within-date rank correlation of the model's score with the outcome.
  const ics = [...byDate.entries()].filter(([d]) => (d < TEST_FROM) === (period === "train")).map(([, g]) => {
    const x = g.map((r) => r.p_model), y = g.map((r) => r.p_x60);
    const mx = x.reduce((a, v) => a + v, 0) / x.length, my = y.reduce((a, v) => a + v, 0) / y.length;
    let xy = 0, xx = 0, yy = 0;
    for (let i = 0; i < x.length; i++) { xy += (x[i] - mx) * (y[i] - my); xx += (x[i] - mx) ** 2; yy += (y[i] - my) ** 2; }
    return xy / Math.sqrt(xx * yy);
  });
  result.periods[period] = {
    picks: cell(`model ${period} true`), rest: cell(`model ${period} false`),
    spread: stat([...m.values()]), vs_vol: vs("vol"), vs_shuffled: vs("shuffled"),
    vol_spread: stat([...spread("vol", period).values()]), shuffled_spread: stat([...spread("shuffled", period).values()]),
    vol_picks: cell(`vol ${period} true`), mean_ic: +(ics.reduce((a, v) => a + v, 0) / ics.length).toFixed(4),
    deciles_excess_bps: Array.from({ length: 10 }, (_, i) => cell(`decile ${period} ${i + 1}`).excess60_bps),
  };
}
for (const y of [...new Set(rows.map((r) => r.date.slice(0, 4)))].sort()) {
  result.byYear[y] = { picks: cell(`year ${y} true`).excess60_bps, rest: cell(`year ${y} false`).excess60_bps };
}
const P = result.periods;
result.pass = ["spread", "vs_vol", "vs_shuffled"].every((k) => P.test[k].bps_day > 0 && P.test[k].t >= hurdle && P.train[k].bps_day > 0)
  && ["train", "test"].every((p) => P[p].picks.excess60_bps - 5 > 0);
writeFileSync(`${DIR}/rank-result.json`, JSON.stringify(result, null, 1));
console.log(JSON.stringify(result, null, 1));
