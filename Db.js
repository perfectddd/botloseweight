/**
 * Database Layer for LINE Food Tracker (Google Sheets)
 * Handles sheet initialization, data read/write, BMR/TDEE logic, and daily summary calculations.
 */

// Global config - uses active spreadsheet by default
// Global cache to avoid opening the spreadsheet multiple times in the same request
var _cachedSpreadsheet = null;
var _sheetDataCache = {};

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
      "google_fit_token", "current_weight", "health_conditions", "calorie_target_mode", "created_at"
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
    "BloodPressureLogs": BLOOD_PRESSURE_HEADERS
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
      var aptHeaders = [
        "timestamp", "line_user_id", "patient_name", "hospital_name",
        "appointment_date", "appointment_time", "department", "queue_number",
        "note", "created_at_str", "status"
      ];
      appointmentsSheet.appendRow(aptHeaders);
      appointmentsSheet.getRange(1, 1, 1, aptHeaders.length).setFontWeight("bold");
      appointmentsSheet.setFrozenRows(1);
    }

    // Ensure BloodPressureLogs sheet exists
    if (!ss.getSheetByName("BloodPressureLogs")) {
      var bpSheet = ss.insertSheet("BloodPressureLogs");
      bpSheet.appendRow(BLOOD_PRESSURE_HEADERS);
      bpSheet.getRange(1, 1, 1, BLOOD_PRESSURE_HEADERS.length).setFontWeight("bold");
      bpSheet.setFrozenRows(1);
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
function getDailySummary(lineUserId) {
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
  var bloodPressure = getBloodPressureOverview(lineUserId);
  var nutritionTargets = getNutritionTargets(user, bloodTest, target, bloodPressure);
  
  return {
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
    bloodPressure: bloodPressure
  };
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

function writeBloodTestRow_(lineUserId, data) {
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
