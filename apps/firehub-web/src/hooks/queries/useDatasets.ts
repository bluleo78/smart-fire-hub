import {
  type QueryClient,
  useInfiniteQuery,
  useIsMutating,
  useMutation,
  useMutationState,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { useEffect, useEffectEvent } from 'react';

import { dataImportsApi } from '../../api/dataImports';
import { categoriesApi, type DatasetListParams, datasetsApi } from '../../api/datasets';
import { handleApiError, isClientError, isEditConflict, isGoneError, isNotFoundError } from '../../lib/api-error';
import { savedColumnChanges } from '../../lib/column-edit-base';
import { applyColumnOrder } from '../../lib/column-order';
import { fetchAllPages } from '../../lib/fetch-all-pages';
import type { ColumnMappingEntry, ImportMode,ImportResponse, ImportStartResponse } from '../../types/dataImport';
import type {
  ApiImportRequest,
  CategoryResponse,
  CloneDatasetRequest,
  ColumnEditBase,
  DatasetColumnResponse,
  DatasetDetailResponse,
} from '../../types/dataset';
import { useOnlineStatus } from '../useOnlineStatus';
import { keepPreviousWhenOnlyPageChanged } from './keepPreviousWhenOnlyPageChanged';
import { keepPreviousWithinEntity } from './keepPreviousWithinEntity';
import type { ListSyncOptions } from './listSync';
import { useMyPermissions } from './useMyPermissions';
import { REVIEW_ITEMS_QUERY_KEY } from './useReviewItems';

/**
 * 데이터셋 상세 화면(헤더·각 탭·온톨로지 연결 카드)의 쓰기 진입점을 보일지 정하는 권한 묶음 (WD-139). 화면은 권한 코드를 직접 읽지 않고 이 훅만 쓴다.
 * 데이터셋 목록(추가·삭제)·카테고리 관리(생성·수정·삭제)·홈 퀵 액션도 같은 훅으로 판정한다(WD-144).
 *
 * 조회 권한만 있는 사용자에게 「복제」「수정」「행 추가」 등을 보여 주면 다이얼로그를 다 채운 뒤에야 403 을 받는다.
 * 서버 컨트롤러가 요구하는 권한 코드를 그대로 따라 진입점별로 나눈다 — 정의·메타 변경(dataset:write)과 행 적재·수정(data:import),
 * 행 삭제(data:delete), API 가져오기(파이프라인을 만들므로 pipeline:write)는 서로 다른 권한이라 하나로 뭉치면 일부 사용자가 잘못 막히거나 열린다.
 * 서버에 관리자 우회가 없으므로(ADMIN 역할이 권한을 가짐) 권한 코드만 본다. 권한을 불러오는 동안은 빈 집합이라 모두 false — 버튼이 깜빡이지 않는다.
 * isLoading 은 "권한이 없다"는 안내 문구를 로딩 중에 띄우지 않으려는 화면(매핑 탭·온톨로지 연결 카드)이 쓴다.
 * 최종 판정은 서버이고 여기는 노출 결정용이다.
 */
export function useDatasetPermissions() {
  const { permissions, isLoading } = useMyPermissions();
  return {
    /** 정보 수정·태그·복제·상태 변경·필드 정의·검색 설정·매핑·온톨로지 연결·문서 삭제·오브젝트 업로드 (dataset:write) */
    canWriteDataset: permissions.has('dataset:write'),
    /** 행 추가·행 수정·파일 임포트·SQL 실행·문서 업로드 (data:import) */
    canImportData: permissions.has('data:import'),
    /** 선택 행 삭제 (data:delete) — 데이터셋 자체 삭제(canDeleteDataset)와 다르다 */
    canDeleteData: permissions.has('data:delete'),
    /**
     * 데이터셋 자체 삭제·카테고리 삭제 (dataset:delete — DatasetController·DatasetCategoryController DELETE, WD-144).
     * 행 삭제(canDeleteData, data:delete)와 이름이 비슷하지만 권한 코드가 다르다. 생성·카테고리 생성/수정은 canWriteDataset.
     */
    canDeleteDataset: permissions.has('dataset:delete'),
    /** API 가져오기 — 미리보기·생성 모두 파이프라인 엔드포인트라 pipeline:write */
    canApiImport: permissions.has('pipeline:write'),
    /** 보안 등급 변경 (DatasetSecurityController PUT security-level) */
    canClassify: permissions.has('dataset:classify'),
    /** 허용 목록(접근 부여) 추가·삭제 (DatasetSecurityController access-grants) */
    canGrant: permissions.has('dataset:grant'),
    isLoading,
  };
}


/** 카테고리 목록 조회 — options.refetchInterval 로 관리 화면이 체류 중 주기 재조회를 켠다(WD-1600). */
export function useCategories(options?: ListSyncOptions) {
  return useQuery({
    queryKey: ['categories'],
    queryFn: () => categoriesApi.getCategories().then(r => r.data),
    refetchInterval: options?.refetchInterval,
  });
}

/** 데이터셋 목록 쿼리 키 접두 — 목록 접두 규칙은 useInvalidateListsOnEntryNotFound 참고 */
export const DATASET_LIST_KEY = ['datasets', 'list'] as const;
/** 전체 데이터셋 목록(useAllDatasets) 키 — 캐시를 직접 읽는 곳(파이프라인 검증)도 같은 키를 쓰게 내보낸다 */
export const ALL_DATASETS_QUERY_KEY = [...DATASET_LIST_KEY, 'all'] as const;

/** 데이터셋 목록 조회 조건 중 순서만 바꾸는 키 — 바뀌어도 받는 동안 이전 data 를 유지한다(WD-1186) */
const DATASET_LIST_ORDER_KEYS: readonly (keyof DatasetListParams)[] = ['sortBy', 'sortDir'];

/** 데이터셋 목록 한 페이지 조회 — includeTemp 를 넘기지 않으면 서버 기본(임시 숨김)을 따른다(WD-754). */
export function useDatasets(params: DatasetListParams, options?: ListSyncOptions) {
  return useQuery({
    queryKey: [...DATASET_LIST_KEY, params],
    queryFn: () => datasetsApi.getDatasets(params).then(r => r.data),
    refetchInterval: options?.refetchInterval,
    // WD-982: 쪽만 바뀐 조회는 이전 쪽 data 를 이동 중 유지한다— 페이지네이션·초점이 사라지지 않게
    // WD-1186: 서버 정렬(sortBy·sortDir)은 대상 집합은 그대로 순서만 바꾸므로 정렬만 바뀐 조회도 이전 data 를 유지해 스켈레톤 깜빡임을 막는다
    placeholderData: keepPreviousWhenOnlyPageChanged(params as Record<string, unknown>, {
      ignoreKeys: DATASET_LIST_ORDER_KEYS,
    }),
  });
}

/** 서버가 목록 조회 size 를 100 으로 자르므로(DatasetController) 선택 목록은 이 크기로 페이지를 순회한다. */
const ALL_DATASETS_PAGE_SIZE = 100;

/**
 * 선택 목록(파이프라인 편집기 출력/입력, 트리거 감시 대상 등)용 전체 데이터셋 조회 (#732).
 *
 * 왜: `size: 1000` 으로 한 번에 받으려 해도 서버는 조용히 100 건으로 자르므로
 * 101 번째 이후 데이터셋이 목록에서 빠지고, 그 데이터셋을 이미 참조하는 스텝은 빈 칸으로 보였다.
 * 서버 상한(보호 장치)은 그대로 두고, `fetchAllPages` 로 `totalPages` 만큼 페이지를 순회해 전부 모은다.
 * queryKey 가 'datasets' 로 시작하므로 데이터셋 생성·삭제 시의 기존 무효화에 함께 걸린다.
 *
 * includeTemp: true (WD-754) — 서버 목록은 임시(TEMP) 데이터셋을 기본으로 숨기지만, 파이프라인은 다른 스텝이 만든
 * 임시 결과를 입력으로 읽고 출력이 임시인지도 이 목록으로 판정하므로(StepConfigPanel, WD-224) 지금처럼 전부 받는다.
 */
export function useAllDatasets() {
  return useQuery({
    queryKey: ALL_DATASETS_QUERY_KEY,
    queryFn: () =>
      fetchAllPages(
        (page, size) => datasetsApi.getDatasets({ page, size, includeTemp: true }).then((r) => r.data),
        ALL_DATASETS_PAGE_SIZE,
      ),
  });
}

/**
 * 데이터셋 단건 조회 캐시 키 (WD-759).
 * useDataset 과 AI 화면 컨텍스트의 캐시 이름 조회(useAIChat)가 같은 키를 쓰도록 한곳에 둔다 — 키가 어긋나면 조용히 이름이 빠진다.
 */
export const datasetDetailKey = (id: number) => ['datasets', id] as const;

/** 데이터셋 단건 조회의 키와 조회 함수 — useDataset 과 useColumnSavePending 이 같은 조회를 본다 (WD-1870) */
const datasetDetailQuery = (id: number) => ({
  queryKey: datasetDetailKey(id),
  queryFn: () => datasetsApi.getDatasetById(id).then(r => r.data),
});

export function useDataset(id: number) {
  return useQuery({ ...datasetDetailQuery(id), enabled: !!id });
}

export function useDatasetData(datasetId: number, params: {
  search?: string; size?: number; sortBy?: string; sortDir?: string;
  // Phase 1-2: spatial filter (optional)
  spatialColumn?: string;
  nearbyLon?: number; nearbyLat?: number; nearbyRadius?: number;
  bboxMinLon?: number; bboxMinLat?: number; bboxMaxLon?: number; bboxMaxLat?: number;
}) {
  const { search, size = 50, sortBy, sortDir, spatialColumn, nearbyLon, nearbyLat, nearbyRadius, bboxMinLon, bboxMinLat, bboxMaxLon, bboxMaxLat } = params;
  return useInfiniteQuery({
    queryKey: ['datasets', datasetId, 'data', { search, size, sortBy, sortDir, spatialColumn, nearbyLon, nearbyLat, nearbyRadius, bboxMinLon, bboxMinLat, bboxMaxLon, bboxMaxLat }],
    queryFn: ({ pageParam = 0 }) =>
      datasetsApi.getDatasetData(datasetId, {
        search,
        page: pageParam,
        size,
        sortBy,
        sortDir,
        includeTotalCount: pageParam === 0,
        spatialColumn,
        nearbyLon,
        nearbyLat,
        nearbyRadius,
        bboxMinLon,
        bboxMinLat,
        bboxMaxLon,
        bboxMaxLat,
      }).then(r => r.data),
    initialPageParam: 0,
    getNextPageParam: (lastPage) => {
      if (lastPage.totalPages > 0 && lastPage.page < lastPage.totalPages - 1) {
        return lastPage.page + 1;
      }
      // When totalPages is -1 (not included), check if we got a full page
      if (lastPage.totalPages === -1 && lastPage.rows.length >= (size || 50)) {
        return lastPage.page + 1;
      }
      return undefined;
    },
    enabled: !!datasetId,
  });
}

export function useCreateDataset() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: datasetsApi.createDataset,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['datasets'] }),
  });
}

