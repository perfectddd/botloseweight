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
/**
 * Models tried in order. The first entries are replaceable without a code change: set the Script
 * Property GEMINI_MODEL (e.g. "gemini-3.8-flash") and it is tried first. The model that last worked
 * is remembered for 6 hours. If every candidate answers 404 (Google retires models regularly), the
 * models the API key can actually use are discovered with ListModels and the newest stable Flash
 * model is used, so a retired model name no longer takes the whole bot down.
 */
var GEMINI_DEFAULT_MODELS = ["gemini-3.8-flash", "gemini-2.5-flash"];
var GEMINI_MODEL_CACHE_KEY = "gemini_working_model";
var _lastGeminiModel = "";

function geminiCache_() {
  try {
    return CacheService.getScriptCache();
  } catch (e) {
    return null;
  }
}

function geminiCandidateModels_() {
  var list = [];
  function add(name) {
    name = String(name || "").replace(/^models\//, "").trim();
    if (name && list.indexOf(name) < 0) list.push(name);
  }
  try {
    add(PropertiesService.getScriptProperties().getProperty("GEMINI_MODEL"));
  } catch (e) { /* property store unavailable: fall through to the defaults */ }
  var cache = geminiCache_();
  if (cache) {
    try { add(cache.get(GEMINI_MODEL_CACHE_KEY)); } catch (e) { /* ignore cache errors */ }
  }
  GEMINI_DEFAULT_MODELS.forEach(add);
  return list;
}

/** Stable Flash models this API key can call, newest first (e.g. "gemini-3.8-flash"). */
function discoverGeminiModels_(apiKey) {
  var response = UrlFetchApp.fetch("https://generativelanguage.googleapis.com/v1beta/models?pageSize=200&key=" + apiKey, { muteHttpExceptions: true });
  if (response.getResponseCode() !== 200) return [];
  var models = (JSON.parse(response.getContentText()).models || []);
  var found = [];
  models.forEach(function(m) {
    var name = String(m.name || "").replace(/^models\//, "");
    var methods = m.supportedGenerationMethods || [];
    var match = name.match(/^gemini-(\d+(?:\.\d+)?)-flash$/);
    if (match && methods.indexOf("generateContent") >= 0) found.push({ name: name, version: parseFloat(match[1]) });
  });
  found.sort(function(a, b) { return b.version - a.version; });
  return found.map(function(f) { return f.name; });
}

function withoutThinkingConfig_(payload) {
  var copy = JSON.parse(JSON.stringify(payload));
  if (copy.generationConfig) delete copy.generationConfig.thinkingConfig;
  return copy;
}

function callGeminiAPI(payload) {
  var apiKey = getGeminiApiKey();
  if (!apiKey) {
    throw new Error("Gemini API Key is missing. Set GEMINI_API_KEY in script properties.");
  }

  var tried = {};
  var lastError = null;
  var allNotFound = true;
  var fatal = false;

  // Returns the text, or null when this model did not work (lastError says why).
  function attempt(modelName, body) {
    var url = "https://generativelanguage.googleapis.com/v1beta/models/" + modelName + ":generateContent?key=" + apiKey;
    var options = { method: "post", contentType: "application/json", payload: JSON.stringify(body), muteHttpExceptions: true };
    try {
      var response = UrlFetchApp.fetch(url, options);
      var code = response.getResponseCode();
      var text = response.getContentText();
      if (code === 200) {
        var result = JSON.parse(text);
        if (result.candidates && result.candidates.length > 0 &&
            result.candidates[0].content && result.candidates[0].content.parts &&
            result.candidates[0].content.parts.length > 0) {
          _lastGeminiModel = modelName;
          var cache = geminiCache_();
          if (cache) {
            try { cache.put(GEMINI_MODEL_CACHE_KEY, modelName, 21600); } catch (e) { /* ignore cache errors */ }
          }
          return result.candidates[0].content.parts[0].text;
        }
        allNotFound = false;
        lastError = new Error("Gemini API (" + modelName + ") returned no candidates (blocked or empty response)");
        return null;
      }
      Logger.log("Gemini API Error with " + modelName + " (Status " + code + "): " + text);
      lastError = new Error("Gemini API (" + modelName + ") failed with code " + code + ": " + text);
      if (code !== 404) allNotFound = false;
      if (code === 400 && body.generationConfig && body.generationConfig.thinkingConfig) {
        // Newer models reject the old thinkingBudget setting: retry once without it
        return attempt(modelName, withoutThinkingConfig_(body));
      }
      if (code === 401 || code === 403) fatal = true; // bad or restricted API key: other models will not help
    } catch (fetchErr) {
      Logger.log("Fetch error for " + modelName + ": " + fetchErr.message);
      lastError = fetchErr;
      allNotFound = false;
    }
    return null;
  }

  var candidates = geminiCandidateModels_();
  for (var i = 0; i < candidates.length && !fatal; i++) {
    tried[candidates[i]] = true;
    var answer = attempt(candidates[i], payload);
    if (answer !== null) return answer;
  }

  // Every candidate was retired/unknown: ask the API which models this key can use
  if (!fatal && allNotFound) {
    var cache2 = geminiCache_();
    if (cache2) {
      try { cache2.remove(GEMINI_MODEL_CACHE_KEY); } catch (e) { /* ignore cache errors */ }
    }
    var discovered = [];
    try {
      discovered = discoverGeminiModels_(apiKey);
    } catch (listErr) {
      Logger.log("Gemini ListModels failed: " + listErr.message);
    }
    for (var j = 0; j < discovered.length && !fatal; j++) {
      if (tried[discovered[j]]) continue;
      tried[discovered[j]] = true;
      var found = attempt(discovered[j], payload);
      if (found !== null) {
        Logger.log("Gemini model resolved automatically: " + discovered[j] + " (set GEMINI_MODEL to pin it)");
        return found;
      }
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
                          "Analyze the user's input in Thai or English and determine if they are logging food, weight, exercise, or blood pressure.\n" +
                          "- For blood pressure (ความดัน/ความดันโลหิต/BP, e.g. 'ความดันเช้านี้ตัวบน 140 ตัวล่าง 90 ชีพจร 75'): {\"type\": \"blood_pressure\", \"systolic\": number (mmHg, upper value), \"diastolic\": number (mmHg, lower value), \"pulse\": number (beats/min, 0 if not given), \"period\": string ('morning', 'evening', or '' if not stated)}\n" +
                          "Return ONLY a valid JSON object matching one of these structures based on the type:\n" +
                          "- For food: {\"type\": \"food\", \"food_name\": string (in Thai, e.g. 'ข้าวมันไก่ผสมหมูกรอบ'), \"calories\": number (kcal), \"protein\": number (g), \"carbs\": number (g), \"fat\": number (g), \"sugar\": number (g), \"sodium\": number (mg), \"cholesterol\": number (mg), \"phosphorus\": number (mg), \"potassium\": number (mg), \"ingredients\": string (comma-separated list of raw ingredients in Thai, e.g. 'ข้าวหอมมะลิ, อกไก่ต้ม, น้ำมันพืช, กระเทียม, ซีอิ๊วขาว'), \"meal_type\": string ('breakfast', 'lunch', 'dinner', or 'snack')}\n" +
                          "- For weight: {\"type\": \"weight\", \"weight\": number (kg, e.g. 70.5)}\n" +
                          "- For exercise: {\"type\": \"exercise\", \"name\": string (in Thai, e.g. 'วิดพื้น'), \"matched_english_name\": string (the matching standard exercise name in lowercase from the exercises-dataset, e.g. 'push-up', 'squat', 'bench press', 'running', 'walking', 'jumping jack', 'sit-up', 'plank', 'pull-up' if it matches, otherwise empty string), \"duration\": number (minutes, set for cardio/duration-based activities, otherwise 0), \"reps\": number (reps/times, set for weight training/strength/reps-based activities like squats or pushups, otherwise 0), \"calories\": number (kcal burned, estimate if not specified), \"sets\": number (number of sets, 0 if not stated), \"distance_km\": number (km, 0 if not stated), \"weight_kg\": number (weight lifted in kg, 0 if not stated), \"intensity\": string ('light', 'moderate', 'vigorous', or '' if not stated)}\n" +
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
    // Fallback result: marked so callers can tell the AI did not answer (nothing is logged from it)
    return {
      fallback: true,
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
  var systemInstruction = "You are an expert multimodal medical and fitness AI assistant specializing in Thai healthcare documentation and clinical OCR.\n" +
                          "Analyze the uploaded image with high diligence and classify it into ONE of these categories:\n\n" +
                          "1. \"medical_appointment\":\n" +
                          "   - A doctor appointment card or paper slip from any Thai hospital/clinic (ใบนัดตรวจ, ใบนัดพบแพทย์, ใบนัดหมาย, บัตรนัด, ใบสั่งยา/ใบนัด, แบบฟอร์มนัดตรวจ, สลิปนัดหมาย).\n" +
                          "   - A digital appointment screenshot or notification card (such as 'หมอพร้อม' / Mor Prom / หมอพร้อม UPGRADE, hospital LINE official accounts, hospital apps).\n" +
                          "   - CRITICAL: Physical paper slips may be folded, printed on dot-matrix/thermal paper, slightly creased, or photographed with hand/background. Look closely for Thai hospital headers (e.g. 'โรงพยาบาล...', 'รพ....', 'คลินิก...'), appointment dates (e.g. วันที่นัด, วันนัดครั้งต่อไป), times (เวลา), clinics/departments (เช่น แผนกอายุรกรรม, จุดซักประวัติ, ห้องตรวจ, คลินิกเบาหวาน/ไต), queue numbers, or doctor names. Recognize Thai Buddhist Era years (เช่น 2568, 2569, 2570).\n\n" +
                          "2. \"blood_test\":\n" +
                          "   - A medical blood test report, laboratory analysis sheet, clinical chemistry slip, lipid profile, CBC, kidney/liver panel.\n\n" +
                          "3. \"food\":\n" +
                          "   - A photo of any meal, beverage, dish, bakery, snack, dessert, or fruit.\n\n" +
                          "4. \"exercise\":\n" +
                          "   - An image of physical workout, gym exercise, smartwatch fitness tracker summary screen, treadmill/bike console.\n\n" +
                          "5. \"bp_monitor\":\n" +
                          "   - The display of a blood pressure monitor (เครื่องวัดความดัน) showing SYS / DIA / PULSE readings, or a screenshot of a BP app reading.\n" +
                          "   - Read the large digits carefully: SYS (upper, mmHg), DIA (lower, mmHg), PULSE (beats/min). Seven-segment digits are common.\n\n" +
                          "6. \"unsupported\":\n" +
                          "   - Only return unsupported if the image clearly has NO relation to healthcare documents, food, or exercise.\n\n" +
                          "Return ONLY a valid JSON object matching this schema:\n" +
                          "{\n" +
                          "  \"image_type\": \"medical_appointment\" | \"blood_test\" | \"bp_monitor\" | \"food\" | \"exercise\" | \"unsupported\",\n" +
                          "  // If \"bp_monitor\":\n" +
                          "  \"systolic\": number (SYS mmHg), \"diastolic\": number (DIA mmHg), \"pulse\": number (beats/min, 0 if not shown),\n" +
                          "  // If \"medical_appointment\":\n" +
                          "  \"patient_name\": string (e.g. 'คุณฤทธิรงค์ วงษ์สุวรรณ', omit 'ขอแจ้งให้' or 'ชื่อ-สกุล:' prefix, or '' if not found),\n" +
                          "  \"hospital_name\": string (e.g. 'โรงพยาบาลน่าน', 'รพ.น่าน', or clinic name found on document header),\n" +
                          "  \"appointment_date\": string (date as shown in Thai, e.g. '17 กันยายน 2569' or converted from dd/mm/yyyy),\n" +
                          "  \"appointment_time\": string (time as shown, e.g. '08:30 น.'),\n" +
                          "  \"appointment_date_iso\": string (the same date as YYYY-MM-DD in the Gregorian calendar; convert Buddhist years by subtracting 543, e.g. 17 กันยายน 2569 -> 2026-09-17; empty string if unreadable),\n" +
                          "  \"appointment_time_24\": string (the same time as 24-hour HH:mm, empty string if not shown),\n" +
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
                          "  \"units\": object mapping each extracted key to the unit printed on the report, e.g. {\"sugar\": \"mmol/L\", \"creatinine\": \"umol/L\"}. Copy numbers exactly as printed; do NOT convert units yourself.\n" +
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
          text: "Carefully inspect this document or image. Is it a hospital doctor appointment slip (ใบนัดตรวจ/ใบนัดแพทย์/หมอพร้อม), a blood test result sheet, a blood pressure monitor display, a food dish, or workout activity? Extract all relevant parameters into the JSON schema. Return raw JSON."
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
    var cleanedJson = cleanJsonResponse(rawResponse);
    return JSON.parse(cleanedJson);
  } catch (e) {
    Logger.log("Error analyzing image: " + e.message);
    return {
      image_type: "unsupported",
      error: "image_analysis_failed",
      reason: "ไม่สามารถประมวลผลรูปภาพได้: " + e.message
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
    // Only measured labs, each with its Thai-guideline status (unmeasured labs are omitted, not "0")
    var labParts = [];
    var labValues = bloodTest.values || {};
    Object.keys(HEALTH_RULES).forEach(function(key) {
      var raw = labValues[key] !== undefined ? labValues[key] : (key === "uric_acid" ? bloodTest.uricAcid : bloodTest[key]);
      var r = classifyValue(key, raw, { gender: userProfile.gender });
      if (r.level !== "none") labParts.push(r.th + " " + r.value + " " + r.unit + " (" + r.label + ")");
    });
    if (labParts.length) bloodContext = "ตรวจเลือดล่าสุดวันที่ " + bloodTest.date + ": " + labParts.join(", ");
  }

  var bpContext = "ยังไม่มีข้อมูลความดันโลหิต";
  var bp = summaryContext.bloodPressure;
  if (bp && bp.latest) {
    bpContext = "ความดันล่าสุด " + bp.latest.systolic + "/" + bp.latest.diastolic + " mmHg (" + bp.latest.label + ")";
    if (bp.avg7) bpContext += ", เฉลี่ย 7 วัน " + bp.avg7.systolic + "/" + bp.avg7.diastolic + " จาก " + bp.avg7.count + " ครั้ง";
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
                          "Blood Pressure: " + bpContext + "\n" +
                          "Blood Test Results: " + bloodContext + "\n" +
                          "Nutrition limits: " + JSON.stringify(summaryContext.nutrition.targets || {}) + "\n\n" +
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
 * Weekly summary: one or two warm Thai sentences about the coming week.
 * Returns "" when the AI gives nothing usable (the caller falls back to rule-based tips).
 */
function generateWeeklyAdvice(summary) {
  var facts = {
    week: summary.weekLabel,
    weight: summary.weight,
    bloodPressure: summary.bp ? {
      avgHome: summary.bp.avgSystolic + "/" + summary.bp.avgDiastolic,
      level: summary.bp.label,
      readings: summary.bp.count,
      readingsOverHomeThreshold: summary.bp.overCount
    } : null,
    exercise: summary.exercise,
    food: summary.food
  };
  var payload = {
    contents: [{ parts: [{ text: "Weekly data (JSON): " + JSON.stringify(facts) }] }],
    systemInstruction: {
      parts: [{
        text: "You are a friendly Thai health coach writing the closing note of a weekly summary. " +
              "Write 1-2 short Thai sentences (max 220 characters in total): mention one thing that went well and one concrete, small action for next week. " +
              "Never diagnose, never mention medication or doses. If average home blood pressure is at or above 135/85, suggest seeing a doctor. " +
              "Do not invent numbers that are not in the data. Plain text only, no markdown, no emoji."
      }]
    },
    generationConfig: { thinkingConfig: { thinkingBudget: 0 } }
  };
  var text = String(callGeminiAPI(payload) || "").replace(/[*_#`]/g, "").replace(/\s+/g, " ").trim();
  return text.length >= 10 && text.length <= 260 ? text : "";
}
