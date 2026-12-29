/**
 * Database Layer for LINE Food Tracker (Google Sheets)
 * Handles sheet initialization, data read/write, BMR/TDEE logic, and daily summary calculations.
 */

// Global config - uses active spreadsheet by default
// Global cache to avoid opening the spreadsheet multiple times in the same request
var _cachedSpreadsheet = null;
var _sheetDataCache = {};
var _schemaMigrated = false;
var SCHEMA_VERSION = "2026-12-phase2";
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
      "google_fit_token", "current_weight", "health_conditions", "calorie_target_mode",
      "if_protocol", "if_target_hours", "water_target_ml", "sleep_target_hours", "created_at"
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
    ],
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
    "Appointments": [
      "timestamp", "line_user_id", "patient_name", "hospital_name",
      "appointment_date", "appointment_time", "department", "queue_number",
      "note", "created_at_str", "status"
    ],
    "FastingLogs": [
      "timestamp", "line_user_id", "fast_id", "protocol", "target_hours",
      "start_time", "end_time", "duration_minutes", "status", "note"
    ],
    "WaterLogs": [
      "timestamp", "line_user_id", "amount_ml", "source"
    ],
    "SleepLogs": [
      "timestamp", "line_user_id", "sleep_date", "bed_time", "wake_time",
      "duration_hours", "quality", "note"
    ],
    "Medications": [
      "timestamp", "line_user_id", "med_id", "med_name", "dosage",
      "meal_timing", "schedule_time", "period", "active"
    ],
    "MedicationLogs": [
      "timestamp", "line_user_id", "med_id", "med_name", "log_date",
      "taken_at", "status"
    ]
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
  updateDatabaseSchema(true);
  
  Logger.log("Database initialized successfully!");
  return "Initialization complete. All sheets are ready.";
}

/**
 * Migrates existing spreadsheet FoodLogs schema to include sugar, sodium, cholesterol, and ingredients.
 */
