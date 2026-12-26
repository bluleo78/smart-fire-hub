import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';

import { ontologyApi } from '@/api/ontology';
import { useMyPermissions } from '@/hooks/queries/useMyPermissions';
import { useAuth } from '@/hooks/useAuth';
import { handleApiError } from '@/lib/api-error';
import type { CreateOntologyRequest, OntologyStatus } from '@/types/ontology';

import { noteGraphRequest } from './graphRequestMemory';

/**
 * 지식 모델(온톨로지) 편집 권한 — 서버 OntologyController·OntologyElementController 가 판정하는 `ontology:write` 와
 * 같은 기준이다(WD-128). 예전에는 역할 이름(isAdmin)으로만 판정해, 역할에 이 권한을 줘도 화면에서는 편집할 수 없었다.
 * ADMIN 은 AdminOrPermissionRoute 와 같게 권한 목록과 상관없이 허용한다. 최종 판정은 서버 — 여기는 노출 결정용.
 */
export function useCanWriteOntology(): boolean {
  const { isAdmin } = useAuth();
  const { permissions } = useMyPermissions();
  return isAdmin || permissions.has('ontology:write');
}

/**
 * 한 온톨로지의 인스턴스 그래프. 스코프는 서버가 잡는다(근거는 OntologyService.getGraph 참고).
 *
 * ontologyId 가 없으면 조회 자체를 하지 않는다(enabled) — 고를 온톨로지가 없으면 물어보지도 않는다.
 * 쿼리 키에 id 를 넣는 것이 필수다: 키가 고정이면 온톨로지를 바꿔도 이전 온톨로지의 캐시가 그대로
 * 재사용돼(react-query structural sharing) 화면이 조용히 옛 그래프를 보여준다.
 *
 * staleTime 기본은 형제 훅들과 같은 5분 — 전역 기본값(30초)을 쓰면 온톨로지를 왕복할 때마다 수 MB
 * 페이로드를 배경 재조회한다. 이 응답이 셋 중 가장 크므로 오히려 더 길어야 할 자리다.
 * 다만 그래프 탐색 화면(OntologyPage)은 WD-1691 로 options.staleTime 0 을 넘겨, 재진입·온톨로지 왕복 때
 * 캐시를 먼저 보이면서 다시 받게 한다(낡은 그래프를 믿고 보지 않게). 창 포커스 재조회는 전역 기본(lib/query-client.ts)이 이미 꺼 두어
 * 수 MB 를 포커스마다 다시 받지 않는다. 옵션은 응답 내용을 바꾸지 않으므로 쿼리 키에 넣지 않는다.
 */
export type OntologyGraphOptions = { staleTime?: number };

/**
 * 그래프 캐시 키(WD-1691) — id 를 빼면 모든 온톨로지 그래프를 덮는 접두사다(승인 뒤 무효화 등).
 * 키 모양이 한 곳에서 정해져야 무효화가 조용히 빗나가지 않는다.
 */
export const ontologyGraphKey = (ontologyId?: number | null) =>
  ontologyId === undefined ? (['ontology', 'graph'] as const) : (['ontology', 'graph', ontologyId] as const);

/**
 * WD-129: 요소별 데이터셋 매핑 사용처 캐시 키의 접두사. ['ontology', id] 아래에 두지 않는다 — 그 키는 스키마 캐시라
 * useOntologyElement 의 commitMutation 이 그 모양(OntologySchema)을 전제로 읽고 쓴다.
 * 조회 훅은 useOntologyElement 에 있지만 접두사는 여기 둔다 — 레이아웃에 실리는 AI 챗(invalidationMap)이 이 문자열 하나 때문에
 * 온톨로지 편집 모듈 전체를 함께 불러오지 않게 한다(WD-1770).
 */
export const MAPPING_USAGE_QUERY_PREFIX = 'ontology-mapping-usage';

export const useOntologyGraph = (ontologyId: number | null | undefined, options?: OntologyGraphOptions) =>
  useQuery({
    // id 가 없을 때도(조회 안 함) 접두사 키가 되지 않게 null 로 둔다
    queryKey: ontologyGraphKey(ontologyId ?? null),
    queryFn: async ({ client }) => {
      // 반영이 끝난 뒤에 출발한 요청인지 가리려고 출발한 시각을 남긴다(WD-1834).
      const requestedAt = Date.now();
      const { data } = await ontologyApi.getGraph(ontologyId as number);
      noteGraphRequest(client, ontologyId as number, requestedAt);
      return data;
    },
    enabled: ontologyId != null,
    staleTime: options?.staleTime ?? 5 * 60 * 1000,
    // 읽기 제한(403 GRAPH_READ_RESTRICTED, WD-28)은 다시 물어도 같은 답이다 — 전역 기본이 403 을 재시도하지 않는다(WD-126).
  });

/**
 * 지식 모델 화면이 다른 세션의 변경을 반영하는 폴링 주기 (WD-1601).
 * 체류 중 60초 안팎으로 목록·스키마를 다시 읽는다.
 */
export const ONTOLOGY_POLL_MS = 60_000;

/**
 * 목록·스키마 훅의 선택 동기화 옵션 (WD-1601).
 * 다른 세션의 변경을 보여야 하는 화면(OntologyPage)만 넘긴다 — 주지 않으면 기존 동작(폴링 없음,
 * staleTime 5분)이 그대로다. 옵션은 응답 내용을 바꾸지 않으므로 쿼리 키에 넣지 않는다
 * (넣으면 기존 invalidateQueries 가 걸리지 않거나 캐시가 갈라진다).
 */
