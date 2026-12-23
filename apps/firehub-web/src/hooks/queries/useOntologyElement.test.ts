/**
 * useOntologyElementMutations 동기화 규약 테스트.
 * 이 훅의 값은 배관이 아니라 동기화 규약이다 — 응답으로 캐시를 직접 갱신하고,
 * 남이 편집한 낌새(schemaVersion 급증)와 낡은 화면(404)을 구분해 처리하는 부분만 겨냥한다.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { AxiosError, AxiosHeaders } from 'axios';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ontologyElementApi } from '@/api/ontology-element';
import type { OntologySchema } from '@/types/ontology';

import { createDraftOntologySummary } from '../../../e2e/factories/mapping.factory';
import { useAutosaveText } from '../../pages/admin/components/model-editor/useAutosaveText';
import { useOntologyElementMutations } from './useOntologyElement';

vi.mock('@/api/ontology-element', () => ({
  ontologyElementApi: {
    patchDomain: vi.fn(),
    addEntityType: vi.fn(),
    updateEntityType: vi.fn(),
    deleteEntityType: vi.fn(),
    addProperty: vi.fn(),
    updateProperty: vi.fn(),
    deleteProperty: vi.fn(),
    addRelation: vi.fn(),
    updateRelation: vi.fn(),
    deleteRelation: vi.fn(),
  },
}));

vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

const ONTOLOGY_ID = 7;
const QUERY_KEY = ['ontology', ONTOLOGY_ID];

function baseSchema(): OntologySchema {
  return {
    domain: '화재 안전',
    schemaVersion: 3,
    entities: [
      { id: 1, type: '건물', description: '', naming: '', resolution: 'exact', properties: [] },
    ],
    relations: [],
  };
}

/** 상태 코드만 다른 axios 실패 — 503(다시 보내면 됨)·400(다시 보내도 같은 답)·404(대상 없음)를 가른다 */
function makeAxiosError(status: number, code?: string) {
  return new AxiosError(`HTTP ${status}`, String(status), undefined, undefined, {
    status,
    statusText: String(status),
    headers: new AxiosHeaders(),
    config: { headers: new AxiosHeaders() },
    data: { message: 'failed', code },
  });
}

const makeAxios404 = () => makeAxiosError(404);

/** 응답 시점을 시험이 정하는 지연 응답 */
function deferred() {
  let resolve!: (value: unknown) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise: promise as never, resolve, reject };
}

type Mutations = ReturnType<typeof useOntologyElementMutations>;

/** QueryClientProvider로 감싼 렌더용 래퍼. 캐시를 미리 시딩해 두고 그 인스턴스를 함께 반환한다. */
function setup() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  queryClient.setQueryData(QUERY_KEY, baseSchema());
  const wrapper = ({ children }: { children: React.ReactNode }) =>
    React.createElement(QueryClientProvider, { client: queryClient }, children);
  const { result } = renderHook(() => useOntologyElementMutations(ONTOLOGY_ID), { wrapper });
  return { queryClient, result };
}

