/**
 * Gemini AI Integration for LINE Food Tracker
 * Uses Google Apps Script's UrlFetchApp to communicate with the Gemini API.
 */

function getGeminiApiKey() {
  var key = PropertiesService.getScriptProperties().getProperty("GEMINI_API_KEY");
  if (!key) {
    Logger.log("WARNING: GEMINI_API_KEY is not set in Script Properties.");
  }
  return key;
}

/**
 * Utility to clean JSON responses from LLM (removes ```json wrappers)
 */
function cleanJsonResponse(text) {
  var cleaned = text.trim();
  // Remove markdown code blocks if present
  if (cleaned.indexOf("```") === 0) {
    cleaned = cleaned.replace(/^```json\s*/i, "").replace(/```$/, "").trim();
  }
  return cleaned;
}

/**
 * Core API Call to Gemini
 */
function callGeminiAPI(payload, preferredModels) {
  var apiKey = getGeminiApiKey();
  if (!apiKey) {
    throw new Error("Gemini API Key is missing. Set GEMINI_API_KEY in script properties.");
  }
  
  // Use currently supported multimodal models. Keep a stable fallback so a
  // single model retirement does not disable every image-analysis flow.
  var models = preferredModels && preferredModels.length ? preferredModels : ["gemini-3.5-flash-lite", "gemini-2.5-flash-lite", "gemini-2.5-flash"];
  var lastError = null;
  
  for (var i = 0; i < models.length; i++) {
    var modelName = models[i];
    var url = "https://generativelanguage.googleapis.com/v1beta/models/" + modelName + ":generateContent?key=" + apiKey;
    
    var options = {
      method: "post",
      contentType: "application/json",
      payload: JSON.stringify(payload),
      muteHttpExceptions: true
    };
    
    try {
      var response = UrlFetchApp.fetch(url, options);
      var responseCode = response.getResponseCode();
      var responseText = response.getContentText();
      
      if (responseCode === 200) {
        var result = JSON.parse(responseText);
        if (result.candidates && result.candidates.length > 0 && 
            result.candidates[0].content && result.candidates[0].content.parts &&
            result.candidates[0].content.parts.length > 0) {
          Logger.log("Gemini request succeeded with " + modelName);
          return result.candidates[0].content.parts[0].text;
        }
        var finishReason = result.candidates && result.candidates[0] ? result.candidates[0].finishReason : "NO_CANDIDATE";
        Logger.log("Gemini returned no usable content from " + modelName + " (finishReason: " + finishReason + ")");
        lastError = new Error("Gemini returned no usable content (" + finishReason + ")");
      } else {
        Logger.log("Gemini API Error with " + modelName + " (Status " + responseCode + "): " + responseText);
        var apiErrDetail = "";
        try {
          var errObj = JSON.parse(responseText);
          if (errObj && errObj.error && errObj.error.message) {
            apiErrDetail = ": " + errObj.error.message;
          }
        } catch (parseErr) {}
        lastError = new Error("Gemini API (" + modelName + ") failed with code " + responseCode + apiErrDetail);
      }
    } catch (fetchErr) {
      Logger.log("Fetch error for " + modelName + ": " + fetchErr.message);
      lastError = fetchErr;
    }
  }
  
  throw lastError || new Error("All Gemini API model attempts failed.");
}

/**
 * Step 1: Combined analysis of user input (Classifies & Extracts in a SINGLE API call)
 * This prevents LINE webhook timeouts by reducing API roundtrips.
 */
function analyzeUserInput(text) {
  var systemInstruction = "You are a professional health and fitness AI assistant.\n" +
                          "Analyze the user's input in Thai or English and determine if they are logging food, weight, exercise, plain water, intermittent fasting (IF), sleep, or medication/vitamin intake.\n" +
                          "CRITICAL CLASSIFICATION RULES:\n" +
                          "Return ONLY a valid JSON object matching one of these structures based on the type:\n" +
                          "- For food: {\"type\": \"food\", \"food_name\": string (in Thai, e.g. 'ข้าวมันไก่ผสมหมูกรอบ'), \"calories\": number (kcal), \"protein\": number (g), \"carbs\": number (g), \"fat\": number (g), \"sugar\": number (g), \"sodium\": number (mg), \"cholesterol\": number (mg), \"phosphorus\": number (mg), \"potassium\": number (mg), \"ingredients\": string (comma-separated list of raw ingredients in Thai, e.g. 'ข้าวหอมมะลิ, อกไก่ต้ม, น้ำมันพืช, กระเทียม, ซีอิ๊วขาว'), \"meal_type\": string ('breakfast', 'lunch', 'dinner', or 'snack')}\n" +
                          "- For weight: {\"type\": \"weight\", \"weight\": number (kg, e.g. 70.5)}\n" +
                          "- For exercise: {\"type\": \"exercise\", \"name\": string (in Thai, e.g. 'วิดพื้น'), \"matched_english_name\": string (the matching standard exercise name in lowercase from the exercises-dataset, e.g. 'push-up', 'squat', 'bench press', 'running', 'walking', 'jumping jack', 'sit-up', 'plank', 'pull-up' if it matches, otherwise empty string), \"duration\": number (minutes, set for cardio/duration-based activities, otherwise 0), \"reps\": number (reps/times, set for weight training/strength/reps-based activities like squats or pushups, otherwise 0), \"calories\": number (kcal burned, estimate if not specified)}\n" +
                          "" +
                          "- Use \"water\" ONLY for plain water / mineral water / unsweetened drinking water (น้ำเปล่า, น้ำแร่, น้ำดื่ม). Any caloric or sweetened drink (ชานม, กาแฟเย็น, น้ำอัดลม, น้ำผลไม้, นม, เวย์) MUST be classified as \"food\".\n" +
                          "- Use \"fasting\" for starting, ending, cancelling, or checking status of Intermittent Fasting (IF, ฟาสต์, อดอาหาร, เปิดมื้อ, ปิดมื้อ).\n" +
                          "- Use \"sleep\" for logging sleep duration, bedtime/waketime, or sleep quality (นอน, หลับ, ตื่น).\n" +
                          "- Use \"medication\" for taking medicine/vitamins or checking today's medication list (กินยา, ทานยา, กินวิตามิน, เช็กยา).\n" +
                          "- For water: {\"type\": \"water\", \"amount_ml\": number (ml, e.g. 250 per glass, 600 per standard bottle, or exact ml specified), \"note\": string}\n" +
                          "- For fasting: {\"type\": \"fasting\", \"action\": \"start\" | \"end\" | \"status\" | \"cancel\", \"protocol\": string ('14:10', '16:8', '18:6', '20:4', 'custom', or ''), \"target_hours\": number (e.g. 16, or 0 if not stated), \"time_str\": string (24-hour 'HH:mm' if user stated a clock time like '20:00' or '2 ทุ่ม', otherwise ''), \"offset_minutes\": number (minutes ago if user said e.g. '2 ชั่วโมงที่แล้ว' -> 120, otherwise 0)}\n" +
                          "- For sleep: {\"type\": \"sleep\", \"bed_time\": string (24-hour 'HH:mm' if stated, else ''), \"wake_time\": string (24-hour 'HH:mm' if stated, else ''), \"duration_hours\": number (e.g. 7.5, or 0 if bed_time & wake_time given), \"quality\": number (1-5: 5=หลับสนิทมาก, 4=หลับดี, 3=ปกติ, 2=หลับไม่สนิท, 1=แย่มาก), \"note\": string}\n" +
                          "- For medication: {\"type\": \"medication\", \"action\": \"take\" | \"list\", \"med_name\": string (medicine or vitamin name e.g. 'ยาความดัน', 'วิตามินซี', or ''), \"period\": string ('morning' | 'noon' | 'evening' | 'bedtime' | '')}\n" +
                          "Do not include markdown wrappers (```json) or any extra text. Return ONLY the raw JSON.";
                          
  var payload = {
    contents: [{
      parts: [{
        text: text
      }]
    }],
    systemInstruction: {
      parts: [{
        text: systemInstruction
      }]
    },
    generationConfig: {
      responseMimeType: "application/json",
      thinkingConfig: {
        thinkingBudget: 0
      }
    }
  };
  
  try {
    var rawResponse = callGeminiAPI(payload);
    var cleanedJson = cleanJsonResponse(rawResponse);
    return JSON.parse(cleanedJson);
  } catch (e) {
    Logger.log("Failed to analyze user input: " + e.message);
    // Safe fallback as food logging
    return {
      type: "food",
      food_name: text,
      calories: 350,
      protein: 10,
      carbs: 45,
      fat: 12,
      sugar: 5,
      sodium: 400,
      cholesterol: 10,
      phosphorus: 0,
      potassium: 0,
      ingredients: "ไม่ระบุส่วนประกอบ",
      meal_type: "snack"
    };
  }
}

