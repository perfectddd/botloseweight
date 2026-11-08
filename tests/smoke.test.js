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
  const server = load("HealthRules.js", { console });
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
console.log("Smoke tests passed (14/14)");


