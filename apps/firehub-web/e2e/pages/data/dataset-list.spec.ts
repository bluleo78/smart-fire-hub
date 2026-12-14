import type { Locator } from '@playwright/test';

import { createDatasets } from '../../factories/dataset.factory';
import { createPageResponse, mockApi, mockDeleteOnceThenNotFound } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { grantDatasetPermissions, setupDatasetMocks } from '../../fixtures/dataset.fixture';
import { expectBackdropClickStaysOnList } from '../../fixtures/dialog.fixture';

// 생성·수정·삭제 진입점은 권한이 있을 때만 보인다(WD-144) — 기본 인증 fixture 는 권한이 비어 있으므로 쓰기 흐름을 검증하는 이 spec 은
// 데이터셋 쓰기 권한(dataset:write·dataset:delete 포함)을 준다. 조회 전용 노출은 dataset-list-permissions.spec.ts 가 검증한다.
test.beforeEach(async ({ authenticatedPage: page }) => {
  await grantDatasetPermissions(page);
});

/**
 * 데이터셋 목록 페이지 E2E 테스트
 * WD-1436: 렌더링·필터 파라미터·삭제·페이지 보정·최근 접근 같은 화면 로직은 happy-dom 으로 옮겼다
 * (src/pages/data/DatasetListPage.filters.test.tsx). 여기에는 라우트 → 페이지 → API → 화면 대표 흐름(@wiring)과
 * happy-dom 이 못 재는 것만 남겼다: 목록 → 상세 이동(@flow), 키보드 초점·배경 클릭·더블클릭(@input), 클릭 타깃 크기(@layout).
 */