function updateDatabaseSchema(forceCheck) {
  try {
    if (!forceCheck && _schemaMigrated) {
      return;
    }
    var cacheKey = "schema_migrated_" + SCHEMA_VERSION;
    if (!forceCheck && typeof CacheService !== "undefined") {
      try {
        if (CacheService.getScriptCache().get(cacheKey) === "1") {
          _schemaMigrated = true;
          return;
        }
      } catch (cacheReadErr) {}
    }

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
        var userHealthExtraCols = ["if_protocol", "if_target_hours", "water_target_ml", "sleep_target_hours"];
        var missingUserExtras = userHealthExtraCols.filter(function(h) { return headers.indexOf(h) === -1; });
        if (missingUserExtras.length > 0) {
          var extraWriteCol = usersSheet.getLastColumn() + 1;
          usersSheet.getRange(1, extraWriteCol, 1, missingUserExtras.length).setValues([missingUserExtras]).setFontWeight("bold");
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
    
    // Ensure Appointments, FastingLogs, and WaterLogs sheets exist
    var ensureSimpleSheet = function(name, cols) {
      var s = ss.getSheetByName(name);
      if (!s) {
        s = ss.insertSheet(name);
        s.appendRow(cols);
        s.getRange(1, 1, 1, cols.length).setFontWeight("bold");
        s.setFrozenRows(1);
      }
    };
    ensureSimpleSheet("Appointments", [
      "timestamp", "line_user_id", "patient_name", "hospital_name",
      "appointment_date", "appointment_time", "department", "queue_number",
      "note", "created_at_str", "status"
    ]);
    ensureSimpleSheet("FastingLogs", [
      "timestamp", "line_user_id", "fast_id", "protocol", "target_hours",
      "start_time", "end_time", "duration_minutes", "status", "note"
    ]);
    ensureSimpleSheet("WaterLogs", [
      "timestamp", "line_user_id", "amount_ml", "source"
    ]);
    ensureSimpleSheet("SleepLogs", [
      "timestamp", "line_user_id", "sleep_date", "bed_time", "wake_time",
      "duration_hours", "quality", "note"
    ]);
    ensureSimpleSheet("Medications", [
      "timestamp", "line_user_id", "med_id", "med_name", "dosage",
      "meal_timing", "schedule_time", "period", "active"
    ]);
    ensureSimpleSheet("MedicationLogs", [
      "timestamp", "line_user_id", "med_id", "med_name", "log_date",
      "taken_at", "status"
    ]);

    _schemaMigrated = true;
    if (typeof CacheService !== "undefined") {
      try {
        CacheService.getScriptCache().put(cacheKey, "1", 21600);
      } catch (cacheWriteErr) {}
    }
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
    updateDatabaseSchema();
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
 * Logs multiple food items in a single lock + batch write (used by Snapshot AR).
 */
function logFoodBatch(lineUserId, items) {
  lineUserId = sanitizeUserId(lineUserId);
  if (!lineUserId) throw new Error("LINE user ID is missing.");
  if (!Array.isArray(items) || items.length === 0) {
    throw new Error("กรุณาเลือกอย่างน้อย 1 รายการอาหาร");
  }

  var allowedMeals = { breakfast: true, lunch: true, dinner: true, snack: true };
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(15000);
    var ss = getSpreadsheet();
    var sheet = ss.getSheetByName("FoodLogs");
    if (!sheet) initializeDatabase();
    updateDatabaseSchema();
    sheet = ss.getSheetByName("FoodLogs");

    var headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
    var now = new Date();
    var rowsToWrite = [];
    var totalCalories = 0;

    for (var idx = 0; idx < Math.min(20, items.length); idx++) {
      var item = items[idx] || {};
      var name = String(item.food_name || item.foodName || "").trim().substring(0, 120);
      if (!name) continue;
      var cal = Math.max(0, Math.round(Number(item.calories) || 0));
      totalCalories += cal;
      var record = {
        "timestamp": now,
        "line_user_id": lineUserId,
        "meal_type": allowedMeals[item.meal_type || item.mealType] ? (item.meal_type || item.mealType) : "lunch",
        "food_name": name,
        "calories": cal,
        "protein": Math.max(0, Math.round(Number(item.protein) || 0)),
        "carbs": Math.max(0, Math.round(Number(item.carbs) || 0)),
        "fat": Math.max(0, Math.round(Number(item.fat) || 0)),
        "photo_url": String(item.photo_url || item.photoUrl || ""),
        "sugar": Math.max(0, Math.round(Number(item.sugar) || 0)),
        "sodium": Math.max(0, Math.round(Number(item.sodium) || 0)),
        "cholesterol": Math.max(0, Math.round(Number(item.cholesterol) || 0)),
        "ingredients": String(item.ingredients || "").trim().substring(0, 500),
        "phosphorus": Math.max(0, Math.round(Number(item.phosphorus) || 0)),
        "potassium": Math.max(0, Math.round(Number(item.potassium) || 0))
      };
      rowsToWrite.push(headers.map(function(h) {
        return record.hasOwnProperty(h) ? record[h] : "";
      }));
    }

    if (rowsToWrite.length === 0) {
      throw new Error("ไม่พบรายการอาหารที่สามารถบันทึกได้");
    }

    var startRow = sheet.getLastRow() + 1;
    sheet.getRange(startRow, 1, rowsToWrite.length, headers.length).setValues(rowsToWrite);
    delete _sheetDataCache["FoodLogs"];
    return { loggedCount: rowsToWrite.length, totalCalories: totalCalories };
  } finally {
    lock.releaseLock();
  }
}

/**
 * Logs a weight reading
 */
function logWeight(lineUserId, weight) {
  lineUserId = sanitizeUserId(lineUserId);
  var parsedWeight = parseFloat(weight);
  if (!lineUserId || !isFinite(parsedWeight) || parsedWeight <= 0) {
    throw new Error("Invalid user ID or weight value.");
  }
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(15000);
    var ss = getSpreadsheet();
    var sheet = ss.getSheetByName("WeightLogs");
    if (!sheet) initializeDatabase();
    sheet = ss.getSheetByName("WeightLogs");
    
    sheet.appendRow([
      new Date(),
      lineUserId,
      parsedWeight
    ]);
    delete _sheetDataCache["WeightLogs"];
  } finally {
    lock.releaseLock();
  }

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
function logExercise(lineUserId, exerciseName, caloriesBurned, durationMinutes, reps, source, photoUrl) {
  lineUserId = sanitizeUserId(lineUserId);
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
      "timestamp": new Date(),
      "line_user_id": lineUserId,
      "exercise_name": exerciseName,
      "calories_burned": Math.round(caloriesBurned || 0),
      "duration_minutes": Math.round(durationMinutes || 0),
      "reps": Math.round(reps || 0),
      "source": source || "manual",
      "photo_url": photoUrl || ""
    };
    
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
function getDailySummary(lineUserId, options) {
  options = options || {};
  lineUserId = sanitizeUserId(lineUserId);
  if (!lineUserId) {
    throw new Error("LINE user ID is missing. Open the dashboard from LINE LIFF or provide a valid userId.");
  }
  var user = getUser(lineUserId) || saveUser({ line_user_id: lineUserId });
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
  var bloodTest = getLatestBloodTest(lineUserId);
  var nutritionTargets = getNutritionTargets(user, bloodTest, target);
  
  var summary = {
    user: {
      displayName: user.display_name || "User",
      height: user.height || 0,
      currentWeight: latestWeight || 0,
      targetWeight: user.target_weight || 0,
      dailyCalorieTarget: target,
      startingWeight: startingWeight || 0,
      gender: user.gender || "",
      age: user.age || 0,
      activityLevel: user.activity_level || "sedentary",
      healthConditions: user.health_conditions || "",
      ifProtocol: user.if_protocol || "16:8",
      ifTargetHours: parseFloat(user.if_target_hours) || 16,
      waterTargetMl: parseInt(user.water_target_ml || 0, 10) || 0,
      sleepTargetHours: parseFloat(user.sleep_target_hours) || 7.5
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
    bloodTest: bloodTest
  };

  if (options.includeHealthExtras) {
    summary.fasting = getFastingSummary(lineUserId, user);
    summary.water = getTodayWaterSummary(lineUserId, user, bloodTest, latestWeight);
    summary.sleep = getSleepSummary(lineUserId, user);
    summary.medications = getTodayMedicationChecklist(lineUserId);
    summary.streaks = calculateStreaks(lineUserId, {
      user: user,
      foodLogs: foodLogs,
      exerciseLogs: exerciseLogs,
      bloodTest: bloodTest,
      latestWeight: latestWeight
    });
  } else if (options.includeActiveFasting) {
    summary.fasting = { active: getActiveFasting(lineUserId) };
  }

  return summary;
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
  updateDatabaseSchema();
  var ss = getSpreadsheet();
  var sheet = ss.getSheetByName("BloodTests");
  if (!sheet) initializeDatabase();
  sheet = ss.getSheetByName("BloodTests");
  
  var headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
  var dataRow = new Array(headers.length).fill("");
  
  var record = {
    "timestamp": new Date(),
    "line_user_id": lineUserId,
    "sugar": parseFloat(data.sugar || 0),
    "cholesterol": parseFloat(data.cholesterol || 0),
    "triglycerides": parseFloat(data.triglycerides || 0),
    "hdl": parseFloat(data.hdl || 0),
    "ldl": parseFloat(data.ldl || 0),
    "uric_acid": parseFloat(data.uric_acid || data.uricAcid || 0),
    "bun": parseFloat(data.bun || 0),
    "creatinine": parseFloat(data.creatinine || 0),
    "test_date": data.test_date || data.testDate || "",
    "source": data.source || "manual",
    "fasting_hours": parseFloat(data.fasting_hours || data.fastingHours || 0),
    "hba1c": parseFloat(data.hba1c || 0),
    "egfr": parseFloat(data.egfr || 0),
    "potassium": parseFloat(data.potassium || 0),
    "phosphorus": parseFloat(data.phosphorus || 0),
    "ast": parseFloat(data.ast || 0),
    "alt": parseFloat(data.alt || 0),
    "hemoglobin": parseFloat(data.hemoglobin || 0),
    "wbc": parseFloat(data.wbc || 0),
    "platelets": parseFloat(data.platelets || 0),
    "notes": String(data.notes || "").substring(0, 500)
  };
  
  for (var i = 0; i < headers.length; i++) {
    var h = headers[i];
    if (record.hasOwnProperty(h)) {
      dataRow[i] = record[h];
    }
  }
  
  sheet.appendRow(dataRow);
  delete _sheetDataCache["BloodTests"];
  return true;
}

/**
 * Gets the latest blood test results for a user
 */
function getLatestBloodTest(lineUserId) {
  var logs = getSheetDataAsJson("BloodTests");
  var latestLog = null;
  var latestTime = 0;
  
  for (var i = 0; i < logs.length; i++) {
    if (logs[i].line_user_id === lineUserId) {
      var logTime = new Date(logs[i].timestamp).getTime();
      if (logTime > latestTime) {
        latestTime = logTime;
        latestLog = logs[i];
      }
    }
  }
  
  if (latestLog) {
    return {
      sugar: latestLog.sugar || 0,
      cholesterol: latestLog.cholesterol || 0,
      triglycerides: latestLog.triglycerides || 0,
      hdl: latestLog.hdl || 0,
      ldl: latestLog.ldl || 0,
      uricAcid: latestLog.uric_acid || 0,
      bun: latestLog.bun || 0,
      creatinine: latestLog.creatinine || 0,
      testDate: latestLog.test_date || "",
      source: latestLog.source || "manual",
      fastingHours: latestLog.fasting_hours || 0,
      hba1c: latestLog.hba1c || 0,
      egfr: latestLog.egfr || 0,
      potassium: latestLog.potassium || 0,
      phosphorus: latestLog.phosphorus || 0,
      ast: latestLog.ast || 0,
      alt: latestLog.alt || 0,
      hemoglobin: latestLog.hemoglobin || 0,
      wbc: latestLog.wbc || 0,
      platelets: latestLog.platelets || 0,
      notes: latestLog.notes || "",
      date: Utilities.formatDate(parseSafeDate(latestLog.timestamp) || new Date(), "GMT+7", "dd MMM yyyy")
    };
  }
  return null;
}

/**
 * Creates transparent, editable nutrition limits from user conditions and labs.
 * Kidney-related potassium/phosphorus limits remain monitor-only unless a clinician
 * has supplied explicit targets in a future profile field.
 */
function getNutritionTargets(user, bloodTest, calorieTarget) {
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
 * Logs a medical appointment entry
 */
function logAppointment(lineUserId, data) {
  lineUserId = sanitizeUserId(lineUserId);
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(15000);
    var ss = getSpreadsheet();
    var sheet = ss.getSheetByName("Appointments");
    if (!sheet) {
      initializeDatabase();
      sheet = ss.getSheetByName("Appointments");
    }
    
    var record = {
      "timestamp": new Date(),
      "line_user_id": lineUserId,
      "patient_name": data.patient_name || "",
      "hospital_name": data.hospital_name || "",
      "appointment_date": data.appointment_date || "",
      "appointment_time": data.appointment_time || "",
      "department": data.department || "",
      "queue_number": data.queue_number || "-",
      "note": data.note || "",
      "created_at_str": data.created_at || Utilities.formatDate(new Date(), "GMT+7", "yyyy-MM-dd HH:mm น."),
      "status": data.status || "confirmed"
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

/**
 * Gets all appointments for a user
 */
function getAppointments(lineUserId) {
  lineUserId = sanitizeUserId(lineUserId);
  var logs = getSheetDataAsJson("Appointments");
  var userAppointments = [];
  for (var i = 0; i < logs.length; i++) {
    if (sanitizeUserId(logs[i].line_user_id) === lineUserId) {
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
        status: logs[i].status
      });
    }
  }
  return userAppointments;
}

/**
 * Deletes an appointment by row index
 */
function deleteAppointment(lineUserId, rowIndex) {
  lineUserId = sanitizeUserId(lineUserId);
  return deleteLogEntry("Appointments", rowIndex, lineUserId);
}

// =========================================================================
// Phase 1: Intermittent Fasting (IF) & Water Tracker Database Functions
// =========================================================================

function parseBangkokDateInput(val) {
  if (!val) return null;
  if (val instanceof Date) return isNaN(val.getTime()) ? null : val;
  var str = String(val).trim();
  if (!str) return null;
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(str)) {
    str = str + "+07:00";
  }
  return parseSafeDate(str);
}

function generateShortId() {
  if (typeof Utilities !== "undefined" && Utilities.getUuid) {
    return Utilities.getUuid().replace(/-/g, "").substring(0, 12);
  }
  return "id_" + Date.now() + "_" + Math.floor(Math.random() * 10000);
}

function formatTimeBangkok(dateObj, pattern) {
  var d = parseSafeDate(dateObj) || new Date();
  if (typeof Utilities !== "undefined" && Utilities.formatDate) {
    return Utilities.formatDate(d, "GMT+7", pattern || "HH:mm");
  }
  var bkk = new Date(d.getTime() + 7 * 3600000);
  var hh = String(bkk.getUTCHours()).padStart(2, "0");
  var mm = String(bkk.getUTCMinutes()).padStart(2, "0");
  if (pattern === "dd MMM HH:mm") {
    var months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    return String(bkk.getUTCDate()).padStart(2, "0") + " " + months[bkk.getUTCMonth()] + " " + hh + ":" + mm;
  }
  return hh + ":" + mm;
}

function parseProtocolHours(protocol, customHours) {
  var p = String(protocol || "16:8").trim().toLowerCase();
  var presets = {
    "12:12": 12,
    "14:10": 14,
    "16:8": 16,
    "18:6": 18,
    "20:4": 20,
    "23:1": 23,
    "omad": 23
  };
  if (customHours !== undefined && customHours !== null && Number(customHours) > 0 && p === "custom") {
    return Math.max(1, Math.min(72, parseFloat(customHours)));
  }
  if (presets[p]) {
    return presets[p];
  }
  var match = p.match(/^(\d{1,2})\s*[:\/\-]\s*(\d{1,2})$/);
  if (match) {
    return Math.max(1, Math.min(72, parseInt(match[1], 10)));
  }
  var num = parseFloat(customHours || p);
  if (isFinite(num) && num > 0) {
    return Math.max(1, Math.min(72, num));
  }
  return 16;
}

function getFastingMetabolicStage(elapsedMinutes) {
  var mins = Math.max(0, Number(elapsedMinutes) || 0);
  if (mins < 240) {
    return {
      stage: "digesting",
      label: "ย่อยอาหารและดูดซึม",
      desc: "ระดับน้ำตาลและอินซูลินเริ่มค่อยๆ ลดลง",
      color: "#64748B"
    };
  }
  if (mins < 720) {
    return {
      stage: "blood_sugar_drop",
      label: "ระดับน้ำตาลคงที่",
      desc: "ร่างกายเริ่มดึงไกลโคเจนสะสมมาใช้เป็นพลังงาน",
      color: "#3B82F6"
    };
  }
  if (mins < 960) {
    return {
      stage: "fat_burning",
      label: "โหมดเผาผลาญไขมัน",
      desc: "อินซูลินลดต่ำ ร่างกายสลายไขมันสะสมมาใช้มากขึ้น",
      color: "#F59E0B"
    };
  }
  if (mins < 1440) {
    return {
      stage: "ketosis",
      label: "คีโตซิสและฟื้นฟูเซลล์",
      desc: "เผาผลาญไขมันเต็มที่และเริ่มกระบวนการ Autophagy",
      color: "#10B981"
    };
  }
  return {
    stage: "deep_autophagy",
    label: "Autophagy ระดับลึก",
    desc: "ฟื้นฟูเซลล์ระดับสูง ควรดื่มน้ำและเกลือแร่ให้เพียงพอ",
    color: "#8B5CF6"
  };
}

function buildActiveFastingInfo(row, nowDate) {
  var startDate = parseBangkokDateInput(row.start_time) || parseSafeDate(row.timestamp) || new Date();
  var now = nowDate || new Date();
  var elapsedMinutes = Math.max(0, Math.round((now.getTime() - startDate.getTime()) / 60000));
  var targetHours = Math.max(1, parseFloat(row.target_hours) || 16);
  var targetMinutes = Math.round(targetHours * 60);
  var remainingMinutes = Math.max(0, targetMinutes - elapsedMinutes);
  var targetEndDate = new Date(startDate.getTime() + targetMinutes * 60000);
  var progressPercent = Math.min(100, Math.round((elapsedMinutes / targetMinutes) * 100));
  return {
    id: row._rowIndex,
    fastId: row.fast_id || "",
    protocol: row.protocol || (targetHours + ":" + Math.max(0, 24 - targetHours)),
    targetHours: targetHours,
    targetMinutes: targetMinutes,
    startTimeIso: startDate.toISOString(),
    startLabel: formatTimeBangkok(startDate, "dd MMM HH:mm"),
    targetEndIso: targetEndDate.toISOString(),
    targetEndLabel: formatTimeBangkok(targetEndDate, "dd MMM HH:mm"),
    elapsedMinutes: elapsedMinutes,
    remainingMinutes: remainingMinutes,
    progressPercent: progressPercent,
    goalReached: elapsedMinutes >= targetMinutes,
    stage: getFastingMetabolicStage(elapsedMinutes),
    note: row.note || ""
  };
}

/**
 * Returns the user's currently active IF session, or null if none.
 */
function getActiveFasting(lineUserId, nowDate) {
  lineUserId = sanitizeUserId(lineUserId);
  if (!lineUserId) return null;
  var logs = getSheetDataAsJson("FastingLogs");
  for (var i = logs.length - 1; i >= 0; i--) {
    var row = logs[i];
    if (sanitizeUserId(row.line_user_id) === lineUserId && String(row.status || "").toLowerCase() === "active") {
      return buildActiveFastingInfo(row, nowDate);
    }
  }
  return null;
}

/**
 * Starts a new IF fasting session if none is active.
 */
function startFasting(lineUserId, protocol, targetHours, startTimeIso, note) {
  lineUserId = sanitizeUserId(lineUserId);
  if (!lineUserId) {
    throw new Error("LINE user ID is missing.");
  }
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(15000);
    updateDatabaseSchema();
    var ss = getSpreadsheet();
    var sheet = ss.getSheetByName("FastingLogs");
    if (!sheet) {
      initializeDatabase();
      sheet = ss.getSheetByName("FastingLogs");
    }

    var existingActive = getActiveFasting(lineUserId);
    if (existingActive) {
      return { ok: false, alreadyActive: true, active: existingActive };
    }

    var rawProto = String(protocol || "16:8").trim() || "16:8";
    var hours = parseProtocolHours(rawProto, targetHours);
    var cleanProtocol = rawProto.toLowerCase() === "custom" ? ("Custom (" + hours + "h)") : rawProto;
    var now = new Date();
    var startDate = parseBangkokDateInput(startTimeIso) || now;
    if (startDate.getTime() > now.getTime() + 5 * 60000) {
      throw new Error("เวลาเริ่มฟาสต์ต้องไม่อยู่ในอนาคต");
    }

    var fastId = generateShortId();
    var headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
    var record = {
      "timestamp": now,
      "line_user_id": lineUserId,
      "fast_id": fastId,
      "protocol": cleanProtocol,
      "target_hours": hours,
      "start_time": startDate.toISOString(),
      "end_time": "",
      "duration_minutes": 0,
      "status": "active",
      "note": String(note || "").substring(0, 300)
    };
    var rowValues = headers.map(function(h) {
      return record.hasOwnProperty(h) ? record[h] : "";
    });
    sheet.appendRow(rowValues);
    delete _sheetDataCache["FastingLogs"];

    var active = getActiveFasting(lineUserId, now);
    return { ok: true, active: active };
  } finally {
    lock.releaseLock();
  }
}

/**
 * Updates start time / protocol / target hours of the currently active fasting session.
 */
function updateActiveFastingStart(lineUserId, startTimeIso, protocol, targetHours) {
  lineUserId = sanitizeUserId(lineUserId);
  if (!lineUserId) throw new Error("LINE user ID is missing.");
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(15000);
    var ss = getSpreadsheet();
    var sheet = ss.getSheetByName("FastingLogs");
    if (!sheet) return { ok: false, noActive: true };

    var logs = getSheetDataAsJson("FastingLogs");
    var activeRow = null;
    for (var i = logs.length - 1; i >= 0; i--) {
      if (sanitizeUserId(logs[i].line_user_id) === lineUserId && String(logs[i].status || "").toLowerCase() === "active") {
        activeRow = logs[i];
        break;
      }
    }
    if (!activeRow) {
      return { ok: false, noActive: true };
    }

    var now = new Date();
    var newStart = parseBangkokDateInput(startTimeIso);
    if (!newStart) {
      throw new Error("รูปแบบเวลาเริ่มไม่ถูกต้อง");
    }
    if (newStart.getTime() > now.getTime() + 5 * 60000) {
      throw new Error("เวลาเริ่มฟาสต์ต้องไม่อยู่ในอนาคต");
    }

    var newProtocol = protocol ? String(protocol).trim() : (activeRow.protocol || "16:8");
    var newHours = (targetHours !== undefined && targetHours !== null && Number(targetHours) > 0)
      ? parseProtocolHours(newProtocol, targetHours)
      : (protocol ? parseProtocolHours(newProtocol) : parseFloat(activeRow.target_hours) || 16);

    var headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
    var updates = {
      "protocol": newProtocol,
      "target_hours": newHours,
      "start_time": newStart.toISOString()
    };
    var rowRange = sheet.getRange(activeRow._rowIndex, 1, 1, headers.length);
    var currentVals = rowRange.getValues()[0];
    for (var col = 0; col < headers.length; col++) {
      if (updates.hasOwnProperty(headers[col])) {
        currentVals[col] = updates[headers[col]];
      }
    }
    rowRange.setValues([currentVals]);
    delete _sheetDataCache["FastingLogs"];

    return { ok: true, active: getActiveFasting(lineUserId, now) };
  } finally {
    lock.releaseLock();
  }
}

/**
 * Ends or cancels the currently active IF session.
 */
function endFasting(lineUserId, endTimeIso, note, cancelOnly) {
  lineUserId = sanitizeUserId(lineUserId);
  if (!lineUserId) throw new Error("LINE user ID is missing.");
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(15000);
    var ss = getSpreadsheet();
    var sheet = ss.getSheetByName("FastingLogs");
    if (!sheet) return { ok: false, noActive: true };

    var logs = getSheetDataAsJson("FastingLogs");
    var activeRow = null;
    for (var i = logs.length - 1; i >= 0; i--) {
      if (sanitizeUserId(logs[i].line_user_id) === lineUserId && String(logs[i].status || "").toLowerCase() === "active") {
        activeRow = logs[i];
        break;
      }
    }
    if (!activeRow) {
      return { ok: false, noActive: true };
    }

    var startDate = parseBangkokDateInput(activeRow.start_time) || parseSafeDate(activeRow.timestamp) || new Date();
    var endDate = parseBangkokDateInput(endTimeIso) || new Date();
    if (endDate.getTime() < startDate.getTime()) {
      endDate = new Date(startDate.getTime());
    }
    var durationMinutes = Math.max(0, Math.round((endDate.getTime() - startDate.getTime()) / 60000));
    var targetHours = Math.max(1, parseFloat(activeRow.target_hours) || 16);
    var metTarget = durationMinutes >= Math.round(targetHours * 60);
    var finalStatus = cancelOnly ? "cancelled" : (metTarget ? "completed" : "ended_early");

    var headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
    var updates = {
      "end_time": endDate.toISOString(),
      "duration_minutes": durationMinutes,
      "status": finalStatus
    };
    if (note) {
      updates["note"] = String(note).substring(0, 300);
    }

    var rowRange = sheet.getRange(activeRow._rowIndex, 1, 1, headers.length);
    var currentVals = rowRange.getValues()[0];
    for (var col = 0; col < headers.length; col++) {
      if (updates.hasOwnProperty(headers[col])) {
        currentVals[col] = updates[headers[col]];
      }
    }
    rowRange.setValues([currentVals]);
    delete _sheetDataCache["FastingLogs"];

    return {
      ok: true,
      session: {
        id: activeRow._rowIndex,
        fastId: activeRow.fast_id || "",
        protocol: activeRow.protocol || "16:8",
        targetHours: targetHours,
        startTimeIso: startDate.toISOString(),
        endTimeIso: endDate.toISOString(),
        startLabel: formatTimeBangkok(startDate, "dd MMM HH:mm"),
        endLabel: formatTimeBangkok(endDate, "dd MMM HH:mm"),
        durationMinutes: durationMinutes,
        status: finalStatus,
        metTarget: metTarget
      }
    };
  } finally {
    lock.releaseLock();
  }
}

