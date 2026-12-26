import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it, vi } from 'vitest';

vi.mock('cytoscape', async () => (await import('@/test/cytoscapeFake')).cytoscapeFakeModule);
vi.mock('cytoscape-euler', async () => (await import('@/test/cytoscapeFake')).pluginFakeModule);
vi.mock('cytoscape-expand-collapse', async () => (await import('@/test/cytoscapeFake')).pluginFakeModule);
vi.mock('cytoscape-fcose', async () => (await import('@/test/cytoscapeFake')).pluginFakeModule);
vi.mock('next-themes', () => ({ useTheme: () => ({ resolvedTheme: 'light' }) }));
vi.mock('@/hooks/useCanvasBackground', () => ({ useCanvasBackground: () => '#ffffff' }));

import { ontologyHandlers, type OntologyRecord } from '@/test/msw/ontologyHandlers';
import type { OntologySchema, OntologySummary } from '@/types/ontology';

import {
  createArchivedOntologySummary,
  createDraftOntologySummary,
  createOntologySummaries,
} from '../../../e2e/factories/mapping.factory';
import { createOntologySchema } from '../../../e2e/factories/ontology.factory';
import { createGate, expectNoRequest } from './adminShared.test-helpers';
import { captureOntologyWrite, renderOntology } from './ontologyTest.test-helpers';

const draftSchema = () => createOntologySchema({ domain: '소방시설 점검', entities: [], relations: [] });
/** 기본 스키마 묶음 — id 3 은 엔티티 0개 초안이다 */
const defaultSchemas = (): Record<number, OntologySchema> => ({
  1: createOntologySchema(),
  2: createOntologySchema({ domain: '건축물 대장', schemaVersion: 3 }),
  3: draftSchema(),
  4: createOntologySchema({ domain: '구 화재조사(2024)' }),
  5: createOntologySchema({ domain: '신규 도메인', entities: [], relations: [] }),
});
/** 초안(id 3)에 엔티티가 있는 묶음 — 활성화를 실제로 누르는 시험용(WD-1710 뒤 빈 초안은 막힌다) */
const withDraftEntities = () => ({ ...defaultSchemas(), 3: createOntologySchema({ domain: '소방시설 점검' }) });
const lifecycleSummaries = () => [...createOntologySummaries(), createDraftOntologySummary(), createArchivedOntologySummary()];

/** 생명주기 시험 공용 읽기 핸들러 — 목록은 활성 2 + 초안 1 + 은퇴 1, 스키마는 id 별로 따로 둔다 */
function lifecycleHandlers(extra: { schemas?: Record<number, OntologySchema>; summaries?: OntologySummary[] } = {}) {
  return ontologyHandlers({
    summaries: extra.summaries ?? lifecycleSummaries(),
    schemas: extra.schemas ?? defaultSchemas(),
  });
}

type View = ReturnType<typeof renderOntology>;

/** 온톨로지 선택기를 열어 옵션을 고른다 */
async function chooseOntology(user: View['user'], optionName: string | RegExp) {
  await user.click(await screen.findByRole('combobox', { name: '지식 모델 선택' }));
  await user.click(await screen.findByRole('option', { name: optionName }));
}

/** 선택기의 「지식 모델 관리」 대화상자를 연다 */
async function openManage(user: View['user']) {
  await chooseOntology(user, /지식 모델 관리/);
  return screen.findByTestId('ontology-manage-dialog');
}

/** 「새 지식 모델」 대화상자를 연다 */
async function openCreate(user: View['user']) {
  await user.click(await screen.findByRole('button', { name: '새 지식 모델' }));
  const dialog = await screen.findByTestId('ontology-create-dialog');
  return { dialog, input: within(dialog).getByLabelText(/도메인/) as HTMLInputElement };
}

const rowOf = (dialog: HTMLElement, name: RegExp) => within(dialog).getByRole('row', { name });

