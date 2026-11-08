/**
 * Weekly summary sent to LINE every Sunday evening (Mon-Sun week, Thai time).
 *
 * computeWeeklySummary / buildWeeklyAdvice / buildWeeklySummaryFlex are pure
 * functions; buildWeeklySummary and sendWeeklySummaries talk to the sheets and
 * LINE. Each summary is one push message, so it uses about 4-5 messages per
 * user per month of the free push quota. Weeks without any data are skipped.
 */

var WEEKLY_COLORS = { weight: "#0F766E", bp: "#B91C1C", exercise: "#C2410C", food: "#047857", advice: "#6366F1", muted: "#64748B", text: "#1E293B" };

function weeklyRound1_(n) {
  return Math.round(n * 10) / 10;
}

function weeklyAverage_(list, key) {
  if (!list.length) return 0;
  var sum = 0;
  list.forEach(function(item) { sum += item[key]; });
  return sum / list.length;
}

/**
 * input: {nowMs, weights:[{time, weight}], targetWeight, bloodPressure:[{systolic, diastolic, pulse, period, time}],
 *         exerciseStats (from summarizeExercise), steps:[{dayIndex, steps}],
 *         foods:[{time, calories, sodium}], targets:{calories, sodium}}
 * Returns {hasData, weight, bp, exercise, food, weekLabel}.
 */
