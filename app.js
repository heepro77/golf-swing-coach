/**
 * app.js — 하루 운동 루틴 (아침 스트레칭 · 기본운동 · 재활 · 골프연습)
 * 골프 스윙 AI 분석은 swing.js 가 담당하고, 이 파일이 루틴·기록·편집과 화면 전환을 맡습니다.
 */
import { initSwing, showSwingView, renderSwingRecords } from './swing.js?v=22';
import { findGuide, FALLBACK_GUIDE } from './guides.js?v=22';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

const LS_ROUTINE = 'hr.routine.v1';
const LS_ROUTINE_VER = 'hr.routine.ver';
const LS_DAYS = 'hr.days.v1';
const ROUTINE_VERSION = 3;

const PARTS = [
  { key: 'rehab', emoji: '🩺', name: '재활' },
  { key: 'morning', emoji: '🌅', name: '아침 스트레칭' },
  { key: 'basic', emoji: '💪', name: '기본운동' },
  { key: 'golf', emoji: '⛳', name: '골프연습' }
];

/* ------------------------------------------------------------------ */
/* 기본 루틴 (2025 아킬레스건 수술 회복을 고려한 관절 위주 구성)        */
/* ------------------------------------------------------------------ */
const DEFAULT_ROUTINE = {
  morning: [
    { id: 'm1', name: '발목 돌리기', kind: 'reps', target: 20, sets: 1, note: '양발 천천히' },
    { id: 'm2', name: '종아리 벽 밀기 스트레칭', kind: 'time', target: 30, sets: 2, note: '뒤꿈치 바닥에' },
    { id: 'm3', name: '아킬레스건 부드럽게 늘리기', kind: 'time', target: 20, sets: 2, note: '통증 없는 범위' },
    { id: 'm4', name: '고관절 90/90 스트레칭', kind: 'time', target: 40, sets: 2, note: '좌우 번갈아' },
    { id: 'm5', name: '흉추 회전 (포암 롤링)', kind: 'reps', target: 10, sets: 2, note: '어깨·허리 같이' },
    { id: 'm6', name: '가슴·어깨 열기', kind: 'time', target: 30, sets: 2, note: '문틀 잡고' }
  ],
  basic: [
    { id: 'b1', name: '맨몸 스쿼트', kind: 'reps', target: 10, sets: 3, note: '무릎 편한 범위' },
    { id: 'b2', name: '카프레이즈 (뒤꿈치 들기)', kind: 'reps', target: 15, sets: 2, note: '천천히, 통증 시 중단' },
    { id: 'b3', name: '런지 (제자리)', kind: 'reps', target: 8, sets: 2, note: '한 발씩' },
    { id: 'b4', name: '플랭크', kind: 'time', target: 30, sets: 3, note: '허리 꺾이지 않게' },
    { id: 'b5', name: '데드버그', kind: 'reps', target: 10, sets: 2, note: '허리 바닥에 붙이고' },
    { id: 'b6', name: '빠르게 걷기', kind: 'time', target: 1200, sets: 1, note: '공원 한 바퀴' }
  ],
  rehab: [
    { id: 'r1', name: '턱 당기기 (친턱)', kind: 'reps', target: 10, sets: 1, note: '5초 유지' },
    { id: 'r2', name: '견갑골 모으기 (W자 조이기)', kind: 'reps', target: 10, sets: 1, note: '5초 유지' },
    { id: 'r3', name: '맥켄지 신전 (엎드려 버티기)', kind: 'reps', target: 5, sets: 1, note: '10초 유지' },
    { id: 'r4', name: '버드독', kind: 'reps', target: 8, sets: 2, note: '좌우 각 5초 유지' },
    { id: 'r5', name: '브릿지', kind: 'reps', target: 10, sets: 1, note: '5초 유지' }
  ],
  golf: [
    { id: 'g1', name: '어드레스 셋업', kind: 'reps', target: 10, sets: 1, note: '거울 보며' },
    { id: 'g2', name: '하프 스윙', kind: 'reps', target: 20, sets: 1, note: '축 유지' },
    { id: 'g3', name: '풀 스윙', kind: 'reps', target: 30, sets: 1, note: '템포 일정하게' },
    { id: 'g4', name: '빈 스윙 (천천히)', kind: 'reps', target: 15, sets: 1, note: '근육 기억' },
    { id: 'g5', name: '퍼팅 연습', kind: 'time', target: 600, sets: 1, note: '3m 거리 위주' },
    { id: 'g7', name: '어프로치 연습', kind: 'reps', target: 50, sets: 12, note: '10~120m · 10m 단위 50개씩 (총 600개)' },
    { id: 'g6', name: 'AI 스윙 자세 체크', kind: 'check', target: 1, sets: 1, note: '영상 1개 분석' }
  ]
};

/* ------------------------------------------------------------------ */
/* 저장 / 상태                                                         */
/* ------------------------------------------------------------------ */
function loadJSON(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
}
function saveJSON(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); return true; }
  catch { return false; }
}

let routineMigrated = false;

