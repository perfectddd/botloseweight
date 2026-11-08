/**
 * Health classification rules (single source of truth).
 *
 * Used by the server (Flex messages, AI context) and by the LIFF Dashboard:
 * Dashboard.html injects getClientHealthRulesScript(), which serialises the
 * same HEALTH_RULES table and classify functions into the page, so both sides
 * always agree on thresholds and labels.
 *
 * Levels (shared with CSS classes .chip--<level>):
 *   ok     ปกติ            (green)
 *   warn   เฝ้าระวัง        (yellow)
 *   high   สูง/ผิดปกติ      (orange)
 *   danger ควรพบแพทย์      (red)
 *   none   ไม่ได้ตรวจ/ไม่มีข้อมูล
 *
 * Thresholds follow Thai guidelines (Thai Hypertension Society 2019 for blood
 * pressure) and common adult lab reference ranges. They are general guidance,
 * not a diagnosis: the reference range printed on the user's own lab report
 * takes precedence.
 *
 * Band format: ascending list; the first band whose `lt` (less-than) bound
 * exceeds the value wins, and the final band has no `lt`.
 * Gender-specific bands go in `male` / `female`; `bands` is the fallback.
 */
var HEALTH_RULES = {
  // ---- Blood sugar ----
  sugar: { th: "น้ำตาลในเลือด (FBS)", unit: "mg/dL", group: "sugar", bands: [
    { lt: 70, level: "warn", label: "ต่ำ" },
    { lt: 100, level: "ok", label: "ปกติ" },
    { lt: 126, level: "warn", label: "เสี่ยงเบาหวาน" },
    { level: "high", label: "สูง (เกณฑ์เบาหวาน)" }
  ]},
  hba1c: { th: "น้ำตาลสะสม (HbA1c)", unit: "%", group: "sugar", bands: [
    { lt: 5.7, level: "ok", label: "ปกติ" },
    { lt: 6.5, level: "warn", label: "เสี่ยงเบาหวาน" },
    { lt: 8, level: "high", label: "สูง (เกณฑ์เบาหวาน)" },
    { level: "danger", label: "สูงมาก" }
  ]},

  // ---- Lipids ----
  cholesterol: { th: "คอเลสเตอรอลรวม", unit: "mg/dL", group: "lipids", bands: [
    { lt: 200, level: "ok", label: "ปกติ" },
    { lt: 240, level: "warn", label: "ค่อนข้างสูง" },
    { level: "high", label: "สูง" }
  ]},
  triglycerides: { th: "ไตรกลีเซอไรด์", unit: "mg/dL", group: "lipids", bands: [
    { lt: 150, level: "ok", label: "ปกติ" },
    { lt: 200, level: "warn", label: "ค่อนข้างสูง" },
    { lt: 500, level: "high", label: "สูง" },
    { level: "danger", label: "สูงมาก" }
  ]},
  ldl: { th: "LDL (ไขมันเลว)", unit: "mg/dL", group: "lipids", bands: [
    { lt: 130, level: "ok", label: "ปกติ" },
    { lt: 160, level: "warn", label: "ค่อนข้างสูง" },
    { lt: 190, level: "high", label: "สูง" },
    { level: "danger", label: "สูงมาก" }
  ]},
  hdl: { th: "HDL (ไขมันดี)", unit: "mg/dL", group: "lipids",
    male: [
      { lt: 40, level: "high", label: "ต่ำ" },
      { level: "ok", label: "ปกติ" }
    ],
    female: [
      { lt: 50, level: "high", label: "ต่ำ" },
      { level: "ok", label: "ปกติ" }
    ],
    bands: [
      { lt: 40, level: "high", label: "ต่ำ" },
      { level: "ok", label: "ปกติ" }
    ]
  },

  // ---- Kidney ----
  bun: { th: "BUN", unit: "mg/dL", group: "kidney", bands: [
    { lt: 7, level: "warn", label: "ต่ำ" },
    { lt: 21, level: "ok", label: "ปกติ" },
    { lt: 40, level: "high", label: "สูง" },
    { level: "danger", label: "สูงมาก" }
  ]},
  creatinine: { th: "ครีเอตินิน", unit: "mg/dL", group: "kidney",
    male: [
      { lt: 0.7, level: "warn", label: "ต่ำ" },
      { lt: 1.31, level: "ok", label: "ปกติ" },
      { lt: 2, level: "high", label: "สูง" },
      { level: "danger", label: "สูงมาก" }
    ],
    female: [
      { lt: 0.6, level: "warn", label: "ต่ำ" },
      { lt: 1.11, level: "ok", label: "ปกติ" },
      { lt: 2, level: "high", label: "สูง" },
      { level: "danger", label: "สูงมาก" }
    ],
    bands: [
      { lt: 0.6, level: "warn", label: "ต่ำ" },
      { lt: 1.31, level: "ok", label: "ปกติ" },
      { lt: 2, level: "high", label: "สูง" },
      { level: "danger", label: "สูงมาก" }
    ]
  },
  egfr: { th: "eGFR (การทำงานของไต)", unit: "mL/min/1.73m²", group: "kidney", bands: [
    { lt: 15, level: "danger", label: "ไตวายระยะ 5" },
    { lt: 30, level: "danger", label: "ไตเสื่อมระยะ 4" },
    { lt: 60, level: "high", label: "ไตเสื่อมระยะ 3" },
    { lt: 90, level: "warn", label: "ลดลงเล็กน้อย" },
    { level: "ok", label: "ปกติ" }
  ]},
  potassium: { th: "โพแทสเซียม", unit: "mmol/L", group: "kidney", bands: [
    { lt: 3, level: "danger", label: "ต่ำมาก" },
    { lt: 3.5, level: "warn", label: "ต่ำ" },
    { lt: 5.1, level: "ok", label: "ปกติ" },
    { lt: 6, level: "high", label: "สูง" },
    { level: "danger", label: "สูงมาก" }
  ]},
  phosphorus: { th: "ฟอสฟอรัส", unit: "mg/dL", group: "kidney", bands: [
    { lt: 2.5, level: "warn", label: "ต่ำ" },
    { lt: 4.6, level: "ok", label: "ปกติ" },
    { lt: 5.5, level: "high", label: "สูง" },
    { level: "danger", label: "สูงมาก" }
  ]},

  // ---- Liver ----
  ast: { th: "AST (SGOT)", unit: "U/L", group: "liver", bands: [
    { lt: 41, level: "ok", label: "ปกติ" },
    { lt: 121, level: "warn", label: "สูงเล็กน้อย" },
    { level: "high", label: "สูง" }
  ]},
  alt: { th: "ALT (SGPT)", unit: "U/L", group: "liver", bands: [
    { lt: 41, level: "ok", label: "ปกติ" },
    { lt: 121, level: "warn", label: "สูงเล็กน้อย" },
    { level: "high", label: "สูง" }
  ]},

  // ---- Uric acid ----
  uric_acid: { th: "กรดยูริก", unit: "mg/dL", group: "uric",
    male: [
      { lt: 7.1, level: "ok", label: "ปกติ" },
      { lt: 9, level: "high", label: "สูง" },
      { level: "danger", label: "สูงมาก" }
    ],
    female: [
      { lt: 6.1, level: "ok", label: "ปกติ" },
      { lt: 9, level: "high", label: "สูง" },
      { level: "danger", label: "สูงมาก" }
    ],
    bands: [
      { lt: 7.1, level: "ok", label: "ปกติ" },
      { lt: 9, level: "high", label: "สูง" },
      { level: "danger", label: "สูงมาก" }
    ]
  },

  // ---- Complete blood count ----
  hemoglobin: { th: "ฮีโมโกลบิน", unit: "g/dL", group: "cbc",
    male: [
      { lt: 10, level: "high", label: "ต่ำมาก (โลหิตจาง)" },
      { lt: 13, level: "warn", label: "ต่ำ" },
      { lt: 17.1, level: "ok", label: "ปกติ" },
      { level: "warn", label: "สูง" }
    ],
    female: [
      { lt: 10, level: "high", label: "ต่ำมาก (โลหิตจาง)" },
      { lt: 12, level: "warn", label: "ต่ำ" },
      { lt: 15.6, level: "ok", label: "ปกติ" },
      { level: "warn", label: "สูง" }
    ],
    bands: [
      { lt: 10, level: "high", label: "ต่ำมาก (โลหิตจาง)" },
      { lt: 12, level: "warn", label: "ต่ำ" },
      { lt: 17.1, level: "ok", label: "ปกติ" },
      { level: "warn", label: "สูง" }
    ]
  },
  wbc: { th: "เม็ดเลือดขาว (WBC)", unit: "×10³/µL", group: "cbc", bands: [
    { lt: 4, level: "warn", label: "ต่ำ" },
    { lt: 11.1, level: "ok", label: "ปกติ" },
    { level: "warn", label: "สูง" }
  ]},
  platelets: { th: "เกล็ดเลือด", unit: "×10³/µL", group: "cbc", bands: [
    { lt: 50, level: "danger", label: "ต่ำมาก" },
    { lt: 150, level: "warn", label: "ต่ำ" },
    { lt: 451, level: "ok", label: "ปกติ" },
    { level: "warn", label: "สูง" }
  ]}
};