describe('온톨로지 — 선택·생성', () => {
  it('선택기에서 온톨로지를 고르면 해당 스키마를 조회하고 선택이 바뀐다', async () => {
    const record: OntologyRecord = {};
    const { user } = renderOntology('model', {
      handlers: ontologyHandlers({
        summaries: lifecycleSummaries(),
        schemas: { 1: createOntologySchema(), 2: createOntologySchema({ domain: '건축물 대장', schemaVersion: 3 }) },
        record,
      }),
    });
    await chooseOntology(user, /건축물 대장/);
    // 선택 → by-id 조회가 실제로 일어난다(선택기가 표시만 바꾸는 것이 아니다)
    await waitFor(() => expect(record.schemaIds).toContain(2));
    expect(screen.getByRole('combobox', { name: '지식 모델 선택' })).toHaveTextContent('건축물 대장');
  });

  it('새 온톨로지는 도메인명만 받아 draft 로 생성된다', async () => {
    const post = captureOntologyWrite('post', '/api/v1/ontologies', { status: 201, body: 5 });
    const { user } = renderOntology('model', { handlers: [post.handler, ...lifecycleHandlers()] });
    const { dialog, input } = await openCreate(user);
    await user.type(input, '신규 도메인');
    await user.click(within(dialog).getByRole('button', { name: '만들기' }));
    // status 가 draft 가 아니면 사람 검토 없이 운영에 들어간다
    await waitFor(() => expect(post.requests).toHaveLength(1));
    expect(post.requests[0]).toEqual({ domain: '신규 도메인', status: 'draft', entities: [], relations: [] });
    // 창을 연 채 성공하면 알림은 없다(WD-1889) — 늦은 성공만 알린다. 창이 닫힌 것이 응답 처리가 끝난 신호다
    await waitFor(() => expect(screen.queryByTestId('ontology-create-dialog')).not.toBeInTheDocument());
    expect(screen.queryByText(/만들었습니다/)).not.toBeInTheDocument();
  });

  it('도메인은 필수 표시가 있고 비운 채 만들면 요청 없이 오류가 칸에 이어진다(WD-817·WD-818)', async () => {
    const post = captureOntologyWrite('post', '/api/v1/ontologies', { status: 201, body: 5 });
    const { user } = renderOntology('model', { handlers: [post.handler, ...lifecycleHandlers()] });
    const { dialog, input } = await openCreate(user);
    const label = dialog.querySelector('label[for="ontology-domain"]')!;
    expect(label).toHaveTextContent(/^도메인\*$/);
    expect(label.querySelector('span.text-destructive')).toHaveTextContent('*');
    expect(input).toHaveAttribute('aria-required', 'true');

    await user.click(within(dialog).getByRole('button', { name: '만들기' }));
    // 오류는 알림 역할이고 칸에 이어진다
    const alert = within(dialog).getByRole('alert');
    expect(alert).toHaveTextContent('도메인명을 입력하세요.');
    expect(alert).toHaveAttribute('id', 'ontology-domain-error');
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(input).toHaveAttribute('aria-describedby', expect.stringContaining('ontology-domain-error'));
    await expectNoRequest(post.requests);
  });

  it('도메인 중복(409)은 서버 문구를 알림으로 칸에 보이고 대화상자를 닫지 않는다', async () => {
    // 실제 백엔드 페이로드(GlobalExceptionHandler → ErrorResponse.message)와 같은 문구를 쓴다
    const post = captureOntologyWrite('post', '/api/v1/ontologies', {
      status: 409,
      body: { message: '이미 같은 도메인의 지식 모델이 있습니다: 화재조사 보고서' },
    });
    const { user } = renderOntology('model', { handlers: [post.handler, ...lifecycleHandlers()] });
    const { dialog, input } = await openCreate(user);
    await user.type(input, '화재조사 보고서');
    await user.click(within(dialog).getByRole('button', { name: '만들기' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('이미 같은 도메인의 지식 모델이 있습니다: 화재조사 보고서');
    // 다이얼로그가 닫히지 않아야 이름을 고칠 수 있다
    expect(screen.getByTestId('ontology-create-dialog')).toBeInTheDocument();
  });
});

describe('온톨로지 — 새 온톨로지 대화상자 입력 가드(WD-819)', () => {
  const DUPLICATE = { message: '이미 존재하는 도메인입니다.' };
  /** 닫힌 뒤 온 409 의 알림 — 만들던 이름과 서버 사유를 함께 담는다(WD-1889) */
  const LATE_FAILURE = `지식 모델 「화재」 생성에 실패했습니다 — 사유: ${DUPLICATE.message}`;

  /** 도메인 오류가 없는 상태 — 알림도 오류 문구도 없고 칸이 aria-invalid 가 아니다 */
  function expectNoDomainError(scope: HTMLElement, text?: string) {
    expect(within(scope).queryByRole('alert')).not.toBeInTheDocument();
    if (text) expect(within(scope).queryByText(text)).not.toBeInTheDocument();
    expect(scope.querySelector('#ontology-domain')).not.toHaveAttribute('aria-invalid', 'true');
  }

  it('요청 중 Enter 를 거듭 눌러도 POST 는 한 번이다', async () => {
    const gate = createGate();
    const post = captureOntologyWrite('post', '/api/v1/ontologies', { status: 201, body: 5, gate: gate.promise });
    const { user } = renderOntology('model', { handlers: [post.handler, ...lifecycleHandlers()] });
    const { input } = await openCreate(user);
    await user.type(input, '화재');
    // 렌더 사이에 끼지 않도록 동기로 세 번 보낸다 — 제출 잠금이 없으면 POST 가 세 번 나간다
    for (let i = 0; i < 3; i++) fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(post.requests).toHaveLength(1));
    // 응답을 풀기 전까지는 더 나가지 않는다(잠금) — 풀고 난 뒤에도 1건
    gate.release();
    await waitFor(() => expect(screen.queryByTestId('ontology-create-dialog')).not.toBeInTheDocument());
    expect(post.requests).toHaveLength(1);
  });

  it('도메인 오류는 입력을 고치면 사라진다', async () => {
    const { user } = renderOntology('model', { handlers: lifecycleHandlers() });
    const { dialog, input } = await openCreate(user);
    await user.click(within(dialog).getByRole('button', { name: '만들기' }));
    expect(within(dialog).getByRole('alert')).toHaveTextContent('도메인명을 입력하세요.');
    expect(input).toHaveAttribute('aria-invalid', 'true');
    await user.type(input, '화재');
    expectNoDomainError(dialog);
  });

  it('서버 409 오류 뒤 닫았다 다시 열면 오류는 없고 입력한 값은 남는다', async () => {
    const post = captureOntologyWrite('post', '/api/v1/ontologies', { status: 409, body: DUPLICATE });
    const { user } = renderOntology('model', { handlers: [post.handler, ...lifecycleHandlers()] });
    const { dialog, input } = await openCreate(user);
    await user.type(input, '화재');
    await user.click(within(dialog).getByRole('button', { name: '만들기' }));
    expect(await within(dialog).findByText(DUPLICATE.message)).toBeInTheDocument();

    await user.click(within(dialog).getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByTestId('ontology-create-dialog')).not.toBeInTheDocument());
    const { dialog: reopened, input: reopenedInput } = await openCreate(user);
    expectNoDomainError(reopened, DUPLICATE.message);
    expect(reopenedInput).toHaveValue('화재');
  });

  it('서버 409 오류는 도메인을 고치면 사라진다', async () => {
    const post = captureOntologyWrite('post', '/api/v1/ontologies', { status: 409, body: DUPLICATE });
    const { user } = renderOntology('model', { handlers: [post.handler, ...lifecycleHandlers()] });
    const { dialog, input } = await openCreate(user);
    await user.type(input, '화재');
    await user.click(within(dialog).getByRole('button', { name: '만들기' }));
    expect(await within(dialog).findByText(DUPLICATE.message)).toBeInTheDocument();
    expect(input).toHaveAttribute('aria-invalid', 'true');
    await user.type(input, '2');
    expectNoDomainError(dialog, DUPLICATE.message);
  });

  it('409 오류 뒤 도메인을 고쳐 다시 제출하면 POST 가 다시 나간다(제출 잠금이 풀린다)', async () => {
    const post = captureOntologyWrite('post', '/api/v1/ontologies', { status: 409, body: DUPLICATE });
    const { user } = renderOntology('model', { handlers: [post.handler, ...lifecycleHandlers()] });
    const { dialog, input } = await openCreate(user);
    await user.type(input, '화재');
    await user.click(within(dialog).getByRole('button', { name: '만들기' }));
    expect(await within(dialog).findByText(DUPLICATE.message)).toBeInTheDocument();
    expect(post.requests).toHaveLength(1);
    await user.type(input, '2');
    await user.click(within(dialog).getByRole('button', { name: '만들기' }));
    await waitFor(() => expect(post.requests).toHaveLength(2));
  });

  it('요청 중 ESC 로 닫은 뒤 늦게 온 409 오류는 다시 열어도 칸 오류로 보이지 않는다', async () => {
    const gate = createGate();
    const post = captureOntologyWrite('post', '/api/v1/ontologies', { status: 409, body: DUPLICATE, gate: gate.promise });
    const { user } = renderOntology('model', { handlers: [post.handler, ...lifecycleHandlers()] });
    const { dialog, input } = await openCreate(user);
    await user.type(input, '화재');
    await user.click(within(dialog).getByRole('button', { name: '만들기' }));
    // 요청이 서버에 닿아 붙잡힌 뒤에 닫는다 — 닫힘이 요청 중에 일어났음을 보장한다
    await waitFor(() => expect(post.requests).toHaveLength(1));
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByTestId('ontology-create-dialog')).not.toBeInTheDocument());
    gate.release();
    // 늦은 409 는 오류 토스트로 알린다 — 응답 처리가 끝난 신호
    expect(await screen.findByText(LATE_FAILURE)).toBeInTheDocument();
    const { dialog: reopened } = await openCreate(user);
    // 칸 오류(알림·aria-invalid)는 없다 — 토스트 문구는 화면에 남아 있으므로 칸 기준으로만 본다
    expectNoDomainError(reopened);
    expect(within(reopened).queryByText(DUPLICATE.message)).not.toBeInTheDocument();
  });

  it('요청 중 닫고 다시 열어 입력 중일 때 늦게 온 성공은 대화상자·입력을 건드리지 않고 토스트로 알린다', async () => {
    const gate = createGate();
    const post = captureOntologyWrite('post', '/api/v1/ontologies', { status: 201, body: 7, gate: gate.promise });
    const { user } = renderOntology('model', { handlers: [post.handler, ...lifecycleHandlers()] });
    const { dialog, input } = await openCreate(user);
    await user.type(input, '화재');
    await user.click(within(dialog).getByRole('button', { name: '만들기' }));
    await waitFor(() => expect(post.requests).toHaveLength(1));
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByTestId('ontology-create-dialog')).not.toBeInTheDocument());
    const { dialog: reopened, input: reopenedInput } = await openCreate(user);
    await user.clear(reopenedInput);
    await user.type(reopenedInput, '다른 도메인');
    gate.release();
    expect(await screen.findByText('지식 모델 「화재」를 만들었습니다.')).toBeInTheDocument();
    expect(reopened).toBeInTheDocument();
    expect(reopenedInput).toHaveValue('다른 도메인');
  });

  it('요청 중 닫고 다시 열지 않았다면 늦게 온 성공도 평소처럼 새 온톨로지를 고르고 다음에 열면 칸이 비어 있다', async () => {
    const gate = createGate();
    // 새 온톨로지 id=2(건축물 대장) — 선택되면 기본 선택(첫 활성 = 화재조사 보고서)이 바뀐다
    const post = captureOntologyWrite('post', '/api/v1/ontologies', { status: 201, body: 2, gate: gate.promise });
    const { user } = renderOntology('model', { handlers: [post.handler, ...lifecycleHandlers()] });
    const selector = await screen.findByRole('combobox', { name: '지식 모델 선택' });
    await waitFor(() => expect(selector).toHaveTextContent('화재조사 보고서'));
    const { dialog, input } = await openCreate(user);
    await user.type(input, '건축물 대장');
    await user.click(within(dialog).getByRole('button', { name: '만들기' }));
    await waitFor(() => expect(post.requests).toHaveLength(1));
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByTestId('ontology-create-dialog')).not.toBeInTheDocument());
    expect(selector).toHaveTextContent('화재조사 보고서');
    gate.release();
    await waitFor(() => expect(selector).toHaveTextContent('건축물 대장'));
    expect(await screen.findByText('지식 모델 「건축물 대장」을 만들었습니다.')).toBeInTheDocument();
    const { input: next } = await openCreate(user);
    expect(next).toHaveValue('');
  });

  it('요청 중 닫은 뒤 늦게 온 409 실패는 오류 토스트로 알리고, 다시 열면 칸 오류가 없다', async () => {
    const gate = createGate();
    const post = captureOntologyWrite('post', '/api/v1/ontologies', { status: 409, body: DUPLICATE, gate: gate.promise });
    const { user } = renderOntology('model', { handlers: [post.handler, ...lifecycleHandlers()] });
    const { dialog, input } = await openCreate(user);
    await user.type(input, '화재');
    await user.click(within(dialog).getByRole('button', { name: '만들기' }));
    await waitFor(() => expect(post.requests).toHaveLength(1));
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByTestId('ontology-create-dialog')).not.toBeInTheDocument());
    gate.release();
    expect(await screen.findByText(LATE_FAILURE)).toBeInTheDocument();
    const { dialog: reopened } = await openCreate(user);
    expectNoDomainError(reopened);
    expect(within(reopened).queryByText(DUPLICATE.message)).not.toBeInTheDocument();
  });

  it('요청 중 닫고 다시 열어 입력 중일 때 늦게 온 409 는 보낸 이름으로 알리고 입력값을 건드리지 않는다(WD-1889)', async () => {
    const gate = createGate();
    const post = captureOntologyWrite('post', '/api/v1/ontologies', { status: 409, body: DUPLICATE, gate: gate.promise });
    const { user } = renderOntology('model', { handlers: [post.handler, ...lifecycleHandlers()] });
    const { dialog, input } = await openCreate(user);
    await user.type(input, '화재');
    await user.click(within(dialog).getByRole('button', { name: '만들기' }));
    await waitFor(() => expect(post.requests).toHaveLength(1));
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByTestId('ontology-create-dialog')).not.toBeInTheDocument());
    const { dialog: reopened, input: reopenedInput } = await openCreate(user);
    await user.clear(reopenedInput);
    await user.type(reopenedInput, '다른값');
    gate.release();
    expect(await screen.findByText(LATE_FAILURE)).toBeInTheDocument();
    expect(reopenedInput).toHaveValue('다른값');
    expectNoDomainError(reopened);
  });
});

