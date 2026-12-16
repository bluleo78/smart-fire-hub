/**
 * WD-1593: Radix 모달이 열리면 react-remove-scroll-bar 가 body[data-scroll-locked] 에
 * --removed-body-scroll-bar-size 를 건다. 커스텀 속성은 기본이 상속이라 값이 바뀔 때마다 #root 아래
 * 전체 서브트리의 스타일이 다시 계산된다(성능). index.css 의 @property 로 상속 안 함을 등록해
 * body 에만 머물고 #root·자손·포털 대화상자로는 내려가지 않는지 확인한다.
 *
 * 판정 태그 @layout — @property 등록·커스텀 속성 상속과 외부 style 요소의 cascade 는 happy-dom 이 계산하지 못해
 * vitest 로는 거짓 통과한다.
 */
import type { Page } from '@playwright/test';

import { setupAdminAuth, setupApiConnectionListMocks } from '../../fixtures/admin.fixture';
import { expect, test } from '../../fixtures/auth.fixture';

const VAR = '--removed-body-scroll-bar-size';

// 헤드리스 Chromium 은 --hide-scrollbars 로 gap 이 0px 이 된다 — 스크롤바를 되살린다(scrollbar.spec.ts 와 같은 방식, config launchOptions 는 이 파일에서 빠진다).
test.use({ launchOptions: { ignoreDefaultArgs: ['--hide-scrollbars'] } });

test.describe('모달 열림 중 스크롤바 보정 변수 상속 차단 (WD-1593)', { tag: '@layout' }, () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await setupAdminAuth(page);
    await setupApiConnectionListMocks(page);
    await page.goto('/admin/api-connections');
    await expect(page.getByRole('button', { name: /새 연결/ })).toBeVisible();
    // 문서가 짧아도 스크롤바가 항상 생기게 해 gap 이 0 이 아니게 한다(전제 단언이 이를 지킨다).
    await page.addStyleTag({ content: 'html { overflow-y: scroll; }' });
  });

  /** body·#root 와 (열려 있으면) #root 안 h1·포털 대화상자의 보정 변수 계산값을 한 번에 읽는다. */
  const readVars = (page: Page) =>
    page.evaluate((name) => {
      const read = (el: Element | null) => (el ? getComputedStyle(el).getPropertyValue(name).trim() : null);
      return {
        body: read(document.body),
        root: read(document.getElementById('root')),
        // index.css 의 @property 등록이 실제로 살아 있는지 — 계산값만으로는 #root 에 값을 고정하는 다른 방식(운영에서 재계산이 줄지 않음)과 구별되지 않는다
        registered: Array.from(document.styleSheets).some((sheet) => {
          try {
            return Array.from(sheet.cssRules).some(
              (rule) => rule instanceof CSSPropertyRule && rule.name === name && rule.inherits === false,
            );
          } catch {
            return false; // 다른 출처 시트는 읽을 수 없다
          }
        }),
        h1: read(document.querySelector('#root h1')),
        // 대화상자는 Radix 포털(body 직계) 안에 있다 — #root 안의 다른 role=dialog 를 잘못 집지 않게 포털 쪽으로 좁힌다
        dialog: read(Array.from(document.querySelectorAll('[role="dialog"]')).find((el) => !el.closest('#root')) ?? null),
      };
    }, VAR);

  test('새 연결을 열면 body 만 스크롤바 폭을 갖고 #root·자손·대화상자로는 상속되지 않는다', async ({ authenticatedPage: page }) => {
    await page.getByRole('button', { name: /새 연결/ }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await expect(page.locator('body')).toHaveAttribute('data-scroll-locked', /.*/);
    // 자손 확인 대상(페이지 제목 h1)이 있어야 아래 단언이 null 비교로 흐려지지 않는다
    await expect(page.locator('#root h1')).toBeVisible();

    const v = await readVars(page);
    // 전제: 스크롤바 폭이 실제로 있어야 거짓 통과가 아니다.
    expect(v.body).toMatch(/^\d+(\.\d+)?px$/);
    expect(v.body).not.toBe('0px');
    expect(v.registered).toBe(true);
    // 상속 안 함 — 아래 요소들은 값이 없다(빈 문자열)
    expect(v.root).toBe('');
    expect(v.h1).toBe('');
    expect(v.dialog).toBe('');
  });

  test('닫으면 잠금이 풀리고 body 값도 사라진다', async ({ authenticatedPage: page }) => {
    await page.getByRole('button', { name: /새 연결/ }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.locator('body')).not.toHaveAttribute('data-scroll-locked', /.*/);

    const v = await readVars(page);
    expect(v.body).toBe('');
    expect(v.root).toBe('');
  });
});