export function useUpdateDataset(id: number) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (data: Parameters<typeof datasetsApi.updateDataset>[1]) => datasetsApi.updateDataset(id, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['datasets'] });
      queryClient.invalidateQueries({ queryKey: ['datasets', id] });
    },
  });
}

export function useDeleteDataset() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: datasetsApi.deleteDataset,
    // 서버가 그 데이터셋의 AI 검수 대기 항목도 지우므로, 검수 목록 캐시에 지워진 항목이 남지 않게 함께 무효화한다(WD-1819).
    onSuccess: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: ['datasets'] }),
        queryClient.invalidateQueries({ queryKey: [REVIEW_ITEMS_QUERY_KEY] }),
      ]),
  });
}

/**
 * 데이터셋 참조 집계(WD-143) — 삭제 확인 창 내용 안에서 쓰므로 창이 열려 있을 때만 마운트되어 조회한다.
 * gcTime 0: 창이 닫혀 언마운트되면 결과를 버린다 — 다시 열면 새로 조회한다(그 사이 생긴 파이프라인·위젯을 놓치지 않게).
 * retry false: 실패(시간 초과 포함)하면 바로 안내로 넘어간다(재시도 동안 삭제가 막혀 있지 않게).
 */
export function useDatasetReferences(id: number) {
  return useQuery({
    // ['datasets'] 아래에 두지 않는다 — 삭제 성공이 ['datasets'] 를 무효화하면 닫히는 중인 창이 지워진 데이터셋을 다시 조회해 404 안내가 비친다.
    queryKey: ['dataset-references', id],
    queryFn: ({ signal }) => datasetsApi.getReferences(id, signal).then((r) => r.data),
    gcTime: 0,
    retry: false,
  });
}

