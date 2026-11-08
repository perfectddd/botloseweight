# Version 57 (ร่าง ยังไม่ได้ deploy)

สถานะ: พัฒนาเสร็จบน branch `phase0-foundation` ยังไม่ได้ `clasp push` ให้กรอก Apps Script Version และ Deployment ID ด้านล่างหลัง deploy จริง

Apps Script Version: _(รอ deploy)_

## สิ่งที่เพิ่ม

- แยก Dashboard เป็นหลายไฟล์ มีเมนู 5 หน้า (หน้าหลัก อาหาร สุขภาพ ออกกำลัง โปรไฟล์) และลิงก์ `?page=`
- ฟอนต์ไทย โหมดมืดตามมือถือ ปุ่มบันทึกด่วน skeleton ตอนโหลด
- ความดันโลหิต: พิมพ์ในแชต ส่งรูปเครื่องวัด หรือกรอกในแดชบอร์ด เกณฑ์ไทย กราฟ ค่าเฉลี่ย 7 วัน และลดเป้าโซเดียมเมื่อค่าเฉลี่ยสูง
- ผลเลือด: เก็บค่าที่ไม่ได้ตรวจเป็นช่องว่าง ประวัติ กราฟแนวโน้ม แก้ไข/ลบย้อนหลัง อัปโหลดรูปในแดชบอร์ด แปลงหน่วย SI สรุปให้หมอ
- ออกกำลังกาย: คำนวณแคลอรีด้วย MET พิมพ์ในแชตได้ เป้า 150 นาที/สัปดาห์ streak กราฟ และสถิติส่วนตัว
- ตารางนัดหมอ: กรอกเอง ถ่ายรูป หรือพิมพ์ในแชต พร้อมเตือนก่อนวันนัด
- สรุปรายสัปดาห์ทางแชต และนำเข้าข้อมูลจาก Health Connect (Android) ผ่าน endpoint `health_import`
- แก้บั๊ก: ยืนยันผลเลือดในแชตเคยบันทึกทุกค่าเป็น 0 และตัวคูณแคลอรีออกกำลังกายไม่ตรงกัน (5 กับ 6 kcal/นาที)
- แก้ Dashboard ค้างที่ skeleton: google.script.run ส่งค่า null กลับมาเมื่อผลลัพธ์มี Date (Sheets แปลงค่าที่พิมพ์ เช่น "12/5" หรือ "09:00" เป็นเซลล์วันที่/เวลา) ตอนนี้ผลลัพธ์ทั้งหมดที่ส่งให้หน้าเว็บผ่านตัวแปลงที่เปลี่ยน Date เป็นข้อความ, หน้าเว็บแจ้งข้อความชัดเจนเมื่อได้ผลลัพธ์ว่าง และข้อความ error ตอนโหลดครั้งแรกไม่ถูก skeleton ซ่อนอีก; เว็บที่ deploy แล้วไม่ลงทะเบียนผู้ใช้จำลองและเซิร์ฟเวอร์สร้างผู้ใช้ใหม่เฉพาะรหัส LINE จริง
- แก้ Gemini: โมเดล gemini-2.0-flash / 1.5-flash ถูก Google เลิกให้บริการ (404) ระบบเลือกโมเดลเองแล้ว (ตั้ง GEMINI_MODEL ได้, ค้นหาโมเดลที่ใช้ได้อัตโนมัติ, ลองใหม่โดยไม่ส่ง thinkingConfig เมื่อโมเดลใหม่ปฏิเสธ), runDiagnostics ไม่รายงาน ✅ มั่ว ๆ อีกต่อไป, และถ้า AI ไม่ตอบ บอทจะไม่บันทึกอาหารค่าเดา 350 kcal แล้วแจ้งผู้ใช้แทน
- รีวิวก่อนปล่อย: เก็บวันที่/เวลานัดและวันที่ตรวจเลือดเป็นข้อความ (กัน Sheets แปลงเป็นเซลล์วันที่/เวลาแล้วเวลาเพี้ยน), ข้อความเรื่องการกินไม่ถูกบันทึกเป็นการออกกำลังกาย, เก็บแคลอรีที่ผู้ใช้พิมพ์เอง, ข้อความความดันที่พูดถึงนัดหมอถูกบันทึกเป็นความดัน

## ที่ต้องทำตอน deploy

