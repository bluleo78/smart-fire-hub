import { type QueryClient, queryOptions, skipToken, useInfiniteQuery, useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';

import { analyticsApi } from '../../api/analytics';
import { isNotFoundError } from '../../lib/api-error';
import { fetchAllPages } from '../../lib/fetch-all-pages';
import { isValidId } from '../../lib/route-id';
import { hasVisibleText } from '../../lib/text-rules';
import type {
  AddWidgetRequest,
  AnalyticsAdminKind,
  AnalyticsQueryRequest,
  CreateChartRequest,
  CreateDashboardRequest,
  CreateSavedQueryRequest,
  Dashboard,
  DashboardListItem,
  UpdateChartRequest,
  UpdateDashboardRequest,
  UpdateSavedQueryRequest,
  UpdateWidgetRequest,
} from '../../types/analytics';
import { keepPreviousWhenOnlyPageChanged } from './keepPreviousWhenOnlyPageChanged';
import { shouldPauseListPolling } from './listSync';
import { useMyPermissions } from './useMyPermissions';

// ============================================================
// Phase 1: Saved Queries
// ============================================================

/** 저장 쿼리 목록 쿼리 키 접두 — 목록 접두 규칙은 useInvalidateListsOnEntryNotFound 참고 */
export const SAVED_QUERY_LIST_KEY = ['analytics', 'queries', 'list'] as const;

/** 저장 쿼리 목록 화면이 체류 중 다른 세션의 생성·삭제를 반영하도록 다시 불러오는 주기(ms) (WD-1602). */
export const SAVED_QUERY_LIST_POLL_MS = 60_000;

/**
 * 저장 쿼리 목록 조회.
 *
 * options.refetchInterval(ms) 을 주면 그 주기로 목록을 다시 불러온다 — 목록 화면에 오래 머무는 동안
 * 다른 세션의 생성·삭제가 반영되게 하려는 것(WD-1602). 주지 않으면 폴링하지 않아 다른 호출처는 그대로다.
 * 옵션은 조회 결과를 바꾸지 않으므로 쿼리 키에 넣지 않는다(키가 같아야 SAVED_QUERY_LIST_KEY 무효화가 계속 걸린다).
 */
export function useSavedQueries(
  params: {
    search?: string;
    folder?: string;
    sharedOnly?: boolean;
    mineOnly?: boolean;
    page?: number;
    size?: number;
  },
  options?: { refetchInterval?: number },
) {
  return useQuery({
    queryKey: [...SAVED_QUERY_LIST_KEY, params],
    queryFn: () => analyticsApi.listQueries(params).then((r) => r.data),
    refetchInterval: options?.refetchInterval,
    // WD-982: 쪽만 바뀐 조회는 이전 쪽 data 를 이동 중 유지한다— 페이지네이션·초점이 사라지지 않게
    placeholderData: keepPreviousWhenOnlyPageChanged(params),
  });
}

/** 서버가 저장 쿼리·대시보드 목록 size 를 100 으로 자르므로(SavedQueryController·AnalyticsDashboardController) 이 크기로 순회한다. */
const ANALYTICS_LIST_MAX_SIZE = 100;

/**
 * 선택 목록(차트 빌더의 저장 쿼리 드롭다운)용 전체 저장 쿼리 조회 (#737).
 *
 * 왜: `size: 100` 첫 페이지만 쓰면 101번째 이후 쿼리가 드롭다운에서 조용히 빠지고,
 * 그 쿼리를 쓰는 기존 차트를 열면 쿼리 칸이 빈 칸으로 보인다. 전 페이지를 순회해 모은다.
 * queryKey 가 ['analytics', 'queries'] 로 시작하므로 저장 쿼리 생성·수정·삭제 무효화에 함께 걸린다.
 */
export function useAllSavedQueries() {
  return useQuery({
    queryKey: [...SAVED_QUERY_LIST_KEY, 'all'],
    queryFn: () =>
      fetchAllPages(
        (page, size) => analyticsApi.listQueries({ page, size }).then((r) => r.data),
        ANALYTICS_LIST_MAX_SIZE,
      ),
  });
}

/**
 * 저장 쿼리 단건 조회. id 가 없으면(null·undefined — 새 쿼리·잘못된 주소 id) 조회하지 않는다(WD-661).
 * `id!` + enabled 조건에 기대지 않고 skipToken 으로 끈다 — 없는 id 로는 조회 함수가 아예 만들어지지 않는다.
 */
export function useSavedQuery(id: number | null | undefined) {
  return useQuery({
    // 양의 정수가 아니면(0·NaN 포함) 조회하지 않고 키도 null 로 맞춘다(WD-667)
    queryKey: ['analytics', 'queries', isValidId(id) ? id : null],
    queryFn: isValidId(id) ? () => analyticsApi.getQuery(id).then((r) => r.data) : skipToken,
  });
}

export function useCreateSavedQuery() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (data: CreateSavedQueryRequest) =>
      analyticsApi.createQuery(data).then((r) => r.data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['analytics', 'queries'] });
      queryClient.invalidateQueries({ queryKey: ['analytics', 'folders'] });
    },
  });
}

