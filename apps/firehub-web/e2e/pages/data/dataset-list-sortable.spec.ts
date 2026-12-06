import type { Page } from '@playwright/test';

import type { DatasetResponse } from '@/types/dataset';

import { createCategories, createDatasets } from '../../factories/dataset.factory';
import { createPageResponse, mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { clickInOneTask } from '../../fixtures/click-in-one-task';

/** 서버(DatasetSort)처럼 sortBy·sortDir 파라미터를 받아 정렬해 응답하는 목록 모킹 (WD-1186) */
async function mockDatasetsSorted(
  page: Page,
  content: DatasetResponse[],
  options: { sortedDelayMs?: number } = {},
) {
  await page.route((url) => url.pathname === '/api/v1/datasets', async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const params = new URL(route.request().url()).searchParams;
    const sortBy = params.get('sortBy');
    const sortDir = params.get('sortDir');
    // 정렬 요청만 늦게 응답해, 응답이 오기 전 표가 어떻게 보이는지 볼 여유를 만든다(WD-1186 리뷰 반영)
    if (sortBy && options.sortedDelayMs) {
      await new Promise<void>((resolve) => { setTimeout(resolve, options.sortedDelayMs); });
    }
    const rows = [...content];
    if (sortBy === 'name') rows.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0) * (sortDir === 'desc' ? -1 : 1));
    else if (sortBy === 'createdAt') rows.sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0) * (sortDir === 'desc' ? -1 : 1));
    else if (sortBy === 'id') rows.sort((a, b) => (a.id - b.id) * (sortDir === 'desc' ? -1 : 1));
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(createPageResponse(rows)) });
  });
}

/**
 * 이슈 #80 회귀 테스트 — 데이터셋 목록 컬럼 헤더 클릭 정렬
 * - shadcn/ui Table 에 추가한 SortableHeader 가
 *   1) aria-sort 속성을 올바르게 토글하고
 *   2) 클릭 시 행 순서를 실제로 바꾸는지(WD-1186: 서버 sortBy·sortDir 로 정렬) 검증한다.
 */
