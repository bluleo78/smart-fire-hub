/**
 * 문서 데이터셋 문서 탭(DatasetDocumentsTab) 화면 시험 (WD-1436 기타 탭) — E2E 를 옮겼다.
 *  - dataset-documents.spec.ts: 업로드·삭제(성공·실패 사유 토스트)·상태 배지·빈 상태·업로드존 문구/접근성 속성, 문서 검색(모드·payload·결과·펼침), 온톨로지 연결 카드,
 *    DOCUMENT 상세의 탭 목록·정보 탭 통계 카드·헤더 버튼 숨김. 남긴 것: 대표 흐름(@wiring), 검색 상한·조합(IME) 11건(@input).
 *  - vector-store-unavailable.spec.ts(4건 전부): 벡터 저장소 일시 중단 안내·검색 막기·복구·옛 서버·빈 결과 재조회.
 *  - platform-db-search-disabled.spec.ts 의 문서 검색 6건(Tibero 안내·모드 숨김·조회 실패/중). 임베딩 설정 2건은 settings-embedding.test.tsx 로 갔다.
 * 탭 단독 화면은 renderScreen, DOCUMENT 상세 화면(탭 목록·헤더)만 renderDatasetDetail 로 올린다.
 */
import { onlineManager } from '@tanstack/react-query';
import { act, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse, type RequestHandler } from 'msw';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { leaveTo } from '@/test/leaveTo';
import { renderScreen } from '@/test/renderScreen';
import { pressTabThenReturnFocus } from '@/test/tabPress';
import type { DocumentFileResponse } from '@/types/document';

import { createDatasetDetail } from '../../../../e2e/factories/dataset.factory';
import { createDocument, createDocuments } from '../../../../e2e/factories/document.factory';
import { createBinding, createMappingResponse, createOntologySummaries } from '../../../../e2e/factories/mapping.factory';
import { createOntologySchema } from '../../../../e2e/factories/ontology.factory';
import { DATASET_WRITE_PERMISSIONS } from '../../../../e2e/fixtures/dataset.fixture';
import { chooseOption, createGate } from '../../admin/adminShared.test-helpers';
import { API,captureRequests, dataBaseHandlers, datasetDetailHandlers, expectNoRequest, findToast, renderDatasetDetail } from '../dataTest.test-helpers';
import { DatasetDocumentsTab } from './DatasetDocumentsTab';

const DATASET_ID = 1;
const CAPS_PATH = '/platform-db/capabilities';
const PAUSED_BANNER = '검색 저장소가 일시 중단되어 지금은 문서 검색을 쓸 수 없습니다.';
const DOC_BANNER = '이 설치본(Tibero)에서는 문서 검색을 쓸 수 없습니다.';
const UP = { vectorSearch: true, trigramSearch: true, vectorStoreAvailable: true };
const DOWN = { vectorSearch: true, trigramSearch: true, vectorStoreAvailable: false };

/** DOCUMENT 데이터셋 상세 — 백엔드는 동적 테이블이 없어 rowCount 가 null 이다(E2E setupDocumentDatasetMocks 와 같다) */
const documentDataset = createDatasetDetail({ id: DATASET_ID, storageType: 'DOCUMENT', originType: 'SOURCE', columns: [], rowCount: null });

afterEach(() => {
  onlineManager.setOnline(true);
  vi.unstubAllGlobals();
});

/** 문서 탭이 마운트 때 읽는 조회 — 문서 목록·온톨로지 연결·모델 목록·플랫폼 DB 기능(기본 모두 켜짐) */
function tabHandlers(opts: { documents?: DocumentFileResponse[]; bound?: boolean; caps?: RequestHandler } = {}): RequestHandler[] {
  const { documents = createDocuments(1), bound = true, caps } = opts;
  return [
    http.get(API + '/datasets/' + DATASET_ID + '/documents', () => HttpResponse.json(documents)),
    http.get(API + '/datasets/' + DATASET_ID + '/ontology', () => HttpResponse.json(createBinding(bound ? 1 : null))),
    http.get(API + '/ontologies', () => HttpResponse.json(createOntologySummaries())),
    http.get(API + '/ontology/1', () => HttpResponse.json(createOntologySchema())),
    // 온톨로지 변경 컨트롤이 지워질 매핑 수를 읽는다 — 저장 매핑 없음(404)이 기본
    http.get(API + '/datasets/' + DATASET_ID + '/mapping', () => HttpResponse.json({ message: '매핑이 없습니다' }, { status: 404 })),
    caps ?? http.get(API + CAPS_PATH, () => HttpResponse.json(UP)),
  ];
}

/** 업로드 영역의 버튼 이름 — 안의 숨은 파일 입력을 찾을 때 쓴다 */
const ZONE = '파일 업로드 영역, Enter 또는 Space로 파일 선택';

/** 파일을 골라 「업로드」를 누른다 */
async function uploadFile(user: ReturnType<typeof renderTab>['user'], name = 'manual.pdf') {
  const area = await screen.findByRole('button', { name: ZONE });
  await user.upload(area.querySelector('input[type="file"]') as HTMLInputElement, new File(['%PDF-1.4 test'], name, { type: 'application/pdf' }));
  await user.click(screen.getByRole('button', { name: '업로드' }));
}

/** 응답을 붙잡았다가 실패로 돌려주는 조회 — 다시 읽는 중의 화면을 볼 때 쓴다 (WD-1886·WD-1897) */
function gatedFailure(message: string, status = 500) {
  const gate = createGate();
  const respond = async () => {
    await gate.promise;
    return HttpResponse.json({ message }, { status });
  };
  return { gate, respond };
}

/** 문서 탭을 올린다 — 쓰기 진입점(업로드·삭제)은 데이터셋 쓰기 권한이 있을 때만 보인다(WD-139) */
function renderTab(handlers: RequestHandler[] = [], opts: { permissions?: string[]; documents?: DocumentFileResponse[]; bound?: boolean } = {}) {
  return renderScreen(<DatasetDocumentsTab dataset={documentDataset} datasetId={DATASET_ID} />, {
    handlers: [...handlers, ...tabHandlers(opts), ...dataBaseHandlers({ permissions: opts.permissions })],
  });
}

const searchBox = () => screen.findByPlaceholderText('검색어를 입력하세요');
/** 검색 모드 탭 이름들 — 상세의 상위 탭과 섞이지 않게 「문서 검색」 영역 안에서만 찾는다 */
const modeTabs = () => within(screen.getByRole('heading', { name: '문서 검색' }).closest('section') as HTMLElement).queryAllByRole('tab').map((t) => t.textContent);

/** 검색 요청 응답 핸들러 */
function searchCapture(hits: unknown[] = []) {
  return captureRequests('post', '/documents/search', () => HttpResponse.json(hits));
}