describe('useOntologyElementMutations — 동기화 규약', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('요소 추가 성공 시 재조회 없이 캐시가 갱신된다', async () => {
    const { queryClient, result } = setup();
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');

    vi.mocked(ontologyElementApi.addEntityType).mockResolvedValue({
      data: {
        schemaVersion: 4,
        entityType: { id: 2, type: '소화기', description: '', naming: '', resolution: 'exact', properties: [] },
      },
    } as never);

    await result.current.addEntityType({ type: '소화기', description: '', naming: '', resolution: 'exact' });

    await waitFor(() => {
      const cached = queryClient.getQueryData<OntologySchema>(QUERY_KEY);
      expect(cached?.entities).toHaveLength(2);
    });

    const cached = queryClient.getQueryData<OntologySchema>(QUERY_KEY);
    expect(cached?.entities.map((e) => e.type)).toEqual(['건물', '소화기']);
    expect(cached?.schemaVersion).toBe(4);
    // 응답으로 직접 갱신했으므로 재조회(invalidateQueries)가 일어나지 않아야 한다.
    expect(invalidateSpy).not.toHaveBeenCalled();
    await waitFor(() => expect(result.current.saveState).toBe('saved'));
  });

  it('저장 성공 뒤 늦게 도착한 진행 중 스키마 GET 응답이 캐시를 옛 버전으로 덮지 않는다(WD-1605)', async () => {
    const { queryClient, result } = setup();
    let release: (s: OntologySchema) => void = () => undefined;
    // 저장 전에 출발한 폴링 GET — 옛 schemaVersion(3) 응답을 저장 뒤에야 돌려준다
    const inflight = queryClient.fetchQuery({
      queryKey: QUERY_KEY,
      queryFn: () => new Promise<OntologySchema>((resolve) => { release = resolve; }),
      staleTime: 0,
    }).catch(() => undefined);

    vi.mocked(ontologyElementApi.addEntityType).mockResolvedValue({
      data: {
        schemaVersion: 4,
        entityType: { id: 2, type: '소화기', description: '', naming: '', resolution: 'exact', properties: [] },
      },
    } as never);
    await result.current.addEntityType({ type: '소화기', description: '', naming: '', resolution: 'exact' });
    await waitFor(() => expect(queryClient.getQueryData<OntologySchema>(QUERY_KEY)?.schemaVersion).toBe(4));

    release(baseSchema());
    await inflight;
    const cached = queryClient.getQueryData<OntologySchema>(QUERY_KEY);
    expect(cached?.schemaVersion).toBe(4);
    expect(cached?.entities).toHaveLength(2);
    // 끊은 조회는 저장 뒤 다시 건다 — 그 사이 남의 변경이 있었을 수 있다(포커스·재연결 재조회도 같은 길, WD-1605 리뷰 후속)
    expect(queryClient.getQueryState(QUERY_KEY)?.isInvalidated).toBe(true);
  });

  it('끊은 진행 중 조회가 앞선 저장이 무효화로 건 재조회였으면 저장 뒤 다시 무효화한다(WD-1605 리뷰 후속)', async () => {
    const { queryClient, result } = setup();
    // 앞선 저장이 남의 변경(schemaVersion 급증)을 보고 건 재조회 — 무효화된 채 응답을 기다리는 중
    await queryClient.invalidateQueries({ queryKey: QUERY_KEY, refetchType: 'none' });
    let release: (s: OntologySchema) => void = () => undefined;
    const inflight = queryClient.fetchQuery({
      queryKey: QUERY_KEY,
      queryFn: () => new Promise<OntologySchema>((resolve) => { release = resolve; }),
      staleTime: 0,
    }).catch(() => undefined);
    expect(queryClient.getQueryState(QUERY_KEY)?.isInvalidated).toBe(true);
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');

    // 내 저장은 기대치(3+1)와 같은 버전이라 그것만으로는 재조회를 걸지 않는다
    vi.mocked(ontologyElementApi.addEntityType).mockResolvedValue({
      data: {
        schemaVersion: 4,
        entityType: { id: 2, type: '소화기', description: '', naming: '', resolution: 'exact', properties: [] },
      },
    } as never);
    await result.current.addEntityType({ type: '소화기', description: '', naming: '', resolution: 'exact' });
    await waitFor(() => expect(queryClient.getQueryData<OntologySchema>(QUERY_KEY)?.schemaVersion).toBe(4));

    // 끊긴 재조회를 다시 걸어 남의 변경을 받게 한다
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: QUERY_KEY });
    expect(queryClient.getQueryState(QUERY_KEY)?.isInvalidated).toBe(true);
    release(baseSchema());
    await inflight;
  });

  it('응답 schemaVersion이 기대치보다 크면 전체를 재조회한다', async () => {
    const { queryClient, result } = setup();
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');

    // 로컬 캐시는 schemaVersion=3이므로 기대치는 4. 서버가 6을 돌려주면(남이 2건 더 편집)
    // 낙관적 직접 갱신만으로는 부족하므로 전체 재조회로 화면을 맞춰야 한다.
    vi.mocked(ontologyElementApi.addEntityType).mockResolvedValue({
      data: {
        schemaVersion: 6,
        entityType: { id: 2, type: '소화기', description: '', naming: '', resolution: 'exact', properties: [] },
      },
    } as never);

    await result.current.addEntityType({ type: '소화기', description: '', naming: '', resolution: 'exact' });

    await waitFor(() => {
      expect(invalidateSpy).toHaveBeenCalledWith(expect.objectContaining({ queryKey: QUERY_KEY }));
    });
  });

  it('404는 사용자 입력 오류가 아니라 재동기화로 처리된다', async () => {
    const { toast } = await import('sonner');
    const { queryClient, result } = setup();
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');

    vi.mocked(ontologyElementApi.updateEntityType).mockRejectedValue(makeAxios404());

    await result.current.updateEntityType(1, { type: '리네임됨' });

    await waitFor(() => {
      expect(invalidateSpy).toHaveBeenCalledWith(expect.objectContaining({ queryKey: QUERY_KEY }));
    });

    // 일반 4xx(handleApiError 경로, fallback '저장에 실패했습니다.')와는 다른 재동기화 전용 문구여야
    // 한다. /입력/ 부재만 보면 handleApiError의 fallback도 통과해버려 404 분기 삭제를 못 잡는다 —
    // 문구 전체를 고정해 즉시·명확하게 실패하도록 한다.
    expect(toast.error).toHaveBeenCalledTimes(1);
    expect(toast.error).toHaveBeenCalledWith('이미 삭제된 요소입니다 — 최신 상태로 새로고침했습니다.');
    await waitFor(() => expect(result.current.saveState).toBe('error'));
    // saveState==='error'라고 해서 재시도가 가능한 건 아니다(Task 4 리뷰 I-2) — 404는 대상이 이미
    // 없어 재시도해도 소용없으므로 canRetry는 false로 남아야 SaveStatusChip이 dead 버튼을 그리지 않는다.
    expect(result.current.canRetry).toBe(false);
  });

  it('겹친 뮤테이션 중 하나가 실패하면, 나머지가 나중에 성공해도 error 상태가 유지된다', async () => {
    const { result } = setup();

    let resolveSuccess!: (value: { data: unknown }) => void;
    vi.mocked(ontologyElementApi.addEntityType).mockReturnValue(
      new Promise((resolve) => {
        resolveSuccess = resolve;
      }) as never,
    );
    vi.mocked(ontologyElementApi.addRelation).mockRejectedValue(new Error('boom'));

    const successPromise = result.current.addEntityType({
      type: '소화기',
      description: '',
      naming: '',
      resolution: 'exact',
    });
    const failurePromise = result.current.addRelation({
      subjectTypeId: 1,
      relation: '설치됨',
      objectTypeId: 1,
      description: '',
    });

    // 실패가 먼저 반영된다.
    await failurePromise;
    await waitFor(() => expect(result.current.saveState).toBe('error'));

    // 아직 진행 중이던 다른 요청이 뒤늦게 성공해도 'saved'로 되돌아가면 안 된다.
    // act()로 감싸 성공 응답 처리의 상태 갱신까지 완전히 flush한 뒤 읽는다 — 그렇지 않으면
    // "아직 반영 전(이전 렌더의 'error')"을 우연히 관측해 회귀를 놓칠 수 있다.
    await act(async () => {
      resolveSuccess({
        data: {
          schemaVersion: 4,
          entityType: { id: 2, type: '소화기', description: '', naming: '', resolution: 'exact', properties: [] },
        },
      });
      await successPromise;
    });

    expect(result.current.saveState).toBe('error');
  });

  it('엔티티 타입 삭제 시 FK CASCADE로 함께 사라진 관계도 캐시에서 제거된다', async () => {
    const { queryClient, result } = setup();
    // 엔티티 타입 2개(건물=1, 소화기=2)와 그 둘을 잇는 관계(id=10)를 시딩한다.
    queryClient.setQueryData(QUERY_KEY, {
      ...baseSchema(),
      entities: [
        { id: 1, type: '건물', description: '', naming: '', resolution: 'exact', properties: [] },
        { id: 2, type: '소화기', description: '', naming: '', resolution: 'exact', properties: [] },
      ],
      relations: [{ id: 10, subject: '건물', relation: '보유', object: '소화기', description: '' }],
    });

    // 소화기(id=2) 삭제 → FK CASCADE로 관계(id=10)도 서버에서 함께 삭제되어 deletedRelationIds에 담겨온다.
    vi.mocked(ontologyElementApi.deleteEntityType).mockResolvedValue({
      data: { schemaVersion: 4, deletedRelationIds: [10] },
    } as never);

    await result.current.deleteEntityType(2);

    await waitFor(() => {
      const cached = queryClient.getQueryData<OntologySchema>(QUERY_KEY);
      expect(cached?.entities).toHaveLength(1);
    });

    const cached = queryClient.getQueryData<OntologySchema>(QUERY_KEY);
    expect(cached?.entities.map((e) => e.id)).toEqual([1]);
    // 삭제된 엔티티 타입뿐 아니라, 그로 인해 CASCADE로 사라진 관계도 캐시에서 빠져야 한다 —
    // 그렇지 않으면 화면이 이미 없는 노드를 가리키는 유령 엣지를 계속 그린다.
    expect(cached?.relations).toHaveLength(0);
  });

  it('엔티티 타입을 리네임하면 relations[].subject/object도 새 이름으로 갱신된다(Task 4 리뷰 C-2)', async () => {
    const { queryClient, result } = setup();
    // 건물(id=1)이 주어·목적어 양쪽으로 등장하는 관계 2개 + 무관한 관계 1개를 시딩한다.
    // SchemaGraph는 relations[].subject/object를 그대로 cytoscape 노드 id로 쓰므로(entities[].type
    // 참조), 여기서 리네임 후에도 옛 이름이 남아 있으면 존재하지 않는 노드를 잇는 엣지가 되어
    // 캔버스가 크래시한다(#Cannot create edge... 실제 프로덕션 크래시로 확인됨).
    queryClient.setQueryData(QUERY_KEY, {
      ...baseSchema(),
      entities: [
        { id: 1, type: '건물', description: '', naming: '', resolution: 'exact', properties: [] },
        { id: 2, type: '소화기', description: '', naming: '', resolution: 'exact', properties: [] },
        { id: 3, type: '설비', description: '', naming: '', resolution: 'exact', properties: [] },
      ],
      relations: [
        { id: 10, subject: '건물', relation: '보유', object: '소화기', description: '' },
        { id: 11, subject: '소화기', relation: '설치됨', object: '건물', description: '' },
        { id: 12, subject: '소화기', relation: '관련설비', object: '설비', description: '' }, // 건물과 무관
      ],
    });

    vi.mocked(ontologyElementApi.updateEntityType).mockResolvedValue({
      data: {
        schemaVersion: 4,
        entityType: { id: 1, type: '신축건물', description: '', naming: '', resolution: 'exact', properties: [] },
      },
    } as never);

    await result.current.updateEntityType(1, { type: '신축건물' });

    await waitFor(() => {
      const cached = queryClient.getQueryData<OntologySchema>(QUERY_KEY);
      expect(cached?.entities.find((e) => e.id === 1)?.type).toBe('신축건물');
    });

    const cached = queryClient.getQueryData<OntologySchema>(QUERY_KEY);
    const bySubject = cached?.relations.find((r) => r.id === 10);
    const byObject = cached?.relations.find((r) => r.id === 11);
    const unrelated = cached?.relations.find((r) => r.id === 12);
    expect(bySubject?.subject).toBe('신축건물');
    expect(byObject?.object).toBe('신축건물');
    // 옛 이름과 무관한 관계는 건드리지 않는다(과잉 치환 방지 확인).
    expect(unrelated?.subject).toBe('소화기');
    expect(unrelated?.object).toBe('설비');
  });

  it('타입명이 바뀌지 않은 업데이트(설명 등)는 relations를 그대로 둔다(불필요한 배열 재생성 없음)', async () => {
    const { queryClient, result } = setup();
    queryClient.setQueryData(QUERY_KEY, {
      ...baseSchema(),
      relations: [{ id: 10, subject: '건물', relation: '보유', object: '소화기', description: '' }],
    });
    const before = queryClient.getQueryData<OntologySchema>(QUERY_KEY)?.relations;

    vi.mocked(ontologyElementApi.updateEntityType).mockResolvedValue({
      data: {
        schemaVersion: 4,
        entityType: { id: 1, type: '건물', description: '새 설명', naming: '', resolution: 'exact', properties: [] },
      },
    } as never);

    await result.current.updateEntityType(1, { description: '새 설명' });

    await waitFor(() => {
      const cached = queryClient.getQueryData<OntologySchema>(QUERY_KEY);
      expect(cached?.entities.find((e) => e.id === 1)?.description).toBe('새 설명');
    });

    const after = queryClient.getQueryData<OntologySchema>(QUERY_KEY)?.relations;
    expect(after).toBe(before); // 참조 identity까지 그대로 — 리네임이 아니면 relations 배열을 새로 만들지 않는다.
  });

  it('재시도(retry): 실패 후 재시도가 같은 요청을 다시 보내고, 성공하면 saved로 회복된다', async () => {
    const { queryClient, result } = setup();

    vi.mocked(ontologyElementApi.updateEntityType)
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce({
        data: { schemaVersion: 4, entityType: { id: 1, type: '리네임됨', description: '', naming: '', resolution: 'exact', properties: [] } },
      } as never);

    await result.current.updateEntityType(1, { type: '리네임됨' });
    await waitFor(() => expect(result.current.saveState).toBe('error'));
    expect(result.current.canRetry).toBe(true);

    await act(async () => {
      result.current.retry();
    });

    await waitFor(() => expect(result.current.saveState).toBe('saved'));
    expect(ontologyElementApi.updateEntityType).toHaveBeenCalledTimes(2);
    expect(ontologyElementApi.updateEntityType).toHaveBeenNthCalledWith(2, ONTOLOGY_ID, 1, { type: '리네임됨' });
    const cached = queryClient.getQueryData<OntologySchema>(QUERY_KEY);
    expect(cached?.entities.find((e) => e.id === 1)?.type).toBe('리네임됨');
    expect(result.current.canRetry).toBe(false);
  });

  it('재시도(retry): 재시도도 실패하면 다시 error로 남고, 재재시도가 또 가능하다(재무장)', async () => {
    const { result } = setup();

    vi.mocked(ontologyElementApi.updateEntityType)
      .mockRejectedValueOnce(new Error('boom'))
      .mockRejectedValueOnce(new Error('boom again'))
      .mockResolvedValueOnce({
        data: { schemaVersion: 4, entityType: { id: 1, type: '리네임됨', description: '', naming: '', resolution: 'exact', properties: [] } },
      } as never);

    await result.current.updateEntityType(1, { type: '리네임됨' });
    await waitFor(() => expect(result.current.saveState).toBe('error'));

    // 첫 재시도도 실패 — 여전히 error여야 하고, 재시도 버튼이 사라지지 않아야(재무장) 한다.
    await act(async () => {
      result.current.retry();
    });
    await waitFor(() => expect(ontologyElementApi.updateEntityType).toHaveBeenCalledTimes(2));
    expect(result.current.saveState).toBe('error');
    expect(result.current.canRetry).toBe(true);

    // 두 번째 재시도는 성공 — saved로 회복된다.
    await act(async () => {
      result.current.retry();
    });
    await waitFor(() => expect(result.current.saveState).toBe('saved'));
    expect(ontologyElementApi.updateEntityType).toHaveBeenCalledTimes(3);
    expect(result.current.canRetry).toBe(false);
  });

  it('재시도(retry): 404 실패는 재시도 대상으로 등록되지 않는다(재시도해도 재요청이 없다)', async () => {
    const { result } = setup();

    vi.mocked(ontologyElementApi.updateEntityType).mockRejectedValue(makeAxios404());

    await result.current.updateEntityType(1, { type: '리네임됨' });
    await waitFor(() => expect(result.current.saveState).toBe('error'));
    expect(result.current.canRetry).toBe(false);

    await act(async () => {
      result.current.retry();
    });

    // 다시 보낼 실패가 장부에 없으므로 retry()가 아무 것도 하지 않는다 — 호출 횟수가 늘지 않는다.
    expect(ontologyElementApi.updateEntityType).toHaveBeenCalledTimes(1);
  });
});

