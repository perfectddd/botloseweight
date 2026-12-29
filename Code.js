/**
 * LINE Food Tracker (GAS + Google Sheets)
 * Main Controller (Code.js)
 * Implements doPost (LINE Webhook), doGet (Dashboard Renderer), and server-side RPC functions.
 */

/**
 * Renders the LIFF Dashboard Web App
 */
function doGet(e) {
  if (e && e.parameter && e.parameter.debug) {
    try {
      var expectedDebugToken = PropertiesService.getScriptProperties().getProperty("DEBUG_TOKEN");
      if (!expectedDebugToken || e.parameter.debug !== expectedDebugToken) {
        return ContentService.createTextOutput("Not found")
          .setMimeType(ContentService.MimeType.TEXT);
      }
      var ss = getSpreadsheet();
      var debugData = {
        spreadsheetId: ss.getId(),
        sheets: ss.getSheets().map(function(s) { return s.getName(); }),
        usersCount: getSheetDataAsJson("Users").length,
        foodLogsCount: getSheetDataAsJson("FoodLogs").length,
        exerciseLogsCount: getSheetDataAsJson("ExerciseLogs").length,
        weightLogsCount: getSheetDataAsJson("WeightLogs").length
      };
      return ContentService.createTextOutput(JSON.stringify(debugData, null, 2))
        .setMimeType(ContentService.MimeType.JSON);
    } catch(err) {
      return ContentService.createTextOutput("Debug Error: " + err.message)
        .setMimeType(ContentService.MimeType.TEXT);
    }
  }

  var template = HtmlService.createTemplateFromFile("Dashboard");
  
  var userId = "";
  var displayName = "";
  
  // Parse parameters from query string
  if (e && e.parameter) {
    if (e.parameter.userId) {
      userId = e.parameter.userId;
    }
    if (e.parameter.displayName) {
      displayName = e.parameter.displayName;
    }
    
    // LINE LIFF encodes query parameters inside the "liff.state" parameter during redirects.
    // e.g., ?liff.state=%3FuserId%3DU12345%26displayName%3DName
    var liffState = e.parameter["liff.state"];
    if (!userId && liffState) {
      try {
        if (liffState.indexOf("?") === 0) {
          liffState = liffState.substring(1);
        }
        var parts = liffState.split("&");
        for (var i = 0; i < parts.length; i++) {
          var pair = parts[i].split("=");
          if (pair.length === 2) {
            var key = decodeURIComponent(pair[0]);
            var val = decodeURIComponent(pair[1]);
            if (key === "userId") {
              userId = val;
            } else if (key === "displayName") {
              displayName = val;
            }
          }
        }
      } catch (parseErr) {
        Logger.log("Failed to parse liff.state parameter: " + parseErr.message);
      }
    }
  }
  
  if (userId) {
    userId = userId.replace(/^["']|["']$/g, "").trim();
  }
  if (displayName) {
    displayName = displayName.replace(/^["']|["']$/g, "").trim();
  }

  // Pass query parameters to the HTML template (avoids LIFF init hanging inside sandboxed iframe on mobile)
  template.urlUserId = userId;
  template.urlDisplayName = displayName;
  var gasUrl = "";
  try {
    gasUrl = ScriptApp.getService().getUrl() || "";
  } catch (urlErr) {}
  template.webAppUrl = gasUrl;
  
  return template.evaluate()
    .setTitle("LINE Food Tracker Dashboard")
    .addMetaTag("viewport", "width=device-width, initial-scale=1.0")
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

/**
 * Handles incoming LINE Messaging API webhook events
 */
function doPost(e) {
  var postDataString = "";
  var lineUserId = "unknown";
  try {
    postDataString = e.postData.contents;
    var postData = JSON.parse(postDataString);
    // Live AR Camera API routes (used by external HTTPS page ar-live.html)
    if (postData && (postData.client_action === "scan_ar" || postData.client_action === "log_food_batch")) {
      var arUserId = sanitizeUserId(postData.userId || postData.lineUserId || "");
      if (!arUserId) {
        return ContentService.createTextOutput(JSON.stringify({ ok: false, error: "missing_user_id" }))
          .setMimeType(ContentService.MimeType.JSON);
      }
      try {
        if (postData.client_action === "scan_ar") {
          var arResult = scanFoodAR(arUserId, postData.base64Image, postData.mimeType);
          return ContentService.createTextOutput(JSON.stringify(arResult))
            .setMimeType(ContentService.MimeType.JSON);
        }
        var batchSummary = logFoodBatchEntry(arUserId, postData.items || []);
        return ContentService.createTextOutput(JSON.stringify({ ok: true, summary: batchSummary }))
          .setMimeType(ContentService.MimeType.JSON);
      } catch (arErr) {
        return ContentService.createTextOutput(JSON.stringify({ ok: false, error: arErr.message || "ar_request_failed" }))
          .setMimeType(ContentService.MimeType.JSON);
      }
    }

    var events = postData.events;
    
    if (!events || events.length === 0) {
      return ContentService.createTextOutput("OK");
    }
    
    var latestReplyToken = "";
    for (var i = 0; i < events.length; i++) {
      var event = events[i];
      lineUserId = (event.source && event.source.userId) ? event.source.userId : "unknown";
      var replyToken = event.replyToken || "";
      latestReplyToken = replyToken;
      
      // Handle message and postback events
      if (event.type === "message") {
        // Ensure user exists/is registered
        ensureUserRegistered(lineUserId);
        
        var message = event.message;
        
        if (message.type === "text") {
          handleTextMessage(lineUserId, message.text, replyToken);
        } else if (message.type === "image") {
          handleImageMessage(lineUserId, message.id, replyToken);
        } else {
          // Unsupported message type reply
          sendLineMessage(lineUserId, replyToken, {
            type: "text",
            text: "สวัสดีครับ! บอทรองรับข้อความสำหรับบันทึกอาหาร/น้ำหนัก/ออกกำลังกาย และรูปอาหาร รูป workout หรือผลตรวจเลือดครับ 🍽️🏃"
          });
        }
      } else if (event.type === "postback") {
        ensureUserRegistered(lineUserId);
        handlePostbackEvent(lineUserId, event.postback ? event.postback.data : "", replyToken);
      }
    }
  } catch (err) {
    Logger.log("doPost Error: " + err.message);
    logErrorToSheet("webhook_doPost", lineUserId, err, postDataString);
    
    // Attempt to notify user via Reply API first to protect push quota
    if (lineUserId && lineUserId !== "unknown") {
      try {
        sendLineMessage(lineUserId, latestReplyToken, {
          type: "text",
          text: "❌ เกิดข้อผิดพลาดของระบบ: " + err.message + "\n\nระบบได้บันทึกปัญหานี้แล้ว ทีมผู้ดูแลจะรีบดำเนินการแก้ไขให้โดยเร็วที่สุดครับ"
        });
      } catch (notifyErr) {
        Logger.log("Failed to send error notification: " + notifyErr.message);
      }
    }
  }
  
  return ContentService.createTextOutput("OK");
}

/**
 * Ensures a user is registered in the database with their LINE details
 */
function ensureUserRegistered(lineUserId, defaultDisplayName) {
  var user = getUser(lineUserId);
  if (!user) {
    var displayName = defaultDisplayName || "ผู้ใช้ใหม่";
    if (!defaultDisplayName) {
      var profile = getLineUserProfile(lineUserId);
      if (profile && profile.displayName) {
        displayName = profile.displayName;
      }
    }
    saveUser({
      line_user_id: lineUserId,
      display_name: displayName,
      created_at: new Date()
    });
  } else if (defaultDisplayName && (user.display_name === "ผู้ใช้ใหม่" || user.display_name === "ผู้เล่นใหม่" || user.display_name === "User" || !user.display_name)) {
    user.display_name = defaultDisplayName;
    saveUser(user);
  }
}

/**
 * Fetches user profile from LINE API
 */
function getLineUserProfile(lineUserId) {
  var token = getLineAccessToken();
  if (!token) return null;
  
  var url = "https://api.line.me/v2/bot/profile/" + lineUserId;
  var options = {
    method: "get",
    headers: {
      Authorization: "Bearer " + token
    },
    muteHttpExceptions: true
  };
  
  try {
    var response = UrlFetchApp.fetch(url, options);
    if (response.getResponseCode() === 200) {
      return JSON.parse(response.getContentText());
    }
  } catch(e) {
    Logger.log("Error fetching LINE user profile: " + e.message);
  }
  return null;
}

/**
 * Route text inputs: Classifies user message and performs appropriate logging
 */
function safeGetActiveFasting(lineUserId) {
  try {
    return typeof getActiveFasting === "function" ? getActiveFasting(lineUserId) : null;
  } catch (e) {
    Logger.log("safeGetActiveFasting error: " + e.message);
    return null;
  }
}

/**
 * Resolves a "HH:mm" clock string or offset minutes (in GMT+7) to an ISO timestamp.
 */
function resolveFastingTimestampIso(timeStr, offsetMinutes) {
  var now = new Date();
  var off = parseInt(offsetMinutes || 0, 10);
  if (isFinite(off) && off > 0) {
    return new Date(now.getTime() - off * 60000).toISOString();
  }
  var clean = String(timeStr || "").trim();
  var match = clean.match(/^(\d{1,2}):(\d{2})$/);
  if (match) {
    var hh = parseInt(match[1], 10);
    var mm = parseInt(match[2], 10);
    if (hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59) {
      var bkkNow = new Date(now.getTime() + 7 * 3600000);
      var year = bkkNow.getUTCFullYear();
      var month = String(bkkNow.getUTCMonth() + 1).padStart(2, "0");
      var day = String(bkkNow.getUTCDate()).padStart(2, "0");
      var candidate = new Date(year + "-" + month + "-" + day + "T" + String(hh).padStart(2, "0") + ":" + String(mm).padStart(2, "0") + ":00+07:00");
      if (candidate.getTime() > now.getTime() + 5 * 60000) {
        candidate = new Date(candidate.getTime() - 24 * 3600000);
      }
      return candidate.toISOString();
    }
  }
  return null;
}

/**
 * Shared handler for IF actions from LINE text shortcuts or Gemini intent.
 */
function handleFastingIntent(lineUserId, intent, replyToken) {
  var action = String((intent && intent.action) || "status").toLowerCase();
  if (action === "start") {
    var user = getUser(lineUserId) || {};
    var protocol = (intent && intent.protocol) || user.if_protocol || "16:8";
    var targetHours = (intent && intent.target_hours > 0) ? intent.target_hours : (parseFloat(user.if_target_hours) || 0);
    var startIso = resolveFastingTimestampIso(intent && intent.time_str, intent && intent.offset_minutes);
    var res = startFasting(lineUserId, protocol, targetHours, startIso);
    if (res.alreadyActive) {
      sendFlexFastingStatus(lineUserId, "คุณกำลังฟาสต์อยู่แล้วครับ", res.active, replyToken, "active");
    } else {
      sendFlexFastingStatus(lineUserId, "เริ่มจับเวลา IF แล้ว!", res.active, replyToken, "active");
    }
    return;
  }
  if (action === "end" || action === "cancel") {
    var endIso = resolveFastingTimestampIso(intent && intent.time_str, intent && intent.offset_minutes);
    var cancelOnly = action === "cancel";
    var endRes = endFasting(lineUserId, endIso, cancelOnly ? "ยกเลิกจาก LINE" : "", cancelOnly);
    if (endRes.noActive) {
      sendFlexFastingStatus(lineUserId, "ยังไม่มีรอบฟาสต์ที่กำลังทำอยู่", null, replyToken, "idle");
    } else {
      sendFlexFastingStatus(lineUserId, cancelOnly ? "ยกเลิกรอบฟาสต์แล้ว" : "จบการฟาสต์สำเร็จ!", endRes.session, replyToken, "ended");
    }
    return;
  }
  var active = getActiveFasting(lineUserId);
  sendFlexFastingStatus(lineUserId, active ? "สถานะ IF ปัจจุบัน" : "สถานะ IF", active, replyToken, active ? "active" : "idle");
}

function handleTextMessage(lineUserId, text, replyToken) {
  var trimmed = text.trim().toLowerCase();
  
  // Custom dashboard trigger command
  if (trimmed === "dashboard" || trimmed === "แดชบอร์ด" || trimmed === "สรุป" || trimmed === "รายงาน") {
    var liffUrl = getLiffUrl(lineUserId);
    sendLineMessage(lineUserId, replyToken, {
      type: "text",
      text: "📊 รายงานสุขภาพของคุณ\n\nท่านสามารถเปิดดูประวัติแคลอรี สารอาหารหลัก และความคืบหน้าการลดน้ำหนักได้ที่ลิงก์ด้านล่างนี้เลยครับ:\n" + liffUrl
    });
    return;
  }
  
  // Fast deterministic IF & Water shortcuts (zero Gemini latency)
  if (trimmed === "if" || trimmed === "เช็ก if" || trimmed === "เช็ค if" || trimmed === "สถานะ if" || trimmed === "ดู if") {
    handleFastingIntent(lineUserId, { action: "status" }, replyToken);
    return;
  }
  var startIfMatch = trimmed.match(/^(?:เริ่ม\s*if|เริ่มฟาสต์|start\s*if)(?:\s+(\d{1,2}[:\/\-]\d{1,2}|\d{1,2}))?$/i);
  if (startIfMatch) {
    var argProto = startIfMatch[1] || "";
    var argHours = 0;
    if (/^\d{1,2}$/.test(argProto)) {
      var hNum = Math.max(1, Math.min(72, parseInt(argProto, 10)));
      argHours = hNum;
      argProto = hNum < 24 ? (hNum + ":" + (24 - hNum)) : ("Custom (" + hNum + "h)");
    }
    handleFastingIntent(lineUserId, { action: "start", protocol: argProto, target_hours: argHours }, replyToken);
    return;
  }
  if (trimmed === "จบ if" || trimmed === "จบฟาสต์" || trimmed === "ออกฟาสต์" || trimmed === "หยุดฟาสต์" || trimmed === "end if") {
    handleFastingIntent(lineUserId, { action: "end" }, replyToken);
    return;
  }
  var waterMatch = trimmed.match(/^(?:ดื่มน้ำ|กินน้ำ|น้ำเปล่า|water)\s+(\d{1,5})\s*(?:ml|มล\.?)?$/i);
  if (waterMatch) {
    var quickMl = parseInt(waterMatch[1], 10);
    if (quickMl > 0 && quickMl <= 5000) {
      logWater(lineUserId, quickMl, "line_text");
      var quickWaterSummary = getTodayWaterSummary(lineUserId);
      sendFlexWaterLog(lineUserId, quickMl, quickWaterSummary, replyToken);
      return;
    }
    sendLineMessage(lineUserId, replyToken, {
      type: "text",
      text: "💧 กรุณาระบุปริมาณน้ำดื่มระหว่าง 1 ถึง 5,000 ml ครับ"
    });
    return;
  }

  if (trimmed === "เช็กยา" || trimmed === "เช็คยา" || trimmed === "ยาวันนี้" || trimmed === "รายการยา" || trimmed === "วิตามินวันนี้") {
    var medChecklist = getTodayMedicationChecklist(lineUserId);
    sendFlexMedicationChecklist(lineUserId, medChecklist, replyToken);
    return;
  }

  if (trimmed === "สรุปรายสัปดาห์" || trimmed === "รายสัปดาห์" || trimmed === "weekly" || trimmed === "streak" || trimmed === "สตรีค") {
    var weeklyReport = getWeeklyReport(lineUserId);
    sendFlexWeeklyReport(lineUserId, weeklyReport, replyToken);
    return;
  }

  // Call Gemini once to classify and parse everything (prevents timeouts)
  var result = analyzeUserInput(text);
  
  if (result.type === "water") {
    var waterMl = Math.max(50, Math.min(5000, Math.round(parseFloat(result.amount_ml) || 250)));
    logWater(lineUserId, waterMl, "line_text");
    var waterSummary = getTodayWaterSummary(lineUserId);
    sendFlexWaterLog(lineUserId, waterMl, waterSummary, replyToken);
  } else if (result.type === "fasting") {
    handleFastingIntent(lineUserId, result, replyToken);
  } else if (result.type === "sleep") {
    var hasSleepHours = parseFloat(result.duration_hours || 0) >= 0.5;
    var hasBedWake = Boolean(result.bed_time && result.wake_time);
    if (!hasSleepHours && !hasBedWake) {
      sendLineMessage(lineUserId, replyToken, {
        type: "text",
        text: "😴 บอทยังไม่ทราบเวลาหรือจำนวนชั่วโมงที่นอนครับ\nลองพิมพ์เช่น \"นอน 7.5 ชม.\" หรือ \"นอน 23:30 ตื่น 06:30\" ได้เลยครับ"
      });
      return;
    }
    var sleepRecord = logSleep(lineUserId, {
      bedTime: result.bed_time || "",
      wakeTime: result.wake_time || "",
      durationHours: result.duration_hours || 0,
      quality: result.quality || 3,
      note: result.note || ""
    });
    var sleepUser = getUser(lineUserId) || {};
    var sleepSummary = getSleepSummary(lineUserId, sleepUser);
    sendFlexSleepLog(lineUserId, sleepRecord, sleepSummary, replyToken);
  } else if (result.type === "medication") {
    var medAction = String(result.action || "list").toLowerCase();
    if (medAction === "take" && (result.med_name || result.period)) {
      var medRes = markMedicationTakenByName(lineUserId, result.med_name || "", result.period || "");
      if (medRes.ok) {
        sendFlexMedicationChecklist(lineUserId, medRes.checklist, replyToken, medRes.result.medName);
      } else {
        var fallbackChecklist = medRes.checklist || getTodayMedicationChecklist(lineUserId);
        sendFlexMedicationChecklist(lineUserId, fallbackChecklist, replyToken);
      }
    } else {
      sendFlexMedicationChecklist(lineUserId, getTodayMedicationChecklist(lineUserId), replyToken);
    }
  } else if (result.type === "weight") {
    // Log weight
    var weight = result.weight;
    logWeight(lineUserId, weight);
    var summary = null;
    try {
      summary = getDailySummary(lineUserId);
    } catch (e) {
      Logger.log("getDailySummary error after logWeight: " + e.message);
    }
    sendFlexWeightLog(lineUserId, weight, summary, replyToken);
    
  } else if (result.type === "exercise") {
    // Log exercise
    var exData = {
      name: result.name || "ออกกำลังกาย",
      calories: result.calories || 200,
      duration: result.duration || 0,
      reps: result.reps || 0,
      matched_english_name: result.matched_english_name || ""
    };
    logExercise(lineUserId, exData.name, exData.calories, exData.duration, exData.reps, "manual");
    var summary = null;
    try {
      summary = getDailySummary(lineUserId);
    } catch (e) {
      Logger.log("getDailySummary error after logExercise: " + e.message);
    }
    sendFlexExerciseLog(lineUserId, exData, summary, replyToken);
    
  } else {
    // Log food
    var foodData = {
      meal_type: result.meal_type || "snack",
      food_name: result.food_name || text,
      calories: result.calories || 350,
      protein: result.protein || 0,
      carbs: result.carbs || 0,
      fat: result.fat || 0,
      sugar: result.sugar || 0,
      sodium: result.sodium || 0,
      cholesterol: result.cholesterol || 0,
      ingredients: result.ingredients || "ไม่ระบุ",
      phosphorus: result.phosphorus || 0,
      potassium: result.potassium || 0
    };
    logFood(
      lineUserId,
      foodData.meal_type,
      foodData.food_name,
      foodData.calories,
      foodData.protein,
      foodData.carbs,
      foodData.fat,
      "", // No photo URL for text logs
      foodData.sugar,
      foodData.sodium,
      foodData.cholesterol,
      foodData.ingredients,
      foodData.phosphorus,
      foodData.potassium
    );
    var summary = null;
    try {
      summary = getDailySummary(lineUserId);
    } catch (e) {
      Logger.log("getDailySummary error after logFood: " + e.message);
    }
    sendFlexFoodLog(lineUserId, foodData, summary, replyToken, safeGetActiveFasting(lineUserId));
  }
}

/**
 * Downloads image from LINE, parses with Gemini AI, and routes appropriately
 */
function handleImageMessage(lineUserId, messageId, replyToken) {
  try {
    // 1. Download image content in Base64 from LINE API
    var imageData = getLineContentBase64(messageId);
    
    // 2. Call Gemini Vision API to analyze image details
    var analysisResult = parseFoodImage(imageData.base64, imageData.mimeType);
    
    if (analysisResult.image_type === "medical_appointment") {
      // Generate temporary token and store in cache for 6 hours
      var token = Utilities.getUuid().substring(0, 8);
      CacheService.getScriptCache().put("pending_apt_" + token, JSON.stringify(analysisResult), 21600);
      
      // Send interactive Flex Message with Approve / Cancel buttons
      sendFlexAppointmentLog(lineUserId, analysisResult, token, replyToken);
      
    } else if (analysisResult.image_type === "blood_test") {
      // Generate temporary token and store in cache for 6 hours
      var token = Utilities.getUuid().substring(0, 8);
      CacheService.getScriptCache().put("pending_bt_" + token, JSON.stringify(analysisResult), 21600);
      
      // Send interactive Flex Message with Approve / Cancel buttons
      sendFlexBloodTestLog(lineUserId, analysisResult, token, replyToken);
      
    } else if (analysisResult.image_type === "exercise") {
      var exerciseData = {
        name: analysisResult.name || "ออกกำลังกายจากรูปภาพ",
        calories: Math.max(0, Number(analysisResult.calories_burned || analysisResult.calories) || 0),
        duration: Math.max(0, Number(analysisResult.duration) || 0),
        reps: Math.max(0, Number(analysisResult.reps) || 0),
        matched_english_name: analysisResult.matched_english_name || ""
      };
      logExercise(
        lineUserId,
        exerciseData.name,
        exerciseData.calories,
        exerciseData.duration,
        exerciseData.reps,
        "image",
        "line_message_image_" + messageId
      );
      var exerciseSummary = null;
      try {
        exerciseSummary = getDailySummary(lineUserId);
      } catch (e) {
        Logger.log("getDailySummary error in image exercise: " + e.message);
      }
      sendFlexExerciseLog(lineUserId, exerciseData, exerciseSummary, replyToken);
      
    } else if (analysisResult.image_type === "food") {
      // Log food item to Sheet
      var foodData = {
        meal_type: analysisResult.meal_type || "snack",
        food_name: analysisResult.food_name || "อาหารจากรูปภาพ",
        calories: analysisResult.calories || 350,
        protein: analysisResult.protein || 0,
        carbs: analysisResult.carbs || 0,
        fat: analysisResult.fat || 0,
        sugar: analysisResult.sugar || 0,
        sodium: analysisResult.sodium || 0,
        cholesterol: analysisResult.cholesterol || 0,
        ingredients: analysisResult.ingredients || "ไม่ระบุ",
        phosphorus: analysisResult.phosphorus || 0,
        potassium: analysisResult.potassium || 0
      };
      logFood(
        lineUserId,
        foodData.meal_type,
        foodData.food_name,
        foodData.calories,
        foodData.protein,
        foodData.carbs,
        foodData.fat,
        "line_message_image_" + messageId,
        foodData.sugar,
        foodData.sodium,
        foodData.cholesterol,
        foodData.ingredients,
        foodData.phosphorus,
        foodData.potassium
      );
      
      // Send rich summary Flex Message
      var summary = null;
      try {
        summary = getDailySummary(lineUserId);
      } catch (e) {
        Logger.log("getDailySummary error in image food: " + e.message);
      }
      sendFlexFoodLog(lineUserId, foodData, summary, replyToken, safeGetActiveFasting(lineUserId));
      
    } else if (analysisResult.image_type === "unsupported") {
      // Gemini completed successfully and determined that the image is not a
      // supported health image.
      sendLineMessage(lineUserId, replyToken, {
        type: "text",
        text: "📷 บอทยังไม่พบข้อมูลอาหาร การออกกำลังกาย ผลตรวจเลือด หรือใบนัดแพทย์ในภาพนี้ครับ\n\n" +
              "💡 คำแนะนำ:\n" +
              "• ใบนัดหมายแพทย์/หมอพร้อม: ถ่ายหรือสกรีนช็อตให้เห็นวัน เวลา หรือชื่อสถานพยาบาล\n" +
              "• ผลตรวจเลือด: ถ่ายให้เห็นตัวเลขและค่าทางเคมีในใบรายงาน\n" +
              "• เมนูอาหาร: ถ่ายจานอาหารให้ชัดเจน\n" +
              "• หรือสามารถพิมพ์บอกบอทได้เลยครับ 🍽️\n\n" +
              "🔎 รหัสตรวจสอบ: IMG73-P" + (analysisResult._analysis_pass || "?") +
              "-" + String(analysisResult._analysis_model || "unknown").replace("gemini-", "G") +
              "-" + String(imageData.mimeType || "unknown").split(";")[0].replace("image/", "") +
              "-" + Math.round(String(imageData.base64 || "").length / 1024) + "KB" +
              (analysisResult.reason ? "\nผลจำแนก: " + String(analysisResult.reason).replace(/\s+/g, " ").substring(0, 160) : "")
      });
    } else {
      // Do not describe API, quota, model, or invalid-response failures as a
      // problem with the user's photo.
      Logger.log("Image analysis unavailable: " + JSON.stringify({
        imageType: analysisResult && analysisResult.image_type,
        error: analysisResult && analysisResult.error
      }));
      sendLineMessage(lineUserId, replyToken, {
        type: "text",
        text: "⚠️ ระบบวิเคราะห์ภาพขัดข้องชั่วคราวครับ กรุณาลองส่งภาพอีกครั้งในภายหลัง หรือพิมพ์รายละเอียดให้บอทแทนได้ครับ"
      });
    }
    
  } catch (e) {
    Logger.log("handleImageMessage Error: " + e.message);
    logErrorToSheet("handleImageMessage", lineUserId, e, "messageId: " + messageId);
    sendLineMessage(lineUserId, replyToken, {
      type: "text",
      text: "❌ ขออภัยครับ ระบบไม่สามารถวิเคราะห์รูปภาพนี้ได้ในขณะนี้ กรุณาลองใหม่ หรือพิมพ์รายละเอียดอาหาร/การออกกำลังกายแทนครับ"
    });
  }
}

/**
 * Handles LINE postback events (Approve / Cancel directly from LINE chat)
 */
function handlePostbackEvent(lineUserId, postbackData, replyToken) {
  try {
    if (!postbackData) return;
    
    // Parse query string parameters
    var params = {};
    var pairs = postbackData.split("&");
    for (var i = 0; i < pairs.length; i++) {
      var parts = pairs[i].split("=");
      if (parts.length === 2) {
        params[decodeURIComponent(parts[0])] = decodeURIComponent(parts[1]);
      }
    }
    
    var action = params.action;
    var token = params.token;
    
    if (action === "approve_appointment") {
      var cached = token ? CacheService.getScriptCache().get("pending_apt_" + token) : null;
      if (!cached) {
        sendLineMessage(lineUserId, replyToken, {
          type: "text",
          text: "⚠️ ใบนัดหมายนี้ได้รับการบันทึกไปแล้ว หรือหมดอายุแล้วครับ (หากต้องการบันทึกใหม่โปรดส่งภาพอีกครั้งครับ)"
        });
        return;
      }
      
      var aptData = JSON.parse(cached);
      logAppointment(lineUserId, aptData);
      CacheService.getScriptCache().remove("pending_apt_" + token);
      
      sendLineMessage(lineUserId, replyToken, {
        type: "text",
        text: "✅ บันทึกข้อมูลใบนัดหมายแพทย์สำเร็จแล้วครับ!\n\n" +
              "🏥 สถานพยาบาล: " + (aptData.hospital_name || "-") + "\n" +
              "📅 วันที่นัด: " + (aptData.appointment_date || "-") + "\n" +
              "⏰ เวลา: " + (aptData.appointment_time || "-") + "\n" +
              "📍 แผนก/จุดตรวจ: " + (aptData.department || "-") + "\n" +
              "📝 หมายเหตุ: " + (aptData.note || "ไม่มี") + "\n\n" +
              "คุณสามารถตรวจสอบใบนัดหมายทั้งหมดได้ในหน้า Dashboard ครับ"
      });
      
    } else if (action === "cancel_appointment") {
      if (token) CacheService.getScriptCache().remove("pending_apt_" + token);
      sendLineMessage(lineUserId, replyToken, {
        type: "text",
        text: "❌ ยกเลิกการบันทึกใบนัดหมายแพทย์เรียบร้อยแล้วครับ"
      });
      
    } else if (action === "approve_blood_test") {
      var cachedBt = token ? CacheService.getScriptCache().get("pending_bt_" + token) : null;
      if (!cachedBt) {
        sendLineMessage(lineUserId, replyToken, {
          type: "text",
          text: "⚠️ ข้อมูลผลตรวจเลือดนี้ได้รับการบันทึกไปแล้ว หรือหมดอายุแล้วครับ"
        });
        return;
      }
      
      var btData = JSON.parse(cachedBt);
      logBloodTest(
        lineUserId,
        btData.sugar || 0,
        btData.cholesterol || 0,
        btData.triglycerides || 0,
        btData.hdl || 0,
        btData.ldl || 0,
        btData.uric_acid || 0,
        btData.bun || 0,
        btData.creatinine || 0,
        btData.test_date || "",
        "image_scan",
        0,
        btData.hba1c || 0,
        btData.egfr || 0,
        btData.potassium || 0,
        btData.phosphorus || 0,
        btData.ast || 0,
        btData.alt || 0,
        btData.hemoglobin || 0,
        btData.wbc || 0,
        btData.platelets || 0,
        "บันทึกผ่านการสแกนภาพใบผลตรวจ"
      );
      CacheService.getScriptCache().remove("pending_bt_" + token);
      
      sendLineMessage(lineUserId, replyToken, {
        type: "text",
        text: "✅ บันทึกข้อมูลผลการตรวจเลือดเข้าสู่ระบบเรียบร้อยแล้วครับ!\n\nระบบจะนำค่าเคมีเหล่านี้ไปประมวลผลคำแนะนำทางโภชนาการสำหรับคุณโดยอัตโนมัติครับ"
      });
      
    } else if (action === "end_fasting") {
      handleFastingIntent(lineUserId, { action: "end" }, replyToken);
    } else if (action === "cancel_fasting") {
      handleFastingIntent(lineUserId, { action: "cancel" }, replyToken);
    } else if (action === "start_fasting") {
      handleFastingIntent(lineUserId, { action: "start", protocol: params.protocol || "" }, replyToken);
    } else if (action === "take_med" && params.medId) {
      try {
        var takeRes = toggleMedicationTaken(lineUserId, params.medId, null, true);
        var updatedChecklist = getTodayMedicationChecklist(lineUserId);
        sendFlexMedicationChecklist(lineUserId, updatedChecklist, replyToken, takeRes.medName);
      } catch (medErr) {
        sendLineMessage(lineUserId, replyToken, {
          type: "text",
          text: "⚠️ " + (medErr.message || "รายการยานี้ถูกลบหรือปิดใช้งานแล้วครับ")
        });
      }
    } else if (action === "cancel_blood_test") {
      if (token) CacheService.getScriptCache().remove("pending_bt_" + token);
      sendLineMessage(lineUserId, replyToken, {
        type: "text",
        text: "❌ ยกเลิกการบันทึกผลตรวจเลือดเรียบร้อยแล้วครับ"
      });
    }
  } catch (err) {
    Logger.log("handlePostbackEvent Error: " + err.message);
    logErrorToSheet("handlePostbackEvent", lineUserId, err, postbackData);
    sendLineMessage(lineUserId, replyToken, {
      type: "text",
      text: "❌ เกิดข้อผิดพลาดในการประมวลผลคำสั่ง: " + err.message
    });
  }
}

// =========================================================================
// Server RPC Functions (Exposed to the HTML Dashboard via google.script.run)
// =========================================================================

/**
 * Client API: Fetches full daily data summary for the dashboard
 */
function getDashboardData(lineUserId, displayName) {
  ensureUserRegistered(lineUserId, displayName);
  return getDailySummary(lineUserId, { includeHealthExtras: true });
}

/**
 * Client API: Deletes a specific food log row
 */
function deleteFoodLogEntry(lineUserId, rowIndex) {
  var success = deleteLogEntry("FoodLogs", rowIndex, lineUserId);
  if (success) {
    return getDailySummary(lineUserId, { includeHealthExtras: true });
  }
  throw new Error("Failed to delete log entry.");
}

/**
 * Client API: Deletes a specific exercise log row
 */
function deleteExerciseLogEntry(lineUserId, rowIndex) {
  var success = deleteLogEntry("ExerciseLogs", rowIndex, lineUserId);
  if (success) {
    return getDailySummary(lineUserId, { includeHealthExtras: true });
  }
  throw new Error("Failed to delete exercise entry.");
}

/**
 * Client API: Updates user settings (BMR inputs)
 */
function updateUserSettings(lineUserId, data) {
  var user = getUser(lineUserId) || { line_user_id: lineUserId };
  
  user.height = parseInt(data.height || user.height || 0);
  user.target_weight = parseFloat(data.targetWeight || user.target_weight || 0);
  user.gender = data.gender || user.gender || "male";
  user.age = parseInt(data.age || user.age || 0);
  user.activity_level = data.activityLevel || user.activity_level || "sedentary";
  user.health_conditions = String(Object.prototype.hasOwnProperty.call(data, "healthConditions") ? data.healthConditions : (user.health_conditions || "")).trim().substring(0, 500);
  if (Object.prototype.hasOwnProperty.call(data, "ifProtocol")) {
    user.if_protocol = String(data.ifProtocol || "16:8").trim();
    if (!Object.prototype.hasOwnProperty.call(data, "ifTargetHours") || !(parseFloat(data.ifTargetHours) > 0)) {
      user.if_target_hours = parseProtocolHours(user.if_protocol);
    }
  }
  if (Object.prototype.hasOwnProperty.call(data, "ifTargetHours") && parseFloat(data.ifTargetHours) > 0) {
    user.if_target_hours = Math.max(1, Math.min(72, parseFloat(data.ifTargetHours)));
  }
  if (Object.prototype.hasOwnProperty.call(data, "waterTargetMl")) {
    user.water_target_ml = Math.max(0, parseInt(data.waterTargetMl || 0, 10) || 0);
  }
  if (Object.prototype.hasOwnProperty.call(data, "sleepTargetHours")) {
    user.sleep_target_hours = Math.max(4, Math.min(14, parseFloat(data.sleepTargetHours) || 7.5));
  }
  
  if (data.dailyCalorieTarget) {
    user.daily_calorie_target = parseInt(data.dailyCalorieTarget);
    user.calorie_target_mode = "manual";
  } else {
    user.daily_calorie_target = 0;
    user.calorie_target_mode = "auto";
  }
  
  saveUser(user);
  return getDailySummary(lineUserId, { includeHealthExtras: true });
}

/**
 * Diagnostic Function: Tests sending a direct LINE message using the configured token.
 * Run this function directly from the Apps Script editor console!
 */
function testSendPushMessage() {
  var token = getLineAccessToken();
  if (!token) {
    Logger.log("❌ Error: LINE_CHANNEL_ACCESS_TOKEN is not configured in Script Properties.");
    return "Error: LINE_CHANNEL_ACCESS_TOKEN is missing.";
  }
  
  // Retrieve the first registered user from the sheet
  var ss = getSpreadsheet();
  var sheet = ss.getSheetByName("Users");
  if (!sheet) {
    Logger.log("❌ Error: Users sheet does not exist.");
    return "Error: Users sheet missing.";
  }
  
  var data = sheet.getDataRange().getValues();
  if (data.length <= 1) {
    Logger.log("❌ Error: No users registered in the Users sheet yet. Please chat with the bot first.");
    return "Error: No users in sheet.";
  }
  
  // Find the first user that is not a mock user
  var lineUserId = ""; 
  var displayName = "";
  for (var i = 1; i < data.length; i++) {
    var id = data[i][0];
    if (id && id.toString().indexOf("Umocked") !== 0) {
      lineUserId = id;
      displayName = data[i][1];
      break;
    }
  }
  
  if (!lineUserId) {
    Logger.log("❌ Error: No real LINE User IDs found in the sheet. Please make sure you have sent a chat message to your bot in LINE first!");
    return "Error: No real user ID found in sheet.";
  }
  
  Logger.log("Attempting to send test push message to: " + displayName + " (" + lineUserId + ")");
  
  var url = "https://api.line.me/v2/bot/message/push";
  var payload = {
    to: lineUserId,
    messages: [
      {
        type: "text",
        text: "🔔 ทดสอบระบบ: การเชื่อมต่อระหว่าง Google Sheets และ LINE Bot สำเร็จแล้วครับ! แสดงว่า Token ของคุณถูกต้อง 🎉"
      }
    ]
  };
  
  var options = {
    method: "post",
    contentType: "application/json",
    headers: {
      Authorization: "Bearer " + token
    },
    payload: JSON.stringify(payload),
    muteHttpExceptions: true
  };
  
  try {
    var response = UrlFetchApp.fetch(url, options);
    var responseText = response.getContentText();
    Logger.log("Push Message Response: " + responseText);
    return "Response: " + responseText;
  } catch (e) {
    Logger.log("❌ Request Failed: " + e.message);
    return "Request Failed: " + e.message;
  }
}

/**
 * Diagnostic Function: Tests all system integrations and reports their health.
 * Run this function directly from the Apps Script editor console!
 */
function runDiagnostics() {
  var report = [];
  report.push("=== LINE Food Tracker System Diagnostics ===");
  report.push("Timestamp: " + new Date().toString());
  report.push("Script Timezone: " + Session.getScriptTimeZone());
  
  // 1. Check Spreadsheet Access
  report.push("\n1. [Database] Checking Spreadsheet Connection...");
  try {
    var ss = getSpreadsheet();
    report.push("  ✅ Connected to Spreadsheet ID: " + ss.getId());
    report.push("  Sheet Name: " + ss.getName());
    
    // Check required sheets
    var sheets = ["Users", "FoodLogs", "WeightLogs", "ExerciseLogs", "DebugLogs"];
    for (var i = 0; i < sheets.length; i++) {
      var s = ss.getSheetByName(sheets[i]);
      if (s) {
        report.push("  ✅ Sheet '" + sheets[i] + "' exists (" + s.getLastRow() + " rows)");
      } else {
        report.push("  ❌ Sheet '" + sheets[i] + "' IS MISSING!");
      }
    }
  } catch (e) {
    report.push("  ❌ Spreadsheet connection FAILED: " + e.message);
  }
  
  // 2. Check LINE Channel Access Token
  report.push("\n2. [LINE API] Checking Channel Access Token...");
  var lineToken = getLineAccessToken();
  if (!lineToken) {
    report.push("  ❌ LINE_CHANNEL_ACCESS_TOKEN is missing from Script Properties.");
  } else {
    report.push("  ✅ LINE_CHANNEL_ACCESS_TOKEN exists (Length: " + lineToken.length + ")");
    // Test fetch LINE profile for a mock ID or get bot info
    var url = "https://api.line.me/v2/bot/info"; // Line bot info endpoint is lightweight and doesn't need userId
    var options = {
      method: "get",
      headers: { Authorization: "Bearer " + lineToken },
      muteHttpExceptions: true
    };
    try {
      var response = UrlFetchApp.fetch(url, options);
      var code = response.getResponseCode();
      if (code === 200) {
        var botInfo = JSON.parse(response.getContentText());
        report.push("  ✅ LINE Bot Info API Connection Successful!");
        report.push("     Bot Name: " + botInfo.displayName);
        report.push("     Bot ID: " + botInfo.basicId);
      } else {
        report.push("  ❌ LINE Bot Info API Connection Failed with HTTP Status " + code);
        report.push("     Response: " + response.getContentText());
      }
    } catch (e) {
      report.push("  ❌ LINE API request failed: " + e.message);
    }
  }
  
  // 3. Check Gemini API Connection
  report.push("\n3. [Gemini AI API] Checking Gemini API Key...");
  var geminiKey = PropertiesService.getScriptProperties().getProperty("GEMINI_API_KEY");
  if (!geminiKey) {
    report.push("  ❌ GEMINI_API_KEY is missing from Script Properties.");
  } else {
    report.push("  ✅ GEMINI_API_KEY exists (Length: " + geminiKey.length + ")");
    // Test Gemini connection with a tiny prompt
    try {
      var result = analyzeUserInput("Hello, test Gemini response");
      if (result) {
        report.push("  ✅ Gemini API Connection Successful!");
        report.push("     Response Type: " + result.type);
      } else {
        report.push("  ❌ Gemini API returned null or invalid result.");
      }
    } catch (e) {
      report.push("  ❌ Gemini API call failed: " + e.message);
    }
  }
  
  // 4. Check LIFF ID
  report.push("\n4. [LIFF] Checking LIFF Configuration...");
  var liffId = PropertiesService.getScriptProperties().getProperty("LIFF_ID");
  if (!liffId) {
    report.push("  ⚠️ LIFF_ID is missing from Script Properties. Falling back to GAS Web App URL.");
  } else {
    report.push("  ✅ LIFF_ID exists: " + liffId);
    report.push("  Dashboard URL: " + getLiffUrl());
  }
  
  // 5. Check Web App URL / Deployment
  report.push("\n5. [Deployment] Checking Web App Webhook URL...");
  try {
    var webAppUrl = ScriptApp.getService().getUrl();
    if (webAppUrl) {
      report.push("  ✅ Current Script URL: " + webAppUrl);
      report.push("  👉 Make sure this URL is registered as Webhook in LINE Developers console.");
      report.push("  👉 Make sure your deployment has Access set to 'Anyone' (not 'Anyone with Google account' or 'Only myself').");
    } else {
      report.push("  ⚠️ Web App is not deployed yet or not published.");
    }
  } catch (e) {
    report.push("  ⚠️ Could not retrieve Script URL (normal if not deployed as Web App yet): " + e.message);
  }
  
  var finalReport = report.join("\n");
  Logger.log("\n" + finalReport);
  return finalReport;
}

/**
 * Client API: Fetches user's saved workout routines
 */
function getWorkoutRoutines(lineUserId) {
  ensureUserRegistered(lineUserId);
  return getRoutines(lineUserId);
}

/**
 * Client API: Saves a new custom workout routine
 */
function saveWorkoutRoutine(lineUserId, name, exercises) {
  ensureUserRegistered(lineUserId);
  saveRoutine(lineUserId, name, exercises);
  return getRoutines(lineUserId);
}

/**
 * Client API: Deletes a saved workout routine
 */
function deleteWorkoutRoutine(lineUserId, rowIndex) {
  ensureUserRegistered(lineUserId);
  deleteRoutine(lineUserId, rowIndex);
  return getRoutines(lineUserId);
}

/**
 * Client API: Generates a custom AI workout routine based on user profile
 */
function generateAIWorkout(lineUserId) {
  ensureUserRegistered(lineUserId);
  var summary = getDailySummary(lineUserId, { includeHealthExtras: true });
  return generateAIWorkoutRoutine(summary.user);
}

/**
 * Client API: Logs all exercises from a workout routine to today's log
 */
function logWorkoutRoutineExercises(lineUserId, exercises) {
  ensureUserRegistered(lineUserId);
  for (var i = 0; i < exercises.length; i++) {
    var ex = exercises[i];
    logExercise(lineUserId, ex.name, ex.calories, ex.duration || 0, ex.reps || 0, "routine");
  }
  return getDailySummary(lineUserId, { includeHealthExtras: true });
}

/**
 * Client API: Fetches both daily log summary and custom routines in a single call.
 * This optimizes speed by reusing connection cache and reducing HTTP roundtrips.
 */
function getCombinedDashboardData(lineUserId, displayName) {
  ensureUserRegistered(lineUserId, displayName);
  var summary = getDailySummary(lineUserId, { includeHealthExtras: true });
  var routines = getRoutines(lineUserId);
  return {
    summary: summary,
    routines: routines
  };
}

/**
 * Client API: Logs user weight and returns updated daily summary
 */
function logUserWeight(lineUserId, weight) {
  ensureUserRegistered(lineUserId);
  logWeight(lineUserId, weight);
  return getDailySummary(lineUserId, { includeHealthExtras: true });
}

/**
 * Client API: Logs manual exercise and returns updated daily summary
 */
function logUserExercise(lineUserId, exerciseName, caloriesBurned, durationMinutes, reps, source) {
  ensureUserRegistered(lineUserId);
  logExercise(lineUserId, exerciseName, caloriesBurned, durationMinutes, reps, source);
  return getDailySummary(lineUserId, { includeHealthExtras: true });
}

/**
 * Client API: Estimates and logs a home-made meal from user-supplied ingredients.
 */
function logCustomMeal(lineUserId, data) {
  ensureUserRegistered(lineUserId);
  data = data || {};

  var menuName = String(data.menuName || "").trim();
  var ingredients = String(data.ingredients || "").trim();
  var seasonings = String(data.seasonings || "").trim();
  var servings = Math.max(1, Math.min(20, parseInt(data.servings, 10) || 1));
  var allowedMeals = { breakfast: true, lunch: true, dinner: true, snack: true };
  var mealType = allowedMeals[data.mealType] ? data.mealType : "snack";

  if (!menuName || menuName.length > 120) {
    throw new Error("กรุณาระบุชื่อเมนูไม่เกิน 120 ตัวอักษร");
  }
  if (!ingredients || ingredients.length > 2000 || seasonings.length > 1000) {
    throw new Error("กรุณาระบุวัตถุดิบ และจำกัดรายละเอียดไม่เกินที่ระบบรองรับ");
  }

  var estimate = analyzeCustomMeal(menuName, ingredients, seasonings, servings) || {};
  var combinedIngredients = ingredients + (seasonings ? " | เครื่องปรุง: " + seasonings : "");
  var numberOrZero = function(value) {
    var parsed = Number(value);
    return isFinite(parsed) && parsed > 0 ? parsed : 0;
  };

  logFood(
    lineUserId,
    mealType,
    menuName,
    numberOrZero(estimate.calories),
    numberOrZero(estimate.protein),
    numberOrZero(estimate.carbs),
    numberOrZero(estimate.fat),
    "",
    numberOrZero(estimate.sugar),
    numberOrZero(estimate.sodium),
    numberOrZero(estimate.cholesterol),
    combinedIngredients,
    numberOrZero(estimate.phosphorus),
    numberOrZero(estimate.potassium)
  );
  return getDailySummary(lineUserId, { includeHealthExtras: true });
}

/**
 * Client API: Chat with Gemini using daily summary and chat history context
 */
function chatWithGemini(userMessage, chatHistory, summaryContext) {
  return callGeminiChat(userMessage, chatHistory, summaryContext);
}

/**
 * Client API: Logs blood test data and returns updated daily summary
 */
function saveUserBloodTest(lineUserId, data) {
  ensureUserRegistered(lineUserId);
  logBloodTest(lineUserId, data);
  return getDailySummary(lineUserId, { includeHealthExtras: true });
}

/**
 * Client API: Saves a batch of workout routines (e.g. AI 5-day workout program)
 */
function saveWorkoutRoutinesBatch(lineUserId, routinesList) {
  ensureUserRegistered(lineUserId);
  saveRoutinesBatch(lineUserId, routinesList);
  return getRoutines(lineUserId);
}

/**
 * Client API: Fetches user's medical appointments
 */
function getUserAppointments(lineUserId) {
  ensureUserRegistered(lineUserId);
  return getAppointments(lineUserId);
}

/**
 * Client API: Deletes an appointment by row index
 */
// =========================================================================
// Phase 1 RPCs: Intermittent Fasting (IF) & Water Tracker
// =========================================================================

function startUserFasting(lineUserId, protocol, targetHours, startTimeIso) {
  ensureUserRegistered(lineUserId);
  var res = startFasting(lineUserId, protocol, targetHours, startTimeIso);
  if (!res.ok && res.alreadyActive) {
    throw new Error("คุณมีรอบฟาสต์ที่กำลังทำอยู่แล้ว");
  }
  return getDailySummary(lineUserId, { includeHealthExtras: true });
}

function updateUserFastingStart(lineUserId, startTimeIso, protocol, targetHours) {
  ensureUserRegistered(lineUserId);
  var res = updateActiveFastingStart(lineUserId, startTimeIso, protocol, targetHours);
  if (!res.ok) {
    throw new Error("ไม่พบรอบฟาสต์ที่กำลังทำอยู่");
  }
  return getDailySummary(lineUserId, { includeHealthExtras: true });
}

function endUserFasting(lineUserId, endTimeIso, note, cancelOnly) {
  ensureUserRegistered(lineUserId);
  var res = endFasting(lineUserId, endTimeIso, note, cancelOnly);
  if (!res.ok) {
    throw new Error("ไม่พบรอบฟาสต์ที่กำลังทำอยู่");
  }
  return getDailySummary(lineUserId, { includeHealthExtras: true });
}

function logUserWater(lineUserId, amountMl) {
  ensureUserRegistered(lineUserId);
  logWater(lineUserId, amountMl, "dashboard");
  return getDailySummary(lineUserId, { includeHealthExtras: true });
}

function deleteUserWaterLog(lineUserId, rowIndex) {
  ensureUserRegistered(lineUserId);
  var success = deleteWaterLog(lineUserId, rowIndex);
  if (!success) {
    throw new Error("ไม่สามารถลบรายการดื่มน้ำได้");
  }
  return getDailySummary(lineUserId, { includeHealthExtras: true });
}

// =========================================================================
// Phase 2 RPCs: Sleep Tracker & Medication Checklist
// =========================================================================

function logUserSleep(lineUserId, data) {
  ensureUserRegistered(lineUserId);
  logSleep(lineUserId, data);
  return getDailySummary(lineUserId, { includeHealthExtras: true });
}

function deleteUserSleepLog(lineUserId, rowIndex) {
  ensureUserRegistered(lineUserId);
  var success = deleteSleepLog(lineUserId, rowIndex);
  if (!success) {
    throw new Error("ไม่สามารถลบรายการนอนได้");
  }
  return getDailySummary(lineUserId, { includeHealthExtras: true });
}

function saveUserMedication(lineUserId, data) {
  ensureUserRegistered(lineUserId);
  saveMedication(lineUserId, data);
  return getDailySummary(lineUserId, { includeHealthExtras: true });
}

function deleteUserMedication(lineUserId, medId) {
  ensureUserRegistered(lineUserId);
  var ok = deactivateMedication(lineUserId, medId);
  if (!ok) {
    throw new Error("ไม่สามารถลบรายการยาได้");
  }
  return getDailySummary(lineUserId, { includeHealthExtras: true });
}

function toggleUserMedication(lineUserId, medId) {
  ensureUserRegistered(lineUserId);
  toggleMedicationTaken(lineUserId, medId);
  return getDailySummary(lineUserId, { includeHealthExtras: true });
}

// =========================================================================
// Phase 3 RPCs: AI Meal Planner
// =========================================================================

function generateUserMealPlan(lineUserId, preferences) {
  ensureUserRegistered(lineUserId);
  var summary = getDailySummary(lineUserId, { includeHealthExtras: true });
  return generateAIMealPlan(summary, preferences || {});
}

function logPlannedMeal(lineUserId, mealData) {
  ensureUserRegistered(lineUserId);
  mealData = mealData || {};
  var foodName = String(mealData.food_name || mealData.foodName || "").trim();
  if (!foodName || foodName.length > 120) {
    throw new Error("ชื่อเมนูไม่ถูกต้อง");
  }
  var allowedMeals = { breakfast: true, lunch: true, dinner: true, snack: true };
  var mealType = allowedMeals[mealData.meal_type || mealData.mealType] ? (mealData.meal_type || mealData.mealType) : "lunch";
  var numOrZero = function(v) {
    var n = Number(v);
    return isFinite(n) && n > 0 ? Math.round(n) : 0;
  };

  logFood(
    lineUserId,
    mealType,
    foodName,
    numOrZero(mealData.calories),
    numOrZero(mealData.protein),
    numOrZero(mealData.carbs),
    numOrZero(mealData.fat),
    "",
    numOrZero(mealData.sugar),
    numOrZero(mealData.sodium),
    numOrZero(mealData.cholesterol),
    String(mealData.ingredients || "").trim().substring(0, 500),
    numOrZero(mealData.phosphorus),
    numOrZero(mealData.potassium)
  );
  return getDailySummary(lineUserId, { includeHealthExtras: true });
}

// =========================================================================
// Phase 4 RPCs & Optional Scheduled Push Trigger (Disabled by Default)
// =========================================================================

function getUserWeeklyReport(lineUserId) {
  ensureUserRegistered(lineUserId);
  return getWeeklyReport(lineUserId);
}

/**
 * Optional GAS Time-driven Trigger for IF completion / Sunday weekly summary.
 * Disabled by default to preserve monthly LINE Push quota.
 * Set Script Property ENABLE_SCHEDULED_PUSH = "true" to enable.
 */
function sendScheduledReminders() {
  var enabled = PropertiesService.getScriptProperties().getProperty("ENABLE_SCHEDULED_PUSH");
  if (enabled !== "true") {
    Logger.log("Scheduled push reminders are disabled (set ENABLE_SCHEDULED_PUSH=true to enable).");
    return { skipped: true, reason: "disabled" };
  }

  var fastingLogs = getSheetDataAsJson("FastingLogs");
  var cache = CacheService.getScriptCache();
  var sentCount = 0;
  var now = new Date();

  for (var i = 0; i < fastingLogs.length; i++) {
    var row = fastingLogs[i];
    if (String(row.status || "").toLowerCase() !== "active") continue;
    var uid = sanitizeUserId(row.line_user_id);
    if (!uid) continue;
    var info = buildActiveFastingInfo(row, now);
    if (info.goalReached) {
      var fastKey = info.fastId || ("row_" + info.id);
      var dedupKey = "if_goal_notified_" + fastKey;
      if (!cache.get(dedupKey)) {
        var delivered = pushMessage(uid, {
          type: "text",
          text: "🎉 ครบเป้าหมาย IF (" + info.protocol + " / " + info.targetHours + " ชม.) แล้วครับ! พิมพ์ \"จบ IF\" หรือเปิด Dashboard เพื่อจบการฟาสต์ได้เลย"
        });
        if (delivered) {
          cache.put(dedupKey, "1", 21600);
          sentCount++;
        }
      }
    }
  }
  return { skipped: false, sentCount: sentCount };
}

// =========================================================================
// Phase 5 RPCs: Snapshot AR Food Scanner
// =========================================================================

function scanFoodAR(lineUserId, base64Image, mimeType) {
  ensureUserRegistered(lineUserId);
  var b64 = String(base64Image || "").trim();
  if (!b64 || b64.length > 3000000) {
    throw new Error("รูปภาพไม่ถูกต้องหรือมีขนาดใหญ่เกินไป");
  }
  var res = analyzeFoodImageAR(b64, mimeType || "image/jpeg");
  if (!res || res.ok === false) {
    try {
      logErrorToSheet("scanFoodAR", lineUserId, new Error((res && res.detail) || "ar_analysis_failed"), "b64Len=" + b64.length);
    } catch (logErr) {}
  }
  return res;
}

function logFoodBatchEntry(lineUserId, items) {
  ensureUserRegistered(lineUserId);
  logFoodBatch(lineUserId, items);
  return getDailySummary(lineUserId, { includeHealthExtras: true });
}

function deleteUserAppointment(lineUserId, rowIndex) {
  ensureUserRegistered(lineUserId);
  return deleteAppointment(lineUserId, rowIndex);
}
