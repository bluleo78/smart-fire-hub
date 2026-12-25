import path from 'path';
import { fileURLToPath } from 'url';

import type { ImportValidateResponse } from '@/types/dataImport';

import { createPageResponse, mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { grantDatasetPermissions, setupDatasetDetailMocks } from '../../fixtures/dataset.fixture';
import { expectNoOuterScroll, wheelUntilInViewport } from '../../fixtures/dialog.fixture';
import { waitTwoFrames } from '../../fixtures/frames';
import { DUPLICATE_WINDOW_MS, holdApi } from '../../fixtures/hold-api';
import { readFocusStyle } from '../../fixtures/keyboard-focus';
import { measureCellInnerWidth } from '../../fixtures/table-layout';

/**
 * 데이터셋 임포트 E2E 테스트
 * WD-1436: 브라우저가 필요 없는 시험(단계 흐름·요청 payload·오류 분기·접근성 이름·시트 선택 등)은
 *   src/pages/data/components/ImportMappingDialog.test.tsx(vitest)로 옮겼다.
 *   여기에는 대표 정상 흐름(@wiring), 파일 드롭·초점(@input), 뷰포트 기하(@layout)만 남는다.
 * - dataImports.ts API 함수(uploadFile, previewImport, validateImport, getImports)를 커버한다.
 * - 임포트 다이얼로그 3단계 플로우: 파일 업로드 → 매핑 설정 → 진행 상황을 검증한다.
 */

const DATASET_ID = 1;
/** E2E 픽스처 디렉토리에 있는 실제 CSV 파일 경로 */
const CSV_FILE = path.join(fileURLToPath(new URL('.', import.meta.url)), '../../fixtures/fire-incidents-sample.csv');

const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/** 임포트 미리보기 응답 — suggestedMappings 가 매핑 테이블에 렌더링된다 */
function createPreviewResponse() {
  return {
    fileHeaders: ['id', 'name'],
    sampleRows: [
      { id: '1', name: '항목 1' },
      { id: '2', name: '항목 2' },
    ],
    suggestedMappings: [
      { fileColumn: 'id', datasetColumn: 'id', matchType: 'EXACT', confidence: 1.0 },
      { fileColumn: 'name', datasetColumn: 'name', matchType: 'EXACT', confidence: 1.0 },
    ],
    totalRows: 2,
  };
}

/**
 * 컬럼·행이 많은 미리보기 응답 — 2단계 안쪽 스크롤 영역이 실제로 넘치게 한다(WD-1140).
 * 작은 응답으로는 안쪽이 넘치지 않아 유령 바깥 스크롤·휠 이어짐 같은 회귀를 잡지 못한다.
 */
function createLargePreviewResponse() {
  const headers = Array.from({ length: 15 }, (_, i) => `col${i}`);
  return {
    fileHeaders: headers,
    sampleRows: Array.from({ length: 8 }, (_, r) => Object.fromEntries(headers.map((h) => [h, `${h}-${r}`]))),
    // 앞 두 컬럼만 데이터셋 컬럼(id·name)에 매핑해 임포트를 활성화하고, 나머지는 매핑 없음으로 둬 행만 늘린다
    suggestedMappings: headers.map((h, i) =>
      i === 0
        ? { fileColumn: h, datasetColumn: 'id', matchType: 'EXACT', confidence: 1.0 }
        : i === 1
          ? { fileColumn: h, datasetColumn: 'name', matchType: 'EXACT', confidence: 1.0 }
          : { fileColumn: h, datasetColumn: null, matchType: 'NONE', confidence: 0 },
    ),
    totalRows: 8,
  };
}

/** 임포트 시작 응답 — jobId 는 진행 상황 SSE/폴링에 사용된다 */
function createImportStartResponse() {
  return { jobId: 'job-123', status: 'PENDING' };
}

/** 임포트 이력 레코드 — 변경 이력 탭에 렌더링된다 */
function createImportRecord() {
  return {
    id: 1,
    datasetId: DATASET_ID,
    fileName: 'fire-incidents-sample.csv',
    fileSize: 2048,
    fileType: 'text/csv',
    status: 'COMPLETED',
    totalRows: 2,
    successRows: 2,
    errorRows: 0,
    errorDetails: null,
    errorMessage: null,
    importedBy: 'testuser',
    startedAt: '2024-01-01T01:00:00Z',
    completedAt: '2024-01-01T01:00:05Z',
    createdAt: '2024-01-01T01:00:00Z',
  };
}

/**
 * 데이터셋 상세 페이지 공통 API 모킹 + 임포트 관련 API 추가 모킹
 * @param completedMetadata 진행 SSE 의 COMPLETED 이벤트 metadata — 결과 요약(전체/성공/오류/빈 행) 표시를 바꿔 볼 때 넘긴다
 */
async function setupImportMocks(
  page: import('@playwright/test').Page,
  completedMetadata: Record<string, number> = { totalRows: 2, processedRows: 2, successRows: 2, errorRows: 0 },
) {
  // 데이터셋 상세 기본 모킹 (detail, data, stats, queries)
  await setupDatasetDetailMocks(page, DATASET_ID);
  // 임포트 이력 목록
  await mockApi(page, 'GET', `/api/v1/datasets/${DATASET_ID}/imports`, createPageResponse([]));
  // 임포트 진행 상황 SSE — COMPLETED 이벤트를 즉시 반환하여 테스트 속도 확보
  await page.route(
    (url) => url.pathname.includes('/jobs/') && url.pathname.includes('/progress'),
    (route) => {
      const sseData = JSON.stringify({
        jobId: 'job-123',
        jobType: 'IMPORT',
        stage: 'COMPLETED',
        progress: 100,
        metadata: completedMetadata,
        message: '임포트 완료',
        errorMessage: null,
      });
      return route.fulfill({
        status: 200,
        contentType: 'text/event-stream',
        body: `data: ${sseData}\n\nevent: complete\ndata: done\n\n`,
      });
    },
  );
}

// 쓰기 진입점은 서버 권한이 있을 때만 보인다(WD-139) — 이 파일은 편집·적재 흐름을 검증하므로 데이터셋 쓰기 권한을 준다.
// 개별 테스트가 다른 권한을 주면 그쪽이 나중에 등록돼 이긴다.
test.beforeEach(async ({ authenticatedPage: page }) => {
  await grantDatasetPermissions(page);
});

test.describe('데이터셋 임포트 다이얼로그', () => {
  /**
   * #40 회귀 방지 — 2단계(컬럼 매핑) 진입 시 취소/임포트 버튼이 뷰포트 내에 보여야 한다.
   * sticky footer 패턴이 올바르게 적용되어 버튼이 스크롤 밖으로 밀리지 않음을 검증한다.
   */
  test('#40 회귀 방지 — 2단계에서 취소/임포트 버튼이 뷰포트 내에 표시된다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await setupImportMocks(page);
    await mockApi(
      page,
      'POST',
      `/api/v1/datasets/${DATASET_ID}/imports/preview`,
      createPreviewResponse(),
    );

    await page.goto(`/data/datasets/${DATASET_ID}`);
    await page.getByRole('tab', { name: '데이터' }).click();
    await page.getByRole('button', { name: '임포트' }).first().click();

    // 파일 선택 후 2단계 진입
    await Promise.all([
      page.waitForResponse((r) => r.url().includes('/imports/preview') && r.status() === 200),
      page.getByRole('dialog').locator('input[type="file"]').setInputFiles(CSV_FILE),
    ]);

    const cancelBtn = page.getByRole('dialog').getByRole('button', { name: '취소' });
    const importBtn = page.getByRole('dialog').getByRole('button', { name: '임포트' });

    // 버튼이 뷰포트 내에 보여야 한다 (isIntersectingViewport 기준)
    await expect(cancelBtn).toBeVisible({ timeout: 10_000 });
    await expect(importBtn).toBeVisible({ timeout: 10_000 });

    // 버튼이 실제로 뷰포트 안에 위치하는지 확인 (스크롤 없이 접근 가능)
    const cancelInViewport = await cancelBtn.evaluate((el) => {
      const rect = el.getBoundingClientRect();
      return rect.top >= 0 && rect.bottom <= window.innerHeight;
    });
    const importInViewport = await importBtn.evaluate((el) => {
      const rect = el.getBoundingClientRect();
      return rect.top >= 0 && rect.bottom <= window.innerHeight;
    });

    expect(cancelInViewport).toBe(true);
    expect(importInViewport).toBe(true);
  });

  test('「매칭」 배지가 칸 안쪽 폭을 넘지 않는다 (WD-1954)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await setupImportMocks(page);
    // id 는 「정확 일치」, name 은 추천이 없어 직접 고르면 「직접 선택」 — 가장 넓은 두 배지를 함께 잰다
    const preview = createPreviewResponse();
    await mockApi(page, 'POST', `/api/v1/datasets/${DATASET_ID}/imports/preview`, {
      ...preview,
      suggestedMappings: [
        preview.suggestedMappings[0],
        { fileColumn: 'name', datasetColumn: null, matchType: 'NONE', confidence: 0 },
      ],
    });

    await page.goto(`/data/datasets/${DATASET_ID}`);
    await page.getByRole('tab', { name: '데이터' }).click();
    await page.getByRole('button', { name: '임포트' }).first().click();
    const dialog = page.getByRole('dialog');
    await dialog.locator('input[type="file"]').setInputFiles(CSV_FILE);
    await dialog.getByRole('combobox', { name: 'name 컬럼을 매핑할 데이터셋 컬럼' }).click();
    // id 는 이미 쓰여 목록에서 빠지므로 마지막 선택지가 name 컬럼이다
    await page.getByRole('option').last().click();

    for (const label of ['정확 일치', '직접 선택']) {
      const badge = dialog.getByRole('cell', { name: label, exact: true }).getByText(label);
      const inner = await measureCellInnerWidth(badge);
      const width = (await badge.boundingBox())!.width;
      expect(width, `「${label}」 배지 폭(px)이 칸 안쪽 폭 ${inner}px 을 넘는다`).toBeLessThanOrEqual(inner + 0.5);
    }
  });

  test('2단계에서 임포트 버튼 클릭 시 업로드 API가 호출되고 진행 화면(3단계)으로 이동한다', { tag: ['@wiring', '@smoke'] }, async ({ authenticatedPage: page }) => {
    await setupImportMocks(page);
    await mockApi(
      page,
      'POST',
      `/api/v1/datasets/${DATASET_ID}/imports/preview`,
      createPreviewResponse(),
    );
    // 업로드 API 모킹 — jobId 반환
    const uploadCapture = await mockApi(
      page,
      'POST',
      `/api/v1/datasets/${DATASET_ID}/imports`,
      createImportStartResponse(),
      { capture: true },
    );

    await page.goto(`/data/datasets/${DATASET_ID}`);
    await page.getByRole('tab', { name: '데이터' }).click();
    await page.getByRole('button', { name: '임포트' }).first().click();

    // 파일 선택 + 미리보기 응답 수신을 동시에 대기하여 step 2 전환을 보장한다
    await Promise.all([
      page.waitForResponse((r) => r.url().includes('/imports/preview') && r.status() === 200),
      page.getByRole('dialog').locator('input[type="file"]').setInputFiles(CSV_FILE),
    ]);

    // 2단계 임포트 버튼 활성화 대기 후 클릭 — 다이얼로그 내 버튼을 명시적으로 지정
    const importBtn = page.getByRole('dialog').getByRole('button', { name: '임포트' });
    await expect(importBtn).toBeEnabled({ timeout: 10_000 });
    await importBtn.click();

    // 업로드 API 호출 확인
    await uploadCapture.waitForRequest();

    // 3단계: 진행 화면 — SSE가 COMPLETED를 즉시 반환하므로 '임포트 완료' 메시지가 표시된다
    await expect(page.getByRole('dialog').getByText('임포트 완료')).toBeVisible({ timeout: 10_000 });
  });
});

