/**
 * Exercise helpers (pure functions): activity detection, MET-based calorie
 * estimates, chat-text parsing and weekly progress statistics.
 *
 * Calories = MET x body weight (kg) x hours, using values from the Compendium of
 * Physical Activities. The same functions are injected into the LIFF page by
 * getClientExerciseScript() so the Dashboard and the server always agree.
 * Storage lives in Db.js (logExercise / getExerciseHistory).
 */

/** WHO adult guidance: 150 min/week moderate (or 75 vigorous) + 2 strength days. */
var EXERCISE_GOALS = { weeklyModerateMinutes: 150, strengthDays: 2 };

var EXERCISE_TYPES = {
  cardio: "คาร์ดิโอ",
  strength: "เวท/แรงต้าน",
  flexibility: "ยืดเหยียด",
  sport: "กีฬา"
};

var EXERCISE_INTENSITIES = ["light", "moderate", "vigorous"];

/**
 * Order matters: specific activities come before general ones.
 * `kw` is a regular expression source matched case-insensitively.
 */
var EXERCISE_ACTIVITIES = [
  { key: "stairs", th: "เดินขึ้นบันได", type: "cardio", met: 8.8, kw: "ขึ้นบันได|stair\\s?climb|\\bstairs\\b" },
  { key: "hiking", th: "เดินป่า/ปีนเขา", type: "cardio", met: 6.0, kw: "เดินป่า|ปีนเขา|\\bhik(e|ing)\\b" },
  { key: "jumprope", th: "กระโดดเชือก", type: "cardio", met: 11.8, kw: "กระโดดเชือก|jump\\s?rope|skipping" },
  { key: "hiit", th: "HIIT", type: "cardio", met: 8.0, kw: "hiit|high\\s?intensity|เซอร์กิต|\\bcircuit\\b" },
  { key: "running", th: "วิ่ง", type: "cardio", met: 8.3, kw: "วิ่ง|\\brun(ning)?\\b|\\bjog(ging)?\\b|จ็อก" },
  { key: "walking", th: "เดิน", type: "cardio", met: 3.8, kw: "เดิน|\\bwalk(ing)?\\b" },
  { key: "cycling", th: "ปั่นจักรยาน", type: "cardio", met: 6.8, kw: "ปั่น|จักรยาน|\\bcycl(e|ing)\\b|\\bbik(e|ing)\\b" },
  { key: "swimming", th: "ว่ายน้ำ", type: "cardio", met: 6.0, kw: "ว่ายน้ำ|\\bswim(ming)?\\b" },
  { key: "rowing", th: "พายเรือ/เครื่องพาย", type: "cardio", met: 7.0, kw: "พายเรือ|เครื่องพาย|\\browing\\b" },
  { key: "elliptical", th: "เอลลิปติคอล", type: "cardio", met: 5.0, kw: "เอลลิปติคอล|เอลิปติคอล|elliptical|cross\\s?trainer" },
  { key: "dance", th: "เต้น/แอโรบิก", type: "cardio", met: 5.5, kw: "เต้น|แอโรบิก|ซุมบ้า|zumba|aerobics?|\\bdanc(e|ing)\\b" },
  { key: "boxing", th: "มวย", type: "sport", met: 7.8, kw: "มวย|boxing|kickbox" },
  { key: "tabletennis", th: "ปิงปอง", type: "sport", met: 4.0, kw: "ปิงปอง|table\\s?tennis" },
  { key: "badminton", th: "แบดมินตัน", type: "sport", met: 5.5, kw: "แบดมินตัน|แบด|badminton" },
  { key: "football", th: "ฟุตบอล", type: "sport", met: 7.0, kw: "ฟุตบอล|เตะบอล|football|soccer" },
  { key: "basketball", th: "บาสเกตบอล", type: "sport", met: 6.5, kw: "บาสเก็ตบอล|บาสเกตบอล|basketball" },
  { key: "tennis", th: "เทนนิส", type: "sport", met: 7.3, kw: "เทนนิส|\\btennis\\b" },
  { key: "pickleball", th: "พิกเคิลบอล", type: "sport", met: 4.5, kw: "พิกเคิลบอล|pickleball" },
  { key: "volleyball", th: "วอลเลย์บอล", type: "sport", met: 3.0, kw: "วอลเลย์บอล|volleyball" },
  { key: "takraw", th: "ตะกร้อ", type: "sport", met: 4.0, kw: "ตะกร้อ|takraw" },
  { key: "yoga", th: "โยคะ", type: "flexibility", met: 2.5, kw: "โยคะ|\\byoga\\b" },
  { key: "pilates", th: "พิลาทิส", type: "flexibility", met: 3.0, kw: "พิลาทีส|พิลาติส|พิลาทิส|pilates" },
  { key: "stretching", th: "ยืดเหยียด", type: "flexibility", met: 2.3, kw: "ยืดเหยียด|สเตรท|\\bstretch(ing)?\\b" },
  { key: "bodyweight", th: "บอดี้เวท", type: "strength", met: 3.8, kw: "บอดี้เวท|bodyweight|วิดพื้น|push[- ]?ups?|ซิทอัพ|sit[- ]?ups?|แพลงก์|แพลงค์|\\bplank\\b|ดึงข้อ|pull[- ]?ups?|คาลิสเธนิก|calisthenic|เบอร์ปี|burpee|\\bcrunch(es)?\\b" },
  { key: "strength", th: "เวทเทรนนิ่ง", type: "strength", met: 3.5, kw: "เวท|ยกน้ำหนัก|\\bweights?\\b|strength\\s?training|weight\\s?lifting|ดัมเบล|dumbbell|บาร์เบล|barbell|สควอท|\\bsquats?\\b|เดดลิฟ|deadlift|เบนช์|\\bbench\\b|ลันจ์|\\blunges?\\b|\\bpress\\b|\\bcurl\\b" },
  { key: "cardio", th: "คาร์ดิโอ", type: "cardio", met: 5.0, kw: "คาร์ดิโอ|\\bcardio\\b" },
  { key: "general", th: "ออกกำลังกาย", type: "cardio", met: 4.5, kw: "ออกกำลังกาย|\\bworkout\\b|\\bexercise\\b" }
];

