/**
 * app.js — 골프 스윙 체크 PWA
 * 영상 선택 → 프레임 이동 → MediaPipe Pose Landmarker 분석 → 4구간 캡처 → 수치·피드백 → localStorage 기록/비교
 */
import {
  summarize, compare, buildAnalysis, trajectoryStats,
  detectSwing, pickAddressFrame, pickTopFrame, pickImpactFrame, pickFinishFrame,
  wristSpeeds, gaugeRows, trendSeries
} from './analysis.js?v=19';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

const LS_RECORDS = 'gsc.records.v1';
const LS_SETTINGS = 'gsc.settings.v1';
const PHASES = [
  { key: 'address', name: '어드레스' },
  { key: 'top', name: '백스윙 톱' },
  { key: 'impact', name: '임팩트' },
  { key: 'finish', name: '피니시' }
];

const CDN = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14';
const MODEL = './model/pose_landmarker_lite.task';
const MODEL_REMOTE = 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task';

const state = {
  view: 'home',
  club: '드라이버',
  angle: '후면',
  file: null,
  url: null,
  duration: 0,
  natW: 0, natH: 0,
  fps: 30,
  fpsSamples: [],
  lm: null,
  lmTime: -1,
  phases: {},
  series: [],           // 자동 추정에서 읽은 손목 시계열 [{t, wx, wy}] — 리듬 그래프용
  traces: { wrist: [], head: [] },
  strokes: [],
  live: true,
  toggles: { skeleton: true, head: false, spine: false, lines: false, trace: false },
  drawTool: null,
  settings: { care: true, live: true },
  drawing: null,
  playing: false,
  detectBusy: false,
  traceBusy: false,
  lastDetectTs: 0,
  detectMs: 0,
  recordId: null,
  autoRun: false,
  autoTriedUrl: null,
  cmpSel: [],
  compareMode: false,
  detailId: null,
  autoToken: 0,        // 영상을 바꾸면 진행 중인 자동 추정을 중단시키는 토큰
  recapKey: null       // 그래프에서 고른 '다시 캡처' 대상 구간
};

let poseLandmarker = null;
let poseReady = false;
let poseError = null;
let rafId = null;
let seekToken = 0;

/* ------------------------------------------------------------------ */
/* 유틸                                                                */
/* ------------------------------------------------------------------ */
function toast(msg, ms = 2200) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => el.classList.remove('show'), ms);
}
function busy(on, text = '분석 중…') {
  const el = $('#busy');
  $('#busyText').textContent = text;
  el.classList.toggle('hidden', !on);
}
function setStatus(text, cls = '') {
  const el = $('#aiStatus');
  el.textContent = text;
  el.className = cls;
}
const fmt = t => `${(t || 0).toFixed(2)}s`;
function fmtDate(ts) {
  const d = new Date(ts);
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}.${p(d.getMonth() + 1)}.${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
const nextFrame = () => new Promise(r => requestAnimationFrame(() => setTimeout(r, 0)));

function loadJSON(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
}
function saveJSON(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); return true; }
  catch (e) {
    if (key === LS_RECORDS) {
      const arr = Array.isArray(value) ? value : [];
      while (arr.length > 1) {
        arr.pop();
        try { localStorage.setItem(key, JSON.stringify(arr)); return true; } catch {}
      }
    }
    toast('저장 공간이 부족합니다. 오래된 기록을 지워 주세요.');
    return false;
  }
}

/* ------------------------------------------------------------------ */
/* 화면 전환                                                           */
/* ------------------------------------------------------------------ */
let api = { show: () => {}, onSwingSaved: () => {} };
const show = v => api.show(v);

/* ------------------------------------------------------------------ */
/* AI 모델                                                             */
/* ------------------------------------------------------------------ */
async function initPose() {
  setStatus('AI 모델 불러오는 중…');
  try {
    const vision = await import(`${CDN}/vision_bundle.mjs`);
    const fileset = await vision.FilesetResolver.forVisionTasks(`${CDN}/wasm`);
    const make = (model, delegate) => vision.PoseLandmarker.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: model, delegate },
      runningMode: 'IMAGE',
      numPoses: 1,
      minPoseDetectionConfidence: 0.45,
      minPosePresenceConfidence: 0.45,
      minTrackingConfidence: 0.45
    });
    try {
      poseLandmarker = await make(MODEL, 'GPU');
    } catch (e1) {
      try {
        poseLandmarker = await make(MODEL, 'CPU');
      } catch (e2) {
        poseLandmarker = await make(MODEL_REMOTE, 'CPU');
      }
    }
    poseReady = true;
    setStatus('AI 준비 완료 · 영상을 올려 주세요', 'ok');
    // 모델보다 영상을 먼저 올린 경우: 모델이 준비된 지금 이어서 자동 추정
    maybeAutoPhases();
  } catch (err) {
    console.error(err);
    poseError = err;
    setStatus('AI 모델 로드 실패 — 새로고침 해 주세요', 'err');
  }
}

/* 분석용 작업 캔버스 */
const work = document.createElement('canvas');
const wctx = work.getContext('2d', { willReadFrequently: false });

function drawFrameToWork(maxW = 640) {
  const v = $('#video');
  if (!v.videoWidth) return false;
  const scale = Math.min(1, maxW / v.videoWidth);
  work.width = Math.round(v.videoWidth * scale);
  work.height = Math.round(v.videoHeight * scale);
  wctx.drawImage(v, 0, 0, work.width, work.height);
  return true;
}

/** 탐색(seek)이 끝날 때까지 대기 — 끝나기 전 프레임을 분석하면 캡처가 다른 자세를 잡는다 */
function waitSeeked() {
  return new Promise(resolve => {
    if (!video.seeking) return resolve();
    const done = () => { video.removeEventListener('seeked', done); resolve(); };
    video.addEventListener('seeked', done);
    setTimeout(done, 900);
  });
}

/** 현재 재생 위치에서 자세 추정 */
async function detectCurrent(maxW = 640) {
  if (!poseReady) return null;
  await waitSeeked();
  await nextFrame();
  if (video.seeking) await waitSeeked();
  if (!drawFrameToWork(maxW)) return null;
  const t0 = performance.now();
  let res;
  try {
    res = poseLandmarker.detect(work);
  } catch (e) {
    console.warn('detect 실패', e);
    return null;
  }
  state.detectMs = performance.now() - t0;
  return res && res.landmarks && res.landmarks[0] ? res.landmarks[0] : null;
}

/* ------------------------------------------------------------------ */
/* 영상 로드 / 프레임 이동                                             */
/* ------------------------------------------------------------------ */
async function loadFile(file) {
  if (!file) return;
  if (!file.type.startsWith('video/')) { toast('영상 파일을 선택해 주세요.'); return; }
  if (state.url) URL.revokeObjectURL(state.url);
  state.file = file;
  state.url = URL.createObjectURL(file);
  state.phases = {};
  state.series = [];
  state.recapKey = null;
  state.autoToken++;      // 이전 영상의 자동 추정은 여기서 중단
  state.autoRun = false;
  busy(false);
  state.traces = { wrist: [], head: [] };
  state.strokes = [];
  state.lm = null;
  state.lmTime = -1;
  state.duration = 0;
  state.fpsSamples = [];
  state.fps = 30;
  state.recordId = null;
  $('#memo').value = '';
  $('#timeNow').textContent = '0.00s';
  $('#seek').value = 0;
  $('#fileMeta').textContent = file.name.length > 26 ? file.name.slice(0, 24) + '…' : file.name;
  show('analyze');
  $('#tabbar').classList.add('hidden');

  const v = $('#video');
  $('#stageMsg').textContent = '영상을 불러오는 중…';
  $('#stageMsg').classList.remove('hidden');
  v.src = state.url;
  v.load();
  renderPhases();
  renderAnalysis();
  updateTimeLabel();
}

const video = $('#video');

video.addEventListener('loadedmetadata', () => {
  state.duration = video.duration || 0;
  state.natW = video.videoWidth;
  state.natH = video.videoHeight;
  $('#timeTotal').textContent = fmt(state.duration);
  const st = $('#stage');
  if (state.natW && state.natH) {
    const ar = state.natW / state.natH;
    st.style.aspectRatio = `${state.natW} / ${state.natH}`;
    st.style.maxWidth = `min(100%, calc(62vh * ${ar.toFixed(4)}))`;
  }
  sizeCanvases();
  $('#stageMsg').classList.add('hidden');
  renderPhases();
});

video.addEventListener('loadeddata', () => {
  sizeCanvases();
  // 영상이 준비됐고 AI 모델도 준비됐으면 사용자가 누르지 않아도 자동으로 4구간을 잡는다
  maybeAutoPhases();
});
video.addEventListener('error', () => {
  const code = video.error && video.error.code;
  $('#stageMsg').classList.remove('hidden');
  $('#stageMsg').innerHTML = code === 4
    ? '이 영상 형식을 브라우저에서 재생할 수 없습니다.<br><small>MP4(H.264)로 변환하거나, 갤러리에서 다른 영상을 선택해 주세요.</small>'
    : '영상을 여는 중 문제가 생겼습니다.<br><small>다른 영상으로 다시 시도해 주세요.</small>';
});

/* 프레임레이트 추정: 재생 중 실제 표시 프레임 간격을 모아 중앙값 사용 */
video.addEventListener('timeupdate', () => {
  $('#timeNow').textContent = fmt(video.currentTime);
  const seek = $('#seek');
  if (state.duration && !seek.matches(':active')) {
    seek.value = Math.round(video.currentTime / state.duration * 1000);
  }
});
if (video.requestVideoFrameCallback) {
  const sampleFps = (now, meta) => {
    if (meta && meta.mediaTime != null) {
      if (sampleFps.last != null && meta.mediaTime > sampleFps.last) {
        const f = 1 / (meta.mediaTime - sampleFps.last);
        if (f > 12 && f < 121) {
          state.fpsSamples.push(f);
          if (state.fpsSamples.length > 12) state.fpsSamples.shift();
          const sorted = [...state.fpsSamples].sort((a, b) => a - b);
          state.fps = Math.round(sorted[Math.floor(sorted.length / 2)]) || 30;
          $('#fpsInfo').textContent = `${state.fps}fps`;
        }
      }
      sampleFps.last = meta.mediaTime;
    }
    if (state.playing) video.requestVideoFrameCallback(sampleFps);
  };
  video.addEventListener('play', () => { sampleFps.last = null; video.requestVideoFrameCallback(sampleFps); });
}

