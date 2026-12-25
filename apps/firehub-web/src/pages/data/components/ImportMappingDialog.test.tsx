/**
 * 임포트 대화상자(ImportMappingDialog) 화면 시험 (WD-1436) — E2E dataset-import.spec.ts 에서 옮겼다.
 * 옮긴 것: 진입점·1~3단계 흐름과 요청(미리보기·검증·업로드 multipart), 완료 요약(WD-255·WD-387), 오류 분기(404·409·400·빈 본문),
 *   0행 검증 차단(#128)·매핑 0개 차단(#653), 대용량 CSV 슬라이스, 접근성 이름·live region(#330·#331·WD-964·WD-1273),
 *   중복 헤더(WD-205)·빈 이름 열(WD-369), 엑셀 시트 선택(WD-253), 빈 파일·빈 시트(WD-1995), 3단계 닫기·확인.
 * E2E 에 남긴 것: 파일 드롭 거절(@input), 2단계 진입 포커스·빈 시트의 선택 상자 초점·고대비 초점(@input), 뷰포트 기하 전부(@layout),
 *   업로드→SSE 완료 대표 흐름(@wiring).
 * 진행 SSE 는 fetch 스트림이라 MSW 가 text/event-stream 본문으로 돌려준다.
 */
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse, type RequestHandler } from 'msw';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { resetImportJobTrackingForTest } from '@/lib/import-job-tracking';
import { renderScreen, type ScreenResult } from '@/test/renderScreen';
import type { ImportPreviewResponse, ImportSheetInfo } from '@/types/dataImport';

import { createColumn, createDatasetDetail } from '../../../../e2e/factories/dataset.factory';
import { createPageResponse } from '../../../../e2e/fixtures/api-mock';
import { chooseOption, createGate, permissionsHandler, sleep } from '../../admin/adminShared.test-helpers';
import { API,type CapturedCall, captureRequests, expectNoRequest } from '../dataTest.test-helpers';
import { DatasetDataTab } from '../tabs/DatasetDataTab';
import { ImportMappingDialog } from './ImportMappingDialog';

const DS = `${API}/datasets/1`;

/** 기본 데이터셋 — id·name 두 컬럼(둘 다 NOT NULL) */
const DATASET = createDatasetDetail({ id: 1, rowCount: 0 });

/** 미리보기 응답 — suggestedMappings 가 매핑 표에 그려진다 */
const PREVIEW = {
  fileHeaders: ['id', 'name'],
  sampleRows: [{ id: '1', name: '항목 1' }, { id: '2', name: '항목 2' }],
  suggestedMappings: [
    { fileColumn: 'id', datasetColumn: 'id', matchType: 'EXACT', confidence: 1.0 },
    { fileColumn: 'name', datasetColumn: 'name', matchType: 'EXACT', confidence: 1.0 },
  ],
  totalRows: 2,
};
const VALIDATE_OK = { sampleSize: 2, validRows: 2, errorRows: 0, sampled: true, errors: [] };
const IMPORT_STARTED = { jobId: 'job-123', status: 'PENDING' };

/** 임포트 이력 레코드 — 변경 이력 탭에 그려진다 */
const IMPORT_RECORD = {
  id: 1, datasetId: 1, fileName: 'fire-incidents-sample.csv', fileSize: 2048, fileType: 'text/csv', status: 'COMPLETED',
  totalRows: 2, successRows: 2, errorRows: 0, errorDetails: null, errorMessage: null, importedBy: 'testuser',
  startedAt: '2024-01-01T01:00:00Z', completedAt: '2024-01-01T01:00:05Z', createdAt: '2024-01-01T01:00:00Z',
};

/** 진행 이벤트 한 건을 SSE 본문으로 만든다 — complete 이벤트까지 붙여 스트림을 끝낸다 */
function sseBody(stage: string, metadata: Record<string, number>, extra: Record<string, unknown> = {}) {
  const evt = { jobId: 'job-123', jobType: 'IMPORT', stage, progress: 100, metadata, message: '임포트 완료', errorMessage: null, ...extra };
  return `data: ${JSON.stringify(evt)}\n\nevent: complete\ndata: done\n\n`;
}

/** 진행 SSE 핸들러 — 기본은 COMPLETED */
function progressHandler(metadata: Record<string, number> = { totalRows: 2, processedRows: 2, successRows: 2, errorRows: 0 }, stage = 'COMPLETED', extra: Record<string, unknown> = {}) {
  return http.get(`${API}/jobs/job-123/progress`, () =>
    new HttpResponse(sseBody(stage, metadata, extra), { headers: { 'Content-Type': 'text/event-stream' } }),
  );
}

/** 이력(GET) 핸들러 */
const importsList = (records: unknown[] = []) => http.get(`${DS}/imports`, () => HttpResponse.json(createPageResponse(records)));
const previewOk = (body: unknown = PREVIEW) => captureRequests('POST', '/datasets/1/imports/preview', () => HttpResponse.json(body as Record<string, unknown>));
const validateOk = (body: unknown = VALIDATE_OK) => captureRequests('POST', '/datasets/1/imports/validate', () => HttpResponse.json(body as Record<string, unknown>));
const uploadOk = () => captureRequests('POST', '/datasets/1/imports', () => HttpResponse.json(IMPORT_STARTED));

/** CSV 파일 — 내용은 시험이 보지 않는다(서버는 모킹) */
const csvFile = (name = 'fire-incidents-sample.csv', content = 'id,name\n1,항목 1\n2,항목 2\n') => new File([content], name, { type: 'text/csv' });
const xlsxFile = () => new File(['fake xlsx content'], 'multi.xlsx', { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });

interface DialogOpts {
  handlers?: RequestHandler[];
  columns?: typeof DATASET.columns;
  onOpenChange?: (open: boolean) => void;
}

/** 임포트 대화상자를 열린 채로 올린다 — 이력 조회 기본값(빈 목록)을 함께 깐다 */
function renderDialog(opts: DialogOpts = {}): ScreenResult {
  const { handlers = [], columns = DATASET.columns, onOpenChange = () => {} } = opts;
  return renderScreen(<ImportMappingDialog open onOpenChange={onOpenChange} datasetId={1} datasetName="판매" datasetColumns={columns} />, {
    handlers: [...handlers, importsList()],
  });
}

/** 숨은 파일 입력을 찾아 파일을 올린다 */
async function upload(user: ScreenResult['user'], file: File) {
  const dialog = await screen.findByRole('dialog');
  const input = dialog.querySelector('input[type="file"]') as HTMLInputElement;
  await user.upload(input, file);
  return dialog;
}

/** 파일을 올려 2단계(컬럼 매핑)까지 간다 */
async function toMappingStep(user: ScreenResult['user'], file = csvFile()) {
  const dialog = await upload(user, file);
  await within(dialog).findByRole('heading', { name: '컬럼 매핑' });
  return dialog;
}

/** 2단계에서 임포트를 눌러 3단계까지 간다 */
async function startImport(user: ScreenResult['user'], dialog: HTMLElement) {
  const btn = within(dialog).getByRole('button', { name: '임포트' });
  await waitFor(() => expect(btn).toBeEnabled());
  await user.click(btn);
}

afterEach(() => {
  vi.unstubAllGlobals();
  // 끝나지 않은 임포트를 두고 창이 사라지면 창 밖 추적이 이어진다 — 다음 시험의 요청 수에 섞이지 않게 끊는다 (WD-1893).
  // 이 훅은 공통 설정의 cleanup 보다 먼저 돌므로 창을 먼저 내려 추적이 시작된 뒤에 끊는다
  cleanup();
  resetImportJobTrackingForTest();
});

describe('데이터 탭 — 임포트 진입점', () => {
  /** 데이터 탭만 올린다 — 임포트 버튼은 data:import 권한이 있을 때 보인다 */
  function renderDataTab() {
    return renderScreen(<DatasetDataTab dataset={DATASET} datasetId={1} />, {
      handlers: [
        permissionsHandler(['data:import', 'data:read', 'dataset:read']),
        http.get(`${DS}/data`, () => HttpResponse.json({ columns: DATASET.columns, rows: [], page: 0, size: 50, totalElements: 0, totalPages: 0 })),
        http.get(`${API}/data-store/capabilities`, () => HttpResponse.json({})),
        importsList(),
      ],
    });
  }

  it('데이터 탭에 임포트 버튼이 표시되고, 누르면 파일 업로드 대화상자가 열린다', async () => {
    const { user } = renderDataTab();
    const button = (await screen.findAllByRole('button', { name: '임포트' }))[0];
    await user.click(button);

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('파일 임포트')).toBeInTheDocument();
    expect(dialog.querySelector('input[type="file"]')).not.toBeNull();
  });
});

