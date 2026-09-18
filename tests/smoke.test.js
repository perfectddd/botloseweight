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

testSpreadsheetFallback();
testWeightUpdateHappensAfterLockRelease();
testWorkoutImageRouting();
testUnsupportedImageDoesNotCreateLog();
testCustomMealLogging();
testSendLineMessagePreservesQuota();
testSendFlexFoodLogSchema();
console.log("Smoke tests passed (7/7)");


