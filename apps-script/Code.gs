/** @OnlyCurrentDoc */
/**
 * pos-pwa-sheets: receives sales from the POS PWA and writes them into this Google Sheet.
 *
 * Columns are found by their header text, so the script works with the standard sheets that
 * setup() creates and with any sheet whose headers match one of the names below
 * (add your own language or wording to the lists). A header row may be anywhere in rows 1–10.
 *
 * Writes:
 *   bills      → Sales lines (one row per product in a bill, with record_id)
 *   day close  → Daily (opening float, cash paid out, counted cash, closed)
 *   products   → Products (name, type, price) for products the sheet doesn't have yet
 * Resending is safe: a bill's old rows are cleared before its new rows are written.
 *
 * First time: reload the Sheet, then menu POS › Set up sheets.
 */
var TABLES = {
  sales: {
    names: ['Sales lines', 'ขายรายสินค้า'],
    cols: {
      date: ['Date', 'วันที่'],
      item: ['Product', 'Item', 'สินค้า'],
      qty: ['Qty', 'Quantity', 'จำนวนขาย'],
      amount: ['Amount', 'ยอดเงิน'],
      waste: ['Waste qty', 'จำนวนทิ้ง'],
      note: ['Note', 'หมายเหตุ'],
      id: ['record_id']
    },
    required: ['date', 'item', 'qty', 'amount'],
    standard: ['Date', 'Product', 'Qty', 'Amount', 'Waste qty', 'Note', 'record_id']
  },
  daily: {
    names: ['Daily', 'Daily Sales'],
    cols: {
      date: ['Date', 'วันที่'],
      float: ['Opening float', 'เงินทอนตั้งต้น', 'เงินเปิดร้าน'],
      paidOut: ['Cash paid out', 'ค่าน้ำแข็ง'],
      cash: ['Counted cash', 'เงินนับปิดร้าน'],
      closed: ['Closed', 'หยุดขาย']
    },
    required: ['date', 'float', 'cash'],
    standard: ['Date', 'Sales (app)', 'Bank transfers', 'Opening float', 'Cash paid out', 'Counted cash', 'Expected cash', 'Difference', 'Net cash (to deposit)', 'Closed', 'Note']
  },
  items: {
    names: ['Products', 'สินค้า'],
    cols: {
      name: ['Product', 'Name', 'ชื่อสินค้า'],
      type: ['Type', 'ประเภท'],
      price: ['Price', 'ราคาขาย']
    },
    required: ['name'],
    standard: ['Product', 'Type', 'Unit', 'Price', 'Unit cost', 'Opening qty']
  }
};
var NOTE = 'app';
var MIN_TOKEN_LEN = 20;
var MAX_BODY = 200000;
var MAX_BILLS = 500, MAX_LINES = 50, MAX_ITEMS = 300, MAX_CLOSES = 60;
var MAX_TEXT = 80, MAX_QTY = 10000, MAX_AMOUNT = 1000000;

/* ---------------- web app ---------------- */

function doGet() {
  return json_({ ok: true, app: 'pos-pwa-sheets' });
}

function doPost(e) {
  var body;
  var raw = e && e.postData && e.postData.contents || '';
  if (raw.length > MAX_BODY) return json_({ ok: false, error: 'Request too large' });
  try { body = JSON.parse(raw); } catch (err) { return json_({ ok: false, error: 'Invalid request' }); }
  var token = PropertiesService.getScriptProperties().getProperty('TOKEN') || '';
  if (token.length < MIN_TOKEN_LEN) return json_({ ok: false, error: 'TOKEN in Script Properties must be at least ' + MIN_TOKEN_LEN + ' characters (run POS › Set up sheets)' });
  if (typeof body.token !== 'string' || !safeEqual_(body.token, token)) return json_({ ok: false, error: 'Wrong TOKEN' });
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return json_({ ok: false, error: 'Busy, try again' });
  try {
    return json_({ ok: true, result: handle_(SpreadsheetApp.getActiveSpreadsheet(), body) });
  } catch (err) {
    return json_({ ok: false, error: String(err && err.message || err) });
  } finally {
    lock.releaseLock();
  }
}

