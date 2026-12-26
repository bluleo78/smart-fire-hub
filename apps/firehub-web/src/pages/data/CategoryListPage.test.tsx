/**
 * 카테고리 관리 화면(CategoryListPage) 시험 — 목록 B·카테고리(WD-1436).
 * 옮긴 E2E: e2e/pages/data/category-list.spec.ts 중 happy-dom 으로 지킬 수 있는 시험 —
 * 목록 렌더·빈 상태·생성/수정/삭제 payload·유효성(이름 필수·공백·255자)·409 중복 인라인 오류·검색·정렬·조회 실패/재시도·권한별 진입점.
 * 남긴 것(E2E): 대표 정상 흐름(@wiring), 409 뒤 이름 칸 포커스(@input), 검색 초기화·지우기 키보드 초점(@input), 긴 이름·설명 말줄임·표 폭(@layout).
 *
 * 화면이 늘 부르는 조회(권한 등)는 dataTest.test-helpers 의 dataBaseHandlers 가 맡는다. 시험 핸들러는 그 앞에 둔다(MSW 는 넣은 순서대로 본다).
 * 권한은 기본이 데이터셋 쓰기 권한 전체(E2E grantDatasetPermissions 와 같은 값)이고, 조회 전용 시험만 dataset:read 로 좁힌다.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse, type RequestHandler } from 'msw';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, type ScreenResult } from '@/test/renderScreen';

import { createCategories, createCategory } from '../../../e2e/factories/dataset.factory';
import { TABLE_FOCUS_RETURN_CLASS } from '../../hooks/useListRetryFocus';
import { chooseOption,createGate, fill } from '../admin/adminShared.test-helpers';
import CategoryListPage from './CategoryListPage';
import { API, captureRequests, dataBaseHandlers, expectNoToast,expectQueriesSettled, findToast } from './dataTest.test-helpers';

const COUNT = /^\d+개$/;

/** 카테고리 목록 조회 핸들러 — 기본은 카테고리 3개 */
function listHandler(body: unknown = createCategories(), status = 200): RequestHandler {
  return http.get(`${API}/dataset-categories`, () => HttpResponse.json(body as Record<string, unknown>, { status }));
}

/** 카테고리 화면만 올린다 — 기본 조회는 헬퍼가 깐다 */
function renderCategories(handlers: RequestHandler[], opts: { permissions?: string[] } = {}): ScreenResult {
  return renderScreen(<CategoryListPage />, {
    path: '/data/categories',
    handlers: [...handlers, ...dataBaseHandlers({ permissions: opts.permissions })],
  });
}

/** WD-904: 빈 목록 CTA(「새 카테고리 만들기」)와 구분해 헤더 버튼(「새 카테고리」)만 정확한 이름으로 집는다 */
const headerCreateButton = () => screen.getByRole('button', { name: '새 카테고리' });

/** 본문 행(머리 행 제외)의 첫 번째 칸(이름) 글자 순서 */
const nameOrder = () =>
  screen
    .getAllByRole('row')
    .slice(1)
    .map((row) => within(row).getAllByRole('cell')[0].textContent);

/** 검색 0건 안내(「'키워드'에 대한 결과가 없습니다.」) — 키워드와 문구가 서로 다른 요소라 status 영역의 글자 전체로 본다 */
const searchEmpty = (keyword: string) =>
  waitFor(() => {
    const text = screen.getAllByRole('status').map((s) => s.textContent ?? '').join('');
    expect(text).toContain(`'${keyword}'에 대한 결과가 없습니다.`);
  });

/** 읽기 전용 권한 */
const READ_ONLY = ['dataset:read'];

describe('카테고리 관리 — 목록 표시·빈 상태', () => {
  it('제목·머리글·카테고리 3개의 이름·설명·개수가 보인다', async () => {
    renderCategories([listHandler()]);

    expect(await screen.findByRole('heading', { name: '카테고리 관리' })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: '이름' })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: '설명' })).toBeInTheDocument();
    // 액션 셀의 aria-label 에도 카테고리 이름이 들어 있으므로 셀 이름은 exact 로 본다
    expect(await screen.findByRole('cell', { name: '소방 데이터' })).toBeInTheDocument();
    expect(screen.getByRole('cell', { name: '통계 데이터' })).toBeInTheDocument();
    expect(screen.getByRole('cell', { name: '기타' })).toBeInTheDocument();
    expect(screen.getByRole('cell', { name: '소방 관련 데이터 카테고리' })).toBeInTheDocument();
    expect(screen.getByRole('cell', { name: '통계 분석용 데이터 카테고리' })).toBeInTheDocument();
    expect(screen.getByRole('cell', { name: '기타 데이터 카테고리' })).toBeInTheDocument();
    // 머리 행 1 + 데이터 3
    expect(screen.getAllByRole('row')).toHaveLength(4);
    expect(screen.getByText('3개')).toBeInTheDocument();
  });

  it('카테고리가 없으면 빈 상태 문구를 보인다', async () => {
    renderCategories([listHandler([])]);

    expect(await screen.findByText('카테고리가 없습니다.')).toBeInTheDocument();
  });

  it('편집·삭제 버튼에 카테고리 이름이 담긴 aria-label 이 있고 카테고리마다 하나씩이다 (접근성 회귀)', async () => {
    renderCategories([listHandler()]);

    expect(await screen.findByRole('button', { name: '소방 데이터 편집' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '소방 데이터 삭제' })).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /편집$/ })).toHaveLength(3);
    expect(screen.getAllByRole('button', { name: /삭제$/ })).toHaveLength(3);
  });

  it('쓰기 권한이 없으면 작업 열도 편집·삭제 버튼도 없다', async () => {
    renderCategories([listHandler()], { permissions: READ_ONLY });

    await screen.findByRole('cell', { name: '소방 데이터' });
    expect(screen.queryByRole('columnheader', { name: '작업' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /편집$/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /삭제$/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '새 카테고리' })).not.toBeInTheDocument();
  });
});

/**
 * 30행 초과 가상화에서 happy-dom 으로 볼 수 있는 표 속성 (WD-1987) — 클래스·colSpan·머리글 열 수.
 * 스크롤·초점·열 폭은 e2e/pages/data/category-list.spec.ts 가 본다.
 */
describe('카테고리 관리 — 행 가상화의 표 속성 (WD-1987)', () => {
  const many = (count: number) =>
    Array.from({ length: count }, (_, i) => createCategory({ id: i + 1, name: `카테고리 ${String(i + 1).padStart(3, '0')}` }));

  // happy-dom 은 크기가 0 이라 가상화 중에는 빈 줄만 그려질 수 있다 — 행 대신 개수 표시로 목록 도착을 기다린다
  // 「다시 시도」 뒤 초점이 가는 표의 윤곽 클래스는 행 수와 무관하게 남아야 한다
  it.each([3, 30, 31])('%i행에서도 표는 초점 복귀 윤곽 클래스를 지니고, 고정 레이아웃은 30행을 넘을 때만이다', async (count) => {
    renderCategories([listHandler(many(count))]);

    await screen.findByText(`${count}개`);
    const table = screen.getByRole('table');
    expect(table).toHaveClass(...TABLE_FOCUS_RETURN_CLASS.split(' '));
    expect(table.classList.contains('table-fixed')).toBe(count > 30);
  });

  it.each([
    { label: '쓰기 권한', permissions: undefined, columns: 3 },
    { label: '조회 전용', permissions: READ_ONLY, columns: 2 },
  ])('$label 이면 31행에서 빈 줄이 머리글 열 수($columns)만큼 덮는다', async ({ permissions, columns }) => {
    const { container } = renderCategories([listHandler(many(31))], { permissions });

    await screen.findByText('31개');
    await waitFor(() => expect(screen.getAllByRole('columnheader')).toHaveLength(columns));
    const spacers = container.querySelectorAll<HTMLTableCellElement>('tbody tr[aria-hidden="true"] td');
    expect(spacers.length).toBeGreaterThan(0);
    spacers.forEach((td) => expect(td.colSpan).toBe(columns));
  });
});