describe('문서 탭 — 목록·업로드·삭제', () => {
  it('완료/실패 상태 배지를 표시하고 작업 열 머리글이 스크린리더 이름을 가진다 (WD-1255)', async () => {
    const docs = [
      createDocument({ id: 1, originalName: 'done.pdf', status: 'COMPLETED' }),
      createDocument({ id: 2, originalName: 'fail.pdf', status: 'FAILED', errorDetail: '추출 실패' }),
    ];
    renderTab([], { documents: docs, permissions: DATASET_WRITE_PERMISSIONS });
    expect(await screen.findByRole('cell', { name: 'done.pdf' })).toBeInTheDocument();
    expect(screen.getByText('완료')).toBeInTheDocument();
    expect(screen.getByText('실패')).toBeInTheDocument();
    // 빈 머리글 칸이 아니라 sr-only 이름이 머리글(thead)에 정확히 하나 있다
    const header = document.querySelector('thead') as HTMLElement;
    expect(within(header).getAllByRole('columnheader', { name: '작업' })).toHaveLength(1);
  });

  it('문서를 업로드하면 POST 가 호출된다', async () => {
    const upload = captureRequests('post', '/datasets/1/documents', () => HttpResponse.json(createDocuments(1)[0], { status: 202 }));
    const { user } = renderTab([upload.handler], { documents: [] });
    // 문서 업로드 영역의 파일 입력 — accept 로 다른 파일 입력과 구분한다
    const input = (await screen.findByRole('button', { name: '파일 업로드 영역, Enter 또는 Space로 파일 선택' })).querySelector('input[type="file"]') as HTMLInputElement;
    expect(input).toHaveAttribute('accept', expect.stringContaining('.pdf,.docx'));
    await user.upload(input, new File(['%PDF-1.4 test'], 'manual.pdf', { type: 'application/pdf' }));
    await user.click(screen.getByRole('button', { name: '업로드' }));

    await waitFor(() => expect(upload.calls).toHaveLength(1));
    expect(upload.calls[0].url.pathname).toBe(API + '/datasets/1/documents');
    expect((upload.calls[0].body as FormData).get('file')).toBeInstanceOf(File);
    expect(await screen.findByText('「manual.pdf」 업로드를 시작했습니다. 처리에는 시간이 걸릴 수 있습니다.')).toBeInTheDocument();
  });

  it('업로드 실패 시 백엔드 사유(ErrorResponse.message)를 토스트로 표시한다 (#284)', async () => {
    const upload = captureRequests('post', '/datasets/1/documents', () => HttpResponse.json({ message: '이미 업로드된 동일 문서입니다: duplicate.pdf', errors: null }, { status: 400 }));
    const { user } = renderTab([upload.handler], { documents: [] });
    await uploadFile(user, 'duplicate.pdf');

    // 일반 메시지 대신 백엔드 구체적 사유가 표시되어야 한다. 서버 사유 끝에도 파일 이름이 있지만 알림에는 한 번만 나온다
    expect(await screen.findByText('「duplicate.pdf」 업로드에 실패했습니다 — 사유: 이미 업로드된 동일 문서입니다')).toBeInTheDocument();
    expect(screen.queryByText('「duplicate.pdf」 업로드에 실패했습니다.')).not.toBeInTheDocument();
  });

  it('업로드가 실패하면 고른 파일이 남아 다시 누르면 같은 파일을 보내고, 성공하면 비운다 (WD-1901)', async () => {
    let fail = true;
    const upload = captureRequests('post', '/datasets/1/documents', () =>
      fail ? HttpResponse.error() : HttpResponse.json(createDocuments(1)[0], { status: 202 }),
    );
    const { user } = renderTab([upload.handler], { documents: [] });
    await uploadFile(user, 'duplicate.pdf');

    expect(await screen.findByText('「duplicate.pdf」 업로드에 실패했습니다.')).toBeInTheDocument();
    // 알림에도 파일 이름이 있으므로(WD-1898) 업로드 영역에 남은 「이름 (크기)」만 찾는다
    expect(screen.getByText(/^duplicate\.pdf \(/)).toBeInTheDocument();
    const button = screen.getByRole('button', { name: '업로드' });
    await waitFor(() => expect(button).toBeEnabled());

    fail = false;
    await user.click(button);
    await waitFor(() => expect(upload.calls).toHaveLength(2));
    expect(((upload.calls[1].body as FormData).get('file') as File).name).toBe('duplicate.pdf');
    // 성공한 뒤에는 선택을 비운다
    await waitFor(() => expect(screen.queryByText(/^duplicate\.pdf \(/)).not.toBeInTheDocument());
    expect(screen.getByRole('button', { name: '업로드' })).toBeDisabled();
  });

  it('파일을 고른 뒤 파일 입력을 비워 같은 파일을 다시 골라도 change 가 나게 한다 (WD-1901)', async () => {
    const { user } = renderTab([], { documents: [] });
    const zone = await screen.findByRole('button', { name: '파일 업로드 영역, Enter 또는 Space로 파일 선택' });
    const input = zone.querySelector('input[type="file"]') as HTMLInputElement;
    await user.upload(input, new File(['%PDF-1.4'], 'again.pdf', { type: 'application/pdf' }));
    expect(input.value).toBe('');
    expect(screen.getByText(/again\.pdf/)).toBeInTheDocument();
  });

  it('업로드하는 중에 탭을 떠나도 실패 사유를 토스트로 알린다 (WD-1886)', async () => {
    const gate = createGate();
    const upload = captureRequests('post', '/datasets/1/documents', async () => {
      await gate.promise;
      return HttpResponse.json({ message: '이미 업로드된 동일 문서입니다: duplicate.pdf' }, { status: 400 });
    });
    const { user } = renderDatasetDetail(DATASET_ID, {
      path: '/data/datasets/1?tab=documents',
      permissions: DATASET_WRITE_PERMISSIONS,
      handlers: [upload.handler, ...datasetDetailHandlers(DATASET_ID, { detail: documentDataset }), ...tabHandlers()],
    });
    await uploadFile(user, 'duplicate.pdf');
    await waitFor(() => expect(upload.calls).toHaveLength(1));

    await user.click(screen.getByRole('tab', { name: '정보' }));
    await waitFor(() => expect(screen.queryByTestId('document-list-section')).not.toBeInTheDocument());
    gate.release();
    expect(await screen.findByText('「duplicate.pdf」 업로드에 실패했습니다 — 사유: 이미 업로드된 동일 문서입니다')).toBeInTheDocument();
  });

  it('문서를 삭제하면 DELETE 가 호출된다', async () => {
    const confirm = vi.fn(() => true);
    vi.stubGlobal('confirm', confirm);
    const del = captureRequests('delete', '/datasets/1/documents/7', () => new HttpResponse(null, { status: 204 }));
    const { user } = renderTab([del.handler], { documents: [createDocument({ id: 7, originalName: 'gone.pdf' })] });
    await user.click(await screen.findByRole('button', { name: 'gone.pdf 삭제' }));

    await waitFor(() => expect(del.calls).toHaveLength(1));
    expect(del.calls[0].url.pathname).toBe(API + '/datasets/1/documents/7');
    expect(confirm).toHaveBeenCalledWith('이 문서를 삭제하시겠습니까? 관련 임베딩도 함께 삭제됩니다.');
  });

  it('삭제 실패 시 백엔드 사유(ErrorResponse.message)를 토스트로 표시한다 (#284)', async () => {
    const confirm = vi.fn(() => true);
    vi.stubGlobal('confirm', confirm);
    const del = captureRequests('delete', '/datasets/1/documents/7', () =>
      HttpResponse.json({ message: '파이프라인에서 참조 중인 문서는 삭제할 수 없습니다.', errors: null }, { status: 409 }),
    );
    const { user } = renderTab([del.handler], { documents: [createDocument({ id: 7, originalName: 'locked.pdf' })] });
    await user.click(await screen.findByRole('button', { name: 'locked.pdf 삭제' }));

    expect(await screen.findByText('「locked.pdf」 문서 삭제에 실패했습니다 — 사유: 파이프라인에서 참조 중인 문서는 삭제할 수 없습니다.')).toBeInTheDocument();
    expect(screen.queryByText('「locked.pdf」 문서 삭제에 실패했습니다.')).not.toBeInTheDocument();
  });

  it('업로드존 안내 문구가 PDF/Word/텍스트 문서로 표시되고 키보드 접근성 속성을 갖는다 (#283·#290)', async () => {
    renderTab([], { documents: [], permissions: DATASET_WRITE_PERMISSIONS });
    expect(await screen.findByText('PDF, Word, 텍스트 문서를 드래그하세요')).toBeInTheDocument();
    // 구조형 데이터셋용 문구가 잘못 표시되면 안 된다
    expect(screen.queryByText('CSV 또는 Excel 파일을 드래그하세요')).not.toBeInTheDocument();
    // role=button + aria-label 로 식별되고 tabindex=0 이라 Tab 포커스 대상에 든다
    const dropzone = screen.getByRole('button', { name: '파일 업로드 영역, Enter 또는 Space로 파일 선택' });
    expect(dropzone).toHaveAttribute('tabindex', '0');
    expect(dropzone).toHaveAttribute('aria-label', '파일 업로드 영역, Enter 또는 Space로 파일 선택');
  });

  it('문서 목록이 비어 있을 때 아이콘·제목·안내 문구를 포함한 빈 상태를 표시한다 (#289)', async () => {
    renderTab([], { documents: [], permissions: DATASET_WRITE_PERMISSIONS });
    const empty = await screen.findByTestId('documents-empty-state');
    // 아이콘(svg) + 제목 + 안내 문구
    expect(empty.querySelector('svg')).not.toBeNull();
    expect(screen.getByText('업로드된 문서가 없습니다')).toBeInTheDocument();
    expect(screen.getByText('위의 업로드 영역에서 PDF, Word, 텍스트 파일을 추가하세요')).toBeInTheDocument();
  });
});

describe('문서 탭 — 진행 중 잠금과 이름 든 알림 (WD-1898)', () => {
  const zone = () => screen.getByRole('button', { name: ZONE });
  const deleteButton = (name: string) => screen.getByRole('button', { name: name + ' 삭제' });

  /** 상세 화면의 문서 탭을 올린다 — 탭을 떠났다가 다시 여는 시험용 */
  function renderDocumentsDetail(handlers: RequestHandler[], documents = createDocuments(2)) {
    vi.stubGlobal('confirm', vi.fn(() => true));
    const view = renderDatasetDetail(DATASET_ID, {
      path: '/data/datasets/1?tab=documents',
      permissions: DATASET_WRITE_PERMISSIONS,
      handlers: [...handlers, ...datasetDetailHandlers(DATASET_ID, { detail: documentDataset }), ...tabHandlers({ documents })],
    });
    const leaveTab = async () => {
      await view.user.click(screen.getByRole('tab', { name: '정보' }));
      await waitFor(() => expect(screen.queryByTestId('document-list-section')).not.toBeInTheDocument());
    };
    const returnTab = async () => {
      await view.user.click(screen.getByRole('tab', { name: '문서' }));
      await screen.findByTestId('document-list-section');
    };
    return { ...view, leaveTab, returnTab };
  }

  /** 붙잡았다가 주어진 응답을 돌려주는 요청 */
  function gatedRequest(method: string, path: string, response: () => Response) {
    const gate = createGate();
    const request = captureRequests(method, path, async () => {
      await gate.promise;
      return response();
    });
    return { ...request, gate };
  }

  const accepted = () => HttpResponse.json(createDocuments(1)[0], { status: 202 });
  const noContent = () => new HttpResponse(null, { status: 204 });
  const failure = (message?: string, status = 500) => () => HttpResponse.json(message ? { message } : {}, { status });

  it('업로드 중에 탭을 떠났다 돌아와도 끝날 때까지 다시 올릴 수 없다 (WD-1898)', async () => {
    const upload = gatedRequest('post', '/datasets/1/documents', accepted);
    const { user, leaveTab, returnTab } = renderDocumentsDetail([upload.handler]);
    await uploadFile(user);
    await waitFor(() => expect(upload.calls).toHaveLength(1));
    await leaveTab();
    await returnTab();

    expect(await screen.findByRole('button', { name: '업로드 중...' })).toBeDisabled();
    expect(zone()).toHaveAttribute('tabindex', '-1');
    upload.gate.release();
    expect(await screen.findByRole('button', { name: '업로드' })).toBeInTheDocument();
    expect(zone()).toHaveAttribute('tabindex', '0');
    expect(upload.calls).toHaveLength(1);
  });

  it('다른 데이터셋의 업로드는 이 데이터셋의 업로드를 잠그지 않는다 (WD-1898)', async () => {
    const OTHER_ID = 2;
    const first = gatedRequest('post', '/datasets/1/documents', accepted);
    const second = captureRequests('post', '/datasets/2/documents', accepted);
    const { user } = renderDatasetDetail(OTHER_ID, {
      path: '/data/datasets/2?tab=documents',
      permissions: DATASET_WRITE_PERMISSIONS,
      handlers: [
        first.handler,
        second.handler,
        http.get(API + '/datasets/2/documents', () => HttpResponse.json([])),
        http.get(API + '/datasets/2/ontology', () => HttpResponse.json(createBinding(1))),
        http.get(API + '/datasets/2/mapping', () => HttpResponse.json({ message: '매핑이 없습니다' }, { status: 404 })),
        ...datasetDetailHandlers(OTHER_ID, { detail: { ...documentDataset, id: OTHER_ID } }),
        ...datasetDetailHandlers(DATASET_ID, { detail: documentDataset }),
        ...tabHandlers(),
      ],
    });
    // 탭은 데이터셋마다 새로 마운트되지만(key={datasetId}) 데이터셋 1 의 업로드는 mutation 캐시에 남는다 — 그것이 데이터셋 2 를 잠그지 않는지 본다
    await screen.findByTestId('documents-empty-state');
    leaveTo('/data/datasets/1?tab=documents');
    await screen.findByRole('cell', { name: 'document_1.pdf' });
    await uploadFile(user);
    await screen.findByRole('button', { name: '업로드 중...' });

    leaveTo('/data/datasets/2?tab=documents');
    await screen.findByTestId('documents-empty-state');
    expect(screen.queryByRole('button', { name: '업로드 중...' })).not.toBeInTheDocument();
    expect(zone()).toHaveAttribute('tabindex', '0');
    await uploadFile(user, 'other.pdf');
    await waitFor(() => expect(second.calls).toHaveLength(1));
    first.gate.release();
    expect(await screen.findByText('「manual.pdf」 업로드를 시작했습니다. 처리에는 시간이 걸릴 수 있습니다.')).toBeInTheDocument();
  });

  it('여러 문서를 잇달아 삭제하면 처리 중인 문서의 삭제 버튼이 모두 꺼지고, 실패한 것만 다시 켜진다 (WD-1898)', async () => {
    vi.stubGlobal('confirm', vi.fn(() => true));
    const first = gatedRequest('delete', '/datasets/1/documents/1', failure());
    const second = gatedRequest('delete', '/datasets/1/documents/2', noContent);
    const { user } = renderTab([first.handler, second.handler], { documents: createDocuments(2), permissions: DATASET_WRITE_PERMISSIONS });
    await user.click(await screen.findByRole('button', { name: 'document_1.pdf 삭제' }));
    await user.click(deleteButton('document_2.pdf'));

    await waitFor(() => expect(deleteButton('document_2.pdf')).toBeDisabled());
    expect(deleteButton('document_1.pdf')).toBeDisabled();
    first.gate.release();
    await waitFor(() => expect(deleteButton('document_1.pdf')).toBeEnabled());
    expect(deleteButton('document_2.pdf')).toBeDisabled();
    second.gate.release();
    expect(await screen.findByText('「document_2.pdf」 문서를 삭제했습니다.')).toBeInTheDocument();
  });

  it('삭제 중에 탭을 떠났다 돌아와도 그 문서의 삭제 버튼은 꺼져 있다 (WD-1898)', async () => {
    const del = gatedRequest('delete', '/datasets/1/documents/1', noContent);
    const { user, leaveTab, returnTab } = renderDocumentsDetail([del.handler]);
    await user.click(await screen.findByRole('button', { name: 'document_1.pdf 삭제' }));
    await waitFor(() => expect(del.calls).toHaveLength(1));
    await leaveTab();
    await returnTab();

    expect(await screen.findByRole('button', { name: 'document_1.pdf 삭제' })).toBeDisabled();
    expect(deleteButton('document_2.pdf')).toBeEnabled();
    del.gate.release();
    expect(await screen.findByText('「document_1.pdf」 문서를 삭제했습니다.')).toBeInTheDocument();
  });

  it.each([
    ['삭제 뒤의 재조회', false],
    ['삭제 전에 시작한 재조회', true],
  ])('삭제한 문서는 목록을 다시 받기 전에도 사라진다 — %s가 끝나지 않을 때 (WD-1898)', async (_name, refetchFirst) => {
    vi.stubGlobal('confirm', vi.fn(() => true));
    const gate = createGate();
    let hold = false;
    const list = captureRequests('get', '/datasets/1/documents', async () => {
      if (hold) await gate.promise;
      return HttpResponse.json(createDocuments(2));
    });
    const del = captureRequests('delete', '/datasets/1/documents/1', noContent);
    const { user, queryClient } = renderTab([list.handler, del.handler], { permissions: DATASET_WRITE_PERMISSIONS });
    await screen.findByRole('cell', { name: 'document_1.pdf' });
    hold = true;
    if (refetchFirst) {
      act(() => void queryClient.invalidateQueries({ queryKey: ['datasets', DATASET_ID, 'documents'] }));
      await waitFor(() => expect(list.calls).toHaveLength(2));
    }
    await user.click(deleteButton('document_1.pdf'));

    await waitFor(() => expect(screen.queryByRole('cell', { name: 'document_1.pdf' })).not.toBeInTheDocument());
    expect(screen.getByRole('cell', { name: 'document_2.pdf' })).toBeInTheDocument();
    gate.release();
  });

  it('떠난 뒤 삭제가 끝나면, 삭제 전에 출발한 목록 응답이 늦게 와도 지운 문서가 되살아나지 않는다 (WD-1898)', async () => {
    const oldResponse = createGate();
    const nextResponse = createGate();
    // 첫 조회는 바로, 삭제 전 재조회와 돌아온 뒤의 재조회는 각각 붙잡는다 — 모두 삭제 전 목록을 돌려준다
    const list = captureRequests('get', '/datasets/1/documents', async () => {
      if (list.calls.length === 2) await oldResponse.promise;
      if (list.calls.length > 2) await nextResponse.promise;
      return HttpResponse.json(createDocuments(2));
    });
    const del = gatedRequest('delete', '/datasets/1/documents/1', noContent);
    const { user, queryClient, leaveTab, returnTab } = renderDocumentsDetail([list.handler, del.handler]);
    const queryKey = ['datasets', DATASET_ID, 'documents'];
    await screen.findByRole('cell', { name: 'document_1.pdf' });
    act(() => void queryClient.invalidateQueries({ queryKey }));
    await waitFor(() => expect(list.calls).toHaveLength(2));
    await user.click(deleteButton('document_1.pdf'));
    await waitFor(() => expect(del.calls).toHaveLength(1));
    await leaveTab();
    del.gate.release();
    await screen.findByText('「document_1.pdf」 문서를 삭제했습니다.');
    oldResponse.release();
    await waitFor(() => expect(queryClient.getQueryState(queryKey)?.fetchStatus).toBe('idle'));
    await returnTab();

    // 돌아온 뒤의 재조회가 끝나기 전에도 캐시에 지운 문서가 없어야 한다
    expect(screen.getByRole('cell', { name: 'document_2.pdf' })).toBeInTheDocument();
    expect(screen.queryByRole('cell', { name: 'document_1.pdf' })).not.toBeInTheDocument();
    nextResponse.release();
  });

  it('삭제하는 중에 탭을 떠나도 실패한 파일과 사유를 알린다 (WD-1898)', async () => {
    const del = gatedRequest('delete', '/datasets/1/documents/1', failure('파이프라인에서 참조 중인 문서는 삭제할 수 없습니다.', 409));
    const { user, leaveTab } = renderDocumentsDetail([del.handler]);
    await user.click(await screen.findByRole('button', { name: 'document_1.pdf 삭제' }));
    await waitFor(() => expect(del.calls).toHaveLength(1));
    await leaveTab();
    del.gate.release();

    expect(await screen.findByText('「document_1.pdf」 문서 삭제에 실패했습니다 — 사유: 파이프라인에서 참조 중인 문서는 삭제할 수 없습니다.')).toBeInTheDocument();
  });

  it('서버가 사유를 주지 않은 업로드·삭제 실패도 파일 이름을 알린다 (WD-1898)', async () => {
    vi.stubGlobal('confirm', vi.fn(() => true));
    const upload = captureRequests('post', '/datasets/1/documents', failure());
    const del = captureRequests('delete', '/datasets/1/documents/1', failure());
    const { user } = renderTab([upload.handler, del.handler], { permissions: DATASET_WRITE_PERMISSIONS });
    await uploadFile(user);
    expect(await screen.findByText('「manual.pdf」 업로드에 실패했습니다.')).toBeInTheDocument();
    await user.click(await screen.findByRole('button', { name: 'document_1.pdf 삭제' }));
    expect(await screen.findByText('「document_1.pdf」 문서 삭제에 실패했습니다.')).toBeInTheDocument();
  });

  it('인터넷 연결이 없으면 업로드·삭제는 멈추지 않고 바로 실패해 잠기지 않는다 (WD-1898)', async () => {
    const upload = captureRequests('post', '/datasets/1/documents', () => HttpResponse.error());
    const del = captureRequests('delete', '/datasets/1/documents/1', () => HttpResponse.error());
    const { user, queryClient } = renderDocumentsDetail([upload.handler, del.handler]);
    await screen.findByRole('cell', { name: 'document_1.pdf' });
    act(() => onlineManager.setOnline(false));
    await uploadFile(user);
    expect(await screen.findByText('「manual.pdf」 업로드에 실패했습니다.')).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: '업로드' })).toBeInTheDocument();
    await user.click(deleteButton('document_1.pdf'));
    expect(await screen.findByText('「document_1.pdf」 문서 삭제에 실패했습니다.')).toBeInTheDocument();
    await waitFor(() => expect(deleteButton('document_1.pdf')).toBeEnabled());
    expect(queryClient.isMutating()).toBe(0);

    // 연결돼도 잊고 있던 요청이 뒤늦게 나가지 않는다
    act(() => onlineManager.setOnline(true));
    await expectNoRequest(() => [...upload.calls.slice(1), ...del.calls.slice(1)]);
  });
});

