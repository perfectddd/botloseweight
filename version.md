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
