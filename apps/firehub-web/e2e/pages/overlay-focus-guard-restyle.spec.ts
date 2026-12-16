import type { CDPSession, Page } from '@playwright/test';

import { PROSE_SIBLING_TARGETS, rewriteProseSiblingSelectors } from '../../src/vite-plugins/prose-sibling-selectors';
import { expect, test } from '../fixtures/auth.fixture';

/**
 * 오버레이 포커스 가드 삽입 시 스타일 재계산 범위 가드 (WD-1594).
 *
 * Radix 오버레이는 body 맨 앞에 포커스 가드 span 을 끼운다. typography 의 `.prose :where(h2 + *)` 처럼
 * 대상이 `*` 인 형제 규칙이 있으면 Blink 가 문서 전체 스타일을 다시 계산한다.
 * 이 시험은 Chromium 의 실제 동작(CDP 트레이스 UpdateLayoutTree 의 elementCount)을 재므로
 * happy-dom 으로는 대신할 수 없다(스타일 재계산을 못 잰다) — 그래서 @layout E2E 다.
 * 로그인·API 없이 page.setContent 만 쓴다.
 */

/** typography 가 만드는 원본 규칙(압축 전 꼴) */
const ORIGINAL_RULE =
  '.prose :where(h2 + *):not(:where([class~="not-prose"], [class~="not-prose"] *)){margin-top:0}';

/**
 * 앱에는 `[&~*]:h-7` 같은 일반 형제(~) 유틸 규칙이 있다. 이런 규칙이 있어야 Blink 가 body 첫 자식 삽입을
 * 형제 무효화 대상으로 삼아, 대상이 `*` 인 typography 규칙이 #root 서브트리 전체 재계산으로 번진다(실측 확인).
 * 이 규칙이 없으면 원본 규칙도 재계산이 1건이라 전제가 재현되지 않는다.
 */
const SIBLING_COMBINATOR_RULE = '.never-present{& ~ *{height:7px}}';

/**
 * 재계산 대상 요소 수를 키우기 위한 #root 아래 요소 수. 채움 한 칸이 요소 3개(div·span·a)라 총 360개쯤이 되고,
 * 단언 임계값(원본 > 100, 재작성 <= 20)은 이 수에서 나온다 — FILLER_COUNT 를 줄이면 임계값도 같이 본다.
 * 채움 태그(div·span·a)는 PROSE_SIBLING_TARGETS 와 겹치면 안 된다(겹치면 재작성 뒤에도 재계산 대상이 된다).
 */
const FILLER_COUNT = 120;
const FILLER_TAGS = ['div', 'span', 'a'];

/** 한 번의 삽입으로 일어난 UpdateLayoutTree 중 가장 큰 elementCount 를 잰다 */
async function measureInsertRecalc(page: Page, cdp: CDPSession): Promise<number> {
  const events: Array<{ name?: string; args?: { elementCount?: number } }> = [];
  cdp.on('Tracing.dataCollected', (d) => events.push(...d.value));
  await cdp.send('Tracing.start', { categories: 'devtools.timeline', transferMode: 'ReportEvents' });
  await page.evaluate(() => {
    const guard = document.createElement('span');
    guard.setAttribute('data-radix-focus-guard', '');
    document.body.insertBefore(guard, document.body.firstChild);
    // 스타일을 즉시 확정시켜 재계산이 트레이스 구간 안에서 일어나게 한다
    return document.body.offsetHeight;
  });
  const done = new Promise((resolve) => cdp.once('Tracing.tracingComplete', resolve));
  await cdp.send('Tracing.end');
  await done;
  return Math.max(
    0,
    ...events.filter((e) => e.name === 'UpdateLayoutTree').map((e) => e.args?.elementCount ?? 0),
  );
}

/** 주어진 규칙 CSS 로 문서를 만들고 가드 삽입 재계산 수와 h2 뒤 p 의 margin-top 을 돌려준다 */
async function run(page: Page, css: string) {
  const filler = Array.from(
    { length: FILLER_COUNT },
    (_, i) => `<div><span>항목 ${i}</span><a>x</a></div>`,
  ).join('');
  await page.setContent(
    `<!doctype html><html><body><div id="root">${filler}<div class="prose"><h2>제목</h2><p id="after">본문</p></div></div></body></html>`,
  );
  // 규칙이 margin-top 0 으로 덮는지 보려고 p 의 위 여백을 키운다. :where(.prose p) 는 특이도 0 이라
  // 더 높은 특이도의 .prose :where(h2 + …) 규칙이 이긴다
  await page.addStyleTag({ content: ':where(.prose p){margin-top:20px}' + SIBLING_COMBINATOR_RULE + css });
  // 스타일 시트 추가에 따른 재계산은 트레이스 밖에서 끝내 둔다
  await page.evaluate(() => document.body.offsetHeight);
  const cdp = await page.context().newCDPSession(page);
  try {
    const elementCount = await measureInsertRecalc(page, cdp);
    const marginTop = await page.evaluate(
      () => getComputedStyle(document.querySelector('#after') as Element).marginTop,
    );
    return { elementCount, marginTop };
  } finally {
    await cdp.detach();
  }
}

test.describe('포커스 가드 삽입 재계산 범위 (WD-1594)', { tag: '@layout' }, () => {
  test('원본 규칙은 문서 전체를 다시 계산한다(전제)', async ({ page }) => {
    // 채움 태그가 대상 태그 목록과 겹치면 재작성 규칙도 채움을 다시 매칭해 아래 시험 수치가 흐려진다
    const targets = PROSE_SIBLING_TARGETS.split(',');
    for (const tag of FILLER_TAGS) expect(targets).not.toContain(tag);
    const { elementCount } = await run(page, ORIGINAL_RULE);
    // 측정 당시(Playwright 번들 Chromium) 원본은 약 360개. 이 단언만 깨지면 앱 회귀가 아니라 Blink 무효화 방식이 바뀐 것이다
    expect(elementCount, 'Chromium 의 형제 무효화 방식이 바뀌어 결함 전제가 재현되지 않는다 — 이 시험의 전제를 다시 재야 한다').toBeGreaterThan(100);
  });

  test('재작성 규칙은 재계산을 좁히고 margin-top 0 뜻은 그대로다', async ({ page }) => {
    const { elementCount, marginTop } = await run(page, rewriteProseSiblingSelectors(ORIGINAL_RULE));
    expect(elementCount).toBeLessThanOrEqual(20);
    expect(marginTop).toBe('0px');
  });
});