test.describe('데이터셋 목록 페이지', () => {
  test('데이터셋 목록이 올바르게 렌더링된다', { tag: ['@wiring', '@smoke'] }, async ({ authenticatedPage: page }) => {
    // 5개 데이터셋 목록을 모킹한 후 목록 페이지 접근
    await setupDatasetMocks(page);
    await page.goto('/data/datasets');

    // 페이지 제목 확인
    await expect(page.getByRole('heading', { name: '데이터셋 관리' })).toBeVisible();

    // 테이블 헤더 컬럼 확인
    await expect(page.getByRole('columnheader', { name: '이름' })).toBeVisible();
    await expect(page.getByRole('columnheader', { name: '유형' })).toBeVisible();
    await expect(page.getByRole('columnheader', { name: '카테고리' })).toBeVisible();

    // 데이터 행이 정확히 5개 렌더링되는지 확인 (헤더 행 제외)
    // getByRole('row')는 헤더 포함이므로 nth(0)이 헤더 — 데이터 행은 1번~5번
    const rows = page.getByRole('row');
    await expect(rows).toHaveCount(6); // 헤더 1개 + 데이터 5개

    // '데이터셋 1' 행에 '원본' 유형 배지와 '기본 카테고리' 카테고리 텍스트가 렌더링되는지 셀 단위 검증
    const firstDataRow = page.getByRole('row', { name: /데이터셋 1/ });
    await expect(firstDataRow).toBeVisible();
    // originType='SOURCE' → '원본' 배지
    await expect(firstDataRow.getByText('원본')).toBeVisible();
    // category.name='기본 카테고리' (createDatasets는 createCategory() 기본값을 사용)
    await expect(firstDataRow.getByText('기본 카테고리')).toBeVisible();

    // 마지막 행도 렌더링 확인
    await expect(page.getByRole('row', { name: /데이터셋 5/ })).toBeVisible();
  });

  test('검색 초기화를 Enter 로 누르면 초점이 검색 입력으로 간다 (WD-985)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    // 목록이 비어 있으면 어떤 검색어든 0건 → 검색 빈 상태의 「검색 초기화」가 보인다
    await mockApi(page, 'GET', '/api/v1/dataset-categories', []);
    await mockApi(page, 'GET', '/api/v1/datasets', createPageResponse([]));
    await mockApi(page, 'GET', '/api/v1/datasets/tags', []);
    await page.goto('/data/datasets');

    const input = page.getByPlaceholder('데이터셋 검색...');
    await input.fill('없는말');
    const reset = page.getByRole('button', { name: '검색 초기화' });
    await expect(reset).toBeVisible();
    // 키보드로 누르면 버튼이 사라져도 초점이 body 로 떨어지지 않고 검색 입력으로 가야 한다
    await reset.focus();
    await page.keyboard.press('Enter');
    await expect(input).toHaveValue('');
    await expect(input).toBeFocused();
  });

  test('데이터셋 행 클릭 시 상세 페이지로 이동한다', { tag: ['@flow', '@smoke'] }, async ({ authenticatedPage: page }) => {
    await setupDatasetMocks(page);

    // 상세 페이지 API도 미리 모킹
    const { createDatasetDetail } = await import('../../factories/dataset.factory');
    await mockApi(page, 'GET', '/api/v1/datasets/1', createDatasetDetail({ id: 1 }));
    await mockApi(page, 'GET', '/api/v1/datasets/1/queries', createPageResponse([]));
    await mockApi(page, 'GET', '/api/v1/datasets/tags', ['sample', 'test']);

    await page.goto('/data/datasets');

    // 첫 번째 데이터셋 이름 셀 클릭 (행 클릭 시 상세 페이지로 이동)
    await page.getByRole('cell', { name: '데이터셋 1', exact: true }).click();

    // 상세 페이지(/data/datasets/1)로 이동 확인
    await expect(page).toHaveURL(/\/data\/datasets\/1/);
  });

  test('삭제 확인 창의 배경을 눌러도 상세로 이동하지 않는다 (WD-943)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await setupDatasetMocks(page);
    await page.goto('/data/datasets');
    // 요청 캡처는 누르기 전에 건다 — 늦게 걸면 번진 요청을 놓쳐 통과할 수 있다(WD-943).
    const { requests: deleteRequests } = await mockApi(page, 'DELETE', '/api/v1/datasets/1', {}, { capture: true });

    await page.getByRole('row', { name: /데이터셋 1 / }).getByRole('button', { name: '삭제' }).click();
    await expectBackdropClickStaysOnList(page, deleteRequests);
  });

  test('확인 창의 「삭제」를 더블클릭해도 DELETE 는 한 번만 나가고 오류 토스트가 뜨지 않는다 (WD-507)', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    await setupDatasetMocks(page);
    // 첫 DELETE 204, 두 번째부터 404 — 결함이 있으면 성공·「찾을 수 없습니다」 토스트가 함께 뜬다.
    const del = await mockDeleteOnceThenNotFound(page, '/api/v1/datasets/1', '데이터셋을 찾을 수 없습니다.');
    await page.goto('/data/datasets');

    await page.getByRole('row', { name: /데이터셋 1 / }).getByRole('button', { name: '삭제' }).click();
    const confirm = page.getByRole('alertdialog').getByRole('button', { name: '삭제' });
    // 참조 집계(WD-143)를 불러오는 동안 꺼져 있을 수 있어 켜진 뒤 누른다.
    await expect(confirm).toBeEnabled();
    await confirm.dblclick();

    await expect(page.getByText(/데이터셋 "데이터셋 1".*삭제되었습니다/)).toBeVisible();
    // 두 번째 요청이 늦게 나가는 경우까지 잡도록 조건 대기(요청 수가 늘지 않는 창)를 둔 뒤 횟수를 본다.
    const windowStart = Date.now();
    await expect
      .poll(
        () => {
          expect(del.requests).toEqual(['/api/v1/datasets/1']);
          return Date.now() - windowStart;
        },
        { intervals: [50], timeout: 5000 },
      )
      .toBeGreaterThanOrEqual(300);
    await expect(page.getByText('찾을 수 없습니다')).toHaveCount(0);
  });

  /**
   * #328 회귀: DeleteConfirmDialog 는 실제 AlertDialogTrigger 를 쓰므로 Radix 가 복귀를 시도하지만,
   * 삭제 확인 후에는 트리거가 있던 행이 사라져 그 focus() 가 조용히 실패하고 포커스가 <body> 로 떨어졌다.
   * 트리거가 사라진 경우 살아남은 가장 가까운 조상(표 본문)으로 복귀해 원래 위치 근처를 유지해야 한다.
   */
  test('삭제 확인 후 행이 사라져도 포커스가 <body>로 떨어지지 않고 표 안에 남는다', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    await setupDatasetMocks(page);
    let deleted = false;
    const all = createDatasets(5);
    // 삭제 후 목록이 실제로 줄어들게 해 트리거 언마운트를 재현한다.
    await page.route(
      (url) => url.pathname === '/api/v1/datasets',
      async (route) => {
        const list = deleted ? all.slice(1) : all;
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(createPageResponse(list)),
        });
      },
    );
    await page.route(
      (url) => url.pathname === '/api/v1/datasets/1',
      async (route) => {
        if (route.request().method() === 'DELETE') {
          deleted = true;
          return route.fulfill({ status: 204, body: '' });
        }
        return route.fallback();
      },
    );
    await page.goto('/data/datasets');
    await expect(page.getByRole('heading', { name: '데이터셋 관리' })).toBeVisible();

    const deleteBtn = page.getByRole('row', { name: /데이터셋 1/ }).getByRole('button', { name: '삭제' });
    await deleteBtn.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('alertdialog')).toBeVisible();
    await page.getByRole('alertdialog').getByRole('button', { name: '삭제' }).click();
    await expect(page.getByRole('row', { name: /데이터셋 1/ })).toHaveCount(0);

    // 표 본문(tbody)이 포커스를 받아 키보드 사용자가 원래 위치 근처에 남는다.
    await expect(page.locator('table tbody')).toBeFocused();
  });
  // WD-1520: 검색어 지우기 버튼의 클릭 영역 크기(32×32) — 박스 크기는 happy-dom 이 못 재므로 E2E 에 남긴다.
  // 버튼이 나타나고 지워지는 동작 자체는 DatasetListPage.filters.test.tsx 에서 본다.
  test('검색어 지우기(X) 버튼의 클릭 영역이 32×32 이상이다 (WD-1520)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await setupDatasetMocks(page);
    await page.goto('/data/datasets');
    await expect(page.getByRole('heading', { name: '데이터셋 관리' })).toBeVisible();

    await page.getByPlaceholder('데이터셋 검색...').fill('소방');
    const clearBtn = page.getByRole('button', { name: '검색어 지우기' });
    await expect(clearBtn).toBeVisible();

    const rect = await clearBtn.boundingBox();
    expect(rect!.width).toBeGreaterThanOrEqual(32);
    expect(rect!.height).toBeGreaterThanOrEqual(32);
  });
});

