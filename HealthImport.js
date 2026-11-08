/**
 * Phone -> sheet import (steps, workouts, blood pressure, weight).
 *
 * Google Fit's web API is being retired and Health Connect only runs on the
 * phone, so Apps Script cannot pull data. Instead an Android app (a
 * "Health Connect -> webhook" app or Tasker) POSTs JSON to the web app URL:
 *
 *   {"action":"health_import","token":"<HEALTH_IMPORT_TOKEN>","user_id":"U...","source":"health_connect",
 *    "items":[{"type":"steps","start":"2026-11-08T00:00:00+07:00","value":8421}, ...]}
 *
 * See docs/health-connect-import.md for the full format and setup.
 * Every item is validated, de-duplicated (ImportLog) and written with the same
 * functions the chat and the Dashboard use.
 */

var HEALTH_IMPORT_MAX_ITEMS = 500;

var HEALTH_TYPE_ALIASES = {
  steps: "steps", step: "steps", stepsrecord: "steps",
  exercise: "exercise", workout: "exercise", exercisesession: "exercise", exercisesessionrecord: "exercise",
  bloodpressure: "blood_pressure", bp: "blood_pressure", bloodpressurerecord: "blood_pressure",
  weight: "weight", weightrecord: "weight"
};

/**
 * Health Connect ExerciseSessionRecord.EXERCISE_TYPE_* integers -> Thai names that
 * Exercise.js recognises. Apps that send a text type (e.g. "RUNNING") need no mapping.
 * Unknown numbers fall back to a generic workout.
 */
var HEALTH_EXERCISE_TYPE_NAMES = {
  0: "ออกกำลังกาย", 2: "แบดมินตัน", 5: "บาสเกตบอล", 8: "ปั่นจักรยาน", 9: "ปั่นจักรยาน", 16: "เต้น",
  25: "เอลลิปติคอล", 36: "HIIT", 37: "เดินป่า", 44: "มวย", 48: "พิลาทิส", 53: "พายเรือ", 54: "พายเรือ",
  56: "วิ่ง", 57: "วิ่ง", 64: "ฟุตบอล", 68: "เดินขึ้นบันได", 70: "เวทเทรนนิ่ง", 71: "ยืดเหยียด",
  73: "ว่ายน้ำ", 74: "ว่ายน้ำ", 75: "ปิงปอง", 76: "เทนนิส", 78: "วอลเลย์บอล", 79: "เดิน", 83: "โยคะ"
};

function healthPick_(raw, names) {
  for (var i = 0; i < names.length; i++) {
    var v = raw[names[i]];
    if (v !== undefined && v !== null && v !== "") return v;
  }
  return undefined;
}

/** Epoch milliseconds from ISO text, a Date, or epoch seconds/milliseconds; NaN when invalid. */
function healthTimeMs_(value) {
  if (value === undefined || value === null || value === "") return NaN;
  if (Object.prototype.toString.call(value) === "[object Date]") return value.getTime();
  if (typeof value === "number") return value < 1e11 ? value * 1000 : value;
  var s = String(value).trim();
  if (/^\d+$/.test(s)) {
    var n = parseInt(s, 10);
    return n < 1e11 ? n * 1000 : n;
  }
  return Date.parse(s);
}

function healthNumber_(value) {
  var n = parseFloat(value);
  return isFinite(n) ? n : NaN;
}

/**
 * Validates one raw item from the phone and converts it to the internal shape.
 * @return {{ok:true, item:Object}|{ok:false, reason:string}}
 */