function seekTo(t) {
  return new Promise(resolve => {
    if (!state.duration) return resolve();
    const target = clamp(t, 0, Math.max(0, state.duration - 0.001));
    if (Math.abs(video.currentTime - target) < 0.002) return resolve();
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      video.removeEventListener('seeked', finish);
      // 디코더가 새 프레임을 그린 뒤에 resolve (그 전에 drawImage 하면 이전 프레임이 잡힘)
      nextFrame().then(() => resolve());
    };
    video.addEventListener('seeked', finish);
    video.currentTime = target;
    setTimeout(finish, 700); // 안전장치
  });
}

async function stepFrame(dir) {
  if (!state.duration) return;
  stopPlayback();
  await seekTo(video.currentTime + dir / state.fps);
  await refreshFrameAnalysis();
}

/* 현재 프레임 분석 → 오버레이 갱신 */
async function refreshFrameAnalysis() {
  if (!poseReady) { renderOverlay(); return; }
  await waitSeeked();
  const t = video.currentTime;
  const lm = await detectCurrent(640);
  if (Math.abs(video.currentTime - t) > 0.05) return; // 그 사이 이동했으면 버림
  state.lm = lm;
  state.lmTime = t;
  if (lm && state.phases.address) {
    pushTrace(lm, t);
  }
  renderOverlay();
}

/* ------------------------------------------------------------------ */
/* 재생                                                                */
/* ------------------------------------------------------------------ */
function setPlayIcon() {
  $('#btnPlay').textContent = state.playing ? '❚❚' : '▶';
}
async function togglePlay() {
  if (!state.duration) return;
  if (state.playing) { stopPlayback(); return; }
  if (video.currentTime >= state.duration - 0.05) await seekTo(0);
  try {
    await video.play();
  } catch (e) {
    toast('재생할 수 없습니다. 다른 영상으로 시도해 주세요.');
    return;
  }
  state.playing = true;
  setPlayIcon();
  loop();
}
function stopPlayback() {
  state.playing = false;
  setPlayIcon();
  if (rafId) { cancelAnimationFrame(rafId); rafId = null; }
  if (!video.paused) video.pause();
}
function loop() {
  if (!state.playing) return;
  const now = performance.now();
  const interval = state.detectMs > 70 ? 260 : 150;
  if (state.live && poseReady && !state.detectBusy && now - state.lastDetectTs > interval) {
    state.lastDetectTs = now;
    state.detectBusy = true;
    const t = video.currentTime;
    detectCurrent(512).then(lm => {
      if (Math.abs(video.currentTime - t) < 0.35) {
        state.lm = lm;
        state.lmTime = t;
        if (lm && state.phases.address) pushTrace(lm, t);
        renderOverlay();
      }
    }).finally(() => { state.detectBusy = false; });
  }
  if (video.ended || video.currentTime >= state.duration - 0.02) {
    stopPlayback();
    video.currentTime = state.duration;
    refreshFrameAnalysis();
    return;
  }
  rafId = requestAnimationFrame(loop);
}
video.addEventListener('ended', () => { stopPlayback(); refreshFrameAnalysis(); });
video.addEventListener('seeking', () => { state.lmStale = true; });
video.addEventListener('seeked', () => { state.lmStale = false; });

/* ------------------------------------------------------------------ */
/* 캔버스 / 오버레이                                                   */
/* ------------------------------------------------------------------ */
const stage = $('#stage');
const overlay = $('#overlay');
const octx = overlay.getContext('2d');
const drawCanvas = $('#drawCanvas');
const dctx = drawCanvas.getContext('2d');
let CW = 0, CH = 0, DPR = 1;

function sizeCanvases() {
  const r = stage.getBoundingClientRect();
  if (!r.width) return;
  DPR = Math.min(window.devicePixelRatio || 1, 2);
  CW = r.width; CH = r.height;
  for (const c of [overlay, drawCanvas]) {
    c.width = Math.round(CW * DPR);
    c.height = Math.round(CH * DPR);
  }
  octx.setTransform(DPR, 0, 0, DPR, 0, 0);
  dctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  renderOverlay();
  renderStrokes();
}
window.addEventListener('resize', () => { clearTimeout(sizeCanvases._t); sizeCanvases._t = setTimeout(sizeCanvases, 120); });
new ResizeObserver(() => sizeCanvases()).observe(stage);

const CONN = [
  [11, 12], [11, 13], [13, 15], [12, 14], [14, 16],
  [11, 23], [12, 24], [23, 24],
  [23, 25], [25, 27], [27, 29], [27, 31],
  [24, 26], [26, 28], [28, 30], [28, 32],
  [23, 24], [0, 11], [0, 12]
];
const px = p => ({ x: p.x * CW, y: p.y * CH });

function line(a, b, color, w = 2, dash = null) {
  octx.save();
  octx.strokeStyle = color; octx.lineWidth = w; octx.lineCap = 'round';
  if (dash) octx.setLineDash(dash);
  octx.beginPath(); octx.moveTo(a.x, a.y); octx.lineTo(b.x, b.y); octx.stroke();
  octx.restore();
}
function dot(p, color, r = 3.4) {
  octx.save(); octx.fillStyle = color;
  octx.beginPath(); octx.arc(p.x, p.y, r, 0, Math.PI * 2); octx.fill(); octx.restore();
}
function label(text, x, y, color = '#e9c46a', size = 11) {
  octx.save();
  octx.font = `700 ${size}px -apple-system,"Apple SD Gothic Neo",sans-serif`;
  const w = octx.measureText(text).width;
  const bx = clamp(x - w / 2 - 5, 4, CW - w - 14);
  const by = clamp(y, 14, CH - 20);
  octx.fillStyle = 'rgba(6,18,13,.78)';
  octx.beginPath();
  if (octx.roundRect) octx.roundRect(bx, by - 11, w + 10, 17, 6);
  else octx.rect(bx, by - 11, w + 10, 17);
  octx.fill();
  octx.fillStyle = color; octx.textAlign = 'left'; octx.textBaseline = 'middle';
  octx.fillText(text, bx + 5, by - 2);
  octx.restore();
}

function renderOverlay() {
  octx.clearRect(0, 0, CW, CH);
  if (!CW) return;
  const lm = state.lm;
  const A = state.phases.address && state.phases.address.summary;
  const cur = lm ? summarize(lm) : null;

  /* 수동 기준선보다 아래(영상 위)에 그리되, 사용자가 그린 선이 가려지지 않게 반투명 */
  if (state.toggles.trace && state.traces.wrist.length > 1) drawTrace(state.traces.wrist, 'rgba(233,196,106,.85)', 2.4);

  if (lm && state.toggles.skeleton) {
    octx.save(); octx.lineWidth = 3; octx.strokeStyle = 'rgba(47,191,127,.95)';
    octx.shadowColor = 'rgba(0,0,0,.55)'; octx.shadowBlur = 4;
    for (const [a, b] of CONN) {
      const p1 = px(lm[a]), p2 = px(lm[b]);
      octx.beginPath(); octx.moveTo(p1.x, p1.y); octx.lineTo(p2.x, p2.y); octx.stroke();
    }
    octx.restore();
    for (const i of [11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28]) dot(px(lm[i]), '#e9f7ee', 3);
    dot(px(lm[0]), '#ffd166', 4);
  }

  if (!cur) {
    if (lm) { /* 위에서 그림 */ }
    return;
  }

  /* 머리 고정 박스 */
  if (state.toggles.head && A) {
    const r = A.torso * 0.115 * CW; // 기준 어드레스 머리 크기
    const ah = { x: A.head.x * CW, y: A.head.y * CH };
    const ch = { x: cur.head.x * CW, y: cur.head.y * CH };
    octx.save();
    octx.strokeStyle = 'rgba(233,196,106,.55)'; octx.setLineDash([5, 4]); octx.lineWidth = 1.6;
    octx.beginPath(); octx.arc(ah.x, ah.y, r, 0, Math.PI * 2); octx.stroke();
    octx.beginPath(); octx.moveTo(ah.x - r, ah.y); octx.lineTo(ah.x + r, ah.y); octx.stroke();
    octx.beginPath(); octx.moveTo(ah.x, ah.y - r); octx.lineTo(ah.x, ah.y + r); octx.stroke();
    octx.restore();
    octx.save(); octx.strokeStyle = '#ffd166'; octx.lineWidth = 2;
    octx.beginPath(); octx.arc(ch.x, ch.y, r * 0.9, 0, Math.PI * 2); octx.stroke(); octx.restore();
    if (Math.hypot(ch.x - ah.x, ch.y - ah.y) > 4) line(ah, ch, 'rgba(255,209,102,.6)', 1.4, [4, 3]);
    const dy = (A.head.y - cur.head.y) / A.torso * 100;
    label(`머리 ${dy >= 0 ? '+' : ''}${dy.toFixed(1)}%`, ch.x, ch.y - r - 16, '#ffd166');
  }

  /* 척추선 */
  if (state.toggles.spine && A) {
    const aHip = { x: A.hip.x * CW, y: A.hip.y * CH };
    const aSh = { x: A.sh.x * CW, y: A.sh.y * CH };
    const cHip = { x: cur.hip.x * CW, y: cur.hip.y * CH };
    const cSh = { x: cur.sh.x * CW, y: cur.sh.y * CH };
    const ext = 0.55;
    const extP = (a, b) => ({ x: b.x + (b.x - a.x) * ext, y: b.y + (b.y - a.y) * ext });
    line(aHip, extP(aHip, aSh), 'rgba(255,255,255,.35)', 1.5, [6, 5]);
    line(cHip, extP(cHip, cSh), '#7fb3e8', 2.4);
    dot(cHip, '#7fb3e8', 3.4); dot(cSh, '#7fb3e8', 3.4);
    const d = Math.abs(cur.spine) - Math.abs(A.spine);
    label(`척추 ${d >= 0 ? '+' : ''}${d.toFixed(1)}°`, cSh.x, cSh.y - 12, '#7fb3e8');
  }

  /* 어깨·골반 기울기선 */
  if (state.toggles.lines) {
    const s1 = px(lm[11]), s2 = px(lm[12]);
    const h1 = px(lm[23]), h2 = px(lm[24]);
    line(s1, s2, '#f0d07f', 2.2);
    line(h1, h2, '#9be0c0', 2.2);
    label(`어깨 ${cur.shoulder.toFixed(0)}°`, (s1.x + s2.x) / 2, Math.min(s1.y, s2.y) - 10, '#f0d07f', 10);
    label(`골반 ${cur.pelvis.toFixed(0)}°`, (h1.x + h2.x) / 2, Math.max(h1.y, h2.y) + 18, '#9be0c0', 10);
  }

}