describe('온톨로지 — 권한', () => {
  it('비-ADMIN 에게는 생성·편집 컨트롤이 보이지 않고 초안 배너의 활성화 액션도 숨는다', async () => {
    // 내 권한 응답이 화면에 반영된 뒤에 부재를 단언한다 — 응답 전에는 권한 없음이라 어떤 구현이든 숨겨져 헛통과한다(WD-961)
    let served = false;
    const perms = http.get('/api/v1/auth/me/permissions', () => {
      served = true;
      return HttpResponse.json(['dataset:read']);
    });
    const { user, queryClient } = renderOntology('model', { admin: false, permissionsHandler: perms, handlers: lifecycleHandlers() });
    await waitFor(() => expect(screen.getByTestId('schema-graph')).toHaveAttribute('data-node-count', '6'));
    await waitFor(() => expect(served).toBe(true));
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));

    expect(screen.queryByRole('button', { name: '새 지식 모델' })).not.toBeInTheDocument();
    // 전체 문서 모달의 「편집」은 없고 유일한 편집 진입점인 「수정 모드」 토글의 비-ADMIN 숨김을 본다
    expect(screen.queryByRole('button', { name: '수정 모드' })).not.toBeInTheDocument();

    // 초안을 골라도 배너 안내는 보이되(비-ADMIN 에게도 유용) 활성화 액션은 숨는다
    await chooseOntology(user, /소방시설 점검/);
    expect(await screen.findByTestId('ontology-status-banner')).toHaveTextContent('이 지식 모델은 초안입니다.');
    expect(screen.queryByRole('button', { name: '활성화' })).not.toBeInTheDocument();
    // 할 수 있는 일이 없는 사람에게 「만든 뒤 활성화」 안내는 보이지 않는다(WD-1710 리뷰)
    expect(screen.getByTestId('ontology-status-banner')).not.toHaveTextContent('엔티티 타입을 1개 이상 만든 뒤 활성화할 수 있습니다.');
  });

  it('비-ADMIN 이라도 ontology:write 권한이 있으면 생성·수정 모드·활성화를 쓸 수 있다(WD-128)', async () => {
    const transition = captureOntologyWrite('patch', '/api/v1/ontology/3/status', { body: {} });
    const { user } = renderOntology('model', {
      admin: false,
      permissions: ['dataset:read', 'ontology:write'],
      handlers: [transition.handler, ...lifecycleHandlers({ schemas: withDraftEntities() })],
    });
    expect(await screen.findByRole('button', { name: '새 지식 모델' })).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: '수정 모드' })).toBeInTheDocument();
    await chooseOntology(user, /소방시설 점검/);
    await user.click(within(await screen.findByTestId('ontology-status-banner')).getByRole('button', { name: '활성화' }));
    await waitFor(() => expect(transition.requests).toHaveLength(1));
    expect(transition.requests[0]).toEqual({ status: 'active' });
  });
});

