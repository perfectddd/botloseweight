/**
 * Database Layer for LINE Food Tracker (Google Sheets)
 * Handles sheet initialization, data read/write, BMR/TDEE logic, and daily summary calculations.
 */

// Global config - uses active spreadsheet by default
// Global cache to avoid opening the spreadsheet multiple times in the same request
var _cachedSpreadsheet = null;
var _sheetDataCache = {};

/** Optional ExerciseLogs columns added in phase 3 (older sheets are migrated). */
var EXERCISE_EXTRA_HEADERS = [
  "exercise_type", "intensity", "rpe", "distance_km", "sets", "weight_kg",
  "avg_heart_rate", "steps", "met", "notes"
];

/**
 * Forces Google Sheets to keep a value as text. Without it "2026-12-15" becomes a date
 * cell and "09:00" a time cell; time cells are stored on 30 Dec 1899, when Bangkok's
 * offset was local mean time (+6:42), so reading them back in GMT+7 shifts the minutes.
 * The apostrophe is not part of the stored value; readers strip it anyway (see stripTextCell_).
 */
function textCell_(value) {
  var s = String(value === undefined || value === null ? "" : value);
  return s ? "'" + s : "";
}

function stripTextCell_(value) {
  return String(value === undefined || value === null ? "" : value).replace(/^'/, "").trim();
}

/** Appointments sheet columns; appointment_iso and time_24 (added later) drive sorting and countdowns. */
var APPOINTMENT_HEADERS = [
  "timestamp", "line_user_id", "patient_name", "hospital_name",
  "appointment_date", "appointment_time", "department", "queue_number",
  "note", "created_at_str", "status", "appointment_iso", "time_24"
];

/** Daily step totals imported from the phone (one row per user, day and source). */
var DAILY_STEPS_HEADERS = ["timestamp", "line_user_id", "day_index", "date", "steps", "source"];

/** Keys of items already imported from the phone, so retries never create duplicates. */
var IMPORT_LOG_HEADERS = ["timestamp", "line_user_id", "key", "type", "source"];

var BLOOD_PRESSURE_HEADERS = [
  "timestamp", "line_user_id", "measured_at", "systolic", "diastolic", "pulse",
  "period", "arm", "position", "irregular_heartbeat", "source", "note"
];
function getSpreadsheet() {
  if (_cachedSpreadsheet) return _cachedSpreadsheet;
  try {
    _cachedSpreadsheet = SpreadsheetApp.getActiveSpreadsheet();
    if (_cachedSpreadsheet) return _cachedSpreadsheet;
  } catch (e) {
    Logger.log("No active spreadsheet available: " + e.message);
  }

  var sheetId = PropertiesService.getScriptProperties().getProperty("SPREADSHEET_ID");
  if (sheetId) {
    _cachedSpreadsheet = SpreadsheetApp.openById(sheetId);
    return _cachedSpreadsheet;
  }
  throw new Error("Cannot access spreadsheet. Please bind the script to a sheet or set SPREADSHEET_ID in Script Properties.");
}

/**
 * google.script.run silently hands the page `null` when the value a server function returns
 * contains a Date (or a function). Sheets turns many typed values into Date cells (a queue
 * number like "12/5", a time like "09:00", ...), and raw cell values are passed through to the
 * dashboard, so every payload for the page goes through this first: Dates become text,
 * non-finite numbers become 0, undefined becomes null.
 */
function makeClientSafe_(value, depth) {
  depth = depth || 0;
  if (value === null || value === undefined) return null;
  if (Object.prototype.toString.call(value) === "[object Date]") {
    if (isNaN(value.getTime())) return "";
    try {
      return Utilities.formatDate(value, "GMT+7", "yyyy-MM-dd HH:mm");
    } catch (e) {
      return value.toISOString();
    }
  }
  if (typeof value === "number") return isFinite(value) ? value : 0;
  if (typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "function" || depth > 25) return null;
  if (Array.isArray(value)) {
    return value.map(function(item) { return makeClientSafe_(item, depth + 1); });
  }
  if (typeof value === "object") {
    var out = {};
    Object.keys(value).forEach(function(key) {
      if (typeof value[key] !== "function") out[key] = makeClientSafe_(value[key], depth + 1);
    });
    return out;
  }
  return String(value);
}

/** LINE user IDs are "U" followed by 32 hex characters. */
function isLineUserId(userId) {
  return /^U[0-9a-f]{32}$/i.test(String(userId || ""));
}

function sanitizeUserId(userId) {
  if (!userId) return "";
  return String(userId).replace(/^["']|["']$/g, "").trim();
}

/**
 * Initializes the required sheets and headers if they do not exist.
 * Run this function once manually in the Apps Script editor to set up your sheet!
 */
function initializeDatabase() {
  var ss = getSpreadsheet();
  
  var sheetsConfig = {
    "Users": [
      "line_user_id", "display_name", "height", "target_weight", 
      "gender", "age", "activity_level", "daily_calorie_target", 
      "google_fit_token", "current_weight", "health_conditions", "calorie_target_mode", "created_at",
      "weekly_summary", "appointment_reminder"
    ],
    "FoodLogs": [
      "timestamp", "line_user_id", "meal_type", "food_name", 
      "calories", "protein", "carbs", "fat", "photo_url",
      "sugar", "sodium", "cholesterol", "ingredients", "phosphorus", "potassium"
    ],
    "WeightLogs": [
      "timestamp", "line_user_id", "weight"
    ],
    "ExerciseLogs": [
      "timestamp", "line_user_id", "exercise_name", "calories_burned", 
      "duration_minutes", "reps", "source", "photo_url"
    ].concat(EXERCISE_EXTRA_HEADERS),
    "DebugLogs": [
      "timestamp", "event_type", "user_id", "error_message", "stack_trace", "details"
    ],
    "WorkoutRoutines": [
      "timestamp", "line_user_id", "routine_name", "exercises_json"
    ],
    "BloodTests": [
      "timestamp", "line_user_id", "sugar", "cholesterol", "triglycerides", 
      "hdl", "ldl", "uric_acid", "bun", "creatinine", "test_date", "source", "fasting_hours",
      "hba1c", "egfr", "potassium", "phosphorus", "ast", "alt", "hemoglobin", "wbc", "platelets", "notes"
    ],
    "Appointments": APPOINTMENT_HEADERS,
    "BloodPressureLogs": BLOOD_PRESSURE_HEADERS,
    "DailySteps": DAILY_STEPS_HEADERS,
    "ImportLog": IMPORT_LOG_HEADERS
  };

  for (var sheetName in sheetsConfig) {
    var sheet = ss.getSheetByName(sheetName);
    if (!sheet) {
      sheet = ss.insertSheet(sheetName);
      sheet.appendRow(sheetsConfig[sheetName]);
      // Format headers as bold and freeze the first row
      sheet.getRange(1, 1, 1, sheetsConfig[sheetName].length).setFontWeight("bold");
      sheet.setFrozenRows(1);
    }
  }
  
  // Ensure existing spreadsheets are migrated to have the new columns
  updateDatabaseSchema();
  
  Logger.log("Database initialized successfully!");
  return "Initialization complete. All sheets are ready.";
}

/**
 * Migrates existing spreadsheet FoodLogs schema to include sugar, sodium, cholesterol, and ingredients.
 */
function updateDatabaseSchema() {
  try {
    var ss = getSpreadsheet();
    var foodLogsSheet = ss.getSheetByName("FoodLogs");
    if (foodLogsSheet) {
      var lastCol = foodLogsSheet.getLastColumn();
      if (lastCol > 0) {
        var headers = foodLogsSheet.getRange(1, 1, 1, lastCol).getValues()[0];
        var requiredHeaders = ["sugar", "sodium", "cholesterol", "ingredients", "phosphorus", "potassium"];
        var missingHeaders = [];
        
        requiredHeaders.forEach(function(h) {
          if (headers.indexOf(h) === -1) {
            missingHeaders.push(h);
          }
        });
        
        if (missingHeaders.length > 0) {
          Logger.log("Updating FoodLogs schema. Adding missing headers: " + missingHeaders.join(", "));
          var writeCol = lastCol + 1;
          var range = foodLogsSheet.getRange(1, writeCol, 1, missingHeaders.length);
          range.setValues([missingHeaders]);
          range.setFontWeight("bold");
          
          // Clear internal caches
          delete _sheetDataCache["FoodLogs"];
        }
      }
    }
    
    // Migrate ExerciseLogs schema to include reps
    var exerciseLogsSheet = ss.getSheetByName("ExerciseLogs");
    if (exerciseLogsSheet) {
      var lastCol = exerciseLogsSheet.getLastColumn();
      if (lastCol > 0) {
        var headers = exerciseLogsSheet.getRange(1, 1, 1, lastCol).getValues()[0];
        if (headers.indexOf("reps") === -1) {
          Logger.log("Updating ExerciseLogs schema. Adding missing header: reps");
          var writeCol = lastCol + 1;
          var range = exerciseLogsSheet.getRange(1, writeCol, 1, 1);
          range.setValues([["reps"]]);
          range.setFontWeight("bold");
          delete _sheetDataCache["ExerciseLogs"];
        }
        
        // Double check source and photo columns just in case
        headers = exerciseLogsSheet.getRange(1, 1, 1, exerciseLogsSheet.getLastColumn()).getValues()[0];
        if (headers.indexOf("source") === -1) {
          Logger.log("Updating ExerciseLogs schema. Adding missing header: source");
          var writeCol = exerciseLogsSheet.getLastColumn() + 1;
          var range = exerciseLogsSheet.getRange(1, writeCol, 1, 1);
          range.setValues([["source"]]);
          range.setFontWeight("bold");
          delete _sheetDataCache["ExerciseLogs"];
        }

        headers = exerciseLogsSheet.getRange(1, 1, 1, exerciseLogsSheet.getLastColumn()).getValues()[0];
        if (headers.indexOf("photo_url") === -1) {
          Logger.log("Updating ExerciseLogs schema. Adding missing header: photo_url");
          var photoWriteCol = exerciseLogsSheet.getLastColumn() + 1;
          var photoRange = exerciseLogsSheet.getRange(1, photoWriteCol, 1, 1);
          photoRange.setValues([["photo_url"]]);
          photoRange.setFontWeight("bold");
          delete _sheetDataCache["ExerciseLogs"];
        }

        headers = exerciseLogsSheet.getRange(1, 1, 1, exerciseLogsSheet.getLastColumn()).getValues()[0];
        var missingExerciseCols = EXERCISE_EXTRA_HEADERS.filter(function(h) { return headers.indexOf(h) === -1; });
        if (missingExerciseCols.length > 0) {
          Logger.log("Updating ExerciseLogs schema. Adding: " + missingExerciseCols.join(", "));
          exerciseLogsSheet.getRange(1, exerciseLogsSheet.getLastColumn() + 1, 1, missingExerciseCols.length)
            .setValues([missingExerciseCols]).setFontWeight("bold");
          delete _sheetDataCache["ExerciseLogs"];
        }
      }
    }
    
    // Migrate Users schema to include current_weight and health conditions
    var usersSheet = ss.getSheetByName("Users");
    if (usersSheet) {
      var lastCol = usersSheet.getLastColumn();
      if (lastCol > 0) {
        var headers = usersSheet.getRange(1, 1, 1, lastCol).getValues()[0];
        if (headers.indexOf("current_weight") === -1) {
          Logger.log("Updating Users schema. Adding missing header: current_weight");
          var writeCol = lastCol + 1;
          var range = usersSheet.getRange(1, writeCol, 1, 1);
          range.setValues([["current_weight"]]);
          range.setFontWeight("bold");
          delete _sheetDataCache["Users"];
        }
        headers = usersSheet.getRange(1, 1, 1, usersSheet.getLastColumn()).getValues()[0];
        if (headers.indexOf("health_conditions") === -1) {
          var conditionsCol = usersSheet.getLastColumn() + 1;
          usersSheet.getRange(1, conditionsCol, 1, 1).setValues([["health_conditions"]]).setFontWeight("bold");
          delete _sheetDataCache["Users"];
        }
        headers = usersSheet.getRange(1, 1, 1, usersSheet.getLastColumn()).getValues()[0];
        if (headers.indexOf("calorie_target_mode") === -1) {
          var targetModeCol = usersSheet.getLastColumn() + 1;
          usersSheet.getRange(1, targetModeCol, 1, 1).setValues([["calorie_target_mode"]]).setFontWeight("bold");
          delete _sheetDataCache["Users"];
        }
        headers = usersSheet.getRange(1, 1, 1, usersSheet.getLastColumn()).getValues()[0];
        if (headers.indexOf("weekly_summary") === -1) {
          usersSheet.getRange(1, usersSheet.getLastColumn() + 1, 1, 1).setValues([["weekly_summary"]]).setFontWeight("bold");
          delete _sheetDataCache["Users"];
        }
        headers = usersSheet.getRange(1, 1, 1, usersSheet.getLastColumn()).getValues()[0];
        if (headers.indexOf("appointment_reminder") === -1) {
          usersSheet.getRange(1, usersSheet.getLastColumn() + 1, 1, 1).setValues([["appointment_reminder"]]).setFontWeight("bold");
          delete _sheetDataCache["Users"];
        }
      }
    }

    var bloodTestsSheet = ss.getSheetByName("BloodTests");
    if (bloodTestsSheet && bloodTestsSheet.getLastColumn() > 0) {
      var bloodHeaders = bloodTestsSheet.getRange(1, 1, 1, bloodTestsSheet.getLastColumn()).getValues()[0];
      var bloodRequired = ["test_date", "source", "fasting_hours", "hba1c", "egfr", "potassium", "phosphorus", "ast", "alt", "hemoglobin", "wbc", "platelets", "notes"];
      var missingBlood = bloodRequired.filter(function(h) { return bloodHeaders.indexOf(h) === -1; });
      if (missingBlood.length > 0) {
        var bloodWriteCol = bloodTestsSheet.getLastColumn() + 1;
        bloodTestsSheet.getRange(1, bloodWriteCol, 1, missingBlood.length).setValues([missingBlood]).setFontWeight("bold");
        delete _sheetDataCache["BloodTests"];
      }
    }
    
    // Ensure Appointments sheet exists
    var appointmentsSheet = ss.getSheetByName("Appointments");
    if (!appointmentsSheet) {
      appointmentsSheet = ss.insertSheet("Appointments");
      appointmentsSheet.appendRow(APPOINTMENT_HEADERS);
      appointmentsSheet.getRange(1, 1, 1, APPOINTMENT_HEADERS.length).setFontWeight("bold");
      appointmentsSheet.setFrozenRows(1);
    } else if (appointmentsSheet.getLastColumn() > 0) {
      var aptCurrent = appointmentsSheet.getRange(1, 1, 1, appointmentsSheet.getLastColumn()).getValues()[0];
      var aptMissing = APPOINTMENT_HEADERS.filter(function(h) { return aptCurrent.indexOf(h) === -1; });
      if (aptMissing.length > 0) {
        appointmentsSheet.getRange(1, appointmentsSheet.getLastColumn() + 1, 1, aptMissing.length)
          .setValues([aptMissing]).setFontWeight("bold");
        delete _sheetDataCache["Appointments"];
      }
    }

    // Ensure the phase 1 and phase 5 sheets exist
    [["BloodPressureLogs", BLOOD_PRESSURE_HEADERS], ["DailySteps", DAILY_STEPS_HEADERS], ["ImportLog", IMPORT_LOG_HEADERS]].forEach(function(def) {
      if (!ss.getSheetByName(def[0])) {
        var extraSheet = ss.insertSheet(def[0]);
        extraSheet.appendRow(def[1]);
        extraSheet.getRange(1, 1, 1, def[1].length).setFontWeight("bold");
        extraSheet.setFrozenRows(1);
      }
    });
  } catch (err) {
    Logger.log("Failed to update database schema: " + err.message);
  }
}

/**
 * Helper to convert sheet data to array of JSON objects
 */
function getSheetDataAsJson(sheetName) {
  if (_sheetDataCache[sheetName]) {
    return _sheetDataCache[sheetName];
  }
  var ss = getSpreadsheet();
  var sheet = ss.getSheetByName(sheetName);
  if (!sheet) return [];
  
  var data = sheet.getDataRange().getValues();
  if (data.length <= 1) return [];
  
  var headers = data[0];
  var rows = [];
  
  for (var i = 1; i < data.length; i++) {
    // Skip empty rows (where the first cell is empty, e.g. timestamp or line_user_id)
    if (data[i][0] === "" || data[i][0] === null || data[i][0] === undefined) {
      continue;
    }
    var row = {};
    for (var j = 0; j < headers.length; j++) {
      row[headers[j]] = data[i][j];
    }
    row._rowIndex = i + 1; // 1-indexed row number in Google Sheet
    rows.push(row);
  }
  _sheetDataCache[sheetName] = rows;
  return rows;
}

/**
 * Gets a user profile by LINE User ID (with CacheService optimization)
 */
function getUser(lineUserId) {
  lineUserId = sanitizeUserId(lineUserId);
  if (!lineUserId) return null;
  
  var cache = CacheService.getScriptCache();
  try {
    var cached = cache.get("user_" + lineUserId);
    if (cached) {
      return JSON.parse(cached);
    }
  } catch (e) {
    Logger.log("Cache read error: " + e.message);
  }
  
  // Cache miss - read spreadsheet
  var users = getSheetDataAsJson("Users");
  for (var i = 0; i < users.length; i++) {
    if (sanitizeUserId(users[i].line_user_id) === lineUserId) {
      try {
        cache.put("user_" + lineUserId, JSON.stringify(users[i]), 600); // Cache for 10 mins
      } catch (e) {
        Logger.log("Cache write error: " + e.message);
      }
      return users[i];
    }
  }
  return null;
}

/**
 * Saves or updates a user profile (clears/updates cache)
 */
function saveUser(userObj) {
  if (!userObj) return null;
  userObj.line_user_id = sanitizeUserId(userObj.line_user_id);
  if (!userObj.line_user_id) return null;

  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(15000);
    var ss = getSpreadsheet();
    var sheet = ss.getSheetByName("Users");
    if (!sheet) initializeDatabase();
    sheet = ss.getSheetByName("Users");
    
    // Fetch existing user to check row index
    var user = getUser(userObj.line_user_id);
    var headers = sheet.getDataRange().getValues()[0];
    
    // Calculate recommended target calories based on profile if not already set
    if (!userObj.daily_calorie_target) {
      if (userObj.height && userObj.target_weight && userObj.gender && userObj.age) {
        userObj.daily_calorie_target = calculateRecommendedCalories(userObj);
      } else {
        userObj.daily_calorie_target = 2000; // Default fallback
      }
    }

    var rowValues = headers.map(function(h) {
      if (userObj.hasOwnProperty(h)) {
        return userObj[h];
      }
      // Maintain old values on update
      if (user && user.hasOwnProperty(h)) {
        return user[h];
      }
      if (h === "created_at") return new Date();
      return "";
    });

    if (user) {
      // Update existing row
      var range = sheet.getRange(user._rowIndex, 1, 1, headers.length);
      range.setValues([rowValues]);
    } else {
      // Insert new row
      sheet.appendRow(rowValues);
    }
    
    // Evict old cache and save new value
    var cache = CacheService.getScriptCache();
    try {
      cache.remove("user_" + userObj.line_user_id);
    } catch(e) {}
    delete _sheetDataCache["Users"];
    return getUser(userObj.line_user_id);
  } finally {
    lock.releaseLock();
  }
}

/**
 * Calculates recommended daily calories using Mifflin-St Jeor formula for weight loss
 */
function calculateRecommendedCalories(user) {
  var weight = parseFloat(user.weight || getLatestWeight(user.line_user_id) || user.target_weight);
  var height = parseInt(user.height);
  var age = parseInt(user.age);
  var gender = user.gender; // 'male' or 'female'
  var activity = user.activity_level || "sedentary"; // sedentary, lightly_active, moderately_active, very_active
  
  if (!weight || !height || !age || !gender) return 2000;
  
  // 1. Calculate BMR
  var bmr = 0;
  if (gender.toLowerCase() === "male" || gender.toLowerCase() === "ชาย") {
    bmr = 10 * weight + 6.25 * height - 5 * age + 5;
  } else {
    bmr = 10 * weight + 6.25 * height - 5 * age - 161;
  }
  
  // 2. Calculate TDEE
  var activityMultipliers = {
    "sedentary": 1.2,
    "lightly_active": 1.375,
    "moderately_active": 1.55,
    "very_active": 1.725
  };
  var multiplier = activityMultipliers[activity] || 1.2;
  var tdee = bmr * multiplier;
  
  // 3. Apply Calorie Deficit for weight loss (-500 kcal for approx 0.5 kg loss/week)
  var deficit = 500;
  var target = Math.round(tdee - deficit);
  
  // Safety check: Never recommend below 1200 kcal for general health safety
  return Math.max(1200, target);
}

/**
 * Logs a food item
 */
function logFood(lineUserId, mealType, foodName, calories, protein, carbs, fat, photoUrl, sugar, sodium, cholesterol, ingredients, phosphorus, potassium) {
  lineUserId = sanitizeUserId(lineUserId);
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(15000);
    var ss = getSpreadsheet();
    var sheet = ss.getSheetByName("FoodLogs");
    if (!sheet) initializeDatabase();
    sheet = ss.getSheetByName("FoodLogs");
    
    // Make sure existing sheets are updated (migration safety)
    updateDatabaseSchema();
    
    var headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
    var dataRow = new Array(headers.length).fill("");
    
    var record = {
      "timestamp": new Date(),
      "line_user_id": lineUserId,
      "meal_type": mealType || "snack",
      "food_name": foodName,
      "calories": Math.round(calories || 0),
      "protein": Math.round(protein || 0),
      "carbs": Math.round(carbs || 0),
      "fat": Math.round(fat || 0),
      "photo_url": photoUrl || "",
      "sugar": Math.round(sugar || 0),
      "sodium": Math.round(sodium || 0),
      "cholesterol": Math.round(cholesterol || 0),
      "ingredients": ingredients || "",
      "phosphorus": Math.round(phosphorus || 0),
      "potassium": Math.round(potassium || 0)
    };
    
    for (var i = 0; i < headers.length; i++) {
      var h = headers[i];
      if (record.hasOwnProperty(h)) {
        dataRow[i] = record[h];
      }
    }
    
    sheet.appendRow(dataRow);
    delete _sheetDataCache["FoodLogs"];
    return true;
  } finally {
    lock.releaseLock();
  }
}

/**
 * Logs a weight reading
 */
function logWeight(lineUserId, weight, measuredAt) {
  lineUserId = sanitizeUserId(lineUserId);
  var parsedWeight = parseFloat(weight);
  if (!lineUserId || !isFinite(parsedWeight) || parsedWeight <= 0) {
    throw new Error("Invalid user ID or weight value.");
  }
  var isLatestReading = true;
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(15000);
    var ss = getSpreadsheet();
    var sheet = ss.getSheetByName("WeightLogs");
    if (!sheet) initializeDatabase();
    sheet = ss.getSheetByName("WeightLogs");

    var when = measuredAt ? parseSafeDate(measuredAt) : null;
    if (when && when.getTime() > Date.now() + 5 * 60 * 1000) when = null;
    if (when) {
      // An older reading (e.g. imported late) must not replace the current profile weight
      var existing = getSheetDataAsJson("WeightLogs");
      for (var w = 0; w < existing.length; w++) {
        if (sanitizeUserId(existing[w].line_user_id) !== lineUserId) continue;
        var existingTime = parseSafeDate(existing[w].timestamp);
        if (existingTime && existingTime.getTime() > when.getTime()) isLatestReading = false;
      }
    }

    sheet.appendRow([
      when || new Date(),
      lineUserId,
      parsedWeight
    ]);
    delete _sheetDataCache["WeightLogs"];
  } finally {
    lock.releaseLock();
  }
  if (!isLatestReading) return true;

  // saveUser obtains the same script lock, so update the profile only after
  // releasing the WeightLogs lock to avoid a non-reentrant lock timeout.
  var user = getUser(lineUserId) || { line_user_id: lineUserId };
  user.weight = parsedWeight;
  user.current_weight = parsedWeight;
  if (user.calorie_target_mode !== "manual") {
    user.calorie_target_mode = "auto";
    user.daily_calorie_target = 0;
  }
  saveUser(user);
  return true;
}