function drawTrace(points, color, w) {
  octx.save();
  octx.strokeStyle = color; octx.lineWidth = w; octx.lineCap = 'round'; octx.lineJoin = 'round';
  octx.beginPath();
  points.forEach((p, i) => {
    const q = { x: p.x * CW, y: p.y * CH };
    if (i === 0) octx.moveTo(q.x, q.y); else octx.lineTo(q.x, q.y);
  });
  octx.stroke();
  octx.restore();
}

/* ----- 수동 그리기 ----- */
function renderStrokes() {
  dctx.clearRect(0, 0, CW, CH);
  for (const s of state.strokes) {
    dctx.save();
    dctx.strokeStyle = s.color; dctx.lineWidth = s.width; dctx.lineCap = 'round'; dctx.lineJoin = 'round';
    const pts = s.points.map(p => ({ x: p.x * CW, y: p.y * CH }));
    if (s.tool === 'line' && pts.length) {
      dctx.beginPath(); dctx.moveTo(pts[0].x, pts[0].y);
      for (const p of pts.slice(1)) dctx.lineTo(p.x, p.y);
      dctx.stroke();
      dctx.beginPath(); dctx.arc(pts[pts.length - 1].x, pts[pts.length - 1].y, 4, 0, Math.PI * 2); dctx.fillStyle = s.color; dctx.fill();
    } else if (s.tool === 'circle' && pts.length > 1) {
      const c = pts[0], r = Math.hypot(pts[pts.length - 1].x - c.x, pts[pts.length - 1].y - c.y);
      dctx.beginPath(); dctx.arc(c.x, c.y, r, 0, Math.PI * 2); dctx.stroke();
    }
    dctx.restore();
  }
}

const norm = e => {
  const r = drawCanvas.getBoundingClientRect();
  return { x: clamp((e.clientX - r.left) / r.width, 0, 1), y: clamp((e.clientY - r.top) / r.height, 0, 1) };
};
function pointToSegmentDist(p, a, b) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  let t = len2 ? ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2 : 0;
  t = clamp(t, 0, 1);
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}
drawCanvas.addEventListener('pointerdown', e => {
  if (!state.drawTool || state.drawTool === 'clear') return;
  drawCanvas.setPointerCapture(e.pointerId);
  const p = norm(e);
  if (state.drawTool === 'eraser') {
    const tol = 12 / Math.max(CW, 1);
    state.strokes = state.strokes.filter(s => {
      if (s.tool === 'circle' && s.points.length > 1) {
        const c = s.points[0], r = Math.hypot(s.points[1].x - c.x, s.points[1].y - c.y);
        return Math.abs(Math.hypot(p.x - c.x, p.y - c.y) - r) > tol;
      }
      if (s.points.length === 1) return Math.hypot(p.x - s.points[0].x, p.y - s.points[0].y) > tol;
      return !s.points.some((q, i) => i > 0 && pointToSegmentDist(p, s.points[i - 1], q) < tol);
    });
    renderStrokes();
    return;
  }
  state.drawing = { tool: state.drawTool, color: '#ffd166', width: 2.5, points: [p] };
  state.strokes.push(state.drawing);
  renderStrokes();
});
drawCanvas.addEventListener('pointermove', e => {
  if (!state.drawing) return;
  const p = norm(e);
  if (state.drawing.tool === 'line') {
    state.drawing.points = [state.drawing.points[0], p];
  } else {
    state.drawing.points.push(p);
  }
  renderStrokes();
});
const endDraw = () => { state.drawing = null; };
drawCanvas.addEventListener('pointerup', endDraw);
drawCanvas.addEventListener('pointercancel', endDraw);

/* ------------------------------------------------------------------ */
/* 궤적                                                                */
/* ------------------------------------------------------------------ */
function pushTrace(lm, t) {
  if (!state.toggles.trace || !state.phases.address) return;
  const w = { x: (lm[15].x + lm[16].x) / 2, y: (lm[15].y + lm[16].y) / 2 };
  const last = state.traces.wrist[state.traces.wrist.length - 1];
  if (last && Math.hypot(last.x - w.x, last.y - w.y) < 0.004) return;
  if (last && t < last.t) return;
  w.t = t;
  state.traces.wrist.push(w);
}

async function extractTrace() {
  if (state.traceBusy || !poseReady) return;
  const a = state.phases.address;
  if (!a) { toast('먼저 어드레스를 캡처해 주세요.'); return; }
  const f = state.phases.finish;
  const start = a.t;
  const end = f ? f.t : state.duration * 0.98;
  if (end - start < 0.15) { toast('구간이 너무 짧습니다. 피니시도 캡처해 보세요.'); return; }
  state.traceBusy = true;
  busy(true, '손목 궤적을 따라가는 중…');
  const wasPos = video.currentTime;
  const N = 26;
  const pts = [];
  try {
    for (let i = 0; i < N; i++) {
      const t = start + (end - start) * i / (N - 1);
      await seekTo(t);
      const lm = await detectCurrent(480);
      if (lm) pushTrace(lm, t);
      if (i % 6 === 0) await nextFrame();
    }
    state.traces.wrist = state.traces.wrist.filter(p => p.t >= start - 0.05);
    const A = a.summary;
    const stats = trajectoryStats(state.traces.wrist, A);
    if (stats) toast(`궤적 ${stats.count}점 · 폭 ${stats.width}% · 높이 ${stats.height}%`, 2600);
  } finally {
    await seekTo(wasPos);
    state.traceBusy = false;
    busy(false);
    renderOverlay();
  }
}

/* ------------------------------------------------------------------ */
/* 구간 캡처                                                           */
/* ------------------------------------------------------------------ */
function makeThumb(t, w = 210) {
  const v = $('#video');
  if (!v.videoWidth) return null;
  const h = Math.round(w * v.videoHeight / v.videoWidth);
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  c.getContext('2d').drawImage(v, 0, 0, w, h);
  try { return c.toDataURL('image/jpeg', 0.62); } catch { return null; }
}

async function capturePhase(key) {
  if (!state.duration) return;
  if (!poseReady) {
    toast(poseError ? 'AI 모델을 불러오지 못했습니다. 새로고침 해 주세요.' : 'AI 모델을 아직 불러오는 중입니다.');
    return;
  }
  const btn = $(`.phase[data-phase="${key}"]`);
  btn.classList.add('capturing');
  busy(true, `${PHASES.find(p => p.key === key).name} 자세 분석 중…`);
  stopPlayback();
  try {
    await waitSeeked();
    const t = video.currentTime;
    let lm = (state.lm && Math.abs(state.lmTime - t) < 0.02 && !state.lmStale) ? state.lm : await detectCurrent(720);
    if (!lm) {
      toast('이 프레임에서 몸을 찾지 못했습니다. 한 프레임 앞/뒤로 옮겨 보세요.', 3000);
      return;
    }
    state.lm = lm; state.lmTime = t;
    const thumb = makeThumb(t);
    state.phases[key] = { t, thumb, lm: roundLm(lm), summary: summarize(lm) };
    if (key === 'address') {
      state.traces = { wrist: [], head: [] };
    }
    renderPhases();
    renderAnalysis();
    renderOverlay();
    const a = state.phases.address;
    if (key !== 'address' && a) {
      const m = compare(a.summary, state.phases[key].summary);
      if (m) {
        const bits = [];
        if (key === 'impact') bits.push(`척추 ${m.leanDelta >= 0 ? '+' : ''}${m.leanDelta.toFixed(1)}°`, `머리 ${m.headUp >= 0 ? '+' : ''}${m.headUp.toFixed(1)}%`);
        if (key === 'top') bits.push(`머리 ${m.headUp >= 0 ? '+' : ''}${m.headUp.toFixed(1)}%`);
        if (bits.length) toast(`${PHASES.find(p => p.key === key).name} · ${bits.join(' · ')}`, 2600);
      }
    }
  } finally {
    btn.classList.remove('capturing');
    busy(false);
  }
}

function roundLm(lm) {
  return lm.map(p => ({
    x: +p.x.toFixed(5), y: +p.y.toFixed(5),
    ...(typeof p.visibility === 'number' ? { visibility: +p.visibility.toFixed(2) } : {})
  }));
}

/* ------------------------------------------------------------------ */
/* 자동 구간 탐지 — 1단계(전체 훑기) → 2단계(정밀 재탐색)               */
/* ------------------------------------------------------------------ */
const AUTO = {
  coarseW: 400,     // 1단계 분석 해상도
  fineW: 480,       // 2단계 분석 해상도
  coarseStepMin: 0.1,   // 1단계 샘플 간격 하한(초)
  coarseStepMax: 0.22,  // 1단계 샘플 간격 상한(초) — 이보다 성기면 0.25초 다운스윙을 놓친다
  coarseMax: 96,    // 1단계 최대 프레임 수(긴 영상은 간격으로 늘어난다)
  minGap: 0.03      // 구간 사이 최소 간격(초)
};

