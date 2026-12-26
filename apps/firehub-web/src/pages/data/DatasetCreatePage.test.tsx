/**
 * 데이터셋 만들기 화면 — 서버 거절 사유 유지 시험 (WD-1491)
 *
 * 서버가 만들기를 거절(400 등)하면 토스트(몇 초 뒤 사라짐)와 별개로 사유를 폼 안(role="alert")에 남기는지,
 * 다시 제출하면 먼저 지워지고 성공하면 보이지 않는지, 사유가 없는 실패는 일반 문구가 남는지 MSW 위에서 검증한다.
 *
 * 맨 아래 「VARCHAR 길이 상한」 묶음(WD-636)은 e2e/pages/data/varchar-length-limit.spec.ts 의 생성 폼 4건을 옮긴 것이다.
 * (같은 spec 의 필드 추가 대화상자 2건은 components/ColumnDialog.test.tsx 로 갔고, spec 은 비어 삭제했다.)
 *
 * 맨 아래 「컬럼명 중복」·「데이터 타입 라벨」 묶음(WD-99·WD-398)은 e2e/pages/data/dataset-column-name-duplicate.spec.ts 의 생성 화면 2건을 옮긴 것이다.
 * (같은 spec 의 필드 탭 5건은 tabs/DatasetColumnsTab.test.tsx 로 갔고, spec 은 비어 삭제했다.)
 */
import { act, screen, waitFor, within } from '@testing-library/react';
import { delay, http, HttpResponse, type RequestHandler } from 'msw';
import { Link } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';

import { registerActiveGuard } from '@/lib/unsaved-changes-guard-registry';
import { renderScreen } from '@/test/renderScreen';
import { expectCappedAt } from '@/test/screenAssertions';

import { createDataset } from '../../../e2e/factories/dataset.factory';
import { createPageResponse } from '../../../e2e/fixtures/api-mock';
import type { DataStoreCapabilities } from '../../types/dataset';
import { chooseOption, createGate, fill } from '../admin/adminShared.test-helpers';
import DatasetCreatePage from './DatasetCreatePage';
import { API, captureRequests, dataBaseHandlers, expectNoRequest, expectQueriesSettled,PG_CAPS, TIBERO_CAPS } from './dataTest.test-helpers';

const RESERVED_MESSAGE = "컬럼명 'id'은 시스템 예약어입니다.";

/** 화면이 읽는 조회 API 의 기본 응답 — 핸들러가 없으면 시험이 실패하므로 모두 채운다 */
const readHandlers = [
  http.get(`${API}/dataset-categories`, () => HttpResponse.json([])),
  http.get(`${API}/data-store/capabilities`, () => HttpResponse.json({})),
  // 이름·테이블명 중복 검사용 목록 조회 — 겹치는 항목 없음
  http.get(`${API}/datasets`, () => HttpResponse.json({ content: [], page: 0, size: 20, totalElements: 0, totalPages: 0 })),
];

/** 화면을 올리고 검증을 통과하는 최소 입력을 채운다 */
async function renderAndFill(createHandler: ReturnType<typeof http.post>) {
  const view = renderScreen(<DatasetCreatePage />, {
    path: '/data/datasets/new',
    handlers: [...readHandlers, createHandler],
  });
  const { user } = view;
  await user.type(await screen.findByLabelText(/데이터셋 이름/), '새 데이터셋');
  await user.type(screen.getByLabelText(/테이블명/), 'new_dataset');
  await user.type(screen.getByLabelText(/컬럼명/), 'id');
  return view;
}

