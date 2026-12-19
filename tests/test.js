// Runs apps-script/Code.gs against an in-memory fake spreadsheet, then checks the app's pure helpers.
// node tests/test.js
const fs = require('fs'), vm = require('vm'), assert = require('assert'), path = require('path');
const ROOT = path.join(__dirname, '..');

/* ---------- a small fake of the SpreadsheetApp API ---------- */
const chain = new Proxy({}, { get: () => () => chain }); // any formatting call is a no-op
class Range {
  constructor(sh, r, c, nr, nc) { Object.assign(this, { sh, r, c, nr, nc }); }
  each(fn) { for (let i = 0; i < this.nr; i++) for (let j = 0; j < this.nc; j++) fn(this.r + i, this.c + j, i, j); }
  getValues() { const o = []; for (let i = 0; i < this.nr; i++) { const row = []; for (let j = 0; j < this.nc; j++) row.push(this.sh.get(this.r + i, this.c + j)); o.push(row); } return o; }
  getFormulas() { const o = []; for (let i = 0; i < this.nr; i++) { const row = []; for (let j = 0; j < this.nc; j++) row.push(this.sh.formulas[(this.r + i) + ',' + (this.c + j)] || ''); o.push(row); } return o; }
  setValues(v) { assert.strictEqual(v.length, this.nr); v.forEach((row, i) => { assert.strictEqual(row.length, this.nc); row.forEach((x, j) => this.sh.set(this.r + i, this.c + j, x)); }); return this; }
  clearContent() { this.each((r, c) => this.sh.set(r, c, '')); return this; }
  copyTo(dst) { this.each((r, c, i, j) => { const f = this.sh.formulas[r + ',' + c]; if (f) dst.sh.set(dst.r + i, dst.c + j, f.replace(/(\D)(\d+)\b/g, (m, a, n) => a + (Number(n) + dst.r - this.r))); else dst.sh.set(dst.r + i, dst.c + j, this.sh.get(r, c)); }); return dst; }
  setFontWeight() { return this; } setNumberFormat() { return this; } setDataValidation() { return this; } insertCheckboxes() { return this; }
}
class Sheet {
  constructor(name, rows, cols) { Object.assign(this, { name, rows, cols: cols || 26, cells: {}, formulas: {}, raw: {} }); }
  getName() { return this.name; }
  get(r, c) { const v = this.cells[r + ',' + c]; return v === undefined ? '' : v; }
  set(r, c, v) {
    if (this.protectCol && c === this.protectCol) throw new Error('wrote to formula column ' + c);
    const k = r + ',' + c; delete this.formulas[k]; this.raw[k] = v;
    if (typeof v === 'string' && v[0] === '=') { this.formulas[k] = v; this.cells[k] = '(formula)'; return; }
    if (typeof v === 'string' && v[0] === "'") v = v.slice(1);
    this.cells[k] = v;
  }
  getMaxRows() { return this.rows; }
  getLastColumn() { let m = 0; Object.keys(this.cells).forEach(k => { const c = +k.split(',')[1]; if (this.cells[k] !== '' && c > m) m = c; }); return m; }
  insertRowsAfter(after, n) { this.rows += n; }
  getRange(r, c, nr, nc) { if (typeof r === 'string') return chain; assert(r >= 1 && r + (nr || 1) - 1 <= this.rows, 'row out of range ' + r); return new Range(this, r, c, nr || 1, nc || 1); }
  setFrozenRows() {} autoResizeColumns() {}
}
class SS {
  constructor(sheets) { this.sheets = sheets; }
  getSpreadsheetTimeZone() { return 'Asia/Bangkok'; }
  getSheetByName(n) { return this.sheets.find(s => s.name === n) || null; }
  insertSheet(n) { const s = new Sheet(n, 1000); this.sheets.push(s); return s; }
}
const pad = n => String(n).padStart(2, '0');
const props = {};
function load(ss) {
  const ctx = {
    console, Logger: { log() {} },
    Utilities: { formatDate: d => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()), getUuid: () => 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, () => (Math.random() * 16 | 0).toString(16)) },
    PropertiesService: { getScriptProperties: () => ({ getProperty: k => props[k] || null, setProperty: (k, v) => { props[k] = v; } }) },
    SpreadsheetApp: { getActiveSpreadsheet: () => ss, getUi: () => { throw new Error('no ui'); }, newDataValidation: () => chain },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock() {} }) },
    ContentService: { createTextOutput: s => ({ s, setMimeType() { return JSON.parse(s); } }), MimeType: { JSON: 1 } }
  };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'apps-script/Code.gs'), 'utf8'), ctx);
  return ctx;
}
const lineRows = (sh, col) => { const o = []; for (let i = 1; i <= sh.rows; i++) if (sh.get(i, col) !== '') o.push(i); return o; };