export function useUpdateSavedQuery() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, data }: { id: number; data: UpdateSavedQueryRequest }) =>
      analyticsApi.updateQuery(id, data).then((r) => r.data),
    onSuccess: (updated, { id }) => {
      // 저장 응답을 상세 캐시에 먼저 넣는다 — 뒤따르는 재조회가 실패해도 편집기는 남으므로(WD-1233), 화면·저장 폼이
      // 저장 전 옛 이름·설명을 읽어 다음 저장에서 방금 바꾼 메타데이터를 되돌리지 않게 한다.
      queryClient.setQueryData(['analytics', 'queries', id], updated);
      queryClient.invalidateQueries({ queryKey: ['analytics', 'queries'] });
      queryClient.invalidateQueries({ queryKey: ['analytics', 'queries', id] });
      queryClient.invalidateQueries({ queryKey: ['analytics', 'folders'] });
    },
  });
}

export function useDeleteSavedQuery() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: number) => analyticsApi.deleteQuery(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['analytics', 'queries'] });
      // (WD-86) 쿼리를 지우면 DB CASCADE 로 그 쿼리의 차트와 차트를 쓰는 대시보드 위젯도 사라진다 — 목록·대시보드 캐시도 갱신한다.
      queryClient.invalidateQueries({ queryKey: ['analytics', 'charts'] });
      queryClient.invalidateQueries({ queryKey: ['analytics', 'dashboards'] });
    },
  });
}

export function useCloneSavedQuery() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: number) => analyticsApi.cloneQuery(id).then((r) => r.data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['analytics', 'queries'] });
    },
  });
}

export function useExecuteAnalyticsQuery() {
  return useMutation({
    mutationFn: (data: AnalyticsQueryRequest) =>
      analyticsApi.executeAdhoc(data).then((r) => r.data),
  });
}

/** 저장 쿼리 실행 mutation 변수 — signal 은 호출부가 대체된 실행을 취소하려 넘기는 선택 값이다 (WD-1244). */
export interface ExecuteSavedQueryVars {
  id: number;
  signal?: AbortSignal;
  /** 서버 취소용 실행 키 (WD-1245) */
  runKey?: string;
}

export function useExecuteSavedQuery() {
  return useMutation({
    mutationFn: ({ id, signal, runKey }: ExecuteSavedQueryVars) =>
      analyticsApi.executeSavedQuery(id, signal, runKey).then((r) => r.data),
  });
}

/**
 * 스키마 정보 쿼리 옵션 — useSchemaInfo 와 `queryClient.fetchQuery`(데이터셋 화면 바로가기)가
 * 같은 키·함수·staleTime 을 공유하도록 한 곳에 둔다.
 */
export const schemaInfoQueryOptions = queryOptions({
  queryKey: ['analytics', 'schema'],
  queryFn: () => analyticsApi.getSchema().then((r) => r.data),
  staleTime: 10 * 60 * 1000,
});

export function useSchemaInfo() {
  return useQuery(schemaInfoQueryOptions);
}

/**
 * 저장 쿼리 폴더 목록. 쿼리 목록 페이지는 현재 탭 범위(sharedOnly/mineOnly)를 넘겨 그 탭에 있는 쿼리의 폴더만 받는다(WD-328).
 * queryKey 에 params 를 넣어 탭마다 캐시를 나누고, ['analytics', 'folders'] 접두사는 유지해 저장·삭제 무효화에 함께 걸린다.
 */