describe('임포트 대화상자 — 단계 흐름', () => {
  it('파일을 고르면 미리보기가 호출되고 매핑 단계(2단계)로 이동한다', async () => {
    const preview = previewOk();
    const { user } = renderDialog({ handlers: [preview.handler] });
    const dialog = await toMappingStep(user);

    expect(preview.calls).toHaveLength(1);
    expect((preview.calls[0].body as FormData).get('file')).toBeInstanceOf(Blob);
    expect(within(dialog).getByRole('button', { name: '임포트' })).toBeInTheDocument();
    // suggestedMappings 로 파일 컬럼 id·name 이 그려진다
    expect(within(dialog).getAllByText('id').length).toBeGreaterThan(0);
  });

  it('2단계에서 임포트를 누르면 업로드 요청이 나가고 진행 화면(3단계)에서 완료를 보인다', async () => {
    const up = uploadOk();
    const { user } = renderDialog({ handlers: [previewOk().handler, up.handler, progressHandler()] });
    const dialog = await toMappingStep(user);
    await startImport(user, dialog);

    await waitFor(() => expect(up.calls).toHaveLength(1));
    const form = up.calls[0].body as FormData;
    expect(JSON.parse(String(form.get('mappings')))).toEqual([
      { fileColumn: 'id', datasetColumn: 'id' },
      { fileColumn: 'name', datasetColumn: 'name' },
    ]);
    expect(await within(dialog).findByText('임포트 완료')).toBeInTheDocument();
  });

  // WD-255: 서버가 건너뛴 빈 행 수를 보내면 완료 요약에 「빈 행 건너뜀」 줄이 나오고, 0 이면 나오지 않는다
  for (const { skippedRows, shown } of [{ skippedRows: 3, shown: true }, { skippedRows: 0, shown: false }]) {
    it(`임포트 완료 요약 — 건너뛴 빈 행 ${skippedRows}개${shown ? '를 보여 준다' : '면 줄을 숨긴다'}`, async () => {
      const { user } = renderDialog({
        handlers: [previewOk().handler, uploadOk().handler, progressHandler({ totalRows: 2, processedRows: 2, successRows: 2, errorRows: 0, skippedRows })],
      });
      const dialog = await toMappingStep(user);
      await startImport(user, dialog);

      expect(await within(dialog).findByText('임포트 완료')).toBeInTheDocument();
      expect(within(dialog).getByText('전체: 2행')).toBeInTheDocument();
      if (shown) expect(within(dialog).getByText('빈 행 건너뜀: 3행')).toBeInTheDocument();
      else expect(within(dialog).queryByText(/빈 행 건너뜀/)).not.toBeInTheDocument();
    });
  }

  // WD-387: 업서트·교체(PK)는 키마다 파일의 마지막 행만 반영한다 — 추가·갱신 수와 같은 키로 버린 행 수를 완료 요약에 보인다
  for (const { name, meta, upsertLine, dupLine } of [
    { name: '업서트 — 추가·갱신과 같은 키로 건너뛴 행', meta: { insertedRows: 1, updatedRows: 1, duplicateKeyRows: 1 }, upsertLine: '반영: 추가 1행 · 갱신 1행', dupLine: '파일 안 같은 키 1행은 건너뛰고 키마다 마지막 행만 반영했습니다' },
    { name: '교체 — 같은 키로 건너뛴 행만', meta: { duplicateKeyRows: 2 }, upsertLine: null, dupLine: '파일 안 같은 키 2행은 건너뛰고 키마다 마지막 행만 반영했습니다' },
    { name: '추가 — 반영 줄 없음', meta: {}, upsertLine: null, dupLine: null },
  ]) {
    it(`임포트 완료 요약 (WD-387) — ${name}`, async () => {
      const { user } = renderDialog({
        handlers: [previewOk().handler, uploadOk().handler, progressHandler({ totalRows: 3, processedRows: 3, successRows: 3, errorRows: 0, ...meta })],
      });
      const dialog = await toMappingStep(user);
      await startImport(user, dialog);

      expect(await within(dialog).findByText('임포트 완료')).toBeInTheDocument();
      // 숫자가 span 에 싸여 있어 문장 전체(p)의 글자로 본다
      expect(within(dialog).getByText(/^성공:/)).toHaveTextContent('성공: 3행');
      if (upsertLine) expect(within(dialog).getByTestId('import-upsert-counts')).toHaveTextContent(upsertLine);
      else expect(within(dialog).queryByTestId('import-upsert-counts')).not.toBeInTheDocument();
      if (dupLine) expect(within(dialog).getByTestId('import-duplicate-keys')).toHaveTextContent(dupLine);
      else expect(within(dialog).queryByTestId('import-duplicate-keys')).not.toBeInTheDocument();
    });
  }

  it('검증 버튼을 누르면 validate 요청이 나가고 검증 결과가 보인다', async () => {
    const validate = validateOk();
    const { user } = renderDialog({ handlers: [previewOk().handler, validate.handler] });
    const dialog = await toMappingStep(user);
    await user.click(within(dialog).getByRole('button', { name: '검증' }));

    await waitFor(() => expect(validate.calls).toHaveLength(1));
    expect(await within(dialog).findByText('검증 성공')).toBeInTheDocument();
  });

  it('취소 버튼을 누르면 대화상자를 닫는다', async () => {
    const onOpenChange = vi.fn();
    const { user } = renderDialog({ handlers: [previewOk().handler], onOpenChange });
    const dialog = await toMappingStep(user);
    await user.click(within(dialog).getByRole('button', { name: '취소' }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('CSV 를 고르면 지원 형식 오류 토스트 없이 2단계로 간다', async () => {
    const { user } = renderDialog({ handlers: [previewOk().handler] });
    const dialog = await toMappingStep(user);
    expect(screen.queryByText('CSV, XLSX, XLS 또는 XLSB 파일만 지원합니다')).not.toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: '임포트' })).toBeInTheDocument();
  });
});

describe('임포트 대화상자 — 3단계 진행·결과', () => {
  it('완료 화면의 「확인」을 누르면 대화상자를 닫는다', async () => {
    const onOpenChange = vi.fn();
    const { user } = renderDialog({ handlers: [previewOk().handler, uploadOk().handler, progressHandler()], onOpenChange });
    const dialog = await toMappingStep(user);
    await startImport(user, dialog);
    await within(dialog).findByText('임포트 완료');
    await user.click(within(screen.getByTestId('import-progress-footer')).getByRole('button', { name: '확인' }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('진행 중 3단계는 푸터에 「닫기」가 보이고 누르면 확인 뒤 닫는다 (WD-1152)', async () => {
    const confirm = vi.fn().mockReturnValue(true);
    vi.stubGlobal('confirm', confirm);
    const onOpenChange = vi.fn();
    // 종료 이벤트 없이 한 건만 보내 진행 중으로 남긴다 — 스트림이 끝난 뒤 REST 폴링은 같은 단계를 돌려준다
    const evt = { jobId: 'job-123', jobType: 'IMPORT', stage: 'VALIDATING', progress: 10, metadata: { totalRows: 0 }, message: '검증 중', errorMessage: null };
    const { user } = renderDialog({
      handlers: [
        previewOk().handler,
        uploadOk().handler,
        http.get(`${API}/jobs/job-123/progress`, () => new HttpResponse(`data: ${JSON.stringify(evt)}\n\n`, { headers: { 'Content-Type': 'text/event-stream' } })),
        http.get(`${API}/jobs/job-123/status`, () => HttpResponse.json(evt)),
      ],
      onOpenChange,
    });
    const dialog = await toMappingStep(user);
    await startImport(user, dialog);
    const close = await within(await screen.findByTestId('import-progress-footer')).findByRole('button', { name: '닫기' });
    await user.click(close);
    expect(confirm).toHaveBeenCalled();
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('실패하면 「임포트 실패」와 이력의 검증 오류 목록을 보인다', async () => {
    const errors = [{ rowNumber: 1, columnName: 'name', value: '값-1', error: '검증 오류 1' }];
    const failed = { ...IMPORT_RECORD, jobId: 'job-123', status: 'FAILED', totalRows: 1, successRows: 0, errorRows: 1, errorDetails: JSON.stringify({ errors }) };
    const { user } = renderDialog({
      handlers: [
        previewOk().handler,
        uploadOk().handler,
        progressHandler({ totalRows: 1, processedRows: 1, successRows: 0, errorRows: 1 }, 'FAILED', { message: '임포트 실패', errorMessage: '검증 오류가 있습니다' }),
        importsList([failed]),
      ],
    });
    const dialog = await toMappingStep(user);
    await startImport(user, dialog);
    expect(await within(dialog).findByText('임포트 실패')).toBeInTheDocument();
    expect(await within(dialog).findByText('검증 오류 1', { exact: true })).toBeInTheDocument();
  });

  // WD-2025: 오류 표는 이번 작업 ID 의 이력에서만 읽는다 — 이번 이력에 상세가 없거나 이력에 작업 ID 가 없으면 표가 없다
  const PAST_ERRORS = JSON.stringify({ errors: [{ rowNumber: 9, columnName: 'name', value: '값-9', error: '지난 오류' }] });
  const PAST_FAILED = { ...IMPORT_RECORD, id: 1, status: 'FAILED', errorRows: 1, errorDetails: PAST_ERRORS };
  for (const { name, records } of [
    {
      name: '이번 실패에 오류 상세가 없으면 같은 파일 이름의 지난 실패 오류를 보이지 않는다 (WD-2025)',
      records: [{ ...IMPORT_RECORD, id: 2, jobId: 'job-123', status: 'FAILED' }, { ...PAST_FAILED, jobId: 'job-old' }],
    },
    { name: 'jobId 가 없는 옛 이력의 오류는 이번 것으로 보이지 않는다 (WD-2025)', records: [PAST_FAILED] },
  ]) {
    it(name, async () => {
      const history = captureRequests('GET', '/datasets/1/imports', () => HttpResponse.json(createPageResponse<unknown>(records)));
      const { user, queryClient } = renderDialog({
        handlers: [
          previewOk().handler,
          uploadOk().handler,
          progressHandler({}, 'FAILED', { message: '임포트 실패', errorMessage: '기본 키 중복' }),
          history.handler,
        ],
      });
      const dialog = await toMappingStep(user);
      const before = history.calls.length;
      await startImport(user, dialog);

      expect(await within(dialog).findByText('기본 키 중복')).toBeInTheDocument();
      // 실패 뒤 다시 받은 이력이 화면에 반영된 뒤에 단언한다
      await waitFor(() => {
        expect(history.calls.length).toBeGreaterThan(before);
        expect(queryClient.isFetching()).toBe(0);
      });
      expect(within(dialog).queryByText('지난 오류')).not.toBeInTheDocument();
    });
  }

  it('검증 오류 표는 컬럼을 표시명으로 보이고, 라벨이 없는 예전 이력은 내부명을 보인다 (WD-1983)', async () => {
    const errors = [
      { rowNumber: 3, columnName: 'n', columnLabel: '번호', value: 'x', error: '정수 형식이 아닙니다: x' },
      { rowNumber: 4, columnName: 't', value: 'y', error: '검증 오류 2' },
    ];
    const failed = { ...IMPORT_RECORD, jobId: 'job-123', status: 'FAILED', totalRows: 2, successRows: 0, errorRows: 2, errorDetails: JSON.stringify({ errors }) };
    const { user } = renderDialog({
      handlers: [
        previewOk().handler,
        uploadOk().handler,
        progressHandler({ totalRows: 2, processedRows: 2, successRows: 0, errorRows: 2 }, 'FAILED', { message: '임포트 실패', errorMessage: '검증 오류가 있습니다' }),
        importsList([failed]),
      ],
    });
    const dialog = await toMappingStep(user);
    await startImport(user, dialog);
    expect(await within(dialog).findByRole('cell', { name: '번호' })).toBeInTheDocument();
    expect(within(dialog).queryByRole('cell', { name: 'n' })).not.toBeInTheDocument();
    expect(within(dialog).getByRole('cell', { name: 't' })).toBeInTheDocument();
  });
});

describe('임포트 대화상자 — 오류 분기', () => {
  it('진행 조회가 404 면 재시도 없이 「진행 상황 확인 불가」와 서버 문구를 보인다 (WD-203)', async () => {
    // 진행(SSE)·상태(REST 폴링) 두 경로를 모두 404 로 막고 나간 요청 수를 센다
    const calls: CapturedCall[] = [];
    const notFound = (path: string) => http.get(`${API}/jobs/job-123/${path}`, ({ request }) => {
      calls.push({ url: new URL(request.url), body: undefined });
      return HttpResponse.json({ status: 404, message: '작업을 찾을 수 없습니다. (작업 ID: job-123)' }, { status: 404 });
    });
    const { user } = renderDialog({ handlers: [previewOk().handler, uploadOk().handler, notFound('progress'), notFound('status')] });
    const dialog = await toMappingStep(user);
    await startImport(user, dialog);

    expect(await within(dialog).findByText('진행 상황 확인 불가')).toBeInTheDocument();
    expect(within(dialog).getByText('작업을 찾을 수 없습니다. (작업 ID: job-123)')).toBeInTheDocument();
    // 임포트 자체가 실패했다고 단정하지 않는다 — 실패 문구도, 단계 스텝퍼도 없다
    expect(within(dialog).queryByText('임포트 실패')).not.toBeInTheDocument();
    expect(within(dialog).queryByText('검증', { exact: true })).not.toBeInTheDocument();
    // 재연결 백오프 첫 주기(3초)를 넘겨도 추가 요청이 없어야 한다
    await sleep(3500);
    expect(calls).toHaveLength(1);
  }, 15000);

  it('임포트 API 409 충돌 — 「이미 진행 중인 임포트가 있습니다.」 토스트를 보인다', async () => {
    const up = captureRequests('POST', '/datasets/1/imports', () => HttpResponse.json({ message: 'Import already in progress' }, { status: 409 }));
    const { user } = renderDialog({ handlers: [previewOk().handler, up.handler] });
    const dialog = await toMappingStep(user);
    await startImport(user, dialog);
    expect(await screen.findByText('이미 진행 중인 임포트가 있습니다.')).toBeInTheDocument();
    // 3단계로 넘어가지 않는다
    expect(within(dialog).queryByTestId('import-step3')).not.toBeInTheDocument();
  });

  it('미리보기 400(읽을 수 없는 엑셀) — 서버 한국어 안내가 토스트로 보이고 1단계에 머문다 (WD-204)', async () => {
    const message = '엑셀 파일을 읽을 수 없습니다. 파일이 손상되었거나 엑셀 형식이 아닙니다.';
    const preview = captureRequests('POST', '/datasets/1/imports/preview', () =>
      HttpResponse.json({ status: 400, error: 'Bad Request', message, timestamp: '2024-01-01T00:00:00Z', path: '/api/v1/datasets/1/imports/preview' }, { status: 400 }),
    );
    const { user } = renderDialog({ handlers: [preview.handler] });
    const dialog = await upload(user, new File(['not an excel file'], 'fake.xlsx', { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));

    expect(await screen.findByText(message)).toBeInTheDocument();
    // 1단계 파일 선택 영역(선택한 파일 이름)이 그대로 보이고, 2단계(임포트 버튼)로 넘어가지 않았다
    expect(within(dialog).getByText(/fake\.xlsx/)).toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: '임포트' })).not.toBeInTheDocument();
  });

  it('미리보기 200 빈 본문 — 오류 토스트가 보이고 빈 2단계로 넘어가지 않는다 (WD-204)', async () => {
    const preview = captureRequests('POST', '/datasets/1/imports/preview', () => new HttpResponse('', { status: 200 }));
    const { user } = renderDialog({ handlers: [preview.handler] });
    const dialog = await upload(user, csvFile());

    expect(await screen.findByText('파일 내용을 읽지 못했습니다. 파일을 확인한 뒤 다시 올려 주세요.')).toBeInTheDocument();
    expect(within(dialog).getByText(/fire-incidents-sample\.csv/)).toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: '임포트' })).not.toBeInTheDocument();
  });

  it('검증 결과 errorRows > 0 — 경고 토스트를 보인다', async () => {
    const validate = validateOk({ sampleSize: 2, validRows: 0, errorRows: 2, sampled: true, errors: [{ row: 1, message: '형식 오류' }] });
    const { user } = renderDialog({ handlers: [previewOk().handler, validate.handler] });
    const dialog = await toMappingStep(user);
    await user.click(within(dialog).getByRole('button', { name: '검증' }));
    expect(await screen.findByText(/샘플 2행 중 2개 오류/)).toBeInTheDocument();
  });

  it('WD-205 중복 헤더 파일 — 미리보기 400 사유가 토스트로 보이고 매핑 단계로 가지 않는다', async () => {
    const message = '파일에 같은 이름의 열이 있습니다: region (1·2번째 열). 열 이름을 고친 뒤 다시 올려 주세요.';
    const preview = captureRequests('POST', '/datasets/1/imports/preview', () =>
      HttpResponse.json({ status: 400, error: 'Bad Request', message, errors: null }, { status: 400 }),
    );
    const { user } = renderDialog({ handlers: [preview.handler] });
    const dialog = await upload(user, csvFile('dup-header.csv', 'region,region,cnt\n서울,부산,1\n'));

    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(screen.queryByText('미리보기 로드에 실패했습니다.')).not.toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: '검증' })).not.toBeInTheDocument();
  });
});