function computeWeeklySummary(input) {
  var now = input.nowMs || Date.now();
  var today = exerciseDayIndex(now);
  var weekStart = today - ((new Date(today * 86400000).getUTCDay() + 6) % 7);
  var prevWeekStart = weekStart - 7;

  function dayOf(item) { return exerciseDayIndex(item.time); }
  function inRange(item, from, to) {
    var d = dayOf(item);
    return d >= from && d <= to;
  }

  // ---- weight: latest this week vs the last reading before the week
  var weights = (input.weights || []).filter(function(w) { return isFinite(w.time) && w.weight > 0; })
    .sort(function(a, b) { return a.time - b.time; });
  var weekWeights = weights.filter(function(w) { return inRange(w, weekStart, today); });
  var weight = null;
  if (weekWeights.length) {
    var before = weights.filter(function(w) { return dayOf(w) < weekStart; });
    var base = before.length ? before[before.length - 1].weight : weekWeights[0].weight;
    var latest = weekWeights[weekWeights.length - 1].weight;
    var target = input.targetWeight > 0 ? input.targetWeight : 0;
    weight = {
      latest: weeklyRound1_(latest),
      change: weeklyRound1_(latest - base),
      comparedToPreviousWeek: before.length > 0,
      count: weekWeights.length,
      target: target,
      remaining: target > 0 ? weeklyRound1_(latest - target) : null
    };
  }

  // ---- blood pressure
  var bpAll = (input.bloodPressure || []).filter(function(r) { return r.systolic > 0 && r.diastolic > 0 && isFinite(r.time); });
  var bpWeek = bpAll.filter(function(r) { return inRange(r, weekStart, today); });
  var bp = null;
  if (bpWeek.length) {
    var avgSys = Math.round(weeklyAverage_(bpWeek, "systolic"));
    var avgDia = Math.round(weeklyAverage_(bpWeek, "diastolic"));
    var cls = classifyBloodPressure(avgSys, avgDia);
    var pulses = bpWeek.filter(function(r) { return r.pulse > 0; });
    var morning = bpWeek.filter(function(r) { return r.period === "morning"; });
    var evening = bpWeek.filter(function(r) { return r.period === "evening"; });
    var prev = bpAll.filter(function(r) { return inRange(r, prevWeekStart, weekStart - 1); });
    bp = {
      count: bpWeek.length,
      avgSystolic: avgSys,
      avgDiastolic: avgDia,
      avgPulse: pulses.length ? Math.round(weeklyAverage_(pulses, "pulse")) : 0,
      level: cls.level,
      label: cls.label,
      aboveThreshold: avgSys >= HOME_BP_THRESHOLD.systolic || avgDia >= HOME_BP_THRESHOLD.diastolic,
      overCount: bpWeek.filter(function(r) { return r.systolic >= HOME_BP_THRESHOLD.systolic || r.diastolic >= HOME_BP_THRESHOLD.diastolic; }).length,
      morning: morning.length ? { systolic: Math.round(weeklyAverage_(morning, "systolic")), diastolic: Math.round(weeklyAverage_(morning, "diastolic")), count: morning.length } : null,
      evening: evening.length ? { systolic: Math.round(weeklyAverage_(evening, "systolic")), diastolic: Math.round(weeklyAverage_(evening, "diastolic")), count: evening.length } : null,
      previous: prev.length ? { systolic: Math.round(weeklyAverage_(prev, "systolic")), diastolic: Math.round(weeklyAverage_(prev, "diastolic")), count: prev.length } : null
    };
  }

  // ---- exercise (already summarised for this week) and steps
  var ex = input.exerciseStats || null;
  var stepDays = (input.steps || []).filter(function(d) { return d.dayIndex >= weekStart && d.dayIndex <= today && d.steps > 0; });
  var exercise = null;
  if ((ex && ex.activeDays > 0) || stepDays.length) {
    exercise = {
      activeDays: ex ? ex.activeDays : 0,
      equivMinutes: ex ? ex.weekEquivMinutes : 0,
      goalMinutes: ex ? ex.goalMinutes : EXERCISE_GOALS.weeklyModerateMinutes,
      percent: ex ? ex.goalPercent : 0,
      goalReached: ex ? ex.goalReached : false,
      strengthDays: ex ? ex.strengthDays : 0,
      strengthGoal: ex ? ex.strengthGoal : EXERCISE_GOALS.strengthDays,
      streak: ex ? ex.streak : 0,
      calories: ex ? ex.weekCalories : 0,
      stepsAvg: stepDays.length ? Math.round(weeklyAverage_(stepDays, "steps")) : 0,
      stepsDays: stepDays.length
    };
  }

  // ---- food: per logged day
  var calorieTarget = input.targets && input.targets.calories > 0 ? input.targets.calories : 0;
  var sodiumTarget = input.targets && input.targets.sodium > 0 ? input.targets.sodium : 0;
  var perDay = {};
  (input.foods || []).forEach(function(f) {
    if (!isFinite(f.time) || !inRange(f, weekStart, today)) return;
    var d = dayOf(f);
    var bucket = perDay[d] || (perDay[d] = { calories: 0, sodium: 0 });
    bucket.calories += parseFloat(f.calories) || 0;
    bucket.sodium += parseFloat(f.sodium) || 0;
  });
  var dayKeys = Object.keys(perDay);
  var food = null;
  if (dayKeys.length) {
    var totalCal = 0;
    var overSodium = 0;
    var overCalories = 0;
    dayKeys.forEach(function(k) {
      totalCal += perDay[k].calories;
      if (sodiumTarget && perDay[k].sodium > sodiumTarget) overSodium++;
      if (calorieTarget && perDay[k].calories > calorieTarget * 1.1) overCalories++;
    });
    food = {
      daysLogged: dayKeys.length,
      avgCalories: Math.round(totalCal / dayKeys.length),
      calorieTarget: calorieTarget,
      daysOverCalories: overCalories,
      sodiumTarget: sodiumTarget,
      daysOverSodium: overSodium
    };
  }

  var appointments = (input.appointments || []).slice(0, 3);

  return {
    hasData: !!(weight || bp || exercise || food),
    weekLabel: exerciseDayLabel(weekStart) + " - " + exerciseDayLabel(today),
    weight: weight,
    bp: bp,
    exercise: exercise,
    food: food,
    appointments: appointments
  };
}

/**
 * Up to two short, rule-based tips (also the fallback when the AI is unavailable).
 * Not medical advice: high blood pressure always points to a doctor.
 */