export function useQueryFolders(params: { sharedOnly?: boolean; mineOnly?: boolean } = {}) {
  return useQuery({
    queryKey: ['analytics', 'folders', params],
    queryFn: () => analyticsApi.getFolders(params).then((r) => r.data),
    staleTime: 5 * 60 * 1000,
    // WD-889: 빈/공백 폴더는 Radix SelectItem value="" 예외를 던져 폴더 Select 를 그리는 페이지 전체가 에러 바운더리로 무너진다.
    // 옛 서버·캐시가 빈 폴더를 돌려줘도 모든 소비처가 걸러진 목록을 받도록 여기서 한 번 거른다.
    select: (folders) => folders.filter(hasFolder),
  });
}

/**
 * 폴더 값이 실제 이름을 가졌는지 — 빈 문자열·공백만 있는 옛 폴더(WD-889)에 Cf(폭 없는 문자)만 있는
 * 옛 폴더도 함께(WD-1103) 「폴더 없음」으로 본다. 서버 `TextRules.HAS_TEXT` 와 같은 판정이라 `trim()`
 * 은 U+200B 를 남겨 400 을 냈다. 판정 원본은 `src/lib/text-rules.ts` `hasVisibleText`.
 * 폴더 목록 거르기와 쿼리 화면(목록 폴더 칸·편집기 뱃지·저장 폼)이 같은 기준을 쓰게 한 곳에 둔다.
 */
export function hasFolder(folder: string | null | undefined): folder is string {
  return typeof folder === 'string' && hasVisibleText(folder);
}

// ============================================================
// Phase 2: Charts
// ============================================================

/** 차트 목록 쿼리 키 접두 — 목록 접두 규칙은 useInvalidateListsOnEntryNotFound 참고 */
export const CHART_LIST_KEY = ['analytics', 'charts', 'list'] as const;

/** 차트 목록 화면이 다른 세션의 생성·삭제를 반영하려고 목록을 다시 부르는 주기(ms) — WD-1603 */
export const CHART_LIST_POLL_MS = 60_000;

/**
 * 차트 목록 조회.
 *
 * options.refetchInterval(ms) 을 주면 그 주기로 목록을 다시 불러온다 — 차트 목록 화면처럼 오래 열어 두는 곳이
 * 다른 세션의 생성·삭제를 반영하게 하려는 것(WD-1603). 주지 않으면 폴링하지 않아 다른 호출처는 그대로다.
 * 옵션은 조회 결과를 바꾸지 않으므로 쿼리 키에 넣지 않는다(키가 같아야 CHART_LIST_KEY 무효화가 계속 걸린다).
 */
export function useCharts(
  params: {
    search?: string;
    savedQueryId?: number;
    sharedOnly?: boolean;
    mineOnly?: boolean;
    page?: number;
    size?: number;
  },
  options?: { refetchInterval?: number | false },
) {
  return useQuery({
    queryKey: [...CHART_LIST_KEY, params],
    queryFn: () => analyticsApi.listCharts(params).then((r) => r.data),
    refetchInterval: options?.refetchInterval,
    // WD-982: 쪽만 바뀐 조회는 이전 쪽 data 를 이동 중 유지한다— 페이지네이션·초점이 사라지지 않게
    placeholderData: keepPreviousWhenOnlyPageChanged(params),
  });
}

/**
 * 차트 목록 무한스크롤 조회 (#537) — 페이지 기반 누적 fetch.
 * "차트 추가" 다이얼로그 등 전체 차트가 20개(기본 size)를 초과할 수 있는 화면에서,
 * 검색 없이도 "더 보기"로 나머지 차트에 접근할 수 있도록 useCharts(단일 페이지)와 별도로 제공한다.
 */
export function useChartsInfinite(params: {
  search?: string;
  savedQueryId?: number;
  sharedOnly?: boolean;
  size?: number;
}) {
  return useInfiniteQuery({
    queryKey: [...CHART_LIST_KEY, 'infinite', params],
    queryFn: ({ pageParam }) =>
      analyticsApi.listCharts({ ...params, page: pageParam }).then((r) => r.data),
    initialPageParam: 0,
    getNextPageParam: (lastPage) =>
      lastPage.page < lastPage.totalPages - 1 ? lastPage.page + 1 : undefined,
  });
}

