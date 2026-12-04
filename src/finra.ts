// Registered study S-L (design.md §9): FINRA daily short sale volume, a forward-looking flow measure (short sellers trade ahead
// of price moves; Boehmer, Jones and Zhang). DESCRIPTIVE / RESEARCH ONLY: nothing here feeds the score, the verdict or the
// entry zone (AGENTS.md rule 8). Public files, free for non-commercial use: https://cdn.finra.org/equity/regsho/daily/.
//
// Two off-exchange venues are summed, FNSQ (Nasdaq TRF) and FNYX (NYSE TRF), because their files exist with one definition
// over the whole study window; the consolidated CNMS file only starts in 2018-08. Short volume over total volume of those
// two venues is the "short volume ratio". It is off-exchange only and includes market-maker hedging, which is its known cost.

export const FINRA_VENUES = ["FNSQ", "FNYX"] as const;
export const FINRA_BASE = "https://cdn.finra.org/equity/regsho/daily";

export interface ShortDay { s: number; t: number }

export const finraUrl = (venue: string, date: string) => `${FINRA_BASE}/${venue}shvol${date.replace(/-/g, "")}.txt`;

/** FINRA writes class shares as BF/A; this repo writes BF.B. */
export const finraSymbol = (s: string) => s.trim().toUpperCase().replace("/", ".");

/** One venue file -> symbol -> {s, t}, keeping only `wanted` symbols when given. Header and malformed lines are skipped. */
export function parseFinra(text: string, wanted?: Set<string>): Map<string, ShortDay> {
  const out = new Map<string, ShortDay>();
  for (const line of text.split(/\r?\n/)) {
    const p = line.split("|");
    if (p.length < 5 || !/^\d{8}$/.test(p[0])) continue;
    const sym = finraSymbol(p[1]);
    if (wanted && !wanted.has(sym)) continue;
    const s = Number(p[2]), t = Number(p[4]);
    if (!Number.isFinite(s) || !Number.isFinite(t) || t <= 0 || s < 0) continue;
    out.set(sym, { s, t });
  }
  return out;
}

/** Add venue files for one day: short and total volume summed per symbol. */
export function mergeVenues(files: Map<string, ShortDay>[]): Map<string, ShortDay> {
  const out = new Map<string, ShortDay>();
  for (const f of files) for (const [k, v] of f) {
    const o = out.get(k);
    out.set(k, o ? { s: o.s + v.s, t: o.t + v.t } : { ...v });
  }
  return out;
}

export interface FetchStats { requested: number; missing_days: number; errors: string[] }

/**
 * Fetch every date (YYYY-MM-DD) for both venues with bounded concurrency. A 403/404 means the venue has no file that day
 * (holiday or not yet posted) and the day counts as missing; any other failure is retried, then recorded as an error.
 * Returns ticker -> date -> {s, t}.
 */
export async function fetchShortVolume(
  dates: string[], wanted: Set<string>,
  get: (url: string) => Promise<{ status: number; text: () => Promise<string> }> = (u) => fetch(u),
  concurrency = 12, retries = 3,
): Promise<{ byTicker: Map<string, Map<string, ShortDay>>; stats: FetchStats }> {
  const byTicker = new Map<string, Map<string, ShortDay>>();
  const stats: FetchStats = { requested: dates.length, missing_days: 0, errors: [] };
  let next = 0;
  const one = async (date: string) => {
    const files: Map<string, ShortDay>[] = [];
    for (const v of FINRA_VENUES) {
      let done = false;
      for (let a = 0; a <= retries && !done; a++) {
        try {
          const r = await get(finraUrl(v, date));
          if (r.status === 403 || r.status === 404) { done = true; break; }
          if (r.status !== 200) throw new Error(`HTTP ${r.status}`);
          files.push(parseFinra(await r.text(), wanted));
          done = true;
        } catch (e: any) {
          if (a === retries) stats.errors.push(`${v} ${date}: ${e?.message ?? e}`);
          else await new Promise((res) => setTimeout(res, 300 * 2 ** a));
        }
      }
    }
    if (files.length === 0) { stats.missing_days++; return; }
    for (const [sym, v] of mergeVenues(files)) (byTicker.get(sym) ?? byTicker.set(sym, new Map()).get(sym)!).set(date, v);
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, dates.length) }, async () => { while (next < dates.length) await one(dates[next++]); }));
  return { byTicker, stats };
}
