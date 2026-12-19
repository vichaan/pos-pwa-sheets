/** @OnlyCurrentDoc */
/**
 * pos-pwa-sheets: receives sales from the POS PWA and writes them into this Google Sheet.
 * รับข้อมูลจากแอป ขายหน้าร้าน แล้วเขียนลง Google Sheet นี้ (เปลี่ยนชื่อหน้าได้ที่ตัวแปรด้านล่าง)
 * - บิล       → หน้า ขายรายสินค้า (A วันที่, B สินค้า, C จำนวนขาย, D ยอดเงิน, E จำนวนทิ้ง, G หมายเหตุ, H record_id)
 * - ปิดร้าน    → หน้า Daily Sales แถวของวันนั้น (D เงินทอนตั้งต้น, E ค่าน้ำแข็ง, G เงินนับปิดร้าน, O หยุดขาย)
 * - สินค้าใหม่ → หน้า สินค้า (A ชื่อ, B ประเภท, D ราคาขาย)
 * ส่งซ้ำได้ไม่ซ้ำ: แต่ละบรรทัดมี record_id = billId:ลำดับ บิลที่ส่งมาใหม่จะลบบรรทัดเดิมของบิลนั้นก่อนเขียน
 * ตั้งรหัสใน Project Settings > Script Properties: TOKEN
 */
var SHEET_SALES = 'ขายรายสินค้า';
var SHEET_DAILY = 'Daily Sales';
var SHEET_ITEMS = 'สินค้า';
var FIRST_ROW = 6;
var ID_COL = 8;      // H ในหน้า ขายรายสินค้า
var NOTE = 'จากแอป';
var MIN_TOKEN_LEN = 20;     // ไม่รับ TOKEN ที่สั้นกว่านี้
var MAX_BODY = 200000;      // ขนาดข้อมูลสูงสุดต่อครั้ง (ตัวอักษร)
var MAX_BILLS = 500, MAX_LINES = 50, MAX_ITEMS = 300, MAX_CLOSES = 60;
var MAX_TEXT = 80, MAX_QTY = 10000, MAX_AMOUNT = 1000000;

function doGet() {
  return json_({ ok: true, app: 'pos-pwa-sheets' });
}

function doPost(e) {
  var body;
  var raw = e && e.postData && e.postData.contents || '';
  if (raw.length > MAX_BODY) return json_({ ok: false, error: 'ข้อมูลใหญ่เกินไป' });
  try { body = JSON.parse(raw); } catch (err) { return json_({ ok: false, error: 'ข้อมูลไม่ถูกต้อง' }); }
  var token = PropertiesService.getScriptProperties().getProperty('TOKEN') || '';
  if (token.length < MIN_TOKEN_LEN) return json_({ ok: false, error: 'ตั้ง TOKEN ใน Script Properties ให้ยาวอย่างน้อย ' + MIN_TOKEN_LEN + ' ตัวอักษร' });
  if (typeof body.token !== 'string' || !safeEqual_(body.token, token)) return json_({ ok: false, error: 'รหัส (TOKEN) ไม่ถูกต้อง' });
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return json_({ ok: false, error: 'ระบบกำลังทำงาน ลองใหม่อีกครั้ง' });
  try {
    var result = handle_(SpreadsheetApp.getActiveSpreadsheet(), body);
    return json_({ ok: true, result: result });
  } catch (err) {
    return json_({ ok: false, error: String(err && err.message || err) });
  } finally {
    lock.releaseLock();
  }
}

function handle_(ss, body) {
  validate_(body);
  var tz = ss.getSpreadsheetTimeZone();
  var added = addItems_(sheet_(ss, SHEET_ITEMS), body.items || []);
  var lines = writeSales_(sheet_(ss, SHEET_SALES), body.sales || [], body.deletedBills || []);
  var closes = writeCloses_(sheet_(ss, SHEET_DAILY), tz, body.closes || []);
  return { itemsAdded: added, linesWritten: lines, closesWritten: closes };
}

/** เทียบรหัสโดยใช้เวลาเท่ากันทุกกรณี ไม่บอกใบ้ว่าตรงไปกี่ตัว */
function safeEqual_(a, b) {
  if (a.length !== b.length) return false;
  var d = 0;
  for (var i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

/** ตรวจข้อมูลทั้งหมดก่อนเขียน ถ้ามีอะไรผิดจะไม่เขียนอะไรเลย */
function validate_(body) {
  function bad(msg) { throw new Error('ข้อมูลไม่ถูกต้อง: ' + msg); }
  function arr(v, max, name) { if (v === undefined) return []; if (!Array.isArray(v) || v.length > max) bad(name); return v; }
  function date(v) { if (!/^20\d\d-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(String(v))) bad('วันที่ ' + v); }
  function num(v, max, name) { if (typeof v !== 'number' || !isFinite(v) || v < 0 || v > max) bad(name); }
  function optNum(v, max, name) { if (v !== '' && v !== null && v !== undefined) num(v, max, name); }
  function text(v, name) { if (typeof v !== 'string' || !v.trim() || v.length > MAX_TEXT) bad(name); }
  function id(v) { if (!/^[A-Za-z0-9_-]{1,40}$/.test(String(v))) bad('billId'); }
  body.sales = arr(body.sales, MAX_BILLS, 'sales');
  body.sales.forEach(function (b) {
    id(b.billId); date(b.date);
    arr(b.lines, MAX_LINES, 'lines').forEach(function (l) { text(l.name, 'ชื่อสินค้า'); num(l.qty, MAX_QTY, 'จำนวน'); num(l.amount, MAX_AMOUNT, 'ยอดเงิน'); });
  });
  body.deletedBills = arr(body.deletedBills, MAX_BILLS, 'deletedBills');
  body.deletedBills.forEach(id);
  body.items = arr(body.items, MAX_ITEMS, 'items');
  body.items.forEach(function (it) { text(it.name, 'ชื่อสินค้า'); optNum(it.price, MAX_AMOUNT, 'ราคา'); });
  body.closes = arr(body.closes, MAX_CLOSES, 'closes');
  body.closes.forEach(function (c) { date(c.date); optNum(c.float, MAX_AMOUNT, 'เงินทอน'); optNum(c.ice, MAX_AMOUNT, 'ค่าน้ำแข็ง'); optNum(c.cash, MAX_AMOUNT, 'เงินนับได้'); });
}

/** เขียนข้อความเป็นข้อความเสมอ: ใส่ ' นำหน้า กันข้อความที่ขึ้นต้นด้วย = + - @ กลายเป็นสูตร (formula injection) และกันชื่ออย่าง 1/2 กลายเป็นวันที่ */
function text_(v) {
  return "'" + String(v).replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, MAX_TEXT);
}

function sheet_(ss, name) {
  var sh = ss.getSheetByName(name);
  if (!sh) throw new Error('ไม่พบหน้า ' + name);
  return sh;
}
function json_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}
function toDate_(s) {
  var p = String(s).split('-');
  return new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]));
}
function num_(v) {
  return (v === '' || v === null || v === undefined) ? '' : Number(v);
}

