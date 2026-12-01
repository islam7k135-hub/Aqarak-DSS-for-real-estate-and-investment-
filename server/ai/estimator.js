// =========================================================
// تقدير الأسعار بالذكاء الاصطناعي — نسخة Node من estimate.py (House market AI)
// الموديل نفسه (أشجار HistGradientBoosting) متصدّر في model.json.gz بالأمر:
//   python ai/export_model.py "<مسار price_models.joblib>"
// الكود ده بيعمل نفس اللي estimate.py بيعمله بالظبط (اتأكدنا بـ ai/check_parity.js)،
// فالموقع مش محتاج سيرفر Python.
// =========================================================
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");

const MODEL_FILE = process.env.AI_MODEL_FILE || path.join(__dirname, "model.json.gz");

const PURPOSES = { sale: "sale", buy: "sale", sell: "sale", rent: "rent" };
const EGYPT_BOX = [21.0, 32.0, 24.5, 37.0];
const CAT_COLS = ["property_type", "furnished", "city", "town", "district", "compound"];
const NUM_COLS = ["size_sqm", "bedrooms", "bathrooms", "maid_room", "floor", "lat", "lon", "vintage"];
const GEO_LEVELS = ["compound", "district", "town", "city"];
const MIN_SIDE = 0.10;
const LOCATION_ALIASES = {
  "new cairo tagamoa": "new cairo",
  "6th of october": "6 october",
  "hadayek 6th of october": "hadayek 6 october",
  "hadayek ahram": "hadayek ahram",
};
const TYPE_MAP = {
  apartment: "Apartment", studio: "Apartment", "serviced apartment": "Apartment",
  "hotel apartment": "Hotel Apartment",
  villa: "Villa", "stand alone villa": "Villa", "standalone villa": "Villa", ivilla: "Villa",
  "town house": "Townhouse", townhouse: "Townhouse",
  "twin house": "Twin House", twinhouse: "Twin House",
  duplex: "Duplex", penthouse: "Penthouse", chalet: "Chalet", land: "Land",
  cabin: "Cabin", bungalow: "Bungalow",
};
const FLAG_LEAF = 1, FLAG_MISSING_LEFT = 2, FLAG_CATEGORICAL = 4;

class BadInput extends Error {}

/* ---------- تحميل الموديل (مرة واحدة) ---------- */
let bundle = null;
function typed(b64, Type) {
  const buf = Buffer.from(b64, "base64");
  // نسخة في ArrayBuffer لوحدها عشان الـ alignment بتاع Float64Array
  return new Type(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length));
}
function loadModel(m) {
  return {
    order: m.pre.order,
    catMaps: m.pre.cat_maps,
    baseline: m.baseline,
    starts: typed(m.tree_starts, Uint32Array),
    value: typed(m.value, Float64Array),
    feature: typed(m.feature, Uint8Array),
    flags: typed(m.flags, Uint8Array),
    left: typed(m.left, Uint16Array),
    right: typed(m.right, Uint16Array),
    bitsetRow: typed(m.bitset_row, Uint32Array),
    bitsets: typed(m.bitsets, Uint32Array),
    known: typed(m.known_bitsets, Uint32Array),
    fIdxMap: m.f_idx_map,
    width: m.bitset_width,
  };
}
function getBundle() {
  if (bundle) return bundle;
  if (!fs.existsSync(MODEL_FILE)) throw new Error(`AI model file not found: ${MODEL_FILE}`);
  const raw = JSON.parse(zlib.gunzipSync(fs.readFileSync(MODEL_FILE)).toString("utf8"));
  for (const purpose of ["sale", "rent"]) {
    const p = raw[purpose];
    p.models = Object.fromEntries(Object.entries(p.models).map(([k, m]) => [k, loadModel(m)]));
    p.choiceSets = Object.fromEntries(Object.entries(p.choices).map(([k, v]) => [k, new Set(v)]));
  }
  bundle = raw;
  return bundle;
}

/* ---------- نفس دوال estimate.py ---------- */
function normName(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === "number" && Number.isNaN(value)) return null;
  let s = String(value).toLowerCase().trim();
  s = s.replace(/[-–—_/.,]/g, " ");
  s = s.replace(/\b(city|governorate|al|el|the)\b/g, " ");
  s = s.replace(/\s+/g, " ").trim();
  if (!s) return null;
  return LOCATION_ALIASES[s] || s;
}

// round() بتاعة Python (لو النص بالظبط بيروح للزوجي)
function pyRound(x) {
  const r = Math.round(x);
  return Math.abs(x % 1) === 0.5 && r % 2 !== 0 ? r - 1 : r;
}
function fmtG(x) { return String(Number(x.toPrecision(6))); }
function fmt0(x) { return pyRound(x).toFixed(0); }