/**
 * 권한 조합별 쓰기 진입점 노출 (WD-144) — E2E dataset-list-permissions.spec.ts 에서 옮김.
 * 서버가 생성·수정은 dataset:write, 삭제는 dataset:delete 를 요구하는 것과 같은 기준으로 보이는지 조합별로 본다.
 * 권한 응답이 처리된 뒤에 판정해 「없음」 단언이 권한 로딩 전의 숨김이 아님을 보장하고, 쓰기 권한 대조군이 같은 절차에서 버튼을 보인다.
 */
describe('카테고리 관리 — 권한별 생성·편집·삭제 노출 (WD-144)', () => {
  const WRITE_ONLY = [...READ_ONLY, 'data:read', 'dataset:write'];
  const DELETE_ONLY = [...READ_ONLY, 'data:read', 'dataset:delete'];
  const WRITE_AND_DELETE = [...READ_ONLY, 'data:read', 'dataset:write', 'dataset:delete'];

  /** 목록을 열고 값이 그려진 뒤 권한 응답까지 처리될 때까지 기다린다 */
  async function openCategories(permissions: string[]) {
    const view = renderCategories([listHandler()], { permissions });
    expect(await screen.findByRole('heading', { name: '카테고리 관리' })).toBeInTheDocument();
    expect(await screen.findByRole('cell', { name: '소방 데이터' })).toBeInTheDocument();
    await expectQueriesSettled(view.queryClient);
    return view;
  }

  it('조회 전용이면 「새 카테고리」·편집·삭제·「작업」 열이 없다', async () => {
    await openCategories(READ_ONLY);

    expect(screen.queryByRole('button', { name: '새 카테고리' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /편집$/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /삭제$/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('columnheader', { name: '작업' })).not.toBeInTheDocument();
  });

  it('쓰기·삭제 권한이 있으면 같은 준비 후 모두 보인다(대조군)', async () => {
    await openCategories(WRITE_AND_DELETE);

    expect(screen.getAllByRole('button', { name: '새 카테고리' })).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: /편집$/ })).toHaveLength(3);
    expect(screen.getAllByRole('button', { name: /삭제$/ })).toHaveLength(3);
    expect(screen.getAllByRole('columnheader', { name: '작업' })).toHaveLength(1);
  });

  it('dataset:write 만 있으면 「새 카테고리」·편집만 보이고 삭제는 없다(서버 DELETE 는 dataset:delete)', async () => {
    await openCategories(WRITE_ONLY);

    expect(screen.getAllByRole('button', { name: '새 카테고리' })).toHaveLength(1);
    expect(screen.getByRole('button', { name: '소방 데이터 편집' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /삭제$/ })).not.toBeInTheDocument();
  });

  it('dataset:delete 만 있으면 삭제만 보이고 「새 카테고리」·편집은 없다', async () => {
    await openCategories(DELETE_ONLY);

    expect(screen.getByRole('button', { name: '소방 데이터 삭제' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '새 카테고리' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /편집$/ })).not.toBeInTheDocument();
  });
});