/**
 * Step 2: Analyzes a health image and extracts food, workout, blood-test, or medical appointment details.
 * Supports: food, blood test report, medical appointment slip/app screenshot (e.g. หมอพร้อม), exercise
 */
function parseFoodImage(base64Image, mimeType) {
  function parseAndNormalizeImageResponse(rawResponse) {
    var parsed = JSON.parse(cleanJsonResponse(rawResponse));
    var typeAliases = {
      appointment: "medical_appointment",
      doctor_appointment: "medical_appointment",
      appointment_slip: "medical_appointment",
      bloodtest: "blood_test",
      lab_report: "blood_test",
      laboratory_report: "blood_test",
      packaged_food: "food",
      food_product: "food"
    };
    var imageType = String(parsed.image_type || "").trim().toLowerCase();
    parsed.image_type = typeAliases[imageType] || imageType;
    var allowedTypes = { medical_appointment: true, blood_test: true, food: true, exercise: true, unsupported: true };
    if (!allowedTypes[parsed.image_type]) throw new Error("Gemini returned an unknown image_type");
    return parsed;
  }

  var systemInstruction = "You are an expert multimodal medical and fitness AI assistant specializing in Thai healthcare documentation and clinical OCR.\n" +
                          "Analyze the uploaded image with high diligence and classify it into ONE of these categories:\n\n" +
                          "1. \"medical_appointment\":\n" +
                          "   - A doctor appointment card or paper slip from any Thai hospital/clinic (ใบนัดตรวจ, ใบนัดพบแพทย์, ใบนัดหมาย, บัตรนัด, ใบสั่งยา/ใบนัด, แบบฟอร์มนัดตรวจ, สลิปนัดหมาย).\n" +
                          "   - A digital appointment screenshot or notification card (such as 'หมอพร้อม' / Mor Prom / หมอพร้อม UPGRADE, hospital LINE official accounts, hospital apps).\n" +
                          "   - CRITICAL: Physical paper slips may be folded, printed on dot-matrix/thermal paper, slightly creased, or photographed with hand/background. Look closely for Thai hospital headers (e.g. 'โรงพยาบาล...', 'รพ....', 'คลินิก...'), appointment dates (e.g. วันที่นัด, วันนัดครั้งต่อไป), times (เวลา), clinics/departments (เช่น แผนกอายุรกรรม, จุดซักประวัติ, ห้องตรวจ, คลินิกเบาหวาน/ไต), queue numbers, or doctor names. Recognize Thai Buddhist Era years (เช่น 2568, 2569, 2570).\n\n" +
                          "2. \"blood_test\":\n" +
                          "   - A medical blood test report, laboratory analysis sheet, clinical chemistry slip, lipid profile, CBC, kidney/liver panel.\n\n" +
                          "3. \"food\":\n" +
                          "   - A photo of any meal, cooked dish, food served on a plate or bowl, beverage, bakery, snack, dessert, fruit, ingredient, seasoning, packaged food, food label, or edible product.\n" +
                          "   - If recognizable edible items are visible on a plate, classify as food even when the exact menu name is uncertain.\n\n" +
                          "4. \"exercise\":\n" +
                          "   - An image of physical workout, gym exercise, smartwatch fitness tracker summary screen, treadmill/bike console.\n\n" +
                          "5. \"unsupported\":\n" +
                          "   - Only return unsupported if the image clearly has NO relation to healthcare documents, food, or exercise.\n\n" +
                          "Return ONLY a valid JSON object matching this schema:\n" +
                          "{\n" +
                          "  \"image_type\": \"medical_appointment\" | \"blood_test\" | \"food\" | \"exercise\" | \"unsupported\",\n" +
                          "  // If \"medical_appointment\":\n" +
                          "  \"patient_name\": string (e.g. 'คุณฤทธิรงค์ วงษ์สุวรรณ', omit 'ขอแจ้งให้' or 'ชื่อ-สกุล:' prefix, or '' if not found),\n" +
                          "  \"hospital_name\": string (e.g. 'โรงพยาบาลน่าน', 'รพ.น่าน', or clinic name found on document header),\n" +
                          "  \"appointment_date\": string (date as shown in Thai, e.g. '17 กันยายน 2569' or converted from dd/mm/yyyy),\n" +
                          "  \"appointment_time\": string (time as shown, e.g. '08:30 น.'),\n" +
                          "  \"department\": string (clinic/location/service point/room, e.g. 'จุดซักประวัติโรคไต', 'ห้องตรวจ 3', 'อายุรกรรม'),\n" +
                          "  \"queue_number\": string (queue or slip number if present, otherwise '-'),\n" +
                          "  \"note\": string (instructions/remarks, e.g. 'งดน้ำงดอาหารหลัง 20:00 น., เจาะเลือดก่อนพบแพทย์'),\n" +
                          "  \"created_at\": string (issue or scan timestamp in Thai, e.g. '2026-09-17 06:05 น.'),\n" +
                          "  // If \"food\":\n" +
                          "  \"food_name\": string (in Thai, e.g. 'ข้าวผัดกะเพราไข่ดาว'),\n" +
                          "  \"calories\": number (kcal),\n" +
                          "  \"protein\": number (g),\n" +
                          "  \"carbs\": number (g),\n" +
                          "  \"fat\": number (g),\n" +
                          "  \"sugar\": number (g),\n" +
                          "  \"sodium\": number (mg),\n" +
                          "  \"cholesterol\": number (mg),\n" +
                          "  \"phosphorus\": number (mg),\n" +
                          "  \"potassium\": number (mg),\n" +
                          "  \"ingredients\": string (comma-separated list of raw ingredients in Thai),\n" +
                          "  \"meal_type\": string ('breakfast', 'lunch', 'dinner', or 'snack'),\n" +
                          "  // If \"exercise\":\n" +
                          "  \"name\": string (exercise/activity name in Thai, e.g. 'วิ่งบนลู่'),\n" +
                          "  \"matched_english_name\": string (standard lowercase English exercise name when known, otherwise empty),\n" +
                          "  \"duration\": number (minutes visible in an activity summary; otherwise a conservative estimate),\n" +
                          "  \"reps\": number (only when repetitions are visible or reliably inferable; otherwise 0),\n" +
                          "  \"calories_burned\": number (kcal visible in a summary; otherwise a conservative estimate),\n" +
                          "  // If \"blood_test\":\n" +
                          "  \"sugar\": number (FBS, Fasting Blood Sugar in mg/dL),\n" +
                          "  \"cholesterol\": number (Total Cholesterol in mg/dL),\n" +
                          "  \"triglycerides\": number (Triglycerides in mg/dL),\n" +
                          "  \"hdl\": number (HDL in mg/dL),\n" +
                          "  \"ldl\": number (LDL in mg/dL),\n" +
                          "  \"uric_acid\": number (Uric Acid in mg/dL),\n" +
                          "  \"bun\": number (BUN in mg/dL),\n" +
                          "  \"creatinine\": number (Creatinine in mg/dL),\n" +
                          "  \"test_date\": string (date shown on report, ISO YYYY-MM-DD when possible),\n" +
                          "  \"hba1c\": number (HbA1c in %),\n" +
                          "  \"egfr\": number (eGFR in mL/min/1.73m2),\n" +
                          "  \"potassium\": number (mg/dL or lab unit shown),\n" +
                          "  \"phosphorus\": number (mg/dL or lab unit shown),\n" +
                          "  \"ast\": number (U/L), \"alt\": number (U/L),\n" +
                          "  \"hemoglobin\": number (g/dL), \"wbc\": number, \"platelets\": number,\n" +
                          "  // If \"unsupported\":\n" +
                          "  \"reason\": string (brief explanation in Thai)\n" +
                          "}\n" +
                          "Do not include markdown wrappers (```json). Return ONLY raw JSON.";

  var payload = {
    contents: [{
      parts: [
        {
          inlineData: {
            mimeType: mimeType || "image/jpeg",
            data: base64Image
          }
        },
        {
          text: "Carefully inspect this document or image. Is it a hospital doctor appointment slip (ใบนัดตรวจ/ใบนัดแพทย์/หมอพร้อม), a blood test result sheet, a food dish, or workout activity? Extract all relevant parameters into the JSON schema. Return raw JSON."
        }
      ]
    }],
    systemInstruction: {
      parts: [{
        text: systemInstruction
      }]
    },
    generationConfig: {
      responseMimeType: "application/json"
    }
  };
  
  try {
    var rawResponse = callGeminiAPI(payload);
    var parsed = parseAndNormalizeImageResponse(rawResponse);
    parsed._analysis_pass = 1;
    parsed._analysis_model = "gemini-3.5-flash-lite";
    Logger.log("Image classification pass 1: " + parsed.image_type + "; reason: " + String(parsed.reason || "").substring(0, 200));
    if (parsed.image_type === "unsupported") {
      payload.systemInstruction.parts[0].text =
        "You are a visual classifier. Decide from visible objects and document layout, not from perfect OCR. " +
        "Return one raw JSON object. image_type must be food, medical_appointment, blood_test, exercise, or unsupported. " +
        "Food includes food on a plate, edible products, ingredients, seasoning, and food packages. " +
        "Medical appointments include Thai hospital forms, appointment slips, queue cards, and Mor Prom screens even when text is blurred. " +
        "Blood tests include laboratory forms, result tables, test names, units, and reference ranges. " +
        "Include any fields you can identify plus a short reason.";
      payload.contents[0].parts[1].text =
        "Re-examine the image because the first pass was uncertain. " +
        "Classify it as food if ANY edible item, cooked food, food on a plate, ingredient, seasoning, food package, or nutrition label is visible. " +
        "Classify it as medical_appointment if it resembles a Thai hospital or clinic form, appointment slip, queue card, prescription with a follow-up date, or Mor Prom screenshot, even if some text is blurred. " +
        "Classify it as blood_test if it resembles a laboratory table or contains test names, numeric results, units, or reference ranges. " +
        "Use unsupported only when the image is clearly unrelated to all of these. Return raw JSON using the original schema.";
      // Cross-check with a different multimodal model. Retrying the same model
      // would usually repeat the same false-negative classification.
      var retryParsed = parseAndNormalizeImageResponse(callGeminiAPI(payload, ["gemini-2.5-flash-lite", "gemini-2.5-flash"]));
      retryParsed._analysis_pass = 2;
      retryParsed._analysis_model = "gemini-2.5-flash-lite";
      Logger.log("Image classification pass 2: " + retryParsed.image_type + "; reason: " + String(retryParsed.reason || "").substring(0, 200));
      return retryParsed;
    }
    return parsed;
  } catch (e) {
    Logger.log("Error analyzing image: " + e.message);
    return {
      image_type: "analysis_error",
      error: "image_analysis_failed",
      reason: "Image analysis service failed",
      _analysis_pass: 0,
      _analysis_model: "none"
    };
  }
}

