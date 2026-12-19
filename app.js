/* pos-pwa-sheets — offline-first POS PWA for small shops and market stalls.
   Data lives in localStorage on the device; sync() sends unsent bills,
   deleted bill ids and day-close records to a Google Apps Script web app,
   which writes them into a Google Sheet. Shop-specific settings live in config.js. */
'use strict';

const CFG = (typeof window !== 'undefined' && window.POS_CONFIG) || {};
const KEY = CFG.storageKey || 'pos-pwa-sheets-v1';
const COLORS = ['#f29a1f', '#e2558c', '#2f8fd8', '#1f7a45'];
const KEEP_DAYS = 21; // synced bills older than this are dropped from the iPad
const DENOMS = CFG.denominations || [1000, 500, 100, 50, 20, 10, 5, 2, 1];
const COIN_BELOW = CFG.coinBelow || 20;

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
  let S = { items: DEFAULT_ITEMS, sales: [], deleted: [], closes: {}, counts: [], basket: {}, editing: null, conn: { url: '', token: '' }, lastSync: 0, lang: '' };
  try { const raw = localStorage.getItem(KEY); if (raw) { const o = JSON.parse(raw); if (o && Array.isArray(o.items)) S = Object.assign(S, o); } } catch (e) {}
  let lastBillId = null, doneTimer = null, ownerSub = 'items', draft = {}, syncing = false, syncErr = '';
  let cdraft = null; // day-close draft

  /* ----- language ----- */
  const I18N = window.POS_I18N || { en: {} };
  const pickLang = () => {
    if (S.lang && I18N[S.lang]) return S.lang;
    if (CFG.language && I18N[CFG.language]) return CFG.language;
    const nav = (navigator.languages || [navigator.language || 'en']).map(x => String(x).slice(0, 2).toLowerCase());
    return nav.find(x => I18N[x]) || 'en';
  };
  let LANG = pickLang();
  // t(key, {name: value}) → text in the current language, English if missing
  const t = (k, v) => {
    let s = (I18N[LANG] && I18N[LANG][k]) || (I18N.en && I18N.en[k]) || k;
    if (v) Object.keys(v).forEach(x => { s = s.split('{' + x + '}').join(v[x]); });
    return s;
  };
  const locale = () => t('_locale');

  const $ = id => document.getElementById(id);
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(S)); } catch (e) { toast(t('localSaveFail')); } };
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const num = n => Number(n || 0).toLocaleString(locale());
  const CUR = CFG.currency || { symbol: '', before: true };
  const money = n => CUR.symbol ? (CUR.before ? CUR.symbol + num(n) : num(n) + ' ' + CUR.symbol) : num(n);
  const today = () => localDate();
  const dmy = s => { const p = s.split('-').map(Number); return new Date(p[0], p[1] - 1, p[2]).toLocaleDateString(locale(), { day: 'numeric', month: 'short', year: 'numeric' }); };
  const hm = ts => new Date(ts).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' });
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  const item = id => S.items.find(x => x.id === id);
  const basketLines = () => Object.entries(S.basket).filter(([, q]) => q > 0).map(([id, q]) => { const it = item(id); return it ? { itemId: id, name: it.name, qty: q, amount: priceOf(it, q) } : null; }).filter(Boolean);
  const sum = a => a.reduce((s, l) => s + l.amount, 0);
  let toastT = null;
  const toast = msg => { const el = $('toast'); el.textContent = msg; el.classList.add('on'); clearTimeout(toastT); toastT = setTimeout(() => el.classList.remove('on'), 1000); };
  const markBill = b => { b.dirty = true; if (syncing) b.changedAfterSend = true; };

  /* static text in index.html: elements with data-i18n="key" */
  function applyStatic() {
    document.documentElement.lang = LANG;
    const title = CFG.title || t('appTitle');
    document.title = title; $('appTitle').textContent = title;
    const lb = $('langBtn');
    lb.hidden = CFG.languageSwitch === false || Object.keys(I18N).length < 2;
    lb.textContent = '🌐 ' + (I18N[LANG]._short || LANG.toUpperCase());
    lb.setAttribute('aria-label', t('language') + ': ' + (I18N[LANG]._name || LANG));
    document.querySelectorAll('[data-i18n]').forEach(el => { el.textContent = t(el.dataset.i18n); });
  }

  /* ----- render: sync badge ----- */
  function renderSync() {
    const n = unsentCount(S), el = $('sync');
    if (!S.conn.url) { el.textContent = t('notConnected'); el.className = 'warn'; return; }
    if (syncing) { el.textContent = t('sending'); el.className = ''; return; }
    if (syncErr && n) { el.textContent = t('notSent', { n }); el.className = 'warn'; return; }
    el.textContent = n ? t('waiting', { n }) : (S.lastSync ? t('sentAt', { t: hm(S.lastSync) }) : t('ready'));
    el.className = '';
  }

  /* ----- render: sell ----- */
  function renderGrid() {
    $('grid').innerHTML = S.items.filter(x => !x.hidden).map(it => {
      const q = S.basket[it.id] || 0;
      const pack = it.packQty > 1 && it.packPrice > 0 ? `<small>${esc(t('pack', { q: it.packQty, p: money(it.packPrice) }))}</small>` : '';
      const p = it.price > 0 ? `${money(it.price)}${pack}` : `<span class="warn">${t('noPrice')}</span>`;
      return `<button class="tile c${it.color}" data-add="${it.id}"><span class="nm">${esc(it.name)}</span><span class="p">${p}</span>${q ? `<span class="q">${q}</span>` : ''}</button>`;
    }).join('') || `<p class="empty">${t('noItems')}</p>`;
  }
  function renderBill() {
    const ls = basketLines(), tot = sum(ls);
    $('bill').classList.toggle('editing', !!S.editing);
    $('billTitle').textContent = S.editing ? t('billEditing', { t: hm(S.editing.ts) }) : t('billTitle');
    $('lines').innerHTML = ls.length ? ls.map(l => `<div class="line"><span class="nm">${esc(l.name)}</span><span class="amt n">${money(l.amount)}</span><div class="step"><button data-dec="${l.itemId}" aria-label="${t('less')}">−</button><span>${l.qty}</span><button data-inc="${l.itemId}" aria-label="${t('more')}">+</button></div></div>`).join('') : `<p class="empty">${t('tapToAdd')}</p>`;
    $('total').textContent = money(tot);
    $('pay').textContent = S.editing ? t('saveEdit') : t('pay');
    $('pay').disabled = !ls.length;
    $('clear').textContent = S.editing ? t('cancelEdit') : t('clear');
    $('clear').disabled = !ls.length && !S.editing;
    // bottom bar on narrow screens
    $('mcount').textContent = ls.reduce((s, l) => s + l.qty, 0);
    $('mtotal').textContent = money(tot);
    $('mpay').textContent = $('pay').textContent;
    $('mpay').disabled = !ls.length;
    document.body.classList.toggle('hasbill', ls.length > 0 || !!S.editing);
  }

  /* ----- render: today ----- */
  function renderToday() {
    const d = today(), bills = S.sales.filter(s => s.date === d);
    const agg = {}; bills.forEach(b => b.lines.forEach(l => { agg[l.name] = agg[l.name] || { q: 0, a: 0 }; agg[l.name].q += l.qty; agg[l.name].a += l.amount; }));
    const rows = Object.entries(agg).sort((a, b) => b[1].a - a[1].a);
    const tot = bills.reduce((s, b) => s + b.total, 0);
    $('todayBox').innerHTML = `<h2>${t('todayTitle', { d: dmy(d) })}</h2>
     <div class="kpis"><div>${t('salesTotal')}<b class="n">${money(tot)}</b></div><div>${t('billCount')}<b class="n">${bills.length}</b></div></div>
     ${rows.length ? `<div class="tw"><table><thead><tr><th>${t('product')}</th><th class="r">${t('qty')}</th><th class="r">${t('amount')}</th></tr></thead><tbody>${rows.map(([n, v]) => `<tr><td>${esc(n)}</td><td class="r n">${v.q}</td><td class="r n">${money(v.a)}</td></tr>`).join('')}</tbody></table></div>` : `<p class="empty">${t('noSales')}</p>`}
     <h2 style="margin-top:20px">${t('billsToday')}</h2>
     <p class="s">${t('editNote')}</p>
     ${bills.slice().reverse().map(b => `<div class="billrow"><span class="t">${hm(b.ts)}</span><span class="what">${b.lines.map(l => esc(l.name) + ' ×' + l.qty).join(', ')}${b.dirty ? ` <span class="s">· ${t('notSentTag')}</span>` : ''}</span><b class="n">${money(b.total)}</b><span class="ba"><button class="btn" data-editbill="${b.id}">${t('edit')}</button><button class="btn danger" data-delbill="${b.id}">${t('del')}</button></span></div>`).join('') || '<p class="empty">-</p>'}`;
  }

  /* ----- render: close ----- */
  function closeDraft() {
    const d = today(), c = S.closes[d];
    if (!cdraft || cdraft.date !== d) cdraft = c ? { date: d, float: c.float, ice: c.ice, counts: Object.assign({}, c.counts) } : { date: d, float: '', ice: '', counts: {} };
    return cdraft;
  }
  const closeNumbers = cd => {
    const sales = S.sales.filter(s => s.date === cd.date).reduce((s, b) => s + b.total, 0);
    const cash = DENOMS.reduce((s, v) => s + v * (Number(cd.counts[v]) || 0), 0);
    return { sales, cash, transfer: sales - (cash - (Number(cd.float) || 0) + (Number(cd.ice) || 0)) };
  };
  function renderClose() {
    const d = today(), cd = closeDraft(), saved = S.closes[d], x = closeNumbers(cd);
    $('closeBox').innerHTML = `<h2>${t('closeTitle', { d: dmy(d) })}</h2>
     ${saved ? `<p class="s">${t('lastSaved', { t: hm(saved.ts) })}${saved.closed ? ' · ' + t('closedTag') : ''} · ${saved.dirty ? t('notSentTag') : t('sentTag')}</p>` : `<p class="s">${t('closeHint')}</p>`}
     <div class="form" style="margin:12px 0">
       <label>${t('float')}<input data-cf="float" inputmode="numeric" value="${cd.float}" placeholder="0"></label>
       <label>${t('paidOut')}<input data-cf="ice" inputmode="numeric" value="${cd.ice}" placeholder="0"></label>
     </div>
     <h3>${t('countDrawer')}</h3>
     <div class="cnts">${DENOMS.map(v => `<div class="cnt"><b>${v >= COIN_BELOW ? t('note') : t('coin')} ${num(v)}</b><div class="step"><button data-dd="${v}" aria-label="${t('less')}">−</button><input inputmode="numeric" data-den="${v}" value="${cd.counts[v] || ''}" placeholder="0" aria-label="${num(v)}"><button data-di="${v}" aria-label="${t('more')}">+</button></div></div>`).join('')}</div>
     <div class="sum3">
       <div>${t('counted')}<b class="n" id="cCash">${money(x.cash)}</b></div>
       <div>${t('appSales')}<b class="n">${money(x.sales)}</b></div>
       <div class="hl">${t('expectedTransfer')}<b class="n" id="cTr">${money(x.transfer)}</b><span class="s">${t('transferFormula')}</span></div>
     </div>
     <p class="s">${t('compareHint')}</p>
     <div class="row"><button class="btn go" id="saveClose">${t('saveClose')}</button><button class="btn" id="holiday">${t('shopClosed')}</button></div>`;
  }

  /* ----- render: owner ----- */
  function renderOwner() {
    document.querySelectorAll('.sub button').forEach(b => b.setAttribute('aria-pressed', b.dataset.sub === ownerSub));
    if (ownerSub === 'items') {
      $('ownerBox').innerHTML = `<div class="row" style="justify-content:space-between"><h2>${t('subItems')}</h2><button class="btn" id="addItem">${t('addItem')}</button></div>
       <p class="s">${t('orderHint')}</p>
       ${S.items.map((it, i) => `<div class="itemrow ${it.hidden ? 'off' : ''}"><div class="mv"><button data-up="${i}" aria-label="${t('moveUp')}" ${i ? '' : 'disabled'}>▲</button><button data-down="${i}" aria-label="${t('moveDown')}" ${i < S.items.length - 1 ? '' : 'disabled'}>▼</button></div>
       <div><b style="border-left:8px solid ${COLORS[it.color]};padding-left:8px">${esc(it.name)}</b><br><span class="s">${it.price > 0 ? money(it.price) : t('noPrice')}${it.packQty > 1 && it.packPrice > 0 ? ' · ' + esc(t('pack', { q: it.packQty, p: money(it.packPrice) })) : ''}${it.stock ? ' · ' + t('stockTag') : ''}${it.hidden ? ' · ' + t('hiddenTag') : ''}</span></div>
       <div class="acts"><button data-edit="${it.id}">${t('edit')}</button><button data-hide="${it.id}">${it.hidden ? t('show') : t('hide')}</button></div></div>`).join('')}`;
    } else if (ownerSub === 'stock') {
      const st = S.items.filter(x => x.stock), last = S.counts[S.counts.length - 1];
      const soldSince = id => last ? S.sales.filter(s => s.ts > last.ts).reduce((a, b) => a + b.lines.filter(l => l.itemId === id).reduce((c, l) => c + l.qty, 0), 0) : null;
      $('ownerBox').innerHTML = `<h2>${t('stockTitle')}</h2>
       <p class="s">${t('stockHint')} · ${last ? t('lastCount', { d: dmy(last.date) + ' ' + hm(last.ts) }) : t('neverCounted')}</p>
       ${st.map(it => { const prev = last && last.counts[it.id] !== undefined ? last.counts[it.id] : null, ss = soldSince(it.id), v = draft[it.id] !== undefined ? draft[it.id] : '';
         return `<div class="cnt"><div><b>${esc(it.name)}</b><br><span class="s">${prev !== null ? t('prevCount', { p: prev, s: ss, e: prev - ss }) : t('noPrev')}</span></div>
         <div class="step"><button data-cdec="${it.id}" aria-label="${t('less')}">−</button><input inputmode="numeric" data-cin="${it.id}" value="${v}" placeholder="0" aria-label="${esc(t('countedQty', { n: it.name }))}"><button data-cinc="${it.id}" aria-label="${t('more')}">+</button></div></div>`; }).join('') || `<p class="empty">${t('noStockItems')}</p>`}
       <div class="row" style="margin-top:12px"><button class="btn" id="saveCount" ${st.length ? '' : 'disabled'}>${t('saveCount')}</button><button class="btn" id="copyCount" ${last ? '' : 'disabled'}>${t('copyCount')}</button><span id="cntMsg" class="s"></span></div>`;
    } else {
      $('ownerBox').innerHTML = `<h2>${t('connTitle')}</h2>
       <p class="s">${t('connHint')}</p>
       <div class="form" style="margin:12px 0">
         <label class="full">${t('url')}<input id="cUrl" value="${esc(S.conn.url)}" placeholder="https://script.google.com/macros/s/.../exec" autocapitalize="off" autocomplete="off" spellcheck="false"></label>
         <label class="full">${t('token')}<input id="cTok" value="${esc(S.conn.token)}" autocapitalize="off" autocomplete="off" spellcheck="false"></label>
       </div>
       <div class="row"><button class="btn go" id="saveConn">${t('saveConn')}</button><span id="connMsg" class="s">${esc(syncErr)}</span></div>
       <p class="s" style="margin-top:16px">${t('queue', { n: unsentCount(S), t: S.lastSync ? new Date(S.lastSync).toLocaleString(locale()) : '-' })}</p>
       <div class="row"><button class="btn" id="resendAll">${t('resend')}</button></div>
       <p class="s">${t('resendHint')}</p>`;
    }
  }
  function renderAll() { renderGrid(); renderBill(); renderToday(); renderClose(); renderOwner(); renderSync(); }

  /* ----- dialogs ----- */
  const dim = $('dim'), dlg = $('dlg');
  const openDlg = html => { dlg.innerHTML = html; dim.classList.add('on'); };
  const closeDlg = () => dim.classList.remove('on');
  function payDialog() {
    const tot = sum(basketLines());
    openDlg(`<h2>${t('payTitle')}</h2><div class="change">${t('amountDue')}<b style="color:var(--ink)">${money(tot)}</b></div>
     <div>${t('gave')}</div><div class="bills5">${(CFG.quickCash || [20, 50, 100, 500, 1000]).map(v => `<button data-got="${v}">${num(v)}</button>`).join('')}<button data-got="${tot}">${t('exact')}</button></div>
     <div class="change" id="chg">${t('tapForChange')}</div>
     <button class="big go" id="confirmPay">${t('saveSale')}</button><button class="big ghost" data-close>${t('backToBill')}</button>`);
  }
  function itemDialog(it) {
    const x = it || { name: '', price: '', packQty: '', packPrice: '', color: 0, stock: false };
    openDlg(`<h2>${it ? t('editItem') : t('newItem')}</h2><div class="form">
     <label class="full">${t('name')}<input id="fName" value="${esc(x.name)}"></label>
     <label>${t('price')}<input id="fPrice" type="number" inputmode="decimal" min="0" value="${x.price || ''}"></label>
     <label>${t('color')}<div class="sw" id="fColor">${COLORS.map((c, i) => `<button data-c="${i}" aria-pressed="${i === x.color}" style="background:${c}" aria-label="${t('color')} ${i + 1}"></button>`).join('')}</div></label>
     <label>${t('packQty')}<input id="fPackQ" type="number" inputmode="numeric" min="0" value="${x.packQty || ''}" placeholder="3"></label>
     <label>${t('packPrice')}<input id="fPackP" type="number" inputmode="decimal" min="0" value="${x.packPrice || ''}" placeholder="20"></label>
     <label class="full chk"><input type="checkbox" id="fStock" ${x.stock ? 'checked' : ''}> ${t('stockCheck')}</label></div>
     <p class="s">${t('packHint')}${it ? ' ' + t('renameHint') : ''}</p>
     <p id="fErr" class="s" style="color:var(--red)"></p>
     <button class="big go" id="saveItem" data-id="${it ? it.id : ''}">${t('save')}</button>
     ${it ? `<button class="big alt" data-askdel="${it.id}" style="color:var(--red)">${t('deleteItem')}</button>` : ''}
     <button class="big ghost" data-close>${t('cancel')}</button>`);
  }
  function confirmDialog(msg, onYes) {
    openDlg(`<h2>${msg}</h2><button class="big alt" id="yes" style="color:var(--red)">${t('confirm')}</button><button class="big ghost" data-close>${t('no')}</button>`);
    $('yes').onclick = () => { onYes(); closeDlg(); renderAll(); };
  }
  function showDone(bill) {
    lastBillId = bill.id; $('doneTxt').textContent = t('saved') + ' ' + money(bill.total); $('done').classList.add('on');
    clearTimeout(doneTimer); doneTimer = setTimeout(() => { $('done').classList.remove('on'); lastBillId = null; }, 60000);
  }
  function switchTab(name) {
    document.querySelectorAll('.tabs button').forEach(b => b.setAttribute('aria-selected', b.dataset.tab === name));
    document.querySelectorAll('.view').forEach(v => v.classList.toggle('on', v.id === 'v-' + name));
    document.body.dataset.tab = name;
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
    if (navigator.onLine === false) { syncErr = t('noInternet'); renderSync(); return; }
    syncing = true; renderSync();
    const payload = buildPayload(S);
    try {
      const ctl = new AbortController(); const tm = setTimeout(() => ctl.abort(), 30000);
      const res = await fetch(S.conn.url, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(payload), signal: ctl.signal });
      clearTimeout(tm);
      const out = await res.json();
      if (!out.ok) throw new Error(out.error || t('sendFailed'));
      applySyncResult(S, payload, Date.now());
      syncErr = ''; save();
      if (manual) toast(t('sentToast'));
    } catch (e) {
      S.sales.forEach(b => { delete b.changedAfterSend; });
      Object.values(S.closes).forEach(c => { delete c.changedAfterSend; });
      syncErr = e.name === 'AbortError' ? t('timedOut') : (e.message || t('sendFailed'));
      if (manual) toast(t('notSentToast'));
    } finally { syncing = false; renderAll(); }
  }

  /* ----- events ----- */
  document.addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    const d = b.dataset;
    if (b.id === 'sync') { sync(true); return; }
    if (d.tab) {
      if (d.tab === 'owner') { openDlg(`<h2>${t('ownerTitle')}</h2><p>${t('ownerBody')}</p><button class="big alt" id="enterOwner">${t('enterOwner')}</button><button class="big go" data-close>${t('backToSell')}</button>`); return; }
      switchTab(d.tab); return;
    }
    if (b.id === 'langBtn') { openDlg(`<h2>${t('language')}</h2>${Object.keys(I18N).map(k => `<button class="big ${k === LANG ? 'go' : 'alt'}" data-lang="${k}" lang="${k}">${esc((I18N[k]._short || k.toUpperCase()) + ' · ' + (I18N[k]._name || k))}</button>`).join('')}<button class="big ghost" data-close>${t('cancel')}</button>`); return; }
    if (b.id === 'enterOwner') { closeDlg(); switchTab('owner'); return; }
    if (d.add || d.inc) {
      const id = d.add || d.inc; S.basket[id] = (S.basket[id] || 0) + 1; save(); renderGrid(); renderBill();
      if (d.add) { const tile = document.querySelector(`[data-add="${id}"]`); if (tile) { tile.classList.add('hit'); setTimeout(() => tile.classList.remove('hit'), 250); } toast(t('added', { n: item(id).name })); }
      return;
    }
    if (d.dec) { S.basket[d.dec] = Math.max(0, (S.basket[d.dec] || 0) - 1); save(); renderGrid(); renderBill(); return; }
    if (b.id === 'clear') { S.basket = {}; S.editing = null; save(); renderGrid(); renderBill(); return; }
    if (b.id === 'mview') { $('bill').scrollIntoView({ behavior: 'smooth', block: 'start' }); return; }
    if (b.id === 'pay' || b.id === 'mpay') {
      if (S.editing) {
        const ls = basketLines(), bill = S.sales.find(x => x.id === S.editing.id);
        if (bill) { bill.lines = ls; bill.total = sum(ls); markBill(bill); }
        S.basket = {}; S.editing = null; save(); toast(t('billEdited')); renderAll(); sync(); return;
      }
      payDialog(); return;
    }
    if ('close' in d) { closeDlg(); return; }
    if (d.got) { const tot = sum(basketLines()), g = Number(d.got); $('chg').innerHTML = g >= tot ? `${t('change')}<b>${money(g - tot)}</b>` : t('short', { a: money(tot - g) }); return; }
    if (b.id === 'confirmPay') {
      const ls = basketLines(), bill = { id: uid(), date: today(), ts: Date.now(), lines: ls, total: sum(ls), dirty: true };
      S.sales.push(bill); S.basket = {}; save(); closeDlg(); renderAll(); showDone(bill); return;
    }
    if (b.id === 'undo') { if (!lastBillId) return; const id = lastBillId; confirmDialog(t('confirmUndo'), () => { deleteBill(id); lastBillId = null; $('done').classList.remove('on'); save(); toast(t('billUndone')); }); return; }
    if (d.delbill) { confirmDialog(t('confirmDelBill'), () => { deleteBill(d.delbill); save(); }); return; }
    if (d.editbill) {
      const bill = S.sales.find(x => x.id === d.editbill); if (!bill) return;
      if (basketLines().length && !S.editing) { openDlg(`<h2>${t('finishFirst')}</h2><p>${t('finishFirstBody')}</p><button class="big go" data-close>${t('ok')}</button>`); return; }
      S.basket = {}; bill.lines.forEach(l => { if (item(l.itemId)) S.basket[l.itemId] = l.qty; });
      S.editing = { id: bill.id, ts: bill.ts }; save(); switchTab('sell'); return;
    }
    /* close */
    if (d.di || d.dd) { const v = d.di || d.dd, cd = closeDraft(); cd.counts[v] = Math.max(0, (Number(cd.counts[v]) || 0) + (d.di ? 1 : -1)); renderClose(); return; }
    if (b.id === 'saveClose' || b.id === 'holiday') {
      const cd = closeDraft(), hol = b.id === 'holiday', x = closeNumbers(cd);
      if (!hol && cd.float === '') { toast(t('needFloat')); return; }
      const fn = () => { S.closes[cd.date] = { date: cd.date, ts: Date.now(), float: hol ? '' : Number(cd.float) || 0, ice: hol ? '' : Number(cd.ice) || 0, cash: hol ? '' : x.cash, counts: Object.assign({}, cd.counts), closed: hol, dirty: true, changedAfterSend: syncing || undefined }; save(); toast(hol ? t('closedSaved') : t('closeSaved')); sync(); };
      if (hol) confirmDialog(t('confirmClosed'), fn); else { fn(); renderAll(); }
      return;
    }
    /* owner */
    if (d.sub) { ownerSub = d.sub; renderOwner(); return; }
    if (d.lang) { S.lang = d.lang; LANG = pickLang(); save(); closeDlg(); applyStatic(); renderAll(); return; }
    if (b.id === 'addItem') { itemDialog(null); return; }
    if (d.edit) { itemDialog(item(d.edit)); return; }
    if (d.hide) { const it = item(d.hide); it.hidden = !it.hidden; save(); renderAll(); return; }
    if (d.up || d.down) { const i = Number(d.up || d.down), j = d.up ? i - 1 : i + 1; [S.items[i], S.items[j]] = [S.items[j], S.items[i]]; save(); renderAll(); return; }
    if (d.c !== undefined && b.closest('#fColor')) { b.parentElement.querySelectorAll('button').forEach(x => x.setAttribute('aria-pressed', x === b)); return; }
    if (b.id === 'saveItem') {
      const name = $('fName').value.trim(), price = Number($('fPrice').value) || 0, pq = Number($('fPackQ').value) || 0, pp = Number($('fPackP').value) || 0, stock = $('fStock').checked;
      const cb = dlg.querySelector('#fColor [aria-pressed=true]'), color = cb ? Number(cb.dataset.c) : 0;
      if (!name) { $('fErr').textContent = t('errName'); return; }
      if (S.items.some(x => x.name === name && x.id !== d.id)) { $('fErr').textContent = t('errDup'); return; }
      if ((pq > 1) !== (pp > 0)) { $('fErr').textContent = t('errPack'); return; }
      if (d.id) Object.assign(item(d.id), { name, price, packQty: pq, packPrice: pp, color, stock });
      else S.items.push({ id: uid(), name, price, packQty: pq, packPrice: pp, color, stock, hidden: false });
      save(); closeDlg(); renderAll(); return;
    }
    if (d.askdel) { const it = item(d.askdel); confirmDialog(esc(t('confirmDelItem', { n: it.name })), () => { S.items = S.items.filter(x => x.id !== it.id); delete S.basket[it.id]; save(); }); return; }
    if (d.cinc || d.cdec) { const id = d.cinc || d.cdec; draft[id] = Math.max(0, Number(draft[id] || 0) + (d.cinc ? 1 : -1)); renderOwner(); return; }
    if (b.id === 'saveCount') {
      const counts = {}; S.items.filter(x => x.stock).forEach(it => { if (draft[it.id] !== undefined && draft[it.id] !== '') counts[it.id] = Number(draft[it.id]); });
      if (!Object.keys(counts).length) { $('cntMsg').textContent = t('nothingEntered'); return; }
      S.counts.push({ date: today(), ts: Date.now(), counts }); S.counts = S.counts.slice(-20); draft = {}; save(); renderOwner(); $('cntMsg').textContent = t('countSaved'); return;
    }
    if (b.id === 'copyCount') {
      const last = S.counts[S.counts.length - 1];
      const rows = Object.entries(last.counts).map(([id, n]) => [last.date, (item(id) || { name: id }).name, n].join('\t'));
      try { navigator.clipboard.writeText(rows.join('\n')).then(() => { $('cntMsg').textContent = t('copied', { n: rows.length }); }, () => { $('cntMsg').textContent = t('copyFail'); }); } catch (err) { $('cntMsg').textContent = t('copyFail'); }
      return;
    }
    if (b.id === 'saveConn') {
      S.conn = { url: $('cUrl').value.trim(), token: $('cTok').value.trim() };
      if (S.conn.url && !/^https:\/\/script\.google\.com\/macros\/s\/.+\/exec$/.test(S.conn.url)) { $('connMsg').textContent = t('urlBad'); return; }
      save(); sync(true); return;
    }
    if (b.id === 'resendAll') { confirmDialog(t('confirmResend'), () => { S.sales.forEach(x => { x.dirty = true; }); Object.values(S.closes).forEach(c => { c.dirty = true; }); save(); sync(true); }); return; }
  });
  document.addEventListener('input', e => {
    const ds = e.target.dataset || {};
    const clean = () => { const v = e.target.value.replace(/\D/g, ''); e.target.value = v; return v; };
    if (ds.cin) { const v = clean(); draft[ds.cin] = v === '' ? '' : Number(v); }
    if (ds.cf) { closeDraft()[ds.cf] = clean(); updateCloseNumbers(); }
    if (ds.den) { closeDraft().counts[ds.den] = clean(); updateCloseNumbers(); }
  });
  function updateCloseNumbers() {
    const x = closeNumbers(closeDraft());
    $('cCash').textContent = money(x.cash);
    $('cTr').textContent = money(x.transfer);
  }
  dim.addEventListener('click', e => { if (e.target === dim) closeDlg(); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape') closeDlg(); });
  window.addEventListener('online', () => sync());
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { renderAll(); sync(); } });
  setInterval(() => sync(), 5 * 60 * 1000);

  // keep the bill panel below the sticky header whatever its height
  const hdr = document.querySelector('header');
  const setHH = () => document.documentElement.style.setProperty('--hh', hdr.offsetHeight + 'px');
  if (window.ResizeObserver) new ResizeObserver(setHH).observe(hdr); else window.addEventListener('resize', setHH);
  setHH();

  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  document.body.dataset.tab = 'sell';
  applyStatic(); renderAll(); sync();
}
