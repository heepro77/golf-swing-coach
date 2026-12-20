import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { GUIDES, FALLBACK_GUIDE, GUIDE_IDS, findGuide, guideFor } from '../guides.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/** app.js 의 DEFAULT_ROUTINE 과 같은 24개 항목 */
const DEFAULT_IDS = ['m1', 'm2', 'm3', 'm4', 'm5', 'm6', 'b1', 'b2', 'b3', 'b4', 'b5', 'b6', 'r1', 'r2', 'r3', 'r4', 'r5', 'g1', 'g2', 'g3', 'g4', 'g5', 'g6', 'g7'];

const DEFAULT_NAMES = {
  m1: '발목 돌리기', m2: '종아리 벽 밀기 스트레칭', m3: '아킬레스건 부드럽게 늘리기',
  m4: '고관절 90/90 스트레칭', m5: '흉추 회전 (포암 롤링)', m6: '가슴·어깨 열기',
  b1: '맨몸 스쿼트', b2: '카프레이즈 (뒤꿈치 들기)', b3: '런지 (제자리)',
  b4: '플랭크', b5: '데드버그', b6: '빠르게 걷기',
  r1: '턱 당기기 (친턱)', r2: '견갑골 모으기 (W자 조이기)', r3: '맥켄지 신전 (엎드려 버티기)',
  r4: '버드독', r5: '브릿지',
  g1: '어드레스 셋업', g2: '하프 스윙', g3: '풀 스윙', g4: '빈 스윙 (천천히)',
  g5: '퍼팅 연습', g6: 'AI 스윙 자세 체크', g7: '어프로치 연습'
};

test('기본 루틴 24개 항목 모두 동작 가이드가 있다', () => {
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

test('가이드 그림은 assets/guides/{id}.webp 를 가리키는 img 다', () => {
  for (const id of DEFAULT_IDS) {
    const art = GUIDES[id].art('u');
    assert.match(art, /^<img class="gd-art"/, `${id} img 시작`);
    assert.ok(art.includes(`./assets/guides/${id}.webp`), `${id} 그림 경로`);
    assert.match(art, /width="512" height="341"/, `${id} 크기 지정`);
    assert.match(art, /alt=""/, `${id} 접근성(장식) alt`);
    assert.match(art, /loading="lazy"/, `${id} 지연 로딩`);
    assert.ok(!/NaN|undefined|Infinity/.test(art), `${id} 깨진 값`);
  }
});

test('그림 파일이 실제로 있고 512×341 WebP 이며 40KB 를 넘지 않는다', () => {
  for (const id of DEFAULT_IDS) {
    const file = join(ROOT, 'assets', 'guides', `${id}.webp`);
    assert.ok(existsSync(file), `${id}.webp 없음`);
    const buf = readFileSync(file);
    assert.equal(buf.slice(0, 4).toString('ascii'), 'RIFF', `${id} WebP RIFF 헤더`);
    assert.equal(buf.slice(8, 12).toString('ascii'), 'WEBP', `${id} WebP 시그니처`);
    // 청크 종류에 따라 폭·높이 위치가 다르다 (VP8X 확장 / VP8 손실 압축)
    const chunk = buf.slice(12, 16).toString('ascii');
    let w, h;
    if (chunk === 'VP8X') {
      w = 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16));
      h = 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16));
    } else {
      assert.equal(chunk, 'VP8 ', `${id} WebP 청크 ${chunk}`);
      w = (buf[26] | (buf[27] << 8)) & 0x3fff;
      h = (buf[28] | (buf[29] << 8)) & 0x3fff;
    }
    assert.equal(w, 512, `${id} 폭 ${w}`);
    assert.equal(h, 341, `${id} 높이 ${h}`);
    const kb = statSync(file).size / 1024;
    assert.ok(kb > 1 && kb <= 40, `${id} 용량 ${kb.toFixed(1)}KB`);
  }
});