describe('문서 탭 — 목록 조회 실패 (WD-1897)', () => {
  const TITLE = '문서 목록을 불러오지 못했습니다';
  const OFFLINE = '인터넷 연결이 없어 문서 목록을 불러오지 못하고 있습니다. 연결되면 자동으로 다시 불러옵니다.';
  const DOCUMENTS_KEY = ['datasets', DATASET_ID, 'documents'];
  /** 다른 곳의 변경처럼 목록을 다시 읽게 한다 */
  const refetchList = (queryClient: ReturnType<typeof renderTab>['queryClient']) => act(() => void queryClient.invalidateQueries({ queryKey: DOCUMENTS_KEY }));
  const listFailure = () => HttpResponse.json({ message: '목록 조회 실패' }, { status: 500 });
  const listOk = (documents: DocumentFileResponse[]) => () => HttpResponse.json(documents);

  /** 목록 조회 응답을 시험 도중 바꿀 수 있게 문서 탭을 올린다 — 기본 첫 응답은 500 이다 */
  function renderList(respond: () => Response | Promise<Response> = listFailure) {
    const source = { respond };
    const list = captureRequests('get', '/datasets/1/documents', () => source.respond());
    const upload = captureRequests('post', '/datasets/1/documents', () => HttpResponse.json(createDocuments(1)[0], { status: 202 }));
    return { ...renderTab([list.handler, upload.handler], { permissions: DATASET_WRITE_PERMISSIONS }), source, list };
  }

  /** 목록 영역 — 온톨로지 연결·검색과 섞이지 않게 단언은 이 안에서 한다 */
  const section = () => within(screen.getByTestId('document-list-section'));
  const findBanner = () => screen.findByTestId('documents-error');
  const retryButton = () => section().getByRole('button', { name: '다시 시도' });

  /** 업로드를 성공시켜 목록을 다시 읽게 하고, 그 다시 읽기가 500 으로 끝날 때까지 기다린다 */
  async function uploadThenFailRefetch(view: ReturnType<typeof renderList>) {
    view.source.respond = listFailure;
    const zone = await screen.findByRole('button', { name: '파일 업로드 영역, Enter 또는 Space로 파일 선택' });
    await view.user.upload(zone.querySelector('input[type="file"]') as HTMLInputElement, new File(['%PDF-1.4 test'], 'manual.pdf', { type: 'application/pdf' }));
    await view.user.click(screen.getByRole('button', { name: '업로드' }));
    // 화면이 그대로인 것을 볼 때 거짓 통과하지 않도록, 실패가 쿼리에 반영될 때까지 기다린다
    await waitFor(() => expect(view.queryClient.getQueryState(DOCUMENTS_KEY)).toMatchObject({ status: 'error', fetchStatus: 'idle' }));
  }

  it('조회가 500 이면 빈 상태 대신 까닭과 「다시 시도」를 보이고, 업로드·검색은 그대로다', async () => {
    renderList();
    const banner = await findBanner();
    expect(banner).toHaveTextContent(TITLE);
    expect(banner).toHaveTextContent('목록 조회 실패');
    expect(retryButton()).toBeInTheDocument();
    expect(section().queryByTestId('documents-empty-state')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '파일 업로드 영역, Enter 또는 Space로 파일 선택' })).toBeInTheDocument();
    expect(await searchBox()).toBeInTheDocument();
  });

  it('「다시 시도」가 성공하면 실제 목록을 보이고 초점이 목록 영역에 있다', async () => {
    const { user, source } = renderList();
    await findBanner();
    source.respond = listOk(createDocuments(1));
    await user.click(retryButton());

    expect(await section().findByRole('cell', { name: 'document_1.pdf' })).toBeInTheDocument();
    expect(section().queryByTestId('documents-error')).not.toBeInTheDocument();
    // 누른 버튼이 사라져도 초점은 이름 있는 목록 영역에 남는다
    expect(screen.getByRole('region', { name: '문서 목록' })).toBe(screen.getByTestId('document-list-section'));
    expect(screen.getByTestId('document-list-section')).toHaveFocus();
  });

  it('「다시 시도」가 0건이면 빈 상태를 보인다', async () => {
    const { user, source } = renderList();
    await findBanner();
    source.respond = listOk([]);
    await user.click(retryButton());

    expect(await section().findByTestId('documents-empty-state')).toBeInTheDocument();
    expect(section().queryByTestId('documents-error')).not.toBeInTheDocument();
  });

  it('다시 시도하는 동안 버튼을 잠그고, 또 실패하면 새 까닭이 남는다', async () => {
    const { user, source, list } = renderList();
    await findBanner();
    const { gate, respond } = gatedFailure('또 실패');
    source.respond = respond;
    await user.click(retryButton());

    const pending = await section().findByRole('button', { name: '다시 시도 중…' });
    expect(pending).toHaveAttribute('aria-disabled', 'true');
    expect(section().queryByText('불러오는 중...')).not.toBeInTheDocument();
    await user.click(pending);
    expect(list.calls).toHaveLength(2);
    gate.release();
    await waitFor(() => expect(section().getByTestId('documents-error')).toHaveTextContent('또 실패'));
    expect(retryButton()).toBeInTheDocument();
  });

  it('403 이면 까닭만 보이고 「다시 시도」가 없다', async () => {
    renderList(() => HttpResponse.json({ message: '권한이 없습니다' }, { status: 403 }));
    expect(await findBanner()).toHaveTextContent('권한이 없습니다');
    expect(section().queryByRole('button')).not.toBeInTheDocument();
    expect(section().queryByTestId('documents-empty-state')).not.toBeInTheDocument();
  });

  it('처음부터 오프라인이면 연결 대기 안내를 보이고, 연결되면 저절로 목록을 보인다', async () => {
    onlineManager.setOnline(false);
    renderList(listOk(createDocuments(1)));
    expect(await findBanner()).toHaveTextContent(OFFLINE);
    expect(section().queryByRole('button')).not.toBeInTheDocument();
    expect(section().queryByTestId('documents-empty-state')).not.toBeInTheDocument();

    act(() => onlineManager.setOnline(true));
    expect(await section().findByRole('cell', { name: 'document_1.pdf' })).toBeInTheDocument();
    expect(section().queryByTestId('documents-error')).not.toBeInTheDocument();
  });

  it('실패한 뒤 오프라인에서 「다시 시도」를 누르면 연결 대기 안내를 보인다', async () => {
    const { user, source } = renderList();
    await findBanner();
    source.respond = listOk(createDocuments(1));
    act(() => onlineManager.setOnline(false));
    await user.click(retryButton());

    await waitFor(() => expect(section().getByTestId('documents-error')).toHaveTextContent(OFFLINE));
    expect(section().queryByRole('button')).not.toBeInTheDocument();
    act(() => onlineManager.setOnline(true));
    expect(await section().findByRole('cell', { name: 'document_1.pdf' })).toBeInTheDocument();
  });

  it('받아 둔 목록은 다시 읽기가 실패해도 그대로 보인다', async () => {
    const view = renderList(listOk(createDocuments(1)));
    await section().findByRole('cell', { name: 'document_1.pdf' });
    await uploadThenFailRefetch(view);

    expect(section().getByRole('cell', { name: 'document_1.pdf' })).toBeInTheDocument();
    expect(section().queryByTestId('documents-error')).not.toBeInTheDocument();
  });

  it('0건을 받아 둔 뒤 다시 읽기가 실패하면 빈 상태 대신 안내를 보인다', async () => {
    const view = renderList(listOk([]));
    await screen.findByTestId('documents-empty-state');
    await uploadThenFailRefetch(view);

    expect(section().getByTestId('documents-error')).toHaveTextContent('목록 조회 실패');
    expect(section().queryByTestId('documents-empty-state')).not.toBeInTheDocument();
  });

  it.each([
    ['값 없이 실패한', false],
    ['0건을 받아 둔 뒤 실패한', true],
  ])('%s 탭을 다시 열면 누르지 않은 「다시 시도 중…」 대신 불러오는 중을 보인다', async (_name, cached) => {
    const source: { respond: () => Response | Promise<Response> } = { respond: cached ? listOk([]) : listFailure };
    const list = captureRequests('get', '/datasets/1/documents', () => source.respond());
    const { user, queryClient } = renderDatasetDetail(DATASET_ID, {
      path: '/data/datasets/1?tab=documents',
      permissions: DATASET_WRITE_PERMISSIONS,
      handlers: [list.handler, ...datasetDetailHandlers(DATASET_ID, { detail: documentDataset }), ...tabHandlers()],
    });
    if (cached) {
      await screen.findByTestId('documents-empty-state');
      source.respond = listFailure;
      refetchList(queryClient);
    }
    await findBanner();

    await user.click(screen.getByRole('tab', { name: '정보' }));
    await waitFor(() => expect(screen.queryByTestId('document-list-section')).not.toBeInTheDocument());
    const { gate, respond } = gatedFailure('새 조회 실패');
    source.respond = respond;
    const before = list.calls.length;
    await user.click(screen.getByRole('tab', { name: '문서' }));

    await waitFor(() => expect(list.calls).toHaveLength(before + 1));
    expect(section().getByText('불러오는 중...')).toBeInTheDocument();
    expect(section().queryByTestId('documents-error')).not.toBeInTheDocument();
    expect(section().queryByTestId('documents-empty-state')).not.toBeInTheDocument();
    gate.release();
    expect(await findBanner()).toHaveTextContent('새 조회 실패');
    expect(retryButton()).toBeInTheDocument();
  });
  it('0건을 받아 둔 뒤 다시 읽기가 오프라인으로 멈추면 빈 상태 대신 연결 대기 안내를 보인다 (WD-1897)', async () => {
    const { source, queryClient } = renderList(listOk([]));
    await screen.findByTestId('documents-empty-state');
    source.respond = listOk(createDocuments(1));
    act(() => onlineManager.setOnline(false));
    refetchList(queryClient);

    expect(await findBanner()).toHaveTextContent(OFFLINE);
    expect(section().queryByTestId('documents-empty-state')).not.toBeInTheDocument();
    act(() => onlineManager.setOnline(true));
    expect(await section().findByRole('cell', { name: 'document_1.pdf' })).toBeInTheDocument();
    expect(section().queryByTestId('documents-error')).not.toBeInTheDocument();
  });

  it('받아 둔 목록은 다시 읽기가 오프라인으로 멈춰도 배너 없이 보인다 (WD-1897)', async () => {
    const { queryClient } = renderList(listOk(createDocuments(1)));
    await section().findByRole('cell', { name: 'document_1.pdf' });
    act(() => onlineManager.setOnline(false));
    refetchList(queryClient);

    // 거짓 통과를 막으려고 쿼리가 실제로 멈춘 뒤에 본다
    await waitFor(() => expect(queryClient.getQueryState(DOCUMENTS_KEY)?.fetchStatus).toBe('paused'));
    expect(section().getByRole('cell', { name: 'document_1.pdf' })).toBeInTheDocument();
    expect(section().queryByTestId('documents-error')).not.toBeInTheDocument();
  });

  it('「다시 시도」 버튼은 배너 제목을 설명으로 가져 서로 구분된다 (WD-1897)', async () => {
    const binding = http.get(API + '/datasets/1/ontology', () => HttpResponse.json({ message: '연결 조회 실패' }, { status: 500 }));
    renderTab([binding, http.get(API + '/datasets/1/documents', listFailure)]);
    await findBanner();
    const bindingBanner = await screen.findByTestId('ontology-binding-error');

    expect(retryButton()).toHaveAccessibleDescription(TITLE);
    expect(within(bindingBanner).getByRole('button', { name: '다시 시도' })).toHaveAccessibleDescription('지식 모델 연결을 불러오지 못했습니다');
  });

  it('연결과 목록이 모두 실패했을 때 목록의 「다시 시도」는 목록만 다시 읽는다 (WD-1897)', async () => {
    const binding = captureRequests('get', '/datasets/1/ontology', () => HttpResponse.json({ message: '연결 조회 실패' }, { status: 500 }));
    const source: { respond: () => Response } = { respond: listFailure };
    const list = captureRequests('get', '/datasets/1/documents', () => source.respond());
    const { user } = renderTab([binding.handler, list.handler]);
    await findBanner();
    await screen.findByTestId('ontology-binding-error');
    const bindingCalls = binding.calls.length;

    source.respond = listOk(createDocuments(1));
    await user.click(retryButton());

    expect(await section().findByRole('cell', { name: 'document_1.pdf' })).toBeInTheDocument();
    expect(section().queryByTestId('documents-error')).not.toBeInTheDocument();
    expect(screen.getByTestId('ontology-binding-error')).toHaveTextContent('연결 조회 실패');
    expect(binding.calls).toHaveLength(bindingCalls);
    expect(screen.getByTestId('document-list-section')).toHaveFocus();
  });

  it.each([
    [500, '잠시 후 다시 시도해 주세요.'],
    [403, '이 데이터셋의 문서 목록을 볼 수 없습니다.'],
  ])('서버 메시지 없는 %i 실패는 폴백 문구를 보인다 (WD-1897)', async (status, fallback) => {
    renderList(() => new HttpResponse(null, { status }));
    expect(await findBanner()).toHaveTextContent(fallback);
  });
});

