// =========================================================
// ربط الذكاء الاصطناعي بالموقع: بيحوّل بيانات إعلان في بورسعيد لطلب يفهمه الموديل
//
// الموديل الحالي متدرّب على مدن تانية بس، فالتقدير بيفضل مقفول لحد ما ييجي موديل فيه بورسعيد.
// أول ما تصدّر موديل جديد فيه بورسعيد (ai/export_model.py) كل حاجة بتشتغل لوحدها.
//
// لو أسماء الأحياء في الداتا الجديدة مختلفة: افتح /api/ai/status هتلاقي كل حي اتعرف ولا لأ،
// وضيف الاسم اللي في الداتا تحت في DISTRICT_NAMES.
// =========================================================
const E = require("./estimator");

// أنواع الموقع ← أنواع الموديل (المكتب مش موجود في الموديل)
const TYPE_TO_MODEL = { apartment: "Apartment", villa: "Villa", duplex: "Duplex", chalet: "Chalet", land: "Land" };

// اسم بورسعيد زي ما ممكن يكون مكتوب في الداتا
const CITY_NAMES = ["port said", "port saeed", "portsaid", "bur said", "bur saeed", "port said governorate"];

// أحياء الموقع ← الأسماء اللي ممكن تكون في الداتا (أول اسم موجود هو اللي بيتستخدم)
const DISTRICT_NAMES = {
  east:      ["sharq", "sharq district", "al sharq", "east", "east district", "hay sharq", "port said east"],
  arab:      ["arab", "arab district", "al arab", "hay arab"],
  manakh:    ["manakh", "manakh district", "al manakh", "hay manakh"],
  zohour:    ["zohour", "zohour district", "zuhur", "zohor", "al zohour", "hay zohour"],
  dawahy:    ["dawahy", "dawahi", "dawahy district", "al dawahy", "hay dawahy"],
  south:     ["ganoub", "ganoub district", "south", "south district", "janoub", "al ganoub", "hay ganoub"],
  west:      ["gharb", "gharb district", "west", "west district", "al gharb", "hay gharb"],
  portfouad: ["port fouad", "port fuad", "port fouad city", "bur fouad"],
};
const SITE_DISTRICTS = Object.keys(DISTRICT_NAMES);
const PS_BOX = { minLat: 31.0, maxLat: 31.5, minLng: 32.0, maxLng: 32.6 };

const IS_VERCEL = !!process.env.VERCEL;
// للتجربة على جهازك بس: AI_TEST_CITY=alexandria بيخلّي التقدير يشتغل كأن العقار في المدينة دي
const TEST_CITY = !IS_VERCEL && process.env.AI_TEST_CITY ? E.normName(process.env.AI_TEST_CITY) : null;

const firstKnown = (names, set) => names.map(E.normName).find((n) => n && set.has(n)) || null;

let cache = null;
function resolveAll() {
  if (cache) return cache;
  const b = E.getBundle();
  const out = {};
  for (const purpose of ["sale", "rent"]) {
    const p = b[purpose];
    const city = firstKnown(CITY_NAMES, p.choiceSets.city);
    const towns = new Set(Object.keys(p.town_city).filter((t) => city && p.town_city[t] === city));
    const districts = {};
    for (const key of SITE_DISTRICTS) {
      if (!city) { districts[key] = null; continue; }
      const town = firstKnown(DISTRICT_NAMES[key], towns);
      const district = town ? null : firstKnown(DISTRICT_NAMES[key], p.choiceSets.district);
      districts[key] = town ? { town } : district ? { district } : null;
    }
    const types = Object.keys(TYPE_TO_MODEL).filter((k) => p.choices.property_type.includes(TYPE_TO_MODEL[k]));
    const testOk = TEST_CITY && p.choiceSets.city.has(TEST_CITY);
    out[purpose] = { city, districts, types, ready: !!city || !!testOk, test: !city && !!testOk };
  }
  cache = out;
  return out;
}

function status() {
  let r;
  try { r = resolveAll(); } catch (e) { return { sale: { ready: false, types: [] }, rent: { ready: false, types: [] }, error: "model_missing" }; }
  const info = E.info();
  const view = (p) => ({
    ready: p.ready,
    types: p.ready ? p.types : [],
    ...(p.test ? { testCity: TEST_CITY } : {}),
    portSaid: p.city ? "found" : "not in the data yet",
    districts: Object.fromEntries(SITE_DISTRICTS.map((k) => [k, p.districts[k] ? Object.values(p.districts[k])[0] : null])),
  });
  return { sale: view(r.sale), rent: view(r.rent), trainedAt: info.trainedAt };
}

class SiteError extends Error {
  constructor(status, code) { super(code); this.status = status; }
}

const int0 = (v) => {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 && n <= 20 ? n : null; // 0 في الموقع معناها "مش مكتوب"
};

/** body = { purpose, type, city (حي في الموقع), size, beds, baths, lat, lng } */
function estimateListing(body) {
  const purpose = body.purpose === "rent" ? "rent" : body.purpose === "sale" ? "sale" : null;
  if (!purpose) throw new SiteError(400, "err_generic");
  let r;
  try { r = resolveAll()[purpose]; } catch (e) { throw new SiteError(503, "err_ai_unavailable"); }
  if (!r.ready) throw new SiteError(503, "err_ai_unavailable");
  const modelType = TYPE_TO_MODEL[body.type];
  if (!modelType || !r.types.includes(body.type)) throw new SiteError(400, "err_ai_type");
  if (!SITE_DISTRICTS.includes(body.city)) throw new SiteError(400, "err_required");
  const size = Number(body.size);
  if (!(size > 0 && size <= 100000)) throw new SiteError(400, "err_required");

  const land = body.type === "land";
  const req = { purpose, property_type: modelType, size_sqm: size };
  if (!land) {
    const beds = int0(body.beds), baths = int0(body.baths);
    if (beds !== null) req.bedrooms = beds;
    if (baths !== null) req.bathrooms = baths;
  }
  if (r.test) {
    req.city = TEST_CITY;
  } else {
    req.city = r.city;
    Object.assign(req, r.districts[body.city] || {});
    const lat = Number(body.lat), lng = Number(body.lng);
    if (body.lat != null && body.lng != null && lat > PS_BOX.minLat && lat < PS_BOX.maxLat && lng > PS_BOX.minLng && lng < PS_BOX.maxLng) {
      req.lat = lat; req.lon = lng;
    }
  }

  let res;
  try { res = E.estimatePrice(req); } catch (e) {
    if (e instanceof E.BadInput) throw new SiteError(400, "err_ai_unavailable");
    throw e;
  }
  const notes = res.notes.slice();
  // الحي مش في الداتا → التقدير على مستوى المدينة كلها
  if (!r.test && !r.districts[body.city]) notes.push({ code: "city_level" });
  return {
    purpose,
    period: res.period,
    estimate: res.estimated_price,
    low: res.low,
    high: res.high,
    perM2: res.price_per_sqm,
    errorPct: res.typical_error_pct,
    detail: res.detail_level,
    notes,
    ...(r.test ? { testCity: TEST_CITY } : {}),
  };
}

module.exports = { status, estimateListing, SiteError, TYPE_TO_MODEL };
