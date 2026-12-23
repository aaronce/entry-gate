"""No look-ahead: cutting off the future must not change any input. Run: python test_features.py"""
import numpy as np
import pandas as pd

import features as F

rng = np.random.default_rng(0)
c = 100 * np.exp(np.cumsum(rng.normal(0, 0.02, 600)))
d = pd.DataFrame({"o": c * 1.001, "h": c * 1.02, "l": c * (1 - rng.uniform(0.005, 0.04, 600)), "c": c,
                  "v": rng.uniform(1e5, 1e6, 600)}, index=[f"d{i:04d}" for i in range(600)])
for fn in (F.stock, lambda x: F.market(x, "spy")):
    pd.testing.assert_frame_equal(fn(d).iloc[:450], fn(d.iloc[:450]))
print("ok")