export function useAddColumn(datasetId: number) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (data: Parameters<typeof datasetsApi.addColumn>[1]) => datasetsApi.addColumn(datasetId, data),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['datasets', datasetId] }),
  });
}

/**
 * 상세 캐시의 값만 고친다 — 저장에 성공한 값을 재조회 전에 화면에 반영할 때 쓴다 (WD-1789, WD-1778, WD-1906).
 * setQueryData 대신 setState 로 데이터만 바꾼다 — setQueryData 는 조회를 성공으로 되돌려, 재조회 실패로 낡은 화면에 남은 사용자에게
 * 같은 실패를 새 실패로 다시 알리고 목록으로 보내려 한다(WD-1174).
 */
function patchCachedDetail(
  queryClient: QueryClient,
  datasetId: number,
  patch: (detail: DatasetDetailResponse) => DatasetDetailResponse,
) {
  const detailQuery = queryClient.getQueryCache().find<DatasetDetailResponse>({ queryKey: datasetDetailKey(datasetId) });
  const detail = detailQuery?.state.data;
  if (detail) detailQuery.setState({ data: patch(detail) });
}

/** 상세 캐시의 필드 목록만 고친다 (WD-1789) */
function patchCachedColumns(
  queryClient: QueryClient,
  datasetId: number,
  patch: (columns: DatasetColumnResponse[]) => DatasetColumnResponse[],
) {
  patchCachedDetail(queryClient, datasetId, (detail) => ({ ...detail, columns: patch(detail.columns) }));
}

/** 필드 수정 저장의 mutation 키 — useColumnSavePending 이 같은 필드의 저장이 진행 중인지 가리는 데 쓴다 (WD-1870) */
const UPDATE_COLUMN_MUTATION_KEY = ['update-column'];