/** 저장된 루틴을 읽고, 예전 버전이면 새 구성(재활 분리 · 어프로치 연습)으로 한 번만 옮긴다. */
function loadRoutine() {
  const saved = loadJSON(LS_ROUTINE, null);
  if (!saved || typeof saved !== 'object') {
    const fresh = structuredClone(DEFAULT_ROUTINE);
    saveJSON(LS_ROUTINE, fresh);
    saveJSON(LS_ROUTINE_VER, ROUTINE_VERSION);
    return fresh;
  }
  const r = saved;
  for (const p of PARTS) if (!Array.isArray(r[p.key])) r[p.key] = [];
  const ver = Number(loadJSON(LS_ROUTINE_VER, 1)) || 1;
  if (ver >= ROUTINE_VERSION) return r;

  if (ver < 2) {
    // v1 → v2: 기본운동에 섞여 있던 디스크 재활(r1~r5)을 '재활' 파트로 분리하고
    // 골프연습에 '어프로치 연습'(g7)을 넣는다. 사용자가 고친 이름·메모·순서는 그대로 둔다.
    const rehabIds = new Set(DEFAULT_ROUTINE.rehab.map(i => i.id));
    const moved = [];
    for (const p of PARTS) {
      if (p.key === 'rehab') continue;
      r[p.key] = r[p.key].filter(it => {
        if (rehabIds.has(it.id)) { moved.push(it); return false; }
        return true;
      });
    }
    for (const it of moved) if (!r.rehab.some(x => x.id === it.id)) r.rehab.push(it);
    for (const def of DEFAULT_ROUTINE.rehab) {
      if (!r.rehab.some(x => x.id === def.id)) r.rehab.push(structuredClone(def));
    }
    const approach = DEFAULT_ROUTINE.golf.find(i => i.id === 'g7');
    if (approach && !r.golf.some(x => x.id === 'g7' || x.name === approach.name)) {
      const aiIdx = r.golf.findIndex(x => x.id === 'g6');
      if (aiIdx >= 0) r.golf.splice(aiIdx, 0, structuredClone(approach));
      else r.golf.push(structuredClone(approach));
    }
    routineMigrated = true;
  }

  if (ver < 3) {
    // v2 → v3: 어프로치 연습(g7)을 '10~120m · 10m 단위 50개씩'으로 바꾼다.
    // 직전(v2) 기본값 그대로인 폰만 갱신하고, 사용자가 직접 고친 항목은 건드리지 않는다.
    const prev = { name: '어프로치 연습', kind: 'reps', target: 20, sets: 1, note: '핀 1m 안에 붙이기' };
    const g7 = r.golf.find(x => x.id === 'g7');
    const untouched = g7 && g7.name === prev.name && g7.kind === prev.kind &&
      Number(g7.target) === prev.target && Number(g7.sets || 1) === prev.sets && g7.note === prev.note;
    if (untouched) {
      const next = DEFAULT_ROUTINE.golf.find(i => i.id === 'g7');
      g7.kind = next.kind;
      g7.target = next.target;
      g7.sets = next.sets;
      g7.note = next.note;
      routineMigrated = true;
    }
  }

  saveJSON(LS_ROUTINE, r);
  saveJSON(LS_ROUTINE_VER, ROUTINE_VERSION);
  return r;
}

/** 오늘 기본운동 칸에 체크해 둔 재활 항목(r1~r5)을 '재활' 칸으로 옮긴다. 지난 날 기록은 건드리지 않는다. */
function migrateTodayRehabChecks() {
  const key = todayKey();
  const day = state.days[key];
  if (!day?.done) return;
  const rehabIds = DEFAULT_ROUTINE.rehab.map(i => i.id);
  day.done.rehab = day.done.rehab || {};
  let changed = false;
  for (const p of PARTS) {
    if (p.key === 'rehab') continue;
    for (const id of rehabIds) {
      if (day.done[p.key]?.[id]) {
        day.done.rehab[id] = true;
        delete day.done[p.key][id];
        changed = true;
      }
    }
  }
  if (changed) syncCompleteFlags(key);
}

const state = {
  routine: loadRoutine(),
  days: loadJSON(LS_DAYS, {}),
  editPart: 'rehab',
  calYear: new Date().getFullYear(),
  calMonth: new Date().getMonth(),
  sheet: null,
  guide: null,
  timer: null,
  view: 'today'
};

const todayKey = (d = new Date()) => {
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};
const WEEK = ['일', '월', '화', '수', '목', '금', '토'];
const parseKey = k => { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d); };

function emptyDone() {
  return Object.fromEntries(PARTS.map(p => [p.key, {}]));
}
function dayOf(key) {
  if (!state.days[key]) state.days[key] = { done: emptyDone(), complete: {}, ts: Date.now() };
  const day = state.days[key];
  day.done = day.done || emptyDone();
  day.complete = day.complete || {};
  for (const p of PARTS) day.done[p.key] = day.done[p.key] || {};
  return day;
}
function persistDays() { saveJSON(LS_DAYS, state.days); }
function persistRoutine() {
  saveJSON(LS_ROUTINE, state.routine);
  saveJSON(LS_ROUTINE_VER, ROUTINE_VERSION);
}

/* ------------------------------------------------------------------ */
/* 토스트                                                              */
/* ------------------------------------------------------------------ */
function toast(msg, ms = 2000) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => el.classList.remove('show'), ms);
}