describe('문서 탭 — 문서 검색', () => {
  it('의미검색 결과를 표시한다 — 데이터셋 한정 payload·파일명·청크·순위 표기', async () => {
    const hits = [
      { chunkId: 11, documentFileId: 1, datasetId: DATASET_ID, fileName: 'document_1.pdf', chunkIndex: 3, content: '소화 방식은 물 분무, 포소화, 분말소화로 나뉜다.', score: 0.87 },
    ];
    const search = searchCapture(hits);
    const { user } = renderTab([search.handler]);
    await user.type(await searchBox(), '소화 방식');
    await user.click(screen.getByRole('button', { name: '검색' }));

    await waitFor(() => expect(search.calls).toHaveLength(1));
    expect((search.calls[0].body as { datasetIds: number[] }).datasetIds).toEqual([DATASET_ID]);
    expect(await screen.findByText(/소화 방식은 물 분무/)).toBeInTheDocument();
    // 검색 결과 span 은 「fileName · 청크 #N」 형태 — 문서 목록 셀과 구분된다
    expect(screen.getByText(/document_1\.pdf · 청크/)).toBeInTheDocument();
    // 기본 모드 HYBRID 는 RRF 점수라 % 대신 순위로 표기 — 첫 결과는 「관련도 1위」
    expect(screen.getByText('관련도 1위')).toBeInTheDocument();
  });

  it('검색 모드를 키워드로 선택하면 mode:KEYWORD 를 전송한다', async () => {
    const search = searchCapture();
    const { user } = renderTab([search.handler]);
    await user.click(await screen.findByRole('tab', { name: '키워드' }));
    await user.type(await searchBox(), '소화 방식');
    await user.click(screen.getByRole('button', { name: '검색' }));

    await waitFor(() => expect(search.calls).toHaveLength(1));
    expect(search.calls[0].body).toMatchObject({ query: '소화 방식', mode: 'KEYWORD' });
  });

  it('토스트가 되돌린 초점이 누른 검색 모드를 되돌리지 않아 고른 모드로 검색한다 (WD-1902)', async () => {
    const search = searchCapture();
    const { user } = renderTab([search.handler]);
    const box = await searchBox();
    const keyword = screen.getByRole('tab', { name: '키워드' });
    pressTabThenReturnFocus(box, keyword, screen.getByRole('tab', { name: '하이브리드' }));
    expect(keyword).toHaveAttribute('aria-selected', 'true');
    expect(keyword).toHaveFocus();
    await user.type(box, '소화 방식');
    await user.click(screen.getByRole('button', { name: '검색' }));

    await waitFor(() => expect(search.calls).toHaveLength(1));
    expect(search.calls[0].body).toMatchObject({ mode: 'KEYWORD' });
  });

  it('검색 결과 항목을 누르면 accordion 으로 펼쳐지고 다시 누르면 접힌다 (#291)', async () => {
    const hits = [{ chunkId: 99, documentFileId: 1, datasetId: DATASET_ID, fileName: 'document_1.pdf', chunkIndex: 1, content: '화재 감지 시스템은 열감지기와 연기감지기로 구성된다.', score: 0.92 }];
    const { user } = renderTab([searchCapture(hits).handler]);
    await user.type(await searchBox(), '화재 감지');
    await user.click(screen.getByRole('button', { name: '검색' }));

    // 결과 항목 — 목록 안의 role=button 항목
    const item = (await screen.findByText(/화재 감지 시스템은/)).closest('li') as HTMLElement;
    expect(item).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByText('▼ 펼치기')).toBeInTheDocument();
    await user.click(item);
    expect(item).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('▲ 접기')).toBeInTheDocument();
    await user.click(item);
    expect(item).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByText('▼ 펼치기')).toBeInTheDocument();
  });

  it('검색 입력창이 shadcn Input 컴포넌트로 렌더링된다 (#288)', async () => {
    renderTab();
    expect(await searchBox()).toHaveAttribute('data-slot', 'input');
  });
});