function normalizeHealthImportItem(raw, defaults, nowMs) {
  defaults = defaults || {};
  var now = nowMs || Date.now();
  if (!raw || typeof raw !== "object") return { ok: false, reason: "รูปแบบรายการไม่ถูกต้อง" };

  var typeKey = String(healthPick_(raw, ["type", "record_type", "recordType"]) || "").toLowerCase().replace(/[^a-z]/g, "");
  var type = HEALTH_TYPE_ALIASES[typeKey];
  if (!type) return { ok: false, reason: "ไม่รู้จักประเภท: " + String(raw.type || "").substring(0, 30) };

  var startMs = healthTimeMs_(healthPick_(raw, ["start", "start_time", "startTime", "time", "timestamp", "date"]));
  if (!isFinite(startMs)) return { ok: false, reason: "ไม่มีเวลาเริ่มต้น (start)" };
  if (startMs > now + 24 * 3600000) return { ok: false, reason: "เวลาอยู่ในอนาคต" };
  var endMs = healthTimeMs_(healthPick_(raw, ["end", "end_time", "endTime"]));
  if (!isFinite(endMs) || endMs < startMs) endMs = startMs;

  var source = String(healthPick_(raw, ["source"]) || defaults.source || "health_connect").replace(/[^A-Za-z0-9_-]/g, "").substring(0, 30) || "health_connect";
  var externalId = healthPick_(raw, ["external_id", "externalId", "id", "uid"]);
  var item = {
    type: type,
    startMs: startMs,
    endMs: endMs,
    source: source,
    externalId: externalId === undefined ? "" : String(externalId).substring(0, 80)
  };

  if (type === "steps") {
    var steps = healthNumber_(healthPick_(raw, ["count", "steps", "value"]));
    if (!(steps >= 0) || steps > 200000) return { ok: false, reason: "จำนวนก้าวไม่ถูกต้อง" };
    item.steps = Math.round(steps);
  } else if (type === "exercise") {
    var typeValue = healthPick_(raw, ["exercise_type", "exerciseType", "activity", "title", "name", "exercise", "exercise_name"]);
    var name = "ออกกำลังกาย";
    if (typeof typeValue === "number" || /^\d+$/.test(String(typeValue))) {
      name = HEALTH_EXERCISE_TYPE_NAMES[parseInt(typeValue, 10)] || name;
    } else if (typeValue) {
      name = String(typeValue).replace(/_/g, " ").trim().substring(0, 60) || name;
    }
    var minutes = healthNumber_(healthPick_(raw, ["duration_minutes", "durationMinutes"]));
    if (!(minutes > 0)) minutes = (endMs - startMs) / 60000;
    if (!(minutes >= 1) || minutes > 24 * 60) return { ok: false, reason: "ระยะเวลาออกกำลังกายไม่ถูกต้อง" };
    var km = healthNumber_(healthPick_(raw, ["distance_km", "distanceKm"]));
    if (!isFinite(km)) {
      var meters = healthNumber_(healthPick_(raw, ["distance_m", "distanceMeters"]));
      km = isFinite(meters) ? meters / 1000 : 0;
    }
    var kcal = healthNumber_(healthPick_(raw, ["calories", "kcal", "energy_kcal", "active_calories"]));
    item.name = name;
    item.minutes = Math.round(minutes);
    item.distanceKm = km > 0 && km <= 500 ? Math.round(km * 100) / 100 : 0;
    item.calories = kcal > 0 && kcal <= 10000 ? Math.round(kcal) : 0;
    var hr = healthNumber_(healthPick_(raw, ["avg_heart_rate", "avgHeartRate", "heart_rate_avg"]));
    item.avgHeartRate = hr >= 30 && hr <= 250 ? Math.round(hr) : 0;
  } else if (type === "blood_pressure") {
    var check = validateBloodPressure(
      healthPick_(raw, ["systolic", "sys", "systolic_mmhg"]),
      healthPick_(raw, ["diastolic", "dia", "diastolic_mmhg"]),
      healthPick_(raw, ["pulse", "heart_rate"])
    );
    if (!check.ok) return { ok: false, reason: check.reason };
    item.systolic = check.reading.systolic;
    item.diastolic = check.reading.diastolic;
    item.pulse = check.reading.pulse;
  } else if (type === "weight") {
    var kg = healthNumber_(healthPick_(raw, ["weight_kg", "weight", "kg"]));
    if (!(kg >= 20 && kg <= 400)) return { ok: false, reason: "น้ำหนักต้องอยู่ระหว่าง 20-400 กก." };
    item.weightKg = Math.round(kg * 10) / 10;
  }
  return { ok: true, item: item };
}

/** De-duplication key (null for steps, which are replaced per day instead). */
function healthImportKey(item) {
  if (item.type === "steps") return null;
  var tail = item.externalId || (item.startMs + (item.type === "exercise" ? "-" + item.endMs : ""));
  return item.source + "|" + item.type + "|" + tail;
}

/** Constant-time string comparison so the token cannot be guessed by timing. */
function healthSafeEqual_(a, b) {
  a = String(a || "");
  b = String(b || "");
  var diff = a.length ^ b.length;
  var len = Math.max(a.length, b.length);
  for (var i = 0; i < len; i++) {
    diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  }
  return diff === 0;
}

/**
 * Imports a batch from the phone. Returns a plain result object (never throws for bad input).
 * payload: {token, user_id?, source?, items:[...]}
 */