describe('데이터셋 만들기 서버 거절 사유 (WD-1491)', () => {
  it('400 거절 사유가 role=alert 로 폼 안에 남고, 토스트가 사라져도 유지된다', async () => {
    const { user } = await renderAndFill(
      http.post(`${API}/datasets`, () =>
        HttpResponse.json({ status: 400, error: 'Bad Request', message: RESERVED_MESSAGE }, { status: 400 }),
      ),
    );
    await user.click(screen.getByRole('button', { name: '만들기' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(RESERVED_MESSAGE);
    expect(alert).toHaveTextContent('데이터셋 생성에 실패했습니다');
    // 토스트를 걷어도(자동 소멸 모사) 폼 안 안내는 남는다
    const { toast } = await import('sonner');
    toast.dismiss();
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(RESERVED_MESSAGE));
  });

  it('다시 제출하면 이전 사유를 먼저 지우고, 성공하면 보이지 않는다', async () => {
    let calls = 0;
    const { user } = await renderAndFill(
      http.post(`${API}/datasets`, async () => {
        calls += 1;
        if (calls === 1) {
          return HttpResponse.json({ status: 400, error: 'Bad Request', message: RESERVED_MESSAGE }, { status: 400 });
        }
        await delay(150);
        return HttpResponse.json({ id: 7, name: '새 데이터셋' });
      }),
    );
    await user.click(screen.getByRole('button', { name: '만들기' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(RESERVED_MESSAGE);

    await user.click(screen.getByRole('button', { name: '만들기' }));
    // 응답을 기다리는 동안 이미 지워져 있다
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
    await waitFor(() => expect(calls).toBe(2));
    // 성공 뒤에도 보이지 않는다
    await delay(300);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('서버 사유가 없는 실패(500)는 일반 문구가 폼 안에 남는다', async () => {
    const { user } = await renderAndFill(
      http.post(`${API}/datasets`, () => new HttpResponse(null, { status: 500 })),
    );
    await user.click(screen.getByRole('button', { name: '만들기' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/^데이터셋 생성에 실패했습니다\.$/);
  });
});

/**
 * WD-636: 문자열(VARCHAR) 길이 입력 상한은 저장소마다 다르다(PostgreSQL 10000, Tibero 4000).
 * GET /data-store/capabilities 의 maxVarcharLength 를 생성 폼(SchemaBuilder)이 상한으로 쓴다. 예전에는 Tibero 에서도 10000 까지
 * 폼을 통과해 서버 400 토스트로만 알 수 있었다. 조회 전·실패 시에는 PG 기본값 10000 이다(서버가 최종 판정).
 */
describe('VARCHAR 길이 상한은 저장소 기능 응답을 따른다 (WD-636)', () => {

  /**
   * 저장소 기능 응답(또는 실패)을 주고 화면을 올려, 첫 컬럼을 VARCHAR(length) 로 채운다.
   * 응답이 정착한 뒤에 입력해야 그 상한으로 만든 검증이 쓰이므로 기능 조회가 끝나길 기다린다.
   */
  async function fillWithVarchar(caps: DataStoreCapabilities | null, length: string) {
    const capsCall = captureRequests('get', '/data-store/capabilities', () =>
      caps ? HttpResponse.json(caps) : HttpResponse.json({ message: 'boom' }, { status: 500 }),
    );
    const create = captureRequests('post', '/datasets', () => HttpResponse.json({ id: 99 }));
    const view = renderScreen(<DatasetCreatePage />, { path: '/data/datasets/new', handlers: [capsCall.handler, create.handler, ...readHandlers] });
    const { user } = view;
    await user.type(await screen.findByLabelText(/데이터셋 이름/), '길이 상한');
    await user.type(screen.getByLabelText(/테이블명/), 'varchar_limit');
    await user.type(screen.getByLabelText(/컬럼명/), 'title');
    await waitFor(() => expect(capsCall.calls.length).toBeGreaterThan(0));
    await expectQueriesSettled(view.queryClient);
    // 유형 선택 칸 — 이름 대신 현재 값(텍스트)으로 고른다
    await user.click(screen.getAllByRole('combobox').find((el) => el.textContent?.includes('텍스트')) as HTMLElement);
    await user.click(await screen.findByRole('option', { name: '문자열(크기지정)' }));
    const input = screen.getByRole('spinbutton', { name: '최대 길이' });
    // 길이 입력은 한 번에 값을 넣는다(글자별 입력의 중간 값이 검증에 걸리지 않게)
    await user.click(input);
    await user.paste(length);
    return { user, create, input };
  }

  it('tibero: 5000 은 「최대 4000」으로 막고 생성 요청을 보내지 않는다', async () => {
    const { user, create, input } = await fillWithVarchar(TIBERO_CAPS, '5000');

    // 입력 칸의 max 속성도 저장소 상한이다(스피너·브라우저 범위 판정)
    expect(input).toHaveAttribute('max', '4000');
    await user.click(screen.getByRole('button', { name: '만들기' }));

    expect(await screen.findByText('최대 4000', { exact: true })).toBeInTheDocument();
    await expectNoRequest(create.calls);
  });

  it('tibero: 4000 은 통과해 그대로 전송한다', async () => {
    const { user, create } = await fillWithVarchar(TIBERO_CAPS, '4000');
    await user.click(screen.getByRole('button', { name: '만들기' }));

    await waitFor(() => expect(create.calls).toHaveLength(1));
    expect(create.calls[0].body).toMatchObject({
      columns: [expect.objectContaining({ columnName: 'title', dataType: 'VARCHAR', maxLength: 4000 })],
    });
  });

  it('postgres: 10000 은 통과해 그대로 전송한다', async () => {
    const { user, create, input } = await fillWithVarchar(PG_CAPS, '10000');

    expect(input).toHaveAttribute('max', '10000');
    await user.click(screen.getByRole('button', { name: '만들기' }));

    await waitFor(() => expect(create.calls).toHaveLength(1));
    expect(create.calls[0].body).toMatchObject({
      columns: [expect.objectContaining({ dataType: 'VARCHAR', maxLength: 10000 })],
    });
  });

  it('capabilities 조회 실패: PG 기본 상한 10000 — 10001 은 「최대 10000」으로 막는다', async () => {
    const { user, create } = await fillWithVarchar(null, '10001');
    await user.click(screen.getByRole('button', { name: '만들기' }));

    expect(await screen.findByText('최대 10000', { exact: true })).toBeInTheDocument();
    await expectNoRequest(create.calls);
  });
});

/**
 * WD-99: 같은 이름 컬럼을 두 번 쓰는 흔한 실수를 화면이 먼저 한국어로 안내하고 요청 자체를 보내지 않아야 한다.
 * (예전엔 서버의 영어 원문 「Data integrity violation: duplicate entry」만 떴다.)
 */
describe('데이터셋 생성 — 필드 목록 이름 중복 (WD-99)', () => {
  const DUPLICATE_MESSAGE = '이미 있는 컬럼명입니다';

  it('같은 이름 컬럼 두 개는 뒤 칸에 안내가 뜨고 요청을 보내지 않으며, 고치면 생성 요청을 보낸다', async () => {
    const create = captureRequests('post', '/datasets', () => HttpResponse.json({ id: 99 }));
    const { user } = renderScreen(<DatasetCreatePage />, { path: '/data/datasets/new', handlers: [create.handler, ...readHandlers] });
    await user.type(await screen.findByLabelText(/데이터셋 이름/), '중복 컬럼');
    await user.type(screen.getByLabelText(/테이블명/), 'dup_columns');
    await user.click(screen.getByRole('button', { name: '컬럼 추가' }));
    const columnInputs = screen.getAllByPlaceholderText('예: user_id');
    await user.type(columnInputs[0], 'code');
    await user.type(columnInputs[1], 'code');

    await user.click(screen.getByRole('button', { name: '만들기' }));

    // 안내는 뒤에 나온(두 번째) 칸 하나에만 뜨고, 요청은 나가지 않는다.
    expect(await screen.findAllByText(DUPLICATE_MESSAGE)).toHaveLength(1);
    expect(within(columnInputs[1].parentElement as HTMLElement).getByText(DUPLICATE_MESSAGE)).toBeInTheDocument();
    await expectNoRequest(create.calls);

    // 이름을 고치면 안내 없이 생성 요청을 보낸다(대조군 — 중복 검사가 과하게 막지 않음).
    await user.clear(columnInputs[1]);
    await user.type(columnInputs[1], 'name');
    await user.click(screen.getByRole('button', { name: '만들기' }));

    await waitFor(() => expect(create.calls).toHaveLength(1));
    expect(create.calls[0].body).toMatchObject({
      columns: [expect.objectContaining({ columnName: 'code' }), expect.objectContaining({ columnName: 'name' })],
    });
    expect(screen.queryByText(DUPLICATE_MESSAGE)).not.toBeInTheDocument();
  });
});

describe('데이터셋 생성 — 데이터 타입 라벨 (WD-398)', () => {
  it('「데이터 타입」 라벨이 타입 선택 상자와 이어져 라벨 이름으로 읽힌다', async () => {
    const { user } = renderScreen(<DatasetCreatePage />, { path: '/data/datasets/new', handlers: readHandlers });

    const typeBox = await screen.findByRole('combobox', { name: '데이터 타입' });
    expect(screen.getAllByRole('combobox', { name: '데이터 타입' })).toHaveLength(1);
    expect(typeBox).toHaveTextContent('텍스트');
    // 라벨을 누르면 이어진 상자가 눌려 타입 목록이 열린다(라벨 연결)
    await user.click(screen.getByText('데이터 타입', { selector: 'label span' }));
    expect(await screen.findByRole('listbox')).toBeInTheDocument();
    expect(screen.getByRole('option', { name: '텍스트' })).toBeInTheDocument();
  });
});

/* ------------------------------------------------------------------------------------------------
 * 아래는 WD-1436 에서 E2E(dataset-create·dataset-create-extended·dataset-create-document·dataset-name-blank·dataset-name-length)를
 * 옮긴 묶음이다. 위 묶음이 쓰는 readHandlers 와 달리 카테고리·권한 같은 기본 조회를 dataBaseHandlers 로 채운다.
 * ---------------------------------------------------------------------------------------------- */

/** 이탈 가드 시험용 「사이드바」 — 실제 앱 셸 대신 화면 옆에 `<a>` 링크 하나를 둔다(가드는 document click 캡처로 링크를 가로챈다) */
function CreateWithNav() {
  return (
    <>
      <nav aria-label="사이드바">
        <Link to="/">홈</Link>
      </nav>
      <DatasetCreatePage />
    </>
  );
}

/** 이름·테이블명 중복 검사가 읽는 목록 조회 — 겹치는 항목 없음 */
const emptyListHandler = http.get(`${API}/datasets`, () => HttpResponse.json(createPageResponse([])));

/** 만들기 화면을 올린다 — 시험 핸들러 → 빈 목록 → 기본 조회 순으로 본다 */
/**
 * @param opts.route 주면 그 경로를 벗어날 때 화면이 실제로 사라진다 — 안 주면 주소가 바뀌어도 화면이 그대로 남는다
 *   (이동한 뒤의 화면을 그릴 필요가 없는 시험은 주소만 본다)
 */
function renderCreate(opts: { path?: string; route?: string; handlers?: RequestHandler[] } = {}) {
  const { path = '/data/datasets/new', route, handlers = [] } = opts;
  return renderScreen(<CreateWithNav />, { path, route: route === undefined ? undefined : route, handlers: [...handlers, emptyListHandler, ...dataBaseHandlers()] });
}

type CreateView = ReturnType<typeof renderCreate>;

/** 이름·테이블명·첫 컬럼명을 채운다(컬럼은 하나만 있는 초기 화면 기준) */
async function fillRequired(user: CreateView['user'], name: string, tableName: string, column = 'col_name') {
  await fill(user, await screen.findByLabelText(/데이터셋 이름/), name);
  await fill(user, screen.getByLabelText(/테이블명/), tableName);
  await fill(user, screen.getByPlaceholderText('예: user_id'), column);
}

/** 만들기 버튼을 누른다 */
async function submit(user: CreateView['user']) {
  await user.click(screen.getByRole('button', { name: '만들기' }));
}

/**
 * 디바운스(400ms)된 중복 검사 조회가 해당 검색어로 나가고 응답까지 끝날 때까지 기다린다.
 * 왜: 「사용 가능」 안내가 안 뜬다는 부재 단언은 고정 시간이 아니라 이 조건 뒤에 해야 거짓으로 통과하지 않는다.
 */
async function waitSearchSettled(view: CreateView, list: { calls: { url: URL }[] }, term: string) {
  await waitFor(() => expect(list.calls.some((c) => c.url.searchParams.get('search') === term)).toBe(true));
  await expectQueriesSettled(view.queryClient);
}

/** 취소 가능한 beforeunload 이벤트를 직접 발생시켜, 가드가 preventDefault 했는지(=브라우저 확인창 대상인지) 돌려준다 */
function beforeUnloadPrevented(): boolean {
  const ev = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(ev);
  return ev.defaultPrevented;
}

/** 사이드바의 「홈」 링크를 누른다 — 이탈 가드는 document click 캡처로 `<a>` 클릭을 가로챈다 */
async function clickSidebarHome(user: CreateView['user']) {
  await user.click(within(screen.getByRole('navigation', { name: '사이드바' })).getByRole('link', { name: '홈' }));
}

/** 이탈 확인창(alertdialog) 안의 버튼 — 페이지 자체의 「취소」 버튼과 헷갈리지 않게 확인창으로 좁힌다 */
async function dialogButton(name: '취소' | '이탈') {
  return within(await screen.findByRole('alertdialog')).getByRole('button', { name });
}

const GUARD_MESSAGE = '저장하지 않은 변경사항이 있습니다. 이탈하시겠습니까?';

/** 생성 요청의 응답을 시험이 풀어줄 때까지 붙잡는다 — release(status, json) 이 붙잡힌 모든 요청에 같은 응답을 준다 */
function holdCreate() {
  const gate = createGate();
  let outcome: { status: number; json: Record<string, unknown> } = { status: 201, json: {} };
  const cap = captureRequests('post', '/datasets', async () => {
    await gate.promise;
    return HttpResponse.json(outcome.json, { status: outcome.status });
  });
  return {
    ...cap,
    release: (status: number, json: Record<string, unknown>) => {
      outcome = { status, json };
      gate.release();
    },
  };
}

/** 첫 컬럼의 「데이터 타입」 상자에서 타입을 고른다 */
async function chooseColumnType(user: CreateView['user'], optionName: string) {
  await chooseOption(user, screen.getByRole('combobox', { name: '데이터 타입' }), optionName);
}

/** VARCHAR 전용 「최대 길이」 입력 칸(VARCHAR 가 아니면 없다) */
const maxLengthInput = () => screen.queryByRole('spinbutton', { name: '최대 길이' }) as HTMLInputElement | null;

describe('데이터셋 만들기 — 화면 구성·검증·이동', () => {
  it('폼이 렌더링된다 — 제목·입력 칸·버튼·섹션 머리글', async () => {
    renderCreate();
    expect(await screen.findByRole('heading', { name: '새 데이터셋' })).toBeInTheDocument();
    expect(screen.getByLabelText(/데이터셋 이름/)).toBeInTheDocument();
    expect(screen.getByLabelText(/테이블명/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '만들기' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '취소' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: '기본 정보' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: '컬럼 정의' })).toBeInTheDocument();
  });

  it('컬럼 정의 아래 컬럼 머리글은 h3 로 위계가 이어진다 (WD-1259)', async () => {
    const { user } = renderCreate();
    await screen.findByRole('heading', { name: '새 데이터셋' });
    const texts = (level: number) => screen.queryAllByRole('heading', { level }).map((h) => h.textContent);
    expect(texts(2)).toEqual(['기본 정보', '컬럼 정의']);
    expect(texts(3)).toEqual(['컬럼 1']);

    await user.click(screen.getByRole('button', { name: '컬럼 추가' }));
    expect(texts(3)).toEqual(['컬럼 1', '컬럼 2']);
    // 페이지 전체에 h4 는 남지 않는다(h2 → h4 로 단계가 건너뛰던 회귀 방지)
    expect(texts(4)).toEqual([]);
  });

  it('필수 필드 없이 제출하면 인라인 유효성 에러만 보이고 토스트는 뜨지 않으며 요청도 없다 (#69)', async () => {
    const create = captureRequests('post', '/datasets');
    const { user } = renderCreate({ handlers: [create.handler] });
    await screen.findByRole('heading', { name: '새 데이터셋' });
    await submit(user);

    expect(await screen.findByText('데이터셋 이름을 입력하세요')).toBeInTheDocument();
    expect(screen.getByText('테이블명을 입력하세요')).toBeInTheDocument();
    expect(screen.getByText('컬럼명을 입력하세요')).toBeInTheDocument();
    // 중복 토스트는 없다(인라인 에러로 충분 — #69 회귀 방지)
    expect(screen.queryByText('입력값을 확인해주세요. 필수 항목이 누락되었거나 형식이 올바르지 않습니다.')).not.toBeInTheDocument();
    await expectNoRequest(create.calls);
  });

  it('취소 버튼을 누르면 목록 페이지로 이동한다', async () => {
    const { user, location } = renderCreate();
    await screen.findByRole('heading', { name: '새 데이터셋' });
    await user.click(screen.getByRole('button', { name: '취소' }));
    await waitFor(() => expect(location()).toBe('/data/datasets'));
  });

  it('서버 409(중복)는 사유를 토스트와 폼 안(role=alert)에 모두 보인다', async () => {
    const { user } = renderCreate({
      handlers: [
        http.post(`${API}/datasets`, () =>
          HttpResponse.json({ status: 409, message: '이미 존재하는 테이블명입니다.' }, { status: 409 }),
        ),
      ],
    });
    await fillRequired(user, '테스트 데이터셋', 'test_dataset');
    await submit(user);

    // 토스트(문구만 든 요소)와 폼 안 안내(앞에 「데이터셋 생성에 실패했습니다.」가 붙은 요소)가 따로 있다 (WD-1491)
    expect(await screen.findByText('이미 존재하는 테이블명입니다.')).toBeInTheDocument();
    expect(await screen.findByRole('alert')).toHaveTextContent('이미 존재하는 테이블명입니다.');
  });

  it('서버 500 은 서버 사유를 토스트로 보인다', async () => {
    const { user } = renderCreate({
      handlers: [
        http.post(`${API}/datasets`, () => HttpResponse.json({ message: '서버 내부 오류가 발생했습니다.' }, { status: 500 })),
      ],
    });
    await fillRequired(user, '에러 데이터셋', 'error_dataset', 'id');
    await submit(user);
    expect(await screen.findByText('서버 내부 오류가 발생했습니다.')).toBeInTheDocument();
  });

  it('정상 입력은 payload(이름·테이블명·유형·컬럼)로 전달되고 생성된 데이터셋 상세로 이동한다', async () => {
    const create = captureRequests('post', '/datasets', () => HttpResponse.json({ id: 99, name: '신규 데이터셋' }));
    const { user, location } = renderCreate({ handlers: [create.handler] });
    await fillRequired(user, '신규 데이터셋', 'new_dataset');
    await submit(user);

    await waitFor(() => expect(create.calls).toHaveLength(1));
    expect(create.calls[0].body).toMatchObject({
      name: '신규 데이터셋',
      tableName: 'new_dataset',
      storageType: 'TABLE',
      originType: 'SOURCE',
      columns: [expect.objectContaining({ columnName: 'col_name' })],
    });
    await waitFor(() => expect(location()).toBe('/data/datasets/99'));
    // 이동 뒤 화면을 따로 그리지 않는 렌더(route 없음)라 만들기 화면이 그대로 마운트돼 있다 — 기다릴 새 화면이 없으므로 바로 본다 (WD-1663)
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    // 저장한 값으로 폼이 초기화돼 생성 화면의 가드가 남아 있지 않다(화면은 아직 마운트된 채다)
    expect(beforeUnloadPrevented()).toBe(false);
  });

  it('URL 의 originType=TEMP 는 무시하고 SOURCE 로 생성 요청한다 (TEMP 는 파이프라인 전용)', async () => {
    const create = captureRequests('post', '/datasets', () => HttpResponse.json({ id: 99, name: '신규 데이터셋' }));
    const { user } = renderCreate({ path: '/data/datasets/new?storageType=TABLE&originType=TEMP', handlers: [create.handler] });
    await fillRequired(user, '신규 데이터셋', 'new_dataset');
    await submit(user);

    await waitFor(() => expect(create.calls).toHaveLength(1));
    expect(create.calls[0].body).toMatchObject({ originType: 'SOURCE' });
    expect(create.calls[0].body).not.toHaveProperty('sourcePipelineStepId');
  });

  it('테이블명에 대문자를 넣고 제출하면 형식 오류가 보이고 요청하지 않는다', async () => {
    const create = captureRequests('post', '/datasets');
    const { user } = renderCreate({ handlers: [create.handler] });
    await fillRequired(user, '테스트', 'InvalidName', 'col1');
    await submit(user);
    expect(await screen.findByText(/영문 소문자, 숫자, 밑줄만 사용 가능합니다/)).toBeInTheDocument();
    await expectNoRequest(create.calls);
  });

  it('제출 전 입력 중에도 형식에 안 맞는 테이블명에는 「사용 가능」 안내가 뜨지 않고, 형식이 맞으면 뜬다 (#644)', async () => {
    const list = captureRequests('get', '/datasets', () => HttpResponse.json(createPageResponse([])));
    const view = renderCreate({ handlers: [list.handler] });
    const tableName = await screen.findByLabelText(/테이블명/);

    await fill(view.user, tableName, '1invalid-table name!');
    await waitSearchSettled(view, list, '1invalid-table name!');
    // 중복 검사가 끝난 뒤에도 형식 오류라 「사용 가능」이 없어야 한다
    expect(screen.queryByText('사용 가능한 테이블명입니다.')).not.toBeInTheDocument();

    // 정상 케이스 대조 — 형식이 맞으면 같은 경로로 안내가 뜬다
    await fill(view.user, tableName, 'valid_table_name');
    expect(await screen.findByText('사용 가능한 테이블명입니다.')).toBeInTheDocument();
  });

  it('컬럼 삭제 버튼은 「컬럼 N 삭제」 이름을 갖고, 컬럼이 하나면 비활성이다 (WD-512)', async () => {
    const { user } = renderCreate();
    // 컬럼이 하나뿐이면 삭제할 수 없다
    expect(await screen.findByRole('button', { name: '컬럼 1 삭제' })).toBeDisabled();

    await user.click(screen.getByRole('button', { name: '컬럼 추가' }));
    expect(screen.getByRole('heading', { name: '컬럼 2', level: 3 })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '컬럼 2 삭제' })).toBeEnabled();
    expect(screen.getByRole('button', { name: '컬럼 1 삭제' })).toBeEnabled();

    // 첫 컬럼을 지우면 카드가 하나만 남고, 남은 컬럼의 삭제 버튼은 다시 비활성이다
    await user.click(screen.getByRole('button', { name: '컬럼 1 삭제' }));
    expect(screen.getAllByRole('heading', { name: /^컬럼 \d+$/ })).toHaveLength(1);
    expect(screen.queryByRole('button', { name: '컬럼 2 삭제' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '컬럼 1 삭제' })).toBeDisabled();
  });

  // WD-2103 — 누른 삭제 버튼이 사라져 초점이 body 로 떨어지면 키보드 사용자가 그 자리에서 이어 고칠 수 없다.
  // 같은 순번을 이어받은 컬럼(마지막을 지웠으면 앞 컬럼)의 컬럼명 칸으로 가고, 지운 컬럼의 값이 섞이지 않는지 본다.
  it.each([
    { remove: 1, focused: 1, value: 'b_col' }, // 첫 컬럼 → 이어받은 컬럼
    { remove: 2, focused: 2, value: 'c_col' }, // 가운데 → 이어받은 컬럼
    { remove: 3, focused: 2, value: 'b_col' }, // 마지막 → 앞 컬럼
  ])('컬럼 $remove 을 키보드로 지우면 초점이 남은 컬럼 $focused 의 컬럼명 칸으로 간다 (WD-2103)', async ({ remove, focused, value }) => {
    const { user } = renderCreate();
    const add = await screen.findByRole('button', { name: '컬럼 추가' });
    await user.click(add);
    await user.click(add);
    for (const [index, column] of ['a_col', 'b_col', 'c_col'].entries()) {
      await fill(user, screen.getAllByLabelText(/컬럼명/)[index], column);
    }

    screen.getByRole('button', { name: `컬럼 ${remove} 삭제` }).focus();
    await user.keyboard('{Enter}');

    const names = screen.getAllByLabelText(/컬럼명/);
    expect(names).toHaveLength(2);
    expect(names[focused - 1]).toHaveFocus();
    expect(names[focused - 1]).toHaveValue(value);
  });
});

/** WD-754 — 중복 검사는 임시(TEMP) 데이터셋과 겹치는 이름도 알려야 해서 includeTemp=true 로 조회한다. */
describe('데이터셋 만들기 — 임시 데이터셋과의 이름 중복 (WD-754)', () => {
  it('임시 데이터셋과 같은 이름·테이블명이면 includeTemp=true 로 찾아 「이미 사용 중」을 알린다', async () => {
    const temp = createDataset({ id: 77, name: '임시 정제 결과', tableName: 'tmp_clean_result', originType: 'TEMP' });
    // 서버 계약대로 includeTemp=true 일 때만 TEMP 를 돌려준다
    const list = captureRequests('get', '/datasets', (call) =>
      HttpResponse.json(createPageResponse(call.url.searchParams.get('includeTemp') === 'true' ? [temp] : [])),
    );
    const { user } = renderCreate({ handlers: [list.handler] });
    await fill(user, await screen.findByLabelText(/데이터셋 이름/), '임시 정제 결과');
    await fill(user, screen.getByLabelText(/테이블명/), 'tmp_clean_result');

    expect(await screen.findByText('이미 사용 중인 이름입니다.')).toBeInTheDocument();
    expect(await screen.findByText('이미 사용 중인 테이블명입니다.')).toBeInTheDocument();
    // 두 중복 검색 모두 includeTemp=true 를 실었다
    const nameReq = list.calls.find((c) => c.url.searchParams.get('search') === '임시 정제 결과');
    const tableReq = list.calls.find((c) => c.url.searchParams.get('search') === 'tmp_clean_result');
    expect(nameReq?.url.searchParams.get('includeTemp')).toBe('true');
    expect(tableReq?.url.searchParams.get('includeTemp')).toBe('true');
  });
});

describe('데이터셋 만들기 — 카테고리 선택', () => {
  it('카테고리 드롭다운에 목록이 렌더링된다 (WD-1256)', async () => {
    const { user } = renderCreate();
    await user.click(await screen.findByRole('combobox', { name: '카테고리' }));

    expect(await screen.findByRole('dialog', { name: '카테고리 검색' })).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: '카테고리 검색' })).toBeInTheDocument();
    expect(await screen.findByRole('option', { name: '소방 데이터' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: '통계 데이터' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: '기타' })).toBeInTheDocument();
  });

  it('카테고리를 고르면 POST payload 에 categoryId 가 포함된다', async () => {
    const create = captureRequests('post', '/datasets', () => HttpResponse.json({ id: 99 }));
    const { user } = renderCreate({ handlers: [create.handler] });
    await fillRequired(user, '소방 카테고리 데이터셋', 'fire_cat_dataset', 'id');
    await user.click(screen.getByRole('combobox', { name: '카테고리' }));
    await user.click(await screen.findByRole('option', { name: '소방 데이터' }));
    await submit(user);

    await waitFor(() => expect(create.calls).toHaveLength(1));
    expect((create.calls[0].body as { categoryId?: number }).categoryId).toBe(1);
  });

  it('「선택 안 함」을 고르면 payload 에 categoryId 가 빠진다', async () => {
    const create = captureRequests('post', '/datasets', () => HttpResponse.json({ id: 99 }));
    const { user } = renderCreate({ handlers: [create.handler] });
    await fillRequired(user, '카테고리 없는 데이터셋', 'no_cat_dataset', 'id');
    await user.click(screen.getByRole('combobox', { name: '카테고리' }));
    await user.click(await screen.findByRole('option', { name: '선택 안 함' }));
    await submit(user);

    await waitFor(() => expect(create.calls).toHaveLength(1));
    // categoryId 가 undefined → JSON 직렬화 때 누락된다
    expect(create.calls[0].body).not.toHaveProperty('categoryId');
  });
});

describe('데이터셋 만들기 — 유형(URL 쿼리)', () => {
  it('파생 유형으로 들어오면 「테이블」·「파생」 배지가 보이고 payload originType 이 DERIVED 이다', async () => {
    const create = captureRequests('post', '/datasets', () => HttpResponse.json({ id: 99 }));
    const { user } = renderCreate({ path: '/data/datasets/new?storageType=TABLE&originType=DERIVED', handlers: [create.handler] });
    await screen.findByRole('heading', { name: '새 데이터셋' });
    // 유형은 URL 에서 읽어 「저장 방식」·「출처」 분할 버튼에 선택돼 보인다 (WD-1580)
    expect(within(screen.getByRole('radiogroup', { name: '저장 방식' })).getByRole('radio', { name: '테이블' })).toHaveAttribute('aria-checked', 'true');
    expect(within(screen.getByRole('radiogroup', { name: '출처' })).getByRole('radio', { name: '파생' })).toHaveAttribute('aria-checked', 'true');

    await fillRequired(user, '파생 데이터셋', 'derived_dataset', 'id');
    await submit(user);
    await waitFor(() => expect(create.calls).toHaveLength(1));
    expect(create.calls[0].body).toMatchObject({ storageType: 'TABLE', originType: 'DERIVED' });
  });

  it('문서 유형은 컬럼 정의·테이블명 칸이 없고, 이름만 넣어 columns 빈 배열·자동 테이블명(doc_숫자)으로 만든다', async () => {
    const create = captureRequests('post', '/datasets', () => HttpResponse.json({ id: 10, name: '문서 데이터셋' }));
    const { user, location } = renderCreate({
      path: '/data/datasets/new?storageType=DOCUMENT&originType=SOURCE',
      handlers: [create.handler],
    });
    await fill(user, await screen.findByLabelText(/데이터셋 이름/), '문서 데이터셋');

    // 컬럼 정의 카드·테이블명 입력은 숨겨진다(테이블명은 자동 생성)
    expect(screen.queryByRole('heading', { name: '컬럼 정의' })).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/테이블명/)).not.toBeInTheDocument();
    expect(within(screen.getByRole('radiogroup', { name: '저장 방식' })).getByRole('radio', { name: '문서' })).toHaveAttribute('aria-checked', 'true');

    await submit(user);
    await waitFor(() => expect(create.calls).toHaveLength(1));
    expect(create.calls[0].body).toMatchObject({ name: '문서 데이터셋', storageType: 'DOCUMENT', originType: 'SOURCE', columns: [] });
    // 백엔드 식별자 규칙([a-z][a-z0-9_]*)을 만족하는 doc_<timestamp>
    expect((create.calls[0].body as { tableName: string }).tableName).toMatch(/^doc_\d+$/);
    await waitFor(() => expect(location()).toBe('/data/datasets/10'));
  });
});

/** #199 — GEOMETRY 컬럼에 기본 키를 두면 잘못된 B-tree UNIQUE INDEX 가 생기므로 화면이 막는다. */
describe('데이터셋 만들기 — GEOMETRY 타입 기본 키 비활성화 (#199)', () => {
  const typeBox = () => screen.getByRole('combobox', { name: '데이터 타입' });
  const pk = () => screen.getByRole('checkbox', { name: '기본 키' });

  it('GEOMETRY 타입을 고르면 기본 키 체크박스가 비활성화된다', async () => {
    const { user } = renderCreate();
    await screen.findByRole('heading', { name: '새 데이터셋' });
    await chooseOption(user, typeBox(), '지오메트리(좌표)');
    expect(pk()).toBeDisabled();
  });

  it('기존에 체크한 기본 키는 GEOMETRY 로 바꾸면 자동 해제된다', async () => {
    const { user } = renderCreate();
    await screen.findByRole('heading', { name: '새 데이터셋' });
    await user.click(pk());
    expect(pk()).toBeChecked();

    await chooseOption(user, typeBox(), '지오메트리(좌표)');
    expect(pk()).not.toBeChecked();
    expect(pk()).toBeDisabled();
  });

  it('GEOMETRY 컬럼으로 만들면 isPrimaryKey 가 false 로 전달된다', async () => {
    const create = captureRequests('post', '/datasets', () => HttpResponse.json({ id: 99 }));
    const { user } = renderCreate({ handlers: [create.handler] });
    await fillRequired(user, '지오 데이터셋', 'geo_dataset', 'location');
    await chooseOption(user, typeBox(), '지오메트리(좌표)');
    await submit(user);

    await waitFor(() => expect(create.calls).toHaveLength(1));
    const columns = (create.calls[0].body as { columns: Record<string, unknown>[] }).columns;
    expect(columns[0]).toMatchObject({ columnName: 'location', dataType: 'GEOMETRY', isPrimaryKey: false });
  });
});

/** WD-95 — PG 는 식별자를 63바이트에서 자르므로 테이블명은 56자, 컬럼명은 63자까지만 허용하고 넘으면 제출 단계에서 막는다. */
describe('데이터셋 만들기 — 테이블명·컬럼명 길이 상한 (WD-95)', () => {
  /** prefix 뒤를 'x' 로 채워 정확히 length 자인 이름을 만든다 */
  const nameOf = (prefix: string, length: number) => prefix + 'x'.repeat(length - prefix.length);

  it('57자 테이블명은 메시지가 보이고 「사용 가능」도 없으며 생성 요청을 보내지 않는다', async () => {
    const create = captureRequests('post', '/datasets', () => HttpResponse.json({ id: 99 }));
    const list = captureRequests('get', '/datasets', () => HttpResponse.json(createPageResponse([])));
    const view = renderCreate({ handlers: [create.handler, list.handler] });
    const long = nameOf('long_', 57);
    await fillRequired(view.user, '긴 테이블명', long, 'col1');

    // 입력 중(제출 전) 「사용 가능」이 뜨면 제출 오류와 어긋난다(#644 와 같은 유형) — 조회가 끝난 뒤에도 없어야 한다
    await waitSearchSettled(view, list, long);
    expect(screen.queryByText('사용 가능한 테이블명입니다.')).not.toBeInTheDocument();

    // 폼이 onSubmit 모드라 제출해야 zod 메시지가 나타난다
    await submit(view.user);
    expect(await screen.findByText('테이블명은 56자 이하여야 합니다')).toBeInTheDocument();
    await expectNoRequest(create.calls);
  });

  it('56자 테이블명과 63자 컬럼명은 통과해 생성 요청을 그대로 보낸다', async () => {
    const create = captureRequests('post', '/datasets', () => HttpResponse.json({ id: 99 }));
    const { user } = renderCreate({ handlers: [create.handler] });
    const tableName = nameOf('ok_', 56);
    const columnName = nameOf('c_', 63);
    await fillRequired(user, '경계 테이블명', tableName, columnName);

    // 경계값에서는 입력 중 「사용 가능」이 정상으로 떠야 한다(길이 검사가 과하게 막지 않음)
    expect(await screen.findByText('사용 가능한 테이블명입니다.')).toBeInTheDocument();
    await submit(user);

    await waitFor(() => expect(create.calls).toHaveLength(1));
    expect(create.calls[0].body).toMatchObject({ tableName, columns: [expect.objectContaining({ columnName })] });
    expect(screen.queryByText('테이블명은 56자 이하여야 합니다')).not.toBeInTheDocument();
    expect(screen.queryByText('컬럼명은 63자 이하여야 합니다')).not.toBeInTheDocument();
  });

  it('64자 컬럼명은 메시지가 보이고 생성 요청을 보내지 않는다', async () => {
    const create = captureRequests('post', '/datasets', () => HttpResponse.json({ id: 99 }));
    const { user } = renderCreate({ handlers: [create.handler] });
    await fillRequired(user, '긴 컬럼명', 'short_table', nameOf('c_', 64));
    await submit(user);

    expect(await screen.findByText('컬럼명은 63자 이하여야 합니다')).toBeInTheDocument();
    await expectNoRequest(create.calls);
  });
});

/** WD-502 — 공백만 넣은 이름이 클라이언트 검증을 통과해 서버 @NotBlank 400 의 영어 토스트로 이어지던 결함의 회귀 방지. */
describe('데이터셋 만들기 — 이름 공백 검증 (WD-502)', () => {
  // (WD-2067) 보이지 않는 글자(U+200B)만인 이름도 공백과 같이 막는다
  it.each([
    { title: '공백만', value: '   ' },
    { title: '보이지 않는 글자만', value: '\u200B' },
  ])('$title 넣은 이름은 한국어 안내를 보이고 영어 서버 메시지 없이 생성 요청을 보내지 않는다', async ({ value }) => {
    const create = captureRequests('post', '/datasets', () => HttpResponse.json({}, { status: 400 }));
    const { user } = renderCreate({ handlers: [create.handler] });
    await fillRequired(user, value, 'tbl_qa3_space', 'c1');
    await submit(user);

    expect(await screen.findByText('데이터셋 이름을 입력하세요')).toBeInTheDocument();
    expect(screen.queryByText('must not be blank')).not.toBeInTheDocument();
    await expectNoRequest(create.calls);
  });

  it('이름 앞뒤 공백은 잘라서 보낸다', async () => {
    const create = captureRequests('post', '/datasets', () => HttpResponse.json({ id: 99 }, { status: 201 }));
    const { user } = renderCreate({ handlers: [create.handler] });
    await fillRequired(user, '  매출 데이터  ', 'sales_data', 'c1');
    await submit(user);

    await waitFor(() => expect(create.calls).toHaveLength(1));
    expect(create.calls[0].body).toMatchObject({ name: '매출 데이터', tableName: 'sales_data' });
  });
});

/**
 * WD-577·WD-642·WD-662 — 미저장 입력 이탈 가드. 사이드바 링크·취소 버튼·beforeunload 가 입력(컬럼 추가·카테고리·NULL 허용 포함)을 dirty 로 보고
 * 확인창을 띄우는지, 요청 중·확인창이 열린 동안의 응답이 이동한 화면을 건드리지 않는지, VARCHAR 길이 기억이 맞는지 본다.
 * 사이드바는 화면 옆에 둔 링크 하나로 흉내 낸다. 브라우저 뒤로가기·라우트 청크 로딩 틈은 E2E 에 남겼다(dataset-create-unsaved-guard.spec.ts).
 */
describe('데이터셋 만들기 — 미저장 입력 이탈 가드 (WD-577)', () => {
  it('이름을 입력한 뒤 사이드바 링크를 누르면 확인창이 뜨고, 취소하면 페이지에 남아 입력이 보존된다', async () => {
    const { user, location } = renderCreate();
    await fill(user, await screen.findByLabelText(/데이터셋 이름/), '작성 중 데이터셋');
    await fill(user, screen.getByLabelText(/테이블명/), 'draft_table');

    await clickSidebarHome(user);
    // 확인창이 뜨고 주소는 그대로다
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    expect(screen.getByText(GUARD_MESSAGE)).toBeInTheDocument();
    expect(location()).toBe('/data/datasets/new');

    // 취소 → 페이지에 남고 입력값이 보존된다
    await user.click(await dialogButton('취소'));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(location()).toBe('/data/datasets/new');
    // 주소가 그대로인 자리 — 화면 단언이 렌더 뒤에 읽히도록 기다려 읽는다 (WD-1663)
    await waitFor(() => expect(screen.getByLabelText(/데이터셋 이름/)).toHaveValue('작성 중 데이터셋'));
    await waitFor(() => expect(screen.getByLabelText(/테이블명/)).toHaveValue('draft_table'));
  });

  it('이탈을 확정하면 사이드바 링크 대상으로 이동한다', async () => {
    const { user, location } = renderCreate({ route: '/data/datasets/new' });
    await fill(user, await screen.findByLabelText(/데이터셋 이름/), '작성 중 데이터셋');

    await clickSidebarHome(user);
    await user.click(await dialogButton('이탈'));
    await waitFor(() => expect(location()).toBe('/'));
  });

  it('컬럼만 추가해도 dirty 로 보고 확인창을 띄운다', async () => {
    const { user, location } = renderCreate();
    await user.click(await screen.findByRole('button', { name: '컬럼 추가' }));

    await clickSidebarHome(user);
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    expect(location()).toBe('/data/datasets/new');
  });

  it('쿼리 파라미터로만 연 빈 폼은 확인창 없이 바로 이동하고 beforeunload 도 막지 않는다', async () => {
    const { user, location } = renderCreate({
      path: '/data/datasets/new?storageType=TABLE&originType=SOURCE',
      route: '/data/datasets/new',
    });
    await screen.findByRole('heading', { name: '새 데이터셋' });
    expect(beforeUnloadPrevented()).toBe(false);

    await clickSidebarHome(user);
    await waitFor(() => expect(location()).toBe('/'));
    // location() 은 렌더 전에 바뀐다(WD-1659) — 만들기 화면(route '/data/datasets/new')이 사라질 때까지 기다린 뒤 부재를 본다 (WD-1663)
    await waitFor(() => expect(screen.queryByRole('heading', { name: '새 데이터셋' })).not.toBeInTheDocument());
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('파일 유형 생성 화면도 이름 입력 후 이탈하면 확인창이 뜨고, 자동 생성 테이블명만으로는 dirty 가 아니다', async () => {
    const { user, location } = renderCreate({ path: '/data/datasets/new?storageType=FILE&originType=SOURCE' });
    const name = await screen.findByLabelText(/데이터셋 이름/);
    // 자동 생성 tableName 기본값만으로는 dirty 가 아니다
    expect(beforeUnloadPrevented()).toBe(false);

    await fill(user, name, '파일 데이터셋');
    await clickSidebarHome(user);
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    expect(location()).toBe('/data/datasets/new?storageType=FILE&originType=SOURCE');
  });

  it('입력 후 페이지 「취소」 버튼을 누르면 확인창이 뜨고, 이탈하면 목록으로 간다', async () => {
    const { user, location } = renderCreate();
    await fill(user, await screen.findByLabelText(/데이터셋 이름/), '작성 중 데이터셋');

    await user.click(screen.getByRole('button', { name: '취소' }));
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    expect(screen.getByText(GUARD_MESSAGE)).toBeInTheDocument();
    expect(location()).toBe('/data/datasets/new');

    await user.click(await dialogButton('이탈'));
    await waitFor(() => expect(location()).toBe('/data/datasets'));
  });

  it('입력이 있으면 beforeunload(새로고침·탭 닫기)를 막는다', async () => {
    const { user } = renderCreate();
    await fill(user, await screen.findByLabelText(/데이터셋 이름/), '작성 중 데이터셋');
    expect(beforeUnloadPrevented()).toBe(true);
  });

  it('컬럼의 NULL 허용 체크박스만 바꿔도 확인창을 띄운다', async () => {
    const { user, location } = renderCreate();
    // 기본값 true → 클릭으로 false (setValue 에 shouldDirty 가 없으면 dirty 로 잡히지 않던 경로)
    const nullable = await screen.findByRole('checkbox', { name: 'NULL 허용' });
    await user.click(nullable);
    expect(nullable).not.toBeChecked();

    await clickSidebarHome(user);
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    expect(location()).toBe('/data/datasets/new');
  });

  it('카테고리만 골라도 확인창을 띄운다', async () => {
    const { user, location } = renderCreate();
    await user.click(await screen.findByRole('combobox', { name: '카테고리' }));
    await user.click(await screen.findByRole('option', { name: '소방 데이터' }));

    await clickSidebarHome(user);
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    expect(location()).toBe('/data/datasets/new');
  });

  it('타입을 VARCHAR 로 바꿨다가 텍스트로 되돌리면 깨끗한 폼으로 보고 확인창 없이 이동한다', async () => {
    const { user, location } = renderCreate({ route: '/data/datasets/new' });
    await screen.findByRole('heading', { name: '새 데이터셋' });
    await chooseColumnType(user, '문자열(크기지정)');
    // VARCHAR 전용 최대 길이 입력이 마운트(등록)된 것을 확인한다
    expect(maxLengthInput()).toBeInTheDocument();

    await chooseColumnType(user, '텍스트');
    expect(maxLengthInput()).not.toBeInTheDocument();

    // 숨겨진 maxLength 값이 남지 않아 원상태와 같다 → 가드가 꺼져 있다
    expect(beforeUnloadPrevented()).toBe(false);
    await clickSidebarHome(user);
    await waitFor(() => expect(location()).toBe('/'));
    // location() 은 렌더 전에 바뀐다(WD-1659) — 만들기 화면(route '/data/datasets/new')이 사라질 때까지 기다린 뒤 부재를 본다 (WD-1663)
    await waitFor(() => expect(screen.queryByRole('heading', { name: '새 데이터셋' })).not.toBeInTheDocument());
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });
});

/** WD-642·WD-662 — 요청이 진행 중이거나 확인창이 열린 동안 응답이 와도 사용자가 있는 화면을 건드리지 않는다. */
describe('데이터셋 만들기 — 요청 중 이탈·확인창과 응답 (WD-642·WD-662)', () => {
  it('확인창이 떠 있는 동안 생성이 성공하고 「취소」를 고르면 만든 데이터셋 상세로 간다', async () => {
    const hold = holdCreate();
    const { user, location } = renderCreate({ handlers: [hold.handler] });
    await fillRequired(user, '창 데이터셋', 'dialog_dataset');
    await submit(user);
    await waitFor(() => expect(hold.calls).toHaveLength(1));
    await clickSidebarHome(user);
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();

    hold.release(201, { id: 99, name: '창 데이터셋' });
    expect(await screen.findByText('데이터셋이 생성되었습니다.')).toBeInTheDocument();
    // 사용자가 고르기 전이므로 화면·확인창이 그대로다
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    expect(location()).toBe('/data/datasets/new');

    // 남기를 골랐는데 생성 화면에 그대로 두면 같은 입력으로 다시 만들게 되므로, 만든 데이터셋 상세로 보낸다
    await user.click(await dialogButton('취소'));
    await waitFor(() => expect(location()).toBe('/data/datasets/99'));
    expect(beforeUnloadPrevented()).toBe(false);
  });

  it('확인창이 떠 있는 동안 생성이 실패하면 오류를 알리고 확인창·입력이 남는다', async () => {
    const hold = holdCreate();
    const { user, location } = renderCreate({ handlers: [hold.handler] });
    await fillRequired(user, '실패 데이터셋', 'fail_dataset');
    await submit(user);
    await waitFor(() => expect(hold.calls).toHaveLength(1));
    await clickSidebarHome(user);
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();

    hold.release(500, { status: 500, message: '서버 내부 오류입니다.' });
    expect((await screen.findAllByText('서버 내부 오류입니다.')).length).toBeGreaterThan(0);
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();

    await user.click(await dialogButton('취소'));
    expect(location()).toBe('/data/datasets/new');
    await waitFor(() => expect(screen.getByLabelText(/데이터셋 이름/)).toHaveValue('실패 데이터셋'));
    expect(beforeUnloadPrevented()).toBe(true);
  });

  it('저장 중 Cmd/Ctrl+S 를 거듭 눌러도 생성 요청은 한 번만 간다', async () => {
    const hold = holdCreate();
    const { user, location } = renderCreate({ handlers: [hold.handler] });
    await fillRequired(user, '단축키 데이터셋', 'shortcut_dataset');
    await user.keyboard('{Control>}s{/Control}');
    await waitFor(() => expect(hold.calls).toHaveLength(1));
    // 요청이 붙잡힌 동안 거듭 누른다 — requestSubmit 은 비활성 버튼과 무관하게 submit 을 일으킨다
    await user.keyboard('{Control>}s{/Control}');
    await user.keyboard('{Control>}s{/Control}');
    expect(screen.getByRole('button', { name: '만드는 중...' })).toHaveAttribute('aria-disabled', 'true');
    // 거듭 누른 제출이 요청을 더 만들더라도 늦게 도착할 수 있어 기다린 뒤 세어 본다
    await expectNoRequest(() => hold.calls.slice(1));

    hold.release(201, { id: 99, name: '단축키 데이터셋' });
    await waitFor(() => expect(location()).toBe('/data/datasets/99'));
    expect(hold.calls).toHaveLength(1);
    expect(hold.calls[0].body).toMatchObject({ name: '단축키 데이터셋', tableName: 'shortcut_dataset' });
  });

  it('화면이 inert 로 가려져 있으면 Ctrl+S 로 저장하지 않고(브라우저 저장 창도 막고), 풀리면 다시 저장한다 (WD-1786)', async () => {
    const create = captureRequests('post', '/datasets', () => HttpResponse.json({ id: 99 }));
    const { user, container } = renderCreate({ handlers: [create.handler] });
    await fillRequired(user, '가려진 데이터셋', 'covered_dataset');
    // AI 전체 화면이 본문을 가린 상태를 흉내 낸다
    container.setAttribute('inert', '');
    const covered = new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true, cancelable: true });
    act(() => void window.dispatchEvent(covered));
    // 저장은 하지 않되 키는 가로챈다 — 화면 위에 모달이 뜬 때 브라우저의 「페이지 저장」 창이 뜨면 안 된다
    expect(covered.defaultPrevented).toBe(true);
    await expectNoRequest(create.calls);

    container.removeAttribute('inert');
    const shown = new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true, cancelable: true });
    act(() => void window.dispatchEvent(shown));
    expect(shown.defaultPrevented).toBe(true);
    await waitFor(() => expect(create.calls).toHaveLength(1));
  });

  it('생성 요청 중 이탈한 뒤 요청이 실패하면 어느 데이터셋이 저장되지 않았는지와 서버 사유를 함께 알린다', async () => {
    const hold = holdCreate();
    const { user, location } = renderCreate({ route: '/data/datasets/new', handlers: [hold.handler] });
    await fillRequired(user, '실패 데이터셋', 'fail_dataset');
    await submit(user);
    await waitFor(() => expect(hold.calls).toHaveLength(1));

    await clickSidebarHome(user);
    await user.click(await dialogButton('이탈'));
    await waitFor(() => expect(location()).toBe('/'));

    hold.release(500, { status: 500, message: '서버 내부 오류입니다.' });
    // 성공은 떠난 뒤에도 알리므로 실패도 알린다 — 다른 화면 위라 데이터셋 이름과 「저장되지 않음」을 함께 적는다.
    expect(
      await screen.findByText('데이터셋 「실패 데이터셋」 생성에 실패했습니다 — 저장되지 않았습니다. — 사유: 서버 내부 오류입니다.', { exact: true }),
    ).toBeInTheDocument();
    // 맥락 없는 서버 원문 토스트는 따로 띄우지 않고, 사용자가 간 화면에 그대로 둔다
    expect(screen.queryByText('서버 내부 오류입니다.', { exact: true })).not.toBeInTheDocument();
    expect(location()).toBe('/');
  });

  it('생성 요청 중 이탈한 뒤 사유 없는 오류로 실패하면 사유 없이 기존 문구만 알린다', async () => {
    const hold = holdCreate();
    const { user, location } = renderCreate({ route: '/data/datasets/new', handlers: [hold.handler] });
    await fillRequired(user, '무사유 데이터셋', 'noreason_dataset');
    await submit(user);
    await waitFor(() => expect(hold.calls).toHaveLength(1));

    await clickSidebarHome(user);
    await user.click(await dialogButton('이탈'));
    await waitFor(() => expect(location()).toBe('/'));

    // message·errors 가 없는 응답 — 빈 괄호나 「사유:」를 붙이지 않는다
    hold.release(500, { status: 500 });
    expect(
      await screen.findByText('데이터셋 「무사유 데이터셋」 생성에 실패했습니다 — 저장되지 않았습니다.', { exact: true }),
    ).toBeInTheDocument();
    expect(location()).toBe('/');
  });
});