/**
 * Estimates nutrition for a home-made meal from ingredients and seasonings.
 */
function analyzeCustomMeal(menuName, ingredients, seasonings, servings) {
  var servingCount = Math.max(1, parseInt(servings, 10) || 1);
  var systemInstruction = "You are a Thai nutrition assistant. Estimate nutrition PER SERVING for a home-made menu from the exact ingredients, quantities, seasonings, and total serving count supplied by the user. Be conservative, never invent ingredients, and return ONLY valid JSON with this schema: " +
    "{\"food_name\":string,\"calories\":number,\"protein\":number,\"carbs\":number,\"fat\":number,\"sugar\":number,\"sodium\":number,\"cholesterol\":number,\"phosphorus\":number,\"potassium\":number}.";

  var payload = {
    contents: [{
      parts: [{
        text: "Menu: " + menuName + "\nIngredients and quantities: " + ingredients + "\nSeasonings and quantities: " + (seasonings || "none") + "\nTotal servings: " + servingCount
      }]
    }],
    systemInstruction: { parts: [{ text: systemInstruction }] },
    generationConfig: {
      responseMimeType: "application/json",
      thinkingConfig: { thinkingBudget: 0 }
    }
  };

  var rawResponse = callGeminiAPI(payload);
  return JSON.parse(cleanJsonResponse(rawResponse));
}

