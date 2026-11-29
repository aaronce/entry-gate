# Changelog

- 2026-11-27 — Initial `v0-uncalibrated` entry-premium indicator: five-component ATR-normalised heat score (FAIR / STRETCHED / PREMIUM), bisected fair-ceiling entry zone floored at SMA50, wait-vs-buy-now counterfactual scorer shared by replay, per-ticker history and shadow record/report, Alpaca data-API client, CLI and HTTP API. Shadow only.
- 2026-11-29 — Server fails closed: without the Alpaca keys or `ENTRY_GATE_API_KEY` it still serves `/healthz` (`configured: false`) but `/v1` returns 503; `ENTRY_GATE_ALLOW_NO_AUTH=1` opts out for local use.
- 2026-11-29 — `POST /v1/shadow/score`: stateless scoring of a caller-kept shadow log (`reportLines` / `parseScoreLines` in `shadow.ts`), so a client can keep its log in its own repo.
