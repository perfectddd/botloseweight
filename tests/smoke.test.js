const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.resolve(__dirname, "..");

function load(file, context) {
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(root, file), "utf8"), context, { filename: file });
  return context;
}

function testSpreadsheetFallback() {
  let openedId = null;
  const expected = { id: "spreadsheet" };
  const context = load("Db.js", {
    SpreadsheetApp: {
      getActiveSpreadsheet: () => null,
      openById: id => {
        openedId = id;
        return expected;
      }
    },
    PropertiesService: {
      getScriptProperties: () => ({ getProperty: key => key === "SPREADSHEET_ID" ? "sheet-123" : "" })
    },
    Logger: { log() {} },
    console
  });

  assert.equal(context.getSpreadsheet(), expected);
  assert.equal(openedId, "sheet-123");
}

function testWeightUpdateHappensAfterLockRelease() {
  let lockHeld = false;
  let savedUser = null;
  const sheet = { appendRow() {} };
  const context = load("Db.js", {
    LockService: {
      getScriptLock: () => ({
        waitLock() {
          assert.equal(lockHeld, false, "script lock must not be acquired recursively");
          lockHeld = true;
        },
        releaseLock() { lockHeld = false; }
      })
    },
    Logger: { log() {} },
    console
  });

  context.getSpreadsheet = () => ({ getSheetByName: () => sheet });
  context.getUser = () => ({ line_user_id: "U1" });
  context.saveUser = user => {
    assert.equal(lockHeld, false, "saveUser must run after the WeightLogs lock is released");
    savedUser = user;
  };

  assert.equal(context.logWeight("U1", 70.5), true);
  assert.equal(savedUser.current_weight, 70.5);
}

function createControllerContext(imageResult) {
  const calls = { exercise: [], food: [], push: [], flex: [], appointment: [], bloodTest: [] };
  const cacheEntries = {};
  const context = {
    PropertiesService: { getScriptProperties: () => ({ getProperty: () => "" }) },
    ContentService: { MimeType: { TEXT: "text", JSON: "json" }, createTextOutput: () => ({ setMimeType() { return this; } }) },
    Logger: { log() {} },
    console,
    getLineContentBase64: () => ({ base64: "abc", mimeType: "image/jpeg" }),
    parseFoodImage: () => imageResult,
    logExercise: (...args) => calls.exercise.push(args),
    logFood: (...args) => calls.food.push(args),
    getDailySummary: () => ({ ok: true }),
    sendFlexExerciseLog: (...args) => calls.flex.push(args),
    sendFlexFoodLog() {},
    sendFlexBloodTestLog: (...args) => calls.bloodTest.push(args),
    sendFlexAppointmentLog: (...args) => calls.appointment.push(args),
    pushMessage: (...args) => calls.push.push(args),
    sendLineMessage: (...args) => calls.push.push(args),
    logErrorToSheet() {},
    ensureUserRegistered() {},
    Utilities: { getUuid: () => "review-token-1234" },
    CacheService: {
      getScriptCache: () => ({
        put: (key, value) => { cacheEntries[key] = value; },
        get: key => cacheEntries[key] || null,
        remove: key => { delete cacheEntries[key]; }
      })
    },
    analyzeCustomMeal: () => ({
      calories: 420, protein: 30, carbs: 45, fat: 12, sugar: 4,
      sodium: 500, cholesterol: 70, phosphorus: 220, potassium: 450
    })
  };
  load("Code.js", context);
  context.ensureUserRegistered = () => {};
  return { context, calls };
}

function testWorkoutImageRouting() {
  const { context, calls } = createControllerContext({
    image_type: "exercise",
    name: "สควอต",
    calories_burned: 80,
    duration: 10,
    reps: 30
  });

  context.handleImageMessage("U1", "M1");
  assert.equal(calls.exercise.length, 1);
  assert.equal(calls.food.length, 0);
  assert.equal(calls.exercise[0][5], "image");
  assert.equal(calls.exercise[0][6], "line_message_image_M1");
}

function testUnsupportedImageDoesNotCreateLog() {
  const { context, calls } = createControllerContext({ image_type: "unsupported" });
  context.handleImageMessage("U1", "M2");
  assert.equal(calls.exercise.length, 0);
  assert.equal(calls.food.length, 0);
  assert.equal(calls.push.length, 1);
  assert.match(calls.push[0][2].text, /ยังไม่พบข้อมูล/);
  assert.match(calls.push[0][2].text, /IMG73-P/);
}

function testImageAnalysisFailureHasAccurateMessage() {
  const { context, calls } = createControllerContext({
    image_type: "analysis_error",
    error: "image_analysis_failed"
  });
  context.handleImageMessage("U1", "M-error", "reply-token");
  assert.equal(calls.exercise.length, 0);
  assert.equal(calls.food.length, 0);
  assert.equal(calls.push.length, 1);
  assert.match(calls.push[0][2].text, /ระบบวิเคราะห์ภาพขัดข้อง/);
  assert.doesNotMatch(calls.push[0][2].text, /ยังไม่พบข้อมูล/);
}

