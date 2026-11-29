/**
 * analysis.js — 골프 스윙 자세 수치 계산 + 한국어 피드백 생성
 *
 * 입력: MediaPipe Pose Landmarker의 landmark 배열 (33개, x/y 0~1 정규화)
 * 출력: summarize() → 요약 좌표/각도, buildAnalysis() → 수치 행 + 카드 문구
 *
 * 주의: 2D 영상 기반 추정입니다. 좌우(정면/후면) 평면의 움직임은 정확하지만
 * 앞뒤(깊이) 방향 회전은 추정치이므로 문구도 "경향/추정"으로 표현합니다.
 */

export const IDX = {
  nose: 0, lEar: 7, rEar: 8,
  lShoulder: 11, rShoulder: 12, lElbow: 13, rElbow: 14, lWrist: 15, rWrist: 16,
  lHip: 23, rHip: 24, lKnee: 25, rKnee: 26, lAnkle: 27, rAnkle: 28,
  lHeel: 29, rHeel: 30, lToe: 31, rToe: 32
};

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
/** 각도 차이를 -180~180°로 정규화 (170° → 38° 같은 점프 방지) */
export function normalizeDeg(d) {
  let x = ((d + 180) % 360 + 360) % 360 - 180;
  return x;
}
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

/** 위쪽(어깨)이 화면 오른쪽으로 기운 정도(°). 양수 = 오른쪽으로 기움 */
export function angFromVertical(hip, shoulder) {
  return Math.atan2(shoulder.x - hip.x, -(shoulder.y - hip.y)) * 180 / Math.PI;
}
/** 두 점을 잇는 선의 수평 기준 각도(°). 양수 = 오른쪽이 아래로 */
export function angFromHorizontal(a, b) {
  return Math.atan2(b.y - a.y, b.x - a.x) * 180 / Math.PI;
}
/** b를 꼭짓점으로 하는 a-b-c 각도(°) */
export function angleAt(a, b, c) {
  const v1 = { x: a.x - b.x, y: a.y - b.y };
  const v2 = { x: c.x - b.x, y: c.y - b.y };
  const m = Math.hypot(v1.x, v1.y) * Math.hypot(v2.x, v2.y);
  if (!m) return 0;
  return Math.acos(clamp((v1.x * v2.x + v1.y * v2.y) / m, -1, 1)) * 180 / Math.PI;
}

/** landmark 배열 → 자세 요약. 좌표는 영상 정규화 좌표(0~1) 그대로 */
export function summarize(lm) {
  if (!lm || lm.length < 33) return null;
  const p = i => lm[i];
  const sh = mid(p(IDX.lShoulder), p(IDX.rShoulder));
  const hip = mid(p(IDX.lHip), p(IDX.rHip));
  const torso = Math.max(dist(sh, hip), 1e-4);
  const ears = mid(p(IDX.lEar), p(IDX.rEar));
  const head = { x: (ears.x * 2 + p(IDX.nose).x) / 3, y: (ears.y * 2 + p(IDX.nose).y) / 3 };
  const ankleMid = mid(p(IDX.lAnkle), p(IDX.rAnkle));
  const vis = i => (typeof p(i).visibility === 'number' ? p(i).visibility : 1);
  const confidence = Math.min(...[IDX.lShoulder, IDX.rShoulder, IDX.lHip, IDX.rHip, IDX.lKnee, IDX.rKnee].map(vis));
  return {
    head, sh, hip, torso, ankleMid,
    spine: angFromVertical(hip, sh),
    shoulder: angFromHorizontal(p(IDX.lShoulder), p(IDX.rShoulder)),
    pelvis: angFromHorizontal(p(IDX.lHip), p(IDX.rHip)),
    kneeL: angleAt(p(IDX.lHip), p(IDX.lKnee), p(IDX.lAnkle)),
    kneeR: angleAt(p(IDX.rHip), p(IDX.rKnee), p(IDX.rAnkle)),
    elbowL: angleAt(p(IDX.lShoulder), p(IDX.lElbow), p(IDX.lWrist)),
    elbowR: angleAt(p(IDX.rShoulder), p(IDX.rElbow), p(IDX.rWrist)),
    wrist: mid(p(IDX.lWrist), p(IDX.rWrist)),
    shWidth: dist(p(IDX.lShoulder), p(IDX.rShoulder)),
    hipWidth: dist(p(IDX.lHip), p(IDX.rHip)),
    footY: Math.max(p(IDX.lToe).y, p(IDX.rToe).y),
    confidence
  };
}

/** 어드레스(A) 대비 현재(C) 변화량. 길이는 몸통 길이 대비 %로 정규화 */
export function compare(A, C) {
  if (!A || !C) return null;
  return {
    leanDelta: normalizeDeg(Math.abs(C.spine) - Math.abs(A.spine)), // - = 상체가 더 일어섬(얼리 익스텐션 방향)
    spineDelta: normalizeDeg(C.spine - A.spine),
    headUp: (A.head.y - C.head.y) / A.torso * 100,          // + = 머리가 위로 들림
    headSide: (C.head.x - A.head.x) / A.torso * 100,        // + = 화면 오른쪽으로 이동
    shoulderDelta: normalizeDeg(C.shoulder - A.shoulder),
    pelvisDelta: normalizeDeg(C.pelvis - A.pelvis),
    kneeLDelta: C.kneeL - A.kneeL,                          // + = 무릎이 펴짐
    kneeRDelta: C.kneeR - A.kneeR,
    hipShift: (C.hip.x - A.hip.x) / A.torso * 100,
    handDx: (C.wrist.x - A.wrist.x) / A.torso * 100,
    handDy: (A.wrist.y - C.wrist.y) / A.torso * 100,
    shWidthRatio: C.shWidth / Math.max(A.shWidth, 1e-4),    // 1보다 작으면 어깨가 타깃 쪽으로 돌아간 것
    headOverAnkle: (C.head.x - C.ankleMid.x) / C.torso * 100,
    scale: C.torso / Math.max(A.torso, 1e-4),
    headFromFootY: (C.footY - C.head.y) / C.torso * 100
  };
}

/* ------------------------------------------------------------------ */
/* 문구                                                                */
/* ------------------------------------------------------------------ */
const TH = {
  headUp: { ok: 6, warn: 12 },     // % of torso
  headSide: { ok: 6, warn: 11 },
  lean: { ok: 4, warn: 8 },        // °
  knee: { ok: 8, warn: 15 },       // °
  shoulder: { ok: 10, warn: 18 },
  pelvis: { ok: 7, warn: 13 }
};
const f1 = v => (v >= 0 ? '+' : '') + v.toFixed(1);
const n1 = v => v.toFixed(1);

function level(abs, t) { return abs <= t.ok ? 'ok' : abs <= t.warn ? 'warn' : 'bad'; }

