# S-N: LightGBM dip forecast (research only; failed)

Rules: `docs/design.md` §9 S-N. Result: `docs/replays/2026-12-23-signals-n.md`. Nothing here feeds the service.

From the repository root (Node ≥ 22.18, Alpaca data keys in the environment):

    pip install -r research/ml-entry/requirements.txt
    ALPACA_DATA_FEED=sip node research/ml-entry/fetch.ts     # behind a proxy add NODE_USE_ENV_PROXY=1
    node research/ml-entry/export.ts
    python3 research/ml-entry/test_features.py
    python3 research/ml-entry/model.py
    node research/ml-entry/score.ts