/** useUpdateColumn 의 mutate 변수 */
type UpdateColumnVariables = {
  datasetId: number;
  columnId: number;
  data: Parameters<typeof datasetsApi.updateColumn>[2];
};

/** 저장 mutation 의 변수가 그 필드의 것인가 */
function isSaveOf(
  variables: unknown,
  datasetId: number,
  columnId: number | undefined,
): variables is UpdateColumnVariables {
  const target = variables as UpdateColumnVariables | undefined;
  return target?.datasetId === datasetId && target.columnId === columnId;
}

/**
 * 이 필드의 수정 저장과 그 뒤 상세 재조회가 아직 끝나지 않았는지 (WD-1870).
 * 재조회가 성공하기 전에는 캐시에 먼저 반영하지 않는 칸(타입·인덱스·NULL 허용 등)이 옛 값이라, 그때 연 창이 앞 저장을 되돌릴 수 있다.
 * 기다리는지는 창이 아니라 상세 캐시의 필드(awaitingRefetch)에서 읽는다 — 다른 창을 거쳐 새로 만든 창도, 재조회가 실패한 뒤에 연 창도 같이 잠긴다.
 * reload 는 재조회가 한 번에 성공하지 못해 창이 까닭을 알려야 할 때의 상태이고, 아니면 null 이다.
 */
export function useColumnSavePending(datasetId: number, columnId: number | undefined) {
  const saving =
    useIsMutating({
      mutationKey: UPDATE_COLUMN_MUTATION_KEY,
      predicate: (mutation) => isSaveOf(mutation.state.variables, datasetId, columnId),
    }) > 0;
  // enabled: false — 상태만 구독한다. 창이 조회를 새로 일으키지 않는다
  const { data, isError, error, fetchStatus, refetch } = useQuery({ ...datasetDetailQuery(datasetId), enabled: false });
  const awaitingRefetch = data?.columns.find((column) => column.id === columnId)?.awaitingRefetch !== undefined;

  const isOnline = useOnlineStatus();
  let reload: 'offline' | 'loading' | 'gone' | 'failed' | null = null;
  if (awaitingRefetch && !saving) {
    // 온라인인데 멈춘 것(탭 숨김)은 곧 이어지므로 알리지 않는다
    if (fetchStatus === 'paused') reload = isOnline ? null : 'offline';
    // 앞선 실패가 있으면 다시 받는 동안에도 isError 가 남는다 — 실패로 알리지 않고 받는 중으로 가른다
    else if (isError) reload = fetchStatus === 'fetching' ? 'loading' : isGoneError(error) ? 'gone' : 'failed';
  }
  return { pending: saving || awaitingRefetch, reload, refetch };
}

/**
 * 이 필드에 보낸 내 저장이 끝날 때마다 그 저장이 바꾼 칸을 알린다 (WD-1953) — 설명 칸·「필드 수정」 창이 편집 기준을 올려, 다른 쪽에서 보낸
 * 내 저장을 남의 변경으로 보지 않게 한다. 필드 값의 변화로 알지 않는 까닭: 재조회가 빠르면 저장한 값이 한 번도 그려지지 않은 채
 * 그 뒤 남이 바꾼 값으로 바로 바뀌어, 둘을 가를 수 없다.
 */
export function useOnColumnSaved(
  datasetId: number,
  columnId: number | undefined,
  onSaved: (changes: Partial<ColumnEditBase>) => void,
) {
  const queryClient = useQueryClient();
  const onSavedEvent = useEffectEvent(onSaved);
  useEffect(
    () =>
      queryClient.getMutationCache().subscribe((event) => {
        if (event.type !== 'updated' || event.action.type !== 'success') return;
        const { mutationKey } = event.mutation.options;
        const variables = event.mutation.state.variables;
        if (mutationKey?.[0] !== UPDATE_COLUMN_MUTATION_KEY[0] || !isSaveOf(variables, datasetId, columnId)) return;
        onSavedEvent(savedColumnChanges(variables.data));
      }),
    [queryClient, datasetId, columnId],
  );
}

