/**
 * 데이터셋 목록 화면(DatasetListPage) 시험 — 목록 A(WD-1436): 기본 표시·필터·URL 동기화·카테고리 칩 요청·정렬·조회 실패.
 * 옮긴 E2E: dataset-list.spec.ts · dataset-list-filters.spec.ts · dataset-list-url-sync.spec.ts · dataset-list-category-chips.spec.ts ·
 * dataset-list-sortable.spec.ts · dataset-list-load-states.spec.ts 중 happy-dom 으로 지킬 수 있는 시험.
 * 남긴 것(폭·초점·호버·클릭 타깃·새로고침·오프라인 등 happy-dom 이 못 재는 것)은 각 spec 파일 머리에 사유와 함께 적었다.
 *
 * 화면이 늘 부르는 조회(권한·카테고리·보안 등급·태그)는 dataTest.test-helpers 의 dataBaseHandlers 가 맡고,
 * 시험 핸들러는 그 앞에 둔다(MSW 는 넣은 순서대로 본다). 권한은 E2E 기본 인증처럼 빈 목록(조회 전용)으로 시작하고,
 * 삭제 시험만 쓰기·삭제 권한을 준다.
 */
import { act, configure, getConfig, type Matcher, screen, type SelectorMatcherOptions, waitFor, within } from '@testing-library/react';
import { http, HttpResponse, type RequestHandler } from 'msw';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import type { ScreenResult } from '@/test/renderScreen';

import { createCategory, createDataset, createDatasetReferences, createDatasets } from '../../../e2e/factories/dataset.factory';
import { createPageResponse } from '../../../e2e/fixtures/api-mock';
import { DATASET_WRITE_PERMISSIONS } from '../../../e2e/fixtures/dataset.fixture';
import { createGate } from '../admin/adminShared.test-helpers';
import { API,type CapturedCall, captureRequests, expectErrorRow, listCapture, renderDatasetList } from './dataTest.test-helpers';

const SEARCH = '데이터셋 검색...';

afterEach(() => {
  // 최근 접근 이력은 localStorage 에 쌓이므로 시험 사이에 비운다
  localStorage.clear();
});

/** 현재 화면 주소의 쿼리 — location() 은 효과 뒤에 갱신되므로 실제 주소를 직접 읽는다 */
const params = () => new URL(window.location.href).searchParams;

/** 요청 목록에서 key 가 value 인 요청이 나타날 때까지 기다린다 — 초기 조회가 먼저 잡혀도 영향받지 않는다 */
async function expectListParam(calls: CapturedCall[], key: string, value: string | null) {
  await waitFor(() => expect(calls.map((c) => c.url.searchParams.get(key))).toContain(value));
}

/** 마지막 목록 요청의 쿼리 값 */
const lastParam = (calls: CapturedCall[], key: string) => calls.at(-1)?.url.searchParams.get(key) ?? null;

/**
 * DelayedStatus(빈 행·건수·오류/권한 행) 안 문구를 갈아 끼운 뒤의 안정 노드로 찾는다 (WD-1568).
 * DelayedStatus 는 문구를 aria-hidden 「대기」 노드에 먼저 올렸다가 약 100ms 뒤 key 를 바꿔 새 노드로 갈아 끼운다.
 * findByText 는 대기 노드를 잡을 수 있고, 부하 때 그 노드가 떨어진 뒤 단언하면 「요소를 문서에서 찾을 수 없다」로 흔들린다.
 * 그래서 aria-hidden 조상 밖에 있는 노드(갈아 끼운 뒤)가 될 때까지 기다려 돌려준다.
 * 주의: 검사하는 것은 「aria-hidden 조상 밖」뿐이다 — 문구가 라이브 리전(role=status) 안에 있는지는 보지 않으니 필요하면 돌려받은 노드로 따로 단언한다.
 * 모달 오버레이(Radix Select·Dialog)가 열려 있으면 바깥 전체에 aria-hidden 이 붙어 시간 초과로 실패하므로, 오버레이를 닫은 뒤에 부른다.
 */
async function findAnnouncedText(text: Matcher, options?: SelectorMatcherOptions): Promise<HTMLElement> {
  return waitFor(() => {
    const el = screen.getByText(text, options);
    expect(el.closest('[aria-hidden="true"]')).toBeNull();
    return el;
  });
}

/** 한 act 안에서 DOM 클릭을 연달아 보낸다 — 사이에 렌더가 끼지 않는다(E2E clickInOneTask 와 같은 뜻) */
function clickInOneAct(...els: HTMLElement[]) {
  act(() => {
    for (const el of els) el.click();
  });
}

/** 빈 목록 제목 — 임시 안내는 같은 status 안 설명 줄(WD-1579)이라 제목 문구만 본다 */
const EMPTY = /^데이터셋이 없습니다\./;

/** 임시 데이터셋 안내 문구 — 필터 없음(WD-754) / 필터 걸림(WD-1118). 여러 describe 가 함께 쓴다 */
const TEMP_HINT = '임시 데이터셋은 「임시 데이터셋 보기」를 켜면 보입니다.';
const TEMP_HINT_FILTERED = '임시 데이터셋은 결과에 포함되지 않았습니다. 「임시 데이터셋 보기」를 켜면 함께 찾습니다.';

/**
 * 기본 표시 — E2E dataset-list.spec.ts 에서 옮김. 대표 정상 흐름(@wiring)은 E2E 에 남았다.
 */