/**
 * Basic connectivity test function. Can be run from the Apps Script editor console!
 */
function testGeminiConnection() {
  try {
    var result = analyzeUserInput("วันนี้กินส้มตำปูปลาร้าไข่ต้ม");
    Logger.log("Test Result: " + JSON.stringify(result));
    return "Gemini API Connection successful!";
  } catch (e) {
    Logger.log("Connection Test Failed: " + e.message);
    return "Connection Test Failed: " + e.message;
  }
}

/**
 * Uses Gemini API to generate a personalized 5-day workout routine based on the user's profile.
 */
function generateAIWorkoutRoutine(userProfile) {
  var genderTh = userProfile.gender === "male" ? "ชาย" : "หญิง";
  var activityTh = "";
  switch(userProfile.activityLevel) {
    case "sedentary": activityTh = "นั่งทำงานเป็นหลัก ไม่ออกกำลังกาย"; break;
    case "lightly_active": activityTh = "ออกกำลังกายเบา 1-3 วัน/สัปดาห์"; break;
    case "moderately_active": activityTh = "ออกกำลังกายปานกลาง 3-5 วัน/สัปดาห์"; break;
    case "very_active": activityTh = "ออกกำลังกายหนัก 6-7 วัน/สัปดาห์"; break;
    default: activityTh = "นั่งทำงานเป็นหลัก";
  }
  
  var prompt = "โปรดสร้างแผนการออกกำลังกาย 5 วัน (5-Day Workout Split) เพื่อช่วยลดน้ำหนัก โดยออกแบบเป็นรายวัน วันที่ 1 ถึง วันที่ 5 ที่เหมาะสมกับผู้ใช้ที่มีน้ำหนักปัจจุบัน " + userProfile.currentWeight + " กก., เพศ " + genderTh + ", อายุ " + userProfile.age + " ปี, ส่วนสูง " + userProfile.height + " ซม., น้ำหนักเป้าหมาย " + userProfile.targetWeight + " กก., และระดับกิจกรรมประจำวันคือ: " + activityTh + "\n\n" +
               "กติกาในการระบุกิจกรรมย่อย:\n" +
               "1. สำหรับกิจกรรมที่เป็น คาร์ดิโอ (เช่น วิ่ง, เดินเร็ว, ปั่นจักรยาน, ว่ายน้ำ) ให้ระบุระยะเวลาในฟิลด์ duration (นาที) และไม่ต้องใส่ฟิลด์ reps\n" +
               "2. สำหรับกิจกรรมที่เป็น เวทเทรนนิ่ง/บอดี้เวท/ฝึกกล้ามเนื้อ (เช่น วิดพื้น, สควอท, ดัมเบลโรว์) ให้ระบุจำนวนครั้งในฟิลด์ reps (ครั้ง) และไม่ต้องใส่ฟิลด์ duration\n\n" +
               "กติกาสำคัญสำหรับการคำนวณแคลอรี:\n" +
               "ให้คำนวณค่าแคลอรีที่เผาผลาญ (calories) โดยใช้น้ำหนักตัวของผู้ใช้ (" + userProfile.currentWeight + " กก.) เป็นเกณฑ์หลัก อ้างอิงตามระดับความเข้มข้นของกิจกรรม (MET) เสมอ (สำหรับกิจกรรมระบุนาที: Calories = MET x 3.5 x น้ำหนักกิโลกรัม / 200 x ระยะเวลานาที, สำหรับกิจกรรมระบุครั้ง: คำนวณตามสัดส่วนการออกแรงที่สมเหตุสมผล)\n\n" +
               "ส่งผลลัพธ์กลับมาเป็น JSON ตามโครงสร้างนี้เท่านั้น โดยห้ามมีอักษรอื่นปนหรือระบุ Markdown block:\n" +
               "{\n" +
               "  \"program_name\": \"ชื่อแผนออกกำลังกาย 5 วัน (ภาษาไทยสั้นๆ กระชับ เช่น 'แผนสร้างเตาเผาไขมัน 5 วัน')\",\n" +
               "  \"description\": \"เหตุผลและคำแนะนำสั้นๆ ภาพรวมสำหรับแผน 5 วันนี้ (ภาษาไทย 1-2 ประโยค)\",\n" +
               "  \"days\": [\n" +
               "    {\n" +
               "      \"day_number\": 1,\n" +
               "      \"day_title\": \"ชื่อวันแรกย่อย (เช่น 'วันที่ 1: เวทสร้างกล้ามเนื้อส่วนบน')\",\n" +
               "      \"description\": \"คำแนะนำเฉพาะของวันนี้ (ภาษาไทยสั้นๆ)\",\n" +
               "      \"exercises\": [\n" +
               "        {\"name\": \"วิดพื้น (Push-up)\", \"reps\": 12, \"calories\": 15},\n" +
               "        {\"name\": \"แพลงก์เกร็งหน้าท้อง (Plank)\", \"duration\": 3, \"calories\": 15}\n" +
               "      ]\n" +
               "    }\n" +
               "  ]\n" +
               "}";
                
  var systemInstruction = "You are a professional personal trainer and fitness advisor.\n" +
                           "Analyze the user's metrics and return exactly a personalized 5-day workout program in JSON format matching the requested schema.\n" +
                           "Calculate calories burned scientifically using the MET formula based on the user's current weight. Do not guess.\n" +
                           "Return ONLY the raw JSON object. Do not include markdown code block syntax (like ```json) or any conversational text.";
                           
  var payload = {
    contents: [{
      parts: [{
        text: prompt
      }]
    }],
    systemInstruction: {
      parts: [{
        text: systemInstruction
      }]
    },
    generationConfig: {
      responseMimeType: "application/json",
      thinkingConfig: {
        thinkingBudget: 0
      }
    }
  };
  
  try {
    var rawResponse = callGeminiAPI(payload);
    var cleanedJson = cleanJsonResponse(rawResponse);
    return JSON.parse(cleanedJson);
  } catch (e) {
    Logger.log("Error generating AI workout routine: " + e.message);
    // Return a safe fallback workout routine with 5 days
    var weight = userProfile.currentWeight || 70;
    return {
      program_name: "แผนออกกำลังกายลดน้ำหนัก 5 วัน (ระบบทดแทน)",
      description: "แผนออกกำลังกายแบบแบ่งส่วน 5 วันเพื่อลดไขมันและรักษามวลกล้ามเนื้อ",
      days: [
        {
          day_number: 1,
          day_title: "วันที่ 1: กล้ามเนื้อส่วนบนและแกนกลางลำตัว",
          description: "เน้นการสร้างกล้ามเนื้อช่วงอก หลัง และท้องเพื่อเร่งการเบิร์นแคลอรี่",
          exercises: [
            { name: "วิดพื้น (Push-up)", reps: 15, calories: 20 },
            { name: "แพลงก์เกร็งท้อง (Plank)", duration: 3, calories: 15 }
          ]
        },
        {
          day_number: 2,
          day_title: "วันที่ 2: คาร์ดิโอสเตดี้สเตทโซน 2",
          description: "เน้นการออกกำลังกายสม่ำเสมอเพื่อเผาผลาญไขมันสะสม",
          exercises: [
            { name: "วิ่งเหยาะๆ ความเร็วคงที่", duration: 30, calories: Math.round(7 * 3.5 * weight / 200 * 30) }
          ]
        },
        {
          day_number: 3,
          day_title: "วันที่ 3: พักผ่อนและโยคะยืดเหยียด",
          description: "ผ่อนคลายกล้ามเนื้อ ป้องกันการบาดเจ็บ",
          exercises: [
            { name: "โยคะฟื้นฟูร่างกาย", duration: 15, calories: 45 }
          ]
        },
        {
          day_number: 4,
          day_title: "วันที่ 4: กล้ามเนื้อส่วนล่างและขา",
          description: "เน้นสควอทและท่าต้นขาเพื่อพัฒนากล้ามเนื้อมัดใหญ่ในการสลายพลังงาน",
          exercises: [
            { name: "สควอทบอดี้เวท (Squat)", reps: 20, calories: 25 },
            { name: "สะพานโพส (Glute Bridge)", reps: 20, calories: 20 }
          ]
        },
        {
          day_number: 5,
          day_title: "วันที่ 5: คาร์ดิโอความเข้มข้นสูง (HIIT)",
          description: "คาร์ดิโอรอบสั้นสลับหนักเบาเพื่อเร่งอัตราการเผาผลาญระยะยาว",
          exercises: [
            { name: "กระโดดตบ (Jumping Jacks)", duration: 10, calories: Math.round(8 * 3.5 * weight / 200 * 10) }
          ]
        }
      ]
    };
  }
}