// 데이터셋 id 와 필드 id 는 훅 인자가 아니라 mutate 변수로 받는다 — 진행 중 저장의 옵션(onSuccess)은 다시 렌더될 때마다
// 바뀌어, 훅 인자로 받으면 고친 값이 다른 곳에 반영된다. 데이터셋: 저장 중에 뒤로 가기 등으로 다른 데이터셋 상세로 옮겨도
// 화면이 그대로 살아 있다 (WD-1803). 필드: 「필드 수정」 창이 mutation 변수를 보고 같은 필드의 저장이 진행 중인지 가린다 (WD-1870)
export function useUpdateColumn() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: UPDATE_COLUMN_MUTATION_KEY,
    mutationFn: ({ datasetId, columnId, data }: UpdateColumnVariables) =>
      datasetsApi.updateColumn(datasetId, columnId, data),
    onSuccess: (_res, { datasetId, columnId, data }) => {
      // 저장한 설명·표시명은 재조회를 기다리지 않고 상세 캐시에 먼저 반영한다 — 재조회 전·실패 뒤에 다시 연 칸·창이 옛 값을
      // 담아 방금 저장한 값을 덮어쓰지 않게 (WD-1789, 표시명은 WD-1870). 타입·PK 등 다른 속성은 서버가 바꿔 저장할 수 있어
      // 재조회에 맡기고, 그때까지 이 필드가 옛 값을 담고 있다고 표시해 수정 창을 잠근다(useColumnSavePending).
      // expected 는 고친 값이 아니라 비교 기준이라 뺀다 — 넣으면 설명만 고친 저장에도 수정 창이 잠긴다 (WD-1953)
      const { description, displayName, ...others } = { ...data, expected: undefined };
      // 보내지 않은 값(undefined)은 서버도 바꾸지 않으므로 캐시에도 덮지 않는다
      const saved = {
        ...(description !== undefined && { description }),
        ...(displayName !== undefined && { displayName }),
      };
      const hasStaleFields = Object.values(others).some((value) => value !== undefined);
      if (hasStaleFields || Object.keys(saved).length > 0) {
        patchCachedColumns(queryClient, datasetId, (columns) =>
          columns.map((column) => {
            if (column.id !== columnId) return column;
            // 앞 저장의 재조회도 아직이면 설명만 저장했어도 그 위에 쌓는다 — 옛 설명이 편집 기준으로 남지 않게 (WD-1953)
            const awaitingRefetch =
              hasStaleFields || column.awaitingRefetch
                ? { ...column.awaitingRefetch, ...savedColumnChanges(data) }
                : undefined;
            return { ...column, ...saved, awaitingRefetch };
          }),
        );
      }
      queryClient.invalidateQueries({ queryKey: ['datasets', datasetId] });
    },
  });
}

/** 필드 순서 저장 mutation 키의 접두 — 뒤에 datasetId 가 붙는다. usePendingColumnOrder 가 저장 중인 순서를 찾는 데 쓴다 (WD-1816) */
const REORDER_COLUMNS_MUTATION_KEY = 'reorder-columns';

/**
 * 그 데이터셋에서 저장 중인 필드 순서(id) — 없으면 null (WD-1816).
 * useMutation 의 isPending 은 그 화면이 언마운트되면 사라지므로, 탭을 옮겼다 와도 남는 mutation 캐시에서 읽는다.
 * datasetId 는 필터가 아니라 렌더 중에 거른다 — useMutationState 는 필터가 바뀌어도 캐시에 다음 변화가 있을 때까지
 * 옛 결과를 돌려주므로, 필터에 넣으면 다른 데이터셋으로 옮긴 직후의 표가 앞 데이터셋의 저장 때문에 잠긴다.
 */
export function usePendingColumnOrder(datasetId: number): number[] | null {
  const pending = useMutationState({
    filters: { mutationKey: [REORDER_COLUMNS_MUTATION_KEY], status: 'pending' },
    select: (mutation) => ({
      datasetId: mutation.options.mutationKey?.[1] as number,
      order: mutation.state.variables as number[],
    }),
  });
  return pending.find((item) => item.datasetId === datasetId)?.order ?? null;
}

export function useReorderColumns(datasetId: number) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: [REORDER_COLUMNS_MUTATION_KEY, datasetId],
    mutationFn: (columnIds: number[]) => datasetsApi.reorderColumns(datasetId, columnIds),
    onSuccess: (_res, columnIds) => {
      // 바꾼 순서도 재조회를 기다리지 않고 상세 캐시에 먼저 반영한다 — 재조회 전·실패 뒤에 설명을 저장하면 표가 옛 순서로
      // 돌아가고, 거기서 다시 옮기면 방금 저장한 순서를 덮어쓴다 (WD-1789)
      patchCachedColumns(queryClient, datasetId, (columns) => applyColumnOrder(columns, columnIds));
    },
    // 알림은 화면이 아니라 훅에 둔다 — 탭을 떠난 사이 실패해도 알리고, 재조회를 기다리지 않고 먼저 띄운다 (WD-1816)
    onError: (error) => handleApiError(error, '필드 순서 변경에 실패했습니다.'),
    // 서버가 거절해도 목록을 다시 받는다 — 옛 목록으로는 다음 순서 요청도 거절된다.
    // 서버 장애·응답 없음이면 받지 않는다 — 재조회도 실패하기 쉽고, 그러면 상세 화면이 목록으로 떠난다(WD-1174). (WD-1816)
    // 다만 응답만 잃고 저장은 됐을 수 있어(504·시간 초과) 낡음 표시는 남긴다 — 화면에 다시 들어오면 저장된 순서를 받는다(열 순서를 따로 든 데이터 탭 조회도).
    // 표시만 하므로 머문 화면은 옛 순서 그대로이고, 거기서 다시 옮기면 보이는 순서가 저장된다. (WD-1816 리뷰 후속)
    onSettled: (_res, error) => {
      if (error && !isClientError(error)) {
        return queryClient.invalidateQueries({ queryKey: datasetDetailKey(datasetId), refetchType: 'none' });
      }
      void queryClient.invalidateQueries({ queryKey: datasetDetailKey(datasetId) });
      // 필드 목록이 든 상세만 돌려주어 그때까지 pending(잠금)으로 남긴다 — 느린 통계·데이터 조회까지 기다리지 않는다.
      // cancelRefetch: false 면 위에서 시작한 상세 조회에 합류해 요청이 늘지 않는다.
      return queryClient.refetchQueries({ queryKey: datasetDetailKey(datasetId), exact: true, type: 'active' }, { cancelRefetch: false });
    },
  });
}