export type OntologySyncOptions = {
  /** 이 주기(ms)마다 다시 조회. false/미지정이면 폴링 없음. */
  refetchInterval?: number | false;
  /** 'always' 면 staleTime 안이어도 마운트(메뉴 재진입)마다 다시 조회. 미지정이면 TanStack 기본. */
  refetchOnMount?: boolean | 'always';
  /** 창이 다시 포커스를 받을 때 다시 조회할지(WD-1715). 'always' 면 staleTime 안이어도 조회. 미지정이면 TanStack 기본(켜짐, staleTime 안이면 건너뜀). */
  refetchOnWindowFocus?: boolean | 'always';
};

/**
 * 온톨로지 목록. status 미지정이면 서버 기본값(active만) — 바인딩 후보 용도다.
 * 관리 다이얼로그는 'all'을 넘겨 draft·archived까지 본다.
 * 쿼리 키에 status를 넣어 후보 목록과 관리 목록의 캐시가 서로를 덮지 않게 한다.
 */
export function useOntologyList(status?: OntologyStatus | 'all', options?: OntologySyncOptions) {
  return useQuery({
    queryKey: ['ontologies', status ?? 'active'],
    queryFn: () => ontologyApi.listOntologies(status).then((r) => r.data),
    staleTime: 5 * 60 * 1000,
    refetchInterval: options?.refetchInterval,
    refetchOnMount: options?.refetchOnMount,
    refetchOnWindowFocus: options?.refetchOnWindowFocus,
  });
}

/** id 스코프 스키마. 표 데이터셋·다중 온톨로지는 id=1 고정이 아니므로 반드시 by-id로 읽는다. */
export function useOntologyById(
  ontologyId: number | null | undefined,
  options?: OntologySyncOptions,
) {
  return useQuery({
    queryKey: ['ontology', ontologyId],
    queryFn: () => ontologyApi.getOntologyById(ontologyId as number).then((r) => r.data),
    enabled: ontologyId != null,
    staleTime: 5 * 60 * 1000,
    // enabled 가 false(id 없음)면 폴링도 요청을 내지 않는다.
    refetchInterval: options?.refetchInterval,
    refetchOnMount: options?.refetchOnMount,
    refetchOnWindowFocus: options?.refetchOnWindowFocus,
  });
}

/** 신규 온톨로지 생성. 목록 전체를 무효화한다(status별 캐시가 여러 개라 prefix로 턴다). */
export function useCreateOntology() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (req: CreateOntologyRequest) => ontologyApi.createOntology(req).then((r) => r.data),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['ontologies'] }),
  });
}

/**
 * 상태 전이(활성화/복귀/은퇴) 공용 실행기 — OntologyStatusBanner(배너)와 OntologyManageDialog(관리
 * 테이블)가 공유한다. 성공 문구는 맥락마다 다르므로(배너는 도메인명 없이 "지식 모델이 활성화되었습니다",
 * 관리 다이얼로그는 도메인명을 포함) 호출부가 그대로 넘긴다.
 *
 * 전용 PATCH를 쓰므로 호출부가 대상 스키마를 미리 조회하지 않아도 된다 — 관리 테이블이 행마다
 * useOntologyById로 N회 조회하던 것이 이 때문에 사라졌다.
 * 무효화는 목록(['ontologies'])만 하면 된다: 상태는 OntologySummary에만 있고 ['ontology', id]가 담는
 * OntologySchema에는 없다. 스키마도 변하지 않으므로 by-id 캐시를 털 이유가 없다.
 */
export function useOntologyStatusTransition() {
  const queryClient = useQueryClient();
  const mutation = useMutation({
    mutationFn: ({ id, status }: { id: number; status: OntologyStatus }) =>
      ontologyApi.updateOntologyStatus(id, status),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['ontologies'] }),
  });
  const transition = async (params: {
    id: number;
    status: OntologyStatus;
    successMessage: string;
    failureMessage: string;
  }) => {
    try {
      await mutation.mutateAsync({ id: params.id, status: params.status });
      toast.success(params.successMessage);
    } catch (error) {
      handleApiError(error, params.failureMessage);
    }
  };
  return { transition, isPending: mutation.isPending };
}

/**
 * 온톨로지 삭제 뮤테이션 키(WD-1715) — 그래프 탐색 화면이 「이 세션에서 지운 지식 모델」을 가려
 * 다른 세션의 삭제 안내 배너를 띄우지 않게 useMutationState 로 찾는다.
 */
export const DELETE_ONTOLOGY_MUTATION_KEY = ['ontology', 'delete'] as const;

/** 삭제. 성공 시 목록 무효화 + 삭제된 온톨로지의 개별 캐시를 제거한다. */
export function useDeleteOntology() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: DELETE_ONTOLOGY_MUTATION_KEY,
    mutationFn: (id: number) => ontologyApi.deleteOntology(id),
    onSuccess: (_data, id) => {
      queryClient.invalidateQueries({ queryKey: ['ontologies'] });
      queryClient.removeQueries({ queryKey: ['ontology', id] });
      // 그래프 캐시는 ['ontology', 'graph', id] 라 위 접두사에 걸리지 않는다 — 따로 지우지 않으면
      // 삭제된 온톨로지의 수 MB 그래프가 gcTime 까지 메모리에 남는다.
      queryClient.removeQueries({ queryKey: ontologyGraphKey(id) });
    },
  });
}
