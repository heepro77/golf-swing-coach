import test from 'node:test';
import assert from 'node:assert/strict';
import {
  summarize, compare, buildAnalysis, angFromVertical, angleAt, trajectoryStats,
  wristSpeeds, pickAddressFrame, pickTopFrame, pickImpactFrame, pickFinishFrame, detectSwing,
  gaugeRows, trendSeries
} from '../analysis.js';

/** 33개 랜드마크 생성: 기본 직립 자세 + 덮어쓰기 */
function pose(over = {}) {
  const P = Array.from({ length: 33 }, () => ({ x: 0.5, y: 0.5, visibility: 0.95 }));
  const set = (i, x, y) => { P[i] = { x, y, visibility: 0.95 }; };
  set(0, 0.5, 0.26); set(7, 0.48, 0.27); set(8, 0.52, 0.27);
  set(11, 0.44, 0.35); set(12, 0.56, 0.35);
  set(13, 0.41, 0.45); set(14, 0.59, 0.45);
  set(15, 0.5, 0.54); set(16, 0.5, 0.54);
  set(23, 0.45, 0.55); set(24, 0.55, 0.55);
  set(25, 0.45, 0.70); set(26, 0.55, 0.70);
  set(27, 0.45, 0.85); set(28, 0.55, 0.85);
  set(29, 0.45, 0.88); set(30, 0.55, 0.88);
  set(31, 0.46, 0.89); set(32, 0.54, 0.89);
  for (const [i, v] of Object.entries(over)) {
    if (typeof v === 'function') { const { x, y } = v(P[+i]); P[+i] = { x, y, visibility: 0.95 }; }
    else P[+i] = { ...P[+i], ...v };
  }
  return P;
}

test('summarize: 직립 자세의 척추 기울기는 0°에 가깝다', () => {
  const s = summarize(pose());
  assert.ok(s);
  assert.ok(Math.abs(s.spine) < 0.001, `spine=${s.spine}`);
  assert.ok(s.torso > 0.19 && s.torso < 0.21, `torso=${s.torso}`);
  assert.ok(s.confidence > 0.9);
});

test('summarize: 몸통 없으면 null', () => {
  assert.equal(summarize(null), null);
  assert.equal(summarize([{ x: 0, y: 0 }]), null);
});

test('angFromVertical / angleAt 기본값', () => {
  assert.ok(Math.abs(angFromVertical({ x: 0.5, y: 0.6 }, { x: 0.5, y: 0.4 })) < 1e-9);
  assert.ok(Math.abs(angFromVertical({ x: 0.5, y: 0.6 }, { x: 0.6, y: 0.4 }) - 26.565) < 0.01);
  assert.ok(Math.abs(angleAt({ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }) - 90) < 1e-6);
});

test('compare: 머리가 위로 10% 들리면 headUp +10', () => {
  const A = summarize(pose());
  const C = summarize(pose({ 0: p => ({ x: p.x, y: p.y - 0.02 }), 7: p => ({ x: p.x, y: p.y - 0.02 }), 8: p => ({ x: p.x, y: p.y - 0.02 }) }));
  const m = compare(A, C);
  assert.ok(Math.abs(m.headUp - 10) < 0.6, `headUp=${m.headUp}`);
});

test('compare: 상체가 일어서면 leanDelta 음수', () => {
  const A = summarize(pose({ 11: { x: 0.40, y: 0.34 }, 12: { x: 0.52, y: 0.36 } }));
  const C = summarize(pose({ 11: { x: 0.46, y: 0.34 }, 12: { x: 0.56, y: 0.35 } }));
  const m = compare(A, C);
  assert.ok(m.leanDelta < 0, `leanDelta=${m.leanDelta}`);
});

test('buildAnalysis: 어드레스만 있으면 준비 전 상태', () => {
  const a = buildAnalysis({ phases: { address: { summary: summarize(pose()) } }, view: '후면' });
  assert.equal(a.ready, false);
  assert.match(a.verdict, /어드레스/);
  assert.ok(a.care.length >= 1);
});