/**
 * Compiles IF summary (active session + recent history) for a user.
 */
function getFastingSummary(lineUserId, user) {
  lineUserId = sanitizeUserId(lineUserId);
  var logs = getSheetDataAsJson("FastingLogs");
  var active = null;
  var history = [];
  var completed7Days = 0;
  var now = new Date();

  for (var i = logs.length - 1; i >= 0; i--) {
    var row = logs[i];
    if (sanitizeUserId(row.line_user_id) !== lineUserId) continue;
    var status = String(row.status || "").toLowerCase();
    if (status === "active" && !active) {
      active = buildActiveFastingInfo(row, now);
    } else if (status !== "active") {
      var startD = parseBangkokDateInput(row.start_time) || parseSafeDate(row.timestamp) || now;
      var endD = parseBangkokDateInput(row.end_time) || startD;
      var durMins = parseInt(row.duration_minutes || 0, 10);
      if (status === "completed" && isWithinPast7Days(endD)) {
        completed7Days++;
      }
      if (history.length < 10) {
        history.push({
          id: row._rowIndex,
          fastId: row.fast_id || "",
          protocol: row.protocol || "16:8",
          targetHours: parseFloat(row.target_hours) || 16,
          startLabel: formatTimeBangkok(startD, "dd MMM HH:mm"),
          endLabel: formatTimeBangkok(endD, "dd MMM HH:mm"),
          durationMinutes: durMins,
          status: status || "completed",
          note: row.note || ""
        });
      }
    }
  }

  return {
    active: active,
    preferredProtocol: (user && user.if_protocol) || "16:8",
    preferredTargetHours: (user && parseFloat(user.if_target_hours)) || 16,
    completed7Days: completed7Days,
    history: history
  };
}

