// =====================================================================
//  Crystal Packaging - Face Attendance  (phone app, PWA)
//  Screens: setup (server URL) -> login (admin / supervisor) -> admin app,
//  or the full-screen face scanner on a phone registered as a scanner.
//  Every attendance time comes from the server (Google's clock); this app
//  never sends a time.
// =====================================================================
import * as FX from './face.js';

const APP_VERSION = '1.0.4';
const LS = { api: 'cp-att-api', ses: 'cp-att-session', dev: 'cp-att-device', theme: 'cp-att-theme', last: 'cp-att-last', cam: 'cp-att-camera' };
const IST = 'Asia/Kolkata';

// ------------------------------------------------------------- helpers
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
const esc = s => String(s === undefined || s === null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const store = {
  get(k) { try { const v = localStorage.getItem(k); return v === null ? null : JSON.parse(v); } catch (e) { return null; } },
  set(k, v) { try { if (v === null || v === undefined) localStorage.removeItem(k); else localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* private mode */ } },
};
const ic = id => `<svg><use href="#i-${id}"/></svg>`;
// Camera this phone uses to scan and register faces: 'environment' = back camera (the supervisor
// points the phone at the worker, the default) or 'user' = front camera (phone on a stand).
// One choice per phone, shared by the scanner, Register face and Test recognition.
const camFacing = () => (store.get(LS.cam) === 'user' ? 'user' : 'environment');
const otherFacing = f => (f === 'user' ? 'environment' : 'user');
function mirrorFor(facing, ...els) { els.forEach(el => el.classList.toggle('mirror', facing === 'user')); }
const initials = n => String(n || '?').replace(/^'/, '').split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0]).join('').toUpperCase() || '?';

let clockOffset = 0; // server time - phone time (display only; records always use server time)
const serverNow = () => Date.now() + clockOffset;
const dayFmt = new Intl.DateTimeFormat('en-CA', { timeZone: IST, year: 'numeric', month: '2-digit', day: '2-digit' });
const istDay = ms => dayFmt.format(new Date(ms));
const today = () => istDay(serverNow());
function addDays(day, n) { const d = new Date(day + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
function fmtDay(day, withWd = true) {
  if (!day) return '';
  const d = new Date(day + 'T12:00:00Z');
  return (withWd ? WD[d.getUTCDay()] + ', ' : '') + d.getUTCDate() + ' ' + MON[d.getUTCMonth()] + ' ' + d.getUTCFullYear();
}
const fmtShort = day => { if (!day) return ''; const d = new Date(day + 'T12:00:00Z'); return d.getUTCDate() + ' ' + MON[d.getUTCMonth()]; };
const fmtMonth = m => { const [y, mo] = m.split('-'); return MON[Number(mo) - 1] + ' ' + y; };
function fmtH(h) {
  if (h === '' || h === null || h === undefined || isNaN(Number(h))) return '';
  const m = Math.round(Number(h) * 60);
  return Math.floor(m / 60) + 'h ' + String(m % 60).padStart(2, '0') + 'm';
}
const mins = m => (Number(m) < 90 ? Number(m) + ' min' : fmtH(Number(m) / 60)); // 25 -> '25 min', 709 -> '11h 49m'
const CODE = { P: 'Present', HD: 'Half day', A: 'Absent', IN: 'Inside', MO: 'Missed check-out', L: 'Leave', H: 'Holiday', WO: 'Week off', NY: 'Not yet in', '': '—' };
const chip = (c, label) => `<span class="chip ${esc(c)}">${esc(label || CODE[c] || c)}</span>`;

function toast(msg, kind) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = 'toast ' + (kind || '');
  t.hidden = false;
  clearTimeout(toast.t);
  toast.t = setTimeout(() => { t.hidden = true; }, kind === 'bad' ? 5000 : 3000);
}

// ------------------------------------------------------------- server
class ApiError extends Error { constructor(code, msg) { super(msg); this.code = code; } }
function apiUrl() { return (window.CP_CONFIG && window.CP_CONFIG.API_URL) || store.get(LS.api) || ''; }

async function api(action, data, opt) {
  data = data || {};
  opt = opt || {};
  const body = Object.assign({ action: action }, data);
  if (!('token' in body) && S.ses && !opt.noAuth) body.token = S.ses.token;
  if (!('deviceToken' in body) && S.dev) body.deviceToken = S.dev.token;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), opt.timeout || 35000);
  const t0 = Date.now();
  let txt;
  try {
    // text/plain body = "simple" request: no CORS pre-flight, which Apps Script cannot answer
    const res = await fetch(apiUrl(), { method: 'POST', body: JSON.stringify(body), signal: ctrl.signal, redirect: 'follow', cache: 'no-store' });
    txt = await res.text();
  } catch (e) {
    throw new ApiError(e.name === 'AbortError' ? 'TIMEOUT' : 'NET', e.name === 'AbortError' ? 'The server did not answer in time. Check the internet and try again.' : 'No internet, or the server cannot be reached.');
  } finally {
    clearTimeout(timer);
  }
  let j;
  try { j = JSON.parse(txt); } catch (e) {
    throw new ApiError('NET', /<html/i.test(txt || '') ? 'The server answered with a web page, not data. Check the Web app URL and that access is set to "Anyone".' : 'The server gave an unreadable answer.');
  }
  if (j.serverTime) clockOffset = j.serverTime - (t0 + Date.now()) / 2;
  if (!j.ok) {
    if (j.code === 'AUTH' && !opt.keepSession && S.ses) { S.ses = null; store.set(LS.ses, null); setTimeout(() => showLogin(j.error), 0); }
    throw new ApiError(j.code || 'ERROR', j.error || 'Server error');
  }
  return j;
}

const loaded = {};
function loadScript(url) {
  if (!loaded[url]) {
    loaded[url] = new Promise((res, rej) => {
      const s = document.createElement('script');
      s.src = url; s.async = true; s.crossOrigin = 'anonymous';
      s.onload = res; s.onerror = () => { delete loaded[url]; rej(new Error('Could not load ' + url.split('/').pop() + ' (internet needed)')); };
      document.head.appendChild(s);
    });
  }
  return loaded[url];
}

// ------------------------------------------------------------- state and screens
const S = { ses: store.get(LS.ses), dev: store.get(LS.dev), lists: null, view: 'dash', args: {}, stack: [], timers: [] };
const SCREENS = ['setup', 'login', 'kiosk', 'app', 'cam'];
function show(name) {
  $('#boot').hidden = true;
  SCREENS.forEach(n => { $('#scr-' + n).hidden = n !== name; });
}

function setTheme(t) {
  if (t) document.documentElement.setAttribute('data-theme', t); else document.documentElement.removeAttribute('data-theme');
  store.set(LS.theme, null);
  try { if (t) localStorage.setItem(LS.theme, t); } catch (e) { /* ignore */ }
  updateThemeBtns();
}
function currentTheme() {
  const a = document.documentElement.getAttribute('data-theme');
  if (a) return a;
  return window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}
function updateThemeBtns() { $$('[data-act="theme"] use').forEach(u => u.setAttribute('href', currentTheme() === 'dark' ? '#i-sun' : '#i-moon')); }

// ------------------------------------------------------------- sheet (dialog)
let sheetResolve = null;
let ignorePop = 0; // popstate events caused by our own history.back() calls
function silentBack() { ignorePop++; history.back(); }
function openSheet(title, html, onReady) {
  $('#sheetTitle').textContent = title;
  $('#sheetBody').innerHTML = html;
  $('#sheet').hidden = false;
  history.pushState({ sheet: 1 }, '');
  if (onReady) onReady($('#sheetBody'));
  const f = $('#sheetBody input:not([type=checkbox]):not([readonly]), #sheetBody select, #sheetBody textarea');
  if (f && !('ontouchstart' in window)) f.focus();
  return new Promise(r => { sheetResolve = r; });
}
function closeSheet(val, fromPop) {
  if ($('#sheet').hidden) return;
  $('#sheet').hidden = true;
  $('#sheetBody').innerHTML = '';
  const r = sheetResolve;
  sheetResolve = null;
  if (!fromPop && history.state && history.state.sheet) silentBack();
  if (r) r(val);
}
async function confirmBox(title, text, okLabel, danger) {
  const p = openSheet(title, `<p>${text}</p><div class="btnrow"><button class="btn" type="button" data-act="sheetClose">Cancel</button><button class="btn ${danger ? 'danger' : 'primary'}" type="button" id="cfOk">${esc(okLabel || 'OK')}</button></div>`,
    b => { $('#cfOk', b).onclick = () => closeSheet(true); });
  return (await p) === true;
}
async function reasonBox(title, text, okLabel, min) {
  const p = openSheet(title, `<p class="muted">${text}</p><label class="field"><span>Reason (required)</span><textarea id="rsTxt" maxlength="250"></textarea></label><p class="msg" id="rsMsg"></p><div class="btnrow"><button class="btn" type="button" data-act="sheetClose">Cancel</button><button class="btn danger" type="button" id="rsOk">${esc(okLabel)}</button></div>`,
    b => { $('#rsOk', b).onclick = () => { const v = $('#rsTxt', b).value.trim(); if (v.length < (min || 5)) { $('#rsMsg', b).textContent = 'Please write at least ' + (min || 5) + ' letters.'; return; } closeSheet(v); }; });
  return p;
}
function busy(btn, on, label) {
  if (!btn) return;
  if (on) { btn.dataset.label = btn.innerHTML; btn.disabled = true; btn.innerHTML = '<span class="spin" style="width:18px;height:18px;border-width:2px"></span> ' + esc(label || 'Please wait…'); }
  else { btn.disabled = false; if (btn.dataset.label) btn.innerHTML = btn.dataset.label; }
}

// ------------------------------------------------------------- boot
async function boot() {
  updateThemeBtns();
  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
  document.addEventListener('click', onClick);
  window.addEventListener('popstate', onPop);
  $('#loginForm').addEventListener('submit', onLogin);
  $('#setupBtn').addEventListener('click', onSetup);
  if (await linkSetup()) return;
  if (!apiUrl()) return showSetup();
  if (S.dev) return startKiosk();
  if (S.ses && S.ses.exp > Date.now()) return openApp();
  showLogin();
}

// Server address from what was pasted or opened: the full /exec URL, the owner's private
// setup link (app link + "#s=<deployment id>"), or the deployment id alone. '' = not valid.
function serverFrom(text) {
  let t = String(text || '').trim();
  try { t = decodeURIComponent(t); } catch (e) { /* keep as typed */ }
  let m = t.match(/^https:\/\/script\.google\.com\/macros\/s\/([A-Za-z0-9_-]{20,})\/exec\/?$/);
  if (!m) m = t.match(/[#&]s=([A-Za-z0-9_-]{20,})\s*$/) || t.match(/^([A-Za-z0-9_-]{40,})$/);
  if (!m) { const u = t.match(/[#&]server=(https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]{20,}\/exec)\s*$/); if (u) return u[1]; }
  return m ? 'https://script.google.com/macros/s/' + m[1] + '/exec' : '';
}

// Private setup link: https://<app>/#s=<deployment id>. Opening it connects this phone
// once; the "#..." part never reaches GitHub (browsers do not send it), so the server
// address is not in the public app files. Returns true when it took over the start.
async function linkSetup() {
  if (!/[#&](s|server)=/.test(location.hash)) return false;
  const url = serverFrom(location.hash);
  history.replaceState(null, '', location.pathname + location.search); // hide it from the address bar
  if (!url || (window.CP_CONFIG && window.CP_CONFIG.API_URL)) return false;
  const had = store.get(LS.api);
  if (url === had) return false;                       // already connected to this server
  if (S.dev) return false;                             // a scanner phone never switches server from a link
  if (had && !confirm('This link connects the phone to a different attendance server. You will need to log in again. Continue?')) return false;
  if (had) { S.ses = null; store.set(LS.ses, null); }
  showSetup();
  $('#setupUrl').value = url;
  await onSetup();
  return true;
}

function showSetup(msg) {
  show('setup');
  $('#setupUrl').value = store.get(LS.api) || '';
  $('#setupMsg').textContent = msg || '';
}
async function onSetup() {
  const url = serverFrom($('#setupUrl').value);
  const m = $('#setupMsg');
  m.className = 'msg';
  if (!url) { m.textContent = 'That is not the setup link. Ask the owner for the attendance setup link and paste the whole link here.'; return; }
  $('#setupUrl').value = url;
  const btn = $('#setupBtn');
  busy(btn, true, 'Checking…');
  store.set(LS.api, url);
  try {
    const r = await api('ping', {}, { noAuth: true });
    m.className = 'msg ok';
    m.textContent = 'Connected to ' + (r.company || 'the server') + '.';
    if (r.model && r.model !== FX.MODEL) { m.className = 'msg'; m.textContent = 'Connected, but the server uses face model "' + r.model + '" and this app "' + FX.MODEL + '". Update Code.gs or the app so both match.'; busy(btn, false); return; }
    await sleep(600);
    showLogin();
  } catch (e) {
    store.set(LS.api, null);
    m.textContent = e.message;
  }
  busy(btn, false);
}

function showLogin(msg) {
  stopKiosk();
  show('login');
  $('#lgMsg').textContent = msg || '';
  $('#lgKiosk').hidden = !S.dev;
}
async function onLogin(ev) {
  ev.preventDefault();
  const btn = ev.submitter || $('#loginForm button[type=submit]');
  const u = $('#lgUser').value.trim(), p = $('#lgPass').value;
  busy(btn, true, 'Logging in…');
  $('#lgMsg').textContent = '';
  try {
    const r = await api('login', { username: u, password: p }, { noAuth: true });
    S.ses = { token: r.token, name: r.name, role: r.role, username: r.username, exp: r.exp };
    store.set(LS.ses, S.ses);
    $('#lgPass').value = '';
    openApp();
  } catch (e) {
    $('#lgMsg').textContent = e.message;
  }
  busy(btn, false);
}

// ------------------------------------------------------------- click router
const ACT = {};
function onClick(ev) {
  const el = ev.target.closest('[data-act]');
  if (!el) return;
  const fn = ACT[el.dataset.act];
  if (fn) { ev.preventDefault(); fn(el, ev); }
}
ACT.theme = () => setTheme(currentTheme() === 'dark' ? 'light' : 'dark');
ACT.sheetClose = () => closeSheet(null);
ACT.back = () => history.back();
ACT.go = el => { const v = el.dataset.view, a = el.dataset.arg ? JSON.parse(el.dataset.arg) : {}; closeSheet(null); go(v, a); };
ACT.tab = el => go(el.dataset.view, {}, true, true);

function onPop() {
  if (ignorePop > 0) { ignorePop--; return; }
  if (!$('#sheet').hidden) { closeSheet(null, true); return; }
  if (!$('#scr-cam').hidden && CAM.close) { CAM.close(); return; }
  if (S.stack.length) { const p = S.stack.pop(); go(p.view, p.args, false); }
}

// ------------------------------------------------------------- admin app
const TABS = [
  { view: 'dash', label: 'Dashboard', icon: 'dash' },
  { view: 'att', label: 'Attendance', icon: 'clock' },
  { view: 'emp', label: 'Employees', icon: 'users', admin: true },
  { view: 'rep', label: 'Reports', icon: 'chart' },
  { view: 'more', label: 'More', icon: 'more' },
];
const isAdmin = () => S.ses && S.ses.role === 'Admin';

async function openApp() {
  stopKiosk();
  show('app');
  $('#meBtn').textContent = initials(S.ses.name);
  $('#tabbar').innerHTML = TABS.filter(t => !t.admin || isAdmin()).map(t => `<button type="button" data-act="tab" data-view="${t.view}">${ic(t.icon)}<span>${t.label}</span></button>`).join('');
  try { S.lists = await api('lists'); $('#tbSub').textContent = S.lists.company; } catch (e) { if (e.code === 'AUTH') return; toast(e.message, 'bad'); }
  go('dash', {}, false, true);
}

async function loadLists() { S.lists = await api('lists'); return S.lists; }

const VIEWS = {};
const TITLES = { dash: 'Dashboard', att: 'Daily attendance', emp: 'Employees', empOne: 'Employee', rep: 'Monthly report', hist: 'Attendance history', more: 'More', devices: 'Scanner phones', shifts: 'Shifts', holidays: 'Holidays', leave: 'Leave', settings: 'Settings', audit: 'Audit log', privacy: 'Privacy and consent', server: 'Server and app' };

async function go(view, args, push, top) {
  args = args || {};
  if (push !== false && !top && S.view) { S.stack.push({ view: S.view, args: S.args }); history.pushState({ v: view }, ''); }
  if (top) S.stack = [];
  S.view = view; S.args = args;
  S.timers.forEach(clearInterval); S.timers = [];
  $('#tbTitle').textContent = TITLES[view] || '';
  $('#backBtn').hidden = !S.stack.length;
  $$('#tabbar button').forEach(b => b.setAttribute('aria-current', b.dataset.view === view || (view === 'empOne' && b.dataset.view === 'emp') || (view === 'hist' && b.dataset.view === 'rep') ? 'page' : 'false'));
  const el = $('#view');
  el.innerHTML = '<div class="empty"><div class="spin" style="margin:30px auto"></div></div>';
  window.scrollTo(0, 0);
  try {
    await VIEWS[view](el, args);
  } catch (e) {
    if (e.code === 'AUTH') return;
    el.innerHTML = `<div class="card"><p class="msg">${esc(e.message)}</p><button class="btn" type="button" data-act="retryView">${ic('refresh')} Try again</button></div>`;
  }
}
ACT.retryView = () => go(S.view, S.args, false);
ACT.me = () => {
  const dev = S.dev ? `<div class="note">This phone is also the scanner <b>${esc(S.dev.name)}</b>.</div>` : '';
  openSheet(S.ses.name, `<p class="muted">${esc(S.ses.username)} · ${esc(S.ses.role)}</p>${dev}
    <div class="btnrow">${S.dev ? `<button class="btn" type="button" data-act="openKiosk">${ic('face')} Open scanner</button>` : ''}
    <button class="btn danger" type="button" data-act="logout">${ic('logout')} Log out</button></div>`);
};
ACT.logout = async () => {
  closeSheet();
  try { await api('logout', {}, { keepSession: true }); } catch (e) { /* offline: forget anyway */ }
  S.ses = null; store.set(LS.ses, null);
  showLogin('Logged out.');
};
ACT.openKiosk = () => { closeSheet(); S.ses = null; store.set(LS.ses, null); startKiosk(); };

// ---------------- DASHBOARD
VIEWS.dash = async (el) => {
  const d = await api('dashboard');
  const k = d.kpi;
  const pct = d.monthPct === null ? '—' : Math.round(d.monthPct) + '%';
  const people = (l, extra) => l.length ? `<ul class="list">${l.slice(0, 40).map(x => `<li class="li"><span class="ava">${esc(initials(x.name))}</span><div class="grow"><b>${esc(x.name)}</b><small>${esc(x.id)} · ${esc(x.dept || '—')} · ${esc(x.shift)}</small></div><div class="end">${extra(x)}</div></li>`).join('')}</ul>` : '<p class="empty">Nobody</p>';
  const max = Math.max(1, ...d.week.map(w => w.present + w.absent));
  el.innerHTML = `
    <p class="muted small">${esc(fmtDay(d.today))}${d.holiday ? ' · ' + chip('H', 'Holiday: ' + d.holiday) : ''} · updated ${new Date().toLocaleTimeString('en-IN', { timeZone: IST, hour: '2-digit', minute: '2-digit' })}</p>
    <div class="kpis">
      <div class="kpi hero"><div class="ring" style="--p:${d.monthPct || 0}"><span>${pct}</span></div><div><small>Attendance this month (${esc(fmtMonth(d.month))})</small><b>${k.present} <i>of ${k.total} present today</i></b><i>${k.faces} faces registered · ${k.noConsent} without face consent</i></div></div>
      <div class="kpi"><small>Total employees</small><b>${k.total}</b><i>active</i></div>
      <div class="kpi"><small>Present today</small><b style="color:var(--ok)">${k.present}</b><i>${k.notYet} not yet due</i></div>
      <div class="kpi"><small>Absent today</small><b style="color:var(--bad)">${k.absent}</b><i>${k.leave} on leave</i></div>
      <div class="kpi"><small>Late today</small><b style="color:var(--warn)">${k.late}</b><i>after grace time</i></div>
      <div class="kpi"><small>Inside the factory</small><b style="color:var(--info)">${k.inside}</b><i>checked in, not out</i></div>
      <div class="kpi"><small>Checked out</small><b>${k.out}</b><i>today</i></div>
      <div class="kpi"><small>Working hours</small><b>${k.hours}</b><i>today incl. inside</i></div>
      <button class="kpi" type="button" data-act="manual"><small>No face / camera?</small><b style="font-size:18px;margin-top:6px">${ic('hand')} Manual entry</b></button>
    </div>
    ${d.lists.missed.length ? `<div class="card"><div class="card-h"><h2>${ic('alert')} Needs correction</h2><span class="chip MO">${d.lists.missed.length}</span></div><p class="muted small">Checked in but never checked out (last 7 days).</p>
      <ul class="list">${d.lists.missed.map(x => `<li><button class="li" type="button" data-act="openRec" data-date="${esc(x.date)}" data-emp="${esc(x.id)}"><span class="ava">${esc(initials(x.name))}</span><div class="grow"><b>${esc(x.name)}</b><small>${esc(fmtDay(x.date))} · in ${esc(x.in)}</small></div><div class="end">${ic('next')}</div></button></li>`).join('')}</ul></div>` : ''}
    <div class="card"><div class="card-h"><h2>${ic('users')} Inside now</h2><span class="chip IN">${k.inside}</span></div>${people(d.lists.inside, x => `<b>${esc(x.in)}</b><small>${esc(x.hoursSoFar)} h${x.date !== d.today ? ' · ' + esc(fmtShort(x.date)) : ''}</small>`)}</div>
    <div class="card"><div class="card-h"><h2>${ic('clock')} Late today</h2><span class="chip late">${k.late}</span></div>${people(d.lists.late, x => `<b>${esc(x.in)}</b><small>${esc(mins(x.late))} late</small>`)}</div>
    <div class="card"><div class="card-h"><h2>${ic('x')} Absent today</h2><span class="chip A">${k.absent}</span></div>${people(d.lists.absent, () => chip('A'))}</div>
    <div class="card"><div class="card-h"><h2>${ic('chart')} Last 7 days</h2></div>
      <div class="bars" role="img" aria-label="Present and absent per day">${d.week.map(w => `<div class="bar" title="${esc(fmtDay(w.day))}: ${w.present} present, ${w.absent} absent${w.holiday ? ' (' + esc(w.holiday) + ')' : ''}"><b>${w.present}</b><div class="stack"><i class="p" style="height:${100 * w.present / max}%"></i><i class="a" style="height:${100 * w.absent / max}%"></i></div><small>${WD[new Date(w.day + 'T12:00:00Z').getUTCDay()]}</small></div>`).join('')}</div>
      <div class="legend"><span><i style="background:var(--c-in)"></i>Present</span><span><i style="background:var(--c-abs)"></i>Absent</span></div></div>
    <div class="card"><div class="card-h"><h2>${ic('list')} Latest scans</h2></div>${d.recent.length ? `<ul class="list">${d.recent.map(x => `<li class="li"><span class="chip ${x.kind === 'in' ? 'P' : 'IN'}">${x.kind === 'in' ? 'IN' : 'OUT'}</span><div class="grow"><b>${esc(x.name)}</b><small>${esc(x.id)} · ${esc(x.how || '')}</small></div><div class="end"><b>${esc(x.time)}</b><small>${esc(fmtShort(x.t.slice(0, 10)))}</small></div></li>`).join('')}</ul>` : '<p class="empty">No scans yet</p>'}</div>`;
  S.timers.push(setInterval(() => { if (S.view === 'dash' && document.visibilityState === 'visible' && $('#sheet').hidden) go('dash', {}, false); }, 60000));
};

// ---------------- DAILY ATTENDANCE
const ATT = { date: null, dept: '', q: '', f: 'all', data: null };
VIEWS.att = async (el, args) => {
  if (args.date) ATT.date = args.date;
  if (!ATT.date) ATT.date = today();
  const depts = (S.lists && S.lists.departments) || [];
  el.innerHTML = `
    <div class="toolbar">
      <div class="datebar" style="flex:1 1 100%"><button class="iconbtn" type="button" data-act="attDay" data-n="-1" aria-label="Previous day">${ic('back')}</button><input type="date" id="attDate" value="${esc(ATT.date)}" max="${esc(today())}" aria-label="Date"><button class="iconbtn" type="button" data-act="attDay" data-n="1" aria-label="Next day">${ic('next')}</button></div>
      <div class="search"><svg><use href="#i-search"/></svg><input id="attQ" type="search" placeholder="Search name or ID" value="${esc(ATT.q)}"></div>
      <label class="field"><select id="attDept" aria-label="Department"><option value="">All departments</option>${depts.map(d => `<option ${d === ATT.dept ? 'selected' : ''}>${esc(d)}</option>`).join('')}</select></label>
    </div>
    <div id="attBody"><div class="empty"><div class="spin" style="margin:30px auto"></div></div></div>`;
  $('#attDate').onchange = e => { if (e.target.value) { ATT.date = e.target.value; go('att', {}, false); } };
  $('#attDept').onchange = e => { ATT.dept = e.target.value; go('att', {}, false); };
  $('#attQ').oninput = e => { ATT.q = e.target.value; drawAtt(); };
  ATT.data = await api('daily', { date: ATT.date, dept: ATT.dept });
  drawAtt();
};
ACT.attDay = el => { const d = addDays(ATT.date, Number(el.dataset.n)); if (d > today()) return; ATT.date = d; go('att', {}, false); };
ACT.attF = el => { ATT.f = el.dataset.f; drawAtt(); };
function drawAtt() {
  const D = ATT.data;
  const box = $('#attBody');
  if (!D || !box) return;
  const s = D.sum;
  const F = [['all', 'All', s.total], ['P', 'Present', s.P], ['IN', 'Inside', s.IN], ['late', 'Late', s.late], ['HD', 'Half day', s.HD], ['A', 'Absent', s.A], ['MO', 'Missed out', s.MO], ['L', 'Leave', s.L]];
  const q = ATT.q.trim().toLowerCase();
  const rows = D.rows.filter(r => (ATT.f === 'all' || (ATT.f === 'late' ? r.rec && r.rec.late > 0 : r.code === ATT.f)) && (!q || (r.name + ' ' + r.id).toLowerCase().includes(q)));
  const isToday = D.date === today();
  box.innerHTML = `
    <p class="muted small">${esc(fmtDay(D.date))}${D.holiday ? ' · Holiday: ' + esc(D.holiday) : ''} · hours ${esc(s.hours)} · OT ${esc(s.ot)} h</p>
    <div class="filters" role="group" aria-label="Filter">${F.map(f => `<button type="button" data-act="attF" data-f="${f[0]}" aria-pressed="${ATT.f === f[0]}">${f[1]} ${f[2] || 0}</button>`).join('')}</div>
    <div class="card" style="padding:4px 12px">${rows.length ? `<ul class="list">${rows.map(r => {
      const x = r.rec;
      const right = x ? `<b>${esc(x.in || '')}${x.out ? ' – ' + esc(x.out) : ''}</b><small>${x.hours !== '' && x.hours !== undefined ? esc(fmtH(x.hours)) : ''}${x.late > 0 ? ' · late ' + esc(x.late) + 'm' : ''}${x.ot > 0 ? ' · OT ' + esc(x.ot) + 'h' : ''}</small>` : '';
      return `<li><button class="li" type="button" data-act="openRec" data-date="${esc(D.date)}" data-emp="${esc(r.id)}"><span class="ava">${esc(initials(r.name))}</span><div class="grow"><b>${esc(r.name)}</b><small>${esc(r.id)} · ${esc(r.dept || '—')} · ${esc(r.shift)}</small></div><div class="end">${right}${chip(r.code, r.code === 'L' && r.leaveType ? 'Leave ' + r.leaveType : '')}</div></button></li>`;
    }).join('')}</ul>` : '<p class="empty">No one matches.</p>'}</div>
    <div class="btnrow">
      ${isToday ? `<button class="btn" type="button" data-act="manual">${ic('hand')} Manual entry</button>` : ''}
      <button class="btn" type="button" data-act="expDaily" data-kind="xlsx">${ic('table')} Excel</button>
      <button class="btn" type="button" data-act="expDaily" data-kind="pdf">${ic('file')} PDF</button>
      ${isAdmin() ? `<button class="btn" type="button" data-act="writeDaily">${ic('download')} Save to sheet tab</button>` : ''}
    </div>`;
}
ACT.writeDaily = async el => {
  busy(el, true, 'Writing…');
  try { await api('writeReport', { kind: 'daily', date: ATT.date }); toast('DAILY_REPORT tab updated for ' + fmtDay(ATT.date), 'ok'); } catch (e) { toast(e.message, 'bad'); }
  busy(el, false);
};

// one employee-day: details, correction, manual entry
ACT.openRec = async el => {
  const date = el.dataset.date, empId = el.dataset.emp;
  let D = ATT.data && ATT.data.date === date ? ATT.data : null;
  if (!D) { try { D = await api('daily', { date: date }); } catch (e) { return toast(e.message, 'bad'); } }
  const r = D.rows.find(x => x.id === empId);
  if (!r) return toast('Not found', 'bad');
  const x = r.rec;
  const kv = x ? `<dl class="kv">
      <dt>Status</dt><dd>${chip(r.code)}</dd>
      <dt>Check-in</dt><dd>${esc(x.in || '—')} <small class="muted">${esc(x.inTs)}</small></dd>
      <dt>Check-out</dt><dd>${esc(x.out || '—')} <small class="muted">${esc(x.outTs)}</small></dd>
      <dt>Hours</dt><dd>${esc(fmtH(x.hours) || '—')}</dd>
      <dt>Late</dt><dd>${esc(x.late || 0)} min</dd><dt>Early leave</dt><dd>${esc(x.early || 0)} min</dd><dt>Overtime</dt><dd>${esc(x.ot || 0)} h</dd>
      <dt>Shift</dt><dd>${esc(x.shift)}</dd>
      <dt>In check</dt><dd class="small">${esc(x.inVer || '—')}<br><span class="muted">${esc(x.inDev)}</span></dd>
      <dt>Out check</dt><dd class="small">${esc(x.outVer || '—')}<br><span class="muted">${esc(x.outDev)}</span></dd>
      ${x.remarks ? `<dt>Remarks</dt><dd class="small">${esc(x.remarks)}</dd>` : ''}
    </dl>` : `<p>${chip(r.code, r.code === 'L' && r.leaveType ? 'Leave ' + r.leaveType : '')} No attendance record for this day.</p>`;
  const canCorrect = isAdmin() && date <= today();
  const corr = canCorrect ? `<details ${x && x.status === 'Missed Check-out' ? 'open' : ''}><summary class="btn small" style="margin:6px 0">${ic('edit')} ${x ? 'Correct times' : 'Add attendance'}</summary>
      <div class="note warn small">Every correction is saved with your name and the reason in the AUDIT_LOG.</div>
      <div class="row2"><label class="field"><span>Check-in (HH:MM)</span><input type="time" id="crIn" value="${esc(x && x.inTs ? x.inTs.slice(11, 16) : '')}"></label>
      <label class="field"><span>Check-out (HH:MM)</span><input type="time" id="crOut" value="${esc(x && x.outTs ? x.outTs.slice(11, 16) : '')}"></label></div>
      <small class="muted">A check-out earlier than the check-in is taken as the next morning (night shift). Leave check-out empty if still inside.</small>
      <label class="field"><span>Reason (required)</span><textarea id="crWhy" maxlength="250" placeholder="e.g. Forgot to scan out, confirmed by supervisor"></textarea></label>
      <p class="msg" id="crMsg"></p>
      <div class="btnrow"><button class="btn primary" type="button" id="crSave">Save correction</button>${x ? '<button class="btn danger" type="button" id="crDel">' + ic('trash') + ' Delete record</button>' : ''}</div></details>` : '';
  const manual = !x && date === today() ? `<button class="btn block" type="button" id="crManual">${ic('hand')} Manual check-in now (server time)</button>` : '';
  openSheet(r.name, `<p class="muted">${esc(r.id)} · ${esc(r.dept || '—')} · ${esc(fmtDay(date))}</p>${kv}${corr}${manual}
    <button class="btn ghost block" type="button" data-act="go" data-view="hist" data-arg='${esc(JSON.stringify({ empId: r.id }))}'>${ic('list')} Attendance history</button>`, b => {
    const save = $('#crSave', b);
    if (save) save.onclick = async () => {
      const why = $('#crWhy', b).value.trim();
      if (why.length < 5) { $('#crMsg', b).textContent = 'Write a reason (at least 5 letters).'; return; }
      if (!$('#crIn', b).value) { $('#crMsg', b).textContent = 'Check-in time is needed.'; return; }
      busy(save, true, 'Saving…');
      try {
        await api('correct', { empId: r.id, date: date, recordId: x ? x.id : '', inTime: $('#crIn', b).value, outTime: $('#crOut', b).value, reason: why });
        closeSheet(); toast('Saved', 'ok'); go(S.view, S.args, false);
      } catch (e) { $('#crMsg', b).textContent = e.message; busy(save, false); }
    };
    const del = $('#crDel', b);
    if (del) del.onclick = async () => {
      const why = await reasonBox('Delete this record?', 'The day becomes absent unless you add it again. This is written to the AUDIT_LOG.', 'Delete record');
      if (!why) return;
      try { await api('deleteRecord', { recordId: x.id, reason: why }); toast('Deleted', 'ok'); go(S.view, S.args, false); } catch (e) { toast(e.message, 'bad'); }
    };
    const man = $('#crManual', b);
    if (man) man.onclick = () => { closeSheet(); manualFlow(r.id); };
  });
};

// ---------------- MANUAL ATTENDANCE (app or scanner)
ACT.manual = () => manualFlow();
async function manualFlow(preId, kioskToken) {
  let emps;
  try { emps = (await api('employeesLite', kioskToken ? { token: kioskToken } : {})).employees; } catch (e) { return toast(e.message, 'bad'); }
  const REASONS = ['Face not recognised', 'No face consent', 'Camera / phone problem', 'Injury or face covered', 'Other'];
  return openSheet('Manual entry', `
    <div class="note small">For people the scanner cannot recognise or who did not consent to face scanning. Time = server time now. Check-in or check-out is decided automatically, like the scanner.</div>
    <div class="search" style="margin:10px 0"><svg><use href="#i-search"/></svg><input id="mnQ" type="search" placeholder="Search name or ID"></div>
    <div id="mnList" style="max-height:38vh;overflow:auto"></div>
    <label class="field"><span>Reason</span><select id="mnWhy">${REASONS.map(r => `<option>${r}</option>`).join('')}</select></label>
    <label class="field"><span>Note (optional)</span><input id="mnNote" maxlength="120"></label>
    <p class="msg" id="mnMsg"></p>
    <button class="btn primary block" type="button" id="mnGo" disabled>Mark attendance</button>`, b => {
    let pick = preId || '';
    const draw = () => {
      const q = $('#mnQ', b).value.trim().toLowerCase();
      const l = emps.filter(e => !q || (e.name + ' ' + e.id).toLowerCase().includes(q)).slice(0, 60);
      $('#mnList', b).innerHTML = l.map(e => `<button class="li" type="button" data-pick="${esc(e.id)}" style="${e.id === pick ? 'background:var(--accent-soft)' : ''}"><span class="ava">${esc(initials(e.name))}</span><div class="grow"><b>${esc(e.name)}</b><small>${esc(e.id)} · ${esc(e.dept || '—')} · ${esc(e.shift)}${e.face ? '' : ' · no face'}</small></div>${e.id === pick ? ic('check') : ''}</button>`).join('') || '<p class="empty">No match</p>';
      $('#mnGo', b).disabled = !pick;
    };
    $('#mnQ', b).oninput = draw;
    $('#mnList', b).onclick = ev => { const t = ev.target.closest('[data-pick]'); if (t) { pick = t.dataset.pick; draw(); } };
    draw();
    $('#mnGo', b).onclick = async () => {
      const btn = $('#mnGo', b);
      busy(btn, true, 'Saving…');
      const why = $('#mnWhy', b).value + ($('#mnNote', b).value.trim() ? ': ' + $('#mnNote', b).value.trim() : '');
      try {
        const res = await api('manualMark', Object.assign({ empId: pick, reason: why }, kioskToken ? { token: kioskToken } : {}));
        closeSheet();
        if (!$('#scr-kiosk').hidden) await showResult(res);
        else { toast(res.employee.name + ': ' + resultText(res).en + (res.checkIn ? ' ' + (res.checkOut || res.checkIn) : ''), res.result === 'in' || res.result === 'out' ? 'ok' : 'bad'); if (S.view === 'att' || S.view === 'dash') go(S.view, S.args, false); }
      } catch (e) { $('#mnMsg', b).textContent = e.message; busy(btn, false); }
    };
  });
}

// ---------------- EMPLOYEES
const EMP = { q: '', f: 'Active', list: null };
VIEWS.emp = async (el) => {
  preloadFace();
  EMP.list = (await api('employees')).employees;
  el.innerHTML = `<div class="toolbar"><div class="search"><svg><use href="#i-search"/></svg><input id="empQ" type="search" placeholder="Search name, ID, department" value="${esc(EMP.q)}"></div></div>
    <div class="filters" id="empF"></div><div class="card" style="padding:4px 12px" id="empList"></div>
    <button class="fab" type="button" data-act="empNew" aria-label="Add employee">${ic('plus')}</button>`;
  $('#empQ').oninput = e => { EMP.q = e.target.value; drawEmp(); };
  drawEmp();
};
ACT.empF = el => { EMP.f = el.dataset.f; drawEmp(); };
function faceBadge(e) {
  if (!e.consent) return chip('A', 'No consent');
  if (e.face === 'Yes') return e.faceOld ? chip('HD', 'Re-register face') : chip('P', 'Face ✓');
  return chip('HD', 'No face yet');
}
function drawEmp() {
  const L = EMP.list || [];
  const F = [['Active', L.filter(e => e.status === 'Active').length], ['No face', L.filter(e => e.status === 'Active' && (e.face !== 'Yes' || e.faceOld)).length], ['Inactive', L.filter(e => e.status !== 'Active').length], ['All', L.length]];
  $('#empF').innerHTML = F.map(f => `<button type="button" data-act="empF" data-f="${f[0]}" aria-pressed="${EMP.f === f[0]}">${f[0]} ${f[1]}</button>`).join('');
  const q = EMP.q.trim().toLowerCase();
  const rows = L.filter(e => (EMP.f === 'All' || (EMP.f === 'Active' && e.status === 'Active') || (EMP.f === 'Inactive' && e.status !== 'Active') || (EMP.f === 'No face' && e.status === 'Active' && (e.face !== 'Yes' || e.faceOld))) && (!q || (e.name + ' ' + e.id + ' ' + e.dept + ' ' + e.desig).toLowerCase().includes(q)));
  $('#empList').innerHTML = rows.length ? `<ul class="list">${rows.map(e => `<li><button class="li" type="button" data-act="go" data-view="empOne" data-arg='${esc(JSON.stringify({ id: e.id }))}'><span class="ava">${esc(initials(e.name))}</span><div class="grow"><b>${esc(e.name)}</b><small>${esc(e.id)} · ${esc(e.dept || '—')} · ${esc(e.desig || '')} · ${esc(e.shift)}</small></div><div class="end">${e.status === 'Active' ? faceBadge(e) : chip('WO', 'Inactive')}</div></button></li>`).join('')}</ul>` : '<p class="empty">No employees here yet. Tap + to add one.</p>';
}

VIEWS.empOne = async (el, args) => {
  preloadFace();
  if (!EMP.list) EMP.list = (await api('employees')).employees;
  let e = EMP.list.find(x => x.id === args.id);
  if (!e) { EMP.list = (await api('employees')).employees; e = EMP.list.find(x => x.id === args.id); }
  if (!e) throw new ApiError('NOT_FOUND', 'Employee not found');
  $('#tbTitle').textContent = e.name;
  el.innerHTML = `<div class="card"><div class="profile"><span class="ava" id="epPhoto">${esc(initials(e.name))}</span><div><h2>${esc(e.name)}</h2><p class="muted">${esc(e.id)} · ${esc(e.desig || '—')}</p>${e.status === 'Active' ? faceBadge(e) : chip('WO', 'Inactive since ' + fmtDay(e.exit, false))}</div></div>
    <dl class="kv"><dt>Department</dt><dd>${esc(e.dept || '—')}</dd><dt>Mobile</dt><dd>${e.mobile ? `<a href="tel:${esc(e.mobile)}">${esc(e.mobile)}</a>` : '—'}</dd><dt>Joined</dt><dd>${esc(fmtDay(e.joining, false) || '—')}</dd><dt>Shift</dt><dd>${esc(e.shift)}</dd>
    <dt>Face consent</dt><dd>${e.consent ? 'Yes, ' + esc(fmtDay(e.consentDate, false)) + ' (recorded by ' + esc(e.consentBy) + ')' : 'No' + (e.consentBy ? ' · ' + esc(e.consentBy) + ' ' + esc(fmtDay(e.consentDate, false)) : '')}</dd>
    <dt>Face data</dt><dd>${e.faceInfo ? esc(e.faceInfo.samples) + ' captures, ' + esc(e.faceInfo.on) + '<br><small class="muted">' + esc(e.faceInfo.quality || '') + '</small>' : esc(e.face || 'No')}</dd>
    ${e.notes ? `<dt>Notes</dt><dd>${esc(e.notes)}</dd>` : ''}</dl>
    ${e.faceOld ? '<div class="note warn">This face was registered with an older face model. Register it again so the scanner can recognise this person.</div>' : ''}</div>
    <div class="menu">
      ${e.status === 'Active' ? `<button type="button" data-act="enroll" data-id="${esc(e.id)}">${ic('face')}<b>${e.face === 'Yes' ? 'Update face' : 'Register face'}</b><small>${e.consent ? '6 captures with the camera' : 'Records consent first'}</small></button>` : ''}
      ${e.face === 'Yes' ? `<button type="button" data-act="testFace">${ic('shield')}<b>Test recognition</b><small>Scan without marking attendance</small></button>` : ''}
      <button type="button" data-act="empEdit" data-id="${esc(e.id)}">${ic('edit')}<b>Edit details</b><small>Name, shift, status…</small></button>
      <button type="button" data-act="go" data-view="hist" data-arg='${esc(JSON.stringify({ empId: e.id }))}'>${ic('list')}<b>Attendance history</b><small>Day by day</small></button>
      <button type="button" data-act="leaveNew" data-id="${esc(e.id)}">${ic('leave')}<b>Add leave</b><small>CL, SL, EL…</small></button>
      ${e.face === 'Yes' ? `<button type="button" data-act="faceDel" data-id="${esc(e.id)}">${ic('lock')}<b>Delete face data</b><small>Consent withdrawn</small></button>` : ''}
      <button type="button" data-act="empDel" data-id="${esc(e.id)}">${ic('trash')}<b>Delete employee</b><small>History is kept</small></button>
    </div>`;
  if (e.face === 'Yes') api('photo', { empId: e.id }).then(r => { const p = $('#epPhoto'); if (r.photo && p) p.innerHTML = `<img src="${esc(r.photo)}" alt="">`; }).catch(() => {});
};

ACT.empNew = () => empForm(null);
ACT.empEdit = el => empForm((EMP.list || []).find(e => e.id === el.dataset.id));
async function empForm(e) {
  preloadFace();
  if (!S.lists) await loadLists();
  const L = S.lists;
  const v = e || { name: '', dept: '', desig: '', mobile: '', joining: today(), shift: L.defaultShift, status: 'Active', consent: false, notes: '' };
  const p = openSheet(e ? 'Edit ' + e.name : 'New employee', `
    <form id="efForm" autocomplete="off">
      <label class="field"><span>Name *</span><input name="name" required maxlength="60" value="${esc(v.name)}"></label>
      <div class="row2"><label class="field"><span>Department</span><input name="dept" list="deptList" maxlength="40" value="${esc(v.dept)}"></label>
      <label class="field"><span>Designation</span><input name="desig" maxlength="40" value="${esc(v.desig)}"></label></div>
      <datalist id="deptList">${(L.departments || []).map(d => `<option value="${esc(d)}">`).join('')}</datalist>
      <div class="row2"><label class="field"><span>Mobile</span><input name="mobile" type="tel" inputmode="tel" maxlength="14" value="${esc(v.mobile)}"></label>
      <label class="field"><span>Joining date</span><input name="joining" type="date" value="${esc(v.joining)}"></label></div>
      <div class="row2"><label class="field"><span>Shift</span><select name="shift">${L.shifts.filter(s => s.active || s.code === v.shift).map(s => `<option value="${esc(s.code)}" ${s.code === v.shift ? 'selected' : ''}>${esc(s.code)} · ${esc(s.start)}–${esc(s.end)}</option>`).join('')}</select></label>
      <label class="field"><span>Status</span><select name="status"><option ${v.status === 'Active' ? 'selected' : ''}>Active</option><option ${v.status !== 'Active' ? 'selected' : ''}>Inactive</option></select></label></div>
      <label class="field" id="efExitBox" ${v.status === 'Active' ? 'hidden' : ''}><span>Exit date</span><input name="exit" type="date" value="${esc(v.exit || today())}"><small>Face data is deleted automatically some days after this date (Settings → RETENTION_DAYS_AFTER_EXIT).</small></label>
      <label class="check"><input type="checkbox" name="consent" ${v.consent ? 'checked' : ''}><span><b>Employee consents to face recognition</b><br><small class="muted">Read or explain the privacy notice first (More → Privacy and consent). Without consent the person uses manual attendance.</small></span></label>
      <label class="field"><span>Notes</span><input name="notes" maxlength="300" value="${esc(v.notes)}"></label>
      <p class="msg" id="efMsg"></p>
      <button class="btn primary block" type="submit" id="efSave">${e ? 'Save changes' : 'Add employee'}</button>
    </form>`, b => {
    const f = $('#efForm', b);
    f.status.onchange = () => { $('#efExitBox', b).hidden = f.status.value === 'Active'; };
    f.onsubmit = async ev => {
      ev.preventDefault();
      if (e && e.consent && !f.consent.checked) {
        if (!confirm('Consent withdrawn: the face data of ' + e.name + ' will be deleted now and the person must use manual attendance. Continue?')) return;
      }
      const btn = $('#efSave', b);
      busy(btn, true, 'Saving…');
      try {
        const r = await api('saveEmployee', { employee: { id: e ? e.id : '', name: f.name.value, dept: f.dept.value, desig: f.desig.value, mobile: f.mobile.value, joining: f.joining.value, shift: f.shift.value, status: f.status.value, exit: f.exit.value, consent: f.consent.checked, notes: f.notes.value } });
        closeSheet(r.employee);
      } catch (err) { $('#efMsg', b).textContent = err.message; busy(btn, false); }
    };
  });
  const saved = await p;
  if (!saved) return;
  toast((e ? 'Saved ' : 'Added ') + saved.name + ' (' + saved.id + ')', 'ok');
  EMP.list = null;
  loadLists().catch(() => {});
  if (!e && saved.consent && await confirmBox('Register face now?', esc(saved.name) + ' agreed to face recognition. Register the face now with the camera (about 30 seconds)?', 'Register face')) {
    EMP.list = (await api('employees')).employees;
    return enrollFlow(saved.id);
  }
  go('empOne', { id: saved.id }, !e);
}

ACT.empDel = async el => {
  const e = EMP.list.find(x => x.id === el.dataset.id);
  const why = await reasonBox('Delete ' + e.name + '?', 'The employee and the face data are removed. Past attendance stays in the ATTENDANCE tab. To keep the person in reports, set the status to Inactive instead.', 'Delete employee');
  if (!why) return;
  try { await api('deleteEmployee', { empId: e.id, reason: why }); toast('Deleted', 'ok'); EMP.list = null; history.back(); } catch (err) { toast(err.message, 'bad'); }
};
ACT.faceDel = async el => {
  const e = EMP.list.find(x => x.id === el.dataset.id);
  const why = await reasonBox('Delete face data of ' + e.name + '?', 'The encrypted face template and photo are deleted now and consent is marked as withdrawn. The person must use manual attendance until registered again.', 'Delete face data', 3);
  if (!why) return;
  try { await api('deleteFace', { empId: e.id, reason: why, withdrawConsent: true }); toast('Face data deleted', 'ok'); EMP.list = null; go('empOne', { id: e.id }, false); } catch (err) { toast(err.message, 'bad'); }
};

// ---------------- CAMERA SCREEN: face registration and test scan
const CAM = { close: null };
// Starts the face engine in the background on the screens that lead to the camera (employees,
// More, scanner phones), so a face registration does not wait for it. First time on a phone:
// about 20 MB of models, then the phone prepares them for its graphics chip (can take a minute).
// Admins only: a supervisor's phone never opens the camera screens.
function preloadFace() {
  if (!isAdmin() || FX.engineInfo() || preloadFace.on) return;
  preloadFace.on = true;
  setTimeout(() => { FX.loadEngine().catch(() => { preloadFace.on = false; }); }, 400);
}
const camLoad = m => { $('#cLoadMsg').textContent = m; };
const camSeen = () => { $('#cLoad').classList.add('see'); };
function camOpen(title, sub) {
  show('cam');
  $('#cTitle').textContent = title;
  $('#cSub').textContent = sub || '';
  $('#cSteps').innerHTML = '';
  $('#cSkip').hidden = true;
  $('#cLoad').hidden = false;
  $('#cLoad').classList.remove('see');
  $('#cLoadMsg').textContent = FX.engineInfo() ? 'Starting camera…' : FX.loadText();
  $('#cEn').textContent = 'Starting camera…';
  $('#cTa').textContent = '';
  if (!(history.state && history.state.cam)) history.pushState({ cam: 1 }, '');
}
function camPrompt(p) { $('#cEn').textContent = p.en; $('#cTa').textContent = p.ta || ''; }
function camDone() { show('app'); CAM.close = null; if (history.state && history.state.cam) silentBack(); }
ACT.camClose = () => { if (CAM.close) CAM.close(); };

ACT.enroll = el => enrollFlow(el.dataset.id);
async function enrollFlow(id) {
  const e = (EMP.list || []).find(x => x.id === id);
  if (!e) return;
  if (!e.consent) {
    const ok = await openSheet('Consent for ' + e.name, `${consentText(true)}
      <label class="check"><input type="checkbox" id="cnOk"><span><b>${esc(e.name)} has read or heard this notice and agrees.</b><br><small class="muted">Saved with today's date and your name.</small></span></label>
      <div class="btnrow"><button class="btn" type="button" data-act="sheetClose">Cancel</button><button class="btn primary" type="button" id="cnGo" disabled>Continue to camera</button></div>`, b => {
      $('#cnOk', b).onchange = ev => { $('#cnGo', b).disabled = !ev.target.checked; };
      $('#cnGo', b).onclick = () => closeSheet(true);
    });
    if (!ok) return;
  }
  if (!S.lists) await loadLists();
  let facing = camFacing();
  for (;;) {
    camOpen('Register face', e.name + ' · ' + e.id);
    const en = new FX.Enroller($('#cVideo'), $('#cCanvas'), {
      rules: S.lists.rules, facing: facing, onLoad: camLoad, onCamera: camSeen,
      onStep: st => {
        camPrompt(st);
        $('#cSteps').innerHTML = Array.from({ length: st.total || 6 }, (_, i) => `<i class="${i < st.n ? 'on' : ''}"></i>`).join('');
        // Skip shows for the side views (they also stop by themselves after 10 s), and goes after them
        if (st.key === 'left' || st.key === 'other') $('#cSkip').hidden = false;
        else if (st.key === 'front' || st.key === 'blink') $('#cSkip').hidden = true;
      },
    });
    mirrorFor(facing, $('#cVideo'), $('#cCanvas'));
    let stopped = false;
    let flip = false;
    CAM.close = () => { stopped = true; en.stop(); camDone(); };
    ACT.camSkip = () => { en.skipSides = true; $('#cSkip').hidden = true; };
    ACT.camFlip = () => { flip = true; en.stop(); };
    let res;
    try {
      await en.start();
      $('#cLoad').hidden = true;
      res = await en.run();
    } catch (err) {
      en.stop();
      if (flip) { facing = otherFacing(facing); store.set(LS.cam, facing); continue; }
      if (stopped || err.code === 'STOPPED') return;
      camDone();
      return toast(err.code === 'RETRY' ? 'No blink seen. Try again in good light.' : err.message, 'bad');
    }
    en.stop();
    camDone();
    if (!res.ok && !await confirmBox('Liveness check weak', `Anti-spoof ${res.real}, liveness ${res.live} (needed ${S.lists.rules.antispoofMin} / ${S.lists.rules.livenessMin}). Use good front light, no glare. Save anyway?`, 'Save anyway')) return;
    return saveEnroll(e, res, false, '');
  }
}
async function saveEnroll(e, res, force, forceReason) {
  const box = openSheet('Saving face of ' + e.name, `<div class="profile">${res.photo ? `<span class="ava"><img src="${esc(res.photo)}" alt=""></span>` : ''}<div><p>${res.templates.length} captures · consistency ${res.consistency}<br><small class="muted">anti-spoof ${res.real} · liveness ${res.live}</small></p></div></div><div class="empty"><div class="spin" style="margin:10px auto"></div>Encrypting and saving…</div>`);
  try {
    const r = await api('enrollFace', { empId: e.id, model: FX.MODEL, templates: res.templates, photo: res.photo, consent: true, force: force, forceReason: forceReason }, { timeout: 60000 });
    closeSheet();
    if (r.duplicate) {
      const why = await reasonBox('Looks like someone already registered', `This face is very close to <b>${esc(r.duplicate.name)}</b> (${esc(r.duplicate.id)}, match ${esc(r.duplicate.score)}). It is not saved. If they really are two people (twins), write why and save anyway.`, 'Save anyway');
      if (why) return saveEnroll(e, res, true, why);
      return;
    }
    toast('Face registered for ' + e.name + (r.nearest ? ' · nearest other ' + r.nearest.score : ''), 'ok');
    EMP.list = null;
    go('empOne', { id: e.id }, false);
  } catch (err) {
    closeSheet();
    toast(err.message, 'bad');
  }
  return box;
}

ACT.testFace = async () => {
  if (!S.lists) await loadLists();
  let facing = camFacing();
  for (;;) {
    camOpen('Test recognition', 'Nothing is recorded');
    let stopped = false, flip = false;
    const sc = new FX.Scanner($('#cVideo'), $('#cCanvas'), { rules: S.lists.rules, onPrompt: camPrompt, facing: facing, onLoad: camLoad, onCamera: camSeen });
    mirrorFor(facing, $('#cVideo'), $('#cCanvas'));
    CAM.close = () => { stopped = true; sc.stop(); camDone(); };
    ACT.camFlip = () => { flip = true; sc.stop(); };
    try {
      await sc.start();
      $('#cLoad').hidden = true;
      await sc.waitForPerson();
      const cap = await sc.attempt();
      sc.stop();
      camDone();
      const r = await api('verifyFace', { model: FX.MODEL, embedding: cap.embedding });
      openSheet('Test result', `${r.match ? `<div class="note">${ic('check')} Recognised as <b>${esc(r.match.name)}</b> (${esc(r.match.id)})</div>` : '<div class="note bad">Not recognised (no one above the match line, or two people too close).</div>'}
        <p class="small muted">Match line ${esc(r.threshold)}, margin ${esc(r.margin)} · anti-spoof ${esc(cap.liveness.real)} · liveness ${esc(cap.liveness.live)} · ${esc(cap.liveness.challenge)}</p>
        <ul class="list">${r.ranked.map(x => `<li class="li"><div class="grow"><b>${esc(x.name)}</b><small>${esc(x.id)}</small></div><div class="end"><b>${esc(x.score)}</b></div></li>`).join('')}</ul>`);
      return;
    } catch (err) {
      sc.stop();
      if (flip) { facing = otherFacing(facing); store.set(LS.cam, facing); continue; }
      if (stopped || err.code === 'STOPPED') return;
      camDone();
      return toast(err.code === 'RETRY' ? retryText(err.key).en : err.message, 'bad');
    }
  }
};

// ---------------- MONTHLY REPORT
const REP = { month: null, dept: '', emp: '', data: null };
VIEWS.rep = async (el) => {
  if (!REP.month) REP.month = today().slice(0, 7);
  if (!S.lists) await loadLists();
  let emps = [];
  try { emps = (await api('employeesLite')).employees; } catch (e) { /* not fatal */ }
  el.innerHTML = `<div class="toolbar">
      <label class="field"><input type="month" id="rpMonth" value="${esc(REP.month)}" max="${esc(today().slice(0, 7))}" aria-label="Month"></label>
      <label class="field"><select id="rpDept" aria-label="Department"><option value="">All departments</option>${S.lists.departments.map(d => `<option ${d === REP.dept ? 'selected' : ''}>${esc(d)}</option>`).join('')}</select></label>
      <label class="field"><select id="rpEmp" aria-label="Employee"><option value="">All employees</option>${emps.map(e => `<option value="${esc(e.id)}" ${e.id === REP.emp ? 'selected' : ''}>${esc(e.name)} (${esc(e.id)})</option>`).join('')}</select></label>
    </div><div id="rpBody"><div class="empty"><div class="spin" style="margin:30px auto"></div></div></div>`;
  $('#rpMonth').onchange = e => { if (e.target.value) { REP.month = e.target.value; go('rep', {}, false); } };
  $('#rpDept').onchange = e => { REP.dept = e.target.value; go('rep', {}, false); };
  $('#rpEmp').onchange = e => { REP.emp = e.target.value; go('rep', {}, false); };
  REP.data = await api('monthly', { month: REP.month, dept: REP.dept, empId: REP.emp });
  const M = REP.data, t = M.total;
  $('#rpBody').innerHTML = `
    <div class="kpis"><div class="kpi"><small>Attendance</small><b>${t.pct === null ? '—' : esc(t.pct) + '%'}</b><i>${esc(fmtMonth(M.month))}</i></div>
    <div class="kpi"><small>Present days</small><b>${esc(t.present)}</b><i>+ ${esc(t.half)} half days</i></div>
    <div class="kpi"><small>Absent days</small><b>${esc(t.absent)}</b><i>${esc(t.leave)} leave days</i></div>
    <div class="kpi"><small>Overtime</small><b>${esc(t.ot)}</b><i>hours · ${esc(t.lateDays)} late days</i></div></div>
    <div class="card" style="padding:8px 14px"><div class="scrollx"><table class="grid"><thead><tr><th class="name">Employee</th><th>%</th><th>P</th><th>HD</th><th>A</th><th>L</th><th>Late</th><th>OT h</th><th>Hours</th>${M.days.map(d => `<th title="${esc(fmtDay(d))}">${Number(d.slice(8))}<br>${WD[new Date(d + 'T12:00:00Z').getUTCDay()][0]}</th>`).join('')}</tr></thead>
    <tbody>${M.rows.map(r => `<tr><td class="name"><b>${esc(r.name)}</b><br><small class="muted">${esc(r.id)}</small></td><td><b>${r.sum.pct === null ? '—' : esc(r.sum.pct)}</b></td><td>${r.sum.present}</td><td>${r.sum.half}</td><td>${r.sum.absent}</td><td>${r.sum.leave}</td><td>${r.sum.lateDays}</td><td>${r.sum.ot}</td><td>${r.sum.hours}</td>${r.codes.map((c, i) => `<td class="c">${c ? `<button type="button" style="all:unset;cursor:pointer" data-act="openRec" data-date="${esc(M.days[i])}" data-emp="${esc(r.id)}"><span class="${esc(c)}">${esc(c)}</span></button>` : ''}</td>`).join('')}</tr>`).join('') || `<tr><td class="name" colspan="9">No employees</td></tr>`}</tbody></table></div>
    <p class="small muted">P present · HD half day · A absent · L leave · H holiday · WO week off · MO missed check-out · IN inside. % = (present + ½ half days) ÷ (working days − leave).</p></div>
    <div class="btnrow"><button class="btn" type="button" data-act="expMonthly" data-kind="xlsx">${ic('table')} Excel</button><button class="btn" type="button" data-act="expMonthly" data-kind="pdf">${ic('file')} PDF</button>
    ${isAdmin() ? `<button class="btn" type="button" data-act="writeMonthly">${ic('download')} Save to sheet tab</button>` : ''}
    <button class="btn" type="button" data-act="go" data-view="hist" data-arg='${esc(JSON.stringify({ empId: REP.emp }))}'>${ic('list')} One employee's history</button></div>`;
};
ACT.writeMonthly = async el => {
  busy(el, true, 'Writing…');
  try { await api('writeReport', { kind: 'monthly', month: REP.month }); toast('MONTHLY_REPORT tab updated for ' + fmtMonth(REP.month), 'ok'); } catch (e) { toast(e.message, 'bad'); }
  busy(el, false);
};

// ---------------- HISTORY
const HIST = { empId: '', from: '', to: '', data: null };
VIEWS.hist = async (el, args) => {
  if (args.empId) HIST.empId = args.empId;
  if (!HIST.to) HIST.to = today();
  if (!HIST.from) HIST.from = addDays(HIST.to, -30);
  const emps = (await api('employeesLite')).employees;
  if (!HIST.empId && emps[0]) HIST.empId = emps[0].id;
  el.innerHTML = `<div class="toolbar"><label class="field" style="flex:1 1 100%"><select id="hsEmp" aria-label="Employee">${emps.map(e => `<option value="${esc(e.id)}" ${e.id === HIST.empId ? 'selected' : ''}>${esc(e.name)} (${esc(e.id)})</option>`).join('')}</select></label>
    <label class="field"><input type="date" id="hsFrom" value="${esc(HIST.from)}" aria-label="From"></label><label class="field"><input type="date" id="hsTo" value="${esc(HIST.to)}" max="${esc(today())}" aria-label="To"></label></div><div id="hsBody"></div>`;
  $('#hsEmp').onchange = e => { HIST.empId = e.target.value; go('hist', {}, false); };
  $('#hsFrom').onchange = e => { HIST.from = e.target.value; go('hist', {}, false); };
  $('#hsTo').onchange = e => { HIST.to = e.target.value; go('hist', {}, false); };
  if (!HIST.empId) { $('#hsBody').innerHTML = '<p class="empty">No employees yet.</p>'; return; }
  const H = HIST.data = await api('history', { empId: HIST.empId, from: HIST.from, to: HIST.to });
  const s = H.sum || {};
  $('#hsBody').innerHTML = `<div class="card"><div class="profile"><span class="ava">${esc(initials(H.employee.name))}</span><div><h2>${esc(H.employee.name)}</h2><p class="muted">${esc(H.employee.id)} · ${esc(H.employee.dept || '—')} · ${esc(fmtShort(H.from))} – ${esc(fmtShort(H.to))}</p></div></div>
    <div class="chips">${chip('P', 'Present ' + (s.present || 0))}${chip('HD', 'Half ' + (s.half || 0))}${chip('A', 'Absent ' + (s.absent || 0))}${chip('L', 'Leave ' + (s.leave || 0))}${chip('late', 'Late ' + (s.lateDays || 0))}${chip('IN', 'OT ' + (s.ot || 0) + ' h')}${chip('', (s.pct === null || s.pct === undefined ? '—' : s.pct + '%'))}</div></div>
    <div class="card" style="padding:4px 12px"><ul class="list">${H.days.filter(d => d.c).map(d => `<li><button class="li" type="button" data-act="openRec" data-date="${esc(d.d)}" data-emp="${esc(H.employee.id)}"><div class="grow"><b>${esc(fmtDay(d.d))}</b><small>${d.r ? esc(d.r.in || '') + (d.r.out ? ' – ' + esc(d.r.out) : '') + (d.r.hours !== '' ? ' · ' + esc(fmtH(d.r.hours)) : '') + (d.r.remarks ? ' · corrected' : '') : (d.h ? esc(d.h) : d.lt ? 'Leave ' + esc(d.lt) : '')}</small></div><div class="end">${d.r && d.r.late > 0 ? `<small>late ${esc(d.r.late)}m</small>` : ''}${chip(d.c)}</div></button></li>`).join('') || '<p class="empty">Nothing in this range</p>'}</ul></div>
    <div class="btnrow"><button class="btn" type="button" data-act="expHist" data-kind="xlsx">${ic('table')} Excel</button><button class="btn" type="button" data-act="expHist" data-kind="pdf">${ic('file')} PDF</button></div>`;
};

// ---------------- MORE
VIEWS.more = async (el) => {
  preloadFace();
  const A = isAdmin();
  const items = [
    ['devices', 'phone', 'Scanner phones', S.dev ? 'This phone: ' + S.dev.name : 'Make a phone the face scanner', A],
    ['leave', 'leave', 'Leave', 'Approved leave records', true],
    ['holidays', 'cal', 'Holidays', 'Festival and national holidays', true],
    ['shifts', 'clock', 'Shifts', 'Timings, grace, overtime', true],
    ['settings', 'gear', 'Settings', 'Face match, liveness, retention', A],
    ['audit', 'shield', 'Audit log', 'Every admin change', A],
    ['privacy', 'lock', 'Privacy and consent', 'Notice in English and Tamil', true],
    ['server', 'info', 'Server and app', 'Connection, version, help', true],
  ].filter(i => i[4]);
  el.innerHTML = `<div class="menu">${items.map(i => `<button type="button" data-act="go" data-view="${i[0]}">${ic(i[1])}<b>${i[2]}</b><small>${esc(i[3])}</small></button>`).join('')}</div>`;
};

VIEWS.devices = async (el) => {
  preloadFace();
  const L = await api('devices');
  el.innerHTML = `<div class="card"><div class="card-h"><h2>${ic('phone')} This phone</h2></div>
    ${S.dev ? `<p>Registered as <b>${esc(S.dev.name)}</b> (${esc(S.dev.id)}) · ${esc(S.dev.mode)}</p><div class="btnrow"><button class="btn primary" type="button" data-act="openKiosk">${ic('face')} Open scanner</button><button class="btn danger" type="button" data-act="devForget">Remove from this phone</button></div>`
      : `<p class="muted">Turn this phone into the attendance scanner at the gate. It then opens straight into the full-screen face scanner. Admins can still log in from it.</p>
      <label class="field"><span>Scanner name</span><input id="dvName" maxlength="40" placeholder="e.g. Main gate"></label>
      <label class="field"><span>Mode</span><select id="dvMode"><option>Auto</option><option>Check-in only</option><option>Check-out only</option></select><small>Auto: first scan = check-in, second = check-out. Use the "only" modes for separate entry and exit gates.</small></label>
      <button class="btn primary block" type="button" data-act="devReg">${ic('face')} Make this phone a scanner</button>`}</div>
    <div class="card"><div class="card-h"><h2>All scanners</h2></div>${L.devices.length ? `<ul class="list">${L.devices.map(d => `<li class="li"><div class="grow"><b>${esc(d.name)} ${d.active ? '' : chip('A', 'Off')}</b><small>${esc(d.id)} · ${esc(d.mode)} · last seen ${esc(d.seen || '—')}</small></div><div class="end"><button class="btn small" type="button" data-act="devEdit" data-id="${esc(d.id)}">${ic('edit')}</button></div></li>`).join('')}</ul>` : '<p class="empty">No scanners yet</p>'}</div>`;
  VIEWS.devices.list = L.devices;
};
ACT.devReg = async el => {
  const name = $('#dvName').value.trim();
  if (name.length < 2) return toast('Give the scanner a name', 'bad');
  busy(el, true, 'Registering…');
  try {
    const r = await api('registerDevice', { name: name, mode: $('#dvMode').value });
    S.dev = { token: r.deviceToken, id: r.device.id, name: r.device.name, mode: r.device.mode };
    store.set(LS.dev, S.dev);
    toast('This phone is now the scanner "' + name + '"', 'ok');
    go('devices', {}, false);
  } catch (e) { toast(e.message, 'bad'); busy(el, false); }
};
ACT.devForget = async () => {
  if (!await confirmBox('Remove scanner from this phone?', 'This phone stops being a scanner. To stop it on the server too, switch it Off in the list.', 'Remove', true)) return;
  S.dev = null; store.set(LS.dev, null); go('devices', {}, false);
};
ACT.devEdit = async el => {
  const d = VIEWS.devices.list.find(x => x.id === el.dataset.id);
  const r = await openSheet(d.name, `<label class="field"><span>Name</span><input id="deName" value="${esc(d.name)}" maxlength="40"></label>
    <label class="field"><span>Mode</span><select id="deMode">${['Auto', 'Check-in only', 'Check-out only'].map(m => `<option ${m === d.mode ? 'selected' : ''}>${m}</option>`).join('')}</select></label>
    <label class="check"><input type="checkbox" id="deOn" ${d.active ? 'checked' : ''}><span><b>Active</b><br><small class="muted">Switch off a lost or replaced phone: it can no longer mark attendance.</small></span></label>
    <button class="btn primary block" type="button" id="deSave">Save</button>`, b => { $('#deSave', b).onclick = () => closeSheet({ name: $('#deName', b).value, mode: $('#deMode', b).value, active: $('#deOn', b).checked }); });
  if (!r) return;
  try { await api('updateDevice', Object.assign({ id: d.id }, r)); toast('Saved', 'ok'); go('devices', {}, false); } catch (e) { toast(e.message, 'bad'); }
};

VIEWS.shifts = async (el) => {
  const L = await loadLists();
  el.innerHTML = L.shifts.map(s => `<div class="card"><div class="card-h"><h2>${esc(s.code)} · ${esc(s.name)} ${s.active ? '' : chip('WO', 'Off')}</h2>${isAdmin() ? `<button class="btn small" type="button" data-act="shiftEdit" data-code="${esc(s.code)}">${ic('edit')} Edit</button>` : ''}</div>
    <dl class="kv"><dt>Time</dt><dd><b>${esc(s.start)} – ${esc(s.end)}</b>${s.night ? ' (night, ends next day)' : ''}</dd><dt>Break</dt><dd>${esc(s.breakMin)} min</dd><dt>Grace</dt><dd>late after ${esc(s.lateGrace)} min · early leave ${esc(s.earlyGrace)} min</dd>
    <dt>Full / half day</dt><dd>${esc(s.fullDay)} h / ${esc(s.halfDay)} h worked</dd><dt>Overtime</dt><dd>after ${esc(s.otAfter)} min past the end, in steps of ${esc(s.otRound)} min</dd><dt>Week off</dt><dd>${esc(s.weekOff || 'none')}</dd></dl></div>`).join('') +
    (isAdmin() ? `<button class="btn primary block" type="button" data-act="shiftEdit" data-code="">${ic('plus')} Add shift</button>` : '');
};
ACT.shiftEdit = async el => {
  const s = S.lists.shifts.find(x => x.code === el.dataset.code) || { code: '', name: '', start: '09:00', end: '18:00', breakMin: 60, lateGrace: 10, earlyGrace: 10, fullDay: 6.5, halfDay: 4, otAfter: 30, otRound: 30, weekOff: 'Sun', active: true };
  const num = (k, label, step) => `<label class="field"><span>${label}</span><input name="${k}" type="number" step="${step || 1}" min="0" value="${esc(s[k])}"></label>`;
  await openSheet(s.code ? 'Shift ' + s.code : 'New shift', `<form id="shForm">
    <div class="row2"><label class="field"><span>Code</span><input name="code" maxlength="6" value="${esc(s.code)}" ${s.code ? 'readonly' : ''} required></label><label class="field"><span>Name</span><input name="name" maxlength="40" value="${esc(s.name)}"></label></div>
    <div class="row2"><label class="field"><span>Start</span><input name="start" type="time" value="${esc(s.start)}" required></label><label class="field"><span>End</span><input name="end" type="time" value="${esc(s.end)}" required></label></div>
    <div class="row2">${num('breakMin', 'Break (min)')}${num('lateGrace', 'Late grace (min)')}</div>
    <div class="row2">${num('earlyGrace', 'Early-leave grace (min)')}${num('otAfter', 'OT after (min past end)')}</div>
    <div class="row2">${num('fullDay', 'Full day min hours', 0.25)}${num('halfDay', 'Half day min hours', 0.25)}</div>
    <div class="row2">${num('otRound', 'OT steps (min)')}<label class="field"><span>Week off days</span><input name="weekOff" value="${esc(s.weekOff)}" placeholder="Sun or Sun,Sat"></label></div>
    <label class="check"><input type="checkbox" name="active" ${s.active ? 'checked' : ''}><span><b>Active</b></span></label>
    <p class="msg" id="shMsg"></p><button class="btn primary block" type="submit">Save shift</button>
    ${s.code ? `<button class="btn danger block" type="button" id="shDel">${ic('trash')} Delete shift</button>` : ''}</form>`, b => {
    const f = $('#shForm', b);
    f.onsubmit = async ev => {
      ev.preventDefault();
      const o = {};
      ['code', 'name', 'start', 'end', 'breakMin', 'lateGrace', 'earlyGrace', 'fullDay', 'halfDay', 'otAfter', 'otRound', 'weekOff'].forEach(k => { o[k] = f[k].value; });
      o.active = f.active.checked;
      try { await api('saveShift', { shift: o }); closeSheet(); toast('Shift saved', 'ok'); go('shifts', {}, false); } catch (err) { $('#shMsg', b).textContent = err.message; }
    };
    const del = $('#shDel', b);
    if (del) del.onclick = async () => { try { await api('deleteShift', { code: s.code }); closeSheet(); toast('Deleted', 'ok'); go('shifts', {}, false); } catch (err) { $('#shMsg', b).textContent = err.message; } };
  });
};

VIEWS.holidays = async (el) => {
  const L = await loadLists();
  const years = {};
  L.holidays.forEach(h => { (years[h.date.slice(0, 4)] = years[h.date.slice(0, 4)] || []).push(h); });
  el.innerHTML = `<div class="note small">Only fixed national days were added at setup. Add Pongal, Tamil New Year, Deepavali and your other festival holidays for each year.</div>` +
    Object.keys(years).sort().reverse().map(y => `<div class="card"><div class="card-h"><h2>${y}</h2><span class="chip">${years[y].length}</span></div><ul class="list">${years[y].map(h => `<li class="li"><div class="grow"><b>${esc(h.name)}</b><small>${esc(fmtDay(h.date))}</small></div>${isAdmin() ? `<button class="btn small" type="button" data-act="holDel" data-date="${esc(h.date)}" aria-label="Delete">${ic('trash')}</button>` : ''}</li>`).join('')}</ul></div>`).join('') +
    (isAdmin() ? `<div class="card"><h2>Add holiday</h2><div class="row2"><label class="field"><span>Date</span><input type="date" id="hoDate"></label><label class="field"><span>Name</span><input id="hoName" maxlength="60" placeholder="e.g. Pongal"></label></div><button class="btn primary block" type="button" data-act="holAdd">${ic('plus')} Add</button></div>` : '');
};
ACT.holAdd = async () => { try { await api('saveHoliday', { date: $('#hoDate').value, name: $('#hoName').value, type: 'Festival' }); toast('Added', 'ok'); go('holidays', {}, false); } catch (e) { toast(e.message, 'bad'); } };
ACT.holDel = async el => { if (!await confirmBox('Delete holiday?', fmtDay(el.dataset.date), 'Delete', true)) return; try { await api('deleteHoliday', { date: el.dataset.date }); go('holidays', {}, false); } catch (e) { toast(e.message, 'bad'); } };

VIEWS.leave = async (el) => {
  const L = await api('leaves', { from: addDays(today(), -90) });
  el.innerHTML = (isAdmin() ? `<button class="btn primary block" type="button" data-act="leaveNew" data-id="">${ic('plus')} Add leave</button><div style="height:12px"></div>` : '') +
    `<div class="card" style="padding:4px 12px">${L.leaves.length ? `<ul class="list">${L.leaves.map(l => `<li class="li"><div class="grow"><b>${esc(l.name)} ${l.status !== 'Approved' ? chip('A', l.status) : ''}</b><small>${esc(l.type)} · ${esc(fmtShort(l.from))}${l.to !== l.from ? ' – ' + esc(fmtShort(l.to)) : ''} · ${esc(l.days)} day(s) · ${esc(l.reason)}</small></div>${isAdmin() && l.status === 'Approved' ? `<button class="btn small" type="button" data-act="leaveCancel" data-id="${esc(l.id)}">Cancel</button>` : ''}</li>`).join('')}</ul>` : '<p class="empty">No leave in the last 90 days</p>'}</div>`;
};
ACT.leaveNew = async el => {
  if (!S.lists) await loadLists();
  const emps = (await api('employeesLite')).employees;
  await openSheet('Add leave', `<label class="field"><span>Employee</span><select id="lvEmp">${emps.map(e => `<option value="${esc(e.id)}" ${e.id === el.dataset.id ? 'selected' : ''}>${esc(e.name)} (${esc(e.id)})</option>`).join('')}</select></label>
    <div class="row2"><label class="field"><span>From</span><input type="date" id="lvFrom" value="${esc(today())}"></label><label class="field"><span>To</span><input type="date" id="lvTo" value="${esc(today())}"></label></div>
    <label class="field"><span>Type</span><select id="lvType">${S.lists.leaveTypes.map(t => `<option>${esc(t)}</option>`).join('')}</select></label>
    <label class="field"><span>Reason</span><input id="lvWhy" maxlength="200"></label><p class="msg" id="lvMsg"></p>
    <button class="btn primary block" type="button" id="lvSave">Save leave</button>`, b => {
    $('#lvSave', b).onclick = async () => {
      try { await api('saveLeave', { empId: $('#lvEmp', b).value, from: $('#lvFrom', b).value, to: $('#lvTo', b).value, type: $('#lvType', b).value, reason: $('#lvWhy', b).value }); closeSheet(); toast('Leave saved', 'ok'); if (S.view === 'leave') go('leave', {}, false); } catch (e) { $('#lvMsg', b).textContent = e.message; }
    };
  });
};
ACT.leaveCancel = async el => {
  const why = await reasonBox('Cancel this leave?', 'The days become absent unless attendance exists.', 'Cancel leave', 3);
  if (!why) return;
  try { await api('cancelLeave', { id: el.dataset.id, reason: why }); go('leave', {}, false); } catch (e) { toast(e.message, 'bad'); }
};

VIEWS.settings = async (el) => {
  const L = await api('settings');
  el.innerHTML = `<form id="stForm">${L.settings.map(s => `<div class="card" style="padding:12px 14px"><label class="field" style="margin:0"><span>${esc(s.key)}</span>${s.key === 'LIVENESS_CHALLENGE' ? `<select name="${esc(s.key)}">${L.challenges.map(c => `<option ${c === s.value ? 'selected' : ''}>${c}</option>`).join('')}</select>` : s.key === 'DEFAULT_SHIFT' ? `<select name="${esc(s.key)}">${L.shiftCodes.map(c => `<option ${c === s.value ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select>` : `<input name="${esc(s.key)}" value="${esc(s.value)}" ${typeof s.value === 'number' ? 'inputmode="decimal"' : ''}>`}<small>${esc(s.help)}</small></label></div>`).join('')}
    <p class="msg" id="stMsg"></p><button class="btn primary block" type="submit">Save settings</button></form>`;
  $('#stForm').onsubmit = async ev => {
    ev.preventDefault();
    const o = {};
    L.settings.forEach(s => { o[s.key] = ev.target[s.key].value; });
    try { await api('saveSettings', { settings: o }); toast('Settings saved. Scanners pick them up within a few minutes.', 'ok'); await loadLists(); } catch (e) { $('#stMsg').textContent = e.message; }
  };
};

VIEWS.audit = async (el, args) => {
  el.innerHTML = `<div class="toolbar"><div class="search"><svg><use href="#i-search"/></svg><input id="auQ" type="search" placeholder="Search action, name, ID…" value="${esc(args.q || '')}"></div><button class="btn" type="button" id="auGo">Search</button></div><div id="auBody"><div class="spin" style="margin:30px auto"></div></div>`;
  const run = async () => {
    const r = await api('audit', { q: $('#auQ').value.trim(), limit: 300 });
    $('#auBody').innerHTML = `<div class="card" style="padding:4px 12px">${r.rows.length ? `<ul class="list">${r.rows.map(x => `<li class="li" style="align-items:flex-start"><div class="grow"><b>${esc(x.action.replace(/_/g, ' '))}</b><small style="white-space:normal">${esc(x.details)}</small><small>${esc(x.user)} · ${esc(x.role)}${x.emp ? ' · ' + esc(x.emp) : ''}${x.device ? ' · ' + esc(x.device) : ''}</small></div><div class="end"><small>${esc(x.t.slice(0, 16))}</small></div></li>`).join('')}</ul>` : '<p class="empty">Nothing found</p>'}</div>`;
  };
  $('#auGo').onclick = () => run().catch(e => toast(e.message, 'bad'));
  $('#auQ').onkeydown = e => { if (e.key === 'Enter') run().catch(x => toast(x.message, 'bad')); };
  await run();
};

function consentText(short) {
  const en = `<h3>Face recognition notice</h3>
    <ul><li><b>What:</b> Crystal Packaging uses face recognition only to mark your check-in and check-out time.</li>
    <li><b>What is stored:</b> numbers made from your face (a face template) and a small ID photo, both <b>encrypted</b>. No video is recorded. Attendance photos are not kept.</li>
    <li><b>Who can see it:</b> only the company's authorised administrators. It is not shared or sold.</li>
    <li><b>How long:</b> until you leave; face data is deleted automatically after you leave (see SETTINGS, normally 30 days). Attendance records are kept as required by labour law.</li>
    <li><b>Your choice:</b> you may refuse or withdraw consent at any time. You will then use manual attendance with the supervisor. Refusing has no other effect on your job.</li>
    <li><b>Questions or complaints:</b> speak to the office / owner.</li></ul>`;
  const ta = `<h3 lang="ta">முக அடையாள அறிவிப்பு</h3>
    <ul lang="ta"><li>உங்கள் வருகை மற்றும் வெளியேறும் நேரத்தைப் பதிவு செய்ய மட்டுமே Crystal Packaging முக அடையாளத்தைப் பயன்படுத்துகிறது.</li>
    <li>உங்கள் முகத்திலிருந்து உருவாக்கப்பட்ட எண்கள் (முக மாதிரி) மற்றும் ஒரு சிறிய அடையாளப் புகைப்படம் மட்டும் <b>மறைகுறியாக்கப்பட்டு</b> சேமிக்கப்படும். வீடியோ பதிவு செய்யப்படாது.</li>
    <li>நிறுவனத்தின் அங்கீகரிக்கப்பட்ட நிர்வாகிகள் மட்டுமே இதைப் பார்க்க முடியும். யாருக்கும் பகிரப்படாது, விற்கப்படாது.</li>
    <li>நீங்கள் வேலையை விட்டு விலகிய பின் முகத் தரவு தானாக நீக்கப்படும்.</li>
    <li>நீங்கள் எப்போது வேண்டுமானாலும் மறுக்கலாம் அல்லது ஒப்புதலைத் திரும்பப் பெறலாம். அப்போது மேற்பார்வையாளர் மூலம் கைமுறை வருகை பதிவு செய்யப்படும். இதனால் உங்கள் வேலைக்கு வேறு எந்த பாதிப்பும் இல்லை.</li>
    <li>கேள்விகள் அல்லது புகார்களுக்கு அலுவலகத்தை / உரிமையாளரை அணுகவும்.</li></ul>`;
  return `<div class="prose">${en}${ta}</div>` + (short ? '' : '');
}
VIEWS.privacy = async (el) => {
  el.innerHTML = `<div class="card">${consentText()}</div>
    <div class="card prose"><h3>How the data is protected</h3><ul>
      <li>Face templates and ID photos are encrypted with a secret key kept in Apps Script (Script Properties), not in the Google Sheet. Each template is locked to its Employee ID.</li>
      <li>Phones never store face templates. The scanner sends only numbers for one scan; the server decides who it is.</li>
      <li>Only Admin logins can register, view or delete face data. Supervisors can mark manual attendance and view reports.</li>
      <li>Retention: face data is deleted ${'<b>automatically</b>'} a set number of days after the exit date (SETTINGS → RETENTION_DAYS_AFTER_EXIT), and at once when consent is withdrawn or the employee is deleted. Every deletion is in the AUDIT_LOG.</li>
      <li>Every login, registration, correction, manual entry and deletion is written to the AUDIT_LOG.</li></ul>
      <p class="small muted">India's Digital Personal Data Protection Act 2023 and its Rules apply to this data. This notice is a starting point; have it checked by your lawyer or auditor.</p></div>
    <button class="btn block" type="button" data-act="printConsent">${ic('file')} Print consent form (English + Tamil)</button>`;
};
ACT.printConsent = () => {
  const w = window.open('', '_blank');
  if (!w) return toast('Allow pop-ups to print', 'bad');
  w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>Face recognition consent</title><link href="https://fonts.googleapis.com/css2?family=Noto+Sans+Tamil:wght@500&display=swap" rel="stylesheet"><style>body{font:14px/1.5 system-ui,sans-serif;margin:28px;color:#000}[lang=ta]{font-family:"Noto Sans Tamil",sans-serif}h1{font-size:20px}.sig{margin-top:30px;display:grid;grid-template-columns:1fr 1fr;gap:26px}.sig div{border-top:1px solid #000;padding-top:4px}</style></head><body>
    <h1>${esc((S.lists && S.lists.company) || 'Crystal Packaging')} - Face recognition attendance consent</h1>${consentText()}
    <p>I agree / நான் ஒப்புக்கொள்கிறேன்: ☐ Yes / ஆம் &nbsp;&nbsp; ☐ No / இல்லை (manual attendance)</p>
    <div class="sig"><div>Employee name / பெயர்</div><div>Employee ID</div><div>Signature / கையொப்பம்</div><div>Date / தேதி</div><div>Explained by (admin)</div><div>Admin signature</div></div>
    <script>setTimeout(function(){print()},600)<\/script></body></html>`);
  w.document.close();
};

VIEWS.server = async (el) => {
  const info = FX.engineInfo();
  el.innerHTML = `<div class="card"><h2>Server</h2><p class="small muted" style="word-break:break-all">${esc(apiUrl())}</p>
    <div class="btnrow"><button class="btn" type="button" data-act="ping">${ic('refresh')} Test connection</button>${window.CP_CONFIG && window.CP_CONFIG.API_URL ? '' : `<button class="btn" type="button" data-act="changeServer">Change server</button>`}</div></div>
    <div class="card"><h2>App</h2><dl class="kv"><dt>Version</dt><dd>${APP_VERSION}</dd><dt>Face model</dt><dd>${esc(FX.MODEL)}</dd><dt>Face engine</dt><dd>${info ? esc(info.version + ' · ' + info.backend + ' · ready in ' + (info.load.total / 1000).toFixed(1) + ' s (models from ' + (info.load.arcFrom === 'internet' ? 'the internet' : 'this phone') + ')') : 'not loaded yet'}</dd><dt>Install</dt><dd>${matchMedia('(display-mode: standalone)').matches ? 'Installed app' : 'Browser tab · Chrome menu ⋮ → Add to Home screen / Install app'}</dd></dl></div>
    <div class="card prose"><h3>Quick help</h3><ul><li>Worker not recognised often: register the face again in the same light as the gate, or lower MATCH_THRESHOLD a little (Settings).</li><li>Someone shown as another person: raise MATCH_THRESHOLD, check the AUDIT_LOG, correct the record.</li><li>Scanner says "not registered as a scanner": an admin switched it off or it was removed; register it again.</li></ul></div>`;
};
ACT.ping = async () => { try { const r = await api('ping', {}, { noAuth: true }); toast('Connected · ' + r.company + ' · server model ' + (r.model === FX.MODEL ? 'matches' : 'DIFFERENT: ' + r.model), r.model === FX.MODEL ? 'ok' : 'bad'); } catch (e) { toast(e.message, 'bad'); } };
ACT.changeServer = async () => { if (!await confirmBox('Change server?', 'You will need to log in again.', 'Change')) return; store.set(LS.api, null); S.ses = null; store.set(LS.ses, null); showSetup(); };

// ---------------- EXPORTS (Excel via SheetJS, PDF via jsPDF + autoTable)
const XLSX_URL = 'https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js';
const JSPDF_URL = 'https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js';
const AUTOTABLE_URL = 'https://cdnjs.cloudflare.com/ajax/libs/jspdf-autotable/3.8.2/jspdf.plugin.autotable.min.js';
async function exportTable(kind, file, title, sub, head, body, landscape) {
  if (kind === 'xlsx') {
    await loadScript(XLSX_URL);
    const ws = window.XLSX.utils.aoa_to_sheet([[title], [sub], [], head].concat(body));
    ws['!cols'] = head.map((h, i) => ({ wch: i < 2 ? 22 : Math.max(5, String(h).length + 2) }));
    const wb = window.XLSX.utils.book_new();
    window.XLSX.utils.book_append_sheet(wb, ws, 'Report');
    window.XLSX.writeFile(wb, file + '.xlsx');
  } else {
    await loadScript(JSPDF_URL);
    await loadScript(AUTOTABLE_URL);
    const doc = new window.jspdf.jsPDF({ orientation: landscape ? 'landscape' : 'portrait', unit: 'pt', format: 'a4' });
    doc.setFontSize(14); doc.text(title, 32, 34);
    doc.setFontSize(9); doc.setTextColor(90); doc.text(sub, 32, 50);
    doc.autoTable({ head: [head], body: body.map(r => r.map(v => (v === null || v === undefined ? '' : String(v)))), startY: 62, margin: { left: 24, right: 24 }, styles: { fontSize: landscape && head.length > 20 ? 6 : 8, cellPadding: 2.5 }, headStyles: { fillColor: [30, 58, 138] }, alternateRowStyles: { fillColor: [244, 246, 251] } });
    const n = doc.internal.getNumberOfPages();
    for (let i = 1; i <= n; i++) { doc.setPage(i); doc.setFontSize(8); doc.setTextColor(120); doc.text('Page ' + i + ' of ' + n + ' · printed ' + new Date().toLocaleString('en-IN', { timeZone: IST }), 24, doc.internal.pageSize.getHeight() - 14); }
    doc.save(file + '.pdf');
  }
}
const company = () => (S.lists && S.lists.company) || 'Crystal Packaging';
ACT.expDaily = async el => {
  const D = ATT.data;
  busy(el, true, 'Preparing…');
  try {
    await exportTable(el.dataset.kind, 'attendance-' + D.date, company() + ' - Daily attendance ' + fmtDay(D.date), `Present ${D.sum.P + D.sum.IN + D.sum.MO} · Half day ${D.sum.HD} · Absent ${D.sum.A} · Leave ${D.sum.L} · Late ${D.sum.late} · OT ${D.sum.ot} h`,
      ['Employee ID', 'Name', 'Department', 'Shift', 'Check-in', 'Check-out', 'Hours', 'Status', 'Late min', 'Early min', 'OT h', 'Verification'],
      D.rows.map(r => { const x = r.rec || {}; return [r.id, r.name, r.dept, r.shift, x.in || '', x.out || '', x.hours === undefined ? '' : x.hours, CODE[r.code] + (r.leaveType ? ' ' + r.leaveType : ''), x.late || '', x.early || '', x.ot || '', (x.inVer || '').split(' · ')[0]]; }), true);
  } catch (e) { toast(e.message, 'bad'); }
  busy(el, false);
};
ACT.expMonthly = async el => {
  const M = REP.data;
  busy(el, true, 'Preparing…');
  try {
    await exportTable(el.dataset.kind, 'attendance-' + M.month, company() + ' - Monthly attendance ' + fmtMonth(M.month), 'P present, HD half day, A absent, L leave, H holiday, WO week off, MO missed check-out. Attendance ' + (M.total.pct === null ? '-' : M.total.pct + '%'),
      ['ID', 'Name', 'Dept', 'Work days', 'P', 'HD', 'A', 'L', 'Late', 'OT h', 'Hours', '%'].concat(M.days.map(d => String(Number(d.slice(8))))),
      M.rows.map(r => [r.id, r.name, r.dept, r.sum.work, r.sum.present, r.sum.half, r.sum.absent, r.sum.leave, r.sum.lateDays, r.sum.ot, r.sum.hours, r.sum.pct === null ? '' : r.sum.pct].concat(r.codes)), true);
  } catch (e) { toast(e.message, 'bad'); }
  busy(el, false);
};
ACT.expHist = async el => {
  const H = HIST.data;
  busy(el, true, 'Preparing…');
  try {
    await exportTable(el.dataset.kind, 'history-' + H.employee.id + '-' + H.from + '-' + H.to, company() + ' - ' + H.employee.name + ' (' + H.employee.id + ')', fmtDay(H.from) + ' to ' + fmtDay(H.to),
      ['Date', 'Day', 'Status', 'Check-in', 'Check-out', 'Hours', 'Late min', 'Early min', 'OT h', 'Remarks'],
      H.days.filter(d => d.c).map(d => { const x = d.r || {}; return [d.d, WD[new Date(d.d + 'T12:00:00Z').getUTCDay()], CODE[d.c] + (d.lt ? ' ' + d.lt : '') + (d.h ? ' ' + d.h : ''), x.in || '', x.out || '', x.hours === undefined ? '' : x.hours, x.late || '', x.early || '', x.ot || '', x.remarks || '']; }), false);
  } catch (e) { toast(e.message, 'bad'); }
  busy(el, false);
};

// =====================================================================
//  FULL-SCREEN FACE SCANNER (kiosk)
// =====================================================================
const K = { running: false, scanner: null, rules: null, clock: null, wake: null, last: null, pause: false, initAt: 0, resultEnd: null, gen: 0, facing: 'environment', enrolled: '' };

const RES = {
  in: ['CHECK-IN', 'வருகை பதிவு', '', 'check'],
  out: ['CHECK-OUT', 'வெளியேறுதல் பதிவு', 'out', 'check'],
  'already-in': ['ALREADY CHECKED IN', 'ஏற்கனவே வருகை பதிவு செய்யப்பட்டது', 'warn', 'info'],
  'already-out': ['ALREADY CHECKED OUT TODAY', 'இன்று ஏற்கனவே வெளியேறுதல் பதிவு செய்யப்பட்டது', 'warn', 'info'],
  'no-checkin': ['NO CHECK-IN FOUND', 'வருகை பதிவு இல்லை', 'warn', 'alert'],
  stale: ['CHECK-IN TOO OLD', 'பழைய வருகை பதிவு', 'warn', 'alert'],
  unknown: ['FACE NOT RECOGNISED', 'முகம் அடையாளம் காணப்படவில்லை', 'bad', 'x'],
  spoof: ['LIVE FACE NEEDED', 'நேரடி முகம் தேவை', 'bad', 'alert'],
  inactive: ['NOT ACTIVE', 'செயலில் இல்லை', 'bad', 'x'],
  error: ['NO CONNECTION', 'இணைப்பு இல்லை', 'bad', 'alert'],
  undone: ['CANCELLED', 'ரத்து செய்யப்பட்டது', 'info', 'info'],
};
function resultText(r) { const x = RES[r.result] || RES.error; return { en: x[0], ta: x[1] }; }
const RETRY = {
  noface: ['Face lost. Stand still and look at the camera', 'முகம் தெரியவில்லை. அசையாமல் கேமராவைப் பாருங்கள்'],
  many: ['One person at a time', 'ஒருவர் மட்டும் நில்லுங்கள்'],
  noblink: ['Blink not seen. Try again and blink slowly', 'சிமிட்டல் தெரியவில்லை. மீண்டும் மெதுவாக சிமிட்டுங்கள்'],
  noturn: ['Head turn not seen. Try again', 'தலை திருப்புதல் தெரியவில்லை. மீண்டும் முயற்சிக்கவும்'],
  changed: ['Face changed. One person only', 'முகம் மாறியது. ஒருவர் மட்டும்'],
  spoof: ['Live face needed. No photos or phone screens', 'நேரடி முகம் தேவை. புகைப்படம் / திரை ஏற்கப்படாது'],
  notlive: ['Live face needed. Try again in good light', 'நேரடி முகம் தேவை. நல்ல வெளிச்சத்தில் முயற்சிக்கவும்'],
  front: ['Look straight at the camera', 'நேராக கேமராவைப் பாருங்கள்'],
  centre: ['Keep still inside the circle', 'வட்டத்திற்குள் அசையாமல் இருங்கள்'],
};
function retryText(key) { const x = RETRY[key] || ['Try again', 'மீண்டும் முயற்சிக்கவும்']; return { en: x[0], ta: x[1] }; }

async function startKiosk() {
  show('kiosk');
  const gen = ++K.gen; // a camera switch restarts the scanner; an older loop must stop
  K.running = true;
  K.pause = false;
  $('#kLoad').hidden = false;
  $('#kResult').hidden = true;
  $('#kLoadMsg').textContent = 'Connecting to the server…';
  tickClock();
  clearInterval(K.clock);
  K.clock = setInterval(tickClock, 1000);
  keepAwake();
  let loadMsg = true; // engine loading text, only while this start is still waiting for it
  try {
    const eng = FX.loadEngine(m => { if (loadMsg && gen === K.gen) $('#kLoadMsg').textContent = m; });
    eng.catch(() => {}); // reported by the await below
    await kioskInit();
    await eng;
    loadMsg = false;
    if (gen !== K.gen) return;
    $('#kLoadMsg').textContent = 'Starting camera…';
    K.facing = camFacing();
    mirrorFor(K.facing, $('#kVideo'), $('#kCanvas'));
    kDeviceLine();
    K.scanner = new FX.Scanner($('#kVideo'), $('#kCanvas'), { rules: K.rules, onPrompt: kPrompt, facing: K.facing });
    await K.scanner.start();
    if (gen !== K.gen) return;
    $('#kLoad').hidden = true;
    kioskLoop(gen, K.scanner);
  } catch (e) {
    loadMsg = false;
    if (gen !== K.gen || e.code === 'STOPPED') return; // a newer start (camera switch, Try again) took over
    if (e.code === 'DEVICE') { S.dev = null; store.set(LS.dev, null); return showLogin(e.message + '. Log in as admin to register it again.'); }
    $('#kLoadMsg').innerHTML = esc(e.message) + '<br><br><button class="btn outline-light" type="button" data-act="kRetry">Try again</button> <button class="btn outline-light" type="button" data-act="kAdmin">Admin</button>';
  }
}
ACT.kRetry = () => { stopKiosk(); startKiosk(); };
// Back camera (supervisor holds the phone) <-> front camera (phone on a stand). Remembered on this phone.
ACT.kFlip = () => {
  if (K.resultDone) K.resultDone();
  store.set(LS.cam, otherFacing(camFacing()));
  stopKiosk();
  startKiosk();
};
function kDeviceLine() {
  $('#kDevice').textContent = [S.dev && S.dev.name, K.enrolled].filter(Boolean).join(' · ');
  $('#kCamTx').textContent = K.facing === 'user' ? 'Front' : 'Back';
  $('#kFlip').setAttribute('aria-label', (K.facing === 'user' ? 'Front' : 'Back') + ' camera. Tap to switch camera');
}
async function kioskInit() {
  const r = await api('kioskInit');
  K.rules = r.rules;
  K.initAt = Date.now();
  S.dev = Object.assign(S.dev, { name: r.device.name, mode: r.device.mode });
  store.set(LS.dev, S.dev);
  $('#kCompany').textContent = r.company;
  K.enrolled = r.enrolled + ' faces';
  kDeviceLine();
  $('#kMode').textContent = r.device.mode === 'Auto' ? 'Check-in / Check-out · வருகை / வெளியேறுதல்' : r.device.mode === 'Check-in only' ? 'Check-in only · வருகை மட்டும்' : 'Check-out only · வெளியேறுதல் மட்டும்';
  if (r.model !== FX.MODEL) throw new ApiError('MODEL', 'Server face model "' + r.model + '" does not match this app. Update the app files or Code.gs.');
  if (K.scanner) K.scanner.rules = r.rules;
}
function stopKiosk() {
  K.running = false;
  clearInterval(K.clock);
  if (K.scanner) { K.scanner.stop(); K.scanner = null; }
  if (K.wake) { K.wake.release().catch(() => {}); K.wake = null; }
}
function tickClock() {
  const d = new Date(serverNow());
  $('#kTime').textContent = d.toLocaleTimeString('en-IN', { timeZone: IST, hour: '2-digit', minute: '2-digit', hour12: true });
  $('#kDate').textContent = d.toLocaleDateString('en-IN', { timeZone: IST, weekday: 'long', day: 'numeric', month: 'long' });
}
async function keepAwake() {
  try { if ('wakeLock' in navigator && !K.wake) { K.wake = await navigator.wakeLock.request('screen'); K.wake.addEventListener('release', () => { K.wake = null; }); } } catch (e) { /* not allowed */ }
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && K.running) keepAwake();
});
function kPrompt(p, warn) {
  $('#kEn').textContent = p.en;
  $('#kTa').textContent = p.ta || '';
  $('#kPrompt').classList.toggle('warn', !!warn);
  const ring = $('#kRing');
  ring.className = 'k-ring ' + ({ hold: 'wait', blink: 'wait', turn: 'wait', back: 'wait', checking: 'go' }[p.key] || (warn ? 'bad' : ''));
}

async function kioskLoop(gen, sc) {
  while (K.running && gen === K.gen) {
    if (K.pause || document.visibilityState !== 'visible') { await sleep(400); continue; }
    try {
      if (Date.now() - K.initAt > 20 * 60000) { try { await kioskInit(); } catch (e) { if (e.code === 'DEVICE') throw e; } }
      await sc.waitForPerson();
      if (K.pause) continue;
      const cap = await sc.attempt();
      if (K.pause) continue;
      kPrompt({ key: 'checking', en: 'Checking…', ta: 'சரிபார்க்கிறது…' });
      const res = await scanSend(cap);
      await showResult(res);
      if (gen !== K.gen) break;
      await sc.waitForClear(5000);
    } catch (e) {
      if (!K.running || gen !== K.gen || e.code === 'STOPPED') break;
      if (e.code === 'RETRY') {
        if (e.key === 'noface') continue;
        kPrompt(retryText(e.key), true);
        beep('warn');
        await sleep(1800);
      } else if (e.code === 'DEVICE') {
        stopKiosk(); S.dev = null; store.set(LS.dev, null); return showLogin(e.message);
      } else if (e instanceof ApiError) {
        await showResult({ result: 'error', error: e.message });
      } else {
        console.error(e);
        await showResult({ result: 'error', error: e.message || String(e) });
      }
    }
  }
}

async function scanSend(cap) {
  const rid = (crypto.randomUUID ? crypto.randomUUID() : Date.now() + '-' + Math.random().toString(16).slice(2)).replace(/[^A-Za-z0-9-]/g, '');
  let lastErr;
  for (let i = 0; i < 3; i++) {
    try {
      return await api('scan', { rid: rid, model: FX.MODEL, embedding: cap.embedding, liveness: cap.liveness }, { timeout: 25000 });
    } catch (e) {
      lastErr = e;
      if (e.code !== 'NET' && e.code !== 'TIMEOUT' && e.code !== 'BUSY') throw e;
      await sleep(1200);
    }
  }
  throw lastErr;
}

function showResult(r) {
  return new Promise(resolve => {
    const x = RES[r.result] || RES.error;
    const box = $('#kResult');
    box.className = 'k-result ' + x[2];
    $('#krIcon').innerHTML = `<use href="#i-${x[3]}"/>`;
    const e = r.employee;
    const photo = $('#krPhoto');
    photo.hidden = !(e && e.photo);
    if (e && e.photo) photo.src = e.photo;
    $('#krName').textContent = e ? e.name : (r.result === 'unknown' ? 'Not recognised' : '');
    $('#krSub').textContent = e ? e.id + (e.dept ? ' · ' + e.dept : '') + (e.desig ? ' · ' + e.desig : '') : '';
    $('#krAction').textContent = x[0];
    $('#krActionTa').textContent = x[1];
    let time = '', extra = '';
    if (r.result === 'in') { time = r.checkIn; if (r.late > 0) extra = `Late by ${mins(r.late)} · ${mins(r.late)} தாமதம்`; else extra = 'On time · சரியான நேரம்'; }
    else if (r.result === 'out') { time = r.checkOut; extra = `Worked ${fmtH(r.hours)} · வேலை நேரம்` + (r.ot > 0 ? ` · Overtime ${r.ot} h · கூடுதல் நேரம்` : '') + (r.early > 0 ? ` · Left ${mins(r.early)} early` : ''); }
    else if (r.result === 'already-in') { time = r.checkIn; extra = r.nextOutAfter ? `Check-out allowed after ${r.nextOutAfter}` : 'Scan again when leaving · வெளியேறும் போது மீண்டும் ஸ்கேன் செய்யவும்'; }
    else if (r.result === 'already-out') { time = r.checkOut; extra = 'See the supervisor if you came back · மீண்டும் வந்திருந்தால் மேற்பார்வையாளரை அணுகவும்'; }
    else if (r.result === 'no-checkin') extra = 'You cannot check out without checking in · வருகை பதிவு இல்லாமல் வெளியேற முடியாது';
    else if (r.result === 'stale') { time = r.checkIn; extra = 'Please see the supervisor · மேற்பார்வையாளரை அணுகவும்'; }
    else if (r.result === 'unknown') extra = 'Try again, or use manual entry · மீண்டும் முயற்சிக்கவும்';
    else if (r.result === 'spoof') extra = 'Photos and phone screens are not accepted · புகைப்படம் / திரை ஏற்கப்படாது';
    else if (r.result === 'inactive') extra = 'Contact the office · அலுவலகத்தை அணுகவும்';
    else if (r.result === 'undone') extra = 'Please scan again · மீண்டும் ஸ்கேன் செய்யவும்';
    else extra = (r.error || '') + ' · Try again';
    $('#krTime').textContent = time || '';
    $('#krExtra').textContent = extra;
    const undoMs = r.undoUntil ? r.undoUntil - serverNow() : 0;
    $('#krUndo').hidden = !(undoMs > 1000);
    $('#krManual').hidden = !['unknown', 'spoof', 'error'].includes(r.result);
    K.last = r;
    box.hidden = false;
    K.pause = true;
    beep(['in', 'out'].includes(r.result) ? 'ok' : (x[2] === 'bad' ? 'bad' : 'warn'));
    if (navigator.vibrate) navigator.vibrate(['in', 'out'].includes(r.result) ? 120 : [80, 60, 80]);
    const secs = (K.rules ? K.rules.resultSeconds : 4) + (['in', 'out'].includes(r.result) ? 0 : 1.5);
    const bar = $('#krBar');
    bar.style.transition = 'none'; bar.style.transform = 'scaleX(1)';
    requestAnimationFrame(() => { bar.style.transition = `transform ${secs}s linear`; bar.style.transform = 'scaleX(0)'; });
    if (undoMs > 1000) setTimeout(() => { $('#krUndo').hidden = true; }, Math.min(undoMs, secs * 1000));
    const done = () => { clearTimeout(K.resultEnd); box.hidden = true; K.pause = false; K.resultDone = null; kPrompt({ key: 'noface', en: 'Look at the camera', ta: 'கேமராவைப் பாருங்கள்' }); resolve(); };
    K.resultDone = done;
    clearTimeout(K.resultEnd);
    K.resultEnd = setTimeout(done, secs * 1000);
  });
}

ACT.kUndo = async el => {
  const r = K.last;
  if (!r || !r.rid) return;
  clearTimeout(K.resultEnd);
  busy(el, true, 'Cancelling…');
  try {
    await api('scanUndo', { rid: r.rid });
    busy(el, false);
    if (K.resultDone) K.resultDone();
    showResult({ result: 'undone' });
  } catch (e) {
    busy(el, false);
    $('#krExtra').textContent = e.message;
    K.resultEnd = setTimeout(() => { if (K.resultDone) K.resultDone(); }, 2500);
  }
};
ACT.kManual = async () => {
  if (K.resultDone) K.resultDone();
  K.pause = true;
  const tok = await kioskLogin('Manual entry', 'Supervisor or admin login. The login is forgotten after this entry.', true);
  if (tok) await manualFlow('', tok);
  if ($('#kResult').hidden) K.pause = false; // a result screen un-pauses by itself
};
ACT.kAdmin = async () => {
  if (K.resultDone) K.resultDone();
  K.pause = true;
  const r = await kioskLogin('Admin', 'Admin login opens the admin app on this phone. Return to the scanner from the account button.', false);
  if (r) { S.ses = r; store.set(LS.ses, r); stopKiosk(); openApp(); return; }
  K.pause = false;
};
ACT.kFull = () => {
  const d = document.documentElement;
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  else if (d.requestFullscreen) d.requestFullscreen({ navigationUI: 'hide' }).catch(() => toast('Full screen not allowed here', 'bad'));
};
function kioskLogin(title, text, short) {
  return openSheet(title, `<p class="muted">${esc(text)}</p><form id="klForm"><label class="field"><span>Username</span><input id="klU" autocomplete="username" autocapitalize="none" required></label><label class="field"><span>Password</span><input id="klP" type="password" autocomplete="current-password" required></label><p class="msg" id="klMsg"></p><button class="btn primary block" type="submit">Continue</button></form>`, b => {
    $('#klForm', b).onsubmit = async ev => {
      ev.preventDefault();
      const btn = $('#klForm button', b);
      busy(btn, true, 'Checking…');
      try {
        const r = await api('login', { username: $('#klU', b).value.trim(), password: $('#klP', b).value, short: short }, { noAuth: true });
        if (!short && r.role !== 'Admin') { $('#klMsg', b).textContent = 'Only an Admin can open the admin app on the scanner.'; busy(btn, false); return; }
        closeSheet(short ? r.token : { token: r.token, name: r.name, role: r.role, username: r.username, exp: r.exp });
      } catch (e) { $('#klMsg', b).textContent = e.message; busy(btn, false); }
    };
  });
}

let audioCtx = null;
function beep(kind) {
  try {
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    const tones = kind === 'ok' ? [[880, 0, 0.12], [1320, 0.13, 0.18]] : kind === 'bad' ? [[220, 0, 0.35]] : [[520, 0, 0.1], [520, 0.16, 0.1]];
    tones.forEach(([f, at, len]) => {
      const o = audioCtx.createOscillator(), g = audioCtx.createGain();
      o.type = kind === 'bad' ? 'square' : 'sine';
      o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, audioCtx.currentTime + at);
      g.gain.exponentialRampToValueAtTime(0.25, audioCtx.currentTime + at + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, audioCtx.currentTime + at + len);
      o.connect(g).connect(audioCtx.destination);
      o.start(audioCtx.currentTime + at);
      o.stop(audioCtx.currentTime + at + len + 0.05);
    });
  } catch (e) { /* no sound */ }
}

boot();