describe('임포트 대화상자 — 검증·매핑 차단', () => {
  it('#128 검증 후 validRows === 0 이면 임포트 버튼이 비활성화된다', async () => {
    const header = { ...PREVIEW, sampleRows: [], totalRows: 0 };
    const { user } = renderDialog({ handlers: [previewOk(header).handler, validateOk({ sampleSize: 0, validRows: 0, errorRows: 0, sampled: true, errors: [] }).handler] });
    const dialog = await toMappingStep(user);
    await user.click(within(dialog).getByRole('button', { name: '검증' }));
    // 초점이 여기 있는 채로 잠길 수 있어 disabled 가 아니라 aria-disabled 로 잠근다 (WD-2012)
    await waitFor(() => expect(within(dialog).getByRole('button', { name: '임포트' })).toHaveAttribute('aria-disabled', 'true'));
  });

  it('#128 validRows > 0 이면 임포트 버튼이 활성화된다', async () => {
    const { user } = renderDialog({ handlers: [previewOk().handler, validateOk().handler] });
    const dialog = await toMappingStep(user);
    await user.click(within(dialog).getByRole('button', { name: '검증' }));
    await within(dialog).findByText('검증 성공');
    expect(within(dialog).getByRole('button', { name: '임포트' })).toBeEnabled();
  });

  describe('#653 매핑 0개 차단 — nullable 컬럼만 있는 데이터셋', () => {
    const nullableCols = [createColumn({ id: 1, columnName: 'record_id', displayName: 'record_id', isPrimaryKey: false, isNullable: true })];
    const unmatched = {
      fileHeaders: ['wrong_col1', 'wrong_col2'],
      sampleRows: [{ wrong_col1: 'a', wrong_col2: 'b' }, { wrong_col1: 'c', wrong_col2: 'd' }],
      suggestedMappings: [
        { fileColumn: 'wrong_col1', datasetColumn: null, matchType: 'NONE', confidence: 0 },
        { fileColumn: 'wrong_col2', datasetColumn: null, matchType: 'NONE', confidence: 0 },
      ],
      totalRows: 2,
    };

    it('전부 미매핑이면 검증/임포트 버튼이 비활성화되고 경고가 보이며 검증 요청은 나가지 않는다', async () => {
      const validate = validateOk();
      const { user } = renderDialog({ handlers: [previewOk(unmatched).handler, validate.handler], columns: nullableCols });
      const dialog = await toMappingStep(user);
      expect(within(dialog).getByText('매핑된 컬럼이 없습니다:', { exact: false })).toBeInTheDocument();
      expect(within(dialog).getByRole('button', { name: '검증' })).toBeDisabled();
      expect(within(dialog).getByRole('button', { name: '임포트' })).toBeDisabled();
      await expectNoRequest(validate.calls);
    });

    it('일부 컬럼을 매핑하면 경고가 사라지고 검증·임포트가 정상 동작한다', async () => {
      const { user } = renderDialog({ handlers: [previewOk(unmatched).handler, validateOk().handler], columns: nullableCols });
      const dialog = await toMappingStep(user);
      await chooseOption(user, within(dialog).getByRole('combobox', { name: 'wrong_col1 컬럼을 매핑할 데이터셋 컬럼' }), 'record_id');

      await waitFor(() => expect(within(dialog).queryByText('매핑된 컬럼이 없습니다:', { exact: false })).not.toBeInTheDocument());
      const validateBtn = within(dialog).getByRole('button', { name: '검증' });
      expect(validateBtn).toBeEnabled();
      await user.click(validateBtn);
      await within(dialog).findByText('검증 성공');
      expect(within(dialog).getByRole('button', { name: '임포트' })).toBeEnabled();
    });
  });
});