describe('문서 탭 — 온톨로지 연결 (#678)', () => {
  it('미바인딩이면 연결 카드가 보이고, 연결하면 PUT 뒤 사라지고 연결된 온톨로지가 표시된다', async () => {
    // 바인딩 조회는 서버처럼 상태를 따라간다 — 연결 PUT 이 들어온 뒤의 조회에만 「연결됨」을 돌려준다
    let bound = false;
    const put = captureRequests('put', '/datasets/1/ontology', () => {
      bound = true;
      return new HttpResponse(null, { status: 204 });
    });
    const binding = http.get(API + '/datasets/' + DATASET_ID + '/ontology', () => HttpResponse.json(createBinding(bound ? 1 : null)));
    const { user } = renderTab([put.handler, binding], { permissions: ['dataset:read', 'dataset:write'] });

    expect(await screen.findByTestId('ontology-binding-card')).toBeInTheDocument();
    expect(screen.queryByTestId('ontology-bound-status')).not.toBeInTheDocument();
    await chooseOption(user, screen.getByTestId('ontology-select'), '화재조사 보고서 (v1)');
    await user.click(screen.getByRole('button', { name: '연결' }));

    await waitFor(() => expect(put.calls).toHaveLength(1));
    // 「연결 없음」을 보고 눌렀다는 기준을 싣는다(WD-1919)
    expect(put.calls[0].body).toEqual({ ontologyId: 1, expectedOntologyAbsent: true });
    // 연결 성공 뒤 재조회가 「연결됨」을 받아 카드가 사라지고 연결된 온톨로지 이름이 보인다
    await waitFor(() => expect(screen.queryByTestId('ontology-binding-card')).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getByTestId('ontology-bound-status')).toHaveTextContent('연결된 지식 모델: 화재조사 보고서'));
  });

  it('이미 바인딩이면 연결 카드 없이 연결된 온톨로지 이름을 표시한다', async () => {
    renderTab([], { permissions: ['dataset:read', 'dataset:write'], bound: true });
    // 이름은 모델 조회가 끝난 뒤에 채워진다(그 전에는 #id)
    await waitFor(() => expect(screen.getByTestId('ontology-bound-status')).toHaveTextContent('연결된 지식 모델: 화재조사 보고서'));
    expect(screen.queryByTestId('ontology-binding-card')).not.toBeInTheDocument();
  });

  const LOAD_ERROR_TITLE = '지식 모델 연결을 불러오지 못했습니다';
  const LOAD_ERROR_LOCKED = '불러올 때까지 지식 모델을 연결하거나 바꿀 수 없습니다.';
  const loadFailure = () => HttpResponse.json({ message: '연결 조회 실패' }, { status: 500 });

  /** 연결 조회 응답을 시험 도중 바꿀 수 있게 문서 탭을 올린다 — 첫 응답은 500 이다 (WD-1886) */
  function renderBindingFailure(permissions: string[] = DATASET_WRITE_PERMISSIONS) {
    const source: { respond: () => Response | Promise<Response> } = { respond: loadFailure };
    const binding = captureRequests('get', '/datasets/1/ontology', () => source.respond());
    return { ...renderTab([binding.handler], { permissions }), binding, source };
  }

  const retryButton = () => screen.getByRole('button', { name: '다시 시도' });

  it('연결 조회가 실패하면 연결 카드 대신 까닭과 「다시 시도」를 보이고, 문서는 계속 쓸 수 있다 (WD-1886)', async () => {
    renderBindingFailure();
    const banner = await screen.findByTestId('ontology-binding-error');
    expect(banner).toHaveTextContent(LOAD_ERROR_TITLE);
    expect(banner).toHaveTextContent('연결 조회 실패');
    expect(banner).toHaveTextContent(LOAD_ERROR_LOCKED);
    expect(within(banner).getByRole('button', { name: '다시 시도' })).toBeInTheDocument();
    // 「모름」이므로 「없음」 카드도 「연결됨」 줄도 보이지 않는다
    expect(screen.queryByTestId('ontology-binding-card')).not.toBeInTheDocument();
    expect(screen.queryByTestId('ontology-bound-status')).not.toBeInTheDocument();
    // 연결 조회만 실패했으므로 업로드·목록·검색은 그대로다
    expect(await screen.findByRole('cell', { name: 'document_1.pdf' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '파일 업로드 영역, Enter 또는 Space로 파일 선택' })).toBeInTheDocument();
    expect(await searchBox()).toBeInTheDocument();
  });

  it('「다시 시도」가 성공하면 연결된 온톨로지를 보인다 (WD-1886)', async () => {
    const { user, source } = renderBindingFailure();
    await screen.findByTestId('ontology-binding-error');
    source.respond = () => HttpResponse.json(createBinding(1));
    await user.click(retryButton());

    await waitFor(() => expect(screen.getByTestId('ontology-bound-status')).toHaveTextContent('화재조사 보고서'));
    expect(screen.queryByTestId('ontology-binding-error')).not.toBeInTheDocument();
    expect(screen.queryByTestId('ontology-binding-card')).not.toBeInTheDocument();
  });

  it('「다시 시도」로 연결이 없는 것을 확인하면 연결 카드를 보인다 (WD-1886)', async () => {
    const { user, source } = renderBindingFailure();
    await screen.findByTestId('ontology-binding-error');
    source.respond = () => HttpResponse.json(createBinding(null));
    await user.click(retryButton());

    expect(await screen.findByTestId('ontology-binding-card')).toBeInTheDocument();
    expect(screen.queryByTestId('ontology-binding-error')).not.toBeInTheDocument();
  });

  it('「다시 시도」하는 동안 버튼을 잠그고, 또 실패하면 안내가 남는다 (WD-1886)', async () => {
    const { user, source, binding } = renderBindingFailure();
    const banner = await screen.findByTestId('ontology-binding-error');
    // 둘째 응답을 붙잡아 다시 읽는 중의 화면을 본다
    const { gate, respond } = gatedFailure('연결 조회 실패');
    source.respond = respond;
    await user.click(retryButton());

    const pending = await screen.findByRole('button', { name: '다시 시도 중…' });
    expect(pending).toHaveAttribute('aria-disabled', 'true');
    expect(banner).toHaveTextContent('연결 조회 실패');
    gate.release();

    expect(await screen.findByRole('button', { name: '다시 시도' })).not.toHaveAttribute('aria-disabled');
    expect(screen.getByTestId('ontology-binding-error')).toHaveTextContent('연결 조회 실패');
    expect(screen.queryByTestId('ontology-binding-card')).not.toBeInTheDocument();
    expect(binding.calls).toHaveLength(2);
  });

  it('조회 전용 사용자에게는 연결할 수 없다는 줄 없이 안내한다 (WD-1886)', async () => {
    renderBindingFailure(['dataset:read']);
    const banner = await screen.findByTestId('ontology-binding-error');
    expect(within(banner).getByRole('button', { name: '다시 시도' })).toBeInTheDocument();
    expect(banner).not.toHaveTextContent(LOAD_ERROR_LOCKED);
  });

  it.each([403, 404])('다시 해도 같은 실패(%i)에는 「다시 시도」 없이 까닭만 보인다 (WD-1886)', async (status) => {
    const { user, source } = renderBindingFailure();
    await screen.findByTestId('ontology-binding-error');
    // 다시 읽는 동안에는 마지막 오류(500)로 판정해 버튼이 남고, 새 실패가 오면 사라진다
    const { gate, respond } = gatedFailure('연결을 볼 수 없습니다', status);
    source.respond = respond;
    await user.click(retryButton());
    expect(await screen.findByRole('button', { name: '다시 시도 중…' })).toBeInTheDocument();
    gate.release();

    const banner = screen.getByTestId('ontology-binding-error');
    await waitFor(() => expect(banner).toHaveTextContent('연결을 볼 수 없습니다'));
    expect(within(banner).queryByRole('button')).not.toBeInTheDocument();
    expect(banner).not.toHaveTextContent(LOAD_ERROR_LOCKED);
    expect(screen.queryByTestId('ontology-binding-card')).not.toBeInTheDocument();
    // 누른 버튼이 사라져도 초점은 연결 영역에 남는다
    expect(screen.getByTestId('ontology-binding-area')).toHaveFocus();
  });

  /** 상세 화면의 문서 탭을 올린다 — 탭을 떠났다가 다시 여는 시험용. 연결 조회 응답은 source.respond 로 바꾼다 (WD-1886) */
  function renderBindingDetail(respond: () => Response | Promise<Response>) {
    const source = { respond };
    const binding = captureRequests('get', '/datasets/1/ontology', () => source.respond());
    const view = renderDatasetDetail(DATASET_ID, {
      path: '/data/datasets/1?tab=documents',
      permissions: DATASET_WRITE_PERMISSIONS,
      handlers: [binding.handler, ...datasetDetailHandlers(DATASET_ID, { detail: documentDataset }), ...tabHandlers()],
    });
    /** 받아 둔 연결을 다시 읽어 실패하게 한다 */
    const failRefetch = () => {
      source.respond = loadFailure;
      act(() => void view.queryClient.invalidateQueries({ queryKey: ['datasets', DATASET_ID, 'ontology-binding'] }));
    };
    const leaveTab = async () => {
      await view.user.click(screen.getByRole('tab', { name: '정보' }));
      await waitFor(() => expect(screen.queryByTestId('ontology-binding-area')).not.toBeInTheDocument());
    };
    return { ...view, source, binding, failRefetch, leaveTab };
  }

  it.each([
    ['값 없이 실패한', undefined],
    ['「없음」을 받아 둔 뒤 실패한', null],
  ])('%s 탭을 다시 열면 새 조회가 끝난 뒤에 안내를 보인다 (WD-1886)', async (_name, first) => {
    const { user, source, binding, failRefetch, leaveTab } = renderBindingDetail(
      first === undefined ? loadFailure : () => HttpResponse.json(createBinding(first)),
    );
    if (first === null) {
      await screen.findByTestId('ontology-binding-card');
      failRefetch();
    }
    expect(await screen.findByTestId('ontology-binding-error')).toHaveTextContent('연결 조회 실패');

    await leaveTab();
    const { gate, respond } = gatedFailure('새 조회 실패');
    source.respond = respond;
    const before = binding.calls.length;
    await user.click(screen.getByRole('tab', { name: '문서' }));

    // 새로 읽는 중에는 안내도 카드도 보이지 않는다
    await waitFor(() => expect(binding.calls).toHaveLength(before + 1));
    expect(screen.getByTestId('ontology-binding-area')).toBeEmptyDOMElement();
    gate.release();
    expect(await screen.findByTestId('ontology-binding-error')).toHaveTextContent('새 조회 실패');
    expect(retryButton()).toBeInTheDocument();
  });

  it('실패한 탭을 오프라인에서 다시 열었다가 연결되면 누르지 않은 「다시 시도 중…」을 보이지 않는다 (WD-1886)', async () => {
    const { user, source, binding, failRefetch, leaveTab } = renderBindingDetail(() => HttpResponse.json(createBinding(null)));
    await screen.findByTestId('ontology-binding-card');
    failRefetch();
    await screen.findByTestId('ontology-binding-error');
    await leaveTab();

    act(() => onlineManager.setOnline(false));
    await user.click(screen.getByRole('tab', { name: '문서' }));
    expect(await screen.findByTestId('ontology-binding-error')).toHaveTextContent('인터넷 연결이 없어');

    const { gate, respond } = gatedFailure('새 조회 실패');
    source.respond = respond;
    const before = binding.calls.length;
    act(() => onlineManager.setOnline(true));
    await waitFor(() => expect(binding.calls).toHaveLength(before + 1));
    expect(screen.getByTestId('ontology-binding-area')).toBeEmptyDOMElement();
    gate.release();
    expect(await screen.findByTestId('ontology-binding-error')).toHaveTextContent('새 조회 실패');
  });

  it('다른 데이터셋으로 옮기면 앞 데이터셋의 까닭을 보이지 않는다 (WD-1886)', async () => {
    const OTHER_ID = 2;
    const other: { respond: () => Response | Promise<Response> } = { respond: loadFailure };
    const otherBinding = captureRequests('get', '/datasets/2/ontology', () => other.respond());
    renderDatasetDetail(OTHER_ID, {
      path: '/data/datasets/2?tab=documents',
      permissions: DATASET_WRITE_PERMISSIONS,
      handlers: [
        otherBinding.handler,
        http.get(API + '/datasets/1/ontology', () => HttpResponse.json({ message: '앞 데이터셋 실패' }, { status: 500 })),
        http.get(API + '/datasets/2/documents', () => HttpResponse.json([])),
        ...datasetDetailHandlers(OTHER_ID, { detail: { ...documentDataset, id: OTHER_ID } }),
        ...datasetDetailHandlers(DATASET_ID, { detail: documentDataset }),
        ...tabHandlers(),
      ],
    });
    // 두 데이터셋을 한 번씩 열어 상세를 캐시에 둔다 — 그래야 옮길 때 로딩 화면 없이 탭이 이어진다
    expect(await screen.findByTestId('ontology-binding-error')).toHaveTextContent('연결 조회 실패');
    leaveTo('/data/datasets/1?tab=documents');
    await waitFor(() => expect(screen.getByTestId('ontology-binding-error')).toHaveTextContent('앞 데이터셋 실패'));

    const { gate, respond } = gatedFailure('새 데이터셋 실패');
    other.respond = respond;
    leaveTo('/data/datasets/2?tab=documents');
    await waitFor(() => expect(otherBinding.calls).toHaveLength(2));
    expect(screen.queryByTestId('ontology-binding-error')).not.toBeInTheDocument();
    gate.release();
    expect(await screen.findByTestId('ontology-binding-error')).toHaveTextContent('새 데이터셋 실패');
  });

  const OFFLINE_REASON = '인터넷 연결이 없어 지식 모델 연결을 불러오지 못하고 있습니다. 연결되면 자동으로 다시 불러옵니다.';

  it('오프라인으로 첫 연결 조회가 멈추면 연결 대기 안내를 보이고, 연결되면 저절로 실제 상태를 보인다 (WD-1886)', async () => {
    onlineManager.setOnline(false);
    renderTab([], { permissions: DATASET_WRITE_PERMISSIONS });

    const banner = await screen.findByTestId('ontology-binding-error');
    expect(banner).toHaveTextContent(OFFLINE_REASON);
    // 연결되면 저절로 다시 읽으므로 누를 것이 없다
    expect(within(banner).queryByRole('button')).not.toBeInTheDocument();
    expect(screen.queryByTestId('ontology-binding-card')).not.toBeInTheDocument();

    act(() => onlineManager.setOnline(true));
    expect(await screen.findByTestId('ontology-bound-status')).toBeInTheDocument();
    expect(screen.queryByTestId('ontology-binding-error')).not.toBeInTheDocument();
  });

  it('실패한 뒤 오프라인에서 「다시 시도」를 누르면 「다시 시도 중」에 멈추지 않고 연결 대기 안내를 보인다 (WD-1886)', async () => {
    const { user, source } = renderBindingFailure();
    await screen.findByTestId('ontology-binding-error');
    source.respond = () => HttpResponse.json(createBinding(1));
    act(() => onlineManager.setOnline(false));
    await user.click(retryButton());

    await waitFor(() => expect(screen.getByTestId('ontology-binding-error')).toHaveTextContent(OFFLINE_REASON));
    expect(screen.queryByRole('button', { name: '다시 시도 중…' })).not.toBeInTheDocument();
    act(() => onlineManager.setOnline(true));
    expect(await screen.findByTestId('ontology-bound-status')).toBeInTheDocument();
  });

  /** 첫 조회는 성공하고, 연결 PUT 은 성공하지만 뒤이은 재확인이 실패하는 문서 탭을 올린다 (WD-1886) */
  function renderRecheckFailure(initialOntologyId: number | null) {
    const source: { respond: () => Response } = { respond: () => HttpResponse.json(createBinding(initialOntologyId)) };
    const binding = captureRequests('get', '/datasets/1/ontology', () => source.respond());
    const put = captureRequests('put', '/datasets/1/ontology', () => {
      source.respond = loadFailure;
      return new HttpResponse(null, { status: 204 });
    });
    // 연결을 바꾸면 다시 읽기가 실패해도 새 온톨로지의 스키마를 읽는다(WD-1892)
    const schema = http.get(API + '/ontology/2', () => HttpResponse.json(createOntologySchema({ domain: '건축물 대장', schemaVersion: 3 })));
    return { ...renderTab([put.handler, binding.handler, schema], { permissions: DATASET_WRITE_PERMISSIONS }), source };
  }

  /** 연결 쿼리에 다시 읽기 실패가 반영될 때까지 기다린다 — 화면이 그대로인 것을 볼 때 거짓 통과를 막는다 (WD-1886) */
  const waitBindingError = (queryClient: ReturnType<typeof renderTab>['queryClient']) =>
    waitFor(() => expect(queryClient.getQueryState(['datasets', DATASET_ID, 'ontology-binding'])?.status).toBe('error'));

  it('「없음」을 받아 둔 뒤 다시 읽기가 실패하면 연결 카드 대신 안내를 보인다 (WD-1886)', async () => {
    const { user, source, queryClient } = renderRecheckFailure(null);
    await screen.findByTestId('ontology-binding-card');
    // 화면에서 연결하면 새 연결을 바로 알게 되므로(WD-1892), 「없음」인 채 다시 읽기만 실패시킨다
    source.respond = loadFailure;
    act(() => void queryClient.invalidateQueries({ queryKey: ['datasets', DATASET_ID, 'ontology-binding'] }));

    expect(await screen.findByTestId('ontology-binding-error')).toHaveTextContent('연결 조회 실패');
    expect(screen.queryByTestId('ontology-binding-card')).not.toBeInTheDocument();

    source.respond = () => HttpResponse.json(createBinding(1));
    await user.click(retryButton());
    expect(await screen.findByTestId('ontology-bound-status')).toBeInTheDocument();
    expect(screen.queryByTestId('ontology-binding-error')).not.toBeInTheDocument();
  });

  it('첫 연결 직후 다시 읽기가 실패해도 연결된 온톨로지를 보인다 (WD-1892)', async () => {
    const { user, queryClient } = renderRecheckFailure(null);
    await screen.findByTestId('ontology-binding-card');
    await chooseOption(user, screen.getByTestId('ontology-select'), '화재조사 보고서 (v1)');
    await user.click(screen.getByRole('button', { name: '연결' }));

    await waitBindingError(queryClient);
    await waitFor(() => expect(screen.getByTestId('ontology-bound-status')).toHaveTextContent('연결된 지식 모델: 화재조사 보고서'));
    expect(screen.queryByTestId('ontology-binding-error')).not.toBeInTheDocument();
    expect(screen.queryByTestId('ontology-binding-card')).not.toBeInTheDocument();
  });

  it('온톨로지를 바꾼 직후 다시 읽기가 실패해도 새 온톨로지를 보이고, 「변경」 창의 선택지에서 뺀다 (WD-1892)', async () => {
    const { user, queryClient } = renderRecheckFailure(1);
    await user.click(await screen.findByRole('button', { name: '변경' }));
    await chooseOption(user, screen.getByTestId('ontology-change-select'), '건축물 대장 (v3)');
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: '변경' }));

    await waitBindingError(queryClient);
    await waitFor(() => expect(screen.getByTestId('ontology-bound-status')).toHaveTextContent('연결된 지식 모델: 건축물 대장'));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    // 다시 연 창은 새 온톨로지를 「현재」로 알고, 바꿀 대상에서 뺀다
    await user.click(screen.getByRole('button', { name: '변경' }));
    const dialog = await screen.findByRole('dialog', { name: '지식 모델 변경' });
    expect(dialog).toHaveTextContent('현재: 건축물 대장');
    await user.click(within(dialog).getByTestId('ontology-change-select'));
    expect(await screen.findByRole('option', { name: '화재조사 보고서 (v1)' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: '건축물 대장 (v3)' })).not.toBeInTheDocument();
  });

  it('연결됨을 받아 둔 뒤 다시 읽기가 실패해도 연결된 온톨로지가 그대로 보인다 (WD-1886)', async () => {
    const { source, queryClient } = renderRecheckFailure(1);
    await waitFor(() => expect(screen.getByTestId('ontology-bound-status')).toHaveTextContent('연결된 지식 모델: 화재조사 보고서'));
    // 연결을 바꾸지 않고 다시 읽기만 실패하게 한다 — PUT 으로 일으키면 새 연결을 이미 알아 이 상황이 아니다 (WD-1892)
    source.respond = loadFailure;
    await act(() => queryClient.invalidateQueries({ queryKey: ['datasets', DATASET_ID, 'ontology-binding'] }));

    await waitBindingError(queryClient);
    expect(screen.getByTestId('ontology-bound-status')).toHaveTextContent('연결된 지식 모델: 화재조사 보고서');
    expect(screen.queryByTestId('ontology-binding-error')).not.toBeInTheDocument();
  });
});

