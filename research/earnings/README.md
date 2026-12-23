# S-Q: earnings reaction (research only; failed)

Rules: `docs/design.md` §9 S-Q. Result: `docs/replays/2026-12-23-signals-q.md`. Needs the bars from `research/ml-entry/fetch.ts`.

    curl -o data/ml-entry/sec_ticker_to_cik.json https://raw.githubusercontent.com/jadchaar/sec-cik-mapper/main/mappings/stocks/ticker_to_cik.json
    python3 research/earnings/fetch_filings.py     # data.sec.gov
    node research/earnings/score.ts

`names.json` and `cik.json` map companies that left the market to their SEC ids.