describe('useOntologyElementMutations — 그래프 캐시 무효화(WD-1646)', () => {
  const GRAPH_KEY = ['ontology', 'graph', ONTOLOGY_ID];

  it('타입 삭제 성공 뒤 인스턴스 그래프 캐시를 무효화한다(서버가 노드를 함께 지운다)', async () => {
    const { queryClient, result } = setup();
    const spy = vi.spyOn(queryClient, 'invalidateQueries');
    vi.mocked(ontologyElementApi.deleteEntityType).mockResolvedValue({
      data: { schemaVersion: 4, deletedRelationIds: [], deletedNodeCount: 2 },
    } as never);
    await result.current.deleteEntityType(1);
    expect(spy).toHaveBeenCalledWith({ queryKey: GRAPH_KEY });
  });

  it('타입 이름이 바뀐 저장 뒤에는 그래프 캐시를 무효화한다(노드 type 이 새 이름으로 바뀐다)', async () => {
    const { queryClient, result } = setup();
    const spy = vi.spyOn(queryClient, 'invalidateQueries');
    vi.mocked(ontologyElementApi.updateEntityType).mockResolvedValue({
      data: {
        schemaVersion: 4,
        entityType: { id: 1, type: '빌딩', description: '', naming: '', resolution: 'exact', properties: [] },
      },
    } as never);
    await result.current.updateEntityType(1, { type: '빌딩' });
    expect(spy).toHaveBeenCalledWith({ queryKey: GRAPH_KEY });
  });

  it('캐시가 비어 있어도 type 을 보낸 저장은 그래프 캐시를 무효화한다', async () => {
    const { queryClient, result } = setup();
    queryClient.removeQueries({ queryKey: QUERY_KEY });
    const spy = vi.spyOn(queryClient, 'invalidateQueries');
    vi.mocked(ontologyElementApi.updateEntityType).mockResolvedValue({
      data: {
        schemaVersion: 4,
        entityType: { id: 1, type: '빌딩', description: '', naming: '', resolution: 'exact', properties: [] },
      },
    } as never);
    await result.current.updateEntityType(1, { type: '빌딩' });
    expect(spy).toHaveBeenCalledWith({ queryKey: GRAPH_KEY });
  });

  it('이름이 안 바뀐 저장(설명만)은 그래프 캐시를 건드리지 않는다', async () => {
    const { queryClient, result } = setup();
    const spy = vi.spyOn(queryClient, 'invalidateQueries');
    vi.mocked(ontologyElementApi.updateEntityType).mockResolvedValue({
      data: {
        schemaVersion: 4,
        entityType: { id: 1, type: '건물', description: '설명', naming: '', resolution: 'exact', properties: [] },
      },
    } as never);
    await result.current.updateEntityType(1, { description: '설명' });
    expect(spy).not.toHaveBeenCalledWith({ queryKey: GRAPH_KEY });
  });
});