test('buildAnalysis: 자세가 그대로면 좋은 점 + 높은 점수', () => {
  const A = summarize(pose());
  const a = buildAnalysis({
    phases: { address: { summary: A }, impact: { summary: A } },
    view: '후면'
  });
  assert.equal(a.ready, true);
  assert.ok(a.score >= 88, `score=${a.score}`);
  assert.ok(a.good.some(t => t.includes('척추 기울기')));
  assert.ok(a.good.some(t => t.includes('머리 높이')));
  assert.equal(a.fix.length, 0);
});

test('buildAnalysis: 척추각 9° 풀리면 얼리 익스텐션 교정 + 드릴', () => {
  const A = summarize(pose({ 11: { x: 0.39, y: 0.33 }, 12: { x: 0.51, y: 0.37 } }));
  // 어드레스보다 몸을 세움(어깨가 힙 위로) → |spine| 감소
  const C = summarize(pose({ 11: { x: 0.44, y: 0.32 }, 12: { x: 0.56, y: 0.34 } }));
  const a = buildAnalysis({ phases: { address: { summary: A }, impact: { summary: C } }, view: '후면' });
  const lean = a.rows.find(r => r.label === '척추 기울기');
  assert.ok(lean && lean.level !== 'ok', JSON.stringify(lean));
  assert.ok(a.fix.some(t => t.includes('척추') || t.includes('얼리')), a.fix.join('|'));
  assert.ok(a.drills.some(d => d.title.includes('벽 힙 힌지')));
  assert.ok(a.score < 95, `score=${a.score}`);
});

test('buildAnalysis: 머리가 13% 들리면 교정 + 머리고정 드릴', () => {
  const A = summarize(pose());
  const C = summarize(pose({ 0: p => ({ x: p.x, y: p.y - 0.026 }), 7: p => ({ x: p.x, y: p.y - 0.026 }), 8: p => ({ x: p.x, y: p.y - 0.026 }) }));
  const a = buildAnalysis({ phases: { address: { summary: A }, impact: { summary: C } }, view: '후면' });
  const row = a.rows.find(r => r.label === '머리 높이');
  assert.equal(row.level, 'bad');
  assert.ok(a.fix.some(t => t.includes('머리')));
  assert.ok(a.drills.some(d => d.title.includes('정수리')));
});

test('buildAnalysis: 하체 보호 모드 켜면 아킬레스 코멘트 포함', () => {  const A = summarize(pose());
  const a = buildAnalysis({ phases: { address: { summary: A }, impact: { summary: A } }, view: '후면', care: true });
  assert.equal(a.care.length, 2);
  assert.ok(a.care.some(c => (c.title + c.text).includes('아킬레스')));
  const b = buildAnalysis({ phases: { address: { summary: A }, impact: { summary: A } }, view: '후면', care: false });
  assert.equal(b.care.length, 1);
});

test('buildAnalysis: 정면 촬영은 한계 안내 노트', () => {
  const A = summarize(pose());
  const a = buildAnalysis({ phases: { address: { summary: A }, impact: { summary: A } }, view: '정면' });
  assert.ok(a.notes.some(n => n.includes('정면')));
});

test('buildAnalysis: 톱·피니시 항목도 행 추가', () => {
  const A = summarize(pose());
  const a = buildAnalysis({
    phases: { address: { summary: A }, top: { summary: A }, finish: { summary: A } },
    view: '후면'
  });
  assert.ok(a.rows.some(r => r.label.includes('톱')));
  assert.ok(a.rows.some(r => r.label.includes('피니시')));
});

test('trajectoryStats: 손목 경로 폭/높이 계산', () => {
  const A = summarize(pose());
  const pts = [{ x: 0.5, y: 0.5 }, { x: 0.45, y: 0.4 }, { x: 0.53, y: 0.3 }, { x: 0.5, y: 0.45 }];
  const s = trajectoryStats(pts, A);
  assert.ok(s && s.count === 4);
  assert.ok(s.height > 0 && s.width > 0);
  assert.equal(trajectoryStats([], A), null);
});

