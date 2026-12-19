/* pos-pwa-sheets — offline-first POS PWA for small shops and market stalls.
   Data lives in localStorage on the device; sync() sends unsent bills,
   deleted bill ids and day-close records to a Google Apps Script web app,
   which writes them into a Google Sheet. Shop-specific settings live in config.js. */
'use strict';

const CFG = (typeof window !== 'undefined' && window.POS_CONFIG) || {};
const KEY = CFG.storageKey || 'pos-pwa-sheets-v1';
const COLORS = ['#f29a1f', '#e2558c', '#2f8fd8', '#1f7a45'];
const KEEP_DAYS = 21; // synced bills older than this are dropped from the iPad
const DENOMS = [1000, 500, 100, 50, 20, 10, 5, 2, 1];

// items: [name, price, packQty, packPrice, colorIndex, trackStock]
const DEFAULT_ITEMS = (CFG.items || []).map((r, i) => ({ id: 'i' + i, name: r[0], price: r[1] || 0, packQty: r[2] || 0, packPrice: r[3] || 0, color: r[4] || 0, stock: !!r[5], hidden: false }));

/* ---------- pure helpers (also used by tests) ---------- */
function priceOf(it, q) {
  if (it.packQty > 1 && it.packPrice > 0) return Math.floor(q / it.packQty) * it.packPrice + (q % it.packQty) * it.price;
  return q * it.price;
}
function localDate(d) {
  d = d || new Date();
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}
function daysAgo(dateStr, n) {
  const p = dateStr.split('-').map(Number);
  const d = new Date(p[0], p[1] - 1, p[2]);
  d.setDate(d.getDate() + n);
  return localDate(d);
}
function buildPayload(S) {
  return {
    token: S.conn.token,
    sales: S.sales.filter(b => b.dirty).map(b => ({ billId: b.id, date: b.date, lines: b.lines.map(l => ({ name: l.name, qty: l.qty, amount: l.amount })) })),
    deletedBills: S.deleted.slice(),
    closes: Object.values(S.closes).filter(c => c.dirty).map(c => ({ date: c.date, float: c.float, ice: c.ice, cash: c.cash, closed: c.closed })),
    items: S.items.map(it => ({ name: it.name, price: it.price, stock: it.stock }))
  };
}
function applySyncResult(S, payload, now) {
  // a bill edited while the request was in flight keeps dirty=true and goes again next time
  const sentBills = new Set(payload.sales.map(s => s.billId));
  S.sales.forEach(b => { if (sentBills.has(b.id) && !b.changedAfterSend) b.dirty = false; delete b.changedAfterSend; });
  const sentDel = new Set(payload.deletedBills);
  S.deleted = S.deleted.filter(id => !sentDel.has(id));
  payload.closes.forEach(c => { const x = S.closes[c.date]; if (x && !x.changedAfterSend) x.dirty = false; if (x) delete x.changedAfterSend; });
  S.lastSync = now;
  const cutoff = daysAgo(localDate(new Date(now)), -KEEP_DAYS);
  S.sales = S.sales.filter(b => b.dirty || b.date >= cutoff);
  Object.keys(S.closes).forEach(k => { if (!S.closes[k].dirty && k < cutoff) delete S.closes[k]; });
  return S;
}
function unsentCount(S) {
  return S.sales.filter(b => b.dirty).length + S.deleted.length + Object.values(S.closes).filter(c => c.dirty).length;
}

if (typeof module !== 'undefined') module.exports = { priceOf, localDate, daysAgo, buildPayload, applySyncResult, unsentCount, DEFAULT_ITEMS };

