/**
 * 생성 POST 레이스 — 같은 종류 폼을 다시 여는 쪽(WD-1420 리뷰 3항) (WD-1420 리뷰 후속 이관).
 *
 * E2E 「새 타입 POST 진행 중 같은 종류 폼을 다시 열면 앞 응답이 새 폼을 닫지 않는다」 를
 * vitest + MSW 로 옮겼다(WD-1429 판정: 「happy-dom 에서 이 단언이 거짓 통과하거나 잃을 수 있는가」 → 아니다).
 * 이 시나리오는 화면 좌표·캔버스 그리기·반응형 기하를 전혀 쓰지 않고, 다만 (1) 폼 열기/닫기 상태와
 * (2) 늦게 도착한 POST 응답의 처리 결과 — 둘 다 React 상태와 네트워크 응답만으로 잴 수 있다.
 * 늦은 응답 도착 시점은 MSW 핸들러의 gate 로 직접 흘려보내 재현한다(playwright route hold 와 같은 방식).
 *
 * 브라우저 배선(실제 폼 제출 → 서버 → 응답 → 선택 갱신)은 ontology-editor E2E @wiring 이 맡는다.
 */
import { act, screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { Route, Routes } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';

import { leaveTo } from '@/test/leaveTo';
import { renderScreen } from '@/test/renderScreen';

import { createOntologySummaries } from '../../../e2e/factories/mapping.factory';
import {
  createEntityTypeMutation,
  createMappingUsage,
  createOntologyGraph,
  createOntologySchema,
  createSecondOntologySchema,
} from '../../../e2e/factories/ontology.factory';
import { createGate } from './adminShared.test-helpers';
import OntologyCreateDialog from './components/OntologyCreateDialog';
import OntologyPage from './OntologyPage';

// 캔버스(Cytoscape)는 happy-dom 에서 그려지지 않는다 — 이 테스트는 캔버스를 쓰지 않으므로
// 호출마다 자기 자신을 돌리는 가짜로 두고, 렌더가 죽지 않게만 한다(InstanceGraph.test 와 같은 방식).
vi.mock('cytoscape', () => {
  const fake: unknown = new Proxy(function () {}, {
    get: (_t, prop) => (prop === 'length' ? 0 : prop === 'then' ? undefined : fake),
    apply: () => fake,
  });
  const cytoscape = Object.assign(() => fake, { use: () => {} });
  return { default: cytoscape };
});
vi.mock('cytoscape-edgehandles', () => ({ default: {} }));
vi.mock('cytoscape-euler', () => ({ default: {} }));
vi.mock('cytoscape-expand-collapse', () => ({ default: {} }));
vi.mock('cytoscape-fcose', () => ({ default: {} }));
vi.mock('next-themes', () => ({ useTheme: () => ({ resolvedTheme: 'light' }) }));
vi.mock('@/hooks/useCanvasBackground', () => ({ useCanvasBackground: () => '#ffffff' }));

// happy-dom 에는 ResizeObserver 가 없다 — 컨테너 크기 감시는 이 테스트와 무관하므로 빈 구현을 둔다.
vi.stubGlobal(
  'ResizeObserver',
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
);

const API = '/api/v1';

/** gate 로 잡았다가 원할 때 풀어주는 POST 응답 — 늦게 도착하는 생성 응답을 재현한다. */
function createResponseGate() {
  let release: () => void = () => {};
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  let requests = 0;
  const handler = http.post(`${API}/ontology/1/entity-types`, async () => {
    requests += 1;
    await promise;
    return HttpResponse.json(
      createEntityTypeMutation({ id: 7, type: 'Sensor', description: '', naming: '', resolution: 'embedding', properties: [] }),
    );
  });
  return { handler, release: () => release(), count: () => requests };
}

/** E2E setupOntologyMocks 와 같은 목록 + 화면이 실제로 부르는 권한 핸들러. */
function ontologyHandlers(post: ReturnType<typeof createResponseGate>) {
  return [
    http.get(`${API}/auth/me/permissions`, () => HttpResponse.json(['ontology:write'])),
    http.get(`${API}/ontologies`, () => HttpResponse.json(createOntologySummaries())),
    http.get(`${API}/ontology`, () => HttpResponse.json(createOntologySchema())),
    http.get(`${API}/ontology/1`, () => HttpResponse.json(createOntologySchema())),
    http.get(`${API}/ontology/2`, () => HttpResponse.json(createSecondOntologySchema())),
    http.get(`${API}/ontology/1/graph`, () => HttpResponse.json(createOntologyGraph())),
    http.get(`${API}/ontology/1/mapping-usage`, () => HttpResponse.json(createMappingUsage())),
    http.get(`${API}/ontology/2/mapping-usage`, () => HttpResponse.json(createMappingUsage())),
    post.handler,
  ];
}

/** 지식 모델 화면을 띄우고 수정 모드를 켠다(E2E openEditMode 과 같은 절차). */
async function renderModelInEdit(post: ReturnType<typeof createResponseGate>) {
  const view = renderScreen(<OntologyPage />, {
    path: '/knowledge-graph/model',
    route: '/knowledge-graph/:view',
    handlers: ontologyHandlers(post),
    auth: { isAdmin: true },
  });
  const toggle = await screen.findByRole('button', { name: '수정 모드' });
  await view.user.click(toggle);
  await screen.findByTestId('model-outline');
  return view;
}

describe('생성 POST 진행 중 같은 종류 폼을 다시 열면 앞 응답이 새 폼을 닫지 않는다 (WD-1420)', () => {
  it('앞 응답이 무시돼 새 폼·입력값이 남고 선택도 바뀌지 않는다', async () => {
    const post = createResponseGate();
    const { user } = await renderModelInEdit(post);

    // 1차 제출 — 응답은 gate 에 붙잡힌 채 진행 중
    await user.click(screen.getByRole('button', { name: '타입 추가' }));
    await screen.findByTestId('entity-inspector-create');
    await user.type(screen.getByLabelText(/^타입 이름/), 'Sensor');
    await user.keyboard('{Enter}');
    await waitFor(() => expect(post.count()).toBeGreaterThanOrEqual(1));

    // 아웃라인의 Building 클릭으로 폼을 닫는다 — 맥락이 "요소 선택"으로 바뀌며 카운터가 오른다
    await user.click(screen.getByTestId('outline-entity-2'));
    await waitFor(() => expect(screen.queryByTestId('entity-inspector-create')).toBeNull());
    expect(screen.getByLabelText(/^타입 이름/)).toHaveValue('Building');

    // 같은 종류의 「타입 추가」 폼을 다시 열고 다른 이름을 입력 — 앞 응답과 무관하게 새 폼이 살아 있어야 한다
    await user.click(screen.getByRole('button', { name: '타입 추가' }));
    const reopened = await screen.findByTestId('entity-inspector-create');
    const dupInput = screen.getByLabelText(/^타입 이름/);
    await user.type(dupInput, 'Dup');
    expect(dupInput).toHaveValue('Dup');

    // 응답 해제 — 저장 칩이 saved 로 바뀌는 시점에 응답 처리(토큰 비교 → 무시)까지 끝난다
    post.release();
    await waitFor(() => expect(screen.getByTestId('save-status-chip')).toHaveAttribute('data-state', 'saved'));

    // 인스펙터 뷰는 useDeferredValue 로 한 박자 늦게 갱신된다 — 늦은 갱신까지 비우고 나서 단언해야
    // 「응답 도착 직후」와 「커밋된 다음 프레임」 사이의 시간차에 걸리지 않는다(결함 주입 확인 포함).
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });

    // 가드 1: 앞 응답이 새 폼을 닫지 않는다
    expect(reopened).toBeInTheDocument();
    // 가드 2: 새 폼에 입력한 값이 남는다(응답이 Sensor 로 갈아끼우지 않는다)
    expect(dupInput).toHaveValue('Dup');
    // 가드 3: 선택이 바뀌지 않는다 — 앞 응답이 만들 새 타입(Sensor, id 7)이 선택 표시를 받으면
    // 응답이 지금 맥락을 덮은 것이다. Building 이 아니라 그 쪽을 봐야 가드가 실제로 움직인다.
    expect(screen.queryByTestId('outline-entity-7')?.getAttribute('aria-current')).not.toBe('true');
    expect(screen.getByTestId('outline-entity-2')).not.toHaveAttribute('aria-current', 'true');
  });

  it('POST 대기 중 같은 「타입 추가」를 재클릭해도 응답은 무시되지 않고 폼을 닫으며 새 타입을 선택한다', async () => {
    const post = createResponseGate();
    const { user } = await renderModelInEdit(post);

    // 제출 — 응답은 gate 에 붙잡힌 채 진행 중
    await user.click(screen.getByRole('button', { name: '타입 추가' }));
    await screen.findByTestId('entity-inspector-create');
    await user.type(screen.getByLabelText(/^타입 이름/), 'Sensor');
    await user.keyboard('{Enter}');
    await waitFor(() => expect(post.count()).toBeGreaterThanOrEqual(1));

    // 같은 「타입 추가」를 다시 클릭 — 폼이 이미 열려 있으면 재클릭은 맥락을 무효화하지 않는다.
    // 무효화하면 진행 중 응답의 토큰이 어긋나 응답이 무시되고, 폼이 제출한 이름을 담은 채 남아
    // 사용자가 같은 이름을 다시 제출할 때 중복 오류를 만든다(WD-1420 리뷰 후속 1).
    await user.click(screen.getByRole('button', { name: '타입 추가' }));

    // 응답 해제 — 칩 saved 커밋 시점에 응답 처리(토큰 비교 → 인정)까지 끝난다
    post.release();
    await waitFor(() => expect(screen.getByTestId('save-status-chip')).toHaveAttribute('data-state', 'saved'));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });

    // 가드 1: 응답이 무시되지 않았다 — 폼이 닫히고 새 타입(Sensor, id 7)이 선택된다
    expect(screen.queryByTestId('entity-inspector-create')).toBeNull();
    expect(screen.getByTestId('outline-entity-7')).toHaveAttribute('aria-current', 'true');
    // 가드 2: 다른 선택이 남아 있지 않다 — Building 은 선택 표시가 없어야 한다
    expect(screen.getByTestId('outline-entity-2')).not.toHaveAttribute('aria-current', 'true');
  });
});

