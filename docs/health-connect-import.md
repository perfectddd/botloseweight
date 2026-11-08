# ตั้งค่า: สรุปรายสัปดาห์ + นำเข้าข้อมูลจากมือถือ Android

เอกสารนี้ใช้กับเฟส 5 ทำครั้งเดียวหลัง `clasp push` และ deploy เวอร์ชันใหม่

## 1. สรุปรายสัปดาห์ทาง LINE

บอทส่งการ์ดสรุป (น้ำหนัก ความดัน ออกกำลังกาย อาหาร + คำแนะนำ) ทุกวันอาทิตย์ราว 20:00 เวลาไทย

1. เปิดโปรเจกต์ใน Apps Script เลือกฟังก์ชัน `setupWeeklySummaryTrigger` แล้วกด Run (ต้องกดอนุญาตสิทธิ์เพิ่มสำหรับตัวตั้งเวลาในครั้งแรก)
2. เมนู Triggers (รูปนาฬิกา) ควรเห็น `sendWeeklySummaries` ตั้งเวลาทุกวันอาทิตย์
3. ทดสอบ: ในแอป เปิดหน้า **โปรไฟล์** แล้วกด "ส่งสรุปสัปดาห์นี้ให้ฉันตอนนี้"
4. ปิดการส่งได้ที่สวิตช์ "สรุปรายสัปดาห์ทาง LINE" ในหน้าโปรไฟล์ หรือรัน `removeWeeklySummaryTrigger` เพื่อหยุดทั้งระบบ

หมายเหตุ
- ใช้โควตา Push ของ LINE ประมาณ 4-5 ข้อความต่อเดือนต่อคน สัปดาห์ที่ไม่มีข้อมูลเลยจะไม่ส่ง
- ตัวตั้งเวลาของ Apps Script ส่งตรงเวลาไม่เป๊ะ อาจคลาดเคลื่อนได้ประมาณ 1 ชั่วโมง
- คำแนะนำท้ายการ์ดมาจาก Gemini ถ้า AI ใช้ไม่ได้จะใช้ข้อความสำเร็จรูปแทน

## 2. นำเข้าข้อมูลจาก Health Connect (Android)

Google Fit API กำลังถูกยกเลิก และ Health Connect อ่านได้จากบนมือถือเท่านั้น จึงให้มือถือเป็นฝ่าย **ส่ง** ข้อมูลเข้ามา

```
นาฬิกา / แอปเครื่องวัด → Health Connect → แอปตัวกลาง → Web App URL (/exec) → Google Sheets
```

### 2.1 ตั้งค่าฝั่ง Apps Script

1. รันฟังก์ชัน `generateHealthImportToken` แล้วเปิด **Execution log** เพื่อคัดลอก `HEALTH_IMPORT_TOKEN` (เก็บเป็นความลับ ใครมี token นี้ก็เขียนข้อมูลเข้าบัญชีคุณได้)
2. ที่ Project Settings > Script Properties เพิ่ม `HEALTH_IMPORT_USER_ID` = LINE user ID ของคุณ (ขึ้นต้นด้วย `U`) หรือจะส่ง `user_id` ในทุกคำขอก็ได้
3. ผู้ใช้ต้องเคยคุยกับบอทแล้ว (มีแถวในชีต Users) ระบบจะไม่สร้างผู้ใช้ใหม่จากการนำเข้า
4. ใช้ Web App URL ที่ลงท้ายด้วย `/exec` (เดียวกับ webhook ของ LINE)

### 2.2 รูปแบบข้อมูล

ส่ง `POST` ที่ `Content-Type: application/json` (สูงสุด 500 รายการต่อครั้ง)

```json
{
  "action": "health_import",
  "token": "<HEALTH_IMPORT_TOKEN>",
  "source": "health_connect",
  "items": [
    { "type": "steps", "start": "2026-11-08T00:00:00+07:00", "value": 8421 },
    { "type": "exercise", "start": "2026-11-08T07:00:00+07:00", "end": "2026-11-08T07:30:00+07:00",
      "exercise_type": 56, "distance_km": 5.0, "calories": 320, "avg_heart_rate": 148, "id": "session-123" },
    { "type": "blood_pressure", "start": "2026-11-08T08:00:00+07:00", "systolic": 128, "diastolic": 82, "pulse": 70, "id": "bp-456" },
    { "type": "weight", "start": "2026-11-08T06:30:00+07:00", "weight_kg": 72.1, "id": "w-789" }
  ]
}
```

| type | ต้องมี | หมายเหตุ |
| :--- | :--- | :--- |
| `steps` | `start`, `value` (หรือ `count`) | **ส่งยอดรวมของวัน** ระบบนับวันตามเวลาไทยและแทนที่ยอดเดิมของวันนั้น ไม่ได้บวกสะสมข้ามคำขอ |
| `exercise` | `start`, `end`, ชื่อหรือ `exercise_type` | ไม่ส่ง `calories` ก็ได้ ระบบคำนวณจาก MET × น้ำหนักตัวให้ ใช้ `distance_km` หรือ `distance_m` ได้ |
| `blood_pressure` | `start`, `systolic`, `diastolic` | ตรวจช่วงค่าเหมือนที่พิมพ์ในแชต (ตัวบนต้องมากกว่าตัวล่าง) |
| `weight` | `start`, `weight_kg` | ค่า 20-400 กก. รายการเก่าไม่ทับน้ำหนักปัจจุบันในโปรไฟล์ |