describe('온톨로지 — 관리 대화상자', () => {
  it('카운트와 수정일을 셀 단위로 보여주고 참조 중인 온톨로지는 삭제 사유를 보인다', async () => {
    const { user } = renderOntology('model', { handlers: lifecycleHandlers() });
    const dialog = await openManage(user);
    const fireRow = rowOf(dialog, /화재조사 보고서/);
    // exact — 수정일 셀(시각 표기)이 우연히 "6" 을 포함해도 충돌하지 않게
    expect(within(fireRow).getByRole('cell', { name: /^6$/ })).toBeInTheDocument();
    expect(within(fireRow).getByRole('cell', { name: /^3개 데이터셋$/ })).toBeInTheDocument();
    // 참조 데이터셋(3개)이 있어 삭제 대신 사유가 표시된다(기본 온톨로지 개념은 #678 에서 제거)
    expect(within(fireRow).getByText('3개 데이터셋이 사용 중')).toBeInTheDocument();
    expect(within(fireRow).queryByRole('button', { name: '삭제' })).not.toBeInTheDocument();
  });

  it('활성/초안/은퇴 섹션으로 그룹핑되고 각 항목이 자기 섹션 아래에 놓인다(회귀, #417)', async () => {
    const { user } = renderOntology('model', { handlers: lifecycleHandlers() });
    const dialog = await openManage(user);
    const rows = [...dialog.querySelectorAll('table tbody tr')].map((tr) => tr.textContent!.trim());
    const idx = (pred: (t: string) => boolean) => rows.findIndex(pred);
    const activeH = idx((t) => t.startsWith('활성 '));
    const draftH = idx((t) => t.startsWith('초안 '));
    const archivedH = idx((t) => t.startsWith('은퇴 '));
    expect(activeH).toBeGreaterThanOrEqual(0);
    expect(draftH).toBeGreaterThan(activeH);
    expect(archivedH).toBeGreaterThan(draftH);
    const fire = idx((t) => t.includes('화재조사 보고서'));
    const building = idx((t) => t.includes('건축물 대장'));
    const inspection = idx((t) => t.includes('소방시설 점검'));
    const oldFire = idx((t) => t.includes('구 화재조사(2024)'));
    expect(fire).toBeGreaterThan(activeH);
    expect(fire).toBeLessThan(draftH);
    expect(building).toBeGreaterThan(activeH);
    expect(building).toBeLessThan(draftH);
    expect(inspection).toBeGreaterThan(draftH);
    expect(inspection).toBeLessThan(archivedH);
    expect(oldFire).toBeGreaterThan(archivedH);
  });

  it('도메인명이 긴 행은 title 로 전체 이름을 알린다(#416 의 DOM 부분)', async () => {
    const longDomain = '가나다라마바사아자차'.repeat(50);
    const summaries = createOntologySummaries([
      ...createOntologySummaries().slice(0, 1),
      { id: 99, domain: longDomain, schemaVersion: 1, status: 'draft', entityCount: 0, datasetCount: 0, updatedAt: '2026-08-01T09:00:00Z' },
    ]);
    const { user } = renderOntology('model', { handlers: lifecycleHandlers({ summaries }) });
    const dialog = await openManage(user);
    const cell = rowOf(dialog, new RegExp(longDomain.slice(0, 20))).querySelector('td[title]');
    expect(cell).toHaveAttribute('title', longDomain);
  });

  it('참조가 없는 온톨로지는 삭제 확인을 거쳐 삭제 요청이 나간다', async () => {
    const del = captureOntologyWrite('delete', '/api/v1/ontology/2', { status: 204 });
    const { user } = renderOntology('model', { handlers: [del.handler, ...lifecycleHandlers()] });
    const dialog = await openManage(user);
    await user.click(within(rowOf(dialog, /건축물 대장/)).getByRole('button', { name: '삭제' }));
    const confirm = await screen.findByRole('alertdialog');
    await expectNoRequest(del.requests); // 확인 전에는 요청이 나가지 않는다
    await user.click(within(confirm).getByRole('button', { name: /^삭제$/ }));
    await waitFor(() => expect(del.requests).toHaveLength(1));
  });

  it('삭제 확인을 취소하면 요청도 선택 변경(스키마 조회)도 없고 관리 창이 남는다(WD-943)', async () => {
    const del = captureOntologyWrite('delete', '/api/v1/ontology/2', { status: 204 });
    const record: OntologyRecord = {};
    const handlers = [
      del.handler,
      ...ontologyHandlers({
        summaries: lifecycleSummaries(),
        schemas: { 1: createOntologySchema(), 2: createOntologySchema({ domain: '건축물 대장' }) },
        record,
      }),
    ];
    const { user } = renderOntology('model', { handlers });
    await screen.findByRole('combobox', { name: '지식 모델 선택' });
    await waitFor(() => expect(record.schemaIds).toEqual([1]));
    const dialog = await openManage(user);
    await user.click(within(rowOf(dialog, /건축물 대장/)).getByRole('button', { name: '삭제' }));
    const confirm = await screen.findByRole('alertdialog');
    await user.click(within(confirm).getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(screen.getByTestId('ontology-manage-dialog')).toBeInTheDocument();
    await expectNoRequest(del.requests);
    // 행 선택(onSelect)이 일어났다면 그 온톨로지 스키마를 조회한다
    expect(record.schemaIds).toEqual([1]);
  });

  it('참조 중 삭제 시도(409)는 사유를 토스트로 보여준다', async () => {
    const del = captureOntologyWrite('delete', '/api/v1/ontology/2', {
      status: 409,
      body: { message: '2개 데이터셋이 사용 중입니다. 은퇴(archived)를 사용하세요.' },
    });
    const { user } = renderOntology('model', { handlers: [del.handler, ...lifecycleHandlers()] });
    const dialog = await openManage(user);
    await user.click(within(rowOf(dialog, /건축물 대장/)).getByRole('button', { name: '삭제' }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: /^삭제$/ }));
    expect(await screen.findByText(/2개 데이터셋이 사용 중입니다/)).toBeInTheDocument();
  });

  it('은퇴는 확인 다이얼로그를 거친 뒤 전용 PATCH 로 status=archived 만 보낸다(#399)', async () => {
    // 전이는 스키마 편집(PUT)이 아니라 PATCH /ontology/{id}/status 다 — PUT 이면 schema_version 이 올라 적재 노드가 전부 구버전이 된다
    const patch = captureOntologyWrite('patch', '/api/v1/ontology/2/status', { status: 204 });
    const put = captureOntologyWrite('put', '/api/v1/ontology/2');
    const { user } = renderOntology('model', { handlers: [patch.handler, put.handler, ...lifecycleHandlers()] });
    const dialog = await openManage(user);
    await user.click(within(rowOf(dialog, /건축물 대장/)).getByRole('button', { name: '은퇴' }));
    const confirm = await screen.findByRole('alertdialog');
    expect(patch.requests).toHaveLength(0); // 버튼만으로는 요청이 나가지 않는다
    await user.click(within(confirm).getByRole('button', { name: /^은퇴$/ }));
    await waitFor(() => expect(patch.requests).toHaveLength(1));
    expect(patch.requests[0]).toEqual({ status: 'archived' });
    expect(put.requests).toHaveLength(0);
  });

  it('은퇴 확인 다이얼로그는 참조 중인 데이터셋 수를 고지한다(#399)', async () => {
    const summaries = [
      { id: 7, domain: '설비 점검', schemaVersion: 2, status: 'active' as const, entityCount: 5, datasetCount: 4, updatedAt: '2026-07-01T09:00:00Z' },
    ];
    const { user } = renderOntology('model', {
      handlers: lifecycleHandlers({ summaries, schemas: { 7: createOntologySchema({ domain: '설비 점검' }) } }),
    });
    const dialog = await openManage(user);
    await user.click(within(rowOf(dialog, /설비 점검/)).getByRole('button', { name: '은퇴' }));
    expect(await screen.findByRole('alertdialog')).toHaveTextContent('4개 데이터셋이 이 지식 모델을 사용 중입니다');
  });
});