/* ------------------------------------------------------------------ */
/* 계산                                                                */
/* ------------------------------------------------------------------ */
function partStats(key, dateKey = todayKey()) {
  const items = state.routine[key] || [];
  const done = (state.days[dateKey]?.done?.[key]) || {};
  const d = items.filter(i => done[i.id]).length;
  return { done: d, total: items.length, pct: items.length ? Math.round(d / items.length * 100) : 0 };
}
function dayStats(dateKey = todayKey()) {
  let done = 0, total = 0;
  const parts = {};
  for (const p of PARTS) {
    const s = partStats(p.key, dateKey);
    parts[p.key] = s;
    done += s.done; total += s.total;
  }
  return { done, total, pct: total ? Math.round(done / total * 100) : 0, parts };
}
function syncCompleteFlags(dateKey = todayKey()) {
  const day = dayOf(dateKey);
  day.cnt = day.cnt || {};
  for (const p of PARTS) {
    const s = partStats(p.key, dateKey);
    day.complete[p.key] = s.total > 0 && s.done === s.total;
    day.cnt[p.key] = { d: s.done, t: s.total };
  }
  day.ts = Date.now();
  persistDays();
}
function isFullDay(dateKey) {
  const c = state.days[dateKey]?.complete;
  if (!c) return false;
  // 재활 파트가 생기기 전(2026-12-20 이전) 기록은 당시 3개 파트 완료로 판정한다
  if (c.rehab === undefined) return !!(c.morning && c.basic && c.golf);
  return PARTS.every(p => c[p.key]);
}
function streakCount() {
  let n = 0;
  const d = new Date();
  if (!isFullDay(todayKey(d))) d.setDate(d.getDate() - 1);
  for (let i = 0; i < 400; i++) {
    if (isFullDay(todayKey(d))) { n++; d.setDate(d.getDate() - 1); } else break;
  }
  return n;
}
function itemMeta(it) {
  if (it.kind === 'time') {
    const t = it.target >= 60 ? `${Math.round(it.target / 60 * 10) / 10}분` : `${it.target}초`;
    return it.sets > 1 ? `${t} × ${it.sets}세트` : t;
  }
  if (it.kind === 'reps') return it.sets > 1 ? `${it.target}회 × ${it.sets}세트` : `${it.target}회`;
  return '체크';
}

/* ------------------------------------------------------------------ */
/* 오늘 화면                                                           */
/* ------------------------------------------------------------------ */
function renderToday() {
  const now = new Date();
  $('#todayDate').textContent = `${now.getMonth() + 1}월 ${now.getDate()}일 ${WEEK[now.getDay()]}요일`;
  const st = dayStats();
  const pct = st.pct;
  $('#todayPct').textContent = `${pct}%`;
  $('#todayCount').textContent = `${st.done} / ${st.total}`;
  const ring = $('#ringFg');
  const C = 2 * Math.PI * 52;
  ring.style.strokeDasharray = `${C}`;
  ring.style.strokeDashoffset = `${C * (1 - pct / 100)}`;
  $('#streakBadge').textContent = `🔥 ${streakCount()}일`;

  const msgT = $('#todayMsgTitle'), msgB = $('#todayMsgBody');
  if (pct === 100) {
    msgT.textContent = '오늘 루틴 완료! 🎉';
    msgB.textContent = '수고했어요. 내일도 이 흐름으로 이어가요.';
  } else if (st.parts.rehab.pct === 100) {
    msgT.textContent = '재활 끝냈습니다 👍';
    msgB.textContent = PARTS.filter(p => p.key !== 'rehab')
      .map(p => `${p.name} ${st.parts[p.key].done}/${st.parts[p.key].total}`).join(' · ');
  } else if (pct === 0) {
    msgT.textContent = '시작해 볼까요?';
    msgB.textContent = '재활부터 하나씩 체크해 보세요.';
  } else {
    msgT.textContent = '조금씩 채워지는 중';
    msgB.textContent = `${st.total - st.done}개 남았습니다.`;
  }
  $('#headSub').textContent = pct === 100 ? '오늘 루틴 완료 🎉' : `${st.done}/${st.total} 완료 · ${streakCount()}일 연속`;

  for (const p of PARTS) {
    const s = st.parts[p.key];
    $(`#cnt-${p.key}`).textContent = `${s.done} / ${s.total}`;
    $(`#pct-${p.key}`).textContent = `${s.pct}%`;
    $(`#bar-${p.key}`).style.width = `${s.pct}%`;
    renderItems(p.key);
  }
}

