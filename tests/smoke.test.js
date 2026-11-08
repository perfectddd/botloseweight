const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.resolve(__dirname, "..");

// Apps Script shares one global scope across files; Db.js/Code.js rely on these helpers.
const SHARED_LIBS = ["HealthRules.js", "BloodPressure.js", "Exercise.js"];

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
      setValues: values => { data[row - 1] = values[0].slice(); }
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
  assert.equal(appended[headers.indexOf("test_date")], "2026-11-05");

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
console.log("Smoke tests passed (27/27)");