/** 한 시점에서 포즈를 읽어 시계열 샘플로 만든다. 포즈를 못 찾으면 null */
async function grabPose(t, maxW = AUTO.coarseW) {
  await seekTo(t);
  const lm = await detectCurrent(maxW);
  if (!lm) return null;
  const s = summarize(lm);
  if (!s || !(s.confidence >= 0.35)) return null;
  // ax(발목 중심 x)·hx(골반 중심 x)는 '발이 붙어 있는 스윙'과 '걸어 나가는 동작'을
  // 구분하는 데 쓴다. 야간 원거리 촬영처럼 손목이 흔들리는 영상에서 특히 중요하다.
  // 발목이 잘 안 보이는 프레임(화면에 발이 안 나오는 촬영)은 값을 비워 두어
  // 엉뚱한 좌표로 스윙을 걸러내지 않게 한다.
  const vis = i => (typeof lm[i].visibility === 'number' ? lm[i].visibility : 1);
  const ankleOk = Math.min(vis(27), vis(28)) >= 0.5;
  const hipOk = Math.min(vis(23), vis(24)) >= 0.5;
  return {
    t, lm, s, wx: s.wrist.x, wy: s.wrist.y, torso: s.torso,
    ax: ankleOk ? s.ankleMid.x : undefined,
    hx: hipOk ? s.hip.x : undefined
  };
}

/** 1단계: 영상 전체를 훑어 손목 좌표(x, y)와 속도를 모은다 */
async function coarseScan(dur, setText, shouldStop = () => false) {
  const t0 = Math.min(0.1, dur * 0.03);
  const t1 = Math.max(t0 + 0.1, dur * 0.97);
  // 영상이 길어도 간격이 coarseStepMax를 넘지 않게 프레임 수를 늘린다.
  // (20초 영상에서 48장이면 간격 0.43초 → 다운스윙·임팩트가 통째로 사라졌다)
  const span = t1 - t0;
  const step = clamp(span / (AUTO.coarseMax - 1), AUTO.coarseStepMin, AUTO.coarseStepMax);
  const n = clamp(Math.round(span / step) + 1, 18, AUTO.coarseMax);
  const out = [];
  for (let i = 0; i < n; i++) {
    if (shouldStop()) return out;
    setText(`1단계 · 전체 훑기 ${i + 1} / ${n}`);
    const sm = await grabPose(t0 + (t1 - t0) * i / (n - 1), AUTO.coarseW);
    if (sm) out.push(sm);
    if (i % 5 === 4) await nextFrame();
  }
  return out;
}

/** 2단계: 좁힌 구간을 프레임 간격 수준으로 촘촘히 다시 훑는다 */
async function fineScan(win, label, setText, { step = 0.04, max = 16 } = {}, shouldStop = () => false) {
  const [lo, hi] = win;
  if (!(hi > lo)) return [];
  const n = clamp(Math.round((hi - lo) / step) + 1, 3, max);
  const out = [];
  for (let i = 0; i < n; i++) {
    if (shouldStop()) return out;
    setText(`2단계 · ${label} 정밀 탐색 ${i + 1} / ${n}`);
    const sm = await grabPose(lo + (hi - lo) * i / (n - 1), AUTO.fineW);
    if (sm) out.push(sm);
    if (i % 5 === 4) await nextFrame();
  }
  return out;
}

/** 여러 번의 훑기에서 모은 손목 샘플을 시간순으로 합친다(같은 프레임 중복 제거) */
function mergeSeries(list) {
  const arr = list.filter(Boolean).sort((a, b) => a.t - b.t);
  const out = [];
  for (const s of arr) {
    const last = out[out.length - 1];
    if (last && s.t - last.t < 0.012) {
      // 더 촘촘한 2단계 샘플이 있으면 그쪽을 남긴다
      if (s.t === last.t && s.wy) out[out.length - 1] = s;
      continue;
    }
    out.push({ t: s.t, wx: s.wx, wy: s.wy, ax: s.ax, hx: s.hx });
  }
  return out;
}

/** 자동 추정: 영상만 있으면 어드레스·백스윙 톱·임팩트·피니시를 스스로 잡는다 */
async function autoPhases({ auto = false } = {}) {
  if (state.autoRun) return;
  if (!state.duration || !poseReady) {
    if (!auto) toast('영상을 먼저 불러와 주세요.');
    return;
  }
  if (state.duration < 0.6) {
    toast('영상이 너무 짧습니다. 스윙 전체가 담긴 영상을 올려 주세요.', 3000);
    return;
  }
  state.autoRun = true;
  const token = ++state.autoToken;
  const stale = () => token !== state.autoToken;
  const wasPos = video.currentTime;
  const dur = state.duration;
  stopPlayback();
  const setText = t => { $('#busyText').textContent = t; };
  busy(true, '스윙 구간을 자동으로 찾는 중…');
  try {
    /* 1단계 — 영상 전체 훑기 */
    const coarse = await coarseScan(dur, setText, stale);
    if (stale()) return;
    if (coarse.length < 5) {
      toast('몸을 충분히 찾지 못했습니다. 전신이 나오게 다시 찍어 주세요.', 3200);
      await seekTo(wasPos);
      return;
    }
    const plan = detectSwing(coarse, { duration: dur });
    if (!plan.ok) {
      toast(plan.reason === 'no-motion'
        ? '스윙 동작을 찾지 못했습니다. 구간을 직접 잡아 주세요.'
        : '몸을 충분히 찾지 못했습니다. 전신이 나오게 다시 찍어 주세요.', 3200);
      await seekTo(wasPos);
      return;
    }

    /* 2단계 — 후보 구간 정밀 재탐색 (임팩트는 프레임 간격 수준으로 촘촘히) */
    const fps = state.fps || 30;
    const fine = {
      address: await fineScan(plan.windows.address, '어드레스', setText, { step: 0.05, max: 8 }, stale),
      top: await fineScan(plan.windows.top, '백스윙 톱', setText, { step: clamp(1 / fps, 0.03, 0.045), max: 18 }, stale),
      impact: await fineScan(plan.windows.impact, '임팩트', setText, { step: clamp(1 / (fps * 1.5), 0.02, 0.03), max: 26 }, stale)
    };
    if (stale()) return;
    // 임팩트를 먼저 확정하고, 피니시는 '임팩트 + 0.4~1.7초'로 다시 잡는다.
    // (1단계 피니시 추정을 기준으로 잡으면 팔로우스루 중간이 구간에 들어와 피니시로 잡혔다)
    const impactPick = pickImpactFrame(fine.impact) || plan.phases.impact;
    const finLo = clamp(impactPick.t + 0.4, 0, Math.max(0, dur - 0.02));
    const finHi = clamp(impactPick.t + 1.7, 0, Math.max(0, dur - 0.02));
    fine.finish = finHi - finLo > 0.2
      ? await fineScan([finLo, finHi], '피니시', setText, { step: 0.06, max: 18 }, stale)
      : [];
    if (stale()) return;
    state.series = mergeSeries([
      ...coarse,
      ...fine.address, ...fine.top, ...fine.impact, ...fine.finish
    ]);
    const pick = {
      address: pickAddressFrame(fine.address, { endT: plan.phases.address.t + 0.25, minWy: plan.addressHeight }) || plan.phases.address,
      top: pickTopFrame(fine.top) || plan.phases.top,
      impact: impactPick,
      finish: pickFinishFrame(fine.finish, { peakSpeed: Math.max(...wristSpeeds(state.series), 0) }) || plan.phases.finish
    };

    /* 구간 순서 보정 (address < top < impact < finish) */
    const order = ['address', 'top', 'impact', 'finish'];
    const times = order.map(k => clamp(pick[k].t, 0, Math.max(0, dur - 0.02)));
    for (let i = 1; i < times.length; i++) {
      if (!(times[i] > times[i - 1] + AUTO.minGap)) times[i] = Math.min(dur - 0.02, times[i - 1] + AUTO.minGap);
    }
    for (let i = times.length - 2; i >= 0; i--) {
      if (!(times[i + 1] > times[i] + AUTO.minGap)) times[i] = Math.max(0, times[i + 1] - AUTO.minGap);
    }

    /* 확정된 4구간에서 자세 요약 + 썸네일 */
    setText('4구간 캡처 중…');
    for (let i = 0; i < order.length; i++) {
      const key = order[i];
      const t = times[i];
      const src = Math.abs(pick[key].t - t) < 0.002 ? pick[key].sample : null;
      await seekTo(t);
      await waitSeeked();
      let lm = src && src.lm ? src.lm : null;
      let summary = src && src.s ? src.s : null;
      if (!lm) {
        const got = await grabPose(t, 640);
        if (got) { lm = got.lm; summary = got.s; }
      }
      if (!lm) continue;
      state.phases[key] = { t, thumb: makeThumb(t), lm: roundLm(lm), summary };
    }
    if (!state.phases.address || !state.phases.impact) {
      toast('자동 추정에 실패했습니다. 직접 캡처해 주세요.', 3000);
      await seekTo(wasPos);
      return;
    }

    state.traces = { wrist: [], head: [] };
    state.recapKey = null;
    renderPhases();
    renderAnalysis();
    hideRecap();

    /* 잡은 구간 중 임팩트(없으면 톱)에서 멈춰 결과를 보여 준다 */
    const spot = state.phases.impact || state.phases.top || state.phases.address;
    await seekTo(spot.t);
    await waitSeeked();
    state.lm = spot.lm;
    state.lmTime = spot.t;
    renderOverlay();

    const a = currentAnalysis();
    toast(a.unreliable
      ? '자동 추정 결과가 스윙 구간과 맞지 않습니다. 아래 그래프를 탭해 그 자리에서 다시 캡처하세요.'
      : '4구간을 자동으로 잡았습니다. 어긋난 구간은 그래프를 탭해 바로 고칠 수 있습니다.', 3400);
    if (auto) {
      const card = $('#vizCard') || $('#analysisCard');
      if (card) setTimeout(() => card.scrollIntoView({ behavior: 'smooth', block: 'start' }), 280);
    }
  } catch (e) {
    console.error(e);
    if (!stale()) toast('자동 추정에 실패했습니다. 직접 캡처해 주세요.');
    try { await seekTo(wasPos); } catch {}
  } finally {
    if (!stale()) {
      state.autoRun = false;
      busy(false);
    }
  }
}

/** 영상이 준비되고 AI 모델도 준비됐으면 영상당 한 번 자동 추정 */
async function maybeAutoPhases() {
  if (!poseReady || !state.file || !state.duration) return;
  if (state.autoRun || state.phases.address) return;
  if (state.autoTriedUrl === state.url) return;
  state.autoTriedUrl = state.url;
  await autoPhases({ auto: true });
}