function testMedicalImageRouting() {
  const appointment = createControllerContext({
    image_type: "medical_appointment",
    hospital_name: "โรงพยาบาลตัวอย่าง",
    appointment_date: "20 กันยายน 2569"
  });
  appointment.context.handleImageMessage("U1", "M-appointment", "reply-token");
  assert.equal(appointment.calls.appointment.length, 1);
  assert.equal(appointment.calls.food.length, 0);

  const bloodTest = createControllerContext({
    image_type: "blood_test",
    sugar: 95,
    creatinine: 0.9
  });
  bloodTest.context.handleImageMessage("U1", "M-blood", "reply-token");
  assert.equal(bloodTest.calls.bloodTest.length, 1);
  assert.equal(bloodTest.calls.food.length, 0);
}

function testGeminiModelFallbackAndImageErrors() {
  const requestedUrls = [];
  const responses = [
    { code: 404, body: '{"error":{"message":"model retired"}}' },
    { code: 200, body: JSON.stringify({ candidates: [{ content: { parts: [{ text: '{"image_type":"blood_test","sugar":95}' }] } }] }) }
  ];
  const context = load("Gemini.js", {
    PropertiesService: { getScriptProperties: () => ({ getProperty: () => "test-key" }) },
    UrlFetchApp: {
      fetch(url) {
        requestedUrls.push(url);
        const response = responses.shift();
        return {
          getResponseCode: () => response.code,
          getContentText: () => response.body
        };
      }
    },
    Logger: { log() {} },
    console
  });

  const result = context.parseFoodImage("abc", "image/jpeg");
  assert.equal(result.image_type, "blood_test");
  assert.match(requestedUrls[0], /gemini-3\.5-flash-lite/);
  assert.match(requestedUrls[1], /gemini-2\.5-flash-lite/);

  context.callGeminiAPI = () => { throw new Error("quota exceeded"); };
  const failure = context.parseFoodImage("abc", "image/jpeg");
  assert.equal(failure.image_type, "analysis_error");
  assert.equal(failure.error, "image_analysis_failed");
}

function testUnsupportedImageGetsFocusedSecondPass() {
  const prompts = [];
  const modelSelections = [];
  const context = load("Gemini.js", {
    PropertiesService: { getScriptProperties: () => ({ getProperty: () => "test-key" }) },
    UrlFetchApp: { fetch() { throw new Error("not used"); } },
    Logger: { log() {} },
    console
  });
  const responses = [
    '{"image_type":"unsupported","reason":"uncertain"}',
    '{"image_type":"food_product","food_name":"อกไก่บนจาน","calories":250}'
  ];
  context.callGeminiAPI = (payload, preferredModels) => {
    prompts.push(payload.contents[0].parts[1].text);
    modelSelections.push(preferredModels || null);
    return responses.shift();
  };

  const result = context.parseFoodImage("abc", "image/jpeg");
  assert.equal(result.image_type, "food");
  assert.equal(result.food_name, "อกไก่บนจาน");
  assert.equal(prompts.length, 2);
  assert.match(prompts[1], /Re-examine/);
  assert.equal(modelSelections[0], null);
  assert.equal(modelSelections[1].length, 2);
  assert.equal(modelSelections[1][0], "gemini-2.5-flash-lite");
}

function testCustomMealLogging() {
  const { context, calls } = createControllerContext({ image_type: "unsupported" });
  const summary = context.logCustomMeal("U1", {
    menuName: "ข้าวผัดอกไก่",
    mealType: "lunch",
    ingredients: "ข้าว 150 กรัม, อกไก่ 120 กรัม",
    seasonings: "ซีอิ๊วขาว 1 ช้อนชา",
    servings: 1
  });

  assert.deepEqual(summary, { ok: true });
  assert.equal(calls.food.length, 1);
  assert.equal(calls.food[0][2], "ข้าวผัดอกไก่");
  assert.match(calls.food[0][11], /เครื่องปรุง/);
}

testSpreadsheetFallback();
testWeightUpdateHappensAfterLockRelease();
testWorkoutImageRouting();
testUnsupportedImageDoesNotCreateLog();
testImageAnalysisFailureHasAccurateMessage();
testMedicalImageRouting();
testGeminiModelFallbackAndImageErrors();
testUnsupportedImageGetsFocusedSecondPass();
testCustomMealLogging();
function createInMemorySheet(headers) {
  const rows = [headers.slice()];
  return {
    rows,
    appendRow(row) {
      rows.push(row.slice());
    },
    getLastRow() {
      return rows.length;
    },
    getLastColumn() {
      return rows[0].length;
    },
    getDataRange() {
      return { getValues: () => rows.map(r => r.slice()) };
    },
    getRange(row, col, numRows, numCols) {
      return {
        getValues: () => {
          const out = [];
          for (let r = 0; r < numRows; r++) {
            const src = rows[row - 1 + r] || [];
            out.push(src.slice(col - 1, col - 1 + numCols));
          }
          return out;
        },
        setValues: vals => {
          for (let r = 0; r < vals.length; r++) {
            if (!rows[row - 1 + r]) rows[row - 1 + r] = [];
            const targetRow = rows[row - 1 + r];
            for (let c = 0; c < vals[r].length; c++) {
              targetRow[col - 1 + c] = vals[r][c];
            }
          }
        },
        setFontWeight() { return this; }
      };
    },
    setFrozenRows() {}
  };
}

