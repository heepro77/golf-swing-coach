import test from 'node:test';
import assert from 'node:assert/strict';
import { summarize, compare, buildAnalysis, angFromVertical, angleAt, trajectoryStats } from '../analysis.js';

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