function buildWeeklyAdvice(summary) {
  var tips = [];
  var soon = (summary.appointments || []).filter(function(a) { return a.daysUntil !== null && a.daysUntil >= 0 && a.daysUntil <= 3; })[0];
  if (soon) {
    tips.push("มีนัดหมอ" + (soon.hospital ? " " + soon.hospital : "") + " " + appointmentCountdownLabel(soon.daysUntil) +
      (soon.timeLabel ? " เวลา " + soon.timeLabel : "") + (soon.note ? " (" + soon.note + ")" : "") + " อย่าลืมเตรียมตัวและนำผลเลือด/บันทึกความดันไปด้วย");
  }
  if (summary.bp && summary.bp.aboveThreshold) {
    tips.push("ความดันเฉลี่ยที่วัดเองสูงกว่าเกณฑ์ 135/85 ลองลดอาหารเค็มและวัดเช้า-เย็นต่อเนื่อง หากยังสูงควรปรึกษาแพทย์");
  }
  if (summary.food && summary.food.daysOverSodium >= 3) {
    tips.push("โซเดียมเกินเป้า " + summary.food.daysOverSodium + " วัน ลองลดน้ำซุป น้ำจิ้ม และอาหารแปรรูป");
  }
  if (summary.exercise && !summary.exercise.goalReached) {
    var left = Math.max(0, summary.exercise.goalMinutes - summary.exercise.equivMinutes);
    tips.push("อีก " + left + " นาทีจะถึงเป้าออกกำลังกาย 150 นาที ลองเดินเร็วหลังมื้ออาหารวันละ 15-20 นาที");
  } else if (!summary.exercise) {
    tips.push("สัปดาห์นี้ยังไม่ได้บันทึกการออกกำลังกาย ลองเริ่มจากเดินเร็ว 20 นาที");
  }
  if (summary.exercise && summary.exercise.strengthDays < summary.exercise.strengthGoal && summary.exercise.goalReached) {
    tips.push("เพิ่มการออกกำลังกายแบบแรงต้านอีก " + (summary.exercise.strengthGoal - summary.exercise.strengthDays) + " วัน เพื่อรักษามวลกล้ามเนื้อ");
  }
  if (summary.weight && summary.weight.comparedToPreviousWeek && summary.weight.change > 0.5 && summary.weight.target > 0 && summary.weight.latest > summary.weight.target) {
    tips.push("น้ำหนักเพิ่มขึ้น " + summary.weight.change + " กก. ลองดูแคลอรีของมื้อเย็นและของว่างระหว่างวัน");
  }
  if (summary.food && summary.food.daysOverCalories >= 3 && tips.length < 2) {
    tips.push("แคลอรีเกินเป้า " + summary.food.daysOverCalories + " วัน ลองลดข้าว/ของหวานลงเล็กน้อยในมื้อที่เกิน");
  }
  if (!tips.length) tips.push("สัปดาห์นี้ทำได้ดีมาก รักษาจังหวะนี้ต่อไปนะ");
  return tips.slice(0, 2);
}

function weeklyRow_(label, value, color) {
  return {
    type: "box",
    layout: "horizontal",
    contents: [
      { type: "text", text: label, size: "xs", color: WEEKLY_COLORS.muted, flex: 5, wrap: true },
      { type: "text", text: value, size: "xs", weight: "bold", color: color || WEEKLY_COLORS.text, align: "end", flex: 4, wrap: true }
    ]
  };
}

function weeklyBar_(percent, color) {
  var pct = Math.max(0, Math.min(100, Math.round(percent)));
  var bar = {
    type: "box",
    layout: "horizontal",
    height: "8px",
    cornerRadius: "4px",
    backgroundColor: "#E2E8F0",
    margin: "md",
    contents: [{ type: "filler" }]
  };
  if (pct > 0) {
    bar.contents = [{
      type: "box",
      layout: "vertical",
      width: pct + "%",
      height: "8px",
      cornerRadius: "4px",
      backgroundColor: color,
      contents: [{ type: "filler" }]
    }];
  }
  return bar;
}

function weeklyBubble_(title, color, bodyContents, footerContents) {
  var bubble = {
    type: "bubble",
    size: "kilo",
    header: {
      type: "box",
      layout: "vertical",
      contents: [{ type: "text", text: title, weight: "bold", size: "sm", color: color }]
    },
    body: { type: "box", layout: "vertical", spacing: "sm", contents: bodyContents }
  };
  if (footerContents && footerContents.length) {
    bubble.footer = { type: "box", layout: "vertical", contents: footerContents };
  }
  return bubble;
}

function weeklyBigNumber_(text, unit) {
  return {
    type: "box",
    layout: "baseline",
    spacing: "sm",
    contents: [
      { type: "text", text: text, size: "xxl", weight: "bold", color: WEEKLY_COLORS.text, flex: 0 },
      { type: "text", text: unit, size: "xs", color: WEEKLY_COLORS.muted, flex: 0 }
    ]
  };
}