// WD-1861: 화면을 떠나면 창은 닫히지 않은 채 언마운트된다 — 늦은 실패를 보이지 않는 칸에 쓰지 않고 토스트로 알린다.
describe('새 온톨로지 만드는 중 화면 떠나기 (WD-1861)', () => {
  /** 「화재」를 만드는 요청을 붙잡아 둔 채 화면을 떠난다 — 돌려준 release 가 늦은 응답(body·status)을 흘려보낸다. */
  async function createThenLeave(body: number | object, status: number) {
    const gate = createGate();
    let received = 0;
    const { user } = renderScreen(
      <Routes>
        <Route path="/ontology" element={<OntologyCreateDialog open onOpenChange={() => {}} onCreated={() => {}} />} />
        <Route path="/elsewhere" element={<p>다른 화면</p>} />
      </Routes>,
      {
        path: '/ontology',
        handlers: [
          http.post(`${API}/ontologies`, async () => {
            received += 1;
            await gate.promise;
            return HttpResponse.json(body, { status });
          }),
        ],
      },
    );
    await user.type(await screen.findByLabelText(/^도메인/), '화재');
    await user.click(screen.getByRole('button', { name: '만들기' }));
    await waitFor(() => expect(received).toBe(1));
    leaveTo('/elsewhere');
    expect(await screen.findByText('다른 화면')).toBeInTheDocument();
    return gate.release;
  }

  it('떠난 뒤 온 409 실패를 이름·사유와 함께 토스트로 알린다', async () => {
    const release = await createThenLeave({ status: 409, error: 'Conflict', message: '이미 있는 도메인입니다.' }, 409);

    release();

    expect(await screen.findByText('지식 모델 「화재」 생성에 실패했습니다 — 사유: 이미 있는 도메인입니다.')).toBeInTheDocument();
  });

  it('떠난 뒤 온 성공을 이름과 함께 토스트로 알린다 (WD-1889)', async () => {
    const release = await createThenLeave(5, 201);

    release();

    expect(await screen.findByText('지식 모델 「화재」를 만들었습니다.')).toBeInTheDocument();
  });
});