/**
 * Calculates daily water target respecting kidney safety rules.
 */
function calculateWaterTarget(user, bloodTest, latestWeight) {
  var conditions = String((user && user.health_conditions) || "").toLowerCase();
  var isKidneyMonitor = conditions.indexOf("kidney") >= 0 ||
                        conditions.indexOf("ไต") >= 0 ||
                        (bloodTest && parseFloat(bloodTest.egfr) > 0 && parseFloat(bloodTest.egfr) < 60);

  var manualTarget = parseInt((user && user.water_target_ml) || 0, 10) || 0;
  if (isKidneyMonitor) {
    return {
      targetMl: manualTarget > 0 ? manualTarget : 0,
      mode: "monitor_clinician_target_required",
      note: "มีภาวะโรคไต/eGFR ต่ำ: ติดตามปริมาณน้ำดื่มและยึดตามปริมาณที่แพทย์กำหนด"
    };
  }
  if (manualTarget > 0) {
    return {
      targetMl: manualTarget,
      mode: "manual",
      note: ""
    };
  }
  var weight = parseFloat(latestWeight || (user && (user.current_weight || user.weight || user.target_weight)) || 0);
  var autoTarget = weight > 0
    ? Math.max(1500, Math.min(4000, Math.round((weight * 33) / 50) * 50))
    : 2000;
  return {
    targetMl: autoTarget,
    mode: "auto",
    note: ""
  };
}

/**
 * Logs plain water intake in milliliters.
 */
function logWater(lineUserId, amountMl, source) {
  lineUserId = sanitizeUserId(lineUserId);
  var ml = Math.round(parseFloat(amountMl));
  if (!lineUserId || !isFinite(ml) || ml <= 0 || ml > 5000) {
    throw new Error("กรุณาระบุปริมาณน้ำดื่มระหว่าง 1 ถึง 5,000 ml");
  }
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(15000);
    updateDatabaseSchema();
    var ss = getSpreadsheet();
    var sheet = ss.getSheetByName("WaterLogs");
    if (!sheet) {
      initializeDatabase();
      sheet = ss.getSheetByName("WaterLogs");
    }
    sheet.appendRow([
      new Date(),
      lineUserId,
      ml,
      source || "manual"
    ]);
    delete _sheetDataCache["WaterLogs"];
    return true;
  } finally {
    lock.releaseLock();
  }
}

/**
 * Deletes a water log entry by row index.
 */
function deleteWaterLog(lineUserId, rowIndex) {
  lineUserId = sanitizeUserId(lineUserId);
  return deleteLogEntry("WaterLogs", rowIndex, lineUserId);
}

/**
 * Compiles today's water intake summary and target.
 */
function getTodayWaterSummary(lineUserId, user, bloodTest, latestWeight) {
  lineUserId = sanitizeUserId(lineUserId);
  if (!user) user = getUser(lineUserId) || { line_user_id: lineUserId };
  if (bloodTest === undefined) bloodTest = getLatestBloodTest(lineUserId);
  if (latestWeight === undefined) latestWeight = getLatestWeight(lineUserId);

  var logs = getSheetDataAsJson("WaterLogs");
  var totalMl = 0;
  var todayLogs = [];

  for (var i = logs.length - 1; i >= 0; i--) {
    var row = logs[i];
    if (sanitizeUserId(row.line_user_id) === lineUserId && isToday(row.timestamp)) {
      var ml = Math.round(parseFloat(row.amount_ml || 0));
      if (ml > 0) {
        totalMl += ml;
        todayLogs.push({
          id: row._rowIndex,
          amountMl: ml,
          source: row.source || "manual",
          time: formatTimeBangkok(row.timestamp, "HH:mm")
        });
      }
    }
  }

  var targetInfo = calculateWaterTarget(user, bloodTest, latestWeight);
  var targetMl = targetInfo.targetMl;
  var remainingMl = targetMl > 0 ? Math.max(0, targetMl - totalMl) : 0;
  var percent = targetMl > 0 ? Math.min(100, Math.round((totalMl / targetMl) * 100)) : 0;

  return {
    totalMl: totalMl,
    targetMl: targetMl,
    remainingMl: remainingMl,
    percent: percent,
    mode: targetInfo.mode,
    note: targetInfo.note,
    logs: todayLogs
  };
}

// =========================================================================
// Phase 2: Sleep Tracker & Medication Checklist Database Functions
// =========================================================================

function getTodayDateStringBangkok(dateObj) {
  var d = parseSafeDate(dateObj) || new Date();
  if (typeof Utilities !== "undefined" && Utilities.formatDate) {
    return Utilities.formatDate(d, "GMT+7", "yyyy-MM-dd");
  }
  var bkk = new Date(d.getTime() + 7 * 3600000);
  return bkk.toISOString().slice(0, 10);
}

