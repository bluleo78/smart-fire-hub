/**
 * Tibero 미지원 기능 숨김 시험 (WD-1436 기타 탭) — e2e/pages/data/tibero-unsupported-features.spec.ts 를 옮겼다.
 * WD-80: Tibero 저장소가 지원하지 않는 기능(GEOMETRY 타입·행 검색)은 화면에서 숨긴다.
 * GET /data-store/capabilities 응답으로 판단하고, 조회 실패·로딩 중에는 PG 기본값(그대로 노출)이다.
 * 옮김 7건 전부(타입 목록 2곳·검색 탭·?tab=search 대체·기능 조회 전 색인 조회 없음·PG·조회 실패). 남긴 E2E 는 없다(spec 삭제).
 */
import { screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';

import { renderScreen } from '@/test/renderScreen';

import { createDatasetDetail } from '../../../e2e/factories/dataset.factory';
import type { DataStoreCapabilities } from '../../types/dataset';
import { createGate } from '../admin/adminShared.test-helpers';
import DatasetCreatePage from './DatasetCreatePage';
import { API, captureRequests, datasetDetailHandlers, expectNoRequest, expectNoToast,expectQueriesSettled, PG_CAPS, renderDatasetDetail, TIBERO_CAPS } from './dataTest.test-helpers';


const capsHandler = (caps: DataStoreCapabilities | null) =>
  http.get(API + '/data-store/capabilities', () => (caps ? HttpResponse.json(caps) : HttpResponse.json({ message: 'boom' }, { status: 500 })));

/** 데이터셋 생성 화면에서 첫 컬럼의 데이터 타입 드롭다운을 연다 */
async function openCreateTypeSelect(caps: DataStoreCapabilities | null) {
  const view = renderScreen(<DatasetCreatePage />, {
    path: '/data/datasets/new',
    handlers: [
      capsHandler(caps),
      http.get(API + '/dataset-categories', () => HttpResponse.json([])),
      http.get(API + '/datasets', () => HttpResponse.json({ content: [], page: 0, size: 20, totalElements: 0, totalPages: 0 })),
    ],
  });
  await screen.findByLabelText(/데이터셋 이름/);
  // 응답이 정착한 뒤에 열어야 숨김 목록이 반영된 선택지를 본다
  await expectQueriesSettled(view.queryClient);
  await view.user.click(screen.getAllByRole('combobox').find((el) => el.textContent?.includes('텍스트')) as HTMLElement);
  await screen.findByRole('option', { name: '정수' });
  return view;
}

/** 상세 화면을 올린다 — 기능 응답은 시험이 정한다 */
function renderDetail(caps: DataStoreCapabilities | null, query = '', extra: ReturnType<typeof http.get>[] = []) {
  return renderDatasetDetail(1, {
    path: '/data/datasets/1' + query,
    handlers: [...extra, capsHandler(caps), ...datasetDetailHandlers(1, { detail: createDatasetDetail({ id: 1 }) })],
  });
}

describe('Tibero 미지원 기능 숨김 (WD-80)', () => {
  it('tibero: 컬럼 타입 목록에 지오메트리가 없다', async () => {
    await openCreateTypeSelect(TIBERO_CAPS);
    expect(screen.queryByRole('option', { name: /지오메트리/ })).not.toBeInTheDocument();
  });

  it('tibero: 필드 추가 대화상자 타입 목록에도 지오메트리가 없다', async () => {
    const { user } = renderDetail(TIBERO_CAPS, '?tab=columns');
    await user.click(await screen.findByRole('button', { name: '필드 추가' }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('combobox'));
    expect(await screen.findByRole('option', { name: '정수' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /지오메트리/ })).not.toBeInTheDocument();
  });

  it('tibero: 데이터셋 상세에 검색 탭이 없다', async () => {
    renderDetail(TIBERO_CAPS);
    expect(await screen.findByRole('tab', { name: '데이터' })).toBeInTheDocument();
    // 기능 응답이 반영될 때까지 기다린 뒤 부재를 본다
    await waitFor(() => expect(screen.queryByRole('tab', { name: '검색' })).not.toBeInTheDocument());
  });

  it('tibero: ?tab=search 로 들어오면 기본 탭(정보)으로 대체된다', async () => {
    renderDetail(TIBERO_CAPS, '?tab=search');
    await waitFor(() => expect(screen.getByRole('tab', { name: '정보' })).toHaveAttribute('data-state', 'active'));
    expect(screen.queryByRole('tab', { name: '검색' })).not.toBeInTheDocument();
  });

  // 기능 조회가 데이터셋보다 늦게 끝나는 경우 — 예전에는 로딩 중 기본값(검색 지원)으로 검색 탭을 먼저 띄워
  // GET /search-index 가 나갔고, Tibero 는 422 를 돌려 오류 토스트와 탭 깜빡임이 생겼다.
  it('tibero: ?tab=search 는 기능 조회 전에 검색 탭을 띄우지 않는다(색인 조회·오류 토스트 없음)', async () => {
    const index = captureRequests('get', '/datasets/1/search-index', () =>
      HttpResponse.json({ message: '행 검색: Tibero 저장소에서 아직 지원하지 않습니다' }, { status: 422 }),
    );
    const gate = createGate();
    let capsCalls = 0;
    renderDatasetDetail(1, {
      path: '/data/datasets/1?tab=search',
      handlers: [
        index.handler,
        http.get(API + '/data-store/capabilities', async () => {
          capsCalls += 1;
          await gate.promise;
          return HttpResponse.json(TIBERO_CAPS);
        }),
        ...datasetDetailHandlers(1),
      ],
    });
    // 데이터셋은 로드됐지만 기능 조회는 아직 대기 중인 상태
    await screen.findByRole('tab', { name: '정보' });
    await waitFor(() => expect(capsCalls).toBe(1));

    gate.release();
    await waitFor(() => expect(screen.getByRole('tab', { name: '정보' })).toHaveAttribute('data-state', 'active'));
    expect(screen.queryByRole('tab', { name: '검색' })).not.toBeInTheDocument();
    // 늦게 나가는 색인 조회가 없는지 시간을 두고 본다
    await expectNoRequest(index.calls, 300);
    await expectNoToast();
  });

  it('postgres: 지오메트리와 검색 탭이 그대로 있다', async () => {
    const create = await openCreateTypeSelect(PG_CAPS);
    expect(await screen.findByRole('option', { name: /지오메트리/ })).toBeInTheDocument();
    create.unmount();

    renderDetail(PG_CAPS);
    expect(await screen.findByRole('tab', { name: '검색' })).toBeInTheDocument();
  });

  it('capabilities 조회 실패: 지금 화면 그대로', async () => {
    const create = await openCreateTypeSelect(null);
    expect(await screen.findByRole('option', { name: /지오메트리/ })).toBeInTheDocument();
    create.unmount();

    renderDetail(null);
    expect(await screen.findByRole('tab', { name: '검색' })).toBeInTheDocument();
  });
});
