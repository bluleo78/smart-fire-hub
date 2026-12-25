import { createTemplate, createTemplateSection } from '../../factories/ai-insight.factory';
import { mockProactivePermissions } from '../../fixtures/ai-insight.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';

/**
 * 리포트 양식 저장 — 섹션 라벨·타입 검증 (WD-1625)
 * 빈 라벨은 저장을 막고 토스트를 알린다. type 이 생략된 섹션은 저장을 막지 않는다.
 * 저장 자체(POST/PUT)는 mock 으로 잡아 요청 도착만 확인한다(서버 검증이 아니라 화면 검증).
 */

test.beforeEach(async ({ authenticatedPage: page }) => {
  await mockProactivePermissions(page);
});

test.describe('리포트 양식 저장 — 섹션 라벨·타입 검증 (WD-1625)', () => {
  test('빈 라벨 → 토스트가 뜨고 저장 요청은 나가지 않는다', { tag: ['@flow'] }, async ({ authenticatedPage: page }) => {
    const template = createTemplate({
      id: 100,
      name: '라벨 검증 템플릿',
      builtin: false,
      sections: [createTemplateSection({ key: 'summary', type: 'text', label: '요약' })],
    });
    await mockApi(page, 'GET', '/api/v1/proactive/templates/100', template);
    await mockApi(page, 'GET', '/api/v1/proactive/templates', [template]);
    await mockApi(page, 'GET', '/api/v1/proactive/messages/unread-count', { count: 0 });
    const saveCapture = await mockApi(
      page,
      'PUT',
      '/api/v1/proactive/templates/100',
      { id: 100, updatedAt: '2024-01-01T00:00:00Z' },
      { capture: true },
    );

    await page.goto('/ai-insights/templates/100');
    await expect(page.getByRole('heading', { name: '라벨 검증 템플릿' })).toBeVisible({ timeout: 10000 });
    await page.getByRole('button', { name: '편집' }).click();
    // 섹션 행을 고르면 속성 편집기에 Label 칸이 열린다.
    // 「편집」은 전환(startTransition)으로 늦게 그려져 읽기 화면의 미리보기에도 같은 글자가 잠시 남는다 —
    // 글자로 찾으면 그 미리보기를 누르게 되므로(WD-1890) 편집 화면에만 있는 행(버튼 역할)으로 찾는다.
    await page.getByRole('button', { name: '요약', exact: true }).click();

    const labelInput = page.getByLabel('Label', { exact: true });
    await expect(labelInput).toHaveValue('요약');
    await labelInput.fill('');

    await page.getByRole('button', { name: '저장', exact: true }).click();

    await expect(page.locator('[data-sonner-toast]')).toHaveText(/이름\(label\)이 비어 있습니다/);
    expect(saveCapture.requests).toHaveLength(0);
  });

  test('type 이 없는 섹션은 저장을 막지 않는다', { tag: ['@flow'] }, async ({ authenticatedPage: page }) => {
    const template = createTemplate({
      id: 101,
      name: '타입 생략 템플릿',
      builtin: false,
      sections: [
        { key: 'a', label: '요약' } as never,
        { key: 'b', label: '상세', children: [] } as never,
      ],
    });
    await mockApi(page, 'GET', '/api/v1/proactive/templates/101', template);
    await mockApi(page, 'GET', '/api/v1/proactive/templates', [template]);
    await mockApi(page, 'GET', '/api/v1/proactive/messages/unread-count', { count: 0 });
    const saveCapture = await mockApi(
      page,
      'PUT',
      '/api/v1/proactive/templates/101',
      { id: 101, updatedAt: '2024-01-01T00:00:00Z' },
      { capture: true },
    );

    await page.goto('/ai-insights/templates/101');
    await expect(page.getByRole('heading', { name: '타입 생략 템플릿' })).toBeVisible({ timeout: 10000 });

    // JSON 탭에서 type 이 없는 섹션을 그대로 저장한다
    await page.getByRole('button', { name: '편집' }).click();
    await page.getByRole('tab', { name: 'JSON' }).click();
    const editor = page.getByRole('textbox', { name: '양식 JSON 편집' });
    await editor.click();
    await editor.press('ControlOrMeta+a');
    await page.keyboard.insertText(
      '{\n  "sections": [\n    { "key": "a", "label": "요약" },\n    { "key": "b", "label": "상세" }\n  ]\n}',
    );

    await page.getByRole('button', { name: '저장', exact: true }).click();

    const captured = await saveCapture.waitForRequest();
    expect(captured.payload).toBeTruthy();
    // payload.sections 가 type 이 없는 두 섹션 그대로인지 단언한다
    expect((captured.payload as { sections: unknown[] }).sections).toEqual([
      { key: 'a', label: '요약' },
      { key: 'b', label: '상세' },
    ]);
  });

  test('객체가 아닌 섹션 — 저장 차단 + 조상 경로 안내', { tag: ['@flow'] }, async ({ authenticatedPage: page }) => {
    const template = createTemplate({
      id: 103,
      name: '형식 검증 템플릿',
      builtin: false,
      sections: [createTemplateSection({ key: 'summary', type: 'text', label: '요약' })],
    });
    await mockApi(page, 'GET', '/api/v1/proactive/templates/103', template);
    await mockApi(page, 'GET', '/api/v1/proactive/templates', [template]);
    await mockApi(page, 'GET', '/api/v1/proactive/messages/unread-count', { count: 0 });
    const putCapture = await mockApi(page, 'PUT', '/api/v1/proactive/templates/103', template, { capture: true });

    await page.goto('/ai-insights/templates/103');
    await expect(page.getByRole('heading', { name: '형식 검증 템플릿' })).toBeVisible({ timeout: 10000 });
    await page.getByRole('button', { name: '편집' }).click();
    await page.getByRole('tab', { name: 'JSON' }).click();
    const editor = page.getByRole('textbox', { name: '양식 JSON 편집' });
    await editor.click();
    await editor.press('ControlOrMeta+a');
    await page.keyboard.insertText(
      '{\n  "sections": [\n    { "key": "grp", "type": "group", "label": "그룹", "children": [123] }\n  ]\n}',
    );

    await page.getByRole('button', { name: '저장', exact: true }).click();

    await expect(page.locator('[data-sonner-toast]')).toHaveText(/섹션 형식이 올바르지 않습니다/);
    expect(putCapture.requests).toHaveLength(0);
  });

  test('알 수 없는 타입 JSON 탭에서 빌더 탭 클릭 → 토스트 + JSON 탭 유지', { tag: ['@flow'] }, async ({ authenticatedPage: page }) => {
    const template = createTemplate({
      id: 102,
      name: '알 수 없는 타입 템플릿',
      builtin: false,
      sections: [createTemplateSection({ key: 'summary', type: 'text', label: '요약' })],
    });
    await mockApi(page, 'GET', '/api/v1/proactive/templates/102', template);
    await mockApi(page, 'GET', '/api/v1/proactive/templates', [template]);
    await mockApi(page, 'GET', '/api/v1/proactive/messages/unread-count', { count: 0 });

    await page.goto('/ai-insights/templates/102');
    await expect(page.getByRole('heading', { name: '알 수 없는 타입 템플릿' })).toBeVisible({ timeout: 10000 });
    await page.getByRole('button', { name: '편집' }).click();
    await page.getByRole('tab', { name: 'JSON' }).click();
    const editor = page.getByRole('textbox', { name: '양식 JSON 편집' });
    await editor.click();
    await editor.press('ControlOrMeta+a');
    await page.keyboard.insertText(
      '{\n  "sections": [\n    { "key": "a", "type": "bogus", "label": "요약" }\n  ]\n}',
    );

    await page.getByRole('tab', { name: '빌더' }).click();

    await expect(page.locator('[data-sonner-toast]')).toHaveText(/알 수 없는 타입/);
    await expect(page.getByRole('tab', { name: 'JSON' })).toHaveAttribute('aria-selected', 'true');
  });
});