describe('임포트 대화상자 — 대용량 CSV 미리보기 슬라이스', () => {
  const PREVIEW_MAX_BYTES = 2 * 1024 * 1024;

  /** minBytes 이상이 되도록 유효한 CSV 내용을 만든다 */
  function makeCsv(minBytes: number): string {
    const lines = ['id,name'];
    let bytes = 8;
    for (let i = 0; bytes < minBytes; i++) {
      const line = `${i},row-value-${i}-padding-abcdefghij`;
      lines.push(line);
      bytes += line.length + 1;
    }
    return lines.join('\n') + '\n';
  }

  it('대용량 CSV 는 앞부분만 잘라 partial=true 로 전송된다', async () => {
    const preview = previewOk();
    const { user } = renderDialog({ handlers: [preview.handler] });
    const dialog = await toMappingStep(user, csvFile('large.csv', makeCsv(3 * 1024 * 1024)));

    expect(preview.calls[0].url.search).toContain('partial=true');
    // 전송한 파일은 원본(3MB)보다 작고, 슬라이스 한도(2MB) + 멀티파트 오버헤드 수준이다
    const sent = (preview.calls[0].body as FormData).get('file') as Blob;
    expect(sent.size).toBeGreaterThan(1 * 1024 * 1024);
    expect(sent.size).toBeLessThan(PREVIEW_MAX_BYTES + 64 * 1024);
    expect(within(dialog).getByRole('button', { name: '임포트' })).toBeInTheDocument();
  }, 20000);

  it('소용량 CSV 는 전체가 전송되고 partial 플래그가 없다', async () => {
    const preview = previewOk();
    const content = 'id,name\n1,항목 1\n2,항목 2\n';
    const { user } = renderDialog({ handlers: [preview.handler] });
    await toMappingStep(user, csvFile('small.csv', content));

    expect(preview.calls[0].url.search).not.toContain('partial=true');
    expect(((preview.calls[0].body as FormData).get('file') as Blob).size).toBe(new Blob([content]).size);
  });
});

describe('임포트 대화상자 — 접근성 배선 (#330 #331)', () => {
  it('#331 컬럼 매핑 Select 가 파일 컬럼명을 포함한 접근 가능한 이름을 가진다', async () => {
    const { user } = renderDialog({ handlers: [previewOk().handler] });
    const dialog = await toMappingStep(user);
    expect(within(dialog).getByRole('combobox', { name: 'id 컬럼을 매핑할 데이터셋 컬럼' })).toBeInTheDocument();
    expect(within(dialog).getByRole('combobox', { name: 'name 컬럼을 매핑할 데이터셋 컬럼' })).toBeInTheDocument();
    // 이름 없는 combobox 가 남아 있지 않다(같은 표의 다른 행 누락 방지)
    const unnamed = [...dialog.querySelectorAll('[role=combobox]')].filter((el) => !el.getAttribute('aria-label') && !el.getAttribute('aria-labelledby'));
    expect(unnamed).toHaveLength(0);
  });

  it('WD-964 NOT NULL 컬럼을 고르면 trigger 에는 (필수) 가 없고, 옵션 목록의 그 항목은 (필수) 를 읽는다', async () => {
    const { user } = renderDialog({ handlers: [previewOk().handler] });
    const dialog = await toMappingStep(user);
    const trigger = within(dialog).getByRole('combobox', { name: 'id 컬럼을 매핑할 데이터셋 컬럼' });
    await user.click(trigger);
    const required = await screen.findAllByRole('option', { name: /\(필수\)/ });
    expect(required.length).toBeGreaterThan(0);
    await user.click(required[0]);
    expect(trigger).not.toHaveTextContent('(필수)');
    expect(trigger).toHaveAccessibleName('id 컬럼을 매핑할 데이터셋 컬럼');
  });

  it('#330 검증 진행·결과가 live region 텍스트로 고지된다', async () => {
    const { user } = renderDialog({ handlers: [previewOk().handler, validateOk().handler] });
    const dialog = await toMappingStep(user);
    const status = within(dialog).getByTestId('import-validation-status');
    // live region 은 결과와 함께 생기면 낭독되지 않으므로 검증 전부터 비어 있는 채로 존재해야 한다
    expect(status).toHaveAttribute('aria-live', 'polite');
    expect(status).toHaveTextContent('');
    await user.click(within(dialog).getByRole('button', { name: '검증' }));
    await waitFor(() => expect(status).toHaveTextContent('검증 성공, 유효 2행'));
  });

  it('#330 검증 오류가 발견되면 오류 건수까지 live region 에 실린다', async () => {
    const validate = validateOk({ sampleSize: 2, validRows: 1, errorRows: 1, sampled: true, errors: [{ rowNumber: 2, columnName: 'id', value: 'x', message: '숫자가 아닙니다' }] });
    const { user } = renderDialog({ handlers: [previewOk().handler, validate.handler] });
    const dialog = await toMappingStep(user);
    await user.click(within(dialog).getByRole('button', { name: '검증' }));
    await waitFor(() => expect(within(dialog).getByTestId('import-validation-status')).toHaveTextContent('검증 오류 발견, 유효 1행, 오류 1건'));
  });

  it('WD-1273 매핑 표의 모든 열 머리글이 이름을 가지고 화살표 열은 「매핑 방향」으로 읽힌다', async () => {
    const { user } = renderDialog({ handlers: [previewOk().handler] });
    const dialog = await toMappingStep(user);
    // 샘플 미리보기 등 다른 표와 섞이지 않게 「파일 컬럼」 머리글을 가진 매핑 표로 좁힌다
    const mappingTable = within(dialog).getAllByRole('table').find((t) => within(t).queryByRole('columnheader', { name: '파일 컬럼' }))!;
    const headers = within(mappingTable).getAllByRole('columnheader');
    // 화살표 열처럼 글자 없는 머리글은 스크린리더가 「빈 열 머리글」로 읽으므로 하나도 없어야 한다
    expect(headers.filter((el) => (el.textContent ?? '').replace(/\s/g, '') === '')).toHaveLength(0);
    for (const name of ['파일 컬럼', '매핑 방향', '데이터셋 컬럼', '매칭']) {
      expect(within(mappingTable).getByRole('columnheader', { name })).toBeInTheDocument();
    }
    expect(within(mappingTable).getAllByRole('cell', { name: '에 매핑' }).length).toBeGreaterThan(0);
  });
});

/** 멀티파트 본문의 mappings 필드(JSON)를 읽는다 */
function mappingsOf(call: CapturedCall): { fileColumn: string; datasetColumn: string | null }[] {
  return JSON.parse(String((call.body as FormData).get('mappings')));
}

