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
  selected: null, calendars: [], events: [], loading: false, seq: 0,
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
        const quiet = quietTry;
        quietTry = false;
        if (res.error || !google.accounts.oauth2.hasGrantedAllScopes(res, ...SCOPE.split(' '))) {
          if (!quiet) toast('캘린더 권한을 모두 허용해야 합니다.');
          return;
        }
        token = { value: res.access_token, exp: Date.now() + res.expires_in * 1000 };
        save('token', token);
        await boot();
      },
      error_callback: () => {
        // 조용히 해 보는 중이면 알리지 않고, 화면을 터치할 때 다시 연결합니다.
        if (quietTry) { quietTry = false; return; }
        toast('로그인 창이 닫혔습니다. 다시 눌러 주세요.');
      },
    });
    render();
    if (returning()) login(true);
  };
  script.onerror = () => toast('인터넷 연결을 확인해 주세요.');
  document.head.append(script);
}

// 이전에 연결한 적이 있으면, 앱을 열 때 화면을 보여주지 않고 먼저 조용히 연결해 봅니다.
let quietTry = false;
function login(quiet = false) {
  if (!tokenClient) { if (!quiet) toast('잠시 후 다시 눌러 주세요.'); return; }
  quietTry = quiet;
  tokenClient.requestAccessToken({ prompt: quiet ? 'none' : '', login_hint: localStorage.getItem('hint') || undefined });
}

function dropToken() {
  token = null;
  localStorage.removeItem('token');
}

// 연결 시간(약 1시간)이 끝났으면, 화면을 처음 터치할 때 자동으로 다시 연결합니다.
const returning = () => !connected() && Boolean(localStorage.getItem('hint'));
document.addEventListener('click', (ev) => {
  if (!returning() || !tokenClient || ev.target.closest('dialog, #menuBtn, .connect button')) return;
  login();
}, true);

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
  return {
    raw, cal, id: raw.id, title: raw.summary || '(제목 없음)', start, end, allDay,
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
  Object.assign(state, { year: d.getFullYear(), month: d.getMonth(), selected: null, events: [] });
  if (connected()) loadMonth(); else render();
}

/* ---------- 화면 ---------- */
const monthLabel = () => `${state.year}년 ${state.month + 1}월`;
const lastDay = (e) => startOfDay(new Date(Math.max(+e.start, e.end - 1)));
const covers = (e, day) =>startOfDay(e.start) <= day && lastDay(e) >= day;
const isCurrentMonth = () => state.year === new Date().getFullYear() && state.month === new Date().getMonth();

const timeLabel = (e) => (e.allDay ? '' : hm(e.start));

function item(e) {
  return el('button', { className: 'item', onclick: () => openEditor(e) },
    el('b', { textContent: e.title }));
}

// 같은 날짜는 왼쪽에 한 번만 표시합니다.
function dayRows(events, { withYear = false, noDate = false } = {}) {
  const days = new Map();
  const monthStart = new Date(state.year, state.month, 1);
  for (const e of events) {
    const day = !withYear && e.start < monthStart ? monthStart : startOfDay(e.start);
    const key = ymd(day);
    if (!days.has(key)) days.set(key, { day, list: [] });
    days.get(key).list.push(e);
  }
  return [...days.values()].map(({ day, list }) => el('div', { className: 'row-day' + (ymd(day) === ymd(new Date()) ? ' today' : '') },
    !noDate && el('div', { className: 'date-col' + (day.getDay() === 0 ? ' sun' : '') },
      el('small', { textContent: withYear ? `${day.getFullYear()}.${day.getMonth() + 1}` : `${day.getMonth() + 1}월` }),
      el('strong', { textContent: day.getDate() }),
      el('small', { textContent: WEEK[day.getDay()] })),
    el('div', { className: 'items' }, ...list.map(item)),
    el('span', { className: 'dday', textContent: dday(day) })));
}

