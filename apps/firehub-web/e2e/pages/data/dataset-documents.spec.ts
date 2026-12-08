import type { Locator } from '@playwright/test';

import { createDocument, createDocuments } from '../../factories/document.factory';
import { createBinding, createOntologySummaries } from '../../factories/mapping.factory';
import { createOntologySchema } from '../../factories/ontology.factory';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { simulateOverlongCompositionEnd } from '../../fixtures/base.fixture';
import { grantDatasetPermissions } from '../../fixtures/dataset.fixture';
import { setupDocumentDatasetMocks } from '../../fixtures/document.fixture';

const DATASET_ID = 1;

// 쓰기 진입점은 서버 권한이 있을 때만 보인다(WD-139) — 이 파일은 편집·적재 흐름을 검증하므로 데이터셋 쓰기 권한을 준다.
// 개별 테스트가 다른 권한을 주면 그쪽이 나중에 등록돼 이긴다.
test.beforeEach(async ({ authenticatedPage: page }) => {
  await grantDatasetPermissions(page);
});

test.describe('문서 데이터셋 상세', () => {
  test('DOCUMENT 데이터셋은 문서 탭을 보이고 필드/데이터 탭을 숨긴다', { tag: '@smoke' }, async ({ authenticatedPage: page }) => {
    await setupDocumentDatasetMocks(page, DATASET_ID, createDocuments(2));

    await page.goto(`/data/datasets/${DATASET_ID}?tab=documents`);

    await expect(page.getByRole('tab', { name: '문서' })).toBeVisible();
    await expect(page.getByRole('tab', { name: '필드' })).toHaveCount(0);
    await expect(page.getByRole('tab', { name: '데이터' })).toHaveCount(0);
    await expect(page.getByText('document_1.pdf')).toBeVisible();
  });

  // WD-1255: 빈 머리글 칸이라 스크린리더가 열 이름을 읽지 못했다 — sr-only 이름이 머리글(thead)에 정확히 하나 있어야 한다.
  test('문서 목록 작업 열 머리글이 스크린리더 이름을 가진다 (WD-1255)', async ({ authenticatedPage: page }) => {
    await setupDocumentDatasetMocks(page, DATASET_ID, createDocuments(2));

    await page.goto(`/data/datasets/${DATASET_ID}?tab=documents`);

    await expect(page.locator('thead').getByRole('columnheader', { name: '작업', exact: true })).toHaveCount(1);
  });

  test('문서를 업로드하면 POST가 호출된다', async ({ authenticatedPage: page }) => {
    await setupDocumentDatasetMocks(page, DATASET_ID, []);
    const uploaded = createDocuments(1)[0];
    const capture = await mockApi(page, 'POST', `/api/v1/datasets/${DATASET_ID}/documents`, uploaded, {
      status: 202,
      capture: true,
    });

    await page.goto(`/data/datasets/${DATASET_ID}?tab=documents`);
    // 문서 업로드 섹션의 파일 입력만 선택 — AI 패널 등 다른 파일 입력과 구분한다
    await page.locator('input[type="file"][accept*=".pdf,.docx"]').setInputFiles({
      name: 'manual.pdf',
      mimeType: 'application/pdf',
      buffer: Buffer.from('%PDF-1.4 test'),
    });
    await page.getByRole('button', { name: '업로드', exact: true }).click();

    const req = await capture.waitForRequest();
    expect(req.url.pathname).toBe(`/api/v1/datasets/${DATASET_ID}/documents`);
  });

  test('완료/실패 상태 배지를 표시한다', async ({ authenticatedPage: page }) => {
    const docs = [
      createDocument({ id: 1, originalName: 'done.pdf', status: 'COMPLETED' }),
      createDocument({ id: 2, originalName: 'fail.pdf', status: 'FAILED', errorDetail: '추출 실패' }),
    ];
    await setupDocumentDatasetMocks(page, DATASET_ID, docs);
    await page.goto(`/data/datasets/${DATASET_ID}?tab=documents`);
    await expect(page.getByText('완료')).toBeVisible();
    await expect(page.getByText('실패')).toBeVisible();
  });

  test('의미검색 결과를 표시한다', async ({ authenticatedPage: page }) => {
    await setupDocumentDatasetMocks(page, DATASET_ID, createDocuments(1));
    const hits = [
      {
        chunkId: 11, documentFileId: 1, datasetId: DATASET_ID, fileName: 'document_1.pdf',
        chunkIndex: 3, content: '소화 방식은 물 분무, 포소화, 분말소화로 나뉜다.', score: 0.87,
      },
    ];
    const capture = await mockApi(page, 'POST', '/api/v1/documents/search', hits, { capture: true });

    await page.goto(`/data/datasets/${DATASET_ID}?tab=documents`);
    await page.getByPlaceholder('검색어를 입력하세요').fill('소화 방식');
    await page.getByRole('button', { name: '검색' }).click();

    const req = await capture.waitForRequest();
    expect((req.payload as { datasetIds: number[] }).datasetIds).toEqual([DATASET_ID]);
    await expect(page.getByText('소화 방식은 물 분무', { exact: false })).toBeVisible();
    // 검색 결과 span은 "fileName · 청크 #N" 형태 — 문서 목록 셀과 구분된다
    await expect(page.getByText('document_1.pdf · 청크', { exact: false })).toBeVisible();
    // 기본 모드 HYBRID는 RRF 점수라 % 대신 순위로 표기 — 첫 결과는 "관련도 1위"
    await expect(page.getByText('관련도 1위')).toBeVisible();
  });

  test('검색 모드를 키워드로 선택하면 mode:KEYWORD를 전송한다', async ({ authenticatedPage: page }) => {
    await setupDocumentDatasetMocks(page, DATASET_ID, createDocuments(1));
    const capture = await mockApi(page, 'POST', '/api/v1/documents/search', [], { capture: true });

    await page.goto(`/data/datasets/${DATASET_ID}?tab=documents`);
    // 검색 모드 토글에서 키워드 선택
    await page.getByRole('tab', { name: '키워드' }).click();
    await page.getByPlaceholder('검색어를 입력하세요').fill('소화 방식');
    await page.getByRole('button', { name: '검색' }).click();

    const req = await capture.waitForRequest();
    expect(req.payload).toMatchObject({ query: '소화 방식', mode: 'KEYWORD' });
  });

  test('검색어는 서버 상한(1,000자)을 넘겨 입력할 수 없다 (WD-600)', async ({ authenticatedPage: page }) => {
    // 서버는 1,001자 이상 query 를 400 으로 거절한다 — 입력란이 같은 상한(maxlength)으로 먼저 막아 요청이 400 이 되지 않게 한다.
    await setupDocumentDatasetMocks(page, DATASET_ID, createDocuments(1));
    const capture = await mockApi(page, 'POST', '/api/v1/documents/search', [], { capture: true });

    await page.goto(`/data/datasets/${DATASET_ID}?tab=documents`);
    const input = page.getByPlaceholder('검색어를 입력하세요');
    await expect(input).toHaveAttribute('maxlength', '1000');
    // 실제 입력처럼 텍스트를 넣으면(insertText) 브라우저가 1,000자에서 자른다.
    await input.click();
    await page.keyboard.insertText('가'.repeat(1001));
    await expect(input).toHaveValue('가'.repeat(1000));
    await page.getByRole('button', { name: '검색' }).click();

    const req = await capture.waitForRequest();
    expect((req.payload as { query: string }).query).toHaveLength(1000);
  });

  /**
   * 회귀 테스트 (#286): DOCUMENT 데이터셋은 행/컬럼 개념이 없으므로
   * 정보 탭에서 '행' 및 '개 컬럼' 통계 카드를 숨겨야 한다.
   * 또한 크래시 없이 정상 렌더되는지도 검증한다.
   */
  test('DOCUMENT 데이터셋 정보 탭에서 행/컬럼 카드가 숨겨지고 크래시 없이 렌더된다', async ({
    authenticatedPage: page,
  }) => {
    // 페이지 에러(미처리 예외)를 수집 — 크래시 회귀 방지
    const pageErrors: Error[] = [];
    page.on('pageerror', (err) => pageErrors.push(err));

    await setupDocumentDatasetMocks(page, DATASET_ID, createDocuments(2));

    // 정보 탭(기본 탭)으로 진입
    await page.goto(`/data/datasets/${DATASET_ID}`);

    // 정보 탭이 활성 상태로 렌더링되어야 한다
    await expect(page.getByRole('tab', { name: '정보' })).toHaveAttribute('data-state', 'active');

    // DOCUMENT 유형은 '행' 카드를 표시하지 않아야 한다 (#286)
    const rowCard = page.locator('div').filter({ hasText: /^-행$/ });
    await expect(rowCard).not.toBeVisible();

    // DOCUMENT 유형은 '개 컬럼' 카드를 표시하지 않아야 한다 (#286)
    const colCard = page.locator('p.text-sm').filter({ hasText: /^개 컬럼$/ });
    await expect(colCard).not.toBeVisible();

    // 렌더 도중 미처리 예외가 없어야 한다
    expect(pageErrors).toHaveLength(0);
  });

  /**
   * 회귀 테스트 (#287): DOCUMENT 유형은 SQL 쿼리/차트 기능이 없으므로
   * 헤더 영역의 '쿼리 작성'·'차트 만들기' 버튼을 숨겨야 한다.
   */
  test('DOCUMENT 데이터셋 헤더에 쿼리 작성·차트 만들기 버튼이 표시되지 않는다', async ({
    authenticatedPage: page,
  }) => {
    await setupDocumentDatasetMocks(page, DATASET_ID, createDocuments(2));
    await page.goto(`/data/datasets/${DATASET_ID}`);

    // 정보 탭이 로드될 때까지 대기
    await expect(page.getByRole('tab', { name: '정보' })).toHaveAttribute('data-state', 'active');

    // DOCUMENT 유형에는 쿼리/차트 버튼이 없어야 한다 (#287)
    await expect(page.getByRole('button', { name: '쿼리 작성' })).not.toBeVisible();
    await expect(page.getByRole('button', { name: '차트 만들기' })).not.toBeVisible();
  });

  /**
   * 회귀 테스트 (#284): 업로드 실패 시 백엔드 ErrorResponse.message를 토스트로 표시한다.
   * 중복 업로드(409)처럼 구체적인 사유가 있으면 일반 메시지 대신 백엔드 메시지를 표시해야 한다.
   */
  test('업로드 실패 시 백엔드 사유(ErrorResponse.message)를 토스트로 표시한다', async ({ authenticatedPage: page }) => {
    await setupDocumentDatasetMocks(page, DATASET_ID, []);
    // 중복 업로드 시 백엔드가 반환하는 409 에러 응답 모킹
    await mockApi(
      page,
      'POST',
      `/api/v1/datasets/${DATASET_ID}/documents`,
      { message: '이미 업로드된 동일 문서입니다.', errors: null },
      { status: 409 },
    );

    await page.goto(`/data/datasets/${DATASET_ID}?tab=documents`);
    await page.locator('input[type="file"][accept*=".pdf,.docx"]').setInputFiles({
      name: 'duplicate.pdf',
      mimeType: 'application/pdf',
      buffer: Buffer.from('%PDF-1.4 test'),
    });
    await page.getByRole('button', { name: '업로드', exact: true }).click();

    // 일반 메시지 대신 백엔드 구체적 사유가 표시되어야 한다
    await expect(page.getByText('이미 업로드된 동일 문서입니다.')).toBeVisible();
    await expect(page.getByText('업로드에 실패했습니다.')).toHaveCount(0);
  });

  /**
   * 회귀 테스트 (#284): 삭제 실패 시 백엔드 ErrorResponse.message를 토스트로 표시한다.
   */
  test('삭제 실패 시 백엔드 사유(ErrorResponse.message)를 토스트로 표시한다', async ({ authenticatedPage: page }) => {
    await setupDocumentDatasetMocks(page, DATASET_ID, [createDocument({ id: 7, originalName: 'locked.pdf' })]);
    await mockApi(
      page,
      'DELETE',
      `/api/v1/datasets/${DATASET_ID}/documents/7`,
      { message: '파이프라인에서 참조 중인 문서는 삭제할 수 없습니다.', errors: null },
      { status: 409 },
    );
    page.on('dialog', (d) => d.accept());

    await page.goto(`/data/datasets/${DATASET_ID}?tab=documents`);
    await page.getByRole('button', { name: 'locked.pdf 삭제' }).click();

    await expect(page.getByText('파이프라인에서 참조 중인 문서는 삭제할 수 없습니다.')).toBeVisible();
    await expect(page.getByText('삭제에 실패했습니다.')).toHaveCount(0);
  });

  /**
   * 회귀 테스트 (#283): DOCUMENT 데이터셋 업로드존 안내 문구가 "CSV 또는 Excel"이 아닌
   * "PDF, Word, 텍스트 문서를 드래그하세요"로 표시되어야 한다.
   */
  test('DOCUMENT 업로드존 안내 문구가 PDF/Word/텍스트 문서로 표시된다', async ({ authenticatedPage: page }) => {
    await setupDocumentDatasetMocks(page, DATASET_ID, []);

    await page.goto(`/data/datasets/${DATASET_ID}?tab=documents`);

    // 드롭존 안내 문구가 컨텍스트에 맞게 표시되어야 한다
    await expect(page.getByText('PDF, Word, 텍스트 문서를 드래그하세요')).toBeVisible();
    // 구조형 데이터셋용 문구가 잘못 표시되면 안 된다
    await expect(page.getByText('CSV 또는 Excel 파일을 드래그하세요')).toHaveCount(0);
  });

  /**
   * 회귀 테스트 (#289): 문서 목록이 비어 있을 때 아이콘 + 제목 + 안내 문구로 구성된
   * Empty State가 표시되어야 한다. 텍스트만 있는 단순 p 태그는 허용되지 않는다.
   */
  test('문서 목록이 비어 있을 때 아이콘·제목·안내 문구를 포함한 빈 상태를 표시한다', async ({
    authenticatedPage: page,
  }) => {
    // 문서가 없는 상태로 모킹
    await setupDocumentDatasetMocks(page, DATASET_ID, []);
    await page.goto(`/data/datasets/${DATASET_ID}?tab=documents`);

    // 빈 상태 컨테이너가 렌더링되어야 한다
    const emptyState = page.getByTestId('documents-empty-state');
    await expect(emptyState).toBeVisible();

    // 아이콘(svg)이 포함되어야 한다 — lucide FileText
    await expect(emptyState.locator('svg')).toBeVisible();

    // 제목 문구 확인
    await expect(page.getByText('업로드된 문서가 없습니다')).toBeVisible();

    // 안내 문구 확인
    await expect(page.getByText('위의 업로드 영역에서 PDF, Word, 텍스트 파일을 추가하세요')).toBeVisible();
  });

  test('한글 조합이 maxLength 를 넘겨 끝나도 1,000자로 잘라 검색한다 (WD-1131)', async ({ authenticatedPage: page }) => {
    await setupDocumentDatasetMocks(page, DATASET_ID, createDocuments(1));
    const capture = await mockApi(page, 'POST', '/api/v1/documents/search', [], { capture: true });

    await page.goto(`/data/datasets/${DATASET_ID}?tab=documents`);
    const input = page.getByPlaceholder('검색어를 입력하세요');
    // 조합이 끝날 때 maxlength 를 지키지 않는 브라우저를 흉내 낸다.
    await simulateOverlongCompositionEnd(input, '가'.repeat(1200));
    await expect(input).toHaveValue('가'.repeat(1000));
    await page.getByRole('button', { name: '검색' }).click();

    const req = await capture.waitForRequest();
    expect((req.payload as { query: string }).query).toHaveLength(1000);
  });

  /**
   * 회귀 테스트 (#288): 검색 입력창이 shadcn Input 컴포넌트를 사용하는지 검증한다.
   * raw <input>이 아닌 shadcn Input이면 data-slot="input" 속성이 존재하며
   * 다크모드 토큰(border-input, focus-visible:ring)이 적용된 클래스를 갖는다.
   */
  test('검색 입력창이 shadcn Input 컴포넌트로 렌더링된다', async ({ authenticatedPage: page }) => {
    await setupDocumentDatasetMocks(page, DATASET_ID, createDocuments(1));
    await page.goto(`/data/datasets/${DATASET_ID}?tab=documents`);

    // shadcn Input 컴포넌트는 data-slot="input" 속성을 갖는다
    const searchInput = page.getByPlaceholder('검색어를 입력하세요');
    await expect(searchInput).toBeVisible();
    const dataSlot = await searchInput.getAttribute('data-slot');
    expect(dataSlot).toBe('input');
  });

  /**
   * 회귀 테스트 (#290): 업로드 드롭존이 키보드로 접근·활성화 가능해야 한다.
   * - tabIndex={0}: Tab 키로 포커스 대상에 포함
   * - role="button": 스크린리더가 인터랙티브 요소로 인식
   * - aria-label: 접근 가능한 이름 제공
   * - onKeyDown: Enter/Space로 파일 선택 다이얼로그 트리거
   */
  test('업로드 드롭존이 키보드 접근성 속성(tabIndex/role/aria-label)을 갖는다', async ({ authenticatedPage: page }) => {
    await setupDocumentDatasetMocks(page, DATASET_ID, []);
    await page.goto(`/data/datasets/${DATASET_ID}?tab=documents`);

    // role="button" + aria-label로 드롭존 식별
    const dropzone = page.getByRole('button', { name: '파일 업로드 영역, Enter 또는 Space로 파일 선택' });
    await expect(dropzone).toBeVisible();

    // tabIndex=0 → Tab 포커스 대상에 포함됨을 검증
    const tabIndex = await dropzone.getAttribute('tabindex');
    expect(tabIndex).toBe('0');

    // aria-label 정확히 부착됨을 검증
    const ariaLabel = await dropzone.getAttribute('aria-label');
    expect(ariaLabel).toBe('파일 업로드 영역, Enter 또는 Space로 파일 선택');
  });

  /**
   * 회귀 테스트 (#291): 검색 결과 항목 클릭 시 accordion 방식으로 내용이 펼쳐져야 한다.
   * - 클릭 전: 첫 줄만 표시(line-clamp) + "▼ 펼치기" 힌트
   * - 클릭 후: 전문 표시 + "▲ 접기" 힌트, aria-expanded=true
   * - 재클릭: 다시 접힘
   */
  test('검색 결과 항목 클릭 시 내용이 accordion으로 펼쳐지고 재클릭 시 접힌다', async ({ authenticatedPage: page }) => {
    await setupDocumentDatasetMocks(page, DATASET_ID, createDocuments(1));
    const hits = [
      {
        chunkId: 99, documentFileId: 1, datasetId: DATASET_ID, fileName: 'document_1.pdf',
        chunkIndex: 1, content: '화재 감지 시스템은 열감지기와 연기감지기로 구성된다.', score: 0.92,
      },
    ];
    await mockApi(page, 'POST', '/api/v1/documents/search', hits);

    await page.goto(`/data/datasets/${DATASET_ID}?tab=documents`);
    await page.getByPlaceholder('검색어를 입력하세요').fill('화재 감지');
    await page.getByRole('button', { name: '검색' }).click();

    // 결과 항목이 렌더링됐는지 확인
    const resultItem = page.getByRole('button', { name: /화재 감지/ }).or(
      page.locator('li[role="button"]').filter({ hasText: '화재 감지' })
    ).first();
    await expect(resultItem).toBeVisible();

    // 클릭 전: "▼ 펼치기" 힌트 표시, aria-expanded=false
    await expect(page.getByText('▼ 펼치기')).toBeVisible();
    const li = page.locator('li[role="button"]').filter({ hasText: '화재 감지' }).first();
    await expect(li).toHaveAttribute('aria-expanded', 'false');

    // 클릭 후: "▲ 접기"로 변경, aria-expanded=true
    await li.click();
    await expect(page.getByText('▲ 접기')).toBeVisible();
    await expect(li).toHaveAttribute('aria-expanded', 'true');

    // 재클릭: "▼ 펼치기"로 복귀
    await li.click();
    await expect(page.getByText('▼ 펼치기')).toBeVisible();
    await expect(li).toHaveAttribute('aria-expanded', 'false');
  });

  test('문서를 삭제하면 DELETE가 호출된다', async ({ authenticatedPage: page }) => {
    await setupDocumentDatasetMocks(page, DATASET_ID, [createDocument({ id: 7, originalName: 'gone.pdf' })]);
    const capture = await mockApi(page, 'DELETE', `/api/v1/datasets/${DATASET_ID}/documents/7`, null, {
      status: 204,
      capture: true,
    });
    // window.confirm 다이얼로그를 자동 수락한다
    page.on('dialog', (d) => d.accept());

    await page.goto(`/data/datasets/${DATASET_ID}?tab=documents`);
    await page.getByRole('button', { name: 'gone.pdf 삭제' }).click();

    const req = await capture.waitForRequest();
    expect(req.url.pathname).toBe(`/api/v1/datasets/${DATASET_ID}/documents/7`);
  });

  /**
   * 신규 (#678 Task 11): DOCUMENT 탭에도 TABLE 데이터셋 매핑 탭과 동일한 온톨로지 연결 카드를 노출한다.
   * 미바인딩 상태면 GraphRAG 적재가 거부되므로, 문서 업로드 전에 먼저 연결하도록 유도해야 한다.
   */
  test.describe('온톨로지 연결', () => {
    // 연결 카드는 dataset:write 가 있을 때만 선택·연결 버튼을 보인다(WD-131).
    test.beforeEach(async ({ authenticatedPage: page }) => {
      await mockApi(page, 'GET', '/api/v1/auth/me/permissions', ['dataset:read', 'dataset:write']);
    });

    test('미바인딩 상태면 온톨로지 연결 카드가 보이고, 연결하면 사라지고 연결된 온톨로지가 표시된다', async ({
      authenticatedPage: page,
    }) => {
      await setupDocumentDatasetMocks(page, DATASET_ID, createDocuments(1));
      await mockApi(page, 'GET', `/api/v1/datasets/${DATASET_ID}/ontology`, createBinding(null));
      await mockApi(page, 'GET', '/api/v1/ontologies', createOntologySummaries());
      await mockApi(page, 'GET', '/api/v1/ontology/1', createOntologySchema());
      const capture = await mockApi(page, 'PUT', `/api/v1/datasets/${DATASET_ID}/ontology`, null, {
        status: 204,
        capture: true,
      });

      // 바인딩 조회는 서버처럼 상태를 따라간다 — 연결 PUT이 들어온 뒤의 조회에만 "연결됨"을 돌려준다.
      // 예전에는 PUT을 기다린 **뒤에** 연결됨 응답을 재모킹했는데, 그 사이 mutation onSuccess의 재조회가
      // 먼저 나가 옛 응답(미바인딩)을 받으면 다시 조회할 계기가 없어 카드가 끝내 남았다(병렬 부하에서
      // 간헐 실패, #729). capture는 응답 전에 요청을 기록하므로 PUT 응답 이후의 재조회는 항상 연결됨을 본다.
      await page.route(
        (url) => url.pathname === `/api/v1/datasets/${DATASET_ID}/ontology`,
        (route) => {
          if (route.request().method() !== 'GET' || capture.requests.length === 0) return route.fallback();
          return route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify(createBinding(1)),
          });
        },
      );

      await page.goto(`/data/datasets/${DATASET_ID}?tab=documents`);

      const card = page.getByTestId('ontology-binding-card');
      await expect(card).toBeVisible();
      await expect(page.getByTestId('ontology-bound-status')).toHaveCount(0);

      await page.getByTestId('ontology-select').click();
      await page.getByRole('option', { name: '화재조사 보고서 (v1)' }).click();
      await page.getByRole('button', { name: '연결' }).click();

      const req = await capture.waitForRequest();
      expect(req.payload).toEqual({ ontologyId: 1 });

      // 연결 성공 후 재조회는 위 상태형 모킹이 연결됨으로 답하므로 카드가 사라지고 상태 문구가 뜬다.
      await expect(card).not.toBeVisible();
      await expect(page.getByText('연결된 온톨로지: 화재조사 보고서')).toBeVisible();
    });

    test('바인딩된 상태면 연결 카드 대신 연결된 온톨로지 도메인명을 보여준다', async ({
      authenticatedPage: page,
    }) => {
      await setupDocumentDatasetMocks(page, DATASET_ID, createDocuments(1));
      await mockApi(page, 'GET', `/api/v1/datasets/${DATASET_ID}/ontology`, createBinding(1));
      await mockApi(page, 'GET', '/api/v1/ontologies', createOntologySummaries());
      await mockApi(page, 'GET', '/api/v1/ontology/1', createOntologySchema());

      await page.goto(`/data/datasets/${DATASET_ID}?tab=documents`);

      await expect(page.getByTestId('ontology-binding-card')).toHaveCount(0);
      await expect(page.getByTestId('ontology-bound-status')).toHaveText('연결된 온톨로지: 화재조사 보고서');
    });
  });
});

