'use strict';
// ===== نسخة الموبايل والتابلت: تعمل بدون إنترنت وتزامن مع البرنامج الرئيسي =====
const TABLES = ['families', 'persons', 'housing', 'incomes', 'visits', 'family_aid_sources', 'aid_transactions', 'attachments', 'events', 'attendance'];
const M = { token: localStorage.getItem('m_token') || '', user: JSON.parse(localStorage.getItem('m_user') || 'null'), D: {}, lk: {}, dirty: {}, meta: { seq: 0, last: null, device: null }, view: 'home', arg: null, q: '', server: localStorage.getItem('m_server') || '', fs: '', fp: '', fpr: '' };
const $ = (s, r = document) => r.querySelector(s), $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const today = () => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
const norm = s => String(s || '').replace(/[\u064B-\u0652\u0640]/g, '').replace(/[أإآٱ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه').replace(/\s+/g, ' ').trim().toLowerCase();
const uuid = () => { const b = crypto.getRandomValues(new Uint8Array(16)); b[6] = (b[6] & 15) | 64; b[8] = (b[8] & 63) | 128; const h = [...b].map(x => x.toString(16).padStart(2, '0')).join(''); return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`; };
function toast(msg, type = '') { const d = document.createElement('div'); d.className = type; d.textContent = msg; $('#toast').appendChild(d); setTimeout(() => d.remove(), 3200); }
const fail = e => toast(e.message || String(e), 'err');
const name = (t, id) => { const r = (M.lk[t] || []).find(x => x.id == id); return r ? r.name : ''; };
const live = t => (M.D[t] || []).filter(r => !r.deleted);

// ---- التخزين المحلي (IndexedDB) ----
let _db;
function idb() { return _db || (_db = new Promise((res, rej) => { const r = indexedDB.open('families-mobile', 1); r.onupgradeneeded = () => r.result.createObjectStore('kv'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); })); }
async function kvGet(k) { const db = await idb(); return new Promise((res, rej) => { const q = db.transaction('kv').objectStore('kv').get(k); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); }); }
async function kvSet(k, v) { const db = await idb(); return new Promise((res, rej) => { const t = db.transaction('kv', 'readwrite'); t.objectStore('kv').put(v, k); t.oncomplete = res; t.onerror = () => rej(t.error); }); }
async function loadAll() {
  M.meta = Object.assign(M.meta, (await kvGet('meta')) || {}); M.lk = (await kvGet('lk')) || {}; M.dirty = (await kvGet('dirty')) || {};
  for (const t of TABLES) M.D[t] = (await kvGet(t)) || [];
  if (!M.meta.device) { M.meta.device = 'm-' + uuid(); await kvSet('meta', M.meta); }
}
const persist = async (...ts) => { for (const t of ts) await kvSet(t, M.D[t]); await kvSet('dirty', M.dirty); };
const pendingCount = () => Object.keys(M.dirty).length;

async function saveLocal(t, row) {
  const now = Date.now(); row.updated_at = now; row.deleted = row.deleted || 0; row.device = M.meta.device;
  if (!row.id) { row.id = uuid(); row.created_at = now; }
  const arr = M.D[t], i = arr.findIndex(r => r.id === row.id);
  if (i >= 0) arr[i] = { ...arr[i], ...row }; else arr.push(row);
  M.dirty[t + ':' + row.id] = { table: t, row: arr[i >= 0 ? i : arr.length - 1] };
  await persist(t); return row;
}
async function applyIncoming(changes, markDirty = false) {
  const touched = new Set(); let n = 0;
  const idx = {}; for (const t of TABLES) { idx[t] = new Map(M.D[t].map((r, i) => [r.id, i])); }
  for (const c of changes || []) {
    const t = c.table; if (!idx[t] || !c.row) continue;
    const i = idx[t].get(c.row.id);
    if (i != null) { const lu = M.D[t][i].updated_at || 0, iu = c.row.updated_at || 0; if (lu > iu || (lu === iu && M.dirty[t + ':' + c.row.id])) continue; M.D[t][i] = c.row; }
    else { M.D[t].push(c.row); idx[t].set(c.row.id, M.D[t].length - 1); }
    delete M.dirty[t + ':' + c.row.id]; touched.add(t); n++;
  }
  await persist(...touched); return n;
}

// ---- الاتصال بالبرنامج الرئيسي ----
async function api(method, url, body) {
  let res; try { res = await fetch(M.server + url, { method, headers: { 'content-type': 'application/json', 'x-token': M.token }, body: body ? JSON.stringify(body) : undefined }); } catch (e) { throw new Error('لا يوجد اتصال بالبرنامج الرئيسي'); }
  const j = await res.json().catch(() => ({}));
  if (res.status === 404 && !j.error) throw new Error('هذا العنوان ليس البرنامج الرئيسي');
  if (res.status === 401 && url !== '/api/login') { M.token = ''; localStorage.removeItem('m_token'); const e = new Error('انتهت الجلسة، سجّل الدخول لإكمال المزامنة'); e.auth = true; throw e; }
  if (!res.ok) throw new Error(j.error || 'خطأ');
  return j;
}
let syncing = false;
async function sync(silent) {
  if (!M.token) { syncLogin(); return; }
  if (syncing) return; syncing = true; const btn = $('#syncbtn'); if (btn) btn.textContent = '⏳';
  try {
    const changes = Object.values(M.dirty); let pushed = 0;
    if (changes.length) { const r = await api('POST', '/api/sync/push', { changes }); pushed = changes.length; M.dirty = {}; await kvSet('dirty', M.dirty); if (r.errors) toast(`${r.errors} سجل لم يُقبل`, 'err'); }
    const p = await api('GET', `/api/sync/pull?since=${M.meta.seq}&lookups=1`);
    const got = await applyIncoming(p.changes);
    if (p.lookups) { M.lk = p.lookups; await kvSet('lk', M.lk); }
    M.meta.seq = p.seq; M.meta.last = Date.now(); await kvSet('meta', M.meta);
    if (!silent) toast(`تمت المزامنة ✔ (أُرسل ${pushed} — وصل ${got})`, 'ok');
  } catch (e) { if (e.auth) { loginView(); } fail(e); } finally { syncing = false; render(); }
}

function syncLogin() {
  const warn = location.protocol === 'https:' ? '<div class="help">أنت تستخدم النسخة المثبّتة من موقع آمن (https)، والمتصفح قد يمنع الاتصال المباشر بالبرنامج الرئيسي. إن لم تنجح المزامنة المباشرة استخدم <b>ملفات المزامنة</b> من شاشة المزامنة.</div>' : '';
  sheet('الاتصال بالبرنامج الرئيسي', `${warn}${inp('عنوان البرنامج الرئيسي', 'server', M.server || (location.protocol.startsWith('http') && location.hostname !== 'localhost' && location.protocol === 'http:' ? location.origin : ''), 'text', 'dir="ltr" placeholder="http://192.168.1.10:4545"')}${inp('اسم المستخدم', 'u', M.user && !M.user.local ? M.user.username : '')}${inp('كلمة السر', 'p', '', 'password')}`,
    [{ text: 'اتصال ومزامنة', cls: 'pri', fn: async b => {
      const v = read(b); let sv = v.server.replace(/\/+$/, ''); if (sv && !/^https?:\/\//.test(sv)) sv = 'http://' + sv; M.server = sv; localStorage.setItem('m_server', sv);
      const r = await api('POST', '/api/login', { username: v.u, password: v.p }); M.token = r.token; M.user = r.user; localStorage.setItem('m_token', r.token); localStorage.setItem('m_user', JSON.stringify(r.user)); setTimeout(() => sync(), 50);
    } }, { text: 'إلغاء', fn: () => { } }]);
}

// ---- الدخول ----
function loginView() {
  $('#app').innerHTML = `<div class="login"><form id="lf"><div class="x">✝</div><h2 style="color:var(--navy);margin:6px 0">متابعة الأسر</h2>
    <div class="fld"><input type="text" name="u" placeholder="اسم المستخدم" autocomplete="username"></div><div class="fld"><input type="password" name="p" placeholder="كلمة السر" autocomplete="current-password"></div>
    <button class="btn pri full">دخول</button><p id="le" style="color:var(--bad);min-height:20px"></p>${M.meta.last || M.user ? '<button type="button" class="btn full" id="offl">متابعة بدون اتصال (البيانات المحفوظة)</button>' : ''}<hr style="border:0;border-top:1px solid var(--line);margin:14px 0"><button type="button" class="btn full" id="imp">📥 أول استخدام: استيراد ملف البيانات</button><input type="file" id="impf" accept=".json" style="display:none"><p style="font-size:12px;color:var(--mut)">صدّر الملف من البرنامج الرئيسي (المزامنة والشبكة ← تصدير كل البيانات) وانقله للموبايل. بعدها يعمل التطبيق كاملًا بدون اتصال.</p></form></div>`;
  $('#lf').onsubmit = async e => {
    e.preventDefault(); const f = e.target;
    try {
      const r = await api('POST', '/api/login', { username: $('[name=u]', f).value.trim(), password: $('[name=p]', f).value });
      M.token = r.token; M.user = r.user; localStorage.setItem('m_token', r.token); localStorage.setItem('m_user', JSON.stringify(r.user));
      await boot(true);
    } catch (er) { $('#le').textContent = er.message; }
  };
  if ($('#offl')) $('#offl').onclick = () => { if (!M.user) { M.user = { username: 'محلي', local: true }; localStorage.setItem('m_user', JSON.stringify(M.user)); } boot(false); };
  $('#imp').onclick = () => $('#impf').click();
  $('#impf').onchange = async e => { const f = e.target.files[0]; if (!f) return; try { await loadAll(); const n = await importSyncFile(f); M.user = { username: 'محلي', local: true }; localStorage.setItem('m_user', JSON.stringify(M.user)); toast(`تم استيراد ${n} سجل`, 'ok'); await boot(false); } catch (er) { fail(er); } };
}

// ---- الهيكل والتنقل ----
const TABS = [['home', '🏠', 'الرئيسية'], ['families', '👨‍👩‍👧', 'الأسر'], ['followup', '🚶', 'الافتقاد'], ['attendance', '✅', 'الحضور'], ['sync', '🔄', 'المزامنة']];
function go(v, a) { M.view = v; M.arg = a || null; render(); window.scrollTo(0, 0); }
function render() {
  if (!M.user) return;
  const titles = { home: 'متابعة الأسر', families: 'الأسر', family: 'ملف الأسرة', followup: 'الافتقاد', attendance: 'الحضور', sync: 'المزامنة' };
  const pc = pendingCount();
  $('#app').innerHTML = `<div class="top">${M.view === 'family' ? '<button id="back">‹</button>' : ''}<h1>${titles[M.view] || ''}</h1>${pc ? `<span class="pend">${pc} بانتظار الإرسال</span>` : ''}<button id="syncbtn" title="مزامنة">🔄</button></div><main id="main"></main>
    <nav class="tabbar">${TABS.map(t => `<a href="#" data-v="${t[0]}" class="${M.view === t[0] || (M.view === 'family' && t[0] === 'families') ? 'on' : ''}"><b>${t[1]}</b>${t[2]}</a>`).join('')}</nav>`;
  $$('.tabbar a').forEach(a => a.onclick = e => { e.preventDefault(); go(a.dataset.v); });
  $('#syncbtn').onclick = () => sync(); if ($('#back')) $('#back').onclick = () => go('families');
  ({ home: vHome, families: vFamilies, family: vFamily, followup: vFollowup, attendance: vAttendance, sync: vSync }[M.view])($('#main'));
}
function sheet(title, html, buttons = []) {
  const s = document.createElement('div'); s.className = 'sheet';
  s.innerHTML = `<div><h3>${esc(title)}</h3><div class="sb">${html}</div><div class="row" style="margin-top:12px" id="sbtn"></div></div>`;
  const close = () => s.remove(); s.onclick = e => { if (e.target === s) close(); };
  for (const b of buttons) { const x = document.createElement('button'); x.className = 'btn ' + (b.cls || ''); x.textContent = b.text; x.onclick = async () => { try { const r = await b.fn($('.sb', s)); if (r !== false) close(); } catch (e) { fail(e); } }; $('#sbtn', s).appendChild(x); }
  document.body.appendChild(s); return { el: s, close };
}
const read = root => { const o = {}; $$('[name]', root).forEach(e => { o[e.name] = e.type === 'checkbox' ? (e.checked ? 1 : 0) : e.type === 'number' ? (e.value === '' ? null : +e.value) : e.value.trim(); }); return o; };
const opt = (list, sel, ph = '— اختر —') => `<option value="">${ph}</option>` + list.map(x => `<option value="${x.id}" ${String(x.id) === String(sel) ? 'selected' : ''}>${esc(x.name)}</option>`).join('');
const inp = (l, n, v = '', t = 'text', extra = '') => `<div class="fld"><label>${l}</label><input type="${t}" name="${n}" value="${esc(v ?? '')}" ${extra}></div>`;

// ---- الرئيسية ----
function vHome(m) {
  const fams = live('families').filter(f => !f.hidden), ps = live('persons');
  m.innerHTML = `<div class="stats"><div class="stat"><b>${fams.length}</b><span>أسرة</span></div><div class="stat"><b>${ps.length}</b><span>فرد</span></div><div class="stat"><b>${live('visits').length}</b><span>زيارة</span></div><div class="stat"><b>${pendingCount()}</b><span>بانتظار الإرسال</span></div></div>
    <div class="card"><h3>اختصارات</h3><div class="row"><button class="btn pri" id="h1">+ أسرة جديدة</button><button class="btn gold" id="h2">✅ تسجيل حضور</button></div>
    <p style="color:var(--mut);font-size:13px;margin-bottom:0">آخر مزامنة: ${M.meta.last ? new Date(M.meta.last).toLocaleString('ar-EG') : 'لم تتم بعد — اضغط 🔄 وأنت متصل بنفس شبكة البرنامج الرئيسي'}</p></div>
    ${!M.meta.last ? '<div class="help">أول مرة: وأنت على نفس الواي فاي مع الجهاز الرئيسي اضغط زر المزامنة 🔄 لتحميل البيانات، وبعدها يمكنك العمل بدون اتصال وإرسال ما أضفته لاحقًا.</div>' : ''}`;
  $('#h1').onclick = () => familyForm(); $('#h2').onclick = () => go('attendance');
}

const priestOf = f => f.priest_id || ((M.lk.priest_streets || []).find(x => x.street_id == f.street_id) || {}).priest_id || null;
// ---- الأسر ----
function vFamilies(m) {
  m.innerHTML = `<div class="fld"><input type="search" id="q" placeholder="ابحث بالاسم / التليفون / الباركود…" value="${esc(M.q)}"></div><div class="row" style="margin-bottom:10px"><select id="fs">${opt((M.lk.streets || []).filter(x => x.active), M.fs, 'كل الشوارع')}</select><select id="fp">${opt((M.lk.priests || []).filter(x => x.active), M.fp, 'كل الآباء')}</select></div><div class="row" style="margin-bottom:10px"><button class="btn pri" id="fnew">+ أسرة جديدة</button></div><div id="fl"></div>`;
  const draw = () => {
    const q = norm(M.q); const members = {}; live('persons').forEach(p => { (members[p.family_id] = members[p.family_id] || []).push(p); });
    let rows = live('families').filter(f => !f.hidden);
    if (q) rows = rows.filter(f => norm(f.name).includes(q) || (f.phone || '').includes(M.q.trim()) || (members[f.id] || []).some(p => norm(p.name).includes(q) || p.barcode === M.q.trim() || (p.national_id || '').includes(M.q.trim())));
    if (M.fs) rows = rows.filter(f => f.street_id == M.fs);
    if (M.fp) rows = rows.filter(f => priestOf(f) == M.fp);
    rows.sort((a, b) => a.name.localeCompare(b.name, 'ar'));
    $('#fl').innerHTML = `<div class="card">${rows.slice(0, 80).map(f => `<div class="item" data-f="${f.id}"><div class="t"><b>${esc(f.name)}</b><small>${esc(name('churches', f.church_id))}${f.street_id ? ' — ' + esc(name('streets', f.street_id)) : ''}</small></div><span class="badge">${(members[f.id] || []).length} أفراد</span>${M.dirty['families:' + f.id] ? '<span class="badge warn">جديد</span>' : ''}</div>`).join('') || '<div style="text-align:center;color:var(--mut)">لا توجد نتائج</div>'}${rows.length > 80 ? `<p style="text-align:center;color:var(--mut)">يُعرض أول 80 من ${rows.length} — استخدم البحث</p>` : ''}</div>`;
    $$('[data-f]').forEach(d => d.onclick = () => go('family', d.dataset.f));
  };
  $('#fs').onchange = e => { M.fs = e.target.value; draw(); }; $('#fp').onchange = e => { M.fp = e.target.value; draw(); };
  $('#q').oninput = e => { M.q = e.target.value; draw(); }; $('#fnew').onclick = () => familyForm(); draw();
}
function familyForm(f) {
  const isNew = !f; f = f || { church_id: (M.lk.churches || []).find(c => c.active)?.id, governorate_id: 10 };
  const s = sheet(isNew ? 'أسرة جديدة' : 'تعديل بيانات الأسرة', `${inp('اسم الأسرة *', 'name', f.name)}
    <div class="fld"><label>الكنيسة</label><select name="church_id">${opt((M.lk.churches || []).filter(c => c.active || c.id == f.church_id), f.church_id)}</select></div>
    <div class="fld"><label>القرية</label><select name="village_id" id="fv">${opt(M.lk.villages || [], f.village_id)}</select></div>
    <div class="fld"><label>الشارع</label><select name="street_id" id="fs"></select></div>${inp('العنوان التفصيلي', 'address', f.address)}${inp('التليفون', 'phone', f.phone, 'text', 'inputmode="tel"')}
    <div class="fld"><label>ملاحظات</label><textarea name="notes_general">${esc(f.notes_general || '')}</textarea></div>`,
    [{ text: 'حفظ', cls: 'pri', fn: async b => { const v = read(b); if (!v.name) throw new Error('اسم الأسرة مطلوب'); const r = await saveLocal('families', { ...f, ...v, governorate_id: f.governorate_id }); toast('تم الحفظ (سيُرسل عند المزامنة)', 'ok'); if (isNew) go('family', r.id); else render(); } }, { text: 'إلغاء', fn: () => { } }]);
  const fv = $('#fv', s.el), fs = $('#fs', s.el);
  const fill = () => { fs.innerHTML = opt((M.lk.streets || []).filter(x => (x.active || x.id == f.street_id) && (!fv.value || !x.village_id || x.village_id == fv.value)), fs.value || f.street_id, '— بدون —'); };
  fv.onchange = () => { fs.value = ''; f.street_id = null; fill(); }; fill();
}
function vFamily(m) {
  const f = M.D.families.find(x => x.id === M.arg); if (!f || f.deleted) { m.innerHTML = '<div class="card">الأسرة غير موجودة</div>'; return; }
  const ps = live('persons').filter(p => p.family_id === f.id).sort((a, b) => (a.kind === 'parent' ? 0 : 1) - (b.kind === 'parent' ? 0 : 1));
  const vs = live('visits').filter(v => v.family_id === f.id).sort((a, b) => (b.visit_date || '').localeCompare(a.visit_date || ''));
  const hs = live('housing').find(h => h.family_id === f.id), ins = live('incomes').filter(i => i.family_id === f.id), aids = live('aid_transactions').filter(a => a.family_id === f.id).sort((a, b) => (b.aid_date || '').localeCompare(a.aid_date || ''));
  const age = p => { const b = p.birth_date || (parseNid(p.national_id) || {}).birth; if (!b) return ''; const d = new Date(b), n = new Date(); let a = n.getFullYear() - d.getFullYear(); if (n < new Date(n.getFullYear(), d.getMonth(), d.getDate())) a--; return a >= 0 && a < 120 ? a + ' سنة' : ''; };
  m.innerHTML = `<div class="card"><h3>${esc(f.name)}</h3><div style="line-height:1.9">⛪ ${esc(name('churches', f.church_id))}<br>📍 ${esc(name('villages', f.village_id))}${f.street_id ? ' — ' + esc(name('streets', f.street_id)) : ''} ${esc(f.address || '')}<br>${f.phone ? `📞 <a href="tel:${esc(f.phone)}">${esc(f.phone)}</a>` : ''}</div>
      ${f.notes_general ? `<p style="color:var(--mut)">${esc(f.notes_general)}</p>` : ''}<div class="row"><button class="btn" id="fe">✏️ تعديل</button><button class="btn gold" id="fv">+ زيارة</button></div></div>
    <div class="card"><div class="row" style="align-items:center"><h3 style="flex:1;margin:0">الأفراد (${ps.length})</h3><button class="btn pri" id="pa" style="flex:0">+ فرد</button></div>
      ${ps.map(p => `<div class="item" data-p="${p.id}"><div class="t"><b>${esc(p.name)}</b><small>${p.kind === 'parent' ? esc(p.role || 'والد/ة') : 'ابن/ابنة'} ${age(p)} ${p.barcode ? '· ' + esc(p.barcode) : '· باركود بعد المزامنة'}</small></div>${p.eligible_aid ? '<span class="badge ok">مساعدة</span>' : ''}</div>`).join('') || '<p style="color:var(--mut)">لا يوجد أفراد</p>'}</div>
    <div class="card"><div class="row" style="align-items:center"><h3 style="flex:1;margin:0">السكن</h3><button class="btn" id="hb" style="flex:0">${hs ? 'تعديل' : '+ إضافة'}</button></div>${hs ? `<p style="line-height:1.8;margin-bottom:0">${[hs.residence_type, hs.residence_status, hs.rooms ? hs.rooms + ' غرف' : '', hs.monthly_rent ? 'إيجار ' + hs.monthly_rent : '', hs.building_condition].filter(Boolean).map(esc).join(' — ')}</p>` : '<p style="color:var(--mut)">لا توجد بيانات سكن</p>'}</div>
    <div class="card"><div class="row" style="align-items:center"><h3 style="flex:1;margin:0">الدخل</h3><button class="btn" id="ib" style="flex:0">+ إضافة</button></div>${ins.map(i => `<div class="item" data-i="${i.id}"><div class="t"><b>${esc(i.source || i.type || 'دخل')}</b><small>${esc(i.main_earner || '')} ${esc(i.frequency || '')}</small></div><b>${i.amount ?? ''}</b></div>`).join('') || '<p style="color:var(--mut)">لا توجد بيانات دخل</p>'}</div>
    <div class="card"><div class="row" style="align-items:center"><h3 style="flex:1;margin:0">المساعدات (${aids.length})</h3><button class="btn" id="ab" style="flex:0">+ مساعدة</button></div>${aids.map(a => `<div class="item" data-a="${a.id}"><div class="t"><b>${esc(a.item_name || a.aid_type || 'مساعدة')}</b><small>${esc(a.aid_date || '')} ${a.end_date ? '(حتى ' + esc(a.end_date) + ')' : ''} — ${esc(name('aid_sources', a.source_id))}</small></div><b>${a.amount ?? (a.quantity || '')}</b></div>`).join('') || '<p style="color:var(--mut)">لا توجد مساعدات</p>'}</div>
    <div class="card"><h3>الزيارات (${vs.length})</h3>${vs.map(v => `<div class="item"><div class="t"><b>${esc(v.visit_date || '')}</b><small>${esc(v.visitor || '')} ${esc(v.notes || '')}</small></div></div>`).join('') || '<p style="color:var(--mut)">لا توجد زيارات</p>'}</div>`;
  $('#fe').onclick = () => familyForm(f); $('#fv').onclick = () => visitForm(f);
  $('#hb').onclick = () => housingForm(f, hs); $('#ib').onclick = () => incomeForm(f); $('#ab').onclick = () => aidForm(f);
  $$('[data-i]').forEach(d => d.onclick = () => incomeForm(f, ins.find(x => x.id === d.dataset.i))); $$('[data-a]').forEach(d => d.onclick = () => aidForm(f, aids.find(x => x.id === d.dataset.a)));
  $('#pa').onclick = () => sheet('إضافة فرد', '<div class="row"><button class="btn pri" id="k1">والد / والدة</button><button class="btn pri" id="k2">ابن / ابنة</button></div>', []).el.querySelectorAll('button').forEach(b => b.onclick = () => { b.closest('.sheet').remove(); personForm(f, null, b.id === 'k1' ? 'parent' : 'child'); });
  $$('[data-p]').forEach(d => d.onclick = () => personForm(f, M.D.persons.find(p => p.id === d.dataset.p)));
}
function housingForm(f, h) {
  h = h || {}; const yn = [['has_fridge', 'ثلاجة'], ['has_stove', 'بوتجاز'], ['has_washer', 'غسالة'], ['has_tv', 'تلفزيون'], ['has_ac', 'تكييف'], ['has_electricity', 'كهرباء'], ['has_water', 'مياه']];
  sheet('بيانات السكن', `${inp('نوع السكن', 'residence_type', h.residence_type)}${inp('حالة السكن (ملك/إيجار)', 'residence_status', h.residence_status)}${inp('نوع المبنى', 'building_type', h.building_type)}${inp('عدد الغرف', 'rooms', h.rooms, 'number')}${inp('الإيجار الشهري', 'monthly_rent', h.monthly_rent, 'number')}${inp('حالة المبنى', 'building_condition', h.building_condition)}
    ${yn.map(([k, l]) => `<label class="chk"><input type="checkbox" name="${k}" ${h[k] ? 'checked' : ''}> ${l}</label>`).join('')}<div class="fld"><label>ملاحظات</label><textarea name="notes">${esc(h.notes || '')}</textarea></div>`,
    [{ text: 'حفظ', cls: 'pri', fn: async b => { await saveLocal('housing', { ...h, ...read(b), family_id: f.id }); toast('تم الحفظ', 'ok'); render(); } }, { text: 'إلغاء', fn: () => { } }]);
}
function incomeForm(f, i) {
  i = i || {};
  sheet('مصدر دخل', `${inp('مصدر الدخل', 'source', i.source)}${inp('النوع', 'type', i.type)}${inp('صاحب الدخل', 'main_earner', i.main_earner)}${inp('المبلغ', 'amount', i.amount, 'number')}${inp('الدورية (شهري/سنوي)', 'frequency', i.frequency)}`,
    [{ text: 'حفظ', cls: 'pri', fn: async b => { await saveLocal('incomes', { ...i, ...read(b), family_id: f.id }); toast('تم الحفظ', 'ok'); render(); } }, ...(i.id ? [{ text: 'حذف', cls: 'bad', fn: async () => { if (!confirm('حذف؟')) return false; await saveLocal('incomes', { ...i, deleted: 1 }); render(); } }] : []), { text: 'إلغاء', fn: () => { } }]);
}
function aidForm(f, a) {
  a = a || {};
  sheet('مساعدة', `<div class="fld"><label>المصدر</label><select name="source_id">${opt((M.lk.aid_sources || []).filter(s => s.active || s.id == a.source_id), a.source_id)}</select></div><div class="fld"><label>الحالة</label><select name="case_id">${opt(M.lk.aid_cases || [], a.case_id)}</select></div>
    <div class="fld"><label>النوع</label><select name="aid_type">${['نقدية', 'عينية', 'علاج', 'أخرى'].map(t => `<option ${a.aid_type === t ? 'selected' : ''}>${t}</option>`).join('')}</select></div>${inp('الصنف / البيان', 'item_name', a.item_name)}${inp('المبلغ', 'amount', a.amount, 'number')}${inp('الكمية', 'quantity', a.quantity, 'number')}${inp('تاريخ الصرف', 'aid_date', a.aid_date || today(), 'date')}${inp('بداية فترة الاستحقاق', 'start_date', a.start_date, 'date')}${inp('نهاية فترة الاستحقاق', 'end_date', a.end_date, 'date')}<div class="fld"><label>ملاحظات</label><textarea name="notes">${esc(a.notes || '')}</textarea></div>`,
    [{ text: 'حفظ', cls: 'pri', fn: async b => { await saveLocal('aid_transactions', { ...a, ...read(b), family_id: f.id }); toast('تم الحفظ', 'ok'); render(); } }, ...(a.id ? [{ text: 'حذف', cls: 'bad', fn: async () => { if (!confirm('حذف؟')) return false; await saveLocal('aid_transactions', { ...a, deleted: 1 }); render(); } }] : []), { text: 'إلغاء', fn: () => { } }]);
}
function visitForm(f) {
  sheet('زيارة: ' + f.name, `${inp('التاريخ', 'visit_date', today(), 'date')}${inp('الخادم / الزائر', 'visitor', M.user.username)}<div class="fld"><label>ملاحظات</label><textarea name="notes"></textarea></div>`,
    [{ text: 'حفظ', cls: 'pri', fn: async b => { await saveLocal('visits', { ...read(b), family_id: f.id }); toast('تم تسجيل الزيارة', 'ok'); render(); } }, { text: 'إلغاء', fn: () => { } }]);
}
const GOV = { '01': 'القاهرة', '02': 'الإسكندرية', '03': 'بورسعيد', '04': 'السويس', '11': 'دمياط', '12': 'الدقهلية', '13': 'الشرقية', '14': 'القليوبية', '15': 'كفر الشيخ', '16': 'الغربية', '17': 'المنوفية', '18': 'البحيرة', '19': 'الإسماعيلية', '21': 'الجيزة', '22': 'بني سويف', '23': 'الفيوم', '24': 'المنيا', '25': 'أسيوط', '26': 'سوهاج', '27': 'قنا', '28': 'أسوان', '29': 'الأقصر', '31': 'البحر الأحمر', '32': 'الوادي الجديد', '33': 'مطروح', '34': 'شمال سيناء', '35': 'جنوب سيناء', '88': 'خارج الجمهورية' };
function parseNid(v) {
  v = String(v || '').replace(/[٠-٩]/g, d => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)); if (!/^[23]\d{13}$/.test(v)) return null;
  const y = (v[0] === '2' ? 1900 : 2000) + +v.slice(1, 3), mo = v.slice(3, 5), d = v.slice(5, 7), dt = new Date(`${y}-${mo}-${d}`); if (isNaN(dt) || dt.getMonth() + 1 !== +mo) return null;
  return { birth: `${y}-${mo}-${d}`, gender: +v[12] % 2 ? 'ذكر' : 'أنثى', gov: GOV[v.slice(7, 9)] };
}
function personForm(f, p, kind) {
  const isNew = !p; p = p || { kind }; const child = p.kind === 'child';
  const s = sheet(isNew ? (child ? 'إضافة ابن / ابنة' : 'إضافة والد / والدة') : 'تعديل: ' + p.name, `${inp('الاسم *', 'name', p.name)}
    ${child ? '' : `<div class="fld"><label>الصفة</label><select name="role">${['الزوج', 'الزوجة', 'أخرى'].map(r => `<option ${p.role === r ? 'selected' : ''}>${r}</option>`).join('')}</select></div>`}
    ${inp('الرقم القومي', 'national_id', p.national_id, 'text', 'inputmode="numeric" maxlength="14" id="nid"')}<small id="nh" style="color:var(--ok)"></small>
    <div class="fld"><label>النوع</label><select name="gender"><option value="">—</option>${['ذكر', 'أنثى'].map(g => `<option ${p.gender === g ? 'selected' : ''}>${g}</option>`).join('')}</select></div>${inp('تاريخ الميلاد', 'birth_date', p.birth_date, 'date')}${inp('التليفون', 'phone', p.phone, 'text', 'inputmode="tel"')}
    ${child ? `<div class="fld"><label>المرحلة الدراسية</label><select name="education_level_id">${opt(M.lk.education_levels || [], p.education_level_id)}</select></div>` : inp('العمل', 'work', p.work)}
    <label class="chk"><input type="checkbox" name="eligible_aid" ${p.eligible_aid ? 'checked' : ''}> مستحق للمساعدة</label><label class="chk"><input type="checkbox" name="eligible_clothes" ${p.eligible_clothes ? 'checked' : ''}> مستحق لمساعدة الملابس</label>`,
    [{ text: 'حفظ', cls: 'pri', fn: async b => { const v = read(b); if (!v.name) throw new Error('الاسم مطلوب'); await saveLocal('persons', { ...p, ...v, family_id: f.id, kind: p.kind, role: child ? 'ابن/ابنة' : v.role }); toast('تم الحفظ', 'ok'); render(); } },
      ...(!isNew ? [{ text: 'حذف', cls: 'bad', fn: async () => { if (!confirm('حذف ' + p.name + '؟')) return false; await saveLocal('persons', { ...p, deleted: 1 }); render(); } }] : []), { text: 'إلغاء', fn: () => { } }]);
  $('#nid', s.el).oninput = e => { const r = parseNid(e.target.value); if (!r) { $('#nh', s.el).textContent = ''; return; } $('[name=birth_date]', s.el).value = r.birth; $('[name=gender]', s.el).value = r.gender; $('#nh', s.el).textContent = `✔ ميلاد ${r.birth} — ${r.gender} — ${r.gov || ''}`; };
}

// ---- الافتقاد: أسر نطاق الأب الكاهن ----
function vFollowup(m) {
  const priests = (M.lk.priests || []).filter(p => p.active);
  if (!M.fpr && priests[0]) M.fpr = String(priests[0].id);
  m.innerHTML = `<div class="fld"><label>الأب الكاهن</label><select id="pr">${opt(priests, M.fpr, 'اختر')}</select></div><div id="fl"></div>`;
  const draw = () => {
    const vis = {}; live('visits').forEach(v => { if (!vis[v.family_id] || (v.visit_date || '') > vis[v.family_id]) vis[v.family_id] = v.visit_date || ''; });
    const rows = live('families').filter(f => !f.hidden && M.fpr && priestOf(f) == M.fpr).map(f => ({ f, last: vis[f.id] || '' })).sort((a, b) => name('streets', a.f.street_id).localeCompare(name('streets', b.f.street_id), 'ar') || (a.f.street_order ?? 1e9) - (b.f.street_order ?? 1e9) || a.f.name.localeCompare(b.f.name, 'ar'));
    $('#fl').innerHTML = `<div class="help">${rows.length} أسرة — مرتبة بالشارع ثم بترتيب الزيارة</div><div class="card">${rows.map(({ f, last }) => `<div class="item" data-f="${f.id}"><div class="t"><b>${esc(f.name)}</b><small>${esc(name('streets', f.street_id))} ${esc(f.address || '')} — ${last ? 'آخر زيارة ' + esc(last) : 'لم تُزر'}</small></div>${f.phone ? `<a class="btn" href="tel:${esc(f.phone)}" style="flex:0;padding:8px 12px" onclick="event.stopPropagation()">📞</a>` : ''}<button class="btn gold" data-v="${f.id}" style="flex:0;padding:8px 12px">✔ زيارة</button></div>`).join('') || '<div style="text-align:center;color:var(--mut)">لا توجد أسر في نطاقه</div>'}</div>`;
    $$('[data-f]').forEach(d => d.onclick = () => go('family', d.dataset.f));
    $$('[data-v]').forEach(b => b.onclick = e => { e.stopPropagation(); visitForm(M.D.families.find(x => x.id === b.dataset.v)); });
  };
  $('#pr').onchange = e => { M.fpr = e.target.value; draw(); }; draw();
}
// ---- الحضور (يعمل بدون اتصال) ----
function vAttendance(m) {
  const evs = live('events').sort((a, b) => (b.event_date || '').localeCompare(a.event_date || ''));
  if (!M.curEv || !evs.find(e => e.id === M.curEv)) M.curEv = evs[0] && evs[0].id;
  const canCam = window.isSecureContext && 'BarcodeDetector' in window && navigator.mediaDevices;
  m.innerHTML = `<div class="card"><div class="fld"><label>الاجتماع</label><select id="ev">${evs.map(e => `<option value="${e.id}" ${e.id === M.curEv ? 'selected' : ''}>${esc(e.event_date || '')} — ${esc(e.title)}</option>`).join('') || '<option value="">لا توجد اجتماعات — أنشئ اجتماعًا</option>'}</select></div><button class="btn full" id="evn">+ اجتماع جديد</button></div>
    ${M.curEv ? `<div class="card"><div class="fld"><label>امسح الباركود (قارئ بلوتوث/OTG) أو اكتب الكود أو الاسم</label><input type="text" id="sc" autocomplete="off" inputmode="search" placeholder="الباركود أو الاسم"></div><div id="sg"></div>
      ${canCam ? '<button class="btn full" id="cam">📷 مسح بكاميرا الجهاز</button><video id="vid" class="hide" playsinline muted style="display:none"></video>' : '<p style="color:var(--mut);font-size:13px">كاميرا المسح تتطلب فتح التطبيق عبر https. يمكنك استخدام قارئ باركود أو كتابة الكود.</p>'}<div id="rs"></div></div>
      <div class="card"><h3 id="cnt"></h3><div id="al"></div></div>` : ''}`;
  $('#ev').onchange = e => { M.curEv = e.target.value; render(); };
  $('#evn').onclick = () => sheet('اجتماع جديد', `${inp('العنوان', 'title', 'قداس')}<div class="fld"><label>النوع</label><select name="event_type">${['قداس', 'اجتماع', 'مدارس أحد', 'خدمة', 'افتقاد', 'أخرى'].map(t => `<option>${t}</option>`).join('')}</select></div>${inp('التاريخ', 'event_date', today(), 'date')}<div class="fld"><label>الكنيسة</label><select name="church_id">${opt((M.lk.churches || []).filter(c => c.active), '', 'الكل')}</select></div>`,
    [{ text: 'إنشاء', cls: 'pri', fn: async b => { const v = read(b); if (!v.title) throw new Error('العنوان مطلوب'); const r = await saveLocal('events', v); M.curEv = r.id; render(); } }, { text: 'إلغاء', fn: () => { } }]);
  if (!M.curEv) return;
  const ev = M.D.events.find(e => e.id === M.curEv);
  const list = () => { const at = live('attendance').filter(a => a.event_id === ev.id).sort((a, b) => (b.scanned_at || '').localeCompare(a.scanned_at || '')); $('#cnt').textContent = `الحاضرون (${at.length})`; $('#al').innerHTML = at.slice(0, 50).map(a => { const p = M.D.persons.find(x => x.id === a.person_id) || {}; return `<div class="item"><div class="t"><b>${esc(p.name || '')}</b><small>${esc((a.scanned_at || '').slice(11, 16))}</small></div></div>`; }).join('') || '<p style="color:var(--mut)">لم يُسجل أحد</p>'; };
  const show = (c, h) => { $('#rs').innerHTML = `<div class="res ${c}">${h}</div>`; };
  const mark = async (p, method) => {
    const fam = M.D.families.find(x => x.id === p.family_id) || {};
    if (live('attendance').some(a => a.event_id === ev.id && a.person_id === p.id)) { show('dup', `⚠️ <b>${esc(p.name)}</b><br>مسجّل حضوره من قبل`); return; }
    await saveLocal('attendance', { event_id: ev.id, person_id: p.id, scanned_at: new Date().toISOString().replace('T', ' ').slice(0, 19), method }); show('ok', `✔ <b>${esc(p.name)}</b><br>أسرة ${esc(fam.name || '')}`); list();
  };
  const byCode = c => live('persons').find(p => p.barcode === c);
  const sc = $('#sc'), sg = $('#sg'); sc.focus();
  sc.onkeydown = async e => { if (e.key !== 'Enter') return; const v = sc.value.trim(); sc.value = ''; sg.innerHTML = ''; if (!v) return; const p = /^\d{6,}$/.test(v) ? byCode(v) : null; if (p) await mark(p, 'barcode'); else if (/^\d{6,}$/.test(v)) show('bad', '❌ باركود غير معروف'); else { const f = sg.querySelector('[data-p]'); if (f) await mark(M.D.persons.find(x => x.id === f.dataset.p), 'manual'); } };
  sc.oninput = () => { const q = norm(sc.value); if (!q || /^\d{6,}$/.test(q)) { sg.innerHTML = ''; return; } const r = live('persons').filter(p => norm(p.name).includes(q)).slice(0, 6); sg.innerHTML = r.map(p => `<div class="item" data-p="${p.id}"><div class="t"><b>${esc(p.name)}</b><small>${esc((M.D.families.find(f => f.id === p.family_id) || {}).name || '')}</small></div></div>`).join(''); $$('[data-p]', sg).forEach(d => d.onclick = async () => { sg.innerHTML = ''; sc.value = ''; await mark(M.D.persons.find(x => x.id === d.dataset.p), 'manual'); }); };
  if ($('#cam')) $('#cam').onclick = async () => {
    const v = $('#vid'); try {
      const st = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } }); v.srcObject = st; v.style.display = 'block'; await v.play();
      const det = new BarcodeDetector({ formats: ['code_128', 'qr_code', 'ean_13'] }); let busy = false, stop = false;
      $('#cam').textContent = '⏹ إيقاف الكاميرا'; $('#cam').onclick = () => { stop = true; st.getTracks().forEach(t => t.stop()); render(); };
      const loop = async () => { if (stop) return; if (!busy) { busy = true; try { const r = await det.detect(v); if (r[0]) { const p = byCode(r[0].rawValue); if (p) { await mark(p, 'camera'); if (navigator.vibrate) navigator.vibrate(120); await new Promise(x => setTimeout(x, 1400)); } } } catch (e) { } busy = false; } requestAnimationFrame(loop); };
      loop();
    } catch (e) { fail(new Error('تعذر تشغيل الكاميرا')); }
  };
  list();
}

async function importSyncFile(f) {
  const d = JSON.parse(await f.text()); if (d.app !== 'families-sync') throw new Error('ملف غير صالح');
  const n = await applyIncoming(d.changes); if (d.lookups) { M.lk = d.lookups; await kvSet('lk', M.lk); }
  if (d.seq && (d.since || 0) <= M.meta.seq) M.meta.seq = Math.max(M.meta.seq, d.seq);
  M.meta.last = Date.now(); await kvSet('meta', M.meta); return n;
}
async function exportFile() {
  const body = { app: 'families-sync', version: 1, device_id: M.meta.device, exported_at: new Date().toISOString(), changes: Object.values(M.dirty) };
  const fname = 'موبايل-' + today() + '.sync.json', file = new File([JSON.stringify(body)], fname, { type: 'application/json' });
  if (navigator.canShare && navigator.canShare({ files: [file] })) { try { await navigator.share({ files: [file], title: 'ملف مزامنة الأسر' }); return true; } catch (e) { if (e.name === 'AbortError') return false; } }
  const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = fname; a.click(); return true;
}
// ---- المزامنة وملفات النقل ----
function vSync(m) {
  const pc = pendingCount();
  m.innerHTML = `<div class="card"><h3>المزامنة المباشرة</h3><p style="color:var(--mut)">اتصل بنفس شبكة الواي فاي مع الجهاز الرئيسي ثم اضغط:</p><button class="btn pri full" id="s1">🔄 مزامنة الآن (واي فاي)</button>
      <p style="margin-bottom:0">بانتظار الإرسال: <b>${pc}</b> سجل<br>آخر مزامنة: ${M.meta.last ? new Date(M.meta.last).toLocaleString('ar-EG') : '—'}</p></div>
    <div class="card"><h3>النقل بملف (بدون شبكة)</h3><div class="row"><button class="btn" id="s2">📤 إرسال ما أضفته (واتساب / ملف)</button><button class="btn" id="s3">⬆ استيراد ملف من البرنامج</button></div><input type="file" id="sf" accept=".json" style="display:none"><p style="color:var(--mut);font-size:13px;margin-bottom:0">أرسل الملف للبرنامج الرئيسي (واتساب/بلوتوث/فلاشة) واستورده من شاشة المزامنة والشبكة هناك. وللحصول على آخر بيانات من البرنامج الرئيسي: صدّر منه (كل البيانات) واستورده هنا.</p></div>
    <div class="card"><h3>المزامنة المباشرة (اختيارية)</h3><p style="color:var(--mut);margin-top:0;font-size:14px">العنوان الحالي: <b dir="ltr">${esc(M.server || 'هذا الموقع')}</b></p><button class="btn full" id="s4">⚙ الاتصال بالبرنامج الرئيسي على الواي فاي</button></div>
    <div class="card"><h3>الحساب</h3><p>المستخدم: <b>${esc(M.user.username)}</b></p><button class="btn bad full" id="lo">تسجيل خروج</button></div>`;
  $('#s1').onclick = () => sync(); $('#s4').onclick = () => syncLogin();
  $('#s2').onclick = async () => {
    if (!pc) return toast('لا توجد تغييرات لإرسالها');
    if (await exportFile() && confirm('هل تم إرسال الملف للبرنامج الرئيسي؟ (سيتم مسح قائمة الانتظار)')) { M.dirty = {}; kvSet('dirty', M.dirty).then(render); }
  };
  $('#s3').onclick = () => $('#sf').click();
  $('#sf').onchange = async e => { const f = e.target.files[0]; if (!f) return; try { const n = await importSyncFile(f); toast(`تم استيراد ${n} سجل`, 'ok'); render(); } catch (er) { fail(er); } };
  $('#lo').onclick = () => { if (pendingCount() && !confirm('يوجد بيانات لم تُرسل بعد، ستبقى محفوظة على الجهاز. متابعة؟')) return; M.token = ''; M.user = null; localStorage.removeItem('m_token'); localStorage.removeItem('m_user'); loginView(); };
}

async function boot(doSync) {
  await loadAll(); render();
  if (doSync && M.token) sync(true);
  if ('serviceWorker' in navigator && window.isSecureContext) navigator.serviceWorker.register('sw.js').catch(() => { });
}
(async () => { await loadAll(); if (M.user) { render(); if (M.token && navigator.onLine) sync(true); if ('serviceWorker' in navigator && window.isSecureContext) navigator.serviceWorker.register('sw.js').catch(() => { }); } else loginView(); })();