function normalizeTimeStringBangkok(val) {
  if (!val) return "";
  if (val instanceof Date && !isNaN(val.getTime())) {
    return formatTimeBangkok(val, "HH:mm");
  }
  var str = String(val).trim();
  if (/^\d{1,2}:\d{2}$/.test(str)) {
    var parts = str.split(":");
    return String(parseInt(parts[0], 10)).padStart(2, "0") + ":" + parts[1];
  }
  var parsed = parseSafeDate(str);
  if (parsed) return formatTimeBangkok(parsed, "HH:mm");
  return str;
}

/**
 * Normalizes a date cell (which Google Sheets may auto-parse into a Date object)
 * to a "yyyy-MM-dd" string in GMT+7.
 */
function normalizeDateKeyBangkok(val, fallbackTimestamp) {
  if (val instanceof Date && !isNaN(val.getTime())) {
    return getTodayDateStringBangkok(val);
  }
  var str = String(val || "").trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(str)) {
    return str.slice(0, 10);
  }
  if (str) {
    var parsed = parseSafeDate(str);
    if (parsed) return getTodayDateStringBangkok(parsed);
  }
  return getTodayDateStringBangkok(fallbackTimestamp);
}

function formatDateLabelBangkok(dateStr) {
  var m = String(dateStr || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return String(dateStr || "");
  var months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  var monthIdx = Math.max(0, Math.min(11, parseInt(m[2], 10) - 1));
  return m[3] + " " + months[monthIdx];
}

/**
 * Calculates sleep duration in hours from "HH:mm" bedTime and wakeTime (supports crossing midnight).
 */
function calculateSleepDurationHours(bedTime, wakeTime) {
  var bMatch = String(bedTime || "").trim().match(/^(\d{1,2}):(\d{2})$/);
  var wMatch = String(wakeTime || "").trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!bMatch || !wMatch) return 0;

  var bh = parseInt(bMatch[1], 10);
  var bm = parseInt(bMatch[2], 10);
  var wh = parseInt(wMatch[1], 10);
  var wm = parseInt(wMatch[2], 10);
  if (bh > 23 || bm > 59 || wh > 23 || wm > 59) return 0;

  var bedMins = bh * 60 + bm;
  var wakeMins = wh * 60 + wm;
  if (wakeMins <= bedMins) {
    wakeMins += 24 * 60;
  }
  var diffHours = (wakeMins - bedMins) / 60;
  return Math.round(diffHours * 100) / 100;
}

/**
 * Logs a sleep record for the user.
 */
function logSleep(lineUserId, data) {
  lineUserId = sanitizeUserId(lineUserId);
  if (!lineUserId) throw new Error("LINE user ID is missing.");
  data = data || {};

  var bedTime = String(data.bedTime || data.bed_time || "").trim();
  var wakeTime = String(data.wakeTime || data.wake_time || "").trim();
  var durationHours = parseFloat(data.durationHours || data.duration_hours || 0);
  if ((!isFinite(durationHours) || durationHours <= 0) && bedTime && wakeTime) {
    durationHours = calculateSleepDurationHours(bedTime, wakeTime);
  }
  if (!isFinite(durationHours) || durationHours < 0.5 || durationHours > 24) {
    throw new Error("กรุณาระบุชั่วโมงการนอนระหว่าง 0.5 ถึง 24 ชั่วโมง หรือระบุเวลานอน-เวลาตื่น");
  }
  durationHours = Math.round(durationHours * 100) / 100;

  var quality = parseInt(data.quality || 3, 10);
  if (!isFinite(quality) || quality < 1 || quality > 5) quality = 3;
  var sleepDate = String(data.sleepDate || data.sleep_date || "").trim() || getTodayDateStringBangkok();
  var note = String(data.note || "").trim().substring(0, 300);

  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(15000);
    updateDatabaseSchema();
    var ss = getSpreadsheet();
    var sheet = ss.getSheetByName("SleepLogs");
    if (!sheet) {
      initializeDatabase();
      sheet = ss.getSheetByName("SleepLogs");
    }

    var headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
    var record = {
      "timestamp": new Date(),
      "line_user_id": lineUserId,
      "sleep_date": sleepDate,
      "bed_time": bedTime,
      "wake_time": wakeTime,
      "duration_hours": durationHours,
      "quality": quality,
      "note": note
    };
    var rowValues = headers.map(function(h) {
      return record.hasOwnProperty(h) ? record[h] : "";
    });
    sheet.appendRow(rowValues);
    delete _sheetDataCache["SleepLogs"];
    return record;
  } finally {
    lock.releaseLock();
  }
}

/**
 * Deletes a sleep log entry by row index.
 */
function deleteSleepLog(lineUserId, rowIndex) {
  lineUserId = sanitizeUserId(lineUserId);
  return deleteLogEntry("SleepLogs", rowIndex, lineUserId);
}

/**
 * Compiles 7-day sleep summary and recent entries for the user.
 */
function getSleepSummary(lineUserId, user) {
  lineUserId = sanitizeUserId(lineUserId);
  var targetHours = (user && parseFloat(user.sleep_target_hours)) || 7.5;
  var logs = getSheetDataAsJson("SleepLogs");
  var entries = [];

  for (var i = logs.length - 1; i >= 0; i--) {
    var row = logs[i];
    if (sanitizeUserId(row.line_user_id) !== lineUserId) continue;
    var dur = parseFloat(row.duration_hours || 0);
    if (!isFinite(dur) || dur <= 0) continue;
    var sDate = normalizeDateKeyBangkok(row.sleep_date, row.timestamp);
    entries.push({
      id: row._rowIndex,
      sleepDate: sDate,
      dateLabel: formatDateLabelBangkok(sDate),
      bedTime: normalizeTimeStringBangkok(row.bed_time),
      wakeTime: normalizeTimeStringBangkok(row.wake_time),
      durationHours: Math.round(dur * 10) / 10,
      quality: parseInt(row.quality || 3, 10) || 3,
      note: row.note || ""
    });
  }

  var recent = entries.slice(0, 7);
  var sum7 = 0;
  for (var k = 0; k < recent.length; k++) {
    sum7 += recent[k].durationHours;
  }
  var avg7Days = recent.length > 0 ? Math.round((sum7 / recent.length) * 10) / 10 : 0;

  return {
    targetHours: targetHours,
    latest: recent.length > 0 ? recent[0] : null,
    avg7Days: avg7Days,
    history: recent
  };
}

/**
 * Adds a new recurring medication/vitamin item using a stable UUID med_id.
 */
function saveMedication(lineUserId, data) {
  lineUserId = sanitizeUserId(lineUserId);
  if (!lineUserId) throw new Error("LINE user ID is missing.");
  data = data || {};

  var medName = String(data.medName || data.med_name || "").trim().substring(0, 120);
  if (!medName) throw new Error("กรุณาระบุชื่อยาหรือวิตามิน");

  var allowedPeriods = { morning: true, noon: true, evening: true, bedtime: true };
  var period = allowedPeriods[data.period] ? data.period : "morning";
  var allowedTiming = { before_meal: true, after_meal: true, with_meal: true, anytime: true };
  var mealTiming = allowedTiming[data.mealTiming || data.meal_timing] ? (data.mealTiming || data.meal_timing) : "after_meal";
  var dosage = String(data.dosage || "").trim().substring(0, 80);
  var scheduleTime = String(data.scheduleTime || data.schedule_time || "").trim().substring(0, 10);
  var medId = generateShortId();

  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(15000);
    updateDatabaseSchema();
    var ss = getSpreadsheet();
    var sheet = ss.getSheetByName("Medications");
    if (!sheet) {
      initializeDatabase();
      sheet = ss.getSheetByName("Medications");
    }

    var headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
    var record = {
      "timestamp": new Date(),
      "line_user_id": lineUserId,
      "med_id": medId,
      "med_name": medName,
      "dosage": dosage,
      "meal_timing": mealTiming,
      "schedule_time": scheduleTime,
      "period": period,
      "active": true
    };
    var rowValues = headers.map(function(h) {
      return record.hasOwnProperty(h) ? record[h] : "";
    });
    sheet.appendRow(rowValues);
    delete _sheetDataCache["Medications"];
    return record;
  } finally {
    lock.releaseLock();
  }
}

/**
 * Soft-deletes a medication by UUID med_id so MedicationLogs history stays accurate.
 */