/** 차트 단건 조회. id 가 없으면(null·undefined — 새 차트·잘못된 주소 id) skipToken 으로 조회하지 않는다(WD-661). */
export function useChart(id: number | null | undefined) {
  return useQuery({
    // 양의 정수가 아니면(0·NaN 포함) 조회하지 않는다(WD-667)
    queryKey: ['analytics', 'charts', isValidId(id) ? id : null],
    queryFn: isValidId(id) ? () => analyticsApi.getChart(id).then((r) => r.data) : skipToken,
  });
}

/**
 * 차트 데이터 쿼리의 키·조회 함수 — useChartData 와 useDashboardExportAllowed 가 같은 캐시 항목을 봐야 하므로 한 곳에 둔다.
 * 키가 어긋나면 enabled: false 관찰자가 늘 undefined 를 받아 내보내기 판정이 조용히 "전부 허용"이 된다.
 */
function chartDataQuery(id: number | null | undefined) {
  // queryOptions 로 감싸야 삼항식의 skipToken 이 일반 symbol 로 넓어지지 않고 조회 옵션 타입으로 추론된다
  return queryOptions({
    queryKey: ['analytics', 'charts', isValidId(id) ? id : null, 'data'],
    // id 가 양의 정수가 아니면 skipToken — undefined·0·NaN 으로 조회 함수를 만들지 않는다(WD-661·WD-667)
    queryFn: isValidId(id) ? () => analyticsApi.getChartData(id).then((r) => r.data) : skipToken,
  });
}

export function useChartData(id: number | null | undefined, options?: {
  refetchInterval?: number;
  enabled?: boolean;
}) {
  // 위젯들이 동시에 재조회하지 않도록 주기에 ±10% 지터를 준다. 지터는 마운트당 한 번만 정한다(#778):
  // 과거엔 렌더마다 Math.random() 으로 다른 주기를 계산해, TanStack 이 "주기가 바뀌었다"고 보고
  // 컴포넌트가 다시 렌더될 때마다 타이머를 처음부터 재시작했다. 주기보다 자주 렌더되면 자동 새로고침이 영영 발화하지 않는다.
  const [jitterFactor] = useState(() => 1 + (Math.random() - 0.5) * 0.2);
  return useQuery({
    ...chartDataQuery(id),
    // id 없음은 chartDataQuery 의 skipToken 이 끈다 — enabled 는 호출부의 지연 로딩 조건만 맡는다
    enabled: options?.enabled !== false,
    refetchInterval: options?.refetchInterval
      ? Math.round(options.refetchInterval * jitterFactor)
      : undefined,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: false,
  });
}

/**
 * 대시보드 위젯들의 내보내기 가능 여부(S4) — 위젯 카드(useChartData)가 이미 받은 데이터를 캐시에서 관찰만 한다.
 * enabled: false 라 이 훅은 요청을 보내지 않는다(위젯의 지연 로딩·자동 새로고침 주기를 건드리지 않게).
 * 로드된 위젯 중 하나라도 denied 이거나 exportAllowed !== true 면 false. 아직 로드되지 않은 위젯은 화면·인쇄에 데이터가
 * 없으므로 판정에서 뺀다 — 넣으면 화면 밖 위젯이 있는 긴 대시보드에서 허용 사용자도 PDF 를 못 쓴다.
 */
export function useDashboardExportAllowed(chartIds: number[]): boolean {
  const uniqueIds = [...new Set(chartIds)];
  return useQueries({
    queries: uniqueIds.map((id) => ({ ...chartDataQuery(id), enabled: false })),
    combine: (results) =>
      results.every((r) => r.data === undefined || (r.data.denied !== true && r.data.exportAllowed === true)),
  });
}

/**
 * 화면 표시 데이터(AI 표 위젯)의 SQL 내보내기 가능 여부(S4) — 서버가 판정만 한다(실행·감사 없음).
 * 응답 전·실패·SQL 없음은 호출부가 숨김으로 다룬다(fail-closed). 같은 SQL 은 60초 동안 다시 묻지 않는다.
 */
