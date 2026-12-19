/**
 * 감사 로그 화면(AuditLogListPage) 화면 테스트 — E2E audit-logs*.spec.ts 에서 happy-dom 으로 충분히 잴 수 있는 것을 옮겼다(WD-1434).
 *
 * 무엇을: 목록·상세 대화상자·액션/리소스 한글 라벨·필터(액션/리소스/결과/사용자/날짜/검색)·주소(쿼리) 상태·조회 실패 안내·검색어 길이 상한·
 *   페이지네이션의 payload(요청 쿼리)와 화면 반영.
 * 왜 vitest 인가: 전부 「요청 쿼리가 맞는가 / 응답이 화면 문구로 바뀌는가 / 주소가 바뀌는가」라 happy-dom + MSW 로 잴 수 있다.
 *   포커스 이동·복원, 뷰포트 안 대화상자 스크롤, 오프라인 전환, 새로고침 같은 브라우저 전용 검증은 E2E 에 남겼다(@input·@layout·@platform).
 * 원칙: 구현을 되돌리면 깨지도록 문구·쿼리 값을 정확히 단언한다. 변이 검증(구현을 일부러 깨 보는 확인)은 시험마다가 아니라
 *   동작 묶음별로 했다(PR·작업 보고서 참고). 「일어나지 않았다」를 보는 실시간 대기 단언은 거짓 통과를 막는 장치가 아니라
 *   「그 사이 일어나지 않았다」만 지킨다.
 */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import type { UserEvent } from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterEach, beforeAll, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest';

import type { AuthContextValue } from '@/hooks/auth-context-value';
import { renderScreen } from '@/test/renderScreen';
import type { AuditLogResponse } from '@/types/auditLog';
import type { UserResponse } from '@/types/auth';

import { createAuditLog, createAuditLogs } from '../../../e2e/factories/admin.factory';
import { createUser } from '../../../e2e/factories/auth.factory';
import { createPageResponse } from '../../../e2e/fixtures/api-mock';
import { createGate, sleep } from './adminShared.test-helpers';
import AuditLogListPage from './AuditLogListPage';

// cmdk(사용자 검색형 선택)·Radix Select(페이지당)가 쓰는 브라우저 API 가 happy-dom 에 없을 때만 최소 스텁을 둔다(searchable-select.test.tsx 와 같은 방식)
beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  Element.prototype.scrollIntoView ??= () => {};
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.setPointerCapture ??= () => {};
  Element.prototype.releasePointerCapture ??= () => {};
});

const AUDIT_API = '/api/v1/admin/audit-logs';
const AUDIT_PATH = '/admin/audit-logs';

/** 사용자 필터 목록 기본값 — E2E setupAuditLogMocks 와 같은 두 명(id 1·2) */
const DEFAULT_USERS = [
  createUser({ id: 1, name: '관리자', username: 'admin', email: 'admin@example.com' }),
  createUser({ id: 2, name: '테스트 사용자', username: 'testuser', email: 'test@example.com' }),
];

interface AuditSetup {
  /** 시작 주소(기본 /admin/audit-logs) */
  path?: string;
  /** 목록 응답에 실을 행(기본 5건) — respond 를 주면 쓰지 않는다 */
  logs?: AuditLogResponse[];
  /** 응답 페이지 정보 덮어쓰기(totalElements·totalPages·page) */
  pageInfo?: { page?: number; size?: number; totalElements?: number; totalPages?: number };
  /** 목록 응답을 직접 정한다 — 요청 쿼리를 보고 응답을 바꾸거나 오류·지연을 줄 때 */
  respond?: (query: URLSearchParams) => Response | Promise<Response>;
  /** 사용자 목록(기본 2명). 'error' 면 500 */
  users?: UserResponse[] | 'error';
  /** 내 권한 코드(기본 user:read·audit:read). Promise 를 주면 그 Promise 가 풀릴 때까지 응답을 붙잡는다 */
  permissions?: string[] | Promise<string[]>;
  auth?: Partial<AuthContextValue>;
}

/**
 * 감사 로그 화면을 올린다 — 목록·사용자·내 권한 API 를 MSW 로 막고, 목록 요청의 쿼리를 모두 기록한다.
 * 기본 인증은 ADMIN(E2E setupAdminAuth 와 같다). 처리하지 않은 요청은 afterEach 에서 실패한다.
 */
function renderAudit(opts: AuditSetup = {}) {
  const { path = AUDIT_PATH, logs = createAuditLogs(5), pageInfo, respond, users = DEFAULT_USERS, auth } = opts;
  const permissions = opts.permissions ?? ['user:read', 'audit:read'];
  const queries: URLSearchParams[] = [];
  const view = renderScreen(<AuditLogListPage />, {
    path,
    auth: { isAdmin: true, ...auth },
    handlers: [
      http.get(AUDIT_API, ({ request }) => {
        const query = new URL(request.url).searchParams;
        queries.push(query);
        return respond ? respond(query) : HttpResponse.json(createPageResponse(logs, pageInfo));
      }),
      // 사용자 필터는 검색어를 서버(GET /users?search=)로 보낸다(WD-1413) — 모킹도 검색어가 있으면 이름·아이디·메일에 든 사용자만 돌려줘
      // 서버 검색 뒤의 동작(첫 100명 밖 사용자 찾기 포함)을 그대로 잰다. 검색어가 없으면 전체(첫 100명)다.
      http.get('/api/v1/users', ({ request }) => {
        if (users === 'error') return HttpResponse.json({ message: '서버 오류' }, { status: 500 });
        const search = new URL(request.url).searchParams.get('search')?.toLowerCase();
        const matched = search
          ? users.filter((u) => [u.name, u.username, u.email].some((v) => v?.toLowerCase().includes(search)))
          : users;
        return HttpResponse.json(createPageResponse(matched));
      }),
      http.get('/api/v1/auth/me/permissions', async () => HttpResponse.json(await permissions)),
    ],
  });
  return { ...view, queries, last: () => queries.at(-1) };
}

/** 오류 응답 본문 — 문구만 싣는다(ErrorResponse 의 message) */
const messageBody = (message: string) => ({ message });

/** 미등록 액션·리소스는 console.warn('[AuditLog] …') 을 남긴다 — 그 경고만 모아 보여 주는 함수를 돌려준다 */
let warnSpy: MockInstance<typeof console.warn>;
const auditWarnings = () =>
  warnSpy.mock.calls.map((c) => String(c[0])).filter((m) => m.startsWith('[AuditLog]'));

beforeEach(() => {
  // 알 수 없는 enum 시험이 아닌 곳의 경고 소음을 막으면서, 경고 호출은 그대로 기록한다
  warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  warnSpy.mockRestore();
});

/** 사용자 이름(첫 칸 텍스트)으로 데이터 행을 찾는다 — 같은 글자가 설명 칸에 겹쳐도 사용자 칸 정확 일치로 고른다 */
function rowOf(username: string): HTMLElement {
  const row = screen.getByRole('cell', { name: username }).closest('tr');
  if (!row) throw new Error(username + ' 행을 찾지 못했다');
  return row;
}

/** 행 하나를 눌러 상세 대화상자를 열고 대화상자를 돌려준다 */
async function openDetail(user: UserEvent, username: string): Promise<HTMLElement> {
  // 목록 응답이 도착해 행이 그려질 때까지 기다린 뒤 누른다
  await screen.findByRole('cell', { name: username });
  await user.click(rowOf(username));
  return screen.findByRole('dialog');
}

/** 열린 상세 대화상자를 Esc 로 닫고 사라질 때까지 기다린다 */
async function closeDetail(user: UserEvent) {
  await user.keyboard('{Escape}');
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
}

/** 필터(콤보박스)를 열어 옵션을 고른다 — group 을 주면 그 그룹 안에서 고른다 */
async function pickOption(user: UserEvent, filterName: string, optionName: string, group?: string) {
  await user.click(screen.getByRole('combobox', { name: filterName }));
  const scope = group ? within(screen.getByRole('group', { name: group })) : screen;
  await user.click(scope.getByRole('option', { name: optionName }));
}

/** 표 조회 실패 행이 라이브 리전(alert|status)에 문구를 드러냈는지 확인한다(DelayedStatus 의 낭독 지연 뒤) — E2E expectTableErrorAlert 와 같은 기준 */
async function expectTableError(message: string, opts: { action?: string; tone?: 'error' | 'muted' } = {}) {
  const role = opts.tone === 'muted' ? 'status' : 'alert';
  const table = screen.getByRole('table', { name: '감사 로그' });
  const live = await within(table).findByRole(role);
  await waitFor(() => expect(within(table).getByRole(role)).toHaveTextContent(message));
  expect(live).toHaveAttribute('aria-live', role === 'alert' ? 'assertive' : 'polite');
  // 오류 안내가 alert 이면 muted 용 status 가 겹치지 않고, muted 이면 assertive alert 이 함께 뜨지 않는다(이중 낭독 방지)
  if (role === 'status') expect(screen.queryByRole('alert')).toBeNull();
  // 동작 버튼은 라이브 리전 밖(셀 안)에 있다
  if (opts.action) {
    expect(within(table).getByRole('button', { name: opts.action })).toBeInTheDocument();
    expect(within(live).queryByRole('button')).toBeNull();
  }
}

/** 시작·종료 날짜 칸 */
const startInput = () => screen.getByLabelText('시작 날짜');
const endInput = () => screen.getByLabelText('종료 날짜');
const setDate = (input: HTMLElement, value: string) => fireEvent.change(input, { target: { value } });
const searchInput = () => screen.getByPlaceholderText('설명으로 검색...');

/**
 * 재조회가 부하에 밀릴 수 있는 단언의 대기 한도(WD-1481) — 전체 vitest 병렬 실행에서는 필터 변경 뒤 재조회·렌더가 기본 1초를 넘겨
 * 가끔 실패했다. 한도만 늘릴 뿐 통과하는 즉시 끝나므로 평소 시험 시간은 그대로고(실제 회귀면 단언당 최대 5초 — 시험 한도 30초 안에 원인 단언이 보고되게 5초로 정했다), 문구·쿼리 값 단언은 그대로 정확하다.
 */
const SLOW_FIND = { timeout: 5_000 };

/** 모든 감사 로그 조회 쿼리 중 마지막이 어떤 값인지 기다려 확인한다(디바운스·재조회 도착 대기) */
const expectLastQuery = (queries: URLSearchParams[], key: string, value: string | null) =>
  waitFor(() => expect(queries.at(-1)?.get(key) ?? null).toBe(value));

