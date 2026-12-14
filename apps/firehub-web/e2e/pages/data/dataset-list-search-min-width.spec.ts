import { createDataset } from '../../factories/dataset.factory';
import { createPageResponse, mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { grantDatasetPermissions } from '../../fixtures/dataset.fixture';
import { expectNoHorizontalOverflow } from '../../fixtures/long-unbroken-name';

/**
 * 데이터셋 목록 — 검색 칸 최소 폭 (WD-1206)
 *
 * 1280px 에서 필터 한 줄이 꽉 차면 검색 input 이 flex 축소로 줄어들어 플레이스홀더
 * 「데이터셋 검색...」 오른쪽이 잘렸다 — SearchInput 에 min-w-60 을 더해 240px 아래로 줄지 않게 하고,
 * 폭이 모자라면 뒤쪽 토글이 다음 줄로 내려가게 한다(툴바 컨테이너가 flex-wrap 이라 가로 스크롤은 생기지 않는다).
 *
 * 검증:
 * 1. 1280 — 폭 ≥ 240, 플레이스홀더가 안쪽 텍스트 영역 안에 들어온다, 「임시 데이터셋 보기」 토글은 둘째 줄이다.
 * 2. 1280·390 — 문서·본문(main) 가로 스크롤이 없다. 390 은 검색 칸이 첫 줄 전체 폭을 쓴다.
 * 3. 1440 — 검색 칸과 「임시 데이터셋 보기」 토글이 한 줄이다.
 *
 * 높이에는 단언을 결합하지 않는다 — 폭·줄·가로 스크롤만 본다.
 */
test.describe('데이터셋 목록 — 검색 칸 최소 폭 (WD-1206)', { tag: '@layout' }, () => {
  const datasets = [
    createDataset({ id: 1, name: '가스 누출 데이터셋' }),
    createDataset({ id: 2, name: '나무 화재 데이터셋' }),
  ];

  // 목록 페이지 진입에 필요한 API 를 미리 깐다 — 모킹이 없으면 백엔드 없이 요청이 실패해 레이아웃이 흔들린다
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await grantDatasetPermissions(page);
    await mockApi(page, 'GET', '/api/v1/dataset-categories', []);
    await mockApi(page, 'GET', '/api/v1/datasets/tags', []);
    await mockApi(page, 'GET', '/api/v1/datasets', createPageResponse(datasets));
  });

  /**
   * 지정 뷰포트로 목록을 열고 검색 input 을 돌려준다 — 진입 직후 측정에 들어가지 않도록
   * 검색 칸과 목록 행이 뜰 때까지 함께 기다린다(스켈레톤·지연 렌더 중 재기는 폭·줄 판정을 흔든다).
   */
  async function openDatasets(page: import('@playwright/test').Page, size: { width: number; height: number }) {
    await page.setViewportSize(size);
    await page.goto('/data/datasets');
    const input = page.getByPlaceholder('데이터셋 검색...');
    await expect(input).toBeVisible();
    await expect(page.getByRole('row', { name: /가스 누출 데이터셋/ })).toBeVisible();
    return input;
  }

  test('1280px 에서 검색 칸이 240px 아래로 줄지 않고 플레이스홀더가 끝까지 보인다', async ({
    authenticatedPage: page,
  }) => {
    const input = await openDatasets(page, { width: 1280, height: 800 });

    // 최소 폭 — flex 축소로 240px(min-w-60) 아래로 줄어들지 않는다
    const box = await input.boundingBox();
    expect(box, '검색 input 위치').not.toBeNull();
    expect(box!.width).toBeGreaterThanOrEqual(240);

    // 플레이스홀더 실측 폭(canvas measureText)이 안쪽 텍스트 영역(clientWidth − 좌우 패딩) 안에 들어와야 잘리지 않는다
    const m = await input.evaluate((el) => {
      const s = getComputedStyle(el);
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d');
      ctx!.font = s.font;
      return {
        text: ctx!.measureText(el.getAttribute('placeholder') ?? '').width,
        area: el.clientWidth - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight),
      };
    });
    expect(m.text).toBeLessThanOrEqual(m.area);

    // 폭을 확보하려면 줄이 갈라져야 한다 — 토글은 둘째 줄에 있어야 한다(같은 줄이면 토글 y 가 첫 줄 높이 안에 있다)
    const toggle = page.getByRole('button', { name: '임시 데이터셋 보기' });
    await expect(toggle).toBeVisible();
    const toggleBox = await toggle.boundingBox();
    expect(toggleBox, '임시 토글 위치').not.toBeNull();
    expect(toggleBox!.y).toBeGreaterThanOrEqual(box!.y + box!.height);
  });

  test('1280px·390px 에서 문서 가로 스크롤이 없다', async ({ authenticatedPage: page }) => {
    // 최소 폭이 본문을 밀어내지 않는지 — 문제 구간 1280 과 모바일 390 모두에서
    for (const size of [
      { width: 1280, height: 800 },
      { width: 390, height: 844 },
    ]) {
      await openDatasets(page, size);
      // 루트가 overflow-hidden 이라 문서만 보면 실제 넘침을 못 잡는다 — 스크롤 컨테이너인 main 과 문서를 함께 본다
      await expectNoHorizontalOverflow(page);
    }

    // 390: 검색 칸이 첫 줄 전체 폭을 쓴다 — 무넘침만으로는 줄을 나눠 끼운 잘못된 배분도 통과하므로 전폭을 직접 단언한다
    const input = await openDatasets(page, { width: 390, height: 844 });
    // input → SearchInput 을 감싼 div → 필터 툴바 행
    const toolbarBox = await input.locator('xpath=..').locator('xpath=..').boundingBox();
    const inputBox = await input.boundingBox();
    expect(inputBox, '검색 input 위치').not.toBeNull();
    expect(toolbarBox, '필터 툴바 위치').not.toBeNull();
    expect(inputBox!.width).toBeGreaterThanOrEqual(toolbarBox!.width - 1);
  });

  test('1440px 에서 툴바는 한 줄이다', async ({ authenticatedPage: page }) => {
    const input = await openDatasets(page, { width: 1440, height: 900 });
    const toggle = page.getByRole('button', { name: '임시 데이터셋 보기' });
    await expect(toggle).toBeVisible();

    // 한 줄이면 items-center 로 두 세로 중심이 맞고, 줄이 갈라지면 중심이 벌어진다
    const inputBox = await input.boundingBox();
    const toggleBox = await toggle.boundingBox();
    expect(inputBox, '검색 input 위치').not.toBeNull();
    expect(toggleBox, '임시 토글 위치').not.toBeNull();
    const inputCenter = inputBox!.y + inputBox!.height / 2;
    const toggleCenter = toggleBox!.y + toggleBox!.height / 2;
    expect(Math.abs(inputCenter - toggleCenter)).toBeLessThanOrEqual(1);
  });
});