/** WD-642·WD-662 — VARCHAR 를 벗어났다 돌아오면 넣었던 길이가 되살아나고, 벗어난 채 저장하면 숨은 길이를 보내지 않는다. */
describe('데이터셋 만들기 — VARCHAR 길이 기억 (WD-642·WD-662)', () => {
  const columnsOf = (call: { body: unknown }) => (call.body as { columns: Record<string, unknown>[] }).columns;

  it('길이를 넣고 다른 타입으로 갔다가 돌아오면 넣었던 길이가 그대로 있고 그 길이로 저장된다', async () => {
    const create = captureRequests('post', '/datasets', () => HttpResponse.json({ id: 99, name: '길이 데이터셋' }));
    const { user } = renderCreate({ handlers: [create.handler] });
    await fillRequired(user, '길이 데이터셋', 'len_dataset');
    await chooseColumnType(user, '문자열(크기지정)');
    await fill(user, maxLengthInput() as HTMLElement, '255');

    await chooseColumnType(user, '텍스트');
    expect(maxLengthInput()).not.toBeInTheDocument();
    await chooseColumnType(user, '문자열(크기지정)');
    // 다시 VARCHAR — 비워지지 않고 사용자가 넣었던 255 가 돌아온다
    expect(maxLengthInput()).toHaveValue(255);

    await submit(user);
    await waitFor(() => expect(create.calls).toHaveLength(1));
    expect(create.calls[0].body).toMatchObject({ columns: [{ columnName: 'col_name', dataType: 'VARCHAR', maxLength: 255 }] });
  });

  it('길이를 넣었다가 다른 타입으로 바꿔 저장하면 숨은 길이를 보내지 않는다', async () => {
    const create = captureRequests('post', '/datasets', () => HttpResponse.json({ id: 99, name: '텍스트 데이터셋' }));
    const { user } = renderCreate({ handlers: [create.handler] });
    await fillRequired(user, '텍스트 데이터셋', 'text_dataset');
    await chooseColumnType(user, '문자열(크기지정)');
    await fill(user, maxLengthInput() as HTMLElement, '255');
    await chooseColumnType(user, '텍스트');

    await submit(user);
    await waitFor(() => expect(create.calls).toHaveLength(1));
    const columns = columnsOf(create.calls[0]);
    expect(columns[0]).toMatchObject({ columnName: 'col_name', dataType: 'TEXT' });
    expect(columns[0].maxLength).toBeUndefined();
  });

  it('VARCHAR 아닌 타입끼리 거쳐(텍스트→정수) 돌아와도 넣었던 길이가 남는다', async () => {
    const create = captureRequests('post', '/datasets', () => HttpResponse.json({ id: 99, name: '거친 데이터셋' }));
    const { user } = renderCreate({ handlers: [create.handler] });
    await fillRequired(user, '거친 데이터셋', 'hop_dataset');
    await chooseColumnType(user, '문자열(크기지정)');
    await fill(user, maxLengthInput() as HTMLElement, '255');
    await chooseColumnType(user, '텍스트');
    await chooseColumnType(user, '정수');
    await chooseColumnType(user, '문자열(크기지정)');
    expect(maxLengthInput()).toHaveValue(255);

    await submit(user);
    await waitFor(() => expect(create.calls).toHaveLength(1));
    expect(create.calls[0].body).toMatchObject({ columns: [{ dataType: 'VARCHAR', maxLength: 255 }] });
  });

  it('길이를 되살린 뒤 고치고 다시 왕복하면 고친 길이가 돌아온다 — 옛 기억이 남지 않는다', async () => {
    const create = captureRequests('post', '/datasets', () => HttpResponse.json({ id: 99, name: '왕복 데이터셋' }));
    const { user } = renderCreate({ handlers: [create.handler] });
    await fillRequired(user, '왕복 데이터셋', 'roundtrip_dataset');
    await chooseColumnType(user, '문자열(크기지정)');
    await fill(user, maxLengthInput() as HTMLElement, '255');

    // VARCHAR → 텍스트 → VARCHAR 한 번 왕복한다
    const roundTrip = async () => {
      await chooseColumnType(user, '텍스트');
      await chooseColumnType(user, '문자열(크기지정)');
    };

    // 첫 왕복 — 255 가 되살아난다
    await roundTrip();
    expect(maxLengthInput()).toHaveValue(255);

    // 길이를 고친 뒤 두 번째 왕복 — 되살린 뒤 기억을 지웠으므로 옛 255 가 아니라 고친 100 이 돌아온다
    await fill(user, maxLengthInput() as HTMLElement, '100');
    await roundTrip();
    expect(maxLengthInput()).toHaveValue(100);

    // 길이를 비운 채 떠났다 돌아오면 아무것도 되살리지 않는다(옛 100·255 모두)
    await fill(user, maxLengthInput() as HTMLElement, '');
    await roundTrip();
    expect((maxLengthInput() as HTMLInputElement).value).toBe('');

    await fill(user, maxLengthInput() as HTMLElement, '100');
    await submit(user);
    await waitFor(() => expect(create.calls).toHaveLength(1));
    expect(create.calls[0].body).toMatchObject({ columns: [{ dataType: 'VARCHAR', maxLength: 100 }] });
  });
});