export function useExportCheck(sql: string | undefined) {
  return useQuery({
    queryKey: ['analytics', 'export-check', sql],
    queryFn: () => analyticsApi.exportCheck(sql!).then((r) => r.data),
    enabled: Boolean(sql),
    staleTime: 60_000,
    retry: false,
  });
}

export function useCreateChart() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (data: CreateChartRequest) =>
      analyticsApi.createChart(data).then((r) => r.data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['analytics', 'charts'] });
    },
  });
}

export function useUpdateChart() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, data }: { id: number; data: UpdateChartRequest }) =>
      analyticsApi.updateChart(id, data).then((r) => r.data),
    onSuccess: (updated, { id }) => {
      // 저장 응답을 상세 캐시에 먼저 넣는다 — 재조회가 실패해도 편집기가 남으므로(WD-1233) 옛 메타데이터로 다시 저장해 되돌리지 않게.
      queryClient.setQueryData(['analytics', 'charts', id], updated);
      queryClient.invalidateQueries({ queryKey: ['analytics', 'charts'] });
      queryClient.invalidateQueries({ queryKey: ['analytics', 'charts', id] });
    },
  });
}

export function useDeleteChart() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: number) => analyticsApi.deleteChart(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['analytics', 'charts'] });
      // (WD-86) 차트를 지우면 DB CASCADE 로 그 차트를 쓰는 대시보드 위젯도 사라진다 — 대시보드 캐시도 갱신한다.
      queryClient.invalidateQueries({ queryKey: ['analytics', 'dashboards'] });
    },
  });
}

/**
 * 삭제 영향 범위(WD-86) — 삭제 확인 창 내용 안에서 쓰므로 창이 열려 있을 때만 마운트되어 조회한다.
 * gcTime 0: 창이 닫혀 언마운트되면 결과를 버린다 — 다시 열면 새로 조회한다(그 사이 생긴 차트·위젯을 놓치지 않게).
 * retry false: 실패(시간 초과 포함)하면 바로 안내로 넘어간다(재시도 동안 삭제가 막혀 있지 않게).
 */
export function useDeleteImpact(kind: 'query' | 'chart', id: number, options?: { admin?: boolean }) {
  // admin: 워크스페이스 관리자 삭제(WD-199) — 작성자 경로는 소유자 관문(404)이라 관리자 전용 경로로 조회한다
  const admin = options?.admin ?? false;
  return useQuery({
    queryKey: ['analytics', 'delete-impact', admin ? 'admin' : 'owner', kind, id],
    queryFn: ({ signal }) =>
      (admin ? analyticsApi.getAdminDeleteImpact(kind, id, signal) : analyticsApi.getDeleteImpact(kind, id, signal)).then(
        (r) => r.data,
      ),
    gcTime: 0,
    retry: false,
  });
}

// ============================================================
// Phase 3: Dashboards
// ============================================================

/** 대시보드 목록 쿼리 키 접두 — 목록 접두 규칙은 useInvalidateListsOnEntryNotFound 참고 */
export const DASHBOARD_LIST_KEY = ['analytics', 'dashboards', 'list'] as const;

/**
 * 「대시보드에 추가」 전체 목록 쿼리 키 — useAllDashboards 와 seedDashboardInListCache 가 같은 키를 쓰도록 한곳에 둔다.
 * 문자열을 따로 적으면 한쪽만 바뀔 때 씨앗이 조용히 다른 캐시에 들어간다.
 */
export const ALL_DASHBOARDS_KEY = [...DASHBOARD_LIST_KEY, 'all'] as const;

/** 대시보드 목록 화면의 주기 재조회 간격(60초) — 홈 HOME_POLL_MS·데이터셋 목록과 같다(WD-1604). */
export const DASHBOARD_LIST_POLL_MS = 60_000;