- ชีตใหม่/คอลัมน์ใหม่ถูกสร้างอัตโนมัติ: BloodPressureLogs, DailySteps, ImportLog, ExerciseLogs (10 คอลัมน์), Users (weekly_summary, appointment_reminder), Appointments (appointment_iso, time_24)
- Script Properties ใหม่: `HEALTH_IMPORT_TOKEN` (สร้างด้วย `generateHealthImportToken`) และ `HEALTH_IMPORT_USER_ID`
- Trigger ที่ต้องรันเอง: `setupWeeklySummaryTrigger`, `setupAppointmentReminderTrigger`
- รายการตรวจก่อน/หลัง deploy อยู่ใน docs/release-checklist.md

---

# Version 56 (Apps Script Version @67)

วันที่บันทึก: 18 กันยายน 2026

Deployment ID: `AKfycbyzGCyc6GxgbSWiz1UBNurnaJlKZXZOKfIACuqDW1bpyEzbI229hT7B9MXPtZTPS14Q`

Web App URL: https://script.google.com/macros/s/AKfycbyzGCyc6GxgbSWiz1UBNurnaJlKZXZOKfIACuqDW1bpyEzbI229hT7B9MXPtZTPS14Q/exec

## สิ่งที่ดำเนินการ


- ปรับปรุงระบบการส่งข้อความ LINE ให้ใช้ Reply Message เป็นหลัก 100% ฟรี เพื่อรักษาโควตา Push Message รายเดือน
- แก้ไข `sendLineMessage()` ให้ใช้ Reply API เมื่อมี replyToken และปิดการ Fallback ไปยัง Push API โดยอัตโนมัติ เพื่อป้องกันการสูญเสียโควตารายเดือนโดยไม่ตั้งใจ
- ปรับปรุง error handler ใน `doPost(e)` ให้ตอบกลับข้อผิดพลาดผ่าน replyToken แทนการยิง pushMessage โดยตรง
- ตัด fallback `pushMessage` ซ้ำซ้อนใน `sendFlexFoodLog`, `sendFlexAppointmentLog`, และ `sendFlexBloodTestLog`
- เพิ่มชุดทดสอบ `testSendLineMessagePreservesQuota()` ใน smoke tests (ผ่าน 6/6)
- เพิ่มคอนฟิก `.clasp.json` และ `.claspignore` สำหรับการเชื่อมต่อ Apps Script

---

# Version 55


วันที่บันทึก: 15 กรกฎาคม 2026

Deployment ID: `AKfycbyzGCyc6GxgbSWiz1UBNurnaJlKZXZOKfIACuqDW1bpyEzbI229hT7B9MXPtZTPS14Q`

Web App URL: https://script.google.com/macros/s/AKfycbyzGCyc6GxgbSWiz1UBNurnaJlKZXZOKfIACuqDW1bpyEzbI229hT7B9MXPtZTPS14Q/exec

## สิ่งที่ดำเนินการ

- เพิ่มฟิลด์ผลตรวจเลือดสำหรับวันที่ตรวจ แหล่งที่มา ระยะเวลาอดอาหาร HbA1c, eGFR, potassium, phosphorus, AST, ALT และหมายเหตุ
- รองรับการอ่านผลเลือดจากรูปผ่าน AI และกรอก/ตรวจทานผลเลือดด้วยตนเองก่อนบันทึก
- เพิ่มโรคประจำตัว/ภาวะสุขภาพในโปรไฟล์ผู้ใช้
- เพิ่ม nutrition targets ที่คำนวณแบบตรวจสอบได้จากโรคประจำตัวและผลเลือด โดยโรคไต/ค่า potassium/phosphorus ผิดปกติจะอยู่โหมดติดตามและไม่ตั้งข้อจำกัดอัตโนมัติแทนแพทย์
- ปรับ Dashboard ให้โหมด potassium/phosphorus ที่ต้องรอเป้าจากแพทย์ไม่แสดงคำเตือนเกินโควตาอัตโนมัติ
- ส่งข้อมูลผลเลือด โรคประจำตัว และ nutrition limits ให้ AI ใช้ประกอบคำอธิบายอาหารและสุขภาพ
- เพิ่ม migration schema สำหรับ Users และ BloodTests เพื่อรองรับ spreadsheet เดิม
- แก้โหมดคำนวณ calorie target ให้แยก auto/manual และคำนวณใหม่ตามน้ำหนักเมื่ออยู่โหมด auto
- ตรวจสอบ syntax, Dashboard scripts และ smoke tests ผ่าน 5/5 ก่อน deploy
- แก้ Dashboard ไม่ให้เรียก server ด้วย LINE user ID ว่าง และเพิ่ม backend validation ป้องกัน null user crash
- เพิ่มปุ่ม CTA “เพิ่มเมนูทำเอง” ไว้ด้านบนแท็บอาหาร เพื่อให้ค้นหาเมนูสร้างเองได้ง่ายขึ้น
