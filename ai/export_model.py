"""
export_model.py - converts the House market AI model (price_models.joblib) into a file the site's
Node API can read: server/ai/model.json.gz. After that the live site needs no Python at all.

Run it every time you get a new (retrained) price_models.joblib:

    python ai/export_model.py "C:\\path\\to\\models\\price_models.joblib"

Needs the same packages as the AI itself (scikit-learn==1.9.1, pandas, numpy, joblib).
Then run the parity check (see ai/README.md) to prove the Node version gives the same numbers.
"""
from __future__ import annotations

import base64
import gzip
import json
import math
import sys
from pathlib import Path

import joblib
import numpy as np
import pandas as pd

CAT_COLS = ["property_type", "furnished", "city", "town", "district", "compound"]
OUT = Path(__file__).resolve().parent.parent / "server" / "ai" / "model.json.gz"

FLAG_LEAF, FLAG_MISSING_LEFT, FLAG_CATEGORICAL = 1, 2, 4


def b64(arr: np.ndarray) -> str:
    return base64.b64encode(np.ascontiguousarray(arr).tobytes()).decode("ascii")


def clean(v):
    """numpy / pandas / NaN -> plain JSON values."""
    if isinstance(v, pd.Series):
        v = v.to_dict()
    if isinstance(v, dict):
        return {str(k): clean(x) for k, x in v.items()}
    if isinstance(v, (list, tuple, np.ndarray)):
        return [clean(x) for x in v]
    if isinstance(v, (np.floating, float)):
        return None if math.isnan(float(v)) else float(v)
    if isinstance(v, (np.integer,)):
        return int(v)
    if isinstance(v, (np.bool_,)):
        return bool(v)
    return v


def export_encoder(enc) -> dict:
    """{column: {category name: code}} exactly as enc.transform would encode it (incl. infrequent groups)."""
    out = {}
    for i, col in enumerate(CAT_COLS):
        cats = [c for c in enc.categories_[i] if not (isinstance(c, float) and math.isnan(c))]
        frame = pd.DataFrame({c: [np.nan] * len(cats) for c in CAT_COLS}, dtype=object)
        frame[col] = cats
        codes = enc.transform(frame)[:, i]
        out[col] = {str(c): (None if math.isnan(code) else float(code)) for c, code in zip(cats, codes)}
    return out


def export_preprocessor(model) -> dict:
    """HistGradientBoosting re-encodes categorical columns and moves them first; export that step.
    Returns {order: [input column index per model feature], cat_maps: {model feature index: {code: inner}}}."""
    pre = getattr(model, "_preprocessor", None)
    n = model.n_features_in_
    if pre is None:
        return {"order": list(range(n)), "cat_maps": {}}
    order, cat_maps = [], {}
    for name, trans, mask in pre.transformers_:
        if name == "remainder":
            if np.any(mask):
                raise SystemExit("unexpected remainder columns in the model preprocessor")
            continue
        cols = [i for i, m in enumerate(mask) if m]
        if name == "encoder":
            for k, col in enumerate(cols):
                cats = trans.categories_[k]
                mapping = {}
                for inner, cat in enumerate(cats):
                    if isinstance(cat, float) and math.isnan(cat):
                        continue  # missing stays missing
                    if float(cat) != int(cat):
                        raise SystemExit("non-integer category code in the model preprocessor")
                    mapping[str(int(cat))] = inner
                cat_maps[str(len(order) + k)] = mapping
        elif name != "numerical":
            raise SystemExit(f"unknown preprocessor step {name}")
        order.extend(cols)
    if sorted(order) != list(range(n)):
        raise SystemExit("model preprocessor does not cover every column once")
    return {"order": order, "cat_maps": cat_maps}


