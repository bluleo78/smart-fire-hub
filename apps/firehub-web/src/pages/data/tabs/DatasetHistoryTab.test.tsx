/**
 * 변경 이력 탭(DatasetHistoryTab) 화면 시험 (WD-1436) — E2E dataset-import.spec.ts 의 「데이터셋 변경 이력 탭」 3건을 옮겼다.
 * 임포트 이력의 파일명·상태·임포트 사용자 문구, 같은 키로 건너뛴 행 수(WD-387), 이력이 없을 때 생성 이벤트만 보이는 것.
 * 또 dataset-history-pagination.spec.ts 의 페이지네이션 2건(WD-535: 25건 20+5 분할·page/size 요청, 한 페이지 이하면 페이지네이션 없음)을 옮겼다.
 * 포커스 유지(WD-932) 2건은 happy-dom 이 못 재므로 E2E(@input)에 남는다.
 */
import { screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';

import { renderScreen } from '@/test/renderScreen';

import { createDatasetDetail } from '../../../../e2e/factories/dataset.factory';
import { createPageResponse } from '../../../../e2e/fixtures/api-mock';
import { DatasetHistoryTab } from './DatasetHistoryTab';

/** 완료된 임포트 이력 한 건 */
const RECORD = {
  id: 1, datasetId: 1, fileName: 'fire-incidents-sample.csv', fileSize: 2048, fileType: 'text/csv', status: 'COMPLETED',
  totalRows: 2, successRows: 2, errorRows: 0, errorDetails: null, errorMessage: null, importedBy: 'testuser',
  startedAt: '2024-01-01T01:00:00Z', completedAt: '2024-01-01T01:00:05Z', createdAt: '2024-01-01T01:00:00Z',
};

/** 이력 탭만 올린다 — 이력 목록(GET /datasets/1/imports)만 읽는다 */
function renderHistory(records: unknown[]) {
  return renderScreen(<DatasetHistoryTab dataset={createDatasetDetail({ id: 1 })} datasetId={1} />, {
    handlers: [http.get('/api/v1/datasets/1/imports', () => HttpResponse.json(createPageResponse(records)))],
  });
}

describe('변경 이력 탭 — 임포트 이력', () => {
  it('임포트 이력이 있으면 파일명과 상태가 표시된다', async () => {
    renderHistory([RECORD]);
    expect(await screen.findByText(/fire-incidents-sample\.csv/)).toBeInTheDocument();
    expect(screen.getByText(/완료|COMPLETED/)).toBeInTheDocument();
    expect(screen.getByText('testuser님이 데이터를 임포트했습니다')).toBeInTheDocument();
  });

  it('같은 키로 건너뛴 행이 있는 임포트 이력은 그 행 수를 보인다 (WD-387)', async () => {
    renderHistory([
      { ...RECORD, id: 2, fileName: 'rep_dup.csv', totalRows: 5, successRows: 5, duplicateKeyRows: 2 },
      { ...RECORD, id: 1, duplicateKeyRows: null },
      // 0 건이면 줄을 만들지 않는다
      { ...RECORD, id: 3, fileName: 'zero_dup.csv', duplicateKeyRows: 0 },
    ]);
    expect(await screen.findByText(/rep_dup\.csv/)).toBeInTheDocument();
    // 건너뛴 행이 없는 이력엔 줄이 없다 — 한 건에만 보인다
    const dup = screen.getAllByTestId('import-history-duplicate-keys');
    expect(dup).toHaveLength(1);
    expect(dup[0]).toHaveTextContent('파일 안 같은 키 2행은 건너뛰고 키마다 마지막 행만 반영');
  });

  it('매핑 없이 시작한 예전 임포트의 문장 오류도 문구가 보인다 (WD-1983)', async () => {
    const sentence = "3행 'n' 컬럼 - 정수 형식이 아닙니다: x";
    const detail = { rowNumber: 4, columnName: 'n', columnLabel: '번호', value: 'y', error: '정수 형식이 아닙니다: y' };
    renderHistory([
      { ...RECORD, status: 'FAILED', successRows: 0, errorRows: 2, errorDetails: JSON.stringify({ errors: [sentence, detail] }) },
    ]);
    expect(await screen.findByRole('cell', { name: sentence, hidden: true })).toBeInTheDocument();
    // 상세로 저장된 오류는 지금처럼 칸마다 나뉜다
    expect(screen.getByRole('cell', { name: '번호', hidden: true })).toBeInTheDocument();
  });

  it('임포트 이력이 없으면 데이터셋 생성 이벤트만 표시된다', async () => {
    renderHistory([]);
    expect(await screen.findByText('testuser님이 데이터셋을 생성했습니다')).toBeInTheDocument();
    expect(screen.queryByText(/데이터를 임포트했습니다/)).not.toBeInTheDocument();
  });
});

/** 페이지네이션 시험용 이력 한 건 — n 이 클수록 최신 */
function importRecord(n: number) {
  const pad = String(n).padStart(2, '0');
  return { ...RECORD, id: n, fileName: `history-${pad}.csv`, fileSize: 1024, totalRows: 1, successRows: 1 };
}

/**
 * 이력 GET 을 실제 서버처럼 page/size 로 잘라(최신 순) 답하고, 받은 쿼리를 requests 에 쌓는다.
 * @param total 전체 이력 건수
 */
function renderPagedHistory(total: number) {
  const requests: URLSearchParams[] = [];
  const all = Array.from({ length: total }, (_, i) => importRecord(total - i));
  const view = renderScreen(<DatasetHistoryTab dataset={createDatasetDetail({ id: 1 })} datasetId={1} />, {
    handlers: [
      http.get('/api/v1/datasets/1/imports', ({ request }) => {
        const params = new URL(request.url).searchParams;
        requests.push(params);
        const p = Number(params.get('page') ?? 0);
        const s = Number(params.get('size') ?? 20);
        return HttpResponse.json(
          createPageResponse(all.slice(p * s, p * s + s), { page: p, size: s, totalElements: total }),
        );
      }),
    ],
  });
  return { ...view, requests };
}

describe('변경 이력 탭 — 페이지네이션 (WD-535)', () => {
  it('25건이면 첫 페이지 20건과 총 건수를 보이고, 다음 페이지에서 page=1 로 나머지 5건을 불러온다', async () => {
    const { user, requests } = renderPagedHistory(25);

    // 첫 페이지: 최신 20건(history-25 ~ history-06)과 「총 25건」
    await waitFor(() => expect(screen.getAllByText('testuser님이 데이터를 임포트했습니다')).toHaveLength(20));
    expect(screen.getByText(/history-25\.csv/)).toBeInTheDocument();
    expect(screen.getByText(/history-06\.csv/)).toBeInTheDocument();
    expect(screen.queryByText(/history-05\.csv/)).not.toBeInTheDocument();
    expect(screen.getByText(/총 25건/)).toBeInTheDocument();
    // 서버에 page/size 를 보낸다
    expect(requests.some((r) => r.get('page') === '0' && r.get('size') === '20')).toBe(true);
    // 데이터셋 생성 사건은 가장 오래된 일이라 마지막 페이지에만 보인다
    expect(screen.queryByText(/데이터셋을 생성했습니다/)).not.toBeInTheDocument();

    const pagination = screen.getByRole('navigation', { name: '페이지네이션' });
    await user.click(within(pagination).getByRole('button', { name: '다음 페이지' }));

    // 다음 페이지 → page=1 요청, 나머지 5건
    await waitFor(() => expect(screen.getAllByText('testuser님이 데이터를 임포트했습니다')).toHaveLength(5));
    expect(requests.some((r) => r.get('page') === '1' && r.get('size') === '20')).toBe(true);
    expect(screen.getByText(/history-05\.csv/)).toBeInTheDocument();
    expect(screen.getByText(/history-01\.csv/)).toBeInTheDocument();
    expect(screen.queryByText(/history-25\.csv/)).not.toBeInTheDocument();
    expect(within(pagination).getByRole('button', { name: '2 페이지' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByText(/데이터셋을 생성했습니다/)).toBeInTheDocument();
  });

  it('이력이 한 페이지 이하면 페이지네이션을 보이지 않는다', async () => {
    renderPagedHistory(3);

    await waitFor(() => expect(screen.getAllByText('testuser님이 데이터를 임포트했습니다')).toHaveLength(3));
    expect(screen.getByText(/데이터셋을 생성했습니다/)).toBeInTheDocument();
    expect(screen.queryByRole('navigation', { name: '페이지네이션' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '다음 페이지' })).not.toBeInTheDocument();
  });
});