/** Display groups for the lab report, in order. */
var LAB_GROUPS = [
  { key: "sugar", th: "น้ำตาล" },
  { key: "lipids", th: "ไขมันในเลือด" },
  { key: "kidney", th: "การทำงานของไต" },
  { key: "liver", th: "การทำงานของตับ" },
  { key: "uric", th: "กรดยูริก" },
  { key: "cbc", th: "ความสมบูรณ์ของเม็ดเลือด" }
];

/** One-line plain-Thai explanations shown in the lab trend view. */
var LAB_DESCRIPTIONS = {
  sugar: "ระดับน้ำตาลหลังงดอาหาร 8 ชั่วโมง ใช้คัดกรองเบาหวาน",
  hba1c: "น้ำตาลเฉลี่ยย้อนหลังประมาณ 3 เดือน ใช้ติดตามการคุมเบาหวาน",
  cholesterol: "ไขมันรวมในเลือด ถ้าสูงเพิ่มความเสี่ยงโรคหัวใจและหลอดเลือด",
  triglycerides: "ไขมันที่ขึ้นตามแป้ง น้ำตาล และแอลกอฮอล์ที่กิน",
  ldl: "ไขมันเลว สะสมในผนังหลอดเลือด ยิ่งต่ำยิ่งดี",
  hdl: "ไขมันดี ช่วยขนไขมันออกจากหลอดเลือด ยิ่งสูงยิ่งดี",
  bun: "ของเสียจากการย่อยโปรตีน สะท้อนการทำงานของไตและภาวะขาดน้ำ",
  creatinine: "ของเสียจากกล้ามเนื้อที่ไตกรองออก ถ้าสูงอาจบอกว่าไตทำงานลดลง",
  egfr: "อัตราการกรองของไต ยิ่งสูงยิ่งดี ต่ำกว่า 60 ควรติดตามกับแพทย์",
  potassium: "เกลือแร่ที่ควบคุมจังหวะการเต้นของหัวใจ ผู้ป่วยโรคไตต้องระวังทั้งสูงและต่ำ",
  phosphorus: "เกลือแร่ที่มักสูงในผู้ป่วยโรคไต พบมากในอาหารแปรรูปและเครื่องดื่มบางชนิด",
  ast: "เอนไซม์ตับและกล้ามเนื้อ สูงได้จากตับอักเสบ ไขมันพอกตับ หรือออกกำลังหนัก",
  alt: "เอนไซม์ที่จำเพาะกับตับมากกว่า AST ใช้ติดตามไขมันพอกตับและตับอักเสบ",
  uric_acid: "ถ้าสูงเสี่ยงโรคเกาต์และนิ่วในไต สัมพันธ์กับเครื่องในสัตว์ ยอดผัก และแอลกอฮอล์",
  hemoglobin: "สารนำออกซิเจนในเม็ดเลือดแดง ถ้าต่ำคือภาวะโลหิตจาง",
  wbc: "เม็ดเลือดขาว สูงได้เวลาติดเชื้อ ต่ำอาจทำให้ภูมิคุ้มกันลดลง",
  platelets: "เกล็ดเลือดช่วยให้เลือดแข็งตัว ถ้าต่ำมากเลือดออกง่าย"
};

