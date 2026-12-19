// Runs the Apps Script against an in-memory fake sheet, and checks the app's pure helpers.
const fs = require('fs'), vm = require('vm'), assert = require('assert');
const path = require('path');
const ROOT = path.join(__dirname, '..');

class Range { constructor(sh, r, c, nr, nc) { Object.assign(this, { sh, r, c, nr, nc }); }
  getValues() { const o = []; for (let i = 0; i < this.nr; i++) { const row = []; for (let j = 0; j < this.nc; j++) row.push(this.sh.get(this.r + i, this.c + j)); o.push(row); } return o; }
  setValues(v) { assert.strictEqual(v.length, this.nr); v.forEach((row, i) => { assert.strictEqual(row.length, this.nc); row.forEach((x, j) => this.sh.set(this.r + i, this.c + j, x)); }); return this; }
  clearContent() { for (let i = 0; i < this.nr; i++) for (let j = 0; j < this.nc; j++) this.sh.set(this.r + i, this.c + j, ''); return this; } }
class Sheet { constructor(name, rows) { this.name = name; this.rows = rows; this.cells = {}; }
  get(r, c) { const v = this.cells[r + ',' + c]; return v === undefined ? '' : v; }
  // like Sheets: a leading ' stores the rest as plain text; any other string starting with = would become a formula
  set(r, c, v) { if (c === 6 && this.name === 'ขายรายสินค้า') throw new Error('wrote to formula column F');
    if (typeof v === 'string' && v[0] === '=') throw new Error('formula written: ' + v);
    if (typeof v === 'string' && v[0] === "'") v = v.slice(1); this.cells[r + ',' + c] = v; }
  getMaxRows() { return this.rows; }
  getRange(r, c, nr, nc) { assert(r >= 1 && r + nr - 1 <= this.rows, 'row out of range ' + r); return new Range(this, r, c, nr, nc); } }

const sales = new Sheet('ขายรายสินค้า', 20), daily = new Sheet('Daily Sales', 12), items = new Sheet('สินค้า', 12);
// existing manual row in sales sheet (no record_id) must survive
sales.set(6, 1, new Date(2026, 10, 30)); sales.set(6, 2, 'น้ำแดง'); sales.set(6, 3, 1); sales.set(6, 4, 12);
items.set(6, 1, 'น้ำแดง');
for (let i = 0; i < 7; i++) daily.set(6 + i, 1, new Date(2026, 10, 29 + i)); // 29/11 .. 05/12
const ss = { getSpreadsheetTimeZone: () => 'Asia/Bangkok', getSheetByName: n => ({ 'ขายรายสินค้า': sales, 'Daily Sales': daily, 'สินค้า': items }[n]) };
const pad = n => String(n).padStart(2, '0');
const ctx = { Utilities: { formatDate: d => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) }, console };
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(ROOT, 'apps-script/Code.gs'), 'utf8'), ctx);

// 1) first sync
let r = ctx.handle_(ss, { items: [{ name: 'น้ำแดง', price: 12, stock: true }, { name: 'พวงมาลัยเกี้ยวเล็ก', price: 7, stock: false }, { name: 'หมาก', price: 0, stock: true }],
  sales: [{ billId: 'A', date: '2026-12-01', lines: [{ name: 'พวงมาลัยเกี้ยวเล็ก', qty: 3, amount: 20 }, { name: 'น้ำแดง', qty: 1, amount: 12 }] }],
  deletedBills: [], closes: [{ date: '2026-12-01', float: 400, ice: 30, cash: 410, closed: false }] });
assert.deepStrictEqual(JSON.parse(JSON.stringify(r)), { itemsAdded: 2, linesWritten: 2, closesWritten: 1 });
assert.strictEqual(items.get(7, 1), 'พวงมาลัยเกี้ยวเล็ก'); assert.strictEqual(items.get(8, 2), 'ซื้อมาขาย'); assert.strictEqual(items.get(7, 4), 7);
assert.strictEqual(sales.get(6, 2), 'น้ำแดง'); assert.strictEqual(sales.get(6, 8), '');           // manual row untouched
assert.strictEqual(sales.get(7, 8), 'A:0'); assert.strictEqual(sales.get(8, 8), 'A:1'); assert.strictEqual(sales.get(7, 4), 20);
assert.strictEqual(sales.get(7, 1).getDate(), 1);
assert.strictEqual(daily.get(8, 4), 400); assert.strictEqual(daily.get(8, 7), 410); assert.strictEqual(daily.get(8, 15), false);