export function useDeleteDataRows(datasetId: number) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (rowIds: number[]) => datasetsApi.deleteDataRows(datasetId, rowIds).then(r => r.data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['datasets', datasetId, 'data'] });
      queryClient.invalidateQueries({ queryKey: ['datasets', datasetId] });
    },
  });
}

export function useColumnStats(datasetId: number, enabled = true) {
  return useQuery({
    queryKey: ['datasets', datasetId, 'stats'],
    queryFn: () => datasetsApi.getDatasetStats(datasetId).then(r => r.data),
    enabled: !!datasetId && enabled,
    staleTime: 5 * 60 * 1000,
  });
}

export function useDeleteColumn(datasetId: number) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (columnId: number) => datasetsApi.deleteColumn(datasetId, columnId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['datasets', datasetId] });
    },
  });
}

/** 가져오기 이력 기본 페이지 크기(WD-535) — 서버 기본값과 같은 20. 화면의 기본값은 여기 한 곳에서 정한다. */
export const IMPORTS_PAGE_SIZE = 20;

/**
 * 가져오기 이력 한 페이지 조회(최신 순 — WD-535).
 * 쿼리 키는 `['datasets', datasetId, 'imports', ...]` 로 시작해 임포트 완료 시의 무효화(useImportDialog)가 모든 페이지에 그대로 닿는다.
 * 'page' 표지를 넣어 단건 조회 키(`[..., 'imports', importId]`)와 겹치지 않게 한다.
 * 같은 데이터셋의 다음 페이지를 불러오는 동안 이전 페이지를 유지해 목록이 비었다 다시 차는 깜빡임을 막는다.
 */
export function useImports(datasetId: number, page = 0, size = IMPORTS_PAGE_SIZE) {
  return useQuery({
    queryKey: ['datasets', datasetId, 'imports', 'page', page, size],
    queryFn: () => dataImportsApi.getImports(datasetId, page, size).then(r => r.data),
    enabled: !!datasetId,
    // 같은 데이터셋 안에서 페이지를 넘길 때만 이전 페이지를 유지한다 — 다른 데이터셋으로 옮겨 가면 비워 둬야
    // 새 응답이 오기 전 B 화면(이력 탭·임포트 다이얼로그)에 A 의 이력이 보이지 않는다(WD-535).
    placeholderData: keepPreviousWithinEntity(datasetId),
    refetchInterval: (query) => {
      const data = query.state.data;
      const hasPending = data?.content.some((i: ImportResponse) => i.status === 'PENDING' || i.status === 'PROCESSING');
      return hasPending ? 3000 : false;
    },
  });
}

export function useImport(datasetId: number, importId: number) {
  return useQuery({
    queryKey: ['datasets', datasetId, 'imports', importId],
    queryFn: () => dataImportsApi.getImportById(datasetId, importId).then(r => r.data),
    enabled: !!datasetId && !!importId,
  });
}

export function useUploadFile(datasetId: number) {
  const queryClient = useQueryClient();
  // sheetName: 엑셀에서 가져올 시트(WD-253) — 미지정이면 서버가 첫 번째 보이는 시트를 쓴다
  return useMutation<
    ImportStartResponse,
    unknown,
    { file: File; mappings?: ColumnMappingEntry[]; importMode?: ImportMode; sheetName?: string | null }
  >({
    mutationFn: ({ file, mappings, importMode, sheetName }) =>
      dataImportsApi.uploadFile(datasetId, file, mappings, importMode, sheetName).then(r => r.data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['datasets', datasetId, 'imports'] });
      queryClient.invalidateQueries({ queryKey: ['datasets', datasetId] });
    },
  });
}

/** 임포트 미리보기 — sheetName 을 주면 그 시트를, 없으면 서버 기본(첫 번째 보이는 시트)을 읽는다 (WD-253) */
export function usePreviewImport(datasetId: number) {
  return useMutation({
    mutationFn: ({ file, sheetName }: { file: File; sheetName?: string | null }) =>
      dataImportsApi.previewImport(datasetId, file, sheetName).then(r => r.data),
  });
}