function weeklySigned_(n, unit) {
  return (n > 0 ? "+" : n < 0 ? "−" : "") + Math.abs(n) + " " + unit;
}

/**
 * Flex carousel for the summary. links: {home, health, exercise}; adviceLines: string[].
 * Only sections that have data get a bubble.
 */
function buildWeeklySummaryFlex(summary, links, adviceLines) {
  links = links || {};
  var bubbles = [];

  if (summary.weight) {
    var w = summary.weight;
    var rows = [weeklyBigNumber_(String(w.latest), "กก.")];
    rows.push(weeklyRow_(
      w.comparedToPreviousWeek ? "เทียบสัปดาห์ก่อน" : "เทียบครั้งแรกของสัปดาห์",
      weeklySigned_(w.change, "กก."),
      w.change < 0 ? "#047857" : w.change > 0 ? "#C2410C" : WEEKLY_COLORS.text
    ));
    if (w.remaining !== null) {
      rows.push(weeklyRow_("เป้าหมาย " + w.target + " กก.", w.remaining > 0 ? "อีก " + w.remaining + " กก." : "ถึงเป้าแล้ว 🎉"));
    }
    rows.push(weeklyRow_("ชั่งน้ำหนักสัปดาห์นี้", w.count + " ครั้ง"));
    bubbles.push(weeklyBubble_("⚖️ น้ำหนัก", WEEKLY_COLORS.weight, rows));
  }

  if (summary.bp) {
    var b = summary.bp;
    var levelColor = { ok: "#047857", warn: "#92400E", high: "#C2410C", danger: "#B91C1C" }[b.level] || WEEKLY_COLORS.muted;
    var bpRows = [
      weeklyBigNumber_(b.avgSystolic + "/" + b.avgDiastolic, "mmHg เฉลี่ย"),
      weeklyRow_("ระดับ", b.label, levelColor),
      weeklyRow_("วัดทั้งหมด", b.count + " ครั้ง" + (b.avgPulse ? " · ชีพจร " + b.avgPulse : ""))
    ];
    if (b.morning) bpRows.push(weeklyRow_("ช่วงเช้า (" + b.morning.count + ")", b.morning.systolic + "/" + b.morning.diastolic));
    if (b.evening) bpRows.push(weeklyRow_("ช่วงเย็น (" + b.evening.count + ")", b.evening.systolic + "/" + b.evening.diastolic));
    bpRows.push(weeklyRow_("ครั้งที่เกิน 135/85", b.overCount + " จาก " + b.count, b.overCount ? "#C2410C" : "#047857"));
    if (b.previous) {
      bpRows.push(weeklyRow_("สัปดาห์ก่อนเฉลี่ย", b.previous.systolic + "/" + b.previous.diastolic));
    }
    bubbles.push(weeklyBubble_("❤️ ความดันโลหิต", WEEKLY_COLORS.bp, bpRows, links.health ? [{
      type: "button", style: "link", height: "sm",
      action: { type: "uri", label: "📈 ดูกราฟ", uri: links.health }
    }] : null));
  }

  if (summary.exercise) {
    var e = summary.exercise;
    var exRows = [
      weeklyBigNumber_(e.equivMinutes + "/" + e.goalMinutes, "นาที"),
      weeklyBar_(e.percent, e.goalReached ? "#047857" : WEEKLY_COLORS.exercise),
      weeklyRow_("ออกกำลังกาย", e.activeDays + " วัน" + (e.goalReached ? " · ถึงเป้า ✅" : ""))
    ];
    exRows.push(weeklyRow_("เวท/แรงต้าน", e.strengthDays + "/" + e.strengthGoal + " วัน"));
    if (e.calories) exRows.push(weeklyRow_("เผาผลาญ", e.calories + " kcal"));
    if (e.stepsAvg) exRows.push(weeklyRow_("ก้าวเดินเฉลี่ย", e.stepsAvg.toLocaleString("en-US") + " ก้าว/วัน"));
    if (e.streak >= 2) exRows.push(weeklyRow_("ต่อเนื่อง", e.streak + " วัน 🔥"));
    bubbles.push(weeklyBubble_("🏃 ออกกำลังกาย", WEEKLY_COLORS.exercise, exRows, links.exercise ? [{
      type: "button", style: "link", height: "sm",
      action: { type: "uri", label: "📊 ดูรายละเอียด", uri: links.exercise }
    }] : null));
  }

  if (summary.food) {
    var f = summary.food;
    var foodRows = [weeklyBigNumber_(f.avgCalories.toLocaleString("en-US"), "kcal/วัน")];
    if (f.calorieTarget) foodRows.push(weeklyRow_("เป้าหมาย", f.calorieTarget.toLocaleString("en-US") + " kcal"));
    foodRows.push(weeklyRow_("วันที่บันทึกอาหาร", f.daysLogged + " วัน"));
    if (f.calorieTarget) foodRows.push(weeklyRow_("วันที่แคลอรีเกินเป้า", f.daysOverCalories + " วัน", f.daysOverCalories ? "#C2410C" : "#047857"));
    if (f.sodiumTarget) foodRows.push(weeklyRow_("วันที่โซเดียมเกิน " + f.sodiumTarget.toLocaleString("en-US") + " mg", f.daysOverSodium + " วัน", f.daysOverSodium ? "#C2410C" : "#047857"));
    foodRows.push({ type: "text", text: "คิดเฉพาะวันที่มีบันทึกอาหาร", size: "xxs", color: WEEKLY_COLORS.muted, wrap: true });
    bubbles.push(weeklyBubble_("🍽️ อาหาร", WEEKLY_COLORS.food, foodRows));
  }

  if (summary.appointments && summary.appointments.length) {
    var apptRows = [];
    summary.appointments.forEach(function(a, i) {
      if (i > 0) apptRows.push({ type: "separator", color: "#F1F5F9", margin: "md" });
      apptRows.push({ type: "text", text: (a.hospital || a.department || "นัดหมาย"), weight: "bold", size: "sm", color: WEEKLY_COLORS.text, wrap: true });
      apptRows.push(weeklyRow_(a.dateLabel + (a.timeLabel ? " · " + a.timeLabel : ""), appointmentCountdownLabel(a.daysUntil), a.daysUntil <= 1 ? "#C2410C" : WEEKLY_COLORS.text));
      if (a.department && a.hospital) apptRows.push(weeklyRow_("แผนก", a.department));
      if (a.note) apptRows.push({ type: "text", text: "📝 " + a.note, size: "xs", color: "#92400E", wrap: true });
    });
    bubbles.push(weeklyBubble_("📅 นัดหมอที่กำลังมา", "#6D28D9", apptRows, links.health ? [{
      type: "button", style: "link", height: "sm",
      action: { type: "uri", label: "ดูตารางนัด", uri: links.health }
    }] : null));
  }

  var advice = (adviceLines || []).filter(function(l) { return String(l || "").trim() !== ""; });
  var adviceBody = advice.map(function(line) {
    return { type: "text", text: "• " + line, size: "sm", color: WEEKLY_COLORS.text, wrap: true };
  });
  adviceBody.push({ type: "text", text: "สรุปจากข้อมูลที่คุณบันทึกเอง ไม่ใช่การวินิจฉัยทางการแพทย์", size: "xxs", color: WEEKLY_COLORS.muted, wrap: true, margin: "md" });
  bubbles.push(weeklyBubble_("💡 สัปดาห์หน้า", WEEKLY_COLORS.advice, adviceBody, links.home ? [{
    type: "button", style: "primary", color: "#0F766E", height: "sm",
    action: { type: "uri", label: "เปิด Dashboard", uri: links.home }
  }] : null));

  return {
    type: "flex",
    altText: "📊 สรุปสุขภาพประจำสัปดาห์ " + summary.weekLabel,
    contents: { type: "carousel", contents: bubbles }
  };
}

