/**
 * Appointment reminders sent by LINE push (one daily trigger, evening).
 *
 *  - "tomorrow": the day before an appointment (with the preparation note, e.g. fasting)
 *  - "labfollow": the day after an appointment whose note mentions a blood test, if no
 *    blood test result dated on/after that day has been saved yet
 *
 * Each reminder is sent once (its key is stored in ImportLog), uses one push message,
 * and can be switched off per user in the profile. buildAppointmentReminders and
 * buildReminderText are pure; sendAppointmentReminders is the time-driven entry point.
 */

var LAB_NOTE_PATTERN = /เจาะเลือด|ตรวจเลือด|แล็บ|แลป|\blab\b|blood/i;

/**
 * @param {Array} appointments items of getAppointments() ({id, iso, time24, status, hospitalName, ...})
 * @param {Array} bloodTests items of getBloodTestHistory() (testDate: YYYY-MM-DD or "")
 * @return {Array<{key:string, kind:string, appt:Object}>}
 */
function buildAppointmentReminders(appointments, bloodTests, nowMs) {
  var today = apptTodayIndex_(nowMs);
  var reminders = [];
  (appointments || []).forEach(function(a) {
    var status = a.status || "confirmed";
    if (status !== "confirmed") return;
    var iso = a.iso || parseThaiDate(a.appointmentDate || "", nowMs);
    var idx = apptIsoDayIndex(iso);
    if (!isFinite(idx)) return;
    var time24 = a.time24 || parseApptTime(a.appointmentTime || "");
    var appt = {
      id: a.id,
      hospital: a.hospitalName || "",
      department: a.department || "",
      note: a.note || "",
      iso: iso,
      timeLabel: apptTimeLabel_(time24) || a.appointmentTime || "",
      dateLabel: formatThaiDate(iso)
    };
    var base = "reminder|" + (a.id || iso) + "|" + iso;
    if (idx - today === 1) {
      reminders.push({ key: base + "|tomorrow", kind: "tomorrow", appt: appt });
    } else if (idx - today === -1 && LAB_NOTE_PATTERN.test(appt.note + " " + appt.department)) {
      var resultSaved = (bloodTests || []).some(function(t) { return t.testDate && t.testDate >= iso; });
      if (!resultSaved) reminders.push({ key: base + "|labfollow", kind: "labfollow", appt: appt });
    }
  });
  return reminders;
}

function buildReminderText(reminder, links) {
  links = links || {};
  var a = reminder.appt;
  var where = [a.hospital, a.department].filter(Boolean).join(" · ") || "นัดหมาย";
  if (reminder.kind === "tomorrow") {
    var lines = ["📅 พรุ่งนี้มีนัดหมอ", where, "🕘 " + a.dateLabel + (a.timeLabel ? " " + a.timeLabel : "")];
    if (a.note) lines.push("📝 " + a.note);
    lines.push("", "เตรียมตัวให้พร้อม และนำผลเลือด/บันทึกความดันไปให้หมอดูด้วยนะครับ");
    if (links.health) lines.push("ดูตารางนัด: " + links.health);
    return lines.join("\n");
  }
  var follow = ["🩸 เมื่อวานมีนัดตรวจเลือด/แล็บ", where, "", "ถ้าได้ใบผลแล้ว ส่งรูปมาในแชตนี้ หรืออัปโหลดในหน้าสุขภาพ เพื่อบันทึกและดูแนวโน้มได้เลยครับ"];
  if (links.health) follow.push(links.health);
  return follow.join("\n");
}

/** Pushes this user's due reminders (each at most once). Returns how many were sent. */
function sendAppointmentRemindersToUser(lineUserId, nowMs) {
  lineUserId = sanitizeUserId(lineUserId);
  var now = nowMs || Date.now();
  var reminders = buildAppointmentReminders(getAppointments(lineUserId), getBloodTestHistory(lineUserId), now);
  if (!reminders.length) return 0;

  var known = getImportedKeySet(lineUserId);
  var links = { health: getLiffPageUrl(lineUserId, "health") };
  var sentEntries = [];
  reminders.forEach(function(r) {
    if (known[r.key]) return;
    var ok = sendLineMessage(lineUserId, "", { type: "text", text: buildReminderText(r, links) }) === true;
    if (ok) sentEntries.push({ key: r.key, type: "reminder", source: "reminder" });
  });
  if (sentEntries.length) recordImportedKeys(lineUserId, sentEntries);
  return sentEntries.length;
}

/** Time-driven entry point (daily, evening). Skips users who switched reminders off. */
function sendAppointmentReminders() {
  var started = Date.now();
  var users = getSheetDataAsJson("Users");
  var sent = 0;
  for (var i = 0; i < users.length; i++) {
    if (Date.now() - started > 4.5 * 60 * 1000) {
      Logger.log("sendAppointmentReminders: stopping early to stay under the Apps Script time limit");
      break;
    }
    var id = sanitizeUserId(users[i].line_user_id);
    if (!id || id === "unknown") continue;
    if (String(users[i].appointment_reminder || "").toLowerCase() === "off") continue;
    try {
      sent += sendAppointmentRemindersToUser(id);
    } catch (err) {
      Logger.log("Appointment reminder failed for a user: " + err.message);
      logErrorToSheet("appointment_reminder", id, err, "");
    }
  }
  Logger.log("sendAppointmentReminders: sent " + sent);
  return sent;
}

/** Run once from the Apps Script editor: checks every day around 18:00 (Bangkok). */
function setupAppointmentReminderTrigger() {
  removeAppointmentReminderTrigger();
  ScriptApp.newTrigger("sendAppointmentReminders")
    .timeBased()
    .everyDays(1)
    .atHour(18)
    .inTimezone("Asia/Bangkok")
    .create();
  Logger.log("Appointment reminder trigger installed: daily around 18:00 (Asia/Bangkok).");
  return "installed";
}

function removeAppointmentReminderTrigger() {
  var removed = 0;
  ScriptApp.getProjectTriggers().forEach(function(trigger) {
    if (trigger.getHandlerFunction() === "sendAppointmentReminders") {
      ScriptApp.deleteTrigger(trigger);
      removed++;
    }
  });
  return removed;
}