function deactivateMedication(lineUserId, medId) {
  lineUserId = sanitizeUserId(lineUserId);
  medId = String(medId || "").trim();
  if (!lineUserId || !medId) return false;

  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(15000);
    var ss = getSpreadsheet();
    var sheet = ss.getSheetByName("Medications");
    if (!sheet) return false;

    var logs = getSheetDataAsJson("Medications");
    var targetRow = null;
    for (var i = 0; i < logs.length; i++) {
      if (sanitizeUserId(logs[i].line_user_id) === lineUserId && String(logs[i].med_id || "").trim() === medId) {
        targetRow = logs[i];
        break;
      }
    }
    if (!targetRow) return false;

    var headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
    var activeCol = headers.indexOf("active");
    if (activeCol === -1) return false;
    sheet.getRange(targetRow._rowIndex, activeCol + 1, 1, 1).setValues([[false]]);
    delete _sheetDataCache["Medications"];
    return true;
  } finally {
    lock.releaseLock();
  }
}

/**
 * Toggles or sets today's taken status for a medication by med_id.
 */
function toggleMedicationTaken(lineUserId, medId, logDate, forceTaken) {
  lineUserId = sanitizeUserId(lineUserId);
  medId = String(medId || "").trim();
  if (!lineUserId || !medId) throw new Error("ข้อมูลยาไม่ครบถ้วน");
  var targetDate = String(logDate || "").trim() || getTodayDateStringBangkok();

  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(15000);
    updateDatabaseSchema();
    var ss = getSpreadsheet();
    var meds = getSheetDataAsJson("Medications");
    var med = null;
    for (var i = 0; i < meds.length; i++) {
      var isMedActive = meds[i].active !== false && String(meds[i].active).toLowerCase() !== "false";
      if (isMedActive && sanitizeUserId(meds[i].line_user_id) === lineUserId && String(meds[i].med_id || "").trim() === medId) {
        med = meds[i];
        break;
      }
    }
    if (!med) throw new Error("ไม่พบรายการยานี้ที่ใช้งานอยู่");

    var logSheet = ss.getSheetByName("MedicationLogs");
    if (!logSheet) {
      initializeDatabase();
      logSheet = ss.getSheetByName("MedicationLogs");
    }

    var logs = getSheetDataAsJson("MedicationLogs");
    var existingRow = null;
    for (var j = logs.length - 1; j >= 0; j--) {
      var lDate = normalizeDateKeyBangkok(logs[j].log_date, logs[j].timestamp);
      if (sanitizeUserId(logs[j].line_user_id) === lineUserId &&
          String(logs[j].med_id || "").trim() === medId &&
          lDate === targetDate) {
        existingRow = logs[j];
        break;
      }
    }

    var now = new Date();
    var takenAt = formatTimeBangkok(now, "HH:mm");
    var headers = logSheet.getRange(1, 1, 1, logSheet.getLastColumn()).getValues()[0];

    if (existingRow) {
      var currentlyTaken = String(existingRow.status || "").toLowerCase() === "taken";
      var nextStatus = forceTaken ? "taken" : (currentlyTaken ? "unchecked" : "taken");
      var rowRange = logSheet.getRange(existingRow._rowIndex, 1, 1, headers.length);
      var currentVals = rowRange.getValues()[0];
      for (var col = 0; col < headers.length; col++) {
        if (headers[col] === "status") currentVals[col] = nextStatus;
        if (headers[col] === "taken_at") currentVals[col] = nextStatus === "taken" ? takenAt : "";
        if (headers[col] === "timestamp") currentVals[col] = now;
      }
      rowRange.setValues([currentVals]);
      delete _sheetDataCache["MedicationLogs"];
      return { medId: medId, medName: med.med_name, status: nextStatus, takenAt: nextStatus === "taken" ? takenAt : "" };
    }

    var record = {
      "timestamp": now,
      "line_user_id": lineUserId,
      "med_id": medId,
      "med_name": med.med_name || "",
      "log_date": targetDate,
      "taken_at": takenAt,
      "status": "taken"
    };
    var rowValues = headers.map(function(h) {
      return record.hasOwnProperty(h) ? record[h] : "";
    });
    logSheet.appendRow(rowValues);
    delete _sheetDataCache["MedicationLogs"];
    return { medId: medId, medName: med.med_name, status: "taken", takenAt: takenAt };
  } finally {
    lock.releaseLock();
  }
}

/**
 * Finds an active medication by name substring and marks it taken today.
 */
function markMedicationTakenByName(lineUserId, medNameQuery, periodHint) {
  lineUserId = sanitizeUserId(lineUserId);
  var query = String(medNameQuery || "").trim().toLowerCase();
  var checklist = getTodayMedicationChecklist(lineUserId);
  if (!checklist.items || checklist.items.length === 0) {
    return { ok: false, reason: "no_medications" };
  }

  var matched = null;
  for (var i = 0; i < checklist.items.length; i++) {
    var item = checklist.items[i];
    var nameLower = String(item.medName || "").toLowerCase();
    if (query && (nameLower.indexOf(query) >= 0 || query.indexOf(nameLower) >= 0)) {
      if (!periodHint || item.period === periodHint) {
        matched = item;
        break;
      }
      if (!matched) matched = item;
    }
  }
  if (!matched && periodHint) {
    for (var j = 0; j < checklist.items.length; j++) {
      if (checklist.items[j].period === periodHint && !checklist.items[j].taken) {
        matched = checklist.items[j];
        break;
      }
    }
  }
  if (!matched) {
    return { ok: false, reason: "not_found", checklist: checklist };
  }

  var result = toggleMedicationTaken(lineUserId, matched.medId, null, true);
  return { ok: true, result: result, checklist: getTodayMedicationChecklist(lineUserId) };
}

/**
 * Returns today's active medication checklist merged with MedicationLogs.
 */
function getTodayMedicationChecklist(lineUserId, targetDate) {
  lineUserId = sanitizeUserId(lineUserId);
  var todayStr = String(targetDate || "").trim() || getTodayDateStringBangkok();
  var meds = getSheetDataAsJson("Medications");
  var logs = getSheetDataAsJson("MedicationLogs");

  var takenMap = {};
  for (var j = 0; j < logs.length; j++) {
    var l = logs[j];
    if (sanitizeUserId(l.line_user_id) !== lineUserId) continue;
    var lDate = normalizeDateKeyBangkok(l.log_date, l.timestamp);
    if (lDate === todayStr) {
      takenMap[String(l.med_id || "").trim()] = {
        taken: String(l.status || "").toLowerCase() === "taken",
        takenAt: normalizeTimeStringBangkok(l.taken_at)
      };
    }
  }

  var periodOrder = { morning: 1, noon: 2, evening: 3, bedtime: 4 };
  var items = [];
  var takenCount = 0;

  for (var i = 0; i < meds.length; i++) {
    var m = meds[i];
    if (sanitizeUserId(m.line_user_id) !== lineUserId) continue;
    var isActive = m.active !== false && String(m.active).toLowerCase() !== "false";
    if (!isActive) continue;

    var medId = String(m.med_id || "").trim();
    var statusInfo = takenMap[medId] || { taken: false, takenAt: "" };
    if (statusInfo.taken) takenCount++;

    items.push({
      medId: medId,
      medName: m.med_name || "",
      dosage: m.dosage || "",
      mealTiming: m.meal_timing || "after_meal",
      scheduleTime: normalizeTimeStringBangkok(m.schedule_time),
      period: m.period || "morning",
      taken: statusInfo.taken,
      takenAt: statusInfo.takenAt
    });
  }

  items.sort(function(a, b) {
    var pa = periodOrder[a.period] || 9;
    var pb = periodOrder[b.period] || 9;
    if (pa !== pb) return pa - pb;
    return String(a.scheduleTime).localeCompare(String(b.scheduleTime));
  });

  return {
    date: todayStr,
    totalCount: items.length,
    takenCount: takenCount,
    items: items
  };
}

// =========================================================================
// Phase 4: Streaks & Weekly Report Analytics
// =========================================================================

function getDateKeyDaysAgoBangkok(daysAgo, refDate) {
  var base = refDate ? new Date(refDate.getTime()) : new Date();
  var target = new Date(base.getTime() - (daysAgo || 0) * 24 * 3600000);
  return getTodayDateStringBangkok(target);
}

function computeStreakStatsFromDaySet(daySet, todayKey, yesterdayKey, maxLookbackDays, refDate) {
  var lookback = maxLookbackDays || 30;
  var current = 0;
  var startOffset = daySet[todayKey] ? 0 : (daySet[yesterdayKey] ? 1 : -1);
  if (startOffset >= 0) {
    for (var d = startOffset; d < lookback; d++) {
      var key = getDateKeyDaysAgoBangkok(d, refDate);
      if (daySet[key]) {
        current++;
      } else {
        break;
      }
    }
  }

  var best = 0;
  var run = 0;
  for (var i = lookback - 1; i >= 0; i--) {
    var k = getDateKeyDaysAgoBangkok(i, refDate);
    if (daySet[k]) {
      run++;
      if (run > best) best = run;
    } else {
      run = 0;
    }
  }
  return { current: current, best: best };
}

