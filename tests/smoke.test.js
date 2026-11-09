const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.resolve(__dirname, "..");

// Apps Script shares one global scope across files; Db.js/Code.js rely on these helpers.
const SHARED_LIBS = ["HealthRules.js", "BloodPressure.js", "Exercise.js", "Appointments.js"];

function load(file, context) {
  vm.createContext(context);
  if (SHARED_LIBS.indexOf(file) < 0) {
    SHARED_LIBS.forEach(lib => {
      if (typeof context.__loadedLibs === "undefined") context.__loadedLibs = {};
      if (context.__loadedLibs[lib]) return;
      vm.runInContext(fs.readFileSync(path.join(root, lib), "utf8"), context, { filename: lib });
      context.__loadedLibs[lib] = true;
    });
  }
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
  const calls = { exercise: [], food: [], push: [], flex: [] };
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
    sendFlexBloodTestLog() {},
    pushMessage: (...args) => calls.push.push(args),
    sendLineMessage: (...args) => calls.push.push(args),
    logErrorToSheet() {},
    ensureUserRegistered() {},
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

function testSendLineMessagePreservesQuota() {
  const calls = { reply: [], push: [] };
  const context = {
    PropertiesService: { getScriptProperties: () => ({ getProperty: () => "test_token" }) },
    Logger: { log() {} },
    console
  };
  load("LineBot.js", context);
  context.replyMessage = (token, msg) => { calls.reply.push({ token, msg }); return true; };
  context.pushMessage = (user, msg) => { calls.push.push({ user, msg }); return true; };

  // 1. When replyToken is provided, it should call replyMessage and NOT pushMessage
  const result1 = context.sendLineMessage("U123", "token_abc", { type: "text", text: "Hello" });
  assert.equal(result1, true);
  assert.equal(calls.reply.length, 1);
  assert.equal(calls.push.length, 0);

  // 2. When replyMessage fails and allowPushFallback is false, it should NOT burn push quota
  context.replyMessage = () => false;
  const result2 = context.sendLineMessage("U123", "token_abc", { type: "text", text: "Hello" });
  assert.equal(result2, false);
  assert.equal(calls.push.length, 0, "must not call pushMessage when reply fails unless explicitly allowed");

  // 3. When replyToken is empty/omitted (e.g. proactive push), it should call pushMessage
  const result3 = context.sendLineMessage("U123", "", { type: "text", text: "Alarm" });
  assert.equal(result3, true);
  assert.equal(calls.push.length, 1);
}

function testSendFlexFoodLogSchema() {
  let sentMessage = null;
  const context = {
    PropertiesService: { getScriptProperties: () => ({ getProperty: () => "LIFF_123" }) },
    Logger: { log() {} },
    console
  };
  load("LineBot.js", context);
  context.sendLineMessage = (userId, replyToken, message) => {
    sentMessage = message;
    return true;
  };

  context.sendFlexFoodLog(
    "U123",
    { food_name: "ข้าวมันไก่", calories: 500, meal_type: "lunch", protein: 25, carbs: 60, fat: 15 },
    { nutrition: { net: 1000, target: 2000, remaining: 1000 } },
    "reply_token_123"
  );

  assert.ok(sentMessage, "sendFlexFoodLog must dispatch a message");
  assert.equal(sentMessage.type, "flex");
  assert.equal(sentMessage.contents.type, "bubble");

  // Validate recursive structure: must NOT have 'children', and every box must have non-empty 'contents'
  function validateNode(node, path) {
    assert.equal(node.hasOwnProperty("children"), false, "Node at " + path + " must not have 'children'");
    if (node.type === "box") {
      assert.ok(Array.isArray(node.contents), "Box at " + path + " must have array 'contents'");
      assert.ok(node.contents.length > 0, "Box at " + path + " must not have empty 'contents'");
      node.contents.forEach((child, idx) => validateNode(child, path + ".contents[" + idx + "]"));
    }
  }

  validateNode(sentMessage.contents.header, "header");
  validateNode(sentMessage.contents.body, "body");
  validateNode(sentMessage.contents.footer, "footer");
}

function testBloodTestWriteHoldsLock() {
  let lockHeld = false;
  let releases = 0;
  let appended = null;
  const headers = ["timestamp", "line_user_id", "sugar", "ldl", "notes"];
  const sheet = {
    getLastColumn: () => headers.length,
    getRange: () => ({ getValues: () => [headers] }),
    appendRow(row) {
      assert.equal(lockHeld, true, "BloodTests row must be written while holding the script lock");
      appended = row;
    }
  };
  const context = load("Db.js", {
    LockService: {
      getScriptLock: () => ({
        waitLock() { lockHeld = true; },
        releaseLock() { lockHeld = false; releases++; }
      })
    },
    Logger: { log() {} },
    console
  });
  context.getSpreadsheet = () => ({ getSheetByName: () => sheet });
  context.updateDatabaseSchema = () => {};

  assert.equal(context.logBloodTest("\"U1\"", { sugar: "95", ldl: 140, notes: "fasting" }), true);
  assert.equal(releases, 1);
  assert.equal(lockHeld, false);
  assert.equal(appended[1], "U1", "user id must be sanitised");
  assert.equal(appended[2], 95);
  assert.equal(appended[3], 140);
  assert.equal(appended[4], "fasting");
}

function testClassifyValue() {
  const ctx = load("HealthRules.js", { console });

  // Unmeasured / legacy zero values
  assert.equal(ctx.classifyValue("ldl", 0).level, "none");
  assert.equal(ctx.classifyValue("ldl", "").level, "none");
  assert.equal(ctx.classifyValue("ldl", "abc").level, "none");
  assert.equal(ctx.classifyValue("unknown_metric", 5).label, "ไม่มีเกณฑ์");

  // Band boundaries
  assert.equal(ctx.classifyValue("sugar", 99).level, "ok");
  assert.equal(ctx.classifyValue("sugar", 100).level, "warn");
  assert.equal(ctx.classifyValue("sugar", 126).level, "high");
  assert.equal(ctx.classifyValue("sugar", 65).label, "ต่ำ");
  assert.equal(ctx.classifyValue("ldl", 129).level, "ok");
  assert.equal(ctx.classifyValue("ldl", 190).level, "danger");
  assert.equal(ctx.classifyValue("egfr", 95).level, "ok");
  assert.equal(ctx.classifyValue("egfr", 45).label, "ไตเสื่อมระยะ 3");
  assert.equal(ctx.classifyValue("potassium", 5.0).level, "ok");
  assert.equal(ctx.classifyValue("potassium", 6.2).level, "danger");

  // Gender-specific ranges
  assert.equal(ctx.classifyValue("hdl", 45, { gender: "male" }).level, "ok");
  assert.equal(ctx.classifyValue("hdl", 45, { gender: "female" }).level, "high");
  assert.equal(ctx.classifyValue("hemoglobin", 12.5, { gender: "male" }).level, "warn");
  assert.equal(ctx.classifyValue("hemoglobin", 12.5, { gender: "female" }).level, "ok");
  assert.equal(ctx.classifyValue("uric_acid", 6.5, { gender: "FEMALE" }).level, "high");

  const r = ctx.classifyValue("ldl", "150.5");
  assert.equal(r.value, 150.5);
  assert.equal(r.unit, "mg/dL");
  assert.equal(r.th, "LDL (ไขมันเลว)");
}

function testClassifyBloodPressure() {
  const ctx = load("HealthRules.js", { console });
  const k = (s, d) => ctx.classifyBloodPressure(s, d).key;

  assert.equal(k(115, 75), "optimal");
  assert.equal(k(125, 75), "normal");
  assert.equal(k(119, 84), "normal");
  assert.equal(k(139, 89), "high_normal");
  assert.equal(k(140, 70), "grade1");
  assert.equal(k(120, 90), "grade1");
  assert.equal(k(165, 95), "grade2");
  assert.equal(k(179, 109), "grade2");
  assert.equal(k(180, 80), "grade3");
  assert.equal(k(130, 110), "grade3");
  assert.equal(k(85, 55), "low");
  assert.equal(k(85, 88), "high_normal", "a high diastolic must win over a low systolic");
  assert.equal(k(0, 80), "none");
  assert.equal(k("", ""), "none");
  assert.equal(ctx.classifyBloodPressure(185, 115).isCrisis, true);
  assert.equal(ctx.classifyBloodPressure(150, 95).isCrisis, false);
  assert.equal(ctx.worseHealthLevel("ok", "danger"), "danger");
  assert.equal(ctx.worseHealthLevel("warn", "none"), "warn");
}

function testClientHealthRulesScriptMatchesServer() {
  const server = load("BloodPressure.js", load("HealthRules.js", { console }));
  const client = vm.createContext({});
  vm.runInContext(server.getClientHealthRulesScript(), client);
  [["ldl", 150], ["hdl", 45, { gender: "female" }], ["egfr", 50], ["sugar", 0]].forEach(args => {
    assert.deepEqual(
      JSON.parse(JSON.stringify(client.classifyValue(...args))),
      JSON.parse(JSON.stringify(server.classifyValue(...args)))
    );
  });
  assert.equal(client.classifyBloodPressure(150, 95).key, "grade1");
  assert.ok(!/<\/script/i.test(server.getClientHealthRulesScript()), "injected script must not close the script tag");
}

function testDashboardTemplateAssembles() {
  const { render } = require(path.join(root, "tools", "render-preview.js"));
  const html = render();

  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);
  assert.ok(scripts.length >= 3, "expected config, health rules and app scripts");
  scripts.forEach((code, i) => new vm.Script(code, { filename: "inline-script-" + i }));

  const ids = new Set([...html.matchAll(/\sid="([^"]+)"/g)].map(m => m[1]));
  const appScript = fs.readFileSync(path.join(root, "AppScript.html"), "utf8");
  // Ids built in JS templates at runtime are allowed to be absent from the static markup.
  const dynamic = /^(ai-|builder-|routine-|chat-msg|edit-)/;
  const missing = [...appScript.matchAll(/getElementById\("([a-zA-Z0-9_-]+)"\)/g)]
    .map(m => m[1])
    .filter(id => !ids.has(id) && !dynamic.test(id));
  assert.deepEqual([...new Set(missing)], [], "AppScript references ids missing from the Dashboard markup");

  ["home", "food", "health", "exercise", "profile"].forEach(p => {
    assert.ok(ids.has("page-" + p), "missing page section " + p);
    assert.ok(ids.has("nav-" + p), "missing nav item " + p);
  });
}

function testDoGetPassesWhitelistedPage() {
  let template = null;
  const context = {
    PropertiesService: { getScriptProperties: () => ({ getProperty: () => "" }) },
    Logger: { log() {} },
    console,
    HtmlService: {
      XFrameOptionsMode: { ALLOWALL: "ALLOWALL" },
      createTemplateFromFile: () => {
        template = {
          evaluate() {
            return { setTitle() { return this; }, addMetaTag() { return this; }, setXFrameOptionsMode() { return this; } };
          }
        };
        return template;
      }
    }
  };
  load("Code.js", context);

  context.doGet({ parameter: { userId: "U1", page: "health" } });
  assert.equal(template.urlPage, "health");
  assert.equal(template.debugConsole, false);

  context.doGet({ parameter: { userId: "U1", page: "<script>" } });
  assert.equal(template.urlPage, "home");

  context.doGet({ parameter: { "liff.state": "?userId=U2&page=exercise", vconsole: "1" } });
  assert.equal(template.urlUserId, "U2");
  assert.equal(template.urlPage, "exercise");
  assert.equal(template.debugConsole, true);
}

function testAnalyzeBloodTestImage() {
  const { context } = createControllerContext({});
  context.sanitizeUserId = id => String(id || "").replace(/^["']|["']$/g, "").trim();
  let parsedWith = null;
  context.parseFoodImage = (b64, mime) => {
    parsedWith = { b64, mime };
    return {
      image_type: "blood_test", sugar: "104", ldl: 138, hdl: 0, egfr: -5, alt: "n/a",
      test_date: "02/11/2569", notes: "fasting 10 hr"
    };
  };

  const ok = context.analyzeBloodTestImage("U1", "data:image/jpeg;base64,QUJD", "image/jpeg");
  assert.equal(ok.ok, true);
  assert.equal(parsedWith.b64, "QUJD", "data URL prefix must be stripped");
  assert.deepEqual([...ok.filledFields], ["sugar", "ldl"], "only positive numbers count as read");
  assert.equal(ok.data.sugar, 104);
  assert.equal(ok.data.hdl, undefined);
  assert.equal(ok.data.test_date, "2026-11-02", "Buddhist Era dd/mm/yyyy -> ISO CE");

  assert.equal(context.analyzeBloodTestImage("U1", "QUJD", "image/gif").ok, false);
  assert.equal(context.analyzeBloodTestImage("U1", "", "image/jpeg").ok, false);
  assert.throws(() => context.analyzeBloodTestImage("", "QUJD", "image/jpeg"));

  context.parseFoodImage = () => ({ image_type: "food", food_name: "ข้าว" });
  const notBlood = context.analyzeBloodTestImage("U1", "QUJD", "image/png");
  assert.equal(notBlood.ok, false);
  assert.match(notBlood.reason, /ไม่ใช่ใบผลตรวจเลือด/);

  context.parseFoodImage = () => ({ image_type: "blood_test", sugar: 0 });
  assert.equal(context.analyzeBloodTestImage("U1", "QUJD", "image/png").ok, false, "no values read");

  assert.equal(context.normalizeLabDate("2026-1-5"), "2026-01-05");
  assert.equal(context.normalizeLabDate("2569-11-02"), "2026-11-02");
  assert.equal(context.normalizeLabDate("13/45/2026"), "");
  assert.equal(context.normalizeLabDate("2 พ.ย. 69"), "");
}

function loadBpContext(extra) {
  const ctx = Object.assign({ console, Logger: { log() {} } }, extra || {});
  load("HealthRules.js", ctx);
  load("BloodPressure.js", ctx);
  load("Exercise.js", ctx);
  load("Appointments.js", ctx);
  return ctx;
}

function validateFlexNode(node, pathLabel) {
  assert.equal(Object.prototype.hasOwnProperty.call(node, "children"), false, pathLabel + " must not have children");
  if (node.type === "box") {
    assert.ok(Array.isArray(node.contents) && node.contents.length > 0, "Box at " + pathLabel + " needs non-empty contents");
    node.contents.forEach((c, i) => validateFlexNode(c, pathLabel + ".contents[" + i + "]"));
  }
  if (node.type === "text") assert.ok(String(node.text).length > 0, "empty text at " + pathLabel);
}

function testParseBloodPressureText() {
  const ctx = loadBpContext();
  const p = t => {
    const r = ctx.parseBloodPressureText(t);
    return r ? JSON.parse(JSON.stringify(r)) : null;
  };

  assert.deepEqual(p("ความดัน 135/85 ชีพจร 72"), { systolic: 135, diastolic: 85, pulse: 72, period: "" });
  assert.deepEqual(p("BP 135/85 72"), { systolic: 135, diastolic: 85, pulse: 72, period: "" });
  assert.deepEqual(p("135/85/72"), { systolic: 135, diastolic: 85, pulse: 72, period: "" });
  assert.deepEqual(p("135/85 72"), { systolic: 135, diastolic: 85, pulse: 72, period: "" });
  assert.deepEqual(p("128 / 82"), { systolic: 128, diastolic: 82, pulse: 0, period: "" });
  assert.deepEqual(p("เช้านี้ 128/82"), { systolic: 128, diastolic: 82, pulse: 0, period: "morning" });
  assert.deepEqual(p("ความดันก่อนนอน 140/90 pulse 80"), { systolic: 140, diastolic: 90, pulse: 80, period: "evening" });
  assert.deepEqual(p("ความดัน 120/80 mmHg"), { systolic: 120, diastolic: 80, pulse: 0, period: "" });

  // Not blood pressure (left for the AI classifier)
  assert.equal(p("ข้าวผัด 1/2 จาน"), null);
  assert.equal(p("วันที่ 12/11 กินส้มตำ"), null);
  assert.equal(p("นัดหมอ 15/12/2569"), null);
  assert.equal(p("กินข้าวมันไก่ 450 kcal"), null);
  assert.equal(p("ความดัน 80/120"), null, "systolic must exceed diastolic");
  assert.equal(p("ความดัน 300/90"), null, "out of range");
  assert.equal(p("ความดัน 135/85 ชีพจร 300"), null, "pulse out of range");
}

function testValidateAndSummarizeBloodPressure() {
  const ctx = loadBpContext();
  assert.equal(ctx.validateBloodPressure("135", "85", "").ok, true);
  assert.equal(ctx.validateBloodPressure(135, 85, "").reading.pulse, 0);
  assert.equal(ctx.validateBloodPressure(85, 135).ok, false);
  assert.equal(ctx.validateBloodPressure("", 80).ok, false);

  // 07:30 Thai time = 00:30 UTC; 20:00 Thai = 13:00 UTC; 14:00 Thai = 07:00 UTC
  assert.equal(ctx.inferBloodPressurePeriod(new Date("2026-11-08T00:30:00Z")), "morning");
  assert.equal(ctx.inferBloodPressurePeriod(new Date("2026-11-08T13:00:00Z")), "evening");
  assert.equal(ctx.inferBloodPressurePeriod(new Date("2026-11-08T07:00:00Z")), "other");
  assert.equal(ctx.normalizeBloodPressurePeriod("EVENING", new Date()), "evening");
  assert.equal(ctx.normalizeBloodPressurePeriod("xx", new Date("2026-11-08T00:30:00Z")), "morning");

  const now = Date.parse("2026-11-08T12:00:00Z");
  const day = 86400000;
  const readings = [
    { systolic: 150, diastolic: 95, pulse: 80, period: "morning", time: now - 10 * day }, // outside 7 days
    { systolic: 140, diastolic: 88, pulse: 76, period: "morning", time: now - 3 * day },
    { systolic: 132, diastolic: 84, pulse: 0, period: "evening", time: now - 2 * day },
    { systolic: 136, diastolic: 86, pulse: 70, period: "morning", time: now - 1 * day }
  ];
  const sum = JSON.parse(JSON.stringify(ctx.summarizeBloodPressure(readings.slice().reverse(), now)));
  assert.equal(sum.latest.systolic, 136);
  assert.equal(sum.previous.systolic, 132);
  assert.equal(sum.avg7.count, 3);
  assert.equal(sum.avg7.systolic, 136);
  assert.equal(sum.avg7.diastolic, 86);
  assert.equal(sum.avg7.pulse, 73, "pulse average ignores missing pulse");
  assert.equal(sum.avg7.aboveHomeThreshold, true);
  assert.equal(sum.morningAvg7.count, 2);
  assert.equal(sum.eveningAvg7.systolic, 132);
  assert.equal(ctx.summarizeBloodPressure([], now).avg7, null);
}

function testLogBloodPressureWritesRowUnderLock() {
  let lockHeld = false;
  let appended = null;
  const sheet = {
    getLastColumn: () => 12,
    getRange: () => ({ getValues: () => [ctxHeaders] }),
    appendRow(row) {
      assert.equal(lockHeld, true, "row must be written while holding the lock");
      appended = row;
    }
  };
  const ctx = loadBpContext({
    LockService: { getScriptLock: () => ({ waitLock() { lockHeld = true; }, releaseLock() { lockHeld = false; } }) },
    Utilities: { formatDate: () => "08 Nov" }
  });
  load("Db.js", ctx);
  const ctxHeaders = ctx.BLOOD_PRESSURE_HEADERS;
  ctx.getSpreadsheet = () => ({ getSheetByName: () => sheet });
  ctx.updateDatabaseSchema = () => {};

  const saved = ctx.logBloodPressure("\"U1\"", { systolic: "182", diastolic: 100, pulse: 88, period: "evening", arm: "left", source: "text" });
  assert.equal(lockHeld, false);
  const row = Object.fromEntries(ctxHeaders.map((h, i) => [h, appended[i]]));
  assert.equal(row.line_user_id, "U1");
  assert.equal(row.systolic, 182);
  assert.equal(row.diastolic, 100);
  assert.equal(row.pulse, 88);
  assert.equal(row.period, "evening");
  assert.equal(row.arm, "left");
  assert.equal(row.source, "text");
  assert.equal(saved.key === undefined, true);
  assert.equal(saved.isCrisis, true);
  assert.equal(saved.level, "danger");

  assert.throws(() => ctx.logBloodPressure("U1", { systolic: 80, diastolic: 120 }), /มากกว่า/);
  assert.throws(() => ctx.logBloodPressure("", { systolic: 120, diastolic: 80 }));

  // Nutrition: a high 7-day home average lowers the sodium target
  const t = ctx.getNutritionTargets({ health_conditions: "" }, null, 2000,
    { avg7: { count: 3, aboveHomeThreshold: true } });
  assert.equal(t.sodium, 1500);
  assert.equal(t.sodiumSource, "bp_trend");
  assert.equal(ctx.getNutritionTargets({ health_conditions: "" }, null, 2000,
    { avg7: { count: 2, aboveHomeThreshold: true } }).sodium, 2000, "needs at least 3 readings");
}

function testBloodPressureTextAndPostbackRouting() {
  const { context, calls } = createControllerContext({});
  load("HealthRules.js", context);
  load("BloodPressure.js", context);
  let aiCalls = 0;
  const logged = [];
  const sent = [];
  const cache = {};
  context.analyzeUserInput = () => { aiCalls++; return { type: "blood_pressure", systolic: 145, diastolic: 92, pulse: 0, period: "morning" }; };
  context.logBloodPressure = (uid, data) => {
    logged.push(data);
    return Object.assign({ level: "high", label: "x", isCrisis: false }, data);
  };
  context.getBloodPressureOverview = () => ({ avg7: null, previous: null });
  context.sendFlexBloodPressureLog = (...args) => sent.push(args);
  context.CacheService = { getScriptCache: () => ({ get: k => cache[k] || null, put: (k, v) => { cache[k] = v; }, remove: k => { delete cache[k]; } }) };

  context.handleTextMessage("U1", "ความดัน 135/85 ชีพจร 72", "rt1");
  assert.equal(aiCalls, 0, "regex fast path must not call Gemini");
  assert.equal(logged[0].systolic, 135);
  assert.equal(logged[0].source, "text");
  assert.equal(sent.length, 1);

  context.handleTextMessage("U1", "ความดันเช้านี้ตัวบน 145 ตัวล่าง 92", "rt2");
  assert.equal(aiCalls, 1);
  assert.equal(logged[1].systolic, 145);
  assert.equal(logged[1].period, "morning");
  assert.equal(logged[1].source, "text_ai");
  assert.equal(calls.food.length, 0, "BP must not be logged as food");

  cache["pending_bp_tok1"] = JSON.stringify({ systolic: 128, diastolic: 82, pulse: 70 });
  context.handlePostbackEvent("U1", "action=approve_bp&token=tok1", "rt3");
  assert.equal(logged[2].systolic, 128);
  assert.equal(logged[2].source, "image_scan");
  assert.equal(cache["pending_bp_tok1"], undefined, "token is single-use");

  // Blood test approval passes a data object (regression: positional args saved zeros)
  let btArgs = null;
  context.logBloodTest = (...args) => { btArgs = args; };
  cache["pending_bt_tok2"] = JSON.stringify({ image_type: "blood_test", sugar: 104, ldl: 140, test_date: "02/11/2569" });
  context.handlePostbackEvent("U1", "action=approve_blood_test&token=tok2", "rt4");
  assert.equal(btArgs.length, 2);
  assert.equal(btArgs[1].sugar, 104);
  assert.equal(btArgs[1].ldl, 140);
  assert.equal(btArgs[1].test_date, "2026-11-02");
  assert.equal(btArgs[1].source, "image_scan");
}

function testBloodPressureFlexSchema() {
  const ctx = loadBpContext({ PropertiesService: { getScriptProperties: () => ({ getProperty: () => "LIFF_123" }) } });
  load("LineBot.js", ctx);
  const reading = Object.assign({ systolic: 185, diastolic: 112, pulse: 90, period: "morning" }, ctx.classifyBloodPressure(185, 112));
  const overview = {
    previous: { systolic: 150, diastolic: 95 },
    avg7: { systolic: 150, diastolic: 96, count: 4, aboveHomeThreshold: true }
  };
  const msg = ctx.buildBloodPressureLogFlex("U1", reading, overview);
  assert.equal(msg.type, "flex");
  ["header", "body", "footer"].forEach(k => validateFlexNode(msg.contents[k], k));
  const flat = JSON.stringify(msg);
  assert.match(flat, /185\/112/);
  assert.match(flat, /1669/, "crisis advice must be shown");
  assert.match(flat, /page=health/);

  const confirm = ctx.buildBloodPressureConfirmFlex({ systolic: 128, diastolic: 82, pulse: 0 }, "tok");
  ["header", "body", "footer"].forEach(k => validateFlexNode(confirm.contents[k], k));
  assert.match(JSON.stringify(confirm), /action=approve_bp&token=tok/);
  assert.equal(ctx.getLiffPageUrl("U1", "health"), "https://liff.line.me/LIFF_123?userId=U1&page=health");
}

function testLabUnitConversion() {
  const ctx = loadBpContext();
  const c = (k, v, u) => JSON.parse(JSON.stringify(ctx.convertLabUnit(k, v, u)));
  assert.deepEqual(c("sugar", 5.6), { value: 101, converted: true, fromUnit: "mmol/L" });
  assert.deepEqual(c("sugar", 98), { value: 98, converted: false, fromUnit: "" });
  assert.equal(c("sugar", 98, "mmol/L").value, 1766, "explicit unit wins over magnitude");
  assert.equal(c("sugar", 5.6, "mg/dL").converted, false, "explicit conventional unit is kept");
  assert.equal(c("ldl", 3.4).value, 131);
  assert.equal(c("triglycerides", 1.7).value, 151);
  assert.equal(c("creatinine", 84).value, 0.95);
  assert.equal(c("creatinine", 84, "umol/L").value, 0.95);
  assert.equal(c("uric_acid", 420).value, 7.1);
  assert.equal(c("hemoglobin", 140).value, 14);
  assert.equal(c("hba1c", 48).value, 6.5);
  assert.equal(c("platelets", 250000).value, 250);
  assert.equal(c("egfr", 88).converted, false, "no conversion defined");

  const range = k => JSON.parse(JSON.stringify(ctx.getLabNormalRange(k, { gender: "female" })));
  assert.deepEqual(range("ldl"), { min: null, max: 130 });
  assert.deepEqual(range("hdl"), { min: 50, max: null });
  assert.deepEqual(range("potassium"), { min: 3.5, max: 5.1 });
}

function testOcrConvertsSiUnits() {
  const { context } = createControllerContext({});
  context.sanitizeUserId = id => String(id || "");
  context.parseFoodImage = () => ({
    image_type: "blood_test", sugar: 5.4, creatinine: 88, ldl: 140, units: { ldl: "mg/dL" }, test_date: "2026-11-02"
  });
  const r = context.analyzeBloodTestImage("U1", "QUJD", "image/jpeg");
  assert.equal(r.ok, true);
  assert.equal(r.data.sugar, 97);
  assert.equal(r.data.creatinine, 1);
  assert.equal(r.data.ldl, 140);
  assert.deepEqual([...r.conversions.map(c => c.key)], ["sugar", "creatinine"]);
}

function createBloodTestSheet(headers, rows) {
  const data = [headers.slice()].concat(rows.map(r => r.slice()));
  return {
    data,
    getLastColumn: () => headers.length,
    getLastRow: () => data.length,
    getDataRange: () => ({ getValues: () => data.map(r => r.slice()) }),
    getRange: (row, col, numRows, numCols) => ({
      getValues: () => data.slice(row - 1, row - 1 + numRows).map(r => r.slice(col - 1, col - 1 + numCols)),
      getValue: () => data[row - 1][col - 1],
      setValues: values => { data[row - 1] = values[0].slice(); },
      setValue: value => { data[row - 1][col - 1] = value; }
    }),
    appendRow: row => data.push(row.slice()),
    deleteRow: row => data.splice(row - 1, 1)
  };
}

function testBloodTestHistoryEditAndBlankCells() {
  const ctx = loadBpContext({
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    Utilities: {
      formatDate: (d, tz, fmt) => {
        const t = new Date(d.getTime() + 7 * 3600000);
        const y = t.getUTCFullYear(), m = String(t.getUTCMonth() + 1).padStart(2, "0"), day = String(t.getUTCDate()).padStart(2, "0");
        return fmt === "yyyy-MM-dd" ? `${y}-${m}-${day}` : `${day}/${m}/${y}`;
      }
    }
  });
  load("Db.js", ctx);
  const headers = ["timestamp", "line_user_id", "sugar", "ldl", "hdl", "test_date", "source", "fasting_hours", "notes"];
  const sheet = createBloodTestSheet(headers, [
    // Logged later but the report date is older (Sheets returns a Date for the date cell)
    [new Date("2026-11-05T03:00:00Z"), "U1", 120, 160, 0, new Date("2026-03-01T00:00:00+07:00"), "manual", "", ""],
    [new Date("2026-11-01T03:00:00Z"), "U1", 98, 0, 52, "2026-10-20", "manual", "", ""],
    [new Date("2026-11-02T03:00:00Z"), "U2", 140, 190, 30, "2026-10-25", "manual", "", ""],
    [new Date("2026-11-03T03:00:00Z"), "U1", 0, 0, 0, "", "manual", "", "empty row"]
  ]);
  ctx.getSpreadsheet = () => ({ getSheetByName: () => sheet });
  ctx.updateDatabaseSchema = () => {};

  const history = ctx.getBloodTestHistory("U1");
  assert.equal(history.length, 2, "other users and rows without lab values are excluded");
  assert.equal(history[0].testDate, "2026-03-01", "Date cells come back as YYYY-MM-DD strings");
  assert.equal(history[1].testDate, "2026-10-20");
  assert.equal(ctx.getLatestBloodTest("U1").sugar, 98, "latest = newest report date, not newest log time");
  assert.equal(history[1].values.ldl, null, "0 in the sheet means not measured");
  assert.equal(history[1].values.hdl, 52);

  // New rows keep unmeasured labs blank instead of 0
  ctx.logBloodTest("U1", { sugar: "101", ldl: "", hdl: 0, test_date: "05/11/2569" });
  const appended = sheet.data[sheet.data.length - 1];
  assert.equal(appended[headers.indexOf("sugar")], 101);
  assert.equal(appended[headers.indexOf("ldl")], "");
  assert.equal(appended[headers.indexOf("hdl")], "");
  assert.equal(appended[headers.indexOf("test_date")], "'2026-11-05", "written as a text cell so Sheets does not turn it into a date");
  assert.equal(ctx.getBloodTestHistory("U1").filter(r => r.sugar === 101)[0].testDate, "2026-11-05", "read back without the apostrophe");

  // Update keeps the original timestamp and enforces ownership
  const originalTs = sheet.data[2][0];
  ctx.updateBloodTest("U1", 3, { sugar: 95, hdl: 55, test_date: "2026-10-20", notes: "แก้ไข" });
  assert.equal(sheet.data[2][headers.indexOf("sugar")], 95);
  assert.equal(sheet.data[2][headers.indexOf("ldl")], "");
  assert.equal(sheet.data[2][headers.indexOf("notes")], "แก้ไข");
  assert.equal(sheet.data[2][0], originalTs);
  assert.throws(() => ctx.updateBloodTest("U1", 4, { sugar: 90 }), /Unauthorized/);
  assert.throws(() => ctx.updateBloodTest("U1", 99, { sugar: 90 }));

  assert.equal(ctx.deleteBloodTest("U1", 3), true);
  assert.throws(() => ctx.deleteBloodTest("U1", 3), /Unauthorized/, "row 3 now belongs to U2");
}

function testExerciseParseAndEstimate() {
  const ctx = loadBpContext();
  const p = t => {
    const r = ctx.parseExerciseText(t);
    return r ? JSON.parse(JSON.stringify(r)) : null;
  };

  const run = p("วิ่ง 5 กม. 30 นาที");
  assert.equal(run.activityKey, "running");
  assert.equal(run.minutes, 30);
  assert.equal(run.distanceKm, 5);
  assert.equal(p("เดิน 40 นาที").activityKey, "walking");
  const squat = p("สควอท 3x12 40kg");
  assert.equal(squat.type, "strength");
  assert.equal(squat.sets, 3);
  assert.equal(squat.reps, 36);
  assert.equal(squat.weightKg, 40);
  assert.equal(p("ปั่นจักรยาน 20 กม. 1 ชม. 15 นาที").minutes, 75);
  assert.equal(p("วันนี้ว่ายน้ำ 45 นาที หนัก").intensity, "vigorous");
  assert.equal(p("โยคะ 1 ชม.").minutes, 60);
  assert.equal(p("วิดพื้น 30 ครั้ง").reps, 30);
  assert.equal(p("running 5 km").distanceKm, 5);

  // Not exercise logs: left for food/BP/AI handling
  assert.equal(p("กินข้าวมันไก่ 450 kcal"), null);
  assert.equal(p("เดินทางไปทำงาน"), null);
  assert.equal(p("ข้าวผัด 2 จาน"), null);
  assert.equal(p("ความดัน 135/85"), null);
  assert.equal(p("วิ่ง"), null, "needs a duration, distance, sets or reps");
  assert.equal(p("วิ่ง 99999 นาที"), null);

  // MET x kg x hours
  const e = o => JSON.parse(JSON.stringify(ctx.estimateExerciseCalories(o)));
  assert.equal(e({ name: "เดิน", minutes: 60, weightKg: 70 }).kcal, 266, "3.8 MET x 70 kg x 1 h");
  assert.equal(e({ name: "วิ่ง", minutes: 30, distanceKm: 5, weightKg: 72 }).met, 9.8, "pace 10 km/h");
  assert.equal(e({ name: "วิ่ง", minutes: 30, weightKg: 70 }).met, 8.3);
  assert.equal(e({ name: "วิ่ง", minutes: 30, weightKg: 70, intensity: "light" }).met, 6.2);
  const distOnly = e({ name: "วิ่ง", distanceKm: 4, weightKg: 70 });
  assert.equal(distOnly.minutes, 30, "4 km at a typical 8 km/h");
  assert.equal(distOnly.minutesEstimated, true);
  assert.equal(e({ name: "สควอท", sets: 3, weightKg: 70 }).minutes, 6);
  assert.equal(e({ name: "วิดพื้น", reps: 50, weightKg: 70 }).minutes, 5);
  assert.equal(e({ name: "กิจกรรมแปลก ๆ", minutes: 60, weightKg: 70 }).met, 4.3, "unknown activity -> generic MET");
  assert.equal(e({ name: "เดิน", minutes: 60 }).defaultWeightUsed, true);
  assert.equal(e({ name: "ฉัน", activityKey: "yoga", minutes: 60, weightKg: 60 }).kcal, 150);
  assert.equal(e({ name: "x", minutes: 0, weightKg: 70 }).kcal, 0);
  assert.equal(ctx.exerciseIntensityOfMet(2.5), "light");
  assert.equal(ctx.exerciseIntensityOfMet(4.3), "moderate");
  assert.equal(ctx.exerciseIntensityOfMet(8.3), "vigorous");
}

function testSummarizeExercise() {
  const ctx = loadBpContext();
  const DAY = 86400000;
  // Wednesday 2026-11-11 12:00 Thai time
  const now = Date.parse("2026-11-11T05:00:00Z");
  const at = (daysAgo, hourTh) => Date.parse("2026-11-11T00:00:00Z") - daysAgo * DAY + (hourTh - 7) * 3600000;
  const logs = [
    { name: "วิ่ง", time: at(0, 7), calories: 300, duration: 30, met: 9.8, distance: 5 },          // Wed: vigorous 30 -> 60 equiv
    { name: "สควอท", time: at(1, 18), calories: 120, duration: 0, reps: 36, type: "strength", met: 3.5, sets: 3, weight: 40 },
    { name: "เดิน", time: at(2, 8), calories: 130, duration: 40, met: 4.3 },                        // Mon: moderate 40
    { name: "โยคะ", time: at(3, 9), calories: 80, duration: 45, type: "flexibility", met: 2.5 },   // Sun (last week)
    { name: "วิ่ง", time: at(8, 7), calories: 260, duration: 25, met: 8.3, distance: 7.5 },        // earlier: PR distance
    { name: "สควอท", time: at(9, 18), calories: 100, duration: 0, reps: 30, type: "strength", met: 3.5, weight: 50 },
    { name: "อนาคต", time: now + DAY, calories: 100, duration: 30 },                                // ignored
    { name: "ไม่มีข้อมูล", time: at(0, 9), calories: 0, duration: 0, reps: 0 }                       // ignored
  ];
  const st = JSON.parse(JSON.stringify(ctx.summarizeExercise(logs, now)));

  assert.equal(st.weekMinutes, 74, "Mon-Wed only: 30 + 3.6 (36 reps) + 40");
  assert.equal(st.weekEquivMinutes, 104, "vigorous counts double, light not at all: 60 + 4 + 40");
  assert.equal(st.goalPercent, 69);
  assert.equal(st.goalReached, false);
  assert.equal(st.activeDays, 3);
  assert.equal(st.strengthDays, 1);
  assert.equal(st.streak, 4, "Wed, Tue, Mon, Sun");
  assert.equal(st.weekCalories, 550);
  assert.equal(st.last7.length, 7);
  assert.equal(st.last7[6].isToday, true);
  assert.equal(st.last7[6].cardio, 30);
  assert.equal(st.last7[5].strength, 4);
  assert.equal(st.records.longestDistance.km, 7.5);
  assert.equal(st.records.longestSession.minutes, 45);
  assert.equal(st.records.topLifts[0].kg, 50);
  assert.equal(st.records.topLifts[0].name, "สควอท", "heaviest lift per exercise name");
  assert.equal(st.records.topLifts.length, 1);

  // Streak survives a day without a log yet today, but breaks after a gap
  const noToday = logs.filter(l => l.time < at(0, 0) && l.time > at(3.5, 0));
  assert.equal(ctx.summarizeExercise(noToday, now).streak, 3);
  assert.equal(ctx.summarizeExercise([logs[4]], now).streak, 0);
  assert.equal(ctx.summarizeExercise([], now).weekMinutes, 0);

  const reached = ctx.summarizeExercise([{ name: "วิ่ง", time: now - 1000, calories: 900, duration: 80, met: 9.8 }], now);
  assert.equal(reached.goalReached, true);
  assert.equal(reached.goalPercent, 100);
}

function testLogExerciseStoresDetailColumns() {
  let appended = null;
  const ctx = loadBpContext({
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) }
  });
  load("Db.js", ctx);
  const headers = ["timestamp", "line_user_id", "exercise_name", "calories_burned", "duration_minutes", "reps", "source", "photo_url"].concat(ctx.EXERCISE_EXTRA_HEADERS);
  const sheet = {
    getLastColumn: () => headers.length,
    getRange: () => ({ getValues: () => [headers] }),
    appendRow: row => { appended = Object.fromEntries(headers.map((h, i) => [h, row[i]])); }
  };
  ctx.getSpreadsheet = () => ({ getSheetByName: () => sheet });
  ctx.updateDatabaseSchema = () => {};

  ctx.logExercise("U1", "วิ่ง", 350, 30, 0, "manual", "", { intensity: "vigorous", distance_km: "5", avg_heart_rate: 150, weight_kg: 0, rpe: 99 });
  assert.equal(appended.exercise_type, "cardio");
  assert.equal(appended.intensity, "vigorous");
  assert.equal(appended.distance_km, 5);
  assert.equal(appended.avg_heart_rate, 150);
  assert.equal(appended.weight_kg, "", "0 stays blank");
  assert.equal(appended.rpe, "", "out of range stays blank");
  assert.ok(appended.met > 0, "MET is filled from the detected activity");

  // Legacy callers (no extra) still work and get type/MET from the name
  ctx.logExercise("U1", "สควอท", 100, 0, 40, "routine");
  assert.equal(appended.exercise_type, "strength");
  assert.equal(appended.reps, 40);

  // exerciseList/history round trip
  ctx.getSheetDataAsJson = () => [Object.assign({ _rowIndex: 2, line_user_id: "U1", timestamp: new Date("2026-11-10T03:00:00Z") }, {
    exercise_name: "วิ่ง", calories_burned: 350, duration_minutes: 30, reps: "", exercise_type: "cardio", met: 9.8, distance_km: 5, sets: "", weight_kg: ""
  })];
  const history = ctx.getExerciseHistory("U1");
  assert.equal(history.length, 1);
  assert.equal(history[0].distance, 5);
  assert.equal(history[0].met, 9.8);
}

function testExerciseTextRouting() {
  const { context, calls } = createControllerContext({});
  const logged = [];
  const sent = [];
  let aiCalls = 0;
  context.analyzeUserInput = () => {
    aiCalls++;
    return { type: "exercise", name: "ยกเวท", duration: 40, reps: 0, calories: 999, intensity: "vigorous" };
  };
  context.getUser = () => ({ line_user_id: "U1", current_weight: 80 });
  context.getLatestWeight = () => 72;
  context.logExercise = (...args) => logged.push(args);
  context.sendFlexExerciseLog = (...args) => sent.push(args);

  context.handleTextMessage("U1", "วิ่ง 5 กม. 30 นาที", "rt1");
  assert.equal(aiCalls, 0, "regex fast path must not call Gemini");
  assert.equal(logged.length, 1);
  assert.equal(logged[0][1], "วิ่ง");
  assert.equal(logged[0][2], 353, "9.8 MET x latest weight 72 kg x 0.5 h");
  assert.equal(logged[0][3], 30);
  assert.equal(logged[0][7].distance_km, 5);
  assert.equal(logged[0][7].exercise_type, "cardio");
  assert.equal(sent[0][1].distanceKm, 5);
  assert.equal(calls.food.length, 0);

  context.handleTextMessage("U1", "วันนี้ไปยกเวทหนักมาเลย", "rt2");
  assert.equal(aiCalls, 1);
  assert.notEqual(logged[1][2], 999, "MET estimate replaces the AI's guess when minutes are known");
  assert.equal(logged[1][7].intensity, "vigorous");

  // Reply text shows details and weekly progress
  const ctx2 = loadBpContext({ PropertiesService: { getScriptProperties: () => ({ getProperty: () => "LIFF_1" }) }, Logger: { log() {} } });
  load("LineBot.js", ctx2);
  let message = null;
  ctx2.sendLineMessage = (u, t, m) => { message = Array.isArray(m) ? m[0] : m; return true; };
  ctx2.sendFlexExerciseLog("U1", { name: "วิ่ง", calories: 353, duration: 30, reps: 0, distanceKm: 5, intensity: "vigorous", estimatedWeight: false },
    { nutrition: { consumed: 1000, burned: 353, net: 647, target: 1800 },
      exerciseStats: { weekEquivMinutes: 100, goalMinutes: 150, goalPercent: 67, goalReached: false, strengthDays: 1, strengthGoal: 2, activeDays: 3, streak: 3 } }, "rt");
  assert.match(message.text, /ระยะทาง: 5 กม\./);
  assert.match(message.text, /ความเร็วเฉลี่ย: 10\.0/);
  assert.match(message.text, /100\/150 นาที \(67%\)/);
  assert.match(message.text, /ต่อเนื่อง 3 วัน/);
}

function testClientExerciseScriptMatchesServer() {
  const server = load("Exercise.js", { console });
  const client = vm.createContext({});
  vm.runInContext(server.getClientExerciseScript(), client);
  const args = { name: "วิ่ง", minutes: 30, distanceKm: 5, weightKg: 72 };
  assert.deepEqual(
    JSON.parse(JSON.stringify(client.estimateExerciseCalories(args))),
    JSON.parse(JSON.stringify(server.estimateExerciseCalories(args)))
  );
  assert.equal(client.detectExerciseActivity("ปั่นจักรยาน").key, "cycling");
  const now = Date.now();
  assert.equal(client.summarizeExercise([{ name: "วิ่ง", time: now - 60000, calories: 100, duration: 20, met: 9.8 }], now).streak, 1);
  assert.ok(!/<\/script/i.test(server.getClientExerciseScript()));
}

function testDarkThemeOverridesSurfaceTokens() {
  const css = fs.readFileSync(path.join(root, "Styles.html"), "utf8");
  const dark = css.slice(css.indexOf("@media (prefers-color-scheme: dark)"));
  const mustOverride = [
    "--page-bg", "--card-bg", "--card-border", "--surface-soft", "--surface-hover", "--border-subtle",
    "--text-primary", "--text-secondary", "--accent-text",
    "--level-ok", "--level-ok-bg", "--level-warn", "--level-warn-bg",
    "--level-high", "--level-high-bg", "--level-danger", "--level-danger-bg", "--level-none", "--level-none-bg"
  ];
  mustOverride.forEach(token => {
    const count = (dark.match(new RegExp(token + "\\s*:", "g")) || []).length;
    assert.ok(count >= 2, token + " must be set for both the media query and data-theme=dark");
  });

  // Surfaces must come from tokens, not light-only literals
  const body = css.slice(0, css.indexOf("Dark mode:"));
  const literal = body.split("\n").filter(line =>
    !/^\s*--[a-z-]+:/.test(line) &&
    !/ocr-banner/.test(line) &&
    /background(-color)?:\s*(#fff|#ffffff|#f8fafc|#f4f6fa)\b/i.test(line));
  assert.deepEqual(literal, [], "use var(--card-bg)/var(--surface-soft)/var(--page-bg) instead of light-only literals");
}

function testComputeWeeklySummaryAndAdvice() {
  const ctx = loadBpContext();
  load("WeeklySummary.js", ctx);
  const DAY = 86400000;
  // Sunday 2026-11-08 20:00 Thai time; the week is Mon 2 Nov - Sun 8 Nov
  const now = Date.parse("2026-11-08T13:00:00Z");
  const at = (daysAgo, hourTh) => Date.parse("2026-11-08T00:00:00Z") - daysAgo * DAY + (hourTh - 7) * 3600000;

  const exerciseStats = ctx.summarizeExercise([
    { name: "วิ่ง", time: at(0, 7), calories: 300, duration: 30, met: 9.8 },
    { name: "สควอท", time: at(2, 18), calories: 120, duration: 0, reps: 36, type: "strength", met: 3.5 }
  ], now);
  const summary = ctx.computeWeeklySummary({
    nowMs: now,
    weights: [
      { time: at(9, 7), weight: 73.0 },     // before the week
      { time: at(3, 7), weight: 72.4 },
      { time: at(0, 7), weight: 72.1 }
    ],
    targetWeight: 68,
    bloodPressure: [
      { systolic: 150, diastolic: 92, pulse: 80, period: "morning", time: at(1, 8) },
      { systolic: 140, diastolic: 88, pulse: 76, period: "evening", time: at(2, 20) },
      { systolic: 128, diastolic: 80, pulse: 70, period: "morning", time: at(3, 8) },
      { systolic: 160, diastolic: 100, pulse: 90, period: "morning", time: at(9, 8) } // previous week
    ],
    exerciseStats,
    steps: [{ dayIndex: ctx.exerciseDayIndex(at(0, 12)), steps: 8000 }, { dayIndex: ctx.exerciseDayIndex(at(1, 12)), steps: 6000 }, { dayIndex: ctx.exerciseDayIndex(at(20, 12)), steps: 99999 }],
    foods: [
      { time: at(0, 8), calories: 800, sodium: 1200 }, { time: at(0, 19), calories: 1500, sodium: 1500 },  // 2300 kcal, 2700 mg
      { time: at(1, 12), calories: 1500, sodium: 900 },
      { time: at(2, 12), calories: 2500, sodium: 2400 },
      { time: at(10, 12), calories: 5000, sodium: 9000 }                                                    // previous week: ignored
    ],
    targets: { calories: 2000, sodium: 2000 }
  });
  const s = JSON.parse(JSON.stringify(summary));

  assert.equal(s.hasData, true);
  assert.equal(s.weight.latest, 72.1);
  assert.equal(s.weight.change, -0.9, "vs the last reading before the week");
  assert.equal(s.weight.comparedToPreviousWeek, true);
  assert.equal(s.weight.remaining, 4.1);
  assert.equal(s.bp.count, 3, "previous week excluded");
  assert.equal(s.bp.avgSystolic, 139);
  assert.equal(s.bp.avgDiastolic, 87);
  assert.equal(s.bp.aboveThreshold, true);
  assert.equal(s.bp.overCount, 2);
  assert.equal(s.bp.morning.count, 2);
  assert.equal(s.bp.evening.systolic, 140);
  assert.equal(s.bp.previous.systolic, 160);
  assert.equal(s.exercise.activeDays, 2);
  assert.equal(s.exercise.stepsAvg, 7000, "only this week's step days");
  assert.equal(s.exercise.strengthDays, 1);
  assert.equal(s.food.daysLogged, 3, "previous week excluded");
  assert.equal(s.food.avgCalories, 2100);
  assert.equal(s.food.daysOverCalories, 2);
  assert.equal(s.food.daysOverSodium, 2);

  const advice = ctx.buildWeeklyAdvice(s);
  assert.ok(advice.length >= 1 && advice.length <= 2);
  assert.match(advice[0], /ความดัน/, "blood pressure is the first priority");
  assert.ok(advice.every(t => !/ยา|วินิจฉัยว่า/.test(t)), "no medication or diagnosis wording");

  // Quiet weeks and good weeks
  const empty = ctx.computeWeeklySummary({ nowMs: now, weights: [], bloodPressure: [], exerciseStats: ctx.summarizeExercise([], now), steps: [], foods: [], targets: {} });
  assert.equal(empty.hasData, false);
  assert.match(ctx.buildWeeklyAdvice(empty)[0], /ยังไม่ได้บันทึกการออกกำลังกาย/);
  const great = { bp: { aboveThreshold: false }, exercise: { goalReached: true, strengthDays: 2, strengthGoal: 2 }, food: { daysOverSodium: 0, daysOverCalories: 0 }, weight: null };
  assert.match(ctx.buildWeeklyAdvice(great)[0], /ทำได้ดีมาก/);

  // Flex carousel: valid structure, only sections with data, AI/rule advice last
  const flex = ctx.buildWeeklySummaryFlex(s, { home: "https://liff.line.me/x", health: "https://liff.line.me/x?page=health", exercise: "https://liff.line.me/x?page=exercise" }, advice);
  assert.equal(flex.type, "flex");
  assert.equal(flex.contents.type, "carousel");
  assert.equal(flex.contents.contents.length, 5, "weight, bp, exercise, food, advice");
  flex.contents.contents.forEach((bubble, i) => {
    ["header", "body"].forEach(part => validateFlexNode(bubble[part], "bubble" + i + "." + part));
    if (bubble.footer) validateFlexNode(bubble.footer, "bubble" + i + ".footer");
  });
  const flat = JSON.stringify(flex);
  assert.match(flat, /139\/87/);
  assert.match(flat, /ไม่ใช่การวินิจฉัย/);
  assert.match(flat, /page=health/);
  const onlyWeight = ctx.buildWeeklySummaryFlex(Object.assign({}, s, { bp: null, exercise: null, food: null }), {}, ["ok"]);
  assert.equal(onlyWeight.contents.contents.length, 2);
}

function testSendWeeklySummariesRespectsOptOutAndSkipsEmptyWeeks() {
  const ctx = loadBpContext({ ScriptApp: {}, PropertiesService: { getScriptProperties: () => ({ getProperty: () => "LIFF_1" }) } });
  load("WeeklySummary.js", ctx);
  const pushed = [];
  const errors = [];
  ctx.getSheetDataAsJson = () => [
    { line_user_id: "U_on", weekly_summary: "" },
    { line_user_id: "U_off", weekly_summary: "off" },
    { line_user_id: "U_quiet", weekly_summary: "on" },
    { line_user_id: "U_boom", weekly_summary: "on" },
    { line_user_id: "unknown", weekly_summary: "on" }
  ];
  ctx.sanitizeUserId = id => String(id || "");
  ctx.buildWeeklySummary = id => {
    if (id === "U_boom") throw new Error("sheet error");
    return id === "U_quiet" ? { hasData: false } : {
      hasData: true, weekLabel: "2 พ.ย. - 8 พ.ย.", weight: { latest: 72, change: -0.5, comparedToPreviousWeek: true, count: 1, target: 0, remaining: null },
      bp: null, exercise: null, food: null
    };
  };
  ctx.generateWeeklyAdvice = () => { throw new Error("AI down"); };
  ctx.getLiffUrl = id => "https://liff.line.me/x?userId=" + id;
  ctx.getLiffPageUrl = (id, page) => "https://liff.line.me/x?userId=" + id + "&page=" + page;
  ctx.sendLineMessage = (id, token, msg) => { pushed.push({ id, token, msg }); return true; };
  ctx.logErrorToSheet = (type, id) => errors.push([type, id]);

  assert.equal(ctx.sendWeeklySummaries(), 1);
  assert.deepEqual(pushed.map(p => p.id), ["U_on"], "opt-out, quiet weeks and unknown ids are skipped");
  assert.equal(pushed[0].token, "", "scheduled messages are pushes, not replies");
  assert.equal(pushed[0].msg.contents.type, "carousel");
  assert.deepEqual(errors, [["weekly_summary", "U_boom"]], "one failing user must not stop the others");
  assert.match(JSON.stringify(pushed[0].msg), /สัปดาห์นี้ทำได้ดีมาก|ยังไม่ได้บันทึกการออกกำลังกาย/, "rule-based tip is the AI fallback");
}

function testNormalizeHealthImportItems() {
  const ctx = loadBpContext();
  load("HealthImport.js", ctx);
  const now = Date.parse("2026-11-08T13:00:00Z");
  const n = raw => JSON.parse(JSON.stringify(ctx.normalizeHealthImportItem(raw, { source: "hc" }, now)));

  const steps = n({ type: "StepsRecord", startTime: "2026-11-08T00:00:00+07:00", count: 8421 });
  assert.equal(steps.ok, true);
  assert.equal(steps.item.type, "steps");
  assert.equal(steps.item.steps, 8421);
  assert.equal(steps.item.source, "hc");

  const run = n({ type: "exercise", start: "2026-11-08T07:00:00+07:00", end: "2026-11-08T07:30:00+07:00", exercise_type: 56, distance_m: 5000, calories: 320, avg_heart_rate: 148, id: "abc" });
  assert.equal(run.item.name, "วิ่ง");
  assert.equal(run.item.minutes, 30);
  assert.equal(run.item.distanceKm, 5);
  assert.equal(run.item.calories, 320);
  assert.equal(run.item.externalId, "abc");
  assert.equal(n({ type: "workout", start: 1762560000, end: 1762561800, exercise_type: "STRENGTH_TRAINING" }).item.name, "STRENGTH TRAINING");
  assert.equal(ctx.detectExerciseActivity(n({ type: "workout", start: 1762560000, end: 1762561800, exercise_type: "STRENGTH_TRAINING" }).item.name).type, "strength");

  const bpItem = n({ type: "blood_pressure", time: "2026-11-08T08:00:00+07:00", sys: 128, dia: 82, pulse: 70 });
  assert.equal(bpItem.item.systolic, 128);
  assert.equal(bpItem.item.pulse, 70);
  assert.equal(n({ type: "weight", start: "2026-11-08T06:30:00+07:00", weight_kg: "72.46" }).item.weightKg, 72.5);

  // Rejections
  assert.equal(n(null).ok, false);
  assert.equal(n({ type: "sleep", start: "2026-11-08T00:00:00Z" }).ok, false);
  assert.equal(n({ type: "steps", count: 100 }).ok, false, "no start time");
  assert.equal(n({ type: "steps", start: "2026-11-08T00:00:00Z", count: 999999 }).ok, false);
  assert.equal(n({ type: "steps", start: "2027-01-01T00:00:00Z", count: 10 }).ok, false, "future");
  assert.equal(n({ type: "blood_pressure", start: "2026-11-08T08:00:00Z", systolic: 80, diastolic: 120 }).ok, false);
  assert.equal(n({ type: "weight", start: "2026-11-08T08:00:00Z", weight_kg: 5 }).ok, false);
  assert.equal(n({ type: "exercise", start: "2026-11-08T07:00:00Z", end: "2026-11-08T07:00:20Z" }).ok, false, "under a minute");

  // Keys: external ids win, otherwise the time range; steps are replaced per day, not keyed
  const key = o => ctx.healthImportKey(ctx.normalizeHealthImportItem(o, { source: "hc" }, now).item);
  assert.equal(key({ type: "weight", start: "2026-11-08T06:30:00+07:00", weight_kg: 72, id: "w1" }), "hc|weight|w1");
  assert.match(key({ type: "exercise", start: "2026-11-08T07:00:00+07:00", end: "2026-11-08T07:30:00+07:00" }), /^hc\|exercise\|\d+-\d+$/);
  assert.equal(key({ type: "steps", start: "2026-11-08T00:00:00+07:00", count: 5 }), null);
  assert.equal(ctx.healthSafeEqual_("abc", "abc"), true);
  assert.equal(ctx.healthSafeEqual_("abc", "abd"), false);
  assert.equal(ctx.healthSafeEqual_("abc", "abcd"), false);
  assert.equal(ctx.healthSafeEqual_("", ""), true);
}

function testImportHealthDataAuthDedupAndWrites() {
  const props = { HEALTH_IMPORT_TOKEN: "secret-token", HEALTH_IMPORT_USER_ID: "U1" };
  const ctx = loadBpContext({ PropertiesService: { getScriptProperties: () => ({ getProperty: k => props[k] || "" }) } });
  load("HealthImport.js", ctx);
  const calls = { exercise: [], bp: [], weight: [], steps: [], keys: [] };
  const known = {};
  ctx.sanitizeUserId = id => String(id || "");
  ctx.getUser = id => id === "U1" ? { line_user_id: "U1", current_weight: 80 } : null;
  ctx.getLatestWeight = () => 72;
  ctx.getImportedKeySet = () => Object.assign({}, known);
  ctx.recordImportedKeys = (id, entries) => { entries.forEach(e => { known[e.key] = true; calls.keys.push(e.key); }); };
  ctx.logExercise = (...args) => calls.exercise.push(args);
  ctx.logBloodPressure = (id, data) => calls.bp.push(data);
  ctx.logWeight = (...args) => calls.weight.push(args);
  ctx.upsertDailySteps = (...args) => calls.steps.push(args);
  const now = Date.parse("2026-11-08T13:00:00Z");

  const items = [
    { type: "steps", start: "2026-11-08T00:00:00+07:00", count: 3000 },
    { type: "steps", start: "2026-11-08T12:00:00+07:00", count: 5421 },
    { type: "exercise", start: "2026-11-08T07:00:00+07:00", end: "2026-11-08T07:30:00+07:00", exercise_type: 56, distance_km: 5, id: "run1" },
    { type: "blood_pressure", start: "2026-11-08T08:00:00+07:00", systolic: 128, diastolic: 82, id: "bp1" },
    { type: "weight", start: "2026-11-08T06:30:00+07:00", weight_kg: 72.1, id: "w1" },
    { type: "sleep", start: "2026-11-08T00:00:00+07:00" }
  ];

  assert.deepEqual(JSON.parse(JSON.stringify(ctx.importHealthData({ token: "wrong", items }, now))), { ok: false, error: "unauthorized" });
  assert.deepEqual(JSON.parse(JSON.stringify(ctx.importHealthData({ items }, now))), { ok: false, error: "unauthorized" });
  assert.equal(calls.exercise.length + calls.bp.length + calls.weight.length + calls.steps.length, 0, "nothing is written without the token");
  props.HEALTH_IMPORT_TOKEN = "";
  assert.equal(ctx.importHealthData({ token: "", items }, now).error, "unauthorized", "an unset token never matches an empty one");
  props.HEALTH_IMPORT_TOKEN = "secret-token";
  assert.equal(ctx.importHealthData({ token: "secret-token", user_id: "U9", items }, now).error, "unknown_user");
  assert.equal(ctx.importHealthData({ token: "secret-token", items: "nope" }, now).error, "items_must_be_an_array");
  assert.equal(ctx.importHealthData({ token: "secret-token", items: new Array(501).fill({}) }, now).error, "too_many_items");

  const r = JSON.parse(JSON.stringify(ctx.importHealthData({ token: "secret-token", source: "hc", items }, now)));
  assert.equal(r.ok, true);
  assert.deepEqual(r.imported, { steps_days: 1, exercise: 1, blood_pressure: 1, weight: 1 });
  assert.equal(r.errors.length, 1, "the sleep record is reported");
  assert.equal(r.errors[0].index, 5);
  assert.equal(calls.steps.length, 1);
  assert.equal(calls.steps[0][2], 8421, "steps from the same day are summed into one total");
  const ex = calls.exercise[0];
  assert.equal(ex[1], "วิ่ง");
  assert.equal(ex[3], 30);
  assert.equal(ex[5], "hc");
  assert.equal(ex[7].distance_km, 5);
  assert.equal(ex[7].timestamp.getTime(), Date.parse("2026-11-08T07:00:00+07:00"), "workout keeps its real start time");
  assert.ok(ex[2] > 0, "calories are estimated from MET and body weight when the app sends none");
  assert.equal(calls.bp[0].systolic, 128);
  assert.equal(calls.bp[0].source, "hc");
  assert.equal(calls.weight[0][1], 72.1);

  // Retrying the same payload creates no duplicates; steps are simply replaced
  const again = JSON.parse(JSON.stringify(ctx.importHealthData({ token: "secret-token", source: "hc", items }, now)));
  assert.equal(again.duplicates, 3);
  assert.deepEqual(again.imported, { steps_days: 1, exercise: 0, blood_pressure: 0, weight: 0 });
  assert.equal(calls.exercise.length, 1);
  assert.equal(calls.bp.length, 1);
  assert.equal(calls.weight.length, 1);
  assert.equal(calls.steps.length, 2);
}

function testDoPostRoutesHealthImport() {
  const { context } = createControllerContext({});
  load("HealthImport.js", context);
  let received = null;
  context.importHealthData = payload => { received = payload; return { ok: true, imported: {} }; };
  context.ContentService = {
    MimeType: { TEXT: "text", JSON: "json" },
    createTextOutput: text => ({ text, setMimeType(m) { this.mime = m; return this; } })
  };
  const out = context.doPost({ postData: { contents: JSON.stringify({ action: "health_import", token: "t", items: [] }) } });
  assert.equal(received.token, "t");
  assert.equal(out.mime, "json");
  assert.equal(JSON.parse(out.text).ok, true);

  // A LINE webhook body still goes the normal way
  received = null;
  context.doPost({ postData: { contents: JSON.stringify({ events: [] }) } });
  assert.equal(received, null);

  // Errors never leak details
  context.importHealthData = () => { throw new Error("secret detail"); };
  context.logErrorToSheet = () => {};
  const failed = context.doPost({ postData: { contents: JSON.stringify({ action: "health_import" }) } });
  assert.equal(JSON.parse(failed.text).error, "server_error");
  assert.ok(!/secret detail/.test(failed.text));
}

function testDbStepsImportLogAndWeightTimestamp() {
  const ctx = loadBpContext({
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    Utilities: { formatDate: (d, tz, fmt) => d.toISOString().slice(0, 10) }
  });
  load("Db.js", ctx);
  const sheets = {
    DailySteps: createBloodTestSheet(ctx.DAILY_STEPS_HEADERS, []),
    ImportLog: createBloodTestSheet(ctx.IMPORT_LOG_HEADERS, []),
    WeightLogs: createBloodTestSheet(["timestamp", "line_user_id", "weight"], [[new Date("2026-11-07T00:00:00Z"), "U1", 71]])
  };
  ctx.getSpreadsheet = () => ({ getSheetByName: name => sheets[name] });
  ctx.updateDatabaseSchema = () => {};

  const day = ctx.exerciseDayIndex(Date.parse("2026-11-08T05:00:00Z"));
  ctx.upsertDailySteps("U1", day, 5000, "hc");
  ctx.upsertDailySteps("U1", day, 8421.4, "hc");
  ctx.upsertDailySteps("U1", day, 9000, "phone2");
  assert.equal(sheets.DailySteps.data.length, 3, "header + one row per source");
  assert.deepEqual([...ctx.getDailySteps("U1").map(d => d.steps)], [9000], "the larger source wins for a day");
  assert.throws(() => ctx.upsertDailySteps("U1", day, -5, "hc"));
  assert.throws(() => ctx.upsertDailySteps("", day, 5, "hc"));
  const overview = ctx.getDailyStepsOverview("U1", Date.parse("2026-11-08T05:00:00Z"));
  assert.equal(overview.today, 9000);
  assert.equal(overview.avg7, 9000);

  assert.equal(ctx.recordImportedKeys("U1", [{ key: "hc|weight|w1", type: "weight", source: "hc" }, { key: "hc|exercise|1-2", type: "exercise", source: "hc" }]), 2);
  const keys = ctx.getImportedKeySet("U1");
  assert.equal(keys["hc|weight|w1"], true);
  assert.equal(Object.keys(ctx.getImportedKeySet("U2")).length, 0);

  // An older imported weight is stored with its own time and does not replace the profile weight
  let savedUser = null;
  ctx.getUser = () => ({ line_user_id: "U1", current_weight: 71 });
  ctx.saveUser = u => { savedUser = u; };
  ctx.logWeight("U1", 73.5, new Date("2026-11-01T00:00:00Z"));
  assert.equal(sheets.WeightLogs.data[sheets.WeightLogs.data.length - 1][0].toISOString(), "2026-11-01T00:00:00.000Z");
  assert.equal(savedUser, null, "older reading does not touch the profile");
  ctx.logWeight("U1", 70.2, new Date("2026-11-08T00:00:00Z"));
  assert.equal(savedUser.current_weight, 70.2, "newer reading updates the profile");
}

function testParseThaiDateAndTime() {
  const ctx = loadBpContext();
  const now = Date.parse("2026-11-08T05:00:00Z"); // Sunday 8 Nov 2026, Thai time
  const d = t => ctx.parseThaiDate(t, now);

  assert.equal(d("17 กันยายน 2569"), "2026-09-17");
  assert.equal(d("17 ก.ย. 69"), "2026-09-17");
  assert.equal(d("17/09/2569"), "2026-09-17");
  assert.equal(d("17-9-26"), "2026-09-17");
  assert.equal(d("2026-09-17"), "2026-09-17");
  assert.equal(d("2569-09-17"), "2026-09-17");
  assert.equal(d("๑๕ ธ.ค. ๒๕๖๙"), "2026-12-15", "Thai digits");
  assert.equal(d("วันที่ 3 มีนาคม 2570 เวลา 9:00"), "2027-03-03");
  assert.equal(d("15 ธันวาคม"), "2026-12-15", "no year: next occurrence");
  assert.equal(d("5 ม.ค."), "2027-01-05", "no year: rolls into next year");
  assert.equal(d("พรุ่งนี้"), "2026-11-09");
  assert.equal(d("มะรืนนี้"), "2026-11-10");
  assert.equal(d("30 กุมภาพันธ์ 2569"), "", "impossible dates are rejected");
  assert.equal(d("31/04/2569"), "");
  assert.equal(d("ไม่มีวันที่"), "");
  assert.equal(d(""), "");

  const t = x => ctx.parseApptTime(x);
  assert.equal(t("08:30 น."), "08:30");
  assert.equal(t("8.30"), "08:30");
  assert.equal(t("๐๙:๓๐"), "09:30");
  assert.equal(t("9 โมง"), "09:00");
  assert.equal(t("9 โมงครึ่ง"), "09:30");
  assert.equal(t("10 โมงเช้า"), "10:00");
  assert.equal(t("บ่าย 2"), "14:00");
  assert.equal(t("บ่าย 2 โมงครึ่ง"), "14:30");
  assert.equal(t("5 โมงเย็น"), "17:00");
  assert.equal(t("เที่ยง"), "12:00");
  assert.equal(t("2 โมง"), "", "ambiguous");
  assert.equal(t("25:00"), "");
  assert.equal(t(""), "");

  assert.equal(ctx.formatThaiDate("2026-12-15"), "อ. 15 ธ.ค. 2569");
  assert.equal(ctx.formatThaiDate("2026-12-15", false), "15 ธ.ค. 2569");
  assert.equal(ctx.formatThaiDate("nope"), "");
  assert.equal(ctx.appointmentCountdownLabel(0), "วันนี้");
  assert.equal(ctx.appointmentCountdownLabel(1), "พรุ่งนี้");
  assert.equal(ctx.appointmentCountdownLabel(5), "อีก 5 วัน");
  assert.equal(ctx.appointmentCountdownLabel(-2), "ผ่านมา 2 วัน");
}

function testNormalizeAppointmentInput() {
  const ctx = loadBpContext();
  const now = Date.parse("2026-11-08T05:00:00Z");
  const n = raw => JSON.parse(JSON.stringify(ctx.normalizeAppointmentInput(raw, now)));

  const ok = n({ hospital_name: "  โรงพยาบาลน่าน ", appointment_date: "17 กันยายน 2569", appointment_time: "08:30 น.", department: "อายุรกรรม", queue_number: "", note: "งดน้ำ" });
  assert.equal(ok.ok, true);
  assert.equal(ok.appt.appointment_iso, "2026-09-17");
  assert.equal(ok.appt.appointment_date, "17 ก.ย. 2569", "date text is rewritten consistently");
  assert.equal(ok.appt.time_24, "08:30");
  assert.equal(ok.appt.appointment_time, "08:30 น.");
  assert.equal(ok.appt.hospital_name, "โรงพยาบาลน่าน");
  assert.equal(ok.appt.queue_number, "-");
  assert.equal(ok.appt.status, "confirmed");

  // Machine-readable fields win, and the form/OCR aliases both work
  assert.equal(n({ appointment_date_iso: "2026-12-01", appointment_date: "ผิด" }).appt.appointment_iso, "2026-12-01");
  assert.equal(n({ appointment_iso: "2026-12-01", time_24: "13:05" }).appt.time_24, "13:05");
  assert.equal(n({ appointment_iso: "2026-12-01", status: "done" }).appt.status, "done");
  assert.equal(n({ appointment_iso: "2026-12-01", status: "weird" }).appt.status, "confirmed");

  assert.equal(n({ hospital_name: "x" }).ok, false, "a date is required");
  assert.equal(n({ appointment_date: "99/99/2569" }).ok, false);
  assert.equal(n({ appointment_iso: "2031-01-01" }).ok, false, "more than 3 years ahead");
  assert.equal(n({ appointment_iso: "2020-01-01" }).ok, false, "more than 3 years ago");
  assert.equal(n(null).ok, false);
  assert.equal(n({ appointment_iso: "2026-12-01", note: "x".repeat(900) }).appt.note.length, 500);
}

function testBuildAppointmentSchedule() {
  const ctx = loadBpContext();
  const now = Date.parse("2026-11-08T05:00:00Z"); // Sun 8 Nov 2026
  const row = (id, iso, time, extra) => Object.assign({
    id, hospitalName: "รพ." + id, department: "", queueNumber: "-", note: "", status: "confirmed",
    appointmentDate: ctx.formatThaiDate(iso, false), appointmentTime: time ? time + " น." : "", iso, time24: time
  }, extra || {});
  const schedule = JSON.parse(JSON.stringify(ctx.buildAppointmentSchedule([
    row(1, "2026-12-20", "09:00"),
    row(2, "2026-11-08", "15:00"),            // today
    row(3, "2026-11-10", "08:30", { note: "งดน้ำงดอาหาร" }),
    row(4, "2026-11-10", "07:00"),            // same day, earlier time
    row(5, "2026-10-01", "09:00"),            // past, never marked done
    row(6, "2026-11-20", "09:00", { status: "done" }),     // future but done -> past
    row(7, "2026-11-12", "09:00", { status: "cancelled" }),
    // Legacy rows have only the slip text (no iso/time24 columns)
    { id: 8, hospitalName: "รพ.เก่า", appointmentDate: "25 พฤศจิกายน 2569", appointmentTime: "10:30 น.", status: "" },
    { id: 9, hospitalName: "รพ.อ่านไม่ออก", appointmentDate: "ไม่ชัด", appointmentTime: "", status: "confirmed" }
  ], now)));

  assert.deepEqual(schedule.upcoming.map(a => a.id), [2, 4, 3, 8, 1], "ordered by date, then time");
  assert.equal(schedule.next.id, 2);
  assert.equal(schedule.upcoming[0].urgency, "today");
  assert.equal(schedule.upcoming[0].daysUntil, 0);
  assert.equal(schedule.upcoming[1].urgency, "soon");
  assert.equal(schedule.upcoming[2].note, "งดน้ำงดอาหาร");
  assert.equal(schedule.upcoming[3].iso, "2026-11-25", "legacy slip text is parsed");
  assert.equal(schedule.upcoming[3].time24, "10:30");
  assert.equal(schedule.upcoming[3].urgency, "later");
  assert.equal(schedule.upcoming[4].urgency, "later");
  assert.equal(schedule.upcoming[0].canMarkDone, true);
  assert.deepEqual(schedule.past.map(a => a.id), [6, 5], "newest first; done items always move to the past list");
  assert.equal(schedule.past[1].overdue, true, "a past appointment never confirmed is flagged");
  assert.equal(schedule.past[0].overdue, false);
  assert.equal(schedule.past[0].canMarkDone, false);
  assert.deepEqual(schedule.unknown.map(a => a.id), [9]);
  assert.equal(schedule.cancelledCount, 1);
  assert.equal(schedule.hasAny, true);

  const empty = ctx.buildAppointmentSchedule([], now);
  assert.equal(empty.hasAny, false);
  assert.equal(empty.next, null);
}

function testParseAppointmentText() {
  const ctx = loadBpContext();
  const now = Date.parse("2026-11-08T05:00:00Z");
  const p = t => {
    const r = ctx.parseAppointmentText(t, now);
    return r ? JSON.parse(JSON.stringify(r)) : null;
  };

  const full = p("นัดหมอ 15 ธ.ค. 69 เวลา 9:00 โรงพยาบาลน่าน แผนกอายุรกรรม งดน้ำงดอาหาร");
  assert.equal(full.needDate, false);
  assert.equal(full.appt.appointment_iso, "2026-12-15");
  assert.equal(full.appt.time_24, "09:00");
  assert.equal(full.appt.hospital_name, "โรงพยาบาลน่าน");
  assert.equal(full.appt.department, "อายุรกรรม");
  assert.equal(full.appt.note, "งดน้ำงดอาหาร");
  assert.equal(p("นัดตรวจพรุ่งนี้ 10 โมงเช้า รพ.น่าน").appt.appointment_iso, "2026-11-09");
  assert.equal(p("นัดตรวจพรุ่งนี้ 10 โมงเช้า รพ.น่าน").appt.hospital_name, "โรงพยาบาลน่าน");
  assert.equal(p("นัดหมอ").needDate, true, "asks for a date");
  assert.equal(p("นัดหมอ ปีหน้า").needDate, true);
  assert.equal(p("กินข้าวมันไก่ 500 kcal"), null);
  assert.equal(p("วิ่ง 5 กม. 30 นาที"), null);
  assert.equal(p("ความดัน 135/85"), null);
  assert.equal(p("นัด".repeat(100)), null);
}

function testAppointmentChatFlow() {
  const { context } = createControllerContext({});
  load("LineBot.js", context);
  let uuidCounter = 0;
  context.Utilities = { getUuid: () => "token" + (++uuidCounter) + "-aaaa-bbbb" };
  const cache = {};
  const cards = [];
  const texts = [];
  let saved = null;
  let saveResult = true;
  context.CacheService = { getScriptCache: () => ({ get: k => cache[k] || null, put: (k, v) => { cache[k] = v; }, remove: k => { delete cache[k]; } }) };
  context.sendFlexAppointmentLog = (...args) => cards.push(args);
  context.sendLineMessage = (u, t, m) => { texts.push(m); return true; };
  context.logAppointment = (id, data) => { saved = data; return saveResult; };
  context.analyzeUserInput = () => { throw new Error("must not reach the AI"); };

  context.handleTextMessage("U1", "นัดหมอ 15 ธ.ค. 69 เวลา 9:00 โรงพยาบาลน่าน", "rt1");
  assert.equal(cards.length, 1, "a confirmation card is sent, nothing is saved yet");
  assert.equal(saved, null);
  const token = cards[0][2];
  assert.ok(token && cache["pending_apt_" + token]);
  assert.equal(JSON.parse(cache["pending_apt_" + token]).appointment_iso, "2026-12-15");

  context.handleTextMessage("U1", "นัดหมอ", "rt2");
  assert.match(texts[texts.length - 1].text, /ระบุวันที่/);
  assert.equal(cards.length, 1);

  context.handlePostbackEvent("U1", "action=approve_appointment&token=" + token, "rt3");
  assert.equal(saved.appointment_iso, "2026-12-15");
  assert.match(texts[texts.length - 1].text, /บันทึกข้อมูลใบนัดหมายแพทย์สำเร็จ/);
  assert.equal(cache["pending_apt_" + token], undefined, "token is single-use");

  // Approving an appointment that is already in the table says so instead of duplicating it
  saveResult = false;
  context.handleTextMessage("U1", "นัดหมอ 15 ธ.ค. 69 โรงพยาบาลน่าน", "rt4");
  context.handlePostbackEvent("U1", "action=approve_appointment&token=" + cards[1][2], "rt5");
  assert.match(texts[texts.length - 1].text, /มีอยู่ในตารางนัดแล้ว/);
}

function testAppointmentStorage() {
  const ctx = loadBpContext({
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    Utilities: {
      formatDate: (d, tz, fmt) => {
        const t = new Date(d.getTime() + 7 * 3600000);
        const y = t.getUTCFullYear(), m = String(t.getUTCMonth() + 1).padStart(2, "0"), day = String(t.getUTCDate()).padStart(2, "0");
        const hh = String(t.getUTCHours()).padStart(2, "0"), mm = String(t.getUTCMinutes()).padStart(2, "0");
        return fmt === "yyyy-MM-dd" ? y + "-" + m + "-" + day : fmt === "HH:mm" ? hh + ":" + mm : y + "-" + m + "-" + day + " " + hh + ":" + mm + " น.";
      }
    }
  });
  load("Db.js", ctx);
  const headers = ctx.APPOINTMENT_HEADERS;
  const col = name => headers.indexOf(name);
  const legacy = new Array(headers.length).fill("");
  legacy[col("timestamp")] = new Date("2026-10-01T03:00:00Z");
  legacy[col("line_user_id")] = "U1";
  legacy[col("hospital_name")] = "รพ.เก่า";
  legacy[col("appointment_date")] = "25 พฤศจิกายน 2569";
  legacy[col("appointment_time")] = "10:30 น.";
  legacy[col("status")] = "confirmed";
  const other = legacy.slice();
  other[col("line_user_id")] = "U2";
  const sheet = createBloodTestSheet(headers, [legacy, other]);
  ctx.getSpreadsheet = () => ({ getSheetByName: () => sheet });
  ctx.updateDatabaseSchema = () => {};

  // Older rows get iso/time24 from their slip text; Sheets Date/time cells are converted back
  const rows = ctx.getAppointments("U1");
  assert.equal(rows.length, 1);
  assert.equal(rows[0].iso, "2026-11-25");
  assert.equal(rows[0].time24, "10:30");
  assert.equal(ctx.formatAppointmentIsoCell_(new Date("2026-12-14T17:00:00Z")), "2026-12-15", "a Date cell is read in Thai time");
  assert.equal(ctx.formatAppointmentTimeCell_(new Date("1899-12-30T02:15:00Z")), "09:15");
  assert.equal(ctx.formatAppointmentTimeCell_("9:05"), "09:05");
  assert.equal(ctx.formatAppointmentTimeCell_("'09:05"), "09:05");
  assert.equal(ctx.formatAppointmentIsoCell_("'2026-12-15"), "2026-12-15");
  assert.equal(ctx.textCell_(""), "", "empty stays empty");
  assert.equal(ctx.textCell_("09:00"), "'09:00");

  // New rows are normalised; the same appointment is not saved twice
  assert.equal(ctx.logAppointment("U1", { hospital_name: "โรงพยาบาลน่าน", appointment_date: "15 ธ.ค. 69", appointment_time: "9 โมง", note: "งดน้ำ" }), true);
  const added = Object.fromEntries(headers.map((h, i) => [h, sheet.data[sheet.data.length - 1][i]]));
  assert.equal(added.appointment_iso, "'2026-12-15", "text cell, not a date cell");
  assert.equal(added.time_24, "'09:00", "text cell: time cells shift by Bangkok's 1899 offset when read in GMT+7");
  const readBack = ctx.getAppointments("U1").filter(a => a.hospitalName === "โรงพยาบาลน่าน")[0];
  assert.equal(readBack.iso, "2026-12-15");
  assert.equal(readBack.time24, "09:00");
  assert.equal(added.appointment_date, "15 ธ.ค. 2569");
  assert.equal(added.appointment_time, "09:00 น.");
  assert.equal(added.status, "confirmed");
  assert.equal(ctx.logAppointment("U1", { hospital_name: "โรงพยาบาลน่าน", appointment_date_iso: "2026-12-15", appointment_time_24: "09:00" }), false, "duplicate");
  assert.equal(ctx.logAppointment("U1", { hospital_name: "โรงพยาบาลน่าน", appointment_date_iso: "2026-12-15", appointment_time_24: "13:00" }), true, "another time is a new appointment");
  assert.equal(ctx.logAppointment("U2", { hospital_name: "โรงพยาบาลน่าน", appointment_date_iso: "2026-12-15", appointment_time_24: "09:00" }), true, "other users are independent");

  // An unreadable date from the OCR is still kept as text instead of being lost
  const before = sheet.data.length;
  assert.equal(ctx.logAppointment("U1", { hospital_name: "รพ.ภาพเบลอ", appointment_date: "วันที่ ?? ??" }), true);
  assert.equal(sheet.data.length, before + 1);
  assert.equal(sheet.data[before][col("appointment_iso")], "");
  assert.equal(sheet.data[before][col("appointment_date")], "วันที่ ?? ??");

  // Edit keeps ownership rules and the original created time
  const rowIndex = 4; // header=1, legacy U1=2, other U2=3, first appended row=4
  const createdTs = sheet.data[rowIndex - 1][0];
  assert.equal(ctx.updateAppointment("U1", rowIndex, { hospital_name: "โรงพยาบาลน่าน", appointment_iso: "2026-12-16", time_24: "10:00", department: "ไต", status: "done" }), true);
  assert.equal(sheet.data[rowIndex - 1][col("appointment_iso")], "'2026-12-16");
  assert.equal(sheet.data[rowIndex - 1][col("department")], "ไต");
  assert.equal(sheet.data[rowIndex - 1][col("status")], "done");
  assert.equal(sheet.data[rowIndex - 1][0], createdTs);
  assert.throws(() => ctx.updateAppointment("U3", rowIndex, { appointment_iso: "2026-12-16" }), /Unauthorized/);
  assert.throws(() => ctx.updateAppointment("U1", 3, { appointment_iso: "2026-12-16" }), /Unauthorized/, "row 3 belongs to U2");
  assert.throws(() => ctx.updateAppointment("U1", rowIndex, { hospital_name: "x" }), /วันที่/);
  assert.throws(() => ctx.updateAppointment("U1", 99, { appointment_iso: "2026-12-16" }));

  assert.equal(ctx.setAppointmentStatus("U1", rowIndex, "cancelled"), true);
  assert.equal(sheet.data[rowIndex - 1][col("status")], "cancelled");
  assert.throws(() => ctx.setAppointmentStatus("U1", rowIndex, "bogus"), /Invalid status/);
  assert.throws(() => ctx.setAppointmentStatus("U2", rowIndex, "done"), /Unauthorized/);
  assert.equal(ctx.logAppointment("U1", { hospital_name: "โรงพยาบาลน่าน", appointment_iso: "2026-12-16", time_24: "10:00" }), true, "a cancelled slot can be booked again");
}

function testAnalyzeAppointmentImage() {
  const { context } = createControllerContext({});
  context.sanitizeUserId = id => String(id || "");
  let received = null;
  context.parseFoodImage = (b64, mime) => {
    received = { b64, mime };
    return {
      image_type: "medical_appointment", hospital_name: "โรงพยาบาลน่าน", patient_name: "คุณสมชาย", department: "จุดซักประวัติโรคไต",
      appointment_date: "17 กันยายน 2569", appointment_date_iso: "2026-09-17", appointment_time: "08:30 น.", appointment_time_24: "08:30",
      queue_number: "45", note: "งดน้ำงดอาหารหลัง 20:00 น."
    };
  };
  const r = JSON.parse(JSON.stringify(context.analyzeAppointmentImage("U1", "data:image/jpeg;base64,QUJD", "image/jpeg")));
  assert.equal(received.b64, "QUJD");
  assert.equal(r.ok, true);
  assert.equal(r.data.appointment_iso, "2026-09-17");
  assert.equal(r.data.time_24, "08:30");
  assert.equal(r.data.queue_number, "45");
  assert.equal(r.dateUnreadable, false);
  assert.ok(r.filledFields.indexOf("appointment_iso") >= 0);

  // Falls back to the printed Thai date when the AI gives no ISO date
  context.parseFoodImage = () => ({ image_type: "medical_appointment", hospital_name: "รพ.น่าน", appointment_date: "๑๗ ก.ย. ๖๙", appointment_time: "9 โมง", queue_number: "-" });
  const thai = context.analyzeAppointmentImage("U1", "QUJD", "image/png");
  assert.equal(thai.data.appointment_iso, "2026-09-17");
  assert.equal(thai.data.time_24, "09:00");
  assert.equal(thai.data.queue_number, "", "a dash is not a queue number");

  context.parseFoodImage = () => ({ image_type: "medical_appointment", hospital_name: "รพ.ภาพเบลอ", appointment_date: "??" });
  const blurry = context.analyzeAppointmentImage("U1", "QUJD", "image/png");
  assert.equal(blurry.ok, true);
  assert.equal(blurry.dateUnreadable, true, "the form asks the user to fill the date");

  context.parseFoodImage = () => ({ image_type: "food", food_name: "ข้าว" });
  assert.match(context.analyzeAppointmentImage("U1", "QUJD", "image/png").reason, /ไม่ใช่ใบนัด/);
  assert.equal(context.analyzeAppointmentImage("U1", "QUJD", "image/gif").ok, false);
  assert.equal(context.analyzeAppointmentImage("U1", "", "image/png").ok, false);
  assert.throws(() => context.analyzeAppointmentImage("", "QUJD", "image/png"));
}

function testSaveUserAppointmentApi() {
  const { context } = createControllerContext({});
  const saved = [];
  let duplicate = false;
  context.ensureUserRegistered = () => {};
  context.logAppointment = (id, appt) => { saved.push(appt); return !duplicate; };
  context.getDailySummary = () => ({ ok: true });
  assert.deepEqual(JSON.parse(JSON.stringify(context.saveUserAppointment("U1", { hospital_name: "รพ.", appointment_iso: "2026-12-15", appointment_time_24: "09:00" }))), { ok: true });
  assert.equal(saved[0].appointment_iso, "2026-12-15");
  assert.throws(() => context.saveUserAppointment("U1", { hospital_name: "รพ." }), /วันที่/);
  duplicate = true;
  assert.throws(() => context.saveUserAppointment("U1", { hospital_name: "รพ.", appointment_iso: "2026-12-15" }), /มีอยู่ในตารางแล้ว/);
}

function testClientAppointmentScriptMatchesServer() {
  const server = load("Appointments.js", { console });
  const client = vm.createContext({});
  vm.runInContext(server.getClientAppointmentScript(), client);
  const now = Date.parse("2026-11-08T05:00:00Z");
  ["17 กันยายน 2569", "๕ ม.ค.", "พรุ่งนี้", "31/04/2569"].forEach(t => assert.equal(client.parseThaiDate(t, now), server.parseThaiDate(t, now)));
  assert.equal(client.parseApptTime("บ่าย 2"), "14:00");
  assert.deepEqual(
    JSON.parse(JSON.stringify(client.normalizeAppointmentInput({ appointment_iso: "2026-12-15", time_24: "09:00", hospital_name: "x" }, now))),
    JSON.parse(JSON.stringify(server.normalizeAppointmentInput({ appointment_iso: "2026-12-15", time_24: "09:00", hospital_name: "x" }, now)))
  );
  const list = [{ id: 1, hospitalName: "a", iso: "2026-11-10", time24: "08:00", status: "confirmed" }];
  assert.equal(client.buildAppointmentSchedule(list, now).next.daysUntil, 2);
  assert.equal(client.appointmentCountdownLabel(2), "อีก 2 วัน");
  assert.ok(!/<\/script/i.test(server.getClientAppointmentScript()));
}

function testWeeklySummaryIncludesAppointments() {
  const ctx = loadBpContext();
  load("WeeklySummary.js", ctx);
  const now = Date.parse("2026-11-08T13:00:00Z");
  const appointments = [
    { hospital: "โรงพยาบาลน่าน", department: "อายุรกรรม", note: "งดน้ำงดอาหาร", dateLabel: "อ. 10 พ.ย. 2569", timeLabel: "08:30 น.", daysUntil: 2 },
    { hospital: "คลินิกไต", department: "", note: "", dateLabel: "พ. 18 พ.ย. 2569", timeLabel: "", daysUntil: 10 },
    { hospital: "ก", daysUntil: 11 }, { hospital: "ข", daysUntil: 12 }
  ];
  const summary = ctx.computeWeeklySummary({
    nowMs: now, weights: [{ time: now - 3600000, weight: 70 }], bloodPressure: [], exerciseStats: ctx.summarizeExercise([], now),
    steps: [], foods: [], targets: {}, appointments
  });
  assert.equal(summary.appointments.length, 3, "at most three appointments");

  const advice = ctx.buildWeeklyAdvice(JSON.parse(JSON.stringify(summary)));
  assert.match(advice[0], /มีนัดหมอ โรงพยาบาลน่าน อีก 2 วัน เวลา 08:30 น\. \(งดน้ำงดอาหาร\)/);
  assert.ok(advice.length <= 2);

  const flex = ctx.buildWeeklySummaryFlex(JSON.parse(JSON.stringify(summary)), { health: "https://liff.line.me/x?page=health" }, advice);
  const bubbles = flex.contents.contents;
  assert.equal(bubbles.length, 3, "weight, appointments, advice");
  bubbles.forEach((b, i) => ["header", "body"].forEach(part => validateFlexNode(b[part], "bubble" + i + "." + part)));
  const apptBubble = JSON.stringify(bubbles[1]);
  assert.match(apptBubble, /นัดหมอที่กำลังมา/);
  assert.match(apptBubble, /อีก 2 วัน/);
  assert.match(apptBubble, /งดน้ำงดอาหาร/);

  const none = ctx.buildWeeklySummaryFlex(Object.assign({}, JSON.parse(JSON.stringify(summary)), { appointments: [] }), {}, ["ok"]);
  assert.equal(none.contents.contents.length, 2);
  assert.equal(ctx.computeWeeklySummary({ nowMs: now, weights: [], bloodPressure: [], exerciseStats: ctx.summarizeExercise([], now), steps: [], foods: [], targets: {}, appointments }).hasData, false, "appointments alone never trigger a message");
}

function testBuildAppointmentReminders() {
  const ctx = loadBpContext();
  load("Reminders.js", ctx);
  const now = Date.parse("2026-11-08T11:00:00Z"); // Sunday 8 Nov 2026, 18:00 Thai time
  const row = (id, iso, extra) => Object.assign({ id, hospitalName: "รพ." + id, department: "", note: "", status: "confirmed", iso, time24: "09:00" }, extra || {});
  const r = JSON.parse(JSON.stringify(ctx.buildAppointmentReminders([
    row(1, "2026-11-09", { note: "งดน้ำงดอาหาร" }),                         // tomorrow
    row(2, "2026-11-10"),                                                   // in two days: not yet
    row(3, "2026-11-08"),                                                   // today: not a reminder
    row(4, "2026-11-07", { note: "เจาะเลือดก่อนพบแพทย์" }),                  // yesterday, blood test, result of that day already saved
    row(5, "2026-11-07", { note: "เจาะเลือด" }),                              // yesterday, blood test, result of that day already saved
    row(6, "2026-11-07", { note: "ตรวจตา" }),                                 // yesterday, not a blood test
    row(7, "2026-11-09", { status: "cancelled" }),
    row(8, "2026-11-09", { status: "done" }),
    { id: 9, hospitalName: "รพ.เก่า", appointmentDate: "9 พฤศจิกายน 2569", appointmentTime: "10:30 น.", status: "" }  // legacy text row, tomorrow
  ], [{ testDate: "2026-11-07" }].map(t => t), now)));
  assert.deepEqual(r.map(x => x.appt.id + ":" + x.kind), ["1:tomorrow", "9:tomorrow"]);

  const noResult = JSON.parse(JSON.stringify(ctx.buildAppointmentReminders([row(4, "2026-11-07", { note: "เจาะเลือดก่อนพบแพทย์" })], [{ testDate: "2026-10-01" }, { testDate: "" }], now)));
  assert.deepEqual(noResult.map(x => x.kind), ["labfollow"], "an older result does not count");
  assert.equal(noResult[0].key, "reminder|4|2026-11-07|labfollow");
  assert.equal(ctx.buildAppointmentReminders([row(4, "2026-11-07", { note: "เจาะเลือด" })], [{ testDate: "2026-11-09" }], now).length, 0, "a later result counts");

  // Legacy text rows are handled and the time label is filled
  assert.equal(r[1].appt.timeLabel, "10:30 น.");
  assert.equal(r[0].appt.dateLabel, "จ. 9 พ.ย. 2569");

  const text = ctx.buildReminderText(r[0], { health: "https://liff.line.me/x?page=health" });
  assert.match(text, /พรุ่งนี้มีนัดหมอ/);
  assert.match(text, /รพ\.1/);
  assert.match(text, /จ\. 9 พ\.ย\. 2569 09:00 น\./);
  assert.match(text, /งดน้ำงดอาหาร/);
  assert.match(text, /page=health/);
  const follow = ctx.buildReminderText(noResult[0], {});
  assert.match(follow, /เมื่อวานมีนัดตรวจเลือด/);
  assert.match(follow, /ส่งรูปมาในแชตนี้/);
}

function testSendAppointmentReminders() {
  const ctx = loadBpContext({ ScriptApp: {}, PropertiesService: { getScriptProperties: () => ({ getProperty: () => "LIFF_1" }) } });
  load("Reminders.js", ctx);
  const now = Date.parse("2026-11-08T11:00:00Z");
  const sent = [];
  const recorded = [];
  const known = {};
  const errors = [];
  let pushOk = true;
  ctx.sanitizeUserId = id => String(id || "");
  ctx.getSheetDataAsJson = () => [
    { line_user_id: "U_on", appointment_reminder: "" },
    { line_user_id: "U_off", appointment_reminder: "off" },
    { line_user_id: "U_boom", appointment_reminder: "on" },
    { line_user_id: "unknown", appointment_reminder: "on" }
  ];
  ctx.getAppointments = id => {
    if (id === "U_boom") throw new Error("sheet error");
    return [{ id: 1, iso: "2026-11-09", time24: "09:00", status: "confirmed", hospitalName: "รพ.น่าน", note: "งดน้ำ" }];
  };
  ctx.getBloodTestHistory = () => [];
  ctx.getImportedKeySet = () => Object.assign({}, known);
  ctx.recordImportedKeys = (id, entries) => entries.forEach(e => { known[e.key] = true; recorded.push(e.key); });
  ctx.getLiffPageUrl = (id, page) => "https://liff.line.me/x?userId=" + id + "&page=" + page;
  ctx.sendLineMessage = (id, token, msg) => { sent.push({ id, token, msg }); return pushOk; };
  ctx.logErrorToSheet = (type, id) => errors.push([type, id]);

  // sendAppointmentReminders uses the real clock, so drive the per-user function with a fixed time
  assert.equal(ctx.sendAppointmentRemindersToUser("U_on", now), 1);
  assert.equal(sent[0].token, "", "reminders are pushes");
  assert.match(sent[0].msg.text, /พรุ่งนี้มีนัดหมอ/);
  assert.deepEqual(recorded, ["reminder|1|2026-11-09|tomorrow"]);

  // Running again (or the trigger firing twice) never sends the same reminder twice
  known["reminder|1|2026-11-09|tomorrow"] = true;
  assert.equal(ctx.sendAppointmentRemindersToUser("U_on", now), 0);
  assert.equal(sent.length, 1);

  // A failed push is not recorded, so the next run tries again
  delete known["reminder|1|2026-11-09|tomorrow"];
  pushOk = false;
  assert.equal(ctx.sendAppointmentRemindersToUser("U_on", now), 0);
  assert.equal(recorded.length, 1);

  // The scheduled entry point skips opted-out and unknown users and survives one user failing
  pushOk = true;
  ctx.sendAppointmentRemindersToUser = (id) => {
    if (id === "U_boom") throw new Error("sheet error");
    sent.push({ id, scheduled: true });
    return 1;
  };
  assert.equal(ctx.sendAppointmentReminders(), 1);
  assert.deepEqual(sent.filter(s => s.scheduled).map(s => s.id), ["U_on"]);
  assert.deepEqual(errors, [["appointment_reminder", "U_boom"]]);
}

function testAppointmentReminderSetting() {
  const { context } = createControllerContext({});
  let saved = null;
  let migrated = 0;
  context.updateDatabaseSchema = () => { migrated++; };
  context.getUser = () => ({ line_user_id: "U1", height: 170, target_weight: 65, gender: "male", age: 30, activity_level: "sedentary" });
  context.saveUser = u => { assert.ok(migrated > 0, "the new Users columns must exist before saving"); saved = JSON.parse(JSON.stringify(u)); };
  context.getDailySummary = () => ({});
  context.updateUserSettings("U1", { appointmentReminder: false, weeklySummary: true });
  assert.equal(saved.appointment_reminder, "off");
  assert.equal(saved.weekly_summary, "on");
  context.updateUserSettings("U1", {});
  assert.equal(saved.appointment_reminder, undefined, "unchanged when the setting is not sent");
}

function testAppsScriptFilesLoadInAnyOrder() {
  // Apps Script runs every .js file in one global scope and the load order is not under our
  // control (clasp pushes alphabetically unless filePushOrder is set). Top-level code in one
  // file must therefore never depend on another file, or the whole project fails to start.
  const files = fs.readdirSync(root).filter(f => f.endsWith(".js"));
  assert.ok(files.length >= 10, "expected the project's .js files");
  const gasGlobals = () => ({
    console,
    Logger: { log() {} },
    SpreadsheetApp: {}, PropertiesService: {}, CacheService: {}, LockService: {}, Utilities: {},
    UrlFetchApp: {}, ScriptApp: {}, HtmlService: {}, ContentService: {}
  });
  [files.slice().sort(), files.slice().sort().reverse(), files.slice().sort(() => 0.5 - Math.random())].forEach((order, i) => {
    const context = vm.createContext(gasGlobals());
    order.forEach(file => {
      try {
        vm.runInContext(fs.readFileSync(path.join(root, file), "utf8"), context, { filename: file });
      } catch (err) {
        assert.fail("loading " + file + " (order " + i + ": " + order.join(", ") + ") threw at top level: " + err.message);
      }
    });
    // A function from each late file must be callable from the others (single shared scope)
    ["doGet", "doPost", "sendWeeklySummaries", "sendAppointmentReminders", "importHealthData", "logAppointment", "estimateExerciseCalories", "classifyValue"].forEach(name => {
      assert.equal(typeof context[name], "function", name + " must be defined after loading all files");
    });
  });
}

function testClaspPushesEveryRuntimeFileAndNothingElse() {
  const ignore = fs.readFileSync(path.join(root, ".claspignore"), "utf8").split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  function ignored(rel) {
    return ignore.some(pattern => {
      const re = new RegExp("^" + pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*\*/g, "\u0000").replace(/\*/g, "[^/]*").replace(/\u0000/g, ".*") + "$");
      return re.test(rel);
    });
  }
  const runtime = fs.readdirSync(root).filter(f => /\.(js|html)$/.test(f));
  runtime.forEach(f => assert.equal(ignored(f), false, f + " must be pushed to Apps Script"));
  // (clasp never uploads .md files, so docs/ is safe either way)
  ["tests/smoke.test.js", "tools/render-preview.js", "tools/serve-preview.js", ".claude/launch.json", "README.md", "preview.html"].forEach(f =>
    assert.equal(ignored(f), true, f + " must stay out of Apps Script"));

  // Every include("X") in the Dashboard template resolves to a pushed .html file
  const dashboard = fs.readFileSync(path.join(root, "Dashboard.html"), "utf8");
  [...dashboard.matchAll(/include\("([A-Za-z0-9_]+)"\)/g)].forEach(m =>
    assert.ok(fs.existsSync(path.join(root, m[1] + ".html")), "missing partial " + m[1] + ".html"));

  // Server functions injected into the page exist
  ["getClientHealthRulesScript", "getClientExerciseScript", "getClientAppointmentScript"].forEach(fn =>
    assert.ok(dashboard.includes(fn + "()"), "Dashboard.html must inject " + fn));
}

function testChatRoutingWithRealisticMessages() {
  // Same order as handleTextMessage: appointment -> blood pressure -> exercise -> AI
  const ctx = loadBpContext();
  const now = Date.parse("2026-11-08T05:00:00Z");
  function route(t) {
    const a = ctx.parseAppointmentText(t, now);
    if (a) return a.needDate ? "appt?" : "appt";
    if (ctx.parseBloodPressureText(t)) return "bp";
    if (ctx.parseExerciseText(t)) return "exercise";
    return "ai";
  }
  const expected = {
    // food and weight must reach the AI classifier
    "ข้าวผัดกระเพราหมูกรอบไข่ดาวตอนเที่ยง": "ai", "ส้มตำ 1 จาน 120 บาท": "ai", "ชาเย็นปั่น 1 แก้ว": "ai",
    "น้ำปั่นผลไม้ 500 ml": "ai", "ก๋วยเตี๋ยว 1 ชาม 15 นาทีที่แล้ว": "ai", "เค้ก 1/2 ชิ้น": "ai",
    "กินข้าวหลังเดิน 30 นาที": "ai", "ดื่มน้ำหลังวิ่ง 1 ชั่วโมง": "ai", "ปิ้งย่าง 2 ชั่วโมง": "ai",
    "น้ำหนัก 70.5": "ai", "ชั่งน้ำหนักเช้านี้ได้ 70.8 กก": "ai", "วันที่ 12/11 กินส้มตำ": "ai",
    "นัดเพื่อนกินข้าว 15 ธ.ค.": "ai", "เดิน 10000 ก้าว": "ai",
    // exercise
    "วิ่งลู่วิ่ง 45 นาที 350 แคล": "exercise", "เล่นบาสเก็ตบอลไป 1 ชั่วโมง": "exercise", "ปั่นจักรยาน 20 กม": "exercise",
    // blood pressure, including a BP note that mentions a past appointment
    "ความดัน 135/85 ชีพจร 72": "bp", "135/85": "bp", "เมื่อวานนัดหมอแล้วความดัน 150/95": "bp",
    // appointments
    "นัดหมอ 15 ธ.ค. 69 เวลา 9:00 รพ.น่าน": "appt", "นัดตรวจเลือดพรุ่งนี้ 8 โมง": "appt", "นัดหมอ": "appt?"
  };
  Object.keys(expected).forEach(t => assert.equal(route(t), expected[t], "routing of: " + t));

  // Calories the user typed are kept instead of being replaced by the MET estimate
  assert.equal(ctx.parseExerciseText("วิ่งลู่วิ่ง 45 นาที 350 แคล").calories, 350);
  assert.equal(ctx.parseExerciseText("ปั่นจักรยาน 30 นาที 300 kcal").calories, 300);
  assert.equal(ctx.parseExerciseText("วิ่ง 30 นาที").calories, 0);

  const { context } = createControllerContext({});
  const logged = [];
  context.getUser = () => ({ line_user_id: "U1" });
  context.getLatestWeight = () => 70;
  context.logExercise = (...args) => logged.push(args);
  context.sendFlexExerciseLog = () => {};
  context.handleTextMessage("U1", "วิ่งลู่วิ่ง 45 นาที 350 แคล", "rt");
  assert.equal(logged[0][2], 350, "typed calories win");
  context.handleTextMessage("U1", "วิ่ง 45 นาที", "rt");
  assert.equal(logged[1][2], 436, "otherwise MET 8.3 x 70 kg x 0.75 h");
}

function createGeminiHarness(handler, props) {
  const calls = [];
  const cacheStore = {};
  const properties = Object.assign({ GEMINI_API_KEY: "test-key" }, props || {});
  const ctx = {
    console,
    Logger: { log() {} },
    PropertiesService: { getScriptProperties: () => ({ getProperty: k => properties[k] || null }) },
    CacheService: { getScriptCache: () => ({ get: k => cacheStore[k] || null, put: (k, v) => { cacheStore[k] = v; }, remove: k => { delete cacheStore[k]; } }) },
    UrlFetchApp: {
      fetch: (url, options) => {
        const call = { url, body: options && options.payload ? JSON.parse(options.payload) : null };
        calls.push(call);
        const r = handler(call);
        return { getResponseCode: () => r.code, getContentText: () => typeof r.body === "string" ? r.body : JSON.stringify(r.body) };
      }
    }
  };
  load("Gemini.js", ctx);
  return { ctx, calls, cacheStore };
}

const GEMINI_OK = text => ({ code: 200, body: { candidates: [{ content: { parts: [{ text }] } }] } });
const modelOf = call => (call.url.match(/models\/([^:?]+)[:?]/) || [])[1];

function testGeminiModelSelection() {
  // A retired model answers 404; the next default works and is remembered
  let h = createGeminiHarness(call => modelOf(call) === "gemini-3.8-flash" ? { code: 404, body: "gone" } : GEMINI_OK("hi"));
  assert.equal(h.ctx.callGeminiAPI({ contents: [] }), "hi");
  assert.deepEqual(h.calls.map(modelOf), ["gemini-3.8-flash", "gemini-2.5-flash"]);
  assert.equal(h.cacheStore.gemini_working_model, "gemini-2.5-flash");
  h.calls.length = 0;
  h.ctx.callGeminiAPI({ contents: [] });
  assert.deepEqual(h.calls.map(modelOf), ["gemini-2.5-flash"], "the model that worked is tried first next time");
  assert.equal(h.ctx._lastGeminiModel, "gemini-2.5-flash");

  // The Script Property wins over everything
  h = createGeminiHarness(() => GEMINI_OK("ok"), { GEMINI_MODEL: "models/gemini-9.9-flash" });
  h.ctx.callGeminiAPI({});
  assert.equal(modelOf(h.calls[0]), "gemini-9.9-flash");

  // Every known name is retired: the models the key can use are discovered (newest stable Flash)
  h = createGeminiHarness(call => {
    if (/\/models\?/.test(call.url)) {
      return { code: 200, body: { models: [
        { name: "models/gemini-3.9-flash-preview", supportedGenerationMethods: ["generateContent"] },
        { name: "models/gemini-4.0-flash-lite", supportedGenerationMethods: ["generateContent"] },
        { name: "models/gemini-4.0-flash", supportedGenerationMethods: ["generateContent"] },
        { name: "models/gemini-3.9-flash", supportedGenerationMethods: ["generateContent"] },
        { name: "models/gemini-5.0-flash", supportedGenerationMethods: ["embedContent"] },
        { name: "models/gemini-2.5-flash", supportedGenerationMethods: ["generateContent"] }
      ] } };
    }
    return modelOf(call) === "gemini-4.0-flash" ? GEMINI_OK("discovered") : { code: 404, body: "gone" };
  });
  assert.equal(h.ctx.callGeminiAPI({}), "discovered");
  assert.deepEqual(h.calls.map(c => /\/models\?/.test(c.url) ? "LIST" : modelOf(c)), ["gemini-3.8-flash", "gemini-2.5-flash", "LIST", "gemini-4.0-flash"],
    "no preview/lite/embed-only models; models already tried are not repeated");
  assert.equal(h.cacheStore.gemini_working_model, "gemini-4.0-flash");

  // Newer models reject the old thinkingBudget setting: retry the same model without it
  h = createGeminiHarness(call => call.body.generationConfig && call.body.generationConfig.thinkingConfig
    ? { code: 400, body: "thinkingBudget is not supported" } : GEMINI_OK("no thinking"));
  const payload = { contents: [], generationConfig: { responseMimeType: "application/json", thinkingConfig: { thinkingBudget: 0 } } };
  assert.equal(h.ctx.callGeminiAPI(payload), "no thinking");
  assert.equal(h.calls.length, 2);
  assert.equal(modelOf(h.calls[1]), "gemini-3.8-flash");
  assert.equal(h.calls[1].body.generationConfig.responseMimeType, "application/json", "other settings are kept");
  assert.ok(payload.generationConfig.thinkingConfig, "the caller's payload is not modified");

  // A rejected key stops immediately instead of hammering every model
  h = createGeminiHarness(() => ({ code: 403, body: "API key not valid" }));
  assert.throws(() => h.ctx.callGeminiAPI({}), /403/);
  assert.equal(h.calls.length, 1);

  // Quota/outage on one model moves on; nothing works -> the last error is thrown, no discovery loop
  h = createGeminiHarness(() => ({ code: 429, body: "quota" }));
  assert.throws(() => h.ctx.callGeminiAPI({}), /429/);
  assert.equal(h.calls.length, 2, "both defaults tried once; 429 is not a 'model missing' case");

  // A blocked/empty response is an error, not a silent success
  h = createGeminiHarness(() => ({ code: 200, body: { candidates: [] } }));
  assert.throws(() => h.ctx.callGeminiAPI({}), /no candidates/);

  // Missing key
  h = createGeminiHarness(() => GEMINI_OK("x"), { GEMINI_API_KEY: "" });
  assert.throws(() => h.ctx.callGeminiAPI({}), /API Key is missing/);
}

function testGeminiOutageDoesNotLogInventedFood() {
  const { context, calls } = createControllerContext({});
  const messages = [];
  context.analyzeUserInput = () => ({ fallback: true, type: "food", food_name: "ข้าวมันไก่", calories: 350 });
  context.sendLineMessage = (u, t, m) => { messages.push(m); return true; };

  context.handleTextMessage("U1", "ข้าวมันไก่", "rt");
  assert.equal(calls.food.length, 0, "no made-up 350 kcal entry");
  assert.match(messages[messages.length - 1].text, /AI วิเคราะห์ข้อความไม่ได้/);

  // A real AI answer is still logged
  context.analyzeUserInput = () => ({ type: "food", food_name: "ข้าวมันไก่", calories: 600, meal_type: "lunch" });
  context.handleTextMessage("U1", "ข้าวมันไก่", "rt2");
  assert.equal(calls.food.length, 1);
  assert.equal(calls.food[0][2], "ข้าวมันไก่");
  assert.equal(calls.food[0][3], 600, "the real AI estimate is logged");
}

function testDiagnosticsReportsRealGeminiStatus() {
  const { context } = createControllerContext({});
  load("Gemini.js", context);
  load("LineBot.js", context);
  const props = { GEMINI_API_KEY: "k", LINE_CHANNEL_ACCESS_TOKEN: "", LIFF_ID: "" };
  context.PropertiesService = { getScriptProperties: () => ({ getProperty: k => props[k] || null }) };
  context.SpreadsheetApp = { getActiveSpreadsheet: () => null };
  context.Session = { getScriptTimeZone: () => "Asia/Bangkok" };
  context.ScriptApp = { getService: () => ({ getUrl: () => "https://script.google.com/x/exec" }) };
  context.UrlFetchApp = { fetch: () => ({ getResponseCode: () => 200, getContentText: () => "{}" }) };
  context.getSpreadsheet = () => { throw new Error("no sheet in test"); };
  let output = "";
  context.Logger = { log: m => { output += m + "\n"; } };

  // Gemini is down: diagnostics must not claim success (analyzeUserInput's fallback used to hide it)
  context.callGeminiAPI = () => { throw new Error("Gemini API (x) failed with code 404"); };
  context.analyzeUserInput = () => ({ fallback: true, type: "food" });
  output = context.runDiagnostics();
  assert.match(output, /Gemini API call failed/);
  assert.doesNotMatch(output, /Gemini API Connection Successful/);

  output = "";
  context._lastGeminiModel = "gemini-3.8-flash";
  context.callGeminiAPI = () => "OK";
  output = context.runDiagnostics();
  assert.match(output, /Gemini API Connection Successful/);
  assert.match(output, /Model in use: gemini-3.8-flash/);
}

function testDashboardDataPathWithRealisticSheets() {
  // getCombinedDashboardData() must work on the live spreadsheet's old schema AND after the
  // migration, and its result must survive google.script.run (no Date objects, functions,
  // undefined or non-finite numbers anywhere in the payload).
  const U = "U0123456789abcdef0123456789abcdef";
  const DAY = 86400000;
  const t = n => new Date(Date.now() - n * DAY);
  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const fmt = (d, tz, f) => {
    const x = new Date(d.getTime() + 7 * 3600000), p = n => String(n).padStart(2, "0");
    const map = { yyyy: x.getUTCFullYear(), yy: String(x.getUTCFullYear()).slice(2), MMM: MONTHS[x.getUTCMonth()], MM: p(x.getUTCMonth() + 1), dd: p(x.getUTCDate()), HH: p(x.getUTCHours()), mm: p(x.getUTCMinutes()) };
    return f.replace(/yyyy|yy|MMM|MM|dd|HH|mm/g, k => map[k]);
  };
  const oldHeaders = {
    Users: ["line_user_id", "display_name", "height", "target_weight", "gender", "age", "activity_level", "daily_calorie_target", "google_fit_token", "current_weight", "health_conditions", "calorie_target_mode", "created_at"],
    FoodLogs: ["timestamp", "line_user_id", "meal_type", "food_name", "calories", "protein", "carbs", "fat", "photo_url", "sugar", "sodium", "cholesterol", "ingredients", "phosphorus", "potassium"],
    WeightLogs: ["timestamp", "line_user_id", "weight"],
    ExerciseLogs: ["timestamp", "line_user_id", "exercise_name", "calories_burned", "duration_minutes", "reps", "source", "photo_url"]
  };
  const foods = [];
  for (let i = 0; i < 60; i++) foods.push([t(i % 20), i % 7 === 0 ? "Uother" : U, ["breakfast", "lunch", "dinner", "snack"][i % 4], "เมนู " + i, 400 + (i % 5) * 50, 20, 50, 10, "", 5, 600, 40, "ข้าว", 100, 300]);
  function sheets(extra) {
    return Object.assign({
      Users: createBloodTestSheet(oldHeaders.Users, [[U, "Tester", 175, 68, "male", 30, "moderately_active", 0, "", 72.1, "ความดันสูง", "auto", t(40)]]),
      FoodLogs: createBloodTestSheet(oldHeaders.FoodLogs, foods),
      WeightLogs: createBloodTestSheet(oldHeaders.WeightLogs, [[t(9), U, 73], [t(1), U, 72.1]]),
      ExerciseLogs: createBloodTestSheet(oldHeaders.ExerciseLogs, [[t(0), U, "วิ่ง", 250, 30, "", "manual", ""], [t(2), U, "สควอท", 100, "", 30, "manual", ""]])
    }, extra || {});
  }
  function run(sheetMap, userId) {
    const ctx = loadBpContext({
      SpreadsheetApp: { getActiveSpreadsheet: () => ({ getSheetByName: n => sheetMap[n] || null }) },
      CacheService: { getScriptCache: () => ({ get: () => null, put() {}, remove() {} }) },
      LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
      Utilities: { formatDate: fmt, getUuid: () => "u-u-i-d" },
      UrlFetchApp: { fetch: () => ({ getResponseCode: () => 404, getContentText: () => "" }) }
    });
    load("Db.js", ctx);
    load("Code.js", ctx);
    return ctx.getCombinedDashboardData(userId, "Tester");
  }
  function payloadProblems(value) {
    const bad = [];
    (function scan(v, p, depth) {
      if (depth > 12) return;
      if (Object.prototype.toString.call(v) === "[object Date]") bad.push(p + " is a Date");
      else if (typeof v === "function") bad.push(p + " is a function");
      else if (typeof v === "number" && !isFinite(v)) bad.push(p + " is " + v);
      else if (typeof v === "undefined") bad.push(p + " is undefined");
      else if (v && typeof v === "object") Object.keys(v).forEach(k => scan(v[k], p + "." + k, depth + 1));
    })(value, "data", 0);
    return bad;
  }

  // A: the live spreadsheet today (only the original sheets, old headers, no new sheets at all)
  const a = run(sheets(), U);
  assert.deepEqual(payloadProblems(a), []);
  assert.equal(a.summary.user.currentWeight, 72.1);
  assert.ok(a.summary.nutrition.consumed > 0, "today's food is counted");
  assert.equal(a.summary.exerciseStats.activeDays > 0, true);
  assert.equal(a.summary.appointments.hasAny, false);
  assert.equal(a.summary.bloodPressure.latest, null);

  // B: after initializeDatabase (new sheets and columns exist but are empty)
  const empty = (headers) => createBloodTestSheet(headers, []);
  const ctxH = loadBpContext();
  load("Db.js", ctxH);
  const migrated = sheets({
    BloodPressureLogs: empty(ctxH.BLOOD_PRESSURE_HEADERS), DailySteps: empty(ctxH.DAILY_STEPS_HEADERS), ImportLog: empty(ctxH.IMPORT_LOG_HEADERS),
    Appointments: empty(ctxH.APPOINTMENT_HEADERS), BloodTests: empty(["timestamp", "line_user_id", "sugar", "cholesterol", "triglycerides", "hdl", "ldl", "uric_acid", "bun", "creatinine", "test_date", "source", "fasting_hours", "hba1c", "egfr", "potassium", "phosphorus", "ast", "alt", "hemoglobin", "wbc", "platelets", "notes"])
  });
  assert.deepEqual(payloadProblems(run(migrated, U)), []);

  // C: legacy Appointments / BloodTests rows with old headers and Sheets-converted cells
  const legacy = sheets({
    Appointments: createBloodTestSheet(["timestamp", "line_user_id", "patient_name", "hospital_name", "appointment_date", "appointment_time", "department", "queue_number", "note", "created_at_str", "status"],
      [[t(3), U, "", "โรงพยาบาลน่าน", "25 พฤศจิกายน 2569", "10:30 น.", "อายุรกรรม", "-", "งดน้ำ", "x", ""]]),
    BloodTests: createBloodTestSheet(["timestamp", "line_user_id", "sugar", "cholesterol", "triglycerides", "hdl", "ldl", "uric_acid", "bun", "creatinine", "test_date", "source", "fasting_hours"],
      [[t(5), U, 104, 200, 150, 45, 130, 6, 14, 1, new Date("2026-11-02T00:00:00+07:00"), "manual", 10]])
  });
  const c = run(legacy, U);
  assert.deepEqual(payloadProblems(c), []);
  assert.equal(c.summary.appointments.upcoming.length + c.summary.appointments.past.length, 1);
  assert.equal(c.summary.bloodTest.testDate, "2026-11-02");

  // D: a brand-new LINE user is registered; the browser preview's mock ID and junk IDs are refused
  const registered = [];
  const fresh = loadBpContext({
    SpreadsheetApp: { getActiveSpreadsheet: () => ({ getSheetByName: n => sheets()[n] || null }) },
    CacheService: { getScriptCache: () => ({ get: () => null, put() {}, remove() {} }) },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    Utilities: { formatDate: fmt, getUuid: () => "u" },
    UrlFetchApp: { fetch: () => ({ getResponseCode: () => 404, getContentText: () => "" }) }
  });
  load("Db.js", fresh);
  load("Code.js", fresh);
  fresh.saveUser = u => { registered.push(u.line_user_id); return Object.assign({ daily_calorie_target: 2000 }, u); };
  fresh.getLineUserProfile = () => null;
  fresh.ensureUserRegistered("U00000000000000000000000000000abc", "ใหม่");
  assert.equal(registered.length, 1, "a real LINE user ID is registered");
  assert.equal(registered[0], "U00000000000000000000000000000abc");
  assert.throws(() => fresh.ensureUserRegistered("Umockeduser1234567890abcdef", "x"), /Invalid LINE user ID/);
  assert.throws(() => fresh.ensureUserRegistered("<script>", "x"), /Invalid LINE user ID/);
  assert.throws(() => fresh.getDailySummary("Umockeduser1234567890abcdef"), /Invalid LINE user ID/);
  assert.equal(registered.indexOf("Umockeduser1234567890abcdef"), -1, "no mock user was written to the sheet");
}

function testDashboardShowsLoadErrorsAndNeverRegistersMockUser() {
  const src = fs.readFileSync(path.join(root, "AppScript.html"), "utf8");
  function body(name) {
    const i = src.indexOf("function " + name + "(");
    assert.ok(i >= 0, name + " exists");
    return src.slice(i, src.indexOf("\n    }\n", i));
  }
  // The first-load skeleton hides #loading-text; every error path must lift it or the user sees
  // an endless skeleton instead of the message.
  assert.match(body("showError"), /classList\.remove\("is-initial"\)/);
  assert.match(src.slice(src.indexOf("initTimeout = setTimeout"), src.indexOf("}, 20000)")), /classList\.remove\("is-initial"\)/);
  // On the deployed web app (google.script.run exists) a missing user ID shows instructions, not a mock user
  const fb = body("fallbackToMock");
  assert.ok(fb.indexOf("google.script.run") >= 0 && fb.indexOf("showError(") >= 0 && fb.indexOf("showError(") < fb.indexOf("Umockeduser"), "deployed pages must bail out before the mock user is created");
}

function testDashboardPayloadSurvivesDateCellsFromSheets() {
  // Regression for "the dashboard stays on the skeleton": google.script.run returns null when the
  // result contains a Date. Sheets converts typed values ("12/5", "09:00", "1-2") into Date cells
  // and several of those raw cells are passed straight through to the page.
  const U = "U0123456789abcdef0123456789abcdef";
  const D = new Date("2026-05-12T00:00:00+07:00");   // what Sheets makes of the text "12/5"
  const T = new Date("1899-12-30T02:15:00Z");        // what Sheets makes of the text "09:00"
  const now = Date.now();
  const sheets = {
    Users: createBloodTestSheet(["line_user_id", "display_name", "height", "target_weight", "gender", "age", "activity_level", "daily_calorie_target", "current_weight", "health_conditions", "calorie_target_mode", "created_at"],
      [[U, "Tester", 175, 68, "male", 30, "moderately_active", 0, 72, "", "auto", D]]),
    FoodLogs: createBloodTestSheet(["timestamp", "line_user_id", "meal_type", "food_name", "calories", "protein", "carbs", "fat", "photo_url", "sugar", "sodium", "cholesterol", "ingredients", "phosphorus", "potassium"],
      [[new Date(now - 3600000), U, "lunch", D, 500, 20, 50, 10, D, 5, 600, 40, D, 100, 300]]),
    WeightLogs: createBloodTestSheet(["timestamp", "line_user_id", "weight"], [[new Date(now - 86400000), U, 72]]),
    ExerciseLogs: createBloodTestSheet(["timestamp", "line_user_id", "exercise_name", "calories_burned", "duration_minutes", "reps", "source", "photo_url"],
      [[new Date(now - 3600000), U, D, 200, T, D, D, D]]),
    Appointments: createBloodTestSheet(["timestamp", "line_user_id", "patient_name", "hospital_name", "appointment_date", "appointment_time", "department", "queue_number", "note", "created_at_str", "status"],
      [[new Date(now - 86400000), U, D, D, "25 พฤศจิกายน 2569", T, D, D, D, D, ""]]),
    BloodTests: createBloodTestSheet(["timestamp", "line_user_id", "sugar", "test_date", "source", "fasting_hours", "notes"],
      [[new Date(now - 86400000), U, 104, D, D, T, D]])
  };
  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const ctx = loadBpContext({
    SpreadsheetApp: { getActiveSpreadsheet: () => ({ getSheetByName: n => sheets[n] || null }) },
    CacheService: { getScriptCache: () => ({ get: () => null, put() {}, remove() {} }) },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    Utilities: {
      getUuid: () => "u",
      formatDate: (d, tz, f) => {
        const x = new Date(d.getTime() + 7 * 3600000), p = n => String(n).padStart(2, "0");
        const map = { yyyy: x.getUTCFullYear(), yy: String(x.getUTCFullYear()).slice(2), MMM: MONTHS[x.getUTCMonth()], MM: p(x.getUTCMonth() + 1), dd: p(x.getUTCDate()), HH: p(x.getUTCHours()), mm: p(x.getUTCMinutes()) };
        return f.replace(/yyyy|yy|MMM|MM|dd|HH|mm/g, k => map[k]);
      }
    },
    UrlFetchApp: { fetch: () => ({ getResponseCode: () => 404, getContentText: () => "" }) }
  });
  load("Db.js", ctx);
  load("Code.js", ctx);

  const data = ctx.getCombinedDashboardData(U, "Tester");
  const problems = [];
  (function scan(v, p, depth) {
    if (depth > 14) return;
    if (Object.prototype.toString.call(v) === "[object Date]") problems.push(p + " is a Date");
    else if (typeof v === "function") problems.push(p + " is a function");
    else if (typeof v === "undefined") problems.push(p + " is undefined");
    else if (typeof v === "number" && !isFinite(v)) problems.push(p + " is " + v);
    else if (v && typeof v === "object") Object.keys(v).forEach(k => scan(v[k], p + "." + k, depth + 1));
  })(data, "data", 0);
  assert.deepEqual(problems, [], "nothing the page cannot receive");
  assert.doesNotThrow(() => JSON.stringify(data));
  assert.ok(data.summary.user.displayName, "the dashboard still gets its data");
  assert.equal(typeof data.summary.foodList[0].name, "string", "a Date food name became text");

  // The helper itself
  const safe = ctx.makeClientSafe_({ d: new Date("2026-05-12T05:30:00Z"), bad: new Date("x"), n: NaN, i: Infinity, u: undefined, f() {}, nested: [{ x: new Date("2026-01-01T00:00:00Z") }, null, 3] });
  assert.equal(safe.d, "2026-05-12 12:30", "shown in Thai time");
  assert.equal(safe.bad, "");
  assert.equal(safe.n, 0);
  assert.equal(safe.i, 0);
  assert.equal(safe.u, null);
  assert.equal("f" in safe, false);
  assert.equal(safe.nested[0].x, "2026-01-01 07:00");
  assert.equal(safe.nested[1], null);
  assert.equal(safe.nested[2], 3);
}

function testDashboardRejectsNullServerResult() {
  const src = fs.readFileSync(path.join(root, "AppScript.html"), "utf8");
  const handler = src.slice(src.indexOf(".withSuccessHandler(function(data) {"), src.indexOf(".getCombinedDashboardData(userId, displayName)"));
  assert.ok(handler.indexOf("!data || !data.summary") >= 0 && handler.indexOf("!data || !data.summary") < handler.indexOf("JSON.stringify(data.summary)"),
    "a null result (what google.script.run gives for non-serialisable data) must be reported before data.summary is read");
}

function testSlowLoadShowsProgressAndRetryNotMock() {
  const src = fs.readFileSync(path.join(root, "AppScript.html"), "utf8");
  const dash = fs.readFileSync(path.join(root, "Dashboard.html"), "utf8");
  assert.ok(dash.indexOf('id="load-status"') >= 0, "loading screen needs a visible progress line");
  const start = src.indexOf("initTimeout = setTimeout(");
  const block = src.slice(start, src.indexOf("}, 20000);", start));
  assert.ok(start > 0 && block.length > 0, "slow-load handler must exist (20s)");
  assert.ok(block.indexOf('classList.remove("is-initial")') >= 0, "slow-load message must not stay hidden behind the skeleton");
  assert.ok(block.indexOf("retryLoad()") >= 0, "slow-load message must offer a retry button");
  assert.ok(block.indexOf("onServer ? \"\"") >= 0, "mock-mode button must not be offered on the deployed page");
  assert.ok(src.indexOf("function stopLoadStatus") >= 0 && src.split("stopLoadStatus();").length >= 4,
    "progress timer must stop on success and on error");
}

function testDashboardPageLoadStaysLightOnPhones() {
  const dash = fs.readFileSync(path.join(root, "Dashboard.html"), "utf8");
  const css = fs.readFileSync(path.join(root, "Styles.html"), "utf8");
  const src = fs.readFileSync(path.join(root, "AppScript.html"), "utf8");
  // Nothing from a CDN may hold the first paint, and the 124 KB LIFF SDK is parsed after the skeleton
  assert.match(dash, /<script defer src="[^"]*chart\.umd\.min\.js"><\/script>/);
  assert.match(dash, /fonts\.googleapis\.com[^>]*media="print" onload="this\.media='all'"/);
  assert.ok(dash.indexOf('include("LiffSdk")') > dash.indexOf('id="loading-screen"'), "LIFF SDK must come after the loading skeleton");
  assert.ok(dash.indexOf('include("LiffSdk")') < dash.indexOf('include("AppScript")'), "LIFF SDK must still load before AppScript");
  // Hidden full-screen blurred overlays made Android WebViews drop painted content (blank areas)
  assert.ok(css.indexOf("backdrop-filter") < 0, "no backdrop-filter: it is costly on LINE's Android WebView");
  [".modal-overlay {", ".sheet-overlay {", ".chat-panel {"].forEach(function(sel) {
    assert.ok(new RegExp(sel.replace(/[.{]/g, "\\$&") + "[^}]*visibility: hidden").test(css), sel + " must be visibility:hidden while closed");
  });
  // Chart.js is deferred: defaults may only be touched once it exists, and charts do not animate
  assert.match(src, /function applyChartDefaults\(\) \{\s*if \(chartDefaultsApplied \|\| typeof Chart === "undefined"\) return;\s*Chart\.defaults\.animation = false;/);
  assert.ok(src.indexOf("chart.update()") < 0, "switching tabs must not re-render every chart");
  // Every save path that shows the overlay can get it back off the screen
  const settings = src.slice(src.indexOf("function saveSettings"), src.indexOf(".updateUserSettings("));
  assert.ok(settings.indexOf("withFailureHandler") >= 0, "settings save needs a failure handler");
  assert.match(src, /function showLoadingOverlay[\s\S]*?overlayWatchdog = setTimeout/);
}

function testDashboardCacheOnlyShowsTodaysData() {
  const src = fs.readFileSync(path.join(root, "AppScript.html"), "utf8").replace(/\r\n/g, "\n");
  const fn = name => {
    const i = src.indexOf("function " + name + "(");
    assert.ok(i >= 0, name + " exists");
    return src.slice(i, src.indexOf("\n    }\n", i) + 6);
  };
  const store = {};
  const ctx = vm.createContext({
    window: { localStorage: { getItem: k => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); } } },
    google: { script: { run: {} } },
    currentUserId: "U0123456789abcdef0123456789abcdef",
    renderingFromCache: false,
    DASH_CACHE_PREFIX: "dash_cache_v1_",
    JSON, Date
  });
  vm.runInContext(["thaiDateKey", "canCacheDashboard", "readDashboardCache", "writeDashboardCache"].map(fn).join("\n"), ctx);
  const summary = { user: { displayName: "A" }, nutrition: { net: 1 } };
  vm.runInContext("writeDashboardCache('summary', " + JSON.stringify(summary) + "); writeDashboardCache('routines', [{ id: 1 }]);", ctx);
  const hit = vm.runInContext("readDashboardCache(currentUserId)", ctx);
  assert.equal(hit.summary.user.displayName, "A");
  assert.equal(hit.routines.length, 1);
  // Data rendered from the cache must not be written back (it would look fresher than it is)
  const savedAt = JSON.parse(store["dash_cache_v1_U0123456789abcdef0123456789abcdef"]).savedAt;
  vm.runInContext("renderingFromCache = true; writeDashboardCache('summary', { user: {}, nutrition: {} }); renderingFromCache = false;", ctx);
  assert.equal(JSON.parse(store["dash_cache_v1_U0123456789abcdef0123456789abcdef"]).savedAt, savedAt);
  // Yesterday's (Thai time) cache must never be shown as today's numbers
  const old = JSON.parse(store["dash_cache_v1_U0123456789abcdef0123456789abcdef"]);
  old.savedAt = Date.now() - 86400000;
  store["dash_cache_v1_U0123456789abcdef0123456789abcdef"] = JSON.stringify(old);
  assert.equal(vm.runInContext("readDashboardCache(currentUserId)", ctx), null);
  // Another user on the same phone gets nothing; broken storage does not throw
  assert.equal(vm.runInContext("readDashboardCache('Uffffffffffffffffffffffffffffffff')", ctx), null);
  vm.runInContext("window.localStorage = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } };", ctx);
  assert.equal(vm.runInContext("readDashboardCache(currentUserId)", ctx), null);
  assert.doesNotThrow(() => vm.runInContext("writeDashboardCache('summary', { user: {} })", ctx));
}

testSlowLoadShowsProgressAndRetryNotMock();
testDashboardPageLoadStaysLightOnPhones();
testDashboardCacheOnlyShowsTodaysData();
testSpreadsheetFallback();
testWeightUpdateHappensAfterLockRelease();
testWorkoutImageRouting();
testUnsupportedImageDoesNotCreateLog();
testCustomMealLogging();
testSendLineMessagePreservesQuota();
testSendFlexFoodLogSchema();
testBloodTestWriteHoldsLock();
testClassifyValue();
testClassifyBloodPressure();
testClientHealthRulesScriptMatchesServer();
testDashboardTemplateAssembles();
testDoGetPassesWhitelistedPage();
testAnalyzeBloodTestImage();
testParseBloodPressureText();
testValidateAndSummarizeBloodPressure();
testLogBloodPressureWritesRowUnderLock();
testBloodPressureTextAndPostbackRouting();
testBloodPressureFlexSchema();
testLabUnitConversion();
testOcrConvertsSiUnits();
testBloodTestHistoryEditAndBlankCells();
testExerciseParseAndEstimate();
testSummarizeExercise();
testLogExerciseStoresDetailColumns();
testExerciseTextRouting();
testClientExerciseScriptMatchesServer();
testDarkThemeOverridesSurfaceTokens();
testComputeWeeklySummaryAndAdvice();
testSendWeeklySummariesRespectsOptOutAndSkipsEmptyWeeks();
testNormalizeHealthImportItems();
testImportHealthDataAuthDedupAndWrites();
testDoPostRoutesHealthImport();
testDbStepsImportLogAndWeightTimestamp();
testParseThaiDateAndTime();
testNormalizeAppointmentInput();
testBuildAppointmentSchedule();
testParseAppointmentText();
testAppointmentChatFlow();
testAppointmentStorage();
testAnalyzeAppointmentImage();
testSaveUserAppointmentApi();
testClientAppointmentScriptMatchesServer();
testWeeklySummaryIncludesAppointments();
testBuildAppointmentReminders();
testSendAppointmentReminders();
testAppointmentReminderSetting();
testAppsScriptFilesLoadInAnyOrder();
testClaspPushesEveryRuntimeFileAndNothingElse();
testChatRoutingWithRealisticMessages();
testGeminiModelSelection();
testGeminiOutageDoesNotLogInventedFood();
testDiagnosticsReportsRealGeminiStatus();
testDashboardDataPathWithRealisticSheets();
testDashboardShowsLoadErrorsAndNeverRegistersMockUser();
testDashboardPayloadSurvivesDateCellsFromSheets();
testDashboardRejectsNullServerResult();
console.log("Smoke tests passed (60/60)");