describe('useOntologyElementMutations — 목록 캐시 타입 수(WD-1710)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // 목록 entityCount 가 낡으면 데이터셋 매핑 탭 배너가 타입을 만든 초안의 「활성화」를 막는다 — 응답으로 직접 고치는지 본다
  // 요약 schemaVersion 은 3 — 응답 schemaVersion 4 보다 작아 아직 이 변경을 담지 않은 목록이다
  function seedSummaries(queryClient: QueryClient, count = 0, schemaVersion = 3) {
    const summary = (id: number, entityCount: number) => createDraftOntologySummary({ id, entityCount, schemaVersion });
    queryClient.setQueryData(['ontologies', 'all'], [summary(ONTOLOGY_ID, count), summary(99, 4)]);
    queryClient.setQueryData(['ontologies', 'draft'], [summary(ONTOLOGY_ID, count)]);
  }
  const countOf = (queryClient: QueryClient, key: unknown[], id: number) =>
    queryClient.getQueryData<{ id: number; entityCount: number }[]>(key)?.find((o) => o.id === id)?.entityCount;

  it('타입을 추가하면 모든 목록 캐시의 그 온톨로지 entityCount 가 1 오르고, 재조회는 없다', async () => {
    const { queryClient, result } = setup();
    seedSummaries(queryClient);
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');
    vi.mocked(ontologyElementApi.addEntityType).mockResolvedValue({
      data: { schemaVersion: 4, entityType: { id: 2, type: '소화기', description: '', naming: '', resolution: 'exact', properties: [] } },
    } as never);
    await result.current.addEntityType({ type: '소화기', description: '', naming: '', resolution: 'exact' });
    await waitFor(() => expect(countOf(queryClient, ['ontologies', 'all'], ONTOLOGY_ID)).toBe(1));
    expect(countOf(queryClient, ['ontologies', 'draft'], ONTOLOGY_ID)).toBe(1);
    // 다른 온톨로지는 그대로
    expect(countOf(queryClient, ['ontologies', 'all'], 99)).toBe(4);
    expect(invalidateSpy).not.toHaveBeenCalled();
  });

  it('타입을 지우면 모든 목록 캐시의 그 온톨로지 entityCount 가 1 내려간다', async () => {
    const { queryClient, result } = setup();
    // 양수에서 시작해야 감소 호출을 빼면 깨진다(WD-1710 리뷰 후속)
    seedSummaries(queryClient, 3);
    vi.mocked(ontologyElementApi.deleteEntityType).mockResolvedValue({
      data: { schemaVersion: 4, deletedRelationIds: [] },
    } as never);
    await result.current.deleteEntityType(1);
    expect(countOf(queryClient, ['ontologies', 'all'], ONTOLOGY_ID)).toBe(2);
    expect(countOf(queryClient, ['ontologies', 'draft'], ONTOLOGY_ID)).toBe(2);
    expect(countOf(queryClient, ['ontologies', 'all'], 99)).toBe(4);
  });

  it('entityCount 0 에서 지워도 0 밑으로는 내려가지 않는다', async () => {
    const { queryClient, result } = setup();
    seedSummaries(queryClient, 0);
    vi.mocked(ontologyElementApi.deleteEntityType).mockResolvedValue({
      data: { schemaVersion: 4, deletedRelationIds: [] },
    } as never);
    await result.current.deleteEntityType(1);
    expect(countOf(queryClient, ['ontologies', 'all'], ONTOLOGY_ID)).toBe(0);
  });

  it('목록이 이미 이 변경을 담아 왔으면(요약 schemaVersion >= 응답) 다시 더하지 않는다', async () => {
    const { queryClient, result } = setup();
    // 재조회가 먼저 끼어 타입 1개와 schemaVersion 4 를 담아 온 목록
    seedSummaries(queryClient, 1, 4);
    vi.mocked(ontologyElementApi.addEntityType).mockResolvedValue({
      data: { schemaVersion: 4, entityType: { id: 2, type: '소화기', description: '', naming: '', resolution: 'exact', properties: [] } },
    } as never);
    await result.current.addEntityType({ type: '소화기', description: '', naming: '', resolution: 'exact' });
    expect(countOf(queryClient, ['ontologies', 'all'], ONTOLOGY_ID)).toBe(1);
    expect(countOf(queryClient, ['ontologies', 'draft'], ONTOLOGY_ID)).toBe(1);
  });

  it('그 사이 버전이 건너뛰었으면(남의 편집·순서 뒤바뀐 응답) ±1 하지 않고 목록을 다시 받는다', async () => {
    const { queryClient, result } = setup();
    // 요약은 v2, 응답은 v4 — 그 사이 v3 변경을 모른다
    seedSummaries(queryClient, 1, 2);
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');
    vi.mocked(ontologyElementApi.deleteEntityType).mockResolvedValue({
      data: { schemaVersion: 4, deletedRelationIds: [] },
    } as never);
    await result.current.deleteEntityType(1);
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['ontologies'] });
    expect(countOf(queryClient, ['ontologies', 'all'], ONTOLOGY_ID)).toBe(1);
  });

  it('고친 요약의 schemaVersion 을 응답 값으로 맞춘다 — 뒤이은 같은 응답이 두 번 더해지지 않게', async () => {
    const { queryClient, result } = setup();
    seedSummaries(queryClient, 0, 3);
    vi.mocked(ontologyElementApi.addEntityType).mockResolvedValue({
      data: { schemaVersion: 4, entityType: { id: 2, type: '소화기', description: '', naming: '', resolution: 'exact', properties: [] } },
    } as never);
    await result.current.addEntityType({ type: '소화기', description: '', naming: '', resolution: 'exact' });
    const summary = queryClient.getQueryData<{ id: number; schemaVersion: number }[]>(['ontologies', 'all'])?.find((o) => o.id === ONTOLOGY_ID);
    expect(summary?.schemaVersion).toBe(4);
  });

  it('삭제가 404(이미 지워진 타입)면 목록 캐시도 무효화해 개수를 서버 값으로 다시 받는다', async () => {
    const { queryClient, result } = setup();
    seedSummaries(queryClient, 3);
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');
    vi.mocked(ontologyElementApi.deleteEntityType).mockRejectedValue(makeAxios404());
    await result.current.deleteEntityType(1);
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['ontologies'] });
    // 응답으로 고칠 값이 없으니 직접 내리지는 않는다
    expect(countOf(queryClient, ['ontologies', 'all'], ONTOLOGY_ID)).toBe(3);
  });
});