/**
 * Step 4: Handles chat message with context of user summary and latest blood test results.
 */
function callGeminiChat(userMessage, chatHistory, summaryContext) {
  var userProfile = summaryContext.user;
  var nutrition = summaryContext.nutrition;
  var bloodTest = summaryContext.bloodTest;
  
  var genderTh = userProfile.gender === "male" ? "ชาย" : "หญิง";
  var activityTh = "";
  switch(userProfile.activityLevel) {
    case "sedentary": activityTh = "นั่งทำงานเป็นหลัก ไม่ออกกำลังกาย"; break;
    case "lightly_active": activityTh = "ออกกำลังกายเบา 1-3 วัน/สัปดาห์"; break;
    case "moderately_active": activityTh = "ออกกำลังกายปานกลาง 3-5 วัน/สัปดาห์"; break;
    case "very_active": activityTh = "ออกกำลังกายหนัก 6-7 วัน/สัปดาห์"; break;
    default: activityTh = "นั่งทำงานเป็นหลัก";
  }
  
  var bloodContext = "ยังไม่มีผลตรวจเลือดในระบบ";
  if (bloodTest) {
    bloodContext = "ตรวจเลือดล่าสุดวันที่ " + bloodTest.date + ": " +
                   "น้ำตาลในเลือด (FBS) " + bloodTest.sugar + " mg/dL, " +
                   "คอเลสเตอรอลรวม " + bloodTest.cholesterol + " mg/dL, " +
                   "ไตรกลีเซอไรด์ " + bloodTest.triglycerides + " mg/dL, " +
                   "HDL " + bloodTest.hdl + " mg/dL, " +
                   "LDL " + bloodTest.ldl + " mg/dL, " +
                   "กรดยูริก " + (bloodTest.uricAcid || bloodTest.uric_acid || 0) + " mg/dL, " +
                   "BUN " + bloodTest.bun + " mg/dL, " +
                   "Creatinine " + bloodTest.creatinine + " mg/dL";
    bloodContext += ", HbA1c " + (bloodTest.hba1c || 0) + "%, eGFR " + (bloodTest.egfr || 0) +
                    ", Potassium " + (bloodTest.potassium || 0) + ", Phosphorus " + (bloodTest.phosphorus || 0);
  }
  
  var systemInstruction = "You are a professional and friendly Thai personal coach, nutritionist, and health consultant. You have access to the user's real-time daily metrics:\n" +
                          "Name: " + userProfile.displayName + "\n" +
                          "Gender: " + genderTh + ", Age: " + userProfile.age + " years, Height: " + userProfile.height + " cm, Current Weight: " + userProfile.currentWeight + " kg, Target Weight: " + userProfile.targetWeight + " kg\n" +
                          "Activity Level: " + activityTh + "\n" +
                          "Daily Calorie Target: " + userProfile.dailyCalorieTarget + " kcal\n" +
                          "Nutrition Today: Consumed: " + nutrition.consumed + " kcal, Burned: " + nutrition.burned + " kcal, Net: " + nutrition.net + " kcal, Remaining: " + nutrition.remaining + " kcal\n" +
                          "Macros Today: Protein: " + nutrition.macros.protein + "g, Carbs: " + nutrition.macros.carbs + "g, Fat: " + nutrition.macros.fat + "g\n" +
                          "Micros Today: Sugar: " + nutrition.micros.sugar + "g, Sodium: " + nutrition.micros.sodium + "mg, Cholesterol: " + nutrition.micros.cholesterol + "mg, Phosphorus: " + (nutrition.micros.phosphorus || 0) + "mg, Potassium: " + (nutrition.micros.potassium || 0) + "mg\n" +
                          "Health conditions: " + (userProfile.healthConditions || "none") + "\n" +
                          "Blood Test Results: " + bloodContext + "\n" +
                          "Nutrition limits: " + JSON.stringify(summaryContext.nutrition.targets || {}) + "\n" +
                          (function() {
                            var extra = [];
                            var f = summaryContext.fasting;
                            if (f && f.active) {
                              extra.push("IF Status: Currently fasting (" + f.active.protocol + ") for " + Math.floor((f.active.elapsedMinutes || 0) / 60) + "h " + ((f.active.elapsedMinutes || 0) % 60) + "m, stage: " + ((f.active.stage && f.active.stage.label) || ""));
                            } else if (f) {
                              extra.push("IF Status: Not fasting (preferred " + (f.preferredProtocol || "16:8") + ", completed " + (f.completed7Days || 0) + " rounds in 7d)");
                            }
                            if (summaryContext.water) {
                              extra.push("Water Today: " + (summaryContext.water.totalMl || 0) + " ml / target " + (summaryContext.water.targetMl || "clinician-directed") + " ml (" + (summaryContext.water.mode || "auto") + ")");
                            }
                            if (summaryContext.sleep) {
                              extra.push("Sleep: Latest " + (summaryContext.sleep.latest ? summaryContext.sleep.latest.durationHours : "-") + "h, 7d avg " + (summaryContext.sleep.avg7Days || "-") + "h (target " + (summaryContext.sleep.targetHours || 7.5) + "h)");
                            }
                            if (summaryContext.medications && summaryContext.medications.totalCount > 0) {
                              var untakenNames = (summaryContext.medications.items || []).filter(function(m) { return !m.taken; }).map(function(m) { return m.medName; });
                              extra.push("Medications Today: " + (summaryContext.medications.takenCount || 0) + "/" + summaryContext.medications.totalCount + (untakenNames.length ? (" (pending: " + untakenNames.join(", ") + ")") : " (all taken)"));
                            }
                            if (summaryContext.streaks) {
                              extra.push("Streaks (days): Calories " + summaryContext.streaks.calories.current + ", IF " + summaryContext.streaks.fasting.current + ", Water " + summaryContext.streaks.water.current + ", Exercise " + summaryContext.streaks.exercise.current);
                            }
                            return extra.length ? (extra.join("\n") + "\n\n") : "\n";
                          })() +
                          "Instructions:\n" +
                          "1. Answer user health/nutrition/fitness questions based on their real metrics listed above.\n" +
                          "2. Proactively warn if their metrics (e.g. sugar, sodium, fat, cholesterol, phosphorus, potassium, or blood test values) are too high/low. For example: if phosphorus is > 800 mg, warn them to limit high-phosphorus foods; if potassium is > 2000 mg, warn them to limit high-potassium foods.\n" +
                          "3. Keep answers concise (1-4 sentences), highly practical, and in friendly Thai. Use health emojis. Be positive and motivating!";
  
  var contents = [];
  
  // Format history for Gemini API
  if (chatHistory && chatHistory.length > 0) {
    for (var i = 0; i < chatHistory.length; i++) {
      contents.push({
        role: chatHistory[i].role === "user" ? "user" : "model",
        parts: [{ text: chatHistory[i].text }]
      });
    }
  }
  
  // Add the new user message
  contents.push({
    role: "user",
    parts: [{ text: userMessage }]
  });
  
  var payload = {
    contents: contents,
    systemInstruction: {
      parts: [{ text: systemInstruction }]
    },
    generationConfig: {
      responseMimeType: "text/plain",
      thinkingConfig: {
        thinkingBudget: 0
      }
    }
  };
  
  try {
    return callGeminiAPI(payload);
  } catch (e) {
    Logger.log("Error in callGeminiChat: " + e.message);
    return "ขออภัยด้วยค่ะ โค้ชบอทไม่สามารถตอบคำถามได้ในขณะนี้ กรุณาลองใหม่อีกครั้งนะคะ";
  }
}

