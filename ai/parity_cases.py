"""
parity_cases.py - makes random test requests, runs them through the ORIGINAL estimate.py, and saves the
answers so ai/check_parity.js can prove the site's Node version gives the same numbers.

    python ai/parity_cases.py "C:\\path\\to\\Housing market AI" 3000

The first argument is the folder that has estimate.py and models/price_models.joblib.
Writes ai/parity_cases.json (not needed on the site; it is only for the check).
"""
from __future__ import annotations

import json
import math
import random
import sys
from pathlib import Path

ai_dir, n_cases = Path(sys.argv[1]).resolve(), int(sys.argv[2]) if len(sys.argv) > 2 else 2000
sys.path.insert(0, str(ai_dir))
import estimate as E  # noqa: E402  (the original service, unchanged)

OUT = Path(__file__).resolve().parent / "parity_cases.json"
rng = random.Random(20261201)
bundle = E.get_bundle()

captured = {}
_orig_predict = E.predict


def spy(models, X, range_scale=1.0):
    captured["X"], captured["models"] = X, models
    return _orig_predict(models, X, range_scale)


E.predict = spy

TYPE_SPELLINGS = ["Apartment", "apartment", "STUDIO", "Stand Alone Villa", "town house", "Twin House", "duplex",
                  "Penthouse", "chalet", "Land", "Cabin", "Hotel Apartment", "Roof", "Bungalow", "castle", "Villa"]


def pick(lst, p=1.0):
    return rng.choice(lst) if lst and rng.random() < p else None


def messy(name):
    if name is None:
        return None
    r = rng.random()
    if r < 0.15:
        return name.upper()
    if r < 0.25:
        return f"El {name.title()} City"
    if r < 0.30:
        return name + "x"  # unknown name -> warning
    return name


def make_case(purpose_key):
    purpose = E.PURPOSES[purpose_key]
    c = bundle[purpose]["choices"]
    req = {"purpose": purpose_key,
           "property_type": rng.choice(c["property_type"]) if rng.random() < 0.8 else rng.choice(TYPE_SPELLINGS),
           "size_sqm": round(math.exp(rng.uniform(math.log(15), math.log(2500))), rng.choice([0, 0, 1, 2]))}
    for key, p in (("city", 0.5), ("town", 0.6), ("district", 0.4), ("compound", 0.3)):
        v = messy(pick(c[key], p))
        if v is not None:
            req[key] = v
    if rng.random() < 0.05:
        req["town"] = "Nowhere Town"
    if rng.random() < 0.7:
        req["bedrooms"] = rng.randint(0, 7)
    if rng.random() < 0.7:
        req["bathrooms"] = rng.randint(0, 6)
    if rng.random() < 0.3:
        req["maid_room"] = rng.random() < 0.5
    if rng.random() < 0.4:
        req["furnished"] = rng.choice(["yes", "no", "partly"])
    if rng.random() < 0.15:
        req["floor"] = rng.randint(0, 20)
    r = rng.random()
    if r < 0.2:
        req["lat"], req["lon"] = round(rng.uniform(29.0, 31.6), 5), round(rng.uniform(29.5, 33.0), 5)
    elif r < 0.23:
        req["lat"] = round(rng.uniform(29.0, 31.6), 5)
    elif r < 0.25:
        req["lat"], req["lon"] = 40.0, 10.0
    return req


cases = []
for i in range(n_cases):
    req = make_case(rng.choice(["sale", "rent", "buy", "sell"]))
    captured.clear()
    try:
        res = E.estimate_price(E.EstimateRequest(**req))
    except E.BadInput as exc:
        cases.append({"req": req, "error": str(exc)})
        continue
    X, models = captured["X"], captured["models"]
    cols = models["cols"]
    raw = {k: float(models[k].predict(X[cols])[0]) for k in ("mean", "low", "high") if k in models}
    cases.append({"req": req, "res": res, "raw": raw})

OUT.write_text(json.dumps(cases, allow_nan=False), encoding="utf-8")
ok = sum(1 for c in cases if "res" in c)
print(f"wrote {OUT}: {len(cases)} cases ({ok} estimates, {len(cases) - ok} expected errors)")
