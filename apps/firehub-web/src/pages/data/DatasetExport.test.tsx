/**
 * 데이터 내보내기 화면 시험 (WD-1436 기타 탭) — 데이터 탭의 내보내기 버튼·ExportDialog·목록 행 내보내기 아이콘.
 *  - dataset-export.spec.ts: 동기 500 오류 토스트(다이얼로그 유지), 비동기 작업 실패 사유 토스트(WD-157), 요청 중 버튼 잠금·한 번만 시작(WD-1343),
 *    요청 실패 뒤 재시도(payload 가 사용자의 포맷·컬럼 선택을 따름). 남긴 것: 성공해 다이얼로그가 닫히는 대표 흐름(@wiring),
 *    비동기 완료 뒤 실제 파일 내려받기(@platform), 한국 시간 새벽 파일 이름 날짜(@platform).
 *  - dataset-export-policy.spec.ts: exportAllowed=true 면 다이얼로그가 열리고 추정 API 를 부름, false·없음·null 이면 비활성(fail-closed), 선택 행 CSV 내보내기·목록 행 아이콘 숨김.
 *    남긴 것: 비활성 버튼 사유 툴팁(호버, @input), 전체 선택 버튼 높이 32px(@layout), FILE 오브젝트 3건은 DatasetObjectsTab.test.tsx 로 갔다.
 *  - dataset-export-column-selection.spec.ts (a)~(h): 선택 해제·0개 유지·부분 선택 payload·GeoJSON 지오메트리 필수·컬럼 없는 데이터셋. (i) 알림 영역 높이는 @layout 으로 남김.
 * ExportDialog 재오픈 초기화는 components/ExportDialog.test.tsx 가 맡는다(그 파일은 체크박스·API 를 가짜로 바꿔 쓰므로 이 시험과 분리).
 * 내려받기는 happy-dom 에 없으므로 URL.createObjectURL 과 앵커 클릭을 가짜로 바꿔 「앱이 정한 파일 이름」만 본다 — 실제 저장은 E2E @platform 이 본다.
 */
import { act, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse, type RequestHandler } from 'msw';
import { toast } from 'sonner';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createColumn, createDataset, createDatasetDetail } from '../../../e2e/factories/dataset.factory';
import { createPageResponse } from '../../../e2e/fixtures/api-mock';
import { createGate } from '../admin/adminShared.test-helpers';
import { API,captureRequests, expectNoRequest, listCapture, renderDatasetList, renderDataTabScreen, stubVirtualizerSize } from './dataTest.test-helpers';

const HINT = '컬럼을 1개 이상 선택하세요';

const columns = [
  createColumn({ id: 1, columnName: 'id', displayName: 'ID', dataType: 'INTEGER', isPrimaryKey: true }),
  createColumn({ id: 2, columnName: 'name', displayName: '이름', dataType: 'TEXT', isPrimaryKey: false, columnOrder: 1 }),
];
const rows = [
  { _id: 1, id: 1, name: 'Alice' },
  { _id: 2, id: 2, name: 'Bob' },
];
const estimate = {
  rowCount: 5,
  async: false,
  hasGeometryColumn: false,
  columns: [
    { columnName: 'id', displayName: 'ID', isGeometry: false },
    { columnName: 'name', displayName: '이름', isGeometry: false },
  ],
};

let restoreVirtualizer: (() => void) | undefined;
let downloads: string[] = [];
const realCreate = URL.createObjectURL;
const realRevoke = URL.revokeObjectURL;

beforeEach(() => {
  // 내려받기 가짜 — downloadBlob 이 만든 앵커의 download(파일 이름)만 모은다
  downloads = [];
  URL.createObjectURL = vi.fn(() => 'blob:test');
  URL.revokeObjectURL = vi.fn();
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    downloads.push(this.download);
  });
});

afterEach(() => {
  restoreVirtualizer?.();
  restoreVirtualizer = undefined;
  URL.createObjectURL = realCreate;
  URL.revokeObjectURL = realRevoke;
  vi.restoreAllMocks();
  toast.dismiss();
});