const DRILLS = {
  posture: {
    title: '벽 힙 힌지 드릴',
    desc: '벽에서 20cm 떨어져 서서 엉덩이를 벽 쪽으로 밀며 상체를 숙입니다(힙 힌지). 이 자세에서 하프 스윙 10회. 상체가 일어나면 엉덩이가 벽에서 떨어집니다.',
    reps: '10회 × 3세트'
  },
  head: {
    title: '정수리 벽 고정 하프 스윙',
    desc: '정수리를 벽(또는 문틀)에 살짝 대고 어드레스. 백스윙 톱과 임팩트까지 정수리가 벽에서 떨어지지 않게 하프 스윙 10회.',
    reps: '10회 × 3세트'
  },
  sway: {
    title: '오른발 체중 유지 드릴',
    desc: '오른발 등 위에 동전을 올려 두고 백스윙. 동전이 떨어지지 않을 만큼만 체중을 오른쪽 안쪽에 둡니다.',
    reps: '10회 × 3세트'
  },
  knee: {
    title: '무릎 각도 유지 하프 스윙',
    desc: '의자 등받이에 엉덩이를 살짝 대고 어드레스 후, 임팩트까지 무릎 높이가 그대로인지 확인하며 하프 스윙. 발뒤꿈치가 들리면 무릎이 펴진 것입니다.',
    reps: '10회 × 3세트'
  },
  overtop: {
    title: '수건 겨드랑이 드릴',
    desc: '오른쪽 겨드랑이에 수건을 끼우고 백스윙 → 다운스윙. 수건이 떨어지지 않게 안쪽에서 손이 내려오는 감각을 만듭니다.',
    reps: '10회 × 3세트'
  },
  turn: {
    title: '어깨 90° 턴 드릴',
    desc: '클럽을 가슴에 가로로 안고 어깨만 90° 돌립니다. 오른 어깨가 오른발 뒤쪽까지 가는지 확인하고, 힙은 45°만 따라 돌게 합니다.',
    reps: '15회 × 3세트'
  },
  balance: {
    title: '피니시 5초 버티기',
    desc: '풀 스윙 후 피니시 자세로 5초 버팁니다. 흔들리지 않으면 하체·코어가 일을 다 한 것입니다.',
    reps: '5회'
  },
  tempo: {
    title: '3-1 템포 드릴',
    desc: '"하나-둘-셋" 세며 백스윙, "하나"에 다운스윙. 급한 다운스윙으로 자세가 무너지는 것을 막습니다.',
    reps: '10회'
  }
};

const CARE = {
  base: {
    title: '하체 안정성 체크',
    text: '임팩트에서 무릎이 펴지며 상체가 들리면 하체가 버티지 못한 것입니다. 발바닥(특히 뒤꿈치)이 들리지 않게, 체중은 발 중앙에 두고 스윙하세요.'
  },
  achilles: {
    title: '발목·아킬레스 부담 줄이기',
    text: '뒤꿈치를 크게 들거나 오른발을 까치발로 밀어 차는 동작은 발목 힘줄에 부담이 큽니다. 뒤꿈치를 바닥에 붙인 채 힙 회전으로 파워를 만드는 연습을 권합니다. 통증이 있으면 스윙을 멈추고 쉬세요.'
  }
};

/**
 * phases: { address, top, impact, finish } 각각 { summary }
 * view: '후면' | '정면'
 * care: 하체 보호 모드 on/off
 */