/**
 * WD-1174 리뷰 후속 — 만든 뒤 상세 이동을 다른 dirty 가드가 막아 확인창이 뜨면, 「취소」해도 만든 데이터셋으로 갈 길이 남아야 한다.
 * 실제 화면은 페이지당 가드가 하나라, 레지스트리에 dirty 가드를 하나 더 등록해 「다른 화면 요소의 변경」을 흉내 낸다
 * (E2E 는 빌드가 window 에 노출한 레지스트리로 같은 일을 한다).
 * 남긴 것: 안내 토스트가 몇 초가 지나도 닫히지 않는 것 — 시계를 앞당겨야 해서 E2E(@platform)에 있다.
 */
describe('데이터셋 만들기 — 만든 뒤 다른 가드가 dirty 일 때 「취소」 (WD-1174 리뷰 후속)', () => {
  /** 등록한 가짜 가드의 해제 함수 — 시험이 끝나면 다음 시험으로 새지 않게 afterEach 가 지운다 */
  let unregisterFake: (() => void) | undefined;
  afterEach(() => {
    unregisterFake?.();
    unregisterFake = undefined;
  });

  /** 다른 화면 요소가 dirty 인 것처럼 가드를 하나 더 등록한다 — 「이탈」 확정(떠나는 중)이면 깨끗한 것으로 본다 */
  function registerFakeDirtyGuard() {
    let leaving = false;
    unregisterFake = registerActiveGuard({
      isDirty: () => !leaving,
      restorePath: () => window.location.pathname,
      onIntercepted: () => {},
      setLeaving: (next) => {
        leaving = next;
      },
    });
  }

  const guardDialog = () => screen.findByRole('alertdialog', { name: '저장하지 않은 변경사항' });
  const notice = () => screen.findByText(/데이터셋은 이미 만들어졌습니다/);

  /** 다른 dirty 가드를 등록한 채 만들기를 눌러, 상세 이동을 묻는 확인창이 열릴 때까지 간다 */
  async function createWithOtherDirtyGuard() {
    const create = captureRequests('post', '/datasets', () => HttpResponse.json({ id: 99, name: '신규 데이터셋' }));
    const view = renderCreate({ handlers: [create.handler] });
    await fillRequired(view.user, '신규 데이터셋', 'new_dataset');
    registerFakeDirtyGuard();
    await submit(view.user);
    expect(await screen.findByText('데이터셋이 생성되었습니다.')).toBeInTheDocument();
    await guardDialog();
    return view;
  }

  /** 위에 이어 확인창에서 「취소」해 남고, 뜬 안내를 돌려준다 */
  async function createThenStay() {
    const view = await createWithOtherDirtyGuard();
    await view.user.click(await dialogButton('취소'));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    await notice();
    return view;
  }

  it('「취소」하면 확인창을 다시 열지 않고 「상세 보기」 안내를 남겨, 그 가드가 깨끗해진 뒤 누르면 상세로 간다', async () => {
    const { user, location } = await createThenStay();
    // 「취소」 — 다른 가드의 변경을 지키려는 뜻이라 창을 다시 열지 않고 남는다(예전엔 아무 안내 없이 생성 폼에 남았다)
    expect(location()).toBe('/data/datasets/new');

    // 다른 가드의 변경이 정리된 뒤 「상세 보기」를 누르면 만든 데이터셋 상세로 간다
    unregisterFake?.();
    unregisterFake = undefined;
    await user.click(screen.getByRole('button', { name: '상세 보기' }));
    await waitFor(() => expect(location()).toBe('/data/datasets/99'));
  });

  it('「이탈」을 고르면 만든 데이터셋 상세로 간다', async () => {
    const { user, location } = await createWithOtherDirtyGuard();
    await user.click(await dialogButton('이탈'));
    await waitFor(() => expect(location()).toBe('/data/datasets/99'));
  });

  it('「상세 보기」를 눌렀을 때 다른 가드가 아직 dirty 면 다시 확인을 거친다', async () => {
    const { user, location } = await createThenStay();
    await user.click(screen.getByRole('button', { name: '상세 보기' }));

    await guardDialog();
    await user.click(await dialogButton('이탈'));
    await waitFor(() => expect(location()).toBe('/data/datasets/99'));
  });

  it('「상세 보기」로 다시 연 확인창에서 또 「취소」해도 안내가 다시 떠 바로가기가 남는다', async () => {
    const { user, location } = await createThenStay();
    await user.click(screen.getByRole('button', { name: '상세 보기' }));
    await guardDialog();

    await user.click(await dialogButton('취소'));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(await notice()).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '상세 보기' })).toBeInTheDocument();
    expect(location()).toBe('/data/datasets/new');
  });
});