/** อ่านคอลัมน์ตั้งแต่ FIRST_ROW ถึงแถวสุดท้ายของชีต */
function column_(sh, col) {
  var n = sh.getMaxRows() - FIRST_ROW + 1;
  if (n < 1) return [];
  return sh.getRange(FIRST_ROW, col, n, 1).getValues().map(function (r) { return r[0]; });
}

function addItems_(sh, items) {
  var names = column_(sh, 1);
  var have = {};
  names.forEach(function (n) { if (n !== '') have[String(n).trim()] = true; });
  var added = 0;
  items.forEach(function (it) {
    var name = String(it.name || '').trim();
    if (!name || have[name]) return;
    var idx = names.indexOf('');
    if (idx < 0) throw new Error('หน้า สินค้า เต็ม เพิ่มแถวก่อน');
    var row = FIRST_ROW + idx;
    sh.getRange(row, 1, 1, 2).setValues([[text_(name), it.stock ? 'ซื้อมาขาย' : '']]);
    if (it.price) sh.getRange(row, 4, 1, 1).setValues([[Number(it.price)]]);
    names[idx] = name; have[name] = true; added++;
  });
  return added;
}

function writeSales_(sh, sales, deletedBills) {
  sh.getRange(FIRST_ROW - 1, ID_COL, 1, 1).setValues([['record_id']]);
  var dates = column_(sh, 1);
  var ids = column_(sh, ID_COL);
  var drop = {};
  deletedBills.forEach(function (id) { drop[id] = true; });
  sales.forEach(function (b) { drop[b.billId] = true; });

  // 1) ลบบรรทัดเดิมของบิลที่ถูกลบหรือส่งมาใหม่ (ล้างค่า ไม่ลบแถว เพื่อไม่ให้สูตรในคอลัมน์ F เสีย)
  for (var i = 0; i < ids.length; i++) {
    var id = String(ids[i] || '');
    if (!id) continue;
    if (drop[id.split(':')[0]]) {
      sh.getRange(FIRST_ROW + i, 1, 1, 5).clearContent();
      sh.getRange(FIRST_ROW + i, 7, 1, 2).clearContent();
      dates[i] = ''; ids[i] = '';
    }
  }

  // 2) เขียนบรรทัดใหม่ลงแถวว่างแถวแรกๆ
  var free = [];
  for (var j = 0; j < dates.length; j++) if (dates[j] === '' && ids[j] === '') free.push(FIRST_ROW + j);
  var written = 0;
  sales.forEach(function (b) {
    (b.lines || []).forEach(function (l, k) {
      if (!free.length) throw new Error('หน้า ขายรายสินค้า เต็ม เพิ่มแถวก่อน');
      var row = free.shift();
      sh.getRange(row, 1, 1, 5).setValues([[toDate_(b.date), text_(l.name), Number(l.qty), Number(l.amount), 0]]);
      sh.getRange(row, 7, 1, 2).setValues([[NOTE, text_(b.billId + ':' + k)]]);
      written++;
    });
  });
  return written;
}

function writeCloses_(sh, tz, closes) {
  if (!closes.length) return 0;
  var col = column_(sh, 1);
  var rowOf = {};
  col.forEach(function (v, i) {
    if (v && typeof v.getFullYear === 'function') rowOf[Utilities.formatDate(v, tz, 'yyyy-MM-dd')] = FIRST_ROW + i;
  });
  closes.forEach(function (c) {
    var row = rowOf[c.date];
    if (!row) throw new Error('ไม่พบวันที่ ' + c.date + ' ในหน้า Daily Sales');
    if (c.closed) {
      sh.getRange(row, 4, 1, 2).setValues([['', '']]);
      sh.getRange(row, 7, 1, 1).setValues([['']]);
      sh.getRange(row, 15, 1, 1).setValues([[true]]);
    } else {
      sh.getRange(row, 4, 1, 2).setValues([[num_(c.float), num_(c.ice)]]);
      sh.getRange(row, 7, 1, 1).setValues([[num_(c.cash)]]);
      sh.getRange(row, 15, 1, 1).setValues([[false]]);
    }
  });
  return closes.length;
}
