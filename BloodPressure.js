/**
 * Blood pressure helpers (pure functions: parsing, validation, summaries).
 * Storage lives in Db.js (logBloodPressure / getBloodPressureHistory);
 * thresholds live in HealthRules.js (classifyBloodPressure, HOME_BP_THRESHOLD).
 */

var BP_LIMITS = {
  systolic: { min: 60, max: 260 },
  diastolic: { min: 30, max: 160 },
  pulse: { min: 30, max: 220 }
};

var BP_PERIODS = ["morning", "evening", "other"];

/**
 * Validates and normalises a reading.
 * @return {{ok: boolean, reading?: {systolic:number, diastolic:number, pulse:number}, reason?: string}}
 */
function validateBloodPressure(systolic, diastolic, pulse) {
  var sys = Math.round(parseFloat(systolic));
  var dia = Math.round(parseFloat(diastolic));
  var pul = Math.round(parseFloat(pulse));
  if (!isFinite(sys) || !isFinite(dia)) {
    return { ok: false, reason: "กรุณาระบุค่าความดันตัวบนและตัวล่าง เช่น 135/85" };
  }
  if (sys < BP_LIMITS.systolic.min || sys > BP_LIMITS.systolic.max) {
    return { ok: false, reason: "ค่าความดันตัวบนควรอยู่ระหว่าง " + BP_LIMITS.systolic.min + "-" + BP_LIMITS.systolic.max + " mmHg" };
  }
  if (dia < BP_LIMITS.diastolic.min || dia > BP_LIMITS.diastolic.max) {
    return { ok: false, reason: "ค่าความดันตัวล่างควรอยู่ระหว่าง " + BP_LIMITS.diastolic.min + "-" + BP_LIMITS.diastolic.max + " mmHg" };
  }
  if (sys <= dia) {
    return { ok: false, reason: "ค่าความดันตัวบนต้องมากกว่าตัวล่าง" };
  }
  if (!isFinite(pul) || pul <= 0) {
    pul = 0;
  } else if (pul < BP_LIMITS.pulse.min || pul > BP_LIMITS.pulse.max) {
    return { ok: false, reason: "ค่าชีพจรควรอยู่ระหว่าง " + BP_LIMITS.pulse.min + "-" + BP_LIMITS.pulse.max + " ครั้ง/นาที" };
  }
  return { ok: true, reading: { systolic: sys, diastolic: dia, pulse: pul } };
}

/** Morning 04:00-11:59, evening 17:00-23:59 (Thai time), otherwise "other". */
function inferBloodPressurePeriod(date) {
  var d = date instanceof Date ? date : new Date(date);
  if (isNaN(d.getTime())) return "other";
  var hour = (d.getUTCHours() + 7) % 24;
  if (hour >= 4 && hour < 12) return "morning";
  if (hour >= 17) return "evening";
  return "other";
}

function normalizeBloodPressurePeriod(period, measuredAt) {
  period = String(period || "").toLowerCase();
  return BP_PERIODS.indexOf(period) >= 0 ? period : inferBloodPressurePeriod(measuredAt);
}

/**
 * Recognises chat messages such as "ความดัน 135/85 ชีพจร 72", "BP 135/85 72",
 * "135/85/72" or "เช้านี้ 128/82". Returns null when the text is not a BP log,
 * so the caller can fall back to the AI classifier.
 * @return {{systolic:number, diastolic:number, pulse:number, period:string}|null}
 */
function parseBloodPressureText(text) {
  var s = String(text || "").trim();
  if (!s || s.length > 120) return null;
  var lower = s.toLowerCase();

  var m = lower.match(/(\d{2,3})\s*\/\s*(\d{2,3})(?:\s*\/\s*(\d{2,3}))?/);
  if (!m) return null;

  var hasKeyword = /ความดัน|ความดันโลหิต|\bbp\b|blood\s*pressure|ชีพจร|pulse|\bhr\b|mmhg/.test(lower);
  // Without a keyword, accept only messages that are just the numbers (plus period words),
  // so things like "แบ่ง 2/3 จาน" or dates are left to the AI classifier.
  var rest = lower.replace(m[0], "")
    .replace(/เช้า(นี้)?|เย็น(นี้)?|ค่ำ|ก่อนนอน|ตื่นนอน|morning|evening|night/g, "")
    .replace(/[\s,.:;-]+/g, " ")
    .trim();
  if (!hasKeyword && rest !== "" && !/^\d{2,3}$/.test(rest)) return null;

  var pulse = m[3];
  if (!pulse) {
    var p = lower.match(/(?:ชีพจร|pulse|\bhr\b|\bp\b)\s*[:=]?\s*(\d{2,3})/);
    if (p) {
      pulse = p[1];
    } else if (/^\d{2,3}$/.test(rest)) {
      pulse = rest;
    } else {
      var trailing = lower.slice(lower.indexOf(m[0]) + m[0].length).match(/^\s*[,]?\s*(\d{2,3})\b/);
      if (trailing) pulse = trailing[1];
    }
  }

  var v = validateBloodPressure(m[1], m[2], pulse);
  if (!v.ok) return null;

  var period = "";
  if (/เช้า|ตื่นนอน|morning/.test(lower)) period = "morning";
  else if (/เย็น|ค่ำ|ก่อนนอน|evening|night/.test(lower)) period = "evening";

  return {
    systolic: v.reading.systolic,
    diastolic: v.reading.diastolic,
    pulse: v.reading.pulse,
    period: period
  };
}

/**
 * Summarises readings (already filtered to one user, any order).
 * Each reading: {systolic, diastolic, pulse, period, time (ms)}.
 */
function summarizeBloodPressure(readings, nowMs) {
  var now = nowMs || Date.now();
  var sorted = (readings || []).slice().sort(function(a, b) { return a.time - b.time; });
  var weekAgo = now - 7 * 24 * 60 * 60 * 1000;

  function average(list) {
    if (!list.length) return null;
    var s = 0, d = 0, p = 0, pc = 0;
    list.forEach(function(r) {
      s += r.systolic;
      d += r.diastolic;
      if (r.pulse > 0) { p += r.pulse; pc++; }
    });
    var avg = {
      systolic: Math.round(s / list.length),
      diastolic: Math.round(d / list.length),
      pulse: pc ? Math.round(p / pc) : 0,
      count: list.length
    };
    var cls = classifyBloodPressure(avg.systolic, avg.diastolic);
    avg.level = cls.level;
    avg.label = cls.label;
    avg.aboveHomeThreshold = avg.systolic >= HOME_BP_THRESHOLD.systolic || avg.diastolic >= HOME_BP_THRESHOLD.diastolic;
    return avg;
  }

  var week = sorted.filter(function(r) { return r.time >= weekAgo && r.time <= now + 60000; });
  return {
    latest: sorted.length ? sorted[sorted.length - 1] : null,
    previous: sorted.length > 1 ? sorted[sorted.length - 2] : null,
    avg7: average(week),
    morningAvg7: average(week.filter(function(r) { return r.period === "morning"; })),
    eveningAvg7: average(week.filter(function(r) { return r.period === "evening"; })),
    threshold: HOME_BP_THRESHOLD
  };
}

/** Thai label for a period key. */
function bloodPressurePeriodLabel(period) {
  return period === "morning" ? "ช่วงเช้า" : period === "evening" ? "ช่วงเย็น" : "ช่วงอื่น";
}
