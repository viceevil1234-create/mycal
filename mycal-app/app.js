'use strict';

const $ = (s) => document.querySelector(s);
const WEEK = ['일', '월', '화', '수', '목', '금', '토'];
const SCOPE = 'https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/calendar.calendarlist.readonly';
const DEMO = new URLSearchParams(location.search).has('demo');
const TZ = Intl.DateTimeFormat().resolvedOptions().timeZone;

const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const hm = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
const parseDay = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n, d.getHours(), d.getMinutes());
const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());

const now = new Date();
const state = {
  tab: 'calendar', year: now.getFullYear(), month: now.getMonth(),
  selected: null, showPast: false, calendars: [], events: [], loading: false, seq: 0,
};

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter((c) => c !== null && c !== undefined && c !== false));
  return node;
}

function load(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
}
const save = (key, value) => localStorage.setItem(key, JSON.stringify(value));

let statusTimer;
function toast(msg, ms = 3500) {
  const s = $('#status');
  s.textContent = msg;
  s.hidden = !msg;
  clearTimeout(statusTimer);
  if (msg && ms) statusTimer = setTimeout(() => { s.hidden = true; }, ms);
}

/* ---------- 구글 로그인 ---------- */
let token = load('token', null);
let tokenClient = null;
const connected = () => DEMO || Boolean(token && token.exp > Date.now() + 60000);

function initAuth() {
  if (DEMO || !window.CONFIG.clientId) return;
  const script = el('script', { src: 'https://accounts.google.com/gsi/client', async: true });
  script.onload = () => {
    tokenClient = google.accounts.oauth2.initTokenClient({
      client_id: window.CONFIG.clientId,
      scope: SCOPE,
      callback: async (res) => {
        if (res.error || !google.accounts.oauth2.hasGrantedAllScopes(res, ...SCOPE.split(' '))) {
          toast('캘린더 권한을 모두 허용해야 합니다.');
          return;
        }
        token = { value: res.access_token, exp: Date.now() + res.expires_in * 1000 };
        save('token', token);
        await boot();
      },
      error_callback: () => toast('로그인 창이 닫혔습니다. 다시 눌러 주세요.'),
    });
    render();
  };
  script.onerror = () => toast('인터넷 연결을 확인해 주세요.');
  document.head.append(script);
}

function login() {
  if (!tokenClient) { toast('잠시 후 다시 눌러 주세요.'); return; }
  tokenClient.requestAccessToken({ prompt: '', login_hint: localStorage.getItem('hint') || undefined });
}

function dropToken() {
  token = null;
  localStorage.removeItem('token');
}

/* ---------- 구글 캘린더 API ---------- */
async function api(path, { method = 'GET', query, body } = {}) {
  if (!connected()) { dropToken(); throw new Error('AUTH'); }
  const url = new URL('https://www.googleapis.com/calendar/v3/' + path);
  for (const [k, v] of Object.entries(query || {})) if (v !== undefined) url.searchParams.set(k, v);
  const res = await fetch(url, {
    method,
    cache: 'no-store',
    headers: { Authorization: 'Bearer ' + token.value, ...(body && { 'Content-Type': 'application/json' }) },
    body: body && JSON.stringify(body),
  });
  if (res.status === 401) { dropToken(); throw new Error('AUTH'); }
  if (!res.ok) throw new Error(`구글 오류 (${res.status})`);
  return res.status === 204 ? null : res.json();
}

async function pages(path, query) {
  const items = [];
  let pageToken;
  do {
    const data = await api(path, { query: { ...query, pageToken } });
    items.push(...(data.items || []));
    pageToken = data.nextPageToken;
  } while (pageToken);
  return items;
}