/**
 * Calculates independent current & best streaks over the past 30 days
 * for calories, fasting, water, and exercise.
 */
function calculateStreaks(lineUserId, preloaded) {
  lineUserId = sanitizeUserId(lineUserId);
  preloaded = preloaded || {};
  var refDate = preloaded.refDate || new Date();
  var user = preloaded.user || getUser(lineUserId) || { line_user_id: lineUserId };
  var foodLogs = preloaded.foodLogs || getSheetDataAsJson("FoodLogs");
  var exerciseLogs = preloaded.exerciseLogs || getSheetDataAsJson("ExerciseLogs");
  var fastingLogs = preloaded.fastingLogs || getSheetDataAsJson("FastingLogs");
  var waterLogs = preloaded.waterLogs || getSheetDataAsJson("WaterLogs");
  var bloodTest = preloaded.bloodTest !== undefined ? preloaded.bloodTest : getLatestBloodTest(lineUserId);
  var latestWeight = preloaded.latestWeight !== undefined ? preloaded.latestWeight : getLatestWeight(lineUserId);

  var calTarget = parseInt(user.daily_calorie_target || 2000, 10) || 2000;
  var waterTargetInfo = calculateWaterTarget(user, bloodTest, latestWeight);
  var isKidneyWater = waterTargetInfo.mode === "monitor_clinician_target_required";

  var calByDay = {};
  for (var i = 0; i < foodLogs.length; i++) {
    var f = foodLogs[i];
    if (sanitizeUserId(f.line_user_id) !== lineUserId || !parseSafeDate(f.timestamp)) continue;
    var fKey = getTodayDateStringBangkok(f.timestamp);
    if (!calByDay[fKey]) calByDay[fKey] = { consumed: 0, burned: 0 };
    calByDay[fKey].consumed += parseFloat(f.calories || 0);
  }

  var exerciseDaySet = {};
  for (var j = 0; j < exerciseLogs.length; j++) {
    var ex = exerciseLogs[j];
    if (sanitizeUserId(ex.line_user_id) !== lineUserId || !parseSafeDate(ex.timestamp)) continue;
    var eKey = getTodayDateStringBangkok(ex.timestamp);
    if (!calByDay[eKey]) calByDay[eKey] = { consumed: 0, burned: 0 };
    var burned = parseFloat(ex.calories_burned || 0);
    calByDay[eKey].burned += burned;
    if (burned > 0 || parseFloat(ex.duration_minutes || 0) > 0 || parseFloat(ex.reps || 0) > 0) {
      exerciseDaySet[eKey] = true;
    }
  }

  var calSuccessSet = {};
  for (var dayKey in calByDay) {
    if (!Object.prototype.hasOwnProperty.call(calByDay, dayKey)) continue;
    var dStats = calByDay[dayKey];
    if (dStats.consumed > 0 && (dStats.consumed - dStats.burned) <= calTarget) {
      calSuccessSet[dayKey] = true;
    }
  }

  var fastingSuccessSet = {};
  for (var k = 0; k < fastingLogs.length; k++) {
    var fast = fastingLogs[k];
    if (sanitizeUserId(fast.line_user_id) !== lineUserId) continue;
    if (String(fast.status || "").toLowerCase() === "completed") {
      var endD = parseBangkokDateInput(fast.end_time) || parseSafeDate(fast.timestamp);
      if (endD) {
        fastingSuccessSet[getTodayDateStringBangkok(endD)] = true;
      }
    }
  }

  var waterByDay = {};
  for (var w = 0; w < waterLogs.length; w++) {
    var wl = waterLogs[w];
    if (sanitizeUserId(wl.line_user_id) !== lineUserId || !parseSafeDate(wl.timestamp)) continue;
    var wKey = getTodayDateStringBangkok(wl.timestamp);
    waterByDay[wKey] = (waterByDay[wKey] || 0) + parseFloat(wl.amount_ml || 0);
  }

  var waterSuccessSet = {};
  for (var wk in waterByDay) {
    if (!Object.prototype.hasOwnProperty.call(waterByDay, wk)) continue;
    if (isKidneyWater) {
      if (waterByDay[wk] > 0) waterSuccessSet[wk] = true;
    } else if (waterByDay[wk] >= (waterTargetInfo.targetMl || 2000)) {
      waterSuccessSet[wk] = true;
    }
  }

  var todayKey = getDateKeyDaysAgoBangkok(0, refDate);
  var yesterdayKey = getDateKeyDaysAgoBangkok(1, refDate);

  var calStats = computeStreakStatsFromDaySet(calSuccessSet, todayKey, yesterdayKey, 30, refDate);
  var fastStats = computeStreakStatsFromDaySet(fastingSuccessSet, todayKey, yesterdayKey, 30, refDate);
  var waterStats = computeStreakStatsFromDaySet(waterSuccessSet, todayKey, yesterdayKey, 30, refDate);
  var exStats = computeStreakStatsFromDaySet(exerciseDaySet, todayKey, yesterdayKey, 30, refDate);

  return {
    calories: { current: calStats.current, best: calStats.best, target: calTarget },
    fasting: { current: fastStats.current, best: fastStats.best },
    water: { current: waterStats.current, best: waterStats.best, mode: waterTargetInfo.mode, targetMl: waterTargetInfo.targetMl },
    exercise: { current: exStats.current, best: exStats.best }
  };
}

/**
 * Computes an on-demand 7-day Weekly Report comparing the last 7 days vs previous 7 days.
 */
