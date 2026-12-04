// CLI (JSON in, JSON out; on failure {"error": "..."} and exit 1).
//
//   node src/cli.ts snapshot NVDA [AAPL ...] [--history] [--as-of YYYY-MM-DD] [--include timeframes,flow,book|all]
//   node src/cli.ts record '{"as_of":"2026-11-27","tickers":["NVDA",{"ticker":"AAPL","bought":true}]}'
//   node src/cli.ts report
//   node src/cli.ts replay [TICKER ...] [--years 9] [--every 5] [--membership sp500.csv] [--sectors members.json]
//                          [--test-from YYYY-MM-DD] [--fill-through-bps 10] [--no-vix]
//     Historical counterfactual. With --membership and no tickers it replays every name in the point-in-time universe,
//     scoring a decision only on dates the name was a member. --sectors adds sector-relative excess. VIX (FRED VIXCLS)
//     is attached unless --no-vix; a FRED failure just leaves it null. Output: train / test summaries split at
//     --test-from (default TEST_FROM) plus coverage.
import * as fs from "node:fs";
import { day, type Bar } from "./indicators.ts";
import { AlpacaData, fetchVixCloses } from "./market-data.ts";
import { PARAMS_VERSION } from "./premium.ts";
import { DEFAULT_REPLAY, closesOf, replayTicker, splitSummary, type DecisionOutcome } from "./replay.ts";
import { parseSubIndustry, themeIndices } from "./theme.ts";
import { isMemberOn, parseMembershipCsv, parseSectorMap, tickersInWindow } from "./universe.ts";
import { TEST_FROM } from "./variants.ts";
import { analyzeStudy, sampleDatesOf, STATUS_QUO_CAP_BPS, studyTickerDetailed, type Rec } from "./study.ts";
import { spyIndexOf } from "./contiguity.ts";
import { parseRecordInput, record, report } from "./shadow.ts";
import { normaliseTicker, snapshot } from "./service.ts";
import { isMain } from "./is-main.ts";
import { parseInclude } from "./extras.ts";
import { runScan, type BuyInput } from "./scan.ts";
import { spearman } from "./scan-stats.ts";
import { OSC_NAMES, MA_NAMES, ratingWord, tvSeries } from "./tvrating.ts";
import { fetchShortVolume } from "./finra.ts";
import { analyzeSignals, sigTicker, SUITE_G, SUITE_H, SUITE_I, SUITE_J, SUITE_K, SUITE_L, SUITE_M, type SigRec } from "./signal-study.ts";
import { summariseScan } from "./scan-stats.ts";

function loadEnv() {
  try {
    process.loadEnvFile(new URL("../.env", import.meta.url));
  } catch (err: any) {
    if (err?.code !== "ENOENT") throw err;
  }
}

function flags(argv: string[]) {
  const pos: string[] = [];
  const f: Record<string, string | true> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith("--") && a !== "--history") f[a.slice(2)] = argv[++i];
      else f[a.slice(2)] = true;
    } else pos.push(a);
  }
  return { pos, f };
}

const USAGE = "Usage: cli.ts snapshot TICKER... [--history] [--as-of YYYY-MM-DD] [--include timeframes,flow,book|all] | record '<json>' | report | scan BUYS.json | signals [TICKER...] [--suite g|h|i|j|k|l|m] [--years N] [--membership CSV] [--sectors JSON] [--test-from DATE] | study [TICKER...] [--years N] [--membership CSV] [--sectors JSON] [--test-from DATE] [--cap-bps N] | replay [TICKER...] [--years N] [--every N] [--membership CSV] [--sectors JSON] [--test-from DATE] [--fill-through-bps N] [--no-vix]";

