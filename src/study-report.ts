// Markdown digest of a `cli.ts study` result, with the pre-registered decision rules (design.md §9) evaluated
// mechanically. Pure; the CLI wrapper reads a file.   node src/study-report.ts study.json > summary.md
import * as fs from "node:fs";
import { isMain } from "./is-main.ts";

const n = (x: unknown, d = "–") => (x === null || x === undefined || (typeof x === "number" && !Number.isFinite(x)) ? d : String(x));
const st = (s: any) => (s?.n ? `${n(s.mean_bps)} bps (t ${n(s.t)}, ${n(s.n_blocks)} blk)` : "–");
const dy = (s: any) => (s?.n_days ? `${n(s.mean_bps_day)} bps/day (NW t ${n(s.t_nw)})` : "–");
const pass = (t: unknown, hurdle: number) => typeof t === "number" && t >= hurdle;

export interface Verdicts {
  sC: { train: boolean; test: boolean; promote: boolean; retire: boolean };
  sE: { train: boolean; test: boolean; changeEntry: boolean };
}

/** The two pre-registered decision rules, from the headline daily net t (S-C) and B-A daily t (S-E). */
export function decide(r: any): Verdicts {
  const h = r.options?.hurdle ?? 3;
  const c = (p: any) => pass(p?.delay?.headline_d5_minus_d0_net?.daily?.t_nw, h) && pass(p?.delay?.headline_d5_minus_d0_net?.block?.t, h);
  const e = (p: any) => pass(p?.entry?.headline_B_minus_A?.all?.daily?.t_nw, h) && pass(p?.entry?.headline_B_minus_A?.all?.block?.t, h);
  const sCtr = c(r.train);
  const sCte = c(r.test);
  const sEtr = e(r.train);
  const sEte = e(r.test);
  return {
    sC: { train: sCtr, test: sCte, promote: sCtr && sCte, retire: !sCtr && !sCte },
    sE: { train: sEtr, test: sEte, changeEntry: sEtr && sEte },
  };
}

function period(title: string, p: any): string[] {
  if (!p?.n) return [`### ${title}`, "", "No decisions.", ""];
  const o = [`### ${title}`, "", `${p.n} decisions.`, ""];
  o.push("**S-D1 placebo decomposition** (1 ATR limit, 20 sessions, chase; edge = carry + entry + cross)", "", "| Verdict | n | Fill rate | Edge (block) | SPY carry | Entry advantage |", "|---|---|---|---|---|---|");
  for (const v of ["FAIR", "STRETCHED", "PREMIUM"]) {
    const x = p.d1[v];
    o.push(`| ${v} | ${x.n} | ${n(x.fill_rate)}% | ${st(x.edge)} | ${st(x.carry)} | ${st(x.entry)} |`);
  }
  o.push("", "**S-D2 Fama-MacBeth** (60-session excess, bps per 1 sd of the regressor, Newey-West t)", "");
  const fm = (name: string, m: any) => `${name}: ` + m.slopes.map((s: any) => `${s.name} ${Math.round(s.mean * 1e4)} (t ${n(s.t)})`).join("; ") + ` [${m.n_dates} dates, R² ${n(m.mean_r2)}]`;
  o.push("- " + fm("model 1", p.d2.model1_e60), "- " + fm("model 2", p.d2.model2_e60), "- " + fm("model 2, 21-session excess", p.d2.model2_e21), "");
  o.push("**S-D3 decile 10 minus decile 1 of buy-now excess, bps, by horizon**", "", "| Component | sessions 1-5 | 1-21 | 22-60 | 1-60 |", "|---|---|---|---|---|");
  for (const [k, hz] of Object.entries<any>(p.d3.horizon_deciles)) {
    const gap = (rows: any[]) => (rows?.length === 10 && rows[9].mean_bps !== null && rows[0].mean_bps !== null ? rows[9].mean_bps - rows[0].mean_bps : "–");
    o.push(`| \`${k}\` | ${gap(hz.sessions_1_5)} | ${gap(hz.sessions_1_21)} | ${gap(hz.sessions_22_60)} | ${gap(hz.sessions_1_60)} |`);
  }
  const d = p.delay;
  o.push("", `**S-C delay test** (${d.n_events} events, ${d.n_placebo} placebo decisions). Net of placebo, bps vs buying at the next open:`, "", "| Delay | Event | Placebo | Net (block) |", "|---|---|---|---|");
  for (const k of ["d1", "d3", "d5", "d10"]) o.push(`| ${k} | ${st(d.delays[k].event)} | ${st(d.delays[k].placebo)} | ${st(d.delays[k].net)} |`);
  const hd = d.headline_d5_minus_d0_net;
  o.push("", `**Headline d5 - d0, net of placebo:** block ${st(hd.block)}; daily ${dy(hd.daily)}; event-only daily ${dy(hd.event_daily)}.`, "");
  o.push("Splits (descriptive): " + Object.entries<any>(d.splits).map(([k, v]) => `${k} ${st(v.net_d5)} (${v.n_events} ev)`).join("; "), `Raw-burst event definition: ${st(d.raw_burst_event.net_d5)} (${d.raw_burst_event.n_events} events).`, "");
  const e = p.entry;
  o.push(`**S-E entry mechanics** (${e.n} decisions). Edge vs buying at the next open, 60 sessions:`, "", "| Arm | Fill rate | Edge (block) | Filled | Unfilled |", "|---|---|---|---|---|");
  for (const a of e.arms) o.push(`| ${a.id} | ${n(a.fill_rate)}% | ${st(a.edge_vs_market.h60)} | ${n(a.filled_edge.mean_bps)} | ${n(a.unfilled_edge.mean_bps)} |`);
  o.push("", "**Headline B - A, 60 sessions:**", "", "| Group | n | Block | Daily |", "|---|---|---|---|");
  for (const [g, v] of Object.entries<any>(e.headline_B_minus_A)) o.push(`| ${g} | ${v.n} | ${st(v.block)} | ${dy(v.daily)} |`);
  o.push("");
  return o;
}