test('normalizeDeg: 170° 차이는 -190이 아니라 170으로 유지, 350°는 -10', async () => {
  const { normalizeDeg } = await import('../analysis.js');
  assert.equal(normalizeDeg(170), 170);
  assert.equal(normalizeDeg(-170), -170);
  assert.equal(normalizeDeg(350), -10);
  assert.equal(normalizeDeg(-350), 10);
  assert.equal(normalizeDeg(190), -170);
});

test('compare: 어깨 각도가 170°→38°로 넘어가도 델타는 -132°(점프 없음)', () => {
  const A = summarize(pose({ 11: { x: 0.56, y: 0.6 }, 12: { x: 0.44, y: 0.24 } })); // 왼어깨 오른쪽 아래
  const C = summarize(pose({ 11: { x: 0.56, y: 0.3 }, 12: { x: 0.44, y: 0.4 } }));
  const m = compare(A, C);
  assert.ok(Math.abs(m.shoulderDelta) <= 180, `delta=${m.shoulderDelta}`);
});

test('buildAnalysis: 비현실적 수치(머리 48% 이동)면 진단 대신 재촬영 안내', () => {
  const A = summarize(pose());
  const C = summarize(pose({ 0: p => ({ x: p.x, y: p.y + 0.095 }), 7: p => ({ x: p.x, y: p.y + 0.095 }), 8: p => ({ x: p.x, y: p.y + 0.095 }) }));
  const a = buildAnalysis({ phases: { address: { summary: A }, impact: { summary: C } }, view: '후면' });
  assert.equal(a.unreliable, true);
  assert.equal(a.score, null);
  assert.equal(a.fix.length, 0);
  assert.equal(a.drills.length, 0);
  assert.match(a.verdict, /다시 캡처/);
  assert.ok(a.notes.some(n => n.includes('비현실적')));
});

const baseSummary = (over = {}) => ({
  head: { x: 0.5, y: 0.3 }, sh: { x: 0.5, y: 0.4 }, hip: { x: 0.5, y: 0.6 },
  torso: 0.2, spine: 20, shoulder: 30, pelvis: 20, kneeL: 160, kneeR: 160,
  wrist: { x: 0.5, y: 0.5 }, shWidth: 0.12, hipWidth: 0.1,
  ankleMid: { x: 0.5, y: 0.9 }, footY: 0.95, confidence: 0.95, ...over
});

test('buildAnalysis: 골반이 141° 회전해도 신뢰도 판정은 유지하고 행은 "판단 어려움"', () => {
  const A = baseSummary({ pelvis: 150 });
  const C = baseSummary({ pelvis: 9, head: { x: 0.5, y: 0.3 } });
  const out = buildAnalysis({ phases: { address: { summary: A }, impact: { summary: C } }, view: '후면' });
  assert.notEqual(out.unreliable, true);
  const row = out.rows.find(r => r.label === '골반 기울기');
  assert.equal(row.level, 'warn');
  assert.match(row.hint, /회전/);
});

test('buildAnalysis: 어깨 70° 회전도 진단을 막지 않는다', () => {
  const A = baseSummary();
  const C = baseSummary({ shoulder: -40 });
  const out = buildAnalysis({ phases: { address: { summary: A }, impact: { summary: C } }, view: '후면' });
  assert.notEqual(out.unreliable, true);
  assert.ok(out.rows.find(r => r.label === '어깨 기울기').hint.includes('회전'));
});

/* ------------------------------------------------------------------ */
/* 자동 구간 탐지: 합성 스윙 시계열                                     */
/*   0~1.2s 어드레스 정지 → ~2.05s 백스윙 톱 → ~2.35s 다운스윙(임팩트)   */
/*   → ~2.9s 팔로우스루 후 정지 (피니시가 백스윙 톱보다 손이 높은 스윙)   */
/* ------------------------------------------------------------------ */
function synthWristY(t) {
  if (t < 1.2) return 0.55;
  if (t < 2.05) return 0.55 - 0.25 * (t - 1.2) / 0.85;
  if (t < 2.35) return 0.30 + 0.30 * (t - 2.05) / 0.30;
  if (t < 2.9) return 0.60 - 0.34 * (t - 2.35) / 0.55;
  return 0.26;
}
const synthAt = t => ({ t, wx: 0.5 + (synthWristY(t) - 0.5) * 0.2, wy: synthWristY(t), torso: 0.2 });
function synthSeries([from, to], step) {
  const out = [];
  for (let t = from; t <= to + 1e-9; t += step) out.push(synthAt(+t.toFixed(4)));
  return out;
}
const coarseSwing = synthSeries([0.1, 3.88], 0.115);