/* ---------- app ---------- */
if (typeof document !== 'undefined') {
  if (CFG.title) { document.title = CFG.title; const h = document.querySelector('header h1'); if (h) h.textContent = CFG.title; }
  let S = { items: DEFAULT_ITEMS, sales: [], deleted: [], closes: {}, counts: [], basket: {}, editing: null, conn: { url: '', token: '' }, lastSync: 0 };
  try { const raw = localStorage.getItem(KEY); if (raw) { const o = JSON.parse(raw); if (o && Array.isArray(o.items)) S = Object.assign(S, o); } } catch (e) {}
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(S)); } catch (e) { toast('บันทึกในเครื่องไม่ได้'); } };
  let lastBillId = null, doneTimer = null, ownerSub = 'items', draft = {}, syncing = false, syncErr = '';
  let cdraft = null; // day-close draft

  const $ = id => document.getElementById(id);
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const baht = n => Number(n || 0).toLocaleString('th-TH');
  const today = () => localDate();
  const dmy = s => { const p = s.split('-'); return p[2] + '/' + p[1] + '/' + p[0]; };
  const hm = t => { const d = new Date(t); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); };
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  const item = id => S.items.find(x => x.id === id);
  const basketLines = () => Object.entries(S.basket).filter(([, q]) => q > 0).map(([id, q]) => { const it = item(id); return it ? { itemId: id, name: it.name, qty: q, amount: priceOf(it, q) } : null; }).filter(Boolean);
  const sum = a => a.reduce((t, l) => t + l.amount, 0);
  let toastT = null;
  const toast = msg => { const t = $('toast'); t.textContent = msg; t.classList.add('on'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('on'), 1000); };
  const markBill = b => { b.dirty = true; if (syncing) b.changedAfterSend = true; };

  /* ----- render: sync badge ----- */
  function renderSync() {
    const n = unsentCount(S), el = $('sync');
    if (!S.conn.url) { el.textContent = 'ยังไม่ได้ตั้งการเชื่อมต่อ'; el.className = 'warn'; return; }
    if (syncing) { el.textContent = 'กำลังส่ง…'; el.className = ''; return; }
    if (syncErr && n) { el.textContent = 'ยังไม่ได้ส่ง ' + n + ' รายการ'; el.className = 'warn'; return; }
    el.textContent = n ? 'รอส่ง ' + n + ' รายการ' : (S.lastSync ? 'ส่งแล้ว ' + hm(S.lastSync) : 'พร้อมส่ง');
    el.className = '';
  }

  /* ----- render: sell ----- */
  function renderGrid() {
    $('grid').innerHTML = S.items.filter(x => !x.hidden).map(it => {
      const q = S.basket[it.id] || 0;
      const pack = it.packQty > 1 && it.packPrice > 0 ? `<small>${it.packQty} ชิ้น ${baht(it.packPrice)} บาท</small>` : '';
      const p = it.price > 0 ? `${baht(it.price)} บาท${pack}` : '<span class="warn">ยังไม่ตั้งราคา</span>';
      return `<button class="tile c${it.color}" data-add="${it.id}"><span class="nm">${esc(it.name)}</span><span class="p">${p}</span>${q ? `<span class="q">${q}</span>` : ''}</button>`;
    }).join('') || '<p class="empty">ยังไม่มีสินค้า เพิ่มได้ที่หน้า เจ้าของร้าน</p>';
  }
  function renderBill() {
    const ls = basketLines();
    $('bill').classList.toggle('editing', !!S.editing);
    $('billTitle').textContent = S.editing ? 'กำลังแก้บิล ' + hm(S.editing.ts) : 'ลูกค้าคนนี้';
    $('lines').innerHTML = ls.length ? ls.map(l => `<div class="line"><span class="nm">${esc(l.name)}</span><span class="amt n">${baht(l.amount)}</span><div class="step"><button data-dec="${l.itemId}" aria-label="ลด">−</button><span>${l.qty}</span><button data-inc="${l.itemId}" aria-label="เพิ่ม">+</button></div></div>`).join('') : '<p class="empty">แตะสินค้าทางซ้ายเพื่อเพิ่ม</p>';
    $('total').textContent = baht(sum(ls));
    $('pay').textContent = S.editing ? 'บันทึกการแก้ไข' : 'รับเงิน';
    $('pay').disabled = !ls.length;
    $('clear').textContent = S.editing ? 'ยกเลิกการแก้ไข' : 'ล้างรายการ';
    $('clear').disabled = !ls.length && !S.editing;
  }

  /* ----- render: today ----- */
  function renderToday() {
    const d = today(), bills = S.sales.filter(s => s.date === d);
    const agg = {}; bills.forEach(b => b.lines.forEach(l => { agg[l.name] = agg[l.name] || { q: 0, a: 0 }; agg[l.name].q += l.qty; agg[l.name].a += l.amount; }));
    const rows = Object.entries(agg).sort((a, b) => b[1].a - a[1].a);
    const tot = bills.reduce((t, b) => t + b.total, 0);
    $('todayBox').innerHTML = `<h2>ยอดวันนี้ ${dmy(d)}</h2>
     <div class="kpis"><div>ยอดขายรวม<b class="n">${baht(tot)}</b></div><div>จำนวนบิล<b class="n">${bills.length}</b></div></div>
     ${rows.length ? `<table><thead><tr><th>สินค้า</th><th class="r">จำนวน</th><th class="r">ยอดเงิน</th></tr></thead><tbody>${rows.map(([n, v]) => `<tr><td>${esc(n)}</td><td class="r n">${v.q}</td><td class="r n">${baht(v.a)}</td></tr>`).join('')}</tbody></table>` : '<p class="empty">วันนี้ยังไม่มีการขาย</p>'}
     <h2 style="margin-top:20px">บิลของวันนี้</h2>
     <p class="s">แก้หรือลบได้เฉพาะบิลของวันนี้ วันก่อนหน้าให้เจ้าของแก้ใน Google Sheet</p>
     ${bills.slice().reverse().map(b => `<div class="billrow"><span class="t">${hm(b.ts)}</span><span>${b.lines.map(l => esc(l.name) + ' ×' + l.qty).join(', ')}${b.dirty ? ' <span class="s">· รอส่ง</span>' : ''}</span><b class="n">${baht(b.total)}</b><button class="btn" data-editbill="${b.id}">แก้ไข</button><button class="btn danger" data-delbill="${b.id}">ลบ</button></div>`).join('') || '<p class="empty">-</p>'}`;
  }

  /* ----- render: close ----- */
  function closeDraft() {
    const d = today(), c = S.closes[d];
    if (!cdraft || cdraft.date !== d) cdraft = c ? { date: d, float: c.float, ice: c.ice, counts: Object.assign({}, c.counts) } : { date: d, float: '', ice: '', counts: {} };
    return cdraft;
  }
  function renderClose() {
    const d = today(), cd = closeDraft(), saved = S.closes[d];
    const sales = S.sales.filter(s => s.date === d).reduce((t, b) => t + b.total, 0);
    const cash = DENOMS.reduce((t, v) => t + v * (Number(cd.counts[v]) || 0), 0);
    const cashSales = cash - (Number(cd.float) || 0) + (Number(cd.ice) || 0);
    const transfer = sales - cashSales;
    $('closeBox').innerHTML = `<h2>ปิดร้าน ${dmy(d)}</h2>
     ${saved ? `<p class="s">บันทึกล่าสุด ${hm(saved.ts)}${saved.closed ? ' · วันหยุด' : ''}${saved.dirty ? ' · รอส่ง' : ' · ส่งแล้ว'}</p>` : '<p class="s">ใส่เงินทอนตอนเปิดร้าน แล้วตอนปิดร้านนับเงินตามแบงก์</p>'}
     <div class="form" style="margin:12px 0">
       <label>เงินทอนตั้งต้น (บาท)<input data-cf="float" inputmode="numeric" value="${cd.float}" placeholder="เช่น 400"></label>
       <label>ค่าน้ำแข็ง (บาท)<input data-cf="ice" inputmode="numeric" value="${cd.ice}" placeholder="0"></label>
     </div>
     <h3>นับเงินในกล่อง</h3>
     ${DENOMS.map(v => `<div class="cnt"><b>${v >= 20 ? 'แบงก์' : 'เหรียญ'} ${v}</b><div class="step"><button data-dd="${v}" aria-label="ลด">−</button><input inputmode="numeric" data-den="${v}" value="${cd.counts[v] || ''}" placeholder="0" aria-label="จำนวน ${v}"><button data-di="${v}" aria-label="เพิ่ม">+</button></div></div>`).join('')}
     <div class="sum3">
       <div>เงินที่นับได้<b class="n" id="cCash">${baht(cash)}</b></div>
       <div>ยอดขายในแอป<b class="n">${baht(sales)}</b></div>
       <div class="hl">ควรเป็นยอดโอน K SHOP<b class="n" id="cTr">${baht(transfer)}</b><span class="s">ยอดขาย − (เงินนับได้ − เงินทอน + ค่าน้ำแข็ง)</span></div>
     </div>
     <p class="s">เทียบตัวเลขช่องเขียวกับยอดใน K SHOP ถ้าใกล้กันแปลว่ายอดตรง เจ้าของร้านตรวจซ้ำได้ใน Google Sheet</p>
     <div class="row"><button class="btn go" id="saveClose">บันทึกปิดร้าน</button><button class="btn" id="holiday">วันนี้ร้านหยุด</button></div>`;
  }

  /* ----- render: owner ----- */
  function renderOwner() {
    document.querySelectorAll('.sub button').forEach(b => b.setAttribute('aria-pressed', b.dataset.sub === ownerSub));
    if (ownerSub === 'items') {
      $('ownerBox').innerHTML = `<div class="row" style="justify-content:space-between"><h2>สินค้าและราคา</h2><button class="btn" id="addItem">+ เพิ่มสินค้า</button></div>
       <p class="s">ลำดับในรายการนี้คือลำดับปุ่มในหน้าขาย ใช้ ▲▼ เลื่อน · ของตามเทศกาลที่ยังไม่ขายให้กด ซ่อน</p>
       ${S.items.map((it, i) => `<div class="itemrow ${it.hidden ? 'off' : ''}"><div class="mv"><button data-up="${i}" aria-label="เลื่อนขึ้น" ${i ? '' : 'disabled'}>▲</button><button data-down="${i}" aria-label="เลื่อนลง" ${i < S.items.length - 1 ? '' : 'disabled'}>▼</button></div>
       <div><b style="border-left:8px solid ${COLORS[it.color]};padding-left:8px">${esc(it.name)}</b><br><span class="s">${it.price > 0 ? baht(it.price) + ' บาท' : 'ยังไม่ตั้งราคา'}${it.packQty > 1 && it.packPrice > 0 ? ` · ${it.packQty} ชิ้น ${baht(it.packPrice)} บาท` : ''}${it.stock ? ' · นับสต๊อก' : ''}${it.hidden ? ' · ซ่อนอยู่' : ''}</span></div>
       <div class="acts"><button data-edit="${it.id}">แก้ไข</button><button data-hide="${it.id}">${it.hidden ? 'แสดง' : 'ซ่อน'}</button></div></div>`).join('')}`;
    } else if (ownerSub === 'stock') {
      const st = S.items.filter(x => x.stock), last = S.counts[S.counts.length - 1];
      const soldSince = id => last ? S.sales.filter(s => s.ts > last.ts).reduce((t, b) => t + b.lines.filter(l => l.itemId === id).reduce((a, l) => a + l.qty, 0), 0) : null;
      $('ownerBox').innerHTML = `<h2>นับสต๊อก</h2>
       <p class="s">นับเฉพาะของที่ซื้อมาขายและเก็บได้นาน สัปดาห์ละครั้ง ${last ? '· นับล่าสุด ' + dmy(last.date) + ' ' + hm(last.ts) : '· ยังไม่เคยนับ'}</p>
       ${st.map(it => { const prev = last && last.counts[it.id] !== undefined ? last.counts[it.id] : null, ss = soldSince(it.id), v = draft[it.id] !== undefined ? draft[it.id] : '';
         return `<div class="cnt"><div><b>${esc(it.name)}</b><br><span class="s">${prev !== null ? `นับครั้งก่อน ${prev} · ขายไปตั้งแต่นั้น ${ss} · ควรเหลือประมาณ ${prev - ss}` : 'ยังไม่มียอดนับครั้งก่อน'}</span></div>
         <div class="step"><button data-cdec="${it.id}" aria-label="ลด">−</button><input inputmode="numeric" data-cin="${it.id}" value="${v}" placeholder="0" aria-label="จำนวนที่นับได้ ${esc(it.name)}"><button data-cinc="${it.id}" aria-label="เพิ่ม">+</button></div></div>`; }).join('') || '<p class="empty">ยังไม่มีสินค้าที่ตั้งให้นับสต๊อก เปิดได้ในหน้า สินค้าและราคา</p>'}
       <div class="row" style="margin-top:12px"><button class="btn" id="saveCount" ${st.length ? '' : 'disabled'}>บันทึกการนับ</button><button class="btn" id="copyCount" ${last ? '' : 'disabled'}>คัดลอกยอดนับล่าสุด</button><span id="cntMsg" class="s"></span></div>`;
    } else {
      $('ownerBox').innerHTML = `<h2>การเชื่อมต่อ Google Sheet</h2>
       <p class="s">ใส่ URL ของ Apps Script Web App และรหัสที่ตั้งไว้ใน Script Properties (TOKEN) ดูวิธีตั้งในไฟล์ README</p>
       <div class="form" style="margin:12px 0">
         <label class="full">Web App URL<input id="cUrl" value="${esc(S.conn.url)}" placeholder="https://script.google.com/macros/s/.../exec" autocapitalize="off" autocomplete="off" spellcheck="false"></label>
         <label class="full">รหัส (TOKEN)<input id="cTok" value="${esc(S.conn.token)}" autocapitalize="off" autocomplete="off" spellcheck="false"></label>
       </div>
       <div class="row"><button class="btn go" id="saveConn">บันทึกและทดสอบส่ง</button><span id="connMsg" class="s">${esc(syncErr)}</span></div>
       <p class="s" style="margin-top:16px">รอส่ง ${unsentCount(S)} รายการ · ส่งล่าสุด ${S.lastSync ? new Date(S.lastSync).toLocaleString('th-TH') : '-'}</p>
       <div class="row"><button class="btn" id="resendAll">ส่งบิลทั้งหมดในเครื่องใหม่</button></div>
       <p class="s">ใช้เมื่อสงสัยว่าข้อมูลใน Sheet ไม่ครบ ส่งซ้ำได้ไม่ทำให้ข้อมูลซ้ำ</p>`;
    }
  }
  function renderAll() { renderGrid(); renderBill(); renderToday(); renderClose(); renderOwner(); renderSync(); }

  /* ----- dialogs ----- */
  const dim = $('dim'), dlg = $('dlg');
  const openDlg = html => { dlg.innerHTML = html; dim.classList.add('on'); };
  const closeDlg = () => dim.classList.remove('on');
  function payDialog() {
    const tot = sum(basketLines());
    openDlg(`<h2>รับเงิน</h2><div class="change">ยอดที่ต้องจ่าย<b style="color:var(--ink)">${baht(tot)} บาท</b></div>
     <div>ลูกค้าให้มา (ไม่ต้องกดก็ได้)</div><div class="bills5">${[20, 50, 100, 500, 1000].map(v => `<button data-got="${v}">${v}</button>`).join('')}<button data-got="${tot}">พอดี</button></div>
     <div class="change" id="chg">แตะจำนวนเงินที่ลูกค้าให้ เพื่อดูเงินทอน</div>
     <button class="big go" id="confirmPay">บันทึกการขาย</button><button class="big ghost" data-close>กลับไปแก้รายการ</button>`);
  }
  function itemDialog(it) {
    const x = it || { name: '', price: '', packQty: '', packPrice: '', color: 0, stock: false };
    openDlg(`<h2>${it ? 'แก้ไขสินค้า' : 'เพิ่มสินค้า'}</h2><div class="form">
     <label class="full">ชื่อสินค้า<input id="fName" value="${esc(x.name)}"></label>
     <label>ราคาต่อชิ้น (บาท)<input id="fPrice" type="number" inputmode="numeric" min="0" value="${x.price || ''}"></label>
     <label>สีปุ่ม<div class="sw" id="fColor">${COLORS.map((c, i) => `<button data-c="${i}" aria-pressed="${i === x.color}" style="background:${c}" aria-label="สี ${i + 1}"></button>`).join('')}</div></label>
     <label>ราคาแพ็ก: จำนวนชิ้น<input id="fPackQ" type="number" inputmode="numeric" min="0" value="${x.packQty || ''}" placeholder="เช่น 3"></label>
     <label>ราคาแพ็ก: บาท<input id="fPackP" type="number" inputmode="numeric" min="0" value="${x.packPrice || ''}" placeholder="เช่น 20"></label>
     <label class="full chk"><input type="checkbox" id="fStock" ${x.stock ? 'checked' : ''}> นับสต๊อกสินค้านี้ (ของที่ซื้อมาขายและเก็บได้นาน)</label></div>
     <p class="s">ราคาแพ็ก เช่น 1 พวง 7 บาท 3 พวง 20 บาท ระบบคิดให้เองเมื่อกดครบ · ${it ? 'เปลี่ยนชื่อแล้ว ยอดเก่าใน Sheet ยังใช้ชื่อเดิม' : ''}</p>
     <p id="fErr" class="s" style="color:var(--red)"></p>
     <button class="big go" id="saveItem" data-id="${it ? it.id : ''}">บันทึก</button>
     ${it ? `<button class="big alt" data-askdel="${it.id}" style="color:var(--red)">ลบสินค้านี้</button>` : ''}
     <button class="big ghost" data-close>ยกเลิก</button>`);
  }
  function confirmDialog(msg, onYes) {
    openDlg(`<h2>${msg}</h2><button class="big alt" id="yes" style="color:var(--red)">ยืนยัน</button><button class="big ghost" data-close>ไม่ใช่</button>`);
    $('yes').onclick = () => { onYes(); closeDlg(); renderAll(); };
  }
  function showDone(bill) {
    lastBillId = bill.id; $('doneAmt').textContent = baht(bill.total); $('done').classList.add('on');
    clearTimeout(doneTimer); doneTimer = setTimeout(() => { $('done').classList.remove('on'); lastBillId = null; }, 60000);
  }
  function switchTab(name) {
    document.querySelectorAll('.tabs button').forEach(b => b.setAttribute('aria-selected', b.dataset.tab === name));
    document.querySelectorAll('.view').forEach(v => v.classList.toggle('on', v.id === 'v-' + name));
    renderAll(); window.scrollTo(0, 0);
  }
  function deleteBill(id) {
    const b = S.sales.find(x => x.id === id);
    S.sales = S.sales.filter(x => x.id !== id);
    if (b && !S.deleted.includes(id)) S.deleted.push(id); // sheet may already hold it
  }

  /* ----- sync ----- */
  async function sync(manual) {
    if (syncing || !S.conn.url) { renderSync(); return; }
    if (!unsentCount(S) && !manual) { renderSync(); return; }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) { syncErr = 'ไม่มีอินเทอร์เน็ต'; renderSync(); return; }
    syncing = true; renderSync();
    const payload = buildPayload(S);
    try {
      const ctl = new AbortController(); const tm = setTimeout(() => ctl.abort(), 30000);
      const res = await fetch(S.conn.url, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(payload), signal: ctl.signal });
      clearTimeout(tm);
      const out = await res.json();
      if (!out.ok) throw new Error(out.error || 'ส่งไม่สำเร็จ');
      applySyncResult(S, payload, Date.now());
      syncErr = ''; save();
      if (manual) toast('ส่งเข้า Sheet แล้ว');
    } catch (e) {
      S.sales.forEach(b => { delete b.changedAfterSend; });
      Object.values(S.closes).forEach(c => { delete c.changedAfterSend; });
      syncErr = e.name === 'AbortError' ? 'ส่งช้าเกินไป ลองใหม่ภายหลัง' : (e.message || 'ส่งไม่สำเร็จ');
      if (manual) toast('ยังส่งไม่ได้');
    } finally { syncing = false; renderAll(); }
  }

  /* ----- events ----- */
  document.addEventListener('click', e => {
    const t = e.target.closest('button'); if (!t) return;
    const d = t.dataset;
    if (t.id === 'sync') { sync(true); return; }
    if (d.tab) {
      if (d.tab === 'owner') { openDlg(`<h2>หน้าสำหรับเจ้าของร้าน</h2><p>ใช้แก้ราคา เพิ่มหรือซ่อนสินค้า นับสต๊อก และตั้งการเชื่อมต่อ ถ้าไม่ได้ตั้งใจจะแก้ ให้กด กลับไปขาย</p><button class="big alt" id="enterOwner">เข้าหน้าเจ้าของร้าน</button><button class="big go" data-close>กลับไปขาย</button>`); return; }
      switchTab(d.tab); return;
    }
    if (t.id === 'enterOwner') { closeDlg(); switchTab('owner'); return; }
    if (d.add || d.inc) {
      const id = d.add || d.inc; S.basket[id] = (S.basket[id] || 0) + 1; save(); renderGrid(); renderBill();
      if (d.add) { const tile = document.querySelector(`[data-add="${id}"]`); if (tile) { tile.classList.add('hit'); setTimeout(() => tile.classList.remove('hit'), 250); } toast('+1 ' + item(id).name); }
      return;
    }
    if (d.dec) { S.basket[d.dec] = Math.max(0, (S.basket[d.dec] || 0) - 1); save(); renderGrid(); renderBill(); return; }
    if (t.id === 'clear') { S.basket = {}; S.editing = null; save(); renderGrid(); renderBill(); return; }
    if (t.id === 'pay') {
      if (S.editing) {
        const ls = basketLines(), b = S.sales.find(x => x.id === S.editing.id);
        if (b) { b.lines = ls; b.total = sum(ls); markBill(b); }
        S.basket = {}; S.editing = null; save(); toast('แก้บิลแล้ว'); renderAll(); sync(); return;
      }
      payDialog(); return;
    }
    if ('close' in d) { closeDlg(); return; }
    if (d.got) { const tot = sum(basketLines()), g = Number(d.got); $('chg').innerHTML = g >= tot ? `ทอน<b>${baht(g - tot)} บาท</b>` : `ยังขาดอีก ${baht(tot - g)} บาท`; return; }
    if (t.id === 'confirmPay') {
      const ls = basketLines(), b = { id: uid(), date: today(), ts: Date.now(), lines: ls, total: sum(ls), dirty: true };
      S.sales.push(b); S.basket = {}; save(); closeDlg(); renderAll(); showDone(b); return;
    }
    if (t.id === 'undo') { if (!lastBillId) return; const id = lastBillId; confirmDialog('ยกเลิกบิลที่เพิ่งบันทึก?', () => { deleteBill(id); lastBillId = null; $('done').classList.remove('on'); save(); toast('ยกเลิกบิลแล้ว'); }); return; }
    if (d.delbill) { confirmDialog('ลบบิลนี้?', () => { deleteBill(d.delbill); save(); }); return; }
    if (d.editbill) {
      const b = S.sales.find(x => x.id === d.editbill); if (!b) return;
      if (basketLines().length && !S.editing) { openDlg(`<h2>มีรายการค้างอยู่ในหน้าขาย</h2><p>ให้จบบิลของลูกค้าตอนนี้ก่อน แล้วค่อยแก้บิลเก่า</p><button class="big go" data-close>ตกลง</button>`); return; }
      S.basket = {}; b.lines.forEach(l => { if (item(l.itemId)) S.basket[l.itemId] = l.qty; });
      S.editing = { id: b.id, ts: b.ts }; save(); switchTab('sell'); return;
    }
    /* close */
    if (d.di || d.dd) { const v = d.di || d.dd, cd = closeDraft(); cd.counts[v] = Math.max(0, (Number(cd.counts[v]) || 0) + (d.di ? 1 : -1)); renderClose(); return; }
    if (t.id === 'saveClose' || t.id === 'holiday') {
      const cd = closeDraft(), hol = t.id === 'holiday';
      const cash = DENOMS.reduce((s, v) => s + v * (Number(cd.counts[v]) || 0), 0);
      if (!hol && cd.float === '') { toast('ใส่เงินทอนตั้งต้นก่อน'); return; }
      const fn = () => { S.closes[cd.date] = { date: cd.date, ts: Date.now(), float: hol ? '' : Number(cd.float) || 0, ice: hol ? '' : Number(cd.ice) || 0, cash: hol ? '' : cash, counts: Object.assign({}, cd.counts), closed: hol, dirty: true, changedAfterSend: syncing || undefined }; save(); toast(hol ? 'บันทึกวันหยุดแล้ว' : 'บันทึกปิดร้านแล้ว'); sync(); };
      if (hol) confirmDialog('วันนี้ร้านหยุด?', fn); else { fn(); renderAll(); }
      return;
    }
    /* owner */
    if (d.sub) { ownerSub = d.sub; renderOwner(); return; }
    if (t.id === 'addItem') { itemDialog(null); return; }
    if (d.edit) { itemDialog(item(d.edit)); return; }
    if (d.hide) { const it = item(d.hide); it.hidden = !it.hidden; save(); renderAll(); return; }
    if (d.up || d.down) { const i = Number(d.up || d.down), j = d.up ? i - 1 : i + 1; [S.items[i], S.items[j]] = [S.items[j], S.items[i]]; save(); renderAll(); return; }
    if (d.c !== undefined && t.closest('#fColor')) { t.parentElement.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', b === t)); return; }
    if (t.id === 'saveItem') {
      const name = $('fName').value.trim(), price = Number($('fPrice').value) || 0, pq = Number($('fPackQ').value) || 0, pp = Number($('fPackP').value) || 0, stock = $('fStock').checked;
      const cb = dlg.querySelector('#fColor [aria-pressed=true]'), color = cb ? Number(cb.dataset.c) : 0;
      if (!name) { $('fErr').textContent = 'ใส่ชื่อสินค้าก่อน'; return; }
      if (S.items.some(x => x.name === name && x.id !== d.id)) { $('fErr').textContent = 'มีสินค้าชื่อนี้แล้ว'; return; }
      if ((pq > 1) !== (pp > 0)) { $('fErr').textContent = 'ราคาแพ็กต้องใส่ทั้งจำนวนชิ้นและราคา'; return; }
      if (d.id) Object.assign(item(d.id), { name, price, packQty: pq, packPrice: pp, color, stock });
      else S.items.push({ id: uid(), name, price, packQty: pq, packPrice: pp, color, stock, hidden: false });
      save(); closeDlg(); renderAll(); return;
    }
    if (d.askdel) { const it = item(d.askdel); confirmDialog(`ลบ ${esc(it.name)}? ถ้าเป็นของตามเทศกาล ใช้ ซ่อน แทนได้`, () => { S.items = S.items.filter(x => x.id !== it.id); delete S.basket[it.id]; save(); }); return; }
    if (d.cinc || d.cdec) { const id = d.cinc || d.cdec; draft[id] = Math.max(0, Number(draft[id] || 0) + (d.cinc ? 1 : -1)); renderOwner(); return; }
    if (t.id === 'saveCount') {
      const counts = {}; S.items.filter(x => x.stock).forEach(it => { if (draft[it.id] !== undefined && draft[it.id] !== '') counts[it.id] = Number(draft[it.id]); });
      if (!Object.keys(counts).length) { $('cntMsg').textContent = 'ยังไม่ได้ใส่จำนวน'; return; }
      S.counts.push({ date: today(), ts: Date.now(), counts }); S.counts = S.counts.slice(-20); draft = {}; save(); renderOwner(); $('cntMsg').textContent = 'บันทึกแล้ว'; return;
    }
    if (t.id === 'copyCount') {
      const last = S.counts[S.counts.length - 1];
      const rows = Object.entries(last.counts).map(([id, n]) => [dmy(last.date), (item(id) || { name: id }).name, n].join('\t'));
      try { navigator.clipboard.writeText(rows.join('\n')).then(() => $('cntMsg').textContent = 'คัดลอกแล้ว ' + rows.length + ' แถว', () => $('cntMsg').textContent = 'คัดลอกไม่ได้'); } catch (err) { $('cntMsg').textContent = 'คัดลอกไม่ได้'; }
      return;
    }
    if (t.id === 'saveConn') {
      S.conn = { url: $('cUrl').value.trim(), token: $('cTok').value.trim() };
      if (S.conn.url && !/^https:\/\/script\.google\.com\/macros\/s\/.+\/exec$/.test(S.conn.url)) { $('connMsg').textContent = 'URL ควรขึ้นต้นด้วย https://script.google.com/macros/s/ และลงท้ายด้วย /exec'; return; }
      save(); sync(true); return;
    }
    if (t.id === 'resendAll') { confirmDialog('ส่งบิลทั้งหมดในเครื่องใหม่?', () => { S.sales.forEach(b => { b.dirty = true; }); Object.values(S.closes).forEach(c => { c.dirty = true; }); save(); sync(true); }); return; }
  });
  document.addEventListener('input', e => {
    const ds = e.target.dataset || {};
    const clean = () => { const v = e.target.value.replace(/\D/g, ''); e.target.value = v; return v; };
    if (ds.cin) { const v = clean(); draft[ds.cin] = v === '' ? '' : Number(v); }
    if (ds.cf) { closeDraft()[ds.cf] = clean(); updateCloseNumbers(); }
    if (ds.den) { closeDraft().counts[ds.den] = clean(); updateCloseNumbers(); }
  });
  function updateCloseNumbers() {
    const cd = closeDraft(), d = today();
    const sales = S.sales.filter(s => s.date === d).reduce((t, b) => t + b.total, 0);
    const cash = DENOMS.reduce((t, v) => t + v * (Number(cd.counts[v]) || 0), 0);
    $('cCash').textContent = baht(cash);
    $('cTr').textContent = baht(sales - (cash - (Number(cd.float) || 0) + (Number(cd.ice) || 0)));
  }
  dim.addEventListener('click', e => { if (e.target === dim) closeDlg(); });
  window.addEventListener('online', () => sync());
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { renderAll(); sync(); } });
  setInterval(() => sync(), 5 * 60 * 1000);

  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  renderAll(); sync();
}