function dday(day) {
  const n = Math.round((day - startOfDay(new Date())) / 86400000);
  if (n === 0) return 'D-DAY';
  return n > 0 ? `D-${n.toLocaleString()}` : `D+${(-n).toLocaleString()}`;
}

// 일정 탭 위쪽: 월과 연도를 따로 넘깁니다.
function diaryBar() {
  const step = (label, text, y, m) => el('button', { className: 'arrow', textContent: text, ariaLabel: label, onclick: () => goto(y, m) });
  return el('div', { className: 'diary-bar' },
    el('div', {}, step('이전 해', '‹', state.year - 1, state.month),
      el('button', { className: 'month-title', textContent: state.year, onclick: openPicker }),
      step('다음 해', '›', state.year + 1, state.month)),
    el('div', {}, step('이전 달', '‹', state.year, state.month - 1),
      el('button', { className: 'month-title', textContent: `${state.month + 1}월`, onclick: openPicker }),
      step('다음 달', '›', state.year, state.month + 1)));
}
function monthBar(arrows) {
  return el('div', { className: 'month-bar' },
    el('button', { className: 'month-title', textContent: monthLabel() + ' ▾', onclick: openPicker }),
    arrows && el('button', { className: 'arrow', textContent: '‹', ariaLabel: '이전 달', onclick: () => goto(state.year, state.month - 1) }),
    arrows && el('button', { className: 'arrow', textContent: '›', ariaLabel: '다음 달', onclick: () => goto(state.year, state.month + 1) }));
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

  const day = state.selected;
  const events = day ? state.events.filter((e) => covers(e, day)) : state.events;
  return [panel,
    day && el('h2', { textContent: `${state.month + 1}월 ${day.getDate()}일 (${WEEK[day.getDay()]})` }),
    el('section', { className: 'list' }, ...(events.length ? dayRows(events, { noDate: Boolean(day) }) : [emptyText()]))];
}
function agendaView() {
  state.selected = null;
  return [el('section', { className: 'list agenda' }, diaryBar(),
    el('button', { className: 'find', textContent: '전체 기록에서 검색', onclick: () => $('#searchBtn').click() }),
    ...(state.events.length ? dayRows(state.events) : [emptyText()]))];
}
function connectView() {
  const panel = el('section', { className: 'panel connect' });
  if (!window.CONFIG.clientId) {
    panel.append(el('p', { textContent: '아직 구글 연결 설정(config.js)이 비어 있습니다.' }),
      el('a', { href: '?demo', textContent: '샘플 화면 보기' }));
  } else {
    panel.append(el('p', { textContent: returning() ? '화면을 한 번 터치하면 다시 연결됩니다.' : '구글 캘린더의 모든 일정을 보려면 연결해 주세요.' }),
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

function openEditor(e) {
  editing = e || null;
  const target = e ? e.cal : state.calendars.find((c) => c.primary && c.writable) || state.calendars.find((c) => c.writable);
  const canEdit = Boolean(target && target.writable);
  if (!e && !canEdit) { toast('저장할 수 있는 캘린더가 없습니다.'); return; }
  const f = form.elements;
  const base = state.selected || (isCurrentMonth() ? new Date() : new Date(state.year, state.month, 1));
  f.title.value = e ? e.raw.summary || '' : '';
  f.sd.value = ymd(e ? e.start : base);
  f.st.value = e ? timeLabel(e) : '';
  f.desc.value = (e && e.raw.description) || '';
  form.dataset.cal = target.id;
  $('#formTitle').textContent = e ? '일정 수정' : '새 일정';
  $('#formNote').textContent = !canEdit ? '읽기만 되는 캘린더입니다.' : e && e.raw.recurringEventId ? '반복 일정은 이 날짜 것만 바뀝니다.' : '';
  $('#saveBtn').hidden = !canEdit;
  $('#deleteBtn').hidden = !e || !canEdit;
  $('#editor').showModal();
}

// 시간을 비우면 하루 종일 일정이 됩니다. 원래 일정의 길이는 그대로 유지합니다.
function formBody() {
  const f = form.elements;
  const date = f.sd.value;
  const time = f.st.value;
  const body = { summary: f.title.value.trim(), description: f.desc.value };
  if (editing && date === ymd(editing.start) && time === timeLabel(editing)) return body;
  if (!time) {
    const days = editing && editing.allDay ? Math.round((editing.end - editing.start) / 86400000) : 1;
    body.start = { date, dateTime: null, timeZone: null };
    body.end = { date: ymd(addDays(parseDay(date), days)), dateTime: null, timeZone: null };
  } else {
    const start = new Date(`${date}T${time}`);
    const end = new Date(+start + (editing && !editing.allDay ? editing.end - editing.start : 3600000));
    body.start = { dateTime: start.toISOString(), date: null, timeZone: TZ };
    body.end = { dateTime: end.toISOString(), date: null, timeZone: TZ };
  }
  return body;
}
function remove(e) {
  const repeat = e.raw.recurringEventId ? '\n(반복 일정은 이 날짜 것만 삭제됩니다.)' : '';
  if (confirm(`'${e.title}' 일정을 삭제할까요?\n구글 캘린더에서도 삭제됩니다.${repeat}`)) {
    commit(() => store.remove(e.cal.id, e.id), '삭제했습니다.');
  }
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
  const body = formBody();
  commit(() => (editing ? store.patch(editing.cal.id, editing.id, body) : store.insert(form.dataset.cal, body)),
    '구글 캘린더에 저장했습니다.');
});
$('#deleteBtn').onclick = () => remove(editing);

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
      ? [el('div', { className: 'note', textContent: `${found.length.toLocaleString()}건 (최신순)` }), ...dayRows(found.slice(0, 500), { withYear: true })]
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
  else if (document.visibilityState === 'visible') { render(); if (returning()) login(true); }
});