/**
 * Logs an exercise activity
 */
function logExercise(lineUserId, exerciseName, caloriesBurned, durationMinutes, reps, source, photoUrl, extra) {
  lineUserId = sanitizeUserId(lineUserId);
  extra = extra || {};
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(15000);
    var ss = getSpreadsheet();
    var sheet = ss.getSheetByName("ExerciseLogs");
    if (!sheet) initializeDatabase();
    sheet = ss.getSheetByName("ExerciseLogs");
    
    // Make sure existing sheets are updated (migration safety)
    updateDatabaseSchema();
    
    var headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
    var dataRow = new Array(headers.length).fill("");
    
    var record = {
      "timestamp": parseSafeDate(extra.timestamp) || new Date(),
      "line_user_id": lineUserId,
      "exercise_name": exerciseName,
      "calories_burned": Math.round(caloriesBurned || 0),
      "duration_minutes": Math.round(durationMinutes || 0),
      "reps": Math.round(reps || 0),
      "source": source || "manual",
      "photo_url": photoUrl || ""
    };
    var detail = buildExerciseDetail_(exerciseName, durationMinutes, reps, extra);
    for (var dk in detail) record[dk] = detail[dk];

    for (var i = 0; i < headers.length; i++) {
      var h = headers[i];
      if (record.hasOwnProperty(h)) {
        dataRow[i] = record[h];
      }
    }

    sheet.appendRow(dataRow);
    delete _sheetDataCache["ExerciseLogs"];
    return true;
  } finally {
    lock.releaseLock();
  }
}