/** Typical speeds (km/h) used when only a distance is given. */
var EXERCISE_TYPICAL_SPEED = { walking: 5, running: 8, cycling: 15, swimming: 2 };

var EXERCISE_INTENSITY_FACTOR = { light: 0.75, moderate: 1, vigorous: 1.25 };

var EXERCISE_DEFAULT_WEIGHT_KG = 70;

function findExerciseActivity(key) {
  for (var i = 0; i < EXERCISE_ACTIVITIES.length; i++) {
    if (EXERCISE_ACTIVITIES[i].key === key) return EXERCISE_ACTIVITIES[i];
  }
  return null;
}

/** First activity whose keywords appear in the text, or null. */
function detectExerciseActivity(text) {
  var s = String(text || "");
  if (!s) return null;
  for (var i = 0; i < EXERCISE_ACTIVITIES.length; i++) {
    if (new RegExp(EXERCISE_ACTIVITIES[i].kw, "i").test(s)) return EXERCISE_ACTIVITIES[i];
  }
  return null;
}

/** MET refined from average speed for walking, running and cycling; null if not applicable. */
function exerciseSpeedMet(key, kmh) {
  var v = parseFloat(kmh);
  if (!isFinite(v) || v <= 0) return null;
  var tables = {
    walking: { range: [1.5, 9], steps: [[3.6, 2.8], [4.4, 3.0], [5.2, 3.5], [6.0, 4.3], [6.8, 5.0], [Infinity, 7.0]] },
    running: { range: [4, 25], steps: [[8.0, 7.0], [9.0, 8.3], [10.5, 9.8], [12.1, 11.0], [13.7, 11.8], [15.3, 12.8], [Infinity, 14.5]] },
    cycling: { range: [5, 45], steps: [[16, 4.0], [19, 6.8], [22.4, 8.0], [25.7, 10.0], [30.6, 12.0], [Infinity, 15.8]] }
  };
  var t = tables[key];
  if (!t || v < t.range[0] || v > t.range[1]) return null;
  for (var i = 0; i < t.steps.length; i++) {
    if (v < t.steps[i][0]) return t.steps[i][1];
  }
  return null;
}

/**
 * Estimates calories burned.
 * @param {{name?:string, activityKey?:string, minutes?:number, reps?:number, sets?:number,
 *          distanceKm?:number, weightKg?:number, intensity?:string}} opts
 * @return {{kcal:number, met:number, minutes:number, minutesEstimated:boolean,
 *           activityKey:string, type:string, defaultWeightUsed:boolean}}
 */