function renderItems(key) {
  const list = $(`#list-${key}`);
  const items = state.routine[key] || [];
  const day = dayOf(todayKey());
  if (!items.length) {
    list.innerHTML = '<p class="empty-sm">항목이 없습니다. 루틴에서 추가해 보세요.</p>';
    return;
  }
  list.innerHTML = items.map(it => {
    const on = !!day.done[key][it.id];
    return `<div class="item ${on ? 'done' : ''}" data-id="${it.id}" data-part="${key}">
      <button class="chk ${on ? 'on' : ''}" aria-label="${on ? '완료 취소' : '완료'}" data-toggle="${it.id}">
        <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M4 10.5l4 4 8-9" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>
      </button>
      <div class="it-main">
        <b>${escapeHtml(it.name)}</b>
        <small>${itemMeta(it)}${it.note ? ' · ' + escapeHtml(it.note) : ''}</small>
      </div>
      <div class="it-btns">
        <button class="gd-btn" data-guide="${it.id}" aria-label="${escapeHtml(it.name)} 동작 보기">동작</button>
        ${it.kind === 'time' ? `<button class="timer-btn" data-timer="${it.id}" aria-label="타이머 시작">⏱</button>` : ''}
      </div>
    </div>`;
  }).join('');

  list.querySelectorAll('[data-toggle]').forEach(btn => {
    btn.onclick = e => { e.stopPropagation(); toggleItem(key, btn.dataset.toggle); };
  });
  list.querySelectorAll('[data-timer]').forEach(btn => {
    btn.onclick = e => { e.stopPropagation(); openTimer(key, btn.dataset.timer); };
  });
  // 항목 본문이나 「동작」 버튼을 누르면 동작 가이드, 그 밖의 여백은 완료 체크
  list.querySelectorAll('.item').forEach(row => {
    row.onclick = e => {
      if (e.target.closest('[data-guide]') || e.target.closest('.it-main')) {
        openGuide(key, row.dataset.id);
        return;
      }
      toggleItem(key, row.dataset.id);
    };
  });
}