/**
 * 대시보드 목록 조회.
 *
 * options.refetchInterval(ms) 을 주면 그 주기로 목록을 다시 불러온다 — 홈·대시보드 목록처럼 오래 열어 두는 화면이
 * 다른 세션의 생성·삭제를 반영하게 하려는 것(WD-1599, WD-1604). 주지 않으면 폴링하지 않아 다른 화면은 그대로다.
 * options.pauseOnError 면 화면이 오류 행을 보이는 실패(보이는 행 없음 — hasVisibleRows, 화면의 오류 행 가리개와 같은 기준)와
 * 403(다시 해도 같다)인 동안 주기 재조회를 멈춘다 — 사용자가 아무것도 하지 않는데 1분마다 같은 실패를 되풀이해
 * 오류 행·「다시 시도」 초점이 흔들리지 않게(WD-1604). 「다시 시도」로 성공하면 주기가 다시 돈다.
 * 보이는 행이 있는 일시 실패(5xx·끊김)면 주기를 이어 간다 — 연결이 돌아오면 누르지 않아도 스스로 최신 목록으로 돌아오게(WD-1604 리뷰 후속).
 * 옵션은 조회 결과를 바꾸지 않으므로 쿼리 키에 넣지 않는다(키가 같아야 DASHBOARD_LIST_KEY 무효화가 계속 걸린다).
 */
export function useDashboards(
  params: {
    search?: string;
    sharedOnly?: boolean;
    mineOnly?: boolean;
    page?: number;
    size?: number;
  },
  options?: { refetchInterval?: number; pauseOnError?: boolean },
) {
  const interval = options?.refetchInterval;
  return useQuery({
    queryKey: [...DASHBOARD_LIST_KEY, params],
    queryFn: () => analyticsApi.listDashboards(params).then((r) => r.data),
    // 멈춤 판정은 react-query 가 조회마다 다시 부르는 함수형 주기로 한다(기준은 위 JSDoc)
    refetchInterval: options?.pauseOnError
      ? (query) => (shouldPauseListPolling(query.state) ? false : interval)
      : interval,
    // WD-982: 쪽만 바뀐 조회는 이전 쪽 data 를 이동 중 유지한다— 페이지네이션·초점이 사라지지 않게
    placeholderData: keepPreviousWhenOnlyPageChanged(params),
  });
}

/**
 * 선택 목록(차트 빌더의 "대시보드에 추가" 다이얼로그)용 전체 대시보드 조회 (#737).
 *
 * 왜: `size: 100` 첫 페이지만 쓰면 101번째 이후 대시보드가 조용히 빠져 고를 수 없다. 전 페이지를 순회해 모은다.
 * queryKey 가 ['analytics', 'dashboards'] 로 시작하므로 대시보드 생성·수정·삭제 무효화에 함께 걸린다.
 */
export function useAllDashboards() {
  return useQuery({
    queryKey: ALL_DASHBOARDS_KEY,
    queryFn: () =>
      fetchAllPages(
        (page, size) => analyticsApi.listDashboards({ page, size }).then((r) => r.data),
        ANALYTICS_LIST_MAX_SIZE,
      ),
  });
}

/**
 * 방금 만든 대시보드를 「대시보드에 추가」 목록 캐시 맨 앞에 씨앗으로 넣는다(WD-1106 ③).
 *
 * 왜: 만들기(POST)는 성공했는데 목록 재조회가 실패하면 만든 결과가 캐시에 없어
 * 대화상자가 오류 화면으로 바뀌고 선택까지 잃는다 — 만든 순간 씨앗을 넣어
 * 부분 실패에서도 목록·선택이 그대로 남게 한다.
 * 같은 id 가 이미 있으면(재조회가 먼저 반영된 경우) 아무것도 하지 않는다 — 항목이 두 번 보이지 않게.
 */
export function seedDashboardInListCache(queryClient: QueryClient, created: Dashboard): void {
  const prev = queryClient.getQueryData<DashboardListItem[]>(ALL_DASHBOARDS_KEY) ?? [];
  if (prev.some((d) => d.id === created.id)) return;
  const item: DashboardListItem = {
    id: created.id,
    name: created.name,
    description: created.description,
    isShared: created.isShared,
    autoRefreshSeconds: created.autoRefreshSeconds,
    // 새 대시보드는 위젯이 없지만, 만든 응답의 위젯 수를 실어 목록 계약(widgetCount)을 지킨다.
    // 응답에 widgets 가 없어도(방어) 던지지 않고 0 으로 둔다 — 씨앗은 보조 수단이라 만들기 흐름을 깨면 안 된다
    widgetCount: created.widgets?.length ?? 0,
    createdByName: created.createdByName,
    createdBy: created.createdBy,
    createdAt: created.createdAt,
    updatedAt: created.updatedAt,
  };
  queryClient.setQueryData<DashboardListItem[]>(ALL_DASHBOARDS_KEY, [item, ...prev]);
}