/**
 * 설명 길이 상한 (WD-520) — e2e/pages/description-length-limit.spec.ts 의 「데이터셋 생성 화면」 1건을 옮긴 것이다.
 * 서버가 2,000자를 넘는 설명을 400 으로 거부하므로 입력란이 같은 길이(maxlength)에서 막는지 본다.
 */
describe('데이터셋 만들기 설명 길이 상한 (WD-520)', () => {
  it('설명 입력란이 2,000자에서 잘린다', async () => {
    const { user } = renderScreen(<DatasetCreatePage />, { path: '/data/datasets/new', handlers: readHandlers });
    // 화면에 「설명」 라벨이 컬럼 설명 칸과 함께 있어 id 로 데이터셋 설명 칸을 집는다
    await screen.findByLabelText(/데이터셋 이름/);
    await expectCappedAt(user, document.getElementById('description') as HTMLElement);
  });
});

/**
 * 폼 오류 문구의 접근성 연결 (WD-515) — e2e/pages/form-error-a11y.spec.ts 의 「데이터셋 만들기」 1건에서 aria 단언을 옮긴 것이다.
 * (입력 중 오류가 사라져도 포커스가 입력에 남는지는 실제 포커스라 E2E @input 에 남았다.)
 */
describe('데이터셋 만들기 폼 오류 접근성 연결 (WD-515)', () => {
  it('이름·테이블명·컬럼명 오류가 각 입력과 연결되고 alert 로 알려지며, 이름을 고치면 이름 칸의 연결만 풀린다', async () => {
    const create = captureRequests('post', '/datasets', () => HttpResponse.json({}, { status: 201 }));
    const { user } = renderScreen(<DatasetCreatePage />, { path: '/data/datasets/new', handlers: [...readHandlers, create.handler] });
    await user.click(await screen.findByRole('button', { name: '만들기' }));

    const name = screen.getByLabelText(/데이터셋 이름/);
    await waitFor(() => expect(name).toHaveAttribute('aria-invalid', 'true'));
    expect(name).toHaveAccessibleDescription('데이터셋 이름을 입력하세요');
    expect(document.getElementById('name-error')).toHaveAttribute('role', 'alert');

    const tableName = screen.getByLabelText(/테이블명/);
    expect(tableName).toHaveAttribute('aria-invalid', 'true');
    expect(tableName).toHaveAttribute('aria-describedby', 'tableName-error');
    expect(document.getElementById('tableName-error')).toHaveAttribute('role', 'alert');

    // 컬럼명 입력(첫 컬럼)도 오류 문구와 연결된다 — 예전에는 aria-invalid 조차 없었다
    const columnName = document.getElementById('columns.0.columnName') as HTMLElement;
    expect(columnName).toHaveAttribute('aria-invalid', 'true');
    const columnError = document.getElementById('columns.0.columnName-error') as HTMLElement;
    expect(columnError).toHaveAttribute('role', 'alert');
    expect(columnName).toHaveAccessibleDescription(columnError.textContent ?? '');
    await expectNoRequest(create.calls);

    // 이름을 고치면 이름 칸의 연결만 풀리고 다른 칸은 그대로다
    await user.click(name);
    await user.type(name, '접근성 확인');
    expect(name).toHaveValue('접근성 확인');
    await waitFor(() => expect(document.getElementById('name-error')).toBeNull());
    expect(name).not.toHaveAttribute('aria-describedby', expect.stringMatching(/name-error/));
    expect(tableName).toHaveAttribute('aria-describedby', 'tableName-error');
  });
});