/** Optional positive number, else "" (keeps the sheet cell blank). */
function exerciseNumberCell_(value, max) {
  var num = parseFloat(value);
  return isFinite(num) && num > 0 && num <= max ? num : "";
}

/** Extra ExerciseLogs columns: type, intensity, MET and optional measurements. */
function buildExerciseDetail_(name, minutes, reps, extra) {
  var act = extra.activityKey ? findExerciseActivity(extra.activityKey) : detectExerciseActivity(name);
  var intensity = EXERCISE_INTENSITIES.indexOf(extra.intensity) >= 0 ? extra.intensity : "";
  var type = extra.exercise_type || (act ? act.type : "");
  if (!EXERCISE_TYPES.hasOwnProperty(type)) type = act ? act.type : "cardio";
  var met = parseFloat(extra.met);
  if (!(met > 0)) {
    met = estimateExerciseCalories({
      name: name, activityKey: act ? act.key : "", minutes: minutes, reps: reps, sets: extra.sets,
      distanceKm: extra.distance_km, intensity: intensity
    }).met;
  }
  return {
    "exercise_type": type,
    "intensity": intensity,
    "rpe": exerciseNumberCell_(extra.rpe, 10),
    "distance_km": exerciseNumberCell_(extra.distance_km, 500),
    "sets": exerciseNumberCell_(extra.sets, 100),
    "weight_kg": exerciseNumberCell_(extra.weight_kg, 500),
    "avg_heart_rate": exerciseNumberCell_(extra.avg_heart_rate, 250),
    "steps": exerciseNumberCell_(extra.steps, 200000),
    "met": met > 0 ? Math.round(met * 10) / 10 : "",
    "notes": String(extra.notes || "").substring(0, 300)
  };
}