test('wristSpeeds: 정지 구간은 0, 내려가는 동안은 양수', () => {
  const S = [{ t: 0, wx: 0.5, wy: 0.5 }, { t: 0.1, wx: 0.5, wy: 0.5 }, { t: 0.2, wx: 0.5, wy: 0.6 }, { t: 0.3, wx: 0.5, wy: 0.7 }];
  const v = wristSpeeds(S);
  assert.equal(v[0], 0);
  assert.equal(v[1], 0);
  assert.ok(Math.abs(v[2] - 1) < 1e-9, `v=${v[2]}`);
  assert.ok(Math.abs(v[3] - 1) < 1e-9, `v=${v[3]}`);
});

test('pickAddressFrame: 첫 프레임이 아니라 백스윙 직전 정지 프레임을 고른다', () => {
  const pick = pickAddressFrame(coarseSwing);
  assert.ok(pick);
  assert.ok(pick.t > 0.9 && pick.t < 1.25, `address=${pick.t}`);
  assert.ok(pick.motionStartT > 1.1 && pick.motionStartT < 1.45, `motionStart=${pick.motionStartT}`);
});

test('pickAddressFrame: 영상 앞부분의 준비 동작(걸음)에 속지 않는다', () => {
  const withStep = coarseSwing.map(s => (s.t < 0.45 ? { ...s, wy: s.wy + 0.05 * Math.sin(s.t * 25) } : s));
  const pick = pickAddressFrame(withStep);
  assert.ok(pick.t > 0.9 && pick.t < 1.25, `address=${pick.t}`);
});

test('pickTopFrame: 구간에서 손목이 가장 높은(방향 전환) 프레임', () => {
  const pick = pickTopFrame(synthSeries([1.6, 2.2], 0.033));
  assert.ok(Math.abs(pick.t - 2.05) < 0.12, `top=${pick.t}`);
});

test('pickImpactFrame: 내려가는 속도가 최대이면서 최저점 부근인 프레임', () => {
  const pick = pickImpactFrame(synthSeries([1.9, 2.6], 0.033));
  assert.ok(pick.t > 2.15 && pick.t < 2.45, `impact=${pick.t}`);
});

test('pickFinishFrame: 피니시가 톱보다 높아도 팔로우스루 끝 안정 지점을 고른다', () => {
  const pick = pickFinishFrame(synthSeries([2.4, 3.6], 0.033));
  assert.ok(pick.t > 2.7 && pick.t < 3.2, `finish=${pick.t}`);
  assert.equal(pick.steady, true);
});

test('detectSwing: 4구간 순서와 대략적 시점 + 2단계 탐색 구간을 돌려준다', () => {
  const plan = detectSwing(coarseSwing, { duration: 4 });
  assert.equal(plan.ok, true);
  const { address, top, impact, finish } = plan.phases;
  assert.ok(address.t < top.t && top.t < impact.t && impact.t < finish.t);
  assert.ok(address.t > 0.8 && address.t < 1.3, `address=${address.t}`);
  assert.ok(top.t > 1.85 && top.t < 2.25, `top=${top.t}`);
  assert.ok(impact.t > 2.1 && impact.t < 2.5, `impact=${impact.t}`);
  assert.ok(finish.t > 2.6 && finish.t < 3.4, `finish=${finish.t}`);
  for (const [k, [lo, hi]] of Object.entries(plan.windows)) {
    assert.ok(hi > lo && lo >= 0 && hi <= 4, `${k} window ${lo}~${hi}`);
  }
});

