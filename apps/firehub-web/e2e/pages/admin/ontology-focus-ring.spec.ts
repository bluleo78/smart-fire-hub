import type { Locator } from '@playwright/test';

import { setupAdminAuth, setupOntologyMocks } from '../../fixtures/admin.fixture';
import { expect, test } from '../../fixtures/auth.fixture';
import { readFocusStyle } from '../../fixtures/keyboard-focus';

/**
 * 지식 모델 좌측 패널 목록 버튼 초점 링 E2E (WD-1590)
 * - 커스텀 네이티브 버튼이 브라우저 기본 1px 윤곽 대신 디자인 시스템 3px --ring 링을 그리는지
 *   브라우저 계산 스타일(boxShadow·outlineStyle)로 확인한다 — 클래스가 붙어도 Tailwind 가
 *   tree-shake 하면 링이 안 그려지므로 실제 렌더 결과를 봐야 한다(디자인 시스템 접근성 문서 B).
 * - 초점은 Tab 만으로 준다 — 마우스 클릭 초점은 :focus-visible 이 성립하지 않아 링을 그리지
 *   않는 것이 의도된 동작이라서다.
 * - Task 2 가 같은 describe 에 수정 모드(아웃라인) 테스트를 덧붙인다.
 */
test.describe('지식 모델 좌측 패널 초점 링 (WD-1590)', { tag: '@input' }, () => {
  /**
   * 초점 링 단언 — 세 조건을 함께 봐야 링이 완전하다:
   * 1) :focus-visible 성립(키보드 진입 초점), 2) box-shadow 에 3px 링 포함,
   * 3) outlineStyle none(기본 1px 윤곽이 3px 링과 겹쳐 그려지지 않게).
   * 링 크기는 직렬화상 `0px 0px 0px 3px <색>` 로 나타나므로 두께가 다른 box-shadow 와
   * 겹치지 않게 그 값 자체로 단언한다(WD-1590 최종 리뷰 지적).
   */
  const expectRing = async (target: Locator) => {
    const focus = await readFocusStyle(target);
    expect(focus.focusVisible).toBe(true);
    expect(focus.boxShadow).toContain('0px 0px 0px 3px');
    expect(focus.outlineStyle).toBe('none');
  };

  /**
   * 링 박스가 목록 컨테이너(overflow 스크롤 ul) 안에 들어가는지 단언한다 (리뷰 후속).
   * box-shadow 링은 버튼 테두리 바깥 3px 로 그려지는데, 스크롤 컨테이너에 여백이 없으면
   * overflow 클립에 잘려 목록 가장자리에서 링이 끊긴다 — 버튼 박스 ± 3px(링 두께)이
   * 컨테이너 박스 안에 들어가는지 좌표로 비교한다(반올림 여유 0.5px).
   * 이 테스트의 ul 은 border 가 없고 스크롤바도 뜨지 않아 border box == 패딩 박스 ==
   * overflow 클립 경계다 — border·스크롤바가 생기는 날에는 clientWidth/Height 로 재야 한다.
   */
  const expectRingInsideListBox = async (target: Locator) => {
    const boxes = await target.evaluate((el) => {
      const list = el.closest('ul');
      if (!list) return null;
      const item = el.getBoundingClientRect();
      const box = list.getBoundingClientRect();
      const cs = getComputedStyle(list);
      return {
        // 포커스 스크롤 여유(scroll-py-1) — 없으면 스크롤 중 가장자리 항목의 링이 잘린다
        scrollPadTop: cs.scrollPaddingTop,
        scrollPadBottom: cs.scrollPaddingBottom,
        ringLeft: item.left - 3,
        ringTop: item.top - 3,
        ringRight: item.right + 3,
        ringBottom: item.bottom + 3,
        boxLeft: box.left,
        boxTop: box.top,
        boxRight: box.right,
        boxBottom: box.bottom,
      };
    });
    if (!boxes) {
      throw new Error('링을 그리는 목록 항목의 위(祖)에 ul 이 있어야 한다');
    }
    expect(boxes.ringLeft).toBeGreaterThanOrEqual(boxes.boxLeft - 0.5);
    expect(boxes.ringTop).toBeGreaterThanOrEqual(boxes.boxTop - 0.5);
    expect(boxes.ringRight).toBeLessThanOrEqual(boxes.boxRight + 0.5);
    expect(boxes.ringBottom).toBeLessThanOrEqual(boxes.boxBottom + 0.5);
    // 링 두께(3px)보다 큰 포커스 스크롤 여유가 있어야 스크롤 중에도 가장자리에서 안 잘린다
    expect(parseFloat(boxes.scrollPadTop)).toBeGreaterThanOrEqual(3);
    expect(parseFloat(boxes.scrollPadBottom)).toBeGreaterThanOrEqual(3);
  };

  test(
    '뷰모드 목록 항목이 3px 링을 그린다 (WD-1590)',
    { tag: ['@layout'] }, // @layout: 링 박스가 스크롤 ul 안에 들어가는 기하 단언 포함
    async ({ authenticatedPage: page }) => {
      await setupAdminAuth(page);
      await setupOntologyMocks(page);
      await page.goto('/knowledge-graph/model');
      await expect(page.getByTestId('type-filter-panel')).toBeVisible();
      // 타입 검색 입력에 초점 후 Tab 만으로 첫 토글 버튼까지 — 마우스 클릭 금지(:focus-visible 성립 조건)
      const search = page.getByTestId('type-filter-panel').getByLabel('타입 검색');
      await search.focus();
      const toggle = page.getByTestId('type-filter-list').getByRole('button').first();
      // Tab 로 토글에 닿을 때까지 (최대 3칸: 검색 → 전체/토글 순)
      for (let i = 0; i < 3 && !(await toggle.evaluate((el) => el === document.activeElement)); i++) {
        await page.keyboard.press('Tab');
      }
      await expect(toggle).toBeFocused();
      await expectRing(toggle); // boxShadow 3px + outline none
      // 그래프 키보드 목록 첫 항목으로 계속 Tab — 페이지 전역이 아니라 대체 목록 안에서만 찾는다
      // (InstanceGraph 등 다른 [data-graph-item] 목록이 같이 뜨는 날 첫 리스트를 잘못 잡지 않게)
      const items = page.getByTestId('schema-graph-type-list').locator('[data-graph-item]');
      const first = items.first();
      for (let i = 0; i < 10 && !(await first.evaluate((el) => el === document.activeElement)); i++) {
        await page.keyboard.press('Tab');
      }
      await expect(first).toBeFocused();
      await expectRing(first);
      // 링이 스크롤 ul 밖으로 잘리지 않는지(리뷰 후속 — overflow 클립 여부는 좌표로 확인)
      await expectRingInsideListBox(first);
      // 목록 끝 항목까지 — 아래쪽 여백(pb-1)과 포커스 스크롤 여유(scroll-py-1)를 함께 검증한다
      const last = items.last();
      await page.keyboard.press('End');
      await expect(last).toBeFocused();
      await expectRing(last);
      await expectRingInsideListBox(last);
    },
  );

  test('수정 모드 아웃라인 행이 3px 링을 그린다 (WD-1590)', async ({ authenticatedPage: page }) => {
    await setupAdminAuth(page);
    await setupOntologyMocks(page);
    await page.goto('/knowledge-graph/model');
    // 아웃라인 행은 「수정 모드」 클릭 후에만 뜬다 — 진입을 빼면 빈 셀렉터로 false-positive
    await page.getByRole('button', { name: '수정 모드' }).click();
    const entityRow = page.getByTestId('outline-entity-2').first();
    await expect(entityRow).toBeVisible();
    // 아웃라인 「타입 검색」 입력 → Tab → 행 (수정 모드 아웃라인 검색 입력 뒤가 행)
    const entitySearch = page.getByTestId('model-outline').getByLabel('타입 검색');
    await entitySearch.focus();
    for (let i = 0; i < 5 && !(await entityRow.evaluate((el) => el === document.activeElement)); i++) {
      await page.keyboard.press('Tab');
    }
    await expect(entityRow).toBeFocused();
    await expectRing(entityRow);
    // 관계 행: 「관계 검색」 입력 → Tab 루프(최대 5) → expectRing
    const relationRow = page.getByTestId('outline-relation-1').first();
    await expect(relationRow).toBeVisible();
    const relationSearch = page.getByTestId('model-outline').getByLabel('관계 검색');
    await relationSearch.focus();
    for (let i = 0; i < 5 && !(await relationRow.evaluate((el) => el === document.activeElement)); i++) {
      await page.keyboard.press('Tab');
    }
    await expect(relationRow).toBeFocused();
    await expectRing(relationRow);
  });

  // 「전체」 리셋 링크 — 같은 패널이라 결함 클래스는 같지만 활성 필터가 있어야 뜬다.
  // 계획의 라이브 5번째 측점이라 E2E 로도 남겨 근거를 닫는다(WD-1590 최종 리뷰 지적).
  test('뷰모드 「전체」 리셋 링크가 3px 링을 그린다 (WD-1590)', async ({ authenticatedPage: page }) => {
    await setupAdminAuth(page);
    await setupOntologyMocks(page);
    await page.goto('/knowledge-graph/model');
    await expect(page.getByTestId('type-filter-panel')).toBeVisible();
    // 타입 하나를 끄면 헤더에 「전체」 링크가 노출된다(마우스 클릭은 설치용 — 초점 단언은 Tab 로만)
    await page.getByTestId('type-filter-list').getByRole('button').first().click();
    const allReset = page.getByTestId('type-filter-panel').getByRole('button', { name: '전체' });
    await expect(allReset).toBeVisible();
    // 「전체」는 검색 입력보다 앞에 있으므로 검색에서 Shift+Tab 으로 뒤로 돌아간다
    await page.getByTestId('type-filter-panel').getByLabel('타입 검색').focus();
    for (let i = 0; i < 2 && !(await allReset.evaluate((el) => el === document.activeElement)); i++) {
      await page.keyboard.press('Shift+Tab');
    }
    await expect(allReset).toBeFocused();
    await expectRing(allReset);
  });
});