function getWeeklyReport(lineUserId, refDate) {
  lineUserId = sanitizeUserId(lineUserId);
  if (!lineUserId) throw new Error("LINE user ID is missing.");
  var nowRef = refDate || new Date();
  var user = getUser(lineUserId) || saveUser({ line_user_id: lineUserId });
  var foodLogs = getSheetDataAsJson("FoodLogs");
  var exerciseLogs = getSheetDataAsJson("ExerciseLogs");
  var weightLogs = getSheetDataAsJson("WeightLogs");
  var fastingLogs = getSheetDataAsJson("FastingLogs");
  var waterLogs = getSheetDataAsJson("WaterLogs");
  var sleepLogs = getSheetDataAsJson("SleepLogs");
  var meds = getSheetDataAsJson("Medications");
  var medLogs = getSheetDataAsJson("MedicationLogs");
  var bloodTest = getLatestBloodTest(lineUserId);

  var cur7Set = {};
  var prev7Set = {};
  for (var d = 0; d < 7; d++) cur7Set[getDateKeyDaysAgoBangkok(d, nowRef)] = true;
  for (var p = 7; p < 14; p++) prev7Set[getDateKeyDaysAgoBangkok(p, nowRef)] = true;

  var curFoodByDay = {};
  var prevFoodByDay = {};
  for (var i = 0; i < foodLogs.length; i++) {
    var f = foodLogs[i];
    if (sanitizeUserId(f.line_user_id) !== lineUserId || !parseSafeDate(f.timestamp)) continue;
    var fk = getTodayDateStringBangkok(f.timestamp);
    var fcal = parseFloat(f.calories || 0);
    if (cur7Set[fk]) curFoodByDay[fk] = (curFoodByDay[fk] || 0) + fcal;
    else if (prev7Set[fk]) prevFoodByDay[fk] = (prevFoodByDay[fk] || 0) + fcal;
  }

  var avgObjectValues = function(map) {
    var keys = Object.keys(map);
    if (keys.length === 0) return 0;
    var sum = 0;
    for (var idx = 0; idx < keys.length; idx++) sum += map[keys[idx]];
    return Math.round(sum / keys.length);
  };

  var curBurned = 0, curExCount = 0, prevExCount = 0;
  for (var j = 0; j < exerciseLogs.length; j++) {
    var ex = exerciseLogs[j];
    if (sanitizeUserId(ex.line_user_id) !== lineUserId || !parseSafeDate(ex.timestamp)) continue;
    var ek = getTodayDateStringBangkok(ex.timestamp);
    if (cur7Set[ek]) {
      curBurned += parseFloat(ex.calories_burned || 0);
      curExCount++;
    } else if (prev7Set[ek]) {
      prevExCount++;
    }
  }

  var curWeights = [];
  var prevWeights = [];
  for (var w = 0; w < weightLogs.length; w++) {
    var wl = weightLogs[w];
    if (sanitizeUserId(wl.line_user_id) !== lineUserId || !wl.timestamp) continue;
    var wd = parseSafeDate(wl.timestamp);
    if (!wd) continue;
    var wk = getTodayDateStringBangkok(wd);
    var val = parseFloat(wl.weight);
    if (!isFinite(val) || val <= 0) continue;
    if (cur7Set[wk]) curWeights.push({ t: wd.getTime(), w: val });
    else if (prev7Set[wk]) prevWeights.push({ t: wd.getTime(), w: val });
  }
  curWeights.sort(function(a, b) { return a.t - b.t; });
  prevWeights.sort(function(a, b) { return a.t - b.t; });

  var latestWeight = curWeights.length > 0 ? curWeights[curWeights.length - 1].w : null;
  var baselineWeight = prevWeights.length > 0 ? prevWeights[prevWeights.length - 1].w : (curWeights.length > 1 ? curWeights[0].w : null);
  var weightChange = (latestWeight !== null && baselineWeight !== null)
    ? Math.round((latestWeight - baselineWeight) * 10) / 10
    : null;

  var curFastCompleted = 0, prevFastCompleted = 0;
  for (var fi = 0; fi < fastingLogs.length; fi++) {
    var fast = fastingLogs[fi];
    if (sanitizeUserId(fast.line_user_id) !== lineUserId) continue;
    if (String(fast.status || "").toLowerCase() === "completed") {
      var fend = parseBangkokDateInput(fast.end_time) || parseSafeDate(fast.timestamp);
      if (!fend) continue;
      var fk2 = getTodayDateStringBangkok(fend);
      if (cur7Set[fk2]) curFastCompleted++;
      else if (prev7Set[fk2]) prevFastCompleted++;
    }
  }

  var curWaterByDay = {};
  for (var wi = 0; wi < waterLogs.length; wi++) {
    var wLog = waterLogs[wi];
    if (sanitizeUserId(wLog.line_user_id) !== lineUserId || !parseSafeDate(wLog.timestamp)) continue;
    var wKey = getTodayDateStringBangkok(wLog.timestamp);
    if (cur7Set[wKey]) {
      curWaterByDay[wKey] = (curWaterByDay[wKey] || 0) + parseFloat(wLog.amount_ml || 0);
    }
  }
  var avgWaterMl = avgObjectValues(curWaterByDay);
  var waterTargetInfo = calculateWaterTarget(user, bloodTest, latestWeight || getLatestWeight(lineUserId));

  var curSleepVals = [], prevSleepVals = [];
  for (var si = 0; si < sleepLogs.length; si++) {
    var sl = sleepLogs[si];
    if (sanitizeUserId(sl.line_user_id) !== lineUserId) continue;
    var sDate = normalizeDateKeyBangkok(sl.sleep_date, sl.timestamp);
    var sDur = parseFloat(sl.duration_hours || 0);
    if (!isFinite(sDur) || sDur <= 0) continue;
    if (cur7Set[sDate]) curSleepVals.push(sDur);
    else if (prev7Set[sDate]) prevSleepVals.push(sDur);
  }
  var avgSleepHours = curSleepVals.length > 0 ? Math.round((curSleepVals.reduce(function(a, b) { return a + b; }, 0) / curSleepVals.length) * 10) / 10 : 0;
  var prevAvgSleepHours = prevSleepVals.length > 0 ? Math.round((prevSleepVals.reduce(function(a, b) { return a + b; }, 0) / prevSleepVals.length) * 10) / 10 : 0;

  var activeMedIds = {};
  var activeMedCount = 0;
  for (var mi = 0; mi < meds.length; mi++) {
    var m = meds[mi];
    var isActive = m.active !== false && String(m.active).toLowerCase() !== "false";
    if (isActive && sanitizeUserId(m.line_user_id) === lineUserId) {
      activeMedIds[String(m.med_id || "").trim()] = true;
      activeMedCount++;
    }
  }
  var medTakenPairs = {};
  for (var mli = 0; mli < medLogs.length; mli++) {
    var ml = medLogs[mli];
    if (sanitizeUserId(ml.line_user_id) !== lineUserId) continue;
    var mlDate = normalizeDateKeyBangkok(ml.log_date, ml.timestamp);
    var mlMedId = String(ml.med_id || "").trim();
    if (cur7Set[mlDate] && activeMedIds[mlMedId] && String(ml.status || "").toLowerCase() === "taken") {
      medTakenPairs[mlDate + "::" + mlMedId] = true;
    }
  }
  var medAdherencePct = activeMedCount > 0
    ? Math.min(100, Math.round((Object.keys(medTakenPairs).length / (activeMedCount * 7)) * 100))
    : null;

  var streaks = calculateStreaks(lineUserId, {
    refDate: nowRef,
    user: user,
    foodLogs: foodLogs,
    exerciseLogs: exerciseLogs,
    fastingLogs: fastingLogs,
    waterLogs: waterLogs,
    bloodTest: bloodTest,
    latestWeight: latestWeight
  });

  var avgCaloriesConsumed = avgObjectValues(curFoodByDay);
  var prevAvgCaloriesConsumed = avgObjectValues(prevFoodByDay);
  var calTarget = parseInt(user.daily_calorie_target || 2000, 10) || 2000;

  // Consistency score (0-100) based on logged/achieved metrics over 7 days
  var scoreParts = [];
  var foodDaysLogged = Object.keys(curFoodByDay).length;
  scoreParts.push(Math.min(100, Math.round((foodDaysLogged / 7) * 100)));
  if (curFastCompleted > 0 || fastingLogs.some(function(x) { return sanitizeUserId(x.line_user_id) === lineUserId; })) {
    scoreParts.push(Math.min(100, Math.round((curFastCompleted / 5) * 100)));
  }
  if (waterTargetInfo.mode !== "monitor_clinician_target_required" && waterTargetInfo.targetMl > 0) {
    scoreParts.push(Math.min(100, Math.round((avgWaterMl / waterTargetInfo.targetMl) * 100)));
  }
  if (curSleepVals.length > 0) {
    var sleepTarget = parseFloat(user.sleep_target_hours || 7.5) || 7.5;
    scoreParts.push(Math.min(100, Math.round((avgSleepHours / sleepTarget) * 100)));
  }
  if (medAdherencePct !== null) {
    scoreParts.push(medAdherencePct);
  }
  var consistencyScore = scoreParts.length > 0
    ? Math.round(scoreParts.reduce(function(a, b) { return a + b; }, 0) / scoreParts.length)
    : 0;

  var highlights = [];
  if (weightChange !== null) {
    if (weightChange < 0) highlights.push("⚖️ น้ำหนักลดลง " + Math.abs(weightChange) + " kg เทียบช่วงสัปดาห์ก่อน");
    else if (weightChange > 0) highlights.push("⚖️ น้ำหนักเพิ่มขึ้น +" + weightChange + " kg ลองตรวจแคลอรีและโซเดียมย้อนหลัง");
    else highlights.push("⚖️ น้ำหนักคงที่ต่อเนื่อง");
  }
  if (avgCaloriesConsumed > 0) {
    highlights.push(avgCaloriesConsumed <= calTarget
      ? ("🍽️ กินเฉลี่ย " + avgCaloriesConsumed + " kcal/วัน (อยู่ในเป้า " + calTarget + " kcal)")
      : ("🍽️ กินเฉลี่ย " + avgCaloriesConsumed + " kcal/วัน (เกินเป้า " + calTarget + " kcal)"));
  }
  if (curFastCompleted > 0) {
    highlights.push("⏱️ ทำ IF สำเร็จ " + curFastCompleted + " รอบใน 7 วัน");
  }
  if (curExCount > 0) {
    highlights.push("🏃 ออกกำลังกาย " + curExCount + " ครั้ง เผาผลาญรวม " + Math.round(curBurned) + " kcal");
  }
  if (avgSleepHours > 0) {
    highlights.push("😴 นอนเฉลี่ย " + avgSleepHours + " ชม./คืน");
  }
  if (highlights.length === 0) {
    highlights.push("เริ่มต้นบันทึกอาหาร น้ำดื่ม IF หรือการนอน เพื่อให้ระบบสรุปแนวโน้มรายสัปดาห์ให้คุณ");
  }

  return {
    periodLabel: formatDateLabelBangkok(getDateKeyDaysAgoBangkok(6, nowRef)) + " – " + formatDateLabelBangkok(getDateKeyDaysAgoBangkok(0, nowRef)),
    consistencyScore: consistencyScore,
    avgCaloriesConsumed: avgCaloriesConsumed,
    prevAvgCaloriesConsumed: prevAvgCaloriesConsumed,
    calorieTarget: calTarget,
    foodDaysLogged: foodDaysLogged,
    totalCaloriesBurned: Math.round(curBurned),
    exerciseSessions: curExCount,
    prevExerciseSessions: prevExCount,
    weightChange: weightChange,
    latestWeight: latestWeight,
    fastingCompleted: curFastCompleted,
    prevFastingCompleted: prevFastCompleted,
    avgWaterMl: avgWaterMl,
    waterTargetMl: waterTargetInfo.targetMl,
    waterMode: waterTargetInfo.mode,
    avgSleepHours: avgSleepHours,
    prevAvgSleepHours: prevAvgSleepHours,
    medAdherencePct: medAdherencePct,
    streaks: streaks,
    highlights: highlights
  };
}
