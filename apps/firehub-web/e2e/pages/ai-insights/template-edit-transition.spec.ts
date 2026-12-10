import type { Page } from '@playwright/test';

import { createTemplate } from '../../factories/ai-insight.factory';
import { mockProactivePermissions, setupTemplateDetailMocks } from '../../fixtures/ai-insight.fixture';
import { expect, test } from '../../fixtures/auth.fixture';

/**
 * WD-1403 — 리포트 양식 상세의 「편집」 클릭·JSON 탭 클릭은 무거운 화면(편집 폼·섹션 트리·속성 편집기·CodeMirror)을
 * 클릭 처리 안에서 동기로 그리면 안 된다. 저사양(CPU 4x)에서 click 이벤트가 각각 약 900ms·630ms 걸려 INP 를 크게 넘었기 때문이다.
 *
 * 시간을 재면 환경마다 흔들리므로, 결정적으로 「클릭 처리와 그 직후 마이크로태스크가 끝난 시점(타이머 전)에는 새 화면이 아직 DOM 에 없다」를 확인한다.
 * 상태 변경이 독립 startTransition 이면 React 는 클릭 처리에서 동기 렌더하지 않고 클릭 뒤 스케줄러에서 쪼개 그린다 —
 * 전환이 아니면 이벤트 직후 마이크로태스크에서 동기 렌더돼 이미 DOM 에 있어 아래 확인이 false 가 된다.
 */

test.beforeEach(async ({ authenticatedPage: page }) => {
  await mockProactivePermissions(page);
});

/** 커스텀 양식 상세를 모킹하고 읽기 모드로 연다. */
async function openCustomTemplate(page: Page, id: number, name: string) {
  await setupTemplateDetailMocks(page, id, createTemplate({ id, name, builtin: false }));
  await page.goto(`/ai-insights/templates/${id}`);
  await expect(page.getByRole('heading', { name })).toBeVisible({ timeout: 10000 });
  await expect(page.getByRole('button', { name: '편집' })).toBeEnabled();
}

test.describe('WD-1403 — 편집·탭 전환은 클릭 처리 안에서 동기로 그리지 않는다', () => {
  test('「편집」 클릭 직후 같은 동기 구간에서는 편집 폼이 아직 없고, 이어서 그려진다', async ({
    authenticatedPage: page,
  }) => {
    await openCustomTemplate(page, 1403, '편집 전환 양식');

    // React 19 는 클릭 같은 이산 이벤트의 동기 렌더를 이벤트가 끝난 직후 마이크로태스크에서 flush 한다 — 그래서 마이크로태스크를 충분히 비운 뒤(타이머 전)에 확인한다.
    // 전환(transition)은 스케줄러(매크로태스크)에서 시작하므로 이 시점엔 아직 그려지지 않는다.
    const notMountedSynchronously = await page.evaluate(async () => {
      const button = Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.trim() === '편집');
      if (!button) throw new Error('편집 버튼을 찾지 못했다');
      button.click();
      for (let i = 0; i < 20; i++) await Promise.resolve();
      return document.querySelector('#tpl-name') === null;
    });
    expect(notMountedSynchronously).toBe(true);

    // 전환 렌더는 클릭 뒤에 끝난다
    await expect(page.locator('#tpl-name')).toBeVisible();
  });

  test('편집 모드에서 「JSON」 탭을 누른 직후 같은 동기 구간에서는 편집기가 아직 없고, 이어서 그려진다', async ({
    authenticatedPage: page,
  }) => {
    await openCustomTemplate(page, 1404, 'JSON 탭 전환 양식');
    await page.getByRole('button', { name: '편집' }).click();
    await expect(page.locator('#tpl-name')).toBeVisible();
    const jsonTab = page.getByRole('tab', { name: 'JSON' });
    await expect(jsonTab).toBeVisible();
    // 빌더 탭 상태에서 출발한다 — 편집기가 이미 있으면 「아직 없다」 확인이 무의미하다
    await expect(page.locator('.cm-editor')).toHaveCount(0);

    // Radix 탭은 mousedown(왼쪽 버튼, ctrl 없음)에서 값을 바꾼다
    const notMountedSynchronously = await jsonTab.evaluate(async (el) => {
      el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, ctrlKey: false }));
      for (let i = 0; i < 20; i++) await Promise.resolve();
      return document.querySelector('.cm-editor') === null;
    });
    expect(notMountedSynchronously).toBe(true);

    await expect(page.locator('.cm-editor')).toBeVisible();
  });

  test('「JSON」 전환이 그려지기 전에 「빌더」를 다시 누르면 빌더로 돌아온다 (전환 중 되돌리기가 사라지지 않는다)', async ({
    authenticatedPage: page,
  }) => {
    await openCustomTemplate(page, 1405, '탭 되돌리기 양식');
    await page.getByRole('button', { name: '편집' }).click();
    await expect(page.locator('#tpl-name')).toBeVisible();
    const jsonTab = page.getByRole('tab', { name: 'JSON' });
    const builderTab = page.getByRole('tab', { name: '빌더' });
    await expect(builderTab).toHaveAttribute('data-state', 'active');

    // 한 동기 구간 안에서 연달아 누른다 — 첫 전환이 그려지기 전이라 Tabs 의 값은 아직 「빌더」다.
    // 이때 「빌더」 클릭을 Radix 는 「이미 선택됨」으로 무시하므로, 직접 처리하지 않으면 JSON 으로 가 버린다.
    await page.evaluate(() => {
      const mousedown = (el: Element | null) => el?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, ctrlKey: false }));
      const tabs = Array.from(document.querySelectorAll('[role="tab"]'));
      mousedown(tabs.find((t) => t.textContent?.trim() === 'JSON') ?? null);
      mousedown(tabs.find((t) => t.textContent?.trim() === '빌더') ?? null);
    });

    // 대기 중이던 전환이 모두 그려질 만큼 충분히 기다린 뒤 확인한다 — 곧바로 보면 아직 전환 전의 값(빌더)이 보여 버그가 있어도 통과한다.
    // 되돌리기가 사라졌다면 이 사이 JSON 전환이 그려져 아래 단언이 실패한다.
    await page.waitForTimeout(800);

    // 전환이 모두 끝난 뒤에도 빌더 탭이고 JSON 편집기는 없다
    await expect(builderTab).toHaveAttribute('data-state', 'active');
    await expect(jsonTab).toHaveAttribute('data-state', 'inactive');
    await expect(page.locator('.cm-editor')).toHaveCount(0);
  });
});
