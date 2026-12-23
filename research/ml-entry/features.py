"""S-N inputs. Every value for date d uses bars up to and including d's close, never later."""
import json
import os

import numpy as np
import pandas as pd

DIR = "data/ml-entry"


def load(sym):
    path = f"{DIR}/bars/{sym}.json"
    if not os.path.exists(path):
        return None
    d = pd.DataFrame(json.load(open(path)))
    if d.empty:
        return None
    d.index = d.t.str[:10]
    return d[["o", "h", "l", "c", "v"]].astype(float)


def stock(d):
    o, h, l, c, v = (d[k] for k in "ohlcv")
    pc = c.shift()
    tr = pd.concat([h - l, (h - pc).abs(), (l - pc).abs()], axis=1).max(axis=1)
    atr = tr.ewm(alpha=1 / 14, adjust=False, min_periods=14).mean()
    r = np.log(c / pc)
    up = (c - pc).clip(lower=0).ewm(alpha=1 / 14, adjust=False, min_periods=14).mean()
    dn = (pc - c).clip(lower=0).ewm(alpha=1 / 14, adjust=False, min_periods=14).mean()
    f = pd.DataFrame(index=d.index)
    f["atr_pct"] = atr / c
    for n in (1, 5, 20, 60, 120, 250):
        f[f"ret{n}"] = c / c.shift(n) - 1
    for n in (20, 50, 200):
        f[f"sma{n}_atr"] = (c - c.rolling(n).mean()) / atr
    for n in (20, 252):
        f[f"below_hi{n}"] = (h.rolling(n).max() - c) / atr
        f[f"above_lo{n}"] = (c - l.rolling(n).min()) / atr
    f["vol5_100"] = r.rolling(5).std() / r.rolling(100).std()
    f["vol20"] = r.rolling(20).std()
    f["rsi14"] = 100 * up / (up + dn)
    f["range_atr"] = (h - l) / atr
    f["close_in_range"] = (c - l) / (h - l).replace(0, np.nan)
    f["gap_atr"] = (o - pc) / atr
    f["relvol"] = v / v.rolling(20).mean()
    f["dollar_vol"] = np.log((c * v).rolling(20).mean() + 1)
    # Typical 20-session dip of this name, using only windows that had closed by d.
    dip = (c - l.rolling(20).min().shift(-20)).clip(lower=0) / atr
    f["past_dip_med"] = dip.shift(20).rolling(250, min_periods=40).median()
    return f


def market(d, prefix):
    c = d.c
    r = np.log(c / c.shift())
    return pd.DataFrame({
        f"{prefix}_ret5": c / c.shift(5) - 1,
        f"{prefix}_ret20": c / c.shift(20) - 1,
        f"{prefix}_vol20": r.rolling(20).std(),
        f"{prefix}_above200": (c > c.rolling(200).mean()).astype(float),
    }, index=d.index)


def build(dec):
    spy = market(load("SPY"), "spy")
    sectors = {}
    parts = []
    for sym, g in dec.groupby("ticker", sort=False):
        f = stock(load(sym)).join(spy)
        etf = g.sector.iloc[0]
        if isinstance(etf, str) and etf:
            if etf not in sectors:
                sectors[etf] = market(load(etf), "sec")
            f = f.join(sectors[etf])
        parts.append(f.reindex(g.date).set_index(g.index))
    return pd.concat(parts).loc[dec.index]
