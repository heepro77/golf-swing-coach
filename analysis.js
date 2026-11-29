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
    out.rows.push(
      { label: '톱에서 머리 높이', from: '기준', to: `${f1(t.headUp)}%`, delta: `${f1(t.headUp)}%`, level: level(Math.abs(t.headUp), TH.headUp) },
      { label: '톱에서 머리 좌우', from: '기준', to: `${f1(t.headSide)}%`, delta: `${f1(t.headSide)}%`, level: level(Math.abs(t.headSide), TH.headSide) },
      { label: '톱에서 척추 기울기', from: `${n1(Math.abs(A.spine))}°`, to: `${n1(Math.abs(top.spine))}°`, delta: `${f1(t.leanDelta)}°`, level: level(Math.abs(t.leanDelta), TH.lean) }
    );
    if (level(Math.abs(t.headUp), TH.headUp) === 'bad') {
      add(out.fix, `백스윙 톱에서 머리가 ${n1(Math.abs(t.headUp))}% 올라갑니다. 톱에서 상체가 일어나면 다운스윙 때 머리를 다시 내려야 해 타이밍이 흔들립니다.`);
      out.drills.push(DRILLS.head);
      penalty += 8;
    }
    if (level(Math.abs(t.headSide), TH.headSide) === 'bad') {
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

/** 임팩트: 톱 이후 손목이 내려가는 속도가 최대이면서 최저점 부근인 프레임 */
export function pickImpactFrame(samples, { afterT = -Infinity, beforeT = Infinity } = {}) {
  const S = tidySeries(samples).filter(s => s.t >= afterT - 1e-6 && s.t <= beforeT + 1e-6);
  if (!S.length) return null;
  if (S.length === 1) return { i: 0, t: S[0].t, sample: S[0] };
  const smVy = downVelocities(S);
  const vmax = Math.max(...smVy);
  const ys = S.map(s => s.wy);
  const lowY = Math.max(...ys); // 손목 최저점
  if (!(vmax > 0.02)) {
    const i = ys.indexOf(lowY);
    return { i, t: S[i].t, sample: S[i], fallback: true };
  }
  let best = -1;
  for (let i = 0; i < S.length; i++) {
    if (smVy[i] < vmax * 0.9) continue;
    if (best < 0) { best = i; continue; }
    const d = Math.abs(ys[i] - lowY), db = Math.abs(ys[best] - lowY);
    if (d < db - 1e-9) best = i;            // 속도 최대 근처에서 더 낮은(최저점에 가까운) 쪽
    else if (Math.abs(d - db) <= 1e-9 && S[i].t < S[best].t) best = i;
  }
  if (best < 0) best = smVy.indexOf(vmax);
  return { i: best, t: S[best].t, sample: S[best], peakVy: smVy[best] };
}

/** 피니시: 임팩트 이후 손목이 높은 위치에서 멈추거나 안정화되는 프레임 */
export function pickFinishFrame(samples, { afterT = -Infinity, beforeT = Infinity, stableWindow = 0.2 } = {}) {
  const S = tidySeries(samples).filter(s => s.t >= afterT - 1e-6 && s.t <= beforeT + 1e-6);
  if (!S.length) return null;
  if (S.length === 1) return { i: 0, t: S[0].t, sample: S[0], steady: true };
  const v = movingAvg(wristSpeeds(S), 1);
  const ys = S.map(s => s.wy);
  const minY = Math.min(...ys), maxY = Math.max(...ys);
  const band = Math.max((maxY - minY) * 0.3, 0.015); // 팔로우스루 상단 근처
  const high = [];
  for (let i = 0; i < S.length; i++) if (ys[i] <= minY + band) high.push(i);
  const thr = Math.max(Math.max(...v) * 0.16, Math.min(0.18, Math.max(...v) * 0.35));
  // 손목이 높은 구간 중, 그 뒤로 움직임이 잦아드는 첫 프레임
  for (const i of high) {
    let sum = 0, n = 0;
    for (let j = i + 1; j < S.length; j++) {
      if (S[j].t - S[i].t > stableWindow) break;
      sum += v[j]; n++;
    }
    if (n >= 2 && sum / n <= thr) return { i, t: S[i].t, sample: S[i], steady: true };
  }
  // 영상이 다 돌아도 멈추지 않았으면 가장 높은 곳을 피니시로 본다
  let best = 0;
  for (let i = 1; i < S.length; i++) if (ys[i] < ys[best] - 1e-6) best = i;
  return { i: best, t: S[best].t, sample: S[best], steady: false };
}

const nearestSample = (S, t) => {
  let best = S[0];
  for (const s of S) if (Math.abs(s.t - t) < Math.abs(best.t - t)) best = s;
  return best;
};

/**
 * 1단계 샘플(영상 전체 훑기)로 4구간 후보 시점과 2단계 정밀 탐색 구간을 계산.
 * 반환: { ok, reason?, motion, phases: { address|top|impact|finish: { t, sample } }, windows }
 */
export function detectSwing(samples, { duration = null } = {}) {
  const { S, peak } = seriesInfo(samples, duration);
  if (S.length < 5) return { ok: false, reason: 'too-few', phases: null, windows: null };
  const ys = S.map(s => s.wy);
  const range = Math.max(...ys) - Math.min(...ys);
  if (!(peak > 0.15) || range < 0.05) {
    return { ok: false, reason: 'no-motion', motion: { peak, range }, phases: null, windows: null };
  }
  const lastT = duration || S[S.length - 1].t;

  // 다운스윙(손목이 가장 빠르게 내려가는 지점)을 먼저 찾는다.
  // 피니시가 백스윙 톱보다 손이 높은 스윙이 많아, 전체 최고점을 톱으로 보면 틀린다.
  const dv = downVelocities(S);
  let downIdx = 0;
  for (let i = 1; i < dv.length; i++) if (dv[i] > dv[downIdx]) downIdx = i;
  const downT = S[downIdx].t;

  // 톱 후보 → 그 높이를 기준으로 어드레스(손이 낮게 안정된 프레임) → 톱 확정
  const roughTop = (downT > S[0].t + 0.03 ? pickTopFrame(S, { beforeT: downT }) : null) || pickTopFrame(S);
  const yTop = roughTop ? roughTop.sample.wy : Math.min(...ys);
  const yLow = Math.max(...ys);
  const minWy = yTop + (yLow - yTop) * 0.35; // 손이 최저점 근처에 있는 프레임만 어드레스 후보
  const A = pickAddressFrame(S, { endT: roughTop ? roughTop.t : lastT, minWy }) || {
    t: S[0].t, sample: S[0], motionStartT: (roughTop ? roughTop.t : lastT)
  };
  const topPick = (downT > A.t + 0.08 ? pickTopFrame(S, { afterT: A.t + 0.05, beforeT: downT }) : null) || roughTop;
  const topT = topPick ? topPick.t : clamp(A.t + (lastT - A.t) * 0.35, A.t + 0.05, lastT);

  const impactPick = pickImpactFrame(S, { afterT: topT + 0.03, beforeT: lastT });
  const impactT = impactPick ? impactPick.t : clamp(topT + (lastT - topT) * 0.25, topT + 0.02, lastT);
  const finishPick = pickFinishFrame(S, { afterT: impactT + 0.03, beforeT: lastT });
  let finishT = finishPick ? finishPick.t : lastT;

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
    windows: {
      address: window(times[0] - 0.4, Math.min(backT, times[0] + 0.12)),
      top: window(times[1] - 0.35, times[1] + 0.3),
      impact: window(times[2] - 0.4, times[2] + 0.35),
      finish: window(times[3] - 0.5, times[3] + 0.6)
    }
  };
}
