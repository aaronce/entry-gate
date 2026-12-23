"""S-P: LightGBM rank of 20-session excess return, used as a sell flag (design.md section 9). No search."""
import lightgbm as lgb
import numpy as np
import pandas as pd

import features as F
from model import PARAMS, ROUNDS, SEEDS, TEST_FROM


def main():
    dec = pd.read_csv(f"{F.DIR}/exit-decisions.csv", keep_default_na=False)
    X = F.build(dec)
    rank = dec.groupby("date").x20.rank(pct=True)
    rng = np.random.default_rng(20)
    shuffled = rank.groupby(dec.date).transform(lambda s: rng.permutation(s.to_numpy()))
    folds = [(f"{y}-01-01", f"{y + 1}-01-01") for y in range(2019, 2023)] + [(TEST_FROM, "9999")]
    out = dec[["ticker", "date", "t", "x20", "trail", "trend"]].copy()
    out["model"], out["shuffled"] = np.nan, np.nan
    out["vol"] = dec.atr14 / dec.close
    params = dict(PARAMS, objective="regression")
    for name, y in (("model", rank), ("shuffled", shuffled)):
        for start, end in folds:
            train = dec.end20 < start
            pred = (dec.date >= start) & (dec.date < end)
            ds = lgb.Dataset(X[train], y[train], free_raw_data=False)
            p = sum(lgb.train(dict(params, seed=s), ds, ROUNDS).predict(X[pred]) for s in SEEDS) / len(SEEDS)
            out.loc[pred, name] = p
            print(f"{name} {start[:4]} train={train.sum()} predict={pred.sum()}", flush=True)
    out.dropna(subset=["model"]).to_csv(f"{F.DIR}/exit.csv", index=False)


if __name__ == "__main__":
    main()