describe('문서 탭 — 온톨로지 변경 (WD-1694)', () => {
  it('쓰기 권한이 있으면 「연결된 온톨로지: ○○」 뒤에 「변경」이 보이고 누르면 대화상자가 열린다', async () => {
    const { user } = renderTab([], { permissions: ['dataset:read', 'dataset:write'] });
    const button = await screen.findByRole('button', { name: '변경' });
    expect(screen.getByTestId('ontology-bound-status')).toContainElement(button);
    await waitFor(() => expect(screen.getByTestId('ontology-bound-status')).toHaveTextContent('연결된 지식 모델: 화재조사 보고서변경'));
    await user.click(button);
    const dialog = await screen.findByRole('dialog', { name: '지식 모델 변경' });
    expect(dialog).toHaveTextContent('현재: 화재조사 보고서');
  });

  it('조회 전용이면 「변경」이 보이지 않는다', async () => {
    renderTab([], { permissions: ['dataset:read'] });
    await waitFor(() => expect(screen.getByTestId('ontology-bound-status')).toHaveTextContent('연결된 지식 모델: 화재조사 보고서'));
    expect(screen.queryByRole('button', { name: '변경' })).not.toBeInTheDocument();
  });

  it('저장 매핑을 아직 읽는 중이면 새 온톨로지를 골라도 실행 버튼이 비활성이고, 읽은 뒤에야 경고와 함께 활성이 된다 (리뷰 후속)', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const mapping = http.get(API + '/datasets/' + DATASET_ID + '/mapping', async () => {
      await gate;
      return HttpResponse.json(createMappingResponse());
    });
    const { user } = renderTab([mapping], { permissions: ['dataset:read', 'dataset:write'] });
    await user.click(await screen.findByRole('button', { name: '변경' }));
    const dialog = await screen.findByRole('dialog', { name: '지식 모델 변경' });
    await chooseOption(user, within(dialog).getByRole('combobox', { name: /새 지식 모델/ }), '건축물 대장 (v3)');
    expect(within(dialog).getByRole('button', { name: '변경' })).toBeDisabled();
    expect(within(dialog).getByTestId('ontology-change-checking')).toHaveTextContent('기존 매핑을 확인하는 중입니다…');
    release();
    const submit = await within(dialog).findByRole('button', { name: '매핑 삭제 후 변경' });
    expect(submit).toBeEnabled();
  });

  it('저장 매핑 조회가 500 이면 「기존 매핑을 확인하지 못했습니다.」 일반 경고와 「매핑 삭제 후 변경」 버튼이다 (리뷰 후속)', async () => {
    const mapping = http.get(API + '/datasets/' + DATASET_ID + '/mapping', () => HttpResponse.json({ message: '서버 오류' }, { status: 500 }));
    const { user } = renderTab([mapping], { permissions: ['dataset:read', 'dataset:write'] });
    await user.click(await screen.findByRole('button', { name: '변경' }));
    const dialog = await screen.findByRole('dialog', { name: '지식 모델 변경' });
    await within(dialog).findByText('기존 매핑을 확인하지 못했습니다. 매핑이 있으면 모두 삭제됩니다.');
    expect(within(dialog).getByText('기존 매핑 삭제')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: '매핑 삭제 후 변경' })).toBeInTheDocument();
  });

  it('탭을 연 사이 다른 곳에서 온톨로지가 바뀌면 창을 열 때 새 온톨로지로 보인다 (WD-1919)', async () => {
    let current = 1;
    const binding = http.get(API + '/datasets/' + DATASET_ID + '/ontology', () => HttpResponse.json(createBinding(current)));
    const schema = http.get(API + '/ontology/2', () => HttpResponse.json(createOntologySchema({ domain: '건축물 대장', schemaVersion: 3 })));
    const { user } = renderTab([binding, schema], { permissions: ['dataset:read', 'dataset:write'] });
    const button = await screen.findByRole('button', { name: '변경' });
    await waitFor(() => expect(screen.getByTestId('ontology-bound-status')).toHaveTextContent('연결된 지식 모델: 화재조사 보고서'));
    // 화면은 아무것도 다시 읽지 않은 채 서버의 연결만 바뀐다
    current = 2;
    await user.click(button);
    const dialog = await screen.findByRole('dialog', { name: '지식 모델 변경' });
    await waitFor(() => expect(dialog).toHaveTextContent('현재: 건축물 대장'));
  });

  it('새 온톨로지를 고르고 실행하면 PUT 이 한 번 가고 줄이 새 온톨로지 이름으로 바뀐다', async () => {
    // 바인딩 조회는 서버처럼 상태를 따라간다 — PUT 뒤에는 2번 온톨로지를 돌려준다
    let changed = false;
    const put = captureRequests('put', '/datasets/1/ontology', () => {
      changed = true;
      return new HttpResponse(null, { status: 204 });
    });
    const binding = http.get(API + '/datasets/' + DATASET_ID + '/ontology', () => HttpResponse.json(createBinding(changed ? 2 : 1)));
    const schema = http.get(API + '/ontology/2', () => HttpResponse.json(createOntologySchema({ domain: '건축물 대장', schemaVersion: 3 })));
    const { user } = renderTab([put.handler, binding, schema], { permissions: ['dataset:read', 'dataset:write'] });
    await user.click(await screen.findByRole('button', { name: '변경' }));
    const dialog = await screen.findByRole('dialog', { name: '지식 모델 변경' });
    const submit = within(dialog).getByRole('button', { name: '변경' });
    expect(submit).toBeDisabled();
    await chooseOption(user, within(dialog).getByRole('combobox', { name: /새 지식 모델/ }), '건축물 대장 (v3)');
    await user.click(submit);

    await waitFor(() => expect(put.calls).toHaveLength(1));
    // WD-1919: 창이 알린 연결(1)과 「매핑 없음」을 기준으로 보낸다
    expect(put.calls[0].body).toEqual({ ontologyId: 2, expectedOntologyId: 1, expectedMappingAbsent: true });
    await findToast('지식 모델을 연결했습니다.');
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '지식 모델 변경' })).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getByTestId('ontology-bound-status')).toHaveTextContent('연결된 지식 모델: 건축물 대장'));
  });
});