const enc = encodeURIComponent;
const google_ = {
  async calendars() {
    const list = await pages('users/me/calendarList', { maxResults: 250 });
    const primary = list.find((c) => c.primary);
    if (primary) localStorage.setItem('hint', primary.id);
    // 구글의 공휴일 캘린더(설날, 크리스마스 등)는 보여주지 않습니다.
    return list.filter((c) => !c.id.includes('#holiday@')).map((c) => ({
      id: c.id, name: c.summaryOverride || c.summary, primary: Boolean(c.primary),
      selected: Boolean(c.selected), writable: ['owner', 'writer'].includes(c.accessRole),
      reminds: Boolean(c.defaultReminders && c.defaultReminders.length),
    }));
  },
  list: (calId, { min, max, q }) => pages(`calendars/${enc(calId)}/events`, {
    singleEvents: true, orderBy: 'startTime', maxResults: 2500,
    timeMin: min && min.toISOString(), timeMax: max && max.toISOString(), q,
  }),
  insert: (calId, body) => api(`calendars/${enc(calId)}/events`, { method: 'POST', body }),
  patch: (calId, id, body) => api(`calendars/${enc(calId)}/events/${enc(id)}`, { method: 'PATCH', body }),
  remove: (calId, id) => api(`calendars/${enc(calId)}/events/${enc(id)}`, { method: 'DELETE' }),
};

/* ---------- 미리보기용 샘플 (?demo) ---------- */
function demoStore() {
  let seq = 0;
  const at = (offset, title, h = 8) => {
    const s = addDays(new Date(now.getFullYear(), now.getMonth(), now.getDate(), h), offset);
    return { id: 'd' + ++seq, summary: title, start: { dateTime: s.toISOString() }, end: { dateTime: new Date(+s + 3600000).toISOString() }, reminders: { useDefault: true } };
  };
  let items = [at(-3, '지난 모임'), at(1, '11시55분 점심 모임 (샘플)'), at(2, '친구 자녀 결혼식 (샘플)'), at(3, '이웃 결혼식 (샘플)'),
    at(4, '11시50분 동창 모임 (샘플)'), at(6, '번개 모임 (샘플)'), at(-3650, '10년 전 가족 여행 (샘플)')];
  const when = (x) => new Date(x.dateTime || x.date + 'T00:00');
  return {
    calendars: async () => [{ id: 'demo', name: '샘플 캘린더', primary: true, selected: true, writable: true, reminds: true }],
    list: async (_, { min, max, q }) => items.filter((e) => (!min || when(e.end) > min) && (!max || when(e.start) < max) && (!q || e.summary.includes(q))),
    insert: async (_, body) => { items.push({ ...body, id: 'd' + ++seq }); },
    patch: async (_, id, body) => { items = items.map((e) => (e.id === id ? { ...e, ...body } : e)); },
    remove: async (_, id) => { items = items.filter((e) => e.id !== id); },
  };
}
const store = DEMO ? demoStore() : google_;

/* ---------- 일정 불러오기 ---------- */
const hidden = new Set(load('hiddenCals', []));
const shownCals = new Set(load('shownCals', []));
const isShown = (c) => shownCals.has(c.id) || ((c.selected || c.primary) && !hidden.has(c.id));

function normalize(raw, cal) {
  const allDay = Boolean(raw.start.date);
  const start = allDay ? parseDay(raw.start.date) : new Date(raw.start.dateTime);
  const end = allDay ? parseDay(raw.end.date) : new Date(raw.end.dateTime);
  const r = raw.reminders || {};
  return {
    raw, cal, id: raw.id, title: raw.summary || '(제목 없음)', start, end, allDay,
    bell: r.useDefault ? cal.reminds : Boolean(r.overrides && r.overrides.length),
  };
}

async function fetchEvents(range) {
  const lists = await Promise.all(state.calendars.filter(isShown).map(async (cal) =>
    (await store.list(cal.id, range)).filter((e) => e.start && e.status !== 'cancelled').map((e) => normalize(e, cal))));
  return lists.flat().sort((a, b) => a.start - b.start);
}

function fail(err) {
  if (err.message === 'AUTH') { toast('다시 연결해 주세요.'); render(); return; }
  toast(navigator.onLine ? err.message : '인터넷 연결을 확인해 주세요.', 6000);
}

