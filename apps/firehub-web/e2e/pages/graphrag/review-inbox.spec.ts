/**
 * AI 검수 인박스 E2E — WD-1440 에서 브라우저 없이 볼 수 있는 검증은 vitest(src/pages/graphrag/ReviewInboxPage.test.tsx)로 옮겼다.
 * 여기에는 happy-dom 이 재지 못하는 것만 남긴다: 폭·넘침·글자 크기·클릭 상자(@layout), 포커스 이동·복원(@input),
 * 하드 이동·새로고침 뒤 유지(@platform), 라우트→페이지→API→화면 대표 흐름과 앱 전역 재시도 규칙(@wiring).
 */
import type { Locator, Page } from '@playwright/test';

import { createEvidenceChunk, createPropertyReviewItem, createRelationReviewItem, createSynonymReviewItem } from '../../factories/reviewItem.factory';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { gotoUntilReady } from '../../fixtures/first-visit'; // WD-903: 첫 진입 직후 조작은 대상이 보일 때까지 먼저 기다린다
import { enterWithListError } from '../../fixtures/list-retry';
import { expectInsideHorizontally, expectNoHorizontalOverflow, expectNoOverflowWithin, NARROW_DESKTOP_VIEWPORT } from '../../fixtures/long-unbroken-name';
import { expectTableErrorAlert } from '../../fixtures/table-error-alert';

