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
 * Sends messages using LINE Reply API (Free, unlimited quota, immediate delivery)
 */
function replyMessage(replyToken, messages) {
  var token = getLineAccessToken();
  if (!token) {
    Logger.log("LINE_CHANNEL_ACCESS_TOKEN is missing.");
    return false;
  }
  if (!replyToken || replyToken === "test_reply_token" || replyToken === "") {
    return false;
  }

  var url = "https://api.line.me/v2/bot/message/reply";
  var payload = {
    replyToken: replyToken,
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

  try {
    var response = UrlFetchApp.fetch(url, options);
    var status = response.getResponseCode();
    var content = response.getContentText();
    Logger.log("LINE Reply Response (" + status + "): " + content);
    return status === 200;
  } catch (err) {
    Logger.log("LINE Reply Fetch Error: " + err.message);
    return false;
  }
}

/**
 * Sends messages directly to the user using the LINE Push API (avoids replyToken timeout)
 */
function pushMessage(lineUserId, messages) {
  var token = getLineAccessToken();
  if (!token) {
    Logger.log("LINE_CHANNEL_ACCESS_TOKEN is missing.");
    return false;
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
  
  try {
    var response = UrlFetchApp.fetch(url, options);
    var status = response.getResponseCode();
    var content = response.getContentText();
    Logger.log("LINE Push Response (" + status + "): " + content);
    return status === 200;
  } catch (err) {
    Logger.log("LINE Push Fetch Error: " + err.message);
    return false;
  }
}

/**
 * Sends message to LINE user:
 * - Prioritizes 100% free Reply API when replyToken is provided (interactive chat).
 * - Preserves monthly Push quota by NOT falling back to pushMessage for interactive replies.
 * - Uses Push API only for proactive notifications (when replyToken is omitted or empty).
 */
function sendLineMessage(lineUserId, replyToken, messages, allowPushFallback) {
  var sent = false;
  if (replyToken && replyToken !== "test_reply_token" && String(replyToken).trim() !== "") {
    sent = replyMessage(replyToken, messages);
    if (sent) {
      return true;
    }
    // Only fall back to push if explicitly requested (to protect free monthly push quota)
    if (allowPushFallback && lineUserId && lineUserId !== "unknown") {
      Logger.log("Reply failed for token: " + replyToken + ". Using explicit push fallback.");
      return pushMessage(lineUserId, messages);
    }
    Logger.log("Reply failed or expired for token: " + replyToken + ". Push fallback skipped to preserve monthly quota.");
    return false;
  }
  
  // Proactive messages without replyToken (e.g. background tasks or reminders)
  if (lineUserId && lineUserId !== "unknown") {
    return pushMessage(lineUserId, messages);
  }
  return false;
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
  var widthPercent = Math.max(2, cappedPercent) + "%";
  
  return {
    type: "box",
    layout: "vertical",
    backgroundColor: "#E2E8F0",
    height: "10px",
    cornerRadius: "5px",
    margin: "md",
    contents: [
      {
        type: "box",
        layout: "vertical",
        backgroundColor: color,
        height: "10px",
        width: widthPercent,
        cornerRadius: "5px",
        contents: [
          {
            type: "filler"
          }
        ]
      }
    ]
  };
}

/**
 * Formats and sends a rich LINE Flex Message for Food Log
 */
function sendFlexFoodLog(lineUserId, foodData, summary, replyToken) {
  var liffUrl = getLiffUrl(lineUserId);
  var mealName = translateMeal(foodData.meal_type || "snack");
  
  var remainingText = "";
  var isOver = summary && summary.nutrition && summary.nutrition.remaining < 0;
  var remainingVal = (summary && summary.nutrition && summary.nutrition.remaining !== undefined) ? summary.nutrition.remaining : 0;
  if (!isOver) {
    remainingText = "ทานได้อีก " + remainingVal + " kcal";
  } else {
    remainingText = "เกินเป้าหมาย " + Math.abs(remainingVal) + " kcal ⚠️";
  }
  
  var netCal = (summary && summary.nutrition && summary.nutrition.net) || foodData.calories || 0;
  var targetCal = (summary && summary.nutrition && summary.nutrition.target) || 2000;
  var calPercent = Math.round((netCal / targetCal) * 100);
  var progressColor = isOver ? "#EF4444" : "#14B8A6";
  
  var flexMessage = {
    type: "flex",
    altText: "🍽️ บันทึกอาหาร: " + foodData.food_name + " (+" + foodData.calories + " kcal)",
    contents: {
      type: "bubble",
      size: "mega",
      header: {
        type: "box",
        layout: "horizontal",
        paddingBottom: "none",
        contents: [
          {
            type: "box",
            layout: "vertical",
            flex: 1,
            contents: [
              {
                type: "text",
                text: "🍽️ บันทึกอาหารสำเร็จ!",
                weight: "bold",
                size: "sm",
                color: "#0F766E"
              }
            ]
          },
          {
            type: "box",
            layout: "vertical",
            backgroundColor: "#CCFBF1",
            cornerRadius: "md",
            paddingTop: "2px",
            paddingBottom: "2px",
            paddingStart: "8px",
            paddingEnd: "8px",
            contents: [
              {
                type: "text",
                text: mealName,
                size: "xxs",
                color: "#0F766E",
                weight: "bold"
              }
            ]
          }
        ]
      },
      body: {
        type: "box",
        layout: "vertical",
        spacing: "md",
        contents: [
          {
            type: "box",
            layout: "horizontal",
            justifyContent: "space-between",
            alignItems: "center",
            contents: [
              {
                type: "text",
                text: foodData.food_name || "เมนูอาหาร",
                weight: "bold",
                size: "lg",
                color: "#1E293B",
                wrap: true,
                flex: 3
              },
              {
                type: "text",
                text: "+" + foodData.calories + " kcal",
                weight: "bold",
                size: "md",
                color: "#F97316",
                align: "end",
                flex: 2
              }
            ]
          },
          {
            type: "text",
            text: "🌾 ส่วนประกอบ: " + (foodData.ingredients || "ไม่ระบุ"),
            size: "xs",
            color: "#64748B",
            wrap: true
          },
          {
            type: "separator",
            color: "#F1F5F9"
          },
          {
            type: "box",
            layout: "horizontal",
            spacing: "sm",
            contents: [
              {
                type: "box",
                layout: "vertical",
                backgroundColor: "#EFF6FF",
                cornerRadius: "md",
                paddingAll: "8px",
                alignItems: "center",
                flex: 1,
                contents: [
                  { type: "text", text: "โปรตีน", size: "xxs", color: "#3B82F6", weight: "bold" },
                  { type: "text", text: (foodData.protein || 0) + "g", size: "sm", color: "#1E293B", weight: "bold" }
                ]
              },
              {
                type: "box",
                layout: "vertical",
                backgroundColor: "#FEF3C7",
                cornerRadius: "md",
                paddingAll: "8px",
                alignItems: "center",
                flex: 1,
                contents: [
                  { type: "text", text: "คาร์บ", size: "xxs", color: "#D97706", weight: "bold" },
                  { type: "text", text: (foodData.carbs || 0) + "g", size: "sm", color: "#1E293B", weight: "bold" }
                ]
              },
              {
                type: "box",
                layout: "vertical",
                backgroundColor: "#FEE2E2",
                cornerRadius: "md",
                paddingAll: "8px",
                alignItems: "center",
                flex: 1,
                contents: [
                  { type: "text", text: "ไขมัน", size: "xxs", color: "#EF4444", weight: "bold" },
                  { type: "text", text: (foodData.fat || 0) + "g", size: "sm", color: "#1E293B", weight: "bold" }
                ]
              }
            ]
          },
          {
            type: "box",
            layout: "horizontal",
            justifyContent: "space-between",
            contents: [
              { type: "text", text: "น้ำตาล: " + (foodData.sugar || 0) + "g", size: "xxs", color: "#64748B" },
              { type: "text", text: "โซเดียม: " + (foodData.sodium || 0) + "mg", size: "xxs", color: "#64748B" },
              { type: "text", text: "คอเลสเตอรอล: " + (foodData.cholesterol || 0) + "mg", size: "xxs", color: "#64748B" }
            ]
          },
          {
            type: "separator",
            color: "#F1F5F9"
          },
          {
            type: "box",
            layout: "vertical",
            spacing: "xs",
            contents: [
              {
                type: "box",
                layout: "horizontal",
                justifyContent: "space-between",
                contents: [
                  { type: "text", text: "📊 แคลอรีรวมวันนี้", size: "xs", color: "#64748B" },
                  { type: "text", text: netCal + " / " + targetCal + " kcal", size: "xs", weight: "bold", color: "#1E293B" }
                ]
              },
              buildFlexProgressBar(calPercent, progressColor),
              {
                type: "text",
                text: remainingText,
                size: "xxs",
                color: progressColor,
                align: "end",
                weight: "bold"
              }
            ]
          }
        ]
      },
      footer: {
        type: "box",
        layout: "vertical",
        paddingTop: "none",
        contents: [
          {
            type: "button",
            style: "link",
            height: "sm",
            color: "#14B8A6",
            action: {
              type: "uri",
              label: "🔗 ดูแดชบอร์ดสุขภาพ",
              uri: liffUrl
            }
          }
        ]
      }
    }
  };

  var delivered = sendLineMessage(lineUserId, replyToken, flexMessage);
  if (!delivered) {
    Logger.log("sendFlexFoodLog delivery failed or replyToken expired for: " + lineUserId);
  }
}

/**
 * Formats Plain Text Message for Weight Log
 */
function sendFlexWeightLog(lineUserId, weight, summary, replyToken) {
  var liffUrl = getLiffUrl(lineUserId);
  var user = summary ? summary.user : {};
  var startingWeight = (user && user.startingWeight) || weight;
  var currentWeight = (user && user.currentWeight) || weight;
  var targetWeight = (user && user.targetWeight) || 0;
  var progress = startingWeight - currentWeight;
  var remaining = targetWeight > 0 ? (currentWeight - targetWeight) : 0;
  
  var progressText = "";
  if (progress > 0) {
    progressText = "ลดไปได้แล้ว -" + progress.toFixed(1) + " kg";
  } else if (progress < 0) {
    progressText = "น้ำหนักเพิ่มขึ้น +" + Math.abs(progress).toFixed(1) + " kg";
  } else {
    progressText = "น้ำหนักเท่ากับตอนเริ่มโครงการ";
  }
  
  var statusText = "";
  if (targetWeight > 0) {
    if (remaining > 0) {
      statusText = "อีก " + remaining.toFixed(1) + " kg จะถึงเป้าหมาย (" + targetWeight + " kg)";
    } else if (remaining === 0) {
      statusText = "ถึงน้ำหนักเป้าหมายแล้ว! เก่งมาก 🎉";
    } else {
      statusText = "เกินเป้าหมายไปแล้ว " + Math.abs(remaining).toFixed(1) + " kg! 👍";
    }
  } else {
    statusText = "ยังไม่ได้ตั้งเป้าหมายน้ำหนัก";
  }

  var messageText = "⚖️ บันทึกน้ำหนักสำเร็จ!\n\n" +
                    "• น้ำหนักวันนี้: " + weight + " kg\n" +
                    "• สถานะ: " + progressText + "\n\n" +
                    "📊 เป้าหมายการลดน้ำหนัก:\n" +
                    "• เริ่มต้น: " + startingWeight + " kg\n" +
                    "• เป้าหมาย: " + (targetWeight > 0 ? targetWeight + " kg" : "ไม่ระบุ") + "\n" +
                    "• คงเหลือ: " + statusText + "\n\n" +
                    "🔗 ดูประวัติน้ำหนัก:\n" + liffUrl;

  sendLineMessage(lineUserId, replyToken, {
    type: "text",
    text: messageText
  });
}

/** Detail lines for the exercise reply (only what was logged). */
function buildExerciseDetailText_(ex) {
  var lines = [];
  if (ex.distanceKm > 0) lines.push("• ระยะทาง: " + ex.distanceKm + " กม.");
  if (ex.duration > 0) lines.push("• ระยะเวลา: " + ex.duration + " นาที");
  if (ex.distanceKm > 0 && ex.duration > 0 && ex.duration >= 5) {
    var speed = ex.distanceKm / (ex.duration / 60);
    lines.push("• ความเร็วเฉลี่ย: " + speed.toFixed(1) + " กม./ชม.");
  }
  if (ex.sets > 0 && ex.reps > 0) lines.push("• " + ex.sets + " เซ็ต รวม " + ex.reps + " ครั้ง");
  else if (ex.reps > 0) lines.push("• จำนวนครั้ง: " + ex.reps + " ครั้ง");
  if (ex.weightKg > 0) lines.push("• น้ำหนักที่ยก: " + ex.weightKg + " กก.");
  var label = exerciseIntensityLabel(ex.intensity);
  if (label) lines.push("• ความหนัก: " + label);
  if (!lines.length) lines.push("• ระยะเวลา: " + (ex.duration || 0) + " นาที");
  return lines.join("\n") + "\n";
}

/** This week's progress block (WHO 150 min/week + strength days + streak). */
function buildExerciseWeekText_(stats) {
  if (!stats) return "";
  var text = "🎯 สัปดาห์นี้:\n" +
             "• " + stats.weekEquivMinutes + "/" + stats.goalMinutes + " นาที (" + stats.goalPercent + "%)" +
             (stats.goalReached ? " ✅ ถึงเป้าแล้ว" : "") + "\n" +
             "• เวท " + stats.strengthDays + "/" + stats.strengthGoal + " วัน · ออกกำลังกาย " + stats.activeDays + " วัน\n";
  if (stats.streak >= 2) text += "• ต่อเนื่อง " + stats.streak + " วัน 🔥\n";
  return text + "\n";
}

/**
 * Formats Plain Text Message for Exercise Log
 */
function sendFlexExerciseLog(lineUserId, exerciseData, summary, replyToken) {
  var liffUrl = getLiffUrl(lineUserId);
  
  var detailText = buildExerciseDetailText_(exerciseData);
  
  var consumed = (summary && summary.nutrition && summary.nutrition.consumed) || 0;
  var burned = (summary && summary.nutrition && summary.nutrition.burned) || exerciseData.calories || 0;
  var net = (summary && summary.nutrition && summary.nutrition.net) || 0;
  var target = (summary && summary.nutrition && summary.nutrition.target) || 2000;

  var messageText = "🏃 บันทึกการออกกำลังกายสำเร็จ!\n\n" +
                    "• กิจกรรม: " + exerciseData.name + "\n" +
                    detailText +
                    "• เผาผลาญ: -" + exerciseData.calories + " kcal" +
                    (exerciseData.estimatedWeight ? " (ประมาณจากน้ำหนัก 70 กก. บันทึกน้ำหนักเพื่อให้แม่นขึ้น)" : "") + "\n\n" +
                    buildExerciseWeekText_(summary && summary.exerciseStats) +
                    "📊 สรุปพลังงานวันนี้:\n" +
                    "• ทานวันนี้: " + consumed + " kcal\n" +
                    "• เบิร์นออกวันนี้: -" + burned + " kcal\n" +
                    "• แคลอรีสุทธิ (Net): " + net + " / " + target + " kcal\n\n" +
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

  sendLineMessage(lineUserId, replyToken, messages);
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
 * Sends a rich LINE Flex Message for Medical Appointment confirmation with Approve/Cancel buttons
 */
/**
 * Sends a rich LINE Flex Message for Medical Appointment confirmation with Approve/Cancel buttons
 */
function sendFlexAppointmentLog(lineUserId, appointmentData, token, replyToken) {
  var patientName = appointmentData.patient_name || "";
  var hospitalName = appointmentData.hospital_name || "โรงพยาบาล";
  var greeting = "ขอแจ้งให้" + (patientName ? patientName : "คุณ") + "\nทราบคุณมีนัดที่ " + hospitalName + "\nขอให้มาตามนัดด้วยนะคะ";
  var createdAt = appointmentData.created_at || Utilities.formatDate(new Date(), "GMT+7", "yyyy-MM-dd HH:mm น.");

  var flexMessage = {
    type: "flex",
    altText: "🩺 ใบนัดหมายแพทย์: " + hospitalName + " (" + (appointmentData.appointment_date || "") + ")",
    contents: {
      type: "bubble",
      size: "mega",
      header: {
        type: "box",
        layout: "vertical",
        alignItems: "center",
        paddingBottom: "sm",
        contents: [
          {
            type: "box",
            layout: "horizontal",
            alignItems: "center",
            spacing: "xs",
            contents: [
              {
                type: "text",
                text: "🩺 หมอพร้อม",
                weight: "bold",
                size: "lg",
                color: "#00875A"
              },
              {
                type: "box",
                layout: "vertical",
                backgroundColor: "#DCFCE7",
                cornerRadius: "sm",
                paddingStart: "4px",
                paddingEnd: "4px",
                contents: [
                  {
                    type: "text",
                    text: "UPGRADE",
                    size: "xxs",
                    color: "#00875A",
                    weight: "bold"
                  }
                ]
              }
            ]
          },
          {
            type: "text",
            text: "แจ้งเตือนนัดหมาย ถึงวันที่นัด",
            weight: "bold",
            size: "md",
            color: "#1E293B",
            margin: "md",
            align: "center"
          },
          {
            type: "text",
            text: greeting,
            size: "sm",
            color: "#334155",
            align: "center",
            wrap: true,
            margin: "sm"
          }
        ]
      },
      body: {
        type: "box",
        layout: "vertical",
        spacing: "sm",
        contents: [
          {
            type: "separator",
            color: "#E2E8F0"
          },
          {
            type: "box",
            layout: "horizontal",
            margin: "md",
            contents: [
              { type: "text", text: "วันที่ :", size: "sm", color: "#64748B", flex: 2 },
              { type: "text", text: appointmentData.appointment_date || "-", size: "sm", color: "#0F172A", weight: "bold", flex: 5 }
            ]
          },
          {
            type: "box",
            layout: "horizontal",
            contents: [
              { type: "text", text: "เวลา :", size: "sm", color: "#64748B", flex: 2 },
              { type: "text", text: appointmentData.appointment_time || "-", size: "sm", color: "#0F172A", weight: "bold", flex: 5 }
            ]
          },
          {
            type: "box",
            layout: "horizontal",
            contents: [
              { type: "text", text: "ลำดับที่ :", size: "sm", color: "#64748B", flex: 2 },
              { type: "text", text: appointmentData.queue_number || "-", size: "sm", color: "#0F172A", flex: 5 }
            ]
          },
          {
            type: "box",
            layout: "vertical",
            margin: "md",
            spacing: "xs",
            contents: [
              { type: "text", text: "กรุณาเข้ารับบริการที่ :", size: "xs", color: "#64748B" },
              { type: "text", text: appointmentData.department || "-", size: "sm", color: "#0F172A", weight: "bold", wrap: true }
            ]
          },
          {
            type: "box",
            layout: "vertical",
            margin: "sm",
            spacing: "xs",
            contents: [
              { type: "text", text: "หมายเหตุ :", size: "xs", color: "#64748B" },
              { type: "text", text: appointmentData.note || "ไม่มี", size: "xs", color: "#475569", wrap: true }
            ]
          },
          {
            type: "separator",
            color: "#E2E8F0",
            margin: "md"
          },
          {
            type: "text",
            text: "วันที่ : " + createdAt,
            size: "xxs",
            color: "#94A3B8",
            align: "center",
            margin: "sm"
          }
        ]
      },
      footer: {
        type: "box",
        layout: "vertical",
        spacing: "sm",
        contents: [
          {
            type: "button",
            style: "primary",
            color: "#00B900",
            height: "sm",
            action: {
              type: "postback",
              label: "✅ ยืนยันบันทึกนัดหมาย",
              data: "action=approve_appointment&token=" + token,
              displayText: "✅ ยืนยันบันทึกนัดหมาย"
            }
          },
          {
            type: "button",
            style: "secondary",
            height: "sm",
            color: "#EF4444",
            action: {
              type: "postback",
              label: "❌ ยกเลิก",
              data: "action=cancel_appointment&token=" + token,
              displayText: "❌ ยกเลิก"
            }
          }
        ]
      }
    }
  };

  var delivered = sendLineMessage(lineUserId, replyToken, flexMessage);
  if (!delivered) {
    Logger.log("sendFlexAppointmentLog delivery failed or replyToken expired for: " + lineUserId);
  }
}

/**
 * Sends a rich LINE Flex Message for Blood Test scanning results with Approve/Cancel buttons
 */
function sendFlexBloodTestLog(lineUserId, bloodData, token, replyToken) {
  var liffUrl = getLiffUrl(lineUserId);
  
  var flexMessage = {
    type: "flex",
    altText: "🩸 ผลการตรวจเลือด (Lab Report)",
    contents: {
      type: "bubble",
      size: "mega",
      header: {
        type: "box",
        layout: "vertical",
        contents: [
          {
            type: "text",
            text: "🩸 ผลการตรวจเลือดทางห้องปฏิบัติการ",
            weight: "bold",
            size: "sm",
            color: "#DC2626"
          },
          {
            type: "text",
            text: "Laboratory Chemistry Report",
            size: "xxs",
            color: "#94A3B8"
          }
        ]
      },
      body: {
        type: "box",
        layout: "vertical",
        spacing: "sm",
        contents: [
          {
            type: "text",
            text: "ตรวจพบค่าเคมีในเลือด กรุณากดยืนยันเพื่อบันทึกข้อมูล:",
            size: "xs",
            color: "#475569",
            wrap: true
          },
          {
            type: "separator",
            color: "#F1F5F9"
          },
          {
            type: "box",
            layout: "horizontal",
            contents: [
              { type: "text", text: "• น้ำตาลในเลือด (FBS):", size: "xs", color: "#64748B", flex: 4 },
              { type: "text", text: (bloodData.sugar || 0) + " mg/dL", size: "xs", weight: "bold", color: "#1E293B", align: "end", flex: 3 }
            ]
          },
          {
            type: "box",
            layout: "horizontal",
            contents: [
              { type: "text", text: "• คอเลสเตอรอลรวม (TC):", size: "xs", color: "#64748B", flex: 4 },
              { type: "text", text: (bloodData.cholesterol || 0) + " mg/dL", size: "xs", weight: "bold", color: "#1E293B", align: "end", flex: 3 }
            ]
          },
          {
            type: "box",
            layout: "horizontal",
            contents: [
              { type: "text", text: "• ไตรกลีเซอไรด์ (TG):", size: "xs", color: "#64748B", flex: 4 },
              { type: "text", text: (bloodData.triglycerides || 0) + " mg/dL", size: "xs", weight: "bold", color: "#1E293B", align: "end", flex: 3 }
            ]
          },
          {
            type: "box",
            layout: "horizontal",
            contents: [
              { type: "text", text: "• ไขมันดี (HDL):", size: "xs", color: "#64748B", flex: 4 },
              { type: "text", text: (bloodData.hdl || 0) + " mg/dL", size: "xs", weight: "bold", color: "#1E293B", align: "end", flex: 3 }
            ]
          },
          {
            type: "box",
            layout: "horizontal",
            contents: [
              { type: "text", text: "• ไขมันเลว (LDL):", size: "xs", color: "#64748B", flex: 4 },
              { type: "text", text: (bloodData.ldl || 0) + " mg/dL", size: "xs", weight: "bold", color: "#1E293B", align: "end", flex: 3 }
            ]
          },
          {
            type: "box",
            layout: "horizontal",
            contents: [
              { type: "text", text: "• กรดยูริก (Uric Acid):", size: "xs", color: "#64748B", flex: 4 },
              { type: "text", text: (bloodData.uric_acid || 0) + " mg/dL", size: "xs", weight: "bold", color: "#1E293B", align: "end", flex: 3 }
            ]
          },
          {
            type: "box",
            layout: "horizontal",
            contents: [
              { type: "text", text: "• ค่าไต BUN:", size: "xs", color: "#64748B", flex: 4 },
              { type: "text", text: (bloodData.bun || 0) + " mg/dL", size: "xs", weight: "bold", color: "#1E293B", align: "end", flex: 3 }
            ]
          },
          {
            type: "box",
            layout: "horizontal",
            contents: [
              { type: "text", text: "• ค่าไต Creatinine:", size: "xs", color: "#64748B", flex: 4 },
              { type: "text", text: (bloodData.creatinine || 0) + " mg/dL", size: "xs", weight: "bold", color: "#1E293B", align: "end", flex: 3 }
            ]
          }
        ]
      },
      footer: {
        type: "box",
        layout: "vertical",
        spacing: "sm",
        contents: [
          {
            type: "button",
            style: "primary",
            color: "#00B900",
            height: "sm",
            action: {
              type: "postback",
              label: "✅ ยืนยันบันทึกผลเลือด",
              data: "action=approve_blood_test&token=" + token,
              displayText: "✅ ยืนยันบันทึกผลเลือด"
            }
          },
          {
            type: "button",
            style: "secondary",
            height: "sm",
            color: "#EF4444",
            action: {
              type: "postback",
              label: "❌ ยกเลิก",
              data: "action=cancel_blood_test&token=" + token,
              displayText: "❌ ยกเลิก"
            }
          }
        ]
      }
    }
  };

  var delivered = sendLineMessage(lineUserId, replyToken, flexMessage);
  if (!delivered) {
    Logger.log("sendFlexBloodTestLog delivery failed or replyToken expired for: " + lineUserId);
  }
}


var BP_LEVEL_COLORS = {
  ok: "#047857",
  warn: "#92400E",
  high: "#C2410C",
  danger: "#B91C1C",
  none: "#64748B"
};

/** Builds a LIFF/Web App link that opens the Dashboard on a given page. */
function getLiffPageUrl(lineUserId, page) {
  var url = getLiffUrl(lineUserId);
  if (!page || url === "https://access.line.me") return url;
  return url + (url.indexOf("?") >= 0 ? "&" : "?") + "page=" + encodeURIComponent(page);
}

function bpRow_(label, value, valueColor) {
  return {
    type: "box",
    layout: "horizontal",
    contents: [
      { type: "text", text: label, size: "xs", color: "#64748B", flex: 5, wrap: true },
      { type: "text", text: value, size: "xs", weight: "bold", color: valueColor || "#1E293B", align: "end", flex: 4, wrap: true }
    ]
  };
}

/**
 * Flex card sent after a blood pressure reading is saved.
 * @param {Object} reading {systolic, diastolic, pulse, level, label, isCrisis, period}
 * @param {Object} overview result of getBloodPressureOverview() (may be null)
 */
function buildBloodPressureLogFlex(lineUserId, reading, overview) {
  var color = BP_LEVEL_COLORS[reading.level] || BP_LEVEL_COLORS.none;
  var bodyContents = [
    {
      type: "box",
      layout: "baseline",
      spacing: "sm",
      contents: [
        { type: "text", text: reading.systolic + "/" + reading.diastolic, size: "3xl", weight: "bold", color: "#1E293B", flex: 0 },
        { type: "text", text: "mmHg", size: "sm", color: "#64748B", flex: 0 }
      ]
    },
    {
      type: "box",
      layout: "vertical",
      backgroundColor: color + "1F",
      cornerRadius: "md",
      paddingAll: "8px",
      contents: [
        { type: "text", text: reading.label, size: "sm", weight: "bold", color: color, wrap: true }
      ]
    },
    { type: "separator", color: "#F1F5F9", margin: "md" }
  ];

  if (reading.pulse > 0) bodyContents.push(bpRow_("ชีพจร", reading.pulse + " ครั้ง/นาที"));
  bodyContents.push(bpRow_("ช่วงเวลาที่วัด", bloodPressurePeriodLabel(reading.period)));

  var prev = overview && overview.previous;
  if (prev) {
    var dSys = reading.systolic - prev.systolic;
    var dDia = reading.diastolic - prev.diastolic;
    var fmt = function(n) { return (n > 0 ? "↑" : n < 0 ? "↓" : "") + Math.abs(n); };
    bodyContents.push(bpRow_("เทียบครั้งก่อน (" + prev.systolic + "/" + prev.diastolic + ")", fmt(dSys) + " / " + fmt(dDia)));
  }

  var avg = overview && overview.avg7;
  if (avg && avg.count >= 2) {
    bodyContents.push(bpRow_(
      "เฉลี่ย 7 วัน (" + avg.count + " ครั้ง)",
      avg.systolic + "/" + avg.diastolic,
      avg.aboveHomeThreshold ? BP_LEVEL_COLORS.high : BP_LEVEL_COLORS.ok
    ));
    bodyContents.push({
      type: "text",
      text: avg.aboveHomeThreshold
        ? "ค่าเฉลี่ยที่วัดเองที่บ้านสูงกว่าเกณฑ์ 135/85 ควรปรึกษาแพทย์"
        : "ค่าเฉลี่ยที่วัดเองที่บ้านต่ำกว่าเกณฑ์ 135/85",
      size: "xxs",
      color: "#64748B",
      wrap: true
    });
  }

  if (reading.isCrisis) {
    bodyContents.push({
      type: "box",
      layout: "vertical",
      backgroundColor: "#FEE2E2",
      cornerRadius: "md",
      paddingAll: "10px",
      margin: "md",
      contents: [
        { type: "text", text: "⚠️ ความดันสูงมาก", weight: "bold", size: "sm", color: "#B91C1C" },
        {
          type: "text",
          text: "นั่งพัก 5 นาทีแล้ววัดซ้ำ หากยังสูงเกิน 180/110 หรือมีอาการปวดหัวรุนแรง แน่นหน้าอก เหนื่อยหอบ ตามัว แขนขาอ่อนแรง พูดไม่ชัด ให้ไปโรงพยาบาลหรือโทร 1669 ทันที",
          size: "xs",
          color: "#7F1D1D",
          wrap: true
        }
      ]
    });
  }

  return {
    type: "flex",
    altText: "❤️ ความดัน " + reading.systolic + "/" + reading.diastolic + " · " + reading.label,
    contents: {
      type: "bubble",
      size: "mega",
      header: {
        type: "box",
        layout: "vertical",
        contents: [
          { type: "text", text: "❤️ บันทึกความดันโลหิตแล้ว", weight: "bold", size: "sm", color: color },
          { type: "text", text: "เกณฑ์สมาคมความดันโลหิตสูงแห่งประเทศไทย", size: "xxs", color: "#94A3B8" }
        ]
      },
      body: { type: "box", layout: "vertical", spacing: "sm", contents: bodyContents },
      footer: {
        type: "box",
        layout: "vertical",
        contents: [
          {
            type: "button",
            style: "link",
            height: "sm",
            action: { type: "uri", label: "📈 ดูกราฟความดัน", uri: getLiffPageUrl(lineUserId, "health") }
          }
        ]
      }
    }
  };
}

function sendFlexBloodPressureLog(lineUserId, reading, overview, replyToken) {
  return sendLineMessage(lineUserId, replyToken, buildBloodPressureLogFlex(lineUserId, reading, overview));
}

/** Confirmation card for a reading read by AI from a BP monitor photo. */
function buildBloodPressureConfirmFlex(reading, token) {
  var cls = classifyBloodPressure(reading.systolic, reading.diastolic);
  var color = BP_LEVEL_COLORS[cls.level] || BP_LEVEL_COLORS.none;
  var body = [
    { type: "text", text: "AI อ่านค่าจากหน้าจอเครื่องวัดได้ดังนี้ กรุณาตรวจว่าตรงกับเครื่องก่อนยืนยัน", size: "xs", color: "#475569", wrap: true },
    { type: "separator", color: "#F1F5F9" },
    bpRow_("ความดันตัวบน (SYS)", reading.systolic + " mmHg"),
    bpRow_("ความดันตัวล่าง (DIA)", reading.diastolic + " mmHg"),
    bpRow_("ชีพจร (PULSE)", reading.pulse > 0 ? reading.pulse + " ครั้ง/นาที" : "-"),
    bpRow_("ระดับ", cls.label, color),
    { type: "text", text: "ถ้าตัวเลขไม่ถูก ให้กดยกเลิก แล้วพิมพ์เอง เช่น ความดัน 135/85 ชีพจร 72", size: "xxs", color: "#94A3B8", wrap: true }
  ];
  return {
    type: "flex",
    altText: "❤️ ยืนยันค่าความดัน " + reading.systolic + "/" + reading.diastolic,
    contents: {
      type: "bubble",
      size: "mega",
      header: {
        type: "box",
        layout: "vertical",
        contents: [{ type: "text", text: "❤️ ยืนยันค่าความดันจากรูป", weight: "bold", size: "sm", color: color }]
      },
      body: { type: "box", layout: "vertical", spacing: "sm", contents: body },
      footer: {
        type: "box",
        layout: "vertical",
        spacing: "sm",
        contents: [
          {
            type: "button", style: "primary", color: "#00B900", height: "sm",
            action: { type: "postback", label: "✅ ถูกต้อง บันทึก", data: "action=approve_bp&token=" + token, displayText: "✅ ยืนยันบันทึกความดัน" }
          },
          {
            type: "button", style: "secondary", height: "sm",
            action: { type: "postback", label: "❌ ยกเลิก", data: "action=cancel_bp&token=" + token, displayText: "❌ ยกเลิก" }
          }
        ]
      }
    }
  };
}

function sendFlexBloodPressureConfirm(lineUserId, reading, token, replyToken) {
  return sendLineMessage(lineUserId, replyToken, buildBloodPressureConfirmFlex(reading, token));
}