function renderPhases() {
  for (const { key } of PHASES) {
    const btn = $(`.phase[data-phase="${key}"]`);
    const ph = state.phases[key];
    const thumb = btn.querySelector('.ph-thumb');
    btn.classList.toggle('done', !!ph);
    btn.classList.toggle('base', key === 'address' && !!ph);
    if (ph && ph.thumb) {
      thumb.innerHTML = `<img src="${ph.thumb}" alt="${key} 캡처">`;
    } else {
      thumb.innerHTML = '<i>＋</i>';
    }
    const small = btn.querySelector('small');
    if (ph) small.textContent = fmt(ph.t);
    else small.textContent = key === 'address' ? '기준' : ({ top: '축 유지', impact: '자세 비교', finish: '밸런스' }[key]);
  }
}

/* ------------------------------------------------------------------ */
/* 분석 결과 렌더                                                      */
/* ------------------------------------------------------------------ */
function currentAnalysis() {
  const phases = {};
  for (const { key } of PHASES) if (state.phases[key]) phases[key] = { summary: state.phases[key].summary };
  return buildAnalysis({ phases, view: state.angle, care: state.settings.care });
}

function renderAnalysis() {
  const a = currentAnalysis();
  $('#scoreBadge').textContent = a.score != null ? `${a.score}점` : '–';
  $('#verdict').textContent = a.verdict || '';
  $('#metricTable').innerHTML = a.rows.length ? a.rows.map(r => `
    <div class="trow">
      <span class="lab">${r.label}</span>
      <span class="val">${r.from} <s>→</s> ${r.to}${r.hint ? ` <s>· ${r.hint}</s>` : ''}</span>
      <span class="dl ${r.level}">${r.delta}</span>
    </div>`).join('') : '';

  const cards = [];
  if (a.good.length) cards.push(`<div class="fcard good"><h3>✅ 잘된 점</h3><ul>${a.good.map(t => `<li>${t}</li>`).join('')}</ul></div>`);
  if (a.fix.length) cards.push(`<div class="fcard fix"><h3>🎯 교정 포인트</h3><ul>${a.fix.map(t => `<li>${t}</li>`).join('')}</ul></div>`);
  if (a.drills.length) cards.push(`<div class="fcard drill"><h3>🏌️ 추천 연습</h3><ol>${a.drills.map(d => `<li><b>${d.title}</b> — ${d.desc}<div class="drill-meta">${d.reps}</div></li>`).join('')}</ol></div>`);
  if (a.care.length) cards.push(`<div class="fcard care"><h3>🦵 하체·부상 방지</h3><ul>${a.care.map(c => `<li><b>${c.title}</b> — ${c.text}</li>`).join('')}</ul></div>`);
  $('#cards').innerHTML = cards.join('');
  $('#notes').innerHTML = a.notes.map(n => `<p>· ${n}</p>`).join('');
  const more = $('#moreMetrics');
  if (more) more.classList.toggle('hidden', !a.rows.length);
  renderViz(a);
}

/* ------------------------------------------------------------------ */
/* 그래프 (직접 그린 SVG — 외부 라이브러리 없음)                        */
/* ------------------------------------------------------------------ */
const CH_W = 320, CH_H = 150;
const PH_META = {
  address: { name: '어드레스', color: '#2fbf7f' },
  top: { name: '톱', color: '#e9c46a' },
  impact: { name: '임팩트', color: '#e5736a' },
  finish: { name: '피니시', color: '#7fb3e8' }
};

/** ① 손목 높이(금색)·속도(초록) 곡선 + 4구간 마커. 탭하면 그 시점으로 이동 */
function timelineSVG(phases, series, domain) {
  const [t0, t1] = domain;
  const padL = 5, padR = 5, padT = 20, padB = 24;
  const iw = CH_W - padL - padR, ih = CH_H - padT - padB;
  const pts = (series || []).filter(s => s && Number.isFinite(s.t) && Number.isFinite(s.wy) && s.t >= t0 - 1e-6 && s.t <= t1 + 1e-6);
  const X = t => padL + clamp((t - t0) / Math.max(t1 - t0, 1e-4), 0, 1) * iw;
  let hand = '', area = '', speed = '';
  if (pts.length >= 2) {
    const ys = pts.map(p => p.wy);
    const yMin = Math.min(...ys), yMax = Math.max(...ys);
    const Yh = v => padT + (v - yMin) / Math.max(yMax - yMin, 1e-4) * ih;
    const sp = wristSpeeds(pts);
    const spMax = Math.max(...sp, 1e-6);
    const Ys = v => padT + ih - (v / spMax) * ih;
    hand = pts.map((p, i) => `${i ? 'L' : 'M'}${X(p.t).toFixed(1)},${Yh(p.wy).toFixed(1)}`).join(' ');
    area = `${hand} L${X(pts[pts.length - 1].t).toFixed(1)},${(padT + ih).toFixed(1)} L${X(pts[0].t).toFixed(1)},${(padT + ih).toFixed(1)} Z`;
    speed = pts.map((p, i) => `${i ? 'L' : 'M'}${X(p.t).toFixed(1)},${Ys(sp[i]).toFixed(1)}`).join(' ');
  }
  const grid = [0.34, 0.67].map(f => `<line class="ch-grid" x1="${padL}" x2="${CH_W - padR}" y1="${(padT + ih * f).toFixed(1)}" y2="${(padT + ih * f).toFixed(1)}"/>`).join('');
  const marks = PHASES.map((p, i) => {
    const ph = phases[p.key];
    if (!ph || typeof ph.t !== 'number') return '';
    const x = X(ph.t).toFixed(1);
    return `<g><line x1="${x}" x2="${x}" y1="${padT}" y2="${(padT + ih).toFixed(1)}" stroke="${PH_META[p.key].color}" stroke-width="1" stroke-dasharray="2.5 3" opacity=".6"/>
      <circle cx="${x}" cy="${padT}" r="4.2" fill="${PH_META[p.key].color}"/>
      <text class="ch-num" x="${x}" y="${padT - 6}" text-anchor="middle" fill="${PH_META[p.key].color}">${i + 1}</text></g>`;
  }).join('');
  const ticks = [0, 0.5, 1].map(f => {
    const t = t0 + (t1 - t0) * f;
    const anchor = f === 0 ? 'start' : f === 1 ? 'end' : 'middle';
    return `<text class="ch-tick" x="${X(t).toFixed(1)}" y="${CH_H - 8}" text-anchor="${anchor}">${t.toFixed(1)}s</text>`;
  }).join('');
  const note = pts.length < 2
    ? `<text class="ch-tick" x="${CH_W / 2}" y="${padT + ih / 2}" text-anchor="middle">영상을 자동 추정하면 손목 곡선이 그려집니다</text>`
    : '';
  return `<svg class="ch-svg" viewBox="0 0 ${CH_W} ${CH_H}" data-t0="${t0}" data-t1="${t1}" role="img" aria-label="스윙 리듬 그래프 — 손목 높이와 속도">
    ${grid}
    ${area ? `<path d="${area}" class="ch-area"/>` : ''}
    ${speed ? `<path d="${speed}" class="ch-speed"/>` : ''}
    ${hand ? `<path d="${hand}" class="ch-hand"/>` : ''}
    ${marks}${ticks}${note}
  </svg>`;
}

/** ① 아래 구간 칩: 이름 + 시간(초) */
function phaseChipsHTML(phases, activeKey = null) {
  return PHASES.map((p, i) => {
    const ph = phases[p.key];
    if (!ph || typeof ph.t !== 'number') return '';
    return `<button class="ph-chip ${activeKey === p.key ? 'on' : ''}" data-ph="${p.key}">
      <i style="background:${PH_META[p.key].color}"></i><span>${i + 1} ${PH_META[p.key].name}</span><b>${ph.t.toFixed(2)}s</b></button>`;
  }).join('');
}

/** ② 항목별 수평 게이지: 정상(초록)/주의(노랑)/교정 필요(빨강) 범위 위 현재 위치 */
function gaugesHTML(rows) {
  if (!rows || !rows.length) return '<p class="hint">임팩트를 캡처하면 항목별 변화가 표시됩니다.</p>';
  return rows.map(r => {
    const max = Math.max(r.max, r.warn * 1.2, 1e-3);
    const P = v => 50 + clamp(v / max, -1, 1) * 50;
    const zone = (a, b, cls) => {
      const l = P(a), w = Math.max(0, P(b) - l);
      return w > 0.2 ? `<i class="gz ${cls}" style="left:${l.toFixed(1)}%;width:${w.toFixed(1)}%"></i>` : '';
    };
    const value = r.unknown ? '판단 어려움' : `${r.value >= 0 ? '+' : ''}${r.value.toFixed(1)}${r.unit}`;
    return `<div class="gauge">
      <div class="g-row"><span class="g-lab">${r.label}</span><span class="g-val ${r.level}">${value}</span></div>
      <div class="g-track">
        ${zone(-max, -r.warn, 'bad')}${zone(-r.warn, -r.ok, 'warn')}${zone(-r.ok, r.ok, 'ok')}${zone(r.ok, r.warn, 'warn')}${zone(r.warn, max, 'bad')}
        <b class="g-zero"></b>
        ${r.unknown ? '' : `<b class="g-mark ${r.level}" style="left:${P(r.value).toFixed(1)}%"></b>`}
      </div>
    </div>`;
  }).join('');
}