// 2) resend same bill edited (now 1 line) + new bill: no duplicates, freed row reused
r = ctx.handle_(ss, { items: [], sales: [{ billId: 'A', date: '2026-12-01', lines: [{ name: 'น้ำแดง', qty: 2, amount: 24 }] }, { billId: 'B', date: '2026-12-01', lines: [{ name: 'หมาก', qty: 1, amount: 10 }] }], deletedBills: [], closes: [] });
const ids = []; for (let i = 6; i <= 20; i++) if (sales.get(i, 8)) ids.push(sales.get(i, 8));
assert.deepStrictEqual(ids.sort(), ['A:0', 'B:0']);
let tot = 0; for (let i = 6; i <= 20; i++) tot += Number(sales.get(i, 4) || 0);
assert.strictEqual(tot, 12 + 24 + 10);

// 3) delete bill B, holiday on 02/12
ctx.handle_(ss, { items: [], sales: [], deletedBills: ['B'], closes: [{ date: '2026-12-02', float: '', ice: '', cash: '', closed: true }] });
for (let i = 6; i <= 20; i++) assert.notStrictEqual(sales.get(i, 8), 'B:0');
assert.strictEqual(daily.get(9, 15), true); assert.strictEqual(daily.get(9, 4), '');

// 4) unknown date fails loudly
assert.throws(() => ctx.handle_(ss, { closes: [{ date: '2027-01-01', closed: false, float: 1, ice: 0, cash: 1 }] }), /ไม่พบวันที่/);

// 5) formula-looking names are stored as text, bad input writes nothing
ctx.handle_(ss, { items: [], sales: [{ billId: 'F', date: '2026-12-03', lines: [{ name: '=IMPORTXML("http://x","//a")', qty: 1, amount: 5 }] }], deletedBills: [], closes: [] });
let found = false; for (let i = 6; i <= 20; i++) if (sales.get(i, 2) === '=IMPORTXML("http://x","//a")') found = true;
assert.ok(found);
const before = JSON.stringify(sales.cells);
assert.throws(() => ctx.handle_(ss, { sales: [{ billId: 'G', date: '2026-12-03', lines: [{ name: 'x', qty: -1, amount: 5 }] }] }), /ข้อมูลไม่ถูกต้อง/);
assert.throws(() => ctx.handle_(ss, { sales: [{ billId: 'bad id!', date: '2026-12-03', lines: [] }] }), /billId/);
assert.throws(() => ctx.handle_(ss, { closes: [{ date: '2026-13-40', float: 1 }] }), /วันที่/);
assert.strictEqual(JSON.stringify(sales.cells), before);
assert.strictEqual(ctx.safeEqual_('abc', 'abc'), true); assert.strictEqual(ctx.safeEqual_('abc', 'abd'), false); assert.strictEqual(ctx.safeEqual_('ab', 'abc'), false);

// ---- app helpers ----
global.window = { POS_CONFIG: require(path.join(ROOT, 'config.js')) };
const app = require(path.join(ROOT, 'app.js'));
assert.ok(app.DEFAULT_ITEMS.length > 0);
const kee = { price: 7, packQty: 3, packPrice: 20 };
assert.deepStrictEqual([1, 2, 3, 4, 6, 7].map(q => app.priceOf(kee, q)), [7, 14, 20, 27, 40, 47]);
assert.strictEqual(app.priceOf({ price: 12, packQty: 0, packPrice: 0 }, 3), 36);
assert.strictEqual(app.daysAgo('2026-03-01', -1), '2026-02-28');
const S = { conn: { token: 't' }, items: [], deleted: ['X'], closes: { '2026-12-01': { date: '2026-12-01', float: 1, ice: 0, cash: 1, closed: false, dirty: true } },
  sales: [{ id: 'A', date: '2026-12-01', lines: [{ name: 'n', qty: 1, amount: 5 }], dirty: true }, { id: 'B', date: '2026-12-01', lines: [], dirty: true, changedAfterSend: true }, { id: 'C', date: '2026-01-01', lines: [], dirty: false }] };
const p = app.buildPayload(S);
assert.strictEqual(p.sales.length, 2); assert.strictEqual(p.closes.length, 1);
app.applySyncResult(S, p, new Date(2026, 11, 6).getTime());
assert.strictEqual(S.sales.find(b => b.id === 'A').dirty, false);
assert.strictEqual(S.sales.find(b => b.id === 'B').dirty, true);   // edited mid-flight: resend
assert.ok(!S.sales.find(b => b.id === 'C'));                       // old synced bill pruned
assert.deepStrictEqual(S.deleted, []); assert.strictEqual(S.closes['2026-12-01'].dirty, false);
assert.strictEqual(app.unsentCount(S), 1);
console.log('all tests passed');
