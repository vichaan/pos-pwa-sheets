# pos-pwa-sheets

A point-of-sale web app for small shops and market stalls, built to run on an old iPad.
It keeps selling with no internet connection and sends the day's sales to a Google Sheet when it gets back online.
There is no server to run: the app is static files on GitHub Pages, and a Google Apps Script attached to the Sheet receives the data.

It was first built for a family flower stall in a Thai market, so the screen uses big buttons and as few steps as possible. Everything shop-specific lives in [`config.js`](config.js): products, currency, notes and coins, and the starting language. The interface is in English and Thai, and you can add another language in [`i18n.js`](i18n.js).

[ภาษาไทยด้านล่าง](#ภาษาไทย)

## What it does

| Screen | |
|---|---|
| **Sell** | One large button per product; tap to add to the current customer's bill, +/− to fix. Pack prices are worked out automatically (1 for 7, 3 for 20). Change calculator. "Undo this bill" stays on screen for a minute after saving. |
| **Today** | Sales by product, every bill of the day, edit or delete today's bills only. |
| **Close day** | Opening float, cash paid out of the drawer, then count the drawer by note and coin. Shows what the bank-transfer total should be, so whoever closes can check it against the bank app. A "Shop closed today" button. |
| **Owner** (behind a confirm step) | Products and prices, button order, hide seasonal items, weekly stock count, language, Sheet connection. |

Works on phones, tablets and computers, upright or sideways. On narrow screens a bar at the bottom shows the bill total and the payment button.

A status badge in the header shows how many records are waiting to be sent, or when the last sync succeeded.

## How it works

```
iPad (Safari, added to Home Screen)              Google
┌──────────────────────────────┐   POST JSON   ┌────────────────────────┐
│ index.html + app.js          │ ────────────► │ Apps Script web app    │
│ bills in localStorage        │               │ writes rows into Sheet │
│ sw.js caches the app offline │ ◄──────────── │                        │
└──────────────────────────────┘   {ok:true}   └────────────────────────┘
```

- **Offline-first.** The service worker caches the app shell, and every bill is saved to the device the moment it is made. Sync runs on load, when the device comes back online, when the app returns to the foreground, and every 5 minutes.
- **Idempotent sync.** Each line written to the Sheet carries a `record_id` (`billId:lineIndex`). When a bill is resent, edited or deleted, the script clears that bill's old rows before writing, so retries never duplicate sales.
- **No CORS preflight.** Requests are sent as `text/plain`, which Apps Script web apps accept from any origin.
- **No build step.** Plain HTML, CSS and JavaScript; no framework or dependencies.

## Files

| File | |
|---|---|
| `config.js` | Starting language, title, currency, notes and coins, starting product list |
| `i18n.js` | Interface text in each language |
| `examples/` | Ready-made configs, such as `thai-flower-stall.js` (Thai interface and products) |
| `index.html`, `app.js` | The app |
| `sw.js`, `manifest.webmanifest`, `*.png` | Offline cache and Home Screen install |
| `apps-script/Code.gs`, `apps-script/appsscript.json` | Script that writes into the Sheet |
| `tests/test.js` | Runs the Apps Script against an in-memory sheet, plus pricing and sync-state tests: `node tests/test.js` |

## Languages

The app starts in the language set in `config.js` (`language: 'th'`), or in the device's language when that is empty, and falls back to English. Anyone using the app can switch it with the 🌐 button in the header (it asks first, so a stray tap changes nothing). Set `languageSwitch: false` in `config.js` to hide that button.

To add a language you only change **`i18n.js`**; no new file and no other code:

1. Copy the whole `en: { ... },` block and paste it after the last block.
2. Rename `en` to the language code, for example `vi`.
3. Set `_short` (button label, `'VI'`), `_name` (`'Tiếng Việt'`) and `_locale` (`'vi-VN'`, used for numbers and dates).
4. Translate the text after each `:`. Keep the keys and anything in `{braces}` unchanged.
5. Optional: `language: 'vi'` in `config.js` to start in it. Then change `VERSION` in `sw.js` so devices fetch the new file.

Anything left out shows in English. `node tests/test.js` lists keys that are missing.

## The Sheet

Run **POS › Set up sheets** once and the script creates three sheets in English:

| Sheet | Columns | Written by the app |
|---|---|---|
| `Products` | Product · Type · Unit · Price · Unit cost · Opening qty | name, type and price of products the Sheet doesn't have yet |
| `Sales lines` | Date · Product · Qty · Amount · Waste qty · Note · record_id | one row per product per bill |
| `Daily` | Date · Sales (app) · Bank transfers · Opening float · Cash paid out · Counted cash · Expected cash · Difference · Net cash (to deposit) · Closed · Note | float, cash paid out, counted cash, closed. You type the bank transfers. |

The script finds columns by their header text, not by letter, so you can move columns, add your own, or put the header lower down (anywhere in rows 1–10). It also accepts other header names: the lists are at the top of `Code.gs`, and you can add names in your own language. A sheet you already use keeps working as long as its headers match one of those names; the original Thai sheet (`ขายรายสินค้า`, `Daily Sales`, `สินค้า`) is already in the lists.

When a date arrives that `Daily` doesn't have yet, the script adds a row and copies the formulas from the row above, so the sheet never runs out of dates.

## Setup (about 20 minutes)

1. **Sheet:** create a Google Sheet (or use yours). Extensions › Apps Script › paste `apps-script/Code.gs` › save. Project Settings: set the time zone. Reload the Sheet, then run **POS › Set up sheets / show TOKEN**: it creates the sheets and a random TOKEN, and shows it. Deploy › New deployment › Web app, execute as **Me**, access **Anyone**. Copy the `/exec` URL.
   After editing the script later, update the existing deployment to a new version, or the app keeps calling the old code.
2. **App:** fork this repo, edit `config.js` (or copy one from `examples/`), enable GitHub Pages (Settings › Pages › branch `main`, root).
3. **iPad:** open the Pages URL in Safari › Share › Add to Home Screen. Always open it from that icon. In the app: ⚙ Owner › Settings › paste the URL and TOKEN.
4. Turn off Wi-Fi and reopen the app to check it works offline.

To ship an update, change `VERSION` in `sw.js` so devices fetch the new files.

## Limits

- Data stays on the device until it syncs. Clearing Safari's website data before a sync loses it.
- One device per shop; there is no merge between devices.
- Stock counts are not synced yet (there is a copy button instead).

## Security

What an outsider can and cannot do:

| They have | They can |
|---|---|
| The GitHub Pages link | Open an empty copy of the app. Its data lives in their own browser; it has no Sheet URL or TOKEN, so it cannot reach your Sheet. |
| The Apps Script `/exec` URL only | Nothing: every request without the right TOKEN is rejected. |
| The `/exec` URL **and** the TOKEN | Add, replace or clear sales rows written by the app, and fill day-close cells, in that one Sheet. They cannot read the Sheet, and they cannot touch other files. |
| The iPad, unlocked | Everything the seller can do, including the owner page (its confirm step is a guard against accidents, not a lock). |

Nothing secret is in this repo. The Sheet ID, the `/exec` URL and the TOKEN live only in Script Properties and on the device.

Measures in the code:
- The TOKEN is checked in constant time and must be at least 20 characters.
- `@OnlyCurrentDoc` limits the script to the Sheet it is attached to, instead of all your spreadsheets.
- Every request is validated before anything is written: dates, ids, quantities and amounts within limits, a size cap per request. A bad request writes nothing.
- Text is written as plain text (a leading `'`), so a product name such as `=IMPORTXML(...)` can never become a formula.
- The page sends a Content-Security-Policy that only allows its own files and the two Google Apps Script hosts, and no referrer.
- Product names are HTML-escaped before rendering.

Your part:
- Use a long random TOKEN (for example a password-manager password of 32+ characters) and never commit it.
- Keep the Sheet itself shared only with people who need it; do not set it to "Anyone with the link".
- Lock the iPad with a passcode.
- If the TOKEN or the iPad is lost: change `TOKEN` in Script Properties (takes effect immediately), then enter the new one on the device. To cut off the old URL as well, archive the deployment and create a new one.
- Look at the "Executions" page in Apps Script now and then for calls you don't expect.

## License

Public domain ([Unlicense](LICENSE)). Use, copy and change it for anything, no credit needed.

---

## ภาษาไทย

แอปขายหน้าร้านสำหรับร้านเล็กและแผงในตลาด ใช้บน iPad เก่าได้ ขายได้แม้ไม่มีเน็ต แล้วส่งยอดเข้า Google Sheet เองเมื่อต่อเน็ต ไม่ต้องมีเซิร์ฟเวอร์

**นำไปใช้กับร้านของคุณ**
1. Fork repo นี้ แก้ `config.js` ใส่ภาษา ชื่อร้าน และรายชื่อสินค้า (ร้านไทยคัดลอก `examples/thai-flower-stall.js` ไปทับ `config.js` แล้วแก้สินค้าได้เลย)
2. เปิด GitHub Pages: Settings › Pages › Branch `main` / root
3. ใน Google Sheet: Extensions › Apps Script › วางโค้ดจาก `apps-script/Code.gs` › บันทึก › รีโหลด Sheet › เมนู POS › Set up sheets (สร้างชีตและ TOKEN ให้เอง) › Deploy เป็น Web app (Execute as: Me, Who has access: Anyone) › คัดลอก URL ที่ลงท้ายด้วย `/exec`
4. บน iPad เปิดลิงก์ Pages ใน Safari › แชร์ › เพิ่มไปยังหน้าจอโฮม แล้วเปิดจากไอคอนนั้นเท่านั้น
5. ในแอป ⚙ เจ้าของร้าน › ตั้งค่า › วาง URL กับ TOKEN › บันทึกและทดสอบส่ง

**ใช้งานประจำวัน**
- เช้า: แท็บ ปิดร้าน › ใส่เงินทอนตั้งต้น
- ระหว่างวัน: แตะสินค้า › รับเงิน › บันทึกการขาย
- ปิดร้าน: ใส่เงินสดที่จ่ายออกจากลิ้นชัก นับเงินตามแบงก์และเหรียญ › เทียบช่องสีเขียวกับยอดโอนในแอปธนาคาร › บันทึกปิดร้าน
- วันหยุด: แท็บ ปิดร้าน › วันนี้ร้านหยุด
- ต่อ Wi-Fi แล้วเปิดแอป ข้อมูลจะส่งเอง ป้าย "ส่งแล้ว hh:mm" มุมบนแปลว่าเข้า Sheet แล้ว

**ความปลอดภัย (สรุป)**
- มีแค่ลิงก์ GitHub Pages: เปิดแอปเปล่าได้ แต่เข้าถึง Sheet ของคุณไม่ได้
- ต้องมีทั้ง URL `/exec` **และ** TOKEN จึงเขียนข้อมูลเข้า Sheet ได้ และอ่าน Sheet ไม่ได้
- ใน repo ไม่มีลิงก์ Sheet หรือรหัสใดๆ รหัสอยู่ใน Script Properties กับใน iPad เท่านั้น
- ใช้ TOKEN ยาว 32 ตัวขึ้นไป ตั้งรหัสล็อก iPad และอย่าแชร์ Sheet แบบ "ทุกคนที่มีลิงก์"
- TOKEN หลุดหรือ iPad หาย: เปลี่ยน TOKEN ใน Script Properties แล้วใส่ใหม่ในเครื่อง

**ข้อควรระวัง**
- ห้ามลบแอปหรือล้างข้อมูล Safari ถ้าป้ายมุมบนยังขึ้น "รอส่ง"
- เปลี่ยนภาษาได้ที่ปุ่ม 🌐 มุมบน (มีหน้าให้เลือกก่อน แตะพลาดจึงไม่เปลี่ยน) ถ้าไม่อยากให้พนักงานเปลี่ยน ตั้ง `languageSwitch: false` ใน `config.js`
- Sheet เดิมที่หัวคอลัมน์เป็นภาษาไทยใช้ต่อได้ ไม่ต้องสร้างใหม่ ถ้าวันที่ยังไม่มีในหน้า Daily Sales สคริปต์จะเพิ่มแถวให้เอง
- แก้ `Code.gs` แล้วต้อง Deploy เป็นเวอร์ชันใหม่ทุกครั้ง
- อัปเดตแอปแล้วให้เปลี่ยน `VERSION` ใน `sw.js`