function createDbTestContext() {
  const sheets = {
    FastingLogs: createInMemorySheet([
      "timestamp", "line_user_id", "fast_id", "protocol", "target_hours",
      "start_time", "end_time", "duration_minutes", "status", "note"
    ]),
    WaterLogs: createInMemorySheet([
      "timestamp", "line_user_id", "amount_ml", "source"
    ]),
    SleepLogs: createInMemorySheet([
      "timestamp", "line_user_id", "sleep_date", "bed_time", "wake_time",
      "duration_hours", "quality", "note"
    ]),
    Medications: createInMemorySheet([
      "timestamp", "line_user_id", "med_id", "med_name", "dosage",
      "meal_timing", "schedule_time", "period", "active"
    ]),
    MedicationLogs: createInMemorySheet([
      "timestamp", "line_user_id", "med_id", "med_name", "log_date",
      "taken_at", "status"
    ])
  };
  let uuidCounter = 0;
  const cacheMap = {};
  const lock = { waitLock() {}, releaseLock() {} };
  const context = load("Db.js", {
    LockService: { getScriptLock: () => lock },
    CacheService: {
      getScriptCache: () => ({
        get: k => cacheMap[k] || null,
        put: (k, v) => { cacheMap[k] = v; },
        remove: k => { delete cacheMap[k]; }
      })
    },
    Utilities: {
      getUuid: () => "uuid-" + (++uuidCounter) + "-1234567890",
      formatDate: (d, tz, fmt) => {
        const dt = new Date(d);
        if (fmt === "yyyy-MM-dd") {
          const bkk = new Date(dt.getTime() + 7 * 3600000);
          return bkk.toISOString().slice(0, 10);
        }
        return dt.toISOString().slice(11, 16);
      }
    },
    Logger: { log() {} },
    console
  });
  context._schemaMigrated = true;
  context.getSpreadsheet = () => ({
    getSheetByName: name => sheets[name] || null,
    insertSheet: name => {
      sheets[name] = createInMemorySheet([]);
      return sheets[name];
    }
  });
  return { context, sheets };
}

function testFastingStartEditEndLifecycle() {
  const { context } = createDbTestContext();
  const started = context.startFasting("U1", "16:8");
  assert.equal(started.ok, true);
  assert.equal(started.active.protocol, "16:8");
  assert.equal(started.active.targetHours, 16);

  const duplicate = context.startFasting("U1", "18:6");
  assert.equal(duplicate.ok, false);
  assert.equal(duplicate.alreadyActive, true);

  const twoHoursAgo = new Date(Date.now() - 2 * 3600000).toISOString();
  const updated = context.updateActiveFastingStart("U1", twoHoursAgo, "18:6", null);
  assert.equal(updated.ok, true);
  assert.equal(updated.active.protocol, "18:6");
  assert.equal(updated.active.targetHours, 18);
  assert.ok(updated.active.elapsedMinutes >= 119);

  const ended = context.endFasting("U1");
  assert.equal(ended.ok, true);
  assert.equal(ended.session.status, "ended_early");
  assert.equal(context.getActiveFasting("U1"), null);

  const noActive = context.endFasting("U1");
  assert.equal(noActive.ok, false);
  assert.equal(noActive.noActive, true);
}

function testWaterTargetAndKidneySafety() {
  const { context } = createDbTestContext();
  const autoTarget = context.calculateWaterTarget({ health_conditions: "" }, null, 70);
  assert.equal(autoTarget.mode, "auto");
  assert.equal(autoTarget.targetMl, 2300);

  const kidneyTarget = context.calculateWaterTarget({ health_conditions: "โรคไตระยะ 3" }, { egfr: 45 }, 70);
  assert.equal(kidneyTarget.mode, "monitor_clinician_target_required");

  assert.equal(context.logWater("U1", 500, "dashboard"), true);
  assert.equal(context.logWater("U1", 250, "line_text"), true);
  const waterSummary = context.getTodayWaterSummary("U1", { health_conditions: "" }, null, 70);
  assert.equal(waterSummary.totalMl, 750);
  assert.equal(waterSummary.targetMl, 2300);
  assert.equal(waterSummary.logs.length, 2);
  assert.throws(() => context.logWater("U1", 6000, "manual"));
}