/**
 * WD-1143: 문서 검색 칸의 한글 조합 처리.
 * 조합 중에는 값을 자르지 않고(조합 문자가 깨지지 않게), 조합 중 Enter(음절 확정)로는 검색하지 않는다.
 */
test.describe('문서 검색 한글 조합 (WD-1143)', () => {
  /** 조합 이벤트를 흉내 내는 헬퍼 — IME spec 과 같은 방식(native setter + input/composition 이벤트) */
  const fire = (
    input: Locator,
    steps: Array<
      ['start' | 'end' | 'set' | 'enter' | 'safariEnter' | 'plainEnter' | 'keyup' | 'imeKeyup' | 'repeatEnter', string?]
    >,
  ) =>
    input.evaluate((el: HTMLInputElement, s) => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      for (const [kind, v] of s) {
        if (kind === 'start') {
          el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
        } else if (kind === 'end') {
          el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: v ?? '' }));
        } else if (kind === 'set') {
          setter.call(el, v ?? '');
          el.dispatchEvent(new Event('input', { bubbles: true }));
        } else if (kind === 'safariEnter') {
          // Safari 순서: compositionend 뒤에 keyCode 229 / isComposing=false 인 Enter 가 도착한다
          el.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'Enter', keyCode: 229, isComposing: false, bubbles: true }),
          );
        } else if (kind === 'keyup') {
          // 실제 브라우저는 확정 Enter 를 뗄 때 keyup 을 보낸다 — 훅은 이때 뒤따르는 Enter 거르기를 끝낸다
          el.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', keyCode: 13, bubbles: true }));
        } else if (kind === 'imeKeyup') {
          // IME 가 확정 Enter 의 keyup 을 key 'Process'·keyCode 229(물리 키 정보 없음)로 보내는 경우
          el.dispatchEvent(new KeyboardEvent('keyup', { key: 'Process', keyCode: 229, bubbles: true }));
        } else if (kind === 'repeatEnter') {
          // Enter 를 누르고 있을 때 오는 자동 반복 keydown
          el.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, repeat: true, bubbles: true }),
          );
        } else if (kind === 'plainEnter') {
          // 조합 확정 직후 같은 차례에 따라오는 일반 Enter(keyCode 13)
          el.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, isComposing: false, bubbles: true }),
          );
        } else {
          // 조합 중 Enter: 브라우저는 isComposing=true / keyCode 229 로 보낸다
          el.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'Enter', keyCode: 229, isComposing: true, bubbles: true }),
          );
        }
      }
    }, steps);

  test('조합 중 Enter 는 compositionend 에 검색 1번으로 이어지고 같은 차례 일반 Enter 는 중복 검색하지 않는다', async ({
    authenticatedPage: page,
  }) => {
    await setupDocumentDatasetMocks(page, DATASET_ID, createDocuments(1));
    const capture = await mockApi(page, 'POST', '/api/v1/documents/search', [], { capture: true });
    await page.goto(`/data/datasets/${DATASET_ID}?tab=documents`);
    const input = page.getByPlaceholder('검색어를 입력하세요');
    await input.focus();

    // 조합 중 Enter 는 보류되고, 조합이 끝나는 순간 칸 값으로 한 번 검색한다(같은 차례 일반 Enter 는 건너뛴다)
    await fire(input, [['start'], ['set', '소방'], ['enter'], ['end', '소방'], ['plainEnter'], ['keyup']]);
    await expect.poll(() => capture.requests.length).toBe(1);
    expect((capture.requests[0].payload as { query: string }).query).toBe('소방');

    // 구별되는 검색어로 다시 Enter — 앞 같은 차례 일반 Enter 가 중복 검색을 냈다면 ['소방','소방','소방2'] 가 되어 실패한다
    await input.fill('소방2');
    await input.press('Enter');
    await expect
      .poll(() => capture.requests.map((r) => (r.payload as { query: string }).query))
      .toEqual(['소방', '소방2']);
  });

  test('macOS Chrome 처럼 뒤따르는 일반 Enter 가 다음 task 로 와도 중복 검색하지 않는다', async ({
    authenticatedPage: page,
  }) => {
    await setupDocumentDatasetMocks(page, DATASET_ID, createDocuments(1));
    const capture = await mockApi(page, 'POST', '/api/v1/documents/search', [], { capture: true });
    await page.goto(`/data/datasets/${DATASET_ID}?tab=documents`);
    const input = page.getByPlaceholder('검색어를 입력하세요');
    await input.focus();

    await fire(input, [['start'], ['set', '소방'], ['enter'], ['end', '소방']]);
    await expect.poll(() => capture.requests.length).toBe(1);
    // 시간이 흐른 뒤(다른 task) 같은 누름의 Enter keydown·keyup 이 따로 도착한다
    await page.waitForTimeout(50);
    await fire(input, [['plainEnter']]);
    await fire(input, [['keyup']]);
    // 구별되는 검색어로 새로 누른 Enter 는 검색된다 — 뒤따른 Enter 가 중복 검색했다면 ['소방','소방','소방2']
    await input.fill('소방2');
    await input.press('Enter');
    await expect
      .poll(() => capture.requests.map((r) => (r.payload as { query: string }).query))
      .toEqual(['소방', '소방2']);
  });

  test('확정 Enter 의 keyup 이 Process/229 로 와도 다음 Enter 한 번에 검색한다 (WD-1159 리뷰 후속)', async ({
    authenticatedPage: page,
  }) => {
    await setupDocumentDatasetMocks(page, DATASET_ID, createDocuments(1));
    const capture = await mockApi(page, 'POST', '/api/v1/documents/search', [], { capture: true });
    await page.goto(`/data/datasets/${DATASET_ID}?tab=documents`);
    const input = page.getByPlaceholder('검색어를 입력하세요');
    await input.focus();

    // 뒤따르는 일반 Enter 없이(그것이 거르기를 써 버리지 않게) 확정 Enter 의 keyup 만 Process/229 로 온다
    await fire(input, [['start'], ['set', '소방'], ['enter'], ['end', '소방'], ['imeKeyup']]);
    await expect.poll(() => capture.requests.length).toBe(1);
    // 거르기가 남아 있으면 이 Enter 가 먹혀 ['소방'] 에 머문다
    await input.fill('소방2');
    await input.press('Enter');
    await expect
      .poll(() => capture.requests.map((r) => (r.payload as { query: string }).query))
      .toEqual(['소방', '소방2']);
  });

  test('확정 뒤 Enter 를 누르고 있어도 자동 반복으로 다시 검색하지 않는다 (WD-1159 리뷰 후속)', async ({
    authenticatedPage: page,
  }) => {
    await setupDocumentDatasetMocks(page, DATASET_ID, createDocuments(1));
    const capture = await mockApi(page, 'POST', '/api/v1/documents/search', [], { capture: true });
    await page.goto(`/data/datasets/${DATASET_ID}?tab=documents`);
    const input = page.getByPlaceholder('검색어를 입력하세요');
    await input.focus();

    await fire(input, [['start'], ['set', '소방'], ['enter'], ['end', '소방'], ['plainEnter']]);
    await expect.poll(() => capture.requests.length).toBe(1);
    // 실제 자동 반복은 첫 검색 응답이 온 뒤에도 이어진다 — 요청 중 막기(isPending)가 아니라 반복 거르기로 막히는지 보려고 응답을 기다린 뒤 보낸다
    await page.waitForTimeout(200);
    await fire(input, [['repeatEnter']]);
    await page.waitForTimeout(200);
    await fire(input, [['repeatEnter'], ['keyup']]);
    // 구별되는 검색어로 새 Enter — 자동 반복이 검색했다면 ['소방','소방',…,'소방2']
    await input.fill('소방2');
    await input.press('Enter');
    await expect
      .poll(() => capture.requests.map((r) => (r.payload as { query: string }).query))
      .toEqual(['소방', '소방2']);
  });

  test('Safari 순서(compositionend 뒤 keyCode 229 Enter)도 검색 1번으로 처리한다', async ({
    authenticatedPage: page,
  }) => {
    await setupDocumentDatasetMocks(page, DATASET_ID, createDocuments(1));
    const capture = await mockApi(page, 'POST', '/api/v1/documents/search', [], { capture: true });
    await page.goto(`/data/datasets/${DATASET_ID}?tab=documents`);
    const input = page.getByPlaceholder('검색어를 입력하세요');
    await input.focus();

    await fire(input, [['start'], ['set', '소방'], ['end', '소방'], ['safariEnter']]);
    await expect.poll(() => capture.requests.length).toBe(1);
    // 구별되는 검색어로 다시 Enter — 앞에서 중복 검색이 따라왔다면 순서가 어긋나 실패한다
    await input.fill('소방2');
    await input.press('Enter');
    await expect
      .poll(() => capture.requests.map((r) => (r.payload as { query: string }).query))
      .toEqual(['소방', '소방2']);
  });

  test('빈 값으로 조합 Enter 는 검색하지 않는다', async ({ authenticatedPage: page }) => {
    await setupDocumentDatasetMocks(page, DATASET_ID, createDocuments(1));
    const capture = await mockApi(page, 'POST', '/api/v1/documents/search', [], { capture: true });
    await page.goto(`/data/datasets/${DATASET_ID}?tab=documents`);
    const input = page.getByPlaceholder('검색어를 입력하세요');
    await input.focus();

    await fire(input, [['start'], ['enter'], ['end', ''], ['keyup']]);
    // 이어서 값을 넣고 Enter 해 요청이 1건 오면, 앞의 빈 값 Enter 로는 요청이 없었음이 확정된다
    await input.fill('소방');
    await input.press('Enter');
    await expect.poll(() => capture.requests.length).toBe(1);
    expect((capture.requests[0].payload as { query: string }).query).toBe('소방');
  });

  test('조합 중에는 상한을 넘는 값을 자르지 않고 조합이 끝나면 1,000자로 자른다', async ({
    authenticatedPage: page,
  }) => {
    await setupDocumentDatasetMocks(page, DATASET_ID, createDocuments(1));
    await mockApi(page, 'POST', '/api/v1/documents/search', [], { capture: true });
    await page.goto(`/data/datasets/${DATASET_ID}?tab=documents`);
    const input = page.getByPlaceholder('검색어를 입력하세요');
    await input.focus();

    await fire(input, [['start'], ['set', '가'.repeat(1001)]]);
    await expect(input).toHaveValue('가'.repeat(1001));

    await fire(input, [['end', '가']]);
    await expect(input).toHaveValue('가'.repeat(1000));
  });

  test('조합이 끝난 뒤 칸 표시값 길이와 보낸 검색어 길이가 같다(1,000자)', async ({
    authenticatedPage: page,
  }) => {
    await setupDocumentDatasetMocks(page, DATASET_ID, createDocuments(1));
    const capture = await mockApi(page, 'POST', '/api/v1/documents/search', [], { capture: true });
    await page.goto(`/data/datasets/${DATASET_ID}?tab=documents`);
    const input = page.getByPlaceholder('검색어를 입력하세요');
    await input.focus();

    await fire(input, [['start'], ['set', '가'.repeat(1001)], ['enter'], ['end', '가'], ['keyup']]);
    await expect(input).toHaveValue('가'.repeat(1000));
    await expect.poll(() => capture.requests.length).toBe(1);
    const query = (capture.requests[0].payload as { query: string }).query;
    expect(query).toHaveLength(1000);
    expect(query).toBe(await input.inputValue());
  });

  test('조합 중 포커스를 잃어 compositionend 가 없어도 다시 포커스해 Enter 하면 검색한다', async ({
    authenticatedPage: page,
  }) => {
    await setupDocumentDatasetMocks(page, DATASET_ID, createDocuments(1));
    const capture = await mockApi(page, 'POST', '/api/v1/documents/search', [], { capture: true });
    await page.goto(`/data/datasets/${DATASET_ID}?tab=documents`);
    const input = page.getByPlaceholder('검색어를 입력하세요');
    await input.focus();

    await fire(input, [['start'], ['set', '소방']]);
    // compositionend 없이 포커스만 잃는다
    await input.evaluate((el: HTMLInputElement) => el.blur());
    await input.focus();
    await input.press('Enter');

    const req = await capture.waitForRequest();
    expect((req.payload as { query: string }).query).toBe('소방');
    expect(capture.requests).toHaveLength(1);
  });

  test('조합 중 상한을 넘은 값으로 검색 버튼을 눌러도 정확히 1,000자로 보낸다', async ({
    authenticatedPage: page,
  }) => {
    await setupDocumentDatasetMocks(page, DATASET_ID, createDocuments(1));
    const capture = await mockApi(page, 'POST', '/api/v1/documents/search', [], { capture: true });
    await page.goto(`/data/datasets/${DATASET_ID}?tab=documents`);
    const input = page.getByPlaceholder('검색어를 입력하세요');
    await input.focus();

    await fire(input, [['start'], ['set', '가'.repeat(1001)]]);
    // Playwright click 은 칸을 blur 해 onBlur 자르기가 먼저 일어난다 — 포커스를 옮기지 않도록 DOM click 을 직접 보낸다
    await page
      .getByRole('button', { name: '검색', exact: true })
      .evaluate((el) => (el as HTMLButtonElement).click());

    await expect.poll(() => capture.requests.length).toBe(1);
    const query = (capture.requests[0].payload as { query: string }).query;
    expect(query).toHaveLength(1000);
    expect(query).toBe('가'.repeat(1000));
  });
});