describe('감사 로그 — 목록·검색·날짜 필터', () => {
  it('목록: 표 머리글·데이터 행 5개·사용자·설명·성공 배지와 필터 기본 칸이 보인다 (사용자 필터 #89·검색창 placeholder 포함)', async () => {
    renderAudit({ logs: createAuditLogs(5) });

    // createAuditLogs(5): username='testuser', description='감사 로그 1'~'감사 로그 5'
    expect(await screen.findByText('감사 로그 1')).toBeInTheDocument();
    for (const name of ['시간', '사용자', '액션', '리소스', '결과']) {
      expect(screen.getByRole('columnheader', { name })).toBeInTheDocument();
    }
    // 헤더 1 + 데이터 5
    expect(screen.getAllByRole('row')).toHaveLength(6);
    expect(screen.getAllByRole('cell', { name: 'testuser' })).toHaveLength(5);
    expect(screen.getAllByText('성공')).toHaveLength(5);
    // 필터 기본 칸 — 각 칸의 기본 문구(전체 …)가 보인다
    expect(screen.getByRole('combobox', { name: '액션 유형 필터' })).toHaveTextContent('전체 액션');
    expect(screen.getByRole('combobox', { name: '결과 필터' })).toHaveTextContent('전체 결과');
    expect(screen.getByRole('combobox', { name: '리소스 필터' })).toHaveTextContent('전체 리소스');
    expect(screen.getByRole('combobox', { name: '사용자 필터' })).toHaveTextContent('전체 사용자');
    expect(startInput()).toBeInTheDocument();
    expect(endInput()).toBeInTheDocument();
    // 사용자 필터가 별도 드롭다운으로 분리돼 검색창 placeholder 는 「설명으로 검색...」(#89)
    expect(searchInput()).toBeInTheDocument();
  });

  it('실패 행은 「실패」 배지로, SUCCESS 만 있으면 「성공」 배지로 보인다', async () => {
    renderAudit({ logs: [createAuditLog({ id: 1, result: 'SUCCESS', username: 'ok-user' }), createAuditLog({ id: 2, result: 'FAILURE', username: 'bad-user' })] });
    await screen.findByText('성공');
    expect(within(rowOf('ok-user')).getByText('성공')).toBeInTheDocument();
    expect(within(rowOf('bad-user')).getByText('실패')).toBeInTheDocument();
  });

  it('빈 목록이면 빈 상태 문구를 보이고 「필터 초기화」 는 없다', async () => {
    renderAudit({ logs: [] });
    expect(await screen.findByText('감사 로그가 없습니다.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '필터 초기화' })).toBeNull();
  });

  it('검색어 없이 날짜만 건 빈 결과에도 「필터 초기화」 가 있고, 검색어를 넣어도 같은 문구·버튼이다 (WD-15)', async () => {
    const { user } = renderAudit({ logs: [] });
    expect(await screen.findByText('감사 로그가 없습니다.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '필터 초기화' })).toBeNull();

    // 날짜만 건 경우 — 예전에는 검색어가 없으면 되돌릴 버튼이 아예 없었다
    setDate(startInput(), '2026-09-01');
    expect(await screen.findByText('조건에 맞는 감사 로그가 없습니다.', {}, SLOW_FIND)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '필터 초기화' }));
    await waitFor(() => expect(startInput()).toHaveValue(''), SLOW_FIND);
    // 입력칸이 비워진 것과 빈 목록 문구의 화면 반영은 별개다 — 초기화 뒤 화면 상태 갱신은 전환(startTransition)이라 전체 병렬 실행의 부하에서는
    // 기본 대기(1초)를 넘길 수 있다(WD-1481). 같은 조건의 목록은 캐시에서 다시 쓰여 새 요청이 없을 수 있으므로 요청 수가 아니라 문구를 넉넉히 기다린다.
    expect(await screen.findByText('감사 로그가 없습니다.', {}, SLOW_FIND)).toBeInTheDocument();

    // 검색어를 넣은 경우에도 같은 문구·같은 버튼 — 「검색 초기화」 로 갈리지 않는다(admin 과 통일)
    fireEvent.change(searchInput(), { target: { value: '없는설명' } });
    expect(await screen.findByRole('button', { name: '필터 초기화' }, SLOW_FIND)).toBeInTheDocument();
    expect(await screen.findByText('조건에 맞는 감사 로그가 없습니다.', {}, SLOW_FIND)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '검색 초기화' })).toBeNull();
  });

  it('검색어를 입력하면 디바운스 뒤 search 쿼리로 다시 조회하고 입력값은 유지된다', async () => {
    const { user, queries } = renderAudit({ logs: [createAuditLog({ id: 1, description: '감사 로그 1' })] });
    await screen.findByText('감사 로그 1');
    expect(queries[0].has('search')).toBe(false);

    await user.type(searchInput(), 'testuser');

    await expectLastQuery(queries, 'search', 'testuser');
    expect(searchInput()).toHaveValue('testuser');
  });

  it('여러 쪽이면 데이터 행 20개와 페이지네이션이 보인다', async () => {
    const logs = Array.from({ length: 20 }, (_, i) => createAuditLog({ id: i + 1 }));
    renderAudit({ logs, pageInfo: { totalElements: 50, totalPages: 3 } });

    await screen.findAllByRole('row');
    await waitFor(() => expect(screen.getAllByRole('row')).toHaveLength(21));
    expect(await screen.findByRole('navigation', { name: '페이지네이션' })).toBeInTheDocument();
  });

  it('시작·종료 날짜 입력이 로컬 자정/하루 끝의 UTC ISO(Z) startDate·endDate 로 실린다 (#164)', async () => {
    const { queries } = renderAudit({ logs: [createAuditLog({ id: 1 })] });
    await waitFor(() => expect(queries).toHaveLength(1));
    // 첫 화면 요청에는 날짜 쿼리가 없다
    expect(queries[0].has('startDate')).toBe(false);
    expect(queries[0].has('endDate')).toBe(false);

    setDate(startInput(), '2026-04-01');
    // TZ 가 Asia/Seoul(UTC+9)로 고정이라 로컬 자정 = 전날 15:00Z. 오프셋 없는 로컬 형식('...T00:00:00')으로 보내면 이 단언이 깨진다
    await expectLastQuery(queries, 'startDate', '2026-03-31T15:00:00.000Z');

    setDate(endInput(), '2026-04-30');
    // 종료일은 하루의 끝(23:59:59.999 로컬)이라 같은 날 14:59:59.999Z
    await expectLastQuery(queries, 'endDate', '2026-04-30T14:59:59.999Z');
    expect(queries.at(-1)?.get('startDate')).toBe('2026-03-31T15:00:00.000Z');
  });

  it('날짜 범위가 역전되면 조회를 보류하고 전용 안내를 보이며, 되돌리면 정상 조회로 복귀한다 (#541)', async () => {
    const { queries } = renderAudit({ logs: [createAuditLog({ id: 1 })] });
    await waitFor(() => expect(queries).toHaveLength(1));

    // 종료일을 먼저 이른 날짜로 — 이 시점엔 시작일이 비어 유효한 조회라 요청이 나간다
    setDate(endInput(), '2026-09-01');
    await expectLastQuery(queries, 'endDate', '2026-09-01T14:59:59.999Z');
    const beforeInvert = queries.length;

    // 시작일을 종료일보다 늦게 — 역전
    setDate(startInput(), '2026-09-08');
    // 「감사 로그가 없습니다」와 구분되는 인라인 경고와 표 안 전용 문구
    expect(await screen.findByRole('alert')).toHaveTextContent('날짜 범위가 올바르지 않습니다');
    expect(screen.getByText('날짜 범위가 올바르지 않아 조회할 수 없습니다.')).toBeInTheDocument();
    expect(screen.queryByText('감사 로그가 없습니다.')).toBeNull();
    // 역전 상태에서는 요청이 나가지 않는다(보류)
    await sleep(300);
    expect(queries).toHaveLength(beforeInvert);

    // 시작일을 다시 종료일 이전으로 — 경고가 사라지고 조회가 재개된다
    setDate(startInput(), '2026-08-01');
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(screen.queryByText('날짜 범위가 올바르지 않아 조회할 수 없습니다.')).toBeNull();
    await waitFor(() => expect(queries.length).toBeGreaterThan(beforeInvert));
  });

  it('날짜 범위가 역전되면 두 날짜 칸에 aria-invalid 와 오류 문구 연결(aria-describedby)을 주고, 되돌리면 뗀다 (WD-1574)', async () => {
    const { queries } = renderAudit({ logs: [createAuditLog({ id: 1 })] });
    await waitFor(() => expect(queries).toHaveLength(1));

    // 한쪽(종료일)만 입력한 상태는 역전이 아니므로 오류 속성이 없어야 한다
    setDate(endInput(), '2026-09-01');
    await expectLastQuery(queries, 'endDate', '2026-09-01T14:59:59.999Z');
    for (const input of [startInput(), endInput()]) {
      expect(input).not.toHaveAttribute('aria-invalid');
      expect(input).not.toHaveAttribute('aria-describedby');
    }

    // 시작일을 종료일보다 늦게 — 역전: 두 칸이 오류 상태이고 오류 문구(alert)를 가리킨다
    setDate(startInput(), '2026-09-08');
    const alert = await screen.findByRole('alert');
    expect(alert.id).not.toBe('');
    for (const input of [startInput(), endInput()]) {
      expect(input).toHaveAttribute('aria-invalid', 'true');
      expect(input).toHaveAttribute('aria-describedby', alert.id);
    }
    expect(document.getElementById(alert.id)).toHaveTextContent('시작일은 종료일 이전이어야 합니다');

    // 되돌리면 속성이 사라져야 한다(남으면 낭독기가 계속 오류라고 읽는다)
    setDate(startInput(), '2026-08-01');
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    for (const input of [startInput(), endInput()]) {
      expect(input).not.toHaveAttribute('aria-invalid');
      expect(input).not.toHaveAttribute('aria-describedby');
    }
  });
});