/** 임포트 사전 검증 — 미리보기에서 고른 시트(sheetName)를 그대로 검사한다 (WD-253) */
export function useValidateImport(datasetId: number) {
  return useMutation({
    mutationFn: ({ file, mappings, sheetName }: { file: File; mappings: ColumnMappingEntry[]; sheetName?: string | null }) =>
      dataImportsApi.validateImport(datasetId, file, mappings, sheetName).then(r => r.data),
  });
}

export function useCreateCategory() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: categoriesApi.createCategory,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['categories'] }),
  });
}

/**
 * 카테고리 수정. id 를 변수로 받는다 — 저장이 도는 사이 다른 카테고리의 수정 창을 열어도 보낸 행을 고치게 (WD-1953).
 */
export function useUpdateCategory() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, data }: { id: number; data: Parameters<typeof categoriesApi.updateCategory>[1] }) =>
      categoriesApi.updateCategory(id, data),
    onSuccess: (_res, { id, data }) => {
      // 저장한 값을 재조회 전에 목록 캐시에 반영한다 — 바로 다시 연 창이 옛 값을 expected 로 보내 내 저장과 충돌하지 않게 (WD-1953).
      // setQueryData 대신 setState 를 쓰는 이유는 patchCachedDetail 과 같다
      const listQuery = queryClient.getQueryCache().find<CategoryResponse[]>({ queryKey: ['categories'], exact: true });
      const list = listQuery?.state.data;
      if (list) {
        listQuery.setState({
          data: list.map((c) =>
            c.id === id ? { ...c, name: data.name, description: data.description ?? null } : c,
          ),
        });
      }
      // 재조회를 기다리지 않는다 — 캐시가 이미 새 값이라 창을 바로 닫는다
      void queryClient.invalidateQueries({ queryKey: ['categories'] });
    },
  });
}

export function useDeleteCategory() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: categoriesApi.deleteCategory,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['categories'] }),
  });
}

/** 즐겨찾기 추가·해제 — 원하는 상태(favorite)를 보내고, 응답의 favorited 가 실제 결과다(WD-388). */
export function useSetFavorite() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, favorite }: { id: number; favorite: boolean }) =>
      datasetsApi.setFavorite(id, favorite).then(r => r.data),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['datasets'] }),
  });
}

export function useUpdateStatus(id: number) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (data: Parameters<typeof datasetsApi.updateStatus>[1]) => datasetsApi.updateStatus(id, data),
    onSuccess: (_res, { status, note }) => {
      // 저장한 상태·노트는 재조회를 기다리지 않고 상세 캐시에 먼저 반영한다 — 재조회 전에 다시 연 「상태 변경」 창이 옛 값으로
      // 채워지지 않게. 서버는 보낸 값을 그대로 저장하므로 응답 본문 대신 보낸 값을 쓴다 (WD-1906)
      patchCachedDetail(queryClient, id, (detail) => ({
        ...detail,
        // 요청 타입은 string 이지만 여기 오는 값은 「상태 변경」 창이 고른 세 상태뿐이다
        status: status as DatasetDetailResponse['status'],
        statusNote: note ?? null,
      }));
      queryClient.invalidateQueries({ queryKey: ['datasets'] });
      queryClient.invalidateQueries({ queryKey: ['datasets', id] });
    },
    // 다른 곳에서 바뀐 상태(409)면 다시 읽는다 — Promise 를 돌려주지 않아, 호출부는 재조회를 기다리지 않고 바로 안내한다.
    // 목록의 상태 배지도 낡았으므로 함께 낡음으로 만든다 (WD-1914)
    onError: (error) => {
      if (isEditConflict(error)) void queryClient.invalidateQueries({ queryKey: ['datasets'] });
    },
  });
}

/** 태그 이름이 같은지 — 대소문자는 구분하지 않는다. "Test"와 "test"는 동일 태그로 취급 (#671) */
export const isSameTag = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** 상세 캐시의 태그 목록만 고친다 — 다시 읽기 전에(또는 다시 읽기가 실패해도) 칩·추천·중복 검사가 바뀐 태그를 알게 한다 (WD-1778) */
function patchCachedTags(queryClient: QueryClient, datasetId: number, patch: (tags: string[]) => string[]) {
  patchCachedDetail(queryClient, datasetId, (detail) => ({ ...detail, tags: patch(detail.tags ?? []) }));
}

/** 태그가 바뀐 뒤 다시 읽을 것 — 상세·목록과, 추천이 쓰는 전체 태그 목록 (WD-1778) */
function invalidateTagQueries(queryClient: QueryClient) {
  queryClient.invalidateQueries({ queryKey: ['datasets'] });
  queryClient.invalidateQueries({ queryKey: ['tags'] });
}

const addTagMutationKey = (datasetId: number) => ['add-tag', datasetId] as const;