async function loadMonth() {
  const seq = ++state.seq;
  state.loading = true;
  render();
  try {
    const events = await fetchEvents({ min: new Date(state.year, state.month, 1), max: new Date(state.year, state.month + 1, 1) });
    if (seq !== state.seq) return;
    state.events = events;
    state.loading = false;
    render();
  } catch (err) {
    if (seq !== state.seq) return;
    state.loading = false;
    render();
    fail(err);
  }
}

async function boot() {
  if (!connected()) { render(); return; }
  try {
    state.calendars = await store.calendars();
    await loadMonth();
  } catch (err) { fail(err); }
}

function goto(year, month) {
  const d = new Date(year, month, 1);
  Object.assign(state, { year: d.getFullYear(), month: d.getMonth(), selected: null, showPast: false, events: [] });
  if (connected()) loadMonth(); else render();
}

/* ---------- 화면 ---------- */
const monthLabel = () => `${state.year}년 ${state.month + 1}월`;
const lastDay = (e) => startOfDay(new Date(Math.max(+e.start, e.end - 1)));
const covers = (e, day) =>startOfDay(e.start) <= day && lastDay(e) >= day;
const isCurrentMonth = () => state.year === new Date().getFullYear() && state.month === new Date().getMonth();

function countdown(e) {
  const t = Date.now();
  const diff = e.start - t;
  if (diff <= 0) {
    if (e.end > t) return '진행 중';
    const days = Math.round((startOfDay(new Date()) - lastDay(e)) / 86400000);
    return days ? `${days.toLocaleString()}일 지남` : '오늘 지남';
  }
  const min = Math.floor(diff / 60000);
  return `${Math.floor(min / 1440)}일 ${pad(Math.floor(min / 60) % 24)}시 ${pad(min % 60)}분`;
}

const dateLine = (e) => `${e.start.getMonth() + 1}월 ${e.start.getDate()}일 ${e.allDay ? '하루 종일' : hm(e.start)}`;
const bell = (e) => e.bell && el('span', { className: 'bell', textContent: '🔔', title: '알림 있음' });

function card(e, { compact = false, withYear = false } = {}) {
  const info = el('span', { className: 'info' }, el('b', { textContent: e.title }));
  if (compact) {
    info.append(el('span', { className: 'sub' }, e.allDay ? '하루 종일' : hm(e.start), bell(e)));
  } else {
    const left = el('span', { textContent: countdown(e) });
    left.dataset.event = e.cal.id + '|' + e.id;
    info.append(el('span', { className: 'sub' }, left, bell(e)),
      el('span', { className: 'date', textContent: (withYear ? `${e.start.getFullYear()}년 ` : '') + dateLine(e) }));
  }
  return el('button', { className: 'card', onclick: () => openEditor(e) },
    el('span', { className: 'cal-icon', textContent: e.start.getDate() }), info);
}

function monthBar(arrows) {
  return el('div', { className: 'month-bar' },
    el('button', { className: 'month-title', textContent: monthLabel() + ' ▾', onclick: openPicker }),
    arrows && el('button', { className: 'arrow', textContent: '‹', ariaLabel: '이전 달', onclick: () => goto(state.year, state.month - 1) }),
    arrows && el('button', { className: 'arrow', textContent: '›', ariaLabel: '다음 달', onclick: () => goto(state.year, state.month + 1) }));
}

function visibleEvents() {
  if (state.selected) return state.events.filter((e) => covers(e, state.selected));
  if (isCurrentMonth() && !state.showPast) return state.events.filter((e) => lastDay(e) >= startOfDay(new Date()));
  return state.events;
}

function pastToggle() {
  if (state.selected || !isCurrentMonth()) return null;
  if (!state.events.some((e) => lastDay(e) < startOfDay(new Date()))) return null;
  return el('button', { className: 'more', textContent: state.showPast ? '지난 일정 숨기기' : '지난 일정 보기', onclick: () => { state.showPast = !state.showPast; render(); } });
}

const emptyText = () => el('div', { className: 'empty', textContent: state.loading ? '불러오는 중…' : '일정이 없습니다.' });