describe('데이터셋 목록 — 기본 표시', () => {
  it('머리글·행 5개와 행의 출처 배지·카테고리 칸이 보인다', async () => {
    const list = listCapture(() => createPageResponse(createDatasets(5)));
    renderDatasetList('/data/datasets', [list.handler]);

    expect(await screen.findByRole('heading', { name: '데이터셋 관리' })).toBeInTheDocument();
    for (const name of ['이름', '유형', '카테고리']) {
      expect(screen.getByRole('columnheader', { name })).toBeInTheDocument();
    }
    const first = await screen.findByRole('row', { name: /데이터셋 1/ });
    // 머리 행 1 + 데이터 5
    expect(screen.getAllByRole('row')).toHaveLength(6);
    // originType=SOURCE → '원본' 배지, category.name → '기본 카테고리'
    expect(within(first).getByText('원본')).toBeInTheDocument();
    expect(within(first).getByText('기본 카테고리')).toBeInTheDocument();
    expect(screen.getByRole('row', { name: /데이터셋 5/ })).toBeInTheDocument();
  });

  it('즐겨찾기·작업 열 머리글이 스크린리더 이름을 하나씩 가진다 (WD-1255)', async () => {
    const list = listCapture(() => createPageResponse(createDatasets(2)));
    renderDatasetList('/data/datasets', [list.handler]);
    await screen.findByRole('row', { name: /데이터셋 1/ });

    const thead = screen.getByRole('table', { name: '데이터셋 목록' }).querySelector('thead') as HTMLElement;
    expect(within(thead).getAllByRole('columnheader', { name: '즐겨찾기' })).toHaveLength(1);
    expect(within(thead).getAllByRole('columnheader', { name: '작업' })).toHaveLength(1);
  });

  it('빈 목록이면 빈 상태 문구 한 줄만 보인다', async () => {
    const list = listCapture(() => createPageResponse([]));
    renderDatasetList('/data/datasets', [list.handler]);

    expect(await findAnnouncedText(EMPTY)).toBeInTheDocument();
    // 머리 행 1 + 빈 상태 행 1
    expect(screen.getAllByRole('row')).toHaveLength(2);
  });

  it('검색어를 입력하면 입력이 멈춘 뒤 search 파라미터로 다시 조회하고 입력값이 유지된다', async () => {
    const list = listCapture(() => createPageResponse([]));
    const { user } = renderDatasetList('/data/datasets', [list.handler]);
    await screen.findByText(EMPTY);
    expect(list.calls.every((c) => c.url.searchParams.get('search') === null)).toBe(true);

    await user.type(screen.getByPlaceholderText(SEARCH), '소방');

    await expectListParam(list.calls, 'search', '소방');
    expect(screen.getByPlaceholderText(SEARCH)).toHaveValue('소방');
  });

  it('카테고리 칩을 누르면 categoryId 로 다시 조회한다', async () => {
    const list = listCapture(() => createPageResponse([]));
    const { user } = renderDatasetList('/data/datasets', [list.handler]);
    const group = await screen.findByRole('group', { name: '카테고리' });

    // 칩 묶음은 접힌 줄이라 뒤쪽 칩이 숨김일 수 있다 — 숨김 칩도 찾아 누른다
    await user.click(await within(group).findByRole('button', { name: '소방 데이터', hidden: true }));

    await expectListParam(list.calls, 'categoryId', '1');
  });

  it('칩을 고르면 목록 요청에 categoryId 가 실리고 「전체」를 누르면 빠진다 (WD-1138)', async () => {
    const list = listCapture(() => createPageResponse(createDatasets(2)));
    const { user } = renderDatasetList('/data/datasets?categoryId=3', [list.handler]);
    const group = await screen.findByRole('group', { name: '카테고리' });
    await expectListParam(list.calls, 'categoryId', '3');

    await user.click(within(group).getByRole('button', { name: '통계 데이터', hidden: true }));
    await expectListParam(list.calls, 'categoryId', '2');

    await user.click(within(group).getByRole('button', { name: '전체' }));
    await waitFor(() => expect(params().get('categoryId')).toBeNull());
    // 「전체」 뒤의 목록 요청에는 categoryId 가 없다 — 칩에서 고른 필터를 끈 요청이 실제로 나갔는지 본다
    await waitFor(() => expect(lastParam(list.calls, 'categoryId')).toBeNull());
  });

  it('출처·상태 필터를 고르면 originType·status 파라미터로 다시 조회한다', async () => {
    const list = listCapture(() => createPageResponse([]));
    const { user } = renderDatasetList('/data/datasets', [list.handler]);
    await screen.findByText(EMPTY);

    await user.click(screen.getByRole('combobox', { name: '출처 필터' }));
    await user.click(await screen.findByRole('option', { name: '원본' }));
    await expectListParam(list.calls, 'originType', 'SOURCE');

    await user.click(screen.getByRole('combobox', { name: '상태 필터' }));
    await user.click(await screen.findByRole('option', { name: '인증됨' }));
    await expectListParam(list.calls, 'status', 'CERTIFIED');
  });

  it('즐겨찾기 별을 누르면 원하는 상태(favorite=true)를 PUT 으로 보낸다 (WD-388)', async () => {
    const list = listCapture(() => createPageResponse(createDatasets(2)));
    const put = captureRequests('put', '/datasets/1/favorite', () => HttpResponse.json({ favorited: true }));
    const { user } = renderDatasetList('/data/datasets', [put.handler, list.handler]);
    // 필터 영역의 「즐겨찾기」 버튼과 행의 「데이터셋 1 즐겨찾기 추가」 버튼은 이름으로 구분한다
    expect(await screen.findByRole('button', { name: '즐겨찾기' })).toBeInTheDocument();

    const first = await screen.findByRole('row', { name: /데이터셋 1/ });
    await user.click(within(first).getByRole('button', { name: '데이터셋 1 즐겨찾기 추가' }));

    await waitFor(() => expect(put.calls).toHaveLength(1));
    expect(put.calls[0].url.pathname).toBe('/api/v1/datasets/1/favorite');
  });

  it('서버 오류(500)면 빈 목록 대신 기본 오류 문구와 「다시 시도」를 보인다 (WD-146)', async () => {
    const list = captureRequests('get', '/datasets', () => HttpResponse.json({}, { status: 500 }));
    renderDatasetList('/data/datasets', [
      http.get(API + '/dataset-categories', () => HttpResponse.json({}, { status: 500 })),
      list.handler,
    ]);

    await expectErrorRow('데이터셋 목록을 불러오지 못했습니다.', '다시 시도');
    expect(screen.queryByText(EMPTY)).not.toBeInTheDocument();
  });

  it('페이지네이션이 그려진다 — 행 10개와 다음·이전 페이지 버튼', async () => {
    const list = listCapture(() => createPageResponse(createDatasets(10), { totalElements: 25, totalPages: 3 }));
    renderDatasetList('/data/datasets', [list.handler]);

    await screen.findByRole('row', { name: /데이터셋 10/ });
    // 머리 행 1 + 데이터 10
    expect(screen.getAllByRole('row')).toHaveLength(11);
    expect(screen.getByRole('button', { name: '다음 페이지' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '이전 페이지' })).toBeInTheDocument();
  });

  it('검색 결과가 0건이면 검색어·안내 문구·「검색 초기화」가 보이고, 누르면 검색어가 비며 목록이 돌아온다 (#66)', async () => {
    const list = listCapture((url) => createPageResponse(url.searchParams.get('search') ? [] : createDatasets(5)));
    const { user } = renderDatasetList('/data/datasets', [list.handler]);
    await screen.findByRole('row', { name: /데이터셋 1/ });

    await user.type(screen.getByPlaceholderText(SEARCH), 'zzzzznoresult');

    expect(await findAnnouncedText((_, el) => el?.tagName === 'P' && el.textContent === "'zzzzznoresult'에 대한 결과가 없습니다.")).toBeInTheDocument();
    expect(screen.getByText('다른 키워드로 검색해 보세요.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '검색 초기화' }));

    expect(screen.getByPlaceholderText(SEARCH)).toHaveValue('');
    expect(await screen.findByRole('row', { name: /데이터셋 1/ })).toBeInTheDocument();
  });

  it('검색칸에 값이 있을 때만 「검색어 지우기」가 보이고, 누르면 검색어가 비며 버튼이 사라진다 (#66)', async () => {
    const list = listCapture(() => createPageResponse(createDatasets(2)));
    const { user } = renderDatasetList('/data/datasets', [list.handler]);
    await screen.findByRole('row', { name: /데이터셋 1/ });

    // 처음에는 지우기 버튼이 없다
    expect(screen.queryByRole('button', { name: '검색어 지우기' })).not.toBeInTheDocument();
    await user.type(screen.getByPlaceholderText(SEARCH), '소방');
    await user.click(await screen.findByRole('button', { name: '검색어 지우기' }));

    expect(screen.getByPlaceholderText(SEARCH)).toHaveValue('');
    expect(screen.queryByRole('button', { name: '검색어 지우기' })).not.toBeInTheDocument();
  });
});

/** 삭제 — E2E dataset-list.spec.ts 에서 옮김. 배경 클릭·포커스 복귀는 E2E(@input)에 남았다. */
describe('데이터셋 목록 — 삭제', () => {
  /** 쓰기·삭제 권한으로 목록을 올리고 '데이터셋 1' 행의 삭제 버튼을 눌러 확인 창을 연다 */
  async function openDelete(handlers: RequestHandler[], content = createDatasets(5)) {
    const view = renderDatasetList('/data/datasets', [
      ...handlers,
      http.get(API + '/datasets/:id/references', () => HttpResponse.json(createDatasetReferences())),
      http.get(API + '/datasets', () => HttpResponse.json(createPageResponse(content))),
    ], { permissions: DATASET_WRITE_PERMISSIONS });
    const row = await screen.findByRole('row', { name: /데이터셋 1/ });
    await view.user.click(within(row).getByRole('button', { name: / 삭제$/ }));
    const dialog = await screen.findByRole('alertdialog');
    // 참조 집계를 불러오는 동안 꺼져 있다가 켜진다
    await waitFor(() => expect(within(dialog).getByRole('button', { name: '삭제' })).toBeEnabled());
    return { ...view, dialog };
  }

  it('삭제 버튼을 누르면 삭제 확인 창이 열린다', async () => {
    const { dialog } = await openDelete([]);
    expect(within(dialog).getByText('데이터셋 삭제')).toBeInTheDocument();
  });

  it('마지막 페이지의 유일한 항목을 삭제하면 이전 페이지로 이동해 남은 항목을 보여준다 (#549)', async () => {
    const first = createDatasets(10);
    const last = createDataset({ id: 11, name: '데이터셋 11', tableName: 'dataset_11' });
    let deleted = false;
    const list = listCapture((url) => {
      const page = url.searchParams.get('page') ?? '0';
      if (!deleted) {
        return page === '1'
          ? createPageResponse([last], { page: 1, totalElements: 11, totalPages: 2 })
          : createPageResponse(first, { page: 0, totalElements: 11, totalPages: 2 });
      }
      return page === '1'
        ? createPageResponse([], { page: 1, totalElements: 10, totalPages: 1 })
        : createPageResponse(first, { page: 0, totalElements: 10, totalPages: 1 });
    });
    const del = captureRequests('delete', '/datasets/11', () => {
      deleted = true;
      return HttpResponse.json({});
    });
    const { user } = renderDatasetList('/data/datasets', [
      del.handler,
      http.get(API + '/datasets/:id/references', () => HttpResponse.json(createDatasetReferences())),
      list.handler,
    ], { permissions: DATASET_WRITE_PERMISSIONS });
    await screen.findByText('데이터셋 1', { exact: true });

    await user.click(screen.getByRole('button', { name: '2 페이지' }));
    const lastRow = await screen.findByRole('row', { name: /데이터셋 11/ });
    expect(params().get('page')).toBe('1');

    await user.click(within(lastRow).getByRole('button', { name: / 삭제$/ }));
    const dialog = await screen.findByRole('alertdialog');
    await waitFor(() => expect(within(dialog).getByRole('button', { name: '삭제' })).toBeEnabled());
    await user.click(within(dialog).getByRole('button', { name: '삭제' }));

    // page=0 으로 보정되어 URL 에서 page 파라미터가 제거되고 남은 항목이 보인다
    await waitFor(() => expect(params().get('page')).toBeNull());
    expect(await screen.findByText('데이터셋 10', { exact: true })).toBeInTheDocument();
    expect(screen.getByText('데이터셋 1', { exact: true })).toBeInTheDocument();
    expect(screen.queryByText(EMPTY)).not.toBeInTheDocument();
  });
});

/**
 * 최근 접근 카드 — E2E dataset-list.spec.ts 에서 옮김(상대 시간·사용자·테넌트 키·삭제·이름 동기화).
 * 상세 404 → 「목록으로」 흐름은 화면을 넘나들어 E2E(@flow)에 남았다.
 */
describe('데이터셋 목록 — 최근 접근', () => {
  const recentItem = (id: number, name: string, tableName: string, accessedAt = new Date().toISOString()) => ({
    id, name, tableName, accessedAt,
  });
  const seed = (key: string, items: unknown[]) => localStorage.setItem(key, JSON.stringify(items));
  const readIds = () =>
    (JSON.parse(localStorage.getItem('sfh-recent-datasets:1:1') ?? '[]') as { id: number }[]).map((d) => d.id);

  it('60일 전에 접근한 데이터셋에 「2개월 전」이 표시된다 (getRelativeTime)', async () => {
    const old = new Date(Date.now() - 60 * 24 * 60 * 60 * 1000).toISOString();
    seed('sfh-recent-datasets:1:1', [recentItem(99, '최근 접근 데이터셋', 'recent_ds', old)]);
    const list = listCapture(() => createPageResponse(createDatasets(5)));
    renderDatasetList('/data/datasets', [list.handler]);

    const region = await screen.findByRole('region', { name: '최근 접근' });
    expect(within(region).getByText(/개월 전/)).toBeInTheDocument();
  });

  it('현재 사용자·테넌트의 이력만 보이고 다른 테넌트·사용자·전역 키 이력은 보이지 않으며 전역 키는 지워진다', async () => {
    const item = (id: number, name: string) => [recentItem(id, name, 't_' + id)];
    seed('sfh-recent-datasets:1:1', item(11, '내 테넌트 데이터셋'));
    seed('sfh-recent-datasets:1:2', item(22, '다른 테넌트 데이터셋'));
    seed('sfh-recent-datasets:9:1', item(33, '다른 사용자 데이터셋'));
    seed('sfh-recent-datasets', item(44, '전역 키 데이터셋'));
    const list = listCapture(() => createPageResponse(createDatasets(5)));
    renderDatasetList('/data/datasets', [list.handler]);

    expect(await screen.findByText('내 테넌트 데이터셋')).toBeInTheDocument();
    expect(screen.queryByText('다른 테넌트 데이터셋')).not.toBeInTheDocument();
    expect(screen.queryByText('다른 사용자 데이터셋')).not.toBeInTheDocument();
    expect(screen.queryByText('전역 키 데이터셋')).not.toBeInTheDocument();
    // 어느 테넌트 것인지 가릴 수 없는 전역 키 잔재는 지워진다
    await waitFor(() => expect(localStorage.getItem('sfh-recent-datasets')).toBeNull());
  });

  it('목록에서 삭제에 성공하면 그 데이터셋 카드가 최근 접근에서 사라지고 저장 이력도 줄어든다 (WD-390)', async () => {
    seed('sfh-recent-datasets:1:1', [recentItem(1, '데이터셋 1', 'dataset_1'), recentItem(2, '데이터셋 2', 'dataset_2')]);
    const del = captureRequests('delete', '/datasets/1');
    const { user } = renderDatasetList('/data/datasets', [
      del.handler,
      http.get(API + '/datasets/:id/references', () => HttpResponse.json(createDatasetReferences())),
      http.get(API + '/datasets', () => HttpResponse.json(createPageResponse(createDatasets(5)))),
    ], { permissions: DATASET_WRITE_PERMISSIONS });
    const recent = await screen.findByRole('region', { name: '최근 접근' });
    expect(within(recent).getByText('dataset_1', { exact: true })).toBeInTheDocument();

    const row = await screen.findByRole('row', { name: /데이터셋 1 / });
    await user.click(within(row).getByRole('button', { name: / 삭제$/ }));
    const dialog = await screen.findByRole('alertdialog');
    await waitFor(() => expect(within(dialog).getByRole('button', { name: '삭제' })).toBeEnabled());
    await user.click(within(dialog).getByRole('button', { name: '삭제' }));

    await waitFor(() => expect(within(recent).queryByText('dataset_1', { exact: true })).not.toBeInTheDocument());
    expect(within(recent).getByText('dataset_2', { exact: true })).toBeInTheDocument();
    await waitFor(() => expect(readIds()).toEqual([2]));
  });

  it('이름을 바꾼 데이터셋은 최근 접근 카드에도 지금 목록의 이름으로 보이고 저장 이력도 고쳐진다 (WD-390)', async () => {
    // 저장된 이력은 옛 이름 — 목록 응답(createDatasets)의 id 3 은 「데이터셋 3」 이다
    seed('sfh-recent-datasets:1:1', [recentItem(3, '옛 이름', 'old_table')]);
    const list = listCapture(() => createPageResponse(createDatasets(5)));
    renderDatasetList('/data/datasets', [list.handler]);

    const recent = await screen.findByRole('region', { name: '최근 접근' });
    await waitFor(() => expect(within(recent).getByText('데이터셋 3', { exact: true })).toBeInTheDocument());
    expect(within(recent).getByText('dataset_3', { exact: true })).toBeInTheDocument();
    expect(within(recent).queryByText('옛 이름')).not.toBeInTheDocument();
    await waitFor(() => {
      expect(JSON.parse(localStorage.getItem('sfh-recent-datasets:1:1') ?? '[]')[0]?.name).toBe('데이터셋 3');
    });
  });
});

/**
 * 필터·보기 옵션 — E2E dataset-list-filters.spec.ts 에서 옮김(배지·저장방식·즐겨찾기·미리보기·필터 이름·임시 데이터셋 보기·필터 0건).
 * 남긴 것: 비활성 보기 옵션 호버 툴팁(@input), 새로고침 뒤 showTemp 복원(@platform).
 */
describe('데이터셋 목록 — 필터와 배지', () => {
  const datasets = [
    createDataset({ id: 1, name: '원본 데이터셋 — 인증', storageType: 'TABLE', originType: 'SOURCE', status: 'CERTIFIED', isFavorite: true, tags: ['공공', '화재', '2026', '중요', '정기'] }),
    createDataset({ id: 2, name: '파생 데이터셋 — 사용중단', storageType: 'TABLE', originType: 'DERIVED', status: 'DEPRECATED', isFavorite: false, tags: [] }),
    createDataset({ id: 3, name: '임시 데이터셋', storageType: 'TABLE', originType: 'TEMP', status: 'NONE', isFavorite: false, tags: ['임시'] }),
  ];

  it('CERTIFIED/DEPRECATED 배지와 출처 배지가 렌더되고 태그가 3개를 넘으면 +N 이 보인다', async () => {
    const list = listCapture(() => createPageResponse(datasets));
    renderDatasetList('/data/datasets', [list.handler]);

    expect(await screen.findByText(/Certified/)).toBeInTheDocument();
    expect(screen.getByText(/Deprecated/)).toBeInTheDocument();
    expect(screen.getAllByText('원본', { exact: true }).length).toBeGreaterThan(0);
    expect(screen.getAllByText('파생', { exact: true }).length).toBeGreaterThan(0);
    // 「임시」는 태그 배지와 출처 배지 양쪽에 있을 수 있어 하나 이상이면 된다
    expect(screen.getAllByText('임시', { exact: true }).length).toBeGreaterThan(0);
    // 태그 5개 → 앞 3개 뒤 「+2」
    expect(screen.getByText('+2')).toBeInTheDocument();
  });

  it('DOCUMENT 유형 데이터셋이 「문서」 배지로 렌더링된다', async () => {
    const doc = createDataset({ id: 10, name: '문서 데이터셋 — 소방청 고시', storageType: 'DOCUMENT', originType: 'SOURCE', tags: [] });
    const list = listCapture(() => createPageResponse([doc]));
    renderDatasetList('/data/datasets', [list.handler]);

    const row = await screen.findByRole('row', { name: /문서 데이터셋 — 소방청 고시/ });
    expect(within(row).getByText('문서', { exact: true })).toBeInTheDocument();
  });

  it('저장방식 필터에서 「문서」를 고르면 storageType=DOCUMENT 로 다시 조회한다', async () => {
    const list = listCapture(() => createPageResponse(datasets));
    const { user } = renderDatasetList('/data/datasets', [list.handler]);
    await screen.findByText(/Certified/);

    await user.click(screen.getByRole('combobox', { name: '저장 방식 필터' }));
    await user.click(await screen.findByRole('option', { name: '문서' }));

    await expectListParam(list.calls, 'storageType', 'DOCUMENT');
  });

  it('즐겨찾기 필터 버튼을 누르면 favoriteOnly=true 로 다시 조회한다', async () => {
    const list = listCapture(() => createPageResponse(datasets));
    const { user } = renderDatasetList('/data/datasets', [list.handler]);
    await screen.findByText(/Certified/);

    await user.click(screen.getByRole('button', { name: '즐겨찾기' }));

    await expectListParam(list.calls, 'favoriteOnly', 'true');
  });

  it('저장 방식·출처·상태·보안 등급 필터에 이름이 있어 값을 고른 뒤에도 읽히고, 고른 값이 보인다 (WD-398)', async () => {
    const list = listCapture(() => createPageResponse(datasets));
    const { user } = renderDatasetList('/data/datasets', [list.handler]);
    await screen.findByText(/Certified/);

    for (const name of ['저장 방식 필터', '출처 필터', '상태 필터', '보안 등급 필터']) {
      expect(screen.getByRole('combobox', { name })).toBeInTheDocument();
    }
    await user.click(screen.getByRole('combobox', { name: '출처 필터' }));
    await user.click(await screen.findByRole('option', { name: '원본' }));
    await expectListParam(list.calls, 'originType', 'SOURCE');
    expect(screen.getByRole('combobox', { name: '출처 필터' })).toHaveTextContent('원본');
  });
});

/** 저장방식 필터 — 파일 (WD-760): 선택지가 저장 방식 라벨 맵에서 만들어져 「파일」이 있고, 각 선택이 URL·API 의 storageType 으로 이어진다 */
describe('데이터셋 목록 — 저장방식 필터 파일 (WD-760)', () => {
  const mixed = [
    createDataset({ id: 21, name: '출동 통계 테이블', storageType: 'TABLE', originType: 'SOURCE', tags: [] }),
    createDataset({ id: 22, name: '점검 보고서 문서', storageType: 'DOCUMENT', originType: 'SOURCE', tags: [] }),
    createDataset({ id: 23, name: '현장 사진 파일', storageType: 'FILE', originType: 'SOURCE', tags: [] }),
  ];
  /** 서버처럼 storageType 파라미터로 걸러 돌려준다 */
  const filtered = () =>
    listCapture((url) => {
      const st = url.searchParams.get('storageType');
      return createPageResponse(st ? mixed.filter((d) => d.storageType === st) : mixed);
    });
  const choose = async (user: ScreenResult['user'], label: string) => {
    await user.click(screen.getByRole('combobox', { name: '저장 방식 필터' }));
    await user.click(await screen.findByRole('option', { name: label }));
  };

  it('선택지는 전체 저장방식·테이블·문서·파일 순서다', async () => {
    const list = filtered();
    const { user } = renderDatasetList('/data/datasets', [list.handler]);
    await screen.findByRole('row', { name: /출동 통계 테이블/ });

    await user.click(screen.getByRole('combobox', { name: '저장 방식 필터' }));
    const options = await screen.findAllByRole('option');
    expect(options.map((o) => o.textContent)).toEqual(['전체 저장방식', '테이블', '문서', '파일']);
  });

  it('「파일」을 고르면 URL·API 에 storageType=FILE 이 실리고 FILE 데이터셋만 보인다', async () => {
    const list = filtered();
    const { user } = renderDatasetList('/data/datasets', [list.handler]);
    // 필터 전에는 세 저장 방식이 모두 보인다
    expect(await screen.findByRole('row', { name: /출동 통계 테이블/ })).toBeInTheDocument();
    expect(screen.getByRole('row', { name: /현장 사진 파일/ })).toBeInTheDocument();

    await choose(user, '파일');

    await waitFor(() => expect(window.location.search).toMatch(/[?&]storageType=FILE(&|$)/));
    await expectListParam(list.calls, 'storageType', 'FILE');
    const fileRow = await screen.findByRole('row', { name: /현장 사진 파일/ });
    expect(within(fileRow).getByText('파일', { exact: true })).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('row', { name: /출동 통계 테이블/ })).not.toBeInTheDocument());
    expect(screen.queryByRole('row', { name: /점검 보고서 문서/ })).not.toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: '저장 방식 필터' })).toHaveTextContent('파일');
  });

  it('「테이블」·「문서」 선택도 그대로 storageType 으로 거른다', async () => {
    const list = filtered();
    const { user } = renderDatasetList('/data/datasets', [list.handler]);
    await screen.findByRole('row', { name: /현장 사진 파일/ });

    await choose(user, '테이블');
    await waitFor(() => expect(window.location.search).toMatch(/[?&]storageType=TABLE(&|$)/));
    await expectListParam(list.calls, 'storageType', 'TABLE');
    expect(await screen.findByRole('row', { name: /출동 통계 테이블/ })).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('row', { name: /현장 사진 파일/ })).not.toBeInTheDocument());
    expect(screen.queryByRole('row', { name: /점검 보고서 문서/ })).not.toBeInTheDocument();

    await choose(user, '문서');
    await waitFor(() => expect(window.location.search).toMatch(/[?&]storageType=DOCUMENT(&|$)/));
    await expectListParam(list.calls, 'storageType', 'DOCUMENT');
    expect(await screen.findByRole('row', { name: /점검 보고서 문서/ })).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('row', { name: /출동 통계 테이블/ })).not.toBeInTheDocument());
    expect(screen.queryByRole('row', { name: /현장 사진 파일/ })).not.toBeInTheDocument();
  });

  it('URL 로 storageType=FILE 을 열면 필터가 「파일」로 복원되고 API 에도 실린다', async () => {
    const list = filtered();
    renderDatasetList('/data/datasets?storageType=FILE', [list.handler]);

    await expectListParam(list.calls, 'storageType', 'FILE');
    expect(await screen.findByRole('row', { name: /현장 사진 파일/ })).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: '저장 방식 필터' })).toHaveTextContent('파일');
    expect(screen.queryByRole('row', { name: /출동 통계 테이블/ })).not.toBeInTheDocument();
  });
});