/**
 * Generates a personalized Thai meal plan using remaining daily calories,
 * health conditions, blood test limits, and active IF eating window.
 */
function generateAIMealPlan(summaryContext, preferences) {
  summaryContext = summaryContext || {};
  preferences = preferences || {};

  var user = summaryContext.user || {};
  var nutrition = summaryContext.nutrition || {};
  var macros = nutrition.macros || {};
  var micros = nutrition.micros || {};
  var targets = nutrition.targets || {};
  var bloodTest = summaryContext.bloodTest || null;
  var fasting = summaryContext.fasting || {};
  var activeFast = fasting.active || null;

  var remainingCal = typeof nutrition.remaining === "number" ? nutrition.remaining : 1200;
  var targetCal = nutrition.target || user.dailyCalorieTarget || 1800;
  var scope = preferences.mealScope === "full_day" ? "full_day" : "remaining_today";
  var isOverBudgetToday = scope === "remaining_today" && remainingCal <= 0;
  var budgetCal = scope === "full_day" ? targetCal : (isOverBudgetToday ? 200 : Math.max(200, remainingCal));
  var condLower = String(user.healthConditions || "").toLowerCase();
  var isKidneyGuard = condLower.indexOf("kidney") >= 0 || condLower.indexOf("ไต") >= 0 ||
                      (bloodTest && parseFloat(bloodTest.egfr) > 0 && parseFloat(bloodTest.egfr) < 60) ||
                      targets.potassiumMode === "monitor_clinician_target_required";

  var styleMap = {
    street_food: "อาหารตามสั่ง/ร้านข้าวแกงไทยที่สั่งได้จริง",
    convenience: "อาหารและเครื่องดื่มจากร้านสะดวกซื้อ (เช่น 7-Eleven)",
    homemade: "อาหารทำเองที่บ้าน วัตถุดิบหาง่าย ปรุงน้อย",
    any: "อาหารไทยที่หาซื้อง่ายหรือทำเองได้จริง"
  };
  var styleText = styleMap[preferences.style] || styleMap.any;
  var extraNote = String(preferences.extraNote || "").trim().substring(0, 200);

  var ifContext = activeFast
    ? ("ผู้ใช้กำลังทำ IF สูตร " + (activeFast.protocol || "16:8") + " (ครบเวลาฟาสต์ประมาณ " + (activeFast.targetEndLabel || "-") + ") ควรจัดมื้อแรกหลังเปิดมื้อ (Break-fast) ให้ย่อยง่าย โปรตีนดี ไม่กระตุ้นน้ำตาลแรง")
    : ("ผู้ใช้ไม่ได้กำลังฟาสต์ (สูตรประจำ " + (fasting.preferredProtocol || user.ifProtocol || "16:8") + ")");

  var bloodStr = bloodTest
    ? ("FBS " + (bloodTest.sugar || 0) + ", HbA1c " + (bloodTest.hba1c || 0) + "%, LDL " + (bloodTest.ldl || 0) + ", eGFR " + (bloodTest.egfr || 0) + ", K " + (bloodTest.potassium || 0) + ", P " + (bloodTest.phosphorus || 0))
    : "ไม่มีผลเลือดล่าสุด";

  var prompt = "ช่วยจัดแผนมื้ออาหารภาษาไทยแบบปฏิบัติได้จริง:\n" +
               "- เป้าหมาย: " + (scope === "full_day" ? "จัดเมนูทั้งวัน" : "จัดเฉพาะมื้อที่เหลือของวันนี้") + "\n" +
               "- งบแคลอรีที่แนะนำสำหรับแผนนี้: ประมาณ " + budgetCal + " kcal" + (isOverBudgetToday ? (" (หมายเหตุ: วันนี้ผู้ใช้กินเกินเป้าแล้ว " + Math.abs(remainingCal) + " kcal ให้แนะนำเฉพาะมื้อเบามากไม่เกิน 200 kcal หากหิวจริง หรือแนะนำเริ่ม IF)") : "") + " (เป้าทั้งวัน " + targetCal + " kcal, กินไปแล้ว " + (nutrition.consumed || 0) + " kcal, โปรตีนวันนี้ " + (macros.protein || 0) + "g, โซเดียมวันนี้ " + (micros.sodium || 0) + "mg)\n" +
               "- สไตล์อาหาร: " + styleText + "\n" +
               "- โรคประจำตัว/ภาวะสุขภาพ: " + (user.healthConditions || "ไม่มี") + "\n" +
               "- เพดานสารอาหาร: " + JSON.stringify(targets) + "\n" +
               "- ผลตรวจเลือด: " + bloodStr + "\n" +
               "- สถานะ IF: " + ifContext + "\n" +
               (extraNote ? ("- ความต้องการเพิ่มเติม: " + extraNote + "\n") : "") +
               "\nกติกา:\n" +
               "1. จัด 1-3 มื้อให้พอดีกับงบแคลอรี (" + budgetCal + " kcal) โดยเน้นโปรตีนเพียงพอ คุมน้ำตาลและโซเดียมตามโรคประจำตัว\n" +
               "2. หากมีภาวะโรคไตหรือ eGFR < 60 ให้หลีกเลี่ยงอาหารโพแทสเซียม/ฟอสฟอรัสสูงและโซเดียมจัด\n" +
               "3. ส่งกลับเป็น JSON ดิบเท่านั้น ห้ามใส่ markdown:\n" +
               "{\n" +
               "  \"plan_title\": string,\n" +
               "  \"eating_window_note\": string,\n" +
               "  \"health_note\": string,\n" +
               "  \"meals\": [\n" +
               "    {\n" +
               "      \"meal_type\": \"breakfast\" | \"lunch\" | \"dinner\" | \"snack\",\n" +
               "      \"food_name\": string,\n" +
               "      \"description\": string,\n" +
               "      \"calories\": number,\n" +
               "      \"protein\": number,\n" +
               "      \"carbs\": number,\n" +
               "      \"fat\": number,\n" +
               "      \"sugar\": number,\n" +
               "      \"sodium\": number,\n" +
               "      \"cholesterol\": number,\n" +
               "      \"phosphorus\": number,\n" +
               "      \"potassium\": number,\n" +
               "      \"ingredients\": string\n" +
               "    }\n" +
               "  ]\n" +
               "}";

  var payload = {
    contents: [{ parts: [{ text: prompt }] }],
    systemInstruction: {
      parts: [{
        text: "You are a clinical Thai nutritionist and weight-loss meal planner. Return ONLY valid raw JSON matching the schema."
      }]
    },
    generationConfig: {
      responseMimeType: "application/json",
      thinkingConfig: { thinkingBudget: 0 }
    }
  };

  try {
    var raw = callGeminiAPI(payload);
    var parsed = JSON.parse(cleanJsonResponse(raw));
    var allowedMeals = { breakfast: true, lunch: true, dinner: true, snack: true };
    var cleanMeals = Array.isArray(parsed.meals) ? parsed.meals.map(function(m) {
      return {
        meal_type: allowedMeals[m.meal_type] ? m.meal_type : "lunch",
        food_name: String(m.food_name || "เมนูแนะนำ").trim().substring(0, 120),
        description: String(m.description || "").trim().substring(0, 220),
        calories: Math.max(0, Math.round(Number(m.calories) || 0)),
        protein: Math.max(0, Math.round(Number(m.protein) || 0)),
        carbs: Math.max(0, Math.round(Number(m.carbs) || 0)),
        fat: Math.max(0, Math.round(Number(m.fat) || 0)),
        sugar: Math.max(0, Math.round(Number(m.sugar) || 0)),
        sodium: Math.max(0, Math.round(Number(m.sodium) || 0)),
        cholesterol: Math.max(0, Math.round(Number(m.cholesterol) || 0)),
        phosphorus: Math.max(0, Math.round(Number(m.phosphorus) || 0)),
        potassium: Math.max(0, Math.round(Number(m.potassium) || 0)),
        ingredients: String(m.ingredients || "").trim().substring(0, 300)
      };
    }).filter(function(m) { return m.food_name && m.calories > 0; }) : [];

    if (cleanMeals.length === 0) {
      throw new Error("Empty meal plan returned");
    }

    return {
      plan_title: String(parsed.plan_title || "แผนอาหารแนะนำวันนี้"),
      eating_window_note: String(parsed.eating_window_note || ifContext),
      health_note: String(parsed.health_note || "คุมโซเดียมและน้ำตาลตามเป้าหมายประจำวัน"),
      meals: cleanMeals
    };
  } catch (e) {
    Logger.log("Error in generateAIMealPlan: " + e.message);
    if (isKidneyGuard) {
      return {
        plan_title: "แผนอาหารคุมค่าไต (โหมดสำรอง)",
        eating_window_note: ifContext,
        health_note: "เลี่ยงข้าวกล้อง ถั่ว นม/โยเกิร์ต และเครื่องปรุงรสจัด เพื่อคุมฟอสฟอรัส โพแทสเซียม และโซเดียม (ยึดตามคำแนะนำแพทย์เป็นหลัก)",
        meals: [
          {
            meal_type: "dinner",
            food_name: "ข้าวสวย + ปลานึ่งซีอิ๊วน้อยมาก + กะหล่ำปลีต้ม",
            description: "โปรตีนย่อยง่าย ฟอสฟอรัสและโพแทสเซียมต่ำกว่าธัญพืชไม่ขัดสี",
            calories: Math.min(420, Math.max(220, Math.round(budgetCal))),
            protein: 24,
            carbs: 48,
            fat: 6,
            sugar: 1,
            sodium: 280,
            cholesterol: 55,
            phosphorus: 150,
            potassium: 260,
            ingredients: "ข้าวสวย, เนื้อปลาขาว, กะหล่ำปลีต้ม, ขิงซอย"
          }
        ]
      };
    }
    var firstCal = Math.min(500, Math.max(250, Math.round(budgetCal * 0.6)));
    var snackCal = Math.max(120, Math.round(budgetCal - firstCal));
    return {
      plan_title: "แผนอาหารสมดุล (โหมดสำรอง)",
      eating_window_note: ifContext,
      health_note: "เน้นโปรตีนไขมันต่ำ ลดซอสปรุงรสและน้ำตาล",
      meals: [
        {
          meal_type: "dinner",
          food_name: "ข้าวกล้อง + อกไก่ย่างพริกไทยดำ + ผักลวก",
          description: "ย่อยง่าย โปรตีนสูง คุมโซเดียมได้ง่าย",
          calories: firstCal,
          protein: 35,
          carbs: 45,
          fat: 9,
          sugar: 2,
          sodium: 420,
          cholesterol: 75,
          phosphorus: 230,
          potassium: 410,
          ingredients: "ข้าวกล้อง, อกไก่, พริกไทยดำ, บรอกโคลี, แครอท"
        },
        {
          meal_type: "snack",
          food_name: "โยเกิร์ตธรรมชาติไขมันต่ำ + ถั่วอัลมอนด์เล็กน้อย",
          description: "ของว่างโปรตีนดี ช่วยให้อิ่มนานก่อนปิดช่วงกิน",
          calories: snackCal,
          protein: 10,
          carbs: 14,
          fat: 6,
          sugar: 6,
          sodium: 65,
          cholesterol: 10,
          phosphorus: 140,
          potassium: 190,
          ingredients: "โยเกิร์ตไขมันต่ำ, อัลมอนด์"
        }
      ]
    };
  }
}