test.describe('FileUploadZone 파일 형식 검증 — #24 회귀 방지', { tag: '@input' }, () => {
  /**
   * 드래그 앤 드롭으로 지원하지 않는 파일을 떨어뜨렸을 때
   * "CSV, XLSX, XLS 또는 XLSB 파일만 지원합니다" 토스트가 뜨고, 파일이 선택되지 않음을 검증한다.
   */
  test('드래그 앤 드롭으로 .txt 파일 투하 시 에러 토스트가 표시되고 파일이 선택되지 않는다', async ({ authenticatedPage: page }) => {
    await setupImportMocks(page);
    await page.goto(`/data/datasets/${DATASET_ID}`);
    await page.getByRole('tab', { name: '데이터' }).click();
    await page.getByRole('button', { name: '임포트' }).first().click();

    // 다이얼로그가 열렸는지 확인
    await expect(page.getByRole('dialog')).toBeVisible();

    // DataTransfer를 사용한 synthetic drop 이벤트 — 브라우저 input[accept] 가 적용되지 않는 경로를 재현
    await page.evaluate(() => {
      const dt = new DataTransfer();
      const file = new File(['invalid content'], 'document.txt', { type: 'text/plain' });
      dt.items.add(file);
      const zone = document.querySelector('[role="dialog"] .border-dashed') as HTMLElement;
      if (!zone) throw new Error('drop zone not found');
      zone.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
    });

    // 에러 토스트가 표시된다
    await expect(page.getByText('CSV, XLSX, XLS 또는 XLSB 파일만 지원합니다')).toBeVisible({ timeout: 5000 });

    // 잘못된 파일명이 드롭존에 표시되지 않는다 (setSelectedFile 이 호출되어선 안 됨)
    await expect(page.getByRole('dialog').getByText('document.txt')).not.toBeVisible();
  });

  test('드래그 앤 드롭으로 .pdf 파일 투하 시 에러 토스트가 표시된다', async ({ authenticatedPage: page }) => {
    await setupImportMocks(page);
    await page.goto(`/data/datasets/${DATASET_ID}`);
    await page.getByRole('tab', { name: '데이터' }).click();
    await page.getByRole('button', { name: '임포트' }).first().click();

    await expect(page.getByRole('dialog')).toBeVisible();

    await page.evaluate(() => {
      const dt = new DataTransfer();
      const file = new File(['%PDF-1.4'], 'report.pdf', { type: 'application/pdf' });
      dt.items.add(file);
      const zone = document.querySelector('[role="dialog"] .border-dashed') as HTMLElement;
      if (!zone) throw new Error('drop zone not found');
      zone.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
    });

    await expect(page.getByText('CSV, XLSX, XLS 또는 XLSB 파일만 지원합니다')).toBeVisible({ timeout: 5000 });
    await expect(page.getByRole('dialog').getByText('report.pdf')).not.toBeVisible();
  });
});

