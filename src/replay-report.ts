// Markdown digest of a `cli.ts replay` result, for a CI job summary or a quick read. Pure; the CLI wrapper reads a file.
//
//   node src/replay-report.ts replay.json > summary.md
import * as fs from "node:fs";
import { isMain } from "./is-main.ts";

const n = (x: unknown, d = "–") => (x === null || x === undefined ? d : String(x));
const bpsT = (s: any) => (s?.n ? `${n(s.mean_bps)} bps (t ${n(s.t)}, n ${s.n})` : "–");
const dayT = (s: any) => (s?.n_days ? `${n(s.mean_bps_day)} bps/day (NW t ${n(s.t_nw)}, DSR ${n(s.dsr)})` : "–");

function part(title: string, s: any): string[] {
  if (!s || !s.n) return [`### ${title}`, "", "No decisions.", ""];
  const v = s.by_verdict;
  const out = [`### ${title}`, "", `${s.n} decisions, ${n(s.date_range?.[0])} to ${n(s.date_range?.[1])}.`, ""];
  out.push("| Verdict | n | Buy-now excess vs SPY, 60 sessions | Wait then chase (block) | Wait then chase (daily, headline) | Wait then skip | Range reached |");
  out.push("|---|---|---|---|---|---|---|");
  for (const k of ["FAIR", "STRETCHED", "PREMIUM"]) {
    const x = v[k];
    out.push(`| ${k} | ${x.n} | ${bpsT(x.excess_now)} | ${k === "FAIR" ? "–" : bpsT(x.edge_chase)} | ${k === "FAIR" ? "–" : dayT(x.daily_chase)} | ${k === "FAIR" ? "–" : bpsT(x.edge_skip)} | ${k === "FAIR" ? "–" : `${n(x.fill_rate)}%`} |`);
  }
  out.push("", "**Winner side (E8): PREMIUM minus FAIR buy-now excess, bps**", "");
  const hs = Object.keys(s.headline?.premium_minus_fair_bps ?? {});
  out.push(`| ${hs.map((h) => `${h} sessions`).join(" | ")} |`, `|${hs.map(() => "---").join("|")}|`, `| ${hs.map((h) => n(s.headline.premium_minus_fair_bps[h])).join(" | ")} |`, "");
  const p = v.PREMIUM;
  out.push("**PREMIUM wait length** (edge_chase): " + (p.wait_sensitivity ?? []).map((w: any) => `${w.wait_sessions}d ${bpsT(w.edge_chase)}`).join("; "));
  const pd = p.placebo;
  if (pd) {
    out.push("", `**Placebo control (P6)**: PREMIUM wait edge minus the same wait on FAIR at matched depth (weights ${JSON.stringify(pd.weights)}): ` +
      `placebo edge ${bpsT(pd.placebo_edge_chase)}; **net ${bpsT(pd.did_block)}**; daily ${dayT(pd.did_daily)}.`);
  }
  out.push("", "**PREMIUM by fill week** (edge_chase): " + Object.entries(p.by_fill_week ?? {}).map(([k, w]: any) => `${k} ${bpsT(w.edge_chase)}`).join("; "));
  out.push("", "**Pre-registered predictions**", "", "| | Claim | Data agree? | Detail |", "|---|---|---|---|");
  for (const q of s.preregistered ?? []) out.push(`| ${q.id} | ${q.claim} | ${q.observed === null ? "not enough data" : q.observed ? "yes" : "**no**"} | ${q.detail} |`);
  const pr = s.promotion ?? {};
  out.push("", `**Promotion (design.md §7): ${pr.passes ? "PASSES" : "not met"}.** Daily NW t ${n(pr.premium_daily_t_nw)} (net of placebo ${n(pr.premium_did_t_nw)}) vs hurdle ${n(pr.t_hurdle)} (p ${n(pr.p_hurdle)}); block t ${n(pr.premium_edge_chase_t)} vs ${n(pr.t_required_blocks)} on ${n(pr.premium_edge_chase_n_blocks)} blocks; DSR ${n(pr.premium_daily_dsr)}; minimum detectable effect ${n(pr.mde_blocks_bps)} bps per decision / ${n(pr.mde_daily_bps_day)} bps per day; PREMIUM below FAIR: ${n(pr.premium_excess_below_fair)}.`, "");
  return out;
}

export function replayMarkdown(r: any): string {
  if (r?.error) return `## entry-gate replay\n\n**Failed:** ${r.error}\n`;
  const c = r.coverage ?? {};
  return [
    `## entry-gate replay — ${n(r.params_version)}`,
    "",
    ...((c.errors?.length ?? 0) > 0
      ? [`> **INCOMPLETE RUN: ${c.errors.length} of ${n(c.requested)} tickers failed to fetch.** The results below are biased towards the names that loaded; do not interpret them. First error: ${String(c.errors[0]).trim().slice(0, 160)}`, ""]
      : []),
    `Window ${n(r.window?.[0])} to ${n(r.window?.[1])}; held-out test from ${n(r.test_from)}.`,
    `Coverage: ${n(c.replayed)} of ${n(c.requested)} tickers replayed; ${c.no_bars?.length ?? 0} without bars, ${c.too_short?.length ?? 0} too short, ${c.errors?.length ?? 0} errors.`,
    ...(r.notes?.length ? ["", ...r.notes.map((x: string) => `- ${x}`)] : []),
    "",
    ...part("Train (tuning allowed)", r.train),
    ...part("Test (held out — read, never tune)", r.test),
  ].join("\n");
}

if (isMain(import.meta.url)) {
  const f = process.argv[2];
  if (!f) {
    console.error("Usage: replay-report.ts replay.json");
    process.exit(1);
  }
  const text = fs.readFileSync(f, "utf8");
  let r: any;
  try {
    r = JSON.parse(text);
  } catch {
    r = { error: `not JSON: ${text.slice(0, 300)}` };
  }
  console.log(replayMarkdown(r));
}