test('직접 추가한 항목의 기본 그림은 글자 없는 SVG 다', () => {
  const svg = FALLBACK_GUIDE.art('u');
  assert.match(svg, /^<svg class="gd-art" viewBox="0 0 512 341"/);
  assert.match(svg, /aria-hidden="true"/);
  assert.ok(!/<text/.test(svg), '그림 안에 글자 없음');
  assert.ok(!/NaN|undefined/.test(svg));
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
  for (const id of ids) assert.match(id, /^[mbgr]\d$/);
});

test('디스크 재활 5종은 재활 파트로 분리되고 공통 안전 주의를 담았고, 골프연습에 어프로치 연습이 있다', () => {
  const appSrc = readFileSync(join(ROOT, 'app.js'), 'utf8');
  const part = key => {
    const head = `\n  ${key}: [`;
    const start = appSrc.indexOf(head);
    const end = appSrc.indexOf('\n  ]', start);
    assert.ok(start >= 0 && end > start, `DEFAULT_ROUTINE 에 ${key} 파트가 없음`);
    return appSrc.slice(start + head.length, end);
  };
  const basic = part('basic');
  const rehab = part('rehab');
  const golf = part('golf');
  for (const id of ['r1', 'r2', 'r3', 'r4', 'r5']) {
    assert.ok(rehab.includes(`id: '${id}'`), `재활 파트에 ${id} 없음`);
    assert.ok(!basic.includes(`id: '${id}'`), `기본운동에 ${id} 가 남아 있음`);
  }
  assert.ok(golf.includes("id: 'g7'") && golf.includes("name: '어프로치 연습'"), '골프연습에 어프로치 연습(g7) 없음');
  assert.ok(golf.indexOf("id: 'g7'") < golf.indexOf("id: 'g6'"), 'g6(AI 스윙 체크)는 어프로치 뒤에 있어야 함');
  assert.ok(appSrc.includes("key: 'rehab', emoji:"), 'PARTS 에 재활 파트 없음');
  const common = '통증이 팔이나 다리로 뻗치거나 저리는 느낌이 들면 해당 동작은 즉시 중단하세요.';
  for (const id of ['r1', 'r2', 'r3', 'r4', 'r5']) {
    assert.ok(GUIDES[id].cautions.includes(common), `${id} 공통 안전 주의 없음`);
  }
});

test('어프로치 연습은 이름·별칭으로도 가이드를 찾는다', () => {
  assert.equal(GUIDES.g7.title, '어프로치 연습');
  assert.equal(findGuide({ id: 'cxyz', name: '어프로치 연습' }).id, 'g7');
  assert.equal(findGuide({ id: 'cxyz', name: '어프로치' }).id, 'g7');
});

test('어프로치 연습은 10~120m 10m 단위 50개씩(12세트), 재활이 첫 파트이고 루틴 버전은 3이다', () => {
  const appSrc = readFileSync(join(ROOT, 'app.js'), 'utf8');
  const g7 = (appSrc.match(/\{ id: 'g7'[^\n]*\}/) || [''])[0];
  assert.match(g7, /target: 50, sets: 12/, 'g7 목표 50회 × 12세트');
  assert.match(g7, /note: '10~120m[^']*'/, 'g7 메모에 10~120m 범위');
  assert.ok(GUIDES.g7.steps.some(s => s.includes('120m') && s.includes('10m')), '가이드 단계에 10~120m 거리 안내');
  assert.ok(GUIDES.g7.steps.some(s => s.includes('50개')), '가이드 단계에 50개씩 안내');
  assert.match(appSrc, /const ROUTINE_VERSION = 3;/);
  const parts = appSrc.slice(appSrc.indexOf('const PARTS = ['), appSrc.indexOf('];', appSrc.indexOf('const PARTS = [')));
  const order = ["key: 'rehab'", "key: 'morning'", "key: 'basic'", "key: 'golf'"].map(k => parts.indexOf(k));
  assert.ok(order.every(i => i >= 0), 'PARTS 4개 파트');
  assert.deepEqual([...order].sort((a, b) => a - b), order, '파트 순서: 재활 → 아침 → 기본 → 골프');
});