describe('카테고리 관리 — 생성 다이얼로그', () => {
  it('새 카테고리 버튼으로 창을 열어 이름·설명을 채워 만들면 POST payload 가 맞다', async () => {
    const post = captureRequests('post', '/dataset-categories', () => HttpResponse.json({ id: 10, name: '신규 카테고리', description: '테스트 설명' }));
    const { user } = renderCategories([post.handler, listHandler([])]);
    await screen.findByText('카테고리가 없습니다.');

    await user.click(headerCreateButton());
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('새 카테고리', { exact: true })).toBeInTheDocument();
    await user.type(within(dialog).getByLabelText(/^이름/), '신규 카테고리');
    await user.type(within(dialog).getByLabelText('설명'), '테스트 설명');
    await user.click(within(dialog).getByRole('button', { name: '만들기' }));

    await waitFor(() => expect(post.calls).toHaveLength(1));
    expect(post.calls[0].body).toMatchObject({ name: '신규 카테고리', description: '테스트 설명' });
    // 성공하면 창이 닫힌다
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('취소를 누르면 창이 닫힌다', async () => {
    const { user } = renderCategories([listHandler([])]);
    await screen.findByText('카테고리가 없습니다.');

    await user.click(headerCreateButton());
    await screen.findByRole('dialog');
    await user.click(screen.getByRole('button', { name: '취소' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('이름이 비면 만들기가 꺼지고 입력하면 켜지며 다시 지우면 꺼진다 (이슈 #49 회귀)', async () => {
    const { user } = renderCategories([listHandler([])]);
    await screen.findByText('카테고리가 없습니다.');
    await user.click(headerCreateButton());
    const dialog = await screen.findByRole('dialog');
    const create = within(dialog).getByRole('button', { name: '만들기' });
    const name = within(dialog).getByLabelText(/^이름/);

    expect(create).toBeDisabled();
    await user.type(name, '테스트 카테고리');
    await waitFor(() => expect(create).toBeEnabled());
    await user.clear(name);
    await waitFor(() => expect(create).toBeDisabled());
  });

  it('공백만 있는 이름은 만들기를 끄고 앞뒤 공백이 섞인 이름은 켠다 (이슈 #659 회귀)', async () => {
    const { user } = renderCategories([listHandler([])]);
    await screen.findByText('카테고리가 없습니다.');
    await user.click(headerCreateButton());
    const dialog = await screen.findByRole('dialog');
    const create = within(dialog).getByRole('button', { name: '만들기' });
    const name = within(dialog).getByLabelText(/^이름/);

    await fill(user, name, '   ');
    await waitFor(() => expect(within(dialog).getByText('카테고리 이름을 입력해주세요.')).toBeInTheDocument());
    expect(create).toBeDisabled();
    await fill(user, name, '  정상 이름  ');
    await waitFor(() => expect(create).toBeEnabled());
  });

  it('보이지 않는 글자만 있는 이름은 칸 오류를 보이고 만들기를 끈다 (WD-2067)', async () => {
    const { user } = renderCategories([listHandler([])]);
    await screen.findByText('카테고리가 없습니다.');
    await user.click(headerCreateButton());
    const dialog = await screen.findByRole('dialog');
    const create = within(dialog).getByRole('button', { name: '만들기' });
    const name = within(dialog).getByLabelText(/^이름/);

    await fill(user, name, '\u200B');
    await waitFor(() => expect(within(dialog).getByText('카테고리 이름을 입력해주세요.')).toBeInTheDocument());
    expect(create).toBeDisabled();
    await fill(user, name, '정상 이름');
    await waitFor(() => expect(create).toBeEnabled());
  });

  it('앞뒤 공백이 trim 된 이름으로 생성 요청이 나간다 (이슈 #659 회귀)', async () => {
    const post = captureRequests('post', '/dataset-categories', () => HttpResponse.json({ id: 11, name: '앞뒤공백카테고리', description: '' }));
    const { user } = renderCategories([post.handler, listHandler([])]);
    await screen.findByText('카테고리가 없습니다.');
    await user.click(headerCreateButton());
    const dialog = await screen.findByRole('dialog');

    await fill(user, within(dialog).getByLabelText(/^이름/), '  앞뒤공백카테고리  ');
    await user.click(within(dialog).getByRole('button', { name: '만들기' }));

    await waitFor(() => expect(post.calls).toHaveLength(1));
    expect(post.calls[0].body).toMatchObject({ name: '앞뒤공백카테고리' });
  });

  it('보이는 글자가 섞인 이름은 보이지 않는 글자까지 그대로 보낸다 (WD-2067)', async () => {
    const post = captureRequests('post', '/dataset-categories', () => HttpResponse.json({ id: 12, name: '\u200B행정', description: '' }));
    const { user } = renderCategories([post.handler, listHandler([])]);
    await screen.findByText('카테고리가 없습니다.');
    await user.click(headerCreateButton());
    const dialog = await screen.findByRole('dialog');

    await fill(user, within(dialog).getByLabelText(/^이름/), '\u200B행정');
    await user.click(within(dialog).getByRole('button', { name: '만들기' }));

    await waitFor(() => expect(post.calls).toHaveLength(1));
    expect(post.calls[0].body).toMatchObject({ name: '\u200B행정' });
  });

  it('이름 필수 표시와 비활성 이유 안내가 보이고 입력하면 사라지며 닫았다 열면 다시 보인다 (WD-809)', async () => {
    const { user } = renderCategories([listHandler([])]);
    await screen.findByText('카테고리가 없습니다.');
    await user.click(headerCreateButton());
    const dialog = await screen.findByRole('dialog');
    const name = () => within(dialog).getByRole('textbox', { name: '이름' });
    const hint = () => within(dialog).queryByText('이름을 입력하면 만들 수 있습니다.');
    const nameError = () => within(dialog).queryByText('카테고리 이름을 입력해주세요.');
    const create = within(dialog).getByRole('button', { name: '만들기' });

    // 열자마자 필수 표시(*)와 안내, 입력과 안내의 aria-describedby 연결
    expect(dialog.querySelector('label[for="create-name"]')).toHaveTextContent('이름*');
    // 별표는 눈으로만 보이고(접근 이름에서는 빠짐) 필수 여부는 aria-required 로 알린다 (WD-908)
    expect(name()).toHaveAttribute('aria-required', 'true');
    expect(hint()).toBeInTheDocument();
    expect(name().getAttribute('aria-describedby')).toMatch(/create-name-hint/);
    expect(create).toBeDisabled();

    // 입력하면 안내가 사라지고 연결도 풀리며 버튼이 켜진다
    await user.type(name(), '테스트 카테고리');
    await waitFor(() => expect(hint()).not.toBeInTheDocument());
    expect(name().getAttribute('aria-describedby') ?? '').not.toMatch(/create-name-hint/);
    await waitFor(() => expect(create).toBeEnabled());

    // 지우면 오류 문구만 보이고 안내는 보이지 않는다
    await user.clear(name());
    await waitFor(() => expect(nameError()).toBeInTheDocument());
    expect(hint()).not.toBeInTheDocument();

    // 공백만 넣어도 오류 문구만 보인다
    await fill(user, name(), '   ');
    await waitFor(() => expect(nameError()).toBeInTheDocument());
    expect(hint()).not.toBeInTheDocument();

    // 닫았다가 다시 열면 안내가 다시 보인다
    await user.click(within(dialog).getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await user.click(headerCreateButton());
    expect(await screen.findByText('이름을 입력하면 만들 수 있습니다.')).toBeInTheDocument();
  });

  it('설명이 255자를 넘으면 칸 아래에 이유가 보이고 줄이면 사라지며 255자는 그대로 요청에 실린다 (WD-1340)', async () => {
    const post = captureRequests('post', '/dataset-categories', () => HttpResponse.json({ id: 11, name: '테스트 카테고리', description: '가'.repeat(255) }));
    const { user } = renderCategories([post.handler, listHandler([])]);
    await screen.findByText('카테고리가 없습니다.');
    await user.click(headerCreateButton());
    const dialog = await screen.findByRole('dialog');
    const desc = within(dialog).getByLabelText('설명');
    const msg = () => within(dialog).queryByText('설명은 255자 이하여야 합니다.');
    const create = within(dialog).getByRole('button', { name: '만들기' });

    await fill(user, within(dialog).getByLabelText(/^이름/), '테스트 카테고리');
    // 256자 — 버튼이 꺼진 이유가 설명 칸 아래에 보인다
    await fill(user, desc, '가'.repeat(256));
    await waitFor(() => expect(msg()).toBeInTheDocument());
    expect(desc).toHaveAttribute('aria-invalid', 'true');
    expect(create).toBeDisabled();

    // 255자 — 문구가 사라지고 버튼이 켜진다
    await fill(user, desc, '가'.repeat(255));
    await waitFor(() => expect(msg()).not.toBeInTheDocument());
    await waitFor(() => expect(create).toBeEnabled());

    await user.click(create);
    await waitFor(() => expect(post.calls).toHaveLength(1));
    expect(post.calls[0].body).toMatchObject({ name: '테스트 카테고리', description: '가'.repeat(255) });
  });

  it('빈 목록의 「새 카테고리 만들기」 CTA 가 창을 열고 헤더 버튼으로 입력했던 이름은 비워져 있다 (WD-904)', async () => {
    const { user } = renderCategories([listHandler([])]);
    expect(await screen.findByText('카테고리가 없습니다.')).toBeInTheDocument();

    // 헤더 버튼으로 열어 이름을 입력하고 취소한 뒤, 본문 CTA 로 다시 열면 폼이 초기화돼 있어야 한다
    await user.click(headerCreateButton());
    const first = await screen.findByRole('dialog');
    await user.type(within(first).getByLabelText(/^이름/), '임시 이름');
    await user.click(within(first).getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    await user.click(within(screen.getAllByRole('rowgroup')[1]).getByRole('button', { name: '새 카테고리 만들기' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('새 카테고리', { exact: true })).toBeInTheDocument();
    expect(within(dialog).getByLabelText(/^이름/)).toHaveValue('');
  });

  it('쓰기 권한이 없으면 빈 목록에 「새 카테고리」 CTA 가 없다 (WD-904)', async () => {
    // 권한 응답이 도착한 뒤에 판정해야 「CTA 없음」이 권한 로딩 전의 숨김이 아님을 보장한다
    const perms = captureRequests('get', '/auth/me/permissions', () => HttpResponse.json(READ_ONLY));
    const { queryClient } = renderCategories([perms.handler, listHandler([])], { permissions: READ_ONLY });

    expect(await screen.findByText('카테고리가 없습니다.')).toBeInTheDocument();
    await waitFor(() => expect(perms.calls.length).toBeGreaterThan(0));
    await expectQueriesSettled(queryClient);
    expect(screen.queryByRole('button', { name: '새 카테고리 만들기' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '새 카테고리' })).not.toBeInTheDocument();
  });
});

describe('카테고리 관리 — 생성 실패(409·500)', () => {
  const CONFLICT = 'Category name already exists: 행정';
  const DUP = '이미 사용 중인 카테고리 이름입니다.';

  it('중복 이름(409)이면 이름 칸에 인라인 오류를 붙이고 토스트·서버 문구는 띄우지 않으며 이름을 고치면 풀린다', async () => {
    const post = captureRequests('post', '/dataset-categories', () => HttpResponse.json({ status: 409, error: 'Conflict', message: CONFLICT }, { status: 409 }));
    const { user } = renderCategories([post.handler, listHandler()]);
    await screen.findByRole('cell', { name: '소방 데이터' });
    await user.click(headerCreateButton());
    const dialog = await screen.findByRole('dialog');
    const name = within(dialog).getByLabelText(/^이름/);
    const create = within(dialog).getByRole('button', { name: '만들기' });

    await user.type(name, '행정');
    await user.click(create);

    // 이름 칸에 인라인 오류가 붙고, 토스트는 뜨지 않는다
    await waitFor(() => expect(name).toHaveAttribute('aria-invalid', 'true'));
    expect(within(dialog).getByRole('alert')).toHaveTextContent(DUP);
    await expectNoToast();
    expect(dialog).toBeInTheDocument();
    // 모킹한 409 본문의 message 가 화면 어디에도 나오지 않아야 한다
    expect(screen.queryByText(CONFLICT)).not.toBeInTheDocument();

    // 설명만 고치면 이름 칸 중복 오류가 남아 있으므로 「만들기」는 꺼진 채여야 한다(같은 이름 재전송 방지)
    await user.type(within(dialog).getByLabelText('설명'), '행정 데이터');
    expect(name).toHaveAttribute('aria-invalid', 'true');
    expect(create).toBeDisabled();
    expect(post.calls).toHaveLength(1);

    // 이름을 고치면 인라인 오류가 사라지고 「만들기」가 다시 켜진다(onChange 재검증)
    await fill(user, name, '행정2');
    await waitFor(() => expect(name).not.toHaveAttribute('aria-invalid', 'true'));
    expect(within(dialog).queryByRole('alert')).not.toBeInTheDocument();
    await waitFor(() => expect(create).toBeEnabled());

    // 다시 중복 이름으로 오류를 만든 뒤 닫았다 열면 서버 오류가 남지 않아야 한다
    await fill(user, name, '행정');
    await user.click(create);
    await waitFor(() => expect(name).toHaveAttribute('aria-invalid', 'true'));
    await user.click(within(dialog).getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await user.click(headerCreateButton());
    expect(within(await screen.findByRole('dialog')).getByLabelText(/^이름/)).not.toHaveAttribute('aria-invalid', 'true');
  });

  it('409 가 아닌 실패(500)는 토스트로 알리고 이름 칸 오류는 없다', async () => {
    const post = captureRequests('post', '/dataset-categories', () => HttpResponse.json({}, { status: 500 }));
    const { user } = renderCategories([post.handler, listHandler()]);
    await screen.findByRole('cell', { name: '소방 데이터' });
    await user.click(headerCreateButton());
    const dialog = await screen.findByRole('dialog');

    await user.type(within(dialog).getByLabelText(/^이름/), '행정');
    await user.click(within(dialog).getByRole('button', { name: '만들기' }));

    await findToast('카테고리 생성에 실패했습니다.');
    expect(within(dialog).getByLabelText(/^이름/)).not.toHaveAttribute('aria-invalid', 'true');
  });

  it('요청이 도는 사이 이름을 고쳤으면 늦게 온 409 는 칸에 붙이지 않고 토스트로 알린다 (WD-905)', async () => {
    const gate = createGate();
    const post = captureRequests('post', '/dataset-categories', async () => {
      await gate.promise;
      return HttpResponse.json({ status: 409, error: 'Conflict', message: DUP }, { status: 409 });
    });
    const { user } = renderCategories([post.handler, listHandler()]);
    await screen.findByRole('cell', { name: '소방 데이터' });
    await user.click(headerCreateButton());
    const dialog = await screen.findByRole('dialog');
    const name = within(dialog).getByLabelText(/^이름/);
    await user.type(name, '행정');
    await user.click(within(dialog).getByRole('button', { name: '만들기' }));
    await waitFor(() => expect(post.calls).toHaveLength(1));

    try {
      // 도는 사이 중복이 아닌 이름으로 고친 뒤 409 를 돌려준다
      await fill(user, name, '행정2');
    } finally {
      gate.release();
    }

    // 실패는 토스트로 알리고, 지금 칸(행정2)에는 중복 오류를 붙이지 않아 「만들기」가 잠기지 않는다
    await findToast(DUP);
    expect(name).not.toHaveAttribute('aria-invalid', 'true');
    expect(within(dialog).getByRole('button', { name: '만들기' })).toBeEnabled();
  });
});

describe('카테고리 관리 — 수정 다이얼로그', () => {
  it('편집 버튼으로 연 창에서 이름을 고쳐 수정하면 PUT payload 가 맞다', async () => {
    const put = captureRequests('put', '/dataset-categories/1', () => HttpResponse.json({ id: 1, name: '수정된 소방 데이터', description: '수정된 설명' }));
    const { user } = renderCategories([put.handler, listHandler()]);

    await user.click(await screen.findByRole('button', { name: '소방 데이터 편집' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('카테고리 수정')).toBeInTheDocument();
    await fill(user, within(dialog).getByLabelText(/^이름/), '수정된 소방 데이터');
    await user.click(within(dialog).getByRole('button', { name: '수정' }));

    await waitFor(() => expect(put.calls).toHaveLength(1));
    expect(put.calls[0].body).toMatchObject({ name: '수정된 소방 데이터' });
  });

  it('이름을 지우면 수정이 꺼진다 (이슈 #49 회귀)', async () => {
    const { user } = renderCategories([listHandler()]);
    await user.click(await screen.findByRole('button', { name: '소방 데이터 편집' }));
    const dialog = await screen.findByRole('dialog');
    const edit = within(dialog).getByRole('button', { name: '수정' });

    // 처음에는 기존 이름이 채워져 있어 켜져 있다
    expect(edit).toBeEnabled();
    await user.clear(within(dialog).getByLabelText(/^이름/));
    await waitFor(() => expect(edit).toBeDisabled());
  });

  it('이름을 보이지 않는 글자만으로 바꾸면 칸 오류를 보이고 수정을 끈다 (WD-2067)', async () => {
    const { user } = renderCategories([listHandler()]);
    await user.click(await screen.findByRole('button', { name: '소방 데이터 편집' }));
    const dialog = await screen.findByRole('dialog');

    await fill(user, within(dialog).getByLabelText(/^이름/), '\u200B');
    await waitFor(() => expect(within(dialog).getByText('카테고리 이름을 입력해주세요.')).toBeInTheDocument());
    expect(within(dialog).getByRole('button', { name: '수정' })).toBeDisabled();
  });

  it('보이지 않는 글자만으로 저장된 카테고리를 열면 수정이 꺼진 이유를 안내하고 이름을 넣으면 사라진다 (WD-2067)', async () => {
    const { user } = renderCategories([listHandler([createCategory({ id: 7, name: '\u200B', description: '옛 카테고리' })])]);
    const row = (await screen.findByText('옛 카테고리')).closest('tr')!;
    await user.click(within(row).getByRole('button', { name: /편집/ }));
    const dialog = await screen.findByRole('dialog');
    const name = within(dialog).getByRole('textbox', { name: '이름' });
    const hint = () => within(dialog).queryByText('이름을 입력하면 수정할 수 있습니다.');
    const save = within(dialog).getByRole('button', { name: '수정' });

    // 열자마자: 오류 문구 없이 안내만 보이고 입력과 이어진다
    expect(hint()).toBeInTheDocument();
    expect(name.getAttribute('aria-describedby')).toMatch(/edit-name-hint/);
    expect(save).toBeDisabled();

    // 이름을 넣으면 안내가 사라지고 버튼이 켜진다
    await fill(user, name, '행정');
    await waitFor(() => expect(save).toBeEnabled());
    expect(hint()).not.toBeInTheDocument();

    // 다시 지우면 오류 문구만 보인다 — 안내와 겹치지 않는다
    await user.clear(name);
    await waitFor(() => expect(within(dialog).getByText('카테고리 이름을 입력해주세요.')).toBeInTheDocument());
    expect(hint()).not.toBeInTheDocument();
  });

  it('보이지 않는 이름을 연 칸에 이어서 입력해도 옛 글자가 섞이지 않고, 충돌 기준은 저장된 이름 그대로 보낸다 (WD-2067)', async () => {
    const put = captureRequests('put', '/dataset-categories/7', () => new HttpResponse(null, { status: 204 }));
    const { user } = renderCategories([put.handler, listHandler([createCategory({ id: 7, name: '\u200B', description: '옛 카테고리' })])]);
    const row = (await screen.findByText('옛 카테고리')).closest('tr')!;
    await user.click(within(row).getByRole('button', { name: /편집/ }));
    const dialog = await screen.findByRole('dialog');

    // 칸이 비어 보이니 사용자는 지우지 않고 바로 입력한다
    await user.type(within(dialog).getByRole('textbox', { name: '이름' }), '행정');
    await user.click(within(dialog).getByRole('button', { name: '수정' }));

    await waitFor(() => expect(put.calls).toHaveLength(1));
    expect(put.calls[0].body).toEqual({
      name: '행정',
      description: '옛 카테고리',
      expected: { name: '\u200B', description: '옛 카테고리' },
    });
  });

  it('이름 필수 표시가 보인다 (WD-809)', async () => {
    const { user } = renderCategories([listHandler()]);
    await user.click(await screen.findByRole('button', { name: '소방 데이터 편집' }));
    const dialog = await screen.findByRole('dialog');

    expect(dialog.querySelector('label[for="edit-name"]')).toHaveTextContent('이름*');
    expect(within(dialog).getByRole('textbox', { name: '이름' })).toHaveAttribute('aria-required', 'true');
    // 이름이 이미 있으면 「수정」이 꺼지지 않으니 안내도 없다 (WD-2067)
    expect(within(dialog).queryByText('이름을 입력하면 수정할 수 있습니다.')).not.toBeInTheDocument();
  });

  it('설명이 255자를 넘으면 칸 아래에 이유가 보이고 줄이면 사라진다 (WD-1340)', async () => {
    const { user } = renderCategories([listHandler()]);
    await user.click(await screen.findByRole('button', { name: '소방 데이터 편집' }));
    const dialog = await screen.findByRole('dialog');
    const desc = within(dialog).getByLabelText('설명');
    const msg = () => within(dialog).queryByText('설명은 255자 이하여야 합니다.');
    const edit = within(dialog).getByRole('button', { name: '수정' });

    await fill(user, desc, '가'.repeat(300));
    await waitFor(() => expect(msg()).toBeInTheDocument());
    expect(desc).toHaveAttribute('aria-invalid', 'true');
    expect(edit).toBeDisabled();

    await fill(user, desc, '가'.repeat(100));
    await waitFor(() => expect(msg()).not.toBeInTheDocument());
    await waitFor(() => expect(edit).toBeEnabled());
  });

  it('중복 이름(409)이면 이름 칸에 인라인 오류를 붙이고 토스트는 띄우지 않으며, 닫았다 열면 기존 이름으로 돌아온다', async () => {
    const conflict = 'Category name already exists: 운영';
    const put = captureRequests('put', '/dataset-categories/1', () => HttpResponse.json({ status: 409, error: 'Conflict', message: conflict }, { status: 409 }));
    const { user } = renderCategories([put.handler, listHandler()]);

    await user.click(await screen.findByRole('button', { name: '소방 데이터 편집' }));
    const dialog = await screen.findByRole('dialog');
    const name = within(dialog).getByLabelText(/^이름/);
    const edit = within(dialog).getByRole('button', { name: '수정' });
    await fill(user, name, '운영');
    await user.click(edit);

    await waitFor(() => expect(name).toHaveAttribute('aria-invalid', 'true'));
    expect(within(dialog).getByRole('alert')).toHaveTextContent('이미 사용 중인 카테고리 이름입니다.');
    await expectNoToast();
    expect(screen.queryByText(conflict)).not.toBeInTheDocument();

    // 설명만 고치면 이름 칸 중복 오류가 남아 있으므로 「수정」은 꺼진 채여야 한다
    await fill(user, within(dialog).getByLabelText('설명'), '바뀐 설명');
    expect(name).toHaveAttribute('aria-invalid', 'true');
    expect(edit).toBeDisabled();

    // 이름을 고치면 오류가 사라지고 「수정」이 다시 켜진다
    await fill(user, name, '운영2');
    await waitFor(() => expect(name).not.toHaveAttribute('aria-invalid', 'true'));
    expect(within(dialog).queryByRole('alert')).not.toBeInTheDocument();
    await waitFor(() => expect(edit).toBeEnabled());

    // 다시 중복 이름으로 오류를 만든 뒤 닫았다 열면 기존 이름이 채워지고 서버 오류는 남지 않는다(openEditDialog 의 reset)
    await fill(user, name, '운영');
    await user.click(edit);
    await waitFor(() => expect(name).toHaveAttribute('aria-invalid', 'true'));
    await user.click(within(dialog).getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await user.click(screen.getByRole('button', { name: '소방 데이터 편집' }));
    const reopened = within(await screen.findByRole('dialog')).getByLabelText(/^이름/);
    expect(reopened).toHaveValue('소방 데이터');
    expect(reopened).not.toHaveAttribute('aria-invalid', 'true');
  });
});

describe('카테고리 관리 — 삭제', () => {
  it('삭제 확인 창에서 확인하면 DELETE 요청이 나간다', async () => {
    const del = captureRequests('delete', '/dataset-categories/1');
    const { user } = renderCategories([del.handler, listHandler()]);

    await user.click(await screen.findByRole('button', { name: '소방 데이터 삭제' }));
    const alert = await screen.findByRole('alertdialog');
    // 확인만으로는 아직 나가지 않는다
    expect(del.calls).toHaveLength(0);
    await user.click(within(alert).getByRole('button', { name: /삭제|확인/ }));

    await waitFor(() => expect(del.calls).toHaveLength(1));
    expect(del.calls[0].url.pathname).toBe('/api/v1/dataset-categories/1');
  });
});

describe('카테고리 관리 — 검색·정렬', () => {
  it('검색어로 거르고 일치 개수(1 / 3)를 낭독하며, 일치가 없으면 검색 빈 상태가 나오고 개수는 낭독하지 않으며, 지우면 3개로 돌아온다 (이슈 #75)', async () => {
    const { user } = renderCategories([listHandler()]);
    await screen.findByRole('cell', { name: '소방 데이터' });

    await user.type(screen.getByLabelText('카테고리 검색'), '소방');
    await waitFor(() => expect(screen.queryByRole('cell', { name: '통계 데이터' })).not.toBeInTheDocument());
    expect(screen.getByRole('cell', { name: '소방 데이터' })).toBeInTheDocument();
    expect(screen.queryByRole('cell', { name: '기타' })).not.toBeInTheDocument();
    // 결과가 있을 때는 개수가 낭독된다
    expect(screen.getByText('1 / 3')).toBeInTheDocument();
    expect(screen.getByText('1 / 3')).not.toHaveAttribute('aria-hidden', 'true');

    // 일치하지 않는 키워드 → 전체 빈 상태와 다른 검색 빈 상태
    await fill(user, screen.getByLabelText('카테고리 검색'), '존재하지않는키워드xyz');
    await searchEmpty('존재하지않는키워드xyz');
    expect(screen.getByText('다른 키워드로 검색해 보세요.')).toBeInTheDocument();
    // 0건이면 표 안 status 가 안내를 읽으므로 개수(0 / 3)는 낭독하지 않는다 — 두 번 읽힘 방지 (WD-815)
    expect(screen.getByText('0 / 3')).toHaveAttribute('aria-hidden', 'true');

    await user.click(screen.getByRole('button', { name: '검색어 지우기' }));
    expect(await screen.findByText('3개')).toBeInTheDocument();
  });

  it('검색 0건이면 공용 검색 빈 상태와 「검색 초기화」를 보이고 누르면 전체 목록으로 돌아온다 (WD-904)', async () => {
    const { user } = renderCategories([listHandler()]);
    await screen.findByRole('cell', { name: '소방 데이터' });

    // 앞뒤 공백은 다듬어 검색어로 보여준다
    await user.type(screen.getByLabelText('카테고리 검색'), '  xyz  ');
    await searchEmpty('xyz');
    const table = screen.getByRole('table');
    // 검색 0건에는 만들기 CTA 를 그리지 않는다(실제 0건일 때만)
    expect(within(table).queryByRole('button', { name: '새 카테고리 만들기' })).not.toBeInTheDocument();

    await user.click(within(table).getByRole('button', { name: '검색 초기화' }));
    await waitFor(() => expect(screen.getByLabelText('카테고리 검색')).toHaveValue(''));
    expect(await screen.findByRole('cell', { name: '소방 데이터' })).toBeInTheDocument();
    expect(screen.getByRole('cell', { name: '통계 데이터' })).toBeInTheDocument();
    expect(screen.getByRole('cell', { name: '기타' })).toBeInTheDocument();
    expect(screen.getByText('3개')).toBeInTheDocument();
  });

  it('실제 0건에서 공백만 입력해도 검색 빈 상태가 나오지 않는다 (WD-904)', async () => {
    const { user } = renderCategories([listHandler([])]);
    expect(await screen.findByText('카테고리가 없습니다.')).toBeInTheDocument();

    // 먼저 'xyz' 로 디바운스가 적용된 것(검색 빈 상태)을 확인한 뒤 공백만 넣는다 — 「바뀌지 않음」 단언이 공허하지 않게 한다
    await user.type(screen.getByLabelText('카테고리 검색'), 'xyz');
    await searchEmpty('xyz');
    await fill(user, screen.getByLabelText('카테고리 검색'), '   ');

    expect(await screen.findByText('카테고리가 없습니다.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '검색 초기화' })).not.toBeInTheDocument();
    expect(within(screen.getAllByRole('rowgroup')[1]).getByRole('button', { name: '새 카테고리 만들기' })).toBeInTheDocument();
  });

  it('정렬 드롭다운으로 이름 오름·내림차순과 생성순(id) 오래된 순·최신 순을 바꾼다 (이슈 #75)', async () => {
    const { user } = renderCategories([
      listHandler([
        { id: 5, name: '나카테고리', description: 'B' },
        { id: 2, name: '가카테고리', description: 'A' },
        { id: 9, name: '다카테고리', description: 'C' },
      ]),
    ]);
    const sort = await screen.findByRole('combobox', { name: '정렬 기준' });
    await screen.findByRole('cell', { name: '가카테고리' });

    // 기본값: 이름 오름차순
    expect(nameOrder()).toEqual(['가카테고리', '나카테고리', '다카테고리']);
    await chooseOption(user, sort, '이름 (내림차순)');
    await waitFor(() => expect(nameOrder()).toEqual(['다카테고리', '나카테고리', '가카테고리']));
    // 생성순 (오래된 순) = id asc → id 2, 5, 9
    await chooseOption(user, sort, '생성순 (오래된 순)');
    await waitFor(() => expect(nameOrder()).toEqual(['가카테고리', '나카테고리', '다카테고리']));
    // 생성순 (최신 순) = id desc → id 9, 5, 2
    await chooseOption(user, sort, '생성순 (최신 순)');
    await waitFor(() => expect(nameOrder()).toEqual(['다카테고리', '나카테고리', '가카테고리']));
  });
});

describe('카테고리 관리 — 조회 실패 (WD-1035)', () => {
  it('조회가 실패하면 오류 행과 다시 시도가 보이고 「카테고리가 없습니다」·개수는 그리지 않는다', async () => {
    renderCategories([listHandler({ message: '서버 오류' }, 500)]);

    expect(await screen.findByRole('button', { name: '다시 시도' })).toBeInTheDocument();
    expect(screen.getByText('서버 오류')).toBeInTheDocument();
    expect(screen.queryByText('카테고리가 없습니다.')).not.toBeInTheDocument();
    expect(screen.queryByText(COUNT)).not.toBeInTheDocument();
  });

  it('실패 뒤 다시 시도가 성공하면 행과 개수가 보이고 다시 시도 버튼은 사라진다', async () => {
    let ok = false;
    const list = captureRequests('get', '/dataset-categories', () =>
      ok
        ? HttpResponse.json([createCategory({ id: 1, name: '다시 받은 카테고리' })])
        : HttpResponse.json({ message: '서버 오류' }, { status: 500 }),
    );
    const { user } = renderCategories([list.handler]);
    const retry = await screen.findByRole('button', { name: '다시 시도' });

    ok = true;
    const before = list.calls.length;
    await user.click(retry);

    await waitFor(() => expect(list.calls.length).toBeGreaterThan(before));
    expect(await screen.findByText('다시 받은 카테고리')).toBeInTheDocument();
    expect(screen.getByText('1개')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '다시 시도' })).not.toBeInTheDocument();
  });

  it('첫 로딩 중에는 「0개」 를 그리지 않고 받은 뒤 개수를 보인다 (WD-1035 리뷰)', async () => {
    const gate = createGate();
    const list = captureRequests('get', '/dataset-categories', async () => {
      await gate.promise;
      return HttpResponse.json([createCategory({ id: 1, name: '받은 카테고리' })]);
    });
    renderCategories([list.handler]);
    await waitFor(() => expect(list.calls.length).toBeGreaterThan(0));

    try {
      // 응답을 붙잡은 동안(스켈레톤) 개수가 없어야 한다 — 「0개」 가 거짓 개수로 읽히지 않게
      expect(screen.queryByText(COUNT)).not.toBeInTheDocument();
    } finally {
      gate.release();
    }
    expect(await screen.findByText('받은 카테고리')).toBeInTheDocument();
    expect(screen.getByText('1개')).toBeInTheDocument();
  });

  it('403 은 다시 시도 없이 권한 안내만 보이고 개수는 그리지 않는다', async () => {
    renderCategories([listHandler({ message: '권한이 없습니다' }, 403)]);

    expect(await screen.findByText('카테고리 목록을 볼 권한이 없습니다. 관리자에게 권한을 요청하세요.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '다시 시도' })).not.toBeInTheDocument();
    expect(screen.queryByText(COUNT)).not.toBeInTheDocument();
  });
});

/**
 * 낡은 목록 배너 (WD-1393) — E2E list-stale-banner.spec.ts 에서 옮김.
 * 새 카테고리를 만들면 목록이 무효화돼 재조회되므로, 그 재조회 GET 만 실패시켜 「보이는 행이 있는 채 재조회 실패」를 만든다.
 * 남긴 것: 다시 시도 뒤 초점(@input), 오프라인에서 멈춘 조회(@platform).
 */
describe('낡은 목록 배너 — 카테고리 (WD-1393)', () => {
  const BANNER_TEXT = '목록을 새로 불러오지 못했습니다.';
  type Mode = 'ok' | 500 | 403;

  /** 카테고리 GET 의 응답 모드를 시험 중간에 바꿀 수 있게 붙잡는다 — firstEmpty 면 정상일 때도 빈 목록 */
  function mockCategories(opts: { firstEmpty?: boolean } = {}) {
    const state = { mode: 'ok' as Mode };
    const list = captureRequests('get', '/dataset-categories', () => {
      if (state.mode === 'ok') return HttpResponse.json(opts.firstEmpty ? [] : createCategories());
      return HttpResponse.json({ message: '실패' }, { status: state.mode });
    });
    const post = captureRequests('post', '/dataset-categories', () => HttpResponse.json(createCategory({ id: 99, name: '신규' })));
    return { state, list, post };
  }

  /** 새 카테고리를 만들어 목록 무효화(재조회)를 일으킨다 */
  async function createViaDialog(user: ScreenResult['user']) {
    await user.click(headerCreateButton());
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText(/^이름/), '신규');
    await user.click(within(dialog).getByRole('button', { name: '만들기' }));
  }

  /** 낡은 목록 배너(role=status) — 문구로 찾는다 */
  const banner = (text = BANNER_TEXT) => screen.queryAllByRole('status').find((s) => s.textContent?.includes(text));

  it('보이는 행이 있는 채 재조회가 실패하면 배너가 뜨고 행은 남는다', async () => {
    const m = mockCategories();
    const { user } = renderCategories([m.post.handler, m.list.handler]);
    await screen.findByRole('cell', { name: '소방 데이터' });

    m.state.mode = 500;
    await createViaDialog(user);

    await waitFor(() => expect(banner()).toBeDefined());
    expect(within(banner() as HTMLElement).getByRole('button', { name: '다시 시도' })).toBeInTheDocument();
    expect(screen.getByRole('cell', { name: '소방 데이터' })).toBeInTheDocument();
  });

  it('403 재조회 실패는 다시 시도 없이 권한 안내 배너로 남는다', async () => {
    const m = mockCategories();
    const { user } = renderCategories([m.post.handler, m.list.handler]);
    await screen.findByRole('cell', { name: '소방 데이터' });

    m.state.mode = 403;
    await createViaDialog(user);

    // 403 은 다시 해도 같으므로 「다시 시도」 없이 권한 안내만 남긴다 — 낡은 행이 최신처럼 보이지 않게
    await waitFor(() => expect(banner('목록을 새로 불러올 권한이 없습니다.')).toBeDefined());
    expect(within(banner('목록을 새로 불러올 권한이 없습니다.') as HTMLElement).queryByRole('button', { name: '다시 시도' })).not.toBeInTheDocument();
    expect(banner()).toBeUndefined();
    expect(screen.getByRole('cell', { name: '소방 데이터' })).toBeInTheDocument();
  });

  it('빈 목록의 재조회가 실패하면 배너 없이 오류 행이 빈 상태 문구를 대신하고, 다시 시도는 실제로 재조회한다 (WD-1422)', async () => {
    const m = mockCategories({ firstEmpty: true });
    const { user } = renderCategories([m.post.handler, m.list.handler]);
    expect(await screen.findByText('카테고리가 없습니다.')).toBeInTheDocument();

    m.state.mode = 500;
    await createViaDialog(user);

    // 캐시된 [] 위 재조회 실패 — 보이는 행이 없으니 배너가 아니라 오류 행. 「없습니다」만 남으면 0건으로 오해된다
    await waitFor(() => expect(screen.getByRole('button', { name: '다시 시도' })).toBeInTheDocument());
    expect(banner()).toBeUndefined();
    expect(screen.queryByText('카테고리가 없습니다.')).not.toBeInTheDocument();
    expect(await screen.findByRole('alert')).toHaveTextContent('실패');

    // 「다시 시도」를 누르면 실제로 목록 GET 이 한 번 더 나간다 — 버튼이 장식이 아님
    const before = m.list.calls.length;
    await user.click(screen.getByRole('button', { name: '다시 시도' }));
    await waitFor(() => expect(m.list.calls.length).toBeGreaterThan(before));
    expect(await screen.findByRole('alert')).toHaveTextContent('실패');
    expect(screen.getByRole('button', { name: '다시 시도' })).toBeInTheDocument();
  });
});

/**
 * 수정 창의 편집 충돌 보호(WD-1953) — 상태를 가진 가짜 서버로 「창을 연 사이 남이 바꾼 값」을 흉내 낸다.
 * 서버는 expected 가 지금 값과 다르면 409 EDIT_CONFLICT, 다른 카테고리와 이름이 같으면 code 없는 409 를 낸다.
 */
describe('카테고리 관리 — 수정 충돌 보호 (WD-1953)', () => {
  const CONFLICT_MESSAGE = '이 카테고리는 편집을 시작한 뒤 다른 곳에서 변경되었습니다. 다시 불러온 뒤 저장하세요.';
  const CONFLICT_TITLE = '다른 곳에서 먼저 변경되었습니다';
  const DUP = '이미 사용 중인 카테고리 이름입니다.';

  type PutBody = { name: string; description?: string; expected?: { name: string; description: string | null } };

  function fakeServer() {
    const state = {
      rows: createCategories(),
      puts: [] as PutBody[],
      /** 있으면 PUT 응답을 붙잡는다 */
      putGate: null as Promise<void> | null,
      /** 있으면 목록 응답을 붙잡는다 */
      listGate: null as Promise<void> | null,
      listCalls: 0,
      /** 참이면 목록 조회가 500 */
      listFails: false,
    };
    const handlers = [
      http.get(`${API}/dataset-categories`, async () => {
        state.listCalls += 1;
        if (state.listFails) return HttpResponse.json({ message: '목록 조회 실패' }, { status: 500 });
        const rows = state.rows;
        if (state.listGate) await state.listGate;
        return HttpResponse.json(rows);
      }),
      http.put(`${API}/dataset-categories/:id`, async ({ params, request }) => {
        const body = (await request.json()) as PutBody;
        state.puts.push(body);
        if (state.putGate) await state.putGate;
        const id = Number(params.id);
        const current = state.rows.find((c) => c.id === id);
        const { expected } = body;
        if (current && expected && (expected.name !== current.name || expected.description !== current.description)) {
          return HttpResponse.json({ code: 'EDIT_CONFLICT', message: CONFLICT_MESSAGE }, { status: 409 });
        }
        if (state.rows.some((c) => c.id !== id && c.name === body.name)) {
          return HttpResponse.json({ status: 409, message: 'Category name already exists' }, { status: 409 });
        }
        state.rows = state.rows.map((c) =>
          c.id === id ? { ...c, name: body.name, description: body.description ?? null } : c,
        );
        return HttpResponse.json({});
      }),
    ];
    /** 다른 세션이 1번 카테고리를 바꾼다 */
    const otherEdits = (name = '남이 바꾼 이름', description = '남이 바꾼 설명') => {
      state.rows = state.rows.map((c) => (c.id === 1 ? { ...c, name, description } : c));
    };
    return { state, handlers, otherEdits };
  }

  async function openEdit(user: ScreenResult['user'], name = '소방 데이터') {
    await user.click(await screen.findByRole('button', { name: `${name} 편집` }));
    return screen.findByRole('dialog');
  }
  const nameInput = (dialog: HTMLElement) => within(dialog).getByLabelText(/^이름/);
  const descInput = (dialog: HTMLElement) => within(dialog).getByLabelText('설명');
  const save = (user: ScreenResult['user'], dialog: HTMLElement) =>
    user.click(within(dialog).getByRole('button', { name: '수정' }));

  /** 열고 → 남이 바꾸고 → 이름을 고쳐 저장 → 충돌 창까지 */
  async function reachConflict(myName = '내 이름') {
    const server = fakeServer();
    const view = renderCategories(server.handlers);
    const dialog = await openEdit(view.user);
    server.otherEdits();
    await fill(view.user, nameInput(dialog), myName);
    await save(view.user, dialog);
    const alert = await screen.findByRole('alertdialog');
    return { ...server, ...view, dialog, alert };
  }

  it('저장 본문의 expected 는 창을 열 때 본 값이다 — 그 뒤 목록이 새 값을 받아 와도 그대로다', async () => {
    const server = fakeServer();
    const { user, queryClient } = renderCategories(server.handlers);
    const dialog = await openEdit(user);
    server.otherEdits();
    await queryClient.refetchQueries({ queryKey: ['categories'] });
    await fill(user, nameInput(dialog), '내 이름');
    await save(user, dialog);

    await waitFor(() => expect(server.state.puts).toHaveLength(1));
    expect(server.state.puts[0]).toEqual({
      name: '내 이름',
      description: '소방 관련 데이터 카테고리',
      expected: { name: '소방 데이터', description: '소방 관련 데이터 카테고리' },
    });
  });

  it('EDIT_CONFLICT 409 면 충돌 창을 띄우고 이름 칸 오류·토스트는 없다', async () => {
    const { alert, dialog } = await reachConflict();

    expect(within(alert).getByText(CONFLICT_TITLE)).toBeInTheDocument();
    expect(nameInput(dialog)).not.toHaveAttribute('aria-invalid', 'true');
    await expectNoToast();
  });

  it('「다시 불러오기」는 창을 연 채 최신 값을 채우고, 이어 저장하면 새 값이 expected 로 간다', async () => {
    const { alert, dialog, user, state } = await reachConflict();
    await user.click(within(alert).getByRole('button', { name: '다시 불러오기' }));

    await findToast('최신 내용을 불러왔습니다.');
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(nameInput(dialog)).toHaveValue('남이 바꾼 이름');
    expect(descInput(dialog)).toHaveValue('남이 바꾼 설명');

    await fill(user, nameInput(dialog), '다시 고친 이름');
    await save(user, dialog);
    await waitFor(() => expect(state.puts).toHaveLength(2));
    expect(state.puts[1].expected).toEqual({ name: '남이 바꾼 이름', description: '남이 바꾼 설명' });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('「다시 불러오기」 때 카테고리가 지워졌으면 안내하고 두 창을 닫는다', async () => {
    const { alert, user, state } = await reachConflict();
    state.rows = state.rows.filter((c) => c.id !== 1);
    await user.click(within(alert).getByRole('button', { name: '다시 불러오기' }));

    await findToast('카테고리를 찾을 수 없습니다. 이미 삭제되었을 수 있습니다.');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('「내 변경으로 덮어쓰기」는 expected 없이 저장하고 두 창을 닫는다', async () => {
    const { alert, user, state } = await reachConflict();
    await user.click(within(alert).getByRole('button', { name: '내 변경으로 덮어쓰기' }));

    await findToast('카테고리가 수정되었습니다.');
    expect(state.puts).toHaveLength(2);
    expect(state.puts[1]).not.toHaveProperty('expected');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('덮어쓰기가 이름 중복이면 충돌 창이 닫히고 이름 칸에 오류와 포커스가 간다', async () => {
    const { alert, dialog, user } = await reachConflict('통계 데이터');
    await user.click(within(alert).getByRole('button', { name: '내 변경으로 덮어쓰기' }));

    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(within(dialog).getByRole('alert')).toHaveTextContent(DUP);
    await waitFor(() => expect(nameInput(dialog)).toHaveFocus());
  });

  it('「계속 편집」은 입력을 남긴다', async () => {
    const { alert, dialog, user } = await reachConflict();
    await user.click(within(alert).getByRole('button', { name: '계속 편집' }));

    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(nameInput(dialog)).toHaveValue('내 이름');
  });

  it('저장 중 창을 닫고 다른 카테고리를 연 뒤 온 충돌은 창 없이 카테고리 이름을 넣은 토스트로 알린다', async () => {
    const server = fakeServer();
    const gate = createGate();
    server.state.putGate = gate.promise;
    const { user } = renderCategories(server.handlers);
    const first = await openEdit(user);
    server.otherEdits();
    await fill(user, nameInput(first), '내 이름');
    await save(user, first);
    await waitFor(() => expect(server.state.puts).toHaveLength(1));
    await user.click(within(first).getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    const second = await openEdit(user, '통계 데이터');

    gate.release();

    // 떠난 뒤 온 실패라 어느 카테고리인지 알림에 담는다 — 표에 남아 있는 원래 이름으로
    await findToast(`「소방 데이터」 카테고리 수정에 실패했습니다 — 사유: ${CONFLICT_MESSAGE}`);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(nameInput(second)).toHaveValue('통계 데이터');
  });

  it('저장 중 다른 카테고리를 연 뒤 온 성공은 새 창을 닫지 않고 저장한 행만 고친다', async () => {
    const server = fakeServer();
    const gate = createGate();
    server.state.putGate = gate.promise;
    const { user } = renderCategories(server.handlers);
    const first = await openEdit(user);
    await fill(user, nameInput(first), '내 이름');
    await save(user, first);
    await waitFor(() => expect(server.state.puts).toHaveLength(1));
    await user.click(within(first).getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    const second = await openEdit(user, '통계 데이터');
    // 재조회를 붙잡아 캐시에 먼저 반영한 값만 본다
    const listGate = createGate();
    server.state.listGate = listGate.promise;

    gate.release();

    await findToast('카테고리가 수정되었습니다.');
    expect(nameInput(second)).toHaveValue('통계 데이터');
    expect(await screen.findByRole('cell', { name: '내 이름', hidden: true })).toBeInTheDocument();
    expect(screen.getByRole('cell', { name: '통계 데이터', hidden: true })).toBeInTheDocument();
    listGate.release();
  });

  it('저장 뒤 목록 재조회가 멈춰 있어도 다시 연 창에 저장한 값이 있고 expected 도 그 값이다', async () => {
    const server = fakeServer();
    const { user } = renderCategories(server.handlers);
    const dialog = await openEdit(user);
    const listGate = createGate();
    server.state.listGate = listGate.promise;
    await fill(user, nameInput(dialog), '내 이름');
    await fill(user, descInput(dialog), '내 설명');
    await save(user, dialog);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    const again = await openEdit(user, '내 이름');
    expect(nameInput(again)).toHaveValue('내 이름');
    expect(descInput(again)).toHaveValue('내 설명');
    await save(user, again);
    await waitFor(() => expect(server.state.puts).toHaveLength(2));
    expect(server.state.puts[1].expected).toEqual({ name: '내 이름', description: '내 설명' });
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    listGate.release();
  });

  it('저장 중 닫고 같은 카테고리를 다시 연 뒤 앞 저장이 성공하면 기준을 저장한 값으로 올린다', async () => {
    const server = fakeServer();
    const gate = createGate();
    server.state.putGate = gate.promise;
    const { user } = renderCategories(server.handlers);
    const first = await openEdit(user);
    await fill(user, nameInput(first), '첫 이름');
    await save(user, first);
    await waitFor(() => expect(server.state.puts).toHaveLength(1));
    await user.click(within(first).getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    const again = await openEdit(user);
    await fill(user, descInput(again), '더 쓴 설명');

    gate.release();
    await findToast('카테고리가 수정되었습니다.');
    server.state.putGate = null;

    // 고치지 않은 이름 칸은 저장한 값, 고친 설명 칸은 그대로
    await waitFor(() => expect(nameInput(again)).toHaveValue('첫 이름'));
    expect(descInput(again)).toHaveValue('더 쓴 설명');
    await save(user, again);

    await waitFor(() => expect(server.state.puts).toHaveLength(2));
    expect(server.state.puts[1]).toEqual({
      name: '첫 이름',
      description: '더 쓴 설명',
      expected: { name: '첫 이름', description: '소방 관련 데이터 카테고리' },
    });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('저장 중에도 「수정」 버튼이 초점을 지킨다 — 충돌 창이 닫힐 때 돌아갈 자리', async () => {
    const server = fakeServer();
    const gate = createGate();
    server.state.putGate = gate.promise;
    const { user } = renderCategories(server.handlers);
    const dialog = await openEdit(user);
    server.otherEdits();
    await fill(user, nameInput(dialog), '내 이름');
    const submit = within(dialog).getByRole('button', { name: '수정' });
    submit.focus();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(server.state.puts).toHaveLength(1));

    await waitFor(() => expect(submit).toHaveAttribute('aria-disabled', 'true'));
    expect(submit).toBeEnabled();
    expect(submit).toHaveFocus();
    // 잠긴 동안 다시 눌러도 보내지 않는다
    await user.keyboard('{Enter}');
    gate.release();
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '계속 편집' }));

    await waitFor(() => expect(submit).toHaveFocus());
    expect(server.state.puts).toHaveLength(1);
  });

  it('저장 중에 이름을 비운 뒤 온 충돌에서 덮어쓰면 충돌 창이 닫히고 이름 칸에 오류와 포커스가 간다', async () => {
    const server = fakeServer();
    const gate = createGate();
    server.state.putGate = gate.promise;
    const { user } = renderCategories(server.handlers);
    const dialog = await openEdit(user);
    server.otherEdits();
    await fill(user, nameInput(dialog), '내 이름');
    await save(user, dialog);
    await waitFor(() => expect(server.state.puts).toHaveLength(1));
    await user.clear(nameInput(dialog));
    gate.release();
    const alert = await screen.findByRole('alertdialog');

    await user.click(within(alert).getByRole('button', { name: '내 변경으로 덮어쓰기' }));

    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(within(dialog).getByRole('alert')).toHaveTextContent('카테고리 이름을 입력해주세요.');
    await waitFor(() => expect(nameInput(dialog)).toHaveFocus());
    expect(server.state.puts).toHaveLength(1);
  });

  it('「다시 불러오기」 조회가 실패하면 토스트로 알리고 충돌 창이 남는다', async () => {
    const { alert, dialog, user, state } = await reachConflict();
    state.listFails = true;
    await user.click(within(alert).getByRole('button', { name: '다시 불러오기' }));

    await findToast('목록 조회 실패');
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    expect(nameInput(dialog)).toHaveValue('내 이름');
  });
});

/**
 * 머무는 동안의 동기화(WD-1600) — 다른 세션이 만든 카테고리가 화면을 떠나지 않고도 60초 안팎에 보여야 한다.
 * fake timers 는 이 describe 안에서만 켠다(shouldAdvanceTime — MSW·Testing Library 의 실제 대기가 멈추지 않게). 끝나면 실제 시계로 되돌린다.
 */
describe('카테고리 관리 — 다른 세션 변경 반영 (WD-1600)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  /** 첫 조회는 3개, 그 뒤 조회는 「동기화테스트」가 더해진 4개를 돌려주는 핸들러 */
  function syncedListHandler(): RequestHandler {
    let calls = 0;
    return http.get(`${API}/dataset-categories`, () => {
      calls += 1;
      const base = createCategories();
      return HttpResponse.json(
        calls === 1 ? base : [...base, createCategory({ id: 4, name: '동기화테스트', description: '다른 세션이 만듦' })],
      );
    });
  }

  it('머무는 동안 60초가 지나면 다른 세션이 만든 카테고리가 보인다', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    renderCategories([syncedListHandler()]);

    expect(await screen.findByText('3개')).toBeInTheDocument();
    expect(screen.queryByRole('cell', { name: '동기화테스트' })).not.toBeInTheDocument();

    await vi.advanceTimersByTimeAsync(60_000);

    expect(await screen.findByRole('cell', { name: '동기화테스트' })).toBeInTheDocument();
    expect(screen.getByText('4개')).toBeInTheDocument();
    // 배경 재조회는 로딩 상태를 세우지 않는다 — 제목이 그대로 있다
    expect(screen.getByRole('heading', { name: '카테고리 관리' })).toBeInTheDocument();
  });

  it('재조회 뒤에도 검색어가 유지된다', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderCategories([syncedListHandler()]);
    await screen.findByText('3개');

    await user.type(screen.getByLabelText('카테고리 검색'), '동기');
    await vi.advanceTimersByTimeAsync(60_000);

    expect(await screen.findByRole('cell', { name: '동기화테스트' })).toBeInTheDocument();
    expect(screen.queryByRole('cell', { name: '소방 데이터' })).not.toBeInTheDocument();
    expect(screen.getByLabelText('카테고리 검색')).toHaveValue('동기');
  });
});