function testLineTextAndPostbackForFastingAndWater() {
  const { context, calls } = createControllerContext({ image_type: "unsupported" });
  const fastingCalls = [];
  const waterCalls = [];
  const foodFlexCalls = [];
  let activeFast = null;

  context.getUser = () => ({ line_user_id: "U1", if_protocol: "16:8", if_target_hours: 16 });
  context.startFasting = (uid, protocol) => {
    activeFast = { protocol: protocol || "16:8", targetHours: 16, elapsedMinutes: 65, progressPercent: 7 };
    return { ok: true, active: activeFast };
  };
  context.endFasting = () => {
    const prev = activeFast;
    activeFast = null;
    return prev ? { ok: true, session: { protocol: prev.protocol, durationMinutes: 65, metTarget: false } } : { ok: false, noActive: true };
  };
  context.getActiveFasting = () => activeFast;
  context.sendFlexFastingStatus = (...args) => fastingCalls.push(args);
  context.logWater = (uid, ml, src) => waterCalls.push({ uid, ml, src });
  context.getTodayWaterSummary = () => ({ totalMl: 500, targetMl: 2000, mode: "auto" });
  context.sendFlexWaterLog = (...args) => waterCalls.push({ flex: args });
  context.analyzeUserInput = () => ({ type: "food", food_name: "ข้าวกะเพรา", calories: 500, protein: 25, carbs: 60, fat: 15 });
  context.sendFlexFoodLog = (...args) => foodFlexCalls.push(args);

  context.handleTextMessage("U1", "เริ่ม IF 16:8", "rt1");
  assert.equal(fastingCalls.length, 1);
  assert.equal(fastingCalls[0][4], "active");

  context.handleTextMessage("U1", "ดื่มน้ำ 500ml", "rt2");
  assert.equal(waterCalls.length, 2);
  assert.equal(waterCalls[0].ml, 500);

  context.handleTextMessage("U1", "ข้าวกะเพรา", "rt3");
  assert.equal(calls.food.length, 1);
  assert.equal(foodFlexCalls.length, 1);
  assert.equal(foodFlexCalls[0][4].protocol, "16:8");

  context.handlePostbackEvent("U1", "action=end_fasting", "rt4");
  assert.equal(fastingCalls.length, 2);
  assert.equal(fastingCalls[1][4], "ended");
  assert.equal(activeFast, null);
}

function testFlexFoodLogIncludesFastingAlert() {
  const sent = [];
  const context = load("LineBot.js", {
    PropertiesService: { getScriptProperties: () => ({ getProperty: () => "" }) },
    ScriptApp: { getService: () => ({ getUrl: () => "https://example.com" }) },
    Logger: { log() {} },
    console
  });
  context.sendLineMessage = (uid, rt, msg) => { sent.push(msg); return true; };

  context.sendFlexFoodLog(
    "U1",
    { food_name: "ข้าวต้มปลา", calories: 320, protein: 20, carbs: 45, fat: 5 },
    { nutrition: { consumed: 320, net: 320, target: 1800, remaining: 1480 } },
    "rt-flex",
    { protocol: "16:8", elapsedMinutes: 615 }
  );

  assert.equal(sent.length, 1);
  const serialized = JSON.stringify(sent[0]);
  assert.match(serialized, /แจ้งเตือน IF/);
  assert.match(serialized, /action=end_fasting/);
}

testFastingStartEditEndLifecycle();
testWaterTargetAndKidneySafety();
testLineTextAndPostbackForFastingAndWater();
testFlexFoodLogIncludesFastingAlert();
function testSleepCrossMidnightAndSummary() {
  const { context } = createDbTestContext();
  assert.equal(context.calculateSleepDurationHours("23:30", "06:30"), 7);
  assert.equal(context.calculateSleepDurationHours("01:15", "07:45"), 6.5);

  const rec = context.logSleep("U1", {
    sleepDate: "2026-12-28",
    bedTime: "23:30",
    wakeTime: "06:30",
    quality: 5,
    note: "หลับสนิท"
  });
  assert.equal(rec.duration_hours, 7);

  context.logSleep("U1", {
    sleepDate: "2026-12-29",
    durationHours: 8,
    quality: 4
  });

  const summary = context.getSleepSummary("U1", { sleep_target_hours: 7.5 });
  assert.equal(summary.targetHours, 7.5);
  assert.equal(summary.history.length, 2);
  assert.equal(summary.avg7Days, 7.5);
}

function testMedicationUuidSoftDeleteAndChecklist() {
  const { context } = createDbTestContext();
  const med1 = context.saveMedication("U1", {
    medName: "วิตามินซี",
    dosage: "1000mg",
    period: "morning",
    mealTiming: "after_meal"
  });
  const med2 = context.saveMedication("U1", {
    medName: "ยาความดัน",
    dosage: "1 เม็ด",
    period: "evening",
    mealTiming: "after_meal"
  });
  assert.notEqual(med1.med_id, med2.med_id);

  // Soft delete first med and verify second med's UUID stays intact
  assert.equal(context.deactivateMedication("U1", med1.med_id), true);
  let checklist = context.getTodayMedicationChecklist("U1");
  assert.equal(checklist.totalCount, 1);
  assert.equal(checklist.takenCount, 0);
  assert.equal(checklist.items[0].medId, med2.med_id);

  // Toggle via name lookup as from LINE chat
  const taken = context.markMedicationTakenByName("U1", "ความดัน", "");
  assert.equal(taken.ok, true);
  assert.equal(taken.checklist.takenCount, 1);
  assert.equal(taken.checklist.items[0].taken, true);

  // Toggle off from Dashboard
  const untaken = context.toggleMedicationTaken("U1", med2.med_id);
  assert.equal(untaken.status, "unchecked");
  checklist = context.getTodayMedicationChecklist("U1");
  assert.equal(checklist.takenCount, 0);
}