/**
 * 대시보드 단건 조회 캐시 키 (WD-759).
 * useDashboard 와 AI 화면 컨텍스트의 캐시 이름 조회(useAIChat)가 같은 키를 쓰도록 한곳에 둔다 — 키가 어긋나면 조용히 이름이 빠진다.
 * 조회하지 않는 잘못된 id 는 useDashboard 가 null 로 넘긴다.
 */
export const dashboardDetailKey = (id: number | null) => ['analytics', 'dashboards', id] as const;

/**
 * 대시보드 단건 조회 쿼리 옵션 — useDashboard(화면 조회)와 차트 추가 대화상자의 fetchQuery(추가 직전 재조회)가
 * 같은 키·조회 함수를 쓰도록 한곳에 둔다. 키가 어긋나면 둘이 같은 캐시 항목을 못 나눠 읽는다.
 * 유효 id 만 받는다 — 잘못된 id 를 걸러내는 게이트는 호출부가 맡는다(useDashboard 는 isValidId,
 * 추가 대화상자는 선택이 확정된 targetId). fetchQuery({...opts, staleTime: 0}) 에 스프레드로 넘겨야 하므로
 * 반환형에 skipToken 유니온을 넣지 않는다.
 */
export function dashboardDetailQueryOptions(id: number) {
  return {
    queryKey: dashboardDetailKey(id),
    queryFn: () => analyticsApi.getDashboard(id).then((r) => r.data),
  };
}

/** 대시보드 단건 조회. id 가 없으면(null·undefined — 잘못된 주소 id) skipToken 으로 조회하지 않는다(WD-661). */
export function useDashboard(id: number | null | undefined) {
  return useQuery({
    // 양의 정수가 아니면(0·NaN 포함) 조회하지 않는다(WD-667) — 게이트는 이 훅이 맡는다
    queryKey: dashboardDetailKey(isValidId(id) ? id : null),
    queryFn: isValidId(id) ? dashboardDetailQueryOptions(id).queryFn : skipToken,
  });
}

/**
 * 대시보드 공유 영향 개수(WD-325) — 설정 창이 열려 있을 때만(id 가 있을 때) 조회한다.
 * 창을 열 때마다 새로 센다(gcTime 0) — 그 사이 차트를 공개·비공개로 바꿨을 수 있다.
 */
export function useDashboardShareImpact(id: number | null | undefined) {
  return useQuery({
    queryKey: ['analytics', 'dashboards', isValidId(id) ? id : null, 'share-impact'],
    // 창이 닫혀 있으면(id 없음)·id 가 양의 정수가 아니면 skipToken 으로 조회하지 않는다(WD-661·WD-667)
    queryFn: isValidId(id)
      ? ({ signal }) => analyticsApi.getDashboardShareImpact(id, signal).then((r) => r.data)
      : skipToken,
    gcTime: 0,
    retry: false,
  });
}

export function useCreateDashboard() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (data: CreateDashboardRequest) =>
      analyticsApi.createDashboard(data).then((r) => r.data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['analytics', 'dashboards'] });
    },
  });
}

export function useUpdateDashboard() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, data }: { id: number; data: UpdateDashboardRequest }) =>
      analyticsApi.updateDashboard(id, data).then((r) => r.data),
    onSuccess: (_, { id }) => {
      queryClient.invalidateQueries({ queryKey: ['analytics', 'dashboards'] });
      queryClient.invalidateQueries({ queryKey: ['analytics', 'dashboards', id] });
    },
  });
}

export function useDeleteDashboard() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: number) => analyticsApi.deleteDashboard(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['analytics', 'dashboards'] });
    },
  });
}

/**
 * 위젯 추가. 대시보드를 방금 만들어 id 를 훅 생성 시점에 모르는 경우(WD-1076)를 위해
 * mutate 변수의 dashboardId 가 인자보다 우선한다.
 */