/**
 * Normal ("ok") range for a lab, for chart shading: {min, max} (either may be null).
 */
function getLabNormalRange(key, context) {
  var rule = HEALTH_RULES[key];
  if (!rule) return null;
  var gender = context && context.gender ? String(context.gender).toLowerCase() : "";
  var bands = (gender && rule[gender]) || rule.bands;
  var lower = 0;
  for (var i = 0; i < bands.length; i++) {
    if (bands[i].level === "ok") return { min: lower || null, max: bands[i].lt === undefined ? null : bands[i].lt };
    if (bands[i].lt !== undefined) lower = bands[i].lt;
  }
  return null;
}

/**
 * Blood pressure categories (Thai Hypertension Society 2019, office/clinic BP).
 * A reading takes the worse category of its systolic and diastolic values.
 */
var BP_CATEGORIES = [
  { key: "low",         sysLt: 90,  diaLt: 60,  level: "warn",   label: "ความดันต่ำ" },
  { key: "optimal",     sysLt: 120, diaLt: 80,  level: "ok",     label: "เหมาะสม" },
  { key: "normal",      sysLt: 130, diaLt: 85,  level: "ok",     label: "ปกติ" },
  { key: "high_normal", sysLt: 140, diaLt: 90,  level: "warn",   label: "ปกติค่อนสูง" },
  { key: "grade1",      sysLt: 160, diaLt: 100, level: "high",   label: "ความดันสูงระดับ 1" },
  { key: "grade2",      sysLt: 180, diaLt: 110, level: "danger", label: "ความดันสูงระดับ 2" },
  { key: "grade3",                              level: "danger", label: "ความดันสูงระดับ 3 (ควรพบแพทย์ทันที)" }
];

