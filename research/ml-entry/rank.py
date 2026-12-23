"""S-O: LightGBM ranking of entries by 60-session excess return (design.md section 9). Settings as S-N; no search."""
import lightgbm as lgb
import numpy as np
import pandas as pd

import features as F
from model import PARAMS, ROUNDS, SEEDS, TEST_FROM


def main():
    dec = pd.read_csv(f"{F.DIR}/decisions.csv", keep_default_na=False)
    dec["x60"] = pd.to_numeric(dec.x60, errors="coerce")
    dec = dec.dropna(subset=["x60"])
    X = F.build(dec)
    rank = dec.groupby("date").x60.rank(pct=True)
    rng = np.random.default_rng(60)
    shuffled = rank.groupby(dec.date).transform(lambda s: rng.permutation(s.to_numpy()))
    folds = [(f"{y}-01-01", f"{y + 1}-01-01") for y in range(2019, 2023)] + [(TEST_FROM, "9999")]
    out = dec[["ticker", "date", "t", "x60", "atr14", "close"]].copy()
    out["model"], out["shuffled"] = np.nan, np.nan
    out["vol"] = dec.atr14 / dec.close
    gain = pd.Series(0.0, index=X.columns)
    params = dict(PARAMS, objective="regression")
    for name, y in (("model", rank), ("shuffled", shuffled)):
        for start, end in folds:
            train = dec.end60 < start
            pred = (dec.date >= start) & (dec.date < end)
            ds = lgb.Dataset(X[train], y[train], free_raw_data=False)
            p = np.zeros(pred.sum())
            for seed in SEEDS:
                m = lgb.train(dict(params, seed=seed), ds, ROUNDS)
                p += m.predict(X[pred]) / len(SEEDS)
                if name == "model":
                    gain += pd.Series(m.feature_importance("gain"), index=X.columns)
            out.loc[pred, name] = p
            print(f"{name} {start[:4]} train={train.sum()} predict={pred.sum()}", flush=True)
    out = out.dropna(subset=["model"])
    out.to_csv(f"{F.DIR}/ranking.csv", index=False)
    print((gain / gain.sum()).sort_values(ascending=False).head(8).round(3).to_string())


if __name__ == "__main__":
    main()