describe('온톨로지 — 상태 배너와 빈 상태', () => {
  it('초안 온톨로지는 warning 배너와 활성화 버튼을 보이고 본문은 status 하나만 보낸다', async () => {
    const patch = captureOntologyWrite('patch', '/api/v1/ontology/3/status', { status: 204 });
    const { user } = renderOntology('model', { handlers: [patch.handler, ...lifecycleHandlers({ schemas: withDraftEntities() })] });
    await chooseOntology(user, /소방시설 점검/);
    const banner = await screen.findByTestId('ontology-status-banner');
    expect(banner).toHaveAttribute('data-variant', 'warning');
    expect(banner).toHaveTextContent('초안입니다');
    await user.click(within(banner).getByRole('button', { name: '활성화' }));
    await waitFor(() => expect(patch.requests).toHaveLength(1));
    // 스키마를 실어 보내면 전이 경로가 다시 본문 조회에 묶인다
    expect(patch.requests[0]).toEqual({ status: 'active' });
  });

  it('초안 활성화가 400 이면 서버 사유를 토스트로 보여준다', async () => {
    const patch = captureOntologyWrite('patch', '/api/v1/ontology/3/status', {
      status: 400,
      body: { message: '엔티티 타입은 최소 1개 이상이어야 합니다.' },
    });
    // 서버 검증은 클라이언트가 놓친 경합 등을 위한 최후 방어선 — 엔티티가 있는 초안으로 400 을 흉내 낸다
    const { user } = renderOntology('model', { handlers: [patch.handler, ...lifecycleHandlers({ schemas: withDraftEntities() })] });
    await chooseOntology(user, /소방시설 점검/);
    await user.click(within(await screen.findByTestId('ontology-status-banner')).getByRole('button', { name: '활성화' }));
    expect(await screen.findByText('엔티티 타입은 최소 1개 이상이어야 합니다.')).toBeInTheDocument();
  });

  it('엔티티 타입이 0개인 초안은 활성화가 막히고 이유를 보이며 요청을 보내지 않는다 (WD-1710)', async () => {
    const patch = captureOntologyWrite('patch', '/api/v1/ontology/3/status', { status: 204 });
    const { user } = renderOntology('model', { handlers: [patch.handler, ...lifecycleHandlers()] });
    await chooseOntology(user, /소방시설 점검/);
    const banner = await screen.findByTestId('ontology-status-banner');
    const button = within(banner).getByRole('button', { name: '활성화' });
    expect(button).toBeDisabled();
    const reason = '엔티티 타입을 1개 이상 만든 뒤 활성화할 수 있습니다.';
    expect(banner).toHaveTextContent(reason);
    expect(document.getElementById(button.getAttribute('aria-describedby') ?? '')).toHaveTextContent(reason);
    // 막힌 버튼은 눌러도 요청이 나가지 않는다
    fireEvent.click(button);
    expect(patch.requests).toHaveLength(0);
    // 「첫 타입 만들기」가 단독 기본 CTA — 배너 버튼은 outline 이라 기본(bg-primary) 모양이 아니다
    expect(screen.getByRole('button', { name: '첫 타입 만들기' })).toBeInTheDocument();
    expect(button.className).not.toContain('bg-primary');
  });

  it('은퇴 온톨로지는 엔티티 수와 상관없이 복귀를 막지 않는다 (WD-1710)', async () => {
    const summaries = lifecycleSummaries().map((s) => (s.status === 'archived' ? { ...s, entityCount: 0 } : s));
    const { user } = renderOntology('model', { handlers: lifecycleHandlers({ summaries }) });
    await chooseOntology(user, /구 화재조사/);
    const banner = await screen.findByTestId('ontology-status-banner');
    expect(within(banner).getByRole('button', { name: '복귀' })).toBeEnabled();
    expect(banner).not.toHaveTextContent('엔티티 타입을 1개 이상');
  });

  it('은퇴 온톨로지는 info 배너와 복귀 버튼을 보이고 편집 버튼을 숨긴다', async () => {
    const { user } = renderOntology('model', { handlers: lifecycleHandlers() });
    await chooseOntology(user, /구 화재조사/);
    const banner = await screen.findByTestId('ontology-status-banner');
    expect(banner).toHaveAttribute('data-variant', 'info');
    expect(banner).toHaveTextContent('은퇴한 지식 모델');
    expect(screen.queryByRole('button', { name: '수정 모드' })).not.toBeInTheDocument();
    expect(within(banner).getByRole('button', { name: '복귀' })).toBeInTheDocument();
  });

  it('엔티티가 없으면 빈 상태 CTA 가 수정 모드와 생성 폼을 함께 열고, 첫 타입을 만들면 캔버스가 나타난다', async () => {
    const schemas: Record<number, OntologySchema> = {
      1: createOntologySchema(),
      3: draftSchema(),
    };
    const post = http.post('/api/v1/ontology/3/entity-types', async ({ request }) => {
      created.push(await request.json());
      // 서버가 새 타입을 가진 스키마를 돌려주게 저장소를 갱신한다
      schemas[3] = createOntologySchema({
        domain: '소방시설 점검',
        schemaVersion: 2,
        relations: [],
        entities: [{ id: 1, type: 'Building', description: '', naming: '', resolution: 'embedding', properties: [] }],
      });
      return HttpResponse.json({ schemaVersion: 2, entityType: schemas[3].entities[0] });
    });
    const created: unknown[] = [];
    const { user } = renderOntology('model', {
      handlers: [post, ...lifecycleHandlers({ schemas })],
    });
    await chooseOntology(user, /소방시설 점검/);
    expect(await screen.findByText('아직 엔티티 타입이 없습니다')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '첫 타입 만들기' }));
    // 수정 모드가 켜지고 생성 폼이 곧바로 열린다(아웃라인의 「타입 추가」를 다시 누를 필요 없다)
    expect(screen.getByRole('button', { name: '수정 모드' })).toHaveAttribute('aria-pressed', 'true');
    expect(await screen.findByTestId('entity-inspector-create')).toBeInTheDocument();
    await user.type(screen.getByLabelText(/타입 이름/), 'Building');
    // exact — 엔티티가 0개인 동안 빈 상태 CTA 「첫 타입 만들기」도 떠 있어 부분 일치는 충돌한다
    await user.click(screen.getByRole('button', { name: /^타입 만들기$/ }));
    await waitFor(() => expect(created).toHaveLength(1));
    expect(created[0]).toEqual({ type: 'Building', description: '', naming: '', resolution: 'embedding' });
    await waitFor(() => expect(screen.queryByText('아직 엔티티 타입이 없습니다')).not.toBeInTheDocument());
    expect(screen.getByTestId('schema-graph')).toBeInTheDocument();
    // 목록 요약 entityCount 는 0 그대로여도 살아 있는 스키마 수가 이겨 「활성화」가 곧바로 열린다 (WD-1710)
    const banner = screen.getByTestId('ontology-status-banner');
    expect(within(banner).getByRole('button', { name: '활성화' })).toBeEnabled();
    expect(banner).not.toHaveTextContent('엔티티 타입을 1개 이상');
  });

  it('요소 편집이 선택된 온톨로지 id 로 전송된다(기본 온톨로지가 아니어도)', async () => {
    const schema = createOntologySchema({ domain: '건축물 대장', schemaVersion: 3 });
    const patch = captureOntologyWrite('patch', '/api/v1/ontology/2/entity-types/1', {
      body: { schemaVersion: 4, entityType: { ...schema.entities[0], description: '수정됨' } },
    });
    const { user } = renderOntology('model', {
      handlers: [patch.handler, ...lifecycleHandlers({ schemas: { 1: createOntologySchema(), 2: schema } })],
    });
    await chooseOntology(user, /건축물 대장/);
    await user.click(await screen.findByRole('button', { name: '수정 모드' }));
    await user.click(await screen.findByTestId('outline-entity-1'));
    // 새 속성 폼에도 「설명」 라벨이 있어 접근 이름으로 타입 설명 칸을 고른다
    const desc = await screen.findByRole('textbox', { name: '설명' });
    await user.clear(desc);
    await user.type(desc, '수정됨');
    await user.tab(); // 칸을 벗어날 때 자동 저장된다
    await waitFor(() => expect(patch.requests).toHaveLength(1));
    expect(patch.requests[0]).toEqual({ description: '수정됨', expected: { description: '사건/이벤트 (예: 발생한 화재)' } });
  });
});
