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
    // From BloodPressure.js (same global scope in Apps Script)
    summarizeBloodPressure.toString(),
    inferBloodPressurePeriod.toString(),
    bloodPressurePeriodLabel.toString()
  ].join("\n");
}