/** A user's exercise logs (all time, oldest first) in the shape summarizeExercise() expects. */
function getExerciseHistory(lineUserId) {
  lineUserId = sanitizeUserId(lineUserId);
  var rows = getSheetDataAsJson("ExerciseLogs");
  var list = [];
  for (var i = 0; i < rows.length; i++) {
    if (sanitizeUserId(rows[i].line_user_id) !== lineUserId) continue;
    var when = parseSafeDate(rows[i].timestamp);
    if (!when) continue;
    list.push({
      id: rows[i]._rowIndex,
      time: when.getTime(),
      name: rows[i].exercise_name,
      calories: parseFloat(rows[i].calories_burned) || 0,
      duration: parseFloat(rows[i].duration_minutes) || 0,
      reps: parseFloat(rows[i].reps) || 0,
      type: rows[i].exercise_type || "",
      intensity: rows[i].intensity || "",
      met: parseFloat(rows[i].met) || 0,
      distance: parseFloat(rows[i].distance_km) || 0,
      sets: parseFloat(rows[i].sets) || 0,
      weight: parseFloat(rows[i].weight_kg) || 0,
      heartRate: parseFloat(rows[i].avg_heart_rate) || 0
    });
  }
  list.sort(function(a, b) { return a.time - b.time; });
  return list;
}

/**
 * Gets the latest logged weight for a user
 */
function parseSafeDate(dateVal) {
  if (!dateVal) return null;
  if (dateVal instanceof Date) {
    if (isNaN(dateVal.getTime())) return null;
    return dateVal;
  }
  
  if (typeof dateVal === 'number') {
    var d = new Date(dateVal);
    if (!isNaN(d.getTime())) return d;
  }
  
  var str = String(dateVal).trim();
  if (str === "") return null;
  
  // Try standard Date parsing
  var d = new Date(str);
  if (!isNaN(d.getTime())) return d;
  
  // Try parsing dd/MM/yyyy (common in Thailand)
  try {
    var match = str.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})(?:\s+(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?/);
    if (match) {
      var day = parseInt(match[1]);
      var month = parseInt(match[2]) - 1;
      var year = parseInt(match[3]);
      var hour = match[4] ? parseInt(match[4]) : 0;
      var min = match[5] ? parseInt(match[5]) : 0;
      var sec = match[6] ? parseInt(match[6]) : 0;
      
      var constructedDate = new Date(year, month, day, hour, min, sec);
      if (!isNaN(constructedDate.getTime())) {
        return constructedDate;
      }
    }
  } catch (e) {
    Logger.log("Error parsing date: " + e.message);
  }
  
  return null;
}

/**
 * Gets the latest logged weight for a user
 */
function getLatestWeight(lineUserId) {
  var logs = getSheetDataAsJson("WeightLogs");
  var latestWeight = null;
  var latestTime = 0;
  
  for (var i = 0; i < logs.length; i++) {
    if (logs[i].line_user_id === lineUserId) {
      var d = parseSafeDate(logs[i].timestamp);
      if (d) {
        var logTime = d.getTime();
        if (logTime > latestTime) {
          latestTime = logTime;
          latestWeight = parseFloat(logs[i].weight);
        }
      }
    }
  }
  return latestWeight;
}

function isToday(date) {
  var d = parseSafeDate(date);
  if (!d) return false;
  var todayStr = Utilities.formatDate(new Date(), "GMT+7", "yyyy-MM-dd");
  var testDateStr = Utilities.formatDate(d, "GMT+7", "yyyy-MM-dd");
  return todayStr === testDateStr;
}

/**
 * Helper to check if a date is within the past 7 days (including today)
 */
function isWithinPast7Days(date) {
  var d = parseSafeDate(date);
  if (!d) return false;
  
  var today = new Date();
  
  // Format both in GMT+7 to compare dates correctly
  var testDateStr = Utilities.formatDate(d, "GMT+7", "yyyy-MM-dd");
  
  // Generate list of past 7 days strings
  for (var i = 0; i < 7; i++) {
    var day = new Date();
    day.setDate(today.getDate() - i);
    var dStr = Utilities.formatDate(day, "GMT+7", "yyyy-MM-dd");
    if (testDateStr === dStr) {
      return true;
    }
  }
  return false;
}

function deleteLogEntry(sheetName, rowIndex, lineUserId) {
  lineUserId = sanitizeUserId(lineUserId);
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(15000);
    var ss = getSpreadsheet();
    var sheet = ss.getSheetByName(sheetName);
    if (!sheet) return false;
    
    // Bounds check
    if (rowIndex <= 1 || rowIndex > sheet.getLastRow()) return false;
    
    // Validate ownership (line_user_id is always in Column 2 for logs and routines)
    var rowOwner = sanitizeUserId(sheet.getRange(rowIndex, 2).getValue());
    if (rowOwner !== lineUserId) {
      throw new Error("Unauthorized deletion request: row does not belong to the user.");
    }
    
    sheet.deleteRow(rowIndex);
    delete _sheetDataCache[sheetName];
    return true;
  } finally {
    lock.releaseLock();
  }
}

/**
 * Compiles a full daily summary of logs for today
 */