describe('문서 검색 — 플랫폼 DB 검색 꺼짐 (WD-495)', () => {
  /** 기능 응답을 바꿔 문서 탭을 올린다 */
  function renderWithCaps(body: unknown, status = 200) {
    return renderTab([], { caps: http.get(API + CAPS_PATH, () => HttpResponse.json(body as object, { status })) } as never);
  }

  it('둘 다 꺼지면 검색창 대신 안내 배너를 보이고 검색 요청은 없다', async () => {
    const search = searchCapture();
    renderScreen(<DatasetDocumentsTab dataset={documentDataset} datasetId={DATASET_ID} />, {
      handlers: [search.handler, http.get(API + CAPS_PATH, () => HttpResponse.json({ vectorSearch: false, trigramSearch: false })), ...tabHandlers(), ...dataBaseHandlers()],
    });
    const banner = (await screen.findByText(DOC_BANNER)).closest('[data-slot="inline-banner"]') as HTMLElement;
    expect(banner).toHaveAttribute('data-variant', 'info');
    expect(screen.queryByPlaceholderText('검색어를 입력하세요')).not.toBeInTheDocument();
    expect(modeTabs()).toEqual([]);
    // 문서 목록 등 나머지 탭 내용은 그대로다
    expect(await screen.findByText('document_1.pdf')).toBeInTheDocument();
    await expectNoRequest(search.calls);
  });

  it('벡터만 꺼지면 의미·하이브리드를 숨기고 키워드로 검색한다', async () => {
    const search = searchCapture();
    const view = renderScreen(<DatasetDocumentsTab dataset={documentDataset} datasetId={DATASET_ID} />, {
      handlers: [search.handler, http.get(API + CAPS_PATH, () => HttpResponse.json({ vectorSearch: false, trigramSearch: true })), ...tabHandlers(), ...dataBaseHandlers()],
    });
    await waitFor(() => expect(modeTabs()).toEqual(['키워드']));
    expect(screen.getByRole('tab', { name: '키워드' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.queryByText(DOC_BANNER)).not.toBeInTheDocument();
    await view.user.type(await searchBox(), '소화 방식');
    await view.user.click(screen.getByRole('button', { name: '검색' }));
    await waitFor(() => expect(search.calls).toHaveLength(1));
    expect(search.calls[0].body).toMatchObject({ query: '소화 방식', mode: 'KEYWORD' });
  });

  it('트라이그램만 꺼지면 키워드·하이브리드를 숨기고 의미로 검색한다 (하이브리드는 둘 다 필요)', async () => {
    const search = searchCapture();
    const view = renderScreen(<DatasetDocumentsTab dataset={documentDataset} datasetId={DATASET_ID} />, {
      handlers: [search.handler, http.get(API + CAPS_PATH, () => HttpResponse.json({ vectorSearch: true, trigramSearch: false })), ...tabHandlers(), ...dataBaseHandlers()],
    });
    await waitFor(() => expect(modeTabs()).toEqual(['의미']));
    expect(screen.getByRole('tab', { name: '의미' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.queryByText(DOC_BANNER)).not.toBeInTheDocument();
    await view.user.type(await searchBox(), '소화 방식');
    await view.user.click(screen.getByRole('button', { name: '검색' }));
    await waitFor(() => expect(search.calls).toHaveLength(1));
    expect(search.calls[0].body).toMatchObject({ query: '소화 방식', mode: 'SEMANTIC' });
  });

  it('PG(둘 다 켜짐)는 세 모드를 그대로 보인다', async () => {
    renderWithCaps({ vectorSearch: true, trigramSearch: true });
    await waitFor(() => expect(modeTabs()).toEqual(['하이브리드', '의미', '키워드']));
    expect(screen.queryByText(DOC_BANNER)).not.toBeInTheDocument();
  });

  it('capabilities 조회가 실패하면 켜짐으로 보고 세 모드를 보인다', async () => {
    renderWithCaps({ message: 'boom' }, 500);
    // 조회 실패를 기다린 뒤에도(재시도 2회) 화면이 그대로다 — 조회 중 화면과 같아 거짓 통과하지 않도록 실패 응답이 닿은 뒤를 본다
    await waitFor(() => expect(modeTabs()).toEqual(['하이브리드', '의미', '키워드']));
    expect(screen.queryByText(DOC_BANNER)).not.toBeInTheDocument();
  });

  it('capabilities 조회 중에는 배너를 띄우지 않고 세 모드를 보이며, 응답이 오면 안내로 바뀐다', async () => {
    const gate = createGate();
    renderScreen(<DatasetDocumentsTab dataset={documentDataset} datasetId={DATASET_ID} />, {
      handlers: [
        http.get(API + CAPS_PATH, async () => {
          await gate.promise;
          return HttpResponse.json({ vectorSearch: false, trigramSearch: false });
        }),
        ...tabHandlers(),
        ...dataBaseHandlers(),
      ],
    });
    // 응답이 늦는 동안 PG 설치본에서 배너가 번쩍이지 않아야 한다
    await waitFor(() => expect(modeTabs()).toEqual(['하이브리드', '의미', '키워드']));
    expect(screen.queryByText(DOC_BANNER)).not.toBeInTheDocument();
    gate.release();
    expect(await screen.findByText(DOC_BANNER)).toBeInTheDocument();
  });
});

describe('문서 검색 — 벡터 저장소 일시 중단 (WD-724)', () => {
  /** 기능 응답 소스를 바꿀 수 있게 올린다 */
  function renderWithSource(source: { body: unknown }, handlers: RequestHandler[] = []) {
    const caps = captureRequests('get', CAPS_PATH, () => HttpResponse.json(source.body as object));
    const view = renderScreen(<DatasetDocumentsTab dataset={documentDataset} datasetId={DATASET_ID} />, {
      handlers: [...handlers, caps.handler, ...tabHandlers(), ...dataBaseHandlers()],
    });
    return { ...view, caps };
  }

  it('저장소가 내려가 있으면 안내를 띄우고 검색을 막는다 — 모드 탭·검색창은 남는다', async () => {
    const search = searchCapture();
    const { user } = renderWithSource({ body: DOWN }, [search.handler]);

    const banner = (await screen.findByText(PAUSED_BANNER, { exact: false })).closest('[data-slot="inline-banner"]') as HTMLElement;
    expect(banner).toHaveAttribute('data-variant', 'warning');
    // 지원 여부는 그대로라 모드 탭·검색창은 남는다(설치본 꺼짐 안내와 다르다)
    expect(screen.getByRole('tab', { name: '하이브리드' })).toBeInTheDocument();
    const input = await searchBox();
    await user.type(input, '소화 방식');
    expect(screen.getByRole('button', { name: '검색' })).toBeDisabled();
    await user.type(input, '{Enter}');
    await expectNoRequest(search.calls);
  });

  it('저장소가 정상이면 안내 없이 검색한다', async () => {
    const search = searchCapture();
    const { user } = renderWithSource({ body: UP }, [search.handler]);
    // 모드 탭은 기능 응답이 화면에 반영된 뒤에만 나온다 — 요청이 나간 것만 보면 응답 전 화면을 단언하게 된다
    expect(await screen.findByRole('tab', { name: '하이브리드' })).toBeInTheDocument();
    expect(screen.queryByText(PAUSED_BANNER, { exact: false })).not.toBeInTheDocument();
    await user.type(await searchBox(), '소화 방식');
    await user.click(screen.getByRole('button', { name: '검색' }));
    await waitFor(() => expect(search.calls).toHaveLength(1));
    expect(search.calls[0].body).toMatchObject({ query: '소화 방식', mode: 'HYBRID' });
  });

  it('옛 서버(필드 없음)는 켜짐으로 본다', async () => {
    const { user } = renderWithSource({ body: { vectorSearch: true, trigramSearch: true } });
    // 응답이 반영된 신호(모드 탭)를 기다린 뒤 단언한다 — 응답 전 화면도 배너 없음·버튼 켜짐이라 거짓 통과를 막는다
    expect(await screen.findByRole('tab', { name: '하이브리드' })).toBeInTheDocument();
    await user.type(await searchBox(), '소화 방식');
    expect(screen.queryByText(PAUSED_BANNER, { exact: false })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '검색' })).toBeEnabled();
  });

  it('검색 중 저장소가 내려가 빈 결과가 오면 기능 상태를 다시 물어 안내를 띄운다', async () => {
    // 화면을 열 때는 정상 — 그 뒤 저장소가 내려가 서버가 빈 목록을 준 경우다
    const source = { body: UP as unknown };
    const search = searchCapture();
    const { user, caps } = renderWithSource(source, [search.handler]);
    await waitFor(() => expect(caps.calls).toHaveLength(1));
    expect(screen.queryByText(PAUSED_BANNER, { exact: false })).not.toBeInTheDocument();

    source.body = DOWN;
    await user.type(await searchBox(), '소화 방식');
    await user.click(screen.getByRole('button', { name: '검색' }));
    await waitFor(() => expect(search.calls).toHaveLength(1));

    await waitFor(() => expect(caps.calls).toHaveLength(2));
    expect(await screen.findByText(PAUSED_BANNER, { exact: false })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '검색' })).toBeDisabled();
  });
});

