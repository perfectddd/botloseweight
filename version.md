# Version 80

วันที่บันทึก: 29 ธันวาคม 2026

Deployment ID: `AKfycbyzGCyc6GxgbSWiz1UBNurnaJlKZXZOKfIACuqDW1bpyEzbI229hT7B9MXPtZTPS14Q`

Web App URL: https://script.google.com/macros/s/AKfycbyzGCyc6GxgbSWiz1UBNurnaJlKZXZOKfIACuqDW1bpyEzbI229hT7B9MXPtZTPS14Q/exec

## สิ่งที่ดำเนินการ

- **Phase 1 (IF + Water Tracker):** เพิ่มระบบ Intermittent Fasting (จับเวลาสด, สูตร 14:10 / 16:8 / 18:6 / 20:4 / Custom, แก้เวลาเริ่มย้อนหลัง, Metabolic Stage, แจ้งเตือนเมื่อบันทึกอาหารระหว่างฟาสต์พร้อมปุ่ม Postback จบฟาสต์) และระบบติดตามการดื่มน้ำพร้อมโหมดความปลอดภัยสำหรับผู้มีโรคไต/`eGFR < 60`
- **Phase 2 (Sleep + Medication Checklist):** เพิ่มระบบติดตามการนอน (คำนวณข้ามเที่ยงคืน, คุณภาพ 1–5 ดาว, กราฟ 7 วัน) และเช็กลิสต์ยา/วิตามินรายวัน (UUID `med_id`, soft-delete, ติ๊กกินแล้วได้ทั้ง Dashboard และ LINE)
- **Phase 3 (AI Meal Planner):** เพิ่มระบบให้ AI จัดเมนูอาหารตามแคลอรีที่เหลือ โรคประจำตัว ผลเลือด และช่วง Eating Window ของ IF พร้อมปุ่มบันทึกมื้อในคลิกเดียวและโหมดสำรองที่ปลอดภัยต่อโรคไต
- **Phase 4 (Streaks, Weekly Report & AI Coach):** เพิ่มแถบ Streak 4 หมวด (คุมแคล, IF, น้ำ, ออกกำลังกาย), รายงานสรุปรายสัปดาห์ 7 วันทั้งบน Dashboard และคำสั่ง LINE `"สรุปรายสัปดาห์"`, อัปเดตบริบท AI Coach, และเตรียม `sendScheduledReminders()` (ปิดเป็นค่าเริ่มต้นเพื่อประหยัดโควตา Push)
- **Phase 5 (Snapshot AR Food Scanner):** เพิ่ม [ArFoodScanner.html](ArFoodScanner.html) สแกนภาพอาหารหลายจานพร้อมพิกัด `box_2d` แสดงป้ายแคลอรี AR ลอยบนภาพ เลือกจาน/ปรับสัดส่วน (`0.5x–2x`) และบันทึกแบบ Batch (`logFoodBatch`)
- ตรวจสอบ syntax, GAS global namespace, RPC bindings (62 จุด), HTML scripts และรัน smoke tests ผ่านครบ **21/21** ก่อน push และ deploy