/**
 * 저장이 막힌 섹션으로 데려가기 (WD-1992) — 접힌 그룹을 펴고 하위 행을 골라 Label 칸에 초점을 준다.
 * 초점 이동과 「화면 안에 보임」은 실제 브라우저에서만 잴 수 있다. 두 열(1280)과 한 열(390) 모두 본다.
 */
test.describe('리포트 양식 저장 — 빈 Label 칸으로 초점 (WD-1992)', () => {
  for (const viewport of [{ width: 1280, height: 900 }, { width: 390, height: 844 }]) {
    test(`접힌 그룹 안 빈 Label 로 간다 (${viewport.width}px)`, { tag: ['@input'] }, async ({ authenticatedPage: page }) => {
      await page.setViewportSize(viewport);
      const template = createTemplate({
        id: 104,
        name: '접힌 그룹 템플릿',
        builtin: false,
        sections: [
          createTemplateSection({ key: 'summary', label: '요약' }),
          createTemplateSection({ key: 'grp', type: 'group', label: '묶음', children: [createTemplateSection({ key: 'child', label: '' })] }),
        ],
      });
      await mockApi(page, 'GET', '/api/v1/proactive/templates/104', template);
      await mockApi(page, 'GET', '/api/v1/proactive/templates', [template]);
      await mockApi(page, 'GET', '/api/v1/proactive/messages/unread-count', { count: 0 });
      const putCapture = await mockApi(page, 'PUT', '/api/v1/proactive/templates/104', template, { capture: true });

      await page.goto('/ai-insights/templates/104');
      await expect(page.getByRole('heading', { name: '접힌 그룹 템플릿' })).toBeVisible({ timeout: 10000 });
      await page.getByRole('button', { name: '편집' }).click();
      await page.getByRole('button', { name: '묶음 접기' }).click();
      const rows = page.getByTestId('section-tree-item');
      await expect(rows).toHaveCount(2);

      await page.getByRole('button', { name: '저장', exact: true }).press('Enter');

      // 그룹이 펴져 하위 행이 보이고, 그 행이 선택된다
      await expect(rows).toHaveCount(3);
      await expect(rows.nth(2)).toHaveAttribute('aria-pressed', 'true');
      const labelInput = page.getByLabel('Label', { exact: true });
      await expect(labelInput).toBeFocused();
      await expect(labelInput).toBeInViewport();
      await expect(labelInput).toHaveAttribute('aria-invalid', 'true');
      await expect(page.locator('[data-sonner-toast]')).toHaveText(/이름\(label\)이 비어 있습니다/);
      expect(putCapture.requests).toHaveLength(0);
    });
  }

  test('섹션이 많으면 트리도 그 행이 보이게 스크롤한다 (1280px)', { tag: ['@input'] }, async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    const template = createTemplate({
      id: 105,
      name: '긴 템플릿',
      builtin: false,
      sections: Array.from({ length: 40 }, (_, i) => createTemplateSection({ key: `s${i}`, label: i === 39 ? '' : `섹션 ${i}` })),
    });
    await mockApi(page, 'GET', '/api/v1/proactive/templates/105', template);
    await mockApi(page, 'GET', '/api/v1/proactive/templates', [template]);
    await mockApi(page, 'GET', '/api/v1/proactive/messages/unread-count', { count: 0 });

    await page.goto('/ai-insights/templates/105');
    await expect(page.getByRole('heading', { name: '긴 템플릿' })).toBeVisible({ timeout: 10000 });
    await page.getByRole('button', { name: '편집' }).click();
    const last = page.getByTestId('section-tree-item').nth(39);
    await expect(last).not.toBeInViewport();

    await page.getByRole('button', { name: '저장', exact: true }).press('Enter');

    await expect(last).toHaveAttribute('aria-pressed', 'true');
    await expect(last).toBeInViewport();
    const labelInput = page.getByLabel('Label', { exact: true });
    await expect(labelInput).toBeFocused();
    await expect(labelInput).toBeInViewport();
  });
});

