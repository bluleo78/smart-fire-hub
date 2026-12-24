/**
 * FILE 데이터셋 오브젝트 탭(DatasetObjectsTab) 화면 시험 (WD-1436 기타 탭).
 *  - dataset-object-browser.spec.ts: 폴더 탐색(뒤로가기·직접 진입·빈 안내·더 보기·실패·경로 거부), 이름 검색(q·공백·무일치·뒤로가기·상한 안내),
 *    현재 폴더로 업로드(path 본문), 폴더 이름 보존(\ 와 공백, WD-776), 파일별 업로드 실패·거부 목록(WD-776·783), 재조회 실패 알림(WD-776·1443)을 옮겼다.
 *    남긴 것: 폴더 이동 대표 흐름(@wiring), 폴더 선택(webkitdirectory)의 하위 경로 유지와 「다시 불러오기」 초점 시험 2건(@input).
 *  - dataset-export-policy.spec.ts 의 「FILE 데이터셋 오브젝트 — inline/attachment 분리」 3건: presign 요청의 disposition·내보내기 금지 시 아이콘 숨김·403 사유 토스트.
 * 서버는 MSW 로 모킹한다 — GET /objects?path=&q=&token=, POST upload-urls {path, files}, presign GET, MinIO PUT 계약만 따른다.
 * window.open 은 가짜 창(이동 주소·닫힘만 기록)으로 바꾼다 — 팝업 자체의 동작은 브라우저 소관이다(E2E 와 같은 전제).
 */
import { focusManager, onlineManager } from '@tanstack/react-query';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse, type RequestHandler } from 'msw';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/test/renderScreen';

import type { ObjectItem, ObjectListResponse } from '../../../api/objects';
import { offlineListMessage } from '../../../hooks/useOnlineStatus';
import { createGate, sleep } from '../../admin/adminShared.test-helpers';
import { API,dataBaseHandlers, expectNoRequest, expectNoToast } from '../dataTest.test-helpers';
import { DatasetObjectsTab } from './DatasetObjectsTab';

const DATASET_ID = 7;
const PREFIX = 'equip/';
const MINIO = 'https://minio.example.com/put';

/** 파일 한 건 — name 은 데이터셋 prefix 를 뺀 전체 상대 경로(모든 모드 공통 계약), key 는 prefix 를 붙인 전체 키 */
function file(name: string, size = 2048): ObjectItem {
  return { key: PREFIX + name, name, size, lastModified: '2026-07-20T00:00:00Z' };
}

/** 폴더 모드 한 페이지 응답 — folders 의 path 는 상대 경로 + 끝 '/', name 은 마지막 세그먼트 */
function folderPage(folders: string[], objects: ObjectItem[], extra: Partial<ObjectListResponse> = {}): ObjectListResponse {
  return {
    folders: folders.map((p) => ({ path: p, name: p.replace(/\/$/, '').split('/').pop()! })),
    objects,
    nextToken: null,
    hasMore: false,
    truncated: false,
    ...extra,
  };
}

/** 모킹 폴더 트리 — 키는 서버에 넘어오는 ?path= 값(루트는 '') */
const TREE: Record<string, ObjectListResponse> = {
  '': folderPage(['제품/', '문서/'], [file('readme.txt', 100)]),
  제품: folderPage(['제품/Tibero7/'], [file('제품/개요.pdf')]),
  '제품/Tibero7': folderPage([], [file('제품/Tibero7/설치.pdf', 1048576)]),
  문서: folderPage([], []),
};

type TreeEntry = ObjectListResponse | ((token: string | null) => ObjectListResponse);

/** 오브젝트 목록 모킹 — 요청의 쿼리 파라미터를 순서대로 requests 에 쌓는다. 트리에 없는 폴더는 빈 폴더 */
function objectsServer(options: { search?: (q: string, token: string | null) => ObjectListResponse; tree?: Record<string, TreeEntry> } = {}) {
  const tree = options.tree ?? TREE;
  const requests: URLSearchParams[] = [];
  const handler = http.get(API + '/datasets/' + DATASET_ID + '/objects', ({ request }) => {
    const params = new URL(request.url).searchParams;
    requests.push(params);
    const q = params.get('q');
    const token = params.get('token');
    let body: ObjectListResponse;
    if (q) {
      body = options.search ? options.search(q, token) : folderPage([], []);
    } else {
      const entry = tree[params.get('path') ?? ''];
      body = typeof entry === 'function' ? entry(token) : (entry ?? folderPage([], []));
    }
    return HttpResponse.json(body as unknown as Record<string, unknown>);
  });
  return { handler, requests };
}

type UploadBody = { path?: string; files: { filename: string }[] };

/**
 * upload-urls 와 MinIO PUT 을 모킹하고 요청 본문·PUT URL 을 모은다. 대상 키는 서버 계약대로 prefix + path/ + filename, PUT URL 은 묶음 안 순서(put/<i>)다.
 * @param rejectReason 파일 이름을 받아 서버가 그 파일만 거부할 사유를 준다(WD-776 — 그 자리는 key·uploadUrl 없이 error 만)
 * @param putStatus n 번째(0부터) MinIO PUT 의 응답 상태 — 기본 200
 * @param urlsFail n 번째(0부터) upload-urls 요청을 네트워크 오류로 통째로 실패시킨다(WD-1901)
 */
function uploadServer(
  options: {
    rejectReason?: (filename: string) => string | undefined;
    putStatus?: (n: number) => number;
    urlsFail?: (n: number) => boolean;
    /** n 번째(0부터) upload-urls 요청을 붙잡거나(promise) 요청째 실패(상태 코드)시킨다 — 겹친 업로드용 */
    onRequest?: (n: number) => Promise<number | void>;
  } = {},
) {
  const payloads: UploadBody[] = [];
  const puts: string[] = [];
  const urls = http.post(API + '/datasets/' + DATASET_ID + '/objects/upload-urls', async ({ request }) => {
    const body = (await request.json()) as UploadBody;
    payloads.push(body);
    // 묶음 전체 실패(WD-1901) — 본문을 모은 뒤 끊어 재시도가 무엇을 보냈는지 볼 수 있게 한다
    if (options.urlsFail?.(payloads.length - 1)) return HttpResponse.error();
    const failStatus = await options.onRequest?.(payloads.length - 1);
    if (failStatus) return HttpResponse.json({ status: failStatus }, { status: failStatus });
    const base = body.path ? body.path + '/' : '';
    const targets = body.files.map((f, i) => {
      const error = options.rejectReason?.(f.filename);
      return error ? { error } : { key: PREFIX + base + f.filename, uploadUrl: MINIO + '/' + i };
    });
    return HttpResponse.json({ targets, expiresInSeconds: 900 });
  });
  const put = http.put(MINIO + '/:i', ({ request }) => {
    const status = options.putStatus?.(puts.length) ?? 200;
    puts.push(request.url);
    return new HttpResponse(null, { status });
  });
  return { handlers: [urls, put], payloads, puts };
}

/** 오브젝트 탭을 올린다 — 업로드·재시도는 데이터셋 쓰기 권한이 있을 때만 보인다(WD-139, 기본 권한이 쓰기 전체) */
function renderObjects(path: string, handlers: RequestHandler[], opts: { exportAllowed?: boolean; permissions?: string[] } = {}) {
  return renderScreen(<DatasetObjectsTab datasetId={DATASET_ID} exportAllowed={opts.exportAllowed ?? true} />, {
    path: '/data/datasets/' + DATASET_ID + '?tab=objects' + path,
    handlers: [...handlers, ...dataBaseHandlers({ permissions: opts.permissions })],
  });
}

const objectList = () => screen.findByTestId('object-list');
const LIST_URL = API + '/datasets/' + DATASET_ID + '/objects';
const OBJECTS_KEY = ['datasets', DATASET_ID, 'objects'];
const json = (body: ObjectListResponse) => HttpResponse.json(body as unknown as Record<string, unknown>);
const serverError = () => HttpResponse.json({ status: 500 }, { status: 500 });
const refetchList = (view: ReturnType<typeof renderObjects>) => view.queryClient.invalidateQueries({ queryKey: OBJECTS_KEY });
const offline = () => act(() => onlineManager.setOnline(false));
const online = () => act(() => onlineManager.setOnline(true));
const breadcrumb = () => screen.getByRole('navigation', { name: '폴더 경로' });
const crumbNames = () => within(breadcrumb()).getAllByRole('button').map((b) => b.textContent);
const dropzone = () => screen.findByRole('button', { name: /파일·폴더를 드래그하거나 클릭하여 업로드/ });
/** 현재 주소의 쿼리 값 — ?path= 가 인코딩돼 있어 디코드한 값을 본다 */
const queryOf = (view: { location: () => string }, name: string) => new URL(view.location(), 'http://x').searchParams.get(name);
const q = (path: string) => '&path=' + encodeURIComponent(path);

/** 드롭존의 파일 인풋으로 파일을 고른다(= 업로드 시작) */
async function chooseFiles(view: { user: { upload: (el: HTMLElement, f: File | File[]) => Promise<void> } }, files: File | File[]) {
  const zone = await dropzone();
  await view.user.upload(zone.querySelector('input[type="file"]') as HTMLElement, files);
}
const txt = (name: string, body = 'x', type = 'text/plain') => new File([body], name, { type });

type ReadEntries = (ok: (entries: unknown[]) => void, fail: (e: Error) => void) => void;

/** 가짜 디렉터리 엔트리 — 읽기 결과는 readEntries 가 정한다 */
const dirEntry = (name: string, readEntries: ReadEntries) => ({ isFile: false, isDirectory: true, name, createReader: () => ({ readEntries }) });