function getDailySummary(lineUserId) {
  lineUserId = sanitizeUserId(lineUserId);
  if (!lineUserId) {
    throw new Error("LINE user ID is missing. Open the dashboard from LINE LIFF or provide a valid userId.");
  }
  var user = getUser(lineUserId);
  if (!user) {
    // Never create a user from an arbitrary string (e.g. the browser preview's mock ID)
    if (!isLineUserId(lineUserId)) throw new Error("Invalid LINE user ID. Open the dashboard from the link the bot sends in LINE.");
    user = saveUser({ line_user_id: lineUserId });
  }
  if (!user) {
    throw new Error("Unable to create or load the user profile for this LINE user ID.");
  }
  
  var foodLogs = getSheetDataAsJson("FoodLogs");
  var exerciseLogs = getSheetDataAsJson("ExerciseLogs");
  var weightLogs = getSheetDataAsJson("WeightLogs");
  
  var consumed = 0;
  var protein = 0;
  var carbs = 0;
  var fat = 0;
  var sugar = 0;
  var sodium = 0;
  var cholesterol = 0;
  var phosphorus = 0;
  var potassium = 0;
  var todayFoodList = [];
  
  // Aggregate Food
  for (var i = 0; i < foodLogs.length; i++) {
    var log = foodLogs[i];
    if (sanitizeUserId(log.line_user_id) === lineUserId && isToday(log.timestamp)) {
      consumed += parseFloat(log.calories || 0);
      protein += parseFloat(log.protein || 0);
      carbs += parseFloat(log.carbs || 0);
      fat += parseFloat(log.fat || 0);
      sugar += parseFloat(log.sugar || 0);
      sodium += parseFloat(log.sodium || 0);
      cholesterol += parseFloat(log.cholesterol || 0);
      phosphorus += parseFloat(log.phosphorus || 0);
      potassium += parseFloat(log.potassium || 0);
      
      var logDate = parseSafeDate(log.timestamp) || new Date();
      todayFoodList.push({
        id: log._rowIndex, // Use row number as ID for easy deletion
        name: log.food_name,
        meal: log.meal_type,
        calories: Math.round(log.calories),
        protein: Math.round(log.protein),
        carbs: Math.round(log.carbs),
        fat: Math.round(log.fat),
        sugar: Math.round(log.sugar || 0),
        sodium: Math.round(log.sodium || 0),
        cholesterol: Math.round(log.cholesterol || 0),
        phosphorus: Math.round(log.phosphorus || 0),
        potassium: Math.round(log.potassium || 0),
        ingredients: log.ingredients || "",
        photoUrl: log.photo_url,
        time: Utilities.formatDate(logDate, "GMT+7", "HH:mm")
      });
    }
  }
  
  // Aggregate Exercise
  var burned = 0;
  var todayExerciseList = [];
  for (var j = 0; j < exerciseLogs.length; j++) {
    var exLog = exerciseLogs[j];
    if (sanitizeUserId(exLog.line_user_id) === lineUserId) {
      if (isToday(exLog.timestamp)) {
        burned += parseFloat(exLog.calories_burned || 0);
      }
      if (isWithinPast7Days(exLog.timestamp)) {
        var timeLabel = "";
        var timeZone = "GMT+7";
        var exDate = parseSafeDate(exLog.timestamp) || new Date();
        if (isToday(exLog.timestamp)) {
          timeLabel = Utilities.formatDate(exDate, timeZone, "HH:mm");
        } else {
          timeLabel = Utilities.formatDate(exDate, timeZone, "dd MMM HH:mm");
        }
        
        todayExerciseList.push({
          id: exLog._rowIndex,
          name: exLog.exercise_name,
          calories: Math.round(exLog.calories_burned),
          duration: exLog.duration_minutes,
          reps: exLog.reps || 0,
          type: exLog.exercise_type || "",
          intensity: exLog.intensity || "",
          distance: parseFloat(exLog.distance_km) || 0,
          sets: parseFloat(exLog.sets) || 0,
          weight: parseFloat(exLog.weight_kg) || 0,
          source: exLog.source,
          photoUrl: exLog.photo_url || "",
          time: timeLabel,
          _timestamp: exDate.getTime()
        });
      }
    }
  }
  
  // Sort reverse-chronologically (newest first)
  todayExerciseList.sort(function(a, b) {
    return b._timestamp - a._timestamp;
  });
  
  // Get Weight Trend (last 10 entries)
  var userWeightLogs = [];
  for (var k = 0; k < weightLogs.length; k++) {
    var wLog = weightLogs[k];
    if (sanitizeUserId(wLog.line_user_id) === lineUserId) {
      var wDate = parseSafeDate(wLog.timestamp) || new Date();
      userWeightLogs.push({
        weight: parseFloat(wLog.weight),
        date: Utilities.formatDate(wDate, "GMT+7", "dd MMM")
      });
    }
  }
  // Keep only last 10 entries sorted by timestamp
  userWeightLogs = userWeightLogs.slice(-10);
  
  var latestWeight = userWeightLogs.length > 0 ? userWeightLogs[userWeightLogs.length - 1].weight : null;
  var startingWeight = userWeightLogs.length > 0 ? userWeightLogs[0].weight : (latestWeight || 0);
  
  var target = parseInt(user.daily_calorie_target || 2000);
  var calorieHistory = get7DayCalorieHistory(lineUserId, foodLogs, exerciseLogs);
  var bloodTestHistory = getBloodTestHistory(lineUserId);
  var bloodTest = bloodTestHistory.length ? bloodTestHistory[bloodTestHistory.length - 1] : null;
  var bloodPressure = getBloodPressureOverview(lineUserId);
  var exerciseStats = summarizeExercise(getExerciseHistory(lineUserId), Date.now());
  var nutritionTargets = getNutritionTargets(user, bloodTest, target, bloodPressure);
  
  return makeClientSafe_({
    user: {
      displayName: user.display_name || "User",
      height: user.height || 0,
      currentWeight: latestWeight || 0,
      targetWeight: user.target_weight || 0,
      dailyCalorieTarget: target,
      startingWeight: startingWeight || 0,
      gender: user.gender || "",
      age: user.age || 0,
      activityLevel: user.activity_level || "sedentary"
      ,healthConditions: user.health_conditions || ""
      ,weeklySummary: String(user.weekly_summary || "").toLowerCase() !== "off"
      ,appointmentReminder: String(user.appointment_reminder || "").toLowerCase() !== "off"
    },
    nutrition: {
      consumed: Math.round(consumed),
      burned: Math.round(burned),
      net: Math.round(consumed - burned),
      target: target,
      remaining: Math.round(target - (consumed - burned)),
      macros: {
        protein: Math.round(protein),
        carbs: Math.round(carbs),
        fat: Math.round(fat)
      },
      micros: {
        sugar: Math.round(sugar),
        sodium: Math.round(sodium),
        cholesterol: Math.round(cholesterol),
        phosphorus: Math.round(phosphorus),
        potassium: Math.round(potassium)
      },
      targets: nutritionTargets
    },
    foodList: todayFoodList,
    exerciseList: todayExerciseList,
    weightHistory: userWeightLogs,
    calorieHistory: calorieHistory,
    bloodTest: bloodTest,
    bloodTestHistory: bloodTestHistory,
    bloodPressure: bloodPressure,
    exerciseStats: exerciseStats,
    steps: getDailyStepsOverview(lineUserId, Date.now()),
    appointments: buildAppointmentSchedule(getAppointments(lineUserId), Date.now())
  });
}

/**
 * Appends an error log to the DebugLogs sheet
 */
function logErrorToSheet(eventType, lineUserId, error, details) {
  try {
    var ss = getSpreadsheet();
    var sheet = ss.getSheetByName("DebugLogs");
    if (!sheet) {
      sheet = ss.insertSheet("DebugLogs");
      sheet.appendRow(["timestamp", "event_type", "user_id", "error_message", "stack_trace", "details"]);
      sheet.getRange(1, 1, 1, 6).setFontWeight("bold");
      sheet.setFrozenRows(1);
    }
    sheet.appendRow([
      new Date(),
      eventType || "unknown",
      lineUserId || "unknown",
      error ? error.message : "No message",
      error ? error.stack : "No stack trace",
      details || ""
    ]);
  } catch (e) {
    Logger.log("Failed to log error to sheet: " + e.message);
  }
}

/**
 * Gets all custom workout routines for a user
 */
function getRoutines(lineUserId) {
  lineUserId = sanitizeUserId(lineUserId);
  var logs = getSheetDataAsJson("WorkoutRoutines");
  var userRoutines = [];
  for (var i = 0; i < logs.length; i++) {
    if (sanitizeUserId(logs[i].line_user_id) === lineUserId) {
      try {
        userRoutines.push({
          id: logs[i]._rowIndex,
          name: logs[i].routine_name,
          exercises: JSON.parse(logs[i].exercises_json || "[]")
        });
      } catch (parseErr) {
        Logger.log("Failed to parse routine exercises JSON: " + parseErr.message);
      }
    }
  }
  return userRoutines;
}

/**
 * Saves a new custom routine or updates an existing one
 */
function saveRoutine(lineUserId, name, exercises) {
  lineUserId = sanitizeUserId(lineUserId);
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(15000);
    var ss = getSpreadsheet();
    var sheet = ss.getSheetByName("WorkoutRoutines");
    if (!sheet) initializeDatabase();
    sheet = ss.getSheetByName("WorkoutRoutines");
    
    var routines = getRoutines(lineUserId);
    var existingRoutine = null;
    for (var i = 0; i < routines.length; i++) {
      if (routines[i].name === name) {
        existingRoutine = routines[i];
        break;
      }
    }
    
    var timestamp = new Date();
    var exercisesJson = JSON.stringify(exercises);
    
    if (existingRoutine) {
      // Update existing row
      // Col 1: timestamp, Col 2: line_user_id, Col 3: routine_name, Col 4: exercises_json
      sheet.getRange(existingRoutine.id, 1, 1, 4).setValues([[timestamp, lineUserId, name, exercisesJson]]);
    } else {
      // Insert new row
      sheet.appendRow([timestamp, lineUserId, name, exercisesJson]);
    }
    delete _sheetDataCache["WorkoutRoutines"];
    return true;
  } finally {
    lock.releaseLock();
  }
}

/**
 * Deletes a routine by its row index
 */
function deleteRoutine(lineUserId, rowIndex) {
  lineUserId = sanitizeUserId(lineUserId);
  return deleteLogEntry("WorkoutRoutines", rowIndex, lineUserId);
}

/**
 * Aggregates calories consumed and burned for the past 7 days for a given user
 */
function get7DayCalorieHistory(lineUserId, foodLogs, exerciseLogs) {
  var history = [];
  var timeZone = "GMT+7";
  
  // Generate the last 7 days (including today)
  for (var i = 6; i >= 0; i--) {
    var d = new Date();
    d.setDate(d.getDate() - i);
    var dateString = Utilities.formatDate(d, timeZone, "yyyy-MM-dd");
    var labelString = Utilities.formatDate(d, timeZone, "dd MMM");
    
    history.push({
      dateKey: dateString,
      dateLabel: labelString,
      consumed: 0,
      burned: 0
    });
  }
  
  // Aggregate Food Logs
  for (var j = 0; j < foodLogs.length; j++) {
    var fLog = foodLogs[j];
    if (fLog.line_user_id === lineUserId && fLog.timestamp) {
      try {
        var fDate = parseSafeDate(fLog.timestamp);
        if (fDate) {
          var fDateStr = Utilities.formatDate(fDate, timeZone, "yyyy-MM-dd");
          for (var k = 0; k < history.length; k++) {
            if (history[k].dateKey === fDateStr) {
              history[k].consumed += parseFloat(fLog.calories || 0);
              break;
            }
          }
        }
      } catch (err) {
        Logger.log("Error processing food log timestamp: " + err.message);
      }
    }
  }
  
  // Aggregate Exercise Logs
  for (var m = 0; m < exerciseLogs.length; m++) {
    var eLog = exerciseLogs[m];
    if (eLog.line_user_id === lineUserId && eLog.timestamp) {
      try {
        var eDate = parseSafeDate(eLog.timestamp);
        if (eDate) {
          var eDateStr = Utilities.formatDate(eDate, timeZone, "yyyy-MM-dd");
          for (var n = 0; n < history.length; n++) {
            if (history[n].dateKey === eDateStr) {
              history[n].burned += parseFloat(eLog.calories_burned || 0);
              break;
            }
          }
        }
      } catch (err) {
        Logger.log("Error processing exercise log timestamp: " + err.message);
      }
    }
  }
  
  // Return formatted array for Chart.js
  return history.map(function(item) {
    return {
      date: item.dateLabel,
      consumed: Math.round(item.consumed),
      burned: Math.round(item.burned),
      net: Math.round(item.consumed - item.burned)
    };
  });
}