/** Home BP threshold for hypertension (average of home readings). */
var HOME_BP_THRESHOLD = { systolic: 135, diastolic: 85 };

var HEALTH_LEVEL_RANK = { none: 0, ok: 1, warn: 2, high: 3, danger: 4 };

/**
 * Classifies a single metric value.
 * @param {string} metricKey key in HEALTH_RULES (e.g. "ldl")
 * @param {*} value numeric value; empty, non-numeric or 0 means "not measured"
 * @param {{gender?: string}=} context user info for gender-specific ranges
 * @return {{key: string, value: (number|null), level: string, label: string, th: string, unit: string}}
 */
function classifyValue(metricKey, value, context) {
  var rule = HEALTH_RULES[metricKey];
  var num = parseFloat(value);
  var base = {
    key: metricKey,
    value: null,
    level: "none",
    label: "ไม่ได้ตรวจ",
    th: rule ? rule.th : metricKey,
    unit: rule ? rule.unit : ""
  };
  if (!rule) {
    base.label = "ไม่มีเกณฑ์";
    return base;
  }
  // Legacy rows store unmeasured labs as 0; no tracked lab is physiologically 0.
  if (!isFinite(num) || num <= 0) return base;

  var gender = context && context.gender ? String(context.gender).toLowerCase() : "";
  var bands = (gender && rule[gender]) || rule.bands;
  for (var i = 0; i < bands.length; i++) {
    if (bands[i].lt === undefined || num < bands[i].lt) {
      base.value = num;
      base.level = bands[i].level;
      base.label = bands[i].label;
      return base;
    }
  }
  return base;
}

/**
 * Classifies a blood pressure reading by the worse of systolic/diastolic.
 * Readings below 90/60 count as low only when no part of the reading is high.
 * @return {{key: string, level: string, label: string, isCrisis: boolean, systolic: (number|null), diastolic: (number|null)}}
 */
function classifyBloodPressure(systolic, diastolic) {
  var sys = parseFloat(systolic);
  var dia = parseFloat(diastolic);
  if (!isFinite(sys) || !isFinite(dia) || sys <= 0 || dia <= 0) {
    return { key: "none", level: "none", label: "ไม่มีข้อมูล", isCrisis: false, systolic: null, diastolic: null };
  }

  function indexFor(v, field) {
    // Skip the "low" category (index 0) here; low is handled separately below.
    for (var i = 1; i < BP_CATEGORIES.length; i++) {
      var bound = BP_CATEGORIES[i][field];
      if (bound === undefined || v < bound) return i;
    }
    return BP_CATEGORIES.length - 1;
  }

  var idx = Math.max(indexFor(sys, "sysLt"), indexFor(dia, "diaLt"));
  var isOptimal = BP_CATEGORIES[idx].key === "optimal";
  if (isOptimal && (sys < BP_CATEGORIES[0].sysLt || dia < BP_CATEGORIES[0].diaLt)) idx = 0;

  var cat = BP_CATEGORIES[idx];
  return {
    key: cat.key,
    level: cat.level,
    label: cat.label,
    isCrisis: cat.key === "grade3",
    systolic: sys,
    diastolic: dia
  };
}

/** Returns the worse of two levels (useful for summarising a whole lab report). */
function worseHealthLevel(a, b) {
  return (HEALTH_LEVEL_RANK[a] || 0) >= (HEALTH_LEVEL_RANK[b] || 0) ? a : b;
}

/**
 * SI -> conventional unit conversions for labs that Thai reports sometimes print
 * in SI units. `detect` flags an unlabelled value that is only plausible in SI.
 */
