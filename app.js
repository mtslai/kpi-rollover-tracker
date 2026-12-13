/* Daily Target & Rollover Tracker — v2 (Auth, Custom Date, Range Backup, Cloud Sync) */
(() => {
  'use strict';

  const LEGACY_KEY = 'kpi-rollover-tracker-v1';
  const USERS_KEY = 'kpi-rollover-users-v2';
  const SESSION_KEY = 'kpi-rollover-session-v2';
  const DATA_PREFIX = 'kpi-rollover-data-v2:';

  const PW_SALT = 'kpi-rollover-v2:';
  // SHA-256 of PW_SALT + default Admin password (never hinted in UI)
  const ADMIN_DEFAULT_HASH = 'e9ef83354a2d66c906604fd588375978058f5f10f8a9a98df948c7972ae7010d';

  const DOW = ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7'];
  const DOW_FULL = ['Chủ nhật', 'Thứ hai', 'Thứ ba', 'Thứ tư', 'Thứ năm', 'Thứ sáu', 'Thứ bảy'];
  const DEFAULT_TARGET = 12;
  const DEFAULT_INITIAL = 16;

  const $ = (s) => document.querySelector(s);
  const pad = (n) => String(n).padStart(2, '0');
  const round = (x) => Math.round(x * 1e6) / 1e6;
  const hashPw = (pw) => CloudDB.sha256(PW_SALT + String(pw));
  const userKey = (u) => String(u || '').trim().toLowerCase();

  /* ---------------- Date helpers (UTC-based, no timezone drift) ---------------- */
  function parseISO(s) { const [y, m, d] = s.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d)); }
  function toISO(dt) { return dt.toISOString().slice(0, 10); }
  function addDays(s, n) { const d = parseISO(s); d.setUTCDate(d.getUTCDate() + n); return toISO(d); }
  function dowOf(s) { return parseISO(s).getUTCDay(); }
  function mondayOf(s) { const d = parseISO(s); d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7)); return toISO(d); }
  function todayISO() { const n = new Date(); return `${n.getFullYear()}-${pad(n.getMonth() + 1)}-${pad(n.getDate())}`; }
  function isoWeek(s) {
    const d = parseISO(s);
    d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7) + 3);
    const year = d.getUTCFullYear();
    const jan4 = new Date(Date.UTC(year, 0, 4));
    jan4.setUTCDate(jan4.getUTCDate() - ((jan4.getUTCDay() + 6) % 7) + 3);
    return { year, week: 1 + Math.round((d - jan4) / (7 * 864e5)) };
  }
  function fmtDate(s, withYear = false) { const [y, m, d] = s.split('-'); return withYear ? `${d}/${m}/${y}` : `${d}/${m}`; }
  const isISODate = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(parseISO(s));

  /* ---------------- Number helpers ---------------- */
  const nf = new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 2 });
  const fmt = (n) => nf.format(n);
  function signed(n) {
    if (n == null) return '';
    if (n > 0) return '+' + fmt(n);
    if (n < 0) return '-' + fmt(-n);
    return '0';
  }
  const signClass = (n) => (n == null ? '' : n > 0 ? 'pos' : n < 0 ? 'neg' : 'zero');
  function toNum(v, def) { if (v === '' || v === null || v === undefined) return def; const n = Number(v); return Number.isFinite(n) ? n : def; }

  /* ---------------- Accounts & Session ---------------- */
  function defaultUsersDoc() {
    return {
      updatedAt: 1,
      list: [
        { username: 'Admin', role: 'admin', hash: ADMIN_DEFAULT_HASH, createdAt: 1 }
      ]
    };
  }

  function sanitizeUsersDoc(doc) {
    if (!doc || !Array.isArray(doc.list) || !doc.list.length) return defaultUsersDoc();
    const seen = new Set();
    const list = [];
    for (const u of doc.list) {
      if (!u || typeof u.username !== 'string' || !u.username.trim() || typeof u.hash !== 'string') continue;
      const k = userKey(u.username);
      if (seen.has(k)) continue;
      seen.add(k);
      list.push({
        username: u.username.trim(),
        role: u.role === 'admin' ? 'admin' : 'user',
        hash: u.hash,
        createdAt: Number(u.createdAt) || Date.now()
      });
    }
    if (!list.some((u) => u.role === 'admin')) {
      list.unshift({ username: 'Admin', role: 'admin', hash: ADMIN_DEFAULT_HASH, createdAt: 1 });
    }
    return { updatedAt: Number(doc.updatedAt) || Date.now(), list };
  }

  function loadUsersLocal() {
    try {
      const raw = localStorage.getItem(USERS_KEY);
      return raw ? sanitizeUsersDoc(JSON.parse(raw)) : defaultUsersDoc();
    } catch (e) {
      return defaultUsersDoc();
    }
  }

  function saveUsersLocal(doc) {
    try { localStorage.setItem(USERS_KEY, JSON.stringify(doc)); } catch (e) { /* ignore */ }
  }

  function loadSession() {
    try {
      const raw = localStorage.getItem(SESSION_KEY) || sessionStorage.getItem(SESSION_KEY);
      if (!raw) return null;
      const s = JSON.parse(raw);
      return s && s.username ? s : null;
    } catch (e) {
      return null;
    }
  }

  function saveSession(session, remember) {
    try {
      localStorage.removeItem(SESSION_KEY);
      sessionStorage.removeItem(SESSION_KEY);
      if (session) {
        (remember ? localStorage : sessionStorage).setItem(SESSION_KEY, JSON.stringify(session));
      }
    } catch (e) { /* ignore */ }
  }

  /* ---------------- KPI State ---------------- */
  function makeDays(start, n) {
    return Array.from({ length: n }, (_, i) => ({ date: addDays(start, i), done: null, target: null, prev: null }));
  }

  function defaultState() {
    const start = addDays(mondayOf(todayISO()), -14);
    return {
      version: 2,
      updatedAt: 0,
      target: DEFAULT_TARGET,
      initialBalance: DEFAULT_INITIAL,
      useInitialForNext: false,
      filter: 'all',
      days: makeDays(start, 21)
    };
  }

  function sanitizeState(s) {
    const def = defaultState();
    if (!s || typeof s !== 'object') return def;
    const out = {
      version: 2,
      updatedAt: Number(s.updatedAt) || 0,
      target: toNum(s.target, DEFAULT_TARGET),
      initialBalance: toNum(s.initialBalance, DEFAULT_INITIAL),
      useInitialForNext: Boolean(s.useInitialForNext),
      filter: typeof s.filter === 'string' ? s.filter : 'all',
      days: []
    };
    const valid = Array.isArray(s.days) ? s.days.filter((d) => d && isISODate(d.date)) : [];
    if (!valid.length) { out.days = def.days; return out; }

    const map = new Map(valid.map((d) => [
      d.date,
      { done: toNum(d.done, null), target: toNum(d.target, null), prev: toNum(d.prev, null) }
    ]));
    const dates = valid.map((d) => d.date).sort();
    const start = mondayOf(dates[0]);
    const end = addDays(mondayOf(dates[dates.length - 1]), 6);
    for (let cur = start; cur <= end; cur = addDays(cur, 1)) {
      const hit = map.get(cur);
      out.days.push({
        date: cur,
        done: hit ? hit.done : null,
        target: hit ? hit.target : null,
        prev: hit ? hit.prev : null
      });
    }
    return out;
  }

  function storageKeyFor(username) {
    return DATA_PREFIX + userKey(username);
  }

  function loadUserDataLocal(username) {
    try {
      const key = storageKeyFor(username);
      const raw = localStorage.getItem(key);
      if (raw) return sanitizeState(JSON.parse(raw));
      // Migrate legacy v1 data into Admin account once
      if (userKey(username) === 'admin') {
        const legacy = localStorage.getItem(LEGACY_KEY);
        if (legacy) {
          const migrated = sanitizeState(JSON.parse(legacy));
          migrated.updatedAt = Date.now();
          localStorage.setItem(key, JSON.stringify(migrated));
          return migrated;
        }
      }
      return defaultState();
    } catch (e) {
      return defaultState();
    }
  }

  function saveUserDataLocal(username, data) {
    try { localStorage.setItem(storageKeyFor(username), JSON.stringify(data)); }
    catch (e) { toast('Không thể lưu dữ liệu vào trình duyệt'); }
  }

  /* ---------------- Runtime Globals ---------------- */
  let usersDoc = loadUsersLocal();
  let currentUser = null;    // { username, role }
  let viewingUser = null;    // username whose data is currently shown
  let state = defaultState();
  let calc = null;

  /* ---------------- Cloud Sync (Auto) ---------------- */
  let saveTimer = null;
  let cloudTimer = null;
  let autoSyncTimer = null;
  let pendingPush = false;
  let pulling = false;

  function updateSyncBadgeIdle() {
    const foot = $('#footNote');
    if (!foot) return;
    if (!CloudDB.isConfigured()) {
      foot.textContent = 'Đang lưu cục bộ trên thiết bị này. Admin có thể kết nối Cloud Database để đồng bộ mọi thiết bị.';
    } else {
      const p = CloudDB.getConfig().provider === 'firebase' ? 'Firebase' : 'Supabase';
      foot.textContent = `Dữ liệu tự động đồng bộ qua ${p} Cloud Database trên mọi thiết bị.`;
    }
  }

  function startAutoSync() {
    stopAutoSync();
    if (!CloudDB.isConfigured()) return;
    autoSyncTimer = setInterval(() => {
      if (document.visibilityState !== 'visible' || !currentUser || !viewingUser || pendingPush || pulling) return;
      const active = document.activeElement;
      if (active && (active.tagName === 'INPUT' || active.tagName === 'SELECT' || active.tagName === 'TEXTAREA')) return;
      syncUsersFromCloud();
      pullDataFromCloud(viewingUser, true);
    }, 10000);
  }

  function stopAutoSync() {
    if (autoSyncTimer) { clearInterval(autoSyncTimer); autoSyncTimer = null; }
  }

  async function syncUsersFromCloud() {
    if (!CloudDB.isConfigured()) return;
    try {
      const remote = await CloudDB.get('users');
      if (remote && Array.isArray(remote.list)) {
        const clean = sanitizeUsersDoc(remote);
        if (clean.updatedAt >= usersDoc.updatedAt) {
          usersDoc = clean;
          saveUsersLocal(usersDoc);
        } else {
          await CloudDB.set('users', usersDoc);
        }
      } else {
        await CloudDB.set('users', usersDoc);
      }
    } catch (e) {
      // Offline or unreachable — keep local users
    }
  }

  async function syncUsersToCloud() {
    usersDoc.updatedAt = Date.now();
    saveUsersLocal(usersDoc);
    if (!CloudDB.isConfigured()) return;
    try {
      await CloudDB.set('users', usersDoc);
    } catch (e) { /* retry on next sync */ }
  }

  async function pullDataFromCloud(username, silent = true) {
    if (!CloudDB.isConfigured() || !username || pendingPush || pulling) { updateSyncBadgeIdle(); return; }
    pulling = true;
    const cloudKey = 'kpi_' + userKey(username);
    try {
      const remote = await CloudDB.get(cloudKey);
      if (username !== viewingUser || pendingPush) return;
      if (remote && Array.isArray(remote.days)) {
        const clean = sanitizeState(remote);
        if (clean.updatedAt > state.updatedAt) {
          state = clean;
          saveUserDataLocal(username, state);
          render();
          if (!silent) toast('Đã tải dữ liệu mới nhất từ Cloud');
        } else if (state.updatedAt > clean.updatedAt) {
          await CloudDB.set(cloudKey, state);
          if (!silent) toast('Đã đẩy dữ liệu lên Cloud');
        } else if (!silent) {
          toast('Dữ liệu đã được đồng bộ');
        }
      } else if (state.updatedAt > 0 || state.days.some((d) => d.done != null)) {
        state.updatedAt = state.updatedAt || Date.now();
        saveUserDataLocal(username, state);
        await CloudDB.set(cloudKey, state);
        if (!silent) toast('Đã đồng bộ dữ liệu lên Cloud');
      } else if (!silent) {
        toast('Đã kết nối Cloud Database');
      }
      updateSyncBadgeIdle();
    } catch (e) {
      if (!silent) toast('Không thể kết nối Cloud Database');
    } finally {
      pulling = false;
    }
  }

  function scheduleCloudPush() {
    if (!CloudDB.isConfigured() || !viewingUser) return;
    clearTimeout(cloudTimer);
    pendingPush = true;
    const targetUser = viewingUser;
    cloudTimer = setTimeout(async () => {
      try {
        await CloudDB.set('kpi_' + userKey(targetUser), state);
      } catch (e) { /* offline — will push on next sync */ }
      finally { pendingPush = false; }
    }, 350);
  }

  function save() {
    state.updatedAt = Date.now();
    clearTimeout(saveTimer);
    const u = viewingUser;
    saveTimer = setTimeout(() => {
      if (u) saveUserDataLocal(u, state);
      scheduleCloudPush();
    }, 120);
  }

  function saveNow() {
    state.updatedAt = Date.now();
    clearTimeout(saveTimer);
    if (viewingUser) saveUserDataLocal(viewingUser, state);
    scheduleCloudPush();
  }

  /* ---------------- Core calculation ----------------
   * Chỉ tính khi ngày có "Đã thực hiện":
   *   Chỉ tiêu ngày        = d.target (nếu đặt riêng) ?? state.target
   *   Dư/Nợ trong ngày     = Đã thực hiện − Chỉ tiêu ngày
   *   Dư/Nợ từ hôm trước   = Dư/Nợ lũy kế của ngày (đã nhập) liền trước, ngày đầu = Số dư ban đầu
   *   Dư/Nợ lũy kế         = Dư/Nợ từ hôm trước + Dư/Nợ trong ngày
   */
  const isDayDone = (r) => r != null && r.done != null && r.cum >= 0;

  function computeFor(data) {
    const baseTarget = data.target;
    let prev = data.initialBalance;
    let last = null;

    const rows = data.days.map((d, i) => {
      const w = isoWeek(d.date);
      const customTarget = d.target != null ? d.target : null;
      const dayTarget = customTarget != null ? customTarget : baseTarget;
      const r = {
        i, date: d.date, dow: dowOf(d.date), week: w.week, year: w.year, wkey: `${w.year}-W${pad(w.week)}`,
        done: d.done, target: dayTarget, customTarget, diff: null, prev: null, cum: null
      };
      if (d.done != null) {
        const dayPrev = d.prev != null ? d.prev : prev;
        r.diff = round(d.done - dayTarget);
        r.prev = dayPrev;
        r.cum = round(dayPrev + r.diff);
        prev = r.cum;
        last = r;
      }
      return r;
    });

    const weeks = [];
    for (const r of rows) {
      let w = weeks[weeks.length - 1];
      if (!w || w.key !== r.wkey) {
        w = { key: r.wkey, week: r.week, year: r.year, idx: weeks.length, rows: [], totalDone: 0, totalDiff: 0, totalTarget: 0, endCum: null, entered: 0, hit: 0 };
        weeks.push(w);
      }
      w.rows.push(r);
      if (r.done != null) {
        w.totalDone = round(w.totalDone + r.done);
        w.totalDiff = round(w.totalDiff + r.diff);
        w.totalTarget = round(w.totalTarget + r.target);
        w.endCum = r.cum;
        w.entered++;
        if (isDayDone(r)) w.hit++;
      }
    }
    const multiYear = new Set(weeks.map((w) => w.year)).size > 1;
    weeks.forEach((w) => { w.label = multiYear ? `Tuần ${w.week}/${w.year}` : `Tuần ${w.week}`; });

    return { rows, weeks, current: prev, last };
  }

  function compute() { return computeFor(state); }

  function visibleWeeks() {
    if (state.filter === 'all') return calc.weeks;
    const w = calc.weeks.find((x) => x.key === state.filter);
    return w ? [w] : calc.weeks;
  }
  const visibleRows = () => visibleWeeks().flatMap((w) => w.rows);

  /* ---------------- Rendering ---------------- */
  function render() {
    if (!currentUser) return;
    calc = compute();
    if (state.filter !== 'all' && !calc.weeks.some((w) => w.key === state.filter)) state.filter = 'all';
    renderTopbar();
    renderHeader();
    renderFilters();
    renderTable();
    renderChart();
  }

  function refresh() {
    if (!currentUser) return;
    calc = compute();
    renderHeader();
    renderFilters();
    refreshTableValues();
    renderChart();
  }

  function renderTopbar() {
    const t = todayISO();
    const w = isoWeek(t);
    $('#todayLabel').textContent = `${DOW_FULL[dowOf(t)]}, ${fmtDate(t, true)} · Tuần ${w.week}`;
    $('#userDisplay').textContent = currentUser.username;
    $('#adminBtn').hidden = currentUser.role !== 'admin';

    const banner = $('#viewBanner');
    if (viewingUser && userKey(viewingUser) !== userKey(currentUser.username)) {
      banner.hidden = false;
      $('#viewBannerText').textContent = `Đang xem & chỉnh sửa dữ liệu của tài khoản: ${viewingUser}`;
    } else {
      banner.hidden = true;
    }
  }

  function renderHeader() {
    const cur = calc.current;
    const card = $('#balanceCard');
    card.classList.remove('is-pos', 'is-neg');
    if (cur > 0) card.classList.add('is-pos');
    else if (cur < 0) card.classList.add('is-neg');
    $('#currentBalance').textContent = signed(cur);
    $('#currentHint').textContent = calc.last
      ? `Tính đến ${DOW_FULL[calc.last.dow]} ${fmtDate(calc.last.date, true)} (${calc.weeks.find((w) => w.key === calc.last.wkey).label})`
      : 'Chưa nhập dữ liệu — đang hiển thị số dư ban đầu';

    const ti = $('#targetInput');
    if (document.activeElement !== ti) ti.value = state.target;
    const ii = $('#initialInput');
    if (document.activeElement !== ii) ii.value = state.initialBalance;

    const entered = calc.rows.filter((r) => r.done != null);
    const hit = entered.filter((r) => isDayDone(r)).length;
    const total = entered.reduce((s, r) => s + r.done, 0);
    const avg = entered.length ? total / entered.length : null;
    $('#miniStats').innerHTML = `
      <div><b>${entered.length}/${calc.rows.length}</b><span>Ngày đã nhập</span></div>
      <div><b>${entered.length ? Math.round((hit / entered.length) * 100) + '%' : '—'}</b><span>Đạt chỉ tiêu (${hit} ngày)</span></div>
      <div><b>${avg == null ? '—' : fmt(round(avg))}</b><span>TB / ngày</span></div>
      <div><b>${fmt(round(total))}</b><span>Tổng đã thực hiện</span></div>`;
  }

  function renderFilters() {
    const el = $('#weekFilters');
    const chips = [`<button type="button" class="chip${state.filter === 'all' ? ' active' : ''}" data-filter="all" role="tab" aria-selected="${state.filter === 'all'}">Tất cả</button>`];
    for (const w of calc.weeks) {
      const active = state.filter === w.key;
      const first = w.rows[0].date, lastD = w.rows[w.rows.length - 1].date;
      chips.push(`<button type="button" class="chip${active ? ' active' : ''}" data-filter="${w.key}" role="tab" aria-selected="${active}" title="${fmtDate(first, true)} – ${fmtDate(lastD, true)}"><span class="dot ${w.entered ? signClass(w.totalDiff) : ''}"></span>${w.label}</button>`);
    }
    const scroll = el.scrollLeft;
    el.innerHTML = chips.join('');
    el.scrollLeft = scroll;
  }

  function renderTable() {
    const today = todayISO();
    let html = '';
    for (const w of visibleWeeks()) {
      const tone = 'tone-' + (w.idx % 4);
      w.rows.forEach((r, j) => {
        const cls = ['day', tone];
        if (r.date === today) cls.push('is-today');
        if (r.dow === 0) cls.push('is-sun');
        const ctBadge = (r.customTarget != null && r.customTarget !== state.target)
          ? `<span class="ct-badge" title="Chỉ tiêu riêng ngày này: ${fmt(r.customTarget)}">CT ${fmt(r.customTarget)}</span>`
          : '';
        html += `<tr class="${cls.join(' ')}" data-i="${r.i}" data-date="${r.date}">`;
        if (j === 0) html += `<td class="col-week" rowspan="${w.rows.length}"><span class="wk">${w.label}</span></td>`;
        html += `<td class="col-date" data-edit-date="${r.date}" title="Bấm để sửa chỉ tiêu ngày này" style="cursor:pointer"><span class="dow-inline">${DOW[r.dow]}</span><span class="d">${fmtDate(r.date)}<span class="yr">/${r.date.slice(0, 4)}</span></span>${r.date === today ? '<span class="today-pill">Hôm nay</span>' : ''}${ctBadge}</td>`;
        html += `<td class="col-dow">${DOW_FULL[r.dow]}</td>`;
        html += `<td class="col-done"><input class="done-input" type="number" inputmode="decimal" step="any" data-i="${r.i}" value="${r.done ?? ''}" placeholder="—" aria-label="Đã thực hiện ${DOW_FULL[r.dow]} ${fmtDate(r.date, true)}"></td>`;
        html += '<td class="num c-diff"></td><td class="num c-prev"></td><td class="num c-cum"></td><td class="col-status c-status"></td></tr>';
      });
      html += `<tr class="week-sum" data-w="${w.key}">` +
        '<td class="col-week">Σ</td>' +
        `<td class="col-date"><span class="sum-label">Tổng ${w.label}</span><span class="sum-sub c-wsub"></span></td>` +
        '<td class="col-dow"></td>' +
        '<td class="num c-wdone"></td><td class="num c-wdiff"></td><td class="num c-wprev"></td><td class="num c-wcum"></td><td class="col-status c-wstatus"></td></tr>';
    }
    $('#tbody').innerHTML = html;
    refreshTableValues();
  }

  function setCell(el, v) {
    if (!el) return;
    el.textContent = signed(v);
    el.classList.remove('pos', 'neg', 'zero');
    const c = signClass(v);
    if (c) el.classList.add(c);
  }

  function refreshTableValues() {
    const tbody = $('#tbody');
    tbody.querySelectorAll('tr.day').forEach((tr) => {
      const r = calc.rows[+tr.dataset.i];
      if (!r) return;
      setCell(tr.querySelector('.c-diff'), r.diff);
      setCell(tr.querySelector('.c-prev'), r.prev);
      setCell(tr.querySelector('.c-cum'), r.cum);
      const st = tr.querySelector('.c-status');
      if (st) {
        if (r.done == null) st.innerHTML = '';
        else if (isDayDone(r)) st.innerHTML = '<span class="status-badge ok">Hoàn thành</span>';
        else st.innerHTML = '<span class="status-badge fail">Chưa hoàn thành</span>';
      }
    });
    tbody.querySelectorAll('tr.week-sum').forEach((tr) => {
      const w = calc.weeks.find((x) => x.key === tr.dataset.w);
      if (!w) return;
      const done = tr.querySelector('.c-wdone');
      done.textContent = w.entered ? fmt(w.totalDone) : '';
      setCell(tr.querySelector('.c-wdiff'), w.entered ? w.totalDiff : null);
      setCell(tr.querySelector('.c-wcum'), w.endCum);
      tr.querySelector('.c-wprev').textContent = '';
      tr.querySelector('.c-wsub').textContent = w.entered ? `${w.entered}/${w.rows.length} ngày · đạt ${w.hit}` : 'Chưa có dữ liệu';
      const ws = tr.querySelector('.c-wstatus');
      if (ws) ws.textContent = w.entered ? `${w.hit}/${w.entered} đạt` : '';
    });
  }

  /* ---------------- Chart (SVG) ---------------- */
  let chartPts = [];
  let chartGeom = null;

  function niceStep(range, count) {
    const raw = range / count;
    const mag = Math.pow(10, Math.floor(Math.log10(raw)));
    const n = raw / mag;
    return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * mag;
  }

  function renderChart() {
    const wrap = $('#chartWrap'), svg = $('#chart'), empty = $('#chartEmpty'), tip = $('#chartTip');
    const pts = visibleRows().filter((r) => r.cum != null);
    chartPts = pts;
    tip.hidden = true;

    const W = Math.max(260, wrap.clientWidth || 600);
    const H = Math.max(140, wrap.clientHeight || 200);
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);

    if (!pts.length) {
      svg.innerHTML = '';
      empty.hidden = false;
      $('#chartRange').textContent = '';
      chartGeom = null;
      return;
    }
    empty.hidden = true;
    $('#chartRange').textContent = pts.length === 1
      ? fmtDate(pts[0].date, true)
      : `${fmtDate(pts[0].date)} – ${fmtDate(pts[pts.length - 1].date, true)} · ${pts.length} ngày`;

    const L = 40, R = 14, T = 12, B = 24;
    const vals = pts.map((p) => p.cum);
    let mn = Math.min(0, ...vals), mx = Math.max(0, ...vals);
    if (mn === mx) { mx += 1; mn -= 1; }
    const step = niceStep(mx - mn, 4);
    mn = Math.floor(mn / step) * step;
    mx = Math.ceil(mx / step) * step;
    if (mx === Math.max(0, ...vals) && mx !== 0) mx += step * 0.25;
    if (mn === Math.min(0, ...vals) && mn !== 0) mn -= step * 0.25;

    const n = pts.length;
    const X = (i) => (n === 1 ? L + (W - L - R) / 2 : L + (i * (W - L - R)) / (n - 1));
    const Y = (v) => T + ((mx - v) / (mx - mn)) * (H - T - B);
    const y0 = Y(0);
    chartGeom = { X, Y, W, L, R, n };

    let g = '';
    for (let v = Math.ceil(mn / step) * step; v <= mx + 1e-9; v += step) {
      const y = Y(v).toFixed(1);
      const vv = round(v);
      g += `<line class="${vv === 0 ? 'zero' : 'grid'}" x1="${L}" x2="${W - R}" y1="${y}" y2="${y}"/>`;
      g += `<text x="${L - 6}" y="${y}" text-anchor="end" dominant-baseline="middle">${signed(vv)}</text>`;
    }
    const maxLabels = Math.max(2, Math.floor((W - L - R) / 58));
    const stride = Math.ceil(n / maxLabels);
    pts.forEach((p, i) => {
      const isLast = i === n - 1;
      if (i % stride === 0 || (isLast && (n - 1) % stride >= stride / 2)) {
        g += `<text x="${X(i).toFixed(1)}" y="${H - 6}" text-anchor="middle">${fmtDate(p.date)}</text>`;
      }
    });

    const line = pts.map((p, i) => `${i ? 'L' : 'M'}${X(i).toFixed(1)},${Y(p.cum).toFixed(1)}`).join('');
    const area = `${line}L${X(n - 1).toFixed(1)},${y0.toFixed(1)}L${X(0).toFixed(1)},${y0.toFixed(1)}Z`;

    const defs = `<defs>
      <linearGradient id="gPos" x1="0" y1="0" x2="0" y2="1"><stop offset="0" style="stop-color:var(--pos);stop-opacity:.28"/><stop offset="1" style="stop-color:var(--pos);stop-opacity:.03"/></linearGradient>
      <linearGradient id="gNeg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" style="stop-color:var(--neg);stop-opacity:.03"/><stop offset="1" style="stop-color:var(--neg);stop-opacity:.28"/></linearGradient>
      <clipPath id="cPos"><rect x="0" y="0" width="${W}" height="${Math.max(0, y0)}"/></clipPath>
      <clipPath id="cNeg"><rect x="0" y="${y0}" width="${W}" height="${Math.max(0, H - y0)}"/></clipPath>
    </defs>`;

    let shapes = '';
    if (n > 1) {
      shapes += `<path d="${area}" fill="url(#gPos)" clip-path="url(#cPos)"/>`;
      shapes += `<path d="${area}" fill="url(#gNeg)" clip-path="url(#cNeg)"/>`;
      shapes += `<path d="${line}" class="line-pos" fill="none" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round" clip-path="url(#cPos)"/>`;
      shapes += `<path d="${line}" class="line-neg" fill="none" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round" clip-path="url(#cNeg)"/>`;
    }
    const showDots = n <= 35;
    pts.forEach((p, i) => {
      if (showDots || i === n - 1) {
        const r = i === n - 1 ? 4.5 : 3;
        shapes += `<circle class="dot" cx="${X(i).toFixed(1)}" cy="${Y(p.cum).toFixed(1)}" r="${r}" style="fill:var(${p.cum < 0 ? '--neg' : '--pos'})"/>`;
      }
    });
    shapes += `<g id="hoverG" style="display:none"><line class="hover-line" id="hoverLine" y1="${T}" y2="${H - B}"/><circle id="hoverDot" r="5.5" class="dot"/></g>`;

    svg.innerHTML = defs + g + shapes;
  }

  function onChartMove(e) {
    if (!chartGeom || !chartPts.length) return;
    const svg = $('#chart'), tip = $('#chartTip');
    const rect = svg.getBoundingClientRect();
    const scale = chartGeom.W / rect.width;
    const px = (e.clientX - rect.left) * scale;
    const { X, Y, L, R, W, n } = chartGeom;
    let i = n === 1 ? 0 : Math.round(((px - L) / (W - L - R)) * (n - 1));
    i = Math.max(0, Math.min(n - 1, i));
    const p = chartPts[i];
    const hx = X(i), hy = Y(p.cum);
    const hg = svg.querySelector('#hoverG');
    if (!hg) return;
    hg.style.display = '';
    const hl = svg.querySelector('#hoverLine');
    hl.setAttribute('x1', hx); hl.setAttribute('x2', hx);
    const hd = svg.querySelector('#hoverDot');
    hd.setAttribute('cx', hx); hd.setAttribute('cy', hy);
    hd.style.fill = `var(${p.cum < 0 ? '--neg' : '--pos'})`;

    tip.innerHTML = `<b>${DOW[p.dow]} ${fmtDate(p.date, true)}</b> · Lũy kế <b>${signed(p.cum)}</b><br>Đã TH ${fmt(p.done)} / CT ${fmt(p.target)} · Trong ngày ${signed(p.diff)}`;
    tip.hidden = false;
    const left = hx / scale;
    const half = tip.offsetWidth / 2;
    tip.style.left = Math.max(half, Math.min(rect.width - half, left)) + 'px';
    tip.style.top = (hy / scale < 60 ? hy / scale + 12 : hy / scale - tip.offsetHeight - 12) + 'px';
  }
  function onChartLeave() {
    $('#chartTip').hidden = true;
    const hg = $('#chart').querySelector('#hoverG');
    if (hg) hg.style.display = 'none';
  }

  /* ---------------- Modal helpers ---------------- */
  function openModal(id) {
    const el = $('#' + id);
    if (el) el.hidden = false;
  }
  function closeModal(id) {
    const el = $('#' + id);
    if (el) el.hidden = true;
  }

  /* ---------------- Custom Date KPI Entry ---------------- */
  function openCustomDateModal(presetDate) {
    const date = isISODate(presetDate) ? presetDate : todayISO();
    $('#cdDate').value = date;
    syncCustomDateFields();
    openModal('customDateModal');
    setTimeout(() => $('#cdDone').focus(), 40);
  }

  function syncCustomDateFields() {
    const date = $('#cdDate').value;
    if (!isISODate(date)) return;
    const found = state.days.find((d) => d.date === date);
    $('#cdDone').value = found && found.done != null ? found.done : '';
    $('#cdTarget').placeholder = `Mặc định (${fmt(state.target)})`;
    $('#cdTarget').value = (found && found.target != null && found.target !== state.target) ? found.target : '';
    updateCustomDatePreview();
  }

  function updateCustomDatePreview() {
    const date = $('#cdDate').value;
    const box = $('#cdPreview');
    if (!isISODate(date)) { box.textContent = 'Vui lòng chọn ngày hợp lệ.'; return; }
    const w = isoWeek(date);
    const done = toNum($('#cdDone').value, null);
    const customT = toNum($('#cdTarget').value, null);
    const effTarget = customT != null ? customT : state.target;
    const exists = state.days.some((d) => d.date === date);
    let txt = `<b>${DOW_FULL[dowOf(date)]}, ${fmtDate(date, true)}</b> (Tuần ${w.week}) · Chỉ tiêu áp dụng: <b>${fmt(effTarget)}</b>`;
    if (done != null) {
      const diff = round(done - effTarget);
      txt += `<br>Dư/Nợ trong ngày: <b class="${signClass(diff)}">${signed(diff)}</b>`;
    } else {
      txt += '<br>Chưa nhập số thực hiện (ngày này sẽ chưa tính lũy kế).';
    }
    if (!exists) txt += '<br><span class="muted">Ngày nằm ngoài phạm vi hiện tại — hệ thống sẽ tự thêm tuần chứa ngày này.</span>';
    box.innerHTML = txt;
  }

  function ensureDateInState(date) {
    const first = state.days[0].date;
    const last = state.days[state.days.length - 1].date;
    if (date < first) {
      const newStart = mondayOf(date);
      const prepend = [];
      for (let cur = newStart; cur < first; cur = addDays(cur, 1)) {
        prepend.push({ date: cur, done: null, target: null, prev: null });
      }
      state.days = prepend.concat(state.days);
    } else if (date > last) {
      const newEnd = addDays(mondayOf(date), 6);
      for (let cur = addDays(last, 1); cur <= newEnd; cur = addDays(cur, 1)) {
        state.days.push({ date: cur, done: null, target: null, prev: null });
      }
    }
  }

  function saveCustomDate(e) {
    e.preventDefault();
    const date = $('#cdDate').value;
    if (!isISODate(date)) { toast('Vui lòng chọn ngày hợp lệ'); return; }
    const done = toNum($('#cdDone').value, null);
    const rawTarget = toNum($('#cdTarget').value, null);

    ensureDateInState(date);
    const entry = state.days.find((d) => d.date === date);
    const wasEmpty = entry.done == null;
    entry.done = done;
    if (done != null) {
      entry.target = rawTarget != null ? rawTarget : (entry.target != null ? entry.target : state.target);
      if (wasEmpty && state.useInitialForNext) {
        entry.prev = state.initialBalance;
        state.useInitialForNext = false;
      }
    } else {
      entry.target = (rawTarget != null && rawTarget !== state.target) ? rawTarget : null;
      entry.prev = null;
    }

    const w = isoWeek(date);
    const wkey = `${w.year}-W${pad(w.week)}`;
    if (state.filter !== 'all' && state.filter !== wkey) state.filter = wkey;

    saveNow();
    closeModal('customDateModal');
    render();
    toast(`Đã lưu ngày ${fmtDate(date, true)}`);

    const row = $(`tr.day[data-date="${date}"]`);
    if (row) {
      row.scrollIntoView({ behavior: 'smooth', block: 'center' });
      row.classList.remove('flash-row');
      void row.offsetWidth;
      row.classList.add('flash-row');
    }
  }

  /* ---------------- Advanced Backup & Restore ---------------- */
  function openBackupModal() {
    const first = state.days[0].date;
    const last = state.days[state.days.length - 1].date;
    if (!$('#bkFrom').value) $('#bkFrom').value = first;
    if (!$('#bkTo').value) $('#bkTo').value = last;
    updateBackupUI();
    openModal('backupModal');
  }

  function getBackupScope() {
    const checked = document.querySelector('input[name="bkScope"]:checked');
    return checked ? checked.value : 'all';
  }
  function getBackupFormat() {
    const checked = document.querySelector('input[name="bkFormat"]:checked');
    return checked ? checked.value : 'json';
  }

  function getRangeSlice(from, to) {
    // Compute opening balance right before `from` using full calc
    let opening = state.initialBalance;
    for (const r of calc.rows) {
      if (r.date < from && r.cum != null) opening = r.cum;
    }
    const rows = calc.rows.filter((r) => r.date >= from && r.date <= to);
    return { opening, rows };
  }

  function updateBackupUI() {
    const scope = getBackupScope();
    $('#bkRangeBox').hidden = scope !== 'range';
    const box = $('#bkPreview');
    if (scope === 'all') {
      const entered = calc.rows.filter((r) => r.done != null).length;
      box.innerHTML = `Sẽ sao lưu <b>toàn bộ ${calc.rows.length} ngày</b> (${fmtDate(state.days[0].date, true)} – ${fmtDate(state.days[state.days.length - 1].date, true)}), gồm <b>${entered} ngày</b> đã nhập dữ liệu.`;
    } else {
      const from = $('#bkFrom').value;
      const to = $('#bkTo').value;
      if (!isISODate(from) || !isISODate(to)) {
        box.textContent = 'Vui lòng chọn đầy đủ Từ ngày và Đến ngày.';
        return;
      }
      if (from > to) {
        box.innerHTML = '<span class="neg">Từ ngày phải nhỏ hơn hoặc bằng Đến ngày.</span>';
        return;
      }
      const { opening, rows } = getRangeSlice(from, to);
      const entered = rows.filter((r) => r.done != null).length;
      box.innerHTML = `Khoảng <b>${fmtDate(from, true)} – ${fmtDate(to, true)}</b>: tìm thấy <b>${rows.length} ngày</b> (${entered} ngày đã nhập).<br>Số dư đầu kỳ trước ${fmtDate(from, true)}: <b>${signed(opening)}</b>.`;
    }
  }

  function applyQuickRange(kind) {
    const t = todayISO();
    let from = state.days[0].date;
    let to = state.days[state.days.length - 1].date;
    if (kind === 'week') {
      from = mondayOf(t);
      to = addDays(from, 6);
    } else if (kind === 'month') {
      const [y, m] = t.split('-').map(Number);
      from = `${y}-${pad(m)}-01`;
      const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
      to = `${y}-${pad(m)}-${pad(lastDay)}`;
    } else if (kind === '30d') {
      to = t;
      from = addDays(t, -29);
    } else if (kind === 'entered') {
      const entered = calc.rows.filter((r) => r.done != null);
      if (entered.length) {
        from = entered[0].date;
        to = entered[entered.length - 1].date;
      }
    }
    $('#bkFrom').value = from;
    $('#bkTo').value = to;
    updateBackupUI();
  }

  function executeBackup(e) {
    e.preventDefault();
    const scope = getBackupScope();
    const format = getBackupFormat();
    const from = $('#bkFrom').value;
    const to = $('#bkTo').value;

    if (scope === 'range') {
      if (!isISODate(from) || !isISODate(to) || from > to) {
        toast('Khoảng thời gian không hợp lệ');
        return;
      }
    }

    if (format === 'xlsx') {
      if (scope === 'all') {
        exportExcelRows(calc.weeks, `Toàn bộ (${fmtDate(state.days[0].date, true)} – ${fmtDate(state.days[state.days.length - 1].date, true)})`, state.initialBalance, calc.current, `KPI_Tracker_${todayISO()}.xlsx`);
      } else {
        const { opening, rows } = getRangeSlice(from, to);
        if (!rows.length) { toast('Không có dữ liệu trong khoảng thời gian đã chọn'); return; }
        const weeks = groupRowsToWeeks(rows);
        const lastWithCum = [...rows].reverse().find((r) => r.cum != null);
        const endBal = lastWithCum ? lastWithCum.cum : opening;
        exportExcelRows(weeks, `${fmtDate(from, true)} – ${fmtDate(to, true)}`, opening, endBal, `KPI_Tracker_${from}_${to}.xlsx`);
      }
      closeModal('backupModal');
      return;
    }

    // JSON backup
    let payload;
    let filename;
    if (scope === 'all') {
      payload = {
        version: 2,
        scope: 'all',
        exportedAt: new Date().toISOString(),
        owner: viewingUser,
        target: state.target,
        initialBalance: state.initialBalance,
        filter: state.filter,
        days: state.days
      };
      filename = `KPI_Backup_All_${todayISO()}.json`;
    } else {
      const { opening, rows } = getRangeSlice(from, to);
      if (!rows.length) { toast('Không có dữ liệu trong khoảng thời gian đã chọn'); return; }
      payload = {
        version: 2,
        scope: 'range',
        from,
        to,
        exportedAt: new Date().toISOString(),
        owner: viewingUser,
        target: state.target,
        initialBalance: opening,
        days: rows.map((r) => ({ date: r.date, done: r.done, target: r.customTarget, prev: state.days[r.i] ? state.days[r.i].prev : null }))
      };
      filename = `KPI_Backup_${from}_to_${to}.json`;
    }
    downloadBlob(new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }), filename);
    closeModal('backupModal');
    toast(`Đã tải xuống ${filename}`);
  }

  function groupRowsToWeeks(rows) {
    const weeks = [];
    for (const r of rows) {
      let w = weeks[weeks.length - 1];
      if (!w || w.key !== r.wkey) {
        w = { key: r.wkey, week: r.week, year: r.year, rows: [], totalDone: 0, totalDiff: 0, totalTarget: 0, endCum: null, entered: 0, hit: 0 };
        weeks.push(w);
      }
      w.rows.push(r);
      if (r.done != null) {
        w.totalDone = round(w.totalDone + r.done);
        w.totalDiff = round(w.totalDiff + r.diff);
        w.totalTarget = round(w.totalTarget + r.target);
        w.endCum = r.cum;
        w.entered++;
        if (isDayDone(r)) w.hit++;
      }
    }
    const multiYear = new Set(weeks.map((w) => w.year)).size > 1;
    weeks.forEach((w) => { w.label = multiYear ? `Tuần ${w.week}/${w.year}` : `Tuần ${w.week}`; });
    return weeks;
  }

  function restore(file) {
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const data = JSON.parse(reader.result);
        if (!data || !Array.isArray(data.days) || !data.days.length) throw new Error('bad');
        const isRange = data.scope === 'range';
        const merge = isRange
          ? confirm(`Đây là bản sao lưu theo mốc thời gian (${data.from} – ${data.to}).\n\nBấm OK để GỘP vào dữ liệu hiện tại.\nBấm Cancel để xem tùy chọn thay thế toàn bộ.`)
          : confirm('Bấm OK để GỘP dữ liệu từ file vào bảng hiện tại.\nBấm Cancel nếu bạn muốn THAY THẾ toàn bộ dữ liệu.');

        if (merge) {
          for (const d of data.days) {
            if (!d || !isISODate(d.date)) continue;
            ensureDateInState(d.date);
            const entry = state.days.find((x) => x.date === d.date);
            if (entry) {
              entry.done = toNum(d.done, null);
              entry.target = toNum(d.target, null);
              entry.prev = toNum(d.prev, null);
            }
          }
          saveNow();
          render();
          toast(`Đã gộp ${data.days.length} ngày từ bản sao lưu`);
        } else {
          if (!confirm('Xác nhận THAY THẾ toàn bộ dữ liệu hiện tại bằng file sao lưu này?')) return;
          state = sanitizeState(data);
          saveNow();
          render();
          toast('Đã khôi phục toàn bộ dữ liệu');
        }
      } catch (e) {
        toast('File sao lưu không hợp lệ');
      }
    };
    reader.readAsText(file);
  }

  /* ---------------- Excel Export ---------------- */
  function exportExcelRows(weeks, scopeText, initBal, curBal, filename) {
    if (typeof XlsxLite === 'undefined') { toast('Không tải được thư viện xuất Excel'); return; }
    const S = XlsxLite.STYLE;
    const now = new Date();
    const nowStr = `${pad(now.getDate())}/${pad(now.getMonth() + 1)}/${now.getFullYear()} ${pad(now.getHours())}:${pad(now.getMinutes())}`;
    const cell = (v, s) => ({ v, s });

    const rows = [
      [cell(`BÁO CÁO THEO DÕI CHỈ TIÊU KPI HÀNG NGÀY (${viewingUser || ''})`, S.TITLE)],
      [cell('Chỉ tiêu mặc định:', S.LABEL), cell(state.target, S.LABEL), null,
        cell('Số dư đầu kỳ:', S.LABEL), cell(initBal, S.SIGNED_BOLD), null,
        cell('Tổng dư/nợ cuối kỳ:', S.LABEL), cell(curBal, S.SIGNED_BOLD)],
      [cell('Phạm vi:', S.LABEL), cell(scopeText), null, null, null, null, cell('Ngày xuất:', S.LABEL), cell(nowStr)],
      [],
      ['Tuần', 'Ngày', 'Thứ', 'Chỉ tiêu', 'Đã thực hiện', 'Dư/Nợ trong ngày', 'Dư/Nợ từ hôm trước', 'Dư/Nợ lũy kế', 'Trạng thái'].map((h) => cell(h, S.HEADER))
    ];
    for (const w of weeks) {
      for (const r of w.rows) {
        const statusCell = r.done == null
          ? cell('', S.TEXT_CENTER)
          : (isDayDone(r) ? cell('Hoàn thành', S.STATUS_OK) : cell('Chưa hoàn thành', S.STATUS_FAIL));
        rows.push([
          cell(w.label, S.TEXT_CENTER),
          cell(fmtDate(r.date, true), S.TEXT_CENTER),
          cell(DOW_FULL[r.dow], S.TEXT),
          cell(r.target, S.NUM),
          cell(r.done, S.NUM),
          cell(r.diff, S.SIGNED),
          cell(r.prev, S.SIGNED),
          cell(r.cum, S.SIGNED),
          statusCell
        ]);
      }
      rows.push([
        cell(`Tổng ${w.label}`, S.SUM_TEXT),
        cell(w.entered ? `${w.entered}/${w.rows.length} ngày` : '', S.SUM_TEXT),
        cell('', S.SUM_TEXT),
        cell(w.entered ? w.totalTarget : null, S.SUM_NUM),
        cell(w.entered ? w.totalDone : null, S.SUM_NUM),
        cell(w.entered ? w.totalDiff : null, S.SUM_SIGNED),
        cell('', S.SUM_TEXT),
        cell(w.endCum, S.SUM_SIGNED),
        cell(w.entered ? `${w.hit}/${w.entered} đạt` : '', S.SUM_TEXT)
      ]);
    }

    const bytes = XlsxLite.build({
      sheetName: 'KPI Tracker',
      cols: [14, 13, 11, 10, 14, 18, 20, 16, 18],
      rows,
      merges: ['A1:I1', 'B3:F3'],
      freezeRows: 5
    });
    XlsxLite.download(filename, bytes);
    toast(`Đã xuất ${filename}`);
  }

  function exportExcel() {
    const weeks = visibleWeeks();
    const scope = state.filter === 'all'
      ? `Tất cả (${weeks[0].label} – ${weeks[weeks.length - 1].label})`
      : `${weeks[0].label} (${fmtDate(weeks[0].rows[0].date, true)} – ${fmtDate(weeks[0].rows[weeks[0].rows.length - 1].date, true)})`;
    const name = state.filter === 'all'
      ? `KPI_Tracker_${todayISO()}.xlsx`
      : `KPI_${weeks[0].label.replace(/[\s/]+/g, '_')}_${weeks[0].year}.xlsx`;
    exportExcelRows(weeks, scope, state.initialBalance, calc.current, name);
  }

  function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  }

  /* ---------------- Auth Flows ---------------- */
  function showLoginScreen() {
    $('#appRoot').hidden = true;
    $('#loginScreen').hidden = false;
    $('#loginError').hidden = true;
    $('#loginPass').value = '';
    const note = $('#loginSyncNote');
    if (CloudDB.isConfigured()) {
      const p = CloudDB.getConfig().provider === 'firebase' ? 'Firebase' : 'Supabase';
      note.textContent = `Đã kết nối ${p} Cloud Database — dữ liệu đồng bộ mọi thiết bị`;
      note.hidden = false;
    } else {
      note.hidden = true;
    }
    setTimeout(() => $('#loginUser').focus(), 40);
  }

  async function enterApp(user) {
    currentUser = { username: user.username, role: user.role };
    viewingUser = user.username;
    state = loadUserDataLocal(viewingUser);
    $('#loginScreen').hidden = true;
    $('#appRoot').hidden = false;
    updateSyncBadgeIdle();
    render();
    await pullDataFromCloud(viewingUser, true);
    startAutoSync();
  }

  async function handleLogin(e) {
    e.preventDefault();
    const uname = $('#loginUser').value.trim();
    const pw = $('#loginPass').value;
    const err = $('#loginError');
    err.hidden = true;

    if (!uname || !pw) {
      err.textContent = 'Vui lòng nhập đầy đủ tên đăng nhập và mật khẩu.';
      err.hidden = false;
      return;
    }

    const btn = $('#loginSubmitBtn');
    btn.disabled = true;
    btn.textContent = 'Đang kiểm tra…';
    try {
      await syncUsersFromCloud();
      const found = usersDoc.list.find((u) => userKey(u.username) === userKey(uname));
      if (!found || found.hash !== hashPw(pw)) {
        err.textContent = 'Tên đăng nhập hoặc mật khẩu không đúng.';
        err.hidden = false;
        return;
      }
      saveSession({ username: found.username, role: found.role, loginAt: Date.now() }, $('#rememberMe').checked);
      await enterApp(found);
      toast(`Xin chào, ${found.username}`);
    } finally {
      btn.disabled = false;
      btn.textContent = 'Đăng nhập';
    }
  }

  function handleLogout() {
    stopAutoSync();
    saveNow();
    saveSession(null, true);
    currentUser = null;
    viewingUser = null;
    showLoginScreen();
    toast('Đã đăng xuất');
  }

  /* ---------------- Password Change ---------------- */
  function openPasswordModal() {
    $('#pwOld').value = '';
    $('#pwNew').value = '';
    $('#pwConfirm').value = '';
    $('#pwError').hidden = true;
    openModal('passwordModal');
    setTimeout(() => $('#pwOld').focus(), 40);
  }

  async function handleChangePassword(e) {
    e.preventDefault();
    const oldPw = $('#pwOld').value;
    const newPw = $('#pwNew').value;
    const conf = $('#pwConfirm').value;
    const err = $('#pwError');
    err.hidden = true;

    const u = usersDoc.list.find((x) => userKey(x.username) === userKey(currentUser.username));
    if (!u || u.hash !== hashPw(oldPw)) {
      err.textContent = 'Mật khẩu hiện tại không đúng.';
      err.hidden = false;
      return;
    }
    if (newPw.length < 6) {
      err.textContent = 'Mật khẩu mới phải có ít nhất 6 ký tự.';
      err.hidden = false;
      return;
    }
    if (newPw !== conf) {
      err.textContent = 'Xác nhận mật khẩu mới không khớp.';
      err.hidden = false;
      return;
    }
    u.hash = hashPw(newPw);
    await syncUsersToCloud();
    closeModal('passwordModal');
    toast('Đã cập nhật mật khẩu');
  }

  /* ---------------- Admin Panel ---------------- */
  function openAdminModal(tab = 'users') {
    if (!currentUser || currentUser.role !== 'admin') return;
    switchAdminTab(tab);
    renderAdminUsers();
    loadCloudForm();
    openModal('adminModal');
  }

  function switchAdminTab(tab) {
    document.querySelectorAll('#adminModal .tab-btn').forEach((b) => b.classList.toggle('active', b.dataset.atab === tab));
    $('#atabUsers').hidden = tab !== 'users';
    $('#atabCloud').hidden = tab !== 'cloud';
  }

  function renderAdminUsers() {
    const list = $('#adminUserList');
    const adminCount = usersDoc.list.filter((u) => u.role === 'admin').length;
    list.innerHTML = usersDoc.list.map((u) => {
      const isSelf = userKey(u.username) === userKey(currentUser.username);
      const isViewing = userKey(u.username) === userKey(viewingUser);
      const canDelete = !isSelf && !(u.role === 'admin' && adminCount <= 1);
      return `<div class="user-row">
        <div class="user-info">
          <b>${escapeHtml(u.username)}</b>
          <span class="role-badge${u.role === 'admin' ? ' admin' : ''}">${u.role === 'admin' ? 'Admin' : 'Thành viên'}</span>
          ${isSelf ? '<span class="muted small">(Bạn)</span>' : ''}
        </div>
        <div class="user-actions">
          <button type="button" class="btn small-btn" data-uact="view" data-uname="${escapeHtml(u.username)}" ${isViewing ? 'disabled' : ''}>${isViewing ? 'Đang xem' : 'Xem dữ liệu'}</button>
          <button type="button" class="btn small-btn" data-uact="resetpw" data-uname="${escapeHtml(u.username)}">Đổi MK</button>
          ${canDelete ? `<button type="button" class="btn small-btn danger" data-uact="delete" data-uname="${escapeHtml(u.username)}">Xóa</button>` : ''}
        </div>
      </div>`;
    }).join('');
  }

  function escapeHtml(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  async function handleCreateUser(e) {
    e.preventDefault();
    const uname = $('#newUsername').value.trim();
    const pw = $('#newPassword').value;
    const role = $('#newRole').value === 'admin' ? 'admin' : 'user';
    const err = $('#createUserError');
    err.hidden = true;

    if (!/^[a-zA-Z0-9._-]{2,32}$/.test(uname)) {
      err.textContent = 'Tên đăng nhập dài 2–32 ký tự (chữ, số, ., _, -).';
      err.hidden = false;
      return;
    }
    if (usersDoc.list.some((u) => userKey(u.username) === userKey(uname))) {
      err.textContent = 'Tên đăng nhập này đã tồn tại.';
      err.hidden = false;
      return;
    }
    if (pw.length < 6) {
      err.textContent = 'Mật khẩu phải có ít nhất 6 ký tự.';
      err.hidden = false;
      return;
    }
    usersDoc.list.push({ username: uname, role, hash: hashPw(pw), createdAt: Date.now() });
    await syncUsersToCloud();
    $('#newUsername').value = '';
    $('#newPassword').value = '';
    renderAdminUsers();
    toast(`Đã tạo tài khoản ${uname}`);
  }

  async function handleUserAction(e) {
    const btn = e.target.closest('[data-uact]');
    if (!btn) return;
    const act = btn.dataset.uact;
    const uname = btn.dataset.uname;
    const u = usersDoc.list.find((x) => userKey(x.username) === userKey(uname));
    if (!u) return;

    if (act === 'view') {
      saveNow();
      viewingUser = u.username;
      state = loadUserDataLocal(viewingUser);
      closeModal('adminModal');
      render();
      await pullDataFromCloud(viewingUser, true);
      toast(`Đang xem dữ liệu của ${viewingUser}`);
    } else if (act === 'resetpw') {
      const npw = prompt(`Nhập mật khẩu mới cho tài khoản "${u.username}" (tối thiểu 6 ký tự):`);
      if (npw === null) return;
      if (npw.length < 6) { toast('Mật khẩu phải có ít nhất 6 ký tự'); return; }
      u.hash = hashPw(npw);
      await syncUsersToCloud();
      toast(`Đã đổi mật khẩu cho ${u.username}`);
    } else if (act === 'delete') {
      if (!confirm(`Xóa tài khoản "${u.username}"?`)) return;
      usersDoc.list = usersDoc.list.filter((x) => userKey(x.username) !== userKey(u.username));
      await syncUsersToCloud();
      if (userKey(viewingUser) === userKey(u.username)) {
        viewingUser = currentUser.username;
        state = loadUserDataLocal(viewingUser);
        render();
      }
      renderAdminUsers();
      toast(`Đã xóa tài khoản ${u.username}`);
    }
  }

  /* ---------------- Cloud Config Form (Admin) ---------------- */
  function loadCloudForm() {
    const c = CloudDB.getConfig();
    $('#cloudProvider').value = c.provider;
    $('#firebaseUrlInput').value = c.firebaseUrl;
    $('#supabaseUrlInput').value = c.supabaseUrl;
    $('#supabaseKeyInput').value = c.supabaseKey;
    $('#cloudError').hidden = true;
    toggleCloudFields();
  }

  function toggleCloudFields() {
    const p = $('#cloudProvider').value;
    $('#cloudFirebaseFields').hidden = p !== 'firebase';
    $('#cloudSupabaseFields').hidden = p !== 'supabase';
  }

  function readCloudForm() {
    return {
      provider: $('#cloudProvider').value,
      firebaseUrl: $('#firebaseUrlInput').value.trim(),
      supabaseUrl: $('#supabaseUrlInput').value.trim(),
      supabaseKey: $('#supabaseKeyInput').value.trim()
    };
  }

  async function handleTestCloud() {
    const err = $('#cloudError');
    err.hidden = true;
    const cfg = readCloudForm();
    if (cfg.provider === 'none') {
      toast('Đang chọn chế độ lưu cục bộ');
      return;
    }
    try {
      $('#testCloudBtn').disabled = true;
      $('#testCloudBtn').textContent = 'Đang kiểm tra…';
      await CloudDB.testConnection(cfg);
      toast('Kết nối Cloud Database thành công!');
    } catch (e) {
      err.textContent = 'Kết nối thất bại: ' + (e.message || e);
      err.hidden = false;
    } finally {
      $('#testCloudBtn').disabled = false;
      $('#testCloudBtn').textContent = 'Kiểm tra kết nối';
    }
  }

  async function handleSaveCloud(e) {
    e.preventDefault();
    const err = $('#cloudError');
    err.hidden = true;
    const cfg = readCloudForm();
    if (cfg.provider !== 'none') {
      try {
        await CloudDB.testConnection(cfg);
      } catch (ex) {
        err.textContent = 'Không thể kết nối: ' + (ex.message || ex);
        err.hidden = false;
        return;
      }
    }
    CloudDB.saveConfig(cfg);
    updateSyncBadgeIdle();
    if (CloudDB.isConfigured()) {
      await syncUsersFromCloud();
      await pullDataFromCloud(viewingUser, false);
      startAutoSync();
    } else {
      stopAutoSync();
      toast('Đã chuyển về chế độ lưu cục bộ');
    }
    closeModal('adminModal');
  }

  function handleDownloadConfigJs() {
    const cfg = readCloudForm();
    const content = CloudDB.buildConfigFileContent(cfg);
    downloadBlob(new Blob([content], { type: 'application/javascript' }), 'config.js');
    toast('Đã tải config.js — thay thế file này trên GitHub để mọi thiết bị tự kết nối');
  }

  /* ---------------- Statistics Modal ---------------- */
  let statsMode = 'week';

  function openStatsModal() {
    // Populate weeks
    const wkSel = $('#stWeekSelect');
    const prevWk = wkSel.value;
    wkSel.innerHTML = calc.weeks.map((w) => {
      const f = fmtDate(w.rows[0].date, true);
      const l = fmtDate(w.rows[w.rows.length - 1].date, true);
      return `<option value="${w.key}">${w.label} (${f} – ${l})</option>`;
    }).join('');
    if (prevWk && calc.weeks.some((w) => w.key === prevWk)) {
      wkSel.value = prevWk;
    } else if (state.filter !== 'all' && calc.weeks.some((w) => w.key === state.filter)) {
      wkSel.value = state.filter;
    } else {
      const latestWithData = [...calc.weeks].reverse().find((w) => w.entered > 0);
      wkSel.value = (latestWithData || calc.weeks[calc.weeks.length - 1]).key;
    }

    // Default month
    if (!$('#stMonthInput').value) {
      const refDate = calc.last ? calc.last.date : todayISO();
      $('#stMonthInput').value = refDate.slice(0, 7);
    }

    // Populate years
    const yrSel = $('#stYearSelect');
    const prevYr = yrSel.value;
    const years = [...new Set([...calc.rows.map((r) => r.date.slice(0, 4)), todayISO().slice(0, 4)])].sort().reverse();
    yrSel.innerHTML = years.map((y) => `<option value="${y}">Năm ${y}</option>`).join('');
    yrSel.value = (prevYr && years.includes(prevYr)) ? prevYr : (calc.last ? calc.last.date.slice(0, 4) : years[0]);

    // Default custom range
    if (!$('#stFrom').value) $('#stFrom').value = state.days[0].date;
    if (!$('#stTo').value) $('#stTo').value = state.days[state.days.length - 1].date;

    switchStatsMode(statsMode);
    openModal('statsModal');
  }

  function switchStatsMode(mode) {
    statsMode = mode;
    document.querySelectorAll('#statsTabs .tab-btn').forEach((b) => b.classList.toggle('active', b.dataset.smode === mode));
    $('#stPickerWeek').hidden = mode !== 'week';
    $('#stPickerMonth').hidden = mode !== 'month';
    $('#stPickerYear').hidden = mode !== 'year';
    $('#stPickerCustom').hidden = mode !== 'custom';
    renderStats();
  }

  function getStatsPeriod() {
    let from = '', to = '', label = '', fileTag = '';
    if (statsMode === 'week') {
      const w = calc.weeks.find((x) => x.key === $('#stWeekSelect').value) || calc.weeks[calc.weeks.length - 1];
      from = w.rows[0].date;
      to = w.rows[w.rows.length - 1].date;
      label = `${w.label} (${fmtDate(from, true)} – ${fmtDate(to, true)})`;
      fileTag = w.key;
    } else if (statsMode === 'month') {
      const ym = $('#stMonthInput').value;
      if (!/^\d{4}-\d{2}$/.test(ym)) return null;
      const [y, m] = ym.split('-').map(Number);
      const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
      from = `${y}-${pad(m)}-01`;
      to = `${y}-${pad(m)}-${pad(lastDay)}`;
      label = `Tháng ${pad(m)}/${y}`;
      fileTag = `Thang_${y}-${pad(m)}`;
    } else if (statsMode === 'year') {
      const y = $('#stYearSelect').value;
      if (!/^\d{4}$/.test(y)) return null;
      from = `${y}-01-01`;
      to = `${y}-12-31`;
      label = `Năm ${y}`;
      fileTag = `Nam_${y}`;
    } else {
      from = $('#stFrom').value;
      to = $('#stTo').value;
      if (!isISODate(from) || !isISODate(to) || from > to) return null;
      label = `${fmtDate(from, true)} – ${fmtDate(to, true)}`;
      fileTag = `${from}_${to}`;
    }
    const { opening, rows } = getRangeSlice(from, to);
    const entered = rows.filter((r) => r.done != null);
    return { from, to, label, fileTag, opening, rows, entered };
  }

  function renderStats() {
    const kpis = $('#stKpis');
    const wrap = $('#stTableWrap');
    const period = getStatsPeriod();
    if (!period) {
      kpis.innerHTML = '';
      wrap.innerHTML = '<div class="st-empty">Vui lòng chọn khoảng thời gian hợp lệ (Từ ngày ≤ Đến ngày).</div>';
      return;
    }
    const { rows, entered } = period;
    const totalDone = round(entered.reduce((s, r) => s + r.done, 0));
    const totalTarget = round(entered.reduce((s, r) => s + r.target, 0));
    const totalDiff = round(entered.reduce((s, r) => s + r.diff, 0));
    const hit = entered.filter((r) => isDayDone(r)).length;
    const pct = entered.length ? Math.round((hit / entered.length) * 100) : 0;
    const avg = entered.length ? round(totalDone / entered.length) : null;
    let maxR = null, minR = null;
    for (const r of entered) {
      if (!maxR || r.done > maxR.done) maxR = r;
      if (!minR || r.done < minR.done) minR = r;
    }

    kpis.innerHTML = `
      <div class="st-box highlight">
        <span class="st-lbl">Tổng đã thực hiện</span>
        <span class="st-val">${fmt(totalDone)}</span>
        <span class="st-sub">${entered.length} ngày đã nhập</span>
      </div>
      <div class="st-box">
        <span class="st-lbl">Tổng chỉ tiêu</span>
        <span class="st-val">${fmt(totalTarget)}</span>
        <span class="st-sub">Trong ${entered.length} ngày nhập</span>
      </div>
      <div class="st-box">
        <span class="st-lbl">Tổng Dư/Nợ kỳ</span>
        <span class="st-val ${signClass(totalDiff)}">${entered.length ? signed(totalDiff) : '—'}</span>
        <span class="st-sub">${entered.length ? 'Lũy kế cuối: ' + signed(entered[entered.length - 1].cum) : 'Chưa có dữ liệu'}</span>
      </div>
      <div class="st-box">
        <span class="st-lbl">Hoàn thành</span>
        <span class="st-val">${entered.length ? pct + '%' : '—'}</span>
        <span class="st-sub">${hit}/${entered.length} ngày đạt</span>
      </div>
      <div class="st-box">
        <span class="st-lbl">Trung bình / ngày</span>
        <span class="st-val">${avg == null ? '—' : fmt(avg)}</span>
        <span class="st-sub">Tính trên ngày đã nhập</span>
      </div>
      <div class="st-box">
        <span class="st-lbl">Cao nhất / Thấp nhất</span>
        <span class="st-val">${maxR ? fmt(maxR.done) + ' / ' + fmt(minR.done) : '—'}</span>
        <span class="st-sub">${maxR ? fmtDate(maxR.date) + ' · ' + fmtDate(minR.date) : 'Chưa có dữ liệu'}</span>
      </div>`;

    if (!entered.length) {
      wrap.innerHTML = `<div class="st-empty">Chưa có dữ liệu nào trong <b>${escapeHtml(period.label)}</b>.</div>`;
      return;
    }

    if (statsMode === 'year') {
      const byMonth = new Map();
      for (const r of entered) {
        const k = r.date.slice(0, 7);
        let m = byMonth.get(k);
        if (!m) { m = { key: k, days: 0, target: 0, done: 0, diff: 0, hit: 0, endCum: null }; byMonth.set(k, m); }
        m.days++;
        m.target = round(m.target + r.target);
        m.done = round(m.done + r.done);
        m.diff = round(m.diff + r.diff);
        if (isDayDone(r)) m.hit++;
        m.endCum = r.cum;
      }
      wrap.innerHTML = `<table class="st-table"><thead><tr>
        <th>Tháng</th><th class="num">Ngày nhập</th><th class="num">Chỉ tiêu</th><th class="num">Đã TH</th><th class="num">Dư/Nợ</th><th class="num">Lũy kế cuối</th><th class="num">Hoàn thành</th>
      </tr></thead><tbody>${[...byMonth.values()].map((m) => `<tr>
        <td><b>Tháng ${m.key.slice(5)}/${m.key.slice(0, 4)}</b></td>
        <td class="num">${m.days}</td>
        <td class="num">${fmt(m.target)}</td>
        <td class="num"><b>${fmt(m.done)}</b></td>
        <td class="num ${signClass(m.diff)}">${signed(m.diff)}</td>
        <td class="num ${signClass(m.endCum)}"><b>${signed(m.endCum)}</b></td>
        <td class="num">${m.hit}/${m.days}</td>
      </tr>`).join('')}</tbody></table>`;
    } else if (statsMode === 'month' || rows.length > 14) {
      const weeks = groupRowsToWeeks(rows).filter((w) => w.entered > 0);
      wrap.innerHTML = `<table class="st-table"><thead><tr>
        <th>Tuần</th><th class="num">Ngày nhập</th><th class="num">Chỉ tiêu</th><th class="num">Đã TH</th><th class="num">Dư/Nợ</th><th class="num">Lũy kế cuối</th><th class="num">Hoàn thành</th>
      </tr></thead><tbody>${weeks.map((w) => `<tr>
        <td><b>${w.label}</b></td>
        <td class="num">${w.entered}</td>
        <td class="num">${fmt(w.totalTarget)}</td>
        <td class="num"><b>${fmt(w.totalDone)}</b></td>
        <td class="num ${signClass(w.totalDiff)}">${signed(w.totalDiff)}</td>
        <td class="num ${signClass(w.endCum)}"><b>${signed(w.endCum)}</b></td>
        <td class="num">${w.hit}/${w.entered}</td>
      </tr>`).join('')}</tbody></table>`;
    } else {
      wrap.innerHTML = `<table class="st-table"><thead><tr>
        <th>Ngày</th><th>Thứ</th><th class="num">Chỉ tiêu</th><th class="num">Đã TH</th><th class="num">Trong ngày</th><th class="num">Lũy kế</th><th style="text-align:center">Trạng thái</th>
      </tr></thead><tbody>${entered.map((r) => `<tr>
        <td>${fmtDate(r.date, true)}</td>
        <td>${DOW[r.dow]}</td>
        <td class="num">${fmt(r.target)}</td>
        <td class="num"><b>${fmt(r.done)}</b></td>
        <td class="num ${signClass(r.diff)}">${signed(r.diff)}</td>
        <td class="num ${signClass(r.cum)}"><b>${signed(r.cum)}</b></td>
        <td style="text-align:center"><span class="status-badge ${isDayDone(r) ? 'ok' : 'fail'}">${isDayDone(r) ? 'Hoàn thành' : 'Chưa hoàn thành'}</span></td>
      </tr>`).join('')}</tbody></table>`;
    }
  }

  function exportStatsExcel() {
    const period = getStatsPeriod();
    if (!period || !period.rows.length) {
      toast('Không có dữ liệu trong khoảng thời gian đã chọn');
      return;
    }
    const weeks = groupRowsToWeeks(period.rows);
    const lastWithCum = [...period.rows].reverse().find((r) => r.cum != null);
    const endBal = lastWithCum ? lastWithCum.cum : period.opening;
    exportExcelRows(weeks, `Thống kê: ${period.label}`, period.opening, endBal, `KPI_ThongKe_${period.fileTag}.xlsx`);
  }

  /* ---------------- Table & Toolbar Actions ---------------- */
  function addWeek() {
    const last = state.days[state.days.length - 1].date;
    const start = addDays(last, 1);
    state.days.push(...makeDays(start, 7));
    const w = isoWeek(start);
    const key = `${w.year}-W${pad(w.week)}`;
    if (state.filter !== 'all') state.filter = key;
    saveNow();
    render();
    toast(`Đã thêm Tuần ${w.week} (${fmtDate(start)} – ${fmtDate(addDays(start, 6), true)})`);
    if (state.filter === 'all') {
      const scroller = document.querySelector('.table-scroll');
      scroller.scrollTop = scroller.scrollHeight;
      const lastRow = $('#tbody').lastElementChild;
      if (lastRow) lastRow.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }

  function removeLastWeek() {
    if (state.days.length <= 7) { toast('Cần giữ lại ít nhất 1 tuần'); return; }
    const lastWeek = calc.weeks[calc.weeks.length - 1];
    if (lastWeek.entered && !confirm(`${lastWeek.label} đã có ${lastWeek.entered} ngày dữ liệu. Vẫn xóa?`)) return;
    state.days.splice(state.days.length - lastWeek.rows.length, lastWeek.rows.length);
    saveNow();
    render();
    toast(`Đã xóa ${lastWeek.label}`);
  }

  function lockEnteredTargets(prevTarget) {
    for (const d of state.days) {
      if (d.done != null && d.target == null) d.target = prevTarget;
    }
  }

  function lockEnteredBalances() {
    const curCalc = calc || compute();
    let anyEntered = false;
    for (const r of curCalc.rows) {
      if (r.done != null) {
        anyEntered = true;
        if (state.days[r.i].prev == null) state.days[r.i].prev = r.prev;
      }
    }
    if (anyEntered) state.useInitialForNext = true;
  }

  function setNumberField(field, raw) {
    const n = toNum(raw, null);
    if (n == null) return false;
    if (field === 'target' && n !== state.target) {
      lockEnteredTargets(state.target);
      state.target = n;
      save();
      calc = compute();
      renderHeader();
      renderFilters();
      renderTable();
      renderChart();
      return true;
    }
    if (field === 'initialBalance' && n !== state.initialBalance) {
      lockEnteredBalances();
      state.initialBalance = n;
      save();
      refresh();
      return true;
    }
    state[field] = n;
    save();
    refresh();
    return true;
  }

  function resetAll() {
    if (!confirm('Xóa toàn bộ dữ liệu KPI của tài khoản đang xem và đặt lại mặc định (chỉ tiêu 12, số dư ban đầu 16)?')) return;
    state = defaultState();
    saveNow();
    render();
    toast('Đã đặt lại dữ liệu');
  }

  let toastTimer = null;
  function toast(msg) {
    const t = $('#toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), 2600);
  }

  /* ---------------- Event Binding ---------------- */
  function bind() {
    // Login
    $('#loginForm').addEventListener('submit', handleLogin);
    $('#togglePassBtn').addEventListener('click', () => {
      const inp = $('#loginPass');
      inp.type = inp.type === 'password' ? 'text' : 'password';
    });

    // Topbar
    $('#logoutBtn').addEventListener('click', handleLogout);
    $('#accountBtn').addEventListener('click', openPasswordModal);
    $('#adminBtn').addEventListener('click', () => openAdminModal('users'));
    $('#backToSelfBtn').addEventListener('click', async () => {
      saveNow();
      viewingUser = currentUser.username;
      state = loadUserDataLocal(viewingUser);
      render();
      await pullDataFromCloud(viewingUser, true);
    });

    // Modals close
    document.querySelectorAll('[data-close]').forEach((btn) => {
      btn.addEventListener('click', () => closeModal(btn.dataset.close));
    });
    document.querySelectorAll('.modal-backdrop').forEach((bd) => {
      bd.addEventListener('click', (e) => { if (e.target === bd) bd.hidden = true; });
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') document.querySelectorAll('.modal-backdrop:not([hidden])').forEach((m) => { m.hidden = true; });
    });

    // Custom Date Modal
    $('#customDateBtn').addEventListener('click', () => openCustomDateModal());
    $('#cdDate').addEventListener('change', syncCustomDateFields);
    $('#cdDone').addEventListener('input', updateCustomDatePreview);
    $('#cdTarget').addEventListener('input', updateCustomDatePreview);
    $('#customDateForm').addEventListener('submit', saveCustomDate);

    // Backup Modal
    $('#openBackupBtn').addEventListener('click', openBackupModal);
    $('#settingsBackupBtn').addEventListener('click', openBackupModal);
    document.querySelectorAll('input[name="bkScope"]').forEach((r) => r.addEventListener('change', updateBackupUI));
    $('#bkFrom').addEventListener('change', updateBackupUI);
    $('#bkTo').addEventListener('change', updateBackupUI);
    document.querySelectorAll('[data-qrange]').forEach((btn) => {
      btn.addEventListener('click', () => applyQuickRange(btn.dataset.qrange));
    });
    $('#backupForm').addEventListener('submit', executeBackup);

    // Password Modal
    $('#passwordForm').addEventListener('submit', handleChangePassword);

    // Admin Modal
    document.querySelectorAll('#adminModal .tab-btn').forEach((b) => {
      b.addEventListener('click', () => switchAdminTab(b.dataset.atab));
    });
    $('#createUserForm').addEventListener('submit', handleCreateUser);
    $('#adminUserList').addEventListener('click', handleUserAction);
    $('#cloudProvider').addEventListener('change', toggleCloudFields);
    $('#testCloudBtn').addEventListener('click', handleTestCloud);
    $('#cloudConfigForm').addEventListener('submit', handleSaveCloud);
    $('#downloadCfgBtn').addEventListener('click', handleDownloadConfigJs);

    // Statistics Modal
    $('#openStatsBtn').addEventListener('click', openStatsModal);
    document.querySelectorAll('#statsTabs .tab-btn').forEach((b) => {
      b.addEventListener('click', () => switchStatsMode(b.dataset.smode));
    });
    $('#stWeekSelect').addEventListener('change', renderStats);
    $('#stMonthInput').addEventListener('change', renderStats);
    $('#stYearSelect').addEventListener('change', renderStats);
    $('#stFrom').addEventListener('change', renderStats);
    $('#stTo').addEventListener('change', renderStats);
    $('#stExportBtn').addEventListener('click', exportStatsExcel);

    // Table interactions
    const tbody = $('#tbody');
    tbody.addEventListener('click', (e) => {
      const td = e.target.closest('td[data-edit-date]');
      if (td) openCustomDateModal(td.dataset.editDate);
    });
    tbody.addEventListener('input', (e) => {
      const inp = e.target.closest('.done-input');
      if (!inp) return;
      if (inp.validity && inp.validity.badInput) return;
      const i = +inp.dataset.i;
      const wasEmpty = state.days[i].done == null;
      if (inp.value === '') {
        state.days[i].done = null;
        state.days[i].target = null;
        state.days[i].prev = null;
      } else {
        const val = toNum(inp.value, null);
        state.days[i].done = val;
        if (val != null) {
          if (state.days[i].target == null) state.days[i].target = state.target;
          if (wasEmpty && state.useInitialForNext) {
            state.days[i].prev = state.initialBalance;
            state.useInitialForNext = false;
          }
        }
      }
      save();
      refresh();
    });
    tbody.addEventListener('change', (e) => {
      const inp = e.target.closest('.done-input');
      if (!inp) return;
      inp.classList.remove('saved');
      void inp.offsetWidth;
      inp.classList.add('saved');
    });
    tbody.addEventListener('focusin', (e) => {
      const inp = e.target.closest('.done-input');
      if (inp) setTimeout(() => inp.select(), 0);
    });
    tbody.addEventListener('keydown', (e) => {
      const inp = e.target.closest('.done-input');
      if (!inp) return;
      const keys = { Enter: 1, ArrowDown: 1, ArrowUp: -1 };
      if (!(e.key in keys)) return;
      e.preventDefault();
      const dir = e.key === 'Enter' && e.shiftKey ? -1 : keys[e.key];
      const all = [...tbody.querySelectorAll('.done-input')];
      const next = all[all.indexOf(inp) + dir];
      if (next) next.focus();
      else inp.blur();
    });
    tbody.addEventListener('wheel', (e) => {
      if (e.target.classList && e.target.classList.contains('done-input') && document.activeElement === e.target) e.target.blur();
    }, { passive: true });

    $('#weekFilters').addEventListener('click', (e) => {
      const chip = e.target.closest('.chip');
      if (!chip) return;
      state.filter = chip.dataset.filter;
      saveNow();
      render();
      $('#weekFilters').querySelector(`[data-filter="${state.filter}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    });

    $('#targetInput').addEventListener('input', (e) => setNumberField('target', e.target.value));
    $('#initialInput').addEventListener('input', (e) => setNumberField('initialBalance', e.target.value));
    ['#targetInput', '#initialInput'].forEach((sel) => {
      $(sel).addEventListener('blur', () => renderHeader());
      $(sel).addEventListener('focus', (e) => setTimeout(() => e.target.select(), 0));
    });
    document.querySelectorAll('.step-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const f = btn.dataset.field;
        const nextVal = round(state[f] + Number(btn.dataset.delta));
        if (f === 'target') {
          lockEnteredTargets(state.target);
          state.target = nextVal;
          save();
          calc = compute();
          renderHeader();
          renderFilters();
          renderTable();
          renderChart();
        } else if (f === 'initialBalance') {
          lockEnteredBalances();
          state.initialBalance = nextVal;
          save();
          refresh();
        } else {
          state[f] = nextVal;
          save();
          refresh();
        }
        const inp = f === 'target' ? $('#targetInput') : $('#initialInput');
        inp.value = state[f];
      });
    });

    $('#addWeekBtn').addEventListener('click', addWeek);
    $('#exportBtn').addEventListener('click', exportExcel);
    $('#removeWeekBtn').addEventListener('click', removeLastWeek);
    $('#restoreInput').addEventListener('change', (e) => {
      const f = e.target.files && e.target.files[0];
      if (f) restore(f);
      e.target.value = '';
    });
    $('#resetBtn').addEventListener('click', resetAll);

    const svg = $('#chart');
    svg.addEventListener('pointermove', onChartMove);
    svg.addEventListener('pointerdown', onChartMove);
    svg.addEventListener('pointerleave', onChartLeave);

    if ('ResizeObserver' in window) {
      let lastW = 0;
      new ResizeObserver((entries) => {
        const w = Math.round(entries[0].contentRect.width);
        if (w !== lastW) { lastW = w; if (calc && currentUser) renderChart(); }
      }).observe($('#chartWrap'));
    } else {
      window.addEventListener('resize', () => { if (currentUser) renderChart(); });
    }

    // Cross-tab & online sync
    window.addEventListener('storage', (e) => {
      if (e.key === USERS_KEY) usersDoc = loadUsersLocal();
      if (currentUser && viewingUser && e.key === storageKeyFor(viewingUser)) {
        state = loadUserDataLocal(viewingUser);
        render();
      }
    });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && currentUser && viewingUser) {
        syncUsersFromCloud();
        pullDataFromCloud(viewingUser, true);
      }
    });
    window.addEventListener('focus', () => {
      if (currentUser && viewingUser) pullDataFromCloud(viewingUser, true);
    });
    window.addEventListener('online', () => {
      if (currentUser && viewingUser) {
        syncUsersFromCloud();
        pullDataFromCloud(viewingUser, true);
      }
    });
    window.addEventListener('beforeunload', saveNow);
  }

  /* ---------------- Boot ---------------- */
  async function boot() {
    bind();
    const sess = loadSession();
    if (sess && sess.username) {
      await syncUsersFromCloud();
      const found = usersDoc.list.find((u) => userKey(u.username) === userKey(sess.username));
      if (found) {
        await enterApp(found);
        return;
      }
    }
    showLoginScreen();
  }

  boot();

  window.KPITracker = {
    get state() { return state; },
    get calc() { return calc; },
    get currentUser() { return currentUser; },
    get users() { return usersDoc.list; },
    compute,
    render,
    exportExcel,
    isoWeek,
    openCustomDateModal,
    openBackupModal,
    openAdminModal,
    openStatsModal
  };
})();