/**
 * #330 / WD-949 회귀: 2단계 진입 때 포커스가 「컬럼 매핑」 제목으로 이동하고 고대비에서도 초점이 보인다.
 * (이름·live region 같은 배선은 vitest ImportMappingDialog.test.tsx 가 본다.)
 */
test.describe('임포트 다이얼로그 접근성 — 초점 (#330 WD-949)', { tag: '@input' }, () => {
  /** 파일 업로드 → 2단계(컬럼 매핑) 진입까지 공통 절차 */
  async function openMappingStep(page: import('@playwright/test').Page) {
    await setupImportMocks(page);
    await mockApi(page, 'POST', `/api/v1/datasets/${DATASET_ID}/imports/preview`, createPreviewResponse());

    await page.goto(`/data/datasets/${DATASET_ID}`);
    await page.getByRole('tab', { name: '데이터' }).click();
    await page.getByRole('button', { name: '임포트' }).first().click();
    await Promise.all([
      page.waitForResponse((r) => r.url().includes('/imports/preview') && r.status() === 200),
      page.getByRole('dialog').locator('input[type="file"]').setInputFiles(CSV_FILE),
    ]);
  }

  test('#330 2단계 진입 시 포커스가 "컬럼 매핑" 제목으로 이동한다', async ({
    authenticatedPage: page,
  }) => {
    await openMappingStep(page);

    // 수정 전에는 다이얼로그 컨테이너 <div>에 포커스가 남아 내용 교체가 고지되지 않았다.
    const heading = page.getByRole('dialog').getByRole('heading', { name: '컬럼 매핑' });
    await expect(heading).toBeFocused();
  });

  /**
   * 시트 두 장(first·second)짜리 엑셀을 올린다 (WD-1995). 처음 올릴 때는 요청에 시트 이름이 없고 서버가 첫 시트를 주므로,
   * 요청 본문에 둘째 시트 이름이 있을 때만 둘째 응답을 준다.
   */
  async function uploadTwoSheets(
    page: import('@playwright/test').Page,
    first: { name: string; preview: object },
    second: { name: string; preview: object },
  ) {
    await setupImportMocks(page);
    const sheets = [first, second].map(({ name }) => ({ name, hidden: false }));
    await page.route(
      (url) => url.pathname === `/api/v1/datasets/${DATASET_ID}/imports/preview`,
      (route) => {
        const wantsSecond = (route.request().postDataBuffer()?.toString('utf8') ?? '').includes(second.name);
        const { name, preview } = wantsSecond ? second : first;
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ ...preview, sheetName: name, sheets }),
        });
      },
    );

    await page.goto(`/data/datasets/${DATASET_ID}`);
    await page.getByRole('tab', { name: '데이터' }).click();
    await page.getByRole('button', { name: '임포트' }).first().click();
    const dialog = page.getByRole('dialog');
    await dialog
      .locator('input[type="file"]')
      .setInputFiles({ name: 'sheets.xlsx', mimeType: XLSX_TYPE, buffer: Buffer.from('xlsx') });
    return { dialog, select: dialog.getByRole('combobox', { name: '가져올 시트' }) };
  }

  test('WD-1995 빈 시트에는 제목이 없어 2단계 진입 포커스가 시트 선택 상자로 간다', async ({
    authenticatedPage: page,
  }) => {
    const { dialog, select } = await uploadTwoSheets(
      page,
      { name: '빈 시트', preview: { fileHeaders: [], sampleRows: [], suggestedMappings: [], totalRows: 0 } },
      { name: '데이터', preview: createPreviewResponse() },
    );
    const banner = dialog.getByText('이 시트에서 가져올 데이터를 찾지 못했습니다');
    await expect(banner).toBeVisible();
    await expect(select).toBeFocused();

    await select.click();
    await page.getByRole('option', { name: '데이터' }).click();
    await expect(dialog.getByRole('heading', { name: '컬럼 매핑' })).toBeFocused();
    await expect(banner).toBeHidden();
  });

  /** 검증 성공 응답 — 오류가 없어 결과 안에 초점 받을 요소가 없다 */
  const VALIDATE_OK: ImportValidateResponse = { sampleSize: 2, validRows: 2, errorRows: 0, sampled: true, errors: [] };
  const VALIDATE_PATH = `/api/v1/datasets/${DATASET_ID}/imports/validate`;

  test('WD-1995 내용 있는 시트끼리 바꾸면 포커스가 시트 선택 상자로 돌아오고, 검증은 포커스를 거기로 끌어가지 않는다', async ({
    authenticatedPage: page,
  }) => {
    const { dialog, select } = await uploadTwoSheets(
      page,
      { name: '일월', preview: createPreviewResponse() },
      { name: '이월', preview: createPreviewResponse() },
    );
    await mockApi(page, 'POST', VALIDATE_PATH, VALIDATE_OK);
    await expect(dialog.getByRole('heading', { name: '컬럼 매핑' })).toBeFocused();

    await select.click();
    await page.getByRole('option', { name: '이월' }).click();
    // 다시 받는 동안 상자가 잠겨 포커스가 대화상자 틀로 밀려난다 — 끝나면 상자로 돌아와야 한다
    await expect(select).toHaveText('이월');
    await expect(select).toBeFocused();

    // 검증도 상자를 잠갔다 풀지만, 끝난 뒤 포커스를 맨 위 상자로 끌어가면 보던 검증 결과에서 멀어진다
    await dialog.getByRole('button', { name: '검증' }).click();
    await expect(dialog.getByText(/샘플 2행 검사 결과/)).toBeVisible();
    await expect(select).toBeEnabled();
    await expect(select).not.toBeFocused();
  });

  const IMPORT_PATH = `/api/v1/datasets/${DATASET_ID}/imports`;
  const IMPORT_FAILURE = { status: 500, message: '임포트 실패' };

  /** 시트 두 장짜리 파일로 2단계에 들어와 진입 초점이 자리 잡을 때까지 기다린다 (WD-2012) */
  async function openTwoSheetMapping(page: import('@playwright/test').Page) {
    const { dialog, select } = await uploadTwoSheets(
      page,
      { name: '일월', preview: createPreviewResponse() },
      { name: '이월', preview: createPreviewResponse() },
    );
    await expect(dialog.getByRole('heading', { name: '컬럼 매핑' })).toBeFocused();
    return {
      dialog,
      select,
      // 진행 중에는 이름이 「검증 중...」「임포트 중...」으로 바뀌므로 두 이름을 함께 잡는다
      validate: dialog.getByRole('button', { name: /^검증( 중\.\.\.)?$/ }),
      importButton: dialog.getByRole('button', { name: /^임포트( 중\.\.\.)?$/ }),
      cancel: dialog.getByRole('button', { name: '취소' }),
    };
  }

  test('WD-2012 「검증」을 Enter 로 누르면 도는 동안과 끝난 뒤에도 초점이 버튼에 있다', async ({
    authenticatedPage: page,
  }) => {
    const { dialog, validate, cancel } = await openTwoSheetMapping(page);
    const request = await holdApi(page, 'POST', VALIDATE_PATH, 200, VALIDATE_OK);

    await validate.focus();
    await page.keyboard.press('Enter');
    await expect(validate).toHaveAttribute('aria-disabled', 'true');
    await expect(validate).toBeFocused();

    request.release();
    await expect(dialog.getByText(/샘플 2행 검사 결과/)).toBeVisible();
    await expect(validate).toBeFocused();
    // 결과 안에 초점 받을 요소가 없으므로 Tab 은 바로 푸터의 「취소」로 간다
    await page.keyboard.press('Tab');
    await expect(cancel).toBeFocused();
  });

  test('WD-2012 검증 중에 옮긴 초점은 끝난 뒤에도 그대로 둔다', async ({ authenticatedPage: page }) => {
    const { dialog, select, validate, cancel } = await openTwoSheetMapping(page);
    const request = await holdApi(page, 'POST', VALIDATE_PATH, 200, VALIDATE_OK);

    await validate.focus();
    await page.keyboard.press('Enter');
    await expect(validate).toHaveAttribute('aria-disabled', 'true');
    await cancel.focus();

    request.release();
    await expect(dialog.getByText(/샘플 2행 검사 결과/)).toBeVisible();
    await expect(select).toBeEnabled();
    await expect(cancel).toBeFocused();
  });

  test('WD-2012 임포트가 실패해도 초점이 「임포트」에 남고 시트 선택 상자로 가지 않는다', async ({
    authenticatedPage: page,
  }) => {
    const { select, importButton } = await openTwoSheetMapping(page);
    const request = await holdApi(page, 'POST', IMPORT_PATH, 500, IMPORT_FAILURE);

    await importButton.focus();
    await page.keyboard.press('Enter');
    await expect(importButton).toHaveAttribute('aria-disabled', 'true');
    await expect(importButton).toBeFocused();

    request.release();
    await expect(select).toBeEnabled();
    await expect(importButton).not.toHaveAttribute('aria-disabled', 'true');
    await expect(importButton).toBeFocused();
  });

  test('WD-2012 검증을 기다리며 「임포트」로 옮긴 초점은 유효 0행 결과가 와 잠겨도 남는다', async ({
    authenticatedPage: page,
  }) => {
    const { dialog, validate, importButton } = await openTwoSheetMapping(page);
    const validation = await holdApi(page, 'POST', VALIDATE_PATH, 200, { ...VALIDATE_OK, validRows: 0, errorRows: 2 });
    const imports = await holdApi(page, 'POST', IMPORT_PATH, 500, IMPORT_FAILURE);

    await validate.focus();
    await page.keyboard.press('Enter');
    await expect(validate).toHaveAttribute('aria-disabled', 'true');
    await importButton.focus();

    validation.release();
    await expect(dialog.getByText(/샘플 2행 검사 결과/)).toBeVisible();
    await expect(importButton).toHaveAttribute('aria-disabled', 'true');
    await expect(importButton).toBeFocused();
    // 잠긴 동안 눌러도 임포트를 보내지 않는다
    await page.keyboard.press('Enter');
    await new Promise((resolve) => setTimeout(resolve, DUPLICATE_WINDOW_MS));
    expect(imports.requests).toHaveLength(0);
  });

  // 초점이 남은 채 2단계를 지우면 초점 가두기가 뒤늦게 틀로 돌려놓아 마지막 자리만 봐서는 구별되지 않는다 —
  // 2단계가 아직 있을 때 틀로 옮겼는지를 본다. 그래야 낮은 화면에서 스크롤이 튀지 않는다 (WD-1152)
  test('WD-2012 올리는 동안 「검증」으로 옮긴 초점도 2단계가 사라지기 전에 대화상자 틀로 옮기고 화면은 움직이지 않는다', async ({
    authenticatedPage: page,
  }) => {
    await page.setViewportSize({ width: 568, height: 200 });
    const { dialog, validate, importButton } = await openTwoSheetMapping(page);
    const request = await holdApi(page, 'POST', IMPORT_PATH, 200, createImportStartResponse());

    await importButton.focus();
    await page.keyboard.press('Enter');
    await expect(importButton).toHaveAttribute('aria-disabled', 'true');
    await validate.focus();
    await expect(validate).toHaveAttribute('aria-disabled', 'true');
    await expect(validate).toBeFocused();
    // 초점을 준 뒤의 화면 보정(대화상자가 다음 프레임에 한다)이 끝나기를 기다린다
    await waitTwoFrames(page);
    const scrollTop = () => dialog.evaluate((el) => el.scrollTop);
    const before = await scrollTop();
    await dialog.evaluate((el) => {
      el.addEventListener('focusin', (event) => {
        if (event.target === el) el.dataset.focusedDuringStep2 ??= String(el.querySelector('[role="combobox"]') !== null);
      });
    });

    request.release();
    await expect(dialog.getByRole('button', { name: '확인' })).toBeAttached();
    await expect(dialog).toBeFocused();
    await expect(dialog).toHaveAttribute('data-focused-during-step2', 'true');
    expect(await scrollTop()).toBe(before);
  });

  test('WD-2012 올리는 동안 닫기 X 로 옮긴 초점은 3단계로 넘어가도 뺏지 않는다', async ({ authenticatedPage: page }) => {
    const { dialog, importButton } = await openTwoSheetMapping(page);
    const request = await holdApi(page, 'POST', IMPORT_PATH, 200, createImportStartResponse());
    // 3단계 푸터에도 「닫기」가 있어 이름으로는 둘이 잡힌다 — 모서리의 X 만 고른다
    const close = dialog.locator('[data-slot="dialog-close"]');

    await importButton.focus();
    await page.keyboard.press('Enter');
    await expect(importButton).toHaveAttribute('aria-disabled', 'true');
    await close.focus();

    request.release();
    await expect(page.getByTestId('import-step3')).toBeVisible();
    await expect(close).toBeFocused();
  });

  test('WD-2012 「전체 오류 보기」를 Enter 로 누르면 화면이 튀지 않고 초점이 새로 나온 첫 오류로 가며, 다음 Tab 은 「취소」로 간다', async ({
    authenticatedPage: page,
  }) => {
    // 대화상자 자체도 스크롤하는 낮은 화면 — 긴 표에 초점을 주면 제목에 가린 것으로 보고 맨 위로 되돌린다
    await page.setViewportSize({ width: 568, height: 200 });
    const { dialog, validate, cancel } = await openTwoSheetMapping(page);
    const errors = Array.from({ length: 102 }, (_, i) => ({
      rowNumber: i + 1,
      columnName: 'name',
      value: `값-${i + 1}`,
      error: `오류 ${i + 1}`,
    }));
    const result: ImportValidateResponse = { ...VALIDATE_OK, sampleSize: 200, validRows: 98, errorRows: 102, errors };
    await mockApi(page, 'POST', VALIDATE_PATH, result);

    await validate.click();
    // 오류가 10건을 넘으면 접혀 나온다
    await dialog.getByText('오류 상세 보기 (102개)').click();
    const showAll = dialog.getByRole('button', { name: '전체 오류 보기 (102개)' });
    await showAll.focus();
    await waitTwoFrames(page);
    const scrollTop = () => dialog.evaluate((el) => el.scrollTop);
    const before = await scrollTop();
    expect(before, '대화상자가 내려가 있어야 튀는지 볼 수 있다').toBeGreaterThan(0);

    await page.keyboard.press('Enter');
    await expect(showAll).toBeHidden();
    const firstNew = dialog.getByRole('row', { name: /오류 101$/ });
    await expect(firstNew).toBeFocused();
    await waitTwoFrames(page);
    // 고정 제목에 붙은 행을 몇 px 내려 주는 보정은 있어도 한 행 높이를 넘게 움직이지 않는다
    expect(Math.abs((await scrollTop()) - before)).toBeLessThanOrEqual(24);
    await expect(firstNew).toBeInViewport();
    await expect(dialog.getByRole('row', { name: /오류 102$/ })).toBeAttached();

    await page.keyboard.press('Tab');
    await expect(cancel).toBeFocused();
  });

  test('WD-2012 Enter 를 누르고 있어도 검증·임포트 요청은 한 번만 나간다', async ({
    authenticatedPage: page,
  }) => {
    const { dialog, select, validate, importButton } = await openTwoSheetMapping(page);
    const validation = await holdApi(page, 'POST', VALIDATE_PATH, 200, VALIDATE_OK);
    const imports = await holdApi(page, 'POST', IMPORT_PATH, 500, IMPORT_FAILURE);
    // 붙잡지 않고 바로 답하게 한다 — 요청 수만 센다
    validation.release();
    imports.release();
    // down 을 거듭 부르면 둘째부터 자동 반복(repeat) keydown 이 된다
    const repeatEnter = async () => {
      for (let i = 0; i < 5; i += 1) await page.keyboard.down('Enter');
    };

    await validate.focus();
    await repeatEnter();
    await expect(dialog.getByText(/샘플 2행 검사 결과/)).toBeVisible();
    // 결과가 와서 잠금이 풀린 뒤의 반복도 요청을 또 보내지 않아야 한다
    await repeatEnter();
    await page.keyboard.up('Enter');
    await expect(select).toBeEnabled();
    expect(validation.requests).toHaveLength(1);

    await importButton.focus();
    await repeatEnter();
    await expect.poll(() => imports.requests.length).toBeGreaterThanOrEqual(1);
    await expect(select).toBeEnabled();
    await repeatEnter();
    await page.keyboard.up('Enter');
    await expect(importButton).not.toHaveAttribute('aria-disabled', 'true');
    await expect(select).toBeEnabled();
    expect(imports.requests).toHaveLength(1);
  });

  test('WD-949 고대비: 「컬럼 매핑」 제목(tabindex=-1)은 바깥 outline 이라 글자를 덮지 않는다', async ({
    authenticatedPage: page,
  }) => {
    await page.emulateMedia({ forcedColors: 'active' });
    await openMappingStep(page);

    const heading = page.getByRole('dialog').getByRole('heading', { name: '컬럼 매핑' });
    await expect(heading).toBeFocused();
    // 키보드 직후 스크립트 초점이라 :focus-visible 이 된다(단계 전환 초점 이동과 같은 경로)
    await page.keyboard.press('Shift+Tab');
    await heading.evaluate((node) => node.focus());
    const style = await readFocusStyle(heading);
    expect(style.focusVisible).toBe(true);
    expect(style.outlineStyle, '고대비에서 초점이 보여야 한다').toBe('solid');
    expect(
      parseFloat(style.outlineOffset),
      '안쪽 offset(음수)이면 테두리가 글자를 덮는다',
    ).toBeGreaterThanOrEqual(0);
  });
});

