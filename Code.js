/**
 * LINE Food Tracker (GAS + Google Sheets)
 * Main Controller (Code.js)
 * Implements doPost (LINE Webhook), doGet (Dashboard Renderer), and server-side RPC functions.
 */

/** Pages the Dashboard router understands (?page=<name>). */
var DASHBOARD_PAGES = ["home", "food", "health", "exercise", "profile"];

/**
 * Inlines another HTML file into the Dashboard template (<?!= include("Name"); ?>).
 * Partials are static HTML; only Dashboard.html itself contains scriptlets.
 */
function include(filename) {
  return HtmlService.createHtmlOutputFromFile(filename).getContent();
}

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
  var page = "";

  // Parse parameters from query string
  if (e && e.parameter) {
    if (e.parameter.userId) {
      userId = e.parameter.userId;
    }
    if (e.parameter.displayName) {
      displayName = e.parameter.displayName;
    }
    if (e.parameter.page) {
      page = e.parameter.page;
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
            } else if (key === "page" && !page) {
              page = val;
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
  template.urlPage = DASHBOARD_PAGES.indexOf(page) >= 0 ? page : "home";
  template.debugConsole = !!(e && e.parameter && e.parameter.vconsole === "1");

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

    // Phone import (Health Connect app / Tasker) uses the same web app URL as the LINE webhook
    if (postData && postData.action === "health_import") {
      return handleHealthImportRequest(postData);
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
    if (!isLineUserId(lineUserId)) {
      throw new Error("Invalid LINE user ID. Open the dashboard from the link the bot sends in LINE.");
    }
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
  
  // Appointment booked by text: "นัดหมอ 15 ธ.ค. 69 เวลา 9:00 โรงพยาบาลน่าน" (confirm card, no AI call)
  var apptText = parseAppointmentText(text, Date.now());
  if (apptText) {
    if (apptText.needDate) {
      sendLineMessage(lineUserId, replyToken, {
        type: "text",
        text: "📅 อยากบันทึกนัดหมอใช่ไหมครับ ระบุวันที่ด้วยนะครับ เช่น\nนัดหมอ 15 ธ.ค. 69 เวลา 9:00 โรงพยาบาลน่าน แผนกอายุรกรรม\n\nหรือส่งรูปใบนัดมาให้บอทอ่านให้ก็ได้ครับ"
      });
      return;
    }
    var aptToken = Utilities.getUuid().substring(0, 8);
    CacheService.getScriptCache().put("pending_apt_" + aptToken, JSON.stringify(apptText.appt), 21600);
    sendFlexAppointmentLog(lineUserId, apptText.appt, aptToken, replyToken);
    return;
  }

  // Blood pressure fast path: "ความดัน 135/85 ชีพจร 72", "135/85/72" (no Gemini call needed)
  var bp = parseBloodPressureText(text);
  if (bp) {
    handleBloodPressureLog(lineUserId, bp, "text", replyToken);
    return;
  }

  // Exercise fast path: "วิ่ง 5 กม. 30 นาที", "สควอท 3x12 40kg" (no Gemini call needed)
  var parsedExercise = parseExerciseText(text);
  if (parsedExercise) {
    handleExerciseLog(lineUserId, parsedExercise, "manual", replyToken);
    return;
  }

  // Call Gemini once to classify and parse everything (prevents timeouts)
  var result = analyzeUserInput(text);

  if (result.fallback) {
    // The AI did not answer (quota, outage, retired model). Do not log invented nutrition values.
    sendLineMessage(lineUserId, replyToken, {
      type: "text",
      text: "⚠️ ตอนนี้ AI วิเคราะห์ข้อความไม่ได้ จึงยังไม่ได้บันทึกรายการนี้ ลองส่งใหม่อีกครั้งในอีกสักครู่นะครับ\n\nถ้าเป็นต่อเนื่อง ให้เจ้าของระบบรัน runDiagnostics ใน Apps Script เพื่อตรวจ Gemini"
    });
    return;
  }

  if (result.type === "blood_pressure") {
    var checked = validateBloodPressure(result.systolic, result.diastolic, result.pulse);
    if (!checked.ok) {
      sendLineMessage(lineUserId, replyToken, {
        type: "text",
        text: "⚠️ " + checked.reason + "\n\nตัวอย่างการพิมพ์: ความดัน 135/85 ชีพจร 72"
      });
      return;
    }
    checked.reading.period = result.period || "";
    handleBloodPressureLog(lineUserId, checked.reading, "text_ai", replyToken);
    return;
  }

  if (result.type === "weight") {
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
    handleExerciseLog(lineUserId, {
      name: result.name || "ออกกำลังกาย",
      minutes: Number(result.duration) || 0,
      reps: Number(result.reps) || 0,
      sets: Number(result.sets) || 0,
      distanceKm: Number(result.distance_km) || 0,
      weightKg: Number(result.weight_kg) || 0,
      intensity: result.intensity || "",
      aiCalories: Number(result.calories) || 0,
      matched_english_name: result.matched_english_name || ""
    }, "manual", replyToken);
    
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
    sendFlexFoodLog(lineUserId, foodData, summary, replyToken);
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
      
    } else if (analysisResult.image_type === "bp_monitor") {
      var bpCheck = validateBloodPressure(analysisResult.systolic, analysisResult.diastolic, analysisResult.pulse);
      if (!bpCheck.ok) {
        sendLineMessage(lineUserId, replyToken, {
          type: "text",
          text: "⚠️ อ่านค่าจากหน้าจอเครื่องวัดได้ไม่ชัด (" + bpCheck.reason + ")\n\nลองถ่ายใหม่ให้เห็นตัวเลขชัด ๆ หรือพิมพ์เอง เช่น ความดัน 135/85 ชีพจร 72"
        });
        return;
      }
      var bpToken = Utilities.getUuid().substring(0, 8);
      CacheService.getScriptCache().put("pending_bp_" + bpToken, JSON.stringify(bpCheck.reading), 21600);
      sendFlexBloodPressureConfirm(lineUserId, bpCheck.reading, bpToken, replyToken);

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
      sendFlexFoodLog(lineUserId, foodData, summary, replyToken);
      
    } else {
      // Unknown or non-health image
      sendLineMessage(lineUserId, replyToken, {
        type: "text",
        text: "📷 บอทยังไม่พบข้อมูลอาหาร การออกกำลังกาย ผลตรวจเลือด หรือใบนัดแพทย์ในภาพนี้ครับ\n\n" +
              "💡 คำแนะนำ:\n" +
              "• ใบนัดหมายแพทย์/หมอพร้อม: ถ่ายหรือสกรีนช็อตให้เห็นวัน เวลา หรือชื่อสถานพยาบาล\n" +
              "• ผลตรวจเลือด: ถ่ายให้เห็นตัวเลขและค่าทางเคมีในใบรายงาน\n" +
              "• เมนูอาหาร: ถ่ายจานอาหารให้ชัดเจน\n" +
              "• หรือสามารถพิมพ์บอกบอทได้เลยครับ 🍽️"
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
      var aptSaved = logAppointment(lineUserId, aptData);
      CacheService.getScriptCache().remove("pending_apt_" + token);
      if (aptSaved === false) {
        sendLineMessage(lineUserId, replyToken, {
          type: "text",
          text: "ℹ️ นัดนี้ (" + (aptData.hospital_name || "นัดหมาย") + " " + (aptData.appointment_date || "") + ") มีอยู่ในตารางนัดแล้วครับ ไม่ได้บันทึกซ้ำ"
        });
        return;
      }
      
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
      // logBloodTest takes a data object (it previously received positional
      // arguments here, which saved every value as 0).
      var btRecord = normalizeBloodTestOcr(btData).data;
      btRecord.source = "image_scan";
      btRecord.notes = "บันทึกผ่านการสแกนภาพใบผลตรวจ";
      logBloodTest(lineUserId, btRecord);
      CacheService.getScriptCache().remove("pending_bt_" + token);
      
      sendLineMessage(lineUserId, replyToken, {
        type: "text",
        text: "✅ บันทึกข้อมูลผลการตรวจเลือดเข้าสู่ระบบเรียบร้อยแล้วครับ!\n\nระบบจะนำค่าเคมีเหล่านี้ไปประมวลผลคำแนะนำทางโภชนาการสำหรับคุณโดยอัตโนมัติครับ"
      });
      
    } else if (action === "approve_bp") {
      var cachedBp = token ? CacheService.getScriptCache().get("pending_bp_" + token) : null;
      if (!cachedBp) {
        sendLineMessage(lineUserId, replyToken, {
          type: "text",
          text: "⚠️ ค่าความดันนี้ได้รับการบันทึกไปแล้ว หรือหมดอายุแล้วครับ (ส่งรูปใหม่ หรือพิมพ์ เช่น ความดัน 135/85 ได้เลย)"
        });
        return;
      }
      CacheService.getScriptCache().remove("pending_bp_" + token);
      handleBloodPressureLog(lineUserId, JSON.parse(cachedBp), "image_scan", replyToken);

    } else if (action === "cancel_bp") {
      if (token) CacheService.getScriptCache().remove("pending_bp_" + token);
      sendLineMessage(lineUserId, replyToken, {
        type: "text",
        text: "❌ ยกเลิกการบันทึกความดันแล้วครับ พิมพ์ค่าเองได้ เช่น ความดัน 135/85 ชีพจร 72"
      });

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
  return getDailySummary(lineUserId);
}

/**
 * Client API: Deletes a specific food log row
 */
function deleteFoodLogEntry(lineUserId, rowIndex) {
  var success = deleteLogEntry("FoodLogs", rowIndex, lineUserId);
  if (success) {
    return getDailySummary(lineUserId);
  }
  throw new Error("Failed to delete log entry.");
}

/**
 * Client API: Deletes a specific exercise log row
 */
function deleteExerciseLogEntry(lineUserId, rowIndex) {
  var success = deleteLogEntry("ExerciseLogs", rowIndex, lineUserId);
  if (success) {
    return getDailySummary(lineUserId);
  }
  throw new Error("Failed to delete exercise entry.");
}

/**
 * Client API: Updates user settings (BMR inputs)
 */
function updateUserSettings(lineUserId, data) {
  // saveUser only writes columns that exist; add weekly_summary / appointment_reminder first
  updateDatabaseSchema();
  var user = getUser(lineUserId) || { line_user_id: lineUserId };
  
  user.height = parseInt(data.height || user.height || 0);
  user.target_weight = parseFloat(data.targetWeight || user.target_weight || 0);
  user.gender = data.gender || user.gender || "male";
  user.age = parseInt(data.age || user.age || 0);
  user.activity_level = data.activityLevel || user.activity_level || "sedentary";
  if (Object.prototype.hasOwnProperty.call(data, "weeklySummary")) {
    user.weekly_summary = data.weeklySummary ? "on" : "off";
  }
  if (Object.prototype.hasOwnProperty.call(data, "appointmentReminder")) {
    user.appointment_reminder = data.appointmentReminder ? "on" : "off";
  }
  user.health_conditions = String(Object.prototype.hasOwnProperty.call(data, "healthConditions") ? data.healthConditions : (user.health_conditions || "")).trim().substring(0, 500);
  
  if (data.dailyCalorieTarget) {
    user.daily_calorie_target = parseInt(data.dailyCalorieTarget);
    user.calorie_target_mode = "manual";
  } else {
    user.daily_calorie_target = 0;
    user.calorie_target_mode = "auto";
  }
  
  saveUser(user);
  return getDailySummary(lineUserId);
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
/** Logs the models this API key can call (run from the Apps Script editor when Gemini fails). */
function listGeminiModels() {
  var key = getGeminiApiKey();
  if (!key) throw new Error("GEMINI_API_KEY is missing");
  var names = discoverGeminiModels_(key);
  Logger.log("Stable Flash models available to this key (newest first): " + (names.join(", ") || "(none found)"));
  return names;
}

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
    // Call the API directly: analyzeUserInput() swallows errors and returns a fallback, which
    // used to make this check report success even when every model was unavailable.
    try {
      var reply = callGeminiAPI({
        contents: [{ parts: [{ text: "Reply with the single word OK." }] }]
      });
      report.push("  ✅ Gemini API Connection Successful!");
      report.push("     Model in use: " + _lastGeminiModel);
      report.push("     Reply: " + String(reply || "").trim().substring(0, 40));
      var modelProp = PropertiesService.getScriptProperties().getProperty("GEMINI_MODEL");
      report.push("     GEMINI_MODEL property: " + (modelProp ? modelProp : "(not set, automatic)"));
    } catch (e) {
      report.push("  ❌ Gemini API call failed: " + String(e.message).substring(0, 300));
      report.push("     👉 Set the Script Property GEMINI_MODEL to a model your key supports, or run listGeminiModels().");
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
  var summary = getDailySummary(lineUserId);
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
  return getDailySummary(lineUserId);
}

/**
 * Client API: Fetches both daily log summary and custom routines in a single call.
 * This optimizes speed by reusing connection cache and reducing HTTP roundtrips.
 */
function getCombinedDashboardData(lineUserId, displayName) {
  ensureUserRegistered(lineUserId, displayName);
  var summary = getDailySummary(lineUserId);
  var routines = getRoutines(lineUserId);
  return makeClientSafe_({
    summary: summary,
    routines: routines
  });
}

/**
 * Client API: Logs user weight and returns updated daily summary
 */
function logUserWeight(lineUserId, weight) {
  ensureUserRegistered(lineUserId);
  logWeight(lineUserId, weight);
  return getDailySummary(lineUserId);
}

/**
 * Saves an exercise from LINE (text), estimating calories with METs and the user's
 * latest weight, then replies with the result and this week's progress.
 * ex: {name, activityKey?, minutes, reps, sets, distanceKm, weightKg (lifted), intensity,
 *      aiCalories?, matched_english_name?}
 */
function handleExerciseLog(lineUserId, ex, source, replyToken) {
  var bodyWeight = 0;
  try {
    var user = getUser(lineUserId);
    bodyWeight = user ? parseFloat(getLatestWeight(lineUserId) || user.current_weight) || 0 : 0;
  } catch (e) {
    Logger.log("handleExerciseLog weight lookup: " + e.message);
  }

  var est = estimateExerciseCalories({
    name: ex.name, activityKey: ex.activityKey, minutes: ex.minutes, reps: ex.reps, sets: ex.sets,
    distanceKm: ex.distanceKm, weightKg: bodyWeight, intensity: ex.intensity
  });
  // Prefer the MET estimate; fall back to the AI's guess when no duration/reps could be determined
  var calories = ex.calories > 0 ? Math.round(ex.calories)
    : est.minutes > 0 ? est.kcal
    : Math.max(0, Math.round(ex.aiCalories || 0));
  var minutes = ex.minutes > 0 ? ex.minutes : (est.minutesEstimated ? est.minutes : 0);

  logExercise(lineUserId, ex.name, calories, minutes, ex.reps || 0, source || "manual", "", {
    activityKey: est.activityKey,
    exercise_type: est.type,
    intensity: ex.intensity,
    distance_km: ex.distanceKm,
    sets: ex.sets,
    weight_kg: ex.weightKg,
    met: est.met
  });

  var summary = null;
  try {
    summary = getDailySummary(lineUserId);
  } catch (e) {
    Logger.log("getDailySummary error after exercise log: " + e.message);
  }
  sendFlexExerciseLog(lineUserId, {
    name: ex.name,
    calories: calories,
    duration: minutes,
    reps: ex.reps || 0,
    sets: ex.sets || 0,
    distanceKm: ex.distanceKm || 0,
    weightKg: ex.weightKg || 0,
    intensity: ex.intensity || exerciseIntensityOfMet(est.met),
    met: est.met,
    estimatedWeight: est.defaultWeightUsed,
    matched_english_name: ex.matched_english_name || ""
  }, summary, replyToken);
}

/**
 * Client API: Logs manual exercise and returns updated daily summary.
 * extra (optional): {intensity, distance_km, sets, weight_kg, avg_heart_rate, rpe, notes}
 */
function logUserExercise(lineUserId, exerciseName, caloriesBurned, durationMinutes, reps, source, extra) {
  ensureUserRegistered(lineUserId);
  logExercise(lineUserId, exerciseName, caloriesBurned, durationMinutes, reps, source, "", extra || {});
  return getDailySummary(lineUserId);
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
  return getDailySummary(lineUserId);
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
  return getDailySummary(lineUserId);
}

/** Client API: edits one of the user's earlier blood test results. */
function updateUserBloodTest(lineUserId, rowIndex, data) {
  updateBloodTest(lineUserId, rowIndex, data);
  return getDailySummary(lineUserId);
}

/** Client API: deletes one of the user's blood test results. */
function deleteUserBloodTest(lineUserId, rowIndex) {
  deleteBloodTest(lineUserId, rowIndex);
  return getDailySummary(lineUserId);
}

/**
 * Saves a blood pressure reading from LINE (text/photo) and replies with the result card.
 */
function handleBloodPressureLog(lineUserId, reading, source, replyToken) {
  var saved;
  try {
    saved = logBloodPressure(lineUserId, {
      systolic: reading.systolic,
      diastolic: reading.diastolic,
      pulse: reading.pulse,
      period: reading.period,
      source: source
    });
  } catch (err) {
    sendLineMessage(lineUserId, replyToken, { type: "text", text: "⚠️ บันทึกความดันไม่สำเร็จ: " + err.message });
    return;
  }
  var overview = null;
  try {
    overview = getBloodPressureOverview(lineUserId);
  } catch (e) {
    Logger.log("getBloodPressureOverview error: " + e.message);
  }
  sendFlexBloodPressureLog(lineUserId, saved, overview, replyToken);
}

/** Client API: saves a reading from the Dashboard form and returns the refreshed summary. */
function saveUserBloodPressure(lineUserId, data) {
  ensureUserRegistered(lineUserId);
  data = data || {};
  logBloodPressure(lineUserId, {
    systolic: data.systolic,
    diastolic: data.diastolic,
    pulse: data.pulse,
    measured_at: data.measured_at,
    period: data.period,
    arm: data.arm,
    note: data.note,
    source: "dashboard"
  });
  return getDailySummary(lineUserId);
}

/** Client API: deletes one of the user's own readings and returns the refreshed summary. */
function deleteUserBloodPressure(lineUserId, rowIndex) {
  deleteBloodPressure(lineUserId, rowIndex);
  return getDailySummary(lineUserId);
}

/** Client API: sends this week's summary to the user's chat right now (one push message). */
function sendWeeklySummaryNow(lineUserId) {
  lineUserId = sanitizeUserId(lineUserId);
  if (!lineUserId) throw new Error("Missing LINE user ID");
  var sent = sendWeeklySummaryToUser(lineUserId);
  return sent
    ? { ok: true }
    : { ok: false, reason: "สัปดาห์นี้ยังไม่มีข้อมูลให้สรุป หรือส่งข้อความไม่สำเร็จ" };
}

var BLOOD_TEST_IMAGE_MIME_TYPES =["image/jpeg", "image/png", "image/webp"];
var BLOOD_TEST_IMAGE_MAX_BASE64 = 8 * 1024 * 1024; // ~6 MB image; the client resizes well below this
var BLOOD_TEST_OCR_FIELDS = [
  "sugar", "cholesterol", "triglycerides", "hdl", "ldl", "uric_acid", "bun", "creatinine",
  "hba1c", "egfr", "potassium", "phosphorus", "ast", "alt", "hemoglobin", "wbc", "platelets"
];

/**
 * Client API: reads a blood test report photo uploaded from the Dashboard.
 * Only extracts values; nothing is saved until the user reviews them and
 * calls saveUserBloodTest().
 * @return {{ok: boolean, data?: Object, filledFields?: string[], reason?: string}}
 */
function analyzeBloodTestImage(lineUserId, base64Image, mimeType) {
  lineUserId = sanitizeUserId(lineUserId);
  if (!lineUserId) throw new Error("Missing LINE user ID");
  mimeType = String(mimeType || "").toLowerCase();
  if (BLOOD_TEST_IMAGE_MIME_TYPES.indexOf(mimeType) < 0) {
    return { ok: false, reason: "รองรับเฉพาะรูป JPG, PNG หรือ WEBP" };
  }
  base64Image = String(base64Image || "").replace(/^data:[^,]*,/, "");
  if (!base64Image) return { ok: false, reason: "ไม่พบข้อมูลรูปภาพ" };
  if (base64Image.length > BLOOD_TEST_IMAGE_MAX_BASE64) {
    return { ok: false, reason: "รูปมีขนาดใหญ่เกินไป กรุณาลองรูปที่เล็กลง" };
  }

  var result;
  try {
    result = parseFoodImage(base64Image, mimeType);
  } catch (err) {
    logErrorToSheet("analyzeBloodTestImage", lineUserId, err, "");
    return { ok: false, reason: "AI อ่านรูปไม่สำเร็จ กรุณาลองใหม่อีกครั้ง" };
  }

  if (!result || result.image_type !== "blood_test") {
    return {
      ok: false,
      reason: result && result.error
        ? "AI อ่านรูปไม่สำเร็จ กรุณาลองใหม่อีกครั้ง"
        : "รูปนี้ไม่ใช่ใบผลตรวจเลือด หรือ AI อ่านค่าไม่ได้ ลองถ่ายให้เห็นตารางผลชัด ๆ อีกครั้ง"
    };
  }

  var normalized = normalizeBloodTestOcr(result);
  if (normalized.filledFields.length === 0) {
    return { ok: false, reason: "AI ไม่พบค่าผลเลือดในรูปนี้ ลองถ่ายให้ชัดขึ้นหรือกรอกเอง" };
  }
  return { ok: true, data: normalized.data, filledFields: normalized.filledFields, conversions: normalized.conversions };
}

/**
 * Cleans AI-extracted blood test values: keeps positive numbers only and
 * converts the test date to YYYY-MM-DD (Thai Buddhist Era years -> CE).
 */
function normalizeBloodTestOcr(result) {
  var data = {};
  var filled = [];
  var conversions = [];
  var units = result && typeof result.units === "object" && result.units ? result.units : {};
  BLOOD_TEST_OCR_FIELDS.forEach(function(key) {
    var num = parseFloat(result[key]);
    if (isFinite(num) && num > 0) {
      var c = convertLabUnit(key, num, units[key]);
      data[key] = c.value;
      filled.push(key);
      if (c.converted) {
        conversions.push({ key: key, original: num, fromUnit: c.fromUnit, value: c.value, unit: HEALTH_RULES[key].unit });
      }
    }
  });
  data.test_date = normalizeLabDate(result.test_date);
  data.notes = result.notes ? String(result.notes).substring(0, 500) : "";
  return { data: data, filledFields: filled, conversions: conversions };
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

/** Client API: saves an appointment typed in the Dashboard form (or confirmed after the photo scan). */
function saveUserAppointment(lineUserId, data) {
  ensureUserRegistered(lineUserId);
  var norm = normalizeAppointmentInput(data || {}, Date.now());
  if (!norm.ok) throw new Error(norm.reason);
  var saved = logAppointment(lineUserId, norm.appt);
  if (saved === false) throw new Error("นัดนี้ (วัน เวลา และสถานที่เดียวกัน) มีอยู่ในตารางแล้ว");
  return getDailySummary(lineUserId);
}

/** Client API: edits an appointment (including its status) and returns the refreshed summary. */
function updateUserAppointment(lineUserId, rowIndex, data) {
  updateAppointment(lineUserId, rowIndex, data);
  return getDailySummary(lineUserId);
}

/** Client API: marks an appointment confirmed / done / cancelled. */
function setUserAppointmentStatus(lineUserId, rowIndex, status) {
  setAppointmentStatus(lineUserId, rowIndex, status);
  return getDailySummary(lineUserId);
}

/**
 * Client API: reads a photographed appointment slip. Nothing is saved until the user
 * reviews the fields and calls saveUserAppointment().
 * @return {{ok:boolean, data?:Object, filledFields?:string[], reason?:string}}
 */
function analyzeAppointmentImage(lineUserId, base64Image, mimeType) {
  lineUserId = sanitizeUserId(lineUserId);
  if (!lineUserId) throw new Error("Missing LINE user ID");
  mimeType = String(mimeType || "").toLowerCase();
  if (BLOOD_TEST_IMAGE_MIME_TYPES.indexOf(mimeType) < 0) return { ok: false, reason: "รองรับเฉพาะรูป JPG, PNG หรือ WEBP" };
  base64Image = String(base64Image || "").replace(/^data:[^,]*,/, "");
  if (!base64Image) return { ok: false, reason: "ไม่พบข้อมูลรูปภาพ" };
  if (base64Image.length > BLOOD_TEST_IMAGE_MAX_BASE64) return { ok: false, reason: "รูปมีขนาดใหญ่เกินไป กรุณาลองรูปที่เล็กลง" };

  var result;
  try {
    result = parseFoodImage(base64Image, mimeType);
  } catch (err) {
    logErrorToSheet("analyzeAppointmentImage", lineUserId, err, "");
    return { ok: false, reason: "AI อ่านรูปไม่สำเร็จ กรุณาลองใหม่อีกครั้ง" };
  }
  if (!result || result.image_type !== "medical_appointment") {
    return {
      ok: false,
      reason: result && result.error
        ? "AI อ่านรูปไม่สำเร็จ กรุณาลองใหม่อีกครั้ง"
        : "รูปนี้ไม่ใช่ใบนัดหมอ หรือ AI อ่านไม่ได้ ลองถ่ายให้เห็นวันที่และเวลาชัด ๆ หรือกรอกเอง"
    };
  }

  var norm = normalizeAppointmentInput(result, Date.now());
  var fields = norm.ok ? norm.appt : null;
  var data = {
    hospital_name: String(result.hospital_name || "").trim(),
    patient_name: String(result.patient_name || "").trim(),
    department: String(result.department || "").trim(),
    queue_number: result.queue_number && result.queue_number !== "-" ? String(result.queue_number) : "",
    note: String(result.note || "").trim(),
    appointment_iso: fields ? fields.appointment_iso : "",
    time_24: fields ? fields.time_24 : parseApptTime(String(result.appointment_time || ""))
  };
  var filled = Object.keys(data).filter(function(k) { return data[k]; });
  return { ok: true, data: data, filledFields: filled, dateUnreadable: !fields };
}

/**
 * Client API: Deletes an appointment by row index
 */
function deleteUserAppointment(lineUserId, rowIndex) {
  ensureUserRegistered(lineUserId);
  deleteAppointment(lineUserId, rowIndex);
  return getDailySummary(lineUserId);
}
