/**
 * 데이터셋 상세 「검색」 탭(DatasetSearchTab) 시험 — 목록 B 묶음(WD-1436).
 * 옮긴 E2E: e2e/pages/data/dataset-search.spec.ts 전부 — 검색 대상 필드 선택·저장 payload·상태 표시·재색인·오류·폴링 중 편집 보존.
 * DOCUMENT 데이터셋에는 탭 자체가 없다는 시험만 탭 목록을 가진 상세 화면(DatasetDetailPage)을 올려 본다.
 *
 * 탭 단독 화면은 renderScreen 으로 올리고 내 권한 같은 기본 조회는 dataBaseHandlers 가 맡는다. 쓰기 진입점은 데이터셋 쓰기 권한이 있을 때만 보인다(WD-139).
 */
import { screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';

import { renderScreen } from '@/test/renderScreen';
import type { SearchIndexStatus } from '@/types/dataset';

import { createColumn, createDatasetDetail } from '../../../../e2e/factories/dataset.factory';
import { createSearchIndexStatus } from '../../../../e2e/factories/search-index.factory';
import { API, captureRequests, dataBaseHandlers, datasetDetailHandlers, findToast,renderDatasetDetail } from '../dataTest.test-helpers';
import { DatasetSearchTab } from './DatasetSearchTab';

const INDEX_PATH = '/datasets/1/search-index';

/** TEXT 두 개와 DATE 하나 — DATE 는 검색 대상으로 고를 수 없다 */
const dataset = createDatasetDetail({
  id: 1,
  columns: [
    createColumn({ id: 1, columnName: 'title', displayName: '제목', dataType: 'TEXT', columnOrder: 0 }),
    createColumn({ id: 2, columnName: 'content', displayName: '내용', dataType: 'TEXT', columnOrder: 1 }),
    createColumn({ id: 3, columnName: 'created', displayName: '접수일', dataType: 'DATE', columnOrder: 2 }),
  ],
});

/** 검색 탭을 올린다 — status 는 색인 상태 응답(기본 꺼짐). 권한은 기본이 데이터셋 쓰기 권한 전체 */
function renderSearchTab(status: SearchIndexStatus | (() => SearchIndexStatus) = createSearchIndexStatus(), extra: ReturnType<typeof captureRequests>['handler'][] = []) {
  return renderScreen(<DatasetSearchTab dataset={dataset} datasetId={1} />, {
    handlers: [...extra, http.get(API + INDEX_PATH, () => HttpResponse.json(typeof status === 'function' ? status() : status)), ...dataBaseHandlers()],
  });
}

/** 진행 막대의 가림 정도(translateX) — 완료면 0%, 절반이면 -50% */
const progressStyle = () => screen.getByTestId('search-index-progress').querySelector('[data-slot="progress-indicator"]')?.getAttribute('style') ?? '';

describe('데이터셋 검색 탭', () => {
  it('필드를 선택해 저장하면 fields 를 PUT 하고 색인 중 상태를 보여준다', async () => {
    const put = captureRequests('put', INDEX_PATH, () =>
      HttpResponse.json(createSearchIndexStatus({ enabled: true, fields: ['title', 'content'], status: 'SYNCING', totalRows: 10 })),
    );
    const { user } = renderSearchTab(createSearchIndexStatus(), [put.handler]);

    expect(await screen.findByTestId('search-tab')).toBeInTheDocument();
    expect(screen.getByTestId('search-index-status')).toHaveTextContent(/꺼짐/);
    // 쓰기 권한이 있으면 선택 안내를 보인다(조회 전용은 현재 설정 설명 — WD-139)
    expect(screen.getByText(/TEXT·VARCHAR 필드만 선택할 수 있습니다\./)).toBeInTheDocument();
    // DATE 필드는 선택 불가
    expect(screen.getByRole('checkbox', { name: '접수일' })).toBeDisabled();

    await user.click(screen.getByRole('checkbox', { name: '제목' }));
    await user.click(screen.getByRole('checkbox', { name: '내용' }));
    await user.click(screen.getByRole('button', { name: '저장' }));
    await user.click(await screen.findByRole('button', { name: '저장하고 다시 색인' })); // 확인 창

    await waitFor(() => expect(put.calls).toHaveLength(1));
    expect(put.calls[0].body).toEqual({ fields: ['title', 'content'] });
    await waitFor(() => expect(screen.getByTestId('search-index-status')).toHaveTextContent(/색인 중/));
  });

  it('완료 상태는 진행률과 모델을 표시하고 다시 색인을 요청한다', async () => {
    const reindex = captureRequests('post', INDEX_PATH + '/reindex', () => new HttpResponse(null, { status: 202 }));
    const { user } = renderSearchTab(
      createSearchIndexStatus({ enabled: true, fields: ['content'], status: 'IDLE', indexedRows: 10000, totalRows: 10000, embeddingModel: 'bge-m3', lastSyncedAt: new Date().toISOString() }),
      [reindex.handler],
    );

    expect(await screen.findByTestId('search-index-status')).toHaveTextContent(/사용 가능/);
    // 완료 상태는 분수가 아니라 색인된 행 수로 보여주고, 빈 행이 없으면 제외 문구가 없다
    expect(screen.getByTestId('search-index-rows')).toHaveTextContent(/^10,000행 색인됨$/);
    expect(screen.getByText(/bge-m3/)).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: '내용' })).toBeChecked();

    await user.click(screen.getByRole('button', { name: '다시 색인' }));
    await waitFor(() => expect(reindex.calls).toHaveLength(1));
  });

  // #717 회귀: 검색 필드가 모두 빈 행은 색인에서 제외되므로 완료 후에도 indexedRows < totalRows 다.
  // 그 차이를 미완료(50%)로 보여주면 안 되고, 100% + 제외 건수로 표시해야 한다.
  it('완료 상태는 빈 행이 있어도 진행률 100% 와 제외 건수를 표시한다', async () => {
    renderSearchTab(createSearchIndexStatus({ enabled: true, fields: ['content'], status: 'IDLE', indexedRows: 1, totalRows: 2, embeddingModel: 'bge-m3', lastSyncedAt: new Date().toISOString() }));

    expect(await screen.findByTestId('search-index-status')).toHaveTextContent(/사용 가능/);
    expect(screen.getByTestId('search-index-rows')).toHaveTextContent('1행 색인됨 · 검색 필드가 빈 1행 제외');
    // 막대가 끝까지 찼는지: 인디케이터의 translateX 가 0% (= 100%)
    expect(progressStyle()).toMatch(/translateX\(-?0%\)/);
  });

  // 색인 중에는 실제 비율을 그대로 보여준다(완료 처리로 진행 상황을 가리지 않는다).
  it('색인 중 상태는 실제 비율과 분수를 표시한다', async () => {
    renderSearchTab(createSearchIndexStatus({ enabled: true, fields: ['content'], status: 'SYNCING', indexedRows: 5, totalRows: 10 }));

    expect(await screen.findByTestId('search-index-status')).toHaveTextContent(/색인 중/);
    expect(screen.getByTestId('search-index-rows')).toHaveTextContent('5 / 10행');
    expect(progressStyle()).toMatch(/translateX\(-50%\)/);
  });

  it('오류 상태는 메시지를 보여준다', async () => {
    renderSearchTab(createSearchIndexStatus({ enabled: true, fields: ['content'], status: 'ERROR', lastError: '임베딩 서버 연결 실패' }));

    expect(await screen.findByTestId('search-index-status')).toHaveTextContent(/오류/);
    expect(screen.getByText('임베딩 서버 연결 실패')).toBeInTheDocument();
  });

  it('색인 중 폴링이 편집 중인 체크를 지우지 않는다', async () => {
    // 폴링(5초)마다 진행률만 바뀐 응답 — 저장된 필드는 그대로
    let calls = 0;
    const { user } = renderSearchTab(() => {
      calls += 1;
      return createSearchIndexStatus({ enabled: true, fields: ['content'], status: 'SYNCING', indexedRows: calls, totalRows: 10 });
    });
    await screen.findByTestId('search-tab');

    await user.click(screen.getByRole('checkbox', { name: '제목' }));
    // 두 번째 조회(폴링)가 올 때까지 기다린 뒤에도 체크가 남아 있어야 한다
    await waitFor(() => expect(calls).toBeGreaterThan(1), { timeout: 12_000 });
    await waitFor(() => expect(screen.getByTestId('search-index-rows')).toHaveTextContent(/^[2-9] \/ 10행$/));

    expect(screen.getByRole('checkbox', { name: '제목' })).toBeChecked();
  }, 20_000);

  it('저장 실패(400)는 서버 메시지를 토스트로 보여준다', async () => {
    const put = captureRequests('put', INDEX_PATH, () =>
      HttpResponse.json({ status: 400, message: '검색 대상은 TEXT/VARCHAR 필드만 가능합니다: x' }, { status: 400 }),
    );
    const { user } = renderSearchTab(createSearchIndexStatus(), [put.handler]);
    await screen.findByTestId('search-tab');

    await user.click(screen.getByRole('checkbox', { name: '제목' }));
    await user.click(screen.getByRole('button', { name: '저장' }));
    await user.click(await screen.findByRole('button', { name: '저장하고 다시 색인' }));

    await findToast('검색 대상은 TEXT/VARCHAR 필드만 가능합니다: x');
  });

  it('DOCUMENT 데이터셋에는 검색 탭이 없다', async () => {
    const detail = createDatasetDetail({ id: 1, storageType: 'DOCUMENT', originType: 'SOURCE', columns: [], rowCount: null });
    renderDatasetDetail(1, {
      path: '/data/datasets/1?tab=search',
      handlers: [
        ...datasetDetailHandlers(1, { detail }),
        // 문서 탭이 마운트 때 읽는 문서 목록·온톨로지 연결·플랫폼 DB 기능
        http.get(API + '/datasets/1/documents', () => HttpResponse.json([])),
        http.get(API + '/datasets/1/ontology', () => HttpResponse.json({ datasetId: 1, ontologyId: null })),
        http.get(API + '/ontologies', () => HttpResponse.json([])),
        http.get(API + '/platform-db/capabilities', () => HttpResponse.json({})),
        // 상세 화면이 탭 목록을 정하려고 읽는 검색 색인 상태
        http.get(API + INDEX_PATH, () => HttpResponse.json(createSearchIndexStatus())),
      ],
    });

    // 페이지가 실제로 렌더링된 뒤에 부재를 단언한다(로드 실패로 인한 공허한 통과 방지)
    expect(await screen.findByRole('tab', { name: '문서' })).toBeInTheDocument();
    expect(within(screen.getByRole('tablist')).queryByRole('tab', { name: '검색' })).not.toBeInTheDocument();
  });
});