test.describe('데이터셋 목록 — 컬럼 헤더 정렬 (#80)', () => {
  test('이름 헤더 클릭 시 aria-sort 가 토글되고 행 순서가 변경된다', async ({
    authenticatedPage: page,
  }) => {
    // 서버 응답 순서가 의도적으로 비정렬이 되도록 별칭(name)을 부여한다.
    // createDatasets(5) 의 기본 이름은 "데이터셋 1..5" 이므로 그대로 사용해도
    // 1차원 정렬 테스트가 가능하다 — 다만 desc 검증을 명확히 하기 위해
    // 일부러 역순(5→1)으로 받도록 모킹한다.
    const datasets = createDatasets(5).reverse();
    await mockApi(page, 'GET', '/api/v1/dataset-categories', createCategories());
    await mockDatasetsSorted(page, datasets);
    await mockApi(page, 'GET', '/api/v1/datasets/tags', []);

    await page.goto('/data/datasets');

    const nameHeader = page.getByRole('columnheader', { name: /이름/ });
    await expect(nameHeader).toBeVisible();

    // 초기 상태 — 정렬 미적용 → aria-sort="none"
    await expect(nameHeader).toHaveAttribute('aria-sort', 'none');

    // 모킹은 5→1 역순이므로, 첫 데이터 행은 "데이터셋 5"
    const dataRows = page.getByRole('row').filter({ hasText: /^데이터셋\s/ });
    await expect(dataRows.first()).toContainText('데이터셋 5');

    // 1차 클릭: 오름차순
    await nameHeader.getByRole('button').click();
    await expect(nameHeader).toHaveAttribute('aria-sort', 'ascending');
    await expect(dataRows.first()).toContainText('데이터셋 1');
    await expect(dataRows.last()).toContainText('데이터셋 5');

    // 2차 클릭: 내림차순
    await nameHeader.getByRole('button').click();
    await expect(nameHeader).toHaveAttribute('aria-sort', 'descending');
    await expect(dataRows.first()).toContainText('데이터셋 5');
    await expect(dataRows.last()).toContainText('데이터셋 1');

    // 3차 클릭: 정렬 해제 (원본 순서로 복귀)
    await nameHeader.getByRole('button').click();
    await expect(nameHeader).toHaveAttribute('aria-sort', 'none');
    await expect(dataRows.first()).toContainText('데이터셋 5');
  });

  /**
   * 이슈 #358 회귀 방지 — 렌더 전에 온 다음 클릭이 이전 렌더의 정렬로 전이를 계산하면 안 된다.
   * 하나씩 기다려 보낸 클릭 사이에는 렌더가 끝나 결함이 재현되지 않는다(CPU 스로틀은 부하에서 시간 초과만 만든다).
   * 그래서 한 브라우저 작업 안에서 DOM 클릭 두 번을 보낸다 — 실제 입력보다 엄격한 대역이다.
   * 덮는 것은 클릭 시점의 ref 전진까지다. 중간 렌더의 되감기를 막는 pendingSortRef 는 덮지 않는다.
   */
  test('렌더 전에 연속 클릭해도 정렬 해제까지 전이가 유실되지 않는다 (이슈 #358 회귀 방지)', async ({
    authenticatedPage: page,
  }) => {
    await mockApi(page, 'GET', '/api/v1/dataset-categories', createCategories());
    await mockDatasetsSorted(page, createDatasets(3));
    await mockApi(page, 'GET', '/api/v1/datasets/tags', []);

    await page.goto('/data/datasets');
    // 목록이 다 그려진 뒤에 누른다 — 로드 중 렌더가 연속 클릭에 섞이지 않게
    await expect(page.getByRole('row').filter({ hasText: /^데이터셋\s/ })).toHaveCount(3);

    const nameHeader = page.getByRole('columnheader', { name: /이름/ });
    await nameHeader.getByRole('button').click(); // asc
    await expect(nameHeader).toHaveAttribute('aria-sort', 'ascending');

    // 2·3번째 클릭을 한 작업 안에서 — 사이에 렌더가 없어도 desc → none 에 도달해야 한다
    const nameSort = nameHeader.getByRole('button');
    await clickInOneTask(page, [nameSort, nameSort]);
    await expect(nameHeader).toHaveAttribute('aria-sort', 'none');
    await expect(page).toHaveURL(/\/data\/datasets$/);
  });

  /**
   * 이슈 #358 — 딥링크로 진입한 정렬 상태에서도 순환이 URL 기준으로 이어져야 한다.
   * (ref 기반 전이 기준값이 URL 과 어긋나면 desc 진입 후 한 번 클릭에 해제되지 않는다)
   */
  test('desc 상태로 직접 진입 후 한 번 클릭하면 정렬이 해제된다 (이슈 #358)', async ({
    authenticatedPage: page,
  }) => {
    await mockApi(page, 'GET', '/api/v1/dataset-categories', createCategories());
    await mockDatasetsSorted(page, createDatasets(3));
    await mockApi(page, 'GET', '/api/v1/datasets/tags', []);

    await page.goto('/data/datasets?sort=name&order=desc');

    const nameHeader = page.getByRole('columnheader', { name: /이름/ });
    await expect(nameHeader).toHaveAttribute('aria-sort', 'descending');

    await nameHeader.getByRole('button').click(); // none
    await expect(nameHeader).toHaveAttribute('aria-sort', 'none');
  });

  /**
   * 이슈 #358 — 뒤로가기로 정렬 상태가 되돌아간 뒤의 클릭도 URL 기준으로 이어져야 한다.
   * (클릭 시점 기준값을 ref 로 들고 있으므로, 히스토리 이동 시 재동기화되는지 확인)
   */
  test('뒤로가기로 정렬 상태가 바뀐 뒤에도 순환이 URL 기준으로 이어진다 (이슈 #358)', async ({
    authenticatedPage: page,
  }) => {
    await mockApi(page, 'GET', '/api/v1/dataset-categories', createCategories());
    await mockDatasetsSorted(page, createDatasets(3));
    await mockApi(page, 'GET', '/api/v1/datasets/tags', []);

    await page.goto('/data/datasets?sort=name&order=asc');
    const nameHeader = page.getByRole('columnheader', { name: /이름/ });
    await expect(nameHeader).toHaveAttribute('aria-sort', 'ascending');

    await page.goto('/data/datasets?sort=name&order=desc');
    await expect(nameHeader).toHaveAttribute('aria-sort', 'descending');

    // 뒤로 → asc 로 복귀. 이후 클릭은 URL(asc) 기준으로 desc → none 순환해야 한다
    await page.goBack();
    await expect(nameHeader).toHaveAttribute('aria-sort', 'ascending');
    await nameHeader.getByRole('button').click();
    await expect(nameHeader).toHaveAttribute('aria-sort', 'descending');
    await nameHeader.getByRole('button').click();
    await expect(nameHeader).toHaveAttribute('aria-sort', 'none');
  });

  /**
   * 이슈 WD-950 회귀 방지 — 렌더 전에 정렬과 필터를 잇달아 바꿔도 앞 변경이 주소에서 덮이지 않아야 한다.
   * react-router 의 setSearchParams 함수형 갱신은 prev 로 렌더 시점 스냅샷을 주므로,
   * 한 브라우저 작업 안에서 두 번 누르면 뒤 호출이 앞 호출을 덮어썼다(정렬이 사라지고 정렬 ref 는 오지 않을 값을 기다림).
   */
  test('정렬 직후 화면 반영 전에 즐겨찾기 필터를 눌러도 정렬이 남는다 (WD-950)', async ({
    authenticatedPage: page,
  }) => {
    await mockApi(page, 'GET', '/api/v1/dataset-categories', createCategories());
    await mockDatasetsSorted(page, createDatasets(3));
    await mockApi(page, 'GET', '/api/v1/datasets/tags', []);

    await page.goto('/data/datasets');
    await expect(page.getByRole('row').filter({ hasText: /^데이터셋\s/ })).toHaveCount(3);

    const nameHeader = page.getByRole('columnheader', { name: /이름/ });
    const sortButton = nameHeader.getByRole('button');
    const favoriteButton = page.getByRole('button', { name: '즐겨찾기', exact: true });

    // 정렬 클릭과 필터 클릭을 한 작업 안에서 — 사이에 렌더가 없다
    await clickInOneTask(page, [sortButton, favoriteButton]);

    await expect(favoriteButton).toHaveAttribute('aria-pressed', 'true');
    await expect(nameHeader).toHaveAttribute('aria-sort', 'ascending');
    const params = () => new URL(page.url()).searchParams;
    expect(params().get('sort')).toBe('name');
    expect(params().get('order')).toBe('asc');
    expect(params().get('favorite')).toBe('true');

    // 정렬 ref 가 풀려 있어야 다음 클릭이 desc 로 이어진다
    await sortButton.click();
    await expect(nameHeader).toHaveAttribute('aria-sort', 'descending');
    expect(params().get('order')).toBe('desc');
    expect(params().get('favorite')).toBe('true');
  });

  test('생성일 헤더도 정렬 가능하며 다른 컬럼 클릭 시 이전 컬럼 aria-sort 가 해제된다', async ({
    authenticatedPage: page,
  }) => {
    await mockApi(page, 'GET', '/api/v1/dataset-categories', createCategories());
    await mockDatasetsSorted(page, createDatasets(3));
    await mockApi(page, 'GET', '/api/v1/datasets/tags', []);

    await page.goto('/data/datasets');

    const nameHeader = page.getByRole('columnheader', { name: /이름/ });
    const createdAtHeader = page.getByRole('columnheader', { name: /생성일/ });

    // 이름으로 정렬
    await nameHeader.getByRole('button').click();
    await expect(nameHeader).toHaveAttribute('aria-sort', 'ascending');
    await expect(createdAtHeader).toHaveAttribute('aria-sort', 'none');

    // 생성일 클릭 → 이름 헤더의 aria-sort 는 'none' 으로 해제되어야 함
    await createdAtHeader.getByRole('button').click();
    await expect(createdAtHeader).toHaveAttribute('aria-sort', 'ascending');
    await expect(nameHeader).toHaveAttribute('aria-sort', 'none');
  });

  test('이름 정렬 시 모든 요청에 sortBy·sortDir 가 붙고 쪽을 옮겨도 유지된다 (WD-1186)', async ({ authenticatedPage: page }) => {
    const datasets = createDatasets(12); // 2쪽분
    await mockApi(page, 'GET', '/api/v1/dataset-categories', createCategories());
    await mockApi(page, 'GET', '/api/v1/datasets/tags', []);
    const cap = await mockApi(page, 'GET', '/api/v1/datasets', createPageResponse(datasets), { capture: true });
    // capture.waitForRequest() 는 이미 잡힌 요청이 있으면 그 마지막을 바로 돌려준다(dataset-list.spec.ts #729).
    // 캡처 모킹은 goto 부터 걸므로 초기 목록 조회(정렬 파라미터 없음)가 먼저 잡히고, 클릭 직후의 waitForRequest()
    // 는 아직 안 온 정렬 요청 대신 그 초기 요청을 받아 단언이 어긋난다. 그래서 「마지막 요청의 파라미터가 기대값」이
    // 될 때까지 expect.poll 로 기다린다 — 기대 조건이 지금 잡힌 요청으로는 거짓이라 새 요청이 도착해야 통과한다.
    const lastListParams = () =>
      expect.poll(() => {
        const last = cap.lastRequest();
        return last
          ? `${last.searchParams.get('page')}|${last.searchParams.get('sortBy')}|${last.searchParams.get('sortDir')}`
          : '';
      });
    await page.goto('/data/datasets');
    await page.getByRole('columnheader', { name: /이름/ }).getByRole('button').click();
    await lastListParams().toBe('0|name|asc');
    // 쪽 이동(모킹 totalPages 가 2 이상이면) 후에도 유지되는지 — SimplePagination 「다음 페이지」 클릭
    await page.getByRole('button', { name: '다음 페이지' }).click();
    await lastListParams().toBe('1|name|asc');
    // 정렬 변경은 page 를 초기화한다(WD-1186 리뷰 반영) — 2쪽에서 누르면 정렬된 목록의 처음부터 봐야 한다
    const header = page.getByRole('columnheader', { name: /이름/ }).getByRole('button');
    await header.click(); // desc
    await lastListParams().toBe('0|name|desc');
    // 정렬 해제(3회 클릭) 뒤에는 주소와 이어지는 요청에서 정렬 파라미터가 없어야 한다 — 서버 400 방지.
    // 정렬 해제는 초기 로드와 같은 조회 조건(page 0 · 정렬 없음)이라 React Query 가 그 캐시(staleTime 5분)를
    // 그대로 써서 같은 요청이 다시 나가지 않는다. 그래서 주소로 해제를, 이어서 고르는 쪽 이동 요청으로
    // sortBy·sortDir 이 실리지 않는 것을 각각 확인한다.
    await header.click(); // none
    await expect
      .poll(() => {
        const p = new URL(page.url()).searchParams;
        return `${p.get('page')}|${p.get('sort')}|${p.get('order')}`;
      })
      .toBe('null|null|null');
    await page.getByRole('button', { name: '다음 페이지' }).click();
    await lastListParams().toBe('1|null|null');
  });

  /**
   * 정렬은 서버 조회 조건이라 쪽마다 담기는 행이 바뀐다 — 정렬만 바꿔도 이전 데이터를 placeholder 로 유지해야
   * 표가 스켈레톤으로 비워졌다 차는 깜빡임이 생기지 않는다(WD-1186 리뷰 반영, 3번 고칠 것).
   * 정렬 요청을 1.2초 늦게 응답시켜 「요청은 나갔고 응답은 안 온」 동안 이전 행이 그대로 있는지 본다.
   */
  test('정렬 요청이 오는 동안 이전 행을 그대로 두고 표를 비우지 않는다 (WD-1186 리뷰 반영)', async ({
    authenticatedPage: page,
  }) => {
    await mockApi(page, 'GET', '/api/v1/dataset-categories', createCategories());
    await mockApi(page, 'GET', '/api/v1/datasets/tags', []);
    // 서버 응답을 역순(3→1)으로 받으므로 정렬 전 첫 행은 "데이터셋 3", 이름 오름차순 뒤에는 "데이터셋 1"
    await mockDatasetsSorted(page, createDatasets(3).reverse(), { sortedDelayMs: 1200 });

    await page.goto('/data/datasets');
    const dataRows = page.getByRole('row').filter({ hasText: /^데이터셋\s/ });
    await expect(dataRows).toHaveCount(3);
    await expect(dataRows.first()).toContainText('데이터셋 3');

    const nameSort = page.getByRole('columnheader', { name: /이름/ }).getByRole('button');
    const sortedRequest = page.waitForRequest(
      (req) => req.url().includes('/api/v1/datasets') && req.url().includes('sortBy=name'),
    );
    await nameSort.click();
    await sortedRequest;

    // 응답이 오기 전 — placeholder 가 이전 데이터를 유지하면 첫 행은 그대로 "데이터셋 3" 이다
    await expect(dataRows.first()).toContainText('데이터셋 3');
    await expect(dataRows).toHaveCount(3);

    // 응답이 오면 정렬된 순서로 바뀐다
    await expect(dataRows.first()).toContainText('데이터셋 1');
    await expect(dataRows.last()).toContainText('데이터셋 3');
  });

  /**
   * 정렬 응답이 오기 전에는 머리글은 누른 새 방향을 말하고 행은 옛 순서다 —
   * 누른 열의 도는 아이콘과 표 aria-busy 로 받는 중임을 알려 어긋남을 드러낸다(WD-1186 리뷰 후속).
   */
  test('정렬 응답 전에는 누른 열에 받는 중 표시를 달고 표를 aria-busy 로 둔다 (WD-1186 리뷰 후속)', async ({
    authenticatedPage: page,
  }) => {
    await mockApi(page, 'GET', '/api/v1/dataset-categories', createCategories());
    await mockApi(page, 'GET', '/api/v1/datasets/tags', []);
    await mockDatasetsSorted(page, createDatasets(3).reverse(), { sortedDelayMs: 1500 });

    await page.goto('/data/datasets');
    const dataRows = page.getByRole('row').filter({ hasText: /^데이터셋\s/ });
    await expect(dataRows).toHaveCount(3);

    const table = page.getByRole('table', { name: '데이터셋 목록' });
    const nameHeader = page.getByRole('columnheader', { name: /이름/ });
    const createdAtHeader = page.getByRole('columnheader', { name: /생성일/ });
    const sortedRequest = page.waitForRequest(
      (req) => req.url().includes('/api/v1/datasets') && req.url().includes('sortBy=name'),
    );
    await nameHeader.getByRole('button').click();
    await sortedRequest;

    // 응답 전 — 행은 옛 순서(데이터셋 3 먼저), 머리글은 누른 방향. 누른 열에만 받는 중 아이콘, 표는 aria-busy
    await expect(dataRows.first()).toContainText('데이터셋 3');
    await expect(nameHeader).toHaveAttribute('aria-sort', 'ascending');
    await expect(nameHeader.getByTestId('sort-pending')).toBeVisible();
    await expect(createdAtHeader.getByTestId('sort-pending')).toHaveCount(0);
    await expect(table).toHaveAttribute('aria-busy', 'true');
    expect(new URL(page.url()).searchParams.get('sort')).toBe('name');

    // 응답 뒤 — 행이 새 정렬로 바뀌고 받는 중 표시는 사라진다
    await expect(dataRows.first()).toContainText('데이터셋 1');
    await expect(nameHeader).toHaveAttribute('aria-sort', 'ascending');
    await expect(nameHeader.getByTestId('sort-pending')).toHaveCount(0);
    await expect(table).not.toHaveAttribute('aria-busy', 'true');
  });

  /**
   * 손으로 고친 `?order=desc`(유효한 sort 없음)에는 sortDir 을 싣지 않는다 —
   * 실으면 id 내림차순으로 정렬되는데 머리글엔 정렬 표시가 없어 어긋난다(WD-1186 리뷰 반영, 2번 고칠 것).
   */
  test('정렬 키 없이 order 만 있는 주소에는 sortDir 을 싣지 않는다 (WD-1186 리뷰 반영)', async ({
    authenticatedPage: page,
  }) => {
    await mockApi(page, 'GET', '/api/v1/dataset-categories', createCategories());
    await mockApi(page, 'GET', '/api/v1/datasets/tags', []);
    const cap = await mockApi(page, 'GET', '/api/v1/datasets', createPageResponse(createDatasets(3)), {
      capture: true,
    });

    await page.goto('/data/datasets?order=desc');
    await expect(page.getByRole('columnheader', { name: /이름/ })).toHaveAttribute('aria-sort', 'none');
    await expect(page.getByRole('row').filter({ hasText: /^데이터셋\s/ })).toHaveCount(3);

    // 요청이 하나는 잡혔는지(줄이 없으면 '' 이라 기대값과 어긋나 실패) 확인하며 sortDir 이 없는지 본다
    await expect.poll(() => {
      const last = cap.lastRequest();
      return last ? `${last.searchParams.get('sortBy')}|${last.searchParams.get('sortDir')}` : '';
    }).toBe('null|null');
  });
});