describe('useOntologyElementMutations — 삭제 완료 안내(WD-1730)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const savedEntity = {
    data: {
      schemaVersion: 5,
      entityType: { id: 1, type: '건물', description: '설명', naming: '', resolution: 'exact', properties: [] },
    },
  };
  const deletedRelation = { data: { schemaVersion: 4 } };

  it.each([
    ['deleteEntityType', (m: Mutations) => m.deleteEntityType(1)],
    ['deleteProperty', (m: Mutations) => m.deleteProperty(1, 1)],
    ['deleteRelation', (m: Mutations) => m.deleteRelation(1)],
  ] as const)('%s 성공은 deleted 로 끝난다', async (api, run) => {
    const { result } = setup();
    vi.mocked(ontologyElementApi[api]).mockResolvedValue({
      data: { schemaVersion: 4, deletedRelationIds: [] },
    } as never);

    await act(async () => {
      await run(result.current);
    });

    expect(result.current.saveState).toBe('deleted');
  });

  it('삭제 뒤 다시 저장하면 saved 로 돌아온다', async () => {
    const { result } = setup();
    vi.mocked(ontologyElementApi.deleteRelation).mockResolvedValue(deletedRelation as never);
    vi.mocked(ontologyElementApi.updateEntityType).mockResolvedValue(savedEntity as never);

    await act(async () => {
      await result.current.deleteRelation(1);
    });
    await act(async () => {
      await result.current.updateEntityType(1, { description: '설명' });
    });

    expect(result.current.saveState).toBe('saved');
  });

  it('실패한 삭제를 재시도해 성공하면 deleted 다', async () => {
    const { result } = setup();
    vi.mocked(ontologyElementApi.deleteRelation)
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce(deletedRelation as never);

    await act(async () => {
      await result.current.deleteRelation(1);
    });
    expect(result.current.saveState).toBe('error');
    expect(result.current.canRetry).toBe(true);

    await act(async () => {
      result.current.retry();
    });

    expect(result.current.saveState).toBe('deleted');
  });

  it('저장 중에 시작한 삭제가 먼저 끝나고 저장이 나중에 끝나면 deleted 다', async () => {
    const { result } = setup();
    const save = deferred();
    const del = deferred();
    vi.mocked(ontologyElementApi.updateEntityType).mockReturnValue(save.promise);
    vi.mocked(ontologyElementApi.deleteRelation).mockReturnValue(del.promise);
    let saving!: Promise<unknown>;
    let deleting!: Promise<unknown>;
    act(() => {
      saving = result.current.updateEntityType(1, { description: '설명' });
      deleting = result.current.deleteRelation(1);
    });

    await act(async () => {
      del.resolve(deletedRelation);
      await deleting;
    });
    expect(result.current.saveState).toBe('saving');
    await act(async () => {
      save.resolve(savedEntity);
      await saving;
    });

    expect(result.current.saveState).toBe('deleted');
  });

  it('삭제 중에 시작한 저장이 먼저 끝나고 삭제가 나중에 끝나면 saved 다', async () => {
    const { result } = setup();
    const del = deferred();
    const save = deferred();
    vi.mocked(ontologyElementApi.deleteRelation).mockReturnValue(del.promise);
    vi.mocked(ontologyElementApi.updateEntityType).mockReturnValue(save.promise);
    let deleting!: Promise<unknown>;
    let saving!: Promise<unknown>;
    act(() => {
      deleting = result.current.deleteRelation(1);
      saving = result.current.updateEntityType(1, { description: '설명' });
    });

    await act(async () => {
      save.resolve(savedEntity);
      await saving;
    });
    expect(result.current.saveState).toBe('saving');
    await act(async () => {
      del.resolve(deletedRelation);
      await deleting;
    });

    expect(result.current.saveState).toBe('saved');
  });

  it('겹친 저장이 실패하면 삭제가 성공해도 error 다', async () => {
    const { result } = setup();
    const save = deferred();
    const del = deferred();
    vi.mocked(ontologyElementApi.updateEntityType).mockReturnValue(save.promise);
    vi.mocked(ontologyElementApi.deleteRelation).mockReturnValue(del.promise);
    let saving!: Promise<unknown>;
    let deleting!: Promise<unknown>;
    act(() => {
      saving = result.current.updateEntityType(1, { description: '설명' });
      deleting = result.current.deleteRelation(1);
    });

    await act(async () => {
      save.reject(new Error('boom'));
      await saving;
    });
    await act(async () => {
      del.resolve(deletedRelation);
      await deleting;
    });

    expect(result.current.saveState).toBe('error');
  });
});

