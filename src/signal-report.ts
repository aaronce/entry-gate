// Markdown digest of a `signals` run (S-G or S-H). Usage: node src/signal-report.ts signals.json
import * as fs from "node:fs";
import { isMain } from "./is-main.ts";

export function signalDigest(j: any): string {
  const L: string[] = [];
  L.push(`## ${j.study ?? "S-G"} signals (${j.params_version}), window ${j.window?.join(" to ")}`);
  if (j.notes?.length) L.push("", ...j.notes.map((n: string) => `> ${n}`));
  const cov = j.coverage ?? {};
  L.push("", `Coverage: ${cov.studied}/${cov.requested} tickers, ${j.train_decisions} train and ${j.test_decisions} test decisions, ${cov.dropped_gap} dropped by the contiguity rule. Hurdle |t| >= ${j.hurdle}. Test from ${j.test_from}.`);
  L.push("", `**Candidates (hurdle in train and test with one sign, Romano-Wolf p < 0.05 in test): ${j.candidates?.length ? j.candidates.join(", ") : "none"}**`);
  if (Array.isArray(j.buckets) && j.buckets.length) {
    L.push("", "Average outcome by rating bucket (decision date, entry next open):", "", "| bucket | decisions | mean excess 20d % | mean excess 60d % | share of 60d negative |", "|---|---|---|---|---|");
    for (const b of j.buckets) L.push(`| ${b.bucket} | ${b.n} | ${b.mean_ex20_pct} | ${b.mean_ex60_pct} | ${b.share_ex60_negative} |`);
  }
  L.push("", `Probability of backtest overfitting (CSCV, ${j.pbo?.splits} splits): ${j.pbo?.pbo ?? "n/a"}`);
  const rows = (j.rows as any[]);
  const by = new Map<string, any>();
  for (const r of rows) (by.get(r.signal) ?? by.set(r.signal, {}).get(r.signal))[r.outcome] = r;
  const f = (x: any, d = 3) => (typeof x === "number" ? x.toFixed(d) : "n/a");
  L.push("", "| signal | train IC | train t | test IC | test t | RW p (test) | spread test | 60d test t | barrier test t |", "|---|---|---|---|---|---|---|---|---|");
  const order = [...by.entries()].sort((a, b) => Math.abs(b[1].ex20.test.t) - Math.abs(a[1].ex20.test.t));
  for (const [sn, o] of order) {
    L.push(`| ${sn} | ${f(o.ex20.train.ic)} | ${f(o.ex20.train.t, 2)} | ${f(o.ex20.test.ic)} | ${f(o.ex20.test.t, 2)} | ${f(o.ex20.rw_test, 3)} | ${f(o.ex20.test.spread * 1e4, 0)} bps | ${f(o.ex60.test.t, 2)} | ${f(o.tb20.test.t, 2)} |`);
  }
  return L.join("\n");
}

if (isMain(import.meta.url)) console.log(signalDigest(JSON.parse(fs.readFileSync(process.argv[2], "utf8"))));