/* ---------- 시작 사진 (이 폰에만 저장) ---------- */
const splash = $('#splash');
const hideSplash = () => { splash.hidden = true; };
splash.onclick = hideSplash;

function showSplash() {
  const photo = localStorage.getItem('splashPhoto');
  if (!photo) return;
  $('#splashImg').src = photo;
  splash.hidden = false;
}

$('#photoBtn').onclick = () => $('#photoInput').click();
$('#photoInput').onchange = async (ev) => {
  const file = ev.target.files[0];
  ev.target.value = '';
  if (!file) return;
  try {
    const image = await createImageBitmap(file);
    const scale = Math.min(1, 1600 / Math.max(image.width, image.height));
    const canvas = el('canvas', { width: Math.round(image.width * scale), height: Math.round(image.height * scale) });
    canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
    localStorage.setItem('splashPhoto', canvas.toDataURL('image/jpeg', 0.85));
    $('#menu').close();
    toast('저장했습니다. 앱을 다시 열면 보입니다.');
  } catch {
    $('#menu').close();
    toast('이 사진은 저장할 수 없습니다.');
  }
};
$('#photoRemoveBtn').onclick = () => {
  localStorage.removeItem('splashPhoto');
  $('#menu').close();
  toast('시작 사진을 지웠습니다.');
};

// 일정 탭의 연도·월 줄이 윗메뉴 바로 아래에 붙어 있도록 윗메뉴 높이를 알려 줍니다.
const setHeadHeight = () => document.documentElement.style.setProperty('--head', `${document.querySelector('header').offsetHeight}px`);
setHeadHeight();
window.addEventListener('resize', setHeadHeight);

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
showSplash();
render();
initAuth();
// 일정을 불러오는 동안 사진을 보여줍니다. (최소 1.5초, 길어도 8초)
Promise.all([boot(), new Promise((done) => setTimeout(done, 1500))]).finally(hideSplash);
setTimeout(hideSplash, 8000);