function estimateExerciseCalories(opts) {
  opts = opts || {};
  var act = opts.activityKey ? findExerciseActivity(opts.activityKey) : detectExerciseActivity(opts.name);
  var minutes = parseFloat(opts.minutes) || 0;
  var reps = parseFloat(opts.reps) || 0;
  var sets = parseFloat(opts.sets) || 0;
  var dist = parseFloat(opts.distanceKm) || 0;
  var estimated = false;

  if (minutes <= 0 && dist > 0 && act && EXERCISE_TYPICAL_SPEED[act.key]) {
    minutes = (dist / EXERCISE_TYPICAL_SPEED[act.key]) * 60;
    estimated = true;
  }
  if (minutes <= 0 && sets > 0) {
    minutes = sets * 2; // about 2 minutes per set including rest
    estimated = true;
  }
  if (minutes <= 0 && reps > 0) {
    minutes = reps * 0.1; // about 6 seconds per rep
    estimated = true;
  }

  var met = act ? act.met : 4.3;
  var speedMet = null;
  if (act && dist > 0 && minutes > 0 && !estimated) speedMet = exerciseSpeedMet(act.key, dist / (minutes / 60));
  if (speedMet !== null) {
    met = speedMet;
  } else {
    var factor = EXERCISE_INTENSITY_FACTOR[opts.intensity];
    if (factor) met = met * factor;
  }

  var weight = parseFloat(opts.weightKg);
  var defaultWeightUsed = !(weight > 0);
  if (defaultWeightUsed) weight = EXERCISE_DEFAULT_WEIGHT_KG;

  return {
    kcal: Math.max(0, Math.round((met * weight * minutes) / 60)),
    met: Math.round(met * 10) / 10,
    minutes: Math.round(minutes),
    minutesEstimated: estimated,
    activityKey: act ? act.key : "",
    type: act ? act.type : "cardio",
    defaultWeightUsed: defaultWeightUsed
  };
}

/** Light < 3 MET, moderate 3-5.9, vigorous >= 6 (Compendium / WHO bands). */
function exerciseIntensityOfMet(met) {
  var m = parseFloat(met) || 0;
  return m >= 6 ? "vigorous" : m >= 3 ? "moderate" : "light";
}

/**
 * Recognises chat messages such as "วิ่ง 5 กม. 30 นาที", "เดิน 40 นาที",
 * "สควอท 3x12 40kg", "ปั่นจักรยาน 20 กม. 1 ชม. 15 นาที". Returns null when the
 * text is not clearly an exercise log so the caller can fall back to the AI.
 * @return {{name:string, activityKey:string, type:string, minutes:number, distanceKm:number,
 *           sets:number, reps:number, weightKg:number, intensity:string}|null}
 */
function parseExerciseText(text) {
  var s = String(text || "").trim();
  if (!s || s.length > 100) return null;
  var lower = s.toLowerCase();
  var act = detectExerciseActivity(lower);
  if (!act) return null;
  // "กินข้าวหลังเดิน 30 นาที" is a meal: leave anything about eating/drinking to the AI classifier
  if (/กิน|ทาน|ดื่ม|มื้อ|อาหาร|\beat\b|\bate\b|\bdrink/.test(lower)) return null;

  var work = lower;
  function take(re) {
    var m = work.match(re);
    if (m) work = work.replace(m[0], " ");
    return m;
  }

  // Calories the user typed ("350 แคล", "300 kcal") win over the MET estimate
  var calories = 0;
  var kcal = take(/(\d+(?:\.\d+)?)\s*(?:kcal|แคลอรี่|แคลอรี|แคล|cal)(?![a-z])/);
  if (kcal) calories = Math.round(parseFloat(kcal[1]));

  var minutes = 0, matched = false;
  var hr = take(/(\d+(?:\.\d+)?)\s*(?:ชั่วโมง|ชม\.?|hours?|hrs?|h)(?![a-z])/);
  if (hr) { minutes += parseFloat(hr[1]) * 60; matched = true; }
  var mn = take(/(\d+(?:\.\d+)?)\s*(?:นาที|minutes?|mins?|m)(?![a-z])/);
  if (mn) { minutes += parseFloat(mn[1]); matched = true; }

  var dist = 0;
  var km = take(/(\d+(?:\.\d+)?)\s*(?:กม\.?|km|กิโลเมตร|กิโล(?!กรัม))/);
  if (km) { dist = parseFloat(km[1]); matched = true; }

  var sets = 0, reps = 0;
  var sr = take(/(\d+)\s*[x×*]\s*(\d+)/);
  if (sr) { sets = parseInt(sr[1], 10); reps = sets * parseInt(sr[2], 10); matched = true; }
  var weight = 0;
  var kg = take(/(\d+(?:\.\d+)?)\s*(?:kg|กก\.?|กิโลกรัม)/);
  if (kg) weight = parseFloat(kg[1]);
  if (!sr) {
    var rp = take(/(\d+)\s*(?:ครั้ง|reps?)/);
    if (rp) { reps = parseInt(rp[1], 10); matched = true; }
  }
  if (!matched) return null;

  var intensity = "";
  if (/เบา|light/.test(lower)) intensity = "light";
  else if (/หนัก|เร็ว|vigorous|hard/.test(lower)) intensity = "vigorous";
  else if (/ปานกลาง|moderate/.test(lower)) intensity = "moderate";

  if (minutes > 24 * 60 || dist > 500 || reps > 5000 || sets > 100 || weight > 500 || calories > 5000) return null;

  var name = work
    .replace(/วันนี้|เมื่อเช้า|เมื่อวาน|เช้านี้|เย็นนี้|เมื่อกี้|เพิ่ง|ไป|เบา|หนัก|ปานกลาง|\blight\b|\bmoderate\b|\bvigorous\b/g, " ")
    .replace(/[\s,.:;()\-/]+/g, " ")
    .trim();
  if (!name || name.length > 30 || !detectExerciseActivity(name)) name = act.th;

  return {
    name: name,
    activityKey: act.key,
    type: act.type,
    minutes: Math.round(minutes),
    distanceKm: dist,
    sets: sets,
    reps: reps,
    weightKg: weight,
    intensity: intensity,
    calories: calories
  };
}