/** 4구간 추이: 척추각(°·금색 계열)과 머리 높이 변화(%·초록 계열) */
function trendSVG(phases) {
  const pts = trendSeries(phases);
  if (pts.length < 2) return '<p class="hint">구간을 2개 이상 잡으면 흐름이 그려집니다.</p>';
  const w = CH_W, h = 140, padL = 32, padR = 32, padT = 20, padB = 28;
  const iw = w - padL - padR, ih = h - padT - padB;
  const n = pts.length;
  const X = i => padL + (n === 1 ? iw / 2 : iw * i / (n - 1));
  const sp = pts.map(p => p.spine), hd = pts.map(p => p.headUp);
  const spPad = Math.max((Math.max(...sp) - Math.min(...sp)) * 0.18, 0.6);
  const hdPad = Math.max((Math.max(...hd) - Math.min(...hd)) * 0.18, 1.5);
  const spMin = Math.min(...sp) - spPad, spMax = Math.max(...sp) + spPad;
  const hdMin = Math.min(...hd, 0) - hdPad, hdMax = Math.max(...hd, 0) + hdPad;
  const Ys = v => padT + ih - (v - spMin) / Math.max(spMax - spMin, 1e-4) * ih;
  const Yh = v => padT + ih - (v - hdMin) / Math.max(hdMax - hdMin, 1e-4) * ih;
  const line = (vals, Y, cls) => pts.map((p, i) => `${i ? 'L' : 'M'}${X(i).toFixed(1)},${Y(vals[i]).toFixed(1)}`).join(' ');
  const dots = (vals, Y, cls) => pts.map((p, i) => `<circle cx="${X(i).toFixed(1)}" cy="${Y(vals[i]).toFixed(1)}" r="2.6" class="${cls}-dot"/>`).join('');
  const labels = pts.map((p, i) => `<text class="ch-tick" x="${X(i).toFixed(1)}" y="${h - 8}" text-anchor="middle">${p.name}</text>`).join('');
  // 값 라벨은 금색(척추각)=점 위, 초록(머리 높이)=점 아래 기본. 위·아래 끝에 붙으면 반대로.
  const axisY = padT + ih;
  const spineVals = pts.map((p, i) => `<text class="ch-val ch-val-sp" x="${X(i).toFixed(1)}" y="${(Ys(sp[i]) < padT + 12 ? Ys(sp[i]) + 16 : Ys(sp[i]) - 8).toFixed(1)}" text-anchor="middle">${sp[i].toFixed(0)}°</text>`).join('');
  const headVals = pts.map((p, i) => `<text class="ch-val ch-val-hd" x="${X(i).toFixed(1)}" y="${(Yh(hd[i]) > axisY - 12 ? Yh(hd[i]) - 9 : Yh(hd[i]) + 16).toFixed(1)}" text-anchor="middle">${hd[i] >= 0 ? '+' : ''}${hd[i].toFixed(0)}%</text>`).join('');
  return `<svg class="ch-svg" viewBox="0 0 ${w} ${h}" role="img" aria-label="4구간 자세 흐름 그래프">
    <text class="ch-tick" x="${padL}" y="13">척추각(°)</text>
    <text class="ch-tick" x="${w - padR}" y="13" text-anchor="end">머리 높이 변화(%)</text>
    <path d="${line(sp, Ys)}" class="ch-spine"/>${dots(sp, Ys, 'ch-spine')}
    <path d="${line(hd, Yh)}" class="ch-head"/>${dots(hd, Yh, 'ch-head')}
    ${spineVals}${headVals}${labels}
  </svg>`;
}

/** 그래프에 보여 줄 시간 범위: 어드레스 조금 앞 ~ 피니시 조금 뒤 */
function vizDomain(duration) {
  const t = k => (state.phases[k] ? state.phases[k].t : null);
  let lo = 0, hi = duration || 1;
  if (t('address') != null) lo = Math.max(0, t('address') - 0.45);
  if (t('finish') != null) hi = Math.min(duration || t('finish') + 0.45, t('finish') + 0.45);
  if (!(hi > lo + 0.2)) { lo = 0; hi = duration || 1; }
  return [lo, hi];
}

function renderViz(a = currentAnalysis()) {
  const wrap = $('#vizBody'), empty = $('#vizEmpty');
  if (!wrap) return;
  const any = PHASES.some(p => state.phases[p.key]);
  if (empty) empty.classList.toggle('hidden', any);
  wrap.classList.toggle('hidden', !any);
  if (!any) return;
  const domain = vizDomain(state.duration);
  const chart = $('#rhythmChart');
  if (chart) {
    chart.innerHTML = timelineSVG(state.phases, state.series, domain);
    attachTimeline(chart.querySelector('svg'));
  }
  const chips = $('#phaseChips');
  if (chips) {
    chips.innerHTML = phaseChipsHTML(state.phases, state.recapKey);
    $$('#phaseChips .ph-chip').forEach(b => { b.onclick = () => pickMoment(state.phases[b.dataset.ph].t, b.dataset.ph); });
  }
  const gl = $('#gaugeList');
  if (gl) gl.innerHTML = gaugesHTML(gaugeRows(state.phases));
  const tc = $('#trendChart');
  if (tc) tc.innerHTML = trendSVG(state.phases);
  if (state.recapKey) showRecap();
}

/** 그래프 탭 → 해당 시점으로 이동 */
function attachTimeline(svg) {
  if (!svg) return;
  const t0 = Number(svg.dataset.t0), t1 = Number(svg.dataset.t1);
  svg.addEventListener('pointerdown', e => {
    const r = svg.getBoundingClientRect();
    if (!r.width) return;
    const x = (e.clientX - r.left) / r.width * CH_W;
    const iw = CH_W - 10;
    const t = t0 + clamp((x - 5) / iw, 0, 1) * (t1 - t0);
    let key = null, dmin = 14;
    for (const p of PHASES) {
      const ph = state.phases[p.key];
      if (!ph) continue;
      const px = 5 + clamp((ph.t - t0) / Math.max(t1 - t0, 1e-4), 0, 1) * iw;
      const d = Math.abs(px - x);
      if (d < dmin) { dmin = d; key = p.key; }
    }
    pickMoment(t, key);
  });
}

/** 그래프에서 고른 시점으로 영상을 옮기고 '이 지점으로 다시 캡처'를 띄운다 */
async function pickMoment(t, key = null) {
  if (!state.duration) return;
  stopPlayback();
  state.recapKey = key || nearestPhaseKey(t);
  await seekTo(t);
  if (!state.recapKey) { hideRecap(); return; }
  showRecap();
}

function nearestPhaseKey(t) {
  let key = null, dmin = Infinity;
  for (const p of PHASES) {
    const ph = state.phases[p.key];
    if (!ph) continue;
    const d = Math.abs(ph.t - t);
    if (d < dmin) { dmin = d; key = p.key; }
  }
  return key;
}

/** 프레임 단위 이동(오버레이 재분석 없이) — 다시 캡처 위치를 미세 조정할 때 */
async function nudgeFrame(dir) {
  if (!state.duration) return;
  stopPlayback();
  await seekTo(video.currentTime + dir / (state.fps || 30));
  $('#timeNow').textContent = fmt(video.currentTime);
  $('#seek').value = Math.round(video.currentTime / state.duration * 1000);
  if (state.recapKey) showRecap();
}

function showRecap() {
  const bar = $('#recapBar');
  if (!bar) return;
  if (!state.recapKey) { hideRecap(); return; }
  const meta = PH_META[state.recapKey];
  $('#recapLabel').innerHTML = `<b style="color:${meta.color}">${meta.name}</b> <span>${fmt(video.currentTime)}</span>`;
  bar.classList.remove('hidden');
  $$('.phase').forEach(b => b.classList.toggle('active', b.dataset.phase === state.recapKey));
  const cur = $('#phaseChips');
  if (cur) $$('#phaseChips .ph-chip').forEach(b => b.classList.toggle('on', b.dataset.ph === state.recapKey));
}

function hideRecap() {
  state.recapKey = null;
  const bar = $('#recapBar');
  if (bar) bar.classList.add('hidden');
  $$('.phase').forEach(b => b.classList.remove('active'));
}


/* ------------------------------------------------------------------ */
/* 저장 / 기록                                                         */
/* ------------------------------------------------------------------ */
function compactPhase(ph) {
  if (!ph) return null;
  return { t: +ph.t.toFixed(3), thumb: ph.thumb, lm: ph.lm, summary: ph.summary };
}

/** 기록에 저장할 손목 시계열(최대 90점, 전체 구간을 고르게) */
function compactSeries(series, max = 90) {
  const arr = series || [];
  const pick = p => ({ t: +p.t.toFixed(2), x: +p.wx.toFixed(3), y: +p.wy.toFixed(3) });
  if (arr.length <= max) return arr.map(pick);
  const out = [];
  for (let i = 0; i < max; i++) out.push(pick(arr[Math.round(i * (arr.length - 1) / (max - 1))]));
  return out;
}

function saveRecord() {
  if (!state.phases.address) { toast('어드레스를 먼저 캡처해 주세요.'); return; }
  if (!state.phases.impact && !state.phases.top && !state.phases.finish) {
    toast('임팩트(또는 톱·피니시)를 하나 이상 캡처해 주세요.'); return;
  }
  const a = currentAnalysis();
  const rec = {
    id: state.recordId || `r${Date.now().toString(36)}`,
    ts: Date.now(),
    club: state.club,
    angle: state.angle,
    memo: $('#memo').value.trim(),
    duration: +state.duration.toFixed(2),
    fps: state.fps,
    fileName: state.file ? state.file.name : '',
    phases: Object.fromEntries(PHASES.map(p => [p.key, compactPhase(state.phases[p.key])])),
    analysis: { score: a.score, verdict: a.verdict, rows: a.rows, good: a.good, fix: a.fix, drills: a.drills, care: a.care, notes: a.notes },
    trace: state.traces.wrist.slice(0, 60).map(p => ({ x: +p.x.toFixed(4), y: +p.y.toFixed(4), t: +p.t.toFixed(2) })),
    series: compactSeries(state.series),
    strokes: state.strokes.map(s => ({ tool: s.tool, color: s.color, width: s.width, points: s.points.map(p => ({ x: +p.x.toFixed(4), y: +p.y.toFixed(4) })) }))
  };
  const recs = loadJSON(LS_RECORDS, []);
  const i = recs.findIndex(r => r.id === rec.id);
  if (i >= 0) recs[i] = rec; else recs.unshift(rec);
  // 썸네일 때문에 용량이 커지므로 최대 24개 유지
  const trimmed = recs.slice(0, 24);
  if (saveJSON(LS_RECORDS, trimmed)) {
    state.recordId = rec.id;
    toast(i >= 0 ? '기록을 수정했습니다.' : '기록을 저장했습니다.', 2000);
    api.onSwingSaved && api.onSwingSaved();
  }
}