/**
 * 유형·출처 바로 바꾸기 (WD-1580) — 읽기 전용 배지 대신 「저장 방식」·「출처」 라디오 그룹으로
 * 입력을 잃지 않고 그 자리에서 유형·출처를 고친다. 주소 쿼리가 원천이고 바꾸면 replace 로 고친다.
 */
describe('데이터셋 만들기 — 유형·출처 바로 바꾸기 (WD-1580)', () => {
  const storageGroup = () => screen.getByRole('radiogroup', { name: '저장 방식' });
  const originGroup = () => screen.getByRole('radiogroup', { name: '출처' });
  const pick = async (user: CreateView['user'], group: HTMLElement, name: string) =>
    user.click(within(group).getByRole('radio', { name }));
  const nameInput = () => screen.getByLabelText(/데이터셋 이름/) as HTMLInputElement;

  it('① 현재 유형이 선택돼 있고, 이상한 값은 테이블로 본다', async () => {
    const first = renderCreate({ path: '/data/datasets/new?storageType=TABLE&originType=SOURCE' });
    await screen.findByRole('heading', { name: '새 데이터셋' });
    expect(within(storageGroup()).getByRole('radio', { name: '테이블' })).toHaveAttribute('aria-checked', 'true');
    expect(within(originGroup()).getByRole('radio', { name: '원본' })).toHaveAttribute('aria-checked', 'true');
    first.unmount();

    renderCreate({ path: '/data/datasets/new?storageType=XYZ' });
    await screen.findByRole('heading', { name: '새 데이터셋' });
    expect(within(storageGroup()).getByRole('radio', { name: '테이블' })).toHaveAttribute('aria-checked', 'true');
  });

  it('② 파일로 바꾸면 주소가 고쳐지고 이름은 남으며 테이블명·출처·컬럼 정의가 사라진다', async () => {
    const { user, location } = renderCreate({ path: '/data/datasets/new?storageType=TABLE&originType=DERIVED' });
    await fill(user, await screen.findByLabelText(/데이터셋 이름/), '화재 출동 기록');
    await pick(user, storageGroup(), '파일');

    await waitFor(() => expect(location()).toBe('/data/datasets/new?storageType=FILE&originType=SOURCE'));
    // location() 은 렌더 전에 바뀐다(WD-1659) — 한 번의 렌더로 함께 바뀌는 값들이라 한 waitFor 로 묶는다.
    // 「파일」 라디오가 눌렸다는 새 상태의 단언이 같은 묶음에 있어, 옛 화면에서 부재 단언만 먼저 통과하는 일이 없다 (WD-1663)
    await waitFor(() => {
      expect(nameInput()).toHaveValue('화재 출동 기록');
      expect(screen.queryByLabelText(/테이블명/)).not.toBeInTheDocument();
      expect(screen.queryByRole('radiogroup', { name: '출처' })).not.toBeInTheDocument();
      expect(screen.queryByRole('heading', { name: '컬럼 정의' })).not.toBeInTheDocument();
      expect(within(storageGroup()).getByRole('radio', { name: '파일' })).toHaveAttribute('aria-checked', 'true');
    });
  });

  it('②-b 테이블 입력은 문서로 갔다 돌아와도 그대로 되살아난다', async () => {
    const { user } = renderCreate();
    await fillRequired(user, '화재 로그', 'fire_log', 'incident_id');
    await pick(user, storageGroup(), '문서');
    await waitFor(() => expect(screen.queryByLabelText(/테이블명/)).not.toBeInTheDocument());
    await pick(user, storageGroup(), '테이블');

    expect(await screen.findByLabelText(/테이블명/)).toHaveValue('fire_log');
    expect(screen.getByPlaceholderText('예: user_id')).toHaveValue('incident_id');
  });

  it('③ 원본↔파생은 입력을 건드리지 않고, 문서로 바꿔 저장하면 columns 빈 배열·doc_ 테이블명이다', async () => {
    const create = captureRequests('post', '/datasets', () => HttpResponse.json({ id: 5 }));
    const { user } = renderCreate({ handlers: [create.handler] });
    await fillRequired(user, '화재 로그', 'fire_log', 'incident_id');

    await pick(user, originGroup(), '파생');
    expect(screen.getByLabelText(/테이블명/)).toHaveValue('fire_log');
    expect(screen.getByPlaceholderText('예: user_id')).toHaveValue('incident_id');
    await submit(user);
    await waitFor(() => expect(create.calls).toHaveLength(1));
    expect(create.calls[0].body).toMatchObject({ originType: 'DERIVED', tableName: 'fire_log' });
  });

  it('③-b 컬럼 칸 검증 오류가 난 뒤 문서로 바꿔도 저장이 막히지 않는다', async () => {
    const create = captureRequests('post', '/datasets', () => HttpResponse.json({ id: 6 }));
    const { user } = renderCreate({ handlers: [create.handler] });
    await fill(user, await screen.findByLabelText(/데이터셋 이름/), '문서 모음');
    await submit(user); // 테이블명·컬럼명 오류
    await waitFor(() => expect(screen.getByLabelText(/테이블명/)).toHaveAttribute('aria-invalid', 'true'));

    await pick(user, storageGroup(), '문서');
    await waitFor(() => expect(screen.queryByLabelText(/테이블명/)).not.toBeInTheDocument());
    await submit(user);
    await waitFor(() => expect(create.calls).toHaveLength(1));
    expect(create.calls[0].body).toMatchObject({ storageType: 'DOCUMENT', originType: 'SOURCE', columns: [] });
    expect((create.calls[0].body as { tableName: string }).tableName).toMatch(/^doc_\d+$/);
  });

  it('⑤ 유형만 바꾸고 「취소」하면 확인창 없이 목록으로 간다', async () => {
    const { user, location } = renderCreate();
    await screen.findByRole('heading', { name: '새 데이터셋' });
    await pick(user, storageGroup(), '문서');
    await pick(user, storageGroup(), '테이블');
    await user.click(screen.getByRole('button', { name: '취소' }));
    await waitFor(() => expect(location()).toBe('/data/datasets'));
    // route 없는 렌더 — 만들기 화면이 그대로 마운트돼 기다릴 새 화면이 없다 (WD-1663)
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('⑤-b 이름을 넣고 문서→테이블 왕복 뒤 「취소」하면 확인창이 뜬다 (테이블명은 비어 돌아온다)', async () => {
    const { user, location } = renderCreate();
    await fill(user, await screen.findByLabelText(/데이터셋 이름/), '작성 중');
    await pick(user, storageGroup(), '문서');
    await pick(user, storageGroup(), '테이블');
    expect(await screen.findByLabelText(/테이블명/)).toHaveValue('');
    await user.click(screen.getByRole('button', { name: '취소' }));
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    expect(location()).toBe('/data/datasets/new?storageType=TABLE&originType=SOURCE');
  });

  it('⑤-c 문서로 열어 아무것도 넣지 않고 테이블로 바꾼 뒤 「취소」하면 확인창 없이 나간다', async () => {
    const { user, location } = renderCreate({ path: '/data/datasets/new?storageType=DOCUMENT&originType=SOURCE' });
    await screen.findByRole('heading', { name: '새 데이터셋' });
    await pick(user, storageGroup(), '테이블');
    await screen.findByLabelText(/테이블명/);
    await user.click(screen.getByRole('button', { name: '취소' }));
    await waitFor(() => expect(location()).toBe('/data/datasets'));
    // route 없는 렌더 — 만들기 화면이 그대로 마운트돼 기다릴 새 화면이 없다 (WD-1663)
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('⑤-d 문서로 열어 테이블로 바꿔 테이블명을 넣고 문서로 돌아온 뒤 「취소」하면 이탈 확인창이 뜬다 (WD-1580)', async () => {
    const { user } = renderCreate({ path: '/data/datasets/new?storageType=DOCUMENT&originType=SOURCE' });
    await screen.findByRole('heading', { name: '새 데이터셋' });
    await pick(user, storageGroup(), '테이블');
    await fill(user, await screen.findByLabelText(/테이블명/), 'fire_log');
    await pick(user, storageGroup(), '문서');
    await user.click(screen.getByRole('button', { name: '취소' }));
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
  });

  it('⑦ 테이블 입력 뒤 문서로 바꿔 저장하면 확인창 없이 만든 데이터셋 상세로 간다 (WD-1580 리뷰)', async () => {
    const create = captureRequests('post', '/datasets', () => HttpResponse.json({ id: 5, name: '화재 문서' }));
    const { user, location } = renderCreate({ handlers: [create.handler] });
    await fillRequired(user, '화재 문서', 'fire_log', 'incident_id');
    await pick(user, storageGroup(), '문서');
    await waitFor(() => expect(screen.queryByLabelText(/테이블명/)).not.toBeInTheDocument());
    await submit(user);
    await waitFor(() => expect(create.calls).toHaveLength(1));
    // 저장했으니 보관된 테이블 입력은 더 잃을 입력이 아니다 — 확인창 없이 상세로 간다
    await waitFor(() => expect(location()).toBe('/data/datasets/5'));
    // route 없는 렌더 — 만들기 화면이 그대로 마운트돼 기다릴 새 화면이 없다 (WD-1663)
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('⑧ 파생을 고른 뒤 파일로 갔다 테이블로 돌아오면 파생이 되살아난다 (WD-1580 리뷰)', async () => {
    const { user, location } = renderCreate({ path: '/data/datasets/new?storageType=TABLE&originType=DERIVED' });
    await screen.findByRole('heading', { name: '새 데이터셋' });
    await pick(user, storageGroup(), '파일');
    await waitFor(() => expect(location()).toBe('/data/datasets/new?storageType=FILE&originType=SOURCE'));
    await pick(user, storageGroup(), '테이블');
    await waitFor(() => expect(location()).toBe('/data/datasets/new?storageType=TABLE&originType=DERIVED'));
    // location() 은 렌더 전에 바뀐다(WD-1659) — 화면은 기다려 읽는다 (WD-1663)
    await waitFor(() => expect(within(originGroup()).getByRole('radio', { name: '파생' })).toHaveAttribute('aria-checked', 'true'));
  });

  it('⑥ 두 그룹은 이름 있는 radiogroup 이고 고른 항목만 aria-checked 이다', async () => {
    const { user } = renderCreate();
    await screen.findByRole('heading', { name: '새 데이터셋' });
    expect(within(storageGroup()).getAllByRole('radio').map((r) => r.textContent)).toEqual(['테이블', '문서', '파일']);
    await pick(user, originGroup(), '파생');
    expect(within(originGroup()).getByRole('radio', { name: '파생' })).toHaveAttribute('aria-checked', 'true');
    expect(within(originGroup()).getByRole('radio', { name: '원본' })).toHaveAttribute('aria-checked', 'false');
  });
});