function testLineTextAndPostbackForSleepAndMedication() {
  const { context } = createControllerContext({ image_type: "unsupported" });
  const sleepFlexCalls = [];
  const medFlexCalls = [];
  const sleepLogs = [];

  context.getUser = () => ({ line_user_id: "U1", sleep_target_hours: 7.5 });
  context.logSleep = (uid, data) => {
    const rec = { duration_hours: 7, bed_time: data.bedTime, wake_time: data.wakeTime, quality: data.quality };
    sleepLogs.push(rec);
    return rec;
  };
  context.getSleepSummary = () => ({ targetHours: 7.5, avg7Days: 7 });
  context.sendFlexSleepLog = (...args) => sleepFlexCalls.push(args);
  context.getTodayMedicationChecklist = () => ({
    totalCount: 1,
    takenCount: 0,
    items: [{ medId: "m1", medName: "วิตามินดี", period: "morning", taken: false }]
  });
  context.markMedicationTakenByName = (uid, name) => ({
    ok: true,
    result: { medName: name },
    checklist: { totalCount: 1, takenCount: 1, items: [{ medId: "m1", medName: "วิตามินดี", period: "morning", taken: true }] }
  });
  context.toggleMedicationTaken = (uid, medId) => ({ medId, medName: "วิตามินดี", status: "taken" });
  context.sendFlexMedicationChecklist = (...args) => medFlexCalls.push(args);

  context.handleTextMessage("U1", "เช็กยา", "rt-med1");
  assert.equal(medFlexCalls.length, 1);

  context.analyzeUserInput = () => ({ type: "sleep", bed_time: "23:30", wake_time: "06:30", quality: 4 });
  context.handleTextMessage("U1", "เมื่อคืนนอน 23:30 ตื่น 06:30", "rt-slp");
  assert.equal(sleepLogs.length, 1);
  assert.equal(sleepFlexCalls.length, 1);

  context.analyzeUserInput = () => ({ type: "medication", action: "take", med_name: "วิตามินดี", period: "morning" });
  context.handleTextMessage("U1", "กินวิตามินดีแล้ว", "rt-med2");
  assert.equal(medFlexCalls.length, 2);
  assert.equal(medFlexCalls[1][3], "วิตามินดี");

  context.handlePostbackEvent("U1", "action=take_med&medId=m1", "rt-med3");
  assert.equal(medFlexCalls.length, 3);
}

testSleepCrossMidnightAndSummary();
testMedicationUuidSoftDeleteAndChecklist();
testLineTextAndPostbackForSleepAndMedication();
function testPhase2AuditRegressions() {
  const { context, sheets } = createDbTestContext();
  const med = context.saveMedication("U1", { medName: "วิตามินบี", period: "morning" });
  const todayBkk = context.getTodayDateStringBangkok();
  // Simulate Google Sheets returning a Date object instead of a "yyyy-MM-dd" string
  sheets.MedicationLogs.appendRow([
    new Date(),
    "U1",
    med.med_id,
    med.med_name,
    new Date(todayBkk + "T00:00:00+07:00"),
    "08:00",
    "taken"
  ]);
  const checklist = context.getTodayMedicationChecklist("U1", todayBkk);
  assert.equal(checklist.takenCount, 1);
  assert.equal(checklist.items[0].taken, true);

  // Deactivated medication cannot be toggled via stale postback
  assert.equal(context.deactivateMedication("U1", med.med_id), true);
  assert.throws(() => context.toggleMedicationTaken("U1", med.med_id, todayBkk, true));

  // Vague sleep text with 0 duration should prompt user gracefully instead of throwing
  const { context: ctrl, calls } = createControllerContext({ image_type: "unsupported" });
  ctrl.analyzeUserInput = () => ({ type: "sleep", bed_time: "", wake_time: "", duration_hours: 0, quality: 3 });
  ctrl.handleTextMessage("U1", "เมื่อคืนนอนไม่หลับเลย", "rt-vague-sleep");
  assert.equal(calls.push.length, 1);
  assert.match(calls.push[0][2].text, /ยังไม่ทราบเวลาหรือจำนวนชั่วโมง/);
}