function renderRecent() {
  const recs = loadJSON(LS_RECORDS, []);
  const el = $('#recentList');
  if (!el) return;
  if (!recs.length) {
    el.innerHTML = '<div class="empty">아직 기록이 없습니다.</div>';
    return;
  }
  el.innerHTML = recs.slice(0, 3).map(r => `
    <button class="recent-item" data-open="${r.id}">
      <div class="recent-thumbs">${['address', 'top', 'impact', 'finish'].map(k => r.phases?.[k]?.thumb ? `<img src="${r.phases[k].thumb}" alt="">` : '<span class="no" style="width:34px;height:44px;border-radius:5px;background:#0a1712;border:1px solid #172c22;display:block"></span>').join('')}</div>
      <div class="recent-info">
        <b>${r.club} · ${r.angle}</b>
        <small>${fmtDate(r.ts)}${r.memo ? ' · ' + escapeHtml(r.memo) : ''}</small>
      </div>
      <div class="recent-score">${r.analysis?.score ?? '–'}</div>
    </button>`).join('');
  $$('#recentList [data-open]').forEach(b => b.onclick = () => openDetail(b.dataset.open));
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function renderRecords() {
  const recs = loadJSON(LS_RECORDS, []);
  const el = $('#recordList');
  $('#compareBar').classList.toggle('hidden', !state.compareMode);
  $('#btnCompareMode').textContent = state.compareMode ? '⇄ 비교 중' : '⇄ 비교';
  if (!recs.length) {
    el.innerHTML = '<div class="empty">저장된 스윙이 없습니다.<br>오늘 탭의 골프연습 → AI 스윙 자세 체크에서<br>영상을 분석하고 저장해 보세요.</div>';
    return;
  }
  el.innerHTML = recs.map(r => {
    const sel = state.cmpSel.includes(r.id);
    return `<div class="rec ${state.compareMode ? 'selectable' : ''} ${sel ? 'sel' : ''}" data-rec="${r.id}">
      <div class="rec-thumbs">${['address', 'top', 'impact', 'finish'].map(k => r.phases?.[k]?.thumb ? `<img src="${r.phases[k].thumb}" alt="">` : '<span class="no"></span>').join('')}</div>
      <div class="rec-body">
        <b>${escapeHtml(r.club)} · ${escapeHtml(r.angle)}</b>
        <div class="meta"><span>${fmtDate(r.ts)}</span>${r.analysis?.impact ? `<span>척추 ${r.analysis.impact.leanDelta >= 0 ? '+' : ''}${r.analysis.impact.leanDelta.toFixed(1)}°</span><span>머리 ${r.analysis.impact.headUp >= 0 ? '+' : ''}${r.analysis.impact.headUp.toFixed(1)}%</span>` : ''}</div>
        ${r.memo ? `<div class="memo">${escapeHtml(r.memo)}</div>` : ''}
      </div>
      <div class="rec-score"><b>${r.analysis?.score ?? '–'}</b><small>점</small></div>
    </div>`;
  }).join('');

  $$('#recordList [data-rec]').forEach(el2 => {
    el2.onclick = () => {
      const id = el2.dataset.rec;
      if (state.compareMode) {
        const i = state.cmpSel.indexOf(id);
        if (i >= 0) state.cmpSel.splice(i, 1);
        else if (state.cmpSel.length < 2) state.cmpSel.push(id);
        else toast('두 개까지만 선택할 수 있습니다.');
        $('#compareCount').textContent = `${state.cmpSel.length} / 2 선택`;
        renderRecords();
        if (state.cmpSel.length === 2) openCompare();
      } else {
        openDetail(id);
      }
    };
  });
  $('#compareCount').textContent = `${state.cmpSel.length} / 2 선택`;
}

function openDetail(id) {
  const r = loadJSON(LS_RECORDS, []).find(x => x.id === id);
  if (!r) { toast('기록을 찾을 수 없습니다.'); return; }
  state.detailId = id;
  $('#detailTitle').textContent = `${r.club} · ${fmtDate(r.ts)}`;
  const a = r.analysis || {};
  const ph = k => r.phases?.[k];
  const thumbs = ['address', 'top', 'impact', 'finish'].map(k => ph(k)?.thumb
    ? `<figure><img src="${ph(k).thumb}" alt=""><figcaption>${PHASES.find(p => p.key === k).name}</figcaption></figure>`
    : `<div class="no"></div>`).join('');

  const rows = (a.rows || []).map(x => `
    <div class="trow"><span class="lab">${x.label}</span>
    <span class="val">${x.from} <s>→</s> ${x.to}${x.hint ? ` <s>· ${x.hint}</s>` : ''}</span>
    <span class="dl ${x.level}">${x.delta}</span></div>`).join('');

  const recPhases = r.phases || {};
  const recSeries = (r.series || []).map(p => ({ t: p.t, wx: p.x, wy: p.y }));
  const tA = recPhases.address && recPhases.address.t;
  const tF = recPhases.finish ? recPhases.finish.t : (recPhases.impact ? recPhases.impact.t : null);
  let dom = [0, r.duration || 1];
  if (typeof tA === 'number') dom[0] = Math.max(0, tA - 0.45);
  if (typeof tF === 'number') dom[1] = Math.min(r.duration || tF + 0.45, tF + 0.45);
  if (!(dom[1] > dom[0] + 0.2)) dom = [0, r.duration || 1];
  const viz = (recPhases.address || recPhases.impact) ? `
    <div class="card">
      <h2 class="h2">스윙 그래프</h2>
      <div class="viz-title"><b>① 스윙 리듬</b><span>손 높이·속도</span></div>
      <div class="chart">${timelineSVG(recPhases, recSeries, dom)}</div>
      <div class="ph-chips static">${phaseChipsHTML(recPhases)}</div>
      <div class="viz-title"><b>② 자세 변화</b><span>어드레스 대비 임팩트</span></div>
      <div class="gauges">${gaugesHTML(gaugeRows(recPhases))}</div>
      <div class="viz-title"><b>4구간 흐름</b><span>척추각 · 머리 높이</span></div>
      ${trendSVG(recPhases)}
    </div>` : '';

  const cards = [];
  if (a.good?.length) cards.push(`<div class="fcard good"><h3>✅ 잘된 점</h3><ul>${a.good.map(t => `<li>${t}</li>`).join('')}</ul></div>`);
  if (a.fix?.length) cards.push(`<div class="fcard fix"><h3>🎯 교정 포인트</h3><ul>${a.fix.map(t => `<li>${t}</li>`).join('')}</ul></div>`);
  if (a.drills?.length) cards.push(`<div class="fcard drill"><h3>🏌️ 추천 연습</h3><ol>${a.drills.map(d => `<li><b>${d.title}</b> — ${d.desc}<div class="drill-meta">${d.reps}</div></li>`).join('')}</ol></div>`);
  if (a.care?.length) cards.push(`<div class="fcard care"><h3>🦵 하체·부상 방지</h3><ul>${a.care.map(c => `<li><b>${c.title}</b> — ${c.text}</li>`).join('')}</ul></div>`);

  $('#detailBody').innerHTML = `
    <div class="card">
      <div class="detail-head"><div class="dthumbs">${thumbs}</div></div>
      <div class="card-head" style="margin:0 0 6px">
        <h2>${escapeHtml(r.club)} · ${escapeHtml(r.angle)}</h2>
        <span class="score">${a.score ?? '–'}점</span>
      </div>
      <p class="verdict">${escapeHtml(a.verdict || '')}</p>
      ${r.memo ? `<p class="tiny">📝 ${escapeHtml(r.memo)}</p>` : ''}
      <p class="tiny dim">${fmtDate(r.ts)} · ${r.duration}s · ${r.fps}fps${r.fileName ? ' · ' + escapeHtml(r.fileName) : ''}</p>
    </div>
    ${viz}
    ${rows ? `<div class="card"><h2 class="h2">수치 비교</h2><div class="table">${rows}</div></div>` : ''}
    <div class="card">${cards.join('') || '<p class="empty">피드백이 없습니다.</p>'}</div>
    ${r.trace?.length > 1 ? '<div class="card"><h2 class="h2">손목 궤적</h2><canvas id="traceCanvas" style="width:100%;aspect-ratio:1/1;background:#08130e;border-radius:10px;border:1px solid #1e3a2c"></canvas></div>' : ''}
  `;
  if (r.trace?.length > 1) drawDetailTrace(r);
  show('detail');
}

function drawDetailTrace(r) {
  const c = $('#traceCanvas');
  if (!c) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = c.clientWidth || 300;
  c.width = w * dpr; c.height = w * dpr;
  const ctx = c.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const pts = r.trace;
  const xs = pts.map(p => p.x), ys = pts.map(p => p.y);
  const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
  const pad = 0.12;
  const sx = x => (pad + (x - minX) / Math.max(maxX - minX, 1e-4) * (1 - pad * 2)) * w;
  const sy = y => (pad + (y - minY) / Math.max(maxY - minY, 1e-4) * (1 - pad * 2)) * w;
  ctx.strokeStyle = '#e9c46a'; ctx.lineWidth = 2; ctx.lineJoin = 'round';
  ctx.beginPath();
  pts.forEach((p, i) => { const x = sx(p.x), y = sy(p.y); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); });
  ctx.stroke();
  ctx.fillStyle = '#2fbf7f'; ctx.beginPath(); ctx.arc(sx(pts[0].x), sy(pts[0].y), 5, 0, 7); ctx.fill();
  ctx.fillStyle = '#e5736a'; ctx.beginPath(); ctx.arc(sx(pts[pts.length - 1].x), sy(pts[pts.length - 1].y), 5, 0, 7); ctx.fill();
  ctx.fillStyle = '#8fae9f'; ctx.font = '14px sans-serif';
  ctx.fillText('시작', sx(pts[0].x) + 10, sy(pts[0].y) - 8);
  ctx.fillText('끝', sx(pts[pts.length - 1].x) + 10, sy(pts[pts.length - 1].y) - 8);
}