test('detectSwing: 짧은 영상·정지 영상·포즈 미검출 프레임은 안전하게 실패한다', () => {
  assert.equal(detectSwing([{ t: 0.1, wy: 0.5 }], { duration: 4 }).reason, 'too-few');
  assert.equal(detectSwing([], {}).ok, false);
  const still = coarseSwing.map(s => ({ ...s, wy: 0.5 }));
  assert.equal(detectSwing(still, { duration: 4 }).reason, 'no-motion');
});

test('detectSwing: 포즈를 놓친 프레임이 섞여도 같은 구간을 찾는다', () => {
  const gappy = coarseSwing.filter((_, i) => i % 7 !== 3);
  const plan = detectSwing(gappy, { duration: 4 });
  assert.equal(plan.ok, true);
  assert.ok(plan.phases.top.t > 1.8 && plan.phases.top.t < 2.3, `top=${plan.phases.top.t}`);
});

test('detectSwing: 슬로우모션에서 톱에서 1초 멈춰 있어도 어드레스를 톱 정지 구간으로 잡지 않는다', () => {
  // 0~1s 어드레스 정지 → 1~2s 백스윙 → 2~3s 톱 정지(조용) → 3~3.3s 다운스윙 → 3.3~3.9s 팔로우스루 → 정지
  const y = t => {
    if (t < 1) return 0.55;
    if (t < 2) return 0.55 - 0.25 * (t - 1);
    if (t < 3) return 0.30;
    if (t < 3.3) return 0.30 + 0.30 * (t - 3) / 0.3;
    if (t < 3.9) return 0.60 - 0.30 * (t - 3.3) / 0.6;
    return 0.30;
  };
  const S = synthSeries([0.1, 5.9], 0.12).map(s => ({ ...s, wy: y(s.t) }));
  const A = pickAddressFrame(S, { endT: 2.0, minWy: 0.412 });
  assert.ok(A.t > 0.4 && A.t < 1.1, `address=${A.t}`);
  const plan = detectSwing(S, { duration: 6 });
  assert.equal(plan.ok, true);
  assert.ok(plan.phases.address.t > 0.4 && plan.phases.address.t < 1.1, `address=${plan.phases.address.t}`);
  assert.ok(plan.phases.top.t > 1.85 && plan.phases.top.t < 2.3, `top=${plan.phases.top.t}`);
  assert.ok(plan.phases.impact.t > 3.0 && plan.phases.impact.t < 3.5, `impact=${plan.phases.impact.t}`);
  assert.ok(plan.phases.finish.t > 3.6, `finish=${plan.phases.finish.t}`);
});

/* ------------------------------------------------------------------ */
/* 임팩트 = 손목 최저점 (다운스윙 중간의 최대 하강 속도가 아니다)       */
/*   0~0.8 어드레스 · 1.4 톱(0.30) · 1.75 임팩트(0.60, 손이 가장 낮음) */
/*   다운스윙은 빠르게 시작해 임팩트에서 느려진다(실제 스윙과 같은 형태) */
/* ------------------------------------------------------------------ */
function decelWristY(t) {
  if (t < 0.8) return 0.55;
  if (t < 1.4) return 0.55 - 0.25 * (t - 0.8) / 0.6;
  if (t < 1.75) { const u = (t - 1.4) / 0.35; return 0.30 + 0.30 * Math.sin(u * Math.PI / 2); }
  if (t < 2.4) return 0.60 - 0.34 * (t - 1.75) / 0.65;
  return 0.26;
}
const decelAt = t => ({ t, wx: 0.5 + (decelWristY(t) - 0.5) * 0.15, wy: decelWristY(t), torso: 0.2 });
function decelSeries([from, to], step) {
  const out = [];
  for (let t = from; t <= to + 1e-9; t += step) out.push(decelAt(+t.toFixed(4)));
  return out;
}

test('pickImpactFrame: 하강 속도 최대(다운스윙 중간)가 아니라 손목 최저점(임팩트)을 고른다', () => {
  const pick = pickImpactFrame(decelSeries([1.35, 2.1], 0.033));
  assert.ok(pick);
  assert.ok(Math.abs(pick.t - 1.75) < 0.08, `impact=${pick.t} (기대 1.75)`);
  assert.ok(pick.lowNorm > 0.9, `lowNorm=${pick.lowNorm}`);
});