testPhase2AuditRegressions();
function testPhase1And2AuditRegressions() {
  const { context, sheets } = createDbTestContext();
  // Simulate Google Sheets returning 1899 Date objects for time-of-day cells
  const bedAsDate = new Date("2026-12-28T23:30:00+07:00");
  const wakeAsDate = new Date("2026-12-29T06:30:00+07:00");
  sheets.SleepLogs.appendRow([new Date(), "U1", "2026-12-29", bedAsDate, wakeAsDate, 7, 4, ""]);
  const sleepSummary = context.getSleepSummary("U1", { sleep_target_hours: 7.5 });
  assert.equal(typeof sleepSummary.latest.bedTime, "string");
  assert.equal(typeof sleepSummary.latest.wakeTime, "string");
  assert.equal(sleepSummary.latest.bedTime instanceof Date, false);

  const med = context.saveMedication("U1", { medName: "วิตามินดี", period: "morning", scheduleTime: "08:00" });
  const medRow = sheets.Medications.rows[sheets.Medications.rows.length - 1];
  medRow[6] = new Date("2026-12-29T08:00:00+07:00");
  delete context._sheetDataCache.Medications;
  const medList = context.getTodayMedicationChecklist("U1");
  assert.equal(typeof medList.items[0].scheduleTime, "string");
  assert.equal(medList.items[0].scheduleTime instanceof Date, false);

  // Custom fasting label normalization
  const customFast = context.startFasting("U1", "custom", 15);
  assert.equal(customFast.active.protocol, "Custom (15h)");
  assert.equal(customFast.active.targetHours, 15);

  // Controller tests: updateUserSettings syncs if_target_hours & rejects 9000ml water shortcut
  const { context: ctrl, calls } = createControllerContext({ image_type: "unsupported" });
  let savedProfile = null;
  ctrl.getUser = () => ({ line_user_id: "U1", if_protocol: "16:8", if_target_hours: 16 });
  ctrl.parseProtocolHours = p => (p === "20:4" ? 20 : 16);
  ctrl.saveUser = u => { savedProfile = u; };
  ctrl.getDailySummary = () => ({ ok: true });
  ctrl.updateUserSettings("U1", { ifProtocol: "20:4", height: 170, targetWeight: 65, age: 30 });
  assert.equal(savedProfile.if_protocol, "20:4");
  assert.equal(savedProfile.if_target_hours, 20);

  ctrl.handleTextMessage("U1", "ดื่มน้ำ 9000ml", "rt-water-max");
  assert.equal(calls.push.length, 1);
  assert.match(calls.push[0][2].text, /5,000 ml/);
}

testPhase1And2AuditRegressions();
function testAIMealPlannerAndLogPlannedMeal() {
  const prompts = [];
  const gCtx = load("Gemini.js", {
    PropertiesService: { getScriptProperties: () => ({ getProperty: () => "test-key" }) },
    UrlFetchApp: { fetch() { throw new Error("not used"); } },
    Logger: { log() {} },
    console
  });
  gCtx.callGeminiAPI = payload => {
    prompts.push(payload.contents[0].parts[0].text);
    return JSON.stringify({
      plan_title: "แผนมื้อเย็นคุมโซเดียม",
      eating_window_note: "ทานหลังเปิดมื้อ 16:8",
      health_note: "คุมโซเดียมและโพแทสเซียม",
      meals: [
        {
          meal_type: "dinner",
          food_name: "ข้าวกล้องอกไก่ต้ม",
          description: "ย่อยง่าย",
          calories: 420,
          protein: 32,
          carbs: 48,
          fat: 8,
          sugar: 2,
          sodium: 380,
          cholesterol: 65,
          phosphorus: 210,
          potassium: 350,
          ingredients: "ข้าวกล้อง, อกไก่"
        }
      ]
    });
  };

  const plan = gCtx.generateAIMealPlan({
    user: { dailyCalorieTarget: 1800, healthConditions: "ความดันสูง, โรคไต" },
    nutrition: { consumed: 1100, remaining: 700, target: 1800, macros: { protein: 50 }, micros: { sodium: 800 }, targets: { sodium: 1500 } },
    bloodTest: { egfr: 55, potassium: 4.9 },
    fasting: { active: { protocol: "16:8", targetEndLabel: "12:00" } }
  }, { style: "homemade", mealScope: "remaining_today", extraNote: "ไม่เผ็ด" });

  assert.equal(plan.meals.length, 1);
  assert.equal(plan.meals[0].food_name, "ข้าวกล้องอกไก่ต้ม");
  assert.match(prompts[0], /ความดันสูง/);
  assert.match(prompts[0], /16:8/);

  // Fallback on API failure (standard vs kidney-safe fallback)
  gCtx.callGeminiAPI = () => { throw new Error("network down"); };
  const fallback = gCtx.generateAIMealPlan({ nutrition: { remaining: 600, target: 1800 } }, {});
  assert.ok(fallback.meals.length >= 1);

  const kidneyFallback = gCtx.generateAIMealPlan({
    user: { healthConditions: "โรคไต" },
    nutrition: { remaining: -150, target: 1600 },
    bloodTest: { egfr: 48 }
  }, {});
  assert.match(kidneyFallback.plan_title, /คุมค่าไต/);
  assert.doesNotMatch(kidneyFallback.meals[0].food_name, /ข้าวกล้อง/);

  // Controller logPlannedMeal
  const { context: ctrl, calls } = createControllerContext({ image_type: "unsupported" });
  const summary = ctrl.logPlannedMeal("U1", plan.meals[0]);
  assert.deepEqual(summary, { ok: true });
  assert.equal(calls.food.length, 1);
  assert.equal(calls.food[0][2], "ข้าวกล้องอกไก่ต้ม");
  assert.equal(calls.food[0][3], 420);
}

