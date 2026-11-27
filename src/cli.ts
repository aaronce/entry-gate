// CLI (JSON in, JSON out; on failure {"error": "..."} and exit 1).
//
//   node src/cli.ts snapshot NVDA [AAPL ...] [--history] [--as-of YYYY-MM-DD]
//   node src/cli.ts record '{"as_of":"2026-11-27","tickers":["NVDA",{"ticker":"AAPL","bought":true}]}'
//   node src/cli.ts report
//   node src/cli.ts replay NVDA [AAPL ...] [--years 5] [--every 5]      historical counterfactual over the given names
import { day } from "./indicators.ts";
import { AlpacaData } from "./market-data.ts";
import { DEFAULT_REPLAY, replayTicker, spyCloses, summarise, type DecisionOutcome } from "./replay.ts";
import { parseRecordInput, record, report } from "./shadow.ts";
import { normaliseTicker, snapshot } from "./service.ts";
import { isMain } from "./is-main.ts";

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

const USAGE = "Usage: cli.ts snapshot TICKER... [--history] [--as-of YYYY-MM-DD] | record '<json>' | report | replay TICKER... [--years N] [--every N]";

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
    for (const t of pos) out.push(await snapshot(md, t, { history: f.history === true, asOf }));
    return print(out.length === 1 ? out[0] : out);
  }
  if (sub === "record") {
    if (!rest[0]) throw new Error(USAGE);
    return print(await record(md, parseRecordInput(JSON.parse(rest[0]))));
  }
  if (sub === "report") return print(await report(md));
  if (sub === "replay") {
    const { pos, f } = flags(rest);
    if (pos.length === 0) throw new Error(USAGE);
    const years = Number(f.years ?? 5);
    const every = Number(f.every ?? DEFAULT_REPLAY.every);
    const sessions = Math.ceil(years * 252) + DEFAULT_REPLAY.horizon + 60;
    const opts = { ...DEFAULT_REPLAY, every };
    const spy = spyCloses(await md.dailyBars("SPY", sessions));
    const all: DecisionOutcome[] = [];
    const perTicker: Record<string, { from: string | null; decisions: number }> = {};
    for (const raw of pos) {
      const t = normaliseTicker(raw);
      const bars = await md.dailyBars(t, sessions);
      const o = bars.length > 60 + opts.horizon ? replayTicker(bars, spy, opts) : [];
      perTicker[t] = { from: bars[0] ? day(bars[0]) : null, decisions: o.length };
      all.push(...o);
    }
    return print({ tickers: perTicker, ...summarise(all, opts) });
  }
  throw new Error(USAGE);
}

if (isMain(import.meta.url)) {
  main().catch((err) => {
    console.log(JSON.stringify({ error: String(err?.message ?? err) }));
    process.exit(1);
  });
}