/**
 * 부르는 순간 그 태그가 이미 붙어 있거나 추가 중인지 답하는 함수를 돌려준다 (WD-1778).
 * 왜: 제거 토스트의 「되돌리기」는 토스트가 뜬 때의 값을 붙들고, 화면이 다른 데이터셋으로 바뀐 뒤에도 눌린다 — 렌더 값 대신 캐시를 읽는다.
 */
export function useIsTagTakenNow(datasetId: number) {
  const queryClient = useQueryClient();
  return (tag: string) => {
    const attached = queryClient.getQueryData<DatasetDetailResponse>(datasetDetailKey(datasetId))?.tags ?? [];
    const adding = queryClient
      .getMutationCache()
      .findAll({ mutationKey: addTagMutationKey(datasetId), status: 'pending' })
      .map((mutation) => mutation.state.variables as string);
    return [...attached, ...adding].some((t) => isSameTag(t, tag));
  };
}

export function useAddTag(datasetId: number) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: addTagMutationKey(datasetId),
    mutationFn: (tagName: string) => datasetsApi.addTag(datasetId, tagName),
    onSuccess: (_res, tagName) => {
      // 추천에 남아 있으면 다시 눌러 중복 오류가 난다 (WD-1778)
      patchCachedTags(queryClient, datasetId, (tags) => (tags.some((t) => isSameTag(t, tagName)) ? tags : [...tags, tagName]));
      invalidateTagQueries(queryClient);
    },
  });
}

export function useRemoveTag(datasetId: number) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (tagName: string) => datasetsApi.removeTag(datasetId, tagName),
    // 칩에 남아 있으면 같은 태그를 다시 넣을 때 「이미 추가된 태그입니다」로 막힌다 (WD-1778)
    onSuccess: (_res, tagName) => patchCachedTags(queryClient, datasetId, (tags) => tags.filter((t) => !isSameTag(t, tagName))),
    // 실패해도 다시 읽는다 — 다른 탭에서 이미 지운 태그(404, WD-242)가 화면에 계속 남지 않게
    onSettled: () => invalidateTagQueries(queryClient),
  });
}

export function useTags() {
  return useQuery({
    queryKey: ['tags'],
    queryFn: () => datasetsApi.getAllTags().then(r => r.data),
  });
}

// Phase 1: SQL Query hooks
export function useExecuteQuery(datasetId: number) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ sql, maxRows }: { sql: string; maxRows?: number }) =>
      datasetsApi.executeQuery(datasetId, sql, maxRows).then(r => r.data),
    onSuccess: (data) => {
      // Always invalidate query history (all queries are logged)
      queryClient.invalidateQueries({ queryKey: ['datasets', datasetId, 'queries'] });
      if (data.queryType !== 'SELECT') {
        queryClient.invalidateQueries({ queryKey: ['datasets', datasetId, 'data'] });
        queryClient.invalidateQueries({ queryKey: ['datasets', datasetId] });
      }
    },
  });
}

export function useQueryHistory(datasetId: number, page = 0, size = 20) {
  return useQuery({
    queryKey: ['datasets', datasetId, 'queries', { page, size }],
    queryFn: () => datasetsApi.getQueryHistory(datasetId, page, size).then(r => r.data),
    enabled: !!datasetId,
  });
}

// Phase 2: Manual Row Entry hooks
export function useAddRow(datasetId: number) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (data: Record<string, unknown>) =>
      datasetsApi.addRow(datasetId, data).then(r => r.data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['datasets', datasetId, 'data'] });
      queryClient.invalidateQueries({ queryKey: ['datasets', datasetId] });
    },
  });
}

export function useUpdateRow(datasetId: number) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ rowId, data }: { rowId: number; data: Record<string, unknown> }) =>
      datasetsApi.updateRow(datasetId, rowId, data).then(r => r.data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['datasets', datasetId, 'data'] });
      queryClient.invalidateQueries({ queryKey: ['datasets', datasetId] });
    },
    // 404 는 다른 곳에서 이미 지운 행(또는 데이터셋)이다 — 다시 읽지 않으면 그 행이 표에 남아 같은 404 를 되풀이한다 (WD-1996).
    // 접두 일치라 행·통계·상세가 함께 다시 읽힌다. 안내는 창이 띄우므로 Promise 를 돌려주지 않아 재조회를 기다리지 않게 한다.
    onError: (error) => {
      if (isNotFoundError(error)) void queryClient.invalidateQueries({ queryKey: ['datasets', datasetId] });
    },
  });
}

// Phase 3: API Import hook
export function useCreateApiImport(datasetId: number) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (data: ApiImportRequest) => datasetsApi.createApiImport(datasetId, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['datasets', datasetId] });
      queryClient.invalidateQueries({ queryKey: ['pipelines'] });
    },
  });
}

// Phase 3: Clone Dataset hook
export function useCloneDataset() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ datasetId, data }: { datasetId: number; data: CloneDatasetRequest }) =>
      datasetsApi.cloneDataset(datasetId, data).then(r => r.data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['datasets'] });
    },
  });
}