function calendarView() {
  const grid = el('div', { className: 'grid' }, ...WEEK.map((w) => el('div', { className: 'dow', textContent: w })));
  const first = new Date(state.year, state.month, 1).getDay();
  const count = new Date(state.year, state.month + 1, 0).getDate();
  for (let i = 0; i < first; i++) grid.append(el('div'));
  const today = ymd(new Date());
  for (let d = 1; d <= count; d++) {
    const day = new Date(state.year, state.month, d);
    const cls = ['day'];
    if (ymd(day) === today) cls.push('today');
    const picked = state.selected && ymd(day) === ymd(state.selected);
    if (picked) cls.push('sel');
    grid.append(el('button', {
      className: cls.join(' '),
      onclick: () => { state.selected = picked ? null : day; render(); },
    }, el('span', { textContent: d }), state.events.some((e) => covers(e, day)) && el('i')));
  }

  const panel = el('section', { className: 'panel' }, monthBar(true), grid);
  let x0 = null, y0 = null;
  panel.addEventListener('touchstart', (ev) => { x0 = ev.touches[0].clientX; y0 = ev.touches[0].clientY; }, { passive: true });
  panel.addEventListener('touchend', (ev) => {
    const dx = ev.changedTouches[0].clientX - x0;
    const dy = ev.changedTouches[0].clientY - y0;
    if (Math.abs(dx) > 70 && Math.abs(dx) > Math.abs(dy) * 2) goto(state.year, state.month + (dx < 0 ? 1 : -1));
  }, { passive: true });

  const events = visibleEvents();
  const title = state.selected ? `${state.month + 1}월 ${state.selected.getDate()}일 (${WEEK[state.selected.getDay()]})` : monthLabel();
  return [panel, el('h2', { textContent: title }), pastToggle(),
    el('section', { className: 'list' }, ...(events.length ? events.map((e) => card(e)) : [emptyText()]))];
}

function agendaView() {
  state.selected = null;
  const events = visibleEvents();
  const days = new Map();
  for (const e of events) {
    const monthStart = new Date(state.year, state.month, 1);
    const day = e.start < monthStart ? monthStart : startOfDay(e.start);
    const key = ymd(day);
    if (!days.has(key)) days.set(key, { day, list: [] });
    days.get(key).list.push(e);
  }
  const rows = [...days.values()].map(({ day, list }) => el('div', { className: 'agenda-row' },
    el('div', { className: 'agenda-day' }, WEEK[day.getDay()], el('strong', { textContent: day.getDate() })),
    el('div', { className: 'agenda-cards' }, ...list.map((e) => card(e, { compact: true })))));
  return [el('section', { className: 'agenda' }, monthBar(true), pastToggle(), ...(rows.length ? rows : [emptyText()]))];
}

function connectView() {
  const panel = el('section', { className: 'panel connect' });
  if (!window.CONFIG.clientId) {
    panel.append(el('p', { textContent: '아직 구글 연결 설정(config.js)이 비어 있습니다.' }),
      el('a', { href: '?demo', textContent: '샘플 화면 보기' }));
  } else {
    panel.append(el('p', { textContent: '구글 캘린더의 모든 일정을 보려면 연결해 주세요.' }),
      el('button', { className: 'wide primary', textContent: '구글 캘린더 연결', onclick: login }));
  }
  return [panel];
}

function render() {
  document.querySelectorAll('.tab').forEach((b) => b.classList.toggle('on', b.dataset.tab === state.tab));
  const views = { calendar: calendarView, agenda: agendaView };
  const view = connected() ? views[state.tab] : connectView;
  $('#main').replaceChildren(...view().filter(Boolean));
  $('#fab').hidden = !connected();
}

/* ---------- 일정 추가 / 수정 / 삭제 ---------- */
const form = $('#form');
let editing = null;

function syncAllDay() {
  const allDay = form.elements.allDay.checked;
  form.querySelectorAll('.time').forEach((l) => { l.hidden = allDay; });
  form.elements.st.required = form.elements.et.required = !allDay;
}