function handle_(ss, body) {
  validate_(body);
  var tz = ss.getSpreadsheetTimeZone();
  var added = addItems_(table_(ss, 'items'), body.items);
  var lines = writeSales_(table_(ss, 'sales'), body.sales, body.deletedBills);
  var closes = writeCloses_(table_(ss, 'daily'), tz, body.closes);
  return { itemsAdded: added, linesWritten: lines, closesWritten: closes };
}

/* ---------------- setup (run from the Sheet menu) ---------------- */

function onOpen() {
  SpreadsheetApp.getUi().createMenu('POS').addItem('Set up sheets / show TOKEN', 'setup').addToUi();
}

function setup() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var made = [];
  ['items', 'sales', 'daily'].forEach(function (k) {
    if (!findSheet_(ss, k)) { createSheet_(ss, k); made.push(TABLES[k].names[0]); }
  });
  var props = PropertiesService.getScriptProperties();
  var token = props.getProperty('TOKEN') || '';
  if (token.length < MIN_TOKEN_LEN) {
    token = (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '');
    props.setProperty('TOKEN', token);
  }
  var msg = (made.length ? 'Created: ' + made.join(', ') + '\n\n' : 'Sheets already in place.\n\n') +
    'TOKEN (paste into the app, keep it private):\n' + token + '\n\n' +
    'Next: Deploy › New deployment › Web app (Execute as: Me, Who has access: Anyone), then paste the /exec URL into the app.';
  try { SpreadsheetApp.getUi().alert('POS setup', msg, SpreadsheetApp.getUi().ButtonSet.OK); } catch (e) { Logger.log(msg); }
  return { made: made, token: token };
}

function createSheet_(ss, key) {
  var def = TABLES[key];
  var sh = ss.insertSheet(def.names[0]);
  var h = def.standard;
  sh.getRange(1, 1, 1, h.length).setValues([h]).setFontWeight('bold');
  sh.setFrozenRows(1);
  if (key === 'sales') {
    sh.getRange('A2:A').setNumberFormat('dd/mm/yyyy');
    sh.getRange('B2:B').setNumberFormat('@');
    sh.getRange('D2:D').setNumberFormat('#,##0.00');
  } else if (key === 'items') {
    sh.getRange('A2:A').setNumberFormat('@');
    sh.getRange('B2:B').setDataValidation(SpreadsheetApp.newDataValidation()
      .requireValueInList(['resale', 'made', 'ingredient'], true).setAllowInvalid(true).build());
    sh.getRange('D2:E').setNumberFormat('#,##0.00');
  } else if (key === 'daily') {
    // one template row; the script copies it (formulas included) when a new date arrives
    var s = "'" + TABLES.sales.names[0] + "'";
    sh.getRange(2, 1, 1, h.length).setValues([[
      today_(ss),
      '=IF(A2="","",SUMIFS(' + s + '!D:D,' + s + '!A:A,A2))',
      '', '', '', '',
      '=IF(OR(D2="",J2=TRUE),"",D2+N(B2)-N(C2)-N(E2))',
      '=IF(OR(F2="",G2=""),"",F2-G2)',
      '=IF(OR(F2="",D2="",J2=TRUE),"",F2-D2)',
      false, ''
    ]]);
    sh.getRange('J2:J').insertCheckboxes();
    sh.getRange('A2:A').setNumberFormat('dd/mm/yyyy');
    sh.getRange('B2:I').setNumberFormat('#,##0.00;[Red]-#,##0.00;-');
  }
  sh.autoResizeColumns(1, h.length);
  return sh;
}

function today_(ss) {
  var s = Utilities.formatDate(new Date(), ss.getSpreadsheetTimeZone(), 'yyyy-MM-dd');
  return toDate_(s);
}

/* ---------------- finding sheets and columns ---------------- */

function norm_(s) { return String(s).trim().toLowerCase(); }

function findSheet_(ss, key) {
  var names = TABLES[key].names;
  for (var i = 0; i < names.length; i++) { var sh = ss.getSheetByName(names[i]); if (sh) return sh; }
  return null;
}