testAIMealPlannerAndLogPlannedMeal();
function testStreaksWeeklyReportAndCoachContext() {
  const { context, sheets } = createDbTestContext();
  sheets.Users = createInMemorySheet([
    "line_user_id", "display_name", "daily_calorie_target", "current_weight", "sleep_target_hours"
  ]);
  sheets.Users.appendRow(["U1", "Tester", 1800, 70, 7.5]);
  sheets.FoodLogs = createInMemorySheet(["timestamp", "line_user_id", "meal_type", "food_name", "calories"]);
  sheets.ExerciseLogs = createInMemorySheet(["timestamp", "line_user_id", "exercise_name", "calories_burned", "duration_minutes", "reps"]);
  sheets.WeightLogs = createInMemorySheet(["timestamp", "line_user_id", "weight"]);

  const refDate = new Date("2026-12-29T12:00:00+07:00");
  const dayMs = 24 * 3600000;
  // Yesterday and day before yesterday under calorie target (today not logged yet -> streak = 2!)
  sheets.FoodLogs.appendRow([new Date(refDate.getTime() - 1 * dayMs), "U1", "lunch", "ข้าว", 1500]);
  sheets.FoodLogs.appendRow([new Date(refDate.getTime() - 2 * dayMs), "U1", "lunch", "ข้าว", 1600]);
  // Gap at -3, then 3-day run at -4, -5, -6 -> best streak = 3
  sheets.FoodLogs.appendRow([new Date(refDate.getTime() - 4 * dayMs), "U1", "lunch", "ข้าว", 1400]);
  sheets.FoodLogs.appendRow([new Date(refDate.getTime() - 5 * dayMs), "U1", "lunch", "ข้าว", 1400]);
  sheets.FoodLogs.appendRow([new Date(refDate.getTime() - 6 * dayMs), "U1", "lunch", "ข้าว", 1400]);

  sheets.ExerciseLogs.appendRow([new Date(refDate.getTime() - 0 * dayMs), "U1", "วิ่ง", 250, 30, 0]);
  sheets.WeightLogs.appendRow([new Date(refDate.getTime() - 8 * dayMs), "U1", 71.0]);
  sheets.WeightLogs.appendRow([new Date(refDate.getTime() - 0 * dayMs), "U1", 70.2]);
  sheets.WaterLogs.appendRow([new Date(refDate.getTime() - 0 * dayMs), "U1", 2500, "dashboard"]);
  sheets.FastingLogs.appendRow([new Date(refDate.getTime() - 0 * dayMs), "U1", "f1", "16:8", 16, new Date(refDate.getTime() - 16 * 3600000).toISOString(), refDate.toISOString(), 960, "completed", ""]);

  const streaks = context.calculateStreaks("U1", { refDate });
  assert.equal(streaks.calories.current, 2);
  assert.equal(streaks.calories.best, 3);
  assert.equal(streaks.fasting.current, 1);
  assert.equal(streaks.water.current, 1);
  assert.equal(streaks.exercise.current, 1);

  const report = context.getWeeklyReport("U1", refDate);
  assert.equal(report.weightChange, -0.8);
  assert.equal(report.fastingCompleted, 1);
  assert.equal(report.exerciseSessions, 1);
  assert.ok(report.consistencyScore > 0);

  // LINE "สรุปรายสัปดาห์" command & disabled scheduled push
  const { context: ctrl } = createControllerContext({ image_type: "unsupported" });
  const weeklyFlexCalls = [];
  ctrl.getWeeklyReport = () => report;
  ctrl.sendFlexWeeklyReport = (...args) => weeklyFlexCalls.push(args);
  ctrl.handleTextMessage("U1", "สรุปรายสัปดาห์", "rt-wk");
  assert.equal(weeklyFlexCalls.length, 1);
  const reminderRes = ctrl.sendScheduledReminders();
  assert.equal(reminderRes.skipped, true);

  // AI Coach receives IF/Water/Sleep/Med/Streak context
  const sysPrompts = [];
  const gCtx = load("Gemini.js", {
    PropertiesService: { getScriptProperties: () => ({ getProperty: () => "test-key" }) },
    UrlFetchApp: { fetch() { throw new Error("not used"); } },
    Logger: { log() {} },
    console
  });
  gCtx.callGeminiAPI = payload => {
    sysPrompts.push(payload.systemInstruction.parts[0].text);
    return "สู้ๆ ครับ!";
  };
  gCtx.callGeminiChat("วันนี้เป็นไงบ้าง", [], {
    user: { displayName: "Tester", gender: "male", age: 30, height: 170, currentWeight: 70, targetWeight: 65, activityLevel: "sedentary", dailyCalorieTarget: 1800 },
    nutrition: { consumed: 1200, burned: 200, net: 1000, remaining: 800, macros: { protein: 70, carbs: 120, fat: 30 }, micros: { sugar: 10, sodium: 900, cholesterol: 120 } },
    fasting: { active: { protocol: "16:8", elapsedMinutes: 600, stage: { label: "Fat Burning" } } },
    water: { totalMl: 1500, targetMl: 2300, mode: "auto" },
    sleep: { latest: { durationHours: 7.5 }, avg7Days: 7.2, targetHours: 7.5 },
    medications: { totalCount: 2, takenCount: 1, items: [{ medName: "วิตามินซี", taken: false }] },
    streaks
  });
  assert.match(sysPrompts[0], /IF Status:/);
  assert.match(sysPrompts[0], /Water Today:/);
  assert.match(sysPrompts[0], /Medications Today:/);
  assert.match(sysPrompts[0], /Streaks \(days\):/);
}