function treeValue(m, t, X) {
  const base = m.starts[t];
  let i = 0;
  for (;;) {
    const n = base + i;
    const flags = m.flags[n];
    if (flags & FLAG_LEAF) return m.value[n];
    const v = X[m.feature[n]];
    const missingLeft = (flags & FLAG_MISSING_LEFT) !== 0;
    if (Number.isNaN(v)) {
      i = missingLeft ? m.left[n] : m.right[n];
    } else if (flags & FLAG_CATEGORICAL) {
      if (v < 0) { i = missingLeft ? m.left[n] : m.right[n]; continue; }
      const c = Math.trunc(v) & 255; // <uint8> زي sklearn
      const word = c >>> 5, bit = c & 31;
      if ((m.bitsets[m.bitsetRow[n] * m.width + word] >>> bit) & 1) i = m.left[n];
      else if ((m.known[m.fIdxMap[m.feature[n]] * m.width + word] >>> bit) & 1) i = m.right[n];
      else i = missingLeft ? m.left[n] : m.right[n]; // فئة مش معروفة = ناقصة
    } else {
      i = v <= m.value[n] ? m.left[n] : m.right[n];
    }
  }
}
// نفس الـ preprocessor اللي جوه HistGradientBoosting: الأعمدة الفئوية الأول وبأكواد جديدة، وبعدين الأرقام
function modelInput(m, X) {
  return m.order.map((col, k) => {
    const v = X[col];
    const map = m.catMaps[k];
    if (!map) return v;
    if (Number.isNaN(v)) return NaN;
    const inner = map[String(v)];
    return inner === undefined ? NaN : inner;
  });
}
function rawPredict(m, X) {
  const Xm = modelInput(m, X);
  let raw = m.baseline;
  for (let t = 0; t < m.starts.length; t++) raw += treeValue(m, t, Xm);
  return raw;
}

function makeFeatures(b, row) {
  const num = (v) => (v === null || v === undefined || v === "" ? NaN : Number(v));
  const feats = {};
  for (const col of NUM_COLS) feats[col] = num(row[col]);
  let lat = feats.lat, lon = feats.lon;
  for (const lvl of GEO_LEVELS) {
    if (!(Number.isNaN(lat) || Number.isNaN(lon))) break;
    const name = row[lvl];
    const g = b.geo[lvl];
    const glat = name != null && g && g.lat[name] != null ? g.lat[name] : NaN;
    const glon = name != null && g && g.lon[name] != null ? g.lon[name] : NaN;
    lat = glat; lon = glon;
  }
  feats.lat = lat; feats.lon = lon;
  if (b.latest_vintage !== null && b.latest_vintage !== undefined) feats.vintage = Number(b.latest_vintage);
  for (const col of CAT_COLS) {
    const v = row[col];
    const code = v === null || v === undefined ? null : b.encoder[col][v];
    feats[col] = code === null || code === undefined ? NaN : code;
  }
  return b.cols.map((c) => feats[c]);
}

let lastRaw = null; // آخر أرقام خام من الأشجار (لـ ai/check_parity.js بس)
function predict(b, X) {
  const raw = { mean: rawPredict(b.models.mean, X) };
  const mean = Math.exp(raw.mean);
  const out = { mean };
  lastRaw = raw;
  if (b.models.low) {
    raw.low = rawPredict(b.models.low, X);
    raw.high = rawPredict(b.models.high, X);
    const logMean = Math.log(mean);
    const down = Math.max(logMean - raw.low, MIN_SIDE);
    const up = Math.max(raw.high - logMean, MIN_SIDE);
    out.low = Math.exp(logMean - b.range_scale * down);
    out.high = Math.exp(logMean + b.range_scale * up);
  }
  return out;
}

function matchType(raw, choices, purpose) {
  const low = String(raw).trim().toLowerCase();
  const canon = TYPE_MAP[low] || String(raw).trim();
  const found = choices.find((c) => c.toLowerCase() === canon.toLowerCase());
  if (!found) throw new BadInput(`Property type '${raw}' is not available for ${purpose}. Allowed: ${choices.join(", ")}.`);
  return [found, low === "studio"];
}

const blank = (v) => v === undefined || v === null || (typeof v === "string" && !v.trim());

/**
 * نفس estimate_price في estimate.py. req = نفس حقول POST /estimate.
 * بيرجّع نفس الشكل + notes (نفس التحذيرات بس كأكواد عشان الموقع يترجمها).
 */
