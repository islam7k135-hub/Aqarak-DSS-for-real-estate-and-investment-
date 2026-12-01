// check_parity.js — بيتأكد إن نسخة Node (server/ai/estimator.js) بتطلّع نفس أرقام estimate.py بالظبط
//   node ai/check_parity.js            (بعد python ai/parity_cases.py ...)
const path = require("path");
const fs = require("fs");
const E = require(path.join(__dirname, "..", "server", "ai", "estimator.js"));

const cases = JSON.parse(fs.readFileSync(path.join(__dirname, "parity_cases.json"), "utf8"));
const stripHint = (w) => w.replace(/ Did you mean: .*\?$/, "");
let bad = 0, maxRel = 0;
const fail = (i, msg, c) => { if (bad++ < 15) console.log(`FAIL #${i}: ${msg}\n  req: ${JSON.stringify(c.req)}`); };

cases.forEach((c, i) => {
  let got;
  try { got = E.estimatePrice(c.req); } catch (e) {
    if (!(e instanceof E.BadInput)) return fail(i, `crash: ${e.stack}`, c);
    if (!c.error) return fail(i, `unexpected error: ${e.message}`, c);
    if (e.message !== c.error) return fail(i, `error text differs:\n  py: ${c.error}\n  js: ${e.message}`, c);
    return;
  }
  if (c.error) return fail(i, `expected error "${c.error}" but got an estimate`, c);
  const exp = c.res;
  for (const k of ["purpose", "currency", "period", "estimated_price", "low", "high", "price_per_sqm", "typical_error_pct", "detail_level"]) {
    if (got[k] !== exp[k]) return fail(i, `${k}: py ${exp[k]} js ${got[k]}`, c);
  }
  if (JSON.stringify(got.location_used) !== JSON.stringify(exp.location_used)) return fail(i, `location_used py ${JSON.stringify(exp.location_used)} js ${JSON.stringify(got.location_used)}`, c);
  const ew = exp.warnings.map(stripHint), gw = got.warnings.map(stripHint);
  if (JSON.stringify(ew) !== JSON.stringify(gw)) return fail(i, `warnings\n  py: ${JSON.stringify(ew)}\n  js: ${JSON.stringify(gw)}`, c);
  // الأرقام الخام من الأشجار (قبل التقريب) لازم تبقى متطابقة
  const raw = E._lastRaw();
  for (const k of Object.keys(c.raw)) {
    const rel = Math.abs(raw[k] - c.raw[k]) / Math.max(1, Math.abs(c.raw[k]));
    maxRel = Math.max(maxRel, rel);
    if (rel > 1e-12) return fail(i, `raw ${k}: py ${c.raw[k]} js ${raw[k]}`, c);
  }
});

const b = E.getBundle();
console.log(`biggest raw difference: ${maxRel}`);
const t0 = Date.now();
let n = 0;
for (const c of cases) { if (c.res) { E.estimatePrice(c.req); n++; } }
const ms = (Date.now() - t0) / Math.max(n, 1);
console.log(bad ? `${bad} of ${cases.length} cases DIFFER` : `all ${cases.length} cases match estimate.py exactly`);
console.log(`speed: ${ms.toFixed(2)} ms per estimate; model trained ${b.trained_at}`);
process.exit(bad ? 1 : 0);