describe('useOntologyElementMutations — 칸별 실패(WD-1734)', () => {
  beforeEach(() => {
    // 앞 시험이 남긴 mockReturnValueOnce 대기열까지 비운다(clearAllMocks 는 남긴다)
    vi.resetAllMocks();
  });

  const entity = (patch: Record<string, unknown> = {}) => ({
    data: {
      schemaVersion: 4,
      entityType: { id: 1, type: '건물', description: '', naming: '', resolution: 'exact', properties: [], ...patch },
    },
  });
  const domainSaved = { data: { schemaVersion: 4 } };
  const addedType = { data: { schemaVersion: 4, entityType: { id: 2, type: 'B', description: '', naming: '', resolution: 'exact', properties: [] } } };

  /** 저장 하나를 시작해 두고 그 약속을 돌려준다 */
  function start(run: () => Promise<unknown>) {
    let promise!: Promise<unknown>;
    act(() => {
      promise = run();
    });
    return promise;
  }
  /** 보류 응답을 풀고 그 요청의 처리가 끝날 때까지 기다린다 */
  async function settle(fire: () => void, ...waiting: Promise<unknown>[]) {
    await act(async () => {
      fire();
      await Promise.all(waiting);
    });
  }
  async function clickRetry(result: { current: Mutations }) {
    await act(async () => {
      result.current.retry();
    });
  }

  /** 타입 이름·설명 저장이 겹쳐 둘 다 503 으로 실패한 상태 */
  async function failTwoCells(result: { current: Mutations }) {
    const type = deferred();
    const description = deferred();
    vi.mocked(ontologyElementApi.updateEntityType)
      .mockReturnValueOnce(type.promise)
      .mockReturnValueOnce(description.promise);
    const first = start(() => result.current.updateEntityType(1, { type: '빌딩' }));
    const second = start(() => result.current.updateEntityType(1, { description: '설명' }));
    await settle(() => {
      type.reject(makeAxiosError(503));
      description.reject(makeAxiosError(503));
    }, first, second);
  }

  it('옛 이름으로 되돌리지 않는다', async () => {
    const { result } = setup();
    const domain = deferred();
    vi.mocked(ontologyElementApi.patchDomain).mockReturnValue(domain.promise);
    vi.mocked(ontologyElementApi.updateEntityType)
      .mockRejectedValueOnce(makeAxiosError(503))
      .mockResolvedValue(entity({ type: 'Y' }) as never);

    const saving = start(() => result.current.patchDomain({ domain: '새 도메인' }));
    await act(async () => {
      await result.current.updateEntityType(1, { type: 'X' });
    });
    await act(async () => {
      await result.current.updateEntityType(1, { type: 'Y', expected: { type: '건물' } });
    });
    await settle(() => domain.resolve(domainSaved), saving);

    expect(result.current.saveState).toBe('saved');
    expect(result.current.canRetry).toBe(false);
    await clickRetry(result);
    expect(ontologyElementApi.updateEntityType).toHaveBeenCalledTimes(2);
  });

  // 옛 저장의 응답이 늦은 사이 다른 값이 저장되고 남이 그 값을 바꿨다면, 옛 값의 성공은 지금 난 충돌을 끝낸 것이 아니다
  it.each(['앞', '뒤'])('늦게 온 옛 저장의 성공은, 다시 넣은 같은 값의 409 가 그 %s에 와도 충돌을 지우지 않는다', async (order) => {
    const { result } = setup();
    const old = deferred();
    const again = deferred();
    vi.mocked(ontologyElementApi.updateEntityType)
      .mockReturnValueOnce(old.promise)
      .mockResolvedValueOnce(entity({ type: 'X' }) as never)
      .mockReturnValueOnce(again.promise);
    const oldSave = start(() => result.current.updateEntityType(1, { type: 'V', expected: { type: '건물' } }));
    await act(async () => {
      await result.current.updateEntityType(1, { type: 'X', expected: { type: 'V' } });
    });
    const newSave = start(() => result.current.updateEntityType(1, { type: 'V', expected: { type: 'X' } }));
    const conflict = () => settle(() => again.reject(makeAxiosError(409, 'EDIT_CONFLICT')), newSave);
    const success = () => settle(() => old.resolve(entity({ type: 'V' })), oldSave);
    for (const step of order === '앞' ? [conflict, success] : [success, conflict]) await step();

    expect(result.current.editConflict).not.toBeNull();
    expect(result.current.saveState).toBe('error');
  });

  // 옛 저장이 새 저장보다 늦게 끝났을 뿐이면, 그 뒤 재시도로 저장된 새 값이 지금 서버 값이다
  it('옛 저장이 늦게 성공한 뒤 재시도로 저장된 값은, 겹쳐 나간 같은 저장의 409 를 충돌로 띄우지 않는다', async () => {
    const { result } = setup();
    const old = deferred();
    const retried = deferred();
    const again = deferred();
    vi.mocked(ontologyElementApi.updateEntityType)
      .mockReturnValueOnce(old.promise)
      .mockRejectedValueOnce(makeAxiosError(503))
      .mockReturnValueOnce(retried.promise)
      .mockReturnValueOnce(again.promise);
    const oldSave = start(() => result.current.updateEntityType(1, { type: 'X', expected: { type: '건물' } }));
    await act(async () => {
      await result.current.updateEntityType(1, { type: 'Y', expected: { type: 'X' } });
    });
    await settle(() => old.resolve(entity({ type: 'X' })), oldSave);
    await clickRetry(result);
    const againSave = start(() => result.current.updateEntityType(1, { type: 'Y', expected: { type: 'X' } }));
    await act(async () => retried.resolve(entity({ type: 'Y' })));
    await settle(() => again.reject(makeAxiosError(409, 'EDIT_CONFLICT')), againSave);

    expect(result.current.editConflict).toBeNull();
    expect(result.current.saveState).toBe('saved');
    expect(result.current.canRetry).toBe(false);
  });

  it('겹쳐 실패한 두 칸을 모두 다시 보낸다', async () => {
    const { result } = setup();
    await failTwoCells(result);
    const api = vi.mocked(ontologyElementApi.updateEntityType);
    const type = deferred();
    const description = deferred();
    api.mockReturnValueOnce(type.promise).mockReturnValueOnce(description.promise);

    await clickRetry(result);
    // 앞 응답 전에는 뒤가 나가지 않는다
    expect(api).toHaveBeenCalledTimes(3);
    expect(api.mock.calls[2][2]).toEqual({ type: '빌딩' });
    await act(async () => type.resolve(entity({ type: '빌딩' })));
    expect(api).toHaveBeenCalledTimes(4);
    expect(api.mock.calls[3][2]).toEqual({ description: '설명' });
    await act(async () => description.reject(makeAxiosError(503)));

    expect(result.current.saveState).toBe('error');
    expect(result.current.canRetry).toBe(true);
    api.mockResolvedValue(entity({ type: '빌딩', description: '설명' }) as never);
    await clickRetry(result);
    expect(api).toHaveBeenCalledTimes(5);
    expect(api.mock.calls[4][2]).toEqual({ description: '설명' });
    expect(result.current.saveState).toBe('saved');
    expect(result.current.canRetry).toBe(false);
  });

  it('저장과 삭제가 겹쳐 모두 실패하면 재시도가 둘 다 보낸다', async () => {
    const { result } = setup();
    const save = deferred();
    const del = deferred();
    vi.mocked(ontologyElementApi.updateEntityType).mockReturnValueOnce(save.promise).mockResolvedValue(entity() as never);
    vi.mocked(ontologyElementApi.deleteRelation)
      .mockReturnValueOnce(del.promise)
      .mockResolvedValue({ data: { schemaVersion: 5 } } as never);
    const saving = start(() => result.current.updateEntityType(1, { description: '설명' }));
    const deleting = start(() => result.current.deleteRelation(1));
    await settle(() => {
      save.reject(makeAxiosError(503));
      del.reject(makeAxiosError(503));
    }, saving, deleting);

    await clickRetry(result);

    expect(ontologyElementApi.updateEntityType).toHaveBeenCalledTimes(2);
    expect(ontologyElementApi.deleteRelation).toHaveBeenCalledTimes(2);
    expect(result.current.canRetry).toBe(false);
    expect(result.current.saveState).not.toBe('error');
  });

  it('겹치지 않은 다른 칸의 성공이 앞 실패를 덮지 않는다', async () => {
    const { result } = setup();
    vi.mocked(ontologyElementApi.updateEntityType)
      .mockRejectedValueOnce(makeAxiosError(503))
      .mockResolvedValue(entity({ description: '설명' }) as never);
    await act(async () => {
      await result.current.updateEntityType(1, { type: '빌딩' });
    });
    await act(async () => {
      await result.current.updateEntityType(1, { description: '설명' });
    });

    expect(result.current.saveState).toBe('error');
    expect(result.current.canRetry).toBe(true);
  });

  it('재시도 중 새 값으로 저장한 뒤 칸은 옛 값을 보내지 않는다', async () => {
    const { result } = setup();
    await failTwoCells(result);
    const api = vi.mocked(ontologyElementApi.updateEntityType);
    const type = deferred();
    api.mockReturnValueOnce(type.promise).mockResolvedValue(entity({ description: '새 설명' }) as never);

    await clickRetry(result);
    await act(async () => {
      await result.current.updateEntityType(1, { description: '새 설명' });
    });
    await act(async () => type.resolve(entity({ type: '빌딩' })));

    expect(api.mock.calls.slice(2).map((call) => call[2])).toEqual([{ type: '빌딩' }, { description: '새 설명' }]);
    expect(result.current.saveState).toBe('saved');
    expect(result.current.canRetry).toBe(false);
  });

  it('지운 속성의 실패·재시도가 남지 않는다', async () => {
    const { result } = setup();
    const domain = deferred();
    vi.mocked(ontologyElementApi.patchDomain).mockReturnValue(domain.promise);
    vi.mocked(ontologyElementApi.updateProperty).mockRejectedValue(makeAxiosError(503));
    vi.mocked(ontologyElementApi.deleteProperty).mockResolvedValue({ data: { schemaVersion: 4 } } as never);
    const saving = start(() => result.current.patchDomain({ domain: '새 도메인' }));
    await act(async () => {
      await result.current.updateProperty(1, 9, { description: '설명' });
    });
    await act(async () => {
      await result.current.deleteProperty(1, 9);
    });
    await settle(() => domain.resolve(domainSaved), saving);

    expect(result.current.saveState).not.toBe('error');
    expect(result.current.canRetry).toBe(false);
  });

  it('삭제가 성공한 뒤 늦게 온 저장 실패는 조용하다', async () => {
    const { toast } = await import('sonner');
    const { result } = setup();
    const save = deferred();
    vi.mocked(ontologyElementApi.updateProperty).mockReturnValue(save.promise);
    vi.mocked(ontologyElementApi.deleteProperty).mockResolvedValue({ data: { schemaVersion: 4 } } as never);
    const saving = start(() => result.current.updateProperty(1, 9, { description: '설명' }));
    await act(async () => {
      await result.current.deleteProperty(1, 9);
    });
    await settle(() => save.reject(makeAxios404()), saving);

    expect(result.current.saveState).toBe('deleted');
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('실패한 추가를 고쳐 다시 내면 옛 추가를 다시 만들지 않는다', async () => {
    const { result } = setup();
    const domain = deferred();
    vi.mocked(ontologyElementApi.patchDomain).mockReturnValue(domain.promise);
    vi.mocked(ontologyElementApi.addEntityType)
      .mockRejectedValueOnce(makeAxiosError(503))
      .mockResolvedValue(addedType as never);
    const request = { description: '', naming: '', resolution: 'exact' } as const;
    const saving = start(() => result.current.patchDomain({ domain: '새 도메인' }));
    await act(async () => {
      await result.current.addEntityType({ type: 'A', ...request });
    });
    await act(async () => {
      await result.current.addEntityType({ type: 'B', ...request });
    });
    await settle(() => domain.resolve(domainSaved), saving);

    expect(result.current.canRetry).toBe(false);
    expect(result.current.saveState).toBe('saved');
  });

  it('400 으로 실패한 칸은 재시도를 주지 않는다', async () => {
    const { result } = setup();
    vi.mocked(ontologyElementApi.updateEntityType).mockRejectedValue(makeAxiosError(400));
    await act(async () => {
      await result.current.updateEntityType(1, { type: '빌딩' });
    });

    expect(result.current.saveState).toBe('error');
    expect(result.current.canRetry).toBe(false);
  });

  const deletedProperty = { data: { schemaVersion: 4 } };

  it.each([
    ['삭제 응답이 먼저', 'delete'],
    ['저장 404 가 먼저', 'save'],
  ])('삭제 중에 시작한 그 속성의 저장이 404 여도 deleted 다 — %s', async (_name, firstResponse) => {
    const { result } = setup();
    const del = deferred();
    const save = deferred();
    vi.mocked(ontologyElementApi.deleteProperty).mockReturnValue(del.promise);
    vi.mocked(ontologyElementApi.updateProperty).mockReturnValue(save.promise);
    const deleting = start(() => result.current.deleteProperty(1, 9));
    const saving = start(() => result.current.updateProperty(1, 9, { description: '설명' }));
    const answerDelete = () => settle(() => del.resolve(deletedProperty), deleting);
    const answerSave = () => settle(() => save.reject(makeAxios404()), saving);
    for (const answer of firstResponse === 'delete' ? [answerDelete, answerSave] : [answerSave, answerDelete]) {
      await answer();
    }

    expect(result.current.saveState).toBe('deleted');
    expect(result.current.canRetry).toBe(false);
  });

  it('지운 속성의 충돌 창에서 덮어써 404 여도 deleted 다', async () => {
    const { result } = setup();
    const save = deferred();
    const del = deferred();
    vi.mocked(ontologyElementApi.updateProperty)
      .mockReturnValueOnce(save.promise)
      .mockRejectedValue(makeAxios404());
    vi.mocked(ontologyElementApi.deleteProperty).mockReturnValue(del.promise);
    const saving = start(() => result.current.updateProperty(1, 9, { description: '설명', expected: { description: '' } }));
    const deleting = start(() => result.current.deleteProperty(1, 9));
    await settle(() => save.reject(makeAxiosError(409, 'EDIT_CONFLICT')), saving);
    await settle(() => del.resolve(deletedProperty), deleting);
    await act(async () => {
      await result.current.overwriteConflict();
    });

    expect(ontologyElementApi.updateProperty).toHaveBeenCalledTimes(2);
    expect(result.current.editConflict).toBeNull();
    expect(result.current.saveState).toBe('deleted');
  });

  it('삭제 중에 시작한 다른 칸의 저장이 나중에 끝나면 saved 다', async () => {
    const { result } = setup();
    const del = deferred();
    const save = deferred();
    vi.mocked(ontologyElementApi.deleteProperty).mockReturnValue(del.promise);
    vi.mocked(ontologyElementApi.updateEntityType).mockReturnValue(save.promise);
    const deleting = start(() => result.current.deleteProperty(1, 9));
    const saving = start(() => result.current.updateEntityType(1, { description: '설명' }));
    await settle(() => del.resolve(deletedProperty), deleting);
    await settle(() => save.resolve(entity({ description: '설명' })), saving);

    expect(result.current.saveState).toBe('saved');
  });

  const addRequest = { description: '', naming: '', resolution: 'exact' } as const;

  it('재시도 중인 추가를 고쳐 다시 내면 옛 추가는 버린다', async () => {
    const { result } = setup();
    const retried = deferred();
    const corrected = deferred();
    const api = vi.mocked(ontologyElementApi.addEntityType);
    api
      .mockRejectedValueOnce(makeAxiosError(503))
      .mockReturnValueOnce(retried.promise)
      .mockReturnValueOnce(corrected.promise);
    await act(async () => {
      await result.current.addEntityType({ type: 'A', ...addRequest });
    });
    await clickRetry(result);
    const adding = start(() => result.current.addEntityType({ type: 'B', ...addRequest }));
    await act(async () => retried.reject(makeAxiosError(503)));
    await settle(() => corrected.resolve(addedType), adding);

    expect(result.current.saveState).toBe('saved');
    expect(result.current.canRetry).toBe(false);
    await clickRetry(result);
    expect(api).toHaveBeenCalledTimes(3);
  });

  it('처음 보낸 추가 둘이 겹쳐 실패하면 둘 다 재시도한다', async () => {
    const { result } = setup();
    const a = deferred();
    const b = deferred();
    const api = vi.mocked(ontologyElementApi.addEntityType);
    api.mockReturnValueOnce(a.promise).mockReturnValueOnce(b.promise).mockResolvedValue(addedType as never);
    const first = start(() => result.current.addEntityType({ type: 'A', ...addRequest }));
    const second = start(() => result.current.addEntityType({ type: 'B', ...addRequest }));
    await settle(() => {
      a.reject(makeAxiosError(503));
      b.reject(makeAxiosError(503));
    }, first, second);
    await clickRetry(result);

    expect(api.mock.calls.slice(2).map((call) => call[1].type)).toEqual(['A', 'B']);
    expect(result.current.canRetry).toBe(false);
  });

  it('남이 바꾼 뒤 옛 값을 다시 넣은 503 은 실패다', async () => {
    const { result } = setup();
    vi.mocked(ontologyElementApi.updateEntityType)
      .mockResolvedValueOnce(entity({ type: 'V' }) as never)
      .mockRejectedValue(makeAxiosError(503));
    await act(async () => {
      await result.current.updateEntityType(1, { type: 'V' });
    });
    await act(async () => {
      await result.current.updateEntityType(1, { type: 'V' });
    });

    expect(result.current.saveState).toBe('error');
    expect(result.current.canRetry).toBe(true);
  });

  it.each([
    ['503', () => makeAxiosError(503)],
    ['409 충돌', () => makeAxiosError(409, 'EDIT_CONFLICT')],
  ])('재시도가 나간 사이 입력을 되돌리면 그 재시도의 %s 는 남지 않고 저장됨도 아니다', async (_name, failure) => {
    const { result } = setup();
    const retried = deferred();
    vi.mocked(ontologyElementApi.updateEntityType)
      .mockRejectedValueOnce(makeAxiosError(503))
      .mockReturnValueOnce(retried.promise);
    let release: ((why: 'reverted' | 'unmounted') => void) | undefined;
    await act(async () => {
      await result.current.updateEntityType(1, { type: 'X', expected: { type: '건물' } }, { onClaim: (r) => (release = r) });
    });
    await clickRetry(result);
    act(() => release!('reverted'));
    await act(async () => retried.reject(failure()));

    expect(result.current.saveState).toBe('idle');
    expect(result.current.canRetry).toBe(false);
    expect(result.current.editConflict).toBeNull();
  });

  // 되돌린 직후 칸이 사라지면 남은 디바운스가 언마운트 뒤에 되돌림을 알린다
  it('입력 칸이 사라진 뒤에 알린 되돌리기도 그 칸의 실패를 거둔다', async () => {
    const { result } = setup();
    vi.mocked(ontologyElementApi.updateEntityType).mockRejectedValueOnce(makeAxiosError(503));
    let release: ((why: 'reverted' | 'unmounted') => void) | undefined;
    await act(async () => {
      await result.current.updateEntityType(1, { type: 'X', expected: { type: '건물' } }, { onClaim: (r) => (release = r) });
    });
    act(() => release!('unmounted'));
    expect(result.current.canRetry).toBe(true);
    act(() => release!('reverted'));

    expect(result.current.saveState).toBe('idle');
    expect(result.current.canRetry).toBe(false);
  });

  it('언마운트된 입력 칸의 늦은 저장은 값을 들고 있지 않다고 바로 알린다', () => {
    vi.useFakeTimers();
    const release = vi.fn();
    const { result, unmount } = renderHook(() =>
      useAutosaveText('A', (_value, { options }) => options.onClaim(release)),
    );
    act(() => result.current.onChange('B'));
    unmount();
    expect(release).not.toHaveBeenCalled();
    act(() => {
      vi.runAllTimers();
    });
    expect(release).toHaveBeenCalledWith('unmounted');
    vi.useRealTimers();
  });
});