/** 데이터 탭을 올리고 내보내기 다이얼로그를 연다 — exportAllowed·추정 응답·내보내기 응답을 시험이 정한다 */
async function openExport(opts: { exportAllowed?: boolean | null; est?: Record<string, unknown>; handlers?: RequestHandler[] } = {}) {
  const detail = createDatasetDetail({
    id: 1,
    rowCount: 5,
    columns,
    ...(opts.exportAllowed === undefined ? {} : { exportAllowed: opts.exportAllowed as boolean }),
  });
  const view = renderDataTabScreen(detail, rows, {
    handlers: [http.get(API + '/datasets/1/export/estimate', () => HttpResponse.json(opts.est ?? estimate)), ...(opts.handlers ?? [])],
  });
  await view.user.click(await screen.findByRole('button', { name: '내보내기' }));
  const dialog = await screen.findByRole('dialog');
  return { ...view, dialog };
}

/** 다이얼로그의 「내보내기」 실행 버튼 — 이름이 같은 툴바 버튼과 섞이지 않게 다이얼로그 안에서 찾는다 */
const runButton = (dialog: HTMLElement) => within(dialog).getByRole('button', { name: /^내보내(기|는 중\.\.\.)$/ });

describe('내보내기 다이얼로그 — 요청 결과', () => {
  it('내보내기 500 에러 시 에러 토스트가 표시되고 다이얼로그는 열려 있다', async () => {
    const post = captureRequests('post', '/datasets/1/export', () =>
      HttpResponse.json({ message: 'cannot execute INSERT in a read-only transaction' }, { status: 500 }),
    );
    const { user, dialog } = await openExport({ handlers: [post.handler] });
    expect(await within(dialog).findByRole('heading', { name: '데이터 내보내기' })).toBeInTheDocument();
    await user.click(await within(dialog).findByRole('button', { name: '내보내기' }));

    // 서버 에러 메시지 또는 폴백 메시지 중 하나가 표시된다
    expect(await screen.findByText(/cannot execute INSERT|내보내기에 실패했습니다/)).toBeInTheDocument();
    expect(post.calls).toHaveLength(1);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('비동기 내보내기: 서버 작업이 실패하면 진행 토스트가 실패 사유로 바뀐다 (WD-157)', async () => {
    const { user, dialog } = await openExport({
      est: { ...estimate, async: true },
      handlers: [
        http.post(API + '/datasets/1/export', () => HttpResponse.json({ jobId: 'job-fail-157' }, { status: 202 })),
        http.get(API + '/jobs/job-fail-157/status', () => HttpResponse.json({ stage: 'FAILED', progress: 0, errorMessage: '디스크 공간 부족' })),
      ],
    });
    await user.click(await within(dialog).findByRole('button', { name: '내보내기' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    // 상태 확인은 2초 뒤 첫 확인이 나간다(POLL_INTERVAL_MS)
    expect(await screen.findByText('내보내기 실패: 디스크 공간 부족', {}, { timeout: 5000 })).toBeInTheDocument();
    expect(screen.queryByText(/내보내기 준비 중/)).not.toBeInTheDocument();
  });

  it('비동기 내보내기: 요청 중 버튼이 꺼져 두 번 눌러도 작업이 한 번만 시작된다 (WD-1343)', async () => {
    // 내보내기 POST 를 시험이 풀 때까지 붙잡아 「요청 중」 구간을 시간에 기대지 않고 만든다
    const gate = createGate();
    const post = captureRequests('post', '/datasets/1/export', async () => {
      await gate.promise;
      return HttpResponse.json({ jobId: 'job-dup-1343' }, { status: 202 });
    });
    const { dialog } = await openExport({
      est: { ...estimate, async: true },
      handlers: [
        post.handler,
        http.get(API + '/jobs/job-dup-1343/status', () => HttpResponse.json({ stage: 'COMPLETED', progress: 100, message: '완료', metadata: { filename: 'dup.csv' } })),
        http.get(API + '/exports/job-dup-1343/file', () => new HttpResponse('id,name\n1,Alice', { headers: { 'Content-Type': 'text/csv' } })),
      ],
    });
    const button = await within(dialog).findByRole('button', { name: '내보내기' });
    // 같은 작업(task) 안에서 두 번 클릭 — React 가 버튼을 끄기 전이라 두 번째 클릭도 handleExport 에 닿는다. 즉시 반영 가드(ref)가 없으면 POST 가 두 번 나간다
    act(() => {
      button.click();
      button.click();
    });

    // 요청이 붙잡힌 동안 버튼은 꺼지고 「내보내는 중...」 으로 바뀌며, 요청은 1회뿐이다
    expect(await within(dialog).findByRole('button', { name: '내보내는 중...' })).toBeDisabled();
    await waitFor(() => expect(post.calls).toHaveLength(1));
    await expectNoRequest(() => post.calls.slice(1), 300);

    gate.release();
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    // 작업 추적이 끝나 파일을 한 번 내려받을 때까지 기다린다 — 테스트 종료 뒤 폴링·다운로드가 남지 않게
    await waitFor(() => expect(downloads).toHaveLength(1), { timeout: 5000 });
    expect(downloads[0]).toContain('dup');
    expect(post.calls).toHaveLength(1);
  });

  it('비동기 내보내기: 요청이 실패하면 버튼이 다시 켜지고 다시 누르면 요청이 한 번 더 나간다 (WD-1343)', async () => {
    // 내보내기 POST 본문을 모두 모으고 500 으로 응답한다 — 사용자가 고른 포맷·컬럼이 그대로 가는지, 재시도가 실제로 나가는지 본다
    let gate = createGate();
    const post = captureRequests('post', '/datasets/1/export', async () => {
      await gate.promise;
      return HttpResponse.json({}, { status: 500 });
    });
    const { user, dialog } = await openExport({ est: { ...estimate, async: true }, handlers: [post.handler] });

    // 기본값(CSV·전체 컬럼)이 아닌 값을 골라 payload 가 사용자의 선택을 따르는지 확인한다 — Excel, 「이름」 컬럼 해제
    await user.click(await within(dialog).findByRole('button', { name: 'Excel' }));
    const nameColumn = within(dialog).getByRole('checkbox', { name: '이름' });
    await user.click(nameColumn);
    expect(nameColumn).not.toBeChecked();
    const expectedPayload = { format: 'EXCEL', columns: ['id'] };

    // 요청을 붙잡은 채 누르고, 요청 중 버튼이 「내보내는 중...」 으로 꺼지며 요청이 1회인지 본 뒤 푼다
    const exportWhileHeld = async (callsBefore: number) => {
      gate = createGate();
      await user.click(runButton(dialog));
      expect(await within(dialog).findByRole('button', { name: '내보내는 중...' })).toBeDisabled();
      await waitFor(() => expect(post.calls).toHaveLength(callsBefore + 1));
      await expectNoRequest(() => post.calls.slice(callsBefore + 1), 300);
      gate.release();
    };

    // 첫 요청 — 고치기 전 비동기 갈래는 요청 중 버튼을 끄지 않았다
    await exportWhileHeld(0);
    expect(await screen.findByText('내보내기 요청에 실패했습니다.')).toBeInTheDocument();
    expect(post.calls.map((c) => c.body)).toEqual([expect.objectContaining(expectedPayload)]);

    // 실패 뒤에는 다이얼로그가 열린 채 버튼이 다시 켜지고, 다시 누르면 요청이 실제로 한 번 더 나가며 그동안 다시 꺼진다
    // (진행 플래그(ref)가 true 로 남으면 버튼은 켜졌는데 클릭이 무시된다 — 그 회귀를 잡는다)
    await waitFor(() => expect(runButton(dialog)).toBeEnabled());
    await exportWhileHeld(1);
    await waitFor(() => expect(post.calls).toHaveLength(2));
    expect(post.calls[1].body).toMatchObject(expectedPayload);
    await waitFor(() => expect(runButton(dialog)).toBeEnabled());
  });
});

describe('내보내기 정책 UI — exportAllowed', () => {
  it('exportAllowed=true 면 내보내기 다이얼로그가 열리고 추정 API 를 부른다(양성 대조)', async () => {
    const est = captureRequests('get', '/datasets/1/export/estimate', () => HttpResponse.json({ rowCount: 2, async: false, hasGeometryColumn: false, columns: [] }));
    const detail = createDatasetDetail({ id: 1, rowCount: 5, columns, exportAllowed: true });
    const { user } = renderDataTabScreen(detail, rows, { handlers: [est.handler] });
    const button = await screen.findByRole('button', { name: '내보내기' });
    expect(button).toBeEnabled();
    await user.click(button);
    expect(await within(await screen.findByRole('dialog')).findByRole('heading', { name: '데이터 내보내기' })).toBeInTheDocument();
    // 다이얼로그가 실제로 추정 API 를 불렀다(열린 척이 아니라 내보내기 흐름에 진입)
    await waitFor(() => expect(est.calls).toHaveLength(1));
  });

  // 서버가 명시적으로 true 를 준 경우만 허용한다 — 값이 없거나 null 인 구버전 응답은 막는다(fail-closed)
  it.each([
    { label: 'false', value: false },
    { label: '없음(구버전 응답)', value: undefined },
    { label: 'null', value: null },
  ])('exportAllowed=$label 면 데이터 탭 내보내기 버튼이 비활성이다', async ({ value }) => {
    const detail = createDatasetDetail({ id: 1, rowCount: 5, columns, exportAllowed: value as boolean });
    if (value === undefined) delete (detail as { exportAllowed?: boolean }).exportAllowed;
    renderDataTabScreen(detail, rows);
    expect(await screen.findByRole('button', { name: '내보내기' })).toBeDisabled();
  });

  it('선택 행 CSV 내보내기(보조)는 차단이면 숨기고, 허용이면 보인다', async () => {
    restoreVirtualizer = stubVirtualizerSize();
    const blocked = renderDataTabScreen(createDatasetDetail({ id: 1, rowCount: 5, columns, exportAllowed: false }), rows);
    await blocked.user.click(await screen.findByRole('checkbox', { name: '전체 선택' }));
    // 선택 액션 바 자체는 뜬다(선택 해제는 남음) — 내보내기만 빠진다
    expect(await screen.findByText(/개 행 선택됨/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '선택 행 CSV 내보내기' })).not.toBeInTheDocument();
    blocked.unmount();

    // 양성 대조 — 같은 화면을 허용으로 다시 연다
    const allowed = renderDataTabScreen(createDatasetDetail({ id: 1, rowCount: 5, columns, exportAllowed: true }), rows);
    await allowed.user.click(await screen.findByRole('checkbox', { name: '전체 선택' }));
    expect(await screen.findByRole('button', { name: '선택 행 CSV 내보내기' })).toBeInTheDocument();
  });

  it('목록 행 내보내기 아이콘은 exportAllowed=false·없음 행에서 숨긴다', async () => {
    restoreVirtualizer = stubVirtualizerSize();
    const legacy = createDataset({ id: 3, name: '구버전_데이터셋' });
    delete (legacy as { exportAllowed?: boolean }).exportAllowed;
    const list = listCapture(() =>
      createPageResponse([
        createDataset({ id: 1, name: '허용_데이터셋', exportAllowed: true }),
        createDataset({ id: 2, name: '차단_데이터셋', exportAllowed: false }),
        legacy,
      ]),
    );
    renderDatasetList('/data/datasets', [list.handler]);
    const rowOf = async (name: RegExp) => within(await screen.findByRole('row', { name }));
    expect((await rowOf(/허용_데이터셋/)).getAllByRole('button', { name: '허용_데이터셋 내보내기' })).toHaveLength(1);
    expect((await rowOf(/차단_데이터셋/)).queryAllByRole('button', { name: / 내보내기$/ })).toHaveLength(0);
    expect((await rowOf(/구버전_데이터셋/)).queryAllByRole('button', { name: / 내보내기$/ })).toHaveLength(0);
    // 다른 행 액션(프로파일)은 그대로 — 내보내기만 빠진다
    expect((await rowOf(/차단_데이터셋/)).getAllByRole('button', { name: '차단_데이터셋 프로파일' })).toHaveLength(1);
  });
});

describe('내보내기 다이얼로그 — 컬럼 선택 (WD-1341)', () => {
  const colEstimate = {
    rowCount: 2,
    async: false,
    hasGeometryColumn: false,
    columns: [
      { columnName: 'row_id', displayName: 'row_id', isGeometry: false },
      { columnName: 'val', displayName: 'val', isGeometry: false },
    ],
  };

  /** 다이얼로그를 열고, 내보내기 POST 본문을 모아 둔다 */
  async function open(est: Record<string, unknown> = colEstimate) {
    const post = captureRequests('post', '/datasets/1/export', () => new HttpResponse('row_id,val\n1,a', { headers: { 'Content-Type': 'text/csv' } }));
    const view = await openExport({ est, handlers: [post.handler] });
    await within(view.dialog).findAllByRole('checkbox');
    return { ...view, post };
  }
  const box = (dialog: HTMLElement, name: RegExp) => within(dialog).getByRole('checkbox', { name });

  it('(a) 「선택 해제」는 모두 해제하고 내보내기를 막는다', async () => {
    const { user, dialog } = await open();
    await user.click(within(dialog).getByRole('button', { name: '선택 해제' }));
    expect(box(dialog, /row_id/)).not.toBeChecked();
    expect(box(dialog, /val/)).not.toBeChecked();
    expect(within(dialog).getByRole('button', { name: '전체 선택' })).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: '내보내기' })).toBeDisabled();
    expect(within(dialog).getByText(HINT)).toBeInTheDocument();
  });

  it('(b) 마지막 하나를 해제하면 전체로 돌아가지 않고 0개를 유지한다', async () => {
    const { user, dialog } = await open();
    await user.click(within(dialog).getByRole('button', { name: '선택 해제' }));
    await user.click(box(dialog, /val/));
    expect(box(dialog, /val/)).toBeChecked();
    await user.click(box(dialog, /val/));
    expect(box(dialog, /row_id/)).not.toBeChecked();
    expect(box(dialog, /val/)).not.toBeChecked();
    expect(within(dialog).getByText(HINT)).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: '내보내기' })).toBeDisabled();
  });

  it('(c) 0개에서 val 만 체크하면 val 만 내보낸다', async () => {
    const { user, dialog, post } = await open();
    await user.click(within(dialog).getByRole('button', { name: '선택 해제' }));
    await user.click(box(dialog, /val/));
    expect(box(dialog, /val/)).toBeChecked();
    expect(box(dialog, /row_id/)).not.toBeChecked();
    expect(within(dialog).queryByText(HINT)).not.toBeInTheDocument();
    const exportBtn = within(dialog).getByRole('button', { name: '내보내기' });
    expect(exportBtn).toBeEnabled();
    await user.click(exportBtn);
    await waitFor(() => expect(post.calls).toHaveLength(1));
    expect((post.calls[0].body as { columns: string[] }).columns).toEqual(['val']);
  });

  it('(d) 「전체 선택」은 모두 체크하고 columns 를 보내지 않는다', async () => {
    const { user, dialog, post } = await open();
    await user.click(within(dialog).getByRole('button', { name: '선택 해제' }));
    await user.click(within(dialog).getByRole('button', { name: '전체 선택' }));
    expect(box(dialog, /row_id/)).toBeChecked();
    expect(box(dialog, /val/)).toBeChecked();
    await user.click(within(dialog).getByRole('button', { name: '내보내기' }));
    await waitFor(() => expect(post.calls).toHaveLength(1));
    expect((post.calls[0].body as { columns?: string[] }).columns).toBeUndefined();
  });

  it('(e) 일부 선택 뒤 나머지를 체크해 전체가 되면 columns 를 보내지 않는다', async () => {
    const { user, dialog, post } = await open();
    await user.click(within(dialog).getByRole('button', { name: '선택 해제' }));
    await user.click(box(dialog, /val/));
    await user.click(box(dialog, /row_id/));
    expect(within(dialog).getByRole('button', { name: '선택 해제' })).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: '내보내기' }));
    await waitFor(() => expect(post.calls).toHaveLength(1));
    expect((post.calls[0].body as { columns?: string[] }).columns).toBeUndefined();
  });

  it('(f) 건드리지 않고 바로 내보내면 columns 를 보내지 않는다', async () => {
    const { user, dialog, post } = await open();
    await user.click(within(dialog).getByRole('button', { name: '내보내기' }));
    await waitFor(() => expect(post.calls).toHaveLength(1));
    expect((post.calls[0].body as { columns?: string[] }).columns).toBeUndefined();
  });

  it('(g) GeoJSON 은 GEOMETRY 컬럼을 해제하면 막고 이유를 보인다', async () => {
    const { user, dialog } = await open({
      rowCount: 2,
      async: false,
      hasGeometryColumn: true,
      columns: [
        { columnName: 'name', displayName: 'name', isGeometry: false },
        { columnName: 'geom', displayName: 'geom', isGeometry: true },
      ],
    });
    await user.click(await within(dialog).findByRole('button', { name: 'GeoJSON' }));
    await user.click(box(dialog, /geom/));
    expect(within(dialog).getByText('GeoJSON 은 GEOMETRY 컬럼을 선택해야 합니다')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: '내보내기' })).toBeDisabled();
    await user.click(box(dialog, /geom/));
    expect(within(dialog).getByRole('button', { name: '내보내기' })).toBeEnabled();
  });

  it('(h) 컬럼이 없는 데이터셋은 막지 않는다', async () => {
    const view = await openExport({ est: { rowCount: 0, async: false, hasGeometryColumn: false, columns: [] } });
    // estimate 로드 뒤에만 단언
    expect(await within(view.dialog).findByText('포맷 선택')).toBeInTheDocument();
    expect(within(view.dialog).getByRole('button', { name: '내보내기' })).toBeEnabled();
    expect(within(view.dialog).queryByText(HINT)).not.toBeInTheDocument();
  });
});
