import test from 'node:test';
import assert from 'node:assert/strict';
import { GUIDES, FALLBACK_GUIDE, GUIDE_IDS, findGuide, guideFor } from '../guides.js';

/** app.js 의 DEFAULT_ROUTINE 과 같은 18개 항목 */
const DEFAULT_IDS = ['m1', 'm2', 'm3', 'm4', 'm5', 'm6', 'b1', 'b2', 'b3', 'b4', 'b5', 'b6', 'g1', 'g2', 'g3', 'g4', 'g5', 'g6'];

const DEFAULT_NAMES = {
  m1: '발목 돌리기', m2: '종아리 벽 밀기 스트레칭', m3: '아킬레스건 부드럽게 늘리기',
  m4: '고관절 90/90 스트레칭', m5: '흉추 회전 (포암 롤링)', m6: '가슴·어깨 열기',
  b1: '맨몸 스쿼트', b2: '카프레이즈 (뒤꿈치 들기)', b3: '런지 (제자리)',
  b4: '플랭크', b5: '데드버그', b6: '빠르게 걷기',
  g1: '어드레스 셋업', g2: '하프 스윙', g3: '풀 스윙', g4: '빈 스윙 (천천히)',
  g5: '퍼팅 연습', g6: 'AI 스윙 자세 체크'
};

test('기본 루틴 18개 항목 모두 동작 가이드가 있다', () => {
  for (const id of DEFAULT_IDS) {
    assert.ok(GUIDES[id], `${id} 가이드 없음`);
    assert.equal(GUIDES[id].id, id);
  }
  assert.equal(GUIDE_IDS.length, DEFAULT_IDS.length, '가이드가 기본 루틴 밖으로 늘어남');
});

test('가이드마다 제목·설명·그림·3~4단계·2~3개 주의사항이 있다', () => {
  for (const id of DEFAULT_IDS) {
    const g = GUIDES[id];
    assert.ok(g.title && g.title.length > 1, `${id} 제목`);
    assert.ok(g.focus && g.focus.length > 1, `${id} 부위 설명`);
    assert.ok(g.caption && g.caption.length > 10, `${id} 그림 설명`);
    assert.ok(g.steps.length >= 3 && g.steps.length <= 4, `${id} 단계 수 ${g.steps.length}`);
    for (const s of g.steps) assert.ok(typeof s === 'string' && s.trim().length > 10, `${id} 단계 문장`);
    assert.ok(g.cautions.length >= 2 && g.cautions.length <= 3, `${id} 주의사항 수 ${g.cautions.length}`);
    for (const c of g.cautions) assert.ok(typeof c === 'string' && c.trim().length > 10, `${id} 주의 문장`);
    assert.ok(typeof g.tip === 'string' && g.tip.length > 5, `${id} 팁`);
  }
});

test('가이드 그림은 360×190 SVG 이고 깨진 값이 없다', () => {
  const all = [...Object.values(GUIDES), FALLBACK_GUIDE];
  for (const g of all) {
    const svg = g.art('u');
    assert.match(svg, /^<svg class="gd-art" viewBox="0 0 360 190"/, `${g.title} svg 시작`);
    assert.match(svg, /<\/svg>$/, `${g.title} svg 끝`);
    assert.ok(!/NaN|undefined|Infinity/.test(svg), `${g.title} svg 에 잘못된 좌표`);
    assert.ok(svg.length > 600, `${g.title} svg 가 너무 짧음`);
    // 접근성: 그림은 장식이고 설명은 본문(caption)이 담당한다
    assert.match(svg, /aria-hidden="true"/, `${g.title} aria`);
  }
});

test('id 로 찾고, id 가 바뀐 항목은 이름으로 찾는다', () => {
  assert.equal(findGuide({ id: 'b1', name: '맨몸 스쿼트' }).title, '맨몸 스쿼트');
  // 사용자가 항목을 지웠다 다시 만들면 id 가 c… 로 바뀐다
  assert.equal(findGuide({ id: 'cxyz', name: '맨몸 스쿼트' }).id, 'b1');
  // 괄호·공백·기호가 달라도 같은 종목으로 본다
  assert.equal(findGuide({ id: 'c1', name: '카프레이즈' }).id, 'b2');
  assert.equal(findGuide({ id: 'c2', name: '흉추 회전' }).id, 'm5');
  assert.equal(findGuide({ id: 'c3', name: '빈 스윙' }).id, 'g4');
});

test('기본 루틴 이름이 그대로면 이름으로도 모두 찾힌다', () => {
  for (const id of DEFAULT_IDS) {
    const found = findGuide({ id: `c${id}`, name: DEFAULT_NAMES[id] });
    assert.ok(found, `${DEFAULT_NAMES[id]} 이름 매칭 실패`);
    assert.equal(found.id, id);
  }
});

test('직접 추가한 항목은 기본 안내로 안전하게 대체된다', () => {
  const custom = { id: 'cabc123', name: '내가 만든 어깨 돌리기', kind: 'reps', target: 12, sets: 2, note: '천천히' };
  assert.equal(findGuide(custom), null);
  const g = guideFor(custom);
  assert.equal(g, FALLBACK_GUIDE);
  assert.ok(g.steps.length >= 3 && g.cautions.length >= 2);
  assert.ok(g.art('u').includes('<svg'));
});

test('가이드 id 는 서로 겹치지 않고 형식이 맞는다', () => {
  const ids = Object.values(GUIDES).map(g => g.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const id of ids) assert.match(id, /^[mbg]\d$/);
});
