/**
 * useOntologyElementMutations 동기화 규약 테스트.
 * 이 훅의 값은 배관이 아니라 동기화 규약이다 — 응답으로 캐시를 직접 갱신하고,
 * 남이 편집한 낌새(schemaVersion 급증)와 낡은 화면(404)을 구분해 처리하는 부분만 겨냥한다.
 */
import { QueryClient, QueryClientProvider, QueryObserver, useQuery } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { AxiosError, AxiosHeaders } from 'axios';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ontologyApi } from '@/api/ontology';
import { ontologyElementApi } from '@/api/ontology-element';
import type { OntologySchema } from '@/types/ontology';

import { createDraftOntologySummary } from '../../../e2e/factories/mapping.factory';
import { useAutosaveText } from '../../pages/admin/components/model-editor/useAutosaveText';
import { type ReleaseCell, useOntologyElementMutations } from './useOntologyElement';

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
function createClient() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  queryClient.setQueryData(QUERY_KEY, baseSchema());
  const wrapper = ({ children }: { children: React.ReactNode }) =>
    React.createElement(QueryClientProvider, { client: queryClient }, children);
  return { queryClient, wrapper };
}

function setup() {
  const { queryClient, wrapper } = createClient();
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

  const entity = (patch: Record<string, unknown> = {}, schemaVersion = 4) => ({
    data: {
      schemaVersion,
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

  describe('겹친 저장 중 하나가 503(WD-1791)', () => {
    /** 엔티티 1 의 이름 입력 칸 — 서버 값은 스키마 캐시에서 받고, 저장은 요청 훅으로 보낸다 */
    function setupField() {
      const { wrapper } = createClient();
      // 다시 받을 때 서버가 돌려줄 이름 — 남이 바꾼 상황은 setServerType 으로 만든다
      let serverType = '건물';
      const { result } = renderHook(
        () => {
          const mutations = useOntologyElementMutations(ONTOLOGY_ID);
          const { data } = useQuery({
            queryKey: QUERY_KEY,
            queryFn: () => {
              const schema = baseSchema();
              schema.entities[0] = { ...schema.entities[0], type: serverType };
              return Promise.resolve(schema);
            },
            staleTime: Infinity,
          });
          const field = useAutosaveText(data!.entities[0].type, (type, { baseline, options }) =>
            mutations.updateEntityType(1, { type, expected: { type: baseline } }, options),
          );
          return { mutations, field };
        },
        { wrapper },
      );
      const save = async (value: string) => {
        act(() => result.current.field.onChange(value));
        await act(async () => result.current.field.onBlur());
      };
      const setServerType = (type: string) => {
        serverType = type;
      };
      return { result, save, setServerType };
    }

    const sentExpected = (n: number) => vi.mocked(ontologyElementApi.updateEntityType).mock.calls[n][2].expected;

    it('되돌린 값의 저장이 503 이면 되돌린 값이 입력에 남고 재시도할 수 있다', async () => {
      const { result, save } = setupField();
      const first = deferred();
      const back = deferred();
      const api = vi.mocked(ontologyElementApi.updateEntityType);
      api.mockReturnValueOnce(first.promise).mockReturnValueOnce(back.promise).mockReturnValueOnce(deferred().promise);
      await save('X');
      await save('건물');
      await act(async () => first.resolve(entity({ type: 'X' })));
      await act(async () => back.reject(makeAxiosError(503)));

      expect(result.current.field.value).toBe('건물');
      expect(result.current.mutations.canRetry).toBe(true);
      await act(async () => result.current.field.onBlur());
      expect(result.current.field.value).toBe('건물');
      expect(api).toHaveBeenCalledTimes(3);
      expect(sentExpected(2)).toEqual({ type: 'X' });
      expect(result.current.mutations.editConflict).toBeNull();
    });

    it('재시도가 저장된 뒤 새 저장이 503 이면 다음 저장의 기준값은 재시도가 저장한 값이다', async () => {
      const { result, save } = setupField();
      const retried = deferred();
      const later = deferred();
      const api = vi.mocked(ontologyElementApi.updateEntityType);
      api
        .mockRejectedValueOnce(makeAxiosError(503))
        .mockReturnValueOnce(retried.promise)
        .mockReturnValueOnce(later.promise)
        .mockReturnValueOnce(deferred().promise);
      await save('A1');
      await act(async () => {
        result.current.mutations.retry();
      });
      await save('A2');
      await act(async () => retried.resolve(entity({ type: 'A1' })));
      await act(async () => later.reject(makeAxiosError(503)));
      await save('A3');

      expect(api).toHaveBeenCalledTimes(4);
      expect(sentExpected(3)).toEqual({ type: 'A1' });
      expect(result.current.mutations.editConflict).toBeNull();
    });

    it('옛 저장이 기다리는 사이 새 값이 저장되면 충돌 창 없이 새 값이 남는다', async () => {
      const { result, save } = setupField();
      const first = deferred();
      const api = vi.mocked(ontologyElementApi.updateEntityType);
      api
        .mockReturnValueOnce(first.promise)
        .mockRejectedValueOnce(makeAxiosError(409, 'EDIT_CONFLICT'))
        .mockResolvedValueOnce(entity({ type: 'Y' }) as never);
      await save('X');
      await save('건물');
      await save('Y');
      await act(async () => first.reject(makeAxiosError(503)));

      expect(result.current.field.value).toBe('Y');
      expect(result.current.mutations.editConflict).toBeNull();
      expect(api).toHaveBeenCalledTimes(3);
    });

    // 선택 상자: 거부로 되돌아간 값은 최신 서버 값(X)이다 — 처음 값(건물)을 다시 고르면 서버 값이 아니므로 보내야 한다
    it('거부로 되돌아간 뒤 처음 값을 다시 고르면 앞 저장이 나가 있어도 바로 보낸다', async () => {
      const { result } = setupField();
      const calls = [deferred(), deferred(), deferred()];
      const api = vi.mocked(ontologyElementApi.updateEntityType);
      for (const call of calls) api.mockReturnValueOnce(call.promise);
      api.mockReturnValueOnce(deferred().promise);
      const pick = (value: string) => act(async () => result.current.field.commitValue(value));
      await pick('X');
      await pick('B');
      await pick('C');
      await act(async () => calls[0].resolve(entity({ type: 'X' })));
      await act(async () => calls[2].reject(makeAxiosError(400)));
      expect(result.current.field.value).toBe('X');
      await pick('건물');

      expect(api).toHaveBeenCalledTimes(4);
      expect(api.mock.calls[3][2]).toMatchObject({ type: '건물', expected: { type: 'X' } });
    });

    /** 선택 상자에서 B → 처음 값 → D 를 겹쳐 고르고 D 만 400 으로 거부시킨다. again 은 그 뒤 이어 낸 저장의 응답이다 */
    async function rejectLastPick() {
      const { result } = setupField();
      const calls = [deferred(), deferred(), deferred()];
      const again = deferred();
      const api = vi.mocked(ontologyElementApi.updateEntityType);
      for (const call of [...calls, again]) api.mockReturnValueOnce(call.promise);
      for (const value of ['B', '건물', 'D']) await act(async () => result.current.field.commitValue(value));
      await act(async () => calls[2].reject(makeAxiosError(400)));
      expect(result.current.field.value).toBe('건물');
      return { result, calls, again, api };
    }

    // 선택 상자: B(늦음) → 처음 값 → D 400 → 처음 값 503. 거부로 되돌아간 화면은 처음 값인데 서버에는 B 가 저장된다.
    // 보이는 값을 다시 골라도 이벤트가 나지 않으므로 그 값을 이어 저장해야 한다
    it.each([
      ['늦은 성공이 마지막', false],
      ['처음 값의 503 이 마지막', true],
    ])('거부로 되돌아간 값과 다른 앞 저장이 성공하면 보이는 값을 이어 저장한다(%s)', async (_name, successFirst) => {
      const { result, calls, again, api } = await rejectLastPick();
      const succeed = () => act(async () => calls[0].resolve(entity({ type: 'B' })));
      if (successFirst) await succeed();
      await act(async () => calls[1].reject(makeAxiosError(503)));
      if (!successFirst) await succeed();

      expect(api).toHaveBeenCalledTimes(4);
      expect(api.mock.calls[3][2]).toMatchObject({ type: '건물', expected: { type: 'B' } });
      await act(async () => again.resolve(entity({}, 5)));
      expect(result.current.field.value).toBe('건물');
      expect(result.current.field.isDirty).toBe(false);
      expect(result.current.mutations.canRetry).toBe(false);
      expect(result.current.mutations.saveState).toBe('saved');
    });

    it('이어 저장한 것도 503 이면 되풀이하지 않고 「재시도」로 남긴다', async () => {
      const { result, calls, again, api } = await rejectLastPick();
      await act(async () => calls[1].reject(makeAxiosError(503)));
      await act(async () => calls[0].resolve(entity({ type: 'B' })));
      await act(async () => again.reject(makeAxiosError(503)));

      expect(api).toHaveBeenCalledTimes(4);
      expect(result.current.field.value).toBe('건물');
      expect(result.current.field.isDirty).toBe(true);
      expect(result.current.mutations.canRetry).toBe(true);
    });

    // C(늦음) → D 503 → 처음 값으로 되돌림 → 남이 바꿈 → C 409. 충돌 창은 없지만 입력은 최신 서버 값을 따라야 한다
    it('되돌린 뒤 늦게 온 409 는 창을 열지 않고 최신 서버 값을 다시 받아 입력에 보인다', async () => {
      const { result, save, setServerType } = setupField();
      const first = deferred();
      vi.mocked(ontologyElementApi.updateEntityType)
        .mockReturnValueOnce(first.promise)
        .mockRejectedValueOnce(makeAxiosError(503));
      await save('C');
      await save('D');
      await save('건물');
      setServerType('R1');
      await act(async () => first.reject(makeAxiosError(409, 'EDIT_CONFLICT')));

      await waitFor(() => expect(result.current.field.value).toBe('R1'));
      expect(result.current.field.isDirty).toBe(false);
      expect(result.current.mutations.editConflict).toBeNull();
      expect(ontologyElementApi.updateEntityType).toHaveBeenCalledTimes(2);
    });

    // C(늦음) → D 나감 → 남이 바꿈 → C 409(조용히) → D 503 → 처음 값으로 되돌림. 남의 변경을 모른 채 「편집 없음」이 되면 안 된다
    it('조용히 끝낸 409 뒤 새 저장이 503 이면 되돌린 값도 보내 남의 변경과의 충돌을 알린다', async () => {
      const { result, save, setServerType } = setupField();
      const calls = [deferred(), deferred()];
      const api = vi.mocked(ontologyElementApi.updateEntityType);
      for (const call of calls) api.mockReturnValueOnce(call.promise);
      api.mockRejectedValueOnce(makeAxiosError(409, 'EDIT_CONFLICT'));
      await save('C');
      await save('D');
      setServerType('R1');
      await act(async () => calls[0].reject(makeAxiosError(409, 'EDIT_CONFLICT')));
      expect(result.current.mutations.editConflict).toBeNull();
      expect(result.current.field.value).toBe('D');
      await act(async () => calls[1].reject(makeAxiosError(503)));
      await save('건물');

      expect(api).toHaveBeenCalledTimes(3);
      expect(sentExpected(2)).toEqual({ type: '건물' });
      expect(result.current.mutations.editConflict).not.toBeNull();
    });

    // 선택 상자: B 저장(늦음) → C 503 → 다시 B. 보내야 C 의 실패가 거둬진다
    it.each([
      ['바로 성공', false],
      ['거짓 409 뒤 성공', true],
    ])('나가 있는 값을 다시 고르면 다시 보내 버린 값의 실패를 거둔다(%s)', async (_name, falseConflict) => {
      const { result } = setupField();
      const first = deferred();
      const again = deferred();
      const api = vi.mocked(ontologyElementApi.updateEntityType);
      api
        .mockReturnValueOnce(first.promise)
        .mockRejectedValueOnce(makeAxiosError(503))
        .mockReturnValueOnce(again.promise)
        .mockResolvedValueOnce(entity({ type: 'B' }, 5) as never);
      const pick = (value: string) => act(async () => result.current.field.commitValue(value));
      await pick('B');
      await pick('C');
      await pick('B');

      expect(api).toHaveBeenCalledTimes(3);
      expect(api.mock.calls[2][2].type).toBe('B');
      if (falseConflict) await act(async () => again.reject(makeAxiosError(409, 'EDIT_CONFLICT')));
      await act(async () => first.resolve(entity({ type: 'B' })));
      if (!falseConflict) await act(async () => again.resolve(entity({ type: 'B' }, 5)));

      expect(api).toHaveBeenCalledTimes(falseConflict ? 4 : 3);
      expect(result.current.field.value).toBe('B');
      expect(result.current.mutations.canRetry).toBe(false);
      expect(result.current.mutations.saveState).toBe('saved');
      expect(result.current.mutations.editConflict).toBeNull();
    });
  });

  // 겹쳐 보낸 저장의 응답이 보낸 순서와 다르게 도착해도 캐시에는 마지막 값이 남아야 한다
  describe('늦게 온 옛 응답(WD-1750)', () => {
    const cachedSchema = (queryClient: QueryClient) => queryClient.getQueryData<OntologySchema>(QUERY_KEY)!;

    it('같은 칸의 나중 저장이 끝난 뒤 온 옛 응답은 캐시를 옛 값으로 바꾸지 않는다', async () => {
      const { queryClient, result } = setup();
      const older = deferred();
      const newer = deferred();
      vi.mocked(ontologyElementApi.updateEntityType)
        .mockReturnValueOnce(older.promise)
        .mockReturnValueOnce(newer.promise);
      const first = start(() => result.current.updateEntityType(1, { type: 'A' }));
      const second = start(() => result.current.updateEntityType(1, { type: 'B' }));
      await settle(() => newer.resolve(entity({ type: 'B' }, 5)), second);
      await settle(() => older.resolve(entity({ type: 'A' }, 4)), first);

      expect(cachedSchema(queryClient).entities[0].type).toBe('B');
      expect(cachedSchema(queryClient).schemaVersion).toBe(5);
      expect(queryClient.getQueryState(QUERY_KEY)?.isInvalidated).toBe(true);
      expect(result.current.saveState).toBe('saved');
    });

    it('다른 칸의 저장이 먼저 끝난 뒤 온 옛 응답은 그 칸을 되돌리지 않는다', async () => {
      const { queryClient, result } = setup();
      const type = deferred();
      const description = deferred();
      vi.mocked(ontologyElementApi.updateEntityType)
        .mockReturnValueOnce(type.promise)
        .mockReturnValueOnce(description.promise);
      const first = start(() => result.current.updateEntityType(1, { type: 'A' }));
      const second = start(() => result.current.updateEntityType(1, { description: 'D' }));
      await settle(() => description.resolve(entity({ type: 'A', description: 'D' }, 5)), second);
      await settle(() => type.resolve(entity({ type: 'A', description: '' }, 4)), first);

      expect(cachedSchema(queryClient).entities[0]).toMatchObject({ type: 'A', description: 'D' });
      expect(cachedSchema(queryClient).schemaVersion).toBe(5);
    });

    const property = { id: 9, name: '층수' };
    const relation = { id: 10, subject: '건물', relation: '보유', object: '건물', description: '' };

    it('먼저 온 응답에 이미 든 속성은 늦은 추가 응답으로 두 줄이 되지 않는다', async () => {
      const { queryClient, result } = setup();
      const added = deferred();
      const updated = deferred();
      vi.mocked(ontologyElementApi.addProperty).mockReturnValue(added.promise);
      vi.mocked(ontologyElementApi.updateEntityType).mockReturnValue(updated.promise);
      const adding = start(() => result.current.addProperty(1, { name: '층수' } as never));
      const saving = start(() => result.current.updateEntityType(1, { description: '설명' }));
      await settle(() => updated.resolve(entity({ description: '설명', properties: [property] }, 5)), saving);
      await settle(() => added.resolve({ data: { schemaVersion: 4, property } }), adding);

      expect(cachedSchema(queryClient).entities[0].properties).toHaveLength(1);
      expect(cachedSchema(queryClient).schemaVersion).toBe(5);
    });

    it('캐시보다 낮은 버전의 추가 응답은 다시 받는다 — 그사이 지워진 요소가 되살아난 채 남지 않게', async () => {
      const { queryClient, result } = setup();
      queryClient.setQueryData<OntologySchema>(QUERY_KEY, { ...baseSchema(), schemaVersion: 6 });
      vi.mocked(ontologyElementApi.addProperty).mockResolvedValue({ data: { schemaVersion: 4, property } } as never);
      await act(async () => {
        await result.current.addProperty(1, { name: '층수' } as never);
      });

      expect(queryClient.getQueryState(QUERY_KEY)?.isInvalidated).toBe(true);
    });

    it.each([
      [
        '타입',
        (m: Mutations) => m.addEntityType({ type: 'B', description: '', naming: '', resolution: 'exact' }),
        () => vi.mocked(ontologyElementApi.addEntityType).mockResolvedValue(addedType as never),
        (s: OntologySchema) => s.entities.filter((e) => e.id === 2),
      ],
      [
        '관계',
        (m: Mutations) => m.addRelation({ subjectTypeId: 1, relation: '보유', objectTypeId: 1, description: '' }),
        () =>
          vi.mocked(ontologyElementApi.addRelation).mockResolvedValue({ data: { schemaVersion: 4, relation } } as never),
        (s: OntologySchema) => s.relations,
      ],
    ])('다시 받은 스키마에 이미 있으면 늦은 %s 추가 응답으로 두 줄이 되지 않는다', async (_name, add, respond, rows) => {
      const { queryClient, result } = setup();
      // 추가 응답보다 먼저, 그 요소를 담은 더 새 스키마가 캐시에 들어와 있다
      queryClient.setQueryData<OntologySchema>(QUERY_KEY, {
        ...baseSchema(),
        schemaVersion: 5,
        entities: [...baseSchema().entities, addedType.data.entityType as never],
        relations: [relation],
      });
      respond();
      await act(async () => {
        await add(result.current);
      });

      expect(rows(cachedSchema(queryClient))).toHaveLength(1);
      expect(cachedSchema(queryClient).schemaVersion).toBe(5);
    });

    // 서버가 B 를 먼저 처리하면 옛 요청 A 의 응답 버전이 더 높다 — 버전으로는 못 가려 보낸 순서(isStale)로 가른다
    it('서버가 나중 요청을 먼저 처리해 옛 응답의 버전이 더 높아도 캐시는 나중 값이고 다시 받는다', async () => {
      const { queryClient, result } = setup();
      const older = deferred();
      const newer = deferred();
      vi.mocked(ontologyElementApi.updateEntityType)
        .mockReturnValueOnce(older.promise)
        .mockReturnValueOnce(newer.promise);
      const first = start(() => result.current.updateEntityType(1, { type: 'A' }));
      const second = start(() => result.current.updateEntityType(1, { type: 'B' }));
      await settle(() => newer.resolve(entity({ type: 'B' }, 4)), second);
      expect(queryClient.getQueryState(QUERY_KEY)?.isInvalidated).toBe(false);
      await settle(() => older.resolve(entity({ type: 'A' }, 5)), first);

      expect(cachedSchema(queryClient).entities[0].type).toBe('B');
      expect(queryClient.getQueryState(QUERY_KEY)?.isInvalidated).toBe(true);
    });

    it.each([
      [
        'patchDomain',
        (m: Mutations) => m.patchDomain({ domain: '옛 도메인' }),
        () => vi.mocked(ontologyElementApi.patchDomain).mockResolvedValue({ data: { schemaVersion: 4 } } as never),
        (s: OntologySchema) => s.domain,
      ],
      [
        'updateProperty',
        (m: Mutations) => m.updateProperty(1, 9, { name: '옛 속성' }),
        () =>
          vi.mocked(ontologyElementApi.updateProperty).mockResolvedValue({
            data: { schemaVersion: 4, property: { ...property, name: '옛 속성' } },
          } as never),
        (s: OntologySchema) => s.entities[0].properties[0].name,
      ],
      [
        'updateRelation',
        (m: Mutations) => m.updateRelation(10, { relation: '옛 관계' }),
        () =>
          vi.mocked(ontologyElementApi.updateRelation).mockResolvedValue({
            data: { schemaVersion: 4, relation: { ...relation, relation: '옛 관계' } },
          } as never),
        (s: OntologySchema) => s.relations[0].relation,
      ],
    ])('캐시보다 낮은 버전의 %s 응답은 캐시 값을 바꾸지 않는다', async (_name, save, respond, read) => {
      const { queryClient, result } = setup();
      queryClient.setQueryData<OntologySchema>(QUERY_KEY, {
        ...baseSchema(),
        schemaVersion: 5,
        entities: [{ ...baseSchema().entities[0], properties: [property as never] }],
        relations: [relation],
      });
      const before = read(cachedSchema(queryClient));
      respond();
      await act(async () => {
        await save(result.current);
      });

      expect(read(cachedSchema(queryClient))).toBe(before);
      expect(cachedSchema(queryClient).schemaVersion).toBe(5);
    });
  });

  // 버전만 낮은 응답은 다른 요소의 새 응답이 먼저 온 것일 수 있다 — 이 요청이 바꾼 칸은 캐시에 아직 없으니 그 칸만 옮긴다
  describe('버전만 낮은 수정 응답(WD-1750)', () => {
    const cell = { id: 9, name: '층수', description: '새 설명', dataType: 'number', unit: null };
    const link = { id: 10, subject: '건물', relation: '보유', object: '건물', description: '새 설명' };
    it.each([
      [
        'patchDomain',
        (m: Mutations) => m.patchDomain({ domain: '새 도메인', expected: { domain: '화재 안전' } }),
        () => vi.mocked(ontologyElementApi.patchDomain).mockResolvedValue({ data: { schemaVersion: 4 } } as never),
        { domain: '새 도메인' },
      ],
      [
        'updateEntityType',
        (m: Mutations) => m.updateEntityType(1, { type: '빌딩', expected: { type: '건물' } }),
        () => vi.mocked(ontologyElementApi.updateEntityType).mockResolvedValue(entity({ type: '빌딩' }) as never),
        // 이름이 바뀌면 관계가 표시하는 이름도 따라간다
        {
          entities: [{ type: '빌딩', description: '새 설명', properties: [cell] }],
          relations: [{ ...link, subject: '빌딩', object: '빌딩' }],
        },
      ],
      [
        'updateProperty',
        (m: Mutations) => m.updateProperty(1, 9, { name: '높이', expected: { name: '층수' } }),
        () =>
          vi.mocked(ontologyElementApi.updateProperty).mockResolvedValue({
            data: { schemaVersion: 4, property: { ...cell, name: '높이', description: '옛 설명' } },
          } as never),
        { entities: [{ type: '건물', description: '새 설명', properties: [{ ...cell, name: '높이' }] }] },
      ],
      [
        'updateRelation',
        (m: Mutations) => m.updateRelation(10, { relation: '포함', expected: { relation: '보유' } }),
        () =>
          vi.mocked(ontologyElementApi.updateRelation).mockResolvedValue({
            data: { schemaVersion: 4, relation: { ...link, relation: '포함', description: '옛 설명' } },
          } as never),
        { relations: [{ ...link, relation: '포함' }] },
      ],
    ])('%s 응답은 바꾼 칸만 캐시에 옮기고 다른 새 값은 두며 다시 받는다', async (_name, save, respond, expected) => {
      const { queryClient, result } = setup();
      queryClient.setQueryData<OntologySchema>(QUERY_KEY, {
        ...baseSchema(),
        schemaVersion: 5,
        entities: [{ ...baseSchema().entities[0], description: '새 설명', properties: [cell as never] }],
        relations: [link],
      });
      respond();
      await act(async () => {
        await save(result.current);
      });

      expect(queryClient.getQueryData(QUERY_KEY)).toMatchObject({ ...expected, schemaVersion: 5 });
      expect(queryClient.getQueryState(QUERY_KEY)?.isInvalidated).toBe(true);
    });
  });

  // 캐시 값이 기준값과 다르면 재조회가 더 새 값을 담아 온 것일 수 있다 — 늦은 내 응답으로 덮지 않고 다시 받는다
  it('버전만 낮은 응답이어도 캐시에 기준값이 아닌 더 새 값이 있으면 그대로 둔다(WD-1750)', async () => {
    const { queryClient, result } = setup();
    const newer = { ...baseSchema(), schemaVersion: 5, entities: [{ ...baseSchema().entities[0], type: '남의 이름' }] };
    queryClient.setQueryData<OntologySchema>(QUERY_KEY, newer);
    vi.mocked(ontologyElementApi.updateEntityType).mockResolvedValue(entity({ type: '빌딩' }) as never);
    await act(async () => {
      await result.current.updateEntityType(1, { type: '빌딩', expected: { type: '건물' } });
    });

    expect(queryClient.getQueryData(QUERY_KEY)).toEqual(newer);
    expect(queryClient.getQueryState(QUERY_KEY)?.isInvalidated).toBe(true);
  });

  // 단위가 없으면 캐시는 null 이고 입력 칸의 기준값은 빈 문자열이다 — 같은 값으로 본다
  it('버전만 낮은 응답의 단위는 캐시가 null 이고 기준값이 빈 문자열이어도 옮긴다(WD-1750)', async () => {
    const { queryClient, result } = setup();
    const height = { id: 9, name: '높이', description: '', dataType: 'number' as const, unit: null };
    queryClient.setQueryData<OntologySchema>(QUERY_KEY, {
      ...baseSchema(),
      schemaVersion: 5,
      entities: [{ ...baseSchema().entities[0], properties: [height] }],
    });
    vi.mocked(ontologyElementApi.updateProperty).mockResolvedValue({
      data: { schemaVersion: 4, property: { ...height, unit: 'm' } },
    } as never);
    await act(async () => {
      await result.current.updateProperty(1, 9, { unit: 'm', expected: { unit: '' } });
    });

    expect(queryClient.getQueryData<OntologySchema>(QUERY_KEY)?.entities[0].properties[0].unit).toBe('m');
  });

  // 「재시도」가 나간 사이 되돌린 값은, 그 재시도가 성공한 뒤에만 그리고 그 칸에 더 새 요청이 없을 때만 다시 보낸다
  describe('되돌린 값 다시 저장(WD-1750)', () => {
    /** 503 → 「재시도」 보류 상태에서 입력을 되돌린다. restore 는 입력 칸이 넘기는 「되돌린 값 저장」이다 */
    async function revertDuringRetry(retried: ReturnType<typeof deferred>, ...rest: ReturnType<typeof deferred>[]) {
      const { result } = setup();
      const api = vi.mocked(ontologyElementApi.updateEntityType);
      api.mockRejectedValueOnce(makeAxiosError(503)).mockReturnValueOnce(retried.promise);
      for (const next of rest) api.mockReturnValueOnce(next.promise);
      let release: ReleaseCell | undefined;
      await act(async () => {
        await result.current.updateEntityType(1, { type: 'X' }, { onClaim: (r) => (release = r) });
      });
      await clickRetry(result);
      const restore = vi.fn();
      act(() => release!('reverted', restore));
      return { result, restore };
    }

    it('되돌린 요청이 성공하면 되돌린 값을 한 번 보낸다', async () => {
      const retried = deferred();
      const { restore } = await revertDuringRetry(retried);
      expect(restore).not.toHaveBeenCalled();
      await act(async () => retried.resolve(entity({ type: 'X' })));

      expect(restore).toHaveBeenCalledTimes(1);
    });

    it('되돌린 뒤 새 값을 저장했으면 재시도 성공이 되돌린 값을 보내지 않는다', async () => {
      const retried = deferred();
      const newer = deferred();
      const { result, restore } = await revertDuringRetry(retried, newer);
      const saving = start(() => result.current.updateEntityType(1, { type: 'Y' }));
      await act(async () => retried.resolve(entity({ type: 'X' })));
      await settle(() => newer.resolve(entity({ type: 'Y' }, 5)), saving);

      expect(restore).not.toHaveBeenCalled();
    });

    it('되돌린 요청이 실패하면 되돌린 값을 보내지 않는다', async () => {
      const retried = deferred();
      const { restore } = await revertDuringRetry(retried);
      await act(async () => retried.reject(makeAxiosError(503)));

      expect(restore).not.toHaveBeenCalled();
    });
  });

  // 앞 저장이 나가 있는 사이 낸 저장은 앞 저장의 값을 기준값으로 싣는다 — 앞 저장이 실패하면 그 409 는 남의 편집이 아니다
  describe('실패한 앞 저장의 거짓 충돌(WD-1750)', () => {
    const conflict = () => makeAxiosError(409, 'EDIT_CONFLICT');
    const saved = { data: { schemaVersion: 4, property: { id: 9, name: '층수', dataType: 'text' } } };

    /** 자료형을 types 순서(기본 number → date → text → number)로 count 번까지 겹쳐 저장한다. calls 는 요청별 지연 응답이다 */
    function saveTypes(
      result: { current: Mutations },
      count: number,
      types: readonly ('number' | 'date' | 'text')[] = ['number', 'date', 'text', 'number'],
    ) {
      const calls = Array.from({ length: count }, () => deferred());
      const api = vi.mocked(ontologyElementApi.updateProperty);
      for (const call of calls) api.mockReturnValueOnce(call.promise);
      const saving = calls.map((_call, i) =>
        start(() =>
          result.current.updateProperty(1, 9, { dataType: types[i + 1], expected: { dataType: types[i] } }),
        ),
      );
      return { calls, saving, api };
    }
    const sentExpected = (n: number) => vi.mocked(ontologyElementApi.updateProperty).mock.calls[n][3].expected;

    it('앞 저장이 503 으로 실패한 뒤 저장의 거짓 409 는 앞 저장의 기준값으로 다시 보낸다', async () => {
      const { result } = setup();
      const { calls, saving, api } = saveTypes(result, 2);
      api.mockResolvedValueOnce(saved as never);
      await act(async () => calls[1].reject(conflict()));
      await settle(() => calls[0].reject(makeAxiosError(503)), ...saving);

      expect(api).toHaveBeenCalledTimes(3);
      expect(sentExpected(2)).toEqual({ dataType: 'number' });
      expect(result.current.editConflict).toBeNull();
      expect(result.current.saveState).toBe('saved');
      expect(result.current.canRetry).toBe(false);
    });

    it('앞 저장이 진짜 충돌이면 다시 보내지 않고 충돌 창을 연다', async () => {
      const { result } = setup();
      const { calls, saving, api } = saveTypes(result, 2);
      await act(async () => calls[1].reject(conflict()));
      await settle(() => calls[0].reject(conflict()), ...saving);

      expect(api).toHaveBeenCalledTimes(2);
      expect(result.current.editConflict).not.toBeNull();
    });

    it('다시 보낸 것도 409 면 충돌 창을 연다', async () => {
      const { result } = setup();
      const { calls, saving, api } = saveTypes(result, 2);
      api.mockRejectedValueOnce(conflict());
      await act(async () => calls[1].reject(conflict()));
      await settle(() => calls[0].reject(makeAxiosError(503)), ...saving);

      expect(api).toHaveBeenCalledTimes(3);
      expect(result.current.editConflict).not.toBeNull();
    });

    // 셋이 겹쳐 가운데가 먼저 실패하면, 첫 저장의 성패를 알아야 마지막 저장의 기준값을 정할 수 있다
    it('가운데 저장이 먼저 실패해도 아직 나가 있는 첫 저장의 결과를 기다려 기준값을 정한다', async () => {
      const { result } = setup();
      const { calls, saving, api } = saveTypes(result, 3);
      api.mockResolvedValueOnce(saved as never);
      await act(async () => calls[1].reject(makeAxiosError(503)));
      await act(async () => calls[2].reject(conflict()));
      expect(api).toHaveBeenCalledTimes(3);
      await settle(() => calls[0].resolve(saved), ...saving);

      expect(api).toHaveBeenCalledTimes(4);
      expect(sentExpected(3)).toEqual({ dataType: 'date' });
      expect(result.current.editConflict).toBeNull();
    });

    it('다시 보내 저장된 응답의 버전이 캐시보다 낮아도 저장된 값이 캐시에 든다', async () => {
      const { queryClient, result } = setup();
      const { calls, saving, api } = saveTypes(result, 2);
      await act(async () => calls[1].reject(conflict()));
      // 다른 요소의 새 응답이 먼저 캐시에 들어왔다
      queryClient.setQueryData<OntologySchema>(QUERY_KEY, {
        ...baseSchema(),
        schemaVersion: 9,
        entities: [{ ...baseSchema().entities[0], properties: [{ id: 9, name: '층수', dataType: 'number' } as never] }],
      });
      api.mockResolvedValueOnce({
        data: { schemaVersion: 8, property: { id: 9, name: '층수', dataType: 'text' } },
      } as never);
      await settle(() => calls[0].reject(makeAxiosError(503)), ...saving);

      expect(sentExpected(2)).toEqual({ dataType: 'number' });
      expect(queryClient.getQueryData<OntologySchema>(QUERY_KEY)!.entities[0].properties[0].dataType).toBe('text');
    });

    // 마지막 요청이 먼저 실패한 뒤 낸 저장도, 같은 값을 보내며 아직 나가 있는 앞 저장에 기댄 것이다
    it('마지막 저장이 먼저 실패한 뒤 낸 저장은 아직 나가 있는 앞 저장을 기다려 그 기준값으로 다시 보낸다', async () => {
      const { result } = setup();
      const { calls, saving, api } = saveTypes(result, 2);
      await settle(() => calls[1].reject(makeAxiosError(503)), saving[1]);
      const last = deferred();
      api.mockReturnValueOnce(last.promise).mockResolvedValueOnce(saved as never);
      // 입력 칸의 기준값은 실패한 저장의 기준값(date)으로 내려와 있다
      const lastSaving = start(() =>
        result.current.updateProperty(1, 9, { dataType: 'number', expected: { dataType: 'date' } }),
      );
      await act(async () => last.reject(conflict()));
      await settle(() => calls[0].reject(makeAxiosError(503)), saving[0], lastSaving);

      expect(api).toHaveBeenCalledTimes(4);
      expect(sentExpected(3)).toEqual({ dataType: 'number' });
      expect(result.current.editConflict).toBeNull();
      expect(result.current.saveState).toBe('saved');
    });

    /** number → date 저장이 503 → 「재시도」 보류 → 그 사이 text 저장(기준값은 number)이 나간 상태 */
    async function saveDuringRetry() {
      const { result } = setup();
      const api = vi.mocked(ontologyElementApi.updateProperty);
      const retried = deferred();
      const later = deferred();
      api
        .mockRejectedValueOnce(makeAxiosError(503))
        .mockReturnValueOnce(retried.promise)
        .mockReturnValueOnce(later.promise);
      await act(async () => {
        await result.current.updateProperty(1, 9, { dataType: 'date', expected: { dataType: 'number' } });
      });
      await clickRetry(result);
      const saving = start(() =>
        result.current.updateProperty(1, 9, { dataType: 'text', expected: { dataType: 'number' } }),
      );
      return { result, api, retried, later, saving };
    }

    it.each([
      ['재시도', false],
      ['409', true],
    ])('재시도가 나간 사이 낸 새 값의 거짓 409 는 재시도가 저장한 값을 기준으로 다시 보낸다(%s 응답이 먼저)', async (_name, conflictFirst) => {
      const { result, api, retried, later, saving } = await saveDuringRetry();
      api.mockResolvedValueOnce(saved as never);
      if (conflictFirst) await act(async () => later.reject(conflict()));
      await act(async () => retried.resolve(saved));
      if (!conflictFirst) await act(async () => later.reject(conflict()));
      await act(async () => {
        await saving;
      });

      expect(api).toHaveBeenCalledTimes(4);
      expect(api.mock.calls[3][3]).toEqual({ dataType: 'text', expected: { dataType: 'date' } });
      expect(result.current.editConflict).toBeNull();
      expect(result.current.saveState).toBe('saved');
    });

    it('재시도가 저장된 뒤 남이 또 바꿨으면 한 번만 다시 보내고 충돌 창을 연다', async () => {
      const { result, api, retried, later, saving } = await saveDuringRetry();
      api.mockRejectedValueOnce(conflict());
      await act(async () => retried.resolve(saved));
      await settle(() => later.reject(conflict()), saving);

      expect(api).toHaveBeenCalledTimes(4);
      expect(result.current.editConflict).not.toBeNull();
    });

    it.each([503, 409])('재시도가 %s 로 실패했으면 새 값의 409 는 다시 보내지 않고 충돌 창을 연다', async (status) => {
      const { result, api, retried, later, saving } = await saveDuringRetry();
      await act(async () => retried.reject(status === 409 ? conflict() : makeAxiosError(status)));
      await settle(() => later.reject(conflict()), saving);

      expect(api).toHaveBeenCalledTimes(3);
      expect(result.current.editConflict).not.toBeNull();
    });

    /** number → date → number → text 를 겹쳐 보내, 가운데(date → number)가 옛 저장이 되는 순서(WD-1791) */
    const backAndForth = ['number', 'date', 'number', 'text'] as const;

    it('더 새 값이 저장됐으면 기다리던 옛 저장은 다시 보내지 않고 충돌 창도 열지 않는다', async () => {
      const { result } = setup();
      const { calls, saving, api } = saveTypes(result, 3, backAndForth);
      await act(async () => calls[1].reject(conflict()));
      await act(async () => calls[2].resolve(saved));
      await settle(() => calls[0].reject(makeAxiosError(503)), ...saving);

      expect(api).toHaveBeenCalledTimes(3);
      expect(result.current.editConflict).toBeNull();
      expect(result.current.saveState).toBe('saved');
      expect(result.current.canRetry).toBe(false);
    });

    it('새 저장의 응답이 늦은 사이 다시 보낸 옛 저장이 409 여도 충돌 창을 열지 않는다', async () => {
      const { result } = setup();
      const { calls, saving, api } = saveTypes(result, 3, backAndForth);
      api.mockRejectedValueOnce(conflict());
      await act(async () => calls[1].reject(conflict()));
      await settle(() => calls[0].reject(makeAxiosError(503)), saving[0], saving[1]);

      expect(api).toHaveBeenCalledTimes(4);
      expect(result.current.editConflict).toBeNull();
      expect(result.current.saveState).toBe('saving');

      await settle(() => calls[2].resolve(saved), saving[2]);
      expect(result.current.editConflict).toBeNull();
      expect(result.current.saveState).toBe('saved');
    });

    // 마지막 저장만 보면 그것이 503 으로 끝난 뒤 옛 저장의 409 가 거짓 충돌 창을 연다 — 가운데 저장이 아직 나가 있다
    it('넷이 겹쳐 마지막 저장이 503 이어도 가운데 저장이 나가 있으면 옛 저장의 409 는 충돌 창을 열지 않는다', async () => {
      const { result } = setup();
      const { calls, saving, api } = saveTypes(result, 4, ['number', 'date', 'number', 'text', 'date']);
      api.mockRejectedValueOnce(conflict());
      await act(async () => calls[1].reject(conflict()));
      await settle(() => calls[3].reject(makeAxiosError(503)), saving[3]);
      await settle(() => calls[0].reject(makeAxiosError(503)), saving[0], saving[1]);

      expect(api).toHaveBeenCalledTimes(5);
      expect(result.current.editConflict).toBeNull();

      await settle(() => calls[2].resolve(saved), saving[2]);
      expect(result.current.editConflict).toBeNull();
      expect(result.current.canRetry).toBe(true);
    });

    it('넷이 겹쳐 마지막 저장이 503 이고 가운데 저장도 진짜 충돌이면 가운데 저장의 409 가 창을 연다', async () => {
      const { result } = setup();
      const { calls, saving, api } = saveTypes(result, 4, ['number', 'date', 'number', 'text', 'date']);
      api.mockRejectedValueOnce(conflict());
      await act(async () => calls[1].reject(conflict()));
      await settle(() => calls[3].reject(makeAxiosError(503)), saving[3]);
      await settle(() => calls[0].reject(makeAxiosError(503)), saving[0], saving[1]);
      await settle(() => calls[2].reject(conflict()), saving[2]);

      expect(result.current.editConflict?.parts[0].value).toContain('text');
    });

    it('도메인 이름의 충돌을 조용히 끝낼 때는 이름을 함께 보이는 온톨로지 목록도 다시 받는다', async () => {
      const { queryClient, result } = setup();
      const first = deferred();
      vi.mocked(ontologyElementApi.patchDomain)
        .mockReturnValueOnce(first.promise)
        .mockReturnValueOnce(deferred().promise);
      const saving = start(() => result.current.patchDomain({ domain: 'C', expected: { domain: '화재' } }));
      start(() => result.current.patchDomain({ domain: 'D', expected: { domain: 'C' } }));
      const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
      await settle(() => first.reject(conflict()), saving);

      expect(result.current.editConflict).toBeNull();
      expect(invalidate).toHaveBeenCalledWith({ queryKey: ['ontologies'] });
    });

    it('옛 저장과 새 저장이 모두 진짜 충돌이면 새 값으로 창을 연다', async () => {
      const { result } = setup();
      const { calls, saving, api } = saveTypes(result, 3, backAndForth);
      api.mockRejectedValueOnce(conflict());
      await act(async () => calls[1].reject(conflict()));
      await settle(() => calls[0].reject(makeAxiosError(503)), saving[0], saving[1]);
      await settle(() => calls[2].reject(conflict()), saving[2]);

      expect(result.current.editConflict?.parts).toHaveLength(1);
      expect(result.current.editConflict?.parts[0].value).toContain('text');
      expect(result.current.saveState).toBe('error');
    });

    it('가운데 새 저장이 실패로 끝났으면 옛 저장의 충돌을 숨기지 않는다', async () => {
      const { result } = setup();
      const { calls, saving } = saveTypes(result, 2);
      await settle(() => calls[1].reject(makeAxiosError(503)), saving[1]);
      await settle(() => calls[0].reject(conflict()), saving[0]);

      expect(result.current.editConflict).not.toBeNull();
    });

    // 「덮어쓰기」는 기준값 없이 나가므로 그 409 는 다시 보내지 않는다
    it('기준값이 없는 덮어쓰기의 409 는 다시 보내지 않는다', async () => {
      const { result } = setup();
      const { calls, saving, api } = saveTypes(result, 2);
      await act(async () => calls[1].reject(conflict()));
      await settle(() => calls[0].reject(conflict()), ...saving);
      api.mockRejectedValueOnce(conflict());
      await act(async () => {
        await result.current.overwriteConflict();
      });

      expect(api).toHaveBeenCalledTimes(3);
    });
  });

  // 충돌 창 닫기·404 로 버리는 고른 값은, 그 칸의 마지막 요청일 때만 서버 값으로 되돌린다
  describe('고른 값 되돌리기(WD-1750)', () => {
    /** 입력 칸처럼 값을 들고 저장하는 선택 상자의 인자 */
    const picker = (onRejected: () => void) => ({ onClaim: () => undefined, onRejected });
    const conflict = () => makeAxiosError(409, 'EDIT_CONFLICT');

    it('충돌 창을 닫을 때 더 새 저장이 나가 있으면 그 값을 되돌리지 않는다', async () => {
      const { result } = setup();
      const newer = deferred();
      vi.mocked(ontologyElementApi.updateEntityType)
        .mockRejectedValueOnce(conflict())
        .mockReturnValueOnce(newer.promise);
      const older = vi.fn();
      const latest = vi.fn();
      await act(async () => {
        await result.current.updateEntityType(1, { type: 'A', expected: { type: '건물' } }, picker(older));
      });
      expect(result.current.editConflict).not.toBeNull();
      start(() => result.current.updateEntityType(1, { type: 'B', expected: { type: 'A' } }, picker(latest)));
      act(() => result.current.dismissConflict());

      expect(latest).not.toHaveBeenCalled();
      expect(older).not.toHaveBeenCalled();
    });

    it('충돌한 요청이 마지막이면 충돌 창을 닫을 때 한 번 되돌린다', async () => {
      const { result } = setup();
      vi.mocked(ontologyElementApi.updateEntityType).mockRejectedValue(conflict());
      const rejected = vi.fn();
      await act(async () => {
        await result.current.updateEntityType(1, { type: 'A', expected: { type: '건물' } }, picker(rejected));
      });
      act(() => result.current.dismissConflict());

      expect(rejected).toHaveBeenCalledTimes(1);
    });

    it('404 로 버려진 다른 칸의 고른 값도 되돌린다', async () => {
      const { result } = setup();
      vi.mocked(ontologyElementApi.updateEntityType)
        .mockRejectedValueOnce(makeAxiosError(503))
        .mockRejectedValueOnce(makeAxios404());
      const rejected = vi.fn();
      await act(async () => {
        await result.current.updateEntityType(1, { resolution: 'embedding' }, picker(rejected));
      });
      expect(rejected).not.toHaveBeenCalled();
      await act(async () => {
        await result.current.updateEntityType(1, { description: '설명' });
      });

      expect(rejected).toHaveBeenCalledTimes(1);
      expect(result.current.canRetry).toBe(false);
    });

    it('404 로 버려진 다른 칸의 충돌한 고른 값도 되돌린다', async () => {
      const { result } = setup();
      vi.mocked(ontologyElementApi.updateEntityType)
        .mockRejectedValueOnce(conflict())
        .mockRejectedValueOnce(makeAxios404());
      const rejected = vi.fn();
      await act(async () => {
        await result.current.updateEntityType(1, { resolution: 'embedding', expected: { resolution: 'exact' } }, picker(rejected));
      });
      await act(async () => {
        await result.current.updateEntityType(1, { description: '설명' });
      });

      expect(rejected).toHaveBeenCalledTimes(1);
    });

    // 이미 503 으로 장부에 있던 칸이 「재시도」에서 404 를 받아도, 장부 정리와 요청 자신이 두 번 되돌리지 않는다
    it.each([
      ['처음 저장', []],
      ['재시도', [503]],
    ])('고른 값의 %s이 직접 404 를 받으면 한 번만 되돌린다', async (_name, before) => {
      const { result } = setup();
      const api = vi.mocked(ontologyElementApi.updateEntityType);
      for (const status of before) api.mockRejectedValueOnce(makeAxiosError(status));
      api.mockRejectedValueOnce(makeAxios404());
      const rejected = vi.fn();
      await act(async () => {
        await result.current.updateEntityType(1, { resolution: 'embedding' }, picker(rejected));
      });
      if (before.length > 0) await clickRetry(result);

      expect(rejected).toHaveBeenCalledTimes(1);
    });

    it('404 보다 먼저 나간 저장이 뒤늦게 503 이면 고른 값을 되돌린다', async () => {
      const { result } = setup();
      const picked = deferred();
      vi.mocked(ontologyElementApi.updateEntityType)
        .mockReturnValueOnce(picked.promise)
        .mockRejectedValueOnce(makeAxios404());
      const rejected = vi.fn();
      const saving = start(() => result.current.updateEntityType(1, { resolution: 'embedding' }, picker(rejected)));
      await act(async () => {
        await result.current.updateEntityType(1, { description: '설명' });
      });
      await settle(() => picked.reject(makeAxiosError(503)), saving);

      expect(rejected).toHaveBeenCalledTimes(1);
      expect(result.current.canRetry).toBe(false);
    });

    it('지워진 타입에 속성을 추가해 404 면 그 타입의 다른 실패를 거둔다', async () => {
      const { result } = setup();
      vi.mocked(ontologyElementApi.updateEntityType).mockRejectedValue(makeAxiosError(503));
      vi.mocked(ontologyElementApi.addProperty).mockRejectedValue(makeAxios404());
      await act(async () => {
        await result.current.updateEntityType(1, { type: '빌딩' });
      });
      expect(result.current.canRetry).toBe(true);
      await act(async () => {
        await result.current.addProperty(1, { name: '층수' } as never);
      });

      expect(result.current.canRetry).toBe(false);
    });
  });
});

// WD-1861: 화면을 떠난 것도 닫힘이 되면서, 늦게 온 응답을 버릴 때 옛 값인 캐시는 낡음 표시를 해 둔다.
describe('useOntologyElementMutations — 다시 불러오는 중 화면 떠나기(WD-1861)', () => {
  /** 충돌 창을 열고 「다시 불러오기」를 눌러 응답을 기다리는 상태로 만든다 */
  async function startReload() {
    const { queryClient, wrapper } = createClient();
    const { result, unmount, rerender } = renderHook(({ id }) => useOntologyElementMutations(id), {
      initialProps: { id: ONTOLOGY_ID },
      wrapper,
    });
    vi.mocked(ontologyElementApi.updateEntityType).mockRejectedValueOnce(makeAxiosError(409, 'EDIT_CONFLICT'));
    await act(async () => {
      await result.current.updateEntityType(1, { type: 'V', expected: { type: '건물' } });
    });
    expect(result.current.editConflict).not.toBeNull();
    const fetched = deferred();
    const get = vi.spyOn(ontologyApi, 'getOntologyById').mockReturnValueOnce(fetched.promise);
    let reloading!: Promise<void>;
    act(() => {
      reloading = result.current.reloadConflict();
    });
    await waitFor(() => expect(get).toHaveBeenCalled());
    /** 응답(또는 실패)을 풀고 다시 불러오기가 끝날 때까지 기다린다 */
    const settle = (release: () => void) =>
      act(async () => {
        release();
        await reloading;
      });
    const succeed = () => settle(() => fetched.resolve({ data: { ...baseSchema(), domain: '서버 값', schemaVersion: 9 } }));
    const fail = () => settle(() => fetched.reject(makeAxiosError(400)));
    const switchOntology = () => rerender({ id: ONTOLOGY_ID + 1 });
    return { queryClient, result, unmount, switchOntology, succeed, fail };
  }

  /** 데이터셋의 매핑·문서 탭처럼, 떠난 뒤에도 같은 스키마를 보고 있는 화면 — 다시 받으면 새 값이 온다 */
  function watchSchema(queryClient: QueryClient) {
    const queryFn = vi.fn(async () => ({ ...baseSchema(), domain: '서버 값', schemaVersion: 9 }));
    const observer = new QueryObserver(queryClient, { queryKey: QUERY_KEY, queryFn, staleTime: Infinity });
    return { queryFn, unsubscribe: observer.subscribe(() => undefined) };
  }

  it.each(['succeed', 'fail'] as const)('화면을 떠나면 응답(%s)을 쓰지 않고 캐시를 낡음으로 표시한다', async (end) => {
    const reload = await startReload();
    // 떠난 뒤 다른 화면이 읽을 목록 캐시 — 옛 이름·지워진 온톨로지가 남지 않게 함께 무효화돼야 한다
    reload.queryClient.setQueryData(['ontologies'], []);
    reload.unmount();
    await reload[end]();

    expect(reload.queryClient.getQueryData<OntologySchema>(QUERY_KEY)?.domain).toBe('화재 안전');
    expect(reload.queryClient.getQueryState(QUERY_KEY)?.isInvalidated).toBe(true);
    expect(reload.queryClient.getQueryState(['ontologies'])?.isInvalidated).toBe(true);
  });

  it('화면을 떠나면 같은 스키마를 띄워 둔 다른 화면은 바로 다시 받는다(리뷰 후속)', async () => {
    const reload = await startReload();
    const { queryFn, unsubscribe } = watchSchema(reload.queryClient);
    reload.unmount();
    await reload.succeed();

    await waitFor(() => expect(reload.queryClient.getQueryData<OntologySchema>(QUERY_KEY)?.domain).toBe('서버 값'));
    expect(queryFn).toHaveBeenCalledTimes(1);
    unsubscribe();
  });

  // 다시 받다 또 실패하면 그사이 다시 연 편집기가 오류 안내로 바뀌어 치던 입력을 잃는다
  it('떠난 뒤 불러오기가 실패하면 낡음 표시만 하고 바로 다시 받지 않는다(리뷰 후속)', async () => {
    const reload = await startReload();
    const { queryFn, unsubscribe } = watchSchema(reload.queryClient);
    reload.unmount();
    await reload.fail();

    expect(reload.queryClient.getQueryState(QUERY_KEY)?.isInvalidated).toBe(true);
    expect(queryFn).not.toHaveBeenCalled();
    unsubscribe();
  });

  it('다른 온톨로지로 옮겨도 앞 온톨로지의 캐시와 목록을 낡음으로 표시한다(리뷰 후속)', async () => {
    const reload = await startReload();
    reload.queryClient.setQueryData(['ontologies'], []);
    reload.switchOntology();
    await reload.succeed();

    expect(reload.queryClient.getQueryState(QUERY_KEY)?.isInvalidated).toBe(true);
    expect(reload.queryClient.getQueryState(['ontologies'])?.isInvalidated).toBe(true);
  });

  // 받은 값을 캐시에 쓴 뒤 화면에 그려지기를 기다리는 틈 — 스키마는 이미 새 값이라 목록만 낡아 있다
  it('받은 값을 캐시에 쓴 직후 떠나면 목록 캐시만 낡음으로 표시한다(리뷰 후속)', async () => {
    const reload = await startReload();
    reload.queryClient.setQueryData(['ontologies'], []);
    const write = reload.queryClient.setQueryData.bind(reload.queryClient);
    vi.spyOn(reload.queryClient, 'setQueryData').mockImplementationOnce((...args) => {
      const written = write(...args);
      reload.unmount();
      return written;
    });
    await reload.succeed();

    expect(reload.queryClient.getQueryData<OntologySchema>(QUERY_KEY)?.domain).toBe('서버 값');
    expect(reload.queryClient.getQueryState(QUERY_KEY)?.isInvalidated).toBe(false);
    expect(reload.queryClient.getQueryState(['ontologies'])?.isInvalidated).toBe(true);
  });

  it('창만 닫으면 캐시를 낡음으로 표시하지 않는다', async () => {
    const reload = await startReload();
    act(() => reload.result.current.dismissConflict());
    await reload.succeed();

    expect(reload.queryClient.getQueryData<OntologySchema>(QUERY_KEY)?.domain).toBe('화재 안전');
    expect(reload.queryClient.getQueryState(QUERY_KEY)?.isInvalidated).toBe(false);
  });
});
