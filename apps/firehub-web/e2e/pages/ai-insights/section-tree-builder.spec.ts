import type { Page } from '@playwright/test';

import { createTemplate, createTemplateSection } from '../../factories/ai-insight.factory';
import { mockProactivePermissions } from '../../fixtures/ai-insight.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';

/**
 * 섹션 트리 대표 흐름 E2E(WD-1438) — 템플릿 상세 → 편집 → 그룹 추가 → 저장 PUT payload 까지 실제 앱 배선을 한 번 지난다.
 * 판정 `@flow`: 섹션 트리는 템플릿 상세 화면 안 컴포넌트라 화면 @wiring 은 template-detail.spec.ts 의 1건이 맡고,
 * 이 시험은 트리 편집 → 폼 저장 → API 로 이어지는 화면 안 흐름의 대표다.
 * 추가·삭제·이름 바꾸기·접기·선택·key 중복은 SectionTreeBuilder.test.tsx(vitest)로 옮겼다.
 */

// 생성·편집·삭제·복제·실행 버튼은 proactive:write 가 있어야 보인다(WD-133) — 이 spec 은 쓰기 권한 사용자를 전제로 한다.
test.beforeEach(async ({ authenticatedPage: page }) => {
  await mockProactivePermissions(page);
});

test.describe('리포트 템플릿 섹션 트리 빌더', () => {
  /** 공통 모킹 헬퍼 — 커스텀 리포트 양식 + 업데이트 API 캡처 */
  async function setupEditableTemplate(page: Page) {
    const template = createTemplate({
      id: 10,
      name: '섹션 트리 편집 템플릿',
      builtin: false,
      sections: [
        createTemplateSection({ key: 'summary', type: 'text', label: '요약 섹션' }),
        createTemplateSection({
          key: 'details',
          type: 'list',
          label: '상세 목록',
          instruction: '주요 항목을 나열하세요.',
        }),
      ],
    });
    await mockApi(page, 'GET', '/api/v1/proactive/templates/10', template);
    await mockApi(page, 'GET', '/api/v1/proactive/templates', [template]);
    await mockApi(page, 'GET', '/api/v1/proactive/messages/unread-count', { count: 0 });
    const updateCapture = await mockApi(
      page,
      'PUT',
      '/api/v1/proactive/templates/10',
      { ...template },
      { capture: true },
    );
    return { template, updateCapture };
  }

  test('저장 시 편집한 sections 가 PUT payload 에 반영된다', { tag: ['@flow', '@smoke'] }, async ({ authenticatedPage: page }) => {
    const { updateCapture } = await setupEditableTemplate(page);

    await page.goto('/ai-insights/templates/10');
    await expect(page.getByRole('heading', { name: '섹션 트리 편집 템플릿' })).toBeVisible({ timeout: 10000 });
    await page.getByRole('button', { name: '편집' }).click();

    // 그룹 추가 → 트리에 "새 그룹" 이 생긴다
    await page.getByRole('button', { name: /그룹 추가/ }).click();
    await expect(page.getByText('새 그룹').first()).toBeVisible();

    // 저장 버튼 클릭 (편집 모드, 기존 템플릿 → "저장")
    await page.getByRole('button', { name: '저장', exact: true }).click();

    // PUT payload 검증 — sections 에 group_1 이 포함되어야 한다
    const captured = await updateCapture.waitForRequest();
    const payload = captured.payload as {
      sections: Array<{ key: string; type: string }>;
    };
    expect(payload.sections).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ key: 'summary', type: 'text' }),
        expect.objectContaining({ key: 'details', type: 'list' }),
        expect.objectContaining({ key: 'group_1', type: 'group' }),
      ]),
    );
  });
});