/* ---------- Data access + sending ---------- */

/** Collects this user's data and computes the summary (see computeWeeklySummary). */
function buildWeeklySummary(lineUserId, nowMs) {
  lineUserId = sanitizeUserId(lineUserId);
  var now = nowMs || Date.now();
  var user = getUser(lineUserId) || {};

  var weights = getSheetDataAsJson("WeightLogs").filter(function(r) { return sanitizeUserId(r.line_user_id) === lineUserId; })
    .map(function(r) {
      var d = parseSafeDate(r.timestamp);
      return { time: d ? d.getTime() : NaN, weight: parseFloat(r.weight) };
    });
  var foods = getSheetDataAsJson("FoodLogs").filter(function(r) { return sanitizeUserId(r.line_user_id) === lineUserId; })
    .map(function(r) {
      var d = parseSafeDate(r.timestamp);
      return { time: d ? d.getTime() : NaN, calories: parseFloat(r.calories) || 0, sodium: parseFloat(r.sodium) || 0 };
    });

  var bpOverview = getBloodPressureOverview(lineUserId);
  var calorieTarget = parseInt(user.daily_calorie_target || 2000, 10);
  var nutritionTargets = getNutritionTargets(user, getLatestBloodTest(lineUserId), calorieTarget, bpOverview);

  return computeWeeklySummary({
    nowMs: now,
    weights: weights,
    targetWeight: parseFloat(user.target_weight) || 0,
    bloodPressure: getBloodPressureReadings(lineUserId, 21),
    exerciseStats: summarizeExercise(getExerciseHistory(lineUserId), now),
    steps: getDailySteps(lineUserId),
    foods: foods,
    targets: { calories: calorieTarget, sodium: nutritionTargets.sodium },
    appointments: buildAppointmentSchedule(getAppointments(lineUserId), now).upcoming
      .filter(function(a) { return a.daysUntil !== null && a.daysUntil <= 14; })
      .map(function(a) { return { hospital: a.hospital, department: a.department, note: a.note, dateLabel: a.dateLabel, timeLabel: a.timeLabel, daysUntil: a.daysUntil }; })
  });
}