var LAB_UNIT_CONVERSIONS = {
  sugar:         { si: "mmol/L", convert: function(v) { return Math.round(v * 18.016); }, detect: function(v) { return v < 35; } },
  cholesterol:   { si: "mmol/L", convert: function(v) { return Math.round(v * 38.67); }, detect: function(v) { return v < 20; } },
  ldl:           { si: "mmol/L", convert: function(v) { return Math.round(v * 38.67); }, detect: function(v) { return v < 15; } },
  hdl:           { si: "mmol/L", convert: function(v) { return Math.round(v * 38.67); }, detect: function(v) { return v < 5; } },
  triglycerides: { si: "mmol/L", convert: function(v) { return Math.round(v * 88.57); }, detect: function(v) { return v < 15; } },
  creatinine:    { si: "µmol/L", convert: function(v) { return Math.round(v / 88.4 * 100) / 100; }, detect: function(v) { return v > 20; } },
  uric_acid:     { si: "µmol/L", convert: function(v) { return Math.round(v / 59.48 * 10) / 10; }, detect: function(v) { return v > 25; } },
  hemoglobin:    { si: "g/L", convert: function(v) { return Math.round(v / 10 * 10) / 10; }, detect: function(v) { return v > 30; } },
  hba1c:         { si: "mmol/mol", convert: function(v) { return Math.round((0.0915 * v + 2.15) * 10) / 10; }, detect: function(v) { return v > 20; } },
  wbc:           { si: "cells/µL", convert: function(v) { return Math.round(v / 1000 * 100) / 100; }, detect: function(v) { return v > 500; } },
  platelets:     { si: "cells/µL", convert: function(v) { return Math.round(v / 1000); }, detect: function(v) { return v > 2000; } }
};

/**
 * Converts a lab value to the unit used by HEALTH_RULES when it is (or looks) SI.
 * @param {string} key HEALTH_RULES key
 * @param {number} value numeric value as read
 * @param {string=} unit unit text printed on the report, if known
 * @return {{value: number, converted: boolean, fromUnit: string}}
 */
function convertLabUnit(key, value, unit) {
  var conv = LAB_UNIT_CONVERSIONS[key];
  var num = parseFloat(value);
  var out = { value: num, converted: false, fromUnit: "" };
  if (!conv || !isFinite(num) || num <= 0) return out;
  var u = String(unit || "").toLowerCase().replace(/s+/g, "").replace("umol", "µmol");
  var conventional = HEALTH_RULES[key] ? HEALTH_RULES[key].unit.toLowerCase().replace(/s+/g, "") : "";
  var isSi = u ? (u === conv.si.toLowerCase() || (conv.si === "mmol/L" && u === "mmol/l") || (u.indexOf("mmol/mol") >= 0 && key === "hba1c")) : conv.detect(num);
  if (u && conventional && u === conventional) isSi = false;
  if (!isSi) return out;
  return { value: conv.convert(num), converted: true, fromUnit: conv.si };
}

/**
 * Normalises a lab report date to YYYY-MM-DD (Thai Buddhist Era years -> CE).
 * Accepts YYYY-MM-DD or DD/MM/YYYY; returns "" when unrecognised.
 */
function normalizeLabDate(value) {
  var s = String(value || "").trim();
  var m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/) || null;
  var y, mo, d;
  if (m) {
    y = +m[1]; mo = +m[2]; d = +m[3];
  } else {
    m = s.match(/^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{4})$/);
    if (!m) return "";
    d = +m[1]; mo = +m[2]; y = +m[3];
  }
  if (y > 2400) y -= 543;
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || y < 1900 || y > 2200) return "";
  return y + "-" + (mo < 10 ? "0" : "") + mo + "-" + (d < 10 ? "0" : "") + d;
}

/**
 * Serialises the rules and classify functions for the LIFF page so the client
 * uses exactly the same logic as the server. Injected via a scriptlet in Dashboard.html.
 */
function getClientHealthRulesScript() {
  return [
    "var HEALTH_RULES = " + JSON.stringify(HEALTH_RULES) + ";",
    "var BP_CATEGORIES = " + JSON.stringify(BP_CATEGORIES) + ";",
    "var HOME_BP_THRESHOLD = " + JSON.stringify(HOME_BP_THRESHOLD) + ";",
    "var HEALTH_LEVEL_RANK = " + JSON.stringify(HEALTH_LEVEL_RANK) + ";",
    classifyValue.toString(),
    classifyBloodPressure.toString(),
    worseHealthLevel.toString(),
    "var LAB_GROUPS = " + JSON.stringify(LAB_GROUPS) + ";",
    "var LAB_DESCRIPTIONS = " + JSON.stringify(LAB_DESCRIPTIONS) + ";",
    getLabNormalRange.toString(),
    // From BloodPressure.js (same global scope in Apps Script)
    summarizeBloodPressure.toString(),
    inferBloodPressurePeriod.toString(),
    bloodPressurePeriodLabel.toString()
  ].join("\n");
}
