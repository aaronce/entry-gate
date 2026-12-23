// S-N scoring: every limit goes through replay.ts scoreDecision; differences are daily calendar-time series.
import { readFileSync, writeFileSync } from "node:fs";
import { day } from "../../src/indicators.ts";
import { scoreDecision, closesOf } from "../../src/replay.ts";
import { dailySeries, dailyStat, type DailyPath } from "../../src/calendar.ts";
import { TEST_FROM, tHurdle } from "../../src/variants.ts";
import { DIR, bars } from "./load.ts";

const SWEEP_COST = 5e-4;
const Q = ["25", "50", "75"] as const;
const ARMS = ["model", "const", "perm"] as const;
type Key = string; // `${arm}${q} ${period}`

const [head, ...lines] = readFileSync(`${DIR}/predictions.csv`, "utf8").trim().split("\n");
const cols = head.split(",");
const rows = lines.map((l) => Object.fromEntries(l.split(",").map((v, i) => [cols[i], v])));
const spy = closesOf(bars("SPY"));
const paths = new Map<Key, DailyPath[]>();
const skips = new Map<Key, DailyPath[]>();
const tally = new Map<Key, { n: number; filled: number; chase: number; skip: number }>();
const byYear = new Map<string, { n: number; model: number; const: number; perm: number }>();
const push = (m: Map<Key, DailyPath[]>, k: Key, p: DailyPath) => (m.get(k) ?? m.set(k, []).get(k)!).push(p);

let cur = "", b = bars("SPY"), dates: string[] = [];
for (const r of rows) {
  if (r.ticker !== cur) { cur = r.ticker; b = bars(cur); dates = b.map(day); }
  const t = Number(r.t);
  if (dates[t] !== r.date) throw new Error(`misaligned ${cur} ${r.date}`);
  const period = r.date < TEST_FROM ? "train" : "test";
  for (const q of Q) {
    const edge: Record<string, number> = {};
    for (const arm of ARMS) {
      const limit = Number(r.close) - Number(r[`${arm}${q}`]) * Number(r.atr14);
      const s = scoreDecision(b, spy, t, limit, { waitSessions: 20, horizon: 60 }, null, { dates, paths: true })!;
      const k = `${arm}${q} ${period}`;
      push(paths, k, s.path_chase!);
      push(skips, k, s.path_skip!);
      const a = tally.get(k) ?? tally.set(k, { n: 0, filled: 0, chase: 0, skip: 0 }).get(k)!;
      a.n++; a.filled += s.filled ? 1 : 0; a.chase += s.edge_chase; a.skip += s.edge_skip;
      edge[arm] = s.edge_chase;
    }
    if (q === "50") {
      const y = r.date.slice(0, 4);
      const a = byYear.get(y) ?? byYear.set(y, { n: 0, model: 0, const: 0, perm: 0 }).get(y)!;
      a.n++; a.model += edge.model; a.const += edge.const; a.perm += edge.perm;
    }
  }
}

const hurdle = tHurdle();
const series = (m: Map<Key, DailyPath[]>, k: Key) => dailySeries(m.get(k)!);
const minus = (a: { dates: string[]; values: number[] }, c: { dates: string[]; values: number[] }) => {
  const other = new Map(c.dates.map((d, i) => [d, c.values[i]]));
  return a.dates.flatMap((d, i) => (other.has(d) ? [a.values[i] - other.get(d)!] : []));
};
const stat = (v: number[]) => { const s = dailyStat(v, hurdle); return { bps_day: s.mean_bps_day, t: s.t_nw }; };
const result: any = { hurdle, arms: {}, byYear: {} };
for (const q of Q) for (const period of ["train", "test"]) {
  const m = series(paths, `model${q} ${period}`);
  // Against buy-now: charge the SPY round trip once per decision, on its first day.
  const charged = dailySeries(paths.get(`model${q} ${period}`)!.map((p) => {
    const v = Float32Array.from(p.values); v[0] -= SWEEP_COST; return { ...p, values: v };
  }));
  const t = (arm: string) => tally.get(`${arm}${q} ${period}`)!;
  result.arms[`q${q} ${period}`] = {
    n: t("model").n,
    fill: Object.fromEntries(ARMS.map((a) => [a, +(t(a).filled / t(a).n).toFixed(3)])),
    edge_per_decision_bps: Object.fromEntries(ARMS.map((a) => [a, +((t(a).chase / t(a).n) * 1e4).toFixed(1)])),
    skip_edge_bps: Object.fromEntries(ARMS.map((a) => [a, +((t(a).skip / t(a).n) * 1e4).toFixed(1)])),
    vs_buy_now: stat(charged.values),
    vs_const: stat(minus(m, series(paths, `const${q} ${period}`))),
    vs_perm: stat(minus(m, series(paths, `perm${q} ${period}`))),
    skip_vs_const: stat(minus(series(skips, `model${q} ${period}`), series(skips, `const${q} ${period}`))),
  };
}
for (const [y, a] of [...byYear].sort()) result.byYear[y] = { n: a.n, ...Object.fromEntries(ARMS.map((k) => [k, +((a[k] / a.n) * 1e4).toFixed(1)])) };
const three = (p: string) => ["vs_buy_now", "vs_const", "vs_perm"].map((k) => result.arms[`q50 ${p}`][k]);
result.pass = three("test").every((s) => s.bps_day > 0 && s.t >= hurdle) && three("train").every((s) => s.bps_day > 0);
writeFileSync(`${DIR}/result.json`, JSON.stringify(result, null, 1));
console.log(JSON.stringify(result, null, 1));