function openEditor(e) {
  editing = e || null;
  const writable = state.calendars.filter((c) => c.writable);
  const canEdit = e ? e.cal.writable : writable.length > 0;
  if (!e && !canEdit) { toast('저장할 수 있는 캘린더가 없습니다.'); return; }
  const f = form.elements;
  const base = state.selected || (isCurrentMonth() ? new Date() : new Date(state.year, state.month, 1));
  const start = e ? e.start : new Date(base.getFullYear(), base.getMonth(), base.getDate(), 8);
  const end = e ? e.end : new Date(+start + 3600000);
  f.title.value = e ? e.raw.summary || '' : '';
  f.allDay.checked = e ? e.allDay : false;
  f.sd.value = ymd(start);
  f.st.value = e && e.allDay ? '08:00' : hm(start);
  f.ed.value = ymd(e && e.allDay ? addDays(end, -1) : end);
  f.et.value = e && e.allDay ? '09:00' : hm(end);
  f.bell.checked = e ? e.bell : true;
  f.desc.value = (e && e.raw.description) || '';
  f.cal.replaceChildren(...writable.map((c) => el('option', { value: c.id, textContent: c.name, selected: c.primary })));
  $('#calPickWrap').hidden = Boolean(e);
  $('#formTitle').textContent = e ? '일정 수정' : '새 일정';
  $('#formNote').textContent = e
    ? [e.cal.name, e.raw.recurringEventId && '반복 일정은 이 날짜 것만 바뀝니다.', !canEdit && '읽기 전용 캘린더입니다.'].filter(Boolean).join(' · ')
    : '';
  $('#saveBtn').hidden = !canEdit;
  $('#deleteBtn').hidden = !e || !canEdit;
  syncAllDay();
  $('#editor').showModal();
}

function formBody() {
  const f = form.elements;
  const allDay = f.allDay.checked;
  let start, end;
  if (allDay) {
    if (f.ed.value < f.sd.value) throw new Error('끝 날짜가 시작보다 빠릅니다.');
    start = { date: f.sd.value, dateTime: null, timeZone: null };
    end = { date: ymd(addDays(parseDay(f.ed.value), 1)), dateTime: null, timeZone: null };
  } else {
    const s = new Date(`${f.sd.value}T${f.st.value}`);
    const e = new Date(`${f.ed.value}T${f.et.value}`);
    if (e < s) throw new Error('끝 시간이 시작보다 빠릅니다.');
    start = { dateTime: s.toISOString(), date: null, timeZone: TZ };
    end = { dateTime: e.toISOString(), date: null, timeZone: TZ };
  }
  const body = { summary: f.title.value.trim(), description: f.desc.value, start, end };
  // 알림 설정을 바꾸지 않았다면 구글에 저장된 알림을 그대로 둡니다.
  if (!editing || f.bell.checked !== editing.bell) {
    body.reminders = f.bell.checked
      ? { useDefault: false, overrides: [{ method: 'popup', minutes: allDay ? 960 : 10 }] }
      : { useDefault: false, overrides: [] };
  }
  return body;
}

async function commit(action, done) {
  $('#saveBtn').disabled = $('#deleteBtn').disabled = true;
  try {
    await action();
    $('#editor').close();
    $('#search').close();
    toast(done);
    await loadMonth();
  } catch (err) {
    if (err.message === 'AUTH') $('#editor').close();
    fail(err);
  } finally {
    $('#saveBtn').disabled = $('#deleteBtn').disabled = false;
  }
}

form.addEventListener('submit', (ev) => {
  ev.preventDefault();
  let body;
  try { body = formBody(); } catch (err) { $('#formNote').textContent = err.message; return; }
  commit(() => (editing ? store.patch(editing.cal.id, editing.id, body) : store.insert(form.elements.cal.value, body)),
    '구글 캘린더에 저장했습니다.');
});
$('#deleteBtn').onclick = () => {
  if (confirm(`'${editing.title}' 일정을 삭제할까요?\n구글 캘린더에서도 삭제됩니다.`)) {
    commit(() => store.remove(editing.cal.id, editing.id), '삭제했습니다.');
  }
};
form.elements.allDay.onchange = syncAllDay;
form.elements.sd.onchange = () => { if (form.elements.ed.value < form.elements.sd.value) form.elements.ed.value = form.elements.sd.value; };