/** 파일 열과 서버 추천을 시험마다 정하는 한 행짜리 CSV 미리보기 응답 */
function suggestedPreview(suggestedMappings: ImportPreviewResponse['suggestedMappings']): ImportPreviewResponse {
  return {
    fileHeaders: suggestedMappings.map((m) => m.fileColumn),
    sampleRows: [Object.fromEntries(suggestedMappings.map((m, i) => [m.fileColumn, `v${i + 1}`]))],
    suggestedMappings,
    totalRows: 1,
    sheetName: null,
    sheets: null,
  };
}

describe('임포트 대화상자 — 이름 없는 열이 여럿인 파일 (WD-369)', () => {
  const HINT = '이름 없는 열이 여러 개라 그 열들은 가져오지 않습니다. 가져오려면 열 이름을 넣은 뒤 다시 올려 주세요.';
  /** 필수 컬럼이 없는 데이터셋 — 한 열만 매핑해도 검증이 열린다 */
  const cols = [
    createColumn({ id: 1, columnName: 'region', displayName: '지역', isPrimaryKey: false, isNullable: true }),
    createColumn({ id: 2, columnName: 'cnt', displayName: '건수', isPrimaryKey: false, isNullable: true, columnOrder: 1 }),
  ];
  /** 파일 열 이름 그대로의 미리보기(추천 매핑은 모두 미매핑) */
  const blankPreview = (fileHeaders: string[]) =>
    suggestedPreview(fileHeaders.map((h) => ({ fileColumn: h, datasetColumn: null, matchType: 'NONE', confidence: 0 })));

  it('빈 이름 열이 둘이면 그 열들의 선택 상자가 잠기고 안내가 보이며, 이름 있는 열은 매핑할 수 있다', async () => {
    const validate = validateOk();
    const { user } = renderDialog({ handlers: [previewOk(blankPreview(['', '', 'amount'])).handler, validate.handler], columns: cols });
    const dialog = await toMappingStep(user);

    expect(within(dialog).getByText(HINT)).toBeInTheDocument();
    const blank1 = within(dialog).getByRole('combobox', { name: '(이름 없음) 1번째 열 컬럼을 매핑할 데이터셋 컬럼' });
    const blank2 = within(dialog).getByRole('combobox', { name: '(이름 없음) 2번째 열 컬럼을 매핑할 데이터셋 컬럼' });
    expect(blank1).toBeDisabled();
    expect(blank2).toBeDisabled();

    const amount = within(dialog).getByRole('combobox', { name: 'amount 컬럼을 매핑할 데이터셋 컬럼' });
    expect(amount).toBeEnabled();
    await chooseOption(user, amount, '건수');
    expect(amount).toHaveTextContent('건수');
    // 다른 행 매핑이 빈 열 행으로 번지지 않는다
    expect(blank1).toHaveTextContent('매핑 안 함');
    expect(blank2).toHaveTextContent('매핑 안 함');

    // 검증 요청에 빈 이름 열은 미매핑으로만 실린다 — 서버가 400 으로 거절할 매핑을 보내지 않는다
    await user.click(within(dialog).getByRole('button', { name: '검증' }));
    await waitFor(() => expect(validate.calls).toHaveLength(1));
    expect(mappingsOf(validate.calls[0])).toEqual([
      { fileColumn: '', datasetColumn: null },
      { fileColumn: '', datasetColumn: null },
      { fileColumn: 'amount', datasetColumn: 'cnt' },
    ]);

    // 검증 동안의 잠금이 풀려도 원래 잠긴 빈 이름 열은 잠긴 채다 (WD-2012)
    await within(dialog).findByText('검증 성공');
    expect(amount).toBeEnabled();
    expect(blank1).toBeDisabled();
    expect(blank2).toBeDisabled();
  });

  it('서버가 빈 이름 열에 추천 매핑을 줘도 시작은 미매핑이고 검증 요청에도 null 로 실린다', async () => {
    const validate = validateOk();
    const suggested = {
      ...blankPreview(['', '', 'amount']),
      suggestedMappings: [
        { fileColumn: '', datasetColumn: 'region', matchType: 'NORMALIZED' as const, confidence: 0.5 },
        { fileColumn: '', datasetColumn: 'cnt', matchType: 'NORMALIZED' as const, confidence: 0.5 },
        { fileColumn: 'amount', datasetColumn: 'cnt', matchType: 'DISPLAY_NAME' as const, confidence: 0.5 },
      ],
    };
    const { user } = renderDialog({ handlers: [previewOk(suggested).handler, validate.handler], columns: cols });
    const dialog = await toMappingStep(user);
    expect(within(dialog).getByRole('combobox', { name: '(이름 없음) 1번째 열 컬럼을 매핑할 데이터셋 컬럼' })).toHaveTextContent('매핑 안 함');
    expect(within(dialog).getByRole('combobox', { name: '(이름 없음) 2번째 열 컬럼을 매핑할 데이터셋 컬럼' })).toHaveTextContent('매핑 안 함');
    // 추천이 있어도 잠긴 행은 「매핑 안 함」이므로 배지도 「미매핑」이다 (WD-1954)
    for (const nth of [1, 2]) {
      const row = within(dialog).getByRole('row', { name: new RegExp(`^\\(이름 없음\\) ${nth}번째 열 에 매핑`) });
      expect(within(row).getByText('미매핑')).toBeInTheDocument();
    }
    expect(within(dialog).queryByText('유사')).not.toBeInTheDocument();

    await user.click(within(dialog).getByRole('button', { name: '검증' }));
    await waitFor(() => expect(validate.calls).toHaveLength(1));
    expect(mappingsOf(validate.calls[0])).toEqual([
      { fileColumn: '', datasetColumn: null },
      { fileColumn: '', datasetColumn: null },
      { fileColumn: 'amount', datasetColumn: 'cnt' },
    ]);
  });

  it('빈 이름 열이 하나뿐이면 잠기지 않고 매핑할 수 있다', async () => {
    const validate = validateOk();
    const { user } = renderDialog({ handlers: [previewOk(blankPreview(['amount', ''])).handler, validate.handler], columns: cols });
    const dialog = await toMappingStep(user);

    expect(within(dialog).queryByText(HINT)).not.toBeInTheDocument();
    const blank = within(dialog).getByRole('combobox', { name: '(이름 없음) 2번째 열 컬럼을 매핑할 데이터셋 컬럼' });
    expect(blank).toBeEnabled();
    await chooseOption(user, blank, '건수');
    expect(blank).toHaveTextContent('건수');
    // 같은 데이터셋 컬럼은 다른 행 선택지에서 빠진다 — 위치 기준 비교라 빈 이름 행의 선택이 amount 행에 「자기 것」으로 보이지 않는다
    const amount = within(dialog).getByRole('combobox', { name: 'amount 컬럼을 매핑할 데이터셋 컬럼' });
    expect(amount).toHaveTextContent('매핑 안 함');
    await user.click(amount);
    expect(await screen.findByRole('option', { name: '지역' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: '건수' })).not.toBeInTheDocument();
    await user.keyboard('{Escape}');

    await user.click(within(dialog).getByRole('button', { name: '검증' }));
    await waitFor(() => expect(validate.calls).toHaveLength(1));
    expect(mappingsOf(validate.calls[0])).toEqual([
      { fileColumn: 'amount', datasetColumn: null },
      { fileColumn: '', datasetColumn: 'cnt' },
    ]);
  });
});

describe('임포트 대화상자 — 「매칭」 배지는 지금 고른 상태 (WD-1954)', () => {
  const cols = [
    createColumn({ id: 1, columnName: 'region', displayName: '권역', isPrimaryKey: false, isNullable: true }),
    createColumn({ id: 2, columnName: 'cnt', displayName: '건수', isPrimaryKey: false, isNullable: true, columnOrder: 1 }),
  ];

  it('추천이 없던 열을 직접 고르면 「직접 선택」이 되고 다른 행은 그대로다', async () => {
    const preview = suggestedPreview([
      { fileColumn: '지역', datasetColumn: null, matchType: 'NONE', confidence: 0 },
      { fileColumn: '수량', datasetColumn: null, matchType: 'NONE', confidence: 0 },
    ]);
    const { user } = renderDialog({ handlers: [previewOk(preview).handler], columns: cols });
    const dialog = await toMappingStep(user);
    await chooseOption(user, within(dialog).getByRole('combobox', { name: '지역 컬럼을 매핑할 데이터셋 컬럼' }), '권역');

    const picked = within(dialog).getByRole('row', { name: /^지역/ });
    expect(within(picked).getByText('직접 선택')).toBeInTheDocument();
    expect(within(picked).queryByText('미매핑')).not.toBeInTheDocument();
    expect(within(within(dialog).getByRole('row', { name: /^수량/ })).getByText('미매핑')).toBeInTheDocument();
  });

  it('자동 매핑된 열을 「매핑 안 함」으로 바꾸면 「미매핑」이 되고, 추천 컬럼을 다시 고르면 추천 배지로 돌아온다', async () => {
    const preview = suggestedPreview([{ fileColumn: 'region', datasetColumn: 'region', matchType: 'EXACT', confidence: 1 }]);
    const { user } = renderDialog({ handlers: [previewOk(preview).handler], columns: cols });
    const dialog = await toMappingStep(user);
    const select = within(dialog).getByRole('combobox', { name: 'region 컬럼을 매핑할 데이터셋 컬럼' });
    const row = within(dialog).getByRole('row', { name: /^region/ });
    expect(within(row).getByText('정확 일치')).toBeInTheDocument();

    for (const [option, badge] of [['매핑 안 함', '미매핑'], ['건수', '직접 선택'], ['권역', '정확 일치']]) {
      await chooseOption(user, select, option);
      expect(within(row).getByText(badge)).toBeInTheDocument();
    }
  });
});

