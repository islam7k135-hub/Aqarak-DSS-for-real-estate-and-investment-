// =========================================================
// ربط الذكاء الاصطناعي بالموقع: بيحوّل بيانات إعلان في بورسعيد لطلب يفهمه الموديل
//
// وضعين:
// 1) الموديل فيه بيانات بورسعيد (بعد ما يتدرّب عليها ويتصدّر بـ ai/export_model.py):
//    التقدير بيتحسب على بورسعيد والحي نفسه مباشرة.
// 2) الموديل لسه مفيهوش بورسعيد (الوضع الحالي) — "تقدير تقريبي":
//    الموديل بيحسب العقار كأنه في مدينة شبهها (PROXY_CITY = إسكندرية: مدينة ساحلية كبيرة
//    فيها بيانات بيع وإيجار)، فبيطلّع أثر النوع والمساحة والأوض زي ما اتعلمه هناك،
//    وبعدين الرقم بيتظبط على مستوى أسعار الحي في بورسعيد (PS_DISTRICT_M2 تحت).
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

// ---- التقدير التقريبي (لحد ما ييجي موديل فيه بورسعيد)
const PROXY_CITY = "alexandria";
// سعر متر الشقة (بيع) في كل حي في بورسعيد بالجنيه — نفس جدول الأحياء اللي الموقع بيستخدمه (public/js/data.js).
// لو الأسعار اتغيّرت في السوق، عدّلها هنا والتقدير كله بيتظبط عليها.
const PS_DISTRICT_M2 = { east: 32000, portfouad: 30000, arab: 24000, zohour: 22000, manakh: 19000, dawahy: 18000, west: 15000, south: 14000 };
// الشقة المرجعية اللي بنقارن بيها المدينتين
const REF = { property_type: "Apartment", size_sqm: 120, bedrooms: 3, bathrooms: 2 };

const firstKnown = (names, set) => names.map(E.normName).find((n) => n && set.has(n)) || null;

let cache = null;
function resolveAll() {
  if (cache) return cache;
  const b = E.getBundle();
  const out = {};
  // سعر متر الشقة المرجعية في مدينة المقارنة (بيع) — الأساس اللي بنظبط عليه
  let proxyRefM2 = null;
  if (b.sale.choiceSets.city.has(PROXY_CITY)) {
    const r = E.estimatePrice({ purpose: "sale", city: PROXY_CITY, ...REF });
    proxyRefM2 = r.estimated_price / REF.size_sqm;
  }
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
    const proxy = !city && !!proxyRefM2 && p.choiceSets.city.has(PROXY_CITY);
    out[purpose] = { city, districts, types, ready: !!city || proxy, proxy };
  }
  out.proxyRefM2 = proxyRefM2;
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
    mode: p.city ? "port_said" : p.proxy ? `rough (like ${PROXY_CITY}, scaled to Port Said district prices)` : "off",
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
  let all, r;
  try { all = resolveAll(); r = all[purpose]; } catch (e) { throw new SiteError(503, "err_ai_unavailable"); }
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
  if (r.proxy) {
    req.city = PROXY_CITY; // من غير إحداثيات: إحداثيات بورسعيد هتبقى برّه بيانات المدينة دي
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
  let { estimated_price: est, low, high } = res;
  let notes = res.notes.slice();
  if (r.proxy) {
    // نفس شكل الأسعار اللي الموديل اتعلمه، بس على مستوى أسعار الحي في بورسعيد
    const factor = PS_DISTRICT_M2[body.city] / all.proxyRefM2;
    const step = purpose === "sale" ? 1000 : 100;
    const scale = (x) => Math.max(step, Math.round((x * factor) / step) * step);
    est = scale(est); low = scale(low); high = scale(high);
    notes = notes.filter((n) => n.code !== "loc_unknown");
  } else if (!r.districts[body.city]) {
    notes.push({ code: "city_level" }); // الحي مش في الداتا → التقدير على مستوى بورسعيد كلها
  }
  return {
    purpose,
    period: res.period,
    estimate: est,
    low,
    high,
    perM2: Math.round(est / size),
    errorPct: res.typical_error_pct,
    detail: res.detail_level,
    notes,
    rough: r.proxy,
  };
}

module.exports = { status, estimateListing, SiteError, TYPE_TO_MODEL, PS_DISTRICT_M2 };