test.describe('AI 검수 인박스', () => {
  // 기본은 검수 권한(dataset:write)이 있는 사용자 — 조치 버튼은 이 권한이 있을 때만 그려진다(WD-127).
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/v1/auth/me/permissions', ['dataset:read', 'dataset:write']);
  });

  // 대표 정상 흐름 — 목록 조회 → 행 렌더 → 원문 근거 보기로 상세 패널을 연다.
  test('검수 목록이 렌더링되고 원문 근거 보기로 근거 패널을 연다', { tag: ['@wiring', '@smoke'] }, async ({ authenticatedPage: page }) => {
    const chunk = createEvidenceChunk();
    await mockApi(page, 'GET', '/api/v1/graphrag/review-items', [createSynonymReviewItem(), createPropertyReviewItem()]);
    await mockApi(page, 'GET', '/api/v1/graphrag/review-items/1/evidence', [chunk]);
    await page.goto('/knowledge-graph/review');

    await expect(page.getByText('전기적 요인')).toBeVisible();
    await expect(page.getByText('0.707')).toBeVisible();
    await expect(page.getByText('“수천만원대”')).toBeVisible();

    await page.getByRole('button', { name: /전기적 요인.*원문 근거 보기/ }).click();
    await expect(page.getByText(chunk.content)).toBeVisible();
  });

  // WD-126: 403 은 재시도해도 소용없어 앱 전역 QueryClient(src/lib/query-retry.ts)가 다시 요청하지 않는다 — vitest 의 시험 QueryClient 는 재시도를 꺼서 여기서만 잰다.
  test('검수 항목 조회가 403 이면 앱 전역 재시도 없이 한 번만 요청한다 (WD-126)', { tag: '@wiring' }, async ({ authenticatedPage: page }) => {
    const capture = await mockApi(
      page,
      'GET',
      '/api/v1/graphrag/review-items',
      { status: 403, error: 'Forbidden', message: 'Missing required permission: dataset:read' },
      { status: 403, capture: true },
    );
    await page.goto('/knowledge-graph/review');

    await expect(page.getByTestId('review-inbox-table').getByText('AI 검수 항목 목록을 볼 권한이 없습니다. 관리자에게 권한을 요청하세요.')).toBeVisible();
    expect(capture.requests).toHaveLength(1);
  });

  // WD-1133: 공용 TableCell 의 whitespace-nowrap 때문에 공백 없는 긴 토큰이 내용 칸을 넘쳐 옆 칸(신호·조치)을 덮었다.
  // 내용 칸 안에서 감겨야 하고, 조치 버튼은 표 밖으로 밀리지 않아야 한다.
  const LONG_TOKEN = 'LongEntityNameWithoutAnySpaceCharacter'.repeat(3);
  // 긴 토큰이 들어간 항목 종류별 케이스 — 본문(synonym)·배지(property/relation)가 각각 칸을 밀어내지 않는지 본다.
  const longTokenCases = [
    {
      name: '동의어 이름·사유',
      items: () => [
        createSynonymReviewItem({ id: 1, payload: { entityType: '고객사', nameA: LONG_TOKEN, nameB: '상하이' }, reason: LONG_TOKEN }),
        createSynonymReviewItem({ id: 3 }),
      ],
    },
    {
      name: '속성 propertyName 배지',
      items: () => [
        createPropertyReviewItem({
          id: 1,
          payload: { entityKey: '3:창고 화재', entityType: 'Incident', propertyName: LONG_TOKEN, dataType: 'text', rawText: '값', sourceChunkIds: [7] },
        }),
        createSynonymReviewItem({ id: 3 }),
      ],
    },
    {
      name: '관계 relType 배지',
      items: () => [
        createRelationReviewItem({
          id: 1,
          payload: { subjectKey: '12:노후 배선', relType: LONG_TOKEN, objectKey: '34:창고 화재', subjectName: '노후 배선', objectName: '창고 화재', sourceChunkIds: [9] },
        }),
        createSynonymReviewItem({ id: 3 }),
      ],
    },
  ];
  // 내용 칸 글자 상자의 오른쪽 끝이 다음(신호) 칸 왼쪽 끝을 넘지 않고, 칸 자체도 가로로 넘치지 않는다 (WD-1133)
  async function expectNoCoverNextCell(cell: Locator, label: string) {
    const m = await cell.evaluate((td) => {
      const range = document.createRange();
      range.selectNodeContents(td);
      const textRight = Math.max(...Array.from(range.getClientRects()).map((r) => r.right));
      const next = td.nextElementSibling as HTMLElement;
      return { textRight, nextLeft: next.getBoundingClientRect().left, overflow: td.scrollWidth - td.clientWidth };
    });
    expect(m.textRight, `${label} 내용 글자가 신호 칸을 덮음`).toBeLessThanOrEqual(m.nextLeft + 1);
    expect(m.overflow, `${label} 내용 칸 가로 넘침(px)`).toBeLessThanOrEqual(1);
  }
  // 한 번 진입한 뒤 뷰포트만 바꿔 가며(새로고침 없이) 다시 잰다 — 뷰포트만 다른 케이스를 따로 띄우지 않는다.
  const longTokenViewports = [{ width: 1440, height: 900 }, NARROW_DESKTOP_VIEWPORT];
  for (const c of longTokenCases) {
    test(`내용 칸의 공백 없는 긴 토큰(${c.name})이 감겨 신호·조치 칸을 덮지 않는다 (WD-1133)`, { tag: '@layout' }, async ({
      authenticatedPage: page,
    }) => {
      await mockApi(page, 'GET', '/api/v1/graphrag/review-items', c.items());
      await page.goto('/knowledge-graph/review');

      const table = page.getByTestId('review-inbox-table');
      const row = table.getByRole('row').filter({ hasText: LONG_TOKEN }).first();
      for (const viewport of longTokenViewports) {
        const label = `${viewport.width}px`;
        await page.setViewportSize(viewport);
        await expect(row).toBeVisible();
        await expectNoCoverNextCell(row.locator('td').filter({ hasText: LONG_TOKEN }).first(), label);
        // 승인(적용) 버튼이 표 밖으로 밀리지 않는다
        // WD-1149: 기준을 <table> 자신이 아니라 스크롤 상자로 — 표가 늘어도 늘 통과하던 단언이다.
        const scroller = page.locator('[data-slot="table-container"]');
        await expectInsideHorizontally(row.getByRole('button', { name: /승인|적용|적재/ }).first(), scroller, `${label} 조치 버튼`, { content: false });
        // WD-1149: overflow-x-auto 컨테이너가 넘침을 삼켜 문서·main 은 그대로라, 표가 넘치는 회귀를 여기서 잡는다.
        await expectNoOverflowWithin(scroller, `${label} 표 컨테이너`);
        await expectNoHorizontalOverflow(page);
      }
    });
  }

  // WD-1695: 처리 불가 배지·긴 사유가 390px 에서 칸·문서 밖으로 넘치지 않고 감긴다.
  test('처리 불가 배지와 긴 사유가 390px 에서 감겨 표·문서 밖으로 넘치지 않는다 (WD-1695)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const reason = '그래프에 「' + LONG_TOKEN + '」 노드가 없습니다';
    await mockApi(page, 'GET', '/api/v1/graphrag/review-items', [createSynonymReviewItem({ id: 1, blockedReason: reason })]);
    await page.goto('/knowledge-graph/review');

    const badge = page.getByTestId('review-inbox-table').getByText('처리 불가', { exact: true });
    const reasonBox = page.getByTestId('review-inbox-table').getByText(reason);
    await expect(badge).toBeVisible();
    const cell = page.getByTestId('review-inbox-table').locator('td').filter({ hasText: reason }).first();
    const cellBox = (await cell.boundingBox())!;
    for (const [name, loc] of [['배지', badge], ['사유', reasonBox]] as const) {
      const box = (await loc.boundingBox())!;
      expect(box.x + box.width, `${name} 오른쪽이 내용 칸 안`).toBeLessThanOrEqual(cellBox.x + cellBox.width + 1);
    }
    // 390px 에서는 표 컨테이너가 가로 스크롤되는 것이 설계(조치 칸 nowrap)라 컨테이너 넘침은 보지 않는다 — 문서가 안 밀리면 된다.
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  });

  // WD-1133: 근거 패널(colSpan 칸)도 공백 없는 긴 URL 이 칸·표를 넘치지 않고 감겨야 한다.
  test('원문 근거의 공백 없는 긴 URL 이 감겨 표 밖으로 넘치지 않는다 (WD-1133)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    const url = 'https://example.com/' + 'a'.repeat(200);
    await page.setViewportSize({ width: 1440, height: 900 });
    await mockApi(page, 'GET', '/api/v1/graphrag/review-items', [createSynonymReviewItem({ id: 1 })]);
    await mockApi(page, 'GET', '/api/v1/graphrag/review-items/1/evidence', [createEvidenceChunk({ content: url })]);
    await page.goto('/knowledge-graph/review');

    const table = page.getByTestId('review-inbox-table');
    await table.getByRole('button', { name: /원문 근거 보기/ }).first().click();
    await expect(table.getByText(url)).toBeVisible();

    // WD-1149: 표 밖으로 넘치지 않는다는 시험의 진짜 대상은 스크롤 상자다 — <table> 은 내용만큼 넓어져도 늘 자기 안이라 통과했다.
    const scroller = page.locator('[data-slot="table-container"]');
    await expectInsideHorizontally(table.getByRole('button', { name: /승인/ }).first(), scroller, '조치 버튼', { content: false });
    await expectNoOverflowWithin(scroller, '표 컨테이너');
    await expectNoHorizontalOverflow(page);
  });

  // WD-813: 제목이 앱 다른 화면의 h1 체계(28px/600/tracking-tight)와 같아야 한다.
  test('페이지 제목이 앱 h1 체계(28px)다 (WD-813)', { tag: '@layout' }, async ({
    authenticatedPage: page,
  }) => {
    await mockApi(page, 'GET', '/api/v1/graphrag/review-items', []);
    await page.goto('/knowledge-graph/review');

    const h1 = page.getByRole('heading', { level: 1, name: 'AI 검수' });
    await expect(h1).toBeVisible();
    await expect(h1).toHaveCSS('font-size', '28px');
    await expect(h1).toHaveCSS('font-weight', '600');
    await expect(h1).toHaveCSS('letter-spacing', '-0.7px');
  });

  // WD-1709: AI 검수 본문이 AppLayout main(p-6)에 자기 패딩을 또 얹어 좌우 48px 로 밀리던 회귀를 막는다.
  // 패딩·간격은 happy-dom 이 못 재므로 실제 레이아웃 좌표로 main 시작선 24px, 헤더→탭 24px 을 두 폭에서 확인한다.
  test('본문이 main 콘텐츠 시작선(좌 24px)에 서고 헤더→탭 간격이 24px 이다 (WD-1709)', { tag: '@layout' }, async ({
    authenticatedPage: page,
  }) => {
    await mockApi(page, 'GET', '/api/v1/graphrag/review-items', [createSynonymReviewItem()]);

    for (const width of [1440, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto('/knowledge-graph/review');
      await expect(page.getByText('전기적 요인').first()).toBeVisible();

      const mainBox = await page.locator('main').boundingBox();
      const h1 = page.getByRole('heading', { level: 1, name: 'AI 검수' });
      const h1Box = await h1.boundingBox();
      // 헤더 블록 = h1 을 감싼 div (제목 + 설명)
      const headerBox = await h1.locator('xpath=..').boundingBox();
      const tabsBox = await page.locator('[data-slot=tabs-list]').first().boundingBox();
      if (!mainBox || !h1Box || !headerBox || !tabsBox) throw new Error('레이아웃 상자를 얻지 못했다');

      expect(Math.round(h1Box.x - mainBox.x), `${width}px 좌측 여백`).toBe(24);
      // 오른쪽도 main 콘텐츠 끝선(24px)까지 차야 한다 — 한쪽만 패딩이 되살아나도 잡는다.
      expect(Math.round(mainBox.x + mainBox.width - (headerBox.x + headerBox.width)), `${width}px 우측 여백`).toBe(24);
      expect(Math.round(tabsBox.y - (headerBox.y + headerBox.height)), `${width}px 헤더→탭 간격`).toBe(24);
    }
  });

  // #422·WD-956 — 「더 보기」 실패 뒤 「다시 시도」를 키보드로 눌러도 초점이 버튼에 남는지(포커스는 happy-dom 이 못 잰다).
  // 그 밖의 무한스크롤 시험은 vitest 로 옮겼다.
      test('「다시 시도」를 키보드로 눌러 재요청 중이어도 초점이 버튼에 남고 또 실패해도 유지된다 (WD-956)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
        const page0Items = Array.from({ length: 50 }, (_, i) =>
          createSynonymReviewItem({ id: i + 1, payload: { entityType: 'Cause', nameA: `요인${i}`, nameB: `누전${i}` } }));

        // 둘째 쪽 요청 수 — 처음 2개(첫 요청+재시도)는 즉시 실패, 이후 4개(다시 시도 한 번분)는 1.5초 지연 뒤 실패.
        let secondPageCount = 0;
        await page.route((url) => url.pathname === '/api/v1/graphrag/review-items', async (route) => {
          if (route.request().method() !== 'GET') return route.fallback();
          const isSecond = new URL(route.request().url()).searchParams.has('afterId'); // 둘째 쪽은 커서를 싣는다(WD-1721)
          if (!isSecond) {
            return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(page0Items) });
          }
          secondPageCount += 1;
          if (secondPageCount > 2) await new Promise((r) => setTimeout(r, 1500));
          return route.fulfill({
            status: 500, contentType: 'application/json',
            body: JSON.stringify({ status: 500, error: 'Internal Server Error', message: 'boom' }),
          });
        });

        await page.goto('/knowledge-graph/review');
        await expect(page.getByText('요인0')).toBeVisible();
        await page.getByRole('button', { name: '더 보기' }).click();
        await expect(page.getByRole('alert').filter({ hasText: '다음 목록을 불러오지 못했습니다.' })).toHaveCount(1);

        const retry = page.getByRole('button', { name: '다시 시도' });
        await retry.focus();
        await page.keyboard.press('Enter');

        // 재요청이 진행되는 동안 버튼은 잠기되(aria-disabled) 초점은 그대로다
        await expect(retry).toHaveAttribute('aria-disabled', 'true');
        await expect(retry).toBeFocused();
        // 잠긴 동안 Enter 를 더 눌러도 겹침 요청이 생기지 않는다
        await page.keyboard.press('Enter');
        // 또 실패해도 초점이 버튼에 남는다
        await expect.poll(() => secondPageCount, { timeout: 8000 }).toBe(4);
        await expect(retry).not.toHaveAttribute('aria-disabled', 'true'); // PendingButton 은 잠금 해제 시 속성을 뺀다
        await expect(retry).toBeFocused();
        await page.waitForLoadState('networkidle');
        expect(secondPageCount).toBe(4);
      });

  // #495 — 탭 필터 URL 이 하드 이동·새로고침 뒤에도 유지되는지(문서를 새로 여는 일은 happy-dom 이 못 한다). 탭 클릭·폴백은 vitest.
  test.describe('탭 필터 URL 유지 (#495)', () => {
    test('속성 탭 선택 후 다른 페이지로 이동했다가 뒤로가기하면 속성 탭이 그대로 선택되어 있다', { tag: '@platform' }, async ({ authenticatedPage: page }) => {
      await mockApi(page, 'GET', '/api/v1/graphrag/review-items', [createPropertyReviewItem()]);

      await gotoUntilReady(page, '/knowledge-graph/review', page.getByRole('tab', { name: '속성' }));
      await page.getByRole('tab', { name: '속성' }).click();
      await expect(page.getByRole('tab', { name: '속성' })).toHaveAttribute('aria-selected', 'true');

      await page.goto('/knowledge-graph/explore');
      await page.goBack();

      await expect(page.getByRole('tab', { name: '속성' })).toHaveAttribute('aria-selected', 'true');
      await expect(page.getByRole('tab', { name: '전체' })).toHaveAttribute('aria-selected', 'false');
    });

    test('속성 탭 선택 후 새로고침해도 필터가 유지된다', { tag: '@platform' }, async ({ authenticatedPage: page }) => {
      await mockApi(page, 'GET', '/api/v1/graphrag/review-items', [createPropertyReviewItem()]);

      await gotoUntilReady(page, '/knowledge-graph/review', page.getByRole('tab', { name: '속성' }));
      await page.getByRole('tab', { name: '속성' }).click();
      await expect(page.getByRole('tab', { name: '속성' })).toHaveAttribute('aria-selected', 'true');

      await page.reload();

      await expect(page.getByRole('tab', { name: '속성' })).toHaveAttribute('aria-selected', 'true');
    });
  });

  // WD-1655: 정정값이 남은 채 브라우저 뒤로 가기를 누르면 「저장하지 않은 변경사항」 확인 창이 뜬다 — 실제 history 이동은 happy-dom 이 못 재 E2E 로 둔다.
  test('정정값이 남은 채 브라우저 뒤로 가기를 누르면 확인 창이 뜨고, 취소하면 값이 남는다 (WD-1655)', { tag: '@platform' }, async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/v1/graphrag/review-items', [createPropertyReviewItem()]);

    // 실제 히스토리 스택이 쌓이도록 탐색 화면에서 사이드바 링크로 SPA 이동한다(goto 는 문서를 새로 열어 뒤로 가기가 popstate 가 아니다)
    await page.goto('/knowledge-graph/explore');
    await page.locator('a[href^="/knowledge-graph/review"]').first().click();
    await page.getByRole('tab', { name: '속성' }).click();
    // 탭 전환이 끝날 때까지 기다린다 — 전환 중에는 앞 탭의 입력 칸이 남아 있다 사라져, 그 칸에 넣은 글자가 버려진다(WD-1835)
    await expect(page.getByRole('tab', { name: '속성' })).toHaveAttribute('aria-selected', 'true');
    const input = page.getByTestId('review-inbox-table').getByRole('textbox').first();
    await input.fill('30000000');
    // 값이 실제로 들어가야 미저장 가드가 켜진다 — 확인하고 뒤로 간다
    await expect(input).toHaveValue('30000000');

    await page.goBack();

    const dialog = page.getByRole('alertdialog');
    await expect(dialog).toContainText('저장하지 않은 변경사항');
    expect(new URL(page.url()).pathname).toBe('/knowledge-graph/review');
    await dialog.getByRole('button', { name: '취소' }).click();
    await expect(dialog).toBeHidden();
    await expect(input).toHaveValue('30000000');
  });

  // WD-900: 근거 토글의 클릭 상자가 글자 높이(16px)뿐이라 누르기 어려웠다 — 접힘·펼침 모두 32px 이상이어야 한다.
  test('원문 근거 토글은 접힘·펼침 모두 클릭 영역 높이가 32px 이상이다 (WD-900)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/v1/graphrag/review-items', [createSynonymReviewItem(), createPropertyReviewItem()]);
    await mockApi(page, 'GET', '/api/v1/graphrag/review-items/2/evidence', [createEvidenceChunk()]);

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/knowledge-graph/review');

    // 클릭 상자가 가로·세로 모두 32px 이상인지 잰다 — boundingBox 가 null 이면 먼저 실패시켜 원인을 분명히 한다.
    const expectMinTarget = async (locator: Locator) => {
      const box = await locator.boundingBox();
      expect(box).not.toBeNull();
      expect(box?.height).toBeGreaterThanOrEqual(32);
      expect(box?.width).toBeGreaterThanOrEqual(32);
    };

    const toggles = page.getByRole('button', { name: /원문 근거 보기/ });
    await expect(toggles).toHaveCount(2);
    for (const toggle of await toggles.all()) {
      await expectMinTarget(toggle);
    }

    // 목록 순서가 바뀌어도 evidence 를 모킹한 속성 행(id 2)을 누르도록 접근 가능한 이름(대상 요약)으로 고른다.
    const propertyToggle = page.getByRole('button', { name: /피해액.*원문 근거 보기/ });
    // 상자 가장자리(글자 밖)를 눌러도 반응해야 한다 — 글자에만 반응하는 회귀를 잡는다.
    await propertyToggle.click({ position: { x: 2, y: 2 } });
    const hide = page.getByRole('button', { name: /피해액.*근거 숨기기/ });
    await expect(hide).toHaveAttribute('aria-expanded', 'true');
    await expectMinTarget(hide);

    // 모바일 폭에서도 32px 이상이고 가로 넘침이 없으며, 실제로 눌러 다시 접힌다
    await page.setViewportSize({ width: 375, height: 800 });
    await expectMinTarget(hide);
    await expectNoHorizontalOverflow(page);
    await hide.click();
    await expect(page.getByRole('button', { name: /피해액.*원문 근거 보기/ })).toHaveAttribute('aria-expanded', 'false');
  });
  // WD-872 — 「다시 시도」 뒤 키보드 초점 유지·이동(포커스는 happy-dom 이 못 잰다). 나머지 근거 실패 시험은 vitest 로 옮겼다.
  test.describe('원문 근거 다시 시도 초점 (WD-872)', { tag: '@input' }, () => {
    // 근거를 여는 항목은 하나로 두고 근거 URL 도 그 id 에서 만든다
    const ITEM = createPropertyReviewItem();
    const EVIDENCE_URL = `/api/v1/graphrag/review-items/${ITEM.id}/evidence`;
    const FAIL_TEXT = '원문 근거를 불러오지 못했습니다.';

    // 목록을 모킹하고 근거 보기를 누른다 — 근거 응답은 각 시험이 먼저 정한다.
    async function openEvidence(page: Page) {
      await mockApi(page, 'GET', '/api/v1/graphrag/review-items', [ITEM]);
      await gotoUntilReady(page, '/knowledge-graph/review', page.getByRole('button', { name: '원문 근거 보기' }));
      await page.getByRole('button', { name: '원문 근거 보기' }).click();
    }

    // WD-872 리뷰 후속: 재조회 중 버튼이 disabled 가 되거나 성공 뒤 사라지면 키보드·스크린리더 사용자의 포커스가 body 로 떨어진다(#337 선례).
    test('키보드로 다시 시도해 성공하면 포커스가 body 로 떨어지지 않고 근거 패널로 옮겨진다', async ({
      authenticatedPage: page,
    }) => {
      const chunk = createEvidenceChunk();
      let calls = 0;
      let releaseRetry: () => void = () => {};
      const retryGate = new Promise<void>((resolve) => (releaseRetry = resolve));
      await page.route((url) => url.pathname === EVIDENCE_URL, async (route) => {
        calls += 1;
        // 처음 2회(최초 + src/lib/query-client.ts 전역 retry 1회)는 500 — 전역 retry 횟수가 바뀌면 이 숫자도 바꾼다. 3번째가 수동 재시도다.
        if (calls <= 2) {
          return route.fulfill({ status: 500, contentType: 'application/json', body: '{}' });
        }
        // 재조회 응답을 붙잡아 「불러오는 중」 동안의 포커스를 확인한다
        await retryGate;
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([chunk]) });
      });
      await openEvidence(page);

      const retry = page.getByRole('button', { name: '원문 근거 다시 시도' });
      await expect(retry).toBeVisible({ timeout: 10000 });
      await retry.focus();
      await page.keyboard.press('Enter');

      // 재조회 중에도 버튼이 포커스를 잃지 않는다(disabled 가 아니라 aria-disabled)
      const busy = page.getByRole('button', { name: '원문 근거 불러오는 중…' });
      await expect(busy).toBeFocused();
      await expect(busy).toHaveAttribute('aria-disabled', 'true');
      releaseRetry();

      await expect(page.getByText(chunk.content)).toBeVisible({ timeout: 10000 });
      await expect(page.getByTestId(`review-evidence-live-${ITEM.id}`)).toBeFocused();
    });

    test('다시 시도가 또 실패하면 포커스가 다시 시도 버튼에 그대로 있다', async ({ authenticatedPage: page }) => {
      await mockApi(page, 'GET', EVIDENCE_URL, {}, { status: 500 });
      await openEvidence(page);

      const retry = page.getByRole('button', { name: '원문 근거 다시 시도' });
      await expect(retry).toBeVisible({ timeout: 10000 });
      await retry.focus();
      await page.keyboard.press('Enter');

      await expect(page.getByText(FAIL_TEXT)).toBeVisible();
      await expect(retry).toBeVisible({ timeout: 10000 });
      await expect(retry).toBeFocused();
    });
  });

  // #315 — 확인 다이얼로그가 열리면 기본 포커스는 취소여야 한다(Enter 오입력이 곧바로 확정되지 않게). 포커스는 happy-dom 이 못 잰다.
  test('승인을 누르면 확인 다이얼로그의 기본 포커스가 취소 버튼이다 (#315)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/v1/graphrag/review-items', [createSynonymReviewItem()]);
    await gotoUntilReady(page, '/knowledge-graph/review', page.getByRole('button', { name: '승인' }));
    await page.getByRole('button', { name: '승인' }).click();

    await expect(page.getByTestId('review-decide-confirm')).toBeVisible();
    await expect(page.getByTestId('review-decide-confirm-cancel')).toBeFocused();
  });

  // #337 회귀 가드 — #315의 `autoFocus`가 #328 포커스 복귀 훅의 트리거 캡처를 가로채
  // 이 페이지의 확인 다이얼로그만 닫힘 후 포커스가 <body>로 떨어지던 결함.
  // 세 경로(ESC / 취소 / 확정 후 행 소멸) 모두 키보드 사용자가 원래 위치로 돌아와야 한다.
  test.describe('확인 다이얼로그 닫힘 후 포커스 복귀 (#337)', { tag: '@input' }, () => {
    test('ESC로 닫으면 포커스가 트리거(승인) 버튼으로 돌아온다', async ({ authenticatedPage: page }) => {
      await mockApi(page, 'GET', '/api/v1/graphrag/review-items', [createSynonymReviewItem()]);
      const trigger = page.getByRole('button', { name: '승인' });
      await gotoUntilReady(page, '/knowledge-graph/review', trigger);

      // 키보드 전용 사용자와 동일한 경로 — 트리거에 포커스를 두고 Enter로 연다.
      await trigger.focus();
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('review-decide-confirm-cancel')).toBeFocused();

      await page.keyboard.press('Escape');
      await expect(page.getByTestId('review-decide-confirm')).toHaveCount(0);
      await expect(trigger).toBeFocused();
    });

    test('취소 버튼으로 닫으면 포커스가 트리거(거부) 버튼으로 돌아온다', async ({ authenticatedPage: page }) => {
      await mockApi(page, 'GET', '/api/v1/graphrag/review-items', [createSynonymReviewItem()]);
      const trigger = page.getByRole('button', { name: '거부' });
      await gotoUntilReady(page, '/knowledge-graph/review', trigger);

      await trigger.focus();
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('review-decide-confirm-cancel')).toBeFocused();

      await page.keyboard.press('Enter'); // 기본 포커스가 취소이므로 Enter = 취소
      await expect(page.getByTestId('review-decide-confirm')).toHaveCount(0);
      await expect(trigger).toBeFocused();
    });

    test('거부를 확정해 행이 사라지면 포커스가 표로 복귀한다', async ({ authenticatedPage: page }) => {
      await mockApi(page, 'GET', '/api/v1/graphrag/review-items', [createSynonymReviewItem()]);
      await mockApi(page, 'POST', '/api/v1/graphrag/review-items/1/reject', createSynonymReviewItem({ status: 'rejected' }));
      await gotoUntilReady(page, '/knowledge-graph/review', page.getByRole('button', { name: '거부' }));

      await page.getByRole('button', { name: '거부' }).focus();
      await page.keyboard.press('Enter');
      // 확정 직후 목록은 비게 되므로 트리거 자체가 사라진다 → restoreFocusRef(표)가 받아야 한다.
      await mockApi(page, 'GET', '/api/v1/graphrag/review-items', []);
      await page.getByTestId('review-decide-confirm-action').click();

      await expect(page.getByText('검수 대기 중인 항목이 없습니다.')).toBeVisible();
      await expect(page.getByTestId('review-inbox-table')).toBeFocused();
    });

    // WD-980: 건너뛰기 뒤 main 에 tabindex=-1 이 남아 있어도, 행이 사라지면 main 이 아니라 표로 가야 한다.
    test('건너뛰기 뒤 거부를 확정해 행이 사라지면 포커스가 본문(main)이 아니라 표로 간다 (WD-980)', async ({ authenticatedPage: page }) => {
      await mockApi(page, 'GET', '/api/v1/graphrag/review-items', [createSynonymReviewItem()]);
      await mockApi(page, 'POST', '/api/v1/graphrag/review-items/1/reject', createSynonymReviewItem({ status: 'rejected' }));
      await gotoUntilReady(page, '/knowledge-graph/review', page.getByRole('button', { name: '거부' }));

      const main = page.locator('main#main-content');
      await page.keyboard.press('Tab');
      await page.keyboard.press('Enter');
      await expect(main).toBeFocused();

      // 클릭해도 버튼에 포커스가 가지 않는 환경(Safari 등)을 흉내 낸다 — 포커스가 본문(main)에 남은 채 대화상자가 열린다
      await page.getByRole('button', { name: '거부' }).evaluate((el) => (el as HTMLElement).click());
      await mockApi(page, 'GET', '/api/v1/graphrag/review-items', []);
      await page.getByTestId('review-decide-confirm-action').click();

      await expect(page.getByText('검수 대기 중인 항목이 없습니다.')).toBeVisible();
      await expect(page.getByTestId('review-inbox-table')).toBeFocused();
      await expect(main).not.toBeFocused();
    });
  });

  // #505 — 375px 모바일 뷰포트에서 승인/거부 조치 컬럼이 가로 스크롤 뒤에 숨는데,
  // 우측 페이드 그라데이션만으로는 배경색과 명도 차이가 거의 없어 스크롤 가능하다는
  // 신호가 육안으로 식별되지 않았다. 스크롤 유도 배지(chevron)가 실제로 렌더링되고,
  // 스크롤 후 조치 버튼이 노출되는지 검증한다.
  test.describe('모바일 뷰포트 가로 스크롤 힌트 (#505)', { tag: '@layout' }, () => {
    test('375px 뷰포트에서 스크롤 가능 시 우측 힌트 배지가 보이고, 스크롤하면 조치 버튼이 드러난다', async ({ authenticatedPage: page }) => {
      await page.setViewportSize({ width: 375, height: 700 });
      await mockApi(page, 'GET', '/api/v1/graphrag/review-items', [createSynonymReviewItem()]);
      await page.goto('/knowledge-graph/review');

      const table = page.getByTestId('review-inbox-table');
      await expect(table).toBeVisible();

      const container = page.locator('[data-slot="table-container"]');
      // 스크롤 가능 여부(scrollWidth > clientWidth)가 실제로 성립하는 좁은 뷰포트인지 먼저 확인.
      await expect.poll(async () =>
        container.evaluate((el) => el.scrollWidth > el.clientWidth)
      ).toBe(true);

      // canScrollRight=true 일 때만 렌더링되는 우측 힌트 배지 — 배경색과 무관하게 식별 가능해야 한다.
      const rightHint = page.locator('[data-slot="table-scroll-hint-right"]');
      await expect(rightHint).toBeVisible();

      // 조치(거부) 버튼은 초기에는 화면 밖(가로 스크롤 뒤)에 있다.
      const rejectButton = page.getByRole('button', { name: /거부$/ }).first();
      const beforeBox = await rejectButton.boundingBox();
      expect(beforeBox).not.toBeNull();
      // 내용 칸 폭 하한(min-w-48)으로 표가 다시 넓어져 버튼은 뷰포트 오른쪽 밖에서 시작한다.
      expect(beforeBox!.x).toBeGreaterThanOrEqual(375);
      const beforeX = beforeBox!.x;

      // 힌트를 따라 우측 끝까지 스크롤하면 조치 버튼이 실제로 왼쪽으로 움직여 뷰포트 안으로 들어온다.
      await container.evaluate((el) => { el.scrollLeft = el.scrollWidth; });
      await expect.poll(async () => {
        const box = await rejectButton.boundingBox();
        return box !== null && box.x < beforeX && box.x >= 0 && box.x + box.width <= 375;
      }).toBe(true);

      // 끝까지 스크롤했으니 더 이상 스크롤할 곳이 없어 우측 힌트는 사라진다.
      await expect(rightHint).toHaveCount(0);
    });

    // WD-1133: 375px 에서 내용 칸이 줄어도 속성 보정 입력창이 쓸 만한 폭(160px)을 유지해야 한다.
    test('375px 뷰포트에서 속성 보정 입력창 폭이 160px 이상이다 (WD-1133)', async ({ authenticatedPage: page }) => {
      await page.setViewportSize({ width: 375, height: 700 });
      await mockApi(page, 'GET', '/api/v1/graphrag/review-items', [createPropertyReviewItem()]);
      await page.goto('/knowledge-graph/review');

      const input = page.getByTestId('review-inbox-table').getByRole('textbox').first();
      await expect(input).toBeVisible();
      const box = await input.boundingBox();
      expect(box).not.toBeNull();
      expect(box!.width, '보정 입력창 폭(px)').toBeGreaterThanOrEqual(160);
    });

    // WD-1782: 정정값 라벨은 넓으면 입력칸과 한 줄(행이 높아지지 않는다), 좁으면 윗줄이다(입력칸 폭이 줄지 않는다).
    test('정정값 라벨은 넓은 화면에서 입력칸 왼쪽 같은 줄에, 375px 에서 입력칸 윗줄에 있다 (WD-1782)', async ({ authenticatedPage: page }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      await mockApi(page, 'GET', '/api/v1/graphrag/review-items', [createPropertyReviewItem()]);
      await page.goto('/knowledge-graph/review');

      const table = page.getByTestId('review-inbox-table');
      const label = table.getByText('정정값:', { exact: true });
      const input = table.getByRole('textbox');
      await expect(label).toBeVisible();
      const boxes = async () => {
        const [l, i] = await Promise.all([label.boundingBox(), input.boundingBox()]);
        return { l: l!, i: i! };
      };
      const wide = await boxes();
      expect(wide.l.x + wide.l.width, '라벨이 입력칸 왼쪽').toBeLessThanOrEqual(wide.i.x);
      expect(wide.l.y, '라벨이 입력칸과 같은 줄').toBeGreaterThanOrEqual(wide.i.y);

      await page.setViewportSize({ width: 375, height: 700 });
      await expect.poll(async () => {
        const { l, i } = await boxes();
        return l.y + l.height <= i.y;
      }, { message: '라벨이 입력칸 윗줄' }).toBe(true);
    });

    // WD-1900: 단위는 넓으면 입력칸 오른쪽 같은 줄, 좁으면 입력칸을 줄이지 않고 다음 줄이다(긴 단위도 칸 안에서 감긴다).
    test('속성 단위는 넓은 화면에서 입력칸 오른쪽 같은 줄에 있고, 375px 에서 입력칸 폭을 줄이지 않는다 (WD-1900)', async ({ authenticatedPage: page }) => {
      const item = (id: number, unit?: string) => createPropertyReviewItem({
        id,
        payload: { entityKey: '3:창고 화재', entityType: 'Incident', propertyName: '피해액', dataType: 'number', rawText: '수천만원대', unit, sourceChunkIds: [7] },
      });
      const longUnit = '제곱미터당킬로그램'.repeat(6);
      await page.setViewportSize({ width: 1440, height: 900 });
      await mockApi(page, 'GET', '/api/v1/graphrag/review-items', [item(1, '만원'), item(2), item(3, longUnit)]);
      await page.goto('/knowledge-graph/review');

      const inputs = page.getByTestId('review-inbox-table').getByRole('textbox');
      const unit = page.getByText('단위: 만원', { exact: true });
      await expect(unit).toBeVisible();
      const wideInput = (await inputs.nth(0).boundingBox())!;
      const wideUnit = (await unit.boundingBox())!;
      expect(wideUnit.x, '단위가 입력칸 오른쪽').toBeGreaterThanOrEqual(wideInput.x + wideInput.width);
      expect(wideUnit.y, '단위가 입력칸과 같은 줄').toBeGreaterThanOrEqual(wideInput.y);
      expect(wideUnit.y + wideUnit.height, '단위가 입력칸과 같은 줄').toBeLessThanOrEqual(wideInput.y + wideInput.height);

      await page.setViewportSize({ width: 375, height: 700 });
      const width = async (n: number) => (await inputs.nth(n).boundingBox())!.width;
      await expect.poll(async () => (await width(0)) - (await width(1)), { message: '단위가 있어도 입력칸 폭이 줄지 않는다' }).toBeGreaterThanOrEqual(-1);
      expect((await width(2)) - (await width(1)), '긴 단위가 있어도 입력칸 폭이 줄지 않는다').toBeGreaterThanOrEqual(-1);
      // 긴 단위는 입력칸 아래 줄에서 칸 안에 감긴다
      const long = page.getByText(`단위: ${longUnit}`, { exact: true });
      const longBox = (await long.boundingBox())!;
      const longInput = (await inputs.nth(2).boundingBox())!;
      expect(longBox.y, '긴 단위는 입력칸 아랫줄').toBeGreaterThanOrEqual(longInput.y + longInput.height);
      expect(await long.evaluate((el) => el.scrollWidth - el.closest('td')!.clientWidth), '긴 단위가 칸을 넘치지 않음').toBeLessThanOrEqual(0);
    });
  });

  // WD-1708: 첫 조회가 5xx 로 실패하면 표 실패 행의 「다시 시도」 로 재조회하고, 누른 버튼이 사라져도 초점이 body 로 떨어지지 않아야 한다(WCAG 2.4.3).
  // happy-dom 은 초점 이동을 믿을 수 없어 E2E(@input)로 둔다. 목록 GET 은 쿼리 파라미터가 붙어도 pathname 으로 가로챈다.
  test.describe('목록 첫 조회 실패 다시 시도 (WD-1708)', () => {
    // 목록 GET 경로와 화면 경로 — 두 시험이 같은 진입을 쓴다
    const LIST_ERROR_ENTRY = { apiPath: '/api/v1/graphrag/review-items', pagePath: '/knowledge-graph/review' };

    test('첫 조회 500 → 다시 시도 → 성공하면 행이 보이고 초점이 표에 있다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
      const { setOutcome } = await enterWithListError(page, LIST_ERROR_ENTRY);
      setOutcome({ status: 200, body: [createSynonymReviewItem()] });
      await page.getByRole('button', { name: '다시 시도' }).click();

      await expect(page.getByText('전기적 요인')).toBeVisible();
      // 누른 버튼이 사라져도 초점은 body 가 아니라 표(#337 복귀 지점)에 남는다
      await expect(page.getByTestId('review-inbox-table')).toBeFocused();
    });

    test('첫 조회 500 → 다시 시도 → 또 500 이면 초점이 새 「다시 시도」 버튼에 있다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
      await enterWithListError(page, LIST_ERROR_ENTRY);
      await page.getByRole('button', { name: '다시 시도' }).click();

      await expectTableErrorAlert(page, '서버 오류', { action: '다시 시도' });
      await expect(page.getByRole('button', { name: '다시 시도' })).toBeFocused();
    });
  });
});