/**
 * Logs a blood test entry
 */
function logBloodTest(lineUserId, data) {
  lineUserId = sanitizeUserId(lineUserId);
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(15000);
    return writeBloodTestRow_(lineUserId, data || {});
  } finally {
    lock.releaseLock();
  }
}

/** Lab values stored per BloodTests row (snake_case sheet headers). */
var BLOOD_TEST_LAB_KEYS = [
  "sugar", "hba1c", "cholesterol", "triglycerides", "hdl", "ldl", "uric_acid",
  "bun", "creatinine", "egfr", "potassium", "phosphorus", "ast", "alt",
  "hemoglobin", "wbc", "platelets"
];

/** Positive number, or "" so an unmeasured lab stays blank in the sheet (not 0). */
function labCellValue_(value) {
  var num = parseFloat(value);
  return isFinite(num) && num > 0 ? num : "";
}

function buildBloodTestRecord_(lineUserId, data, timestamp) {
  var record = {
    "timestamp": timestamp || new Date(),
    "line_user_id": lineUserId,
    "test_date": textCell_(normalizeLabDate(data.test_date || data.testDate || "")),
    "source": String(data.source || "manual").substring(0, 30),
    "fasting_hours": labCellValue_(data.fasting_hours || data.fastingHours),
    "notes": String(data.notes || "").substring(0, 500)
  };
  BLOOD_TEST_LAB_KEYS.forEach(function(key) {
    record[key] = labCellValue_(key === "uric_acid" ? (data.uric_acid || data.uricAcid) : data[key]);
  });
  return record;
}

function getBloodTestSheet_() {
  updateDatabaseSchema();
  var ss = getSpreadsheet();
  var sheet = ss.getSheetByName("BloodTests");
  if (!sheet) {
    initializeDatabase();
    sheet = ss.getSheetByName("BloodTests");
  }
  return sheet;
}

function writeBloodTestRow_(lineUserId, data) {
  var sheet = getBloodTestSheet_();
  var headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
  var record = buildBloodTestRecord_(lineUserId, data);
  var dataRow = headers.map(function(h) { return record.hasOwnProperty(h) ? record[h] : ""; });
  sheet.appendRow(dataRow);
  delete _sheetDataCache["BloodTests"];
  return true;
}

/**
 * Overwrites one of the user's own BloodTests rows (keeps the original timestamp).
 */
function updateBloodTest(lineUserId, rowIndex, data) {
  lineUserId = sanitizeUserId(lineUserId);
  rowIndex = parseInt(rowIndex, 10);
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(15000);
    var sheet = getBloodTestSheet_();
    if (!(rowIndex > 1) || rowIndex > sheet.getLastRow()) throw new Error("ไม่พบรายการผลเลือดที่ต้องการแก้ไข");
    var lastCol = sheet.getLastColumn();
    var headers = sheet.getRange(1, 1, 1, lastCol).getValues()[0];
    var current = sheet.getRange(rowIndex, 1, 1, lastCol).getValues()[0];
    var ownerIdx = headers.indexOf("line_user_id");
    if (sanitizeUserId(current[ownerIdx]) !== lineUserId) {
      throw new Error("Unauthorized update request: row does not belong to the user.");
    }
    var tsIdx = headers.indexOf("timestamp");
    var record = buildBloodTestRecord_(lineUserId, data || {}, tsIdx >= 0 ? current[tsIdx] : null);
    var row = headers.map(function(h, i) { return record.hasOwnProperty(h) ? record[h] : current[i]; });
    sheet.getRange(rowIndex, 1, 1, lastCol).setValues([row]);
    delete _sheetDataCache["BloodTests"];
    return true;
  } finally {
    lock.releaseLock();
  }
}

function deleteBloodTest(lineUserId, rowIndex) {
  return deleteLogEntry("BloodTests", rowIndex, lineUserId);
}

/** Sheets turns "2026-11-02" into a Date; always hand back a YYYY-MM-DD string. */
function formatLabDateCell_(value) {
  if (Object.prototype.toString.call(value) === "[object Date]" && !isNaN(value.getTime())) {
    return Utilities.formatDate(value, "GMT+7", "yyyy-MM-dd");
  }
  return normalizeLabDate(stripTextCell_(value));
}

/**
 * Converts a BloodTests row to the client shape (camelCase kept for older callers).
 * Unmeasured labs come back as 0 in the flat fields and null in `values`.
 */
function toBloodTestResult_(row) {
  var testDate = formatLabDateCell_(row.test_date);
  var logged = parseSafeDate(row.timestamp) || new Date();
  var when = testDate ? new Date(testDate + "T00:00:00+07:00") : logged;
  var values = {};
  BLOOD_TEST_LAB_KEYS.forEach(function(key) {
    var num = parseFloat(row[key]);
    values[key] = isFinite(num) && num > 0 ? num : null;
  });
  return {
    id: row._rowIndex || null,
    sugar: values.sugar || 0,
    cholesterol: values.cholesterol || 0,
    triglycerides: values.triglycerides || 0,
    hdl: values.hdl || 0,
    ldl: values.ldl || 0,
    uricAcid: values.uric_acid || 0,
    bun: values.bun || 0,
    creatinine: values.creatinine || 0,
    testDate: testDate,
    source: row.source || "manual",
    fastingHours: parseFloat(row.fasting_hours) || 0,
    hba1c: values.hba1c || 0,
    egfr: values.egfr || 0,
    potassium: values.potassium || 0,
    phosphorus: values.phosphorus || 0,
    ast: values.ast || 0,
    alt: values.alt || 0,
    hemoglobin: values.hemoglobin || 0,
    wbc: values.wbc || 0,
    platelets: values.platelets || 0,
    notes: row.notes ? String(row.notes) : "",
    values: values,
    sortTime: when.getTime(),
    date: Utilities.formatDate(when, "GMT+7", "dd MMM yyyy"),
    shortDate: Utilities.formatDate(when, "GMT+7", "dd MMM yy")
  };
}

/**
 * All of a user's blood tests, oldest first, ordered by the date printed on the
 * report (falls back to when it was logged). Rows with no lab values are skipped.
 */
function getBloodTestHistory(lineUserId) {
  lineUserId = sanitizeUserId(lineUserId);
  var rows = getSheetDataAsJson("BloodTests");
  var list = [];
  for (var i = 0; i < rows.length; i++) {
    if (sanitizeUserId(rows[i].line_user_id) !== lineUserId) continue;
    var result = toBloodTestResult_(rows[i]);
    var hasValue = BLOOD_TEST_LAB_KEYS.some(function(k) { return result.values[k] !== null; });
    if (hasValue) list.push(result);
  }
  list.sort(function(a, b) { return a.sortTime - b.sortTime || (a.id || 0) - (b.id || 0); });
  return list;
}

/**
 * Gets the most recent blood test (by report date) for a user, or null.
 */
function getLatestBloodTest(lineUserId) {
  var history = getBloodTestHistory(lineUserId);
  return history.length ? history[history.length - 1] : null;
}

/**
 * Creates transparent, editable nutrition limits from user conditions and labs.
 * Kidney-related potassium/phosphorus limits remain monitor-only unless a clinician
 * has supplied explicit targets in a future profile field.
 */
function getNutritionTargets(user, bloodTest, calorieTarget, bloodPressure) {
  var conditions = String(user.health_conditions || "").toLowerCase();
  var targets = {
    sugar: 24,
    sodium: 2000,
    cholesterol: 300,
    phosphorus: 800,
    potassium: 2000,
    sodiumSource: "general",
    phosphorusMode: "monitor",
    potassiumMode: "monitor"
  };
  if (conditions.indexOf("hypertension") >= 0 || conditions.indexOf("ความดัน") >= 0) {
    targets.sodium = 1500;
    targets.sodiumSource = "hypertension_rule";
  } else if (bloodPressure && bloodPressure.avg7 && bloodPressure.avg7.count >= 3 && bloodPressure.avg7.aboveHomeThreshold) {
    // Home readings averaging >= 135/85 over the past week (at least 3 readings)
    targets.sodium = 1500;
    targets.sodiumSource = "bp_trend";
  }
  if (conditions.indexOf("kidney") >= 0 || conditions.indexOf("ไต") >= 0 || (bloodTest && bloodTest.egfr > 0 && bloodTest.egfr < 60)) {
    targets.potassiumMode = "monitor_clinician_target_required";
    targets.phosphorusMode = "monitor_clinician_target_required";
  }
  if (conditions.indexOf("diabetes") >= 0 || conditions.indexOf("เบาหวาน") >= 0) {
    targets.sugar = 24;
  }
  return targets;
}