test('pickImpactFrame: 다운스윙 시작(최대 하강 속도 지점)보다 임팩트가 늦다', () => {
  const S = decelSeries([1.4, 1.9], 0.02);
  const pick = pickImpactFrame(S);
  const speedPeakT = (() => {
    const v = wristSpeeds(S);
    let i = 0;
    for (let k = 1; k < v.length; k++) if (v[k] > v[i]) i = k;
    return S[i].t;
  })();
  assert.ok(pick.t > speedPeakT + 0.15, `impact=${pick.t}, speedPeak=${speedPeakT}`);
});

test('detectSwing: 실제 스윙 형태에서 임팩트가 최저점 부근(1.75s)으로 잡힌다', () => {
  const plan = detectSwing(decelSeries([0.1, 3.2], 0.1), { duration: 3.4 });
  assert.equal(plan.ok, true);
  assert.ok(Math.abs(plan.phases.impact.t - 1.75) < 0.1, `impact=${plan.phases.impact.t}`);
  assert.ok(plan.phases.top.t > 1.25 && plan.phases.top.t < 1.5, `top=${plan.phases.top.t}`);
  assert.ok(plan.phases.address.t > 0.3 && plan.phases.address.t < 0.85, `address=${plan.phases.address.t}`);
});

/* ------------------------------------------------------------------ */
/* 웨글 + 연습(빈) 스윙 + 본 스윙: 가장 큰 스윙을 골라야 한다          */
/* ------------------------------------------------------------------ */
function multiSwingY(t) {
  if (t < 1.0) return 0.55 + 0.02 * Math.sin(t * 18);        // 웨글
  if (t < 1.15) return 0.55;                                  // 어드레스
  if (t < 1.75) return 0.55 - 0.13 * (t - 1.15) / 0.6;        // 연습 하프 백스윙
  if (t < 1.95) return 0.42 + 0.13 * (t - 1.75) / 0.2;        // 연습 다운스윙
  if (t < 2.25) return 0.55 - 0.10 * (t - 1.95) / 0.3;        // 연습 팔로우
  if (t < 2.5) return 0.55;                                   // 다시 어드레스
  if (t < 3.3) return 0.55 - 0.35 * (t - 2.5) / 0.8;          // 본 백스윙
  if (t < 3.6) return 0.20 + 0.42 * (t - 3.3) / 0.3;          // 본 다운스윙(임팩트 3.6)
  if (t < 4.25) return 0.62 - 0.46 * (t - 3.6) / 0.65;        // 본 팔로우
  return 0.16;                                                // 피니시 정지
}
const multiAt = t => ({ t, wx: 0.5 + (multiSwingY(t) - 0.5) * 0.12, wy: multiSwingY(t), torso: 0.2 });
function multiSeries([from, to], step) {
  const out = [];
  for (let t = from; t <= to + 1e-9; t += step) out.push(multiAt(+t.toFixed(4)));
  return out;
}

test('detectSwing: 앞부분 웨글·연습 스윙이 아니라 가장 큰 본 스윙을 잡는다', () => {
  const plan = detectSwing(multiSeries([0.1, 4.9], 0.1), { duration: 5 });
  assert.equal(plan.ok, true);
  assert.ok(plan.phases.address.t > 2.15 && plan.phases.address.t < 2.65, `address=${plan.phases.address.t}`);
  assert.ok(plan.phases.top.t > 3.1 && plan.phases.top.t < 3.45, `top=${plan.phases.top.t}`);
  assert.ok(plan.phases.impact.t > 3.45 && plan.phases.impact.t < 3.75, `impact=${plan.phases.impact.t}`);
  assert.ok(plan.phases.finish.t > 3.9, `finish=${plan.phases.finish.t}`);
});

test('detectSwing: 웨글이 세게 흔들려도(빠르지만 작은 동작) 본 스윙을 고른다', () => {
  const S = multiSeries([0.1, 4.9], 0.1).map(s => (s.t < 1.0 ? { ...s, wy: 0.55 + 0.05 * Math.sin(s.t * 26) } : s));
  const plan = detectSwing(S, { duration: 5 });
  assert.ok(plan.phases.impact.t > 3.4, `impact=${plan.phases.impact.t}`);
  assert.ok(plan.phases.address.t > 2.0, `address=${plan.phases.address.t}`);
});