export function studyMarkdown(r: any): string {
  if (r?.error) return `## entry-gate study\n\n**Failed:** ${r.error}\n`;
  const c = r.coverage ?? {};
  const v = decide(r);
  const hurdle = r.options?.hurdle;
  return [
    `## entry-gate registered studies — ${n(r.params_version)}`,
    "",
    ...((c.errors?.length ?? 0) > 0 ? [`> **INCOMPLETE RUN: ${c.errors.length} of ${n(c.requested)} tickers failed to fetch.** Do not interpret this run.`, ""] : []),
    ...(r.data_quality && r.data_quality.n_suspect > 0
      ? [`> **DATA QUALITY: ${r.data_quality.n_suspect} of ${r.data_quality.n_decisions} decisions contain a one-day move of at least 50% or a 60-session return above 500%** (tickers: ${r.data_quality.suspect_tickers.slice(0, 15).join(", ")}${r.data_quality.suspect_tickers.length > 15 ? ", ..." : ""}). Daily-series statistics are unreliable until these are explained.`, ""]
      : []),
    `Window ${n(r.window?.[0])} to ${n(r.window?.[1])}; test from ${n(r.options?.testFrom)}. ${n(c.studied)} of ${n(c.requested)} tickers studied. Hurdle t ${n(hurdle)} over ${n(r.options?.arms_registered)} registered arms.`,
    ...(r.notes?.length ? ["", ...r.notes.map((x: string) => `- ${x}`)] : []),
    "",
    "### Pre-registered decisions (mechanical)",
    "",
    `- **S-C (option c):** headline clears the hurdle on train: ${v.sC.train}; on test: ${v.sC.test}. **${v.sC.promote ? "Promote the cell (limit-cap use only, human decision)." : v.sC.retire ? "Fails in both periods: retire the verdict (option b)." : "Mixed: neither promote nor retire; see the periods."}**`,
    `- **S-E (option d):** B - A clears the hurdle on train: ${v.sE.train}; on test: ${v.sE.test}. **${v.sE.changeEntry ? "A below-close limit beats the status quo in both periods: raise it with the caller." : "Keep the status quo."}** (Only B - A is eligible; no other arm was pre-named.)`,
    "",
    ...period("Train (tuning allowed)", r.train),
    ...period("Test (held out: read, never tune)", r.test),
  ].join("\n");
}

if (isMain(import.meta.url)) {
  const f = process.argv[2];
  if (!f) {
    console.error("Usage: study-report.ts study.json");
    process.exit(1);
  }
  let r: any;
  try {
    r = JSON.parse(fs.readFileSync(f, "utf8"));
  } catch (e: any) {
    r = { error: `not JSON: ${String(e?.message ?? e).slice(0, 200)}` };
  }
  console.log(studyMarkdown(r));
}