/* ---------- Weekly statistics ---------- */

var EXERCISE_WEEKDAYS_TH = ["อา", "จ", "อ", "พ", "พฤ", "ศ", "ส"];
var EXERCISE_MONTHS_TH = ["ม.ค.", "ก.พ.", "มี.ค.", "เม.ย.", "พ.ค.", "มิ.ย.", "ก.ค.", "ส.ค.", "ก.ย.", "ต.ค.", "พ.ย.", "ธ.ค."];

/** Day number in Thai time (UTC+7). */
function exerciseDayIndex(ms) {
  return Math.floor((ms + 7 * 3600000) / 86400000);
}

function exerciseDayLabel(dayIndex) {
  var d = new Date(dayIndex * 86400000);
  return d.getUTCDate() + " " + EXERCISE_MONTHS_TH[d.getUTCMonth()];
}

function exerciseLogMinutes(log) {
  var minutes = parseFloat(log.duration) || 0;
  if (minutes <= 0) minutes = (parseFloat(log.reps) || 0) * 0.1;
  return minutes;
}

function exerciseLogMet(log) {
  var met = parseFloat(log.met);
  if (met > 0) return met;
  var act = detectExerciseActivity(log.name);
  return act ? act.met : 4.3;
}

/**
 * Progress summary for the week (Mon-Sun, Thai time), streak and personal bests.
 * Each log: {name, time (ms), calories, duration, reps, type, met, distance, weight}.
 */
