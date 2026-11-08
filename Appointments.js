/**
 * Doctor appointment helpers (pure functions): Thai date/time parsing, input
 * normalisation, chat-text parsing and the upcoming/past schedule.
 *
 * Dates are stored twice in the Appointments sheet: the text as shown on the slip
 * (e.g. "17 กันยายน 2569") for display, and `appointment_iso` (YYYY-MM-DD, Gregorian)
 * for sorting and countdowns. The same functions are injected into the LIFF page by
 * getClientAppointmentScript().
 */

var APPT_MONTHS = [
  { n: 1, names: ["มกราคม", "ม.ค.", "ม.ค", "january", "jan"] },
  { n: 2, names: ["กุมภาพันธ์", "ก.พ.", "ก.พ", "february", "feb"] },
  { n: 3, names: ["มีนาคม", "มี.ค.", "มี.ค", "march", "mar"] },
  { n: 4, names: ["เมษายน", "เม.ย.", "เม.ย", "april", "apr"] },
  { n: 5, names: ["พฤษภาคม", "พ.ค.", "พ.ค", "may"] },
  { n: 6, names: ["มิถุนายน", "มิ.ย.", "มิ.ย", "june", "jun"] },
  { n: 7, names: ["กรกฎาคม", "ก.ค.", "ก.ค", "july", "jul"] },
  { n: 8, names: ["สิงหาคม", "ส.ค.", "ส.ค", "august", "aug"] },
  { n: 9, names: ["กันยายน", "ก.ย.", "ก.ย", "september", "sept", "sep"] },
  { n: 10, names: ["ตุลาคม", "ต.ค.", "ต.ค", "october", "oct"] },
  { n: 11, names: ["พฤศจิกายน", "พ.ย.", "พ.ย", "november", "nov"] },
  { n: 12, names: ["ธันวาคม", "ธ.ค.", "ธ.ค", "december", "dec"] }
];

var APPT_MONTH_SHORT_TH = ["ม.ค.", "ก.พ.", "มี.ค.", "เม.ย.", "พ.ค.", "มิ.ย.", "ก.ค.", "ส.ค.", "ก.ย.", "ต.ค.", "พ.ย.", "ธ.ค."];
var APPT_WEEKDAY_SHORT_TH = ["อา.", "จ.", "อ.", "พ.", "พฤ.", "ศ.", "ส."];
var APPT_STATUSES = ["confirmed", "done", "cancelled"];

function apptEscapeRegex_(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, function(c) { return "\\" + c; });
}

function apptThaiDigits_(s) {
  return String(s || "").replace(/[๐-๙]/g, function(d) { return String(d.charCodeAt(0) - 0x0E50); });
}

/** Gregorian year from a Buddhist-era or 2-digit year; 0 when implausible. */
function apptYear_(raw) {
  var y = parseInt(raw, 10);
  if (!isFinite(y)) return 0;
  if (y < 100) y = y >= 40 ? 2500 + y - 543 : 2000 + y;
  else if (y > 2400) y -= 543;
  return y >= 1990 && y <= 2200 ? y : 0;
}

function apptIsoFromParts_(y, m, d) {
  if (!y || m < 1 || m > 12 || d < 1 || d > 31) return "";
  var date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return "";
  return y + "-" + (m < 10 ? "0" : "") + m + "-" + (d < 10 ? "0" : "") + d;
}