/** 미리보기 다이얼로그 — #111 샘플 크기·dataType 보조 표시, #667 TIMESTAMP/BOOLEAN 가공 */
describe('데이터셋 목록 — 미리보기', () => {
  const col = (id: number, columnName: string, displayName: string, dataType: string) => ({
    id, columnName, displayName, dataType, maxLength: null, isNullable: false, isIndexed: false, isPrimaryKey: false, description: null, columnOrder: id - 1,
  });
  /** 1번 데이터셋 한 건 목록 + 미리보기가 읽는 /datasets/1/data */
  async function openPreview(respond: (url: URL) => unknown) {
    const list = listCapture(() => createPageResponse([createDataset({ id: 1, name: '원본 데이터셋', tags: [] })]));
    const data = captureRequests('get', '/datasets/1/data', (call) => HttpResponse.json(respond(call.url) as Record<string, unknown>));
    const view = renderDatasetList('/data/datasets', [data.handler, list.handler]);
    const row = await screen.findByRole('row', { name: /원본 데이터셋/ });
    await view.user.click(within(row).getByRole('button', { name: '원본 데이터셋 미리보기' }));
    const dialog = await screen.findByRole('dialog');
    return { ...view, data, dialog };
  }

  it('미리보기 버튼을 누르면 미리보기 다이얼로그가 열린다', async () => {
    const { dialog } = await openPreview(() => ({ columns: [], rows: [], page: 0, size: 5, totalElements: 0, totalPages: 0 }));
    expect(within(dialog).getByText('미리보기: 원본 데이터셋')).toBeInTheDocument();
  });

  it('샘플 크기 셀렉트를 바꾸면 size 파라미터가 API 에 전달되고 컬럼 헤더에 dataType 이 보인다 (#111)', async () => {
    const { user, data, dialog } = await openPreview((url) => {
      const size = Number(url.searchParams.get('size') ?? 0);
      return {
        columns: [col(1, 'name', '이름', 'VARCHAR')],
        rows: Array.from({ length: size }, (_, i) => ({ name: 'row' + i })),
        page: 0, size, totalElements: 100, totalPages: Math.ceil(100 / Math.max(size, 1)),
      };
    });
    // 초기 진입: size=5 가 전달된다
    await expectListParam(data.calls, 'size', '5');
    expect(await within(dialog).findByText('VARCHAR')).toBeInTheDocument();

    await user.click(within(dialog).getByRole('combobox', { name: '샘플 크기' }));
    await user.click(await screen.findByRole('option', { name: '50행' }));

    await expectListParam(data.calls, 'size', '50');
  });

  it('TIMESTAMP/BOOLEAN 값이 데이터 탭과 같이 가공되고 VARCHAR 는 원문 그대로다 (#667)', async () => {
    const { dialog } = await openPreview(() => ({
      columns: [col(1, 'occurredAt', '발생일시', 'TIMESTAMP'), col(2, 'extinguished', '진화 완료', 'BOOLEAN'), col(3, 'address', '주소', 'VARCHAR')],
      rows: [{ occurredAt: '2026-05-17T01:00:00', extinguished: true, address: '서울특별시 중구' }],
      page: 0, size: 5, totalElements: 1, totalPages: 1,
    }));
    // TIMESTAMP: 원문 ISO 문자열이 아니라 로컬 표기로 보이고, 오프셋 없는 값은 벽시계 그대로다(WD-2056)
    // 로컬 성분으로 만들어 ICU 의 「오전/AM」 차이와 무관하고, 시간대 밀림은 잡는다
    const expected = new Intl.DateTimeFormat('ko-KR', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(2026, 4, 17, 1, 0));
    expect(await within(dialog).findByText(expected, { exact: true })).toBeInTheDocument();
    expect(within(dialog).queryByText('2026-05-17T01:00:00')).not.toBeInTheDocument();
    // BOOLEAN: 원문 "true" 대신 체크마크
    expect(within(dialog).queryByText('true', { exact: true })).not.toBeInTheDocument();
    expect(within(dialog).getByText('✓', { exact: true })).toBeInTheDocument();
    // VARCHAR 는 원문 그대로
    expect(within(dialog).getByText('서울특별시 중구')).toBeInTheDocument();
  });
});