/**
 * Normalizes a 2D bounding box [ymin, xmin, ymax, xmax] to 0-1000 integer bounds.
 */
function normalizeArBoundingBox(box) {
  if (!Array.isArray(box) || box.length !== 4) {
    return [200, 200, 800, 800];
  }
  var clamp = function(v) {
    var n = Math.round(Number(v));
    if (!isFinite(n)) return 0;
    return Math.max(0, Math.min(1000, n));
  };
  var ymin = clamp(box[0]);
  var xmin = clamp(box[1]);
  var ymax = clamp(box[2]);
  var xmax = clamp(box[3]);
  if (ymax <= ymin) ymax = Math.min(1000, ymin + 150);
  if (xmax <= xmin) xmax = Math.min(1000, xmin + 150);
  if (ymax <= ymin) ymin = Math.max(0, ymax - 150);
  if (xmax <= xmin) xmin = Math.max(0, xmax - 150);
  return [ymin, xmin, ymax, xmax];
}

/**
 * Analyzes a food photo and returns all detected dishes with 2D bounding boxes (0-1000)
 * and estimated calories/macros for Snapshot AR overlay.
 */
function analyzeFoodImageAR(base64Image, mimeType) {
  if (!base64Image) {
    return { ok: false, error: "empty_image", items: [] };
  }

  var systemInstruction = "You are a Thai nutrition & computer-vision AI.\n" +
                          "Detect ALL visible food dishes, side dishes, snacks, fruits, and caloric beverages in the image.\n" +
                          "For EACH item, provide its 2D bounding box as box_2d: [ymin, xmin, ymax, xmax] normalized to 0-1000.\n" +
                          "Return ONLY raw JSON matching this schema:\n" +
                          "{\n" +
                          "  \"items\": [\n" +
                          "    {\n" +
                          "      \"food_name\": string (in Thai, e.g. 'ข้าวผัดกะเพราไก่'),\n" +
                          "      \"calories\": number (kcal),\n" +
                          "      \"protein\": number (g),\n" +
                          "      \"carbs\": number (g),\n" +
                          "      \"fat\": number (g),\n" +
                          "      \"sugar\": number (g),\n" +
                          "      \"sodium\": number (mg),\n" +
                          "      \"cholesterol\": number (mg),\n" +
                          "      \"phosphorus\": number (mg),\n" +
                          "      \"potassium\": number (mg),\n" +
                          "      \"ingredients\": string (in Thai),\n" +
                          "      \"meal_type\": \"breakfast\" | \"lunch\" | \"dinner\" | \"snack\",\n" +
                          "      \"box_2d\": [number, number, number, number]\n" +
                          "    }\n" +
                          "  ]\n" +
                          "}";

  var payload = {
    contents: [{
      parts: [
        {
          inlineData: {
            mimeType: mimeType || "image/jpeg",
            data: base64Image
          }
        },
        {
          text: "Detect all food items and drinks in this photo with box_2d [ymin, xmin, ymax, xmax] (0-1000) and Thai nutrition estimates. Return raw JSON."
        }
      ]
    }],
    systemInstruction: { parts: [{ text: systemInstruction }] },
    generationConfig: {
      responseMimeType: "application/json"
    }
  };

  try {
    var raw = callGeminiAPI(payload);
    var cleaned = cleanJsonResponse(raw);
    var firstBrace = cleaned.indexOf("{");
    var firstBracket = cleaned.indexOf("[");
    if (firstBracket !== -1 && (firstBrace === -1 || firstBracket < firstBrace)) {
      var lastBracket = cleaned.lastIndexOf("]");
      if (lastBracket > firstBracket) cleaned = cleaned.substring(firstBracket, lastBracket + 1);
    } else if (firstBrace !== -1) {
      var lastBrace = cleaned.lastIndexOf("}");
      if (lastBrace > firstBrace) cleaned = cleaned.substring(firstBrace, lastBrace + 1);
    }
    var parsed = JSON.parse(cleaned);
    var allowedMeals = { breakfast: true, lunch: true, dinner: true, snack: true };
    var rawItems = Array.isArray(parsed) ? parsed : (Array.isArray(parsed.items) ? parsed.items : []);
    var items = rawItems.slice(0, 12).map(function(item) {
      return {
        food_name: String(item.food_name || "").trim().substring(0, 120),
        calories: Math.max(0, Math.round(Number(item.calories) || 0)),
        protein: Math.max(0, Math.round(Number(item.protein) || 0)),
        carbs: Math.max(0, Math.round(Number(item.carbs) || 0)),
        fat: Math.max(0, Math.round(Number(item.fat) || 0)),
        sugar: Math.max(0, Math.round(Number(item.sugar) || 0)),
        sodium: Math.max(0, Math.round(Number(item.sodium) || 0)),
        cholesterol: Math.max(0, Math.round(Number(item.cholesterol) || 0)),
        phosphorus: Math.max(0, Math.round(Number(item.phosphorus) || 0)),
        potassium: Math.max(0, Math.round(Number(item.potassium) || 0)),
        ingredients: String(item.ingredients || "").trim().substring(0, 300),
        meal_type: allowedMeals[item.meal_type] ? item.meal_type : "lunch",
        box_2d: normalizeArBoundingBox(item.box_2d)
      };
    }).filter(function(item) { return item.food_name !== ""; });

    return { ok: true, items: items };
  } catch (e) {
    Logger.log("Error in analyzeFoodImageAR: " + e.message);
    return { ok: false, error: "ar_analysis_failed", detail: String(e.message || e).substring(0, 200), items: [] };
  }
}