/**
 * Saves a list of routines (e.g. AI-generated 5-day workout program) in batch
 */
function saveRoutinesBatch(lineUserId, routinesList) {
  var ss = getSpreadsheet();
  var sheet = ss.getSheetByName("WorkoutRoutines");
  if (!sheet) initializeDatabase();
  sheet = ss.getSheetByName("WorkoutRoutines");
  
  var existingRoutines = getRoutines(lineUserId);
  var timestamp = new Date();
  
  for (var k = 0; k < routinesList.length; k++) {
    var r = routinesList[k];
    var name = r.name;
    var exercisesJson = JSON.stringify(r.exercises);
    
    var existingRoutine = null;
    for (var i = 0; i < existingRoutines.length; i++) {
      if (existingRoutines[i].name === name) {
        existingRoutine = existingRoutines[i];
        break;
      }
    }
    
    if (existingRoutine) {
      sheet.getRange(existingRoutine.id, 1, 1, 4).setValues([[timestamp, lineUserId, name, exercisesJson]]);
    } else {
      sheet.appendRow([timestamp, lineUserId, name, exercisesJson]);
    }
  }
  delete _sheetDataCache["WorkoutRoutines"];
  return true;
}

/**
 * Logs a medical appointment entry. The date/time are normalised (Thai or Gregorian text,
 * Buddhist years) into appointment_iso + time_24; slips whose date cannot be read are kept
 * with the raw text so nothing from the OCR is lost.
 * @return {boolean} false when an identical appointment (same day, time and place) already exists
 */
function logAppointment(lineUserId, data) {
  lineUserId = sanitizeUserId(lineUserId);
  data = data || {};
  var norm = normalizeAppointmentInput(data, Date.now());
  var fields = norm.ok ? norm.appt : {
    hospital_name: data.hospital_name || "", patient_name: data.patient_name || "",
    department: data.department || "", queue_number: data.queue_number || "-", note: data.note || "",
    appointment_iso: "", appointment_date: data.appointment_date || "", time_24: "",
    appointment_time: data.appointment_time || "", status: "confirmed"
  };

  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(15000);
    var ss = getSpreadsheet();
    var sheet = ss.getSheetByName("Appointments");
    if (!sheet) {
      initializeDatabase();
      sheet = ss.getSheetByName("Appointments");
    }
    updateDatabaseSchema();

    if (fields.appointment_iso && findDuplicateAppointment_(lineUserId, fields)) return false;

    var record = {
      "timestamp": new Date(),
      "line_user_id": lineUserId,
      "patient_name": fields.patient_name,
      "hospital_name": fields.hospital_name,
      "appointment_date": fields.appointment_date,
      "appointment_time": fields.appointment_time,
      "department": fields.department,
      "queue_number": fields.queue_number || "-",
      "note": fields.note,
      "created_at_str": data.created_at || Utilities.formatDate(new Date(), "GMT+7", "yyyy-MM-dd HH:mm น."),
      "status": data.status || fields.status || "confirmed",
      "appointment_iso": textCell_(fields.appointment_iso),
      "time_24": textCell_(fields.time_24)
    };

    var headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
    var dataRow = new Array(headers.length).fill("");
    for (var i = 0; i < headers.length; i++) {
      var h = headers[i];
      if (record.hasOwnProperty(h)) {
        dataRow[i] = record[h];
      }
    }

    sheet.appendRow(dataRow);
    delete _sheetDataCache["Appointments"];
    return true;
  } finally {
    lock.releaseLock();
  }
}

/** Same user, same day, same time and same hospital (case-insensitive), not cancelled. */
function findDuplicateAppointment_(lineUserId, fields) {
  var rows = getAppointments(lineUserId);
  var hospital = String(fields.hospital_name || "").toLowerCase();
  for (var i = 0; i < rows.length; i++) {
    var r = rows[i];
    if (r.status === "cancelled") continue;
    if (r.iso === fields.appointment_iso && (r.time24 || "") === (fields.time_24 || "") &&
        String(r.hospitalName || "").toLowerCase() === hospital) return true;
  }
  return false;
}

/**
 * Gets all appointments for a user (iso/time24 are derived from the text for older rows)
 */
function getAppointments(lineUserId) {
  lineUserId = sanitizeUserId(lineUserId);
  var logs = getSheetDataAsJson("Appointments");
  var userAppointments = [];
  for (var i = 0; i < logs.length; i++) {
    if (sanitizeUserId(logs[i].line_user_id) === lineUserId) {
      var iso = formatAppointmentIsoCell_(logs[i].appointment_iso) || parseThaiDate(String(logs[i].appointment_date || ""), Date.now());
      userAppointments.push({
        id: logs[i]._rowIndex,
        patientName: logs[i].patient_name,
        hospitalName: logs[i].hospital_name,
        appointmentDate: logs[i].appointment_date,
        appointmentTime: logs[i].appointment_time,
        department: logs[i].department,
        queueNumber: logs[i].queue_number,
        note: logs[i].note,
        createdAtStr: logs[i].created_at_str,
        status: logs[i].status || "confirmed",
        iso: iso,
        time24: formatAppointmentTimeCell_(logs[i].time_24) || parseApptTime(String(logs[i].appointment_time || ""))
      });
    }
  }
  return userAppointments;
}

/** Sheets turns "2026-12-15" into a Date cell; always hand back YYYY-MM-DD. */
function formatAppointmentIsoCell_(value) {
  if (Object.prototype.toString.call(value) === "[object Date]" && !isNaN(value.getTime())) {
    return Utilities.formatDate(value, "GMT+7", "yyyy-MM-dd");
  }
  var s = stripTextCell_(value);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : "";
}

/** ...and "09:00" into a Date (1899-12-30 + time); keep the time of day. */
function formatAppointmentTimeCell_(value) {
  if (Object.prototype.toString.call(value) === "[object Date]" && !isNaN(value.getTime())) {
    return Utilities.formatDate(value, "GMT+7", "HH:mm");
  }
  var s = stripTextCell_(value);
  return /^\d{1,2}:\d{2}$/.test(s) ? (s.length === 4 ? "0" + s : s) : "";
}

/**
 * Edits one of the user's appointments (keeps the original created time).
 */
function updateAppointment(lineUserId, rowIndex, data) {
  lineUserId = sanitizeUserId(lineUserId);
  rowIndex = parseInt(rowIndex, 10);
  var norm = normalizeAppointmentInput(data || {}, Date.now());
  if (!norm.ok) throw new Error(norm.reason);
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(15000);
    updateDatabaseSchema();
    var sheet = getSpreadsheet().getSheetByName("Appointments");
    if (!(rowIndex > 1) || rowIndex > sheet.getLastRow()) throw new Error("ไม่พบนัดหมายที่ต้องการแก้ไข");
    var lastCol = sheet.getLastColumn();
    var headers = sheet.getRange(1, 1, 1, lastCol).getValues()[0];
    var current = sheet.getRange(rowIndex, 1, 1, lastCol).getValues()[0];
    if (sanitizeUserId(current[headers.indexOf("line_user_id")]) !== lineUserId) {
      throw new Error("Unauthorized update request: row does not belong to the user.");
    }
    var fields = norm.appt;
    var updated = {
      "patient_name": fields.patient_name, "hospital_name": fields.hospital_name,
      "appointment_date": fields.appointment_date, "appointment_time": fields.appointment_time,
      "department": fields.department, "queue_number": fields.queue_number, "note": fields.note,
      "status": fields.status, "appointment_iso": textCell_(fields.appointment_iso), "time_24": textCell_(fields.time_24)
    };
    var row = headers.map(function(h, i) { return updated.hasOwnProperty(h) ? updated[h] : current[i]; });
    sheet.getRange(rowIndex, 1, 1, lastCol).setValues([row]);
    delete _sheetDataCache["Appointments"];
    return true;
  } finally {
    lock.releaseLock();
  }
}

/** Marks an appointment confirmed / done / cancelled. */
function setAppointmentStatus(lineUserId, rowIndex, status) {
  lineUserId = sanitizeUserId(lineUserId);
  rowIndex = parseInt(rowIndex, 10);
  if (APPT_STATUSES.indexOf(status) < 0) throw new Error("Invalid status");
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(15000);
    updateDatabaseSchema();
    var sheet = getSpreadsheet().getSheetByName("Appointments");
    if (!(rowIndex > 1) || rowIndex > sheet.getLastRow()) throw new Error("ไม่พบนัดหมาย");
    var headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
    var ownerCol = headers.indexOf("line_user_id") + 1;
    var statusCol = headers.indexOf("status") + 1;
    if (sanitizeUserId(sheet.getRange(rowIndex, ownerCol).getValue()) !== lineUserId) {
      throw new Error("Unauthorized update request: row does not belong to the user.");
    }
    sheet.getRange(rowIndex, statusCol).setValue(status);
    delete _sheetDataCache["Appointments"];
    return true;
  } finally {
    lock.releaseLock();
  }
}

