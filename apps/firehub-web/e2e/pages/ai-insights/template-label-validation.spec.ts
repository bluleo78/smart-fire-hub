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