describe('감사 로그 — 행 상세 대화상자', () => {
  const longDescription =
    '파이프라인 실행: 데이터 수집 → 전처리 → 분석 → 저장 단계가 모두 완료되었습니다. 처리된 레코드 수: 100,000건. 소요 시간: 3분 45초.';

  it('행을 누르면 상세가 열려 description 전문·IP 주소·사용자 정보가 보인다', async () => {
    const { user } = renderAudit({
      logs: [createAuditLog({ id: 1, username: 'admin', description: longDescription, ipAddress: '192.168.1.100', result: 'SUCCESS' })],
    });
    await screen.findByRole('cell', { name: 'admin' });

    const dialog = await openDetail(user, 'admin');

    expect(within(dialog).getByText('감사 로그 상세')).toBeInTheDocument();
    // 목록 칸은 truncate 라 잘리므로 상세에서 전문을 보여야 한다
    expect(within(dialog).getByText(longDescription)).toBeInTheDocument();
    expect(within(dialog).getByText('192.168.1.100')).toBeInTheDocument();
  });

  it('닫기 버튼으로 닫히고, 닫기 버튼의 sr-only 텍스트는 한국어 「닫기」이다 (이슈 #53)', async () => {
    const { user } = renderAudit({ logs: createAuditLogs(1) });
    const dialog = await openDetail(user, 'testuser');

    // 영문 'Close' 가 아니라 한국어 앱과 일관된 「닫기」
    const closeButton = within(dialog).getByRole('button');
    expect(closeButton.querySelector('span.sr-only')?.textContent).toBe('닫기');

    await user.click(closeButton);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('metadata 가 있으면 JSON.stringify(…, null, 2) 모양 그대로 Metadata 상자에 보인다 (#71)', async () => {
    const metadata = { before: { name: 'old' }, after: { name: 'new' }, changedFields: ['name'] };
    const { user } = renderAudit({ logs: [createAuditLog({ id: 1, username: 'admin', metadata })] });
    await screen.findByRole('cell', { name: 'admin' });

    const dialog = await openDetail(user, 'admin');

    expect(within(dialog).getByText('Metadata')).toBeInTheDocument();
    const region = within(dialog).getByRole('region', { name: '변경 내용(Metadata)' });
    expect(region.tagName).toBe('PRE');
    expect(region.textContent).toBe(JSON.stringify(metadata, null, 2));
  });

  it('metadata 가 null 이면 Metadata 섹션이 없다 (#71)', async () => {
    const { user } = renderAudit({ logs: [createAuditLog({ id: 1, username: 'admin', metadata: null })] });
    await screen.findByRole('cell', { name: 'admin' });
    const dialog = await openDetail(user, 'admin');
    expect(within(dialog).queryByText('Metadata')).toBeNull();
  });

  it('User Agent 가 있으면 라벨과 값이 보이고, null 이면 섹션이 없다 (#71)', async () => {
    const ua = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/130.0.0.0 Safari/537.36';
    const { user } = renderAudit({
      logs: [createAuditLog({ id: 1, username: 'with-ua', userAgent: ua }), createAuditLog({ id: 2, username: 'no-ua', userAgent: null })],
    });
    await screen.findByRole('cell', { name: 'with-ua' });

    let dialog = await openDetail(user, 'with-ua');
    expect(within(dialog).getByText('User Agent')).toBeInTheDocument();
    expect(within(dialog).getByText(ua)).toBeInTheDocument();
    await closeDetail(user);

    dialog = await openDetail(user, 'no-ua');
    expect(within(dialog).queryByText('User Agent')).toBeNull();
  });

  it('Metadata 의 숨은 글자(RLO·ZWSP)는 \\uXXXX 텍스트로 보이고 실제 제어 글자는 남지 않는다 (WD-1031)', async () => {
    const metadata = { name: '연결\u200B이름', baseUrl: 'https://evil.example.com/a\u202Emoc.knab' };
    const { user } = renderAudit({ logs: [createAuditLog({ id: 1, username: 'admin', metadata })] });
    await screen.findByRole('cell', { name: 'admin' });

    const dialog = await openDetail(user, 'admin');
    const text = within(dialog).getByRole('region', { name: '변경 내용(Metadata)' }).textContent ?? '';

    expect(text).toContain('\\u202E');
    expect(text).toContain('\\u200B');
    expect(text).not.toContain('\u202E');
    expect(text).not.toContain('\u200B');
    expect(text).toContain('https://evil.example.com/a');
    expect(text).toContain('moc.knab');
  });

  it('변경 요약·접근 요약 줄의 숨은 글자도 \\uXXXX 로 보인다 — Metadata 상자만 고치면 요약 줄에서 이름이 뒤집혀 보였다 (WD-1031 code-review)', async () => {
    const { user } = renderAudit({
      logs: [
        createAuditLog({
          id: 1,
          username: 'updater',
          actionType: 'ROLE_UPDATE',
          resource: 'role',
          metadata: { before: { name: 'ANALYST' }, after: { name: 'admin\u202Eresu' } },
        }),
        createAuditLog({
          id: 2,
          username: 'reader',
          actionType: 'DATASET_ACCESS_DENIED',
          resource: 'dataset',
          metadata: { action: 'EXPORT', tableName: 'sales\u200Bdata' },
        }),
      ],
    });
    await screen.findByRole('cell', { name: 'updater' });

    let dialog = await openDetail(user, 'updater');
    const change = within(dialog).getByTestId('audit-change-summary');
    expect(change).toHaveTextContent('admin\\u202Eresu');
    expect(change.textContent).not.toContain('\u202E');
    await closeDetail(user);

    dialog = await openDetail(user, 'reader');
    const access = within(dialog).getByTestId('audit-access-summary');
    expect(access).toHaveTextContent('sales\\u200Bdata');
    expect(access.textContent).not.toContain('\u200B');
  });

  it('목록·상세의 사용자·설명·리소스 ID·에러·User Agent 도 숨은 글자를 \\uXXXX 로 보인다 (WD-1056)', async () => {
    const rlo = '\u202E';
    const zwsp = '\u200B';
    const { user } = renderAudit({
      logs: [
        createAuditLog({
          id: 1,
          username: 'ad' + zwsp + 'min',
          description: 'API 연결 생성: 숨은' + zwsp + '글자' + rlo + '연결',
          resourceId: '12' + rlo + '34',
          errorMessage: '실패' + rlo + '원인\n\tat Foo.bar',
          userAgent: 'Mozilla' + zwsp + '/5.0',
          result: 'FAILURE',
        }),
        createAuditLog({ id: 2, username: 'plain', description: null }),
      ],
    });
    await screen.findByRole('cell', { name: 'plain' });

    // 목록 1행: 이스케이프된 텍스트만 있고 실제 제어 글자는 없다
    const row1 = screen.getAllByRole('row')[1];
    expect(row1).toHaveTextContent('ad\\u200Bmin');
    const rowText = row1.textContent ?? '';
    expect(rowText).toContain('API 연결 생성: 숨은\\u200B글자\\u202E연결');
    expect(rowText).not.toContain(rlo);
    expect(rowText).not.toContain(zwsp);

    // 목록 2행: 숨은 글자가 없는 값과 null 설명(-)은 그대로
    const row2 = screen.getAllByRole('row')[2];
    expect(row2).toHaveTextContent('plain');
    expect(within(row2).getAllByRole('cell')[4].textContent).toBe('-');

    // 상세 창: 다섯 칸 모두 이스케이프, 리소스 ID 의 RLO 도 괄호 안에 텍스트로 갇힌다
    await user.click(row1);
    const dialog = await screen.findByRole('dialog');
    const text = dialog.textContent ?? '';
    expect(text).toContain('ad\\u200Bmin');
    expect(text).toContain('(12\\u202E34)');
    expect(text).toContain('API 연결 생성: 숨은\\u200B글자\\u202E연결');
    expect(text).toContain('실패\\u202E원인\n\tat Foo.bar');
    expect(text).toContain('Mozilla\\u200B/5.0');
    expect(text).not.toContain(rlo);
    expect(text).not.toContain(zwsp);
  });
});

describe('감사 로그 — 사용자 필터 (#89·WD-1056·WD-1404)', () => {
  it('사용자를 고르면 userId 쿼리로 다시 조회하고, 처음 조회에는 userId 가 없다 (#89)', async () => {
    const { user, queries, last } = renderAudit({ logs: [createAuditLog({ id: 1, username: 'testuser' })] });
    await waitFor(() => expect(queries).toHaveLength(1));
    // 기본값 「전체 사용자」 → userId 파라미터가 없어야 한다
    expect(queries[0].has('userId')).toBe(false);

    await user.click(screen.getByRole('combobox', { name: '사용자 필터' }));
    await user.click(await screen.findByRole('option', { name: /테스트 사용자/ }));

    // 두 번째 사용자(id=2)
    await expectLastQuery(queries, 'userId', '2');
    expect(last()?.get('userId')).toBe('2');
  });

  it('사용자 필터 항목의 이름·아이디도 숨은 글자를 \\uXXXX 로 보인다 (WD-1056)', async () => {
    const { user } = renderAudit({
      users: [createUser({ id: 7, name: '홍\u202E길동 \u2764\uFE0F', username: 'ho\u200Bng' })],
    });
    await user.click(screen.getByRole('combobox', { name: '사용자 필터' }));

    const option = await screen.findByRole('option', { name: /길동/ });
    expect(option).toHaveTextContent('홍\\u202E길동 \u2764\uFE0F (ho\\u200Bng)');
    expect(option.textContent).not.toContain('\u202E');
    expect(option.textContent).not.toContain('\u200B');
  });

  describe('검색형 선택 (WD-1404)', () => {
    /** 사용자 100명 + 동명이인 2명 */
    const crowd = () => {
      const users = Array.from({ length: 100 }, (_, k) => {
        const i = k + 1;
        const n = String(i).padStart(3, '0');
        return createUser({ id: 100 + i, name: '사용자' + n, username: 'user' + n });
      });
      users.push(createUser({ id: 301, name: '김동명', username: 'kim1' }));
      users.push(createUser({ id: 302, name: '김동명', username: 'kim2' }));
      return users;
    };
    /** 사용자 필터 트리거 — 팝업 이름(「사용자 필터 검색」)과 겹치지 않게 정확히 일치로 찾는다 */
    const userFilter = () => screen.getByRole('combobox', { name: '사용자 필터' });
    const userSearch = () => screen.getByPlaceholderText('이름·아이디로 검색...');

    it('검색어로 좁혀 목록 뒤쪽 사용자를 고르면 userId 로 다시 조회하고 주소·트리거에 반영된다', async () => {
      const { user, queries, location } = renderAudit({ users: crowd() });
      await waitFor(() => expect(queries).toHaveLength(1));

      await user.click(userFilter());
      await user.type(userSearch(), 'user097');
      // cmdk 는 부분 일치(퍼지)라 비슷한 글자의 사용자 몇 명이 남을 수 있다 — 목록이 좁혀졌는지·첫 항목이 검색어 그대로인지 본다
      await waitFor(() => expect(screen.queryByRole('option', { name: '사용자050 (user050)' })).toBeNull());
      expect(screen.getAllByRole('option')[0]).toHaveTextContent('사용자097 (user097)');
      await user.click(screen.getByRole('option', { name: '사용자097 (user097)' }));

      await expectLastQuery(queries, 'userId', '197');
      await waitFor(() => expect(location()).toMatch(/[?&]userId=197(&|$)/));
      expect(userFilter()).toHaveTextContent('사용자097 (user097)');
    });

    it('「전체 사용자」를 다시 고르면 userId 가 주소·요청에서 빠진다', async () => {
      const { user, queries, location } = renderAudit({ path: AUDIT_PATH + '?userId=105', users: crowd() });
      await waitFor(() => expect(userFilter()).toHaveTextContent('사용자005 (user005)'));

      await user.click(userFilter());
      await user.click(await screen.findByRole('option', { name: '전체 사용자' }));

      await waitFor(() => expect(location()).not.toContain('userId='));
      await expectLastQuery(queries, 'userId', null);
    });

    it('이름이 같은 두 사용자를 아이디로 구분해 고른다', async () => {
      const { user, queries } = renderAudit({ users: crowd() });
      await waitFor(() => expect(queries).toHaveLength(1));

      await user.click(userFilter());
      await user.type(userSearch(), '김동명');
      await waitFor(() => expect(screen.getAllByRole('option')).toHaveLength(2));
      await user.click(screen.getByRole('option', { name: '김동명 (kim2)' }));

      await expectLastQuery(queries, 'userId', '302');
    });

    it('일치하는 사용자가 없으면 안내를 보인다', async () => {
      const { user } = renderAudit({ users: crowd() });
      await user.click(userFilter());
      await user.type(userSearch(), '없는사람');
      expect(await screen.findByText('일치하는 사용자가 없습니다.')).toBeInTheDocument();
    });

    it('사용자 목록을 못 받아도 주소의 userId 를 「사용자 #id」로 보인다(「전체 사용자」로 보이지 않는다)', async () => {
      renderAudit({ path: AUDIT_PATH + '?userId=105', users: 'error' });
      await waitFor(() => expect(userFilter()).toHaveTextContent('사용자 #105'));
    });

    it('이미 고른 사용자를 다시 고르면 보던 쪽이 그대로다', async () => {
      const { user, location } = renderAudit({
        path: AUDIT_PATH + '?userId=105&page=2',
        users: crowd(),
        // 여러 쪽(총 200건 → 4쪽)으로 응답해 page=2 가 범위 밖으로 되돌려지지 않게 한다
        logs: [createAuditLog({ id: 1 })],
        pageInfo: { page: 2, totalElements: 200, totalPages: 4 },
      });
      await waitFor(() => expect(userFilter()).toHaveTextContent('사용자005 (user005)'));

      await user.click(userFilter());
      await user.click(await screen.findByRole('option', { name: '사용자005 (user005)' }));

      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(location()).toMatch(/[?&]page=2(&|$)/);
      expect(location()).toMatch(/[?&]userId=105(&|$)/);
    });

    it('숨은 글자가 든 아이디도 보이는 글자 그대로 검색해 찾는다(라벨은 \\uXXXX 로 보인다)', async () => {
      const { user } = renderAudit({ users: [createUser({ id: 7, name: '홍길동', username: 'ho\u200Bng' })] });
      await user.click(userFilter());
      await user.type(userSearch(), 'ho\u200Bng');
      expect(await screen.findByRole('option', { name: /홍길동/ })).toHaveTextContent('홍길동 (ho\\u200Bng)');
    });
  });
});

describe('감사 로그 — 액션·리소스 한글 라벨 (#109·#637)', () => {
  it('액션/리소스 컬럼이 영문 enum 대신 한글 라벨로 보인다 (#109)', async () => {
    renderAudit({
      logs: [
        createAuditLog({ id: 1, username: 'admin', actionType: 'LOGIN', resource: 'user', description: '로그인 성공' }),
        createAuditLog({ id: 2, username: 'admin2', actionType: 'CREATE', resource: 'dataset', description: '데이터셋 생성' }),
      ],
    });
    await screen.findByRole('cell', { name: 'admin' });

    // LOGIN → '로그인', user → '사용자'
    expect(within(rowOf('admin')).getByRole('cell', { name: '로그인' })).toBeInTheDocument();
    expect(within(rowOf('admin')).getByRole('cell', { name: '사용자' })).toBeInTheDocument();
    // CREATE → '생성', dataset → '데이터셋'
    expect(within(rowOf('admin2')).getByRole('cell', { name: '생성' })).toBeInTheDocument();
    expect(within(rowOf('admin2')).getByRole('cell', { name: '데이터셋' })).toBeInTheDocument();
  });

  it('백엔드가 쓰는 리소스/액션(auth·ai_credential·api_connection·DATA_EXPORT·ONTOLOGY_*)이 모두 한글로 매핑된다 (#109 회귀, 524eaae)', async () => {
    renderAudit({
      logs: [
        createAuditLog({ id: 1, username: 'u1', actionType: 'LOGIN', resource: 'auth' }),
        createAuditLog({ id: 2, username: 'u2', actionType: 'STATUS_CHANGE', resource: 'ai_credential' }),
        createAuditLog({ id: 3, username: 'u3', actionType: 'CREATE', resource: 'api_connection' }),
        createAuditLog({ id: 4, username: 'u4', actionType: 'DATA_EXPORT', resource: 'dataset' }),
        createAuditLog({ id: 5, username: 'u5', actionType: 'ONTOLOGY_STATUS_CHANGE', resource: 'ontology' }),
      ],
    });
    await screen.findByRole('cell', { name: 'u1' });

    // RESOURCES 에 'auth' 가 빠졌을 때 로그인 행의 리소스 칸이 영문 'auth' 로 노출되던 회귀
    expect(within(rowOf('u1')).getByRole('cell', { name: '로그인' })).toBeInTheDocument();
    expect(within(rowOf('u1')).getByRole('cell', { name: '인증' })).toBeInTheDocument();
    expect(within(rowOf('u2')).getByRole('cell', { name: '상태 변경' })).toBeInTheDocument();
    expect(within(rowOf('u2')).getByRole('cell', { name: 'AI 자격증명' })).toBeInTheDocument();
    expect(within(rowOf('u3')).getByRole('cell', { name: 'API 연결' })).toBeInTheDocument();
    expect(within(rowOf('u4')).getByRole('cell', { name: '데이터 내보내기' })).toBeInTheDocument();
    // 온톨로지 액션·리소스는 백엔드가 처음부터 기록했지만 매핑이 없어 영문 raw 로 노출됐다
    expect(within(rowOf('u5')).getByRole('cell', { name: '지식 모델 상태 변경' })).toBeInTheDocument();
    expect(within(rowOf('u5')).getByRole('cell', { name: '지식 모델' })).toBeInTheDocument();
    expect(auditWarnings()).toEqual([]);
  });

  it('온톨로지 요소 단위 편집 actionType 10종이 한글 라벨로 보이고 미등록 경고가 없다 (#637)', async () => {
    const types = [
      ['ONTOLOGY_TYPE_ADD', '엔티티 타입 추가'],
      ['ONTOLOGY_TYPE_UPDATE', '엔티티 타입 수정'],
      ['ONTOLOGY_TYPE_DELETE', '엔티티 타입 삭제'],
      ['ONTOLOGY_RELATION_ADD', '관계 추가'],
      ['ONTOLOGY_RELATION_UPDATE', '관계 수정'],
      ['ONTOLOGY_RELATION_DELETE', '관계 삭제'],
      ['ONTOLOGY_PROPERTY_ADD', '속성 추가'],
      ['ONTOLOGY_PROPERTY_UPDATE', '속성 수정'],
      ['ONTOLOGY_PROPERTY_DELETE', '속성 삭제'],
      ['ONTOLOGY_DOMAIN_UPDATE', '도메인 수정'],
    ] as const;
    renderAudit({
      logs: types.map(([actionType], i) => createAuditLog({ id: i + 1, username: 'onto' + (i + 1), actionType, resource: 'ontology' })),
    });
    await screen.findByRole('cell', { name: 'onto1' });

    types.forEach(([, label], i) => {
      expect(within(rowOf('onto' + (i + 1))).getByRole('cell', { name: label })).toBeInTheDocument();
    });
    // 「Unknown actionType」 경고가 이 10종에 대해 나지 않는다
    expect(auditWarnings().filter((w) => w.includes('Unknown actionType'))).toEqual([]);
  });

  it('알 수 없는 액션/리소스 enum 은 원문 그대로 보이고 콘솔 경고만 남긴다 (#109)', async () => {
    renderAudit({ logs: [createAuditLog({ id: 1, username: 'admin', actionType: 'UNKNOWN_ACTION', resource: 'unknown_resource' })] });
    await screen.findByRole('cell', { name: 'admin' });

    expect(within(rowOf('admin')).getByRole('cell', { name: 'UNKNOWN_ACTION' })).toBeInTheDocument();
    expect(within(rowOf('admin')).getByRole('cell', { name: 'unknown_resource' })).toBeInTheDocument();
    // 다시 그려질 때마다 경고가 되풀이되므로 종류별로 한 번 이상 나왔는지만 본다
    expect([...new Set(auditWarnings())].sort()).toEqual([
      '[AuditLog] Unknown actionType: UNKNOWN_ACTION',
      '[AuditLog] Unknown resource: unknown_resource',
    ]);
  });

  it('사용자·액션 유형·리소스·결과 필터 4개 모두 접근 가능한 이름이 있다 (#110)', async () => {
    renderAudit();
    await screen.findByText('감사 로그 1');
    for (const name of ['사용자 필터', '액션 유형 필터', '리소스 필터', '결과 필터']) {
      expect(screen.getByRole('combobox', { name })).toBeInTheDocument();
    }
  });
});

/**
 * 행 라벨 검증 공통 — 사용자명으로 고른 행에서 (액션, 리소스) 칸의 한글 라벨과 영문 raw 부재, 미등록 경고 없음을 확인한다.
 * 미등록 값은 console.warn 을 남기므로 경고가 하나도 없어야 모두 등록된 것이다.
 */
function expectRowLabels(username: string, labels: string[]) {
  for (const label of labels) {
    expect(within(rowOf(username)).getByRole('cell', { name: label })).toBeInTheDocument();
  }
}

describe('감사 로그 — 계정 사건 (WD-290)', () => {
  const LOGIN_FAILED = createAuditLog({
    id: 1,
    username: 'brute@example.com',
    actionType: 'LOGIN',
    resource: 'auth',
    description: '로그인 실패 — 비밀번호 불일치',
    result: 'FAILURE',
    metadata: { reason: 'BAD_PASSWORD' },
  });
  const LOCKED = createAuditLog({
    id: 2,
    username: 'locked@example.com',
    actionType: 'ACCOUNT_LOCKED',
    resource: 'auth',
    description: '로그인 5회 연속 실패로 계정 잠금',
    result: 'SUCCESS',
  });
  const PASSWORD = createAuditLog({
    id: 3,
    username: 'changer@example.com',
    actionType: 'PASSWORD_CHANGE',
    resource: 'user',
    description: '임시 비밀번호 변경',
    result: 'SUCCESS',
    metadata: { temporaryPassword: true },
  });

  it('로그인 실패·계정 잠금·비밀번호 변경 행이 영문 raw 대신 한글 라벨로 보인다', async () => {
    renderAudit({ logs: [LOGIN_FAILED, LOCKED, PASSWORD] });
    await screen.findByRole('cell', { name: 'brute@example.com' });

    const failedRow = rowOf('brute@example.com');
    expect(within(failedRow).getByRole('cell', { name: '로그인' })).toBeInTheDocument();
    expect(within(failedRow).getByText('실패')).toBeInTheDocument();
    expect(within(failedRow).getByText('로그인 실패 — 비밀번호 불일치')).toBeInTheDocument();
    expectRowLabels('locked@example.com', ['계정 잠금']);
    expectRowLabels('changer@example.com', ['비밀번호 변경']);
    expect(within(rowOf('changer@example.com')).getByText('임시 비밀번호 변경')).toBeInTheDocument();

    // 매핑이 빠지면 raw enum 이 그대로 보인다 — 한 번도 보이면 안 된다
    expect(screen.queryByText('ACCOUNT_LOCKED')).toBeNull();
    expect(screen.queryByText('PASSWORD_CHANGE')).toBeNull();
  });

  it.each([
    ['계정 잠금', 'ACCOUNT_LOCKED'],
    ['비밀번호 변경', 'PASSWORD_CHANGE'],
  ])('액션 필터에서 「%s」을 고르면 actionType=%s 로 조회한다', async (label, actionType) => {
    const { user, queries } = renderAudit({ logs: [LOCKED, PASSWORD] });
    await screen.findByRole('cell', { name: 'locked@example.com' });

    await pickOption(user, '액션 유형 필터', label);

    await expectLastQuery(queries, 'actionType', actionType);
  });

  it('「로그인」+「실패」를 고르면 actionType=LOGIN·result=FAILURE 로 조회한다(무차별 대입 찾기)', async () => {
    const { user, queries } = renderAudit({ logs: [LOGIN_FAILED] });
    await screen.findByRole('cell', { name: 'brute@example.com' });

    await pickOption(user, '액션 유형 필터', '로그인');
    await pickOption(user, '결과 필터', '실패');

    await expectLastQuery(queries, 'result', 'FAILURE');
    expect(queries.at(-1)?.get('actionType')).toBe('LOGIN');
  });
});

describe('감사 로그 — 작성자 본인의 분석 자산·스마트 작업·리포트 양식·카테고리 변경 (WD-464)', () => {
  const QUERY_UPDATE = createAuditLog({
    id: 51,
    username: 'queryeditor',
    actionType: 'UPDATE',
    resource: 'saved_query',
    resourceId: '7',
    description: '저장 쿼리 수정: 월별 매출 (바뀐 항목: 이름·SQL)',
    metadata: { name: '월별 매출', changedFields: ['name', 'sqlText'] },
  });
  const DASHBOARD_SHARE = createAuditLog({
    id: 52,
    username: 'dashsharer',
    actionType: 'STATUS_CHANGE',
    resource: 'dashboard',
    resourceId: '3',
    description: '대시보드 공유 켜기: 운영 현황',
    metadata: { name: '운영 현황', changedFields: ['isShared'], isShared: true },
  });
  const JOB_DISABLE = createAuditLog({
    id: 53,
    username: 'jobowner',
    actionType: 'STATUS_CHANGE',
    resource: 'proactive_job',
    resourceId: '11',
    description: '스마트 작업 끄기: 아침 브리핑',
    metadata: { name: '아침 브리핑', changedFields: ['enabled'], enabled: false },
  });
  const TEMPLATE_DELETE = createAuditLog({
    id: 54,
    username: 'tplowner',
    actionType: 'DELETE',
    resource: 'report_template',
    resourceId: '21',
    description: '리포트 양식 삭제: 주간 요약',
    metadata: { name: '주간 요약' },
  });
  const CATEGORY_CREATE = createAuditLog({
    id: 55,
    username: 'catcreator',
    actionType: 'CREATE',
    resource: 'dataset_category',
    resourceId: '4',
    description: '카테고리 생성: 행정',
    metadata: { name: '행정' },
  });
  const logs = [QUERY_UPDATE, DASHBOARD_SHARE, JOB_DISABLE, TEMPLATE_DELETE, CATEGORY_CREATE];

  it('작성자 변경 행의 액션·리소스가 한글 라벨로 보이고 영문 raw·미등록 경고가 없다', async () => {
    renderAudit({ logs });
    await screen.findByRole('cell', { name: 'queryeditor' });

    expectRowLabels('queryeditor', ['수정', '저장 쿼리']);
    expectRowLabels('dashsharer', ['상태 변경', '대시보드']);
    expectRowLabels('jobowner', ['상태 변경', '스마트 작업']);
    expectRowLabels('tplowner', ['삭제', '리포트 양식']);
    expectRowLabels('catcreator', ['생성', '데이터셋 카테고리']);
    expect(screen.queryByRole('cell', { name: 'report_template' })).toBeNull();
    expect(screen.queryByRole('cell', { name: 'dataset_category' })).toBeNull();
    expect(auditWarnings()).toEqual([]);
  });

  it('리소스 필터 「리포트 양식」·「데이터셋 카테고리」가 resource 쿼리로 실린다', async () => {
    const { user, queries } = renderAudit({ logs });
    await screen.findByRole('cell', { name: 'tplowner' });
    const filter = screen.getByRole('combobox', { name: '리소스 필터' });

    await pickOption(user, '리소스 필터', '리포트 양식');
    await expectLastQuery(queries, 'resource', 'report_template');
    expect(filter).toHaveTextContent('리포트 양식');

    await pickOption(user, '리소스 필터', '데이터셋 카테고리');
    await expectLastQuery(queries, 'resource', 'dataset_category');
    expect(filter).toHaveTextContent('데이터셋 카테고리');
  });

  it('상세에 설명·리소스 라벨과 바뀐 항목 이름이 보인다', async () => {
    const { user } = renderAudit({ logs });

    let dialog = await openDetail(user, 'queryeditor');
    expect(within(dialog).getByText('저장 쿼리 수정: 월별 매출 (바뀐 항목: 이름·SQL)')).toBeInTheDocument();
    expect(within(dialog).getByText('저장 쿼리 (7)')).toBeInTheDocument();
    expect(within(dialog).getByText(/"changedFields": \[/)).toBeInTheDocument();
    await closeDetail(user);

    dialog = await openDetail(user, 'dashsharer');
    expect(within(dialog).getByText('대시보드 공유 켜기: 운영 현황')).toBeInTheDocument();
    expect(within(dialog).getByText('대시보드 (3)')).toBeInTheDocument();
  });
});

describe('감사 로그 — 파이프라인·트리거 변경과 실행 시작 주체 (WD-462)', () => {
  const PIPELINE_UPDATE = createAuditLog({
    id: 41,
    username: 'pipeeditor',
    actionType: 'UPDATE',
    resource: 'pipeline',
    resourceId: '5',
    description: '파이프라인 수정: 일일 집계 (바뀐 항목: 이름·스텝)',
    metadata: { name: '일일 집계', changedFields: ['name', 'steps'] },
  });
  const PIPELINE_EXECUTE = createAuditLog({
    id: 42,
    username: 'chainowner',
    actionType: 'EXECUTE',
    resource: 'pipeline',
    resourceId: '5',
    description: '파이프라인 실행: 일일 집계 (실행 #120)',
    metadata: { executionId: 120, triggeredBy: 'PIPELINE_CHAIN', triggerId: 12 },
  });
  const TRIGGER_CREATE = createAuditLog({
    id: 43,
    username: 'trgcreator',
    actionType: 'CREATE',
    resource: 'pipeline_trigger',
    resourceId: '12',
    description: '트리거 생성: 매일 9시',
    metadata: { name: '매일 9시', triggerType: 'SCHEDULE', pipelineId: 5, pipelineName: '일일 집계' },
  });
  const TRIGGER_TOGGLE = createAuditLog({
    id: 44,
    username: 'trgtoggler',
    actionType: 'STATUS_CHANGE',
    resource: 'pipeline_trigger',
    resourceId: '12',
    description: '트리거 끄기: 매일 9시',
    metadata: { name: '매일 9시', triggerType: 'SCHEDULE', pipelineId: 5, pipelineName: '일일 집계', enabled: false },
  });
  const TRIGGER_DELETE = createAuditLog({
    id: 45,
    username: 'trgdeleter',
    actionType: 'DELETE',
    resource: 'pipeline_trigger',
    resourceId: '12',
    description: '트리거 삭제: 매일 9시',
  });
  const logs = [PIPELINE_UPDATE, PIPELINE_EXECUTE, TRIGGER_CREATE, TRIGGER_TOGGLE, TRIGGER_DELETE];

  it('파이프라인·트리거 행의 액션·리소스가 한글 라벨로 보이고 영문 raw·미등록 경고가 없다', async () => {
    renderAudit({ logs });
    await screen.findByRole('cell', { name: 'pipeeditor' });

    expectRowLabels('pipeeditor', ['수정', '파이프라인']);
    expectRowLabels('chainowner', ['실행']);
    expectRowLabels('trgcreator', ['생성', '트리거']);
    expectRowLabels('trgtoggler', ['상태 변경', '트리거']);
    expectRowLabels('trgdeleter', ['삭제']);
    expect(screen.queryByRole('cell', { name: 'pipeline_trigger' })).toBeNull();
    expect(auditWarnings()).toEqual([]);
  });

  it('리소스 필터의 「트리거」를 고르면 resource=pipeline_trigger 쿼리가 실린다', async () => {
    const { user, queries } = renderAudit({ logs });
    await screen.findByRole('cell', { name: 'trgcreator' });

    await pickOption(user, '리소스 필터', '트리거');

    await expectLastQuery(queries, 'resource', 'pipeline_trigger');
    expect(screen.getByRole('combobox', { name: '리소스 필터' })).toHaveTextContent('트리거');
  });

  it('실행 상세에 실행 번호와 시작 주체가, 트리거 상세에 리소스 라벨이 보인다', async () => {
    const { user } = renderAudit({ logs });

    let dialog = await openDetail(user, 'chainowner');
    expect(within(dialog).getByText('파이프라인 실행: 일일 집계 (실행 #120)')).toBeInTheDocument();
    expect(within(dialog).getByText('파이프라인 (5)')).toBeInTheDocument();
    expect(within(dialog).getByText(/"triggeredBy": "PIPELINE_CHAIN"/)).toBeInTheDocument();
    await closeDetail(user);

    dialog = await openDetail(user, 'trgtoggler');
    expect(within(dialog).getByText('트리거 (12)')).toBeInTheDocument();
    expect(within(dialog).getByText('상태 변경')).toBeInTheDocument();
  });
});

describe('감사 로그 — 역할·권한 액션 (WD-117)', () => {
  const ROLE_ASSIGN = createAuditLog({
    id: 31,
    username: 'grantor',
    actionType: 'ROLE_ASSIGN',
    resource: 'user',
    resourceId: '42',
    description: '역할 변경',
    metadata: { before: ['USER'], after: ['ADMIN', 'USER'], added: ['ADMIN'], removed: [] },
  });
  const ROLE_PERMS = createAuditLog({
    id: 32,
    username: 'permadm',
    actionType: 'ROLE_PERMISSIONS_UPDATE',
    resource: 'role',
    resourceId: '7',
    description: '역할 권한 변경: ANALYST',
    metadata: { role: 'ANALYST', added: ['dataset:write', 'pipeline:read'], removed: ['user:read'] },
  });
  const ROLE_CREATE = createAuditLog({
    id: 33,
    username: 'creator',
    actionType: 'ROLE_CREATE',
    resource: 'role',
    resourceId: '8',
    description: '역할 생성: AUDITOR',
    metadata: { name: 'AUDITOR', description: null },
  });
  const ROLE_UPDATE = createAuditLog({
    id: 34,
    username: 'updater',
    actionType: 'ROLE_UPDATE',
    resource: 'role',
    resourceId: '7',
    description: '역할 수정: ANALYST2',
    metadata: { before: { name: 'ANALYST', description: '분석' }, after: { name: 'ANALYST2', description: '분석' } },
  });
  const ROLE_DELETE = createAuditLog({ id: 35, username: 'deleter', actionType: 'ROLE_DELETE', resource: 'role' });
  const logs = [ROLE_ASSIGN, ROLE_PERMS, ROLE_CREATE, ROLE_UPDATE, ROLE_DELETE];

  it('역할·권한 액션 5종이 영문 raw 대신 한글 라벨로 보이고 미등록 경고가 없다', async () => {
    renderAudit({ logs });
    await screen.findByRole('cell', { name: 'grantor' });

    expectRowLabels('grantor', ['사용자 역할 변경', '사용자']);
    expectRowLabels('permadm', ['역할 권한 변경', '역할']);
    expectRowLabels('creator', ['역할 생성']);
    expectRowLabels('updater', ['역할 수정']);
    expectRowLabels('deleter', ['역할 삭제']);
    for (const raw of ['ROLE_ASSIGN', 'ROLE_PERMISSIONS_UPDATE', 'ROLE_CREATE', 'ROLE_UPDATE', 'ROLE_DELETE']) {
      expect(screen.queryByRole('cell', { name: raw })).toBeNull();
    }
    expect(auditWarnings()).toEqual([]);
  });

  it('액션 필터의 「역할·권한」 그룹에 5종이 있고, 고르면 actionType 쿼리가 실린다', async () => {
    const { user, queries } = renderAudit({ logs });
    await screen.findByRole('cell', { name: 'grantor' });
    const trigger = screen.getByRole('combobox', { name: '액션 유형 필터' });

    await user.click(trigger);
    const group = within(screen.getByRole('group', { name: '역할·권한' }));
    // 그룹에 5종이 모두 있다
    for (const label of ['사용자 역할 변경', '역할 생성', '역할 수정', '역할 삭제', '역할 권한 변경']) {
      expect(group.getAllByRole('option', { name: label })).toHaveLength(1);
    }
    await user.click(group.getByRole('option', { name: '사용자 역할 변경' }));
    await expectLastQuery(queries, 'actionType', 'ROLE_ASSIGN');
    expect(trigger).toHaveTextContent('사용자 역할 변경');

    await pickOption(user, '액션 유형 필터', '역할 권한 변경', '역할·권한');
    await expectLastQuery(queries, 'actionType', 'ROLE_PERMISSIONS_UPDATE');
    expect(trigger).toHaveTextContent('역할 권한 변경');
  });

  it('역할 교체·권한 교체·역할 수정 상세에 「변경 요약」이 보이고, 역할 생성은 요약 없이 Metadata 만 보인다', async () => {
    const { user } = renderAudit({ logs });

    let dialog = await openDetail(user, 'grantor');
    expect(within(dialog).getByText('사용자 역할 변경')).toBeInTheDocument();
    expect(within(dialog).getByText('사용자 (42)')).toBeInTheDocument();
    // 제거가 비어 있으면 그 항목은 생략한다
    expect(within(dialog).getByTestId('audit-change-summary')).toHaveTextContent(/^추가: ADMIN$/);
    await closeDetail(user);

    dialog = await openDetail(user, 'permadm');
    expect(within(dialog).getByTestId('audit-change-summary')).toHaveTextContent(/^추가: dataset:write, pipeline:read · 제거: user:read$/);
    await closeDetail(user);

    // 역할 수정은 바뀐 칸만 「이름: A → B」 로 — 그대로인 설명은 빠진다
    dialog = await openDetail(user, 'updater');
    expect(within(dialog).getByTestId('audit-change-summary')).toHaveTextContent(/^이름: ANALYST → ANALYST2$/);
    await closeDetail(user);

    // 역할 생성은 요약 대상이 아니다 — 필드 자체가 없고 Metadata 원문만 보인다
    dialog = await openDetail(user, 'creator');
    expect(within(dialog).getByText('Metadata')).toBeInTheDocument();
    expect(within(dialog).queryByText('변경 요약')).toBeNull();
  });
});

describe('감사 로그 — 소유권 이전 (WD-1132)', () => {
  const OWNER_TRANSFER = createAuditLog({
    id: 61,
    username: 'transferer',
    actionType: 'OWNER_TRANSFER',
    resource: 'user',
    resourceId: '7',
    description: '워크스페이스 소유권 이전',
    metadata: { fromUserIds: [1], toUserId: 7, grantedAdmin: false },
  });

  it('OWNER_TRANSFER 행이 「소유권 이전」 라벨로 보이고 「멤버 관리」 그룹에서 골라 actionType 쿼리로 실린다', async () => {
    const { user, queries } = renderAudit({ logs: [OWNER_TRANSFER] });
    await screen.findByRole('cell', { name: 'transferer' });

    expectRowLabels('transferer', ['소유권 이전']);
    expect(screen.queryByRole('cell', { name: 'OWNER_TRANSFER' })).toBeNull();

    await pickOption(user, '액션 유형 필터', '소유권 이전', '멤버 관리');

    await expectLastQuery(queries, 'actionType', 'OWNER_TRANSFER');
    expect(screen.getByRole('combobox', { name: '액션 유형 필터' })).toHaveTextContent('소유권 이전');
    expect(auditWarnings()).toEqual([]);
  });
});

describe('감사 로그 — 데이터셋 보안 등급 액션 (WD-44)', () => {
  const DENIED = createAuditLog({
    id: 1,
    username: 'kim',
    actionType: 'DATASET_ACCESS_DENIED',
    resource: 'dataset',
    resourceId: '7',
    result: 'FAILURE',
    description: 'VIEW 거부: CLEARANCE_INSUFFICIENT',
    metadata: { action: 'VIEW', reason: 'CLEARANCE_INSUFFICIENT' },
  });
  const AUTO_RAISE = createAuditLog({
    id: 2,
    username: 'lee',
    actionType: 'DATASET_SECURITY_LEVEL_AUTO_RAISE',
    resource: 'dataset',
    resourceId: '8',
    description: '파이프라인 입력 등급에 따른 자동 상향',
    metadata: { from: '내부', to: '민감' },
  });
  const SQL_DENIED = createAuditLog({
    id: 3,
    username: 'park',
    actionType: 'DATASET_ACCESS_DENIED',
    resource: 'dataset',
    resourceId: null,
    result: 'FAILURE',
    description: 'SQL 거부: NOT_ON_ALLOWLIST',
    metadata: { action: 'SQL', reason: 'NOT_ON_ALLOWLIST', tableName: 'hr_eval' },
  });
  // 감사 등급 접근 — kind 라벨과, 모르는 사유 코드의 원문 폴백 확인용(api 가 새 코드를 추가해도 깨지지 않게)
  const ACCESS = createAuditLog({
    id: 4,
    username: 'choi',
    actionType: 'DATASET_ACCESS',
    resource: 'dataset',
    resourceId: '9',
    description: 'ROW_VIEW',
    metadata: { kind: 'ROW_VIEW' },
  });
  const UNKNOWN_REASON = createAuditLog({
    id: 5,
    username: 'jung',
    actionType: 'DATASET_ACCESS_DENIED',
    resource: 'dataset',
    resourceId: '10',
    result: 'FAILURE',
    metadata: { action: 'EXPORT', reason: 'FUTURE_CODE' },
  });
  // 요약 항목이 하나도 없는 거부 행 — 「접근 요약」 필드 자체를 그리지 않는다
  const EMPTY_META = createAuditLog({
    id: 6,
    username: 'han',
    actionType: 'DATASET_ACCESS_DENIED',
    resource: 'dataset',
    resourceId: '11',
    result: 'FAILURE',
    metadata: { other: 1 },
  });
  const logs = [DENIED, AUTO_RAISE, SQL_DENIED, ACCESS, UNKNOWN_REASON, EMPTY_META];

  it('보안 액션이 영문 raw 대신 한글 라벨로 보인다', async () => {
    renderAudit({ logs });
    await screen.findByRole('cell', { name: 'kim' });

    expectRowLabels('kim', ['데이터셋 접근 거부']);
    expectRowLabels('lee', ['보안 등급 자동 상향']);
    expect(screen.queryByText('DATASET_ACCESS_DENIED')).toBeNull();
    expect(screen.queryByText('DATASET_SECURITY_LEVEL_AUTO_RAISE')).toBeNull();
  });

  it('액션 필터에 보안 액션 12종이 모두 있고(정확 일치), 「데이터셋 접근 거부」를 고르면 actionType 쿼리가 실린다', async () => {
    const { user, queries } = renderAudit({ logs });
    await screen.findByRole('cell', { name: 'kim' });

    await user.click(screen.getByRole('combobox', { name: '액션 유형 필터' }));
    // '보안 등급 변경' 과 '기본 보안 등급 변경' 을 구분하려고 정확 일치로 센다
    for (const label of [
      '데이터셋 접근 거부',
      '감사 등급 데이터 접근',
      '보안 등급 변경',
      '보안 등급 자동 상향',
      '허용 목록 추가',
      '허용 목록 제거',
      '보안 등급 생성',
      '보안 등급 수정',
      '보안 등급 삭제',
      '보안 등급 순서 변경',
      '기본 보안 등급 변경',
      '역할 열람 등급 변경',
    ]) {
      expect(screen.getAllByRole('option', { name: label })).toHaveLength(1);
    }
    await user.click(screen.getByRole('option', { name: '데이터셋 접근 거부' }));

    await expectLastQuery(queries, 'actionType', 'DATASET_ACCESS_DENIED');
  });

  it('액션 드롭다운은 일반·멤버 관리·역할·권한·데이터셋 보안·보안 설정·스마트 작업 관리·분석 자산 관리 7그룹으로 나뉘고 긴 라벨은 title 로 전체가 붙는다', async () => {
    const { user } = renderAudit({ logs });
    await screen.findByRole('cell', { name: 'kim' });
    const trigger = screen.getByRole('combobox', { name: '액션 유형 필터' });
    await user.click(trigger);

    const group = (name: string) => within(screen.getByRole('group', { name }));
    const labels = (name: string) => group(name).getAllByRole('option').map((o) => o.textContent);
    expect(screen.getAllByRole('group')).toHaveLength(7);
    // WD-192: 관리자가 남의 스마트 작업을 끄거나 지운 기록이 영문 raw 가 아니라 한국어로 보인다
    expect(labels('스마트 작업 관리')).toEqual(['스마트 작업 관리자 끄기', '스마트 작업 관리자 삭제']);
    // WD-199: 관리자가 남의 대시보드·차트·쿼리를 공유 해제하거나 지운 기록도 한국어로 보인다
    expect(labels('분석 자산 관리')).toEqual([
      '대시보드 관리자 공유 해제',
      '대시보드 관리자 삭제',
      '차트 관리자 공유 해제',
      '차트 관리자 삭제',
      '쿼리 관리자 공유 해제',
      '쿼리 관리자 삭제',
    ]);
    expect(group('일반').getAllByRole('option', { name: '생성' })).toHaveLength(1);
    expect(group('일반').getAllByRole('option', { name: '도메인 수정' })).toHaveLength(1);
    // WD-153: 파이프라인 실행 취소 감사 기록(CANCEL)이 영문 raw 가 아니라 「취소」로 보인다
    expect(group('일반').getAllByRole('option', { name: '취소' })).toHaveLength(1);
    // WD-1132: 워크스페이스 소유권 이전(OWNER_TRANSFER)이 멤버 관리 그룹에 더해져 5개다
    expect(group('멤버 관리').getAllByRole('option')).toHaveLength(5);
    expect(group('멤버 관리').getAllByRole('option', { name: '소유권 이전' })).toHaveLength(1);
    expect(group('역할·권한').getAllByRole('option')).toHaveLength(5);
    expect(group('데이터셋 보안').getAllByRole('option')).toHaveLength(6);
    expect(group('데이터셋 보안').getAllByRole('option', { name: '감사 등급 데이터 접근' })).toHaveLength(1);
    expect(group('보안 설정').getAllByRole('option')).toHaveLength(7);
    expect(group('보안 설정').getAllByRole('option', { name: '역할 열람 등급 변경' })).toHaveLength(1);
    expect(group('보안 설정').getAllByRole('option', { name: 'AI 호스팅 위치 변경' })).toHaveLength(1);

    // 긴 라벨을 고르면 트리거 값에 전체 라벨 title 이 붙는다(잘려도 확인 가능)
    await user.click(group('데이터셋 보안').getByRole('option', { name: '감사 등급 데이터 접근' }));
    await waitFor(() => expect(trigger).toHaveTextContent('감사 등급 데이터 접근'));
    expect(trigger.querySelector('[data-slot="select-value"]')).toHaveAttribute('title', '감사 등급 데이터 접근');
  });

  it('리소스 필터의 「보안 등급」·「쿼리 결과」 옵션이 resource 쿼리로 실린다', async () => {
    const { user, queries } = renderAudit({ logs });
    await screen.findByRole('cell', { name: 'kim' });

    await pickOption(user, '리소스 필터', '보안 등급');
    await expectLastQuery(queries, 'resource', 'security_level');

    await pickOption(user, '리소스 필터', '쿼리 결과');
    await expectLastQuery(queries, 'resource', 'query_result');
  });

  it('접근 거부 상세의 「접근 요약」에 동작·사유(·테이블)가 한국어로 보인다', async () => {
    const { user } = renderAudit({ logs });

    let dialog = await openDetail(user, 'kim');
    expect(within(dialog).getByText('접근 요약')).toBeInTheDocument();
    expect(within(dialog).getByTestId('audit-access-summary')).toHaveTextContent(/^동작: 조회 · 사유: 열람 등급 부족$/);
    await closeDetail(user);

    dialog = await openDetail(user, 'park');
    expect(within(dialog).getByTestId('audit-access-summary')).toHaveTextContent(/^동작: SQL · 사유: 허용 목록에 없음 · 테이블: hr_eval$/);
  });

  it('감사 등급 접근은 종류 라벨, 모르는 사유 코드는 원문으로 보이고, 요약 항목이 없으면 「접근 요약」 필드 자체가 없다', async () => {
    const { user } = renderAudit({ logs });

    let dialog = await openDetail(user, 'choi');
    expect(within(dialog).getByTestId('audit-access-summary')).toHaveTextContent(/^종류: 행 조회$/);
    await closeDetail(user);

    dialog = await openDetail(user, 'jung');
    expect(within(dialog).getByTestId('audit-access-summary')).toHaveTextContent(/^동작: 내보내기 · 사유: FUTURE_CODE$/);
    await closeDetail(user);

    dialog = await openDetail(user, 'han');
    expect(within(dialog).getByText('Metadata')).toBeInTheDocument();
    expect(within(dialog).queryByText('접근 요약')).toBeNull();
  });

  it('보안 액션이 아닌 행에는 요약 줄이 없다', async () => {
    const { user } = renderAudit({ logs });
    const dialog = await openDetail(user, 'lee');
    expect(within(dialog).getByText('Metadata')).toBeInTheDocument();
    expect(within(dialog).queryByTestId('audit-access-summary')).toBeNull();
  });
});

describe('감사 로그 — AI 호스팅 위치 변경·멤버 관리 액션 (WD-49)', () => {
  const HOSTING = createAuditLog({
    id: 21,
    username: 'hostadm',
    actionType: 'AI_PROVIDER_HOSTING_CHANGE',
    resource: 'ai_provider_hosting',
    resourceId: 'EMBEDDING',
    description: 'AI 공급자 호스팅 선언 변경(EMBEDDING): EXTERNAL → SELF_HOSTED',
    metadata: { slot: 'EMBEDDING', from: 'EXTERNAL', to: 'SELF_HOSTED' },
  });
  const MEMBER_ADD = createAuditLog({
    id: 22,
    username: 'yoon',
    actionType: 'MEMBER_ADD',
    resource: 'user',
    resourceId: '42',
    description: '기존 계정을 멤버로 추가',
  });
  const MEMBER_SUSPEND = createAuditLog({ id: 23, username: 'kang', actionType: 'MEMBER_SUSPEND', resource: 'user' });
  const MEMBER_REACTIVATE = createAuditLog({ id: 24, username: 'cho', actionType: 'MEMBER_REACTIVATE', resource: 'user' });
  const MEMBER_REMOVE = createAuditLog({ id: 25, username: 'shin', actionType: 'MEMBER_REMOVE', resource: 'user' });
  const logs = [HOSTING, MEMBER_ADD, MEMBER_SUSPEND, MEMBER_REACTIVATE, MEMBER_REMOVE];

  it('호스팅 변경·멤버 액션과 리소스가 영문 raw 대신 한글 라벨로 보이고 미등록 경고가 없다', async () => {
    renderAudit({ logs });
    await screen.findByRole('cell', { name: 'hostadm' });

    expectRowLabels('hostadm', ['AI 호스팅 위치 변경', 'AI 호스팅 위치']);
    expectRowLabels('yoon', ['멤버 추가', '사용자']);
    expectRowLabels('kang', ['멤버십 정지']);
    expectRowLabels('cho', ['멤버십 재활성화']);
    expectRowLabels('shin', ['멤버 제거']);
    for (const raw of ['AI_PROVIDER_HOSTING_CHANGE', 'ai_provider_hosting', 'MEMBER_ADD', 'MEMBER_SUSPEND']) {
      expect(screen.queryByRole('cell', { name: raw })).toBeNull();
    }
    expect(auditWarnings()).toEqual([]);
  });

  it('상세 다이얼로그도 호스팅 변경 액션·리소스를 한글로 보인다', async () => {
    const { user } = renderAudit({ logs });
    const dialog = await openDetail(user, 'hostadm');
    expect(within(dialog).getByText('AI 호스팅 위치 변경')).toBeInTheDocument();
    expect(within(dialog).getByText('AI 호스팅 위치 (EMBEDDING)')).toBeInTheDocument();
    expect(within(dialog).queryByText('AI_PROVIDER_HOSTING_CHANGE')).toBeNull();
  });

  it('액션 필터에서 「AI 호스팅 위치 변경」·「멤버 추가」를 고르면 actionType 쿼리가 실리고 멤버 관리 그룹에 4종이 있다', async () => {
    const { user, queries } = renderAudit({ logs });
    await screen.findByRole('cell', { name: 'hostadm' });

    await pickOption(user, '액션 유형 필터', 'AI 호스팅 위치 변경', '보안 설정');
    await expectLastQuery(queries, 'actionType', 'AI_PROVIDER_HOSTING_CHANGE');

    await user.click(screen.getByRole('combobox', { name: '액션 유형 필터' }));
    const members = within(screen.getByRole('group', { name: '멤버 관리' }));
    for (const label of ['멤버 추가', '멤버십 정지', '멤버십 재활성화', '멤버 제거']) {
      expect(members.getAllByRole('option', { name: label })).toHaveLength(1);
    }
    await user.click(members.getByRole('option', { name: '멤버 추가' }));
    await expectLastQuery(queries, 'actionType', 'MEMBER_ADD');
  });

  it('리소스 필터의 「AI 호스팅 위치」 옵션이 resource 쿼리로 실린다', async () => {
    const { user, queries } = renderAudit({ logs });
    await screen.findByRole('cell', { name: 'hostadm' });
    await pickOption(user, '리소스 필터', 'AI 호스팅 위치');
    await expectLastQuery(queries, 'resource', 'ai_provider_hosting');
  });
});

describe('감사 로그 — AI 자격증명·AI 설정·SMTP 설정·알림 채널·프로필 변경 (WD-465)', () => {
  const CREDENTIAL_UPDATE = createAuditLog({
    id: 61,
    username: 'credadmin',
    actionType: 'UPDATE',
    resource: 'ai_credential',
    resourceId: 'CHAT',
    description: 'AI 자격증명 수정: 채팅 (바뀐 항목: API 키)',
    metadata: { name: '채팅', slot: 'CHAT', agentType: 'sdk', changedFields: ['apiKey'] },
  });
  const AI_SETTINGS_UPDATE = createAuditLog({
    id: 62,
    username: 'aiadmin',
    actionType: 'UPDATE',
    resource: 'ai_settings',
    resourceId: 'ai',
    description: 'AI 설정 수정 (바뀐 항목: 모델·시스템 프롬프트)',
    metadata: { name: 'AI 설정', changedFields: ['ai.model', 'ai.system_prompt'] },
  });
  const SMTP_DELETE = createAuditLog({
    id: 63,
    username: 'smtpadmin',
    actionType: 'DELETE',
    resource: 'smtp_settings',
    resourceId: 'smtp',
    description: 'SMTP 설정 삭제',
    metadata: { name: 'SMTP 설정', changedFields: ['smtp.host', 'smtp.password'] },
  });
  const EMBEDDING_UPDATE = createAuditLog({
    id: 66,
    username: 'embedadmin',
    actionType: 'UPDATE',
    resource: 'embedding_settings',
    resourceId: 'embedding',
    description: '임베딩 설정 수정 (바뀐 항목: 모델·API 키)',
    metadata: { name: '임베딩 설정', changedFields: ['model', 'apiKey'] },
  });
  const CHANNEL_OFF = createAuditLog({
    id: 64,
    username: 'channeluser',
    actionType: 'STATUS_CHANGE',
    resource: 'user_channel_preference',
    resourceId: 'EMAIL',
    description: '알림 채널 사용 끄기: 이메일',
    metadata: { name: '이메일', channel: 'EMAIL', changedFields: ['enabled'], enabled: false },
  });
  const PROFILE_UPDATE = createAuditLog({
    id: 65,
    username: 'profileuser',
    actionType: 'UPDATE',
    resource: 'user',
    resourceId: '9',
    description: '프로필 수정: profileuser (바뀐 항목: 이름)',
    metadata: { name: 'profileuser', changedFields: ['name'] },
  });
  const logs = [CREDENTIAL_UPDATE, AI_SETTINGS_UPDATE, SMTP_DELETE, EMBEDDING_UPDATE, CHANNEL_OFF, PROFILE_UPDATE];

  it('설정 변경 행의 액션·리소스가 한글 라벨로 보이고 영문 raw·미등록 경고가 없다', async () => {
    renderAudit({ logs });
    await screen.findByRole('cell', { name: 'credadmin' });

    expectRowLabels('credadmin', ['수정', 'AI 자격증명']);
    expectRowLabels('aiadmin', ['AI 설정']);
    expectRowLabels('smtpadmin', ['삭제', 'SMTP 설정']);
    expectRowLabels('embedadmin', ['임베딩 설정']);
    expectRowLabels('channeluser', ['상태 변경', '알림 채널 설정']);
    expectRowLabels('profileuser', ['사용자']);
    for (const raw of ['ai_credential', 'ai_settings', 'smtp_settings', 'embedding_settings', 'user_channel_preference']) {
      expect(screen.queryByRole('cell', { name: raw })).toBeNull();
    }
    expect(auditWarnings()).toEqual([]);
  });

  it('리소스 필터에 기록 없는 「데이터 임포트」·「시스템」이 없고 새 리소스가 resource 쿼리로 실린다', async () => {
    const { user, queries } = renderAudit({ logs });
    await screen.findByRole('cell', { name: 'credadmin' });
    const filter = screen.getByRole('combobox', { name: '리소스 필터' });

    await user.click(filter);
    // 서버가 그 값으로 남기는 기록이 없어 고르면 항상 빈 목록이던 선택지 — 빠져 있어야 한다
    expect(screen.queryByRole('option', { name: '데이터 임포트' })).toBeNull();
    expect(screen.queryByRole('option', { name: '시스템' })).toBeNull();
    // 실제 기록되는 리소스는 그대로 있다(임포트는 데이터셋 리소스로 남는다)
    expect(screen.getByRole('option', { name: '데이터셋' })).toBeInTheDocument();
    await user.click(screen.getByRole('option', { name: 'AI 자격증명' }));
    await expectLastQuery(queries, 'resource', 'ai_credential');
    expect(filter).toHaveTextContent('AI 자격증명');

    for (const [label, value] of [
      ['AI 설정', 'ai_settings'],
      ['SMTP 설정', 'smtp_settings'],
      ['임베딩 설정', 'embedding_settings'],
      ['알림 채널 설정', 'user_channel_preference'],
    ] as const) {
      await pickOption(user, '리소스 필터', label);
      await expectLastQuery(queries, 'resource', value);
      expect(filter).toHaveTextContent(label);
    }
  });

  it('상세에 설명·리소스 라벨과 바뀐 항목 이름이 보인다(임베딩은 키 값 없이 이름만)', async () => {
    const { user } = renderAudit({ logs });

    let dialog = await openDetail(user, 'credadmin');
    expect(within(dialog).getByText('AI 자격증명 수정: 채팅 (바뀐 항목: API 키)')).toBeInTheDocument();
    expect(within(dialog).getByText('AI 자격증명 (CHAT)')).toBeInTheDocument();
    expect(within(dialog).getByText(/"changedFields": \[/)).toBeInTheDocument();
    await closeDetail(user);

    // 임베딩 설정(WD-469) — 바뀐 항목 이름만 있고 키 값은 없다
    dialog = await openDetail(user, 'embedadmin');
    expect(within(dialog).getByText('임베딩 설정 수정 (바뀐 항목: 모델·API 키)')).toBeInTheDocument();
    expect(within(dialog).getByText('임베딩 설정 (embedding)')).toBeInTheDocument();
    await closeDetail(user);

    dialog = await openDetail(user, 'channeluser');
    expect(within(dialog).getByText('알림 채널 사용 끄기: 이메일')).toBeInTheDocument();
    expect(within(dialog).getByText('알림 채널 설정 (EMAIL)')).toBeInTheDocument();
  });
});

describe('감사 로그 — 필터·페이지를 주소(쿼리)에 담는 동작 (WD-1252)', () => {
  /** 여러 쪽(총 200건/크기 50 → 4쪽)으로 응답해 page=1·2 가 범위 밖으로 되돌려지지 않게 한다 */
  const manyPages = { logs: createAuditLogs(3), pageInfo: { totalElements: 200, totalPages: 4 } };

  it('필터를 걸면 주소에 담기고(한글 검색어는 인코딩) 기본값은 주소에서 빠지며, 검색 칸은 연속 입력에도 값·포커스를 유지한다', async () => {
    const { user, location } = renderAudit();
    await screen.findByText('감사 로그 1');

    const search = searchInput();
    // 한 글자씩 입력해 연속 주소 쓰기에서도 값·포커스가 유지되는지 본다(칸이 다시 만들어지면 포커스가 body 로 떨어진다)
    await user.type(search, '로그인abc');
    expect(search).toHaveValue('로그인abc');
    expect(search).toHaveFocus();
    await waitFor(() => expect(location()).toMatch(/[?&]q=%EB%A1%9C%EA%B7%B8%EC%9D%B8abc(&|$)/));

    await pickOption(user, '결과 필터', '실패');
    await waitFor(() => expect(location()).toMatch(/[?&]result=FAILURE(&|$)/));

    // 「전체 결과」 로 돌리면 기본값이라 키가 빠진다
    await pickOption(user, '결과 필터', '전체 결과');
    await waitFor(() => expect(location()).not.toMatch(/[?&]result=/));
  });

  it('주소로 들어오면 필터 칸과 API 파라미터가 복원된다(검색어·결과·기간·쪽·크기)', async () => {
    const { queries } = renderAudit({
      path: AUDIT_PATH + '?q=abc&result=FAILURE&from=2026-04-01&to=2026-04-30&page=1&size=50',
      ...manyPages,
    });

    await waitFor(() => expect(searchInput()).toHaveValue('abc'));
    expect(startInput()).toHaveValue('2026-04-01');
    expect(endInput()).toHaveValue('2026-04-30');
    await expectLastQuery(queries, 'search', 'abc');
    const last = queries.at(-1)!;
    expect(last.get('result')).toBe('FAILURE');
    expect(last.get('page')).toBe('1');
    expect(last.get('size')).toBe('50');
    // TZ Asia/Seoul — 로컬 자정은 전날 15:00Z
    expect(last.get('startDate')).toBe('2026-03-31T15:00:00.000Z');
    expect(last.get('endDate')).toBe('2026-04-30T14:59:59.999Z');
  });

  it('목록에 없는 사용자 userId 는 「사용자 #id」로 보이고 그 userId 로 조회한다', async () => {
    const { queries } = renderAudit({ path: AUDIT_PATH + '?userId=250' });

    await waitFor(() => expect(screen.getByRole('combobox', { name: '사용자 필터' })).toHaveTextContent('사용자 #250'));
    await expectLastQuery(queries, 'userId', '250');
  });

  it('숨은 글자 표기로 라벨이 같아진 두 사용자 중 고른 사용자만 강조되고, 다른 쪽을 고르면 그 값으로 바뀐다 (WD-1404 리뷰 후속)', async () => {
    // 7번 이름의 숨은 글자(U+200B)는 「\u200B」 로 보이므로 8번 이름(글자 그대로 \u200B)과 라벨이 같다
    const twins = [
      createUser({ id: 7, name: 'kim\u200B', username: 'kim@example.com' }),
      createUser({ id: 8, name: 'kim\\u200B', username: 'kim@example.com' }),
    ];
    const { user, queries } = renderAudit({ path: AUDIT_PATH + '?userId=8', users: twins });
    await expectLastQuery(queries, 'userId', '8');

    await user.click(screen.getByRole('combobox', { name: '사용자 필터' }));
    const twinOptions = await screen.findAllByRole('option', { name: 'kim\\u200B (kim@example.com)' });
    expect(twinOptions).toHaveLength(2);
    expect(twinOptions[0]).toHaveAttribute('aria-selected', 'false');
    expect(twinOptions[1]).toHaveAttribute('aria-selected', 'true');

    // 강조되지 않은 7번을 고르면 7번으로 필터가 바뀐다 — 같은 라벨이어도 값으로 고른다
    await user.click(twinOptions[0]);
    await expectLastQuery(queries, 'userId', '7');
  });

  it('필터를 바꾸면 page 가 주소에서 지워진다', async () => {
    const { user, location } = renderAudit({ path: AUDIT_PATH + '?page=1', ...manyPages });
    await waitFor(() => expect(location()).toMatch(/[?&]page=1/));

    await pickOption(user, '결과 필터', '성공');

    await waitFor(() => expect(location()).toMatch(/[?&]result=SUCCESS(&|$)/));
    expect(location()).not.toMatch(/[?&]page=/);
  });

  it('잘못된 주소 값(없는 액션·숫자 아닌 userId·달력에 없는 날짜·허용 밖 크기·숫자 아닌 쪽)은 기본으로 읽고 오류 토스트가 없다', async () => {
    const { queries } = renderAudit({ path: AUDIT_PATH + '?action=NOPE&userId=abc&from=2026-13-40&size=7&page=x' });

    await screen.findByRole('table', { name: '감사 로그' });
    await waitFor(() => expect(queries.length).toBeGreaterThan(0));
    const last = queries.at(-1)!;
    expect(last.has('actionType')).toBe(false);
    expect(last.has('userId')).toBe(false);
    expect(last.has('startDate')).toBe(false);
    expect(last.get('size')).toBe('20');
    expect(last.get('page')).toBe('0');
    expect(document.querySelector('[data-sonner-toast][data-type="error"]')).toBeNull();
  });

  it('필터 초기화는 필터 키만 지우고 size 는 남긴다', async () => {
    // 필터가 걸린 빈 결과여야 「필터 초기화」 버튼이 나온다. 페이지 크기(size)는 필터가 아니라 초기화 대상이 아니다
    const { user, location } = renderAudit({
      path: AUDIT_PATH + '?q=abc&result=FAILURE&from=2026-04-01&to=2026-04-30&page=2&size=50',
      logs: [],
    });

    await user.click(await screen.findByRole('button', { name: '필터 초기화' }));

    // 초기화 뒤 남는 키는 size 하나뿐이어야 한다
    await waitFor(() => expect(location()).toBe(AUDIT_PATH + '?size=50'));
  });

  it('권한 코드를 아직 모르는 채(내 권한 응답 대기) 들어온 ADMIN 도 주소의 userId 필터가 모든 요청에 걸린다 (리뷰 후속)', async () => {
    // 권한을 모른 채 화면이 그려지는 것은 오프라인으로 들어온 ADMIN 뿐이다(WD-1234). 그때 userId 를 빈 값으로 읽으면
    // 연결되는 순간 거르지 않은 목록 요청이 먼저 나갔다.
    const permissions = createGate();
    const { queries } = renderAudit({
      path: AUDIT_PATH + '?userId=5',
      permissions: permissions.promise.then(() => ['audit:read', 'user:read']),
    });

    expect(screen.getByRole('heading', { level: 1, name: '감사 로그' })).toBeInTheDocument();
    expect(await screen.findByRole('combobox', { name: '사용자 필터' })).toBeInTheDocument();
    await waitFor(() => expect(queries.length).toBeGreaterThan(0));
    await sleep(200);
    expect(queries.map((q) => q.get('userId'))).toEqual(queries.map(() => '5'));

    // 권한 응답이 도착해도 같은 필터가 유지된다
    permissions.release();
    await sleep(200);
    expect(queries.map((q) => q.get('userId'))).toEqual(queries.map(() => '5'));
  });

  it('사용자 조회 권한(user:read)이 없으면 사용자 필터가 숨고 주소의 userId 필터를 API 에 걸지 않는다', async () => {
    // 드롭다운이 숨겨져 풀 수 없는 필터가 걸리지 않아야 한다 — 비 ADMIN 에게 user:read 없이 audit:read 만 부여
    const { queries } = renderAudit({
      path: AUDIT_PATH + '?userId=5',
      auth: { isAdmin: false },
      permissions: ['audit:read'],
    });

    await screen.findByRole('table', { name: '감사 로그' });
    await waitFor(() => expect(queries.length).toBeGreaterThan(0));
    await screen.findByText('감사 로그 1');
    expect(screen.queryByRole('combobox', { name: '사용자 필터' })).toBeNull();
    for (const q of queries) expect(q.has('userId')).toBe(false);
  });

  it('주소의 시작일이 종료일보다 늦으면 기본(날짜 미지정)으로 읽고, 날짜를 고쳐도 반대쪽 값이 되살아나지 않는다 (리뷰 후속)', async () => {
    const { queries, location } = renderAudit({ path: AUDIT_PATH + '?from=2026-05-01&to=2026-04-01' });

    await screen.findByText('감사 로그 1');
    for (const q of queries) {
      expect(q.has('startDate')).toBe(false);
      expect(q.has('endDate')).toBe(false);
    }
    expect(startInput()).toHaveValue('');
    expect(endInput()).toHaveValue('');
    expect(screen.queryByText(/날짜 범위가 올바르지 않습니다/)).toBeNull();

    // 날짜를 고치면 주소에 남아 있던 반대쪽 값이 되살아나지 않는다
    setDate(startInput(), '2026-03-01');
    await waitFor(() => expect(location()).toMatch(/[?&]from=2026-03-01(&|$)/));
    expect(location()).not.toMatch(/[?&]to=/);
    expect(endInput()).toHaveValue('');
  });

  it('화면에서 시작일을 종료일보다 늦게 고치면 칸은 그대로 두고 안내를 보인다 (#541 유지)', async () => {
    renderAudit({ path: AUDIT_PATH + '?to=2026-04-01' });
    await screen.findByText('감사 로그 1');

    setDate(startInput(), '2026-05-01');

    await waitFor(() => expect(startInput()).toHaveValue('2026-05-01'));
    expect(endInput()).toHaveValue('2026-04-01');
    expect((await screen.findAllByText(/날짜 범위가 올바르지 않습니다/)).length).toBeGreaterThan(0);
  });

  // E2E 「서로 다른 필터(종료일 → 시작일)를 연달아 바꿔도 둘 다 주소에 남는다」는 여기에 합쳤다 — happy-dom 은 입력마다 바로 다시 그려
  // 따로따로 고치는 시험은 구현을 되돌려도 통과하므로(변이 검증으로 확인), 한 작업 안에서 연달아 고치는 이 시험만이 앞선 쓰기 손실을 잡는다.
  it('다시 그려지기 전에 두 날짜 칸을 연달아 고쳐도 두 값이 모두 남고, 마지막 요청에 두 날짜가 함께 실린다 (리뷰 후속)', async () => {
    const { queries, location } = renderAudit();
    await screen.findByText('감사 로그 1');

    // 한 작업(act) 안에서 연달아 바꿔 첫 변경이 다시 그려지기 전에 둘째 변경 핸들러가 불리게 한다
    act(() => {
      setDate(startInput(), '2026-03-01');
      setDate(endInput(), '2026-04-01');
    });

    await waitFor(() => expect(location()).toMatch(/[?&]to=2026-04-01(&|$)/));
    expect(location()).toMatch(/[?&]from=2026-03-01(&|$)/);
    expect(startInput()).toHaveValue('2026-03-01');
    expect(endInput()).toHaveValue('2026-04-01');
    // 어느 쪽도 옛 값·빈 값으로 되돌아가지 않는다
    await waitFor(() => expect(queries.at(-1)?.has('startDate') && queries.at(-1)?.has('endDate')).toBe(true));
  });

  it('연달아 고쳐 만든 역전 범위는 칸에 남고 안내를 보이며 두 날짜가 함께 실린 요청은 나가지 않는다 (리뷰 후속, #541)', async () => {
    const { queries, location } = renderAudit();
    await screen.findByText('감사 로그 1');

    act(() => {
      setDate(startInput(), '2026-05-01');
      setDate(endInput(), '2026-04-01');
    });

    await waitFor(() => expect(location()).toMatch(/[?&]to=2026-04-01(&|$)/));
    expect(location()).toMatch(/[?&]from=2026-05-01(&|$)/);
    expect(startInput()).toHaveValue('2026-05-01');
    expect(endInput()).toHaveValue('2026-04-01');
    expect((await screen.findAllByText(/날짜 범위가 올바르지 않습니다/)).length).toBeGreaterThan(0);
    // 역전된 동안 요청은 보류된다 — 두 날짜가 함께 실린 요청은 하나도 없다
    await sleep(200);
    expect(queries.filter((q) => q.has('startDate') && q.has('endDate'))).toHaveLength(0);
  });

  it('형식이 틀린 반대쪽 날짜는 날짜를 고칠 때 주소에서 지운다 (리뷰 후속)', async () => {
    const { location } = renderAudit({ path: AUDIT_PATH + '?to=2026-13-40' });
    await screen.findByText('감사 로그 1');
    expect(endInput()).toHaveValue('');

    setDate(startInput(), '2026-03-01');

    await waitFor(() => expect(location()).toMatch(/[?&]from=2026-03-01(&|$)/));
    expect(location()).not.toMatch(/[?&]to=/);
  });

  // WD-1386: 디바운스(300ms) 중에는 주소가 이미 page 없음(0쪽)이지만 조회는 아직 옛 검색어 — 옛 검색어의 첫 쪽 낭비 요청이 나가면 안 된다
  it('3쪽에서 검색어를 입력하면 옛 검색어 첫 쪽 요청 없이 새 검색어 첫 쪽만 요청한다 (WD-1386)', async () => {
    const { user, queries, location } = renderAudit({ path: AUDIT_PATH + '?q=foo&page=2', logs: createAuditLogs(3), pageInfo: { page: 2, totalElements: 200, totalPages: 4 } });
    await waitFor(() => expect(queries.at(-1)?.get('page')).toBe('2'));
    expect(queries.at(-1)?.get('search')).toBe('foo');
    const before = queries.length;

    await user.type(searchInput(), 'x');

    await waitFor(() => expect(location()).toMatch(/[?&]q=foox(&|$)/));
    expect(location()).not.toMatch(/[?&]page=/);
    await expectLastQuery(queries, 'search', 'foox');
    expect(queries.at(-1)?.get('page')).toBe('0');

    await sleep(500);
    const after = queries.slice(before);
    expect(after).toHaveLength(1);
    expect(after[0].get('search')).toBe('foox');
    expect(after[0].get('page')).toBe('0');
  });

  // WD-1386 자체 리뷰: 디바운스 중 다른 필터를 바꾸면 옛 쪽(2)을 붙잡지 않는다 — 새 필터에 없는 쪽을 받아 빈 목록이 깜빡이지 않게.
  it('디바운스 중 결과 필터를 바꾸면 옛 쪽이 아니라 첫 쪽으로 조회한다 (WD-1386)', async () => {
    const { user, queries } = renderAudit({ path: AUDIT_PATH + '?q=foo&page=2', logs: createAuditLogs(3), pageInfo: { page: 2, totalElements: 200, totalPages: 4 } });
    await waitFor(() => expect(queries.at(-1)?.get('page')).toBe('2'));
    const before = queries.length;

    await user.type(searchInput(), 'x');
    // 디바운스(300ms) 안에 필터를 바꿔야 하므로 느린 사용자 이벤트 대신 즉시 동작하는 fireEvent 로 연다
    fireEvent.click(screen.getByRole('combobox', { name: '결과 필터' }));
    fireEvent.click(await screen.findByRole('option', { name: '성공' }));

    // 디바운스 중(검색어 미확정) 새 필터 요청은 첫 쪽이어야 하고 검색어는 아직 옛 값이다
    await expectLastQuery(queries, 'result', 'SUCCESS');
    expect(queries.at(-1)?.get('search')).toBe('foo');
    expect(queries.at(-1)?.get('page')).toBe('0');

    // 디바운스가 끝나면 새 검색어 첫 쪽으로 조회한다
    await expectLastQuery(queries, 'search', 'foox');
    expect(queries.at(-1)?.get('page')).toBe('0');
    expect(queries.slice(before).some((q) => q.get('page') === '2')).toBe(false);
  });
});

describe('감사 로그 — 조회 실패 안내 (WD-930·WD-1349)', () => {
  const failure = (status: number, message: string) => () => HttpResponse.json(messageBody(message), { status });
  const retryButton = () => within(screen.getByRole('table', { name: '감사 로그' })).queryByRole('button', { name: '다시 시도' });
  const resetButton = () => within(screen.getByRole('table', { name: '감사 로그' })).queryByRole('button', { name: '필터 초기화' });

  it('필터가 적용된 조회 실패 403 은 권한 안내(status)만 표시하고 다시 시도·필터 초기화는 없다', async () => {
    renderAudit({ path: AUDIT_PATH + '?action=LOGIN&page=1&size=50', respond: failure(403, 'Access denied') });

    await expectTableError('감사 로그 목록을 볼 권한이 없습니다. 관리자에게 권한을 요청하세요.', { tone: 'muted' });
    expect(retryButton()).toBeNull();
    expect(resetButton()).toBeNull();
  });

  it('필터가 적용된 조회 실패 400 은 서버 사유와 필터 초기화만 표시한다(다시 시도 없음)', async () => {
    const message = '감사 로그 조회 조건이 올바르지 않습니다.';
    renderAudit({ path: AUDIT_PATH + '?action=LOGIN', respond: failure(400, message) });

    await expectTableError(message, { action: '필터 초기화' });
    expect(retryButton()).toBeNull();
  });

  it.each([
    { query: 'page=1', requestedPage: '1', requestedSize: '20' },
    { query: 'size=50', requestedPage: '0', requestedSize: '50' },
    { query: 'page=1&size=50', requestedPage: '1', requestedSize: '50' },
  ])('목록 $query 조회가 400 이면 기본 페이지와 크기로 복구한다 (WD-1349)', async ({ query, requestedPage, requestedSize }) => {
    const message = '감사 로그 조회 조건이 올바르지 않습니다.';
    let recovered = false;
    const { user, queries, location } = renderAudit({
      path: AUDIT_PATH + '?' + query,
      respond: () =>
        recovered
          ? HttpResponse.json(createPageResponse([createAuditLog({ description: '기본 페이지의 감사 로그' })], { size: 20 }))
          : HttpResponse.json(messageBody(message), { status: 400 }),
    });
    await waitFor(() => expect(queries).toHaveLength(1));
    expect(Object.fromEntries(queries[0])).toEqual({ page: requestedPage, size: requestedSize });
    await expectTableError(message, { action: '필터 초기화' });
    expect(retryButton()).toBeNull();

    recovered = true;
    await user.click(screen.getByRole('button', { name: '필터 초기화' }));

    // 초기화 요청은 기본 페이지·크기이고 주소의 page·size 가 지워진다
    await waitFor(() => expect(queries).toHaveLength(2));
    expect(Object.fromEntries(queries[1])).toEqual({ page: '0', size: '20' });
    expect(await screen.findByRole('cell', { name: '기본 페이지의 감사 로그' })).toBeInTheDocument();
    expect(location()).toBe(AUDIT_PATH);
    // 복구된 행(위 findByRole)이 그려진 뒤 — 옛 오류 안내(alert)가 사라졌는지 동기로 본다 (WD-1659·WD-1663)
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('검색어 입력 중에는 직전 목록과 전체 건수를 그대로 두고, 디바운스가 끝나면 새 검색어로 한 번 조회한다 (WD-1349)', async () => {
    const { user, queries } = renderAudit({
      logs: [1, 2, 3].map((id) => createAuditLog({ id, description: '감사 로그 ' + id })),
      pageInfo: { size: 20 },
    });
    expect(await screen.findByRole('cell', { name: '감사 로그 3' })).toBeInTheDocument();
    expect(screen.getByText(/총 3건/)).toBeInTheDocument();
    const before = queries.length;

    await user.type(searchInput(), 'abc');

    // 디바운스가 끝나기 전에는 직전 목록과 건수 문구가 그대로이고 새 요청도 없다
    expect(screen.getByRole('cell', { name: '감사 로그 3' })).toBeInTheDocument();
    expect(within(screen.getAllByRole('rowgroup')[1]).getAllByRole('row')).toHaveLength(3);
    expect(screen.getByText(/총 3건/)).toBeInTheDocument();
    expect(queries.length).toBe(before);

    await waitFor(() => expect(queries.length).toBe(before + 1));
    expect(queries.at(-1)?.get('search')).toBe('abc');
  });

  it('오류가 보이는 중 검색어를 입력하면 디바운스 동안 낡은 오류와 다시 시도 버튼을 숨기고, 새 결과가 오면 목록을 보인다 (WD-1349)', async () => {
    const { user } = renderAudit({
      respond: (q) =>
        q.get('search') === 'abc'
          ? HttpResponse.json(createPageResponse([createAuditLog({ id: 1, description: '검색으로 받은 감사 로그' })]))
          : HttpResponse.json(messageBody('서버 오류 테스트'), { status: 500 }),
    });
    await expectTableError('서버 오류 테스트', { action: '다시 시도' });
    const table = screen.getByRole('table', { name: '감사 로그' });

    await user.type(searchInput(), 'abc');

    // 디바운스 동안 낡은 오류를 숨긴다
    expect(within(table).queryByRole('alert')).toBeNull();
    expect(retryButton()).toBeNull();

    expect(await within(table).findByRole('cell', { name: '검색으로 받은 감사 로그' })).toBeInTheDocument();
    expect(within(table).queryByRole('alert')).toBeNull();
  });
});

describe('감사 로그 — 검색어 길이 상한 (WD-1111)', () => {
  it('검색 입력은 1,000자까지만 받고 그 길이로 요청한다(maxLength 속성 + 값 자르기)', async () => {
    const { queries } = renderAudit({ logs: [createAuditLog({ id: 1 })] });
    await waitFor(() => expect(queries).toHaveLength(1));

    expect(searchInput()).toHaveAttribute('maxlength', '1000');

    // 1,200자를 한 번에 넣어도 화면 값·요청 모두 1,000자로 잘린다(서버 상한 400 을 화면에서 먼저 막는다)
    fireEvent.change(searchInput(), { target: { value: '가'.repeat(1200) } });

    await waitFor(() => expect(searchInput()).toHaveValue('가'.repeat(1000)));
    await waitFor(() => expect(queries.at(-1)?.get('search')?.length).toBe(1000));
  });

  it('서버가 검색어 길이로 400 을 주면 표에 그 사유가 보인다', async () => {
    renderAudit({
      respond: () =>
        HttpResponse.json(
          {
            status: 400,
            error: 'Bad Request',
            message: '입력값이 올바르지 않습니다.',
            errors: { search: '검색어는 최대 1,000자까지 입력할 수 있습니다.' },
          },
          { status: 400 },
        ),
    });

    await expectTableError('검색어는 최대 1,000자까지 입력할 수 있습니다.');
  });
});

describe('감사 로그 필터 — 가벼운 선택 (WD-1414)', () => {
  it('필터를 열어도 body 에 pointer-events:none 을 걸지 않고, 고르면 결과 쿼리가 실리며 닫힌다', async () => {
    const { user, queries } = renderAudit();
    await screen.findByText('감사 로그 1');

    const trigger = screen.getByRole('combobox', { name: '결과 필터' });
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    await user.click(trigger);
    expect(await screen.findByRole('listbox', { name: '결과 필터' })).toBeInTheDocument();
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    // 문서 전체 스타일 무효화(상속 속성)를 일으키는 전역 잠금이 없어야 한다
    expect(document.body.style.pointerEvents).not.toBe('none');
    // 전체 결과가 고른 상태로 표시된다
    expect(screen.getByRole('option', { name: '전체 결과' })).toHaveAttribute('aria-selected', 'true');

    await user.click(screen.getByRole('option', { name: '실패' }));

    await expectLastQuery(queries, 'result', 'FAILURE');
    await waitFor(() => expect(screen.queryByRole('listbox')).toBeNull());
    expect(trigger).toHaveTextContent('실패');
  });

  it('주소의 리소스·결과 값이 옵션에 없으면 전체 항목이 보이고 빈 칸이 아니다', async () => {
    renderAudit({ path: AUDIT_PATH + '?resource=zzz&result=zzz' });
    await screen.findByText('감사 로그 1');
    expect(screen.getByRole('combobox', { name: '리소스 필터' })).toHaveTextContent('전체 리소스');
    expect(screen.getByRole('combobox', { name: '결과 필터' })).toHaveTextContent('전체 결과');
  });

  it('같은 값을 다시 고르면 조회를 다시 하지 않고 닫기만 한다(쪽 유지) — Select 와 같게', async () => {
    // 2쪽을 보던 중 이미 고른 「전체 결과」를 다시 누르면, 값이 바뀐 것으로 알려 1쪽으로 돌아가면 안 된다
    const { user, queries, location } = renderAudit({
      path: AUDIT_PATH + '?page=2',
      logs: createAuditLogs(3),
      pageInfo: { page: 2, totalElements: 200, totalPages: 4 },
    });
    await screen.findByText('감사 로그 1');
    const before = queries.length;

    await user.click(screen.getByRole('combobox', { name: '결과 필터' }));
    await user.click(await screen.findByRole('option', { name: '전체 결과' })); // 이미 고른 값

    await waitFor(() => expect(screen.queryByRole('listbox')).toBeNull());
    await sleep(300);
    expect(queries.length).toBe(before);
    expect(location()).toMatch(/[?&]page=2(&|$)/);
  });
});

describe('감사 로그 페이지네이션 (이슈 #65·WD-982·WD-1025)', () => {
  /** 390건 / 20건 = 20쪽 */
  const twentyPages = { logs: Array.from({ length: 20 }, (_, i) => createAuditLog({ id: i + 1 })), pageInfo: { totalElements: 390, totalPages: 20 } };

  it('페이지 번호 버튼이 보이고 「마지막 페이지」를 누르면 page=19 로 다시 조회한다', async () => {
    const { user, queries } = renderAudit(twentyPages);

    const nav = await screen.findByRole('navigation', { name: '페이지네이션' });
    expect(within(nav).getByRole('button', { name: '1 페이지' })).toBeInTheDocument();
    expect(within(nav).getByRole('button', { name: '20 페이지' })).toBeInTheDocument();

    await user.click(within(nav).getByRole('button', { name: '마지막 페이지' }));

    await expectLastQuery(queries, 'page', '19');
  });

  it('페이지당 선택을 바꾸면 size 가 전달되고 page 는 0 으로 리셋된다', async () => {
    const { user, queries } = renderAudit(twentyPages);
    const nav = await screen.findByRole('navigation', { name: '페이지네이션' });
    // 먼저 마지막 페이지로(page=19)
    await user.click(within(nav).getByRole('button', { name: '마지막 페이지' }));
    await expectLastQuery(queries, 'page', '19');

    await user.click(screen.getByRole('combobox', { name: '페이지당' }));
    await user.click(await screen.findByRole('option', { name: '50' }));

    // 같은 요청에서 size=50 이고 page 가 0 으로 리셋됐다
    await expectLastQuery(queries, 'size', '50');
    expect(queries.at(-1)?.get('page')).toBe('0');
  });

  it('첫 페이지에서는 처음/이전이 잠기고 다음/마지막은 열려 있다', async () => {
    renderAudit({ ...twentyPages, pageInfo: { ...twentyPages.pageInfo, page: 0 } });
    const nav = await screen.findByRole('navigation', { name: '페이지네이션' });

    expect(within(nav).getByRole('button', { name: '처음 페이지' })).toHaveAttribute('aria-disabled', 'true');
    expect(within(nav).getByRole('button', { name: '이전 페이지' })).toHaveAttribute('aria-disabled', 'true');
    expect(within(nav).getByRole('button', { name: '다음 페이지' })).not.toHaveAttribute('aria-disabled');
    expect(within(nav).getByRole('button', { name: '마지막 페이지' })).not.toHaveAttribute('aria-disabled');
  });

  it('결과가 0건이어도 「페이지당」 선택기가 보이고 바꾸면 size 가 전달된다 (WD-982 리뷰 후속)', async () => {
    const { user, queries } = renderAudit({ logs: [], pageInfo: { totalElements: 0, totalPages: 0 } });

    // 응답이 0건이어도 받았으므로 「페이지당」 줄은 남아 크기를 바꿀 수 있다
    expect(await screen.findByText('페이지당')).toBeInTheDocument();
    await user.click(screen.getByRole('combobox', { name: '페이지당' }));
    await user.click(await screen.findByRole('option', { name: '50' }));

    await expectLastQuery(queries, 'size', '50');
  });

  it('기록을 받기 전(첫 로딩 지연)·날짜 역순일 때는 「페이지당」 선택기가 보이지 않는다 (WD-982)', async () => {
    const first = createGate();
    const { queries } = renderAudit({
      respond: async () => {
        await first.promise;
        return HttpResponse.json(createPageResponse(createAuditLogs(20), { totalElements: 29, totalPages: 2 }));
      },
    });
    // 첫 로딩 지연 — 기억한 쪽 수가 0 이라 「페이지당」 줄만 홀로 그려지면 안 된다
    await waitFor(() => expect(queries.length).toBeGreaterThan(0));
    expect(screen.queryByText('페이지당')).toBeNull();

    first.release();
    expect(await screen.findByText('감사 로그 1')).toBeInTheDocument();
    expect(screen.getByText('페이지당')).toBeInTheDocument();

    // 날짜 역순 — 조건이 바뀌어 기억이 비고 조회도 보류되므로 마찬가지로 숨는다
    setDate(endInput(), '2026-09-01');
    setDate(startInput(), '2026-09-08');
    expect(await screen.findByText('날짜 범위가 올바르지 않아 조회할 수 없습니다.')).toBeInTheDocument();
    expect(screen.queryByText('페이지당')).toBeNull();
  });

  it('필터(검색어)를 바꾸면 응답 전에 이전 조건의 행이 보이지 않는다 (WD-932)', async () => {
    const held = createGate();
    const { queries } = renderAudit({
      respond: async (q) => {
        if (q.get('search')) await held.promise;
        return HttpResponse.json(createPageResponse(createAuditLogs(20), { totalElements: 29, totalPages: 2 }));
      },
    });
    expect(await screen.findByText('감사 로그 1')).toBeInTheDocument();

    fireEvent.change(searchInput(), { target: { value: '다른 조건' } });
    // 새 검색어 요청이 붙잡힌 동안
    await waitFor(() => expect(queries.some((q) => q.get('search') === '다른 조건')).toBe(true));
    expect(screen.queryByText('감사 로그 1')).toBeNull();

    held.release();
    expect(await screen.findByText('감사 로그 1')).toBeInTheDocument();
  });
});
