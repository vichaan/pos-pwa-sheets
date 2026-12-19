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

function doGet() {
  return json_({ ok: true, app: 'pos-pwa-sheets' });
}

function doPost(e) {
  var body;
  try { body = JSON.parse(e.postData.contents); } catch (err) { return json_({ ok: false, error: 'ข้อมูลไม่ถูกต้อง' }); }
  var token = PropertiesService.getScriptProperties().getProperty('TOKEN');
  if (!token || body.token !== token) return json_({ ok: false, error: 'รหัส (TOKEN) ไม่ถูกต้อง' });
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
  var tz = ss.getSpreadsheetTimeZone();
  var added = addItems_(sheet_(ss, SHEET_ITEMS), body.items || []);
  var lines = writeSales_(sheet_(ss, SHEET_SALES), body.sales || [], body.deletedBills || []);
  var closes = writeCloses_(sheet_(ss, SHEET_DAILY), tz, body.closes || []);
  return { itemsAdded: added, linesWritten: lines, closesWritten: closes };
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
    sh.getRange(row, 1, 1, 2).setValues([[name, it.stock ? 'ซื้อมาขาย' : '']]);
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
      sh.getRange(row, 1, 1, 5).setValues([[toDate_(b.date), String(l.name), Number(l.qty), Number(l.amount), 0]]);
      sh.getRange(row, 7, 1, 2).setValues([[NOTE, b.billId + ':' + k]]);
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