describe('DOCUMENT 데이터셋 상세 화면', () => {
  /** DOCUMENT 상세를 올린다 — 문서 탭이 읽는 조회를 함께 깐다 */
  function renderDocumentDetail(path: string) {
    return renderDatasetDetail(DATASET_ID, {
      path,
      handlers: [...tabHandlers(), ...datasetDetailHandlers(DATASET_ID, { detail: documentDataset })],
    });
  }

  it('문서 탭을 보이고 필드/데이터 탭을 숨긴다', async () => {
    renderDocumentDetail('/data/datasets/' + DATASET_ID + '?tab=documents');
    expect(await screen.findByRole('tab', { name: '문서' })).toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: '필드' })).not.toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: '데이터' })).not.toBeInTheDocument();
    expect(await screen.findByText('document_1.pdf')).toBeInTheDocument();
  });

  it('정보 탭에서 행/컬럼 카드가 숨겨지고 크래시 없이 렌더된다 (#286)', async () => {
    // 렌더 도중 미처리 예외가 없어야 한다 — React 가 던진 오류는 window error 로도 올라온다
    const errors: unknown[] = [];
    const onError = (e: ErrorEvent) => errors.push(e.error);
    window.addEventListener('error', onError);
    try {
      renderDocumentDetail('/data/datasets/' + DATASET_ID);
      expect(await screen.findByRole('tab', { name: '정보' })).toHaveAttribute('data-state', 'active');
      await screen.findByRole('heading', { name: documentDataset.name });
      // DOCUMENT 유형은 「행」·「개 컬럼」 통계 카드를 표시하지 않는다
      expect(screen.queryByText('행', { exact: true })).not.toBeInTheDocument();
      expect(screen.queryByText('개 컬럼', { exact: true })).not.toBeInTheDocument();
      expect(errors).toHaveLength(0);
    } finally {
      window.removeEventListener('error', onError);
    }
  });

  it('헤더에 쿼리 작성·차트 만들기 버튼이 표시되지 않는다 (#287)', async () => {
    renderDocumentDetail('/data/datasets/' + DATASET_ID);
    await screen.findByRole('heading', { name: documentDataset.name });
    expect(screen.getByRole('tab', { name: '정보' })).toHaveAttribute('data-state', 'active');
    expect(screen.queryByRole('button', { name: '쿼리 작성' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '차트 만들기' })).not.toBeInTheDocument();
  });
});