export async function main(argv = process.argv.slice(2)) {
  loadEnv();
  const [sub, ...rest] = argv;
  const md = AlpacaData.fromEnv();
  const print = (x: unknown) => console.log(JSON.stringify(x, null, 2));
  if (sub === "snapshot") {
    const { pos, f } = flags(rest);
    if (pos.length === 0) throw new Error(USAGE);
    const asOf = typeof f["as-of"] === "string" ? f["as-of"] : undefined;
    const out = [];
    const include = parseInclude(typeof f.include === "string" ? f.include : undefined);
    for (const t of pos) out.push(await snapshot(md, t, { history: f.history === true, asOf, include }));
    return print(out.length === 1 ? out[0] : out);
  }
  if (sub === "record") {
    if (!rest[0]) throw new Error(USAGE);
    return print(await record(md, parseRecordInput(JSON.parse(rest[0]))));
  }
  if (sub === "report") return print(await report(md));
  if (sub === "replay") {
    const { pos, f } = flags(rest);
    const years = Number(f.years ?? 9);
    const every = Number(f.every ?? DEFAULT_REPLAY.every);
    const fillThroughBps = Number(f["fill-through-bps"] ?? DEFAULT_REPLAY.fillThroughBps);
    const testFrom = typeof f["test-from"] === "string" ? f["test-from"] : TEST_FROM;
    const sessions = Math.ceil(years * 252) + DEFAULT_REPLAY.horizon + 60;
    const opts = { ...DEFAULT_REPLAY, every, fillThroughBps };
    const spyBars = await md.dailyBars("SPY", sessions);
    if (spyBars.length === 0) throw new Error("no SPY bars");
    const spy = closesOf(spyBars);
    const replaySpyIndex = spyIndexOf(spyBars);
    const windowFrom = day(spyBars[0]);
    const windowTo = day(spyBars[spyBars.length - 1]);

    const spells = typeof f.membership === "string" ? parseMembershipCsv(fs.readFileSync(f.membership, "utf8")) : null;
    const sectorOf = typeof f.sectors === "string" ? parseSectorMap(JSON.parse(fs.readFileSync(f.sectors, "utf8"))) : new Map<string, string>();
    const tickers = pos.length ? pos.map(normaliseTicker) : spells ? tickersInWindow(spells, windowFrom, windowTo) : [];
    if (tickers.length === 0) throw new Error(USAGE);

    let vix: Map<string, number> | null = null;
    const notes: string[] = [];
    if (!f["no-vix"]) {
      try {
        vix = await fetchVixCloses();
      } catch (e: any) {
        notes.push(`VIX unavailable: ${e?.message ?? e}`);
      }
    }
    const sectorBars = new Map<string, Map<string, number>>();
    const sectorCloses = async (etf: string | undefined) => {
      if (!etf) return null;
      if (!sectorBars.has(etf)) sectorBars.set(etf, closesOf(await md.dailyBars(etf, sessions)));
      return sectorBars.get(etf)!;
    };

    const all: DecisionOutcome[] = [];
    const t0 = Date.now();
    // Progress on stderr (stdout carries only the JSON result), so a long CI run can be watched.
    const progress = (i: number) => {
      if (i % 25 === 0 || i === tickers.length) {
        console.error(`[replay] ${i}/${tickers.length} tickers, ${all.length} decisions, ${Math.round((Date.now() - t0) / 1000)}s`);
      }
    };
    const coverage = { requested: tickers.length, replayed: 0, no_bars: [] as string[], too_short: [] as string[], errors: [] as string[] };
    for (const [i, t] of tickers.entries()) {
      progress(i);
      let bars: Bar[];
      try {
        bars = await md.dailyBars(t, sessions);
      } catch (e: any) {
        coverage.errors.push(`${t}: ${e?.message ?? e}`);
        continue;
      }
      if (bars.length === 0) {
        coverage.no_bars.push(t);
        continue;
      }
      if (bars.length <= 60 + opts.horizon) {
        coverage.too_short.push(t);
        continue;
      }
      const o = replayTicker(bars, spy, opts, {
        ticker: t,
        sector: await sectorCloses(sectorOf.get(t)),
        vix,
        spyIndex: replaySpyIndex,
        isMember: spells ? (d) => isMemberOn(spells, t, d) : undefined,
      });
      if (o.length) coverage.replayed++;
      all.push(...o);
    }
    progress(tickers.length);
    if (spells) notes.push(`${coverage.no_bars.length} universe names had no bars from the data source (delisted or renamed): survivorship is reduced, not removed; delisting returns are not included`);
    if (coverage.errors.length) notes.push(`INCOMPLETE: ${coverage.errors.length} of ${coverage.requested} tickers failed to fetch after retries; results are biased towards the names that loaded. Do not interpret this run.`);
    return print({ params_version: PARAMS_VERSION, window: [windowFrom, windowTo], coverage, notes, ...splitSummary(all, testFrom, opts, PARAMS_VERSION) });
  }
  if (sub === "scan") {
    // Registered exploratory scan S-F (design.md §9): indicators the gate does not use, on a caller's buys.
    // Input: a local JSON file [{"ticker":"NVDA","date":"2026-05-29"}, ...] of decision dates (ET). Keep it and the output
    // out of the repo: they describe the caller's real trades.
    const { pos } = flags(rest);
    if (!pos[0]) throw new Error(USAGE);
    const buys: BuyInput[] = JSON.parse(fs.readFileSync(pos[0], "utf8"));
    const { scans, skipped } = await runScan(md, buys);
    return print({ params_version: PARAMS_VERSION, buys: buys.length, scanned: scans.length, skipped, forward_20: summariseScan(scans, "fwd"), to_date: summariseScan(scans, "now") });
  }
  if (sub === "tvbuys") {
    // Score a caller's own list of buys ([{ticker, date}] JSON) with the replicated rating at the decision close, and report
    // outcomes: excess over SPY from the next open to 20 and 60 sessions (where they exist) and to the last bar.
    const { pos } = flags(rest);
    if (!pos[0]) throw new Error("tvbuys BUYS.json");
    const buys: { ticker: string; date: string }[] = JSON.parse(fs.readFileSync(pos[0], "utf8"));
    const spyB = await md.dailyBars("SPY", 900);
    const spyIx = new Map(spyB.map((b, i) => [day(b), i] as const));
    const rows: any[] = [];
    for (const b of buys) {
      const t = normaliseTicker(b.ticker);
      const bars = await md.dailyBars(t, 900);
      const i = bars.map(day).lastIndexOf(bars.map(day).filter((d) => d <= b.date).pop() ?? "");
      if (i < 260 || i + 1 >= bars.length) { rows.push({ ticker: t, date: b.date, skipped: i < 260 ? "short history" : "no later bar" }); continue; }
      const s = tvSeries(bars.slice(0, i + 1)), k = i;
      const entry = bars[i + 1].o, sIx = spyIx.get(day(bars[i])), s0 = sIx === undefined ? NaN : spyB[sIx].c;
      const ex = (h: number) => { const j = Math.min(i + h, bars.length - 1), sj = spyIx.get(day(bars[j])); return sj === undefined ? NaN : bars[j].c / entry - 1 - (spyB[sj].c / s0 - 1); };
      const exn = (h: number) => (i + h < bars.length ? ex(h) : NaN);
      rows.push({ ticker: t, date: b.date, close: bars[k].c, sum: s.sum[k], osc: s.osc[k], ma: s.ma[k], word: ratingWord(s.sum[k]), osc_votes: OSC_NAMES.map((nm) => s.votes[nm][k]), ex20: exn(20), ex60: exn(60), ex_now: ex(1e6), sessions_held: bars.length - 1 - i });
    }
    const ok = rows.filter((r) => Number.isFinite(r.sum) && Number.isFinite(r.ex_now));
    const byWord = new Map<string, { n: number; loss: number; ex: number }>();
    for (const r of ok) { const a = byWord.get(r.word) ?? { n: 0, loss: 0, ex: 0 }; a.n++; a.ex += r.ex_now; if (r.ex_now < 0) a.loss++; byWord.set(r.word, a); }
    return print({
      scored: ok.length, skipped: rows.length - ok.length,
      by_rating: [...byWord.entries()].map(([w, a]) => ({ rating: w, n: a.n, losers: a.loss, mean_ex_to_date_pct: +((100 * a.ex) / a.n).toFixed(2) })),
      spearman_sum_vs_ex_now: spearman(ok.map((r) => r.sum), ok.map((r) => r.ex_now)),
      spearman_sum_vs_ex60: (() => { const h = ok.filter((r) => Number.isFinite(r.ex60)); return { ...spearman(h.map((r) => r.sum), h.map((r) => r.ex60)), n_with_60: h.length }; })(),
      rows,
    });
  }
  if (sub === "tvcheck") {
    // Calibration aid for study S-M: print the replicated TradingView panel for one ticker, to compare with a screenshot.
    const { pos, f } = flags(rest);
    const t = normaliseTicker(pos[0] ?? "");
    const bars = (await md.dailyBars(t, 400)).filter((b) => typeof f["as-of"] !== "string" || day(b) <= f["as-of"]);
    const s = tvSeries(bars), i = bars.length - 1;
    const row = (names: readonly string[]) => Object.fromEntries(names.map((nm) => [nm, { value: Number(s.values[nm][i].toFixed(2)), vote: s.votes[nm][i] }]));
    return print({ ticker: t, last_bar: day(bars[i]), close: bars[i].c, oscillators: row(OSC_NAMES), moving_averages: row(MA_NAMES), ichimoku_detail: { conv: s.values.ichi_conv[i], spanA: s.values.ichi_spanA[i], spanB: s.values.ichi_spanB[i], close_26_ago: bars[i - 26].c }, osc: [s.osc[i], ratingWord(s.osc[i])], ma: [s.ma[i], ratingWord(s.ma[i])], summary: [s.sum[i], ratingWord(s.sum[i])] });
  }
  if (sub === "signals") {
    // Registered studies S-G and S-H (design.md §9): signals on the point-in-time universe (--suite g, the default, or h).
    const { pos, f } = flags(rest);
    if (f.suite !== undefined && f.suite !== "g" && f.suite !== "h" && f.suite !== "i" && f.suite !== "j" && f.suite !== "k" && f.suite !== "l" && f.suite !== "m") throw new Error("--suite must be g, h, i, j, k, l or m");
    const suite = f.suite === "h" ? SUITE_H : f.suite === "i" ? SUITE_I : f.suite === "j" ? SUITE_J : f.suite === "k" ? SUITE_K : f.suite === "l" ? SUITE_L : f.suite === "m" ? SUITE_M : SUITE_G;
    if (suite.id === "S-J" && typeof f.sectors !== "string") throw new Error("--suite j needs --sectors (sub-industry labels)");
    const held = new Map<string, Bar[]>(); // S-J only: theme baskets need every name's bars before any signal is built
    const years = Number(f.years ?? 9);
    const testFrom = typeof f["test-from"] === "string" ? f["test-from"] : TEST_FROM;
    const sessions = Math.ceil(years * 252) + 60 + 60 + 300;
    const spyBars = await md.dailyBars("SPY", sessions);
    if (spyBars.length === 0) throw new Error("no SPY bars");
    const spy = closesOf(spyBars);
    const windowFrom = day(spyBars[0]), windowTo = day(spyBars[spyBars.length - 1]);
    const spells = typeof f.membership === "string" ? parseMembershipCsv(fs.readFileSync(f.membership, "utf8")) : null;
    const sectorOf = typeof f.sectors === "string" ? parseSectorMap(JSON.parse(fs.readFileSync(f.sectors, "utf8"))) : new Map<string, string>();
    const tickers = pos.length ? pos.map(normaliseTicker) : spells ? tickersInWindow(spells, windowFrom, windowTo) : [];
    if (tickers.length === 0) throw new Error(USAGE);
    const sampleDates = sampleDatesOf(spyBars);
    const spyIndex = spyIndexOf(spyBars);
    const sectorCloses = new Map<string, Map<string, number>>();
    const sectorFor = async (etf: string | undefined) => {
      if (!etf) return null;
      if (!sectorCloses.has(etf)) sectorCloses.set(etf, closesOf(await md.dailyBars(etf, sessions)));
      return sectorCloses.get(etf)!;
    };
    let shortVol: Awaited<ReturnType<typeof fetchShortVolume>> | null = null;
    if (suite.id === "S-L") {
      const wanted = new Set(tickers);
      shortVol = await fetchShortVolume(spyBars.map(day), wanted);
      console.error(`[signals] short volume: ${shortVol.byTicker.size} symbols, ${shortVol.stats.missing_days} days without files, ${shortVol.stats.errors.length} fetch errors`);
    }
    const all: SigRec[] = [];
    const coverage = { requested: tickers.length, studied: 0, no_bars: [] as string[], too_short: [] as string[], errors: [] as string[], dropped_gap: 0 };
    const t0 = Date.now();
    for (const [i, t] of tickers.entries()) {
      if (i % 25 === 0 || i === tickers.length - 1) console.error(`[signals] ${i}/${tickers.length} tickers, ${all.length} decisions, ${Math.round((Date.now() - t0) / 1000)}s`);
      let bars: Bar[];
      try { bars = await md.dailyBars(t, sessions); } catch (e: any) { coverage.errors.push(`${t}: ${e?.message ?? e}`); continue; }
      if (bars.length === 0) { coverage.no_bars.push(t); continue; }
      if (bars.length <= 400) { coverage.too_short.push(t); continue; }
      if (suite.id === "S-J") { held.set(t, bars); continue; }
      const { recs, dropped_gap } = sigTicker(t, bars, { spy, sector: await sectorFor(sectorOf.get(t)), spyIndex, sampleDates, isMember: spells ? (d) => isMemberOn(spells, t, d) : undefined, short: shortVol?.byTicker.get(t) }, suite);
      if (recs.length) coverage.studied++;
      coverage.dropped_gap += dropped_gap;
      for (const r of recs) all.push(r);
    }
    if (suite.id === "S-J") {
      const themes = themeIndices(held, parseSubIndustry(JSON.parse(fs.readFileSync(f.sectors as string, "utf8"))));
      console.error(`[signals] theme baskets for ${themes.size} of ${held.size} names`);
      for (const [t, bars] of held) {
        const { recs, dropped_gap } = sigTicker(t, bars, { spy, sector: themes.get(t) ?? null, spyIndex, sampleDates, isMember: spells ? (d) => isMemberOn(spells, t, d) : undefined }, suite);
        if (recs.length) coverage.studied++;
        coverage.dropped_gap += dropped_gap;
        for (const r of recs) all.push(r);
      }
    }
    console.error(`[signals] ${tickers.length}/${tickers.length} tickers, ${all.length} decisions; analysing`);
    const notes: string[] = [];
    if (shortVol) {
      notes.push(`short volume: ${shortVol.byTicker.size} symbols matched, ${shortVol.stats.missing_days} of ${shortVol.stats.requested} days without a file.`);
      if (shortVol.stats.errors.length) notes.push(`INCOMPLETE: ${shortVol.stats.errors.length} short-volume file fetches failed after retries; do not interpret this run. First: ${shortVol.stats.errors[0]}`);
    }
    if (coverage.errors.length) notes.push(`INCOMPLETE: ${coverage.errors.length} of ${coverage.requested} tickers failed to fetch after retries; do not interpret this run.`);
    let buckets: unknown;
    if (suite.id === "S-M") {
      // The question asked directly: average outcomes by the replicated rating word, train and test, at the decision date.
      const word = (x: number) => (x > 0.5 ? "5 Strong buy" : x > 0.1 ? "4 Buy" : x >= -0.1 ? "3 Neutral" : x >= -0.5 ? "2 Sell" : "1 Strong sell");
      const acc = new Map<string, { n: number; e20: number; e60: number; loss60: number }>();
      for (const r of all) {
        if (!Number.isFinite(r.sig[0])) continue;
        const key = `${r.date >= testFrom ? "test" : "train"} ${word(r.sig[0])}`;
        const a = acc.get(key) ?? { n: 0, e20: 0, e60: 0, loss60: 0 };
        a.n++; a.e20 += r.ex20; a.e60 += r.ex60; if (r.ex60 < 0) a.loss60++;
        acc.set(key, a);
      }
      buckets = [...acc.entries()].sort().map(([k, a]) => ({ bucket: k, n: a.n, mean_ex20_pct: +((100 * a.e20) / a.n).toFixed(2), mean_ex60_pct: +((100 * a.e60) / a.n).toFixed(2), share_ex60_negative: +(a.loss60 / a.n).toFixed(3) }));
    }
    return print({ study: suite.id, buckets, params_version: PARAMS_VERSION, window: [windowFrom, windowTo], coverage, notes, ...analyzeSignals(all, testFrom, suite.names) });
  }
  if (sub === "study") {
    // Registered studies S-D, S-C, S-E (design.md §9). The status-quo cap defaults to STATUS_QUO_CAP_BPS; --cap-bps or
    // $STUDY_CAP_BPS overrides it.
    const { pos, f } = flags(rest);
    const years = Number(f.years ?? 9);
    const testFrom = typeof f["test-from"] === "string" ? f["test-from"] : TEST_FROM;
    const capRaw = typeof f["cap-bps"] === "string" ? f["cap-bps"] : process.env.STUDY_CAP_BPS;
    const capBps = capRaw !== undefined && capRaw !== "" && Number.isFinite(Number(capRaw)) ? Number(capRaw) : STATUS_QUO_CAP_BPS;
    const sessions = Math.ceil(years * 252) + 60 + 60 + 250;
    const spyBars = await md.dailyBars("SPY", sessions);
    if (spyBars.length === 0) throw new Error("no SPY bars");
    const spy = closesOf(spyBars);
    const windowFrom = day(spyBars[0]);
    const windowTo = day(spyBars[spyBars.length - 1]);
    const spells = typeof f.membership === "string" ? parseMembershipCsv(fs.readFileSync(f.membership, "utf8")) : null;
    const sectorOf = typeof f.sectors === "string" ? parseSectorMap(JSON.parse(fs.readFileSync(f.sectors, "utf8"))) : new Map<string, string>();
    const tickers = pos.length ? pos.map(normaliseTicker) : spells ? tickersInWindow(spells, windowFrom, windowTo) : [];
    if (tickers.length === 0) throw new Error(USAGE);
    const notes: string[] = [];
    let vix: Map<string, number> | null = null;
    try {
      vix = await fetchVixCloses();
    } catch (e: any) {
      notes.push(`VIX unavailable: ${e?.message ?? e}`);
    }
    const sampleDates = sampleDatesOf(spyBars);
    const sectorCloses = new Map<string, Map<string, number>>();
    const sectorFor = async (etf: string | undefined) => {
      if (!etf) return null;
      if (!sectorCloses.has(etf)) sectorCloses.set(etf, closesOf(await md.dailyBars(etf, sessions)));
      return sectorCloses.get(etf)!;
    };
    const all: Rec[] = [];
    const coverage = { requested: tickers.length, studied: 0, no_bars: [] as string[], too_short: [] as string[], errors: [] as string[], dropped_gap: 0, tickers_with_gaps: [] as string[] };
    const spyIndex = spyIndexOf(spyBars);
    const t0 = Date.now();
    for (const [i, t] of tickers.entries()) {
      if (i % 25 === 0 || i === tickers.length - 1) console.error(`[study] ${i}/${tickers.length} tickers, ${all.length} decisions, ${Math.round((Date.now() - t0) / 1000)}s`);
      let bars: Bar[];
      try {
        bars = await md.dailyBars(t, sessions);
      } catch (e: any) {
        coverage.errors.push(`${t}: ${e?.message ?? e}`);
        continue;
      }
      if (bars.length === 0) {
        coverage.no_bars.push(t);
        continue;
      }
      if (bars.length <= 60 + 60) {
        coverage.too_short.push(t);
        continue;
      }
      const { recs, dropped_gap } = studyTickerDetailed(t, bars, {
        spy, spyIndex, sector: await sectorFor(sectorOf.get(t)), vix, sampleDates, capBps, testFrom,
        isMember: spells ? (d) => isMemberOn(spells, t, d) : undefined,
      });
      if (recs.length) coverage.studied++;
      coverage.dropped_gap += dropped_gap;
      if (dropped_gap > 0) coverage.tickers_with_gaps.push(t);
      for (const r of recs) all.push(r);
    }
    console.error(`[study] ${tickers.length}/${tickers.length} tickers, ${all.length} decisions; analysing`);
    if (coverage.errors.length) notes.push(`INCOMPLETE: ${coverage.errors.length} of ${coverage.requested} tickers failed to fetch after retries; do not interpret this run.`);
    return print({ params_version: PARAMS_VERSION, window: [windowFrom, windowTo], coverage, notes, ...analyzeStudy(all, { testFrom }) });
  }
  throw new Error(USAGE);
}

if (isMain(import.meta.url)) {
  main().catch((err) => {
    console.log(JSON.stringify({ error: String(err?.message ?? err) }));
    process.exit(1);
  });
}