export function useAddWidget(dashboardId?: number) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ dashboardId: targetId, ...data }: AddWidgetRequest & { dashboardId?: number }) =>
      analyticsApi.addWidget(targetId ?? dashboardId!, data).then((r) => r.data),
    onSuccess: (_result, vars) => {
      queryClient.invalidateQueries({
        queryKey: ['analytics', 'dashboards', vars.dashboardId ?? dashboardId],
      });
      // 목록 캐시의 widgetCount 가 추가 전 값으로 남지 않게 목록도 비운다
      queryClient.invalidateQueries({ queryKey: DASHBOARD_LIST_KEY });
    },
    // WD-367: 다른 곳에서 지운 차트(404)면 차트 고르기 무한 스크롤 목록만 다시 읽어 그 차트를 뺀다
    // (['analytics','charts'] 전체면 위젯마다 차트 데이터 쿼리까지 다시 돈다).
    onError: (error) => {
      if (isNotFoundError(error)) {
        queryClient.invalidateQueries({ queryKey: [...CHART_LIST_KEY, 'infinite'] });
      }
    },
  });
}

export function useUpdateWidget(dashboardId: number) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ widgetId, data }: { widgetId: number; data: UpdateWidgetRequest }) =>
      analyticsApi.updateWidget(dashboardId, widgetId, data).then((r) => r.data),
    onSuccess: (_, { widgetId, data }) => {
      // expected 는 충돌 비교용 요청 값이라 캐시의 위젯에 섞지 않는다(WD-2001)
      const geometry = { ...data };
      delete geometry.expected;
      // 저장한 좌표를 상세 캐시에 바로 적는다(WD-1956) — 재조회가 오기 전(또는 실패해도) 화면이 저장 전 좌표로 되돌아가지 않는다.
      // setQueryData 대신 setState 로 데이터만 바꾼다 — setQueryData 는 재조회에 실패해 있던 상세를 방금 받은 것처럼 바꾼다(WD-1174).
      const detailQuery = queryClient.getQueryCache().find<Dashboard>({ queryKey: dashboardDetailKey(dashboardId) });
      const detail = detailQuery?.state.data;
      if (detail) {
        detailQuery.setState({
          data: { ...detail, widgets: detail.widgets.map((w) => (w.id === widgetId ? { ...w, ...geometry } : w)) },
        });
      }
      queryClient.invalidateQueries({ queryKey: dashboardDetailKey(dashboardId) });
    },
  });
}

export function useRemoveWidget(dashboardId: number) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (widgetId: number) => analyticsApi.removeWidget(dashboardId, widgetId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['analytics', 'dashboards', dashboardId] });
    },
  });
}

// ============================================================
// 워크스페이스 분석 자산 관리(analytics:admin, WD-199)
// ============================================================

/**
 * 워크스페이스 전체 분석 자산을 보고 공유 해제·삭제할 수 있는가 (WD-199, analytics:admin).
 * 이 권한으로도 남의 비공개 자산 열람·편집·실행은 할 수 없다(서버가 막는다) — 화면은 「워크스페이스 전체」 보기 노출에만 쓴다.
 */
export function useCanAdminAnalytics() {
  const { permissions, isLoading } = useMyPermissions();
  return { canAdmin: permissions.has('analytics:admin'), isLoading };
}

/** 워크스페이스 전체 자산 목록 (WD-199) — 「워크스페이스 전체」 보기에서만 마운트되어 조회한다. */
export function useWorkspaceAnalyticsItems(kind: AnalyticsAdminKind) {
  return useQuery({
    queryKey: ['analytics', 'admin', kind],
    queryFn: () => analyticsApi.getWorkspaceItems(kind).then((r) => r.data),
  });
}

/**
 * 관리자 공유 해제·삭제 (WD-199). 성공하면 분석 목록 전체(['analytics'])를 무효화한다 — 관리자 본인 자산도 「내 ○○」·「공유됨」에
 * 함께 보이고, 쿼리·차트 삭제는 CASCADE 로 다른 종류(차트·대시보드 위젯)까지 바꾸기 때문이다.
 */
export function useAdminUnshareAnalyticsItem(kind: AnalyticsAdminKind) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: number) => analyticsApi.adminUnshare(kind, id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['analytics'] });
    },
  });
}

/** 관리자 삭제 (WD-199) — 무효화 범위는 공유 해제와 같다. */
export function useAdminDeleteAnalyticsItem(kind: AnalyticsAdminKind) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: number) => analyticsApi.adminDelete(kind, id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['analytics'] });
    },
  });
}