export function buildAnalysis({ phases = {}, view = '후면', care = false } = {}) {
  const A = phases.address && phases.address.summary;
  const out = {
    ready: false, score: null, verdict: '', rows: [], good: [], fix: [],
    drills: [], care: [], notes: [], impact: null
  };
  if (care) out.care.push(CARE.base, CARE.achilles);
  else out.care.push(CARE.base);

  if (!A) {
    out.verdict = '어드레스 구간을 먼저 지정하면 수치 비교가 시작됩니다.';
    return out;
  }
  const impact = phases.impact && phases.impact.summary;
  const top = phases.top && phases.top.summary;
  const finish = phases.finish && phases.finish.summary;

  if (!impact && !top && !finish) {
    out.verdict = '어드레스 기준이 잡혔습니다. 백스윙 톱·임팩트도 지정해 보세요.';
    out.good.push(`어드레스 척추 기울기 ${n1(Math.abs(A.spine))}°, 어깨 기울기 ${n1(A.shoulder)}° 를 기준으로 잡았습니다.`);
    return out;
  }
  out.ready = true;

  let penalty = 0;
  const add = (arr, v) => arr.push(v);

  /* ---- 임팩트: 얼리 익스텐션 / 머리 고정 / 하체 ---- */
  if (impact) {
    const m = compare(A, impact);
    out.impact = m;
    out.rows.push(
      { label: '척추 기울기', from: `${n1(Math.abs(A.spine))}°`, to: `${n1(Math.abs(impact.spine))}°`, delta: `${f1(m.leanDelta)}°`, level: level(Math.abs(m.leanDelta), TH.lean), hint: m.leanDelta < 0 ? '더 일어섬' : '더 숙여짐' },
      { label: '머리 높이', from: '기준', to: `${f1(m.headUp)}%`, delta: `${f1(m.headUp)}%`, level: level(Math.abs(m.headUp), TH.headUp), hint: m.headUp > 0 ? '들림' : '내려감' },
      { label: '머리 좌우', from: '기준', to: `${f1(m.headSide)}%`, delta: `${f1(m.headSide)}%`, level: level(Math.abs(m.headSide), TH.headSide), hint: m.headSide > 0 ? '오른쪽' : '왼쪽' },
      { label: '어깨 기울기', from: `${n1(A.shoulder)}°`, to: `${n1(impact.shoulder)}°`, delta: Math.abs(m.shoulderDelta) > 60 ? '—' : `${f1(m.shoulderDelta)}°`, level: Math.abs(m.shoulderDelta) > 60 ? 'warn' : level(Math.abs(m.shoulderDelta), TH.shoulder), hint: Math.abs(m.shoulderDelta) > 60 ? '회전으로 판단 어려움' : '' },
      { label: '골반 기울기', from: `${n1(A.pelvis)}°`, to: `${n1(impact.pelvis)}°`, delta: Math.abs(m.pelvisDelta) > 60 ? '—' : `${f1(m.pelvisDelta)}°`, level: Math.abs(m.pelvisDelta) > 60 ? 'warn' : level(Math.abs(m.pelvisDelta), TH.pelvis), hint: Math.abs(m.pelvisDelta) > 60 ? '회전으로 판단 어려움' : '' },
      { label: '무릎 각도(좌/우)', from: `${n1(A.kneeL)}°/${n1(A.kneeR)}°`, to: `${n1(impact.kneeL)}°/${n1(impact.kneeR)}°`, delta: `${f1(m.kneeLDelta)}°/${f1(m.kneeRDelta)}°`, level: level(Math.max(Math.abs(m.kneeLDelta), Math.abs(m.kneeRDelta)), TH.knee), hint: (m.kneeLDelta + m.kneeRDelta) > 0 ? '펴짐' : '유지' }
    );

    // 척추각 유지 (얼리 익스텐션)
    const lv = level(Math.abs(m.leanDelta), TH.lean);
    if (lv === 'ok') {
      add(out.good, `어드레스에서 잡은 척추 기울기를 임팩트까지 ${n1(Math.abs(m.leanDelta))}° 차이로 유지했습니다. 상체가 일어나지 않고 공을 눌러 치는 형태입니다.`);
    } else if (lv === 'warn') {
      add(out.fix, `임팩트에서 상체가 ${n1(Math.abs(m.leanDelta))}° 일어납니다(척추 기울기 ${n1(Math.abs(A.spine))}° → ${n1(Math.abs(impact.spine))}°). 조금씩 허리가 펴지는 '얼리 익스텐션' 초기 신호입니다.`);
    } else {
      add(out.fix, `임팩트에서 척추 기울기가 ${n1(Math.abs(m.leanDelta))}° 풀리며 상체가 크게 일어납니다. 엉덩이가 공 쪽으로 나오면서 허리가 펴지는 전형적인 얼리 익스텐션(배치기) 형태입니다.`);
    }
    if (lv !== 'ok') { out.drills.push(DRILLS.posture, DRILLS.knee); penalty += lv === 'warn' ? 8 : 16; }

    // 머리 높이
    const hl = level(Math.abs(m.headUp), TH.headUp);
    if (hl === 'ok') {
      add(out.good, `머리 높이 변화가 ${n1(Math.abs(m.headUp))}%로 거의 없습니다. 스윙 축이 안정적입니다.`);
    } else if (hl === 'warn') {
      add(out.fix, `임팩트에서 머리가 몸통 길이의 ${n1(Math.abs(m.headUp))}%만큼 ${m.headUp > 0 ? '올라갑니다' : '내려갑니다'}. 백스윙 톱에서 임팩트로 오며 머리가 미세하게 움직이는 정도는 괜찮지만, 조금 더 붙잡아 두면 미스가 줄어듭니다.`);
      penalty += 6;
    } else if (m.headUp > 0) {
      add(out.fix, `임팩트에서 머리가 몸통 길이의 ${n1(Math.abs(m.headUp))}%만큼 위로 들립니다. 머리가 들리면 어깨가 열려 페이스가 열리거나 뒤땅·탑볼이 나기 쉽습니다.`);
      penalty += 12;
      out.drills.push(DRILLS.head);
    } else {
      add(out.fix, `임팩트에서 머리가 몸통 길이의 ${n1(Math.abs(m.headUp))}%만큼 아래로 내려갑니다. 볼을 보려고 고개를 숙이거나 상체가 무너진 형태입니다.`);
      penalty += 10;
      out.drills.push(DRILLS.head);
    }

    // 머리 좌우(스웨이)
    const sl = level(Math.abs(m.headSide), TH.headSide);
    if (sl !== 'ok') {
      add(out.fix, `머리가 임팩트에서 몸통 길이의 ${n1(Math.abs(m.headSide))}%만큼 ${m.headSide > 0 ? '오른쪽' : '왼쪽'}으로 쏠렸습니다. 체중 이동이 머리까지 끌고 가는 '스웨이' 경향입니다.`);
      out.drills.push(DRILLS.sway);
      penalty += sl === 'warn' ? 6 : 11;
    } else if (impact) {
      add(out.good, `머리의 좌우 이동이 ${n1(Math.abs(m.headSide))}%로 안정적입니다. 회전축이 고정되어 있습니다.`);
    }

    // 하체(무릎) 안정
    const kl = level(Math.max(Math.abs(m.kneeLDelta), Math.abs(m.kneeRDelta)), TH.knee);
    if (kl === 'bad') {
      add(out.fix, `임팩트에서 무릎이 최대 ${n1(Math.max(Math.abs(m.kneeLDelta), Math.abs(m.kneeRDelta)))}° 펴집니다. 하체가 밀어 올리며 상체가 같이 일어나는 패턴입니다.`);
      out.drills.push(DRILLS.knee);
      penalty += 8;
    } else if (kl === 'warn') {
      add(out.fix, `무릎 각도가 ${n1(Math.max(Math.abs(m.kneeLDelta), Math.abs(m.kneeRDelta)))}° 바뀝니다. 임팩트까지 살짝만 더 버텨 보세요.`);
      penalty += 4;
    }
  }

  /* ---- 백스윙 톱: 축 유지 / 어깨 회전 ---- */
  if (top) {
    const t = compare(A, top);
    // 야간·원거리 영상에서 톱 자세(두 손이 머리 위)의 머리 좌표가 튀는 경우가 있어,
    // 몸통 길이의 30%/55% 를 넘는 이동은 '수치'로 단정하지 않고 판단 불가로 표시한다.
    const wildTop = Math.abs(t.headUp) > 30 || Math.abs(t.headSide) > 55;
    out.rows.push(
      wildTop
        ? { label: '톱에서 머리 높이', from: '기준', to: '—', delta: '—', level: 'warn', hint: '판단 어려움' }
        : { label: '톱에서 머리 높이', from: '기준', to: `${f1(t.headUp)}%`, delta: `${f1(t.headUp)}%`, level: level(Math.abs(t.headUp), TH.headUp) },
      wildTop
        ? { label: '톱에서 머리 좌우', from: '기준', to: '—', delta: '—', level: 'warn', hint: '판단 어려움' }
        : { label: '톱에서 머리 좌우', from: '기준', to: `${f1(t.headSide)}%`, delta: `${f1(t.headSide)}%`, level: level(Math.abs(t.headSide), TH.headSide) },
      { label: '톱에서 척추 기울기', from: `${n1(Math.abs(A.spine))}°`, to: `${n1(Math.abs(top.spine))}°`, delta: `${f1(t.leanDelta)}°`, level: level(Math.abs(t.leanDelta), TH.lean) }
    );
    if (wildTop) {
      out.notes.push('톱 프레임에서 머리 위치를 안정적으로 읽지 못해 머리 관련 수치는 표시하지 않았습니다(야간·원거리 촬영에서 흔합니다). 톱 구간을 조금 옮겨 다시 캡처하면 정확해집니다.');
    }
    if (!wildTop && level(Math.abs(t.headUp), TH.headUp) === 'bad') {
      add(out.fix, `백스윙 톱에서 머리가 ${n1(Math.abs(t.headUp))}% 올라갑니다. 톱에서 상체가 일어나면 다운스윙 때 머리를 다시 내려야 해 타이밍이 흔들립니다.`);
      out.drills.push(DRILLS.head);
      penalty += 8;
    }
    if (!wildTop && level(Math.abs(t.headSide), TH.headSide) === 'bad') {
      add(out.fix, `톱에서 머리가 ${n1(Math.abs(t.headSide))}% ${t.headSide > 0 ? '오른쪽' : '왼쪽'}으로 이동합니다. 오른발 안쪽에 체중을 남겨 두는 감각이 필요합니다.`);
      out.drills.push(DRILLS.sway);
      penalty += 6;
    }
  }

  /* ---- 피니시: 밸런스 / 회전 ---- */
  if (finish) {
    const f = compare(A, finish);
    out.rows.push(
      { label: '피니시 어깨 폭 비율', from: '100%', to: `${Math.min(999, Math.round(f.shWidthRatio * 100))}%`, delta: `${Math.min(999, Math.round((f.shWidthRatio - 1) * 100))}%`, level: (f.shWidthRatio < 0.2 || f.shWidthRatio > 1.3) ? 'warn' : f.shWidthRatio < 0.85 ? 'ok' : 'warn', hint: (f.shWidthRatio < 0.2 || f.shWidthRatio > 1.3) ? '판단 어려움' : f.shWidthRatio < 0.85 ? '타깃 쪽으로 회전' : '회전 부족' },
      { label: '피니시 머리 위치', from: '기준', to: `${f1(f.headOverAnkle)}%`, delta: `${f1(f.headOverAnkle)}%`, level: Math.abs(f.headOverAnkle) < 25 ? 'ok' : 'warn' }
    );
    if (f.shWidthRatio < 0.2 || f.shWidthRatio > 1.3) {
      add(out.fix, '피니시 자세의 어깨 폭이 어드레스와 크게 달라 회전량을 판단하기 어렵습니다. 피니시 프레임을 다시 캡처해 주세요.');
    } else if (f.shWidthRatio >= 0.85) {
      add(out.fix, `피니시에서 어깨가 타깃을 향해 충분히 돌지 않았습니다(어깨 폭 ${Math.round(f.shWidthRatio * 100)}%). 피니시까지 몸을 다 돌리면 방향성이 좋아집니다.`);
      out.drills.push(DRILLS.turn, DRILLS.balance);
      penalty += 6;
    } else {
      add(out.good, `피니시에서 어깨가 타깃 쪽으로 잘 돌아갔습니다(어깨 폭 ${Math.round(f.shWidthRatio * 100)}%). 스윙이 끝까지 진행된 형태입니다.`);
    }
  }

  /* ---- 신뢰도 가드: 구간이 스윙 자세가 아니면 단정하지 않음 ---- */
  if (impact) {
    const m = out.impact;
    const absurd =
      Math.abs(m.headUp) > 30 || Math.abs(m.headSide) > 30 ||
      Math.abs(m.leanDelta) > 25;
    if (absurd) {
      out.unreliable = true;
      out.good = [];
      out.fix = [];
      out.drills = [];
      out.score = null;
      out.verdict = '이 구간에서 몸을 스윙 자세로 읽지 못했습니다. 어드레스와 임팩트를 스윙 동작 프레임으로 다시 캡처해 주세요.';
      out.notes.unshift('수치가 비현실적으로 크게 나와(예: 머리 30% 이상 이동) 진단 문구를 표시하지 않았습니다. 구간을 다시 잡으면 정상 분석됩니다.');
    }
  }

  /* ---- 보기별 한계 안내 ---- */
  if (view === '정면') {
    out.notes.push('정면 촬영은 앞뒤 기울기(척추각·얼리 익스텐션)를 정확히 볼 수 없습니다. 그 항목은 참고만 하고, 후면(타깃 방향) 촬영으로 한 번 더 확인해 보세요.');
  } else {
    out.notes.push('후면(타깃 방향) 촬영은 좌우 움직임과 척추 기울기를 보기 좋습니다. 어깨 회전량은 2D 추정이라 실제보다 작게 보일 수 있습니다.');
  }

  // 중복 드릴 제거
  const seen = new Set();
  out.drills = out.drills.filter(d => (seen.has(d.title) ? false : (seen.add(d.title), true)));
  out.good = [...new Set(out.good)];
  out.fix = [...new Set(out.fix)];

  out.score = out.unreliable ? null : clamp(Math.round(100 - penalty), 35, 98);
  if (!out.unreliable) {
    out.verdict =
      out.score >= 88 ? '매우 안정적입니다. 이 감각을 유지하세요.' :
      out.score >= 75 ? '전체적으로 좋습니다. 아래 교정 포인트 1~2개만 다듬으면 됩니다.' :
      out.score >= 60 ? '기본 축은 잡혀 있습니다. 교정 포인트를 하나씩 연습해 보세요.' :
      '몸통 축이 흔들리는 편입니다. 어드레스 자세와 하체 고정부터 연습해 보세요.';
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* 그래프용 요약 — 항목별 게이지와 4구간 추이                              */
/* ------------------------------------------------------------------ */
/** 허용 범위(정상/주의/교정)가 있는 게이지 정의. 순서 = 화면 표시 순서 */
export const GAUGE_DEFS = [
  { key: 'leanDelta', label: '척추 기울기', unit: '°', th: TH.lean },
  { key: 'headUp', label: '머리 상하', unit: '%', th: TH.headUp },
  { key: 'headSide', label: '머리 좌우', unit: '%', th: TH.headSide },
  { key: 'shoulderDelta', label: '어깨 기울기', unit: '°', th: TH.shoulder },
  { key: 'pelvisDelta', label: '골반 기울기', unit: '°', th: TH.pelvis },
  { key: 'knee', label: '무릎 펴짐', unit: '°', th: TH.knee }
];

/**
 * 어드레스 대비 임팩트 변화 → 게이지 행.
 * 각 행: { key, label, unit, value, ok, warn, max, level, unknown }
 *   level: 'ok' | 'warn' | 'bad'  ·  max: 게이지 축의 끝(이 값 이상은 끝에 붙는다)
 */
export function gaugeRows(phases = {}) {
  const A = phases.address && phases.address.summary;
  const C = phases.impact && phases.impact.summary;
  if (!A || !C) return [];
  const m = compare(A, C);
  if (!m) return [];
  const values = {
    leanDelta: m.leanDelta,
    headUp: m.headUp,
    headSide: m.headSide,
    shoulderDelta: m.shoulderDelta,
    pelvisDelta: m.pelvisDelta,
    knee: Math.max(Math.abs(m.kneeLDelta), Math.abs(m.kneeRDelta))
  };
  return GAUGE_DEFS.map(def => {
    let value = values[def.key];
    // 2D 추정에서 회전이 크면 기울기 변화는 판단할 수 없음(표와 같은 규칙)
    const unknown = (def.key === 'shoulderDelta' || def.key === 'pelvisDelta') && Math.abs(value) > 60;
    if (unknown) value = 0;
    const lv = unknown ? 'warn' : level(Math.abs(value), def.th);
    return {
      key: def.key, label: def.label, unit: def.unit, value,
      ok: def.th.ok, warn: def.th.warn,
      max: Math.round(def.th.warn * 1.9 * 10) / 10,
      level: lv, unknown: !!unknown
    };
  });
}

/**
 * 4구간(어드레스 → 톱 → 임팩트 → 피니시) 추이.
 * 각 점: { key, name, t, spine(°), headUp(% of torso), ready }
 */
export function trendSeries(phases = {}) {
  const A = phases.address && phases.address.summary;
  const names = { address: '어드레스', top: '톱', impact: '임팩트', finish: '피니시' };
  return ['address', 'top', 'impact', 'finish'].map(key => {
    const ph = phases[key];
    const s = ph && ph.summary;
    if (!s) return null;
    return {
      key, name: names[key],
      t: typeof ph.t === 'number' ? ph.t : null,
      spine: Math.abs(s.spine),
      headUp: A ? (A.head.y - s.head.y) / Math.max(A.torso, 1e-4) * 100 : 0,
      ready: true
    };
  }).filter(Boolean);
}

/** 스윙 궤적 통계 (손목 경로). points: [{x,y}] 정규화, address 기준 요약 */
export function trajectoryStats(points, A) {
  if (!points || points.length < 3 || !A) return null;
  const ys = points.map(p => p.y), xs = points.map(p => p.x);
  const top = points[ys.indexOf(Math.min(...ys))];
  const width = (Math.max(...xs) - Math.min(...xs)) / A.torso * 100;
  const height = (Math.max(...ys) - Math.min(...ys)) / A.torso * 100;
  return {
    width: Math.round(width), height: Math.round(height),
    topX: (top.x - A.sh.x) / A.torso * 100,
    topY: (A.sh.y - top.y) / A.torso * 100,
    count: points.length
  };
}

/* ------------------------------------------------------------------ */
/* 스윙 구간 자동 탐지                                                  */
/*   입력: 손목 시계열 샘플 [{ t, wx, wy }] (x/y 0~1 정규화, y는 아래로) */
/*   1단계에서 성긴 샘플로 후보를 잡고, 2단계에서 잘라 낸 구간을         */
/*   같은 함수(pick*)로 다시 판정하는 식으로 쓴다. 순수 함수라 테스트 가능 */
/* ------------------------------------------------------------------ */
const num = v => typeof v === 'number' && Number.isFinite(v);
const SAMPLE_GAP = 0.005; // 같은 프레임을 두 번 세지 않기 위한 최소 간격

/** 시계열 정리: 시간 오름차순·중복 제거·영상 길이로 클램프 */
function tidySeries(samples, duration = null) {
  const arr = (Array.isArray(samples) ? samples : [])
    .filter(s => s && num(s.t) && num(s.wy))
    .map(s => ({ ...s, wx: num(s.wx) ? s.wx : 0 }))
    .sort((a, b) => a.t - b.t);
  const out = [];
  for (const s of arr) {
    const t = duration ? clamp(s.t, 0, duration) : s.t;
    const prev = out[out.length - 1];
    if (prev && t - prev.t < SAMPLE_GAP) continue;
    out.push({ ...s, t });
  }
  return out;
}

/** 이동 평균(경계에서는 줄어든 창). 잡음이 큰 프레임 단위 좌표를 부드럽게 */
function movingAvg(values, radius = 1) {
  return values.map((_, i) => {
    let sum = 0, n = 0;
    for (let j = i - radius; j <= i + radius; j++) {
      if (j >= 0 && j < values.length) { sum += values[j]; n++; }
    }
    return sum / Math.max(n, 1);
  });
}

/** 연속 샘플 사이의 손목 이동 속도(영상 높이 1 기준 단위/초). 첫 샘플은 0 */
export function wristSpeeds(samples) {
  const S = Array.isArray(samples) ? samples : [];
  const out = S.map(() => 0);
  for (let i = 1; i < S.length; i++) {
    const dt = S[i].t - S[i - 1].t;
    if (!(dt > 0)) continue;
    const dx = (num(S[i].wx) ? S[i].wx : S[i - 1].wx) - S[i - 1].wx;
    const dy = S[i].wy - S[i - 1].wy;
    out[i] = Math.hypot(dx, dy) / dt;
  }
  return out;
}

function seriesInfo(samples, duration = null) {
  const S = tidySeries(samples, duration);
  const v = movingAvg(wristSpeeds(S), 1);
  const peak = S.length ? Math.max(...v) : 0;
  return { S, v, peak };
}

/** 손목이 아래로(내려가는 방향) 움직이는 속도. + = 다운스윙 */
function downVelocities(S) {
  const vy = S.map((s, i) => {
    if (!i) return 0;
    const dt = s.t - S[i - 1].t;
    return dt > 0 ? (s.wy - S[i - 1].wy) / dt : 0;
  });
  return movingAvg(vy, 1);
}

/**
 * 어드레스: 백스윙이 본격적으로 시작되기 직전, 가장 오래 안정적으로 멈춰 있던 프레임.
 * 첫 프레임을 무조건 쓰지 않는다(영상 앞부분에 준비 동작·걸음이 섞여도 OK).
 * minWy: 이 높이(y)보다 위로 올라간 프레임은 후보에서 뺀다 — 슬로우모션에서
 *        백스윙 톱 근처의 '멈춘 듯한 구간'을 어드레스로 착각하지 않게 한다.
 */
export function pickAddressFrame(samples, { endT = Infinity, quietWindow = 0.18, minWy = -Infinity } = {}) {
  const { S, v, peak } = seriesInfo(samples);
  const list = S.filter(s => s.t <= endT + 1e-6);
  if (list.length < 2) return null;
  const vv = v.slice(0, list.length);
  // 각 프레임 주변(±quietWindow초)의 평균 속도 = 그 시점이 얼마나 조용했는지
  const local = list.map(s => {
    let sum = 0, n = 0;
    for (let j = 0; j < list.length; j++) {
      if (Math.abs(list[j].t - s.t) <= quietWindow) { sum += vv[j]; n++; }
    }
    return sum / Math.max(n, 1);
  });
  const yMin = Math.min(...list.map(s => s.wy)), yMax = Math.max(...list.map(s => s.wy));
  const gate = Number.isFinite(minWy) ? minWy : yMin + (yMax - yMin) * 0.35;
  let pool = list.map((s, i) => i).filter(i => list[i].wy >= gate);
  if (!pool.length) pool = list.map((s, i) => i); // 게이트에 걸리는 프레임이 없으면 전체에서
  let calmest = pool[0];
  for (const i of pool) if (local[i] < local[calmest]) calmest = i;
  const minLocal = local[calmest];
  // 비슷하게 조용한 프레임 중 백스윙에 가장 가까운(늦은) 것을 고른다
  let chosen = calmest;
  for (let k = pool.length - 1; k >= 0; k--) {
    const i = pool[k];
    if (local[i] <= minLocal * 1.25 + 0.02) { chosen = i; break; }
  }
  // 백스윙이 본격적으로 시작되는 시점 = 손이 어드레스 높이에서 눈에 띄게 올라간 첫 프레임
  const minY = yMin;
  const riseTo = list[chosen].wy - (list[chosen].wy - minY) * 0.15;
  let motionStartT = list[list.length - 1].t;
  for (let i = chosen + 1; i < list.length; i++) {
    if (list[i].wy <= riseTo) { motionStartT = list[i].t; break; }
  }
  return {
    i: chosen, t: list[chosen].t, sample: list[chosen],
    motionStartT,   // 백스윙이 시작되는 시점
    peak, quiet: minLocal
  };
}

/** 백스윙 톱: 주어진 구간에서 손목이 가장 높은(y 최소) = 상승 후 방향 전환점 */
export function pickTopFrame(samples, { afterT = -Infinity, beforeT = Infinity } = {}) {
  const S = tidySeries(samples).filter(s => s.t >= afterT - 1e-6 && s.t <= beforeT + 1e-6);
  if (!S.length) return null;
  const y = movingAvg(S.map(s => s.wy), 1);
  let best = 0;
  for (let i = 1; i < S.length; i++) if (y[i] < y[best] - 1e-6) best = i;
  return { i: best, t: S[best].t, sample: S[best] };
}

/**
 * 임팩트: 손목이 가장 낮은 지점(wy 극댓값) 근처이면서 전체 이동 속도가 높은 프레임.
 *
 * 실제 골프 스윙에서 수직 하강 속도(vy)는 다운스윙 중간(하프웨이 다운)에서 최대가 되고,
 * 임팩트는 손이 가장 낮게 내려온 지점 부근(전체 속도는 여전히 높음)이다.
 * 그래서 vy 최대만 보면 임팩트가 다운스윙 중간으로 잡힌다 → 최저점 + 전체 속도를 함께 본다.
 */
export function pickImpactFrame(samples, { afterT = -Infinity, beforeT = Infinity, bottomBand = 0.15 } = {}) {
  const S = tidySeries(samples).filter(s => s.t >= afterT - 1e-6 && s.t <= beforeT + 1e-6);
  if (!S.length) return null;
  if (S.length === 1) return { i: 0, t: S[0].t, sample: S[0] };
  const ys = movingAvg(S.map(s => s.wy), 1);
  const v = movingAvg(wristSpeeds(S), 1);       // 전체 손목 이동 속도(수평·수직 모두)
  const yLow = Math.max(...ys), yHigh = Math.min(...ys);
  const span = Math.max(yLow - yHigh, 1e-6);
  const vmax = Math.max(...v, 0);
  if (!(vmax > 0.02)) {
    const i = ys.indexOf(yLow);
    return { i, t: S[i].t, sample: S[i], fallback: true };
  }
  const band = Math.max(0.004, span * bottomBand);   // 손목이 최저점 근처인 프레임만
  let best = -1, bestScore = -Infinity;
  for (let i = 0; i < S.length; i++) {
    if (ys[i] < yLow - band) continue;
    const depth = (ys[i] - (yLow - band)) / band;   // 1 = 가장 낮은 지점
    // 최저점에 가까울수록(70%) + 그 지점에서 아직 빠를수록(30%) — 낮은 채로 지나가는
    // 임팩트 순간을 고르고, 바닥이 평평하게 몇 프레임 이어지면 빠른 쪽을 남긴다.
    const score = 0.7 * depth + 0.3 * (v[i] / vmax);
    if (score > bestScore + 1e-9) { bestScore = score; best = i; }
  }
  if (best < 0) best = ys.indexOf(yLow);
  return {
    i: best, t: S[best].t, sample: S[best],
    lowNorm: (ys[best] - (yLow - band)) / band,
    speed: v[best], peakSpeed: vmax
  };
}

/**
 * 피니시: 임팩트 뒤 팔로우스루가 끝나고 자세가 안정되는 프레임.
 *
 * 손목 '속도'만 보면 클럽을 내려 서 있는 자세가 더 조용하게 보인다(실제 야간 영상에서
 * 손목 y가 0.56~0.62로 흔들려 피니시와 정지 자세가 비슷했다). 그래서
 * (1) 손이 가장 높이 올라간(피니시 자세) 프레임을 먼저 보고 (2) 비슷한 높이 중
 * 가장 이른 프레임을 고른다. 호출 쪽이 임팩트 +0.45~1.6초로 구간을 좁혀 주면
 * 팔로우스루 중간이 아니라 피니시 정지 자세에 떨어진다.
 */
export function pickFinishFrame(samples, { afterT = -Infinity, beforeT = Infinity, stableWindow = 0.35, peakSpeed = null } = {}) {
  const S = tidySeries(samples).filter(s => s.t >= afterT - 1e-6 && s.t <= beforeT + 1e-6);
  if (!S.length) return null;
  if (S.length === 1) return { i: 0, t: S[0].t, sample: S[0], steady: true };
  const v = movingAvg(wristSpeeds(S), 1);
  const ys = S.map(s => s.wy);
  const smY = movingAvg(ys, 1);
  const vmax = Math.max(...v, 1e-6);
  // 기준 속도는 '전체 스윙의 최고 속도'를 우선 쓴다. 구간 안 최고 속도만 쓰면
  // 손목 흔들림(야간 원거리 촬영에서 0.1~0.15)이 '아직 움직이는 중'으로 보인다.
  const ref = num(peakSpeed) && peakSpeed > 0 ? Math.max(peakSpeed, vmax) : vmax;
  const thr = Math.max(ref * 0.2, 0.03);             // 이보다 느리면 '멈춘 것'으로 본다
  const quietAfter = i => {
    let sum = 0, n = 0;
    for (let j = i + 1; j < S.length; j++) {
      if (S[j].t - S[i].t > stableWindow) break;
      sum += v[j]; n++;
    }
    return n ? sum / n : Infinity;
  };
  // 손이 높고, 그 뒤로 잠긠 움직임이 잦아든(피니시 자세로 버티는) 프레임 중 가장 높은 자세.
  // 팔로우스루 중간에도 손은 높지만 속도가 빨라 앞의 조건에서 걸러진다.
  let best = -1;
  for (let i = 0; i < S.length; i++) {
    if (quietAfter(i) > thr) continue;
    if (best < 0 || smY[i] < smY[best] - 1e-6) best = i;
  }
  if (best < 0) {
    // 잠기지 않는 영상(끝까지 관성으로 돌아가는 스윙)은 가장 높은 점만 본다
    best = 0;
    for (let i = 1; i < S.length; i++) if (smY[i] < smY[best] - 1e-9) best = i;
    return { i: best, t: S[best].t, sample: S[best], steady: false };
  }
  return { i: best, t: S[best].t, sample: S[best], steady: true };
}

const nearestSample = (S, t) => {
  let best = S[0];
  for (const s of S) if (Math.abs(s.t - t) < Math.abs(best.t - t)) best = s;
  return best;
};

/** 각 프레임 주변(±window초)의 손목 높이 폭 = 그 순간 동작의 크기. 웨글·빈스윙 구분용 */
export function localSpan(S, ys, window = 0.6) {
  const out = new Array(S.length).fill(0);
  for (let i = 0; i < S.length; i++) {
    let lo = Infinity, hi = -Infinity;
    for (let j = 0; j < S.length; j++) {
      if (Math.abs(S[j].t - S[i].t) > window) continue;
      const y = ys[j];
      if (y < lo) lo = y;
      if (y > hi) hi = y;
    }
    out[i] = hi > lo ? hi - lo : 0;
  }
  return out;
}

/**
 * idx(다운스윙) 직전의 백스윙 톱 = 손이 올라가다가(vy<0) 내려가기 시작(vy>0)한 마지막 전환점.
 * 최고점(최소 y)만 찾으면 느린 추적 드리프트에 끌려 몇 초 전으로 갈 수 있어, 방향 전환을 쓴다.
 * 전환점을 못 찾으면 maxBack초 안의 최고점으로 대체한다.
 */
export function pickTopIndexBefore(sm, idx, { span = 0, maxBack = 4, S = null } = {}) {
  const tol = Math.max(0.004, span * 0.03);
  const tOf = i => (S ? S[i].t : i);
  const tIdx = tOf(idx);
  let cross = -1;
  for (let i = idx; i > 0; i--) {
    if (tIdx - tOf(i) > maxBack) break;
    if (sm[i] - sm[i - 1] > tol) { cross = i - 1; break; }
  }
  if (cross >= 0) return cross;
  let lo = 0;
  if (S) { lo = idx; while (lo > 0 && tIdx - tOf(lo - 1) <= maxBack) lo--; }
  let best = lo;
  for (let i = lo; i <= idx; i++) if (sm[i] < sm[best]) best = i;
  return best;
}

/**
 * 발이 땅에 붙어 있는지(= 스윙인지, 걷기·정리 동작인지) 0~1 점수.
 * 발목(없으면 골반) 중심 x가 창 안에서 거의 움직이지 않으면 1에 가깝다.
 * ax/hx가 없는 시계열(테스트·구버전 샘플)은 판단하지 않고 중립값 1을 준다.
 */
function stanceStability(S, i0, i1) {
  let has = false, lo = Infinity, hi = -Infinity, hipOnly = true;
  for (let j = Math.max(0, i0); j <= Math.min(S.length - 1, i1); j++) {
    const s = S[j];
    const v = num(s.ax) ? s.ax : (num(s.hx) ? s.hx : null);
    if (v == null) continue;
    if (num(s.ax)) hipOnly = false;
    has = true;
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  if (!has) return 1;
  const tol = hipOnly ? 0.06 : 0.03;
  const span = hi - lo;
  return 1 / (1 + (span / tol) ** 2);
}

/**
 * 백스윙 톱 후보(손이 올라갔다가 내려오는 전환점)를 모두 찾아 점수를 매긴다.
 *
 * 실제 스윙은 (1) 손이 천천히 올라가 톱에서 방향을 바꾸고 (2) 그보다 짧은 시간에 빠르게
 * 내려오며 (3) 그동안 두 발이 땅에 붙어 있다. 반면 영상 끝의 걷기·정리 동작은 손이 크게
 * 왕복해도 템포가 대칭이고 발이 계속 움직인다. 그래서 '손목이 가장 빨리 내려간 지점'만
 * 보지 않고 이 세 가지 형태를 함께 점수화한다(야간 원거리 촬영에서 걷기를 스윙으로
 * 착각하던 문제의 원인).
 *
 * 반환: [{ i, t, lowIdx, hiIdx, ampUp, ampDown, upDur, downDur, stance, tempo, score }]
 */
export function swingCandidates(samples, { backWindow = 1.6, fallWindow = 1.2 } = {}) {
  const S = tidySeries(samples);
  if (S.length < 5) return [];
  const sm = movingAvg(S.map(s => s.wy), 1);
  const idxAt = t => {
    let lo = 0, hi = S.length - 1;
    while (lo < hi) { const m = (lo + hi) >> 1; if (S[m].t < t) lo = m + 1; else hi = m; }
    return lo;
  };
  const out = [];
  for (let i = 0; i < S.length; i++) {
    const t = S[i].t;
    const iB = idxAt(t - backWindow), iF = idxAt(t + fallWindow);
    let lowIdx = iB;
    for (let j = iB; j <= i; j++) if (sm[j] > sm[lowIdx]) lowIdx = j;   // 백스윙 시작(손이 가장 낮던 곳)
    let hiIdx = i;
    for (let j = i; j <= iF; j++) if (sm[j] > sm[hiIdx]) hiIdx = j;     // 다운스윙 끝(손이 다시 내려온 곳)
    const ampUp = sm[lowIdx] - sm[i];      // 백스윙 상승 폭
    const ampDown = sm[hiIdx] - sm[i];     // 다운스윙 하강 폭
    const upDur = t - S[lowIdx].t;
    const downDur = S[hiIdx].t - t;
    if (!(ampUp > 0.025 && ampDown > 0.03)) continue;
    const stance = stanceStability(S, idxAt(t - 1.0), idxAt(S[hiIdx].t + 0.6));
    // 백스윙이 다운스윙보다 길어야 한다(골프 스윙 템포). 4배를 넘는 이득은 주지 않는다.
    const tempo = clamp(upDur / Math.max(downDur, 0.12), 1, 4) / 4;
    const score = ampUp * ampDown * tempo * stance;
    out.push({ i, t, lowIdx, hiIdx: Math.min(hiIdx, iF), ampUp, ampDown, upDur, downDur, stance, tempo, score });
  }
  return out;
}

/**
 * 1단계 샘플(영상 전체 훑기)로 4구간 후보 시점과 2단계 정밀 탐색 구간을 계산.
 * 반환: { ok, reason?, motion, phases: { address|top|impact|finish: { t, sample } }, windows }
 */
export function detectSwing(samples, { duration = null } = {}) {
  const { S, v, peak } = seriesInfo(samples, duration);
  if (S.length < 5) return { ok: false, reason: 'too-few', phases: null, windows: null };
  const ys = S.map(s => s.wy);
  const yMin = Math.min(...ys), yMax = Math.max(...ys);
  const range = yMax - yMin;
  if (!(peak > 0.15) || range < 0.05) {
    return { ok: false, reason: 'no-motion', motion: { peak, range }, phases: null, windows: null };
  }
  const lastT = duration || S[S.length - 1].t;
  const sm = movingAvg(ys, 1);

  /* 1) 본 스윙의 다운스윙을 먼저 찾는다.
   *    '손목이 가장 빨리 내려간 지점'만 보면 영상 끝의 걷기·정리 동작이나 웨글에 밀린다.
   *    (특히 긴 영상에서 1단계 샘플이 성기면 0.3초짜리 다운스윙은 아예 사라진다.)
   *    그래서 백스윙→다운스윙 전환점 후보를 모두 만들어
   *    상승·하강 폭, 백스윙/다운스윙 템포, 발 고정 여부로 점수를 매겨 고른다. */
  const cands = swingCandidates(S, {});
  let downIdx = -1;
  if (cands.length) {
    let best = cands[0];
    for (const c of cands) if (c.score > best.score + 1e-12) best = c;
    downIdx = best.hiIdx;
  } else {
    const dv = downVelocities(S);
    const amp = localSpan(S, ys, 0.6);
    const ampMax = Math.max(...amp, 1e-6);
    let downScore = -Infinity;
    for (let i = 0; i < S.length; i++) {
      const score = dv[i] * (0.35 + 0.65 * amp[i] / ampMax);
      if (score > downScore + 1e-9) { downScore = score; downIdx = i; }
    }
    if (!(downIdx >= 0) || !(downVelocities(S)[downIdx] > 0.02)) {
      // 내려가는 구간이 뚜렷하지 않으면 손이 가장 낮았던 지점을 다운스윙 끝으로 본다
      downIdx = ys.indexOf(yMax);
    }
  }
  const downT = S[downIdx].t;

  /* 2) 백스윙 톱: 다운스윙 직전에 손이 가장 높이 올라간(국소 최저 y) 프레임.
   *    슬로우모션에서 톱 정지 구간이 길면 그 구간의 '처음'을 톱으로 본다. */
  let topIdx = pickTopIndexBefore(sm, downIdx, { span: range, maxBack: 4, S });
  const topBand = Math.max(0.008, range * 0.03);
  while (topIdx > 0 && sm[topIdx - 1] <= sm[topIdx] + topBand) topIdx--;
  const topT0 = S[topIdx].t;

  /* 3) 어드레스: 본 스윙의 백스윙이 시작되기 직전, 손이 낮은 채로 멈춰 있던 프레임.
   *    톱에서 뒤로 가며 백스윙(움직임)을 지나 처음 만나는 정지 프레임을 쓴다.
   *    (영상 앞부분의 웨글·걷기·연습 스윙이 아니라 '이 스윙' 직전 정지 구간) */
  const tail = Math.min(S.length - 1, downIdx + Math.max(2, Math.round(S.length * 0.12)));
  const yTop = sm[topIdx];
  const yLow = Math.max(...sm.slice(topIdx, tail + 1));
  const minWy = yTop + (yLow - yTop) * 0.35; // 손이 최저점 근처에 있는 프레임만 어드레스 후보
  const thr = Math.max(0.05, peak * 0.12);   // 이보다 느리면 '멈춘 것'으로 본다
  let settleIdx = -1, backStartIdx = -1;
  for (let i = topIdx; i > 0; i--) {          // 톱 정지 구간을 지나 백스윙 안으로
    if (v[i] > thr) { backStartIdx = i; break; }
  }
  if (backStartIdx > 0) {
    let j = backStartIdx - 1;                 // 백스윙 시작 직전 정지 프레임까지
    while (j > 0 && v[j] > thr) j--;
    settleIdx = j;
  }
  const A = (settleIdx >= 0 && sm[settleIdx] >= minWy)
    ? { i: settleIdx, t: S[settleIdx].t, sample: S[settleIdx], motionStartT: S[backStartIdx].t }
    : (pickAddressFrame(S, { endT: topT0, minWy }) || { t: S[0].t, sample: S[0], motionStartT: topT0 });
  const topT = Math.max(topT0, A.t + 0.05);

  /* 4) 임팩트: 톱 이후 손목 최저점 + 전체 속도 (다운스윙이 끝나는 부근까지만 탐색) */
  const impactPick = pickImpactFrame(S, { afterT: topT + 0.02, beforeT: Math.min(lastT, downT + 0.8) });
  const impactT = impactPick ? impactPick.t : Math.min(lastT, Math.max(downT, topT + 0.05));
  // 피니시는 임팩트 뒤 0.25~1.8초 안에서 찾는다 — 영상 끝까지 열어 두면
  // 클럽을 내려 서 있는 동작이나 걸어 나가는 동작을 피니시로 잡는다.
  const finishPick = pickFinishFrame(S, {
    afterT: impactT + 0.45,
    beforeT: Math.min(lastT, impactT + 1.6),
    peakSpeed: peak
  });
  let finishT = finishPick ? finishPick.t : Math.min(lastT, impactT + 1.2);

  // 시간 순서 보장: address < top < impact < finish (최소 간격 유지)
  const gap = 0.02;
  const times = [A.t, topT, impactT, finishT];
  for (let i = 1; i < times.length; i++) {
    if (!(times[i] > times[i - 1] + gap)) times[i] = Math.min(lastT, times[i - 1] + gap);
  }
  for (let i = times.length - 2; i >= 0; i--) {
    if (!(times[i + 1] > times[i] + gap)) times[i] = Math.max(0, times[i + 1] - gap);
  }

  const backT = clamp(A.motionStartT || times[1], times[0] + 0.03, lastT);
  const window = (lo, hi) => {
    lo = clamp(lo, 0, lastT); hi = clamp(hi, 0, lastT);
    if (hi - lo < 0.12) { const mid = (lo + hi) / 2; lo = clamp(mid - 0.06, 0, lastT); hi = clamp(lo + 0.12, 0, lastT); }
    return [lo, hi];
  };

  return {
    ok: true,
    motion: { peak: +peak.toFixed(3), range: +range.toFixed(3) },
    phases: {
      address: { t: times[0], sample: nearestSample(S, times[0]) },
      top: { t: times[1], sample: nearestSample(S, times[1]) },
      impact: { t: times[2], sample: nearestSample(S, times[2]) },
      finish: { t: times[3], sample: nearestSample(S, times[3]) }
    },
    addressHeight: minWy,
    downT,                                   // 다운스윙이 가장 빨랐던 시점(디버깅·그래프용)
    swing: { startT: window(times[0] - 0.55, times[0] + 0.2)[0], endT: times[3] + 0.5 },
    windows: {
      address: window(times[0] - 0.5, Math.min(backT, times[0] + 0.15)),
      top: window(times[1] - 0.45, times[1] + 0.25),
      // 임팩트만은 프레임 간격 수준으로 촘촘히 다시 본다(0.25초짜리 다운스윙을 놓치지 않게).
      // 1단계 추정은 샘플 간격(0.1~0.22초) 때문에 흔들리므로 넓게 잡고, 그 안에서 다시 고른다.
      impact: window(times[2] - 0.4, Math.min(lastT, Math.max(downT + 0.15, times[2] + 0.4))),
      // 피니시는 다운스윙이 끝난 뒤 1초 안쪽에 있다. 앞쪽을 넓게 둔다
      // (늦게 잡은 '클럽을 내려 선' 자세를 피니시로 고르지 않게).
      finish: window(times[3] - 0.7, times[3] + 0.35)
    }
  };
}
