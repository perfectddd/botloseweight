# Version 82

วันที่บันทึก: 29 ธันวาคม 2026

Deployment ID: `AKfycbyzGCyc6GxgbSWiz1UBNurnaJlKZXZOKfIACuqDW1bpyEzbI229hT7B9MXPtZTPS14Q`

Web App URL: https://script.google.com/macros/s/AKfycbyzGCyc6GxgbSWiz1UBNurnaJlKZXZOKfIACuqDW1bpyEzbI229hT7B9MXPtZTPS14Q/exec

## สิ่งที่ดำเนินการ

- **Phase 1 (IF + Water Tracker):** เพิ่มระบบ Intermittent Fasting (จับเวลาสด, สูตร 14:10 / 16:8 / 18:6 / 20:4 / Custom, แก้เวลาเริ่มย้อนหลัง, Metabolic Stage, แจ้งเตือนเมื่อบันทึกอาหารระหว่างฟาสต์พร้อมปุ่ม Postback จบฟาสต์) และระบบติดตามการดื่มน้ำพร้อมโหมดความปลอดภัยสำหรับผู้มีโรคไต/`eGFR < 60`
- **Phase 2 (Sleep + Medication Checklist):** เพิ่มระบบติดตามการนอน (คำนวณข้ามเที่ยงคืน, คุณภาพ 1–5 ดาว, กราฟ 7 วัน) และเช็กลิสต์ยา/วิตามินรายวัน (UUID `med_id`, soft-delete, ติ๊กกินแล้วได้ทั้ง Dashboard และ LINE)
- **Phase 3 (AI Meal Planner):** เพิ่มระบบให้ AI จัดเมนูอาหารตามแคลอรีที่เหลือ โรคประจำตัว ผลเลือด และช่วง Eating Window ของ IF พร้อมปุ่มบันทึกมื้อในคลิกเดียวและโหมดสำรองที่ปลอดภัยต่อโรคไต
- **Phase 4 (Streaks, Weekly Report & AI Coach):** เพิ่มแถบ Streak 4 หมวด (คุมแคล, IF, น้ำ, ออกกำลังกาย), รายงานสรุปรายสัปดาห์ 7 วันทั้งบน Dashboard และคำสั่ง LINE `"สรุปรายสัปดาห์"`, อัปเดตบริบท AI Coach, และเตรียม `sendScheduledReminders()` (ปิดเป็นค่าเริ่มต้นเพื่อประหยัดโควตา Push)
- **Phase 5 (Snapshot AR Food Scanner):** เพิ่ม [ArFoodScanner.html](ArFoodScanner.html) สแกนภาพอาหารหลายจานพร้อมพิกัด `box_2d` แสดงป้ายแคลอรี AR ลอยบนภาพ เลือกจาน/ปรับสัดส่วน (`0.5x–2x`) และบันทึกแบบ Batch (`logFoodBatch`)
- **Phase 6 (Live Camera AR):** เพิ่ม [ar-live.html](ar-live.html) สำหรับเปิดกล้องหลังส่องสด (Auto-Scan / Manual Scan) พร้อมป้ายแคลอรี AR แบบเรียลไทม์บน GitHub Pages, เพิ่ม route `client_action: "scan_ar"` / `"log_food_batch"` ใน `doPost` ([Code.js](Code.js)), และปุ่ม `🎥 กล้อง AR สด` บน Dashboard
- ปรับปรุง `analyzeFoodImageAR` ใน [Gemini.js](Gemini.js) ให้รองรับภาพหลายจานได้ดีขึ้นและบันทึก error diagnostics ลง `DebugLogs`
- ตรวจสอบ syntax และรัน smoke tests ผ่านครบ **22/22** ก่อน push และ deploy
