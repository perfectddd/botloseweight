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

testSpreadsheetFallback();
testWeightUpdateHappensAfterLockRelease();
testWorkoutImageRouting();
testUnsupportedImageDoesNotCreateLog();
testCustomMealLogging();
console.log("Smoke tests passed (5/5)");
