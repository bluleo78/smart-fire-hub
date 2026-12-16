import type { Locator } from '@playwright/test';

import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { readFocusStyle, tabUntilFocused } from '../../fixtures/keyboard-focus';
import { grantPipelinePermissions } from '../../fixtures/pipeline.fixture';

/**
 * 파이프라인 생성기(/pipelines/new) Tab 초점 링 E2E (WD-1592)
 * - 브레드크럼 링크·빈 상태 「스텝 추가」·노드 「다음 스텝 추가」·「스텝 삭제」·다이어그램 컨트롤 3버튼이
 *   브라우저 기본 1px 윤곽(outline: auto) 대신 디자인 시스템 3px --ring 링을 그리는지 계산 스타일로 확인한다.
 * - happy-dom 은 계산 스타일을 재지 못하고, 클래스가 붙어도 Tailwind 가 tree-shake 하면 실제 렌더에 링이
 *   없으므로 브라우저 계산 boxShadow 로 본다(WD-1590 최종 리뷰 지적).
 * - 초점은 Tab 만으로 준다 — 마우스 클릭 초점은 :focus-visible 이 성립하지 않아 링을 그리지 않는 것이
 *   의도된 동작이라서다(클릭 단언 없음).
 */
test.describe('파이프라인 생성기 초점 링 (WD-1592)', { tag: '@input' }, () => {
  /**
   * 초점 링 단언 — 세 조건이 함께 성립해야 링이 완전하다:
   * 1) :focus-visible 성립(키보드로만 준 초점), 2) box-shadow 에 3px 링 포함(트리 안전한 실제 렌더 결과),
   * 3) outline none(브라우저 기본 1px 윤곽이 3px 링과 겹쳐 그려지지 않게).
   * 링 크기는 직렬화상 `0px 0px 0px 3px <색>` 로 나타나므로 그 값 자체로 단언한다(WD-1590 과 같은 형식).
   * 링 색도 본다 — 기하 프리픽스만 맞고 ring-ring 이 빠져 currentColor 등 다른 색으로 바뀌는 회귀는 잡지 못해서다.
   * --ring 은 oklch 일 수 있어 임시 요소에 color 로 넣어 계산색(rgb)을 얻는다(e2e/fixtures/focus-ring.ts 와 같은 기법).
   */
  const expectRing = async (target: Locator) => {
    const focus = await readFocusStyle(target);
    expect(focus.focusVisible).toBe(true);
    expect(focus.boxShadow).toContain('0px 0px 0px 3px');
    expect(focus.outlineStyle).toBe('none');
    const ringColor = await target.evaluate((node) => {
      const probe = node.ownerDocument.createElement('span');
      probe.style.color = 'var(--ring)';
      node.ownerDocument.body.appendChild(probe);
      const color = getComputedStyle(probe).color;
      probe.remove();
      return color;
    });
    expect(focus.boxShadow, '링 색이 --ring 계산색이어야 한다 (WD-1592)').toContain(ringColor);
  };

  // 새 파이프라인(/pipelines/new)은 상세 조회가 없어 진입에 필요한 데이터셋 목록만 모킹한다 —
  // pipeline-editor-add-step-focus.spec.ts 와 같은 셋업. 권한은 노드·컨트롤 버튼이 보여야 해서 준다.
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await grantPipelinePermissions(page);
    await mockApi(page, 'GET', '/api/v1/datasets', {
      content: [],
      page: 0,
      size: 1000,
      totalElements: 0,
      totalPages: 0,
    });
  });

  test('브레드크럼 「파이프라인」 링크가 3px 링을 그린다', async ({ authenticatedPage: page }) => {
    await page.goto('/pipelines/new');
    // 현재 위치 nav 는 Breadcrumb 자체(aria-label="현재 위치") — 사이드바의 「파이프라인」 링크와
    // 섞이지(strict mode 위반) 않게 그 nav 안에서만 찾는다
    const breadcrumbNav = page.getByRole('navigation', { name: '현재 위치' });
    await expect(breadcrumbNav).toBeVisible();
    // 목록으로 돌아가는 첫 항목 링크 — 마지막 항목(새 파이프라인)은 현재 위치라 링크가 아니다
    const breadcrumbLink = breadcrumbNav.getByRole('link', { name: '파이프라인' });
    await tabUntilFocused(page, breadcrumbLink);
    await expectRing(breadcrumbLink);
  });

  test('빈 상태 「스텝 추가」 버튼이 3px 링을 그린다', async ({ authenticatedPage: page }) => {
    await page.goto('/pipelines/new');
    await expect(page.getByText('첫 번째 스텝을 추가하세요')).toBeVisible();
    // 스텝이 없을 때는 이 버튼이 하나뿐이다(툴바 「스텝 추가」는 스텝이 생긴 뒤에야 그려진다) —
    // exact 로 「다음 스텝 추가」 등 다른 추가 버튼과 섞이지 않는다
    const addButton = page.getByRole('button', { name: '스텝 추가', exact: true });
    await tabUntilFocused(page, addButton);
    await expectRing(addButton);
  });

  test('노드 「다음 스텝 추가」·「스텝 삭제」와 다이어그램 컨트롤 3버튼이 3px 링을 그린다', async ({
    authenticatedPage: page,
  }) => {
    await page.goto('/pipelines/new');
    await expect(page.getByText('첫 번째 스텝을 추가하세요')).toBeVisible();
    // 스텝 #1 을 만든다 — 이 클릭은 설치용일 뿐, 초점 단언은 아래 Tab 로만 한다
    await page.getByRole('button', { name: '스텝 추가', exact: true }).click();
    await expect(page.locator('.react-flow__node')).toHaveCount(1);
    await expect(page.locator('.react-flow__controls')).toBeVisible();
    // 스텝 추가 후에는 지연 설정 패널이 따라잡으면서 이름 입력으로 초점을 한 번 뺏는다(PipelineEditorPage — 스텝 이름 예약 초점).
    // 이 예약 초점이 끝나기 전에 Tab 하면 도착 뒤에 뺏겨 focusVisible 단언이 흔들리므로, 먼저 소진하고 나서 Tab 한다.
    await expect(page.getByPlaceholder('스텝 이름')).toBeFocused();

    // 노드 카드 안의 추가·삭제 버튼 — 한 스텝이라 각각 하나씩이라 strict mode 로 안전하다
    const node = page.locator('.react-flow__node').first();
    const addAfter = node.getByRole('button', { name: '다음 스텝 추가' });
    const deleteStep = node.getByRole('button', { name: '스텝 삭제' });
    await tabUntilFocused(page, addAfter);
    await expectRing(addAfter);
    await tabUntilFocused(page, deleteStep);
    await expectRing(deleteStep);

    // xyflow 가 렌더링한 컨트롤 3버튼(확대 제외) — 컨트롤 영역 안에서만 찾아 다른 「전체 보기」와 섞이지 않는다
    const controls = page.locator('.react-flow__controls');
    for (const name of ['축소', '전체 보기', '상호작용 잠금/해제']) {
      const button = controls.getByRole('button', { name });
      await tabUntilFocused(page, button);
      await expectRing(button);
    }
  });
});