function estimatePrice(req) {
  const purpose = PURPOSES[req.purpose];
  if (!purpose) throw new BadInput("purpose must be sale, buy, sell or rent.");
  const size = Number(req.size_sqm);
  if (!(size > 0 && size <= 100000)) throw new BadInput("size_sqm must be above 0 and at most 100000.");
  const intOrNull = (v, name) => {
    if (blank(v)) return null;
    const n = Number(v);
    if (!Number.isInteger(n) || n < 0 || n > 20) throw new BadInput(`${name} must be a whole number from 0 to 20.`);
    return n;
  };
  const bedrooms = intOrNull(req.bedrooms, "bedrooms");
  const bathrooms = intOrNull(req.bathrooms, "bathrooms");
  const maidRoom = blank(req.maid_room) ? null : !!req.maid_room;
  const furnished = blank(req.furnished) ? null : String(req.furnished);
  if (furnished !== null && !["yes", "no", "partly"].includes(furnished)) throw new BadInput("furnished must be yes, no or partly.");
  const latIn = blank(req.lat) ? null : Number(req.lat);
  const lonIn = blank(req.lon) ? null : Number(req.lon);

  const b = getBundle()[purpose];
  const choices = b.choices;
  const warns = [];
  const notes = [];

  const [ptype, isStudio] = matchType(req.property_type, choices.property_type, purpose);

  const loc = {};
  for (const k of ["city", "town", "district", "compound"]) loc[k] = blank(req[k]) ? null : normName(req[k]);
  if (!Object.values(loc).some(Boolean)) throw new BadInput("Give at least one of: city, town, district, compound.");
  if (loc.city === null && loc.town !== null && Object.prototype.hasOwnProperty.call(b.town_city, loc.town)) loc.city = b.town_city[loc.town];
  for (const key of ["city", "town", "district", "compound"]) {
    const v = loc[key];
    if (v !== null && !b.choiceSets[key].has(v)) {
      warns.push(`${key} '${blank(req[key]) ? "None" : req[key]}' was not in the training data, so it is ignored.`);
      notes.push({ code: "loc_unknown", field: key });
      loc[key] = null;
    }
  }
  if (!Object.values(loc).some(Boolean)) throw new BadInput("None of the location names were recognised; see GET /options for known cities and towns.");

  const isLand = ptype === "Land";
  const beds = isStudio && bedrooms === null ? 0 : bedrooms;
  if (isLand && [bedrooms, bathrooms, maidRoom].some((v) => v !== null)) warns.push("bedrooms / bathrooms / maid_room are ignored for land.");
  const [loSize, hiSize] = b.size_range;
  if (!(loSize <= size && size <= hiSize)) {
    warns.push(`size ${fmtG(size)} sqm is outside the usual range seen in training (${fmt0(loSize)}-${fmt0(hiSize)} sqm); the estimate is less reliable.`);
    notes.push({ code: "size_range", min: Math.round(loSize), max: Math.round(hiSize) });
  }
  if (latIn !== null && lonIn !== null && !(EGYPT_BOX[0] <= latIn && latIn <= EGYPT_BOX[1] && EGYPT_BOX[2] <= lonIn && lonIn <= EGYPT_BOX[3])) {
    warns.push("lat/lon look outside Egypt - check the order (lat first).");
  }
  if ((latIn === null) !== (lonIn === null)) warns.push("lat and lon must be given together; they were ignored.");
  if (b.low_confidence_types.includes(ptype)) {
    warns.push(`Only ${b.type_counts[ptype]} '${ptype}' listings were in the training data, so treat this estimate as rough.`);
    notes.push({ code: "low_conf", count: b.type_counts[ptype] });
  }
  if (!blank(req.floor) && !b.cols.includes("floor")) warns.push(`floor is not used for ${purpose} estimates (no floor data for this type).`);

  const detailsMissing = !isLand && (bedrooms === null || bathrooms === null);
  let level;
  if (loc.compound) level = detailsMissing ? "no_details" : "full";
  else if (loc.district) level = "no_compound";
  else level = detailsMissing ? "minimum" : "town_only";
  const byInfo = b.metrics_by_info;
  if (level !== "full") {
    const hints = [];
    if (!loc.compound) hints.push("the compound name");
    if (detailsMissing) hints.push("bedrooms and bathrooms");
    warns.push(`Typical error with this much detail is about ${fmt0(byInfo[level].median_error_pct)}%; adding ${hints.join(" and ")} would bring it to about ${fmt0(byInfo.full.median_error_pct)}%.`);
    if (detailsMissing) notes.push({ code: "add_rooms" });
  }

  const both = latIn !== null && lonIn !== null;
  const row = {
    property_type: ptype, furnished, ...loc,
    size_sqm: size,
    bedrooms: isLand ? null : beds,
    bathrooms: isLand ? null : bathrooms,
    maid_room: isLand || maidRoom === null ? null : Number(maidRoom),
    floor: blank(req.floor) ? null : Number(req.floor),
    lat: both ? latIn : null,
    lon: both ? lonIn : null,
  };
  const p = predict(b, makeFeatures(b, row));

  const step = purpose === "sale" ? 1000 : 100;
  const r = (x) => pyRound(x / step) * step;
  const est = r(p.mean), low = r(p.low), high = r(p.high);
  return {
    purpose,
    currency: "EGP",
    period: purpose === "sale" ? "total" : "per_month",
    estimated_price: est, low, high,
    price_per_sqm: pyRound(est / size),
    typical_error_pct: byInfo[level].median_error_pct,
    detail_level: level,
    location_used: loc,
    warnings: warns,
    notes,
  };
}

function options(purpose) {
  const c = getBundle()[purpose === "rent" ? "rent" : "sale"].choices;
  return { purpose, property_types: c.property_type, cities: c.city, towns: c.town, districts: c.district, furnished: ["yes", "no", "partly"] };
}

function info() {
  const b = getBundle();
  return {
    trainedAt: b.trained_at,
    sale: b.sale.metrics.median_error_pct,
    rent: b.rent.metrics.median_error_pct,
  };
}

module.exports = { estimatePrice, options, info, getBundle, normName, BadInput, _lastRaw: () => lastRaw };