/* ---------- 1) the original Thai layout keeps working (header row 5, no record_id column yet) ---------- */
{
  const sales = new Sheet('ขายรายสินค้า', 20), daily = new Sheet('Daily Sales', 12), items = new Sheet('สินค้า', 12);
  sales.protectCol = 6; // column F holds the owner's ARRAYFORMULA
  ['วันที่', 'สินค้า', 'จำนวนขาย', 'ยอดเงิน', 'จำนวนทิ้ง', 'มูลค่าทุนที่ทิ้ง', 'หมายเหตุ'].forEach((h, i) => { if (i !== 5) sales.set(5, i + 1, h); });
  sales.cells['5,6'] = 'มูลค่าทุนที่ทิ้ง';
  sales.set(6, 1, new Date(2026, 10, 30)); sales.set(6, 2, 'น้ำแดง'); sales.set(6, 3, 1); sales.set(6, 4, 12); // manual row
  ['วันที่', 'ยอดจากสมุด', 'ยอดโอน K SHOP', 'เงินทอนตั้งต้น', 'ค่าน้ำแข็ง', 'เบิกเงินสดอื่นๆ', 'เงินนับปิดร้าน'].forEach((h, i) => daily.set(5, i + 1, h));
  daily.set(5, 15, 'หยุดขาย');
  for (let i = 0; i < 7; i++) { daily.set(6 + i, 1, new Date(2026, 11, 26 + i)); daily.set(6 + i, 2, '=SUMIFS(x,A' + (6 + i) + ')'); }
  ['ชื่อสินค้า', 'ประเภท', 'หน่วย', 'ราคาขาย'].forEach((h, i) => items.set(5, i + 1, h));
  items.set(6, 1, 'น้ำแดง');
  const ss = new SS([sales, daily, items]); const ctx = load(ss);

  let r = ctx.handle_(ss, { items: [{ name: 'น้ำแดง', price: 12, stock: true }, { name: 'Garland', price: 7 }, { name: 'Betel', price: 0, stock: true }],
    sales: [{ billId: 'A', date: '2026-12-27', lines: [{ name: 'Garland', qty: 3, amount: 20 }, { name: 'น้ำแดง', qty: 1, amount: 12 }] }],
    deletedBills: [], closes: [{ date: '2026-12-27', float: 400, ice: 30, cash: 410, closed: false }] });
  assert.deepStrictEqual(JSON.parse(JSON.stringify(r)), { itemsAdded: 2, linesWritten: 2, closesWritten: 1 });
  assert.strictEqual(sales.get(5, 8), 'record_id');                 // id column added after the last header
  assert.strictEqual(sales.get(6, 8), '');                          // manual row untouched
  assert.deepStrictEqual([sales.get(7, 8), sales.get(8, 8)], ['A:0', 'A:1']);
  assert.strictEqual(items.get(8, 2), 'ซื้อมาขาย');
  assert.deepStrictEqual([daily.get(7, 4), daily.get(7, 5), daily.get(7, 7), daily.get(7, 15)], [400, 30, 410, false]);

  // resend edited bill + new bill: no duplicates
  ctx.handle_(ss, { sales: [{ billId: 'A', date: '2026-12-27', lines: [{ name: 'น้ำแดง', qty: 2, amount: 24 }] }, { billId: 'B', date: '2026-12-27', lines: [{ name: 'Betel', qty: 1, amount: 10 }] }] });
  assert.deepStrictEqual(lineRows(sales, 8).filter(r => r > 5).map(r => sales.get(r, 8)).sort(), ['A:0', 'B:0']);
  // delete B, closed day, and a date past the last row (copies the formula row)
  ctx.handle_(ss, { deletedBills: ['B'], closes: [{ date: '2026-12-28', closed: true, float: '', ice: '', cash: '' }, { date: '2027-01-02', float: 300, ice: 0, cash: 350 }] });
  assert.ok(!lineRows(sales, 8).some(r => sales.get(r, 8) === 'B:0'));
  assert.strictEqual(daily.get(8, 15), true);
  assert.strictEqual(daily.get(13, 1).getFullYear(), 2027);
  assert.strictEqual(daily.formulas['13,2'], '=SUMIFS(x,A13)');       // formula carried to the new row, adjusted
  assert.strictEqual(daily.get(13, 4), 300);
  // sheet full → rows are added, not an error
  const many = Array.from({ length: 30 }, (_, i) => ({ billId: 'M' + i, date: '2026-12-29', lines: [{ name: 'Betel', qty: 1, amount: 10 }] }));
  ctx.handle_(ss, { sales: many });
  assert.ok(sales.rows > 20);
  // formula-looking text stays text; bad input writes nothing
  ctx.handle_(ss, { sales: [{ billId: 'F', date: '2026-12-29', lines: [{ name: '=IMPORTXML("http://x","//a")', qty: 1, amount: 5 }] }] });
  const fRow = lineRows(sales, 8).find(r => sales.get(r, 8) === 'F:0');
  assert.strictEqual(sales.get(fRow, 2), '=IMPORTXML("http://x","//a")');
  assert.ok(!sales.formulas[fRow + ',2']);
  const before = JSON.stringify(sales.cells);
  assert.throws(() => ctx.handle_(ss, { sales: [{ billId: 'G', date: '2026-12-03', lines: [{ name: 'x', qty: -1, amount: 5 }] }] }), /Invalid data/);
  assert.throws(() => ctx.handle_(ss, { sales: [{ billId: 'bad id!', date: '2026-12-03', lines: [] }] }), /billId/);
  assert.throws(() => ctx.handle_(ss, { closes: [{ date: '2026-13-40', float: 1 }] }), /date/);
  assert.strictEqual(JSON.stringify(sales.cells), before);
  assert.strictEqual(ctx.safeEqual_('abc', 'abc'), true); assert.strictEqual(ctx.safeEqual_('abc', 'abd'), false);
}

