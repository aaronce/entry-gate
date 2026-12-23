"""S-Q events: 8-K item 2.02 acceptance times per point-in-time member, from data.sec.gov (public).
Tickers map to an SEC id through a current ticker list; companies that left the market are matched by name
(names.json), or given by hand (cik.json) where the name search failed, and kept only if that filer has item 2.02
filings inside the membership window."""
import json
import time
import urllib.parse
import urllib.request

import pandas as pd

UA = "research-client/1.0"
DIR = "data/ml-entry"
cache = {}


def get(url):
    for attempt in range(6):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": UA}), timeout=40) as r:
                time.sleep(0.15)
                return json.loads(r.read())
        except Exception as e:
            if getattr(e, "code", None) == 404:
                return None
            time.sleep(2 ** attempt)
    raise RuntimeError(url)


def filings(cik):
    cik = str(cik).zfill(10)
    if cik not in cache:
        sub = get(f"https://data.sec.gov/submissions/CIK{cik}.json")
        rows = []
        if sub:
            blocks = [sub["filings"]["recent"]]
            blocks += [get("https://data.sec.gov/submissions/" + f["name"]) for f in sub["filings"]["files"]
                       if f["filingTo"] >= "2016-01-01"]
            for b in blocks:
                rows += [a for form, items, a in zip(b["form"], b["items"], b["acceptanceDateTime"])
                         if form == "8-K" and "2.02" in items and a >= "2016"]
        cache[cik] = ((sub or {}).get("name"), sorted(rows))
    return cache[cik]


def main():
    tickers = json.load(open(f"{DIR}/universe.json"))["tickers"]
    cur = json.load(open(f"{DIR}/sec_ticker_to_cik.json"))
    names = json.load(open("research/earnings/names.json"))
    m = pd.read_csv("universe/sp500_membership.csv", comment="#", keep_default_na=False)
    fixed = json.load(open("research/earnings/cik.json"))
    out, log = {}, []
    for n, t in enumerate(tickers):
        spells = [(max(r.date_added, "2016-01-01"), r.date_removed or "9999")
                  for r in m[m.ticker.str.replace("-", ".") == t].itertuples()]
        inside = lambda a: any(f <= a[:10] < to for f, to in spells)
        if t in fixed:
            cands = [fixed[t]]
        elif t in names:
            q = urllib.parse.quote(names[t])
            hits = (get(f"https://efts.sec.gov/LATEST/search-index?keysTyped={q}") or {}).get("hits", {}).get("hits", [])
            cands = [h["_id"] for h in hits[:8]]
        else:
            cands = [cur[t.replace(".", "-")]] if t.replace(".", "-") in cur else []
        best = max((filings(c) for c in cands), key=lambda f: sum(map(inside, f[1])), default=(None, []))
        if sum(map(inside, best[1])):
            out[t] = best[1]
        log.append((t, best[0], sum(map(inside, best[1])), "fixed" if t in fixed else "name" if t in names else "ticker",
                    any(to != "9999" for _, to in spells),
                    sum((pd.Timestamp(min(to, "2026-12-20")) - pd.Timestamp(f)).days / 91.3 for f, to in spells if f < to)))
        if n % 100 == 0:
            print(n, len(out), flush=True)
    json.dump(out, open(f"{DIR}/filings.json", "w"))
    pd.DataFrame(log, columns=["ticker", "filer", "n202", "how", "left_index", "quarters"]).to_csv(f"{DIR}/filing_map.csv", index=False)
    print(len(out), "of", len(tickers), "with filings")


if __name__ == "__main__":
    main()
