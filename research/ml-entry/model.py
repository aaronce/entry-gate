"""S-N: LightGBM quantile forecast of the 20-session dip (design.md section 9). Settings fixed; no search."""
import json

import lightgbm as lgb
import numpy as np
import pandas as pd

import features as F

TEST_FROM = "2023-01-01"
QUANTILES = (0.25, 0.50, 0.75)
SEEDS = range(5)
PARAMS = dict(objective="quantile", num_leaves=15, learning_rate=0.02, min_data_in_leaf=500, feature_fraction=0.8,
              bagging_fraction=0.8, bagging_freq=1, verbosity=-1, deterministic=True, force_row_wise=True)
ROUNDS = 300


def pinball(y, p, q):
    e = y - p
    return float(np.mean(np.maximum(q * e, (q - 1) * e)))


def main():
    dec = pd.read_csv(f"{F.DIR}/decisions.csv", keep_default_na=False)
    X = F.build(dec)
    folds = [(f"{y}-01-01", f"{y + 1}-01-01") for y in range(2019, 2023)] + [(TEST_FROM, "9999")]
    out = dec[["ticker", "date", "t", "close", "atr14", "y"]].copy()
    gain = pd.Series(0.0, index=X.columns)
    for q in QUANTILES:
        k = f"{int(q * 100)}"
        out[f"model{k}"], out[f"const{k}"] = np.nan, np.nan
        for start, end in folds:
            train = dec.end20 < start
            pred = (dec.date >= start) & (dec.date < end)
            ds = lgb.Dataset(X[train], dec.y[train], free_raw_data=False)
            p = np.zeros(pred.sum())
            for seed in SEEDS:
                m = lgb.train(dict(PARAMS, alpha=q, seed=seed), ds, ROUNDS)
                p += m.predict(X[pred]) / len(SEEDS)
                if q == 0.5:
                    gain += pd.Series(m.feature_importance("gain"), index=X.columns)
            out.loc[pred, f"model{k}"] = np.maximum(p, 0)
            out.loc[pred, f"const{k}"] = float(np.quantile(dec.y[train], q))
            print(f"q={q} {start[:4]} train={train.sum()} predict={pred.sum()}", flush=True)
        # Permuted control: the model's own depths shuffled across names within each date.
        rng = np.random.default_rng(int(q * 100))
        out[f"perm{k}"] = out.groupby("date")[f"model{k}"].transform(lambda s: rng.permutation(s.to_numpy()))
    out = out.dropna(subset=["model50"])
    out.to_csv(f"{F.DIR}/predictions.csv", index=False)
    stats = {}
    for q in QUANTILES:
        k = f"{int(q * 100)}"
        for period, g in (("2019-2022", out[out.date < TEST_FROM]), ("test", out[out.date >= TEST_FROM])):
            stats[f"q{k} {period}"] = dict(
                n=len(g), pinball_model=pinball(g.y, g[f"model{k}"], q), pinball_const=pinball(g.y, g[f"const{k}"], q),
                mean_depth_atr=float(g[f"model{k}"].mean()), const_depth_atr=float(g[f"const{k}"].mean()),
                spearman=float(g.y.corr(g[f"model{k}"], method="spearman")))
    stats["top_inputs"] = (gain / gain.sum()).sort_values(ascending=False).head(8).round(3).to_dict()
    json.dump(stats, open(f"{F.DIR}/model_stats.json", "w"), indent=1)
    print(json.dumps(stats, indent=1))


if __name__ == "__main__":
    main()