/** 디렉터리 dropped 를 zone 에 놓는다 */
function dropFolder(zone: HTMLElement, readEntries: ReadEntries) {
  const dir = dirEntry('dropped', readEntries);
  fireEvent.drop(zone, { dataTransfer: { items: [{ webkitGetAsEntry: () => dir }], files: [] } });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('FILE 오브젝트 탭 — 폴더 탐색', () => {
  it('브라우저 뒤로가기로 이전 폴더로 돌아간다', async () => {
    const view = renderObjects('', [objectsServer().handler]);
    const list = await objectList();
    await view.user.click(within(list).getByRole('button', { name: '제품' }));
    expect(await within(await objectList()).findByRole('button', { name: '개요.pdf' })).toBeInTheDocument();
    await view.user.click(within(await objectList()).getByRole('button', { name: 'Tibero7' }));
    expect(await within(await objectList()).findByRole('button', { name: '설치.pdf' })).toBeInTheDocument();
    expect(crumbNames()).toEqual(['전체', '제품', 'Tibero7']);

    // 폴더 이동은 기록에 쌓이므로(push) 뒤로가기가 한 단계씩 올라간다 — 오브젝트 탭에 머문다
    act(() => window.history.back());
    await waitFor(() => expect(queryOf(view, 'path')).toBe('제품'));
    expect(await within(await objectList()).findByRole('button', { name: '개요.pdf' })).toBeInTheDocument();
    act(() => window.history.back());
    await waitFor(() => expect(queryOf(view, 'path')).toBeNull());
    expect(await within(await objectList()).findByRole('button', { name: 'readme.txt' })).toBeInTheDocument();
    expect(queryOf(view, 'tab')).toBe('objects');
  });

  it('?path= 로 바로 들어오면 그 폴더를 보이고, 빈 폴더는 폴더 안내를 보인다 (앞뒤 슬래시는 맞춰 서버에 넘긴다)', async () => {
    const server = objectsServer();
    renderObjects(q('/문서/'), [server.handler]);
    expect(await screen.findByText('이 폴더에 파일이 없습니다.')).toBeInTheDocument();
    expect(screen.queryByText('오브젝트가 없습니다.')).not.toBeInTheDocument();
    expect(server.requests.map((r) => r.get('path'))).toContain('문서');
    expect(crumbNames()).toEqual(['전체', '문서']);
  });

  it('루트가 비었으면 기존 빈 안내(오브젝트가 없습니다.)를 보인다', async () => {
    renderObjects('', [objectsServer({ tree: { '': folderPage([], []) } }).handler]);
    expect(await screen.findByText('오브젝트가 없습니다.')).toBeInTheDocument();
    expect(screen.queryByText('이 폴더에 파일이 없습니다.')).not.toBeInTheDocument();
  });

  it('기본 요청은 폴더 모드 — path·q·recursive 를 싣지 않고, 폴더 행이 먼저·크기 칸은 「—」다', async () => {
    const server = objectsServer();
    renderObjects('', [server.handler]);
    const list = await objectList();
    const rows = within(list).getAllByTestId(/folder-row|file-row/);
    expect(rows.map((r) => r.textContent)).toEqual([expect.stringContaining('제품'), expect.stringContaining('문서'), expect.stringContaining('readme.txt')]);
    expect(within(list).getAllByTestId('folder-row')[0]).toHaveTextContent('—');
    expect(server.requests[0].get('path')).toBeNull();
    expect(server.requests[0].get('q')).toBeNull();
    expect(server.requests[0].get('recursive')).toBeNull();
  });

  it('더 보기는 같은 폴더 path 와 nextToken 으로 다음 페이지를 이어 받는다', async () => {
    // 첫 페이지 경계가 폴더 prefix 에 걸린 경우 — 토큰은 그 폴더 prefix 다(서버가 다음 페이지에 다시 주지 않는다)
    const server = objectsServer({
      tree: {
        '': folderPage(['제품/'], []),
        제품: (token) =>
          token === null
            ? folderPage(['제품/A/'], [file('제품/a.txt')], { hasMore: true, nextToken: '제품/a.txt' })
            : folderPage(['제품/B/'], [file('제품/b.txt')]),
      },
    });
    const view = renderObjects(q('제품'), [server.handler]);
    expect(await within(await objectList()).findByRole('button', { name: 'a.txt' })).toBeInTheDocument();

    await view.user.click(screen.getByRole('button', { name: '더 보기' }));
    expect(await within(await objectList()).findByRole('button', { name: 'b.txt' })).toBeInTheDocument();
    const next = server.requests.find((r) => r.get('token') !== null)!;
    expect(next.get('token')).toBe('제품/a.txt');
    expect(next.get('path')).toBe('제품');
    // 불러온 폴더 행이 모두 파일 행보다 먼저 온다
    const rows = within(await objectList()).getAllByTestId(/folder-row|file-row/);
    expect(rows.map((r) => r.querySelector('button')!.textContent)).toEqual(['A', 'B', 'a.txt', 'b.txt']);
    expect(screen.queryByRole('button', { name: '더 보기' })).not.toBeInTheDocument();
  });

  it('다음 페이지만 실패하면 이미 불러온 목록은 남기고 오류를 알리며, 더 보기로 다시 시도할 수 있다', async () => {
    const server = objectsServer({
      tree: {
        '': (token) =>
          token === null ? folderPage(['제품/'], [file('a.txt')], { hasMore: true, nextToken: 'a.txt' }) : folderPage([], [file('b.txt')]),
      },
    });
    // 다음 페이지(token 있음)는 failNext 동안 500 — 끄면 아래 정상 핸들러가 받는다
    let failNext = true;
    const failing = http.get(API + '/datasets/' + DATASET_ID + '/objects', ({ request }) =>
      failNext && new URL(request.url).searchParams.get('token') !== null ? HttpResponse.json({ status: 500 }, { status: 500 }) : undefined,
    );
    const view = renderObjects('', [failing, server.handler]);
    expect(await within(await objectList()).findByRole('button', { name: 'a.txt' })).toBeInTheDocument();

    await view.user.click(screen.getByRole('button', { name: '더 보기' }));
    const alert = await screen.findByRole('alert');
    // WD-776: 다음 쪽 실패는 「다음 목록」 문구 — 첫 쪽 재조회 실패 문구·「다시 불러오기」는 나오지 않는다(「더 보기」가 재시도)
    expect(alert).toHaveTextContent('다음 목록을 불러오지 못했습니다. 다시 시도하세요.');
    expect(alert).not.toHaveTextContent('목록을 새로 불러오지 못했습니다');
    expect(screen.queryByRole('button', { name: '다시 불러오기' })).not.toBeInTheDocument();
    // 실패해도 불러온 폴더·파일 행은 그대로다
    const list = await objectList();
    expect(within(list).getByRole('button', { name: '제품' })).toBeInTheDocument();
    expect(within(list).getByRole('button', { name: 'a.txt' })).toBeInTheDocument();

    failNext = false;
    await view.user.click(screen.getByRole('button', { name: '더 보기' }));
    expect(await within(await objectList()).findByRole('button', { name: 'b.txt' })).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
  });

  it('서버가 경로를 거부(400)하면 오류 문구를 보이고, 경로 표시로 빠져나올 수 있다', async () => {
    // 손으로 바꾼 ../ 경로 — 서버 정규화가 400 으로 거부한다. 이 경로만 덮는다
    const rejecting = http.get(API + '/datasets/' + DATASET_ID + '/objects', ({ request }) =>
      new URL(request.url).searchParams.get('path') === '../x'
        ? HttpResponse.json({ status: 400, error: 'Bad Request', message: '폴더 경로가 올바르지 않습니다.' }, { status: 400 })
        : undefined,
    );
    const view = renderObjects(q('../x'), [rejecting, objectsServer().handler]);
    expect(await screen.findByRole('alert')).toHaveTextContent('폴더 경로가 올바르지 않습니다.');
    // 빈 목록 안내로 오인시키지 않는다
    expect(screen.queryByText('이 폴더에 파일이 없습니다.')).not.toBeInTheDocument();

    await view.user.click(within(breadcrumb()).getByRole('button', { name: '전체' }));
    expect(await within(await objectList()).findByRole('button', { name: 'readme.txt' })).toBeInTheDocument();
    // 「전체」로 루트에 돌아오면 ?path= 가 사라진다(탭 쿼리는 남는다)
    expect(queryOf(view, 'path')).toBeNull();
    expect(queryOf(view, 'tab')).toBe('objects');
  });
});

describe('FILE 오브젝트 탭 — 이름 검색', () => {
  it('검색어를 넣으면 q 로 묻고, 결과를 누르면 그 파일이 있는 폴더로 이동하며 검색어를 지운다', async () => {
    const server = objectsServer({
      search: (term) =>
        term === '설치'
          ? { folders: [{ path: '제품/', name: '제품' }], objects: [file('제품/Tibero7/설치.pdf'), file('문서/설치_가이드.md')], nextToken: null, hasMore: false, truncated: false }
          : folderPage([], []),
    });
    const view = renderObjects(q('문서'), [server.handler]);
    expect(await screen.findByText('이 폴더에 파일이 없습니다.')).toBeInTheDocument();

    const searchBox = screen.getByPlaceholderText('파일 이름 검색');
    await view.user.type(searchBox, '설치');

    // 결과: 폴더 행 없이, 이름 칸에 전체 상대 경로
    const list = await objectList();
    expect(await within(list).findByRole('button', { name: '제품/Tibero7/설치.pdf' })).toBeInTheDocument();
    expect(within(list).getByRole('button', { name: '문서/설치_가이드.md' })).toBeInTheDocument();
    expect(within(list).queryAllByTestId('folder-row')).toHaveLength(0);
    // 서버에 q 로 묻는다(검색은 데이터셋 전체 — 현재 폴더 path 는 싣지 않는다)
    const searchReq = server.requests.find((r) => r.get('q') !== null)!;
    expect(searchReq.get('q')).toBe('설치');
    expect(searchReq.get('path')).toBeNull();
    // 다운로드 아이콘은 그대로 있다
    expect(within(list).getAllByRole('button', { name: '다운로드' })).toHaveLength(2);

    // 결과 이름을 누르면 그 파일이 있는 폴더로 가고 검색어가 지워진다
    await view.user.click(within(list).getByRole('button', { name: '제품/Tibero7/설치.pdf' }));
    await waitFor(() => expect(queryOf(view, 'path')).toBe('제품/Tibero7'));
    expect(searchBox).toHaveValue('');
    expect(await within(await objectList()).findByRole('button', { name: '설치.pdf' })).toBeInTheDocument();
    expect(crumbNames()).toEqual(['전체', '제품', 'Tibero7']);
  });

  it('공백만 넣은 검색어는 검색이 아니다 — 폴더 목록을 그대로 둔다', async () => {
    const server = objectsServer();
    const view = renderObjects('', [server.handler]);
    expect(await within(await objectList()).findByRole('button', { name: 'readme.txt' })).toBeInTheDocument();

    await view.user.type(screen.getByPlaceholderText('파일 이름 검색'), '   ');
    // 디바운스(300ms)가 지난 뒤에도 q 요청이 없고 폴더 행이 남는다
    await expectNoRequest(() => server.requests.filter((r) => r.get('q') !== null), 600);
    expect(within(await objectList()).getByRole('button', { name: '제품' })).toBeInTheDocument();
  });

  it('일치하는 파일이 없으면 검색어를 넣은 안내를 보인다', async () => {
    const view = renderObjects('', [objectsServer({ search: () => folderPage([], []) }).handler]);
    expect(await within(await objectList()).findByRole('button', { name: 'readme.txt' })).toBeInTheDocument();
    await view.user.type(screen.getByPlaceholderText('파일 이름 검색'), '없는파일');
    expect(await screen.findByText('「없는파일」와 일치하는 파일이 없습니다.')).toBeInTheDocument();
  });

  it('검색 중 브라우저 뒤로가기로 폴더가 바뀌면 검색을 끝내고 그 폴더 목록을 보인다', async () => {
    const view = renderObjects('', [objectsServer({ search: () => folderPage([], [file('제품/Tibero7/설치.pdf')]) }).handler]);
    await view.user.click(within(await objectList()).getByRole('button', { name: '제품' }));
    expect(await within(await objectList()).findByRole('button', { name: '개요.pdf' })).toBeInTheDocument();

    const searchBox = screen.getByPlaceholderText('파일 이름 검색');
    await view.user.type(searchBox, '설치');
    expect(await screen.findByRole('button', { name: '제품/Tibero7/설치.pdf' })).toBeInTheDocument();

    // 뒤로가기 = 루트 폴더. 경로 표시·업로드 대상과 목록이 어긋나지 않게 검색이 끝나야 한다
    act(() => window.history.back());
    await waitFor(() => expect(queryOf(view, 'path')).toBeNull());
    expect(await within(await objectList()).findByRole('button', { name: 'readme.txt' })).toBeInTheDocument();
    expect(screen.getByPlaceholderText('파일 이름 검색')).toHaveValue('');
  });

  it('검색이 상한에 닿으면(truncated) 「일부만 검색됨」 안내를 보이고 더 보기를 띄우지 않는다', async () => {
    const view = renderObjects('', [
      objectsServer({ search: () => ({ objects: [file('로그/app.log')], nextToken: null, hasMore: false, truncated: true }) }).handler,
    ]);
    expect(await within(await objectList()).findByRole('button', { name: 'readme.txt' })).toBeInTheDocument();

    await view.user.type(screen.getByPlaceholderText('파일 이름 검색'), 'log');
    expect(await screen.findByRole('button', { name: '로그/app.log' })).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('일부만 검색됨 — 파일이 많아 검색을 중간에 멈췄습니다. 검색어를 더 구체적으로 입력하세요.');
    expect(screen.queryByRole('button', { name: '더 보기' })).not.toBeInTheDocument();

    // 검색어를 지우면 안내가 사라지고 폴더 목록으로 돌아온다
    await view.user.click(screen.getByRole('button', { name: '검색어 지우기' }));
    expect(await within(await objectList()).findByRole('button', { name: '제품' })).toBeInTheDocument();
    expect(screen.queryByText('일부만 검색됨', { exact: false })).not.toBeInTheDocument();
  });
});

describe('FILE 오브젝트 탭 — 현재 폴더로 업로드', () => {
  it('폴더 안에서 올린 파일은 upload-urls 본문에 현재 폴더 path 를 싣고, 업로드 뒤 그 폴더 목록을 다시 받는다', async () => {
    const server = objectsServer();
    const upload = uploadServer();
    const view = renderObjects(q('제품/Tibero7'), [server.handler, ...upload.handlers]);
    expect(await within(await objectList()).findByRole('button', { name: '설치.pdf' })).toBeInTheDocument();

    // 드롭존 문구가 올라갈 폴더를 알린다
    expect(await dropzone()).toHaveTextContent('제품/Tibero7 폴더에');
    const getsBefore = server.requests.length;
    await chooseFiles(view, txt('new.txt', 'hello'));

    await waitFor(() => expect(upload.payloads).toHaveLength(1));
    expect(upload.payloads[0]).toEqual({ path: '제품/Tibero7', files: [{ filename: 'new.txt' }] });
    // 업로드 뒤 현재 폴더 목록을 다시 받는다(무효화가 폴더별 queryKey 에도 닿는다)
    await waitFor(() => expect(server.requests.slice(getsBefore).some((r) => r.get('path') === '제품/Tibero7')).toBe(true));
  });

  it('루트에서 올리면 path 를 싣지 않고 드롭존 문구도 그대로다', async () => {
    const upload = uploadServer();
    const view = renderObjects('', [objectsServer().handler, ...upload.handlers]);
    expect(await within(await objectList()).findByRole('button', { name: 'readme.txt' })).toBeInTheDocument();

    expect(await dropzone()).toHaveTextContent(/^파일·폴더를 드래그하거나 클릭하여 업로드$/);
    await chooseFiles(view, txt('root.txt', 'r'));
    await waitFor(() => expect(upload.payloads).toHaveLength(1));
    expect(upload.payloads[0]).toEqual({ files: [{ filename: 'root.txt' }] });
  });
});

/**
 * WD-776 — 오브젝트 탭 후속.
 * - 목록에 보이는 폴더는 이름 그대로 들어간다: 「report\2024」(\ 를 / 로 바꾸지 않음)·공백뿐인 폴더(버리지 않음, 화면엔 「(공백)」).
 * - upload-urls 가 파일별 실패(error)를 주면 그 파일만 실패로(이유와 함께) 보이고 나머지는 올라간다.
 * - 업로드 뒤 첫 쪽 재조회가 실패하면 「다음 목록」이 아니라 「목록을 새로 불러오지 못했습니다」로 알리고 다시 불러올 수 있다.
 */
describe('FILE 오브젝트 탭 — 폴더 이름 보존·파일별 업로드 실패·재조회 실패 (WD-776)', () => {
  const BACKSLASH_FOLDER = 'report\\2024';
  const BLANK_FOLDER = ' ';
  const TREE_776: Record<string, ObjectListResponse> = {
    '': folderPage([BACKSLASH_FOLDER + '/', BLANK_FOLDER + '/'], [file('readme.txt', 100)]),
    [BACKSLASH_FOLDER]: folderPage([], [file(BACKSLASH_FOLDER + '/q1.csv')]),
    [BLANK_FOLDER]: folderPage([], [file(BLANK_FOLDER + '/memo.txt')]),
  };
  const TOO_LONG_REASON = '폴더 경로와 합친 이름이 너무 깁니다(최대 900바이트) — 이름을 줄여 다시 올려 주세요';

  // 예전엔 \ 를 / 로 바꿔(report/2024) 또는 공백뿐인 세그먼트를 버려(루트) 다른 폴더가 열렸다. 같은 흐름이라 한 본문으로 돈다.
  it.each([
    { title: '\\ 가 든 폴더', folder: BACKSLASH_FOLDER, label: BACKSLASH_FOLDER, child: 'q1.csv' },
    { title: '공백뿐인 폴더', folder: BLANK_FOLDER, label: '(공백)', child: 'memo.txt' },
  ])('$title는 「$label」로 보이고, 누르면 이름 그대로 들어가 그 폴더로 올린다', async ({ folder, label, child }) => {
    const server = objectsServer({ tree: TREE_776 });
    const upload = uploadServer();
    const view = renderObjects('', [server.handler, ...upload.handlers]);
    const list = await objectList();

    // 빈 버튼이 아니라 보이는 이름이 있다
    await view.user.click(within(list).getByRole('button', { name: label }));

    // URL·목록 요청 path 모두 이름 그대로이고, 다른 폴더(루트·report/2024)가 아니라 그 폴더의 파일이 보인다
    await waitFor(() => expect(queryOf(view, 'path')).toBe(folder));
    expect(await within(await objectList()).findByRole('button', { name: child })).toBeInTheDocument();
    expect(server.requests.map((r) => r.get('path'))).toContain(folder);
    expect(within(await objectList()).queryByRole('button', { name: 'readme.txt' })).not.toBeInTheDocument();
    expect(crumbNames()).toEqual(['전체', label]);
    expect(within(breadcrumb()).getByRole('button', { name: label })).toHaveAttribute('aria-current', 'page');

    // 그 폴더에서 올리면 upload-urls 본문 path 도 그 이름 그대로다
    expect(await dropzone()).toHaveTextContent(label + ' 폴더에');
    await chooseFiles(view, txt('new.txt', 'n'));
    await waitFor(() => expect(upload.payloads).toHaveLength(1));
    expect(upload.payloads[0]).toEqual({ path: folder, files: [{ filename: 'new.txt' }] });
  });

  it('upload-urls 가 한 파일만 실패로 주면 그 파일만 이유와 함께 실패로 보이고 나머지는 올라간다', async () => {
    const longName = 'b'.repeat(120) + '.jpg';
    const upload = uploadServer({ rejectReason: (name) => (name === longName ? TOO_LONG_REASON : undefined) });
    const view = renderObjects(q('제품'), [objectsServer().handler, ...upload.handlers]);
    expect(await within(await objectList()).findByRole('button', { name: '개요.pdf' })).toBeInTheDocument();

    await chooseFiles(view, [txt(longName, 'x', 'image/jpeg'), txt('ok.txt', 'y')]);

    await waitFor(() => expect(upload.payloads).toHaveLength(1));
    expect(upload.payloads[0].files.map((f) => f.filename)).toEqual([longName, 'ok.txt']);
    // 발급된 파일(ok.txt, 인덱스 1)만 MinIO 에 PUT 한다
    await waitFor(() => expect(upload.puts).toEqual([MINIO + '/1']));

    // 묶음 요약: 2개 중 1개 실패 — 다시 올려도 같은 이유로 실패하므로 재시도 버튼은 없다(PUT 실패가 없다)
    const banner = await screen.findByTestId('upload-failure');
    expect(banner).toHaveTextContent('2개 중 1개 업로드 실패');
    expect(within(banner).queryByRole('button', { name: '실패건 재시도' })).not.toBeInTheDocument();
    // 거부 파일은 이유와 함께 따로 보인다
    const rejectedBox = screen.getByTestId('upload-rejected');
    expect(rejectedBox).toHaveTextContent('올리지 못한 파일 1개');
    const rejected = within(within(rejectedBox).getByRole('list', { name: '올리지 못한 파일' })).getAllByRole('listitem');
    expect(rejected).toHaveLength(1);
    expect(rejected[0]).toHaveTextContent(longName);
    expect(rejected[0]).toHaveTextContent(TOO_LONG_REASON);
    expect(await dropzone()).not.toHaveTextContent('업로드 실패 — 다시 시도하세요');

    // 닫으면 사라진다
    await view.user.click(screen.getByRole('button', { name: '올리지 못한 파일 안내 닫기' }));
    expect(screen.queryByTestId('upload-rejected')).not.toBeInTheDocument();
  });

  it('거부 1 + PUT 실패 1 묶음에서 실패건 재시도가 성공해도 거부 파일과 이유는 남는다', async () => {
    const longName = 'c'.repeat(120) + '.png';
    // 첫 PUT(flaky.txt) 은 500, 재시도 PUT 은 200
    const upload = uploadServer({
      rejectReason: (name) => (name === longName ? TOO_LONG_REASON : undefined),
      putStatus: (n) => (n === 0 ? 500 : 200),
    });
    const view = renderObjects(q('제품'), [objectsServer().handler, ...upload.handlers]);
    expect(await within(await objectList()).findByRole('button', { name: '개요.pdf' })).toBeInTheDocument();

    await chooseFiles(view, [txt(longName, 'x', 'image/png'), txt('flaky.txt', 'y')]);

    const banner = await screen.findByTestId('upload-failure');
    expect(banner).toHaveTextContent('2개 중 2개 업로드 실패');
    const rejectedBox = screen.getByTestId('upload-rejected');
    expect(rejectedBox).toHaveTextContent(longName);

    // 재시도는 PUT 이 실패한 flaky.txt 만 다시 요청한다(거부 파일은 빼고)
    await view.user.click(within(banner).getByRole('button', { name: '실패건 재시도' }));
    await waitFor(() => expect(upload.payloads).toHaveLength(2));
    expect(upload.payloads[1].files.map((f) => f.filename)).toEqual(['flaky.txt']);
    await waitFor(() => expect(upload.puts).toHaveLength(2));

    // 재시도 성공 → 실패 요약은 사라지지만, 거부 파일과 이유는 그대로 남는다
    await waitFor(() => expect(screen.queryByTestId('upload-failure')).not.toBeInTheDocument());
    const box = screen.getByTestId('upload-rejected');
    expect(box).toHaveTextContent('올리지 못한 파일 1개');
    expect(box).toHaveTextContent(longName);
    expect(box).toHaveTextContent(TOO_LONG_REASON);

    // 새 업로드를 시작하면 지난 거부 목록은 비운다
    await chooseFiles(view, txt('next.txt', 'z'));
    await waitFor(() => expect(upload.payloads).toHaveLength(3));
    await waitFor(() => expect(screen.queryByTestId('upload-rejected')).not.toBeInTheDocument());
  });

  it('재시도에서 서버가 거부한 파일도 「올리지 못한 파일」에 더해 보인다 (WD-783)', async () => {
    const longName = 'c'.repeat(120) + '.png';
    // b.txt 는 첫 요청에서는 발급되지만(PUT 500), 재시도 요청에서는 서버가 거부한다
    let bRequests = 0;
    const upload = uploadServer({
      rejectReason: (name) => {
        if (name === longName) return TOO_LONG_REASON;
        if (name === 'b.txt') {
          bRequests += 1;
          return bRequests >= 2 ? '재시도에서 거부된 사유' : undefined;
        }
        return undefined;
      },
      putStatus: (n) => (n === 0 ? 500 : 200),
    });
    const view = renderObjects(q('제품'), [objectsServer().handler, ...upload.handlers]);
    expect(await within(await objectList()).findByRole('button', { name: '개요.pdf' })).toBeInTheDocument();

    await chooseFiles(view, [txt(longName, 'x', 'image/png'), txt('b.txt', 'y')]);
    expect(await screen.findByTestId('upload-rejected')).toHaveTextContent('올리지 못한 파일 1개');

    await view.user.click(within(screen.getByTestId('upload-failure')).getByRole('button', { name: '실패건 재시도' }));
    await waitFor(() => expect(upload.payloads).toHaveLength(2));

    // 재시도에서 거부된 b.txt 가 기존 거부 파일(긴 이름)에 이어 붙어 둘 다 보인다
    await waitFor(() => expect(screen.getByTestId('upload-rejected')).toHaveTextContent('올리지 못한 파일 2개'));
    const box = screen.getByTestId('upload-rejected');
    expect(box).toHaveTextContent(longName);
    expect(box).toHaveTextContent('b.txt');
    expect(box).toHaveTextContent('재시도에서 거부된 사유');
  });

  it('업로드 뒤 첫 쪽 재조회가 실패하면 「목록을 새로 불러오지 못했습니다」로 알리고, 다시 불러오면 사라진다', async () => {
    const upload = uploadServer();
    // failList 동안 목록 GET 은 500 — 끄면 아래 정상 핸들러가 받는다
    let failList = false;
    const failing = http.get(API + '/datasets/' + DATASET_ID + '/objects', () => (failList ? HttpResponse.json({ status: 500 }, { status: 500 }) : undefined));
    const view = renderObjects('', [failing, objectsServer().handler, ...upload.handlers]);
    expect(await within(await objectList()).findByRole('button', { name: 'readme.txt' })).toBeInTheDocument();

    // 업로드 성공 → 목록 무효화 → 첫 쪽 재조회가 실패한다
    failList = true;
    await chooseFiles(view, txt('new.txt', 'n'));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('목록을 새로 불러오지 못했습니다. 다시 시도하세요.');
    expect(alert).not.toHaveTextContent('다음 목록');
    // 이미 불러온 목록은 그대로 둔다
    expect(within(await objectList()).getByRole('button', { name: 'readme.txt' })).toBeInTheDocument();

    failList = false;
    await view.user.click(screen.getByRole('button', { name: '다시 불러오기' }));
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
    expect(within(await objectList()).getByRole('button', { name: 'readme.txt' })).toBeInTheDocument();
  });

  // WD-1443: 받아 둔 목록이 비어 있을 때 재조회가 실패하면 「없음」이 아니라 오류 + 다시 불러오기로 알린다.
  // (재조회 성공 뒤 초점이 결과 영역으로 옮겨지는 단언은 happy-dom 으로 옮기지 않고 E2E @input 에 남겼다.)
  it('캐시된 빈 목록 위 재조회가 실패하면 오류와 「다시 불러오기」를 보이고(「없음」 없이), 성공으로 바꿔 누르면 목록이 보인다 (WD-1443)', async () => {
    const upload = uploadServer();
    // failList 동안 목록 GET 은 서버 사유가 담긴 500 — filled 면 새 파일이 든 목록
    let failList = false;
    let filled = false;
    const dynamic = http.get(API + '/datasets/' + DATASET_ID + '/objects', () => {
      if (failList) return HttpResponse.json({ status: 500, message: '저장소 점검 중' }, { status: 500 });
      return filled ? (HttpResponse.json(folderPage([], [file('new.txt', 10)]) as unknown as Record<string, unknown>)) : undefined;
    });
    const view = renderObjects('', [dynamic, objectsServer({ tree: { '': folderPage([], []) } }).handler, ...upload.handlers]);
    expect(await screen.findByText('오브젝트가 없습니다.')).toBeInTheDocument();

    // 업로드 성공 → 목록 무효화 → 빈 캐시 위에서 재조회가 실패한다
    failList = true;
    await chooseFiles(view, txt('new.txt', 'n'));

    expect(await screen.findByRole('alert')).toHaveTextContent('저장소 점검 중');
    expect(screen.getByRole('button', { name: '다시 불러오기' })).toBeInTheDocument();
    // 오류 상자와 「없음」 문구가 동시에 보이지 않는다
    expect(screen.queryByText('오브젝트가 없습니다.')).not.toBeInTheDocument();

    failList = false;
    filled = true;
    await view.user.click(screen.getByRole('button', { name: '다시 불러오기' }));
    expect(await within(await objectList()).findByRole('button', { name: 'new.txt' })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});

describe('FILE 오브젝트 탭 — 올리는 중에 다른 폴더로 옮김 (WD-1893)', () => {
  it.each([
    { title: '일부가 거부되면', status: 200, body: { targets: [{ error: '이름이 너무 깁니다' }], expiresInSeconds: 900 }, message: '1개 중 1개 업로드 실패' },
    { title: '요청이 실패하면', status: 409, body: { message: '서버가 거부한 이유' }, message: '서버가 거부한 이유' },
  ])('$title 옮긴 폴더에서도 실패를 알린다', async ({ status, body, message }) => {
    const gate = createGate();
    let requested = 0;
    const view = renderObjects(q('제품'), [
      objectsServer().handler,
      http.post(API + '/datasets/' + DATASET_ID + '/objects/upload-urls', async () => {
        requested += 1;
        await gate.promise;
        return HttpResponse.json(body, { status });
      }),
    ]);
    await within(await objectList()).findByRole('button', { name: '개요.pdf' });
    await chooseFiles(view, txt('a.txt'));
    await waitFor(() => expect(requested).toBe(1));

    await view.user.click(within(breadcrumb()).getByRole('button', { name: '전체' }));
    await within(await objectList()).findByRole('button', { name: 'readme.txt' });
    gate.release();

    expect(await screen.findByText(message)).toBeInTheDocument();
    // 올린 폴더에서만 보이는 배너는 여기 없다 — 토스트로만 알린다
    expect(screen.queryByTestId('upload-failure')).not.toBeInTheDocument();
  });

  it('올린 폴더에 남아 있으면 배너로만 알리고 토스트는 띄우지 않는다', async () => {
    const upload = uploadServer({ rejectReason: () => '이름이 너무 깁니다' });
    const view = renderObjects(q('제품'), [objectsServer().handler, ...upload.handlers]);
    await objectList();
    await chooseFiles(view, txt('a.txt'));

    expect(await screen.findByTestId('upload-failure')).toHaveTextContent('1개 중 1개 업로드 실패');
    expect(screen.getAllByText('1개 중 1개 업로드 실패')).toHaveLength(1);
  });
});

describe('FILE 오브젝트 탭 — 업로드 전체 실패 (WD-1901)', () => {
  const failure = () => screen.findByTestId('upload-failure');
  const retryButton = async () => within(await failure()).getByRole('button', { name: '실패건 재시도' });
  /** 실패 뒤에는 드롭존 문구가 바뀌어 dropzone() 으로 못 찾는다 — 첫 번째(드롭존) 파일 인풋을 직접 잡는다 */
  const fileInput = () => document.querySelector('input[type="file"]') as HTMLInputElement;

  it('upload-urls 가 통째로 실패하면 배너에 건수와 재시도를 보이고, 누르면 같은 파일을 같은 폴더로 다시 요청한다', async () => {
    const upload = uploadServer({ urlsFail: (n) => n === 0 });
    const view = renderObjects(q('제품'), [objectsServer().handler, ...upload.handlers]);
    await chooseFiles(view, txt('lost.txt'));

    expect(await failure()).toHaveTextContent('1개 중 1개 업로드 실패');
    await view.user.click(await retryButton());

    await waitFor(() => expect(upload.puts).toHaveLength(1));
    expect(upload.payloads[1]).toEqual({ path: '제품', files: [{ filename: 'lost.txt' }] });
    await waitFor(() => expect(screen.queryByTestId('upload-failure')).not.toBeInTheDocument());
  });

  it('서버가 사유를 주면 토스트로 알리고 배너는 그대로 남긴다', async () => {
    const forbidden = http.post(API + '/datasets/' + DATASET_ID + '/objects/upload-urls', () =>
      HttpResponse.json({ status: 403, message: '업로드 권한이 없습니다.' }, { status: 403 }),
    );
    const view = renderObjects('', [forbidden, objectsServer().handler]);
    await chooseFiles(view, txt('lost.txt'));

    expect(await screen.findByText('업로드 권한이 없습니다.')).toBeInTheDocument();
    expect(await failure()).toHaveTextContent('1개 중 1개 업로드 실패');
  });

  it('재시도가 통째로 실패해도 배너와 재시도 버튼이 남는다', async () => {
    const upload = uploadServer({ urlsFail: () => true });
    const view = renderObjects('', [objectsServer().handler, ...upload.handlers]);
    await chooseFiles(view, txt('lost.txt'));
    await view.user.click(await retryButton());

    await waitFor(() => expect(upload.payloads).toHaveLength(2));
    expect(await failure()).toHaveTextContent('1개 중 1개 업로드 실패');
    await view.user.click(await retryButton());
    await waitFor(() => expect(upload.payloads).toHaveLength(3));
    expect(upload.payloads[2]).toEqual({ files: [{ filename: 'lost.txt' }] });
  });

  it('부분 실패의 재시도가 통째로 실패해도 실패한 파일이 남는다', async () => {
    const upload = uploadServer({ putStatus: (n) => (n === 0 ? 500 : 200), urlsFail: (n) => n === 1 });
    const view = renderObjects('', [objectsServer().handler, ...upload.handlers]);
    await chooseFiles(view, [txt('flaky.txt'), txt('ok.txt')]);
    expect(await failure()).toHaveTextContent('2개 중 1개 업로드 실패');
    await view.user.click(await retryButton());

    await waitFor(() => expect(upload.payloads).toHaveLength(2));
    await waitFor(async () => expect(await failure()).toHaveTextContent('1개 중 1개 업로드 실패'));
    await view.user.click(await retryButton());
    await waitFor(() => expect(upload.payloads).toHaveLength(3));
    expect(upload.payloads[2].files).toEqual([{ filename: 'flaky.txt' }]);
  });

  it('다른 폴더에서는 배너를 숨기고, 돌아오면 다시 보인다', async () => {
    const upload = uploadServer({ urlsFail: (n) => n === 0 });
    const view = renderObjects(q('제품'), [objectsServer().handler, ...upload.handlers]);
    await chooseFiles(view, txt('lost.txt'));
    expect(await failure()).toBeInTheDocument();

    await view.user.click(within(breadcrumb()).getByRole('button', { name: '전체' }));
    await waitFor(() => expect(queryOf(view, 'path')).toBeNull());
    expect(screen.queryByTestId('upload-failure')).not.toBeInTheDocument();

    act(() => window.history.back());
    await waitFor(() => expect(queryOf(view, 'path')).toBe('제품'));
    expect(await failure()).toHaveTextContent('1개 중 1개 업로드 실패');
  });

  it('새 업로드를 시작하면 지난 실패 목록을 비운다', async () => {
    const upload = uploadServer({ urlsFail: (n) => n === 0 });
    const view = renderObjects('', [objectsServer().handler, ...upload.handlers]);
    await chooseFiles(view, [txt('old1.txt'), txt('old2.txt')]);
    expect(await failure()).toHaveTextContent('2개 중 2개 업로드 실패');

    await view.user.upload(fileInput(), txt('new.txt'));
    await waitFor(() => expect(upload.puts).toHaveLength(1));
    expect(screen.queryByTestId('upload-failure')).not.toBeInTheDocument();
  });

  it('파일·폴더를 고른 뒤 입력을 비워 같은 것을 다시 골라도 change 가 나게 한다', async () => {
    const upload = uploadServer();
    const view = renderObjects('', [objectsServer().handler, ...upload.handlers]);
    await dropzone();
    const [files, folder] = Array.from(document.querySelectorAll<HTMLInputElement>('input[type="file"]'));

    await view.user.upload(files, txt('same.txt'));
    expect(files.value).toBe('');
    await waitFor(() => expect(upload.puts).toHaveLength(1));
    await view.user.upload(folder, txt('dir.txt'));
    expect(folder.value).toBe('');
    await waitFor(() => expect(upload.puts).toHaveLength(2));
  });
});

describe('FILE 오브젝트 탭 — 업로드 겹침 (WD-1905)', () => {
  /** 첫 upload-urls 요청만 gate 로 붙잡는 서버 — failStatus 를 주면 풀린 뒤 요청째 실패한다 */
  function holdFirst(options: Parameters<typeof uploadServer>[0] = {}, failStatus?: number) {
    const gate = createGate();
    const upload = uploadServer({
      ...options,
      onRequest: async (n) => {
        if (n > 0) return undefined;
        await gate.promise;
        return failStatus;
      },
    });
    return { gate, upload };
  }

  /** 제품 폴더에서 first 를 올려 붙잡아 둔 채 second 를 또 올린다 */
  async function uploadOverlapped(upload: ReturnType<typeof uploadServer>, first: File, second: File) {
    const view = renderObjects(q('제품'), [objectsServer().handler, ...upload.handlers]);
    await within(await objectList()).findByRole('button', { name: '개요.pdf' });
    await chooseFiles(view, first);
    await waitFor(() => expect(upload.payloads).toHaveLength(1));
    // 올리는 중에는 드롭존 문구가 바뀌므로 인풋을 직접 찾는다
    const input = screen.getByRole('button', { name: /업로드 중…/ }).querySelector('input[type="file"]');
    await view.user.upload(input as HTMLElement, second);
    await waitFor(() => expect(upload.payloads).toHaveLength(2));
    return view;
  }

  /** 지금 폴더에서 경로 표시의 「전체」로 올라간 뒤 name 폴더로 들어간다 */
  async function moveTo(view: ReturnType<typeof renderObjects>, name: string) {
    await view.user.click(within(breadcrumb()).getByRole('button', { name: '전체' }));
    await view.user.click(await screen.findByRole('button', { name }));
    await waitFor(() => expect(queryOf(view, 'path')).toBe(name));
  }

  it('앞 업로드가 도는 중에 또 올리고 앞 것이 실패하면 배너로 알리고 재시도한다', async () => {
    // 뒤 묶음의 PUT 이 먼저 간다 — 두 번째(n=1) PUT 이 앞 묶음 것이다
    const { gate, upload } = holdFirst({ putStatus: (n) => (n === 1 ? 500 : 200) });
    const view = await uploadOverlapped(upload, txt('first.txt'), txt('second.txt'));
    await waitFor(() => expect(upload.puts).toHaveLength(1));
    gate.release();

    const banner = await screen.findByTestId('upload-failure');
    expect(banner).toHaveTextContent('2개 중 1개 업로드 실패');
    await view.user.click(within(banner).getByRole('button', { name: '실패건 재시도' }));
    await waitFor(() => expect(upload.payloads).toHaveLength(3));
    expect(upload.payloads[2].files.map((f) => f.filename)).toEqual(['first.txt']);
    // 도는 동안 숨은 것이 아니라 재시도가 성공해 끝난 뒤에도 배너가 없어야 한다
    await waitFor(() => expect(upload.puts).toHaveLength(3));
    await dropzone();
    expect(screen.queryByTestId('upload-failure')).not.toBeInTheDocument();
  });

  it('앞 업로드가 먼저 실패하면 뒤 업로드가 도는 중에도 배너로 알린다', async () => {
    const gates = [createGate(), createGate()];
    const upload = uploadServer({
      putStatus: (n) => (n === 0 ? 500 : 200),
      onRequest: async (n) => gates[n]?.promise,
    });
    await uploadOverlapped(upload, txt('first.txt'), txt('second.txt'));
    gates[0].release();

    const banner = await screen.findByTestId('upload-failure');
    expect(banner).toHaveTextContent('1개 중 1개 업로드 실패');
    // 다 끝나기 전에는 재시도 대상이 정해지지 않아 버튼을 두지 않는다
    expect(within(banner).queryByRole('button', { name: '실패건 재시도' })).not.toBeInTheDocument();
    gates[1].release();

    expect(await screen.findByRole('button', { name: '실패건 재시도' })).toBeInTheDocument();
    expect(screen.getByTestId('upload-failure')).toHaveTextContent('2개 중 1개 업로드 실패');
  });

  it('앞 업로드가 발급 요청째 실패해도(500) 뒤 것이 성공하면 배너로 알린다', async () => {
    const { gate, upload } = holdFirst({}, 500);
    await uploadOverlapped(upload, txt('first.txt'), txt('second.txt'));
    await waitFor(() => expect(upload.puts).toHaveLength(1));
    gate.release();

    expect(await screen.findByTestId('upload-failure')).toHaveTextContent('2개 중 1개 업로드 실패');
  });

  it('겹친 업로드의 거부 파일이 모두 목록에 남는다', async () => {
    const { gate, upload } = holdFirst({ rejectReason: () => '이름이 너무 깁니다' });
    await uploadOverlapped(upload, txt('first.txt'), txt('second.txt'));
    // 뒤 묶음의 거부가 먼저 그려진 뒤에 앞 것을 끝낸다
    expect(await screen.findByTestId('upload-rejected')).toHaveTextContent('second.txt');
    gate.release();

    await waitFor(() => expect(screen.getByTestId('upload-rejected')).toHaveTextContent('올리지 못한 파일 2개'));
    const list = screen.getByRole('list', { name: '올리지 못한 파일' });
    expect(list).toHaveTextContent('first.txt');
    expect(list).toHaveTextContent('second.txt');
  });

  it('다른 폴더에서 또 올리고 처음 폴더로 돌아와도 처음 업로드의 실패가 보인다', async () => {
    const upload = uploadServer({ putStatus: (n) => (n === 0 ? 500 : 200) });
    const view = renderObjects(q('제품'), [objectsServer().handler, ...upload.handlers]);
    await within(await objectList()).findByRole('button', { name: '개요.pdf' });
    await chooseFiles(view, txt('first.txt'));
    expect(await screen.findByTestId('upload-failure')).toBeInTheDocument();

    await moveTo(view, '문서');
    await chooseFiles(view, txt('second.txt'));
    await waitFor(() => expect(upload.puts).toHaveLength(2));
    await moveTo(view, '제품');

    const banner = await screen.findByTestId('upload-failure');
    expect(banner).toHaveTextContent('1개 중 1개 업로드 실패');
    await view.user.click(within(banner).getByRole('button', { name: '실패건 재시도' }));
    await waitFor(() => expect(upload.payloads).toHaveLength(3));
    expect(upload.payloads[2].path).toBe('제품');
  });

  /** 파일 1개(a.txt)가 든 디렉터리 dropped 를 zone 에 놓는다 — 돌려준 gate 를 풀기 전까지는 폴더를 읽는 중이다 */
  function dropSlowFolder(zone: HTMLElement) {
    const gate = createGate();
    const child = { isFile: true, isDirectory: false, name: 'a.txt', file: (ok: (f: File) => void) => ok(txt('a.txt')) };
    let reads = 0;
    dropFolder(zone, (ok) => {
      if (reads++ === 0) void gate.promise.then(() => ok([child]));
      else ok([]);
    });
    return gate;
  }

  it('폴더를 놓고 읽는 동안 앞 업로드가 실패해도 그 실패가 지워지지 않는다', async () => {
    const { gate, upload } = holdFirst({ putStatus: (n) => (n === 0 ? 500 : 200) });
    const view = renderObjects(q('제품'), [objectsServer().handler, ...upload.handlers]);
    await within(await objectList()).findByRole('button', { name: '개요.pdf' });
    await chooseFiles(view, txt('first.txt'));
    await waitFor(() => expect(upload.payloads).toHaveLength(1));

    const reading = dropSlowFolder(screen.getByRole('button', { name: /업로드 중…/ }));
    gate.release();
    expect(await screen.findByTestId('upload-failure')).toHaveTextContent('1개 중 1개 업로드 실패');
    reading.release();

    await waitFor(() => expect(upload.puts).toHaveLength(2));
    await dropzone();
    expect(screen.getByTestId('upload-failure')).toHaveTextContent('2개 중 1개 업로드 실패');
  });

  it('폴더를 놓고 읽는 동안 다른 폴더로 옮겨도 놓은 폴더로 올라간다', async () => {
    const upload = uploadServer();
    const view = renderObjects(q('제품'), [objectsServer().handler, ...upload.handlers]);
    await within(await objectList()).findByRole('button', { name: '개요.pdf' });
    const gate = dropSlowFolder(await dropzone());

    await moveTo(view, '문서');
    gate.release();

    await waitFor(() => expect(upload.payloads).toHaveLength(1));
    expect(upload.payloads[0]).toEqual({ path: '제품', files: [{ filename: 'dropped/a.txt' }] });
  });

  it('놓은 폴더를 읽지 못하면 토스트로 알리고 아무것도 올리지 않는다', async () => {
    const upload = uploadServer();
    renderObjects('', [objectsServer().handler, ...upload.handlers]);
    dropFolder(await dropzone(), (_ok, fail) => fail(new Error('NotReadableError')));

    expect(await screen.findByText(/놓은 파일을 읽지 못해 업로드하지 않았습니다/)).toBeInTheDocument();
    expect(upload.payloads).toHaveLength(0);
  });

  it('업로드가 요청째 실패해도 다른 폴더의 드롭존은 올라갈 폴더를 안내한다', async () => {
    const upload = uploadServer({ urlsFail: () => true });
    const view = renderObjects(q('제품'), [objectsServer().handler, ...upload.handlers]);
    await chooseFiles(view, txt('lost.txt'));
    expect(await screen.findByRole('button', { name: /업로드 실패 — 다시 시도하세요/ })).toBeInTheDocument();

    await moveTo(view, '문서');
    expect(await dropzone()).toHaveTextContent('문서 폴더에 파일·폴더를 드래그하거나 클릭하여 업로드');
    expect(screen.queryByRole('button', { name: /업로드 실패/ })).not.toBeInTheDocument();
  });

  it('첫 목록 조회가 끝나기 전에 업로드가 끝나도 올린 파일이 목록에 보인다', async () => {
    const gate = createGate();
    const upload = uploadServer();
    let lists = 0;
    const list = http.get(API + '/datasets/' + DATASET_ID + '/objects', async () => {
      // 첫 조회는 업로드 전 목록을 들고 늦게 온다
      if (lists++ > 0) return HttpResponse.json(folderPage([], [file('new.txt')]) as unknown as Record<string, unknown>);
      await gate.promise;
      return HttpResponse.json(folderPage([], []) as unknown as Record<string, unknown>);
    });
    const view = renderObjects('', [list, ...upload.handlers]);
    await chooseFiles(view, txt('new.txt'));
    await waitFor(() => expect(upload.puts).toHaveLength(1));

    expect(await within(await objectList()).findByRole('button', { name: 'new.txt' })).toBeInTheDocument();
    // 취소한 첫 조회의 옛 응답이 뒤늦게 와도 덮지 않는다
    gate.release();
    await act(() => sleep(50));
    expect(screen.getByRole('button', { name: 'new.txt' })).toBeInTheDocument();
  });
});

describe('FILE 오브젝트 탭 — 올릴 파일이 없는 드롭 (WD-1917)', () => {
  const NO_FILES = '놓은 폴더에 올릴 파일이 없습니다.';

  /** 빈 목록 화면을 띄우고 업로드 서버와 드롭존을 돌려준다 */
  async function renderDrop() {
    const upload = uploadServer();
    renderObjects('', [objectsServer().handler, ...upload.handlers]);
    return { upload, zone: await dropzone() };
  }

  /** 아무것도 들지 않은 디렉터리 엔트리 */
  const emptyDir = (name: string) => dirEntry(name, (ok) => ok([]));

  it('파일이 없는 폴더를 놓으면 올릴 파일이 없다고 알린다', async () => {
    const { upload, zone } = await renderDrop();
    dropFolder(zone, (ok) => ok([]));

    expect(await screen.findByText(NO_FILES)).toBeInTheDocument();
    expect(upload.payloads).toHaveLength(0);
  });

  it('하위 폴더만 있고 파일이 없어도 알린다', async () => {
    const { upload, zone } = await renderDrop();
    let reads = 0;
    // readEntries 는 빈 배열이 올 때까지 다시 불리므로 하위 폴더는 한 번만 돌려준다
    dropFolder(zone, (ok) => ok(reads++ === 0 ? [emptyDir('sub')] : []));

    expect(await screen.findByText(NO_FILES)).toBeInTheDocument();
    expect(upload.payloads).toHaveLength(0);
  });

  it('파일과 빈 폴더를 함께 놓으면 파일만 올리고 알리지 않는다', async () => {
    const { upload, zone } = await renderDrop();
    const entry = { isFile: true, isDirectory: false, name: 'a.txt', file: (ok: (f: File) => void) => ok(txt('a.txt')) };
    const items = [entry, emptyDir('empty')].map((en) => ({ webkitGetAsEntry: () => en }));
    fireEvent.drop(zone, { dataTransfer: { items, files: [] } });

    await waitFor(() => expect(upload.puts).toHaveLength(1));
    expect(upload.payloads[0].files).toEqual([{ filename: 'a.txt' }]);
    await expectNoToast();
  });

  it('글자를 끌어다 놓으면 폴더 안내를 띄우지 않는다', async () => {
    const { upload, zone } = await renderDrop();
    fireEvent.drop(zone, { dataTransfer: { items: [{ webkitGetAsEntry: () => null }], files: [] } });

    await expectNoToast();
    expect(upload.payloads).toHaveLength(0);
  });
});

describe('FILE 오브젝트 탭 — 목록을 확인하지 못함 (WD-1917)', () => {
  afterEach(() => {
    act(() => onlineManager.setOnline(true));
  });

  const notice = () => screen.findByTestId('objects-offline');
  const noNotice = () => expect(screen.queryByTestId('objects-offline')).not.toBeInTheDocument();
  const emptyServer = () => objectsServer({ tree: { '': folderPage([], []) } });

  /** 빈 목록을 받은 뒤 다시 읽기가 실패한 화면 — list 는 두 번째 조회부터 실패를 준다 */
  async function renderFailedRefetch(list: RequestHandler) {
    const view = renderObjects('', [list, emptyServer().handler]);
    expect(await screen.findByText('오브젝트가 없습니다.')).toBeInTheDocument();
    await act(() => refetchList(view));
    return { view, retry: await screen.findByRole('button', { name: '다시 불러오기' }) };
  }

  it('처음부터 오프라인이면 빈 안내 대신 연결 대기를 알리고, 연결되면 목록이 보인다', async () => {
    offline();
    renderObjects('', [objectsServer().handler]);
    expect(await notice()).toHaveTextContent(offlineListMessage('파일'));
    expect(screen.queryByText('오브젝트가 없습니다.')).not.toBeInTheDocument();

    online();
    expect(await screen.findByRole('button', { name: 'readme.txt' })).toBeInTheDocument();
    noNotice();
  });

  it('오프라인에서 아직 열지 않은 폴더에 들어가도 같다', async () => {
    const view = renderObjects('', [objectsServer().handler]);
    const list = await objectList();
    offline();
    await view.user.click(within(list).getByRole('button', { name: '제품' }));
    expect(await notice()).toHaveTextContent(offlineListMessage('파일'));
    expect(screen.queryByText('이 폴더에 파일이 없습니다.')).not.toBeInTheDocument();

    online();
    expect(await screen.findByRole('button', { name: '개요.pdf' })).toBeInTheDocument();
    noNotice();
  });

  it('오프라인에서 이름으로 검색해도 같다', async () => {
    const view = renderObjects('', [objectsServer({ search: () => folderPage([], [file('제품/Tibero7/설치.pdf')]) }).handler]);
    await objectList();
    offline();
    await view.user.type(screen.getByPlaceholderText('파일 이름 검색'), '설치');
    expect(await notice()).toHaveTextContent(offlineListMessage('파일'));
    expect(screen.queryByText(/일치하는 파일이 없습니다/)).not.toBeInTheDocument();

    online();
    expect(await screen.findByRole('button', { name: '제품/Tibero7/설치.pdf' })).toBeInTheDocument();
    noNotice();
  });

  it('첫 목록을 받는 중에 연결이 끊긴 채 업로드가 끝나도 빈 안내가 없다', async () => {
    const listGate = createGate();
    const uploadGate = createGate();
    let lists = 0;
    const list = http.get(LIST_URL, async () => {
      if (lists++ > 0) return json(folderPage([], [file('new.txt')]));
      await listGate.promise;
      return json(folderPage([], []));
    });
    const upload = uploadServer({ onRequest: () => uploadGate.promise });
    const view = renderObjects('', [list, ...upload.handlers]);
    await chooseFiles(view, txt('new.txt'));
    await waitFor(() => expect([lists, upload.payloads.length]).toEqual([1, 1]));

    offline();
    uploadGate.release();
    expect(await notice()).toHaveTextContent(offlineListMessage('파일'));
    expect(screen.queryByText('오브젝트가 없습니다.')).not.toBeInTheDocument();

    online();
    expect(await screen.findByRole('button', { name: 'new.txt' })).toBeInTheDocument();
    noNotice();
    listGate.release();
  });

  it('받아 둔 빈 목록을 오프라인이라 다시 읽지 못하면 알리고, 연결된 뒤 응답이 오기 전에도 빈 안내가 비치지 않는다', async () => {
    const gate = createGate();
    let lists = 0;
    const list = http.get(LIST_URL, async () => {
      if (lists++ === 0) return json(folderPage([], []));
      await gate.promise;
      return json(folderPage([], []));
    });
    const view = renderObjects('', [list]);
    expect(await screen.findByText('오브젝트가 없습니다.')).toBeInTheDocument();

    offline();
    act(() => {
      void refetchList(view);
    });
    expect(await notice()).toHaveTextContent(offlineListMessage('파일'));
    expect(screen.queryByText('오브젝트가 없습니다.')).not.toBeInTheDocument();

    online();
    await waitFor(() => expect(lists).toBe(2));
    expect(screen.getByText('불러오는 중…')).toBeInTheDocument();
    expect(screen.queryByText('오브젝트가 없습니다.')).not.toBeInTheDocument();
    noNotice();

    gate.release();
    expect(await screen.findByText('오브젝트가 없습니다.')).toBeInTheDocument();
  });

  it('온라인인데 탭이 숨어 조회가 멈췄으면 오프라인이라 하지 않고 불러오는 중으로 보인다', async () => {
    let folderReads = 0;
    // 제품 폴더의 첫 조회만 실패시켜 재시도를 기다리게 한다
    const failFirst = http.get(LIST_URL, ({ request }) => {
      if (new URL(request.url).searchParams.get('path') !== '제품') return undefined;
      return folderReads++ === 0 ? serverError() : undefined;
    });
    const view = renderObjects('', [failFirst, objectsServer().handler]);
    const list = await objectList();
    view.queryClient.setDefaultOptions({ queries: { ...view.queryClient.getDefaultOptions().queries, retry: 1, retryDelay: 0 } });
    try {
      act(() => focusManager.setFocused(false));
      await view.user.click(within(list).getByRole('button', { name: '제품' }));
      await waitFor(() =>
        expect(view.queryClient.getQueryCache().findAll({ fetchStatus: 'paused' })).toHaveLength(1),
      );
      expect(screen.getByText('불러오는 중…')).toBeInTheDocument();
      expect(screen.queryByText('이 폴더에 파일이 없습니다.')).not.toBeInTheDocument();
      noNotice();
    } finally {
      act(() => focusManager.setFocused(undefined));
    }
    expect(await screen.findByRole('button', { name: '개요.pdf' })).toBeInTheDocument();
  });

  it('받아 둔 행은 오프라인 재조회에도 남는다', async () => {
    const view = renderObjects('', [objectsServer().handler]);
    await objectList();
    offline();
    act(() => {
      void refetchList(view);
    });
    await waitFor(() =>
      expect(view.queryClient.getQueryCache().findAll({ queryKey: OBJECTS_KEY })[0].state.fetchStatus).toBe('paused'),
    );
    expect(screen.getByRole('button', { name: 'readme.txt' })).toBeInTheDocument();
    noNotice();
  });

  it('빈 목록 재조회가 실패한 뒤 오프라인에서 「다시 불러오기」를 누르면 연결 대기를 알리고, 연결되면 목록이 보인다', async () => {
    let lists = 0;
    let filled = false;
    const list = http.get(LIST_URL, () => {
      if (filled) return json(folderPage([], [file('new.txt')]));
      return lists++ === 0 ? undefined : serverError();
    });
    const { view, retry } = await renderFailedRefetch(list);

    offline();
    await view.user.click(retry);
    const banner = await notice();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    // 누른 버튼이 사라져도 초점은 안내를 감싼 영역에 남는다
    await waitFor(() => expect(document.activeElement).toBe(banner.parentElement));

    filled = true;
    online();
    const objects = await objectList();
    expect(within(objects).getByRole('button', { name: 'new.txt' })).toBeInTheDocument();
    await waitFor(() => expect(objects).toHaveFocus());
    noNotice();
  });

  it('오프라인에서 누른 「다시 불러오기」가 연결된 뒤 실패하면 초점을 오류 상자로 돌려준다', async () => {
    let lists = 0;
    const list = http.get(LIST_URL, () =>
      lists++ === 0 ? undefined : serverError(),
    );
    const { view, retry } = await renderFailedRefetch(list);

    offline();
    await view.user.click(retry);
    const banner = await notice();
    await waitFor(() => expect(document.activeElement).toBe(banner.parentElement));

    online();
    // 다시 받기도 실패한다 — 버튼이 「다시 불러오기」로 돌아오면 끝난 것이다
    await waitFor(() => expect(lists).toBe(3));
    await screen.findByRole('button', { name: '다시 불러오기' });
    await waitFor(() => expect(screen.getByRole('alert')).toHaveFocus());
  });

  it('오프라인에서 「다시 불러오기」를 누른 뒤 다른 폴더로 가면 그 폴더에서는 초점을 옮기지 않는다', async () => {
    let fail = false;
    const failing = http.get(LIST_URL, () => (fail ? serverError() : undefined));
    const view = renderObjects(q('문서'), [failing, objectsServer().handler]);
    expect(await screen.findByText('이 폴더에 파일이 없습니다.')).toBeInTheDocument();
    fail = true;
    await act(() => refetchList(view));
    const retry = await screen.findByRole('button', { name: '다시 불러오기' });

    fail = false;
    offline();
    await view.user.click(retry);
    await notice();
    await view.user.click(within(breadcrumb()).getByRole('button', { name: '전체' }));
    // 브라우저 뒤로가기처럼 초점이 body 에 있는 채로 새 폴더의 조회가 끝난다
    act(() => (document.activeElement as HTMLElement).blur());
    online();

    await objectList();
    await act(() => sleep(50));
    expect(document.body).toHaveFocus();
  });

  it('온라인에서 누른 「다시 불러오기」가 실패하면 사용자가 옮긴 초점을 오류 상자로 끌어오지 않는다', async () => {
    const gate = createGate();
    let lists = 0;
    const list = http.get(LIST_URL, async () => {
      if (lists++ === 0) return undefined;
      if (lists === 3) await gate.promise;
      return serverError();
    });
    const { view, retry } = await renderFailedRefetch(list);
    await view.user.click(retry);
    await waitFor(() => expect(lists).toBe(3));
    act(() => (document.activeElement as HTMLElement).blur());
    gate.release();

    await screen.findByRole('button', { name: '다시 불러오기' });
    await act(() => sleep(50));
    expect(document.body).toHaveFocus();
  });

  it('다시 불러오는 중에 탭이 숨어 재시도가 멈췄다가 또 실패하면 초점을 오류 상자로 돌려준다', async () => {
    let lists = 0;
    const list = http.get(LIST_URL, () => (lists++ === 0 ? undefined : serverError()));
    const { view, retry } = await renderFailedRefetch(list);
    view.queryClient.setDefaultOptions({ queries: { ...view.queryClient.getDefaultOptions().queries, retry: 1, retryDelay: 0 } });
    // 바꾼 재시도 설정은 화면이 다시 그려질 때 조회에 실린다
    fireEvent.dragOver(await dropzone());
    try {
      act(() => focusManager.setFocused(false));
      await view.user.click(retry);
      // 멈춘 동안 버튼이 사라진다 — 초점은 「불러오는 중…」 자리가 받는다
      await waitFor(() => expect(screen.getByText('불러오는 중…')).toHaveFocus());
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    } finally {
      act(() => focusManager.setFocused(undefined));
    }
    await waitFor(() => expect(screen.getByRole('alert')).toHaveFocus());
  });

  it('연결된 뒤 응답이 올 때까지 초점이 「불러오는 중…」에 있고, 목록이 오면 목록으로 옮긴다', async () => {
    const gate = createGate();
    let lists = 0;
    const list = http.get(LIST_URL, async () => {
      if (lists++ === 0) return undefined;
      if (lists === 2) return serverError();
      await gate.promise;
      return json(folderPage([], [file('new.txt')]));
    });
    const { view, retry } = await renderFailedRefetch(list);
    offline();
    await view.user.click(retry);
    await notice();
    online();
    await waitFor(() => expect(screen.getByText('불러오는 중…')).toHaveFocus());

    gate.release();
    const objects = await objectList();
    await waitFor(() => expect(objects).toHaveFocus());
  });
});

describe('FILE 오브젝트 탭 — 받아 둔 목록 아래 버튼 (WD-1917 리뷰 후속)', () => {
  afterEach(() => {
    online();
  });

  const twoPages = () =>
    objectsServer({
      tree: {
        '': (token) =>
          token === null ? folderPage([], [file('a.txt')], { hasMore: true, nextToken: 'a.txt' }) : folderPage([], [file('b.txt')]),
      },
    });
  const more = () => screen.findByRole('button', { name: '더 보기' });
  /** 잠겼지만 초점은 지키는 버튼 — disabled 면 누른 초점이 body 로 떨어진다 */
  const expectLocked = (button: HTMLElement) => {
    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(button).not.toBeDisabled();
  };

  it('오프라인에서 「더 보기」를 누르면 연결 대기를 알리고 잠그며, 연결되면 이어 받는다', async () => {
    const view = renderObjects('', [twoPages().handler]);
    const button = await more();
    offline();
    expect(screen.queryByText(offlineListMessage('파일'))).not.toBeInTheDocument();
    await view.user.click(button);
    expect(await screen.findByText(offlineListMessage('파일'))).toBeInTheDocument();
    expectLocked(button);
    expect(button).toHaveFocus();

    online();
    expect(await screen.findByRole('button', { name: 'b.txt' })).toBeInTheDocument();
    expect(screen.queryByText(offlineListMessage('파일'))).not.toBeInTheDocument();
    // 마지막 쪽이라 누른 버튼이 사라졌다 — 초점은 목록이 받는다
    await waitFor(async () => expect(await objectList()).toHaveFocus());
  });

  it('목록을 다시 읽는 중에는 「더 보기」가 잠겨 그 조회를 취소하지 않는다', async () => {
    const gate = createGate();
    let reads = 0;
    const tokens: (string | null)[] = [];
    let aborted = false;
    const list = http.get(LIST_URL, async ({ request }) => {
      tokens.push(new URL(request.url).searchParams.get('token'));
      const names = reads++ === 0 ? ['a.txt'] : ['0-new.txt', 'a.txt'];
      if (reads === 2) {
        request.signal.addEventListener('abort', () => (aborted = true));
        await gate.promise;
      }
      return json(folderPage([], names.map((n) => file(n)), { hasMore: true, nextToken: 'a.txt' }));
    });
    const view = renderObjects('', [list]);
    const button = await more();
    act(() => {
      void refetchList(view);
    });
    await waitFor(() => expect(reads).toBe(2));
    expectLocked(button);
    expect(button).toHaveTextContent('불러오는 중…');
    await view.user.click(button);
    gate.release();

    expect(await screen.findByRole('button', { name: '0-new.txt' })).toBeInTheDocument();
    expect(aborted).toBe(false);
    expect(tokens).toEqual([null, null]);
    await waitFor(() => expect(button).not.toHaveAttribute('aria-disabled'));
  });

  it('재조회가 실패한 뒤 「더 보기」를 누르면 받는 동안 「다음 목록」 실패로 바뀌지 않는다', async () => {
    const gate = createGate();
    let reads = 0;
    const list = http.get(LIST_URL, async ({ request }) => {
      if (new URL(request.url).searchParams.get('token') !== null) {
        await gate.promise;
        return json(folderPage([], [file('b.txt')]));
      }
      if (reads++ === 1) return serverError();
      return json(folderPage([], [file('a.txt')], { hasMore: true, nextToken: 'a.txt' }));
    });
    const view = renderObjects('', [list]);
    const button = await more();
    await act(() => refetchList(view));
    expect(await screen.findByRole('alert')).toHaveTextContent('목록을 새로 불러오지 못했습니다');

    await view.user.click(button);
    await waitFor(() => expectLocked(button));
    expect(screen.getByRole('alert')).toHaveTextContent('목록을 새로 불러오지 못했습니다');
    gate.release();
    expect(await screen.findByRole('button', { name: 'b.txt' })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('목록 아래 「다시 불러오기」는 오프라인이면 연결 대기를 알리고, 진행 중에도 초점을 지키다 성공하면 목록으로 옮긴다', async () => {
    const gate = createGate();
    let reads = 0;
    const list = http.get(LIST_URL, async () => {
      reads++;
      if (reads === 2) return serverError();
      if (reads === 3) await gate.promise;
      return json(folderPage([], [file('a.txt')]));
    });
    const view = renderObjects('', [list]);
    await objectList();
    await act(() => refetchList(view));
    const retry = await screen.findByRole('button', { name: '다시 불러오기' });

    offline();
    await view.user.click(retry);
    expect(await screen.findByText(offlineListMessage('파일'))).toBeInTheDocument();
    expectLocked(retry);

    online();
    await waitFor(() => expect(reads).toBe(3));
    expectLocked(retry);
    expect(retry).toHaveFocus();

    gate.release();
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
    expect(await objectList()).toHaveFocus();
  });
});

/**
 * FILE 데이터셋 오브젝트 열기/다운로드는 window.open 으로 빈 탭을 먼저 연 뒤 presign URL 로 이동시킨다.
 * window.open 을 가짜 창(앱 코드가 쓰는 location.href·close 만 가짐)으로 바꾸고, presign 요청의 disposition 과 가짜 창의 이동/닫힘만 본다.
 */
describe('FILE 데이터셋 오브젝트 — inline/attachment 분리', () => {
  type FakeWindow = { location: { href: string }; closed: boolean; close: () => void };

  /** window.open 을 가짜 창으로 바꾸고, 연 창들을 돌려준다 */
  function stubWindowOpen() {
    const opened: FakeWindow[] = [];
    vi.stubGlobal('open', () => {
      const fake: FakeWindow = {
        location: { href: '' },
        closed: false,
        close() {
          fake.closed = true;
        },
      };
      opened.push(fake);
      return fake;
    });
    return opened;
  }

  /** 오브젝트 1건과 presign 응답을 깔고 탭을 올린다 */
  async function setup(exportAllowed: boolean, presign: { status?: number; body?: Record<string, unknown> } = {}) {
    const opened = stubWindowOpen();
    const url = captureRequests403(presign);
    const list = http.get(API + '/datasets/' + DATASET_ID + '/objects', () =>
      HttpResponse.json({ objects: [{ key: 'equip/report.md', name: 'report.md', size: 2048, lastModified: null }], nextToken: null, hasMore: false }),
    );
    const view = renderObjects('', [list, url.handler], { exportAllowed });
    await screen.findByRole('button', { name: 'report.md' });
    return { view, opened, presign: url };
  }

  /** presign GET 을 붙잡는다 — presign 에 status 를 주면 그 응답(예: 403)을 돌려준다 */
  function captureRequests403(presign: { status?: number; body?: Record<string, unknown> }) {
    const calls: URL[] = [];
    const handler = http.get(API + '/datasets/' + DATASET_ID + '/objects/url', ({ request }) => {
      calls.push(new URL(request.url));
      return HttpResponse.json(presign.body ?? { url: 'https://example.com/download/report.md', expiresInSeconds: 300 }, { status: presign.status ?? 200 });
    });
    return { handler, calls };
  }

  it('다운로드 아이콘은 disposition=attachment, 이름 클릭은 inline 으로 presign 을 요청한다', async () => {
    const { view, opened, presign } = await setup(true);

    await view.user.click(screen.getByRole('button', { name: '다운로드' }));
    await waitFor(() => expect(presign.calls).toHaveLength(1));
    expect(presign.calls[0].searchParams.get('disposition')).toBe('attachment');
    expect(presign.calls[0].searchParams.get('key')).toBe('equip/report.md');

    await view.user.click(screen.getByRole('button', { name: 'report.md' }));
    await waitFor(() => expect(presign.calls).toHaveLength(2));
    expect(presign.calls[1].searchParams.get('disposition')).toBe('inline');

    // 두 번 모두 미리 연 창을 발급 URL 로 이동시킨다
    await waitFor(() => expect(opened.map((w) => w.location.href)).toEqual(['https://example.com/download/report.md', 'https://example.com/download/report.md']));
  });

  it('exportAllowed=false 면 다운로드 아이콘이 없고 이름 클릭(열기)은 inline 으로 남는다', async () => {
    const { view, presign } = await setup(false);
    expect(screen.queryByRole('button', { name: '다운로드' })).not.toBeInTheDocument();

    await view.user.click(screen.getByRole('button', { name: 'report.md' }));
    await waitFor(() => expect(presign.calls).toHaveLength(1));
    expect(presign.calls[0].searchParams.get('disposition')).toBe('inline');
  });

  it('attachment 발급이 정책 거부(403)면 서버 사유 문구를 토스트로 보이고 미리 연 창은 이동 없이 닫힌다', async () => {
    const message = "'기밀' 등급 데이터는 내보낼 수 없습니다.";
    const { view, opened } = await setup(true, {
      status: 403,
      body: { status: 403, code: 'POLICY_BLOCKED', message, errors: { action: 'EXPORT', policyKey: 'export_policy' } },
    });
    await view.user.click(screen.getByRole('button', { name: '다운로드' }));
    expect(await screen.findByText(message)).toBeInTheDocument();
    await waitFor(() => expect(opened.map((w) => ({ href: w.location.href, closed: w.closed }))).toEqual([{ href: '', closed: true }]));
  });
});