describe('임포트 대화상자 — 엑셀 시트 선택 (WD-253)', () => {
  /** 숨김 시트가 앞에 있는 통합 문서 — 서버 기본 선택은 두 번째 「데이터」 시트 */
  const MULTI: ImportSheetInfo[] = [{ name: '숨김시트', hidden: true }, { name: '데이터', hidden: false }];

  /** 엑셀 미리보기 응답 — 시트마다 다른 파일 컬럼을 돌려준다 */
  function excelPreview(sheetName: string, sheets: ImportSheetInfo[], headers = ['id', 'name']): ImportPreviewResponse {
    return {
      fileHeaders: headers,
      sampleRows: [Object.fromEntries(headers.map((h) => [h, `${sheetName}-${h}`]))],
      suggestedMappings: headers.map((h) => {
        const hit = h === 'id' || h === 'name';
        return { fileColumn: h, datasetColumn: hit ? h : null, matchType: hit ? 'EXACT' : 'NONE', confidence: hit ? 1.0 : 0 } as const;
      }),
      totalRows: 1,
      sheetName,
      sheets,
    };
  }

  /** 요청의 sheetName 필드 — 없으면 null */
  const sheetOf = (call: CapturedCall) => ((call.body as FormData).get('sheetName') as string | null) ?? null;

  /** 요청한 시트에 따라 다른 응답을 주는 미리보기 핸들러 — 기본은 숨김시트만 memo 컬럼이 있는 다중 시트 */
  function sheetPreview(respond: (sheet: string | null) => { status?: number; body: unknown } = (s) => ({ body: s === '숨김시트' ? excelPreview('숨김시트', MULTI, ['id', 'name', 'memo']) : excelPreview('데이터', MULTI) }), gate?: { promise: Promise<void> }) {
    const calls: CapturedCall[] = [];
    const handler = http.post(`${DS}/imports/preview`, async ({ request }) => {
      const form = await request.clone().formData();
      const call = { url: new URL(request.url), body: form };
      calls.push(call);
      const r = respond(sheetOf(call));
      if (gate && sheetOf(call) === '숨김시트') await gate.promise;
      return HttpResponse.json(r.body as Record<string, unknown>, { status: r.status ?? 200 });
    });
    return { handler, calls };
  }

  it('시트가 여럿이면 선택 상자에 서버가 고른 시트가 선택되고 숨김 시트는 (숨김)으로 표시된다', async () => {
    const preview = sheetPreview();
    const { user } = renderDialog({ handlers: [preview.handler] });
    const dialog = await toMappingStep(user, xlsxFile());
    // 처음 올릴 때는 시트를 지정하지 않는다 — 서버 기본(첫 번째 보이는 시트)에 맡긴다
    expect(preview.calls.map(sheetOf)).toEqual([null]);

    const select = within(dialog).getByRole('combobox', { name: '가져올 시트' });
    expect(select).toHaveTextContent('데이터');
    await user.click(select);
    expect(await screen.findByRole('option', { name: '숨김시트 (숨김)' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: '데이터' })).toBeInTheDocument();
  });

  it('다른 시트를 고르면 sheetName 필드로 미리보기를 다시 받고 매핑·샘플이 새 시트 내용으로 바뀐다', async () => {
    const preview = sheetPreview();
    const { user } = renderDialog({ handlers: [preview.handler, validateOk().handler] });
    const dialog = await toMappingStep(user, xlsxFile());
    expect(within(dialog).getByRole('combobox', { name: 'id 컬럼을 매핑할 데이터셋 컬럼' })).toBeInTheDocument();
    expect(within(dialog).queryByRole('combobox', { name: 'memo 컬럼을 매핑할 데이터셋 컬럼' })).not.toBeInTheDocument();

    // 검증 결과는 시트를 바꾸면 지워져야 한다 — 먼저 검증해 결과를 띄워 둔다
    await user.click(within(dialog).getByRole('button', { name: '검증' }));
    expect(await within(dialog).findByText(/샘플 2행 검사 결과/)).toBeInTheDocument();

    const select = within(dialog).getByRole('combobox', { name: '가져올 시트' });
    await chooseOption(user, select, '숨김시트 (숨김)');
    await waitFor(() => expect(preview.calls).toHaveLength(2));
    expect(preview.calls.map(sheetOf)).toEqual([null, '숨김시트']);
    await waitFor(() => expect(select).toHaveTextContent('숨김시트 (숨김)'));
    expect(await within(dialog).findByRole('combobox', { name: 'memo 컬럼을 매핑할 데이터셋 컬럼' })).toBeInTheDocument();
    expect(within(dialog).getByText('숨김시트-memo')).toBeInTheDocument();
    expect(within(dialog).queryByText(/샘플 2행 검사 결과/)).not.toBeInTheDocument();
  });

  it('시트를 바꾸면 앞 시트에서 바꾼 매핑의 배지가 남지 않는다', async () => {
    const preview = sheetPreview();
    const { user } = renderDialog({ handlers: [preview.handler] });
    const dialog = await toMappingStep(user, xlsxFile());
    await chooseOption(user, within(dialog).getByRole('combobox', { name: 'name 컬럼을 매핑할 데이터셋 컬럼' }), '매핑 안 함');
    expect(within(within(dialog).getByRole('row', { name: /^name/ })).getByText('미매핑')).toBeInTheDocument();

    const select = within(dialog).getByRole('combobox', { name: '가져올 시트' });
    await chooseOption(user, select, '숨김시트 (숨김)');
    await waitFor(() => expect(select).toHaveTextContent('숨김시트 (숨김)'));
    // 새 시트의 추천으로 배지가 다시 시작한다 (WD-1954)
    const row = within(dialog).getByRole('row', { name: /^name/ });
    expect(within(row).getByText('정확 일치')).toBeInTheDocument();
    expect(within(row).queryByText('미매핑')).not.toBeInTheDocument();
  });

  it('시트 재미리보기가 실패하면 서버 문구를 보이고 이전 시트가 선택된 채 남는다', async () => {
    const message = '시트를 읽을 수 없습니다: 숨김시트';
    const preview = sheetPreview((s) => s === '숨김시트'
      ? { status: 400, body: { status: 400, error: 'Bad Request', message, errors: null } }
      : { body: excelPreview('데이터', MULTI) });
    const { user } = renderDialog({ handlers: [preview.handler] });
    const dialog = await toMappingStep(user, xlsxFile());
    const select = within(dialog).getByRole('combobox', { name: '가져올 시트' });
    await chooseOption(user, select, '숨김시트 (숨김)');

    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(select).toHaveTextContent('데이터');
    expect(within(dialog).queryByRole('combobox', { name: 'memo 컬럼을 매핑할 데이터셋 컬럼' })).not.toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: '임포트' })).toBeInTheDocument();
  });

  it('검증·임포트 요청에 마지막으로 고른 시트가 sheetName 필드로 실린다', async () => {
    const preview = sheetPreview();
    const validate = validateOk();
    const up = uploadOk();
    const { user } = renderDialog({ handlers: [preview.handler, validate.handler, up.handler, progressHandler()] });
    const dialog = await toMappingStep(user, xlsxFile());
    const select = within(dialog).getByRole('combobox', { name: '가져올 시트' });
    await chooseOption(user, select, '숨김시트 (숨김)');
    await waitFor(() => expect(select).toHaveTextContent('숨김시트 (숨김)'));

    await user.click(within(dialog).getByRole('button', { name: '검증' }));
    expect(await within(dialog).findByText(/샘플 2행 검사 결과/)).toBeInTheDocument();
    expect(validate.calls.map(sheetOf)).toEqual(['숨김시트']);

    await startImport(user, dialog);
    expect(await within(dialog).findByText('임포트 완료')).toBeInTheDocument();
    expect(up.calls.map(sheetOf)).toEqual(['숨김시트']);
  });

  it('시트를 바꿔 미리보기를 다시 받는 동안 매핑 선택과 검증·임포트 버튼이 비활성화된다', async () => {
    // 「숨김시트」 응답을 시험이 풀어 줄 때까지 붙잡아 재미리보기 진행 중 상태를 본다
    const gate = createGate();
    const preview = sheetPreview(undefined, gate);
    const { user } = renderDialog({ handlers: [preview.handler] });
    const dialog = await toMappingStep(user, xlsxFile());
    const validateBtn = within(dialog).getByRole('button', { name: '검증' });
    const importBtn = within(dialog).getByRole('button', { name: '임포트' });
    expect(validateBtn).toBeEnabled();
    expect(importBtn).toBeEnabled();

    const select = within(dialog).getByRole('combobox', { name: '가져올 시트' });
    await chooseOption(user, select, '숨김시트 (숨김)');
    // 재미리보기 중: 바뀌기 전 시트·매핑으로 검증·임포트하지 못하게 막는다
    await waitFor(() => expect(validateBtn).toBeDisabled());
    expect(importBtn).toBeDisabled();
    // 매핑도 잠근다 — 지금 고친 값은 응답이 오면 새 시트의 추천 매핑으로 사라진다 (WD-2012 리뷰 후속)
    const mapping = within(dialog).getByRole('combobox', { name: 'id 컬럼을 매핑할 데이터셋 컬럼' });
    expect(mapping).toBeDisabled();

    gate.release();
    await waitFor(() => expect(select).toHaveTextContent('숨김시트 (숨김)'));
    await waitFor(() => expect(validateBtn).toBeEnabled());
    expect(importBtn).toBeEnabled();
    expect(mapping).toBeEnabled();
  });

  it('검증 중에는 시트 선택 상자를 잠가 이전 시트의 검증 결과가 새 시트 화면에 섞이지 않게 한다', async () => {
    const preview = sheetPreview();
    const gate = createGate();
    const validate = captureRequests('POST', '/datasets/1/imports/validate', async () => {
      await gate.promise;
      return HttpResponse.json(VALIDATE_OK);
    });
    const { user } = renderDialog({ handlers: [preview.handler, validate.handler] });
    const dialog = await toMappingStep(user, xlsxFile());
    const select = within(dialog).getByRole('combobox', { name: '가져올 시트' });
    expect(select).toBeEnabled();
    await user.click(within(dialog).getByRole('button', { name: '검증' }));
    await waitFor(() => expect(validate.calls).toHaveLength(1));

    // 검증 중: 시트를 바꿀 수 없다
    expect(select).toBeDisabled();

    // 검증이 끝나면 다시 고를 수 있고, 결과는 그대로 「데이터」 시트 화면에 보인다
    gate.release();
    await waitFor(() => expect(select).toBeEnabled());
    expect(select).toHaveTextContent('데이터');
    expect(await within(dialog).findByText(/샘플 2행 검사 결과/)).toBeInTheDocument();
  });

  it('임포트를 올리는 동안 시트·매핑·모드를 잠그고, 실패하면 고른 값 그대로 풀린다 (WD-2012)', async () => {
    const gate = createGate();
    const up = captureRequests('POST', '/datasets/1/imports', async () => {
      await gate.promise;
      return HttpResponse.json({ status: 500, error: 'Internal Server Error', message: '임포트를 시작하지 못했습니다', errors: null }, { status: 500 });
    });
    // 기본 키가 없는 데이터셋 — 원래 막힌 「업서트」가 실패 뒤 잠금을 풀 때 함께 열리지 않는지도 본다
    const columns = DATASET.columns.map((c) => ({ ...c, isPrimaryKey: false }));
    const { user } = renderDialog({ handlers: [sheetPreview().handler, up.handler], columns });
    const dialog = await toMappingStep(user, xlsxFile());
    const sheet = within(dialog).getByRole('combobox', { name: '가져올 시트' });
    const mapping = within(dialog).getByRole('combobox', { name: 'id 컬럼을 매핑할 데이터셋 컬럼' });
    const append = within(dialog).getByRole('radio', { name: '추가 (Append)' });
    const upsert = within(dialog).getByRole('radio', { name: '업서트 (Upsert)' });
    const replace = within(dialog).getByRole('radio', { name: '교체 (Replace)' });
    const mappedText = mapping.textContent;
    await user.click(replace);
    await startImport(user, dialog);
    await waitFor(() => expect(up.calls).toHaveLength(1));

    // 올리는 중: 이미 보낸 요청과 화면이 어긋나지 않게 아무것도 바꿀 수 없다
    for (const control of [sheet, mapping, append, upsert, replace]) expect(control).toBeDisabled();

    gate.release();
    expect(await screen.findByText('임포트를 시작하지 못했습니다')).toBeInTheDocument();
    await waitFor(() => expect(sheet).toBeEnabled());
    expect(mapping).toBeEnabled();
    expect(append).toBeEnabled();
    expect(replace).toBeEnabled();
    expect(upsert).toBeDisabled();
    expect(sheet).toHaveTextContent('데이터');
    expect(mapping.textContent).toBe(mappedText);
    expect(mapping).toHaveTextContent('ID');
    expect(replace).toBeChecked();
  });

  it('임포트를 올리는 동안 「검증」을 눌러도 요청이 나가지 않고, 실패하면 다시 검증할 수 있다 (WD-2012 리뷰 후속)', async () => {
    const gate = createGate();
    const up = captureRequests('POST', '/datasets/1/imports', async () => {
      await gate.promise;
      return HttpResponse.json({ status: 500, error: 'Internal Server Error', message: '임포트를 시작하지 못했습니다', errors: null }, { status: 500 });
    });
    const validate = validateOk();
    const { user } = renderDialog({ handlers: [sheetPreview().handler, up.handler, validate.handler] });
    const dialog = await toMappingStep(user, xlsxFile());
    const validateBtn = within(dialog).getByRole('button', { name: '검증' });
    await startImport(user, dialog);
    await waitFor(() => expect(up.calls).toHaveLength(1));

    // 초점이 있는 채로 잠길 수 있어 disabled 가 아니라 aria-disabled 로 잠근다
    expect(validateBtn).toHaveAttribute('aria-disabled', 'true');
    expect(validateBtn).toBeEnabled();
    await user.click(validateBtn);
    await expectNoRequest(validate.calls);

    gate.release();
    await waitFor(() => expect(validateBtn).not.toHaveAttribute('aria-disabled'));
    await user.click(validateBtn);
    expect(await within(dialog).findByText(/샘플 2행 검사 결과/)).toBeInTheDocument();
    expect(validate.calls).toHaveLength(1);
  });

  it('검증 중에는 매핑 선택을 잠가 옛 매핑의 결과가 고친 매핑의 결과로 보이지 않게 한다 (WD-2012)', async () => {
    const gate = createGate();
    const validate = captureRequests('POST', '/datasets/1/imports/validate', async () => {
      await gate.promise;
      return HttpResponse.json(VALIDATE_OK);
    });
    const { user } = renderDialog({ handlers: [sheetPreview().handler, validate.handler] });
    const dialog = await toMappingStep(user, xlsxFile());
    const mapping = within(dialog).getByRole('combobox', { name: 'id 컬럼을 매핑할 데이터셋 컬럼' });
    await user.click(within(dialog).getByRole('button', { name: '검증' }));
    await waitFor(() => expect(validate.calls).toHaveLength(1));

    expect(mapping).toBeDisabled();
    // 임포트 모드는 검증 결과에 영향이 없어 잠그지 않는다
    for (const radio of within(dialog).getAllByRole('radio')) expect(radio).toBeEnabled();

    gate.release();
    await waitFor(() => expect(mapping).toBeEnabled());
    expect(await within(dialog).findByText(/샘플 2행 검사 결과/)).toBeInTheDocument();
  });

  it('시트가 하나면 선택 상자 없이 「가져올 시트: Sheet1」 한 줄만 보인다', async () => {
    const preview = sheetPreview(() => ({ body: excelPreview('Sheet1', [{ name: 'Sheet1', hidden: false }]) }));
    const { user } = renderDialog({ handlers: [preview.handler] });
    const dialog = await toMappingStep(user, xlsxFile());
    expect(within(dialog).getByText('가져올 시트: Sheet1')).toBeInTheDocument();
    expect(within(dialog).queryByRole('combobox', { name: '가져올 시트' })).not.toBeInTheDocument();
  });

  it('CSV(시트 정보 없음)는 시트 표시가 없고 임포트 요청에 sheetName 필드가 없다', async () => {
    const up = uploadOk();
    const { user } = renderDialog({ handlers: [previewOk({ ...PREVIEW, sheetName: null, sheets: null }).handler, up.handler, progressHandler()] });
    const dialog = await toMappingStep(user);
    expect(within(dialog).queryByText(/가져올 시트/)).not.toBeInTheDocument();

    await startImport(user, dialog);
    expect(await within(dialog).findByText('임포트 완료')).toBeInTheDocument();
    expect(up.calls.map(sheetOf)).toEqual([null]);
    expect((up.calls[0].body as FormData).has('sheetName')).toBe(false);
  });

  describe('빈 시트·빈 엑셀 (WD-1995)', () => {
    /** 머리글도 행도 없는 시트의 미리보기 (WD-1995) */
    const emptySheet = (sheetName: string, sheets: ImportSheetInfo[]): ImportPreviewResponse => ({
      ...excelPreview(sheetName, sheets, []),
      sampleRows: [],
      totalRows: 0,
    });
    const SHEET_TITLE = '이 시트에서 가져올 데이터를 찾지 못했습니다';
    const SHEET_BODY = '시트나 그 첫 행이 비어 있습니다. 다른 시트를 고르거나, 창을 닫고 첫 행에 열 이름이 있는 파일을 올려 주세요.';

    it('시트가 1장뿐인 빈 엑셀은 1단계에 머물고 파일 배너를 보인다', async () => {
      const preview = sheetPreview(() => ({ body: emptySheet('Sheet1', [{ name: 'Sheet1', hidden: false }]) }));
      const { user } = renderDialog({ handlers: [preview.handler] });
      const dialog = await upload(user, xlsxFile());

      expect(await within(dialog).findByText('가져올 데이터를 찾지 못했습니다')).toBeInTheDocument();
      expect(within(dialog).queryByRole('heading', { name: '컬럼 매핑' })).not.toBeInTheDocument();
      expect(dialog.querySelector('input[type="file"]')).not.toBeNull();
    });

    it('첫 시트가 비었으면 시트 선택 상자와 배너만 보이고, 내용 있는 시트를 고르면 매핑이 나온다', async () => {
      const preview = sheetPreview((s) => ({ body: s === '숨김시트' ? excelPreview('숨김시트', MULTI) : emptySheet('데이터', MULTI) }));
      const { user } = renderDialog({ handlers: [preview.handler] });
      const dialog = await upload(user, xlsxFile());

      expect(await within(dialog).findByText(SHEET_TITLE)).toBeInTheDocument();
      expect(within(dialog).getByText(SHEET_BODY)).toBeInTheDocument();
      const select = within(dialog).getByRole('combobox', { name: '가져올 시트' });
      expect(within(dialog).queryByRole('heading', { name: '컬럼 매핑' })).not.toBeInTheDocument();
      expect(within(dialog).queryByText('샘플 데이터 (상위 5행)')).not.toBeInTheDocument();
      expect(within(dialog).queryByRole('button', { name: '검증' })).not.toBeInTheDocument();
      expect(within(dialog).getByRole('button', { name: '임포트' })).toBeDisabled();

      await chooseOption(user, select, '숨김시트 (숨김)');
      expect(await within(dialog).findByRole('heading', { name: '컬럼 매핑' })).toBeInTheDocument();
      expect(within(dialog).queryByText(SHEET_TITLE)).not.toBeInTheDocument();
      await waitFor(() => expect(within(dialog).getByRole('button', { name: '임포트' })).toBeEnabled());
    });

    it('첫 행이 빈 칸 여러 개인 시트는 아래에 내용이 있어도 시트 선택 상자와 배너만 보인다', async () => {
      const preview = sheetPreview(() => ({ body: excelPreview('데이터', MULTI, ['', '', '']) }));
      const { user } = renderDialog({ handlers: [preview.handler] });
      const dialog = await upload(user, xlsxFile());

      expect(await within(dialog).findByText(SHEET_TITLE)).toBeInTheDocument();
      expect(within(dialog).getByRole('combobox', { name: '가져올 시트' })).toHaveTextContent('데이터');
      expect(within(dialog).queryByRole('heading', { name: '컬럼 매핑' })).not.toBeInTheDocument();
    });

    it('내용 있는 시트에서 빈 시트로 바꾸면 배너가 보이고 선택 상자는 빈 시트 이름을 보인다', async () => {
      const preview = sheetPreview((s) => ({ body: s === '숨김시트' ? emptySheet('숨김시트', MULTI) : excelPreview('데이터', MULTI) }));
      const { user } = renderDialog({ handlers: [preview.handler] });
      const dialog = await toMappingStep(user, xlsxFile());
      const select = within(dialog).getByRole('combobox', { name: '가져올 시트' });
      await chooseOption(user, select, '숨김시트 (숨김)');

      expect(await within(dialog).findByText(SHEET_TITLE)).toBeInTheDocument();
      expect(select).toHaveTextContent('숨김시트 (숨김)');
      expect(within(dialog).queryByRole('heading', { name: '컬럼 매핑' })).not.toBeInTheDocument();
      expect(within(dialog).getByRole('button', { name: '임포트' })).toBeDisabled();
    });
  });
});