/**
 * WD-390: 「최근 접근」 카드는 방문 당시의 이름을 브라우저에 저장해 그렸다 — 지운 데이터셋이 남아 눌러도 오류만 나고,
 * 바꾼 이름이 반영되지 않았다. 삭제 성공·상세 404 때 이력에서 빼고, 지금 목록에 있으면 서버의 현재 이름으로 보인다.
 */
test.describe('WD-390 최근 접근 — 지운·바뀐 데이터셋', () => {
  const recentItem = (id: number, name: string, tableName: string) => ({
    id,
    name,
    tableName,
    accessedAt: new Date().toISOString(),
  });
  const readRecentIds = (page: import('@playwright/test').Page) =>
    page.evaluate(() =>
      (JSON.parse(localStorage.getItem('sfh-recent-datasets:1:1') ?? '[]') as { id: number }[]).map((d) => d.id),
    );

  // WD-581: 상세는 404 때 목록으로 튕기지 않고 화면 안 안내를 보인다 — 「목록으로」로 돌아오면 카드가 빠져 있다.
  test('카드를 눌러 상세가 404 를 받으면 화면 안 안내가 보이고, 목록으로 돌아오면 그 카드가 사라진다', { tag: '@flow' }, async ({ authenticatedPage: page }) => {
    await page.addInitScript((items) => {
      localStorage.setItem('sfh-recent-datasets:1:1', JSON.stringify(items));
    }, [recentItem(77, '지워진 데이터셋', 'gone_ds'), recentItem(2, '데이터셋 2', 'dataset_2')]);
    await setupDatasetMocks(page);
    await mockApi(page, 'GET', '/api/v1/datasets/77', { message: '데이터셋을 찾을 수 없습니다.' }, { status: 404 });
    await page.goto('/data/datasets');

    const recent = page.getByRole('region', { name: '최근 접근' });
    await recent.getByText('지워진 데이터셋').click();

    await expect(page.getByRole('heading', { name: '데이터셋을 찾을 수 없습니다.' })).toBeVisible();
    await expect(page).toHaveURL(/\/data\/datasets\/77$/);
    await page.getByRole('button', { name: '목록으로' }).click();
    await expect(page).toHaveURL(/\/data\/datasets$/);
    await expect(recent.getByText('지워진 데이터셋')).toHaveCount(0);
    await expect.poll(() => readRecentIds(page)).toEqual([2]);
  });

});