/**
 * 임시(TEMP) 데이터셋 기본 숨김 + 「임시 데이터셋 보기」 보기 옵션 (WD-754·WD-776·WD-1118).
 * 서버는 includeTemp 기본 false 로 TEMP 를 숨기고 originType 을 직접 고르면 그 값이 우선한다 — 모킹 서버가 이 계약대로 거른다.
 */
describe('데이터셋 목록 — 임시 데이터셋 보기', () => {
  const all = [
    createDataset({ id: 11, name: '화재 출동 원본', originType: 'SOURCE', tags: [] }),
    createDataset({ id: 12, name: '월별 출동 집계', originType: 'DERIVED', tags: [] }),
    createDataset({ id: 13, name: 'tmp_step_정제', originType: 'TEMP', tags: [] }),
    createDataset({ id: 14, name: 'tmp_step_조인', originType: 'TEMP', tags: [] }),
  ];
  const tempNames = ['tmp_step_정제', 'tmp_step_조인'];
  const nonTempNames = ['화재 출동 원본', '월별 출동 집계'];
  const SHOW_TEMP = '임시 데이터셋 보기';
  const ORIGIN_HINT = '출처 필터를 고르면 그 출처의 데이터셋만 보여 이 옵션은 쓰이지 않습니다';

  /** 서버 계약대로 거르는 목록 — originType 우선, 없으면 includeTemp=true 일 때만 TEMP 포함 */
  const serverLike = (rows = all) =>
    listCapture((url) => {
      const origin = url.searchParams.get('originType');
      const includeTemp = url.searchParams.get('includeTemp') === 'true';
      return createPageResponse(origin ? rows.filter((d) => d.originType === origin) : rows.filter((d) => includeTemp || d.originType !== 'TEMP'));
    });
  /**
   * 대기 한도 — 전체 vitest 병렬 부하에서는 출처 변경 뒤 재조회·렌더가 기본 1초를 넘길 수 있다(WD-1560, 선례 WD-1481).
   * 이 describe 의 findBy*·waitFor 모두에 걸리도록 describe 범위에서만 asyncUtilTimeout 을 5초로 올리고 끝나면 되돌린다
   * (전역으로 올리면 다른 시험의 실제 회귀 보고까지 느려진다). 대기는 통과 즉시 끝나 평소 시간은 그대로고,
   * 단언 하나가 실제로 깨지면 시험 한도(30초) 안에 그 단언이 보고된다.
   * react-router 7 은 탐색을 startTransition 으로 적용해 주소가 먼저 바뀌고 화면 커밋이 늦을 수 있어,
   * 주소·요청 변경을 기다린 직후의 화면 상태 단언도 waitFor 로 감싼다.
   */
  let prevAsyncUtilTimeout: number;
  beforeAll(() => {
    prevAsyncUtilTimeout = getConfig().asyncUtilTimeout;
    configure({ asyncUtilTimeout: 5_000 });
  });
  afterAll(() => {
    configure({ asyncUtilTimeout: prevAsyncUtilTimeout });
  });
  /** 목록 표 안 이름 링크로 보이는 것·안 보이는 것을 확인한다 */
  async function expectRowNames(visible: string[], hidden: string[]) {
    const table = screen.getByRole('table', { name: '데이터셋 목록' });
    for (const name of visible) expect(await within(table).findByRole('link', { name })).toBeInTheDocument();
    for (const name of hidden) await waitFor(() => expect(within(table).queryByRole('link', { name })).not.toBeInTheDocument());
  }
  const toggle = () => screen.getByRole('button', { name: SHOW_TEMP });

  it('기본 목록은 includeTemp 를 싣지 않고 임시 데이터셋을 숨기며 건수도 숨긴 결과 기준이다', async () => {
    const list = serverLike();
    renderDatasetList('/data/datasets', [list.handler]);

    await expectRowNames(nonTempNames, tempNames);
    expect(screen.getByText('총 2건', { exact: false })).toBeInTheDocument();
    expect(toggle()).toHaveAttribute('aria-pressed', 'false');
    expect(list.calls.length).toBeGreaterThan(0);
    expect(list.calls.every((c) => c.url.searchParams.get('includeTemp') === null)).toBe(true);
    expect(window.location.search).not.toMatch(/showTemp=/);
  });

  it('「임시 데이터셋 보기」를 켜면 URL showTemp=1·요청 includeTemp=true 로 임시가 함께 보이고, 끄면 다시 숨는다', async () => {
    const list = serverLike();
    const { user } = renderDatasetList('/data/datasets', [list.handler]);
    await expectRowNames(nonTempNames, tempNames);

    await user.click(toggle());

    await waitFor(() => expect(window.location.search).toMatch(/[?&]showTemp=1(&|$)/));
    await waitFor(() => expect(toggle()).toHaveAttribute('aria-pressed', 'true'));
    await waitFor(() => expect(lastParam(list.calls, 'includeTemp')).toBe('true'));
    await expectRowNames([...nonTempNames, ...tempNames], []);
    expect(screen.getByText('총 4건', { exact: false })).toBeInTheDocument();
    // 임시 행의 출처 배지가 「임시」로 그려진다
    expect(within(screen.getByRole('row', { name: /tmp_step_정제/ })).getByText('임시', { exact: true })).toBeInTheDocument();

    // 다시 누르면 URL 에서 빠지고 처음 결과로 돌아가 임시가 숨는다 — 같은 조건의 첫 응답이 캐시에 있어 재요청은 안 나갈 수 있다
    await user.click(toggle());
    await waitFor(() => expect(window.location.search).not.toMatch(/showTemp=/));
    expect(toggle()).toHaveAttribute('aria-pressed', 'false');
    await expectRowNames(nonTempNames, tempNames);
    expect(screen.getByText('총 2건', { exact: false })).toBeInTheDocument();
  });

  it('?showTemp=1 로 직접 들어오면 보기 옵션이 켜진 채 다른 필터와 함께 요청되고, 출처를 고르면 includeTemp 는 싣지 않는다', async () => {
    const list = serverLike();
    const { user } = renderDatasetList('/data/datasets?showTemp=1&storageType=TABLE', [list.handler]);

    await waitFor(() => expect(toggle()).toHaveAttribute('aria-pressed', 'true'));
    await expectRowNames([...nonTempNames, ...tempNames], []);
    await waitFor(() => expect(lastParam(list.calls, 'includeTemp')).toBe('true'));
    expect(lastParam(list.calls, 'storageType')).toBe('TABLE');

    // 출처 필터를 고르면 서버가 그쪽을 우선하므로 includeTemp 는 싣지 않는다 — 같은 결과로 요청·캐시가 갈리지 않게
    await user.click(screen.getByRole('combobox', { name: '출처 필터' }));
    await user.click(await screen.findByRole('option', { name: '원본' }));
    await waitFor(() => expect(lastParam(list.calls, 'originType')).toBe('SOURCE'));
    expect(lastParam(list.calls, 'includeTemp')).toBeNull();
    expect(window.location.search).toMatch(/showTemp=1/);
  });

  it('출처 필터가 「임시」면 보기 옵션이 비활성·눌림으로 보이고 originType=TEMP 로 임시만 보인다, 「전체」로 되돌리면 살아난다', async () => {
    const list = serverLike();
    const { user } = renderDatasetList('/data/datasets', [list.handler]);
    await expectRowNames(nonTempNames, tempNames);
    expect(toggle()).toBeEnabled();

    await user.click(screen.getByRole('combobox', { name: '출처 필터' }));
    await user.click(await screen.findByRole('option', { name: '임시' }));

    await waitFor(() => expect(lastParam(list.calls, 'originType')).toBe('TEMP'));
    expect(lastParam(list.calls, 'includeTemp')).toBeNull();
    await expectRowNames(tempNames, nonTempNames);
    // 요청이 나간 뒤에도 화면 커밋이 늦을 수 있어 상태 단언을 한 번에 기다린다
    await waitFor(() => {
      expect(screen.getByText('총 2건', { exact: false })).toBeInTheDocument();
      expect(toggle()).toBeDisabled();
      // 공용 래퍼(role=group)가 「동작 — 사유」 이름으로 사유를 알린다(호버 툴팁은 E2E @input)
      expect(screen.getByRole('group', { name: SHOW_TEMP + ' — ' + ORIGIN_HINT })).toBeInTheDocument();
      // 지금 목록에 임시가 보이므로 눌린 모양으로 보인다
      expect(toggle()).toHaveAttribute('aria-pressed', 'true');
    });

    await user.click(screen.getByRole('combobox', { name: '출처 필터' }));
    await user.click(await screen.findByRole('option', { name: '전체 출처' }));
    await waitFor(() => expect(window.location.search).not.toMatch(/originType=/));
    // 주소가 먼저 바뀌고 화면 커밋은 늦을 수 있다 — 「없음」 단언도 같은 waitFor 안에 두어 커밋을 기다리게 한다
    await waitFor(() => {
      expect(toggle()).toBeEnabled();
      expect(toggle()).toHaveAttribute('aria-pressed', 'false');
      expect(screen.queryByRole('group', { name: SHOW_TEMP + ' — ' + ORIGIN_HINT })).not.toBeInTheDocument();
    });
    await expectRowNames(nonTempNames, tempNames);
  });

  it('출처 필터가 「원본」이면 보기 옵션이 비활성·이유 안내되고 빈 목록 안내에 토글 문장이 없다 (WD-776)', async () => {
    // 임시만 있는 테넌트 — 출처 「원본」으로 거르면 0건이 된다
    const list = serverLike(all.filter((d) => d.originType === 'TEMP'));
    const { user } = renderDatasetList('/data/datasets', [list.handler]);
    expect(toggle()).toBeEnabled();
    expect(await findAnnouncedText(TEMP_HINT, { exact: false })).toBeInTheDocument();

    await user.click(screen.getByRole('combobox', { name: '출처 필터' }));
    await user.click(await screen.findByRole('option', { name: '원본' }));

    // 요청은 출처만 싣고 includeTemp 는 싣지 않는다
    await waitFor(() => expect(lastParam(list.calls, 'originType')).toBe('SOURCE'));
    expect(lastParam(list.calls, 'includeTemp')).toBeNull();
    // 토글: 비활성 + 눌리지 않음 + 이유(접근 이름) — 요청이 나간 뒤에도 화면 커밋이 늦을 수 있어 한 번에 기다린다
    await waitFor(() => {
      expect(toggle()).toBeDisabled();
      expect(toggle()).toHaveAttribute('aria-pressed', 'false');
      expect(screen.getByRole('group', { name: SHOW_TEMP + ' — ' + ORIGIN_HINT })).toBeInTheDocument();
    });
    // 빈 목록 안내: 출처 필터는 필터라 「조건에 맞는…」(WD-879), 따를 수 없는 임시 안내 문장은 없다
    expect(await findAnnouncedText('조건에 맞는 데이터셋이 없습니다.', { exact: true })).toBeInTheDocument();
    expect(screen.queryByText(TEMP_HINT, { exact: false })).not.toBeInTheDocument();
    expect(screen.queryByText('임시 데이터셋은 결과에 포함되지 않았습니다.', { exact: false })).not.toBeInTheDocument();

    // 출처를 「전체」로 되돌리면 토글이 살아나고 안내 문장도 돌아온다
    await user.click(screen.getByRole('combobox', { name: '출처 필터' }));
    await user.click(await screen.findByRole('option', { name: '전체 출처' }));
    await waitFor(() => expect(window.location.search).not.toMatch(/originType=/));
    // 「없음」 단언은 주소 변경 뒤 화면 커밋을 기다리도록 「활성」 단언과 같은 waitFor 안에 둔다
    await waitFor(() => {
      expect(toggle()).toBeEnabled();
      expect(screen.queryByRole('group', { name: SHOW_TEMP + ' — ' + ORIGIN_HINT })).not.toBeInTheDocument();
    });
    expect(await findAnnouncedText(TEMP_HINT, { exact: false })).toBeInTheDocument();
  });

  it('임시만 있어 기본 목록이 비면 「임시 데이터셋 보기」로 볼 수 있다고 안내하고, 켜면 안내 없이 임시가 보인다', async () => {
    const list = serverLike(all.filter((d) => d.originType === 'TEMP'));
    const { user } = renderDatasetList('/data/datasets', [list.handler]);
    expect(await findAnnouncedText(TEMP_HINT, { exact: false })).toBeInTheDocument();

    await user.click(toggle());

    await expectRowNames(tempNames, []);
    expect(screen.queryByText(TEMP_HINT, { exact: false })).not.toBeInTheDocument();
  });
});