/** Builds and pushes the summary to one user. Returns true when a message was sent. */
function sendWeeklySummaryToUser(lineUserId, nowMs) {
  var summary = buildWeeklySummary(lineUserId, nowMs);
  if (!summary.hasData) return false;

  var adviceLines = buildWeeklyAdvice(summary);
  try {
    var aiAdvice = generateWeeklyAdvice(summary);
    if (aiAdvice) adviceLines = [aiAdvice];
  } catch (err) {
    Logger.log("generateWeeklyAdvice failed, using rule-based tips: " + err.message);
  }

  var flex = buildWeeklySummaryFlex(summary, {
    home: getLiffUrl(lineUserId),
    health: getLiffPageUrl(lineUserId, "health"),
    exercise: getLiffPageUrl(lineUserId, "exercise")
  }, adviceLines);
  // No replyToken: this is a scheduled message, so it uses one push message
  return sendLineMessage(lineUserId, "", flex) === true;
}

/** Time-driven entry point (Sunday evening). Skips users who switched the summary off. */
function sendWeeklySummaries() {
  var started = Date.now();
  var users = getSheetDataAsJson("Users");
  var sent = 0;
  for (var i = 0; i < users.length; i++) {
    if (Date.now() - started > 4.5 * 60 * 1000) {
      Logger.log("sendWeeklySummaries: stopping early to stay under the Apps Script time limit");
      break;
    }
    var id = sanitizeUserId(users[i].line_user_id);
    if (!id || id === "unknown") continue;
    if (String(users[i].weekly_summary || "").toLowerCase() === "off") continue;
    try {
      if (sendWeeklySummaryToUser(id)) sent++;
    } catch (err) {
      Logger.log("Weekly summary failed for a user: " + err.message);
      logErrorToSheet("weekly_summary", id, err, "");
    }
  }
  Logger.log("sendWeeklySummaries: sent " + sent);
  return sent;
}

/** Run once from the Apps Script editor: schedules the summary for Sundays at 20:00 (Bangkok). */
function setupWeeklySummaryTrigger() {
  removeWeeklySummaryTrigger();
  ScriptApp.newTrigger("sendWeeklySummaries")
    .timeBased()
    .onWeekDay(ScriptApp.WeekDay.SUNDAY)
    .atHour(20)
    .inTimezone("Asia/Bangkok")
    .create();
  Logger.log("Weekly summary trigger installed: Sundays around 20:00 (Asia/Bangkok).");
  return "installed";
}

function removeWeeklySummaryTrigger() {
  var removed = 0;
  ScriptApp.getProjectTriggers().forEach(function(trigger) {
    if (trigger.getHandlerFunction() === "sendWeeklySummaries") {
      ScriptApp.deleteTrigger(trigger);
      removed++;
    }
  });
  return removed;
}