testStreaksWeeklyReportAndCoachContext();
function testSnapshotARAndBatchLogging() {
  const gCtx = load("Gemini.js", {
    PropertiesService: { getScriptProperties: () => ({ getProperty: () => "test-key" }) },
    UrlFetchApp: { fetch() { throw new Error("not used"); } },
    Logger: { log() {} },
    console
  });
  gCtx.callGeminiAPI = () => JSON.stringify({
    items: [
      {
        food_name: "ข้าวผัดกะเพรา",
        calories: 520,
        protein: 28,
        carbs: 62,
        fat: 16,
        box_2d: [-15, 100, 750, 1200]
      },
      {
        food_name: "ไข่ดาว",
        calories: 140,
        protein: 7,
        carbs: 1,
        fat: 11
      }
    ]
  });

  const arRes = gCtx.analyzeFoodImageAR("base64data", "image/jpeg");
  assert.equal(arRes.ok, true);
  assert.equal(arRes.items.length, 2);
  assert.deepEqual([...arRes.items[0].box_2d], [0, 100, 750, 1000]);
  assert.deepEqual([...arRes.items[1].box_2d], [200, 200, 800, 800]);

  gCtx.callGeminiAPI = () => { throw new Error("vision timeout"); };
  const arErr = gCtx.analyzeFoodImageAR("base64data", "image/jpeg");
  assert.equal(arErr.ok, false);
  assert.equal(arErr.error, "ar_analysis_failed");

  // Batch write to FoodLogs in a single lock
  const { context: dbCtx, sheets } = createDbTestContext();
  sheets.FoodLogs = createInMemorySheet([
    "timestamp", "line_user_id", "meal_type", "food_name", "calories",
    "protein", "carbs", "fat", "photo_url", "sugar", "sodium", "cholesterol", "ingredients", "phosphorus", "potassium"
  ]);
  const batchRes = dbCtx.logFoodBatch("U1", arRes.items);
  assert.equal(batchRes.loggedCount, 2);
  assert.equal(batchRes.totalCalories, 660);
  assert.equal(sheets.FoodLogs.rows.length, 3); // header + 2 rows

  // Controller scanFoodAR & logFoodBatchEntry
  const { context: ctrl } = createControllerContext({ image_type: "unsupported" });
  ctrl.analyzeFoodImageAR = () => arRes;
  ctrl.logFoodBatch = () => ({ loggedCount: 2, totalCalories: 660 });
  ctrl.getDailySummary = () => ({ ok: true, fasting: { active: null } });
  const scanned = ctrl.scanFoodAR("U1", "abc", "image/jpeg");
  assert.equal(scanned.items.length, 2);
  const saved = ctrl.logFoodBatchEntry("U1", arRes.items);
  assert.equal(saved.ok, true);
}

testSnapshotARAndBatchLogging();
function testDoPostLiveArRoutes() {
  const outputs = [];
  const { context } = createControllerContext({ image_type: "unsupported" });
  context.sanitizeUserId = s => String(s || "").trim();
  context.ContentService = {
    MimeType: { JSON: "json", TEXT: "text" },
    createTextOutput: body => {
      const obj = { body, setMimeType() { return obj; } };
      outputs.push(obj);
      return obj;
    }
  };
  context.analyzeFoodImageAR = () => ({ ok: true, items: [{ food_name: "ส้มตำ", calories: 120, box_2d: [100, 100, 500, 500] }] });
  context.logFoodBatch = () => ({ loggedCount: 1, totalCalories: 120 });
  context.getDailySummary = () => ({ ok: true });

  context.doPost({
    postData: {
      contents: JSON.stringify({ client_action: "scan_ar", userId: "U1", base64Image: "abc", mimeType: "image/jpeg" })
    }
  });
  const scanResp = JSON.parse(outputs[0].body);
  assert.equal(scanResp.ok, true);
  assert.equal(scanResp.items[0].food_name, "ส้มตำ");

  context.doPost({
    postData: {
      contents: JSON.stringify({ client_action: "log_food_batch", userId: "U1", items: [{ food_name: "ส้มตำ", calories: 120 }] })
    }
  });
  const batchResp = JSON.parse(outputs[1].body);
  assert.equal(batchResp.ok, true);
  assert.equal(batchResp.summary.ok, true);
}

testDoPostLiveArRoutes();
console.log("Smoke tests passed (22/22)");
