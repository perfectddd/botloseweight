/**
 * LINE Messaging API Helper for Apps Script
 * Handles sending messages, downloading attachments, and formatting beautiful Flex Messages.
 */

function getLineAccessToken() {
  return PropertiesService.getScriptProperties().getProperty("LINE_CHANNEL_ACCESS_TOKEN");
}

function getLiffUrl(lineUserId) {
  var liffId = PropertiesService.getScriptProperties().getProperty("LIFF_ID");
  var suffix = lineUserId ? "?userId=" + encodeURIComponent(lineUserId) : "";
  
  if (liffId && liffId.trim() !== "") {
    return "https://liff.line.me/" + liffId.trim() + suffix;
  }
  // Fallback to Web App URL if LIFF is not configured yet
  try {
    var url = ScriptApp.getService().getUrl();
    if (url && url.indexOf("http") === 0) {
      return url + suffix;
    }
  } catch(e) {
    Logger.log("Failed to get Web App URL: " + e.message);
  }
  return "https://access.line.me"; // Safe fallback to prevent invalid empty/null URI in LINE API
}

/**
 * Sends messages directly to the user using the LINE Push API (avoids replyToken timeout)
 */
function pushMessage(lineUserId, messages) {
  var token = getLineAccessToken();
  if (!token) {
    Logger.log("LINE_CHANNEL_ACCESS_TOKEN is missing.");
    return;
  }
  
  var url = "https://api.line.me/v2/bot/message/push";
  var payload = {
    to: lineUserId,
    messages: Array.isArray(messages) ? messages : [messages]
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
  
  var response = UrlFetchApp.fetch(url, options);
  Logger.log("LINE Push Response: " + response.getContentText());
}

/**
 * Downloads image content from LINE servers and returns Base64 representation
 */
function getLineContentBase64(messageId) {
  var token = getLineAccessToken();
  if (!token) {
    throw new Error("LINE Access Token is missing.");
  }
  
  var url = "https://api-data.line.me/v2/bot/message/" + messageId + "/content";
  var options = {
    method: "get",
    headers: {
      Authorization: "Bearer " + token
    },
    muteHttpExceptions: true
  };
  
  var response = UrlFetchApp.fetch(url, options);
  if (response.getResponseCode() !== 200) {
    throw new Error("Failed to fetch LINE image content. Status: " + response.getResponseCode());
  }
  
  // Directly retrieve raw binary bytes and encode to base64 (fixes empty blob bytes issues)
  var bytes = response.getContent();
  var base64 = Utilities.base64Encode(bytes);
  
  var headers = response.getHeaders();
  var mimeType = headers["Content-Type"] || headers["content-type"] || "image/jpeg";
  
  return {
    base64: base64,
    mimeType: mimeType
  };
}

/**
 * Helper to build progress bar for Flex Messages
 */
function buildFlexProgressBar(percentage, activeColor) {
  var cappedPercent = Math.min(100, Math.max(0, percentage));
  var color = activeColor || "#00b900"; // emerald
  
  return {
    type: "box",
    layout: "vertical",
    backgroundColor: "#E2E8F0",
    height: "10px",
    cornerRadius: "5px",
    margin: "md",
    children: [
      {
        type: "box",
        layout: "vertical",
        backgroundColor: color,
        height: "10px",
        width: cappedPercent + "%",
        cornerRadius: "5px"
      }
    ]
  };
}

/**
 * Formats Plain Text Message for Food Log
 */
function sendFlexFoodLog(lineUserId, foodData, summary) {
  var liffUrl = getLiffUrl(lineUserId);
  var mealName = translateMeal(foodData.meal_type || "snack");
  
  var remainingText = "";
  if (summary.nutrition.remaining >= 0) {
    remainingText = "ทานได้อีก " + summary.nutrition.remaining + " kcal";
  } else {
    remainingText = "เกินเป้าหมายไป " + Math.abs(summary.nutrition.remaining) + " kcal ⚠️";
  }
  
  var messageText = "🍽️ บันทึกอาหารสำเร็จ!\n\n" +
                    "• เมนู: " + foodData.food_name + "\n" +
                    "• พลังงาน: +" + foodData.calories + " kcal\n" +
                    "• มื้ออาหาร: " + mealName + "\n\n" +
                    "🧪 สารอาหารหลัก:\n" +
                    "• โปรตีน: " + (foodData.protein || 0) + "g\n" +
                    "• คาร์โบไฮเดรต: " + (foodData.carbs || 0) + "g\n" +
                    "• ไขมัน: " + (foodData.fat || 0) + "g\n\n" +
                    "🧂 สารอาหารรอง (แนะนำ/ควบคุม):\n" +
                    "• น้ำตาล: " + (foodData.sugar || 0) + "g\n" +
                    "• โซเดียม: " + (foodData.sodium || 0) + "mg\n" +
                    "• คอเลสเตอรอล: " + (foodData.cholesterol || 0) + "mg\n" +
                    "• ฟอสฟอรัส: " + (foodData.phosphorus || 0) + "mg\n" +
                    "• โพแทสเซียม: " + (foodData.potassium || 0) + "mg\n\n" +
                    "🌾 ส่วนประกอบหลัก:\n" + (foodData.ingredients || "ไม่ระบุ") + "\n\n" +
                    "📊 สรุปแคลอรีวันนี้:\n" +
                    "• ทานไปแล้ว: " + summary.nutrition.net + " / " + summary.nutrition.target + " kcal\n" +
                    "• สถานะ: " + remainingText + "\n\n" +
                    "🔗 ดูแดชบอร์ดสรุปผล:\n" + liffUrl;
                    
  pushMessage(lineUserId, {
    type: "text",
    text: messageText
  });
}

/**
 * Formats Plain Text Message for Weight Log
 */
function sendFlexWeightLog(lineUserId, weight, summary) {
  var liffUrl = getLiffUrl(lineUserId);
  var user = summary.user;
  var progress = user.startingWeight - user.currentWeight;
  var remaining = user.currentWeight - user.targetWeight;
  
  var progressText = "";
  if (progress > 0) {
    progressText = "ลดไปได้แล้ว -" + progress.toFixed(1) + " kg";
  } else if (progress < 0) {
    progressText = "น้ำหนักเพิ่มขึ้น +" + Math.abs(progress).toFixed(1) + " kg";
  } else {
    progressText = "น้ำหนักเท่ากับตอนเริ่มโครงการ";
  }
  
  var statusText = "";
  if (remaining > 0) {
    statusText = "อีก " + remaining.toFixed(1) + " kg จะถึงเป้าหมาย (" + user.targetWeight + " kg)";
  } else if (remaining === 0) {
    statusText = "ถึงน้ำหนักเป้าหมายแล้ว! เก่งมาก 🎉";
  } else {
    statusText = "เกินเป้าหมายไปแล้ว " + Math.abs(remaining).toFixed(1) + " kg! 👍";
  }

  var messageText = "⚖️ บันทึกน้ำหนักสำเร็จ!\n\n" +
                    "• น้ำหนักวันนี้: " + weight + " kg\n" +
                    "• สถานะ: " + progressText + "\n\n" +
                    "📊 เป้าหมายการลดน้ำหนัก:\n" +
                    "• เริ่มต้น: " + user.startingWeight + " kg\n" +
                    "• เป้าหมาย: " + user.targetWeight + " kg\n" +
                    "• คงเหลือ: " + statusText + "\n\n" +
                    "🔗 ดูประวัติน้ำหนัก:\n" + liffUrl;

  pushMessage(lineUserId, {
    type: "text",
    text: messageText
  });
}

/**
 * Formats Plain Text Message for Exercise Log
 */
function sendFlexExerciseLog(lineUserId, exerciseData, summary) {
  var liffUrl = getLiffUrl(lineUserId);
  
  var detailText = "";
  if (exerciseData.reps && exerciseData.reps > 0) {
    detailText = "• จำนวนครั้ง: " + exerciseData.reps + " ครั้ง\n";
  } else {
    detailText = "• ระยะเวลา: " + (exerciseData.duration || 0) + " นาที\n";
  }
  
  var messageText = "🏃 บันทึกการออกกำลังกายสำเร็จ!\n\n" +
                    "• กิจกรรม: " + exerciseData.name + "\n" +
                    detailText +
                    "• เผาผลาญ: -" + exerciseData.calories + " kcal\n\n" +
                    "📊 สรุปพลังงานวันนี้:\n" +
                    "• ทานวันนี้: " + summary.nutrition.consumed + " kcal\n" +
                    "• เบิร์นออกวันนี้: -" + summary.nutrition.burned + " kcal\n" +
                    "• แคลอรีสุทธิ (Net): " + summary.nutrition.net + " / " + summary.nutrition.target + " kcal\n\n" +
                    "🔗 ดูแดชบอร์ดสรุปผล:\n" + liffUrl;

  var messages = [
    {
      type: "text",
      text: messageText
    }
  ];

  // Try to find matching exercise in the dataset to send dynamic animation/image
  if (exerciseData.matched_english_name) {
    try {
      var url = "https://cdn.jsdelivr.net/gh/hasaneyldrm/exercises-dataset@main/data/exercises.json";
      var response = UrlFetchApp.fetch(url);
      var dataset = JSON.parse(response.getContentText());
      var query = exerciseData.matched_english_name.toLowerCase().trim();
      
      var matchedEx = null;
      for (var i = 0; i < dataset.length; i++) {
        if (dataset[i].name.toLowerCase() === query || 
            dataset[i].name.toLowerCase().indexOf(query) !== -1) {
          matchedEx = dataset[i];
          break;
        }
      }
      
      if (matchedEx) {
        var cdnBase = "https://cdn.jsdelivr.net/gh/hasaneyldrm/exercises-dataset@main/";
        var gifUrl = cdnBase + matchedEx.gif_url;
        var imageUrl = cdnBase + matchedEx.image;
        
        messages.push({
          type: "image",
          originalContentUrl: gifUrl,
          previewImageUrl: imageUrl
        });
      }
    } catch (e) {
      Logger.log("Error fetching matching exercise image for bot message: " + e.message);
    }
  }

  pushMessage(lineUserId, messages);
}

function translateMeal(meal) {
  var mapping = {
    "breakfast": "มื้อเช้า",
    "lunch": "มื้อกลางวัน",
    "dinner": "มื้อเย็น",
    "snack": "มื้อว่าง/ทานเล่น"
  };
  return mapping[meal.toLowerCase()] || "มื้อว่าง/ทานเล่น";
}

/**
 * Sends a Flex Message for Blood Test scanning results
 */
function sendFlexBloodTestLog(lineUserId, bloodData) {
  var liffUrl = getLiffUrl(lineUserId);
  
  // Construct the URL with query params so LIFF can pick it up and open the confirmation modal
  var params = [
    "action=confirm_blood_test",
    "sugar=" + (bloodData.sugar || 0),
    "cholesterol=" + (bloodData.cholesterol || 0),
    "triglycerides=" + (bloodData.triglycerides || 0),
    "hdl=" + (bloodData.hdl || 0),
    "ldl=" + (bloodData.ldl || 0),
    "uric_acid=" + (bloodData.uric_acid || 0),
    "bun=" + (bloodData.bun || 0),
    "creatinine=" + (bloodData.creatinine || 0),
    "test_date=" + encodeURIComponent(bloodData.test_date || ""),
    "hba1c=" + (bloodData.hba1c || 0),
    "egfr=" + (bloodData.egfr || 0),
    "potassium=" + (bloodData.potassium || 0),
    "phosphorus=" + (bloodData.phosphorus || 0),
    "ast=" + (bloodData.ast || 0),
    "alt=" + (bloodData.alt || 0)
  ];
  
  var confirmUrl = liffUrl + (liffUrl.indexOf("?") === -1 ? "?" : "&") + params.join("&");
  
  var messageText = "🩸 สแกนผลตรวจเลือดสำเร็จ!\n\n" +
                    "ตรวจพบค่าเคมีแพทย์เบื้องต้น:\n" +
                    "• ค่าน้ำตาล (FBS): " + (bloodData.sugar || 0) + " mg/dL\n" +
                    "• คอเลสเตอรอลรวม (TC): " + (bloodData.cholesterol || 0) + " mg/dL\n" +
                    "• ไตรกลีเซอไรด์ (TG): " + (bloodData.triglycerides || 0) + " mg/dL\n" +
                    "• ไขมันดี (HDL): " + (bloodData.hdl || 0) + " mg/dL\n" +
                    "• ไขมันเลว (LDL): " + (bloodData.ldl || 0) + " mg/dL\n" +
                    "• กรดยูริก (Uric Acid): " + (bloodData.uric_acid || 0) + " mg/dL\n" +
                    "• BUN (การทำงานของไต): " + (bloodData.bun || 0) + " mg/dL\n" +
                    "• Creatinine: " + (bloodData.creatinine || 0) + " mg/dL\n\n" +
                    "โปรดคลิกลิงก์ด้านล่างเพื่อตรวจสอบความถูกต้องและกดยืนยันบันทึกข้อมูลสุขภาพของคุณ:\n" + confirmUrl;

  pushMessage(lineUserId, {
    type: "text",
    text: messageText
  });
}