/** 필터 결과 0건 (WD-879·WD-1118) — 「조건에 맞는 데이터셋이 없습니다」·「필터 초기화」·임시 안내 */
describe('데이터셋 목록 — 필터 결과 0건', () => {
  const EMPTY_CAT = 99;
  const FILTER_ZERO = '조건에 맞는 데이터셋이 없습니다.';
  const all = [
    createDataset({ id: 21, name: '화재 출동 원본', originType: 'SOURCE', tags: [] }),
    createDataset({ id: 22, name: '월별 출동 집계', originType: 'DERIVED', tags: [] }),
  ];
  const categories = http.get(API + '/dataset-categories', () => HttpResponse.json([createCategory({ id: 1, name: '화재' }), createCategory({ id: EMPTY_CAT, name: '빈 카테고리' })]));
  /** 카테고리 99·즐겨찾기·검색어가 걸리면 0건, 그 밖엔 전부 */
  const zeroForFilters = () =>
    listCapture((url) =>
      createPageResponse(
        url.searchParams.get('categoryId') === String(EMPTY_CAT) || url.searchParams.get('favoriteOnly') === 'true' || url.searchParams.get('search') !== null ? [] : all,
      ),
    );
  /** 「새 데이터셋 만들기」 가 없는 이유가 권한이 아니라 필터 때문임을 보이려고 쓰기 권한을 준다 */
  const render = (path: string, handler: RequestHandler) => renderDatasetList(path, [categories, handler], { permissions: DATASET_WRITE_PERMISSIONS });

  it('카테고리 필터로 0건이면 조건 문구와 필터 초기화를 보이고, 누르면 필터 없이 다시 불러 목록이 보인다', async () => {
    const list = zeroForFilters();
    const { user } = render('/data/datasets?categoryId=' + EMPTY_CAT, list.handler);
    expect(await screen.findByRole('button', { name: '빈 카테고리' })).toHaveAttribute('aria-pressed', 'true');

    const message = await findAnnouncedText(FILTER_ZERO, { exact: false });
    expect(message.closest('[role="status"]')).not.toBeNull();
    expect(screen.getByRole('button', { name: '필터 초기화' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '새 데이터셋 만들기' })).not.toBeInTheDocument();
    // WD-1118 — 필터가 걸린 0건에서는 결과를 약속하지 않는 임시 안내를 보인다(기존 문장은 없다)
    expect(screen.queryByText(TEMP_HINT, { exact: false })).not.toBeInTheDocument();
    expect(screen.getByText(TEMP_HINT_FILTERED, { exact: false })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '필터 초기화' }));

    await waitFor(() => expect(lastParam(list.calls, 'categoryId')).toBeNull());
    expect(window.location.search).not.toMatch(/categoryId=/);
    expect(await screen.findByRole('link', { name: '화재 출동 원본' })).toBeInTheDocument();
  });

  it('즐겨찾기만 켜서 0건이어도 같은 조건 문구와 필터 초기화를 보이고, 초기화하면 목록이 돌아온다', async () => {
    const list = zeroForFilters();
    const { user } = render('/data/datasets', list.handler);
    expect(await screen.findByRole('link', { name: '화재 출동 원본' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '즐겨찾기' }));

    expect(await findAnnouncedText(FILTER_ZERO, { exact: false })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '필터 초기화' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '새 데이터셋 만들기' })).not.toBeInTheDocument();
    expect(screen.queryByText(TEMP_HINT, { exact: false })).not.toBeInTheDocument();
    expect(screen.getByText(TEMP_HINT_FILTERED, { exact: false })).toBeInTheDocument();

    // 필터 없는 목록이 이미 캐시에 있는 실제 흐름 — 초기화하면 (재요청 없이도) 목록이 돌아온다
    await user.click(screen.getByRole('button', { name: '필터 초기화' }));
    await waitFor(() => expect(window.location.search).not.toMatch(/favorite=/));
    expect(await screen.findByRole('link', { name: '화재 출동 원본' })).toBeInTheDocument();
    expect(screen.queryByText(FILTER_ZERO, { exact: false })).not.toBeInTheDocument();
  });

  it('필터 0건에서 임시 안내는 결과를 약속하지 않고, 토글을 켜면 임시 데이터셋이 찾아져 안내가 사라진다 (WD-1118)', async () => {
    const tempRow = createDataset({ id: 31, name: '임시 단계 산출물', originType: 'TEMP', tags: [] });
    // 빈 카테고리에는 임시 데이터셋만 있다 — includeTemp=true 일 때만 내려준다
    const list = listCapture((url) => createPageResponse(url.searchParams.get('includeTemp') === 'true' ? [tempRow] : []));
    const { user } = render('/data/datasets?categoryId=' + EMPTY_CAT, list.handler);
    expect(await findAnnouncedText(FILTER_ZERO, { exact: false })).toBeInTheDocument();
    expect(screen.getByText(TEMP_HINT_FILTERED, { exact: false })).toBeInTheDocument();
    expect(screen.queryByText(TEMP_HINT, { exact: false })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '임시 데이터셋 보기' }));

    await waitFor(() => expect(lastParam(list.calls, 'includeTemp')).toBe('true'));
    expect(lastParam(list.calls, 'categoryId')).toBe(String(EMPTY_CAT));
    expect(await screen.findByRole('link', { name: '임시 단계 산출물' })).toBeInTheDocument();
    expect(screen.queryByText(TEMP_HINT_FILTERED, { exact: false })).not.toBeInTheDocument();
  });

  it('필터 초기화는 여섯 필터를 지우고 정렬·페이지 크기·임시 보기는 남긴다', async () => {
    const list = zeroForFilters();
    const { user } = render(
      '/data/datasets?categoryId=' + EMPTY_CAT + '&favorite=true&storageType=TABLE&originType=SOURCE&status=ACTIVE&securityLevel=1&sort=name&order=asc&size=20&showTemp=1',
      list.handler,
    );

    await user.click(await screen.findByRole('button', { name: '필터 초기화' }));

    await waitFor(() => expect(window.location.search).not.toMatch(/categoryId=/));
    for (const gone of ['favorite', 'storageType', 'originType', 'status', 'securityLevel']) {
      expect(window.location.search).not.toMatch(new RegExp(gone + '='));
    }
    for (const kept of ['sort=name', 'order=asc', 'size=20', 'showTemp=1']) {
      expect(window.location.search).toContain(kept);
    }
  });

  it('favorite=false 링크로 빈 목록에 들어오면 필터 0건이 아니라 첫 사용 빈 상태다', async () => {
    // 요청은 favoriteOnly 를 'true' 일 때만 싣는다 — favorite=false 는 즐겨찾기 필터가 아니다
    const list = listCapture(() => createPageResponse([]));
    render('/data/datasets?favorite=false', list.handler);

    expect(await screen.findByRole('button', { name: '즐겨찾기' })).toHaveAttribute('aria-pressed', 'false');
    expect(await findAnnouncedText(EMPTY, { exact: false })).toBeInTheDocument();
    expect(lastParam(list.calls, 'favoriteOnly')).toBeNull();
    expect(screen.queryByText(FILTER_ZERO, { exact: false })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '필터 초기화' })).not.toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: '새 데이터셋 만들기' }).length).toBeGreaterThan(0);
  });

  it('검색어와 필터가 함께 걸린 0건은 검색 결과 안내만 보인다', async () => {
    const list = zeroForFilters();
    render('/data/datasets?q=없는말&categoryId=' + EMPTY_CAT, list.handler);

    expect(await screen.findByRole('button', { name: '검색 초기화' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '필터 초기화' })).not.toBeInTheDocument();
  });
});