def export_hgb(model) -> dict:
    """All trees of one HistGradientBoostingRegressor as flat typed arrays."""
    values, feats, flags, lefts, rights, bitset_rows, tree_starts, bitsets = [], [], [], [], [], [], [], []
    node_base = bitset_base = 0
    for iteration in model._predictors:
        (tree,) = iteration  # regression: one tree per iteration
        n = tree.nodes
        tree_starts.append(node_base)
        leaf = n["is_leaf"].astype(bool)
        values.append(np.where(leaf, n["value"], n["num_threshold"]).astype("<f8"))
        feats.append(n["feature_idx"].astype("<u1"))
        flags.append((leaf * FLAG_LEAF + n["missing_go_to_left"].astype(bool) * FLAG_MISSING_LEFT
                      + n["is_categorical"].astype(bool) * FLAG_CATEGORICAL).astype("<u1"))
        lefts.append(n["left"].astype("<u2"))
        rights.append(n["right"].astype("<u2"))
        bitset_rows.append((n["bitset_idx"].astype(np.int64) + bitset_base).astype("<u4"))
        raw = np.asarray(tree.raw_left_cat_bitsets, dtype="<u4")
        bitsets.append(raw)
        bitset_base += raw.shape[0]
        node_base += len(n)
    known, f_idx_map = model._bin_mapper.make_known_categories_bitsets()
    return {
        "pre": export_preprocessor(model),
        "baseline": float(np.asarray(model._baseline_prediction).ravel()[0]),
        "n_trees": len(tree_starts),
        "tree_starts": b64(np.asarray(tree_starts, dtype="<u4")),
        "value": b64(np.concatenate(values)),
        "feature": b64(np.concatenate(feats)),
        "flags": b64(np.concatenate(flags)),
        "left": b64(np.concatenate(lefts)),
        "right": b64(np.concatenate(rights)),
        "bitset_row": b64(np.concatenate(bitset_rows)),
        "bitsets": b64(np.concatenate(bitsets) if bitsets else np.zeros((0, 8), "<u4")),
        "known_bitsets": b64(np.asarray(known, dtype="<u4")),
        "f_idx_map": [int(x) for x in f_idx_map],
        "bitset_width": 8,
    }


def main(path: str) -> None:
    bundle = joblib.load(path)
    out = {"format": 1, "trained_at": bundle.get("trained_at"), "sklearn_version": bundle.get("sklearn_version")}
    for purpose in ("sale", "rent"):
        p = bundle[purpose]
        m = p["models"]
        out[purpose] = {
            "cols": list(m["cols"]),
            "encoder": export_encoder(p["encoder"]),
            "geo": clean({lvl: {"lat": g["lat"], "lon": g["lon"]} for lvl, g in p["geo"].items()}),
            "choices": clean({k: list(v) for k, v in p["choices"].items()}),
            "town_city": clean(p["town_city"]),
            "size_range": clean(p["size_range"]),
            "range_scale": float(p["range_scale"]),
            "latest_vintage": clean(p["latest_vintage"]),
            "low_confidence_types": clean(p["low_confidence_types"]),
            "type_counts": clean(p["type_counts"]),
            "metrics": clean(p["metrics"]),
            "metrics_by_info": clean(p["metrics_by_info"]),
            "models": {name: export_hgb(m[name]) for name in ("mean", "low", "high") if name in m},
        }
    OUT.parent.mkdir(parents=True, exist_ok=True)
    raw = json.dumps(out, separators=(",", ":"), allow_nan=False).encode("utf-8")
    with gzip.open(OUT, "wb", compresslevel=9) as f:
        f.write(raw)
    print(f"wrote {OUT} ({OUT.stat().st_size / 1e6:.1f} MB)")
    for purpose in ("sale", "rent"):
        cities = out[purpose]["choices"]["city"]
        has_ps = any(c in ("port said", "port saeed", "bur said", "portsaid") for c in cities)
        print(f"  {purpose}: {len(cities)} cities, Port Said {'FOUND' if has_ps else 'NOT in the data'}")


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    main(sys.argv[1])