/**
 * WD-880 — 데이터셋 목록의 클릭 대상은 상자 32×32 이상이어야 한다(WCAG 2.5.8 권장 수준).
 * 시각 크기(아이콘·글자)는 그대로 두고 클릭 상자만 넓히므로, 행 높이가 늘거나 hover 오버레이가 행 밖으로 넘치지 않는지도 함께 본다.
 */
test.describe('WD-880 클릭 대상 32×32', { tag: '@layout' }, () => {
  // 상자가 32×32 이상인지 단언한다.
  async function expectMinTarget(loc: Locator) {
    const b = await loc.boundingBox();
    expect(b).not.toBeNull();
    expect(b!.width).toBeGreaterThanOrEqual(32);
    expect(b!.height).toBeGreaterThanOrEqual(32);
  }

  test('카테고리 칩·정렬 헤더가 32×32 이상 (WD-880)', async ({ authenticatedPage: page }) => {
    await setupDatasetMocks(page);
    await page.goto('/data/datasets');
    await expect(page.getByText('소방 데이터').first()).toBeVisible();

    const chips = page.getByRole('group', { name: '카테고리' }).getByRole('button');
    const chipCount = await chips.count();
    expect(chipCount).toBeGreaterThan(0);
    for (let i = 0; i < chipCount; i++) await expectMinTarget(chips.nth(i));

    const heads = page.locator('th[aria-sort] button');
    const headCount = await heads.count();
    expect(headCount).toBeGreaterThan(0);
    for (let i = 0; i < headCount; i++) await expectMinTarget(heads.nth(i));
  });

  // 한 글자 이름 칩도 너비가 32 이상이어야 한다 — 칩 너비가 글자 폭을 따라가 좁아지지 않게(min-w-8)
  test('한 글자 이름 카테고리 칩도 32×32 이상 (WD-880)', async ({ authenticatedPage: page }) => {
    await setupDatasetMocks(page);
    await mockApi(page, 'GET', '/api/v1/dataset-categories', [{ id: 9, name: 'A', description: null }]);
    await page.goto('/data/datasets');
    const chip = page.getByRole('group', { name: '카테고리' }).getByRole('button', { name: 'A', exact: true });
    await expect(chip).toBeVisible();
    await expectMinTarget(chip);
  });

  test('행 즐겨찾기·미리보기·프로파일·내보내기가 32×32 이상이고 행 안에 든다 (WD-880)', async ({ authenticatedPage: page }) => {
    await setupDatasetMocks(page);
    await page.goto('/data/datasets');

    const row = page.locator('tbody tr').first();
    await expect(row).toBeVisible();
    await row.hover();

    const targets = [
      row.getByRole('button', { name: /즐겨찾기 (추가|해제)/ }),
      row.getByRole('button', { name: '미리보기' }),
      row.getByRole('button', { name: '프로파일' }),
      row.getByRole('button', { name: '내보내기' }),
    ];
    const tr = (await row.boundingBox())!;
    for (const t of targets) {
      await expect(t).toBeVisible();
      await expectMinTarget(t);
      // 버튼 세로 범위가 행 안에 있어야 행 높이를 키우거나 이웃 행을 덮지 않는다
      const b = (await t.boundingBox())!;
      expect(b.y).toBeGreaterThanOrEqual(tr.y - 0.5);
      expect(b.y + b.height).toBeLessThanOrEqual(tr.y + tr.height + 0.5);
    }
  });
});