/** Locate the sheet, its header row and every known column. */
function table_(ss, key) {
  var def = TABLES[key], sh = findSheet_(ss, key);
  if (!sh) throw new Error('Sheet "' + def.names[0] + '" not found (run POS › Set up sheets)');
  var width = Math.max(sh.getLastColumn(), 1), rows = Math.min(10, sh.getMaxRows());
  var grid = sh.getRange(1, 1, rows, width).getValues();
  var best = null;
  for (var r = 0; r < rows; r++) {
    var col = {}, hits = 0;
    Object.keys(def.cols).forEach(function (k) {
      var aliases = def.cols[k].map(norm_);
      for (var c = 0; c < width; c++) {
        if (aliases.indexOf(norm_(grid[r][c])) >= 0) { col[k] = c + 1; hits++; break; }
      }
    });
    if (!best || hits > best.hits) best = { row: r + 1, col: col, hits: hits, width: width, last: grid[r] };
  }
  def.required.forEach(function (k) {
    if (!best.col[k]) throw new Error('Column "' + def.cols[k][0] + '" not found in sheet "' + sh.getName() + '"');
  });
  // the sales sheet needs a record_id column: add it after the last header if missing
  if (key === 'sales' && !best.col.id) {
    var c = 1; for (var j = 0; j < best.width; j++) if (String(best.last[j]) !== '') c = j + 2;
    sh.getRange(best.row, c, 1, 1).setValues([['record_id']]);
    best.col.id = c;
  }
  return { sh: sh, first: best.row + 1, col: best.col };
}

/** Values of one column from the first data row to the end of the sheet. */
function column_(t, key) {
  var n = t.sh.getMaxRows() - t.first + 1;
  if (n < 1) return [];
  return t.sh.getRange(t.first, t.col[key], n, 1).getValues().map(function (r) { return r[0]; });
}
function setCell_(t, row, key, v) {
  if (t.col[key]) t.sh.getRange(row, t.col[key], 1, 1).setValues([[v]]);
}
function addRows_(sh, n) {
  sh.insertRowsAfter(sh.getMaxRows(), n);
}

/* ---------------- checks ---------------- */

function safeEqual_(a, b) {
  if (a.length !== b.length) return false;
  var d = 0;
  for (var i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

/** Check everything before writing anything. */
function validate_(body) {
  function bad(msg) { throw new Error('Invalid data: ' + msg); }
  function arr(v, max, name) { if (v === undefined) return []; if (!Array.isArray(v) || v.length > max) bad(name); return v; }
  function date(v) { if (!/^20\d\d-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(String(v))) bad('date ' + v); }
  function num(v, max, name) { if (typeof v !== 'number' || !isFinite(v) || v < 0 || v > max) bad(name); }
  function optNum(v, max, name) { if (v !== '' && v !== null && v !== undefined) num(v, max, name); }
  function text(v, name) { if (typeof v !== 'string' || !v.trim() || v.length > MAX_TEXT) bad(name); }
  function id(v) { if (!/^[A-Za-z0-9_-]{1,40}$/.test(String(v))) bad('billId'); }
  body.sales = arr(body.sales, MAX_BILLS, 'sales');
  body.sales.forEach(function (b) {
    id(b.billId); date(b.date);
    b.lines = arr(b.lines, MAX_LINES, 'lines');
    b.lines.forEach(function (l) { text(l.name, 'product name'); num(l.qty, MAX_QTY, 'qty'); num(l.amount, MAX_AMOUNT, 'amount'); });
  });
  body.deletedBills = arr(body.deletedBills, MAX_BILLS, 'deletedBills');
  body.deletedBills.forEach(id);
  body.items = arr(body.items, MAX_ITEMS, 'items');
  body.items.forEach(function (it) { text(it.name, 'product name'); optNum(it.price, MAX_AMOUNT, 'price'); });
  body.closes = arr(body.closes, MAX_CLOSES, 'closes');
  body.closes.forEach(function (c) {
    date(c.date); optNum(c.float, MAX_AMOUNT, 'float'); optNum(c.ice, MAX_AMOUNT, 'cash paid out'); optNum(c.cash, MAX_AMOUNT, 'counted cash');
  });
}

/** Text is always written as plain text: a leading ' stops formulas (=, +, -, @) and dates (1/2). */
function text_(v) {
  return "'" + String(v).replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, MAX_TEXT);
}
function toDate_(s) {
  var p = String(s).split('-');
  return new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]));
}
function num_(v) {
  return (v === '' || v === null || v === undefined) ? '' : Number(v);
}
function json_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}

/* ---------------- writers ---------------- */