/* ------------------------------------------------------------------ */
/* 2단계 정밀 탐색 구간: 좁고, 실제 임팩트를 반드시 포함               */
/* ------------------------------------------------------------------ */
test('detectSwing: 1단계가 성겨도(0.1초 샘플) 임팩트 탐색 구간이 실제 임팩트를 포함한다', () => {
  const plan = detectSwing(decelSeries([0.1, 3.2], 0.1), { duration: 3.4 });
  const [lo, hi] = plan.windows.impact;
  assert.ok(lo <= 1.75 && hi >= 1.75, `window ${lo}~${hi}`);
  assert.ok(hi - lo <= 0.95, `window 폭 ${hi - lo}`);
  assert.ok(plan.windows.top[1] - plan.windows.top[0] <= 0.9);
});

/* ------------------------------------------------------------------ */
/* 그래프용 요약: 게이지 · 4구간 추이                                   */
/* ------------------------------------------------------------------ */
test('gaugeRows: 항목별 값·단계·축 최대값을 돌려준다(임팩트 없으면 빈 배열)', () => {
  const A = summarize(pose());
  const C = summarize(pose({ 0: p => ({ x: p.x, y: p.y - 0.026 }), 7: p => ({ x: p.x, y: p.y - 0.026 }), 8: p => ({ x: p.x, y: p.y - 0.026 }) }));
  const rows = gaugeRows({ address: { summary: A }, impact: { summary: C } });
  assert.equal(rows.length, 6);
  const head = rows.find(r => r.key === 'headUp');
  assert.ok(head && head.level === 'bad', JSON.stringify(head));
  assert.ok(head.max > head.warn && head.warn > head.ok);
  assert.ok(rows.every(r => ['ok', 'warn', 'bad'].includes(r.level)));
  assert.deepEqual(gaugeRows({ address: { summary: A } }), []);
});

test('gaugeRows: 회전으로 어깨·골반을 판단할 수 없으면 unknown으로 표시한다', () => {
  const A = baseSummary({ pelvis: 150 });
  const C = baseSummary({ pelvis: 9 });
  const rows = gaugeRows({ address: { summary: A }, impact: { summary: C } });
  const pel = rows.find(r => r.key === 'pelvisDelta');
  assert.equal(pel.unknown, true);
  assert.equal(pel.level, 'warn');
});

test('trendSeries: 어드레스 기준 4구간 척추각·머리 높이 추이를 만든다', () => {
  const A = summarize(pose());
  const high = summarize(pose({ 0: p => ({ x: p.x, y: p.y - 0.02 }), 7: p => ({ x: p.x, y: p.y - 0.02 }), 8: p => ({ x: p.x, y: p.y - 0.02 }) }));
  const pts = trendSeries({ address: { t: 1, summary: A }, top: { t: 2, summary: high }, impact: { t: 3, summary: A } });
  assert.equal(pts.length, 3);
  assert.deepEqual(pts.map(p => p.key), ['address', 'top', 'impact']);
  assert.ok(Math.abs(pts[0].headUp) < 0.01);
  assert.ok(Math.abs(pts[1].headUp - 10) < 0.6, `headUp=${pts[1].headUp}`);
  assert.ok(pts.every(p => p.spine >= 0));
});