function openCompare() {
  const recs = loadJSON(LS_RECORDS, []);
  const [a, b] = state.cmpSel.map(id => recs.find(r => r.id === id)).filter(Boolean);
  if (!a || !b) { toast('기록을 찾을 수 없습니다.'); return; }
  const col = (r, tag) => {
    const ph = k => r.phases?.[k]?.thumb;
    const m = r.analysis?.impact || null;
    return `<div class="cmp-col">
      <h3>${tag} · ${r.analysis?.score ?? '–'}점</h3>
      <div class="meta">${fmtDate(r.ts)}<br>${escapeHtml(r.club)} · ${escapeHtml(r.angle)}${r.memo ? '<br>' + escapeHtml(r.memo) : ''}</div>
      <div class="cmp-thumbs">${['address', 'top', 'impact', 'finish'].map(k => ph(k) ? `<img src="${ph(k)}" alt="">` : '<div class="no"></div>').join('')}</div>
      <div class="cmp-row"><span>척추각 변화</span><span>${m ? (m.leanDelta >= 0 ? '+' : '') + m.leanDelta.toFixed(1) + '°' : '–'}</span></div>
      <div class="cmp-row"><span>머리 높이</span><span>${m ? (m.headUp >= 0 ? '+' : '') + m.headUp.toFixed(1) + '%' : '–'}</span></div>
      <div class="cmp-row"><span>머리 좌우</span><span>${m ? (m.headSide >= 0 ? '+' : '') + m.headSide.toFixed(1) + '%' : '–'}</span></div>
      <div class="cmp-row"><span>어깨 기울기 변화</span><span>${m ? (m.shoulderDelta >= 0 ? '+' : '') + m.shoulderDelta.toFixed(1) + '°' : '–'}</span></div>
      <div class="cmp-row"><span>무릎 펴짐</span><span>${m ? Math.max(Math.abs(m.kneeLDelta), Math.abs(m.kneeRDelta)).toFixed(1) + '°' : '–'}</span></div>
    </div>`;
  };
  $('#compareBody').innerHTML = `
    <div class="cmp-grid">${col(a, 'A')}${col(b, 'B')}</div>
    <div class="card" style="margin-top:12px">
      <h2 class="h2">읽는 법</h2>
      <p class="hint">두 기록의 수치는 각자의 어드레스 기준 변화량입니다. 점수 차이보다 <b>교정 포인트가 줄었는지</b>를 보세요. 척추각 변화가 0°에 가깝고 머리 높이 변화가 작을수록 축이 잘 유지된 것입니다.</p>
    </div>`;
  show('compare');
}

/* ------------------------------------------------------------------ */
/* 이벤트 연결                                                         */
/* ------------------------------------------------------------------ */
$('#btnPick').onclick = () => $('#file').click();
$('#file').onchange = e => {
  const f = e.target.files && e.target.files[0];
  e.target.value = '';
  if (f) loadFile(f);
};
$('#btnBackHome').onclick = () => { stopPlayback(); api.show('today'); };
$('#btnPlay').onclick = togglePlay;
$('#btnPrev').onclick = () => stepFrame(-1);
$('#btnNext').onclick = () => stepFrame(1);
let scrubTimer = null;
$('#seek').oninput = e => {
  if (!state.duration) return;
  stopPlayback();
  const t = state.duration * (Number(e.target.value) / 1000);
  video.currentTime = t;
  state.lmStale = true;
  $('#timeNow').textContent = fmt(t);
  clearTimeout(scrubTimer);
  scrubTimer = setTimeout(() => refreshFrameAnalysis(), 220);
};
$('#seek').onchange = async () => { clearTimeout(scrubTimer); await seekTo(video.currentTime); refreshFrameAnalysis(); };
video.addEventListener('pause', () => { if (state.playing) { state.playing = false; setPlayIcon(); } refreshFrameAnalysis(); });

$$('#speeds button').forEach(b => b.onclick = async () => {
  $$('#speeds button').forEach(x => x.classList.toggle('on', x === b));
  const speed = Number(b.dataset.speed);
  video.playbackRate = speed;
});

$$('#clubChips .chip').forEach(b => b.onclick = () => {
  state.club = b.dataset.club;
  $$('#clubChips .chip').forEach(x => x.classList.toggle('on', x === b));
});
$$('#angleChips .chip').forEach(b => b.onclick = () => {
  state.angle = b.dataset.angle;
  $$('#angleChips .chip').forEach(x => x.classList.toggle('on', x === b));
  $('#angleHint').textContent = state.angle === '후면'
    ? '후면 촬영은 척추 기울기·머리 고정을 보기에 가장 좋습니다. 카메라를 가슴 높이에 두고 정면으로 세워 주세요.'
    : '정면 촬영은 좌우 밸런스·머리 움직임을 보기 좋습니다. 척추 앞뒤 기울기는 참고값으로만 봐 주세요.';
  if (state.view === 'analyze') renderAnalysis();
});

$$('#tools .tool').forEach(b => b.onclick = async () => {
  const key = b.dataset.tool;
  if (key === 'live') {
    state.live = !state.live;
    b.classList.toggle('on', state.live);
    toast(state.live ? '실시간 분석 켜짐' : '실시간 분석 꺼짐 — 멈춘 프레임에서만 분석', 1600);
    return;
  }
  state.toggles[key] = !state.toggles[key];
  b.classList.toggle('on', state.toggles[key]);
  if (key === 'trace') {
    if (state.toggles.trace) {
      if (!state.phases.address) toast('어드레스를 캡처하면 그 지점부터 궤적을 따라갑니다.', 2600);
      else if (state.traces.wrist.length < 3) await extractTrace();
    }
  }
  renderOverlay();
});

$$('.drawtools button').forEach(b => b.onclick = () => {
  const t = b.dataset.draw;
  if (t === 'clear') {
    state.strokes = [];
    renderStrokes();
    return;
  }
  state.drawTool = state.drawTool === t ? null : t;
  $$('.drawtools button').forEach(x => x.classList.toggle('on', x.dataset.draw === state.drawTool));
  stage.classList.toggle('drawing', !!state.drawTool);
  if (state.drawTool) toast(t === 'line' ? '화면을 드래그해 직선을 그리세요.' : t === 'circle' ? '중심에서 바깥으로 드래그해 원을 그리세요.' : '지울 선을 터치하세요.', 2000);
});

$$('.phase').forEach(b => b.onclick = () => capturePhase(b.dataset.phase));
$('#btnAutoPhase').onclick = () => autoPhases();

/* 그래프에서 고른 지점 다시 캡처 */
$('#btnRecap').onclick = () => {
  const key = state.recapKey;
  if (!key) return;
  capturePhase(key);
};
$('#btnRecapPrev').onclick = async () => { await nudgeFrame(-1); };
$('#btnRecapNext').onclick = async () => { await nudgeFrame(1); };
$('#btnSave').onclick = saveRecord;
$('#btnSaveTop').onclick = saveRecord;


$('#btnCompareMode').onclick = () => {
  state.compareMode = !state.compareMode;
  state.cmpSel = [];
  renderRecords();
  if (state.compareMode) toast('비교할 스윙 두 개를 선택하세요.', 2200);
};
$('#btnCompareCancel').onclick = () => { state.compareMode = false; state.cmpSel = []; renderRecords(); };
$('#btnDetailBack').onclick = () => show('records');
$('#btnCompareBack').onclick = () => { state.compareMode = false; state.cmpSel = []; show('records'); };
$('#btnDelete').onclick = () => {
  const id = state.detailId;
  if (!id) return;
  if (!confirm('이 기록을 삭제할까요? 되돌릴 수 없습니다.')) return;
  const recs = loadJSON(LS_RECORDS, []).filter(r => r.id !== id);
  saveJSON(LS_RECORDS, recs);
  toast('삭제했습니다.');
  show('records');
};

$('#setCare').onchange = e => {
  state.settings.care = e.target.checked;
  saveJSON(LS_SETTINGS, state.settings);
  if (state.view === 'analyze') renderAnalysis();
};
$('#setLive').onchange = e => {
  state.settings.live = e.target.checked;
  state.live = e.target.checked;
  $$('#tools .tool').forEach(b => { if (b.dataset.tool === 'live') b.classList.toggle('on', state.live); });
  saveJSON(LS_SETTINGS, state.settings);
};
$('#btnExport').onclick = () => {
  const recs = loadJSON(LS_RECORDS, []);
  const blob = new Blob([JSON.stringify({ app: 'golf-swing-check', exportedAt: new Date().toISOString(), records: recs }, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `golf-swing-records-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
};
$('#btnClearAll').onclick = () => {
  if (!confirm('저장된 스윙 기록을 모두 삭제할까요? 되돌릴 수 없습니다.')) return;
  localStorage.removeItem(LS_RECORDS);
  toast('모든 기록을 삭제했습니다.');
  renderRecent();
};

/* 설치 */
let installEvent = null;
window.addEventListener('beforeinstallprompt', e => {
  e.preventDefault();
  installEvent = e;
});
$('#btnInstall').onclick = async () => {
  if (installEvent) {
    installEvent.prompt();
    installEvent = null;
  } else {
    toast('브라우저 메뉴에서 "앱 설치" 또는 "홈 화면에 추가"를 선택해 주세요.', 3200);
  }
};

/* 서비스워커 */
if ('serviceWorker' in navigator && location.protocol === 'https:') {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  });
}

export function showSwingView(view) {
  if (view !== 'analyze') stopPlayback();
  // 비교 화면에서 뒤로 가기로 돌아오면 비교 모드(두 개 선택)를 끊고 평소 목록으로
  if (view !== 'compare' && state.compareMode && state.cmpSel.length >= 2) {
    state.compareMode = false;
    state.cmpSel = [];
  }
  if (view === 'records') renderRecords();
}
export function renderSwingRecords() { renderRecords(); }

export function initSwing(opts = {}) {
  api = { ...api, ...opts };
  const s = loadJSON(LS_SETTINGS, null);
  if (s) {
    state.settings = { care: s.care !== false, live: s.live !== false };
    state.live = state.settings.live;
  }
  $('#setCare').checked = state.settings.care;
  $('#setLive').checked = state.settings.live;
  $$('#tools .tool').forEach(b => {
    if (b.dataset.tool === 'live') b.classList.toggle('on', state.live);
  });
  renderPhases();
  initPose();
}
