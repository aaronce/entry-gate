// Registered study S-J (design.md §9): a theme basket per name. The basket is the equal-weight index of the *other* members
// of the name's sub-industry (the name itself is left out so its own move never feeds the signal). DESCRIPTIVE / RESEARCH
// ONLY: nothing here feeds the score, the verdict or the entry zone (AGENTS.md rule 8).
//
// Known bias, stated in the pre-registration: sub-industry labels are today's, applied to the whole history, so a name is
// placed in a theme it may not have belonged to earlier, and names that left the index have no label and no basket.
import { day, type Bar } from "./indicators.ts";

/** Minimum number of other members with a return on a date for the basket to move on that date. */
export const MIN_PEERS = 3;

/** ticker -> sub-industry from the committed constituents file (`{ members: [{ ticker, sub_industry }] }`). */
export function parseSubIndustry(json: unknown): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of ((json as any)?.members ?? []) as { ticker?: string; sub_industry?: string }[]) {
    if (m?.ticker && m?.sub_industry) out.set(m.ticker.toUpperCase().replace("-", "."), m.sub_industry);
  }
  return out;
}

/** Per ticker, the date -> index level (start 100) of the equal-weight basket of its sub-industry peers. Tickers without enough peers are absent. */
export function themeIndices(bars: Map<string, Bar[]>, subOf: Map<string, string>, minPeers = MIN_PEERS): Map<string, Map<string, number>> {
  const bySub = new Map<string, string[]>();
  for (const t of bars.keys()) {
    const s = subOf.get(t);
    if (s) (bySub.get(s) ?? bySub.set(s, []).get(s)!).push(t);
  }
  const out = new Map<string, Map<string, number>>();
  for (const members of bySub.values()) {
    if (members.length < minPeers + 1) continue;
    const lr = new Map<string, Map<string, number>>();
    const sum = new Map<string, number>(), cnt = new Map<string, number>();
    for (const t of members) {
      const b = bars.get(t)!, m = new Map<string, number>();
      for (let k = 1; k < b.length; k++) {
        const d = day(b[k]), r = Math.log(b[k].c / b[k - 1].c);
        if (!Number.isFinite(r)) continue;
        m.set(d, r);
        sum.set(d, (sum.get(d) ?? 0) + r);
        cnt.set(d, (cnt.get(d) ?? 0) + 1);
      }
      lr.set(t, m);
    }
    const dates = [...sum.keys()].sort();
    for (const t of members) {
      const own = lr.get(t)!, idx = new Map<string, number>();
      let level = 100;
      for (const d of dates) {
        const o = own.get(d), n = (cnt.get(d) ?? 0) - (o === undefined ? 0 : 1);
        if (n >= minPeers) level *= Math.exp(((sum.get(d) ?? 0) - (o ?? 0)) / n);
        idx.set(d, level);
      }
      out.set(t, idx);
    }
  }
  return out;
}