function importHealthData(payload, nowMs) {
  var now = nowMs || Date.now();
  var props = PropertiesService.getScriptProperties();
  var expectedToken = props.getProperty("HEALTH_IMPORT_TOKEN");
  if (!expectedToken || !healthSafeEqual_(payload && payload.token, expectedToken)) {
    Logger.log("health_import rejected: missing or wrong token");
    return { ok: false, error: "unauthorized" };
  }

  var userId = sanitizeUserId((payload && payload.user_id) || props.getProperty("HEALTH_IMPORT_USER_ID"));
  if (!userId) return { ok: false, error: "missing_user_id" };
  var user = getUser(userId);
  if (!user) return { ok: false, error: "unknown_user" };

  var items = payload && payload.items;
  if (!Array.isArray(items)) return { ok: false, error: "items_must_be_an_array" };
  if (items.length > HEALTH_IMPORT_MAX_ITEMS) return { ok: false, error: "too_many_items", max: HEALTH_IMPORT_MAX_ITEMS };

  var result = {
    ok: true,
    received: items.length,
    imported: { steps_days: 0, exercise: 0, blood_pressure: 0, weight: 0 },
    duplicates: 0,
    errors: []
  };
  function fail(index, reason) {
    if (result.errors.length < 20) result.errors.push({ index: index, reason: reason });
  }

  var normalized = [];
  items.forEach(function(raw, index) {
    var n = normalizeHealthImportItem(raw, { source: payload.source }, now);
    if (n.ok) normalized.push({ index: index, item: n.item });
    else fail(index, n.reason);
  });

  var knownKeys = getImportedKeySet(userId);
  var newKeys = [];
  var stepsByDay = {};
  var bodyWeight = 0;
  try {
    bodyWeight = parseFloat(getLatestWeight(userId) || user.current_weight) || 0;
  } catch (weightErr) {
    Logger.log("health_import weight lookup: " + weightErr.message);
  }

  normalized.forEach(function(entry) {
    var item = entry.item;
    try {
      if (item.type === "steps") {
        var day = exerciseDayIndex(item.startMs);
        var bucket = stepsByDay[day] || (stepsByDay[day] = { steps: 0, source: item.source });
        bucket.steps += item.steps;
        return;
      }
      var key = healthImportKey(item);
      if (knownKeys[key]) {
        result.duplicates++;
        return;
      }
      if (item.type === "exercise") {
        var est = estimateExerciseCalories({ name: item.name, minutes: item.minutes, distanceKm: item.distanceKm, weightKg: bodyWeight });
        logExercise(userId, item.name, item.calories > 0 ? item.calories : est.kcal, item.minutes, 0, item.source, "", {
          timestamp: new Date(item.startMs),
          activityKey: est.activityKey,
          exercise_type: est.type,
          distance_km: item.distanceKm,
          avg_heart_rate: item.avgHeartRate,
          met: est.met
        });
        result.imported.exercise++;
      } else if (item.type === "blood_pressure") {
        logBloodPressure(userId, {
          systolic: item.systolic, diastolic: item.diastolic, pulse: item.pulse,
          measured_at: new Date(item.startMs), source: item.source
        });
        result.imported.blood_pressure++;
      } else if (item.type === "weight") {
        logWeight(userId, item.weightKg, new Date(item.startMs));
        result.imported.weight++;
      }
      knownKeys[key] = true;
      newKeys.push({ key: key, type: item.type, source: item.source });
    } catch (err) {
      fail(entry.index, String(err.message || err).substring(0, 120));
    }
  });

  Object.keys(stepsByDay).forEach(function(dayKey) {
    try {
      upsertDailySteps(userId, Number(dayKey), stepsByDay[dayKey].steps, stepsByDay[dayKey].source);
      result.imported.steps_days++;
    } catch (err) {
      fail(-1, "steps: " + String(err.message || err).substring(0, 100));
    }
  });

  try {
    recordImportedKeys(userId, newKeys);
  } catch (err) {
    Logger.log("health_import could not record keys: " + err.message);
    result.warning = "duplicate_protection_not_saved";
  }
  return result;
}

/** doPost entry for {"action":"health_import"} requests; always answers with JSON. */
function handleHealthImportRequest(payload) {
  var result;
  try {
    result = importHealthData(payload);
  } catch (err) {
    Logger.log("health_import error: " + err.message);
    logErrorToSheet("health_import", payload && payload.user_id, err, "");
    result = { ok: false, error: "server_error" };
  }
  return ContentService.createTextOutput(JSON.stringify(result)).setMimeType(ContentService.MimeType.JSON);
}

/**
 * Run once from the Apps Script editor. Creates a random secret for the phone app and
 * stores it in Script Properties; read the value from View > Logs, never share it.
 */
function generateHealthImportToken() {
  var token = (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, "");
  PropertiesService.getScriptProperties().setProperty("HEALTH_IMPORT_TOKEN", token);
  Logger.log("HEALTH_IMPORT_TOKEN = " + token);
  Logger.log("Also set HEALTH_IMPORT_USER_ID (your LINE user id) in Script Properties, or send user_id in each request.");
  return "Token saved. See the execution log.";
}