- ชื่อ field ที่ Health Connect มักใช้ (`startTime`, `endTime`, `count`, `StepsRecord`, `ExerciseSessionRecord`, `BloodPressureRecord`, `WeightRecord`, `sys`, `dia`) ก็รับได้
- `exercise_type` เป็นตัวเลขของ Health Connect (เช่น 56 = วิ่ง, 79 = เดิน, 8 = ปั่นจักรยาน, 70 = เวท, 83 = โยคะ) หรือข้อความ เช่น `"RUNNING"` ก็ได้ ตารางตัวเลขอยู่ใน `HealthImport.js` ควรตรวจกับข้อมูลที่แอปของคุณส่งจริงอีกครั้ง
- `id` (หรือ `external_id`) ช่วยกันซ้ำ ถ้าไม่มีจะใช้เวลาเริ่ม-จบแทน ส่งซ้ำได้โดยไม่เกิดรายการซ้ำ

คำตอบเป็น JSON เช่น

```json
{ "ok": true, "received": 4, "imported": { "steps_days": 1, "exercise": 1, "blood_pressure": 1, "weight": 1 }, "duplicates": 0, "errors": [] }
```

`errors` บอกลำดับรายการที่ถูกปฏิเสธพร้อมเหตุผล ส่วน `{"ok": false, "error": "unauthorized"}` แปลว่า token ไม่ตรง

### 2.3 ทดสอบด้วย curl

```bash
curl -L -X POST "https://script.google.com/macros/s/<DEPLOYMENT_ID>/exec" \
  -H "Content-Type: application/json" \
  -d '{"action":"health_import","token":"<TOKEN>","items":[{"type":"steps","start":"2026-11-08T00:00:00+07:00","value":1234}]}'
```

ต้องใส่ `-L` เพราะ Apps Script ตอบแบบ redirect (302) แอปตัวกลางต้องตาม redirect ได้ด้วย

### 2.4 เลือกแอปตัวกลางบน Android

ทดลอง 1-2 ตัวก่อน แล้วค่อยปรับรูปแบบให้ตรงกับที่แอปส่งได้

1. แอปโอเพนซอร์สที่อ่าน Health Connect แล้วส่ง webhook/REST ตามเวลา (แนะนำ เพราะตรวจโค้ดได้ว่าส่งข้อมูลไปที่ไหน)
2. Tasker + ปลั๊กอินที่อ่าน Health Connect ได้ (ยืดหยุ่นสุด ตั้งค่ายากกว่า)
3. ถ้าไม่มีแอปที่ส่งรูปแบบนี้ได้ ต้องเขียนแอป Android เล็ก ๆ เอง (Health Connect SDK + WorkManager)

ข้อควรระวังบน Android
- เปิดสิทธิ์ใน Health Connect ให้แอปต้นทาง (Samsung Health, Fitbit, Mi Fitness ฯลฯ) เขียนข้อมูล Steps, Exercise, Blood pressure, Weight และให้แอปตัวกลางอ่านได้
- Health Connect ให้อ่านย้อนหลังได้จำกัด (ค่าเริ่มต้นประมาณ 30 วันก่อนให้สิทธิ์) จึงควรส่งครั้งแรกทันทีหลังติดตั้ง
- ตั้งแบตเตอรี่ของแอปตัวกลางเป็น "ไม่จำกัด" ไม่เช่นนั้นงานเบื้องหลังอาจหยุด
- ถ้าเครื่องวัดความดันไม่ส่งเข้า Health Connect ให้ใช้วิธีพิมพ์ในแชตหรือถ่ายรูปหน้าจอเครื่องวัดแทน
- ถ้า token หลุด ให้รัน `generateHealthImportToken` ใหม่ ค่าเดิมจะใช้ไม่ได้ทันที

## 3. สิ่งที่ระบบเก็บ

| ชีต | เนื้อหา |
| :--- | :--- |
| `DailySteps` | ยอดก้าวเดินต่อวัน (หนึ่งแถวต่อวัน/แหล่งข้อมูล) แสดงในหน้าออกกำลังกายและสรุปรายสัปดาห์ |
| `ImportLog` | คีย์ของรายการที่นำเข้าแล้ว ใช้กันข้อมูลซ้ำ ลบแถวได้ถ้าต้องการนำเข้ารายการนั้นใหม่ |
| `ExerciseLogs` / `BloodPressureLogs` / `WeightLogs` | เก็บรายการที่นำเข้าพร้อมเวลาจริง และ `source` เป็นชื่อแหล่งที่ส่งมา (ค่าเริ่มต้น `health_connect`) |