function summarizeExercise(logs, nowMs, goals) {
  var now = nowMs || Date.now();
  var g = goals || EXERCISE_GOALS;
  var today = exerciseDayIndex(now);
  var weekStart = today - ((new Date(today * 86400000).getUTCDay() + 6) % 7);

  var weekRaw = 0, weekEquiv = 0, weekCalories = 0;
  var activeDays = {}, strengthDays = {}, allDays = {};
  var perDay = {};
  var longestDistance = null, longestSession = null;
  var lifts = {};

  (logs || []).forEach(function(log) {
    var t = parseFloat(log.time);
    if (!isFinite(t) || t > now + 60000) return;
    var day = exerciseDayIndex(t);
    var minutes = exerciseLogMinutes(log);
    var calories = parseFloat(log.calories) || 0;
    if (minutes <= 0 && calories <= 0) return;
    var type = log.type || (detectExerciseActivity(log.name) || { type: "cardio" }).type;
    allDays[day] = true;

    if (day >= weekStart && day <= today) {
      weekRaw += minutes;
      weekCalories += calories;
      var intensity = exerciseIntensityOfMet(exerciseLogMet(log));
      weekEquiv += intensity === "vigorous" ? minutes * 2 : intensity === "moderate" ? minutes : 0;
      activeDays[day] = true;
      if (type === "strength") strengthDays[day] = true;
    }
    if (day > today - 7 && day <= today) {
      var bucket = perDay[day] || (perDay[day] = { cardio: 0, strength: 0, flexibility: 0, sport: 0 });
      bucket[bucket.hasOwnProperty(type) ? type : "cardio"] += minutes;
    }

    var dist = parseFloat(log.distance) || 0;
    if (dist > 0 && (!longestDistance || dist > longestDistance.km)) {
      longestDistance = { km: dist, name: log.name, date: exerciseDayLabel(day) };
    }
    if (minutes > 0 && (!longestSession || minutes > longestSession.minutes)) {
      longestSession = { minutes: Math.round(minutes), name: log.name, date: exerciseDayLabel(day) };
    }
    var kg = parseFloat(log.weight) || 0;
    if (kg > 0) {
      var key = String(log.name || "").toLowerCase().trim();
      if (!lifts[key] || kg > lifts[key].kg) lifts[key] = { name: log.name, kg: kg, date: exerciseDayLabel(day) };
    }
  });

  // Streak: consecutive active days ending today (or yesterday if nothing logged yet today)
  var cursor = allDays[today] ? today : today - 1;
  var streak = 0;
  while (allDays[cursor]) {
    streak++;
    cursor--;
  }

  var last7 = [];
  for (var i = 6; i >= 0; i--) {
    var idx = today - i;
    var b = perDay[idx] || { cardio: 0, strength: 0, flexibility: 0, sport: 0 };
    last7.push({
      label: EXERCISE_WEEKDAYS_TH[new Date(idx * 86400000).getUTCDay()],
      dateLabel: exerciseDayLabel(idx),
      isToday: idx === today,
      cardio: Math.round(b.cardio),
      strength: Math.round(b.strength),
      flexibility: Math.round(b.flexibility),
      sport: Math.round(b.sport)
    });
  }

  var goalMinutes = g.weeklyModerateMinutes || 150;
  var topLifts = Object.keys(lifts).map(function(k) { return lifts[k]; })
    .sort(function(a, b) { return b.kg - a.kg; }).slice(0, 3);

  return {
    goalMinutes: goalMinutes,
    weekMinutes: Math.round(weekRaw),
    weekEquivMinutes: Math.round(weekEquiv),
    goalPercent: Math.min(100, Math.round((weekEquiv / goalMinutes) * 100)),
    goalReached: weekEquiv >= goalMinutes,
    weekCalories: Math.round(weekCalories),
    activeDays: Object.keys(activeDays).length,
    strengthDays: Object.keys(strengthDays).length,
    strengthGoal: g.strengthDays || 2,
    streak: streak,
    last7: last7,
    records: { longestDistance: longestDistance, longestSession: longestSession, topLifts: topLifts }
  };
}

/** Thai label for an intensity key. */
function exerciseIntensityLabel(intensity) {
  return intensity === "light" ? "เบา" : intensity === "vigorous" ? "หนัก" : intensity === "moderate" ? "ปานกลาง" : "";
}

/** JavaScript injected into Dashboard.html so the client reuses these exact functions. */
function getClientExerciseScript() {
  return [
    "var EXERCISE_GOALS = " + JSON.stringify(EXERCISE_GOALS) + ";",
    "var EXERCISE_TYPES = " + JSON.stringify(EXERCISE_TYPES) + ";",
    "var EXERCISE_ACTIVITIES = " + JSON.stringify(EXERCISE_ACTIVITIES) + ";",
    "var EXERCISE_TYPICAL_SPEED = " + JSON.stringify(EXERCISE_TYPICAL_SPEED) + ";",
    "var EXERCISE_INTENSITY_FACTOR = " + JSON.stringify(EXERCISE_INTENSITY_FACTOR) + ";",
    "var EXERCISE_DEFAULT_WEIGHT_KG = " + EXERCISE_DEFAULT_WEIGHT_KG + ";",
    "var EXERCISE_WEEKDAYS_TH = " + JSON.stringify(EXERCISE_WEEKDAYS_TH) + ";",
    "var EXERCISE_MONTHS_TH = " + JSON.stringify(EXERCISE_MONTHS_TH) + ";",
    findExerciseActivity.toString(),
    detectExerciseActivity.toString(),
    exerciseSpeedMet.toString(),
    estimateExerciseCalories.toString(),
    exerciseIntensityOfMet.toString(),
    exerciseDayIndex.toString(),
    exerciseDayLabel.toString(),
    exerciseLogMinutes.toString(),
    exerciseLogMet.toString(),
    summarizeExercise.toString(),
    exerciseIntensityLabel.toString()
  ].join("\n");
}