/**
 * URL 동기화 — E2E dataset-list-url-sync.spec.ts 에서 옮김(검색·상태·즐겨찾기·분류 칩 주소 반영).
 * 남긴 것: 새로고침 복원(@platform), 사이드바·뒤로가기와 겨루는 시험(@flow), 한 작업 안 연타 중 사이드바·상세 이동이 낀 시험(@flow).
 */
describe('데이터셋 목록 — URL 동기화 (#94)', () => {
  const datasets = [
    createDataset({ id: 1, name: '고객 데이터셋', storageType: 'TABLE', originType: 'SOURCE', status: 'CERTIFIED' }),
    createDataset({ id: 2, name: '주문 데이터셋', storageType: 'TABLE', originType: 'DERIVED', status: 'NONE' }),
  ];
  const listOf = () => listCapture(() => createPageResponse(datasets));

  it('검색어를 입력하면 URL 에 q 파라미터가 추가된다', async () => {
    const list = listOf();
    const { user } = renderDatasetList('/data/datasets', [list.handler]);
    await screen.findByRole('row', { name: /고객 데이터셋/ });

    await user.type(screen.getByPlaceholderText(SEARCH), '고객');

    await waitFor(() => expect(params().get('q')).toBe('고객'));
  });

  it('URL 의 q 로 직접 진입하면 입력칸에 검색어가 복원되고 search 로 조회한다', async () => {
    const list = listOf();
    renderDatasetList('/data/datasets?q=고객', [list.handler]);

    expect(await screen.findByPlaceholderText(SEARCH)).toHaveValue('고객');
    await expectListParam(list.calls, 'search', '고객');
  });

  it('상태 필터 URL 로 직접 진입하면 SELECT 가 해당 값으로 복원된다', async () => {
    const list = listOf();
    renderDatasetList('/data/datasets?status=CERTIFIED', [list.handler]);

    expect(await screen.findByRole('combobox', { name: '상태 필터' })).toHaveTextContent('인증됨');
    await expectListParam(list.calls, 'status', 'CERTIFIED');
  });

  it('즐겨찾기 토글 시 URL 에 favorite=true 가 추가되고 해제 시 제거된다', async () => {
    const list = listOf();
    const { user } = renderDatasetList('/data/datasets', [list.handler]);
    const favorite = await screen.findByRole('button', { name: '즐겨찾기' });
    expect(favorite).toHaveAttribute('aria-pressed', 'false');

    await user.click(favorite);
    await waitFor(() => expect(params().get('favorite')).toBe('true'));
    await waitFor(() => expect(favorite).toHaveAttribute('aria-pressed', 'true'));

    await user.click(favorite);
    await waitFor(() => expect(params().get('favorite')).toBeNull());
    expect(favorite).toHaveAttribute('aria-pressed', 'false');
  });

  it('필터 둘을 화면 반영 전에 잇달아 눌러도 둘 다 주소와 요청에 남는다 (WD-950)', async () => {
    const list = listOf();
    renderDatasetList('/data/datasets', [list.handler]);
    const favorite = await screen.findByRole('button', { name: '즐겨찾기' });
    const temp = screen.getByRole('button', { name: '임시 데이터셋 보기' });
    expect(favorite).toHaveAttribute('aria-pressed', 'false');

    // 즐겨찾기 + 임시 데이터셋 보기 — 한 act 안에서 연달아 눌러 사이에 렌더가 없다
    clickInOneAct(favorite, temp);

    await waitFor(() => expect(favorite).toHaveAttribute('aria-pressed', 'true'));
    expect(temp).toHaveAttribute('aria-pressed', 'true');
    expect(params().get('favorite')).toBe('true');
    expect(params().get('showTemp')).toBe('1');
    // 마지막 목록 요청에도 두 조건이 함께 실려야 한다
    await waitFor(() => expect([lastParam(list.calls, 'favoriteOnly'), lastParam(list.calls, 'includeTemp')]).toEqual(['true', 'true']));
  });

  it('즐겨찾기를 화면 반영 전에 두 번 눌러도 꺼진다 (WD-950)', async () => {
    const list = listOf();
    const { user } = renderDatasetList('/data/datasets', [list.handler]);
    const favorite = await screen.findByRole('button', { name: '즐겨찾기' });
    await screen.findByRole('row', { name: /고객 데이터셋/ });

    clickInOneAct(favorite, favorite);

    // 켰다 꺼졌다 — 주소에 favorite 이 없고 버튼도 꺼진 채여야 한다
    expect(favorite).toHaveAttribute('aria-pressed', 'false');
    expect(params().get('favorite')).toBeNull();
    // 조건으로 확인: 낡은 값이 남았다면 한 번 더 누를 때 켜지지 않고 꺼진다 — 정상이면 켜진다
    await user.click(favorite);
    await waitFor(() => expect(favorite).toHaveAttribute('aria-pressed', 'true'));
    expect(params().get('favorite')).toBe('true');
  });

  it('?categoryId=03 으로 눌린 분류 칩을 누르면 꺼지고 재조회에 categoryId 가 빠진다 (WD-950)', async () => {
    const list = listOf();
    const { user } = renderDatasetList('/data/datasets?categoryId=03', [list.handler]);
    const chip = await screen.findByRole('button', { name: '기타' });
    expect(chip).toHaveAttribute('aria-pressed', 'true');
    // 칩 클릭 전 — 목록 요청이 잡혀 있어야(공허 단언 방지) 마지막 요청에 categoryId 가 있다
    await waitFor(() => expect(list.calls.length).toBeGreaterThan(0));
    expect(lastParam(list.calls, 'categoryId')).not.toBeNull();
    const before = list.calls.length;

    await user.click(chip);

    await waitFor(() => expect(chip).toHaveAttribute('aria-pressed', 'false'));
    expect(params().get('categoryId')).toBeNull();
    // 칩을 끈 뒤 재호출이 있어야 하고 그 마지막 요청에는 categoryId 가 없어야 한다
    await waitFor(() => expect(list.calls.length).toBeGreaterThan(before));
    expect(lastParam(list.calls, 'categoryId')).toBeNull();
  });
});

/**
 * 컬럼 헤더 정렬(#80·#358·WD-950·WD-1186) — E2E dataset-list-sortable.spec.ts 에서 옮김.
 * 정렬은 서버 조회 조건이라 모킹 서버가 sortBy·sortDir 로 정렬해 응답한다. 뒤로가기 뒤 순환은 E2E(@platform)에 남았다.
 */