/** Day number (days since epoch) of an ISO date; NaN when invalid. */
function apptIsoDayIndex(iso) {
  var m = String(iso || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return NaN;
  return Math.floor(Date.UTC(+m[1], +m[2] - 1, +m[3]) / 86400000);
}

function apptDayIndexToIso_(dayIndex) {
  var d = new Date(dayIndex * 86400000);
  return apptIsoFromParts_(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
}

function apptTodayIndex_(nowMs) {
  return Math.floor(((nowMs || Date.now()) + 7 * 3600000) / 86400000);
}

/**
 * Parses a date written on a Thai slip or typed in chat into Gregorian YYYY-MM-DD.
 * Handles "17 กันยายน 2569", "17 ก.ย. 69", "17/09/2569", "2026-09-17", "พรุ่งนี้".
 * Without a year the next occurrence on or after today is used.
 * @return {string} ISO date or ""
 */
function parseThaiDate(text, nowMs) {
  var s = apptThaiDigits_(text).toLowerCase().trim();
  if (!s) return "";
  var today = apptTodayIndex_(nowMs);
  var m;

  if ((m = s.match(/(\d{4})-(\d{1,2})-(\d{1,2})/))) {
    var iso = apptIsoFromParts_(apptYear_(m[1]), +m[2], +m[3]);
    if (iso) return iso;
  }
  if ((m = s.match(/(\d{1,2})\s*[\/.-]\s*(\d{1,2})\s*[\/.-]\s*(\d{2,4})/))) {
    var iso2 = apptIsoFromParts_(apptYear_(m[3]), +m[2], +m[1]);
    if (iso2) return iso2;
  }

  var names = [];
  APPT_MONTHS.forEach(function(month) {
    month.names.forEach(function(name) { names.push({ name: name, n: month.n }); });
  });
  names.sort(function(a, b) { return b.name.length - a.name.length; });
  var alternatives = names.map(function(x) { return apptEscapeRegex_(x.name); }).join("|");
  var re = new RegExp("(\\d{1,2})\\s*(?:เดือน)?\\s*(" + alternatives + ")\\s*(?:พ\\.ศ\\.?\\s*)?(\\d{2,4})?");
  if ((m = s.match(re))) {
    var monthNumber = 0;
    names.forEach(function(x) { if (x.name === m[2]) monthNumber = x.n; });
    var day = +m[1];
    if (m[3]) {
      var iso3 = apptIsoFromParts_(apptYear_(m[3]), monthNumber, day);
      if (iso3) return iso3;
    } else {
      var thisYear = new Date((today * 86400000)).getUTCFullYear();
      var candidate = apptIsoFromParts_(thisYear, monthNumber, day);
      if (candidate && apptIsoDayIndex(candidate) < today - 30) candidate = apptIsoFromParts_(thisYear + 1, monthNumber, day);
      if (candidate) return candidate;
    }
  }

  if (/มะรืน/.test(s)) return apptDayIndexToIso_(today + 2);
  if (/พรุ่งนี้/.test(s)) return apptDayIndexToIso_(today + 1);
  if (/วันนี้/.test(s)) return apptDayIndexToIso_(today);
  return "";
}

/**
 * Parses a time such as "08:30 น.", "8.30", "9 โมง", "9 โมงครึ่ง", "บ่าย 2", "เที่ยง" into "HH:mm".
 * Ambiguous forms (e.g. a bare "2 โมง") return "".
 */
function parseApptTime(text) {
  var s = apptThaiDigits_(text).toLowerCase().trim();
  if (!s) return "";
  var m;
  function fmt(h, min) {
    return h >= 0 && h < 24 && min >= 0 && min < 60 ? (h < 10 ? "0" : "") + h + ":" + (min < 10 ? "0" : "") + min : "";
  }
  if ((m = s.match(/(\d{1,2})\s*[:.]\s*(\d{2})/))) return fmt(+m[1], +m[2]);
  if (/เที่ยง/.test(s)) return "12:00";
  if ((m = s.match(/บ่าย\s*(\d{1,2})\s*(?:โมง)?\s*(ครึ่ง)?/)) && +m[1] >= 1 && +m[1] <= 6) return fmt(12 + +m[1], m[2] ? 30 : 0);
  if ((m = s.match(/(\d{1,2})\s*โมง\s*(เช้า|เย็น)?\s*(ครึ่ง)?/))) {
    var h = +m[1];
    if (m[2] === "เย็น" && h >= 4 && h <= 6) return fmt(12 + h, m[3] ? 30 : 0);
    if ((m[2] === "เช้า" && h >= 1 && h <= 11) || (!m[2] && h >= 7 && h <= 11)) return fmt(h, m[3] ? 30 : 0);
  }
  return "";
}

function apptTimeLabel_(time24) {
  return time24 ? time24 + " น." : "";
}

/** "จ. 15 ธ.ค. 2569" from an ISO date. */
function formatThaiDate(iso, withWeekday) {
  var idx = apptIsoDayIndex(iso);
  if (!isFinite(idx)) return "";
  var d = new Date(idx * 86400000);
  var text = d.getUTCDate() + " " + APPT_MONTH_SHORT_TH[d.getUTCMonth()] + " " + (d.getUTCFullYear() + 543);
  return withWeekday === false ? text : APPT_WEEKDAY_SHORT_TH[d.getUTCDay()] + " " + text;
}

/**
 * Validates an appointment from the form, the OCR or the chat and fills the derived fields.
 * raw: {hospital_name, patient_name, appointment_date, appointment_date_iso, appointment_time,
 *       appointment_time_24, department, queue_number, note}
 * @return {{ok:boolean, appt?:Object, reason?:string}}
 */
function normalizeAppointmentInput(raw, nowMs) {
  raw = raw || {};
  var iso = parseThaiDate(raw.appointment_date_iso || raw.appointment_iso || "", nowMs) || parseThaiDate(raw.appointment_date || "", nowMs);
  if (!iso) return { ok: false, reason: "ระบุวันที่นัดไม่ถูกต้อง เช่น 15 ธ.ค. 2569" };
  var today = apptTodayIndex_(nowMs);
  var idx = apptIsoDayIndex(iso);
  if (idx > today + 365 * 3) return { ok: false, reason: "วันนัดไกลเกิน 3 ปี กรุณาตรวจวันที่อีกครั้ง" };
  if (idx < today - 365 * 3) return { ok: false, reason: "วันนัดเก่าเกิน 3 ปี กรุณาตรวจวันที่อีกครั้ง" };

  var time24 = parseApptTime(raw.appointment_time_24 || raw.time_24 || "") || parseApptTime(raw.appointment_time || "");
  function clean(v, max) { return String(v === undefined || v === null ? "" : v).replace(/\s+/g, " ").trim().substring(0, max); }
  var status = APPT_STATUSES.indexOf(raw.status) >= 0 ? raw.status : "confirmed";
  return {
    ok: true,
    appt: {
      hospital_name: clean(raw.hospital_name, 120),
      patient_name: clean(raw.patient_name, 120),
      department: clean(raw.department, 120),
      queue_number: clean(raw.queue_number, 30) || "-",
      note: clean(raw.note, 500),
      appointment_iso: iso,
      appointment_date: formatThaiDate(iso, false),
      time_24: time24,
      appointment_time: apptTimeLabel_(time24) || clean(raw.appointment_time, 30),
      status: status
    }
  };
}

/**
 * Recognises a chat message that books an appointment: "นัดหมอ 15 ธ.ค. 69 เวลา 9:00 โรงพยาบาลน่าน แผนกอายุรกรรม".
 * @return {null|{needDate:true}|{needDate:false, appt:Object}}
 */
function parseAppointmentText(text, nowMs) {
  var s = apptThaiDigits_(text).trim();
  if (!s || s.length > 200) return null;
  if (!/นัด\s*(หมอ|ตรวจ|พบแพทย์|แพทย์|เจาะเลือด|รพ)|appointment/i.test(s)) return null;

  var iso = parseThaiDate(s, nowMs);
  if (!iso) {
    // "เมื่อวานนัดหมอแล้วความดัน 150/95" logs blood pressure; let that parser have it
    if (typeof parseBloodPressureText === "function" && parseBloodPressureText(s)) return null;
    return { needDate: true };
  }
  var time24 = parseApptTime(s);

  var hospital = "";
  var h = s.match(/(โรงพยาบาล|รพ\.?|คลินิก)\s*([^\s,]+)/);
  if (h) hospital = (h[1].indexOf("รพ") === 0 ? "โรงพยาบาล" : h[1]) + h[2];
  var department = "";
  var d = s.match(/แผนก\s*([^\s,]+)/);
  if (d) department = d[1];
  var note = "";
  var n = s.match(/(?:งดน้ำ[^,]*|งดอาหาร[^,]*|เจาะเลือด[^,]*)/);
  if (n) note = n[0].trim();

  var norm = normalizeAppointmentInput({
    hospital_name: hospital, department: department, note: note,
    appointment_date_iso: iso, appointment_time_24: time24
  }, nowMs);
  return norm.ok ? { needDate: false, appt: norm.appt } : { needDate: true };
}

/**
 * Builds the schedule shown on the Dashboard.
 * Each input item: {id, hospitalName, patientName, department, queueNumber, note, status,
 *                   appointmentDate (text), appointmentTime (text), iso?, time24?}
 */
function buildAppointmentSchedule(list, nowMs) {
  var today = apptTodayIndex_(nowMs);
  var upcoming = [];
  var past = [];
  var cancelled = 0;
  var unknown = [];

  (list || []).forEach(function(a) {
    var iso = a.iso || parseThaiDate(a.appointmentDate || "", nowMs);
    var time24 = a.time24 || parseApptTime(a.appointmentTime || "");
    var status = APPT_STATUSES.indexOf(a.status) >= 0 ? a.status : "confirmed";
    var idx = apptIsoDayIndex(iso);
    var item = {
      id: a.id,
      hospital: a.hospitalName || "",
      patient: a.patientName || "",
      department: a.department || "",
      queue: a.queueNumber && a.queueNumber !== "-" ? a.queueNumber : "",
      note: a.note || "",
      status: status,
      iso: iso || "",
      time24: time24,
      timeLabel: apptTimeLabel_(time24) || a.appointmentTime || "",
      dateLabel: iso ? formatThaiDate(iso) : (a.appointmentDate || "ไม่ทราบวันที่"),
      daysUntil: isFinite(idx) ? idx - today : null
    };
    if (status === "cancelled") {
      cancelled++;
      return;
    }
    if (!isFinite(idx)) {
      unknown.push(item);
      return;
    }
    var isPast = idx < today || status === "done";
    item.urgency = isPast ? "past" : idx === today ? "today" : idx <= today + 3 ? "soon" : idx <= today + 7 ? "week" : "later";
    item.canMarkDone = !isPast;
    item.overdue = idx < today && status !== "done";
    (isPast ? past : upcoming).push(item);
  });

  function byDateTime(a, b) {
    return a.iso < b.iso ? -1 : a.iso > b.iso ? 1 : (a.time24 || "") < (b.time24 || "") ? -1 : (a.time24 || "") > (b.time24 || "") ? 1 : 0;
  }
  upcoming.sort(byDateTime);
  past.sort(function(a, b) { return -byDateTime(a, b); });
  return {
    hasAny: upcoming.length + past.length + unknown.length > 0,
    next: upcoming.length ? upcoming[0] : null,
    upcoming: upcoming,
    past: past.slice(0, 15),
    unknown: unknown,
    cancelledCount: cancelled
  };
}

/** "วันนี้", "พรุ่งนี้", "อีก 5 วัน" */
function appointmentCountdownLabel(daysUntil) {
  if (daysUntil === null || daysUntil === undefined) return "";
  if (daysUntil === 0) return "วันนี้";
  if (daysUntil === 1) return "พรุ่งนี้";
  if (daysUntil > 1) return "อีก " + daysUntil + " วัน";
  return "ผ่านมา " + Math.abs(daysUntil) + " วัน";
}

/** JavaScript injected into Dashboard.html so the client reuses these exact functions. */
function getClientAppointmentScript() {
  return [
    "var APPT_MONTHS = " + JSON.stringify(APPT_MONTHS) + ";",
    "var APPT_MONTH_SHORT_TH = " + JSON.stringify(APPT_MONTH_SHORT_TH) + ";",
    "var APPT_WEEKDAY_SHORT_TH = " + JSON.stringify(APPT_WEEKDAY_SHORT_TH) + ";",
    "var APPT_STATUSES = " + JSON.stringify(APPT_STATUSES) + ";",
    apptEscapeRegex_.toString(),
    apptThaiDigits_.toString(),
    apptYear_.toString(),
    apptIsoFromParts_.toString(),
    apptIsoDayIndex.toString(),
    apptDayIndexToIso_.toString(),
    apptTodayIndex_.toString(),
    parseThaiDate.toString(),
    parseApptTime.toString(),
    apptTimeLabel_.toString(),
    formatThaiDate.toString(),
    normalizeAppointmentInput.toString(),
    buildAppointmentSchedule.toString(),
    appointmentCountdownLabel.toString()
  ].join("\n");
}