/**
 * WD-1140 / WD-1152 — 낮은·좁은 뷰포트에서 2·3단계가 잘리거나 넘치지 않고 푸터 버튼에 닿는다.
 * 세로·가로 스크롤, 최소 높이, 휠 도달은 happy-dom 이 재지 못하는 기하라 E2E 에 둔다.
 */
test.describe('임포트 대화상자 낮은 뷰포트 레이아웃 (WD-1140·WD-1152)', { tag: '@layout' }, () => {
  /**
   * WD-1140 — 3단계(진행/결과)는 안쪽 스크롤 래퍼가 없어, 낮은 화면에서 실패 목록이 길면
   * 대화상자가 overflow-hidden 에 잘려 「확인」 버튼이 닿지 않았다.
   */
  test('낮은 뷰포트에서 가져오기 실패 목록이 길어도 확인은 처음부터 보이고 목록은 본문이 끝까지 스크롤된다 (WD-1140)', async ({
    authenticatedPage: page,
  }) => {
    await page.setViewportSize({ width: 375, height: 420 });
    await setupImportMocks(page);
    await mockApi(page, 'POST', `/api/v1/datasets/${DATASET_ID}/imports/preview`, createPreviewResponse());

    // 실패 오류 30건 — ValidationErrorTable 행으로 렌더된다
    const errors = Array.from({ length: 30 }, (_, i) => ({
      rowNumber: i + 1,
      columnName: 'name',
      value: `값-${i + 1}`,
      error: `검증 오류 ${i + 1}`,
    }));
    // 진행 SSE 를 FAILED 로 덮어쓴다(나중에 등록한 라우트가 이긴다)
    await page.route(
      (url) => url.pathname.includes('/jobs/') && url.pathname.includes('/progress'),
      (route) => {
        const sseData = JSON.stringify({
          jobId: 'job-123',
          jobType: 'IMPORT',
          stage: 'FAILED',
          progress: 100,
          metadata: { totalRows: 30, processedRows: 30, successRows: 0, errorRows: 30 },
          message: '임포트 실패',
          errorMessage: '검증 오류가 있습니다',
        });
        return route.fulfill({
          status: 200,
          contentType: 'text/event-stream',
          body: `data: ${sseData}\n\nevent: complete\ndata: done\n\n`,
        });
      },
    );
    // 이력(GET)은 FAILED + errorDetails, 업로드(POST)는 jobId 반환
    await page.route(
      (url) => url.pathname === `/api/v1/datasets/${DATASET_ID}/imports`,
      (route) => {
        if (route.request().method() === 'POST') {
          return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(createImportStartResponse()) });
        }
        const failed = {
          ...createImportRecord(),
          jobId: 'job-123',
          status: 'FAILED',
          totalRows: 30,
          successRows: 0,
          errorRows: 30,
          errorDetails: JSON.stringify({ errors }),
        };
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(createPageResponse([failed])),
        });
      },
    );

    await page.goto(`/data/datasets/${DATASET_ID}`);
    await page.getByRole('tab', { name: '데이터' }).click();
    await page.getByRole('button', { name: '임포트' }).first().click();
    await Promise.all([
      page.waitForResponse((r) => r.url().includes('/imports/preview') && r.status() === 200),
      page.getByRole('dialog').locator('input[type="file"]').setInputFiles(CSV_FILE),
    ]);

    const dialog = page.getByRole('dialog');
    await dialog.getByRole('button', { name: '임포트' }).click();
    await expect(dialog.getByText('검증 오류 30', { exact: true })).toBeAttached({ timeout: 10_000 });

    // WD-1152: 「확인」은 스크롤 영역 밖 푸터라 휠 없이 처음부터 보인다 — 긴 목록은 본문(import-progress-body)이 스크롤한다.
    await expect(
      page.getByTestId('import-progress-footer').getByRole('button', { name: '확인' }),
    ).toBeInViewport({ ratio: 1 });
    const body = page.getByTestId('import-progress-body');
    expect(await body.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
    // 본문을 휠로 끝까지 내리면 마지막 오류 행이 본문 사각형 안에 들어온다
    const last = dialog.getByText('검증 오류 30', { exact: true });
    await body.hover();
    await expect
      .poll(async () => {
        await page.mouse.wheel(0, 600);
        return last.evaluate((el) => {
          const c = el.closest('[data-testid="import-progress-body"]')!.getBoundingClientRect();
          const r = el.getBoundingClientRect();
          return r.top >= c.top && r.bottom <= c.bottom;
        });
      })
      .toBe(true);
    // 마지막 행이 본문 사각형 안일 뿐 아니라 창 안에도 완전히 보여야 한다
    await expect(last).toBeInViewport({ ratio: 1 });
  });

  /**
   * WD-1152 — 진행 SSE 가 주어진 stage 로 응답하게 하고 3단계까지 올린다.
   * 실패 오류 목록(errors)이 있으면 이력(GET)에 FAILED + errorDetails 로 내려 ValidationErrorTable 이 그려지게 한다.
   * stage 가 FAILED 가 아니면(진행 중) SSE 를 끝내지 않고 이벤트 하나만 보낸다.
   */
  async function openStep3(
    page: import('@playwright/test').Page,
    opts: { stage: 'FAILED' | 'VALIDATING' | 'PENDING'; errors?: { rowNumber: number; columnName: string; value: string; error: string }[] },
  ) {
    const errors = opts.errors ?? [];
    const failed = opts.stage === 'FAILED';
    const pending = opts.stage === 'PENDING';
    // 진행 이벤트 본문 — SSE 와 REST 폴링 두 경로가 같은 값을 쓰도록 한 번만 만든다
    const evt = {
      jobId: 'job-123',
      jobType: 'IMPORT',
      stage: opts.stage,
      progress: failed ? 100 : 10,
      metadata: { totalRows: errors.length, processedRows: errors.length, successRows: 0, errorRows: errors.length },
      message: failed ? '임포트 실패' : '검증 중',
      errorMessage: failed ? '검증 오류가 있습니다' : null,
    };
    await setupImportMocks(page);
    await mockApi(page, 'POST', `/api/v1/datasets/${DATASET_ID}/imports/preview`, createPreviewResponse());
    await page.route(
      (url) => url.pathname.includes('/jobs/') && url.pathname.includes('/progress'),
      (route) => {
        // 대기(PENDING) 시험은 첫 이벤트가 오지 않아야 하므로 응답을 붙잡아 둔다
        if (pending) return;
        // 종료 전이면 complete 이벤트를 보내지 않아 3단계가 진행 중으로 남는다
        const tail = failed ? 'event: complete\ndata: done\n\n' : '';
        return route.fulfill({
          status: 200,
          contentType: 'text/event-stream',
          body: `data: ${JSON.stringify(evt)}\n\n${tail}`,
        });
      },
    );
    // SSE 가 한 이벤트 뒤 닫히면 useJobProgress 가 REST 폴링(GET /jobs/{id}/status)으로 넘어간다 — 같은 단계를 돌려줘 상태를 안정시킨다
    await page.route(
      (url) => url.pathname === '/api/v1/jobs/job-123/status',
      (route) => {
        if (pending) return;
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(evt) });
      },
    );
    await page.route(
      (url) => url.pathname === `/api/v1/datasets/${DATASET_ID}/imports`,
      (route) => {
        if (route.request().method() === 'POST') {
          return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(createImportStartResponse()) });
        }
        const failedRecord = {
          ...createImportRecord(),
          jobId: 'job-123',
          status: 'FAILED',
          totalRows: errors.length,
          successRows: 0,
          errorRows: errors.length,
          errorDetails: JSON.stringify({ errors }),
        };
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(createPageResponse(failed ? [failedRecord] : [])),
        });
      },
    );
    await page.goto(`/data/datasets/${DATASET_ID}`);
    await page.getByRole('tab', { name: '데이터' }).click();
    await page.getByRole('button', { name: '임포트' }).first().click();
    await Promise.all([
      page.waitForResponse((r) => r.url().includes('/imports/preview') && r.status() === 200),
      page.getByRole('dialog').locator('input[type="file"]').setInputFiles(CSV_FILE),
    ]);
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('button', { name: '임포트' }).click();
    return dialog;
  }

  /** WD-1152 — 검증 오류가 아주 많아도 「확인」은 스크롤 영역 밖 푸터라 스크롤 없이 보이고, 목록은 본문이 스크롤한다 */
  test('1280x800 에서 검증 오류 80건이어도 3단계 「확인」이 스크롤 없이 보이고 누르면 닫힌다 (WD-1152)', async ({
    authenticatedPage: page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    const errors = Array.from({ length: 80 }, (_, i) => ({
      rowNumber: i + 1,
      columnName: 'name',
      value: `값-${i + 1}`,
      error: `검증 오류 ${i + 1}`,
    }));
    const dialog = await openStep3(page, { stage: 'FAILED', errors });

    // 휠 없이 푸터의 「확인」이 완전히 보인다
    await expect(
      page.getByTestId('import-progress-footer').getByRole('button', { name: '확인' }),
    ).toBeInViewport({ ratio: 1 });
    // 80건이면 1280x800 에서도 넘친다 — 긴 목록은 본문이 스크롤한다(푸터는 스크롤 밖)
    const body = page.getByTestId('import-progress-body');
    await expect
      .poll(() => body.evaluate((el) => el.scrollHeight > el.clientHeight), { timeout: 10_000 })
      .toBe(true);
    await expectNoOuterScroll(dialog);

    await page.getByTestId('import-progress-footer').getByRole('button', { name: '확인' }).click();
    await expect(dialog).toBeHidden();
  });

  /**
   * WD-1152 — 375px 에서 3단계 본문이 가로로 넘치지 않는다(오류 표는 자체 가로 스크롤).
   * 본문의 min-w-0 + overflow-x-hidden 을 빼도 표의 overflow-x-auto 가 이미 막아 현재 버그를 재현하지는 않는다(확인함) —
   * 이후 본문 구조가 바뀌어도 가로 넘침이 생기지 않도록 지키는 회귀 방지용 시험이다.
   */
  test('375px 3단계에 가로 스크롤이 없다 (WD-1152)', async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 375, height: 700 });
    const longValue = 'x'.repeat(200);
    const errors = Array.from({ length: 5 }, (_, i) => ({
      rowNumber: i + 1,
      columnName: 'name',
      value: `${longValue}-${i + 1}`,
      error: `검증 오류 ${i + 1} ${longValue}`,
    }));
    const dialog = await openStep3(page, { stage: 'FAILED', errors });
    await expect(dialog.getByText('임포트 실패')).toBeVisible({ timeout: 10_000 });
    await expect(page.getByTestId('import-progress-footer')).toBeVisible();

    const body = page.getByTestId('import-progress-body');
    const dims = await body.evaluate((el) => ({ scrollWidth: el.scrollWidth, clientWidth: el.clientWidth }));
    expect(dims.scrollWidth).toBeLessThanOrEqual(dims.clientWidth);
  });

  /**
   * WD-1152 — 아주 낮은 뷰포트(568x200)에서도 3단계 본문이 0px 로 접히지 않는다(WD-1140 의 min-h-24 최소 높이 유지).
   * 본문이 접히면 결과 문구·오류 표가 보이지도 닿지도 않기 때문이다. 3단계 칸이 본문+푸터를 품어(푸터가 칸 밖으로 안 넘침) 「확인」은 처음부터 보이고, 숨은 오류 행은 본문 휠로 닿는다.
   */
  test('568x200 에서 3단계 본문이 최소 높이를 지키고 결과와 「확인」에 닿는다 (WD-1152)', async ({
    authenticatedPage: page,
  }) => {
    await page.setViewportSize({ width: 568, height: 200 });
    const errors = Array.from({ length: 30 }, (_, i) => ({
      rowNumber: i + 1,
      columnName: 'name',
      value: `값-${i + 1}`,
      error: `검증 오류 ${i + 1}`,
    }));
    const dialog = await openStep3(page, { stage: 'FAILED', errors });
    await expect(dialog.getByText('검증 오류 30', { exact: true })).toBeAttached({ timeout: 10_000 });

    const body = page.getByTestId('import-progress-body');
    // 최소 높이(min-h-24 = 96px) 아래로 접히지 않는다
    expect(await body.evaluate((el) => el.clientHeight)).toBeGreaterThanOrEqual(96);
    // 3단계 바깥 칸(wrapper)이 본문+푸터를 다 품는다 — 푸터가 칸 밖으로 넘치면 안 된다(WD-1152 후속)
    const wrapper = page.getByTestId('import-step3');
    const m = await wrapper.evaluate((el) => {
      const footer = el.querySelector('[data-testid="import-progress-footer"]')!.getBoundingClientRect();
      return { footerBottom: footer.bottom, wrapperBottom: el.getBoundingClientRect().bottom };
    });
    expect(m.footerBottom, `푸터 하단 ${m.footerBottom} / 칸 하단 ${m.wrapperBottom}`).toBeLessThanOrEqual(m.wrapperBottom + 0.5);

    // 측정(568x200): 열린 직후 「임포트 실패」(y 84~108)는 본문 하단(94)에 걸려 일부만 보이고, 「확인」 푸터(94~143)는 창 안(높이 200)에 있다.
    // 「확인」은 처음부터 보이므로 휠 도우미(숨은 대상 전용, 처음부터 보이면 던진다) 대신 직접 단언한다.
    const confirm = page.getByTestId('import-progress-footer').getByRole('button', { name: '확인' });
    await expect(confirm).toBeInViewport({ ratio: 1 });
    // 숨은 대상은 사용자처럼 본문 위 휠로 닿는다(scrollIntoViewIfNeeded 금지). 「임포트 실패」는 14px 만 내리면 되므로 작은 폭으로 돌린다.
    await wheelUntilInViewport(page, dialog, dialog.getByText('임포트 실패', { exact: true }), { at: body, deltaY: 20 });
    await wheelUntilInViewport(page, dialog, dialog.getByText('검증 오류 30', { exact: true }), { at: body });
  });

  /**
   * WD-1152 — 대기(PENDING) 화면이 아주 낮은 뷰포트(568x200)에서 내용이 위로 넘쳐 잘리지 않는다.
   * justify-center 는 내용이 박스보다 클 때 위쪽이 스크롤로도 닿지 못하게 잘리므로, 스피너가 본문 위쪽 안에 있어야 한다.
   */
  test('568x200 대기 화면에서 스피너가 본문 위로 잘리지 않는다 (WD-1152)', async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 568, height: 200 });
    await openStep3(page, { stage: 'PENDING' });
    const body = page.getByTestId('import-progress-body');
    await expect(page.getByText('작업 대기 중...')).toBeAttached({ timeout: 10_000 });
    const m = await body.evaluate((el) => {
      const spinner = el.querySelector('svg')!.getBoundingClientRect();
      return { scrollTop: el.scrollTop, bodyTop: el.getBoundingClientRect().top, spinnerTop: spinner.top };
    });
    expect(m.scrollTop).toBe(0);
    expect(m.spinnerTop).toBeGreaterThanOrEqual(m.bodyTop);
  });

  /**
   * WD-1140 — DialogContent 의 overflow-hidden 을 뺐으므로(바깥은 마지막 수단) 보통 높이에서는
   * 바깥 대화상자가 스크롤되면 안 된다. 안쪽 래퍼가 스크롤을 맡는지 2단계·3단계(완료)에서 확인한다.
   */
  test('보통 높이(1440x900)에서는 2단계·3단계 완료에서 바깥 대화상자가 스크롤되지 않는다 (WD-1140)', async ({
    authenticatedPage: page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await setupImportMocks(page);
    await mockApi(page, 'POST', `/api/v1/datasets/${DATASET_ID}/imports/preview`, createLargePreviewResponse());
    await mockApi(page, 'POST', `/api/v1/datasets/${DATASET_ID}/imports`, createImportStartResponse());

    await page.goto(`/data/datasets/${DATASET_ID}`);
    await page.getByRole('tab', { name: '데이터' }).click();
    await page.getByRole('button', { name: '임포트' }).first().click();
    await Promise.all([
      page.waitForResponse((r) => r.url().includes('/imports/preview') && r.status() === 200),
      page.getByRole('dialog').locator('input[type="file"]').setInputFiles(CSV_FILE),
    ]);

    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('heading', { name: '컬럼 매핑' })).toBeVisible();
    // 안쪽 영역이 실제로 넘쳐야(스크롤 가능) 바깥 무스크롤 단언이 의미가 있다
    const inner = dialog.locator('div.overflow-y-auto').first();
    expect(await inner.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
    await expectNoOuterScroll(dialog);

    await dialog.getByRole('button', { name: '임포트' }).click();
    await expect(dialog.getByText('임포트 완료')).toBeVisible({ timeout: 10_000 });
    await expectNoOuterScroll(dialog);
  });

  /** WD-1140 — 오류 표가 없는 완료 화면은 낮은 화면(375x420)에서도 「확인」이 처음부터 보인다 (WD-1152) */
  test('낮은 뷰포트(375x420)에서 3단계 완료 화면은 확인 버튼이 처음부터 완전히 보인다 (WD-1140)', async ({
    authenticatedPage: page,
  }) => {
    await page.setViewportSize({ width: 375, height: 420 });
    await setupImportMocks(page);
    await mockApi(page, 'POST', `/api/v1/datasets/${DATASET_ID}/imports/preview`, createPreviewResponse());
    await mockApi(page, 'POST', `/api/v1/datasets/${DATASET_ID}/imports`, createImportStartResponse());

    await page.goto(`/data/datasets/${DATASET_ID}`);
    await page.getByRole('tab', { name: '데이터' }).click();
    await page.getByRole('button', { name: '임포트' }).first().click();
    await Promise.all([
      page.waitForResponse((r) => r.url().includes('/imports/preview') && r.status() === 200),
      page.getByRole('dialog').locator('input[type="file"]').setInputFiles(CSV_FILE),
    ]);

    const dialog = page.getByRole('dialog');
    await dialog.getByRole('button', { name: '임포트' }).click();
    await expect(dialog.getByText('임포트 완료')).toBeVisible({ timeout: 10_000 });

    // WD-1152: 오류 표가 없는 완료 화면은 이 높이에서 「확인」이 처음부터 완전히 보인다(확인함). 휠 도달 도우미는
    // 「처음부터 보임」을 오류로 막으므로 직접 보임을 단언한다 — 휠이 필요한 경우는 긴 실패 목록·568×200 시험이 지킨다.
    await expect(dialog.getByRole('button', { name: '확인' })).toBeInViewport({ ratio: 1 });
  });

  /**
   * WD-1140 — 안쪽 영역에 overscroll-contain 이 있으면 끝에서 휠이 바깥 DialogContent 로 이어지지 않아
   * 아주 낮은 화면에서 푸터(취소/임포트)에 닿을 수 없었다.
   */
  test('아주 낮은 뷰포트(568x200)에서 2단계 매핑 영역 위 휠로 푸터 버튼에 닿는다 (WD-1140)', async ({
    authenticatedPage: page,
  }) => {
    await page.setViewportSize({ width: 568, height: 200 });
    await setupImportMocks(page);
    await mockApi(page, 'POST', `/api/v1/datasets/${DATASET_ID}/imports/preview`, createLargePreviewResponse());

    await page.goto(`/data/datasets/${DATASET_ID}`);
    await page.getByRole('tab', { name: '데이터' }).click();
    await page.getByRole('button', { name: '임포트' }).first().click();
    await Promise.all([
      page.waitForResponse((r) => r.url().includes('/imports/preview') && r.status() === 200),
      page.getByRole('dialog').locator('input[type="file"]').setInputFiles(CSV_FILE),
    ]);

    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('heading', { name: '컬럼 매핑' })).toBeVisible();
    const inner = dialog.locator('div.overflow-y-auto').first();
    expect(await inner.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);

    // 헤더가 아닌 안쪽 매핑 영역 위에 마우스를 둔다
    await wheelUntilInViewport(page, dialog, dialog.getByRole('button', { name: '취소' }), { at: inner, deltaY: 400 });
  });
});
