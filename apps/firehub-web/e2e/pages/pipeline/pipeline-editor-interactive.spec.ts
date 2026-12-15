/**
 * 파이프라인 에디터 상호작용 E2E 테스트 — 브라우저가 필요한 것만 남긴다(WD-1439).
 *
 * 첫 스텝 추가·이름 칸·저장 본문·DAG 컨트롤 라벨·수정 취소 확인 창은 vitest 로 옮겼다(src/pages/pipeline/PipelineEditorPage.basics.test.tsx).
 * 남긴 것:
 *  - 카드가 서로 겹치지 않음(#668)·엣지 화살표(#88) — 노드 크기·엣지는 happy-dom 이 그리지 않아 vitest 에서 거짓 통과한다(@layout)
 *  - 사이드바 링크·브라우저 뒤로 가기가 미저장 가드에 막히는 흐름(#550·#562) — 앱 셸과 실제 history 가 필요하다(@flow)
 */

import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { clickToolbarAddStep, grantPipelinePermissions, setupPipelineEditorMocks, setupPipelineMocks } from '../../fixtures/pipeline.fixture';

test.describe('파이프라인 에디터 — 상호작용', () => {
  // 실행·수정·트리거 편집 버튼은 권한이 있을 때만 보인다(WD-219) — 기본 인증 fixture 는 권한이 비어 있어 모든 쓰기 권한을 준다.
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await grantPipelinePermissions(page);
  });

  /** 신규 파이프라인 에디터는 /pipelines/new 로 진입한다. 데이터셋 목록만 있으면 된다. */
  async function setupNewEditorMocks(
    page: import('@playwright/test').Page,
  ) {
    await mockApi(page, 'GET', '/api/v1/datasets', {
      content: [],
      page: 0,
      size: 1000,
      totalElements: 0,
      totalPages: 0,
    });
  }

  /**
   * 회귀 테스트: #668 — "스텝 추가"로 3개 이상 연속 생성 시 카드가 서로 겹치지 않아야 한다.
   *
   * 버그 원인: handleAddStep이 x:0~400, y:0~300 완전 랜덤 좌표만 사용해 카드(가로 220px)가
   * 겹칠 확률이 매우 높았다. 수정 후에는 마지막 스텝 위치에서 오프셋을 주는 계단식 배치라
   * 연속으로 추가해도 바운딩 박스가 서로 겹치지 않아야 한다.
   */
  test('스텝을 3개 연속 추가해도 카드가 서로 겹치지 않는다 (#668)', { tag: '@layout' }, async ({
    authenticatedPage: page,
  }) => {
    await setupNewEditorMocks(page);

    await page.goto('/pipelines/new');

    // 스텝 3개 연속 추가 → ADD_STEP 3번 dispatch
    await clickToolbarAddStep(page);
    await expect(page.getByRole('button', { name: '자동 정렬' })).toBeVisible();
    await clickToolbarAddStep(page);
    await clickToolbarAddStep(page);

    await expect(page.locator('.react-flow__node')).toHaveCount(3);
    // 툴바 ADD_STEP 만 눌렀다면 독립 스텝이라 엣지가 없어야 한다(노드의 ADD_STEP_AFTER 를 누르면 엣지가 생긴다)
    await expect(page.locator('.react-flow__edge')).toHaveCount(0);

    // 각 노드의 바운딩 박스를 수집해 서로 겹치는 쌍이 없는지 검증한다.
    const nodes = page.locator('.react-flow__node');
    const boxes = [];
    for (let i = 0; i < 3; i++) {
      const box = await nodes.nth(i).boundingBox();
      expect(box).not.toBeNull();
      if (box) boxes.push(box);
    }

    const overlaps = (a: { x: number; y: number; width: number; height: number }, b: typeof a) =>
      a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;

    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        expect(overlaps(boxes[i], boxes[j])).toBe(false);
      }
    }
  });

  /**
   * 의존 관계가 있는 파이프라인 로드 시 모든 edge에 화살표(markerEnd)가 적용되어
   * 데이터 흐름 방향이 시각적으로 드러나는지 회귀 검증한다. (#88)
   *
   * defaultEdgeOptions로 일괄 적용되며, AddStepEdge가 props.markerEnd를 정상 전달하면
   * SVG path의 marker-end 속성에 url(#...arrowclosed...) 마커 ID가 채워진다.
   */
  test('DAG edge — markerEnd 화살표가 모든 edge에 적용된다 (#88)', { tag: '@layout' }, async ({
    authenticatedPage: page,
  }) => {
    await setupPipelineEditorMocks(page, 1);

    await page.goto('/pipelines/1');

    // 에디터 로드 대기
    await expect(page.getByRole('tab', { name: '개요' })).toBeVisible({ timeout: 10000 });

    // 의존 관계가 있는 픽스처가 로드되면 react-flow가 edge-path를 그린다
    // (SVG path는 visibility 판정상 hidden으로 잡혀 toBeVisible 대신 count로 검증)
    const edgePaths = page.locator('.react-flow__edge-path');
    await expect(edgePaths.first()).toBeAttached({ timeout: 5000 });

    // 모든 edge-path의 marker-end가 ArrowClosed 마커를 참조해야 한다
    const markerEnds = await edgePaths.evaluateAll((els) =>
      els.map((el) => el.getAttribute('marker-end')),
    );
    expect(markerEnds.length).toBeGreaterThan(0);
    for (const me of markerEnds) {
      expect(me).not.toBeNull();
      expect(me).toMatch(/url\(['"]?#.*arrowclosed/i);
    }
  });

  /**
   * 회귀 테스트: #550 — 편집 중(dirty) 사이드바 SPA 링크 클릭 시 확인 없이 변경사항이 유실되는 버그.
   *
   * 수정 전: PipelineEditorPage가 자체 beforeunload 핸들러만 등록해 브라우저 새로고침/닫기만
   * 막았고, React Router의 SPA 내부 네비게이션(사이드바 <a> 클릭)은 전혀 가로채지 않았다.
   * 수정 후: useUnsavedChangesGuard(state.isDirty)를 연결해 이슈 #86과 동일한 패턴(document
   * click capture + popstate 가로채기)으로 SPA 이동도 확인 다이얼로그 뒤로 미룬다.
   */
  test.describe('이슈 #550 — 미저장 변경 SPA 이동 가드', { tag: '@flow' }, () => {
    test('스텝 추가로 dirty 상태에서 사이드바 링크 클릭 시 이탈 다이얼로그가 표시된다', async ({
      authenticatedPage: page,
    }) => {
      await setupPipelineEditorMocks(page, 1);
      await page.goto('/pipelines/1');

      // 편집 모드 진입 → 스텝 추가로 dirty 상태 생성
      await page.getByRole('button', { name: '수정' }).click();
      await clickToolbarAddStep(page);
      await expect(page.getByRole('button', { name: '저장' })).toBeEnabled();

      // 사이드바 "홈" 링크 클릭 (nav 영역으로 한정 — 다른 위치의 동명 텍스트와 구분)
      await page.getByRole('navigation').getByRole('link', { name: '홈' }).click();

      // 확인 다이얼로그가 뜨고, URL은 즉시 이동하지 않아야 한다
      await expect(page.getByRole('alertdialog')).toBeVisible();
      await expect(page.getByText('저장하지 않은 변경사항이 있습니다. 이탈하시겠습니까?')).toBeVisible();
      expect(new URL(page.url()).pathname).toBe('/pipelines/1');
    });

    test('이탈 다이얼로그에서 취소 클릭 시 편집 화면에 머무르고 추가한 스텝이 보존된다', async ({
      authenticatedPage: page,
    }) => {
      await setupPipelineEditorMocks(page, 1);
      await page.goto('/pipelines/1');

      await page.getByRole('button', { name: '수정' }).click();
      await clickToolbarAddStep(page);
      await expect(page.getByRole('button', { name: '저장' })).toBeEnabled();

      await page.getByRole('navigation').getByRole('link', { name: '홈' }).click();
      await expect(page.getByRole('alertdialog')).toBeVisible();

      await page.getByRole('button', { name: '취소' }).click();
      await expect(page.getByRole('alertdialog')).toBeHidden();

      // 페이지 유지 + 편집 모드/추가한 스텝 그대로 보존 (저장 버튼이 계속 활성)
      expect(new URL(page.url()).pathname).toBe('/pipelines/1');
      await expect(page.getByRole('button', { name: '저장' })).toBeEnabled();
    });

    test('이탈 다이얼로그에서 이탈 클릭 시 변경사항을 버리고 다른 페이지로 이동한다', async ({
      authenticatedPage: page,
    }) => {
      await setupPipelineEditorMocks(page, 1);
      await page.goto('/pipelines/1');

      await page.getByRole('button', { name: '수정' }).click();
      await clickToolbarAddStep(page);
      await expect(page.getByRole('button', { name: '저장' })).toBeEnabled();

      await page.getByRole('navigation').getByRole('link', { name: '홈' }).click();
      await expect(page.getByRole('alertdialog')).toBeVisible();

      await page.getByRole('button', { name: '이탈' }).click();

      await expect(page).toHaveURL(/\/$/);
    });

    test('dirty 상태가 아니면 사이드바 링크 클릭 시 다이얼로그 없이 즉시 이동한다', async ({
      authenticatedPage: page,
    }) => {
      await setupPipelineEditorMocks(page, 1);
      await page.goto('/pipelines/1');

      // 편집 모드에 진입하지 않은 채(clean) 사이드바 이동
      await page.getByRole('navigation').getByRole('link', { name: '홈' }).click();

      await expect(page.getByRole('alertdialog')).not.toBeVisible();
      await expect(page).toHaveURL(/\/$/);
    });
  });

  /**
   * 회귀 테스트: #562 — 브라우저 뒤로가기(popstate) 시 useUnsavedChangesGuard가 무력화되던 버그.
   *
   * 근본원인: `BrowserRouter`(react-router-dom)가 앱 부팅 시점에 자기 자신의 popstate 리스너를
   * 등록해두고 절대 해제하지 않는데, 훅이 페이지 컴포넌트의 useEffect 안에서 등록한 popstate
   * 리스너는 항상 그보다 나중에 등록된다. 그 결과 뒤로가기 시 라우터가 먼저 반응해 페이지를
   * 언마운트해버리고, 같은 이벤트 디스패치 도중 정리(cleanup)로 리스너가 제거되어 훅의 popstate
   * 핸들러는 아예 호출되지 못한 채 스킵됐다(DOM 스펙상 디스패치 도중 제거된 리스너는 스킵됨).
   * 증상: 확인 다이얼로그 없이 이탈, 주소창(pushState 복원)과 실제 렌더 화면이 어긋남, 입력값 유실.
   *
   * 수정: 라우터보다 먼저 등록되고 앱 생명주기 내내 유지되는 전역 popstate 인터셉터
   * (`unsaved-changes-guard-registry.ts`, main.tsx에서 부팅 시 1회 설치)로 옮겨, dirty일 때
   * `stopImmediatePropagation()`으로 라우터가 이 이벤트를 아예 보지 못하게 막은 뒤 URL을
   * 원복하고 다이얼로그를 띄운다.
   */
  test.describe('이슈 #562 — 브라우저 뒤로가기(popstate) 미저장 변경 가드', { tag: '@flow' }, () => {
    test('dirty 상태에서 뒤로가기 시 이탈 다이얼로그가 표시되고 URL·입력값이 보존된다', async ({
      authenticatedPage: page,
    }) => {
      await setupNewEditorMocks(page);
      // 뒤로가기 대상이 될 이전 페이지(목록)로 먼저 진입한 뒤, SPA 이동으로 /pipelines/new에
      // 진입해야 실제 브라우저 히스토리 스택이 쌓여 popstate가 의미 있게 재현된다.
      await setupPipelineMocks(page, 1);
      await page.goto('/pipelines');
      await page.getByRole('link', { name: '새 파이프라인' }).click();
      await expect(page).toHaveURL(/\/pipelines\/new$/);

      // 파이프라인 이름 입력 → dirty 상태 생성
      await page.getByPlaceholder('파이프라인 이름').fill('뒤로가기 회귀 테스트');
      await expect(page.getByText('미저장 변경사항')).toBeVisible();

      // 브라우저 뒤로가기 실행
      await page.goBack();

      // (1) 확인 다이얼로그가 표시된다
      await expect(page.getByRole('alertdialog')).toBeVisible();
      await expect(page.getByText('저장하지 않은 변경사항이 있습니다. 이탈하시겠습니까?')).toBeVisible();
      // (2) 주소창과 실제 렌더 화면이 어긋나지 않는다 — 여전히 /pipelines/new
      expect(new URL(page.url()).pathname).toBe('/pipelines/new');
      // (3) 입력했던 값이 경고 없이 유실되지 않는다
      await expect(page.getByPlaceholder('파이프라인 이름')).toHaveValue('뒤로가기 회귀 테스트');
    });

    test('뒤로가기 이탈 다이얼로그에서 취소 시 입력값이 보존된 채 같은 페이지에 머무른다', async ({
      authenticatedPage: page,
    }) => {
      await setupNewEditorMocks(page);
      await setupPipelineMocks(page, 1);
      await page.goto('/pipelines');
      await page.getByRole('link', { name: '새 파이프라인' }).click();
      await expect(page).toHaveURL(/\/pipelines\/new$/);

      await page.getByPlaceholder('파이프라인 이름').fill('취소 테스트');
      await page.goBack();
      await expect(page.getByRole('alertdialog')).toBeVisible();

      await page.getByRole('button', { name: '취소' }).click();

      await expect(page.getByRole('alertdialog')).toBeHidden();
      expect(new URL(page.url()).pathname).toBe('/pipelines/new');
      await expect(page.getByPlaceholder('파이프라인 이름')).toHaveValue('취소 테스트');
    });

    test('뒤로가기 이탈 다이얼로그에서 이탈 확정 시 실제로 이전 페이지로 이동한다', async ({
      authenticatedPage: page,
    }) => {
      await setupNewEditorMocks(page);
      await setupPipelineMocks(page, 1);
      await page.goto('/pipelines');
      await page.getByRole('link', { name: '새 파이프라인' }).click();
      await expect(page).toHaveURL(/\/pipelines\/new$/);

      await page.getByPlaceholder('파이프라인 이름').fill('이탈 테스트');
      await page.goBack();
      await expect(page.getByRole('alertdialog')).toBeVisible();

      await page.getByRole('button', { name: '이탈' }).click();

      // 실제로 이전 페이지(목록)로 이동해야 한다 — 확정 버튼이 무동작이어선 안 된다
      await expect(page).toHaveURL(/\/pipelines$/);
      await expect(page.getByRole('alertdialog')).not.toBeVisible();
    });

    test('dirty 상태가 아니면 뒤로가기 시 다이얼로그 없이 정상적으로 이전 페이지로 이동한다', async ({
      authenticatedPage: page,
    }) => {
      await setupNewEditorMocks(page);
      await setupPipelineMocks(page, 1);
      await page.goto('/pipelines');
      await page.getByRole('link', { name: '새 파이프라인' }).click();
      await expect(page).toHaveURL(/\/pipelines\/new$/);

      // 입력 없이(clean) 뒤로가기
      await page.goBack();

      await expect(page.getByRole('alertdialog')).not.toBeVisible();
      await expect(page).toHaveURL(/\/pipelines$/);
    });
  });
});