/**
 * Deletes an appointment by row index
 */
function deleteAppointment(lineUserId, rowIndex) {
  lineUserId = sanitizeUserId(lineUserId);
  return deleteLogEntry("Appointments", rowIndex, lineUserId);
}

/**
 * Logs a blood pressure reading.
 * data: {systolic, diastolic, pulse?, measured_at?, period?, arm?, position?,
 *        irregular_heartbeat?, source?, note?}
 * @return {Object} the stored reading (see toBloodPressureReading_)
 */
function logBloodPressure(lineUserId, data) {
  lineUserId = sanitizeUserId(lineUserId);
  if (!lineUserId) throw new Error("Missing LINE user ID");
  data = data || {};
  var v = validateBloodPressure(data.systolic, data.diastolic, data.pulse);
  if (!v.ok) throw new Error(v.reason);

  var measuredAt = parseSafeDate(data.measured_at) || new Date();
  if (measuredAt.getTime() > Date.now() + 5 * 60 * 1000) measuredAt = new Date();

  var record = {
    "timestamp": new Date(),
    "line_user_id": lineUserId,
    "measured_at": measuredAt,
    "systolic": v.reading.systolic,
    "diastolic": v.reading.diastolic,
    "pulse": v.reading.pulse || "",
    "period": normalizeBloodPressurePeriod(data.period, measuredAt),
    "arm": data.arm === "left" || data.arm === "right" ? data.arm : "",
    "position": ["sit", "stand", "lie"].indexOf(data.position) >= 0 ? data.position : "",
    "irregular_heartbeat": data.irregular_heartbeat ? true : "",
    "source": String(data.source || "manual").substring(0, 30),
    "note": String(data.note || "").substring(0, 300)
  };

  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(15000);
    updateDatabaseSchema();
    var sheet = getSpreadsheet().getSheetByName("BloodPressureLogs");
    var headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
    var row = headers.map(function(h) { return record.hasOwnProperty(h) ? record[h] : ""; });
    sheet.appendRow(row);
    delete _sheetDataCache["BloodPressureLogs"];
  } finally {
    lock.releaseLock();
  }
  return toBloodPressureReading_(record, null);
}

function toBloodPressureReading_(row, rowIndex) {
  var when = parseSafeDate(row.measured_at) || parseSafeDate(row.timestamp) || new Date();
  var sys = parseFloat(row.systolic) || 0;
  var dia = parseFloat(row.diastolic) || 0;
  var cls = classifyBloodPressure(sys, dia);
  return {
    id: rowIndex,
    systolic: sys,
    diastolic: dia,
    pulse: parseFloat(row.pulse) || 0,
    period: normalizeBloodPressurePeriod(row.period, when),
    source: row.source || "manual",
    note: row.note || "",
    irregular: row.irregular_heartbeat === true || String(row.irregular_heartbeat).toLowerCase() === "true",
    time: when.getTime(),
    dateLabel: Utilities.formatDate(when, "GMT+7", "dd MMM"),
    timeLabel: Utilities.formatDate(when, "GMT+7", "dd MMM HH:mm"),
    level: cls.level,
    label: cls.label,
    isCrisis: cls.isCrisis
  };
}

/** Readings for one user within the past `days` days, oldest first. */
function getBloodPressureReadings(lineUserId, days) {
  lineUserId = sanitizeUserId(lineUserId);
  var since = Date.now() - (days || 30) * 24 * 60 * 60 * 1000;
  var rows = getSheetDataAsJson("BloodPressureLogs");
  var list = [];
  for (var i = 0; i < rows.length; i++) {
    if (sanitizeUserId(rows[i].line_user_id) !== lineUserId) continue;
    var reading = toBloodPressureReading_(rows[i], rows[i]._rowIndex);
    if (reading.systolic > 0 && reading.diastolic > 0 && reading.time >= since) list.push(reading);
  }
  list.sort(function(a, b) { return a.time - b.time; });
  return list;
}

/** Summary + 30-day history used by the dashboard, Flex messages and nutrition targets. */
function getBloodPressureOverview(lineUserId) {
  var history = getBloodPressureReadings(lineUserId, 30);
  var summary = summarizeBloodPressure(history);
  summary.history = history;
  return summary;
}

function deleteBloodPressure(lineUserId, rowIndex) {
  return deleteLogEntry("BloodPressureLogs", rowIndex, lineUserId);
}

/* ---------- Phase 5: phone import (steps, de-duplication) ---------- */

/** Inserts or replaces the step total for one user, Thai day and source. */
function upsertDailySteps(lineUserId, dayIndex, steps, source) {
  lineUserId = sanitizeUserId(lineUserId);
  var count = Math.round(parseFloat(steps));
  if (!lineUserId || !isFinite(dayIndex) || !isFinite(count) || count < 0 || count > 200000) {
    throw new Error("Invalid step data");
  }
  source = String(source || "health_connect").substring(0, 30);
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(15000);
    updateDatabaseSchema();
    var sheet = getSpreadsheet().getSheetByName("DailySteps");
    var rows = getSheetDataAsJson("DailySteps");
    var dateText = Utilities.formatDate(new Date(dayIndex * 86400000), "UTC", "yyyy-MM-dd");
    var rowValues = [new Date(), lineUserId, dayIndex, dateText, count, source];
    var existingRow = 0;
    for (var i = 0; i < rows.length; i++) {
      if (sanitizeUserId(rows[i].line_user_id) === lineUserId && Number(rows[i].day_index) === dayIndex && rows[i].source === source) {
        existingRow = rows[i]._rowIndex;
        break;
      }
    }
    if (existingRow) sheet.getRange(existingRow, 1, 1, rowValues.length).setValues([rowValues]);
    else sheet.appendRow(rowValues);
    delete _sheetDataCache["DailySteps"];
  } finally {
    lock.releaseLock();
  }
  return true;
}

/** Step totals per Thai day for a user (the larger value wins when two sources overlap). */
function getDailySteps(lineUserId) {
  lineUserId = sanitizeUserId(lineUserId);
  var rows = getSheetDataAsJson("DailySteps");
  var byDay = {};
  for (var i = 0; i < rows.length; i++) {
    if (sanitizeUserId(rows[i].line_user_id) !== lineUserId) continue;
    var day = Number(rows[i].day_index);
    var steps = parseFloat(rows[i].steps) || 0;
    if (!isFinite(day) || steps <= 0) continue;
    if (!byDay[day] || steps > byDay[day]) byDay[day] = steps;
  }
  return Object.keys(byDay).map(function(d) { return { dayIndex: Number(d), steps: byDay[d] }; })
    .sort(function(a, b) { return a.dayIndex - b.dayIndex; });
}

/** Today's steps and the average over the last 7 days that have data. */
function getDailyStepsOverview(lineUserId, nowMs) {
  var today = exerciseDayIndex(nowMs || Date.now());
  var recent = getDailySteps(lineUserId).filter(function(d) { return d.dayIndex > today - 7 && d.dayIndex <= today; });
  var todaySteps = 0;
  var total = 0;
  recent.forEach(function(d) {
    total += d.steps;
    if (d.dayIndex === today) todaySteps = d.steps;
  });
  return {
    today: Math.round(todaySteps),
    avg7: recent.length ? Math.round(total / recent.length) : 0,
    daysWithData: recent.length
  };
}

/** Set of de-duplication keys already imported for this user. */
function getImportedKeySet(lineUserId) {
  lineUserId = sanitizeUserId(lineUserId);
  var rows = getSheetDataAsJson("ImportLog");
  var set = {};
  for (var i = 0; i < rows.length; i++) {
    if (sanitizeUserId(rows[i].line_user_id) === lineUserId && rows[i].key) set[String(rows[i].key)] = true;
  }
  return set;
}

/** Remembers imported item keys. entries: [{key, type, source}] */
function recordImportedKeys(lineUserId, entries) {
  lineUserId = sanitizeUserId(lineUserId);
  if (!entries || !entries.length) return 0;
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(15000);
    updateDatabaseSchema();
    var sheet = getSpreadsheet().getSheetByName("ImportLog");
    var now = new Date();
    var rows = entries.map(function(e) { return [now, lineUserId, String(e.key).substring(0, 200), e.type || "", e.source || ""]; });
    sheet.getRange(sheet.getLastRow() + 1, 1, rows.length, IMPORT_LOG_HEADERS.length).setValues(rows);
    delete _sheetDataCache["ImportLog"];
  } finally {
    lock.releaseLock();
  }
  return entries.length;
}