/* ---------- 2) a blank spreadsheet: setup() builds the standard sheets, then the app writes into them ---------- */
{
  const ss = new SS([]); const ctx = load(ss);
  const out = ctx.setup();
  assert.deepStrictEqual(Array.from(out.made), ['Products', 'Sales lines', 'Daily']);
  assert.ok(props.TOKEN.length >= 32);
  assert.deepStrictEqual(ctx.setup().made.length, 0);              // second run changes nothing
  const daily = ss.getSheetByName('Daily'), sales = ss.getSheetByName('Sales lines');
  const day = daily.get(2, 1); const ds = day.getFullYear() + '-' + pad(day.getMonth() + 1) + '-' + pad(day.getDate());
  ctx.handle_(ss, { items: [{ name: 'Bottled water', price: 10, stock: true }],
    sales: [{ billId: 'S1', date: ds, lines: [{ name: 'Bottled water', qty: 2, amount: 20 }] }],
    closes: [{ date: ds, float: 500, ice: 0, cash: 520, closed: false }, { date: '2099-01-01', float: 100, ice: 0, cash: 100 }] });
  assert.deepStrictEqual([sales.get(2, 2), sales.get(2, 3), sales.get(2, 7)], ['Bottled water', 2, 'S1:0']);
  assert.deepStrictEqual([daily.get(2, 4), daily.get(2, 6), daily.get(2, 10)], [500, 520, false]);
  assert.strictEqual(ss.getSheetByName('Products').get(2, 2), 'resale');
  assert.ok(daily.formulas['3,2'] && daily.formulas['3,2'].includes('A3'));   // new date row got the template formulas
  // web entry point: token checks
  const call = body => ctx.doPost({ postData: { contents: JSON.stringify(body) } });
  assert.strictEqual(call({ token: 'nope' }).ok, false);
  assert.strictEqual(call({ token: props.TOKEN }).ok, true);
}

/* ---------- 3) app helpers ---------- */
global.window = { POS_CONFIG: require(path.join(ROOT, 'config.js')), POS_I18N: require(path.join(ROOT, 'i18n.js')) };
const app = require(path.join(ROOT, 'app.js'));
assert.ok(app.DEFAULT_ITEMS.length > 0);
const pack = { price: 7, packQty: 3, packPrice: 20 };
assert.deepStrictEqual([1, 2, 3, 4, 6, 7].map(q => app.priceOf(pack, q)), [7, 14, 20, 27, 40, 47]);
assert.strictEqual(app.daysAgo('2026-03-01', -1), '2026-02-28');
const S = { conn: { token: 't' }, items: [], deleted: ['X'], closes: { '2026-12-01': { date: '2026-12-01', float: 1, ice: 0, cash: 1, closed: false, dirty: true } },
  sales: [{ id: 'A', date: '2026-12-01', lines: [{ name: 'n', qty: 1, amount: 5 }], dirty: true }, { id: 'B', date: '2026-12-01', lines: [], dirty: true, changedAfterSend: true }, { id: 'C', date: '2026-01-01', lines: [], dirty: false }] };
const p = app.buildPayload(S);
app.applySyncResult(S, p, new Date(2026, 11, 6).getTime());
assert.deepStrictEqual(S.sales.map(b => [b.id, b.dirty]), [['A', false], ['B', true]]);
assert.strictEqual(app.unsentCount(S), 1);

/* ---------- 4) every language has every key the app uses ---------- */
const I = global.window.POS_I18N, src = fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8');
const used = new Set([...src.matchAll(/\bt\('([a-zA-Z0-9_]+)'/g)].map(m => m[1]));
Object.keys(I).forEach(lang => used.forEach(k => assert.ok(k in I[lang], `${lang} is missing "${k}"`)));
console.log('all tests passed (' + used.size + ' text keys × ' + Object.keys(I).length + ' languages)');