/**
 * 겹친 Key 로 저장이 막히면 그 섹션의 Key 칸으로 간다 (WD-1992 리뷰 후속) — 초점과 「칸·오류가 화면 안에 보임」을 잰다.
 */
test.describe('리포트 양식 저장 — 겹친 Key 칸으로 초점 (WD-1992 리뷰 후속)', () => {
  for (const viewport of [{ width: 1280, height: 900 }, { width: 390, height: 844 }]) {
    test(`접힌 그룹 안 겹친 Key 로 간다 (${viewport.width}px)`, { tag: ['@input'] }, async ({ authenticatedPage: page }) => {
      await page.setViewportSize(viewport);
      const template = createTemplate({
        id: 106,
        name: '겹친 Key 템플릿',
        builtin: false,
        sections: [
          createTemplateSection({ key: 'summary', label: '요약' }),
          createTemplateSection({ key: 'grp', type: 'group', label: '묶음', children: [createTemplateSection({ key: 'summary', label: '하위 요약' })] }),
        ],
      });
      await mockApi(page, 'GET', '/api/v1/proactive/templates/106', template);
      await mockApi(page, 'GET', '/api/v1/proactive/templates', [template]);
      await mockApi(page, 'GET', '/api/v1/proactive/messages/unread-count', { count: 0 });
      const putCapture = await mockApi(page, 'PUT', '/api/v1/proactive/templates/106', template, { capture: true });

      await page.goto('/ai-insights/templates/106');
      await expect(page.getByRole('heading', { name: '겹친 Key 템플릿' })).toBeVisible({ timeout: 10000 });
      await page.getByRole('button', { name: '편집' }).click();
      await page.getByRole('button', { name: '묶음 접기' }).click();
      const rows = page.getByTestId('section-tree-item');
      await expect(rows).toHaveCount(2);

      await page.getByRole('button', { name: '저장', exact: true }).press('Enter');

      await expect(page.locator('[data-sonner-toast]')).toHaveText(/섹션 Key가 중복되었습니다: "summary" \(묶음 하위\)/);
      await expect(rows).toHaveCount(3);
      await expect(rows.nth(2)).toHaveAttribute('aria-pressed', 'true');
      const keyInput = page.getByLabel('Key', { exact: true });
      await expect(keyInput).toBeFocused();
      await expect(keyInput).toBeInViewport();
      await expect(page.getByText('다른 섹션과 겹치는 Key입니다.')).toBeInViewport();
      expect(putCapture.requests).toHaveLength(0);
    });
  }
});