describe('임포트 대화상자 — 빈 파일 (WD-1995)', () => {
  const TITLE = '가져올 데이터를 찾지 못했습니다';
  const BODY = '파일이나 그 첫 행이 비어 있습니다. 첫 행에 열 이름이 있는 다른 파일을 골라 주세요.';

  /** 0바이트 파일의 미리보기 (WD-1995) */
  const EMPTY: ImportPreviewResponse = {
    fileHeaders: [],
    sampleRows: [],
    suggestedMappings: [],
    totalRows: 0,
    sheetName: null,
    sheets: null,
  };

  /** 첫 요청은 빈 미리보기, 다음 요청부터는 주어진 응답을 준다 (WD-1995) */
  function emptyThen(next: () => Response) {
    let count = 0;
    return captureRequests('POST', '/datasets/1/imports/preview', () => (count++ === 0 ? HttpResponse.json({ ...EMPTY }) : next()));
  }

  it.each([
    { name: '0바이트', body: EMPTY },
    {
      name: '빈 줄뿐',
      body: { ...EMPTY, fileHeaders: [''], suggestedMappings: [{ fileColumn: '', datasetColumn: null, matchType: 'NONE', confidence: 0 }] },
    },
    {
      name: '첫 행이 빈 칸 여러 개이고 아래에 내용이 있는',
      body: {
        ...EMPTY,
        fileHeaders: ['', '', ''],
        sampleRows: [{ '': '다' }],
        suggestedMappings: ['', '', ''].map((fileColumn) => ({ fileColumn, datasetColumn: null, matchType: 'NONE', confidence: 0 })),
        totalRows: 1,
      },
    },
  ])('$name 파일은 1단계에 머물며 까닭을 알린다', async ({ body }) => {
    const { user } = renderDialog({ handlers: [previewOk(body).handler] });
    const dialog = await upload(user, csvFile('empty.csv', ''));

    expect(await within(dialog).findByText(TITLE)).toBeInTheDocument();
    expect(within(dialog).getByText(BODY)).toBeInTheDocument();
    expect(within(dialog).queryByRole('heading', { name: '컬럼 매핑' })).not.toBeInTheDocument();
    expect(dialog.querySelector('input[type="file"]')).not.toBeNull();
    expect(within(dialog).queryByText(/매핑된 컬럼이 없습니다/)).not.toBeInTheDocument();
  });

  it('빈 파일 뒤에 정상 파일을 올리면 배너 없이 매핑 단계로 간다', async () => {
    const preview = emptyThen(() => HttpResponse.json(PREVIEW));
    const { user } = renderDialog({ handlers: [preview.handler] });
    const dialog = await upload(user, csvFile('empty.csv', ''));
    await within(dialog).findByText(TITLE);

    await toMappingStep(user);
    expect(within(dialog).queryByText(TITLE)).not.toBeInTheDocument();
  });

  it('빈 파일 뒤 미리보기가 400 이면 서버 문구 토스트만 보이고 배너는 사라진다', async () => {
    const message = '엑셀 파일을 읽을 수 없습니다.';
    const preview = emptyThen(() => HttpResponse.json({ status: 400, error: 'Bad Request', message, errors: null }, { status: 400 }));
    const { user } = renderDialog({ handlers: [preview.handler] });
    const dialog = await upload(user, csvFile('empty.csv', ''));
    await within(dialog).findByText(TITLE);

    await upload(user, xlsxFile());
    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(within(dialog).queryByText(TITLE)).not.toBeInTheDocument();
  });

  it('창을 닫았다 다시 열면 배너가 없다', async () => {
    /** 닫기·다시 열기를 시험이 조작할 수 있게 open 을 쥔 껍데기 (WD-1995) */
    function Harness() {
      const [open, setOpen] = useState(true);
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>다시 열기</button>
          <ImportMappingDialog open={open} onOpenChange={setOpen} datasetId={1} datasetName="판매" datasetColumns={DATASET.columns} />
        </>
      );
    }
    const { user } = renderScreen(<Harness />, { handlers: [previewOk(EMPTY).handler, importsList()] });
    const dialog = await upload(user, csvFile('empty.csv', ''));
    await within(dialog).findByText(TITLE);

    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await user.click(screen.getByRole('button', { name: '다시 열기' }));

    const reopened = await screen.findByRole('dialog');
    expect(within(reopened).queryByText(TITLE)).not.toBeInTheDocument();
  });

  it.each([
    { name: '머리글만 있는 파일', headers: ['id', 'name'], rows: [] as Record<string, string>[] },
    { name: '이름 없는 열 하나에 행이 있는 파일', headers: [''], rows: [{ '': 'x' }] as Record<string, string>[] },
    { name: '이름 없는 열이 여럿이어도 이름 있는 열이 있는 파일', headers: ['', '', 'nm'], rows: [{ '': 'x', nm: 'y' }] as Record<string, string>[] },
  ])('$name은 빈 파일이 아니다', async ({ headers, rows }) => {
    const body: ImportPreviewResponse = {
      ...EMPTY,
      fileHeaders: headers,
      sampleRows: rows,
      suggestedMappings: headers.map((h) => ({ fileColumn: h, datasetColumn: null, matchType: 'NONE', confidence: 0 })),
      totalRows: rows.length,
    };
    const { user } = renderDialog({ handlers: [previewOk(body).handler] });
    const dialog = await toMappingStep(user);
    expect(within(dialog).queryByText(TITLE)).not.toBeInTheDocument();
  });
});