function addItems_(t, items) {
  var names = column_(t, 'name');
  var have = {};
  names.forEach(function (n) { if (n !== '') have[String(n).trim()] = true; });
  var added = 0;
  items.forEach(function (it) {
    var name = String(it.name).trim();
    if (have[name]) return;
    var idx = names.indexOf('');
    if (idx < 0) { addRows_(t.sh, 20); names = names.concat(new Array(20).fill('')); idx = names.indexOf(''); }
    var row = t.first + idx;
    setCell_(t, row, 'name', text_(name));
    if (it.stock) setCell_(t, row, 'type', t.col.type && isThaiSheet_(t) ? 'ซื้อมาขาย' : 'resale');
    if (it.price) setCell_(t, row, 'price', Number(it.price));
    names[idx] = name; have[name] = true; added++;
  });
  return added;
}
function isThaiSheet_(t) { return t.sh.getName() === TABLES.items.names[1]; }

function writeSales_(t, sales, deletedBills) {
  var dates = column_(t, 'date');
  var ids = column_(t, 'id');
  var drop = {};
  deletedBills.forEach(function (id) { drop[id] = true; });
  sales.forEach(function (b) { drop[b.billId] = true; });
  var keys = ['date', 'item', 'qty', 'amount', 'waste', 'note', 'id'];

  // 1) clear the old rows of every bill that was deleted or is being resent (clear, not delete, so formulas elsewhere keep their ranges)
  for (var i = 0; i < ids.length; i++) {
    var id = String(ids[i] || '');
    if (id && drop[id.split(':')[0]]) {
      keys.forEach(function (k) { if (t.col[k]) t.sh.getRange(t.first + i, t.col[k], 1, 1).clearContent(); });
      dates[i] = ''; ids[i] = '';
    }
  }

  // 2) write new rows into the first empty rows, adding rows at the end when needed
  var need = 0; sales.forEach(function (b) { need += b.lines.length; });
  var free = [];
  for (var j = 0; j < dates.length; j++) if (dates[j] === '' && ids[j] === '') free.push(t.first + j);
  if (free.length < need) {
    var start = t.sh.getMaxRows() + 1, more = need - free.length + 20;
    addRows_(t.sh, more);
    for (var m = 0; m < more; m++) free.push(start + m);
  }
  var written = 0;
  sales.forEach(function (b) {
    b.lines.forEach(function (l, k) {
      var row = free.shift();
      setCell_(t, row, 'date', toDate_(b.date));
      setCell_(t, row, 'item', text_(l.name));
      setCell_(t, row, 'qty', Number(l.qty));
      setCell_(t, row, 'amount', Number(l.amount));
      setCell_(t, row, 'waste', 0);
      setCell_(t, row, 'note', NOTE);
      setCell_(t, row, 'id', text_(b.billId + ':' + k));
      written++;
    });
  });
  return written;
}

function writeCloses_(t, tz, closes) {
  if (!closes.length) return 0;
  var col = column_(t, 'date');
  var rowOf = {}, lastRow = 0;
  col.forEach(function (v, i) {
    if (v && typeof v.getFullYear === 'function') { rowOf[Utilities.formatDate(v, tz, 'yyyy-MM-dd')] = t.first + i; lastRow = t.first + i; }
  });
  closes.forEach(function (c) {
    var row = rowOf[c.date];
    if (!row) { row = newDailyRow_(t, lastRow, c.date); rowOf[c.date] = row; lastRow = row; }
    setCell_(t, row, 'float', c.closed ? '' : num_(c.float));
    setCell_(t, row, 'paidOut', c.closed ? '' : num_(c.ice));
    setCell_(t, row, 'cash', c.closed ? '' : num_(c.cash));
    setCell_(t, row, 'closed', !!c.closed);
  });
  return closes.length;
}

/** Add a row for a date the sheet doesn't have yet: copy the last row (formulas and formats), keep its formulas, clear its values. */
function newDailyRow_(t, lastRow, dateStr) {
  var sh = t.sh, row = (lastRow || t.first - 1) + 1;
  if (row > sh.getMaxRows()) addRows_(sh, 30);
  var width = sh.getLastColumn();
  if (lastRow) {
    var src = sh.getRange(lastRow, 1, 1, width), dst = sh.getRange(row, 1, 1, width);
    src.copyTo(dst);
    var f = src.getFormulas()[0];
    for (var c = 0; c < width; c++) if (!f[c]) sh.getRange(row, c + 1, 1, 1).clearContent();
  }
  setCell_(t, row, 'date', toDate_(dateStr));
  return row;
}