/* ------------------------------------------------------------------ */
/* 실제 영상 회귀: 야간 후면 촬영 20.6초 (김동희 님 제공)               */
/*   기존 코드는 1단계 간격이 0.43초라 다운스윙을 놓치고, 영상 끝의      */
/*   걷기 동작을 스윙으로 잡았다(톱 18.06s · 임팩트 19.67s).             */
/* ------------------------------------------------------------------ */
test('detectSwing: 실제 야간 영상(20.6초)에서 어드레스·톱·임팩트·피니시를 잡는다', async () => {
  const { REAL_SWING_SAMPLES, REAL_SWING_DURATION } = await import('./fixtures/real-swing-2026-11-30.mjs');
  const plan = detectSwing(REAL_SWING_SAMPLES, { duration: REAL_SWING_DURATION });
  assert.equal(plan.ok, true);
  const { address, top, impact, finish } = plan.phases;
  assert.ok(address.t > 12.2 && address.t < 13.1, `address=${address.t}`);
  assert.ok(top.t > 13.5 && top.t < 14.3, `top=${top.t}`);
  assert.ok(impact.t > 14.0 && impact.t < 14.7, `impact=${impact.t}`);
  assert.ok(finish.t > 14.8 && finish.t < 15.9, `finish=${finish.t}`);
  // 걷기 구간(16초 이후)을 잡지 않았는지
  assert.ok(impact.t < 15.5, `impact=${impact.t}`);
});

test('detectSwing: 영상 끝의 걷기(발이 움직이고 손목이 크게 흔들림)를 스윙으로 잡지 않는다', () => {
  // 0~1.5 어드레스 → 1.5~3.0 백스윙(천천히) → 3.0~3.3 다운스윙(빠르게) → 3.3~4.0 팔로우스루 → 정지
  // 6~10 걷기: 손목이 더 크게 오르내리고(Y 흔들림 0.16) 발목이 오른쪽으로 이동
  const y = t => {
    if (t < 1.5) return 0.66;
    if (t < 3.0) return 0.66 - 0.12 * (t - 1.5) / 1.5;
    if (t < 3.3) return 0.54 + 0.10 * (t - 3.0) / 0.3;
    if (t < 4.0) return 0.64 - 0.08 * (t - 3.3) / 0.7;
    if (t < 6) return 0.56;
    return 0.60 + 0.08 * Math.sin((t - 6) * Math.PI); // 2초 주기로 크게 흔들리는 걷기
  };
  const S = [];
  for (let t = 0.1; t <= 10; t += 0.2) {
    const walk = t >= 6;
    S.push({
      t: +t.toFixed(2),
      wy: y(+t.toFixed(2)),
      wx: walk ? 0.5 + (t - 6) * 0.06 : 0.5,
      ax: walk ? 0.42 + (t - 6) * 0.055 : 0.42
    });
  }
  const plan = detectSwing(S, { duration: 10 });
  assert.equal(plan.ok, true);
  assert.ok(plan.phases.impact.t > 2.8 && plan.phases.impact.t < 3.7, `impact=${plan.phases.impact.t}`);
  assert.ok(plan.phases.finish.t < 6, `finish=${plan.phases.finish.t}`);
});

test('swingCandidates: 발이 움직이는 구간(걷기)은 점수가 낮다', async () => {
  const { swingCandidates } = await import('../analysis.js');
  const walk = [];
  for (let t = 0; t <= 3; t += 0.1) {
    walk.push({ t: +t.toFixed(2), wy: 0.6 + 0.06 * Math.sin(t * 3), wx: 0.4 + t * 0.08, ax: 0.4 + t * 0.07 });
  }
  const cands = swingCandidates(walk, {});
  assert.ok(cands.every(c => c.stance < 0.2), JSON.stringify(cands.map(c => c.stance)));
});

test('buildAnalysis: 톱 프레임의 머리 좌표가 튀면(야간 원거리) 수치 대신 판단 어려움으로 표시한다', () => {
  const A = baseSummary();
  // 톱에서 머리가 몸통 길이의 90% 만큼 왼쪽으로 튄 경우(실제 영상에서 나온 값)
  const top = baseSummary({ head: { x: 0.5 - 0.2 * 90 / 100, y: 0.3 } });
  const out = buildAnalysis({ phases: { address: { summary: A }, impact: { summary: A }, top: { summary: top } }, view: '후면' });
  const row = out.rows.find(r => r.label === '톱에서 머리 좌우');
  assert.equal(row.level, 'warn');
  assert.equal(row.hint, '판단 어려움');
  assert.ok(!out.fix.some(t => t.includes('톱에서 머리')), out.fix.join('|'));
  assert.ok(out.notes.some(n => n.includes('톱 프레임')));
});