function toggleItem(part, id) {
  const key = todayKey();
  const day = dayOf(key);
  const on = !!day.done[part][id];
  if (on) delete day.done[part][id]; else day.done[part][id] = true;
  syncCompleteFlags(key);
  renderToday();
  if (!on) {
    const s = partStats(part, key);
    if (s.total && s.done === s.total) toast(`${PARTS.find(p => p.key === part).name} 완료 ✅`);
    else if (isFullDay(key)) toast('오늘 루틴 올클리어! 🎉', 2600);
  }
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/* ------------------------------------------------------------------ */
/* 타이머                                                              */
/* ------------------------------------------------------------------ */
function openTimer(part, id) {
  const it = (state.routine[part] || []).find(x => x.id === id);
  if (!it) return;
  openOverlay('timer');
  startTimer(part, id, it);
}

function startTimer(part, id, it) {
  state.timer = { part, id, set: 1, left: it.target, total: it.target, handle: null };
  $('#timerName').textContent = it.name;
  $('#timerBack').classList.remove('hidden');
  tickTimer();
  state.timer.handle = setInterval(() => {
    state.timer.left--;
    if (state.timer.left <= 0) {
      const t = state.timer;
      if (t.set < (it.sets || 1)) {
        t.set++; t.left = t.total;
        toast(`${t.set - 1}세트 완료 — ${t.set}세트 시작`, 1500);
      } else {
        clearInterval(t.handle);
        state.timer = null;
        $('#timerBack').classList.add('hidden');
        closeOverlay();
        const key = todayKey();
        const day = dayOf(key);
        day.done[part][id] = true;
        syncCompleteFlags(key);
        renderToday();
        toast(`${it.name} 완료 ✅`, 2200);
        return;
      }
    }
    tickTimer();
  }, 1000);
}
function tickTimer() {
  const t = state.timer;
  if (!t) return;
  const it = (state.routine[t.part] || []).find(x => x.id === t.id) || { sets: 1 };
  $('#timerLeft').textContent = t.left;
  $('#timerSet').textContent = `${t.set} / ${it.sets || 1}세트`;
  const C = 2 * Math.PI * 54;
  const ring = $('#timerRing');
  ring.style.strokeDasharray = `${C}`;
  ring.style.strokeDashoffset = `${C * (1 - t.left / t.total)}`;
}
function hideTimer() {
  if (state.timer?.handle) clearInterval(state.timer.handle);
  state.timer = null;
  $('#timerBack').classList.add('hidden');
}
$('#timerStop').onclick = () => closeOverlay();
$('#timerDone').onclick = () => {
  const t = state.timer;
  if (!t) return;
  const key = todayKey();
  const day = dayOf(key);
  day.done[t.part][t.id] = true;
  syncCompleteFlags(key);
  renderToday();
  toast('완료로 표시했습니다.');
  closeOverlay();
};

/* ------------------------------------------------------------------ */
/* 동작 가이드 시트                                                     */
/* ------------------------------------------------------------------ */
function openGuide(part, id) {
  const it = (state.routine[part] || []).find(x => x.id === id);
  if (!it) return;
  const partInfo = PARTS.find(p => p.key === part) || PARTS[0];
  const g = findGuide(it);
  const guide = g || FALLBACK_GUIDE;

  $('#guideFocus').textContent = g ? `${partInfo.emoji} ${guide.focus}` : `${partInfo.emoji} ${partInfo.name} · ${guide.focus}`;
  $('#guideTitle').textContent = g ? guide.title : it.name;
  $('#guideArt').innerHTML = guide.art('gd');
  $('#guideCaption').textContent = (!g && it.note) ? `메모: ${it.note}` : guide.caption;
  $('#guideMeta').innerHTML = [itemMeta(it), it.note || '']
    .filter(Boolean).map(t => `<span>${escapeHtml(t)}</span>`).join('');
  $('#guideSteps').innerHTML = guide.steps.map(s => `<li>${escapeHtml(s)}</li>`).join('');
  $('#guideCautions').innerHTML = guide.cautions.map(s => `<li>${escapeHtml(s)}</li>`).join('');
  $('#guideTip').textContent = guide.tip || '';
  $('#guideTip').classList.toggle('hidden', !guide.tip);

  const on = !!dayOf(todayKey()).done[part][id];
  $('#guideDone').textContent = on ? '완료 취소' : '완료 체크';
  $('#guideTimer').classList.toggle('hidden', it.kind !== 'time');
  $('#guideAnalyze').classList.toggle('hidden', guide.id !== 'g6');

  openOverlay('guide');
  state.guide = { part, id };
  const back = $('#guideBack');
  back.classList.remove('hidden');
  const body = $('#guideBody');
  if (body) body.scrollTop = 0;
}

function hideGuide() {
  $('#guideBack').classList.add('hidden');
  state.guide = null;
}
function closeGuide() { closeOverlay(); }

$('#guideClose').onclick = closeGuide;
$('#guideBack').onclick = e => { if (e.target.id === 'guideBack') closeGuide(); };
$('#guideDone').onclick = () => {
  const g = state.guide;
  if (!g) return;
  const key = todayKey();
  const day = dayOf(key);
  const wasOn = !!day.done[g.part][g.id];
  if (wasOn) delete day.done[g.part][g.id]; else day.done[g.part][g.id] = true;
  syncCompleteFlags(key);
  renderToday();
  toast(wasOn ? '완료를 취소했습니다.' : '완료로 표시했습니다.');
  closeGuide();
};
$('#guideTimer').onclick = () => {
  const g = state.guide;
  if (!g) return;
  const { part, id } = g;
  openTimer(part, id);          // 가이드 시트 자리를 타이머가 이어받는다(히스토리 한 칸 유지)
};
$('#guideAnalyze').onclick = () => { hideGuide(); show('analyze'); };
document.addEventListener('keydown', e => {
  if (e.key !== 'Escape') return;
  if (curEntry().o) closeOverlay();
});

/* ------------------------------------------------------------------ */
/* 기록(캘린더)                                                        */
/* ------------------------------------------------------------------ */
function renderCalendar() {
  const y = state.calYear, m = state.calMonth;
  $('#calTitle').textContent = `${y}년 ${m + 1}월`;
  const first = new Date(y, m, 1);
  const startPad = first.getDay();
  const daysInMonth = new Date(y, m + 1, 0).getDate();
  const today = todayKey();
  let html = '';
  for (let i = 0; i < startPad; i++) html += '<span class="cal-cell blank"></span>';
  let monthDone = 0;
  for (let d = 1; d <= daysInMonth; d++) {
    const key = `${y}-${String(m + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    const rec = state.days[key];
    const c = rec?.complete || {};
    const all = isFullDay(key);
    if (all) monthDone++;
    const hasAny = rec && PARTS.some(p => rec.done?.[p.key] && Object.keys(rec.done[p.key]).length);
    const dots = hasAny ? PARTS.map(p => `<i class="dot ${p.key[0]} ${c[p.key] ? 'on' : ''}"></i>`).join('') : '';
    html += `<button class="cal-cell ${key === today ? 'today' : ''} ${all ? 'all' : ''} ${rec ? 'has' : ''}" data-day="${key}">
      <span class="dnum">${d}</span>
      <span class="dots">${dots}</span>
    </button>`;
  }
  $('#calGrid').innerHTML = html;
  $$('#calGrid [data-day]').forEach(b => b.onclick = () => showDay(b.dataset.day));

  // 이번 달 요약
  const st = monthSummary();
  $('#monthStats').innerHTML = `
    <div class="stat-grid">
      <div><b>${st.workDays}</b><span>운동한 날</span></div>
      <div><b>${st.fullDays}</b><span>올클리어</span></div>
      <div><b>${streakCount()}</b><span>연속 달성</span></div>
      <div><b>${st.swing}</b><span>스윙 분석</span></div>
    </div>`;
  $('#recMonthSum').textContent = `${st.workDays}일 운동`;
}

function monthSummary() {
  const y = state.calYear, m = state.calMonth;
  let workDays = 0, fullDays = 0;
  for (const [key, rec] of Object.entries(state.days)) {
    const d = parseKey(key);
    if (d.getFullYear() !== y || d.getMonth() !== m) continue;
    const any = PARTS.some(p => rec.done?.[p.key] && Object.keys(rec.done[p.key]).length);
    if (any) workDays++;
    if (isFullDay(key)) fullDays++;
  }
  const recs = loadJSON('gsc.records.v1', []);
  const swing = recs.filter(r => {
    const d = new Date(r.ts);
    return d.getFullYear() === y && d.getMonth() === m;
  }).length;
  return { workDays, fullDays, swing };
}

function showDay(key) {
  const d = parseKey(key);
  const card = $('#dayDetailCard');
  $('#dayDetailTitle').textContent = `${d.getMonth() + 1}월 ${d.getDate()}일 ${WEEK[d.getDay()]}요일`;
  const day = state.days[key];
  const rows = PARTS.map(p => {
    const stored = day?.cnt?.[p.key];
    const items = state.routine[p.key] || [];
    const done = day?.done?.[p.key] || {};
    // 재활 분리 전 날짜에는 재활 칸 기록이 없으므로 '—'로 둔다
    const legacyPart = !stored && p.key === 'rehab' && !!day?.complete && day.complete.rehab === undefined;
    const cnt = stored ? stored.d : items.filter(i => done[i.id]).length;
    const total = legacyPart ? 0 : (stored ? stored.t : items.length);
    const full = day?.complete?.[p.key];
    return `<div class="dayrow">
      <span class="dp">${p.emoji} ${p.name}</span>
      <span class="dc">${total ? `${cnt}/${total}` : '—'}</span>
      <span class="db ${full ? 'ok' : ''}">${full ? '완료' : cnt ? '진행' : '—'}</span>
    </div>`;
  }).join('');
  const all = isFullDay(key);
  $('#dayDetailBody').innerHTML = `
    ${all ? '<p class="allbadge">🏅 올클리어한 날입니다</p>' : ''}
    ${rows}
    <p class="tiny">과거 기록은 그날 체크한 결과만 보여 줍니다.</p>`;
  card.classList.remove('hidden');
  card.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}
$('#dayDetailClose').onclick = () => $('#dayDetailCard').classList.add('hidden');
$('#calPrev').onclick = () => {
  state.calMonth--;
  if (state.calMonth < 0) { state.calMonth = 11; state.calYear--; }
  renderCalendar();
};
$('#calNext').onclick = () => {
  state.calMonth++;
  if (state.calMonth > 11) { state.calMonth = 0; state.calYear++; }
  renderCalendar();
};

/* ------------------------------------------------------------------ */
/* 루틴 편집                                                           */
/* ------------------------------------------------------------------ */
function renderEditor() {
  $$('#editTabs .chip').forEach(b => b.classList.toggle('on', b.dataset.edit === state.editPart));
  const items = state.routine[state.editPart] || [];
  const wrap = $('#editList');
  if (!items.length) {
    wrap.innerHTML = '<p class="empty-sm">항목이 없습니다. 아래 “항목 추가”로 만들어 보세요.</p>';
    return;
  }
  wrap.innerHTML = items.map((it, i) => `
    <div class="edit-row" data-id="${it.id}">
      <div class="er-main" data-edit-item="${it.id}">
        <b>${escapeHtml(it.name)}</b>
        <small>${itemMeta(it)}${it.note ? ' · ' + escapeHtml(it.note) : ''}</small>
      </div>
      <div class="er-btns">
        <button data-move="up" ${i === 0 ? 'disabled' : ''} aria-label="위로">↑</button>
        <button data-move="down" ${i === items.length - 1 ? 'disabled' : ''} aria-label="아래로">↓</button>
        <button data-edit-item="${it.id}" aria-label="수정">✎</button>
      </div>
    </div>`).join('');

  wrap.querySelectorAll('[data-move]').forEach(b => {
    b.onclick = e => {
      e.stopPropagation();
      const row = b.closest('.edit-row');
      const idx = items.findIndex(x => x.id === row.dataset.id);
      const to = b.dataset.move === 'up' ? idx - 1 : idx + 1;
      if (to < 0 || to >= items.length) return;
      [items[idx], items[to]] = [items[to], items[idx]];
      persistRoutine();
      renderEditor();
      renderToday();
    };
  });
  wrap.querySelectorAll('[data-edit-item]').forEach(b => {
    b.onclick = e => { e.stopPropagation(); openSheet({ part: state.editPart, id: b.dataset.editItem }); };
  });
}
$$('#editTabs .chip').forEach(b => b.onclick = () => { state.editPart = b.dataset.edit; renderEditor(); });
$('#btnAddItem').onclick = () => openSheet({ part: state.editPart, id: null });

/* 편집 시트 */
function openSheet({ part, id }) {
  const it = id ? state.routine[part].find(x => x.id === id) : null;
  $('#sheetTitle').textContent = it ? '항목 수정' : '항목 추가';
  $('#itemName').value = it ? it.name : '';
  $('#itemKind').value = it ? it.kind : 'reps';
  $('#itemTarget').value = it ? it.target : 10;
  $('#itemSets').value = it ? (it.sets || 1) : 1;
  $('#itemNote').value = it ? (it.note || '') : '';
  $('#sheetDelete').classList.toggle('hidden', !it);
  syncSheetFields();
  openOverlay('sheet');
  state.sheet = { part, id };
  $('#sheetBack').classList.remove('hidden');
  setTimeout(() => $('#itemName').focus(), 120);
}
function syncSheetFields() {
  const kind = $('#itemKind').value;
  const row = $('#targetLabel').closest('.fld');
  row.style.visibility = kind === 'check' ? 'hidden' : 'visible';
  $('#targetLabel').textContent = kind === 'time' ? '시간(초)' : '횟수';
  $('#itemTarget').placeholder = kind === 'time' ? '30' : '10';
}
function hideSheet() {
  $('#sheetBack').classList.add('hidden');
  state.sheet = null;
}
$('#itemKind').onchange = syncSheetFields;
$('#sheetClose').onclick = () => closeOverlay();
$('#sheetBack').onclick = e => { if (e.target.id === 'sheetBack') closeOverlay(); };
$('#sheetSave').onclick = () => {
  const name = $('#itemName').value.trim();
  if (!name) { toast('이름을 입력해 주세요.'); return; }
  const kind = $('#itemKind').value;
  const targetRaw = Number($('#itemTarget').value);
  const sets = clamp(Number($('#itemSets').value) || 1, 1, 20);
  const note = $('#itemNote').value.trim();
  const { part, id } = state.sheet;
  const list = state.routine[part];
  const item = {
    id: id || `c${Date.now().toString(36)}`,
    name,
    kind,
    target: kind === 'check' ? 1 : clamp(Number.isFinite(targetRaw) && targetRaw > 0 ? targetRaw : 1, 1, 9999),
    sets,
    note
  };
  if (id) {
    const i = list.findIndex(x => x.id === id);
    if (i >= 0) list[i] = item;
  } else {
    list.push(item);
  }
  persistRoutine();
  closeOverlay();
  renderEditor();
  renderToday();
  toast(id ? '수정했습니다.' : '추가했습니다.');
};
$('#sheetDelete').onclick = () => {
  const { part, id } = state.sheet;
  if (!id) return;
  if (!confirm('이 항목을 삭제할까요? 체크 기록에는 영향이 없습니다.')) return;
  state.routine[part] = state.routine[part].filter(x => x.id !== id);
  persistRoutine();
  closeOverlay();
  renderEditor();
  renderToday();
  toast('삭제했습니다.');
};
$('#btnResetRoutine').onclick = () => {
  if (!confirm('루틴 항목을 처음 기본값으로 되돌릴까요? (체크 기록은 유지)')) return;
  state.routine = structuredClone(DEFAULT_ROUTINE);
  persistRoutine();
  renderEditor();
  renderToday();
  toast('기본 루틴으로 되돌렸습니다.');
};
$('#btnRoutineGuide').onclick = () => show('guide');

/* ------------------------------------------------------------------ */
/* 화면 전환 + 뒤로 가기(히스토리)                                       */
/* ------------------------------------------------------------------
 * 폰의 뒤로 가기(브라우저 popstate) = "전 단계". 화면 한 칸마다 히스토리
 * 항목을 하나씩 쌓고, 뒤로 가기에서는 그 항목에 적어 둔 칸 번호대로
 * 화면을 되돌립니다.
 *   · 창(동작 가이드 시트·항목 편집·타이머)이 열려 있으면 → 그 창만 닫힌다
 *   · 다른 화면에서 왔으면 → 그 화면(직전 탭 · 상세 · 오늘)으로 돌아간다
 *   · 오늘 탭 맨 처음에서 → 앱을 닫지 않고 "한 번 더 누르면 종료됩니다"
 *     안내만 띄운다(2초 안에 한 번 더 누르면 종료).
 * 화면 목록(stack)과 히스토리 항목을 1:1로 두고, popstate 에서는 state 에
 * 적힌 칸 번호만 보고 맞춥니다 — popstate 안에서 다시 pushState 하지 않으므로
 * 뒤로 가기가 스스로 항목을 쌓는 일(재귀)은 없습니다.
 */
const ENTRY_VIEWS = ['today', 'records', 'routine', 'analyze', 'guide', 'detail', 'compare'];
const TAB_OF_VIEW = {
  today: 'today', records: 'records', routine: 'routine',
  analyze: 'today', detail: 'records', compare: 'records', guide: 'routine'
};
const stack = [{ v: 'today', o: null }];   // 지금까지 쌓은 화면(히스토리 항목과 1:1)
const EXIT_WAIT = 2000;                    // "한 번 더"로 인정하는 시간(ms)
let exitArmedAt = 0;

const navState = (i, v, o = null) => ({ hr: { i, v, o } });
const TRAP_STATE = { hr: { trap: true } };  // 앱 첫 항목 앞의 안전판 — 여기까지 오면 종료 가드
const curEntry = () => stack[stack.length - 1] || { v: 'today', o: null };

function pushEntry(view, overlay = null) {
  stack.push({ v: view, o: overlay });
  history.pushState(navState(stack.length - 1, view, overlay), '', location.href);
}
function replaceEntry(view, overlay = null) {
  if (!stack.length) stack.push({ v: view, o: overlay });
  else stack[stack.length - 1] = { v: view, o: overlay };
  history.replaceState(navState(stack.length - 1, view, overlay), '', location.href);
}

/** 창(오버레이)을 화면에서만 닫는다. 히스토리는 호출한 쪽이 맞춘다. */
function hideOverlays() {
  hideGuide();
  hideSheet();
  hideTimer();
}

/** 창 열기 — 자리가 비어 있으면 한 칸 쌓고, 다른 창이 열려 있으면 그 자리를 바꿔 쓴다. */
function openOverlay(name) {
  const here = curEntry();
  const had = !!here.o;
  hideOverlays();
  if (had) replaceEntry(here.v, name);
  else pushEntry(here.v, name);
}

/** 창 닫기(UI 버튼·배경 탭·Esc) — 화면을 닫고 히스토리도 한 칸 물러난다. */
function closeOverlay() {
  if (!curEntry().o) { hideOverlays(); return; }
  hideOverlays();
  history.back();
}

function renderView(view) {
  state.view = view;
  $$('.view').forEach(v => v.classList.toggle('hidden', v.id !== `view-${view}`));
  $$('#tabbar button').forEach(b => b.classList.toggle('on', b.dataset.tab === TAB_OF_VIEW[view]));
  $('#tabbar').classList.toggle('hidden', view === 'analyze');
  window.scrollTo({ top: 0, behavior: 'instant' });
  showSwingView(view);
  if (view === 'today') renderToday();
  if (view === 'records') { renderCalendar(); renderSwingRecords(); }
  if (view === 'routine') renderEditor();
}

/**
 * 화면 이동. 이미 지나온 화면이면 그리로 물러나고(히스토리 go), 처음 가는
 * 화면이면 한 칸 쌓는다. 같은 화면을 다시 부르면 아무것도 쌓지 않는다.
 */
export function show(view, opts = {}) {
  if (!ENTRY_VIEWS.includes(view)) view = 'today';
  exitArmedAt = 0;                                                             // 화면을 옴기면 "한 번 더"는 처음부터
  const here = curEntry();
  if (here.o) { hideOverlays(); replaceEntry(view); renderView(view); return; }  // 창 위에서 다른 화면으로
  if (view === here.v) { renderView(view); return; }
  if (!opts.push) {
    for (let i = stack.length - 2; i >= 0; i--) {
      if (stack[i].v === view) { history.go(i - (stack.length - 1)); return; }
    }
  }
  pushEntry(view);
  renderView(view);
}

/** 앱 첫 항목(안전판)까지 물러났을 때 — 바로 닫지 않고 한 번 더 누르기를 기다린다. */
function armExit() {
  hideOverlays();
  if (Date.now() < exitArmedAt) { history.back(); return; }   // 두 번째 → 앱 종료
  exitArmedAt = Date.now() + EXIT_WAIT;
  toast('한 번 더 누르면 종료됩니다', EXIT_WAIT);
  stack.length = 0;
  stack.push({ v: 'today', o: null });
  history.pushState(navState(0, 'today'), '', location.href);  // 앱 위에 오늘 화면을 다시 올린다
  renderView('today');
}

window.addEventListener('popstate', e => {
  const s = e.state && e.state.hr;
  if (!s) { renderView(curEntry().v); return; }   // 상태를 모르는 항목 — 화면은 그대로
  if (s.trap) { armExit(); return; }              // 앱 첫 항목보다 앞 = 종료 가드
  const i = Number(s.i) || 0;
  exitArmedAt = 0;
  const prev = curEntry();
  const entry = { v: ENTRY_VIEWS.includes(s.v) ? s.v : 'today', o: s.o || null };
  stack.splice(i, stack.length, entry);           // 이 칸 위로 쌓여 있던 화면은 버린다
  if (!entry.o) hideOverlays();                   // 창이 있던 칸에서 돌아오면 창은 닫힌 상태
  if (entry.v !== prev.v) renderView(entry.v);
});

$$('#tabbar button').forEach(b => b.onclick = () => show(b.dataset.tab));
$('#btnGuide').onclick = () => show('guide');
$$('[data-jump]').forEach(b => b.onclick = () => show(b.dataset.jump));
$('#btnOpenSwing').onclick = () => show('analyze');
$('#btnPick').addEventListener('click', () => $('#view-analyze').classList.remove('no-video'));

/* 설정 */
$('#btnClearDays').onclick = () => {
  if (!confirm('운동 체크 기록을 모두 지울까요? 되돌릴 수 없습니다.')) return;
  state.days = {};
  persistDays();
  renderToday();
  renderCalendar();
  toast('운동 체크 기록을 지웠습니다.');
};

/* 설치 안내 */
$('#btnInstall').onclick = () => {
  if (window.__installEvent) {
    window.__installEvent.prompt();
    window.__installEvent = null;
  } else {
    toast('브라우저 메뉴에서 "앱 설치" 또는 "홈 화면에 추가"를 선택해 주세요.', 3200);
  }
};

/* ------------------------------------------------------------------ */
/* 시작                                                                */
/* ------------------------------------------------------------------ */
if (routineMigrated) migrateTodayRehabChecks();

initSwing({
  show,
  onSwingSaved: () => {
    // 골프연습의 'AI 스윙 자세 체크' 항목을 자동으로 체크
    const item = (state.routine.golf || []).find(i => i.kind === 'check' && i.name.includes('스윙'));
    if (item) {
      const key = todayKey();
      const day = dayOf(key);
      if (!day.done.golf[item.id]) {
        day.done.golf[item.id] = true;
        syncCompleteFlags(key);
      }
    }
    renderToday();
    if (state.view === 'records') renderSwingRecords();
  }
});
renderToday();
renderCalendar();
renderEditor();
const boot = history.state && history.state.hr;
if (boot && !boot.trap) {
  // 같은 문서를 새로고친 경우 — 이 항목을 오늘 화면으로 다시 쓰고, 아래 안전판은 그대로 둔다
  stack.length = 0;
  stack.push({ v: 'today', o: null });
  history.replaceState(navState(0, 'today'), '', location.href);
} else {
  history.replaceState(TRAP_STATE, '', location.href);          // 첫 항목 = 종료 가드(안전판)
  stack.length = 0;
  stack.push({ v: 'today', o: null });
  history.pushState(navState(0, 'today'), '', location.href);   // 지금 화면 = 오늘 탭
}
renderView('today');