/* ---------- 년/월 선택, 검색, 메뉴 ---------- */
function drawMonths() {
  const year = Number($('#yearInput').value);
  $('#months').replaceChildren(...Array.from({ length: 12 }, (_, m) => el('button', {
    textContent: `${m + 1}월`,
    className: year === state.year && m === state.month ? 'on' : '',
    onclick: () => {
      const y = Number($('#yearInput').value);
      if (y < 1900 || y > 2100) { toast('1900~2100년 사이로 입력해 주세요.'); return; }
      $('#picker').close();
      goto(y, m);
    },
  })));
}
function openPicker() {
  $('#yearInput').value = state.year;
  drawMonths();
  $('#picker').showModal();
}
$('#yearPrev').onclick = () => { $('#yearInput').value = Number($('#yearInput').value) - 1; drawMonths(); };
$('#yearNext').onclick = () => { $('#yearInput').value = Number($('#yearInput').value) + 1; drawMonths(); };
$('#yearInput').oninput = drawMonths;
$('#todayBtn').onclick = () => { $('#picker').close(); goto(new Date().getFullYear(), new Date().getMonth()); };

$('#searchBtn').onclick = () => {
  if (!connected()) { toast('먼저 구글 캘린더를 연결해 주세요.'); return; }
  $('#search').showModal();
};
$('#searchForm').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const box = $('#search #results');
  box.replaceChildren(el('div', { className: 'empty', textContent: '전체 기간에서 찾는 중…' }));
  try {
    const q = ev.target.elements.q.value.trim();
    // 끝없이 반복되는 일정 때문에 미래는 5년까지만 봅니다. 과거는 제한이 없습니다.
    const found = (await fetchEvents({ q, max: new Date(new Date().getFullYear() + 5, 0, 1) })).reverse();
    box.replaceChildren(...(found.length
      ? [el('div', { className: 'note', textContent: `${found.length.toLocaleString()}건 (최신순)` }), ...found.slice(0, 500).map((e) => card(e, { withYear: true }))]
      : [el('div', { className: 'empty', textContent: '찾는 일정이 없습니다.' })]));
  } catch (err) {
    box.replaceChildren();
    if (err.message === 'AUTH') $('#search').close();
    fail(err);
  }
});

$('#menuBtn').onclick = () => {
  $('#calList').replaceChildren(...state.calendars.map((c) => el('label', { className: 'check' },
    el('input', {
      type: 'checkbox', checked: isShown(c),
      onchange: (ev) => {
        const on = ev.target.checked;
        (on ? shownCals : hidden).add(c.id);
        (on ? hidden : shownCals).delete(c.id);
        save('hiddenCals', [...hidden]);
        save('shownCals', [...shownCals]);
        loadMonth();
      },
    }), c.name)));
  $('#menu').showModal();
};
$('#reloadBtn').onclick = () => { $('#menu').close(); boot(); };
$('#logoutBtn').onclick = () => {
  if (token && window.google) google.accounts.oauth2.revoke(token.value, () => {});
  dropToken();
  localStorage.removeItem('hint');
  Object.assign(state, { events: [], calendars: [] });
  $('#menu').close();
  render();
};

document.querySelectorAll('[data-close]').forEach((b) => { b.onclick = () => b.closest('dialog').close(); });
document.querySelectorAll('.tab').forEach((b) => { b.onclick = () => { state.tab = b.dataset.tab; render(); window.scrollTo(0, 0); }; });
$('#fab').onclick = () => openEditor();

// 다른 기기나 구글 캘린더 앱에서 바꾼 내용이 보이도록, 앱으로 돌아올 때 다시 읽습니다.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && state.calendars.length && connected()) loadMonth();
  else if (document.visibilityState === 'visible') render();
});
setInterval(() => {
  document.querySelectorAll('[data-event]').forEach((node) => {
    const e = state.events.find((x) => x.cal.id + '|' + x.id === node.dataset.event);
    if (e) node.textContent = countdown(e);
  });
}, 30000);

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
render();
initAuth();
boot();