describe('데이터셋 목록 — 컬럼 헤더 정렬', () => {
  /** 서버(DatasetSort)처럼 sortBy·sortDir 로 정렬해 응답한다. gate 가 있으면 정렬 요청만 붙잡는다 */
  function sortedList(content: ReturnType<typeof createDatasets>, gate?: ReturnType<typeof createGate>) {
    return captureRequests('get', '/datasets', async (call) => {
      const p = call.url.searchParams;
      const sortBy = p.get('sortBy');
      const dir = p.get('sortDir') === 'desc' ? -1 : 1;
      if (sortBy && gate) await gate.promise;
      const rows = [...content];
      if (sortBy === 'name') rows.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0) * dir);
      else if (sortBy === 'createdAt') rows.sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0) * dir);
      else if (sortBy === 'id') rows.sort((a, b) => (a.id - b.id) * dir);
      return HttpResponse.json(createPageResponse(rows));
    });
  }
  /** 표의 데이터 행 이름들(머리 행 제외) — 순서 단언용 */
  const names = () =>
    screen
      .getAllByRole('row')
      .map((r) => /데이터셋 \d+/.exec(r.textContent ?? '')?.[0])
      .filter((n): n is string => !!n);
  const nameHeader = () => screen.getByRole('columnheader', { name: /이름/ });
  const sortButton = () => within(nameHeader()).getByRole('button');

  it('이름 헤더를 누르면 aria-sort 가 asc → desc → none 으로 돌고 행 순서가 바뀐다', async () => {
    // 서버 응답이 의도적으로 역순(5→1)이 되게 한다 — 정렬 해제 때 원본 순서로 복귀하는지 본다
    const list = sortedList(createDatasets(5).reverse());
    const { user } = renderDatasetList('/data/datasets', [list.handler]);
    await screen.findByRole('row', { name: /데이터셋 5/ });
    expect(nameHeader()).toHaveAttribute('aria-sort', 'none');
    expect(names()[0]).toBe('데이터셋 5');

    await user.click(sortButton());
    await waitFor(() => expect(nameHeader()).toHaveAttribute('aria-sort', 'ascending'));
    await waitFor(() => expect(names()[0]).toBe('데이터셋 1'));
    expect(names().at(-1)).toBe('데이터셋 5');

    await user.click(sortButton());
    await waitFor(() => expect(nameHeader()).toHaveAttribute('aria-sort', 'descending'));
    await waitFor(() => expect(names()[0]).toBe('데이터셋 5'));
    expect(names().at(-1)).toBe('데이터셋 1');

    await user.click(sortButton());
    await waitFor(() => expect(nameHeader()).toHaveAttribute('aria-sort', 'none'));
    await waitFor(() => expect(names()[0]).toBe('데이터셋 5'));
  });

  it('렌더 전에 연속 클릭해도 정렬 해제까지 전이가 유실되지 않는다 (이슈 #358)', async () => {
    const list = sortedList(createDatasets(3));
    const { user } = renderDatasetList('/data/datasets', [list.handler]);
    await waitFor(() => expect(names()).toHaveLength(3));

    await user.click(sortButton()); // asc
    await waitFor(() => expect(nameHeader()).toHaveAttribute('aria-sort', 'ascending'));
    // 2·3번째 클릭을 한 act 안에서 — 사이에 렌더가 없어도 desc → none 에 도달해야 한다
    clickInOneAct(sortButton(), sortButton());

    await waitFor(() => expect(nameHeader()).toHaveAttribute('aria-sort', 'none'));
    expect(window.location.search).toBe('');
  });

  it('desc 상태로 직접 진입 후 한 번 클릭하면 정렬이 해제된다 (이슈 #358)', async () => {
    const list = sortedList(createDatasets(3));
    const { user } = renderDatasetList('/data/datasets?sort=name&order=desc', [list.handler]);
    await waitFor(() => expect(nameHeader()).toHaveAttribute('aria-sort', 'descending'));

    await user.click(sortButton());

    await waitFor(() => expect(nameHeader()).toHaveAttribute('aria-sort', 'none'));
  });

  it('정렬 직후 화면 반영 전에 즐겨찾기 필터를 눌러도 정렬이 남는다 (WD-950)', async () => {
    const list = sortedList(createDatasets(3));
    const { user } = renderDatasetList('/data/datasets', [list.handler]);
    await waitFor(() => expect(names()).toHaveLength(3));
    const favorite = screen.getByRole('button', { name: '즐겨찾기' });

    // 정렬 클릭과 필터 클릭을 한 act 안에서 — 사이에 렌더가 없다
    clickInOneAct(sortButton(), favorite);

    await waitFor(() => expect(favorite).toHaveAttribute('aria-pressed', 'true'));
    expect(nameHeader()).toHaveAttribute('aria-sort', 'ascending');
    expect([params().get('sort'), params().get('order'), params().get('favorite')]).toEqual(['name', 'asc', 'true']);

    // 정렬 ref 가 풀려 있어야 다음 클릭이 desc 로 이어진다
    await user.click(sortButton());
    await waitFor(() => expect(nameHeader()).toHaveAttribute('aria-sort', 'descending'));
    expect(params().get('order')).toBe('desc');
    expect(params().get('favorite')).toBe('true');
  });

  it('생성일 헤더도 정렬 가능하며 다른 컬럼 클릭 시 이전 컬럼 aria-sort 가 해제된다', async () => {
    const list = sortedList(createDatasets(3));
    const { user } = renderDatasetList('/data/datasets', [list.handler]);
    await waitFor(() => expect(names()).toHaveLength(3));
    const createdAt = () => screen.getByRole('columnheader', { name: /생성일/ });

    await user.click(sortButton());
    await waitFor(() => expect(nameHeader()).toHaveAttribute('aria-sort', 'ascending'));
    expect(createdAt()).toHaveAttribute('aria-sort', 'none');

    await user.click(within(createdAt()).getByRole('button'));
    await waitFor(() => expect(createdAt()).toHaveAttribute('aria-sort', 'ascending'));
    expect(nameHeader()).toHaveAttribute('aria-sort', 'none');
  });

  it('이름 정렬 시 모든 요청에 sortBy·sortDir 가 붙고 쪽을 옮겨도 유지되며 정렬 변경은 page 를 초기화한다 (WD-1186)', async () => {
    const list = captureRequests('get', '/datasets', () => HttpResponse.json(createPageResponse(createDatasets(12), { totalElements: 12 })));
    const { user } = renderDatasetList('/data/datasets', [list.handler]);
    // 「마지막 요청의 파라미터가 기대값」이 될 때까지 기다린다 — 초기 요청이 먼저 잡혀도 영향받지 않는다
    const lastIs = (expected: string) =>
      waitFor(() => {
        const last = list.calls.at(-1);
        const p = last?.url.searchParams;
        expect(p ? [p.get('page'), p.get('sortBy'), p.get('sortDir')].map(String).join('|') : '').toBe(expected);
      });
    await waitFor(() => expect(list.calls.length).toBeGreaterThan(0));

    await user.click(sortButton());
    await lastIs('0|name|asc');
    await user.click(screen.getByRole('button', { name: '다음 페이지' }));
    await lastIs('1|name|asc');
    // 정렬 변경은 page 를 초기화한다 — 2쪽에서 누르면 정렬된 목록의 처음부터 봐야 한다
    await user.click(sortButton()); // desc
    await lastIs('0|name|desc');
    // 정렬 해제 뒤에는 주소와 이어지는 요청에서 정렬 파라미터가 없어야 한다 — 서버 400 방지
    await user.click(sortButton()); // none
    await waitFor(() => expect([params().get('page'), params().get('sort'), params().get('order')]).toEqual([null, null, null]));
    await user.click(screen.getByRole('button', { name: '다음 페이지' }));
    await lastIs('1|null|null');
  });

  it('정렬 요청이 오는 동안 이전 행을 그대로 두고 표를 비우지 않으며, 응답이 오면 새 순서로 바뀐다 (WD-1186)', async () => {
    // 정렬 요청만 붙잡아 「요청은 나갔고 응답은 안 온」 구간을 만든다
    const gate = createGate();
    const list = sortedList(createDatasets(3).reverse(), gate);
    const { user } = renderDatasetList('/data/datasets', [list.handler]);
    await waitFor(() => expect(names()).toEqual(['데이터셋 3', '데이터셋 2', '데이터셋 1']));
    try {
      await user.click(sortButton());
      await waitFor(() => expect(list.calls.some((c) => c.url.searchParams.get('sortBy') === 'name')).toBe(true));

      // 응답이 오기 전 — placeholder 가 이전 데이터를 유지하면 첫 행은 그대로 「데이터셋 3」
      expect(names()).toEqual(['데이터셋 3', '데이터셋 2', '데이터셋 1']);
    } finally {
      gate.release();
    }
    await waitFor(() => expect(names()).toEqual(['데이터셋 1', '데이터셋 2', '데이터셋 3']));
  });

  it('정렬 응답 전에는 누른 열에 받는 중 표시를 달고 표를 aria-busy 로 둔다 (WD-1186 리뷰 후속)', async () => {
    const gate = createGate();
    const list = sortedList(createDatasets(3).reverse(), gate);
    const { user } = renderDatasetList('/data/datasets', [list.handler]);
    await waitFor(() => expect(names()).toHaveLength(3));
    const table = screen.getByRole('table', { name: '데이터셋 목록' });
    const createdAt = () => screen.getByRole('columnheader', { name: /생성일/ });
    try {
      await user.click(sortButton());
      await waitFor(() => expect(list.calls.some((c) => c.url.searchParams.get('sortBy') === 'name')).toBe(true));

      // 응답 전 — 행은 옛 순서, 머리글은 누른 방향. 누른 열에만 받는 중 아이콘, 표는 aria-busy
      expect(names()[0]).toBe('데이터셋 3');
      expect(nameHeader()).toHaveAttribute('aria-sort', 'ascending');
      expect(within(nameHeader()).getByTestId('sort-pending')).toBeInTheDocument();
      expect(within(createdAt()).queryByTestId('sort-pending')).not.toBeInTheDocument();
      expect(table).toHaveAttribute('aria-busy', 'true');
      expect(params().get('sort')).toBe('name');
    } finally {
      gate.release();
    }
    // 응답 뒤 — 행이 새 정렬로 바뀌고 받는 중 표시는 사라진다
    await waitFor(() => expect(names()[0]).toBe('데이터셋 1'));
    expect(nameHeader()).toHaveAttribute('aria-sort', 'ascending');
    expect(within(nameHeader()).queryByTestId('sort-pending')).not.toBeInTheDocument();
    expect(table).not.toHaveAttribute('aria-busy', 'true');
  });

  it('정렬 키 없이 order 만 있는 주소에는 sortDir 을 싣지 않는다 (WD-1186 리뷰 반영)', async () => {
    const list = sortedList(createDatasets(3));
    renderDatasetList('/data/datasets?order=desc', [list.handler]);

    await waitFor(() => expect(names()).toHaveLength(3));
    expect(nameHeader()).toHaveAttribute('aria-sort', 'none');
    // 요청이 하나는 잡혔는지 확인하며 sortBy·sortDir 이 없는지 본다
    expect(list.calls.length).toBeGreaterThan(0);
    expect(list.calls.every((c) => c.url.searchParams.get('sortBy') === null && c.url.searchParams.get('sortDir') === null)).toBe(true);
  });
});

/**
 * 조회 실패·범위 밖 페이지 (WD-146) — E2E dataset-list-load-states.spec.ts 에서 옮김.
 * 남긴 것: 「다시 시도」 포커스(@input, WD-957), 오프라인·탭 숨김 연결 대기(@platform, WD-966), 버튼 글자색(@layout).
 */
