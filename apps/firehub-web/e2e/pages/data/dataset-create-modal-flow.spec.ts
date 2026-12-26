import type { Page } from '@playwright/test';

import { createDatasetDetail } from '../../factories/dataset.factory';
import { createPageResponse, mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { grantDatasetPermissions, setupDatasetMocks } from '../../fixtures/dataset.fixture';
import { expectWrapped } from '../../fixtures/long-name-layout';

// 생성·수정·삭제 진입점은 권한이 있을 때만 보인다(WD-144) — 기본 인증 fixture 는 권한이 비어 있으므로 쓰기 흐름을 검증하는 이 spec 은
// 데이터셋 쓰기 권한(dataset:write·dataset:delete 포함)을 준다. 조회 전용 노출은 dataset-list-permissions.spec.ts 가 검증한다.
test.beforeEach(async ({ authenticatedPage: page }) => {
  await grantDatasetPermissions(page);
});

/**
 * 데이터셋 생성 2단계 모달 플로우 E2E 테스트
 *
 * 유형(저장방식/출처)이 폼 내부 Select에서 분리되어, 목록 페이지의 "데이터셋 추가" 버튼이
 * 2단계 모달(저장방식 → 출처)을 띄우고 선택 결과를 URL 쿼리로 전달하며 생성 폼으로 이동한다.
 *
 * 검증 범위 (입력 → API payload → UI 반영):
 * - 테이블 경로: 저장방식(테이블) → 출처(원본) → /new?storageType=TABLE&originType=SOURCE
 *   → 컬럼 정의 카드 + "테이블/원본" 유형 표시 → 폼 제출 시 storageType/originType payload 검증
 *
 * WD-1436: 모달 단계 시험(문서 경로 이동·2단계 아이콘 WD-881·단계별 설명 WD-1368·다시 열면 1단계 WD-1379)은
 * vitest(src/pages/data/DatasetListPage.test.tsx)로, 문서 유형 생성 폼(테이블명·컬럼 숨김·payload)은 DatasetCreatePage.test.tsx 로 옮겼다.
 * 여기에는 목록 → 모달 → 생성 폼 → 상세까지 이어지는 흐름(@flow)과, 닫힘 애니메이션 동안 제목이 1단계 문구로 비치지 않는 것(@platform —
 * happy-dom 은 CSS 애니메이션이 없어 닫힘 중 제목을 볼 수 없다), 유형 카드의 줄바꿈·반응형 배치(@layout, WD-2135)만 남긴다.
 */
test.describe('데이터셋 생성 — 2단계 유형 선택 모달 플로우', () => {
  test(
    '테이블 → 원본 선택 시 생성 폼으로 이동하고 payload에 storageType/originType이 전달된다',
    { tag: ['@flow', '@smoke'] },
    async ({ authenticatedPage: page }) => {
      // 목록 페이지 기본 모킹 (카테고리, GET /datasets 목록, 태그)
      // — GET /datasets는 폼의 이름/테이블명 중복 검증 쿼리에도 재사용된다.
      await setupDatasetMocks(page);

      // POST /datasets payload 캡처 (GET 핸들러보다 나중에 등록 → 먼저 매칭, 비-POST는 fallback)
      const capture = await mockApi(
        page,
        'POST',
        '/api/v1/datasets',
        { id: 99, name: '신규 테이블셋' },
        { capture: true },
      );

      // 생성 성공 후 상세 페이지(/data/datasets/99)로 이동하므로 해당 API 모킹
      const detail99 = createDatasetDetail({ id: 99 });
      await mockApi(page, 'GET', '/api/v1/datasets/99', detail99);
      await mockApi(page, 'GET', '/api/v1/datasets/99/data', {
        columns: detail99.columns,
        rows: [],
        page: 0,
        size: 20,
        totalElements: 0,
        totalPages: 0,
      });
      await mockApi(page, 'GET', '/api/v1/datasets/99/stats', []);
      await mockApi(page, 'GET', '/api/v1/datasets/99/queries', createPageResponse([]));

      await page.goto('/data/datasets');
      await expect(page.getByRole('heading', { name: '데이터셋 관리' })).toBeVisible();

      // "데이터셋 추가" 클릭 → 1단계 모달 등장
      await page.getByRole('button', { name: '새 데이터셋' }).click();
      const dialog = page.getByRole('dialog');
      await expect(dialog.getByText('어떤 데이터셋을 만드시나요?')).toBeVisible();

      // 1단계: "테이블" 선택 → 2단계(출처 선택) 등장
      await dialog.getByRole('button', { name: '테이블' }).click();
      await expect(dialog.getByText('출처를 선택하세요')).toBeVisible();

      // 2단계: "원본" 선택 → 생성 폼으로 URL 쿼리와 함께 이동
      await dialog.getByRole('button', { name: '원본' }).click();
      await expect(page).toHaveURL('/data/datasets/new?storageType=TABLE&originType=SOURCE');

      // 테이블 유형이므로 컬럼 정의 카드가 표시된다
      await expect(page.getByRole('heading', { name: '컬럼 정의' })).toBeVisible();
      // 「저장 방식」·「출처」 분할 버튼에 "테이블"·"원본" 이 선택돼 보인다 (WD-1580)
      await expect(page.getByRole('radiogroup', { name: '저장 방식' }).getByRole('radio', { name: '테이블' })).toBeChecked();
      await expect(page.getByRole('radiogroup', { name: '출처' }).getByRole('radio', { name: '원본' })).toBeChecked();

      // 폼 입력 — 모킹된 5개 데이터셋과 충돌하지 않는 이름/테이블명 사용
      await page.getByLabel('데이터셋 이름').fill('신규 테이블셋');
      await page.getByLabel('테이블명').fill('new_table_ds');
      await page.getByPlaceholder('예: user_id').first().fill('col_a');

      await page.getByRole('button', { name: '만들기' }).click();

      // 입력값 → API payload 검증: storageType/originType이 정확히 전달되는지 확인
      const req = await capture.waitForRequest();
      expect(req.payload).toMatchObject({
        name: '신규 테이블셋',
        tableName: 'new_table_ds',
        storageType: 'TABLE',
        originType: 'SOURCE',
        columns: [expect.objectContaining({ columnName: 'col_a' })],
      });

      // 성공 후 상세 페이지로 이동 확인
      await expect(page).toHaveURL('/data/datasets/99');
    },
  );

  // WD-1379: 닫힘 애니메이션(~200ms) 동안 내용이 남으므로, 닫을 때 단계를 1로 되돌리면 제목이 1단계 문구로 비친다.
  // 대화상자 제목(h2)의 textContent 변화를 MutationObserver 로 전부 기록해 1단계 문구가 한 번도 나타나지 않았음을 검증한다.
  // 걸 때 한 번 기록하고 닫힘 중 data-state 속성 변화도 관찰해, 관찰기가 조용히 아무것도 못 본 채 통과하지 않게 한다(2단계 문구가 기록돼야 한다).
  type TitleWindow = { __wd1379Titles: string[] };
  const observeTitles = (page: Page) =>
    page.evaluate(() => {
      const w = window as unknown as TitleWindow;
      w.__wd1379Titles = [];
      const record = () => {
        const h2 = document.querySelector('[role="dialog"] h2');
        if (h2?.textContent) w.__wd1379Titles.push(h2.textContent);
      };
      record();
      new MutationObserver(record).observe(document.body, {
        subtree: true,
        childList: true,
        characterData: true,
        attributes: true,
      });
    });
  const readTitles = (page: Page) =>
    page.evaluate(() => (window as unknown as TitleWindow).__wd1379Titles);

  test('2단계에서 Esc 로 닫는 동안 제목이 1단계 문구로 바뀌지 않고 다시 열면 1단계부터 시작한다 (WD-1379)', { tag: '@platform' }, async ({
    authenticatedPage: page,
  }) => {
    await setupDatasetMocks(page);
    await page.goto('/data/datasets');
    await page.getByRole('button', { name: '새 데이터셋' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('button', { name: '테이블' }).click();
    await expect(dialog.getByText('출처를 선택하세요')).toBeVisible();

    await observeTitles(page);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);

    const titles = await readTitles(page);
    expect(titles).toContain('출처를 선택하세요');
    expect(titles).not.toContain('어떤 데이터셋을 만드시나요?');

    // 다시 열면 1단계부터 시작한다 (초기화 위치를 열 때로 옮겨도 동작 유지)
    await page.getByRole('button', { name: '새 데이터셋' }).click();
    await expect(page.getByRole('dialog').getByText('어떤 데이터셋을 만드시나요?')).toBeVisible();
  });

  test('2단계에서 「원본」을 골라 닫히는 동안 제목이 1단계 문구로 바뀌지 않는다 (WD-1379)', { tag: '@platform' }, async ({
    authenticatedPage: page,
  }) => {
    await setupDatasetMocks(page);
    await page.goto('/data/datasets');
    await page.getByRole('button', { name: '새 데이터셋' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('button', { name: '테이블' }).click();
    await expect(dialog.getByText('출처를 선택하세요')).toBeVisible();

    await observeTitles(page);
    await dialog.getByRole('button', { name: '원본' }).click();
    await expect(page).toHaveURL('/data/datasets/new?storageType=TABLE&originType=SOURCE');
    await expect(page.getByRole('dialog')).toHaveCount(0);

    // 목록 페이지가 언마운트되기 전까지 기록된 제목만 본다
    const titles = await readTitles(page);
    expect(titles).toContain('출처를 선택하세요');
    expect(titles).not.toContain('어떤 데이터셋을 만드시나요?');
  });

  // WD-2135: 유형 카드 글이 낱말 중간(「데이/터」)에서 끊기지 않고, 휴대폰 폭에서는 카드가 세로로 쌓인다.
  // 실제 줄바꿈·배치는 happy-dom 이 재지 못해 @layout E2E 로 둔다. 640px 은 3열로 바뀌는 sm 경계, 320px 은 가장 좁은 화면이다.
  for (const width of [1440, 640, 390, 320]) {
    test(`${width}px 에서 유형 카드 글이 낱말 중간에서 끊기지 않는다 (WD-2135)`, { tag: '@layout' }, async ({
      authenticatedPage: page,
    }) => {
      await page.setViewportSize({ width, height: 900 });
      await setupDatasetMocks(page);
      await page.goto('/data/datasets');
      await page.getByRole('button', { name: '새 데이터셋' }).click();
      const dialog = page.getByRole('dialog');
      await expect(dialog.getByText('어떤 데이터셋을 만드시나요?')).toBeVisible();
      // 열림 애니메이션(확대)이 끝난 뒤에 좌표를 잰다
      await dialog.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));

      const cards = [/^테이블/, /^문서/, /^파일/].map((name) => dialog.getByRole('button', { name }));
      const measured = [];
      for (const card of cards) {
        measured.push(
          await card.evaluate((el) => {
            // 공백으로 나눈 낱말마다 차지하는 줄(서로 다른 top) 수를 세어, 두 줄 이상에 걸친 낱말을 모은다
            const brokenWords: string[] = [];
            let checkedWordCount = 0;
            const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
            for (let node = walker.nextNode(); node; node = walker.nextNode()) {
              for (const match of (node.textContent ?? '').matchAll(/\S+/g)) {
                const range = document.createRange();
                range.setStart(node, match.index);
                range.setEnd(node, match.index + match[0].length);
                const tops = new Set(Array.from(range.getClientRects(), (r) => Math.round(r.top)));
                checkedWordCount += 1;
                if (tops.size > 1) brokenWords.push(match[0]);
              }
            }
            // 설명(두 번째 span)이 몇 줄로 그려졌는지
            const description = document.createRange();
            description.selectNodeContents(el.querySelectorAll('span')[1]);
            const descriptionLines = new Set(Array.from(description.getClientRects(), (r) => Math.round(r.top))).size;
            const { x, y, height } = el.getBoundingClientRect();
            return { brokenWords, checkedWordCount, descriptionLines, x, y, bottom: y + height };
          }),
        );
      }

      expect(measured.flatMap((m) => m.brokenWords)).toEqual([]);
      // 어느 카드든 설명까지 읽지 못한 채(제목 한 낱말만) 통과하지 않게
      for (const m of measured) expect(m.checkedWordCount).toBeGreaterThan(1);
      // 창이 가로로 넘치지 않는다
      await expectWrapped(dialog);

      const [first, second, third] = measured;
      if (width >= 640) {
        // 가로 3열: 윗변이 같고 설명은 두 줄
        expect([second.y, third.y]).toEqual([first.y, first.y]);
        expect(measured.map((m) => m.descriptionLines)).toEqual([2, 2, 2]);
      } else {
        // 세로로 쌓임: 왼변이 같고 앞 카드 아래에 놓인다
        expect([second.x, third.x]).toEqual([first.x, first.x]);
        expect(second.y).toBeGreaterThanOrEqual(first.bottom);
        expect(third.y).toBeGreaterThanOrEqual(second.bottom);
      }
    });
  }
});