describe('데이터셋 목록 — 조회 실패·범위 밖 페이지 (WD-146)', () => {
  const MSG = '일시적인 서버 오류입니다.';
  const ERROR_BODY = { status: 500, error: 'Internal Server Error', message: MSG };

  /** 15건(size 10 → 2쪽)을 page 파라미터대로 돌려준다. 범위 밖 쪽은 서버처럼 빈 content */
  function fifteen() {
    const all = Array.from({ length: 15 }, (_, i) => createDataset({ id: i + 1, name: '데이터셋 ' + (i + 1), tableName: 'dataset_' + (i + 1) }));
    return listCapture((url) => {
      const p = Number(url.searchParams.get('page') ?? '0');
      return createPageResponse(all.slice(p * 10, p * 10 + 10), { page: p, totalElements: 15, totalPages: 2 });
    });
  }
  const pagesOf = (calls: CapturedCall[]) => calls.map((c) => c.url.searchParams.get('page') ?? '0');

  it('건수 「총 15건 중 1-10」 이 role=status 영역 안에 보인다 (WD-931)', async () => {
    const list = fifteen();
    renderDatasetList('/data/datasets', [list.handler]);

    const count = await findAnnouncedText('총 15건 중 1-10');
    expect(count.closest('[role="status"]')).not.toBeNull();
  });

  it('범위 밖 페이지 주소(?page=999)는 마지막 페이지로 옮겨 남은 데이터셋을 보인다', async () => {
    const list = fifteen();
    renderDatasetList('/data/datasets?page=999', [list.handler]);

    // 마지막 페이지(page=1)로 옮겨 11~15 를 보인다 — 빈 목록 안내가 아니다
    await waitFor(() => expect(window.location.search).toMatch(/[?&]page=1(&|$)/));
    expect(await screen.findByText('데이터셋 11', { exact: true })).toBeInTheDocument();
    expect(screen.getByText('데이터셋 15', { exact: true })).toBeInTheDocument();
    expect(screen.queryByText(EMPTY)).not.toBeInTheDocument();
    // 깨진 범위(9991-15) 대신 실제 범위
    expect(await findAnnouncedText('총 15건 중 11-15')).toBeInTheDocument();
    expect(screen.queryByText(/9991/)).not.toBeInTheDocument();
    expect(pagesOf(list.calls)).toContain('999');
    expect(pagesOf(list.calls)).toContain('1');
  });

  it('0건이 된 목록의 뒷 페이지 주소는 첫 페이지로 옮겨 빈 목록 안내를 보인다', async () => {
    const list = listCapture(() => createPageResponse([], { totalElements: 0, totalPages: 0 }));
    renderDatasetList('/data/datasets?page=3', [list.handler]);

    expect(await findAnnouncedText(EMPTY)).toBeInTheDocument();
    expect(window.location.search).not.toMatch(/page=/);
  });

  it('숫자가 아닌 페이지 주소(?page=abc)는 첫 페이지로 읽어 page=0 으로 조회한다', async () => {
    const list = fifteen();
    renderDatasetList('/data/datasets?page=abc', [list.handler]);

    expect(await screen.findByText('데이터셋 1', { exact: true })).toBeInTheDocument();
    expect(screen.getByText('총 15건 중 1-10')).toBeInTheDocument();
    // 예전에는 page=NaN 을 보내 서버 400 → 빈 목록이었다
    expect(pagesOf(list.calls).every((p) => p === '0')).toBe(true);
  });

  it('목록 조회가 실패하면 서버 사유와 「다시 시도」를 보이고, 다시 시도해 실패하면 오류 행이 다시 알려지고, 성공하면 목록을 보인다', async () => {
    let outcome: 'fail' | 'ok' = 'fail';
    let gate: ReturnType<typeof createGate> | null = null;
    const list = captureRequests('get', '/datasets', async () => {
      if (gate) await gate.promise;
      return outcome === 'fail' ? HttpResponse.json(ERROR_BODY, { status: 500 }) : HttpResponse.json(createPageResponse(createDatasets(3)));
    });
    const { user } = renderDatasetList('/data/datasets', [list.handler], { permissions: DATASET_WRITE_PERMISSIONS });

    await expectErrorRow(MSG, '다시 시도');
    expect(screen.queryByText(EMPTY)).not.toBeInTheDocument();
    // 오류 상태에서는 「새 데이터셋 만들기」 빈 목록 안내도 없다
    expect(screen.queryByRole('button', { name: '새 데이터셋 만들기' })).not.toBeInTheDocument();

    // 성공으로 바꾸기 전에 한 번 더 실패 — 재시도 뒤에도 오류 행이 다시 알려져야 한다.
    // 두 번째 실패 응답을 붙잡아 두고: 옛 alert 가 사라진 것을 먼저 확인한 뒤 풀어 새 alert 만 통과하게 한다
    const held = createGate();
    gate = held;
    try {
      const before = list.calls.length;
      await user.click(screen.getByRole('button', { name: '다시 시도' }));
      await waitFor(() => expect(list.calls.length).toBeGreaterThan(before));
      expect(screen.queryAllByRole('alert').filter((a) => a.textContent?.includes(MSG))).toHaveLength(0);
    } finally {
      held.release();
      gate = null;
    }
    await expectErrorRow(MSG, '다시 시도');

    outcome = 'ok';
    const before = list.calls.length;
    await user.click(screen.getByRole('button', { name: '다시 시도' }));
    expect(await screen.findByText('데이터셋 1', { exact: true })).toBeInTheDocument();
    expect(screen.queryAllByRole('alert').filter((a) => a.textContent?.includes(MSG))).toHaveLength(0);
    expect(list.calls.length).toBeGreaterThan(before);
  });

  it('조회 권한 오류(403)는 권한 안내만 보이고 「다시 시도」를 두지 않는다', async () => {
    const list = captureRequests('get', '/datasets', () => HttpResponse.json({ status: 403, error: 'Forbidden', message: 'Access denied' }, { status: 403 }));
    renderDatasetList('/data/datasets', [list.handler]);

    // 권한 없음은 흐린 안내(muted)라 alert(assertive)가 아니라 셀 안 status(polite)로 알린다 (WD-990)
    const text = await findAnnouncedText('데이터셋 목록을 볼 권한이 없습니다. 관리자에게 권한을 요청하세요.');
    const status = text.closest('[role="status"]') as HTMLElement;
    expect(status).toHaveAttribute('aria-live', 'polite');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    // alert 안만 보면 버튼이 밖에 있어도 늘 참이므로 문구를 품은 cell 안에서 센다
    const cell = status.closest('td') as HTMLElement;
    expect(within(cell).queryByRole('button', { name: '다시 시도' })).not.toBeInTheDocument();
    expect(screen.queryByText(EMPTY)).not.toBeInTheDocument();
  });
});

/**
 * 빈 상태 4요소 (WD-1579) — 필터·검색이 없는 0건도 같은 표의 검색 0건처럼 아이콘 + 굵은 제목 + 설명 + 버튼으로 보인다.
 * 제목 노드에는 「없다」만 있고 임시 안내·기본 설명은 같은 status 안 설명 줄에 따로 있다(exact 로 찾아 두 문구가 섞이지 않음을 보인다).
 */
describe('데이터셋 목록 — 빈 상태 4요소 (WD-1579)', () => {
  const NONE = '데이터셋이 없습니다.';
  const FILTER_ZERO = '조건에 맞는 데이터셋이 없습니다.';
  const empty = () => listCapture(() => createPageResponse([]));

  /** 제목·설명을 같은 status 안에서 찾고 그 status 앞(표 칸 안)의 장식 아이콘을 확인한 뒤, 버튼 확인용 표 칸을 돌려준다 */
  async function expectFourElements(title: string, description: string, iconClass: string) {
    const titleEl = await findAnnouncedText(title, { exact: true });
    const descEl = await findAnnouncedText(description, { exact: true });
    const status = titleEl.closest('[role="status"]') as HTMLElement;
    expect(status).not.toBeNull();
    expect(descEl.closest('[role="status"]')).toBe(status);
    // 제목은 굵은 글씨(font-medium), 설명은 그보다 작은 글씨 — 한 노드에 섞이지 않는다
    expect(titleEl).toHaveClass('font-medium');
    expect(titleEl).not.toBe(descEl);
    const cell = status.closest('td') as HTMLElement;
    const icon = cell.querySelector('svg[aria-hidden="true"]');
    expect(icon).not.toBeNull();
    expect(icon).toHaveClass(iconClass);
    return cell;
  }

  it('필터·검색 없음 + 쓰기 권한 → Database 아이콘·제목·임시 안내 설명·「새 데이터셋 만들기」', async () => {
    renderDatasetList('/data/datasets', [empty().handler], { permissions: DATASET_WRITE_PERMISSIONS });

    const cell = await expectFourElements(NONE, TEMP_HINT, 'lucide-database');
    expect(within(cell).getByRole('button', { name: '새 데이터셋 만들기' })).toBeInTheDocument();
  });

  it('?showTemp=1 + 쓰기 권한 → 설명 「새 데이터셋을 만들어 시작하세요.」', async () => {
    renderDatasetList('/data/datasets?showTemp=1', [empty().handler], { permissions: DATASET_WRITE_PERMISSIONS });

    const cell = await expectFourElements(NONE, '새 데이터셋을 만들어 시작하세요.', 'lucide-database');
    expect(within(cell).getByRole('button', { name: '새 데이터셋 만들기' })).toBeInTheDocument();
    expect(screen.queryByText(TEMP_HINT, { exact: false })).not.toBeInTheDocument();
  });

  it('?showTemp=1 + 쓰기 권한 없음 → 설명 「데이터셋 만들기 권한이 없습니다.」, 「새 데이터셋 만들기」 버튼 없음', async () => {
    renderDatasetList('/data/datasets?showTemp=1', [empty().handler]);

    await expectFourElements(NONE, '데이터셋 만들기 권한이 없습니다.', 'lucide-database');
    expect(screen.queryByRole('button', { name: '새 데이터셋 만들기' })).not.toBeInTheDocument();
  });

  // lucide 는 FilterX 를 funnel-x 이름으로 그려 클래스가 lucide-funnel-x 다
  it('즐겨찾기 필터 0건 → FilterX 아이콘·「조건에 맞는 데이터셋이 없습니다.」·필터용 임시 안내·「필터 초기화」', async () => {
    renderDatasetList('/data/datasets?favorite=true', [empty().handler], { permissions: DATASET_WRITE_PERMISSIONS });

    const cell = await expectFourElements(FILTER_ZERO, TEMP_HINT_FILTERED, 'lucide-funnel-x');
    expect(within(cell).getByRole('button', { name: '필터 초기화' })).toBeInTheDocument();
  });

  it('출처 필터로 임시 토글이 막힌 필터 0건 → 설명 「다른 조건으로 찾아 보세요.」', async () => {
    renderDatasetList('/data/datasets?originType=SOURCE', [empty().handler], { permissions: DATASET_WRITE_PERMISSIONS });

    const cell = await expectFourElements(FILTER_ZERO, '다른 조건으로 찾아 보세요.', 'lucide-funnel-x');
    expect(within(cell).getByRole('button', { name: '필터 초기화' })).toBeInTheDocument();
    expect(screen.queryByText('임시 데이터셋은', { exact: false })).not.toBeInTheDocument();
  });
});
