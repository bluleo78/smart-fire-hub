import { Database, FilterX, History, Hourglass, Loader2, Plus, Star } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';

import { useWindowedRows, VIRTUALIZE_THRESHOLD } from '@/hooks/useWindowedRows';

import { PageHeading } from '../../components/PageHeading';
import { Button } from '../../components/ui/button';
import { ExportBlockedTooltip } from '../../components/ui/ExportBlockedTooltip';
import { SearchInput } from '../../components/ui/search-input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../../components/ui/select';
import { SimplePagination } from '../../components/ui/simple-pagination';
import {
  SortableHeader,
  type SortDirection,
  Table,
  TableHead,
  TableHeader,
  TableRow,
} from '../../components/ui/table';
import { TableEmptyRow, TableErrorRow } from '../../components/ui/table-empty';
import { TableSkeletonRows } from '../../components/ui/table-skeleton';
import { LIST_SYNC_INTERVAL_MS } from '../../hooks/queries/listSync';
import {
  useCategories,
  useDatasetPermissions,
  useDatasets,
  useDeleteDataset,
  useSetFavorite,
} from '../../hooks/queries/useDatasets';
import { useSecurityLevels } from '../../hooks/queries/useSecurityLevels';
import { useLastPageInfo } from '../../hooks/useLastPageInfo';
import { hasVisibleRows, useListRetryFocus } from '../../hooks/useListRetryFocus';
import { offlineListMessage, useOfflinePaused } from '../../hooks/useOnlineStatus';
import { useRecentDatasets } from '../../hooks/useRecentDatasets';
import { handleApiError, isForbiddenError, listLoadErrorProps } from '../../lib/api-error';
import {
  formatRelativeTime,
  STORAGE_TYPE_OPTIONS,
} from '../../lib/formatters';
import { getPageAfterDelete, parseNonNegativeInt } from '../../lib/pagination';
import { iGa } from '../../lib/utils';
import type { CategoryResponse, DatasetResponse } from '../../types/dataset';
import { DatasetCategoryChips } from './components/DatasetCategoryChips';
import { DatasetListRow, type DatasetListRowProps } from './components/DatasetListRow';
import { DatasetPreviewSheet } from './components/DatasetPreviewSheet';
import { DatasetTypeModal, type DatasetTypeSelection } from './components/DatasetTypeModal';
import { ExportDialog } from './components/ExportDialog';
import { WindowSpacerRow } from './components/WindowSpacerRow';
import { DATASET_SEARCH_DEBOUNCE_MS } from './dataset-list-search';

type SortKey = 'name' | 'createdAt';

/** 출처 필터가 골라져 있을 때 「임시 데이터셋 보기」를 비활성으로 두는 이유(WD-754·WD-776) */
const ORIGIN_FILTER_HINT = '출처 필터를 고르면 그 출처의 데이터셋만 보여 이 옵션은 쓰이지 않습니다';

/** 카테고리 응답 전 빈 목록 — 매 렌더 새 배열이 되지 않게 모듈 상수로 둔다. */
const EMPTY_CATEGORIES: CategoryResponse[] = [];

/**
 * 목록 필터의 URL 키(검색어 q 제외) — 「조건에 맞는 데이터셋이 없습니다」 판정과 「필터 초기화」가 함께 쓴다 (WD-879).
 * 정렬(sort/order)은 서버 조회 조건이지만 필터 초기화의 대상은 아니므로 넣지 않는다(WD-1186).
 * 페이지 크기(size)·임시 보기(showTemp)는 보기 설정이라 넣지 않는다.
 */
const DATASET_FILTER_PARAM_KEYS = ['categoryId', 'storageType', 'originType', 'status', 'securityLevel', 'favorite'] as const;

/** 정렬 키 파싱 — 잘못된 값(손으로 고친 주소)은 정렬 없음(null). 렌더 값과 toggleSort 가 같은 규칙을 쓴다. */
function parseSortKey(raw: string | null): SortKey | null {
  return raw === 'name' || raw === 'createdAt' ? raw : null;
}

/** 분류 id 파싱 — 주소 값이 없으면 undefined(전체). 눌림 표시와 토글이 같은 비교(숫자)를 쓰게 한다(?categoryId=03 도 3). */
function parseCategoryId(raw: string | null): number | undefined {
  return raw ? Number(raw) : undefined;
}

/** 정렬 방향 파싱 — 잘못된 값은 none */
function parseSortOrder(raw: string | null): SortDirection {
  return raw === 'asc' || raw === 'desc' ? raw : 'none';
}

/**
 * 데이터셋 행 목록(WD-1415) — 행이 30개를 넘으면 스크롤 화면 근처 행만 그리고 위아래·사이를 빈 줄로 채운다.
 * 가상화 상태(보이는 범위·스크롤 중 여부)가 바뀌면 이 컴포넌트만 다시 그려지고, 이미 그린 행은 memo 로 건너뛴다.
 */
function DatasetRowsWindow({
  datasets,
  tbody,
  pinnedIds,
  canDelete,
  onOpen,
  onToggleFavorite,
  onPreview,
  onProfile,
  onExport,
  onDelete,
}: {
  datasets: DatasetResponse[];
  tbody: HTMLTableSectionElement | null;
  /** 시트를 연 행 — 화면 밖이어도 그려 둔다 */
  pinnedIds: readonly number[];
  canDelete: boolean;
  onOpen: DatasetListRowProps['onOpen'];
  onToggleFavorite: DatasetListRowProps['onToggleFavorite'];
  onPreview: DatasetListRowProps['onPreview'];
  onProfile: DatasetListRowProps['onProfile'];
  onExport: DatasetListRowProps['onExport'];
  onDelete: DatasetListRowProps['onDelete'];
}) {
  // 행 키를 데이터셋 id 로 — 정렬·필터로 순서가 바뀌어도 잰 높이가 그 행을 따라간다
  const getItemKey = useCallback((i: number) => datasets[i]?.id ?? i, [datasets]);
  const windowed = useWindowedRows(datasets.length, tbody, getItemKey, pinnedIds);
  return (
    <>
      {/* 첫 그린 행 위의 높이를 채운다 — 스크롤 길이·위치를 전체 행이 있을 때와 같게 유지 */}
      {windowed.padTop > 0 && <WindowSpacerRow height={windowed.padTop} colSpan={8} />}
      {windowed.items.flatMap(({ index, gapBefore }) => {
        const dataset = datasets[index];
        return [
          // 초점 행을 범위 밖에 남긴 경우에만 그 사이 높이를 채운다
          gapBefore > 0 && <WindowSpacerRow key={`gap-${dataset.id}`} height={gapBefore} colSpan={8} />,
          <DatasetListRow
            key={dataset.id}
            dataset={dataset}
            canDelete={canDelete}
            onOpen={onOpen}
            onToggleFavorite={onToggleFavorite}
            onPreview={onPreview}
            onProfile={onProfile}
            onExport={onExport}
            onDelete={onDelete}
            // 가상화 중에만 행 번호·실제 높이 측정을 붙인다(30행 이하는 지금과 같은 DOM)
            windowIndex={windowed.virtual ? index : undefined}
            measureRow={windowed.virtual ? windowed.measureRow : undefined}
          />,
        ];
      })}
      {windowed.padBottom > 0 && <WindowSpacerRow height={windowed.padBottom} colSpan={8} />}
    </>
  );
}

/**
 * 정렬 머리글의 받는 중 표시 — 정렬만 바뀐 조회는 응답이 오는 동안 이전 행을 흐리게 둔다(placeholder, WD-1186).
 * 그동안 머리글은 누른 새 방향을 말하는데 행은 옛 순서라, 누른 열에 도는 아이콘을 달아 새 정렬을 받는 중임을 알린다(WD-1186 리뷰 후속).
 * 화면 낭독기에는 표의 aria-busy(useListRetryFocus — placeholder 동안 켜짐)가 같은 뜻을 전하므로 아이콘은 숨긴다.
 * 오프라인으로 멈추면 표는 이전 행 대신 오프라인 안내를 보이므로(useOfflinePaused) 어긋난 행이 남지 않는다.
 */
function SortPendingIcon({ show }: { show: boolean }) {
  if (!show) return null;
  return <Loader2 data-testid="sort-pending" className="h-3.5 w-3.5 shrink-0 animate-spin text-muted-foreground" aria-hidden="true" />;
}

/**
 * URL 쿼리 파라미터를 단일 진실 소스(single source of truth)로 사용한다 (refs #94).
 * - 새로고침/공유 시 필터·검색·정렬 상태가 복원된다.
 * - 빈 값(default)일 때는 URL에서 제거하여 깔끔한 URL 유지.
 * - history 오염 방지를 위해 replace=true 로 갱신.
 */
export default function DatasetListPage() {
  // WD-985: 「검색 초기화」 뒤 초점이 body 로 떨어지지 않게 이 화면의 검색 입력으로 보낸다
  const searchInputRef = useRef<HTMLInputElement>(null);
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();

  // URL → 상태 파싱 (매 렌더 시 동기화)
  const categoryId = parseCategoryId(searchParams.get('categoryId'));
  const storageType = searchParams.get('storageType') || '';
  const originType = searchParams.get('originType') || '';
  const search = searchParams.get('q') || '';
  // 손으로 고친·낡은 주소(?page=abc, ?page=-1)는 첫 페이지로 읽는다 — 그대로 보내면 서버 400 이 빈 목록처럼 보였다(WD-146)
  const page = parseNonNegativeInt(searchParams.get('page'), 0);
  const favoriteOnly = searchParams.get('favorite') === 'true';
  /**
   * 보기 옵션 「임시 데이터셋 보기」(WD-754) — URL ?showTemp=1.
   * 서버 목록은 파이프라인이 스텝마다 만드는 임시(TEMP) 데이터셋을 기본으로 숨긴다(includeTemp=false).
   * 켜면 includeTemp=true 로 함께 받는다. 거르는 일은 서버가 하므로 건수·페이지도 서버 응답 그대로 쓴다.
   */
  const showTemp = searchParams.get('showTemp') === '1';
  /**
   * 출처 필터가 무엇이든 골라져 있으면 서버가 그 출처만 주고 includeTemp 를 무시한다 — 보기 옵션이 목록을 바꾸지 못하므로 비활성으로 둔다
   * (WD-754 는 「임시」만 막았는데, 「원본」에서도 눌러도 아무 일이 없는 토글이었다 — WD-776). 아래 두 값도 이것으로 유도한다:
   * showTempEffective = 보기 옵션이 실제로 목록에 반영되는가(요청 includeTemp 와 같은 값), tempShown = 지금 목록에 임시가 보이는가
   * (출처 「임시」이거나 반영된 보기 옵션 — 토글의 눌림 표시를 실제 목록과 맞춰, 출처 「원본」 + 주소 showTemp=1 이어도 눌림으로 보이지 않게).
   */
  const tempToggleBlocked = originType !== '';
  const showTempEffective = showTemp && !tempToggleBlocked;
  const tempShown = originType === 'TEMP' || showTempEffective;
  const statusFilter = searchParams.get('status') || '';
  // 보안 등급 필터 — 서버 쿼리(페이지 내 정렬 한계 회피, 목업 s2). URL 값은 등급 id.
  const securityLevelParam = searchParams.get('securityLevel');
  const securityLevelId = securityLevelParam ? Number(securityLevelParam) : undefined;
  /** 페이지당 표시 건수: 사용자가 selector 로 변경 가능 (기본 10) */
  const size = parseNonNegativeInt(searchParams.get('size'), 10) || 10;
  const sortKey = parseSortKey(searchParams.get('sort'));
  const sortOrder = parseSortOrder(searchParams.get('order'));

  /**
   * 마지막으로 쓴 주소 매개변수 (WD-950, 리뷰 반영).
   *
   * 왜: react-router 의 setSearchParams 함수형 갱신은 prev 로 렌더 시점 searchParams 스냅샷을 준다.
   * 화면 반영 전에 patchParams 가 여러 번 불리면(정렬 직후 필터, 토글 두 번 등) 뒤 호출이 앞 호출을 모른 채
   * 낡은 값 위에 써서 앞 변경이 사라진다. 그래서 내가 써 넣었지만 아직 렌더에 오지 않은 주소 문자열을
   * 순서대로 pendingWritesRef 에 쌓고, 다음 patch 의 기준(getLatestParams)은 그 마지막 항목에서 유도한다
   * (없으면 지금 searchParams) — 기준을 따로 저장하지 않으므로 두 값을 맞춰 쓸 일이 없다.
   *
   * 커밋 뒤 동기화(useLayoutEffect — 렌더 중 ref 를 읽고 쓰지 않는다):
   * - 커밋된 location.search 가 pending 에 있으면 내가 쓴 주소가 도착한 것 — 그 항목까지 뺀다.
   * - pending 에 없는데 location.key 가 바뀌었으면 외부 이동(사이드바 링크·뒤로가기) — pending 을 비운다.
   * - location.key·렌더된 주소는 항상 커밋된 값으로 기록한다.
   * layout effect 인 이유: 버려지는 렌더(transition 중 끼는 옛 location 의 급한 렌더)가 ref 를 건드리지 않게 하고,
   * 그래도 paint·클릭 이벤트보다 먼저 끝나 낡은 값을 쓸 틈이 없게 하려는 것.
   *
   * 실제 주소 대조(WD-1061): 외부 이동(사이드바 링크)은 history 를 즉시 쓰지만 커밋·layout effect 는 transition 렌더 뒤라,
   * 그 사이 클릭은 낡은 기준(이미 지운 favorite·sort)을 읽어 되살린다. 그래서 getLatestParams 가 window.location 을 직접
   * 대조해, 같은 경로인데 기준(마지막 pending 또는 렌더된 주소)과 실제 주소가 다르면 외부 이동으로 보고 pending 을 비운 뒤
   * 실제 주소를 기준으로 쓴다(경로가 다르면 다른 페이지로 가는 중이라 기존 기준 유지).
   *
   * 정렬(#358) 연속 클릭 전이 유실 방지와 뒤로가기 뒤 URL 기준 정렬도 이 구조가 맡는다
   * (toggleSort 와 토글 버튼이 모두 getLatestParams 의 최신 값을 읽는다).
   */
  const location = useLocation();
  const pendingWritesRef = useRef<string[]>([]);
  const lastLocationKeyRef = useRef(location.key);
  // 렌더에 온 주소를 ref 로도 들어 patchParams 가 렌더마다 새로 만들어지지 않게 한다(의존 배열에 searchParams 를 넣지 않으려고)
  const renderedParamsRef = useRef(searchParams);
  // 렌더(커밋)된 경로 — getLatestParams 가 실제 주소의 경로와 비교해 같은 페이지 안 외부 이동만 가른다(WD-1061)
  const renderedPathnameRef = useRef(location.pathname);
  // 커밋이 확실해진 뒤(useLayoutEffect)에만 대기 목록·기준값을 갱신한다 — 렌더 중 ref 읽기·쓰기를 하지 않는다.
  // 왜: react-router 7 은 탐색을 startTransition 으로 적용해, 새 location 의 렌더가 도는 동안 옛 location 의 급한 렌더가 끼고
  // 버려질 수 있다. 렌더 중에 하면 버려진 렌더가 대기 항목을 빼거나 기준값을 옛 주소로 되돌려 그 사이 클릭이 정렬을 다시 지운다.
  // layout effect 는 실제로 커밋된 주소에서만 돌고, 클릭(이벤트)보다 먼저 끝나므로 낡은 값을 쓸 틈이 없다.
  useLayoutEffect(() => {
    if (pendingWritesRef.current.length > 0) {
      // 가장 최근에 쓴 같은 주소를 찾는다 — 같은 주소를 여러 번 쓴 경우([A,X,A])에도 커밋된 주소는 그 마지막 쓰기까지 반영된 것이라,
      // 첫 항목(indexOf)만 빼면 [X,A] 가 남아 낡은 항목이 기준값이 된다.
      const arrivedIndex = pendingWritesRef.current.lastIndexOf(searchParams.toString());
      if (arrivedIndex >= 0) {
        pendingWritesRef.current = pendingWritesRef.current.slice(arrivedIndex + 1);
      } else if (location.key !== lastLocationKeyRef.current) {
        pendingWritesRef.current = [];
      }
    }
    lastLocationKeyRef.current = location.key;
    renderedParamsRef.current = searchParams;
    renderedPathnameRef.current = location.pathname;
  }, [searchParams, location.key, location.pathname]);

  /**
   * 아직 렌더에 오지 않은 변경까지 포함한 최신 주소 — 마지막 pending, 없으면 렌더에 온 주소.
   * 실제 주소와 어긋나면(커밋 전 외부 이동) pending 을 비우는 부수 효과가 있으므로 렌더 중에는 부르지 않는다.
   * 호출처는 이벤트 처리기(필터·정렬 클릭)와 effect·비동기 뒤 호출(페이지 범위 보정 effect, handleDelete 의 await 뒤 page 보정)이다
   * — 뒤의 둘은 낡은 값으로 계산한 page 를 떠난 주소에 쓰지 않도록 addressChangedSince 로 최신 주소와 대조한다(WD-1062).
   */
  const getLatestParams = useCallback(() => {
    const pending = pendingWritesRef.current;
    // 기준 — 마지막 pending, 없으면 렌더에 온 주소
    const base = pending.length > 0 ? new URLSearchParams(pending[pending.length - 1]) : renderedParamsRef.current;
    // WD-1061: 실제 주소(window.location)가 기준과 다르면 아직 커밋 전인 외부 이동이 이미 주소를 바꾼 것 — 실제 주소 위에 쓴다
    // 가정: BrowserRouter·basename 없음(App.tsx) — history 를 동기로 쓰고 window.location.pathname 이 라우터 경로와 같다.
    // basename·다른 라우터를 쓰게 되면 경로 비교가 늘 어긋나 이 대조가 꺼지므로 함께 고쳐야 한다.
    const live = new URLSearchParams(window.location.search);
    if (
      window.location.pathname === renderedPathnameRef.current &&
      live.toString() !== base.toString()
    ) {
      pendingWritesRef.current = [];
      return live;
    }
    return base;
  }, []);

  /**
   * WD-1062: snapshot(과거 시점의 search 문자열) 이후 주소가 바뀌었는지 — 범위 보정 effect 와 handleDelete 의 await 뒤 보정이 함께 쓴다.
   * 왜: 두 보정은 옛 값으로 page 를 계산하므로, (1) 다른 화면으로 떠났거나(경로 변경) (2) 조회 조건(필터·검색·정렬·page)이 바뀌었으면 쓰지 않아야 한다.
   * 정렬(WD-1186 리뷰 반영)도 page 를 초기화하는 조회 조건이라 비교에서 빼지 않는다 — 정렬을 바꾸면 쪽마다 담기는 행이 달라져
   * 옛 값으로 보정한 page 를 그대로 두면 안 되기 때문이다.
   */
  const addressChangedSince = useCallback(
    (snapshot: string) => {
      if (window.location.pathname !== renderedPathnameRef.current) return true;
      return getLatestParams().toString() !== snapshot;
    },
    [getLatestParams],
  );

  /** 아직 렌더에 오지 않은 변경까지 포함한 최신 주소 값 — 토글이 렌더 값 대신 이걸로 다음 값을 정한다. */
  const readLatestParam = (key: string) => getLatestParams().get(key);

  /**
   * URL 파라미터 패치 헬퍼 — 빈 값/기본값은 키 자체를 제거하여 URL 청결성 유지.
   * value 가 null/undefined/'' 이면 키 삭제, 그렇지 않으면 set.
   */
  const patchParams = useCallback(
    (patch: Record<string, string | number | boolean | null | undefined>) => {
      // WD-1065: 다른 페이지로 가는 중(행 클릭 → 상세)이면 목록 주소를 다시 쓰지 않는다 — 쓰면 이미 시작된 이동을 덮어써 취소된다.
      // 렌더된 경로와 실제 경로가 다르면 커밋 전 이동 중이라는 뜻이다(대조는 WD-1061 이 만든 renderedPathnameRef).
      if (window.location.pathname !== renderedPathnameRef.current) return;
      const next = new URLSearchParams(getLatestParams());
      for (const [k, v] of Object.entries(patch)) {
        if (v === null || v === undefined || v === '' || v === false) {
          next.delete(k);
        } else {
          next.set(k, String(v));
        }
      }
      // 바뀐 게 없으면(이미 같은 주소) 대기 목록에도 쌓지 않고 쓰지도 않는다 — 같은 주소가 겹쳐 쌓이거나 불필요한 탐색이 나가는 것을 공용 쪽에서 막는다
      if (next.toString() === getLatestParams().toString()) return;
      pendingWritesRef.current.push(next.toString());
      setSearchParams(next, { replace: true });
    },
    [getLatestParams, setSearchParams],
  );

  /**
   * 「최신 값과 비교해 켜고 끄기」 — 최신 주소의 key 값이 onValue 면 끄고(null), 아니면 켠다(onValue).
   * 반환값은 patchParams 에 그대로 넣을 값이다(각 버튼의 page 초기화 같은 부수 효과는 호출 쪽이 정한다).
   */
  const toggledValue = (key: string, onValue: string) => (readLatestParam(key) === onValue ? null : onValue);

  const toggleSort = (key: SortKey) => {
    // 렌더 값이 아니라 최신 주소의 sort·order 로 다음 전이를 계산한다(sortKey/sortOrder 와 같은 파서 — 잘못된 값은 none).
    const curKey = parseSortKey(readLatestParam('sort'));
    const curOrder = parseSortOrder(readLatestParam('order'));
    // 같은 컬럼 재클릭 — asc → desc → none(원본 순서) 순환. 다른 컬럼이면 asc 부터.
    let next: { key: SortKey | null; order: SortDirection };
    if (curKey !== key) next = { key, order: 'asc' };
    else if (curOrder === 'asc') next = { key, order: 'desc' };
    else if (curOrder === 'desc') next = { key: null, order: 'none' };
    else next = { key, order: 'asc' };

    // 정렬은 서버 조회 조건이라(WD-1186) 정렬을 바꾸면 쪽마다 담기는 행이 다시 짜인다 —
    // 3쪽에서 누르면 이름순 21~30번째가 보이고 목록 처음이 숨으므로 page 를 함께 초기화한다(WD-1186 리뷰 반영).
    patchParams({ sort: next.key, order: next.order === 'none' ? null : next.order, page: null });
  };

  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewDatasetId, setPreviewDatasetId] = useState<number | null>(null);
  const [previewDatasetName, setPreviewDatasetName] = useState('');

  // 내보내기 다이얼로그 상태 (refs #95) — 호버 액션 '내보내기' 버튼에서 트리거
  const [exportOpen, setExportOpen] = useState(false);
  const [exportDatasetId, setExportDatasetId] = useState<number | null>(null);
  const [exportDatasetName, setExportDatasetName] = useState('');

  // 데이터셋 생성 유형 선택 모달 상태 — 저장 방식/출처를 먼저 고른 뒤 생성 폼으로 이동
  const [typeModalOpen, setTypeModalOpen] = useState(false);

  // WD-1600: 다른 세션이 만든·지운 카테고리가 필터 선택지에도 체류 중 반영되도록 주기 재조회한다
  const { data: categoriesData } = useCategories({ refetchInterval: LIST_SYNC_INTERVAL_MS });
  // 목록 훅과 쪽 수 기억(useLastPageInfo)이 같은 조회 조건 객체를 쓴다
  // 서버 정렬(WD-874) — URL sort·order 를 그대로 실어 전체 목록을 정렬한다(WD-1186).
  // sort 키가 없는데 order 만 있는 주소(손으로 고친 `?order=desc`)에서는 sortDir 도 싣지 않는다 —
  // 실으면 머리글엔 정렬 표시가 없는데 id 내림차순으로 정렬되는 어긋남이 생긴다(WD-1186 리뷰 반영).
  const activeSort = sortKey !== null && sortOrder !== 'none' ? { by: sortKey, dir: sortOrder } : null;
  const datasetParams = {
    categoryId,
    storageType: storageType || undefined,
    originType: originType || undefined,
    search: search || undefined,
    page,
    size,
    favoriteOnly: favoriteOnly || undefined,
    status: statusFilter || undefined,
    securityLevelId,
    // 꺼져 있으면 싣지 않고 서버 기본(임시 숨김)에 맡긴다. 출처 필터가 있으면 서버가 그쪽을 우선해 무시하므로
    // 싣지 않는다 — 같은 결과에 캐시 키만 달라져 요청이 한 번 더 나가지 않게(WD-754)
    includeTemp: showTempEffective || undefined,
    // 정렬이 꺼지면(sortOrder none) 두 파라미터 모두 없음(서버 기본 id asc)
    sortBy: activeSort?.by,
    sortDir: activeSort?.dir,
  };
  // WD-1600: 머무는 동안 다른 세션의 생성·삭제를 반영하도록 같은 조회 조건으로 주기 재조회한다
  const { data: datasetsData, isLoading, isPending, isPaused, isError, isPlaceholderData, error: datasetsError, errorUpdatedAt, refetch: refetchDatasets, isFetching } = useDatasets(datasetParams, { refetchInterval: LIST_SYNC_INTERVAL_MS });

  /**
   * 화면의 행이 실제로 받은 정렬 — 정렬만 바뀐 조회는 응답이 오는 동안 이전 행을 placeholder 로 둔다(WD-1186).
   * 그동안 머리글은 누른 새 방향(주소)을 말하고 행은 옛 순서라, 누른 열에 받는 중 표시를 달아 어긋남을 알린다(WD-1186 리뷰 후속).
   * 머리글을 옛 정렬로 붙잡지 않는 까닭: 정렬 전이(toggleSort)는 주소 기준이라, 머리글이 옛 값을 보이면 응답 전 다시 누를 때
   * 보이는 것과 다른 방향으로 넘어간다.
   * 진짜 응답(placeholder 아님)을 받은 렌더에서만 갱신하고, 렌더 중 상태 맞춤으로 처리해 effect 한 박자 늦은 깜빡임을 만들지 않는다.
   */
  const [shownSort, setShownSort] = useState(activeSort);
  const sortChanged = shownSort?.by !== activeSort?.by || shownSort?.dir !== activeSort?.dir;
  if (datasetsData && !isPlaceholderData && sortChanged) setShownSort(activeSort);
  // 정렬을 받는 중인 열 — 정렬을 끈 경우(activeSort 없음)는 옛 정렬 열에 단다
  const pendingSortColumn = isPlaceholderData && sortChanged ? (activeSort?.by ?? shownSort?.by ?? null) : null;

  // 오프라인 멈춤 판정(공용 useOfflinePaused, WD-966·WD-982·WD-971): 받은 목록 없음 또는 쪽 이동 placeholder + paused 가 실제 오프라인이면 offline(안내),
  // 데이터 없이 온라인인데 paused(탭 숨김으로 재시도 멈춤)면 waiting(스켈레톤). offline 이면 흐림·inert 없이 안내를 보인다
  const { waiting, offline } = useOfflinePaused({ data: datasetsData, isPaused, isPlaceholderData });

  // 「다시 시도」 포커스(WD-957, 공용 훅 WD-987): 실패한 목록에서 누르면 표로 초점을 옮겼다가 다시 실패하면 버튼으로 되돌린다
  const { tableProps, bodyProps, retryAction, staleBanner, recurringActionRef, focusTableForRefetch } = useListRetryFocus({
    isPending,
    // WD-982: 쪽 이동 중 이전 쪽 행 처리(pending 판정·흐림·inert)는 훅이 맡는다
    // 오프라인 쪽 이동 대기는 흐림·inert 없이 안내를 보인다(WD-982, useOfflinePaused)
    isPlaceholderData: isPlaceholderData && !offline,
    isError,
    isFetching,
    isPaused,
    data: datasetsData,
    error: datasetsError,
    errorUpdatedAt,
    refetch: refetchDatasets,
    // WD-2045: 표 상자가 좁으면 카테고리 열(여섯째 칸)을 숨겨 그 폭을 이름 칸에 준다. 머리글·행·스켈레톤이 이 한 규칙으로 함께 숨는다.
    // - 왜 카테고리인가: 위 분류 칩으로 거를 수 있고 상세 화면에 나와, 목록에서 빠져도 잃는 것이 가장 적다.
    // - 왜 창 폭이 아니라 표 상자 폭(@container)인가: AI 패널이 열리면 넓은 창에서도 표만 좁아진다.
    // - 인쇄(not-print)에서는 숨기지 않는다: A4 세로는 늘 58rem 보다 좁고, 종이에서는 칩으로 거르거나 상세로 들어갈 수 없다.
    // - nth-child(6) 은 열 순서에 기댄다 — 열을 더하거나 옮기면 함께 고쳐야 한다.
    // - --k 는 넓을 때(카테고리가 보일 때) 값 그대로 둔다 — 숨어서 남는 폭은 이름 칸이 받는다.
    tableClassName: 'not-print:@max-[58rem]:[&_tr>*:nth-child(6)]:hidden',
  });

  const { data: levels } = useSecurityLevels();
  const deleteDataset = useDeleteDataset();
  const setFavorite = useSetFavorite();
  // 생성(POST, dataset:write)·삭제(DELETE, dataset:delete) 진입점 노출 — 조회 전용 사용자가 누르고 나서야 403 을 받지 않게 한다(WD-144).
  // 권한 조회 중에는 둘 다 false 라 버튼을 그리지 않는다(상세 화면 WD-139 와 같다).
  const { canWriteDataset, canDeleteDataset } = useDatasetPermissions();
  const { recents, removeRecent, syncRecents } = useRecentDatasets();

  const categories = categoriesData ?? EMPTY_CATEGORIES;
  // 정렬은 서버가 전체 목록에 적용한다(WD-1186) — 현재 쪽 안에서 다시 정렬하면 2쪽 이상에서 순서가 어긋난다
  const datasets = datasetsData?.content || [];
  // WD-1415: 행이 많으면(?size=100) 본문 스크롤 화면 근처 행만 그린다 — 모달·필터를 열 때 문서 전체 스타일 재계산이 행 수에 비례해 느려지던 문제.
  // 30행 이하는 virtual=false 라 지금과 똑같이 모든 행을 그린다.
  // tbody 요소를 상태로 둔다(callback ref) — 행 목록(DatasetRowsWindow)이 tbody 와 같은 커밋에 마운트되면 자식 layout effect 가
  // ref 객체가 채워지기 전에 돌아 스크롤 상자를 못 찾는다(뒤로 가기·캐시된 목록, WD-1415 리뷰). 요소가 붙으면 한 번 다시 그려 넘긴다.
  const [tbodyEl, setTbodyEl] = useState<HTMLTableSectionElement | null>(null);
  // 목록을 받으면 「최근 접근」에 저장된 옛 이름·테이블명을 서버의 현재 값으로 고친다 (WD-390)
  useEffect(() => {
    if (datasetsData?.content) syncRecents(datasetsData.content);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- syncRecents 는 렌더마다 새로 만들어진다. 목록 응답이 바뀔 때만 맞춘다
  }, [datasetsData]);
  const { totalPages, totalElements } = useLastPageInfo(datasetsData, datasetParams);

  /**
   * 범위 밖 페이지 — 북마크한 뒷 페이지 주소를 데이터가 줄어든 뒤 열면 서버는 빈 페이지를 준다.
   * 「데이터셋이 없습니다」로 오해하지 않게 마지막 페이지로 옮긴다(WD-146). 옮기는 동안은 빈 안내 대신 로딩 행을 보인다.
   */
  // WD-982: placeholder(쪽 이동 중 이전 쪽 data)의 totalPages 는 대상 쪽의 것이 아니므로 범위 밖 판정을 하지 않는다 — 실제 응답이 와야 판정한다
  const pageOutOfRange = !!datasetsData && !isPlaceholderData && page > 0 && page >= Math.max(datasetsData.totalPages, 1);
  useEffect(() => {
    if (!pageOutOfRange || !datasetsData) return;
    // WD-1062: 이 effect 는 옛 응답의 totalPages 로 값을 계산한다. 그 사이 사용자가 다른 주소로 이미 떠났다면(렌더된 주소 ≠ 실제 최신 주소)
    // 그 값을 새 주소에 덮어쓰지 않는다 — 새 주소의 응답이 오면 다시 판정한다.
    if (addressChangedSince(searchParams.toString())) return;
    const lastPage = Math.max(datasetsData.totalPages - 1, 0);
    // 이미 목표 쪽이면 patchParams 가 쓸 것이 없다고 보고 그냥 돌아온다
    patchParams({ page: lastPage === 0 ? null : lastPage });
  }, [pageOutOfRange, datasetsData, patchParams, addressChangedSince, searchParams]);

  // 검색어를 뺀 여섯 필터(카테고리·저장방식·출처·상태·보안등급·즐겨찾기) 중 하나라도 걸려 있는지 (WD-879).
  // 0건 빈 상태가 「데이터셋이 없습니다」(데이터 자체가 없음)인지 「조건에 맞는 데이터셋이 없습니다」(필터로 걸러짐)인지 가르는 기준이다.
  // 숫자로 바꾼 값이 아니라 주소 값이 있는지로 본다 — 손으로 고친 ?categoryId=abc 도 요청에는 실리므로, 숫자 변환(NaN)으로
  // 「필터 없음」이 되면 초기화 버튼 없이 첫 사용 문구가 나와 잘못된 값을 지울 길이 없다.
  // 활성 판정과 초기화가 같은 키 목록을 써서, 필터를 더할 때 한쪽만 고쳐 어긋나지 않게 한다.
  // 다만 즐겨찾기는 요청(favoriteOnly)이 'true' 일 때만 거르므로 같은 기준으로 본다 — ?favorite=false 링크로 들어오면
  // 즐겨찾기 버튼은 꺼져 보이는데 「조건에 맞는…」이 나오고 「새 데이터셋 만들기」·최근 데이터셋이 사라지던 어긋남을 막는다 (WD-879 리뷰 후속).
  const filtersActive = DATASET_FILTER_PARAM_KEYS.some((key) =>
    key === 'favorite' ? favoriteOnly : !!searchParams.get(key),
  );
  const noFiltersActive = !search && !filtersActive;

  /**
   * 빈 목록 설명 줄로 보이는 임시 데이터셋 안내. 임시가 숨겨진 상태면 0건이어도 임시는 있을 수 있어 어디서 보는지 알린다(WD-754).
   *  - 보기 옵션이 이미 켜져 있거나(showTemp), 출처 필터로 토글이 비활성이면(WD-776) 따를 수 없는 안내라 뺀다.
   *  - 필터가 없으면 「켜면 보입니다」로 안내한다.
   *  - 필터가 있고 토글을 쓸 수 있으면 켜도 그 필터가 그대로라 결과를 약속할 수 없다 —
   *    임시가 결과에서 빠졌다는 사실과 켜면 함께 찾는다는 말만 한다(WD-1118).
   */
  let emptyTempHint = '';
  if (!showTemp && !tempToggleBlocked) {
    emptyTempHint = filtersActive
      ? '임시 데이터셋은 결과에 포함되지 않았습니다. 「임시 데이터셋 보기」를 켜면 함께 찾습니다.'
      : '임시 데이터셋은 「임시 데이터셋 보기」를 켜면 보입니다.';
  }

  /**
   * 빈 목록 설명 줄 (WD-1579) — 임시 안내가 있으면 그것을 우선하고, 없으면 상황(필터 / 쓰기 권한)에 맞는 한 줄을 둔다.
   * 제목(「없다」)과 같은 status 안에 그려 함께 낭독된다. 검색 0건이면 TableEmptyRow 가 쓰지 않는다.
   */
  let emptyDescription = emptyTempHint;
  if (!emptyDescription) {
    if (filtersActive) emptyDescription = '다른 조건으로 찾아 보세요.';
    else if (canWriteDataset) emptyDescription = '새 데이터셋을 만들어 시작하세요.';
    else emptyDescription = '데이터셋 만들기 권한이 없습니다.';
  }

  // 여섯 필터와 page 만 지운다 — 검색·정렬은 필터 칩과 따로 사용자가 고른 보기·조회 선택이라 필터 초기화 대상이 아니고(WD-1186 리뷰 후속),
  // 페이지 크기·임시 보기는 보기 설정이라 남긴다 (WD-879).
  const resetFilters = () => {
    patchParams({ ...Object.fromEntries(DATASET_FILTER_PARAM_KEYS.map((key) => [key, null])), page: null });
  };

  /**
   * 오류 행의 초기화 (WD-1422 반려 지적 ④) — 필터·검색이 걸린 채 재조회가 실패하면 오류 행만 남아
   * 목록을 벗어날 길이 없으므로 초기화 버튼을 오류 행에도 둔다 (빈 행의 초기화와 같은 조건·함수).
   * 403 은 다시 해도 같으므로 초기화도 두지 않는다 — AuditLogListPage 와 같은 규칙.
   */
  const resetFiltersAction = (filtersActive || Boolean(search)) && !isForbiddenError(datasetsError) ? (
    <Button
      // 오류 행 버튼에만 단다 — 초점을 가진 채 오류 행이 사라지면 표로 옮겼다가 오류 행이 다시 생기면 그 버튼으로 되돌린다(WD-1349 리뷰 후속).
      // 빈 행의 초기화 버튼은 화면마다 고유 초점 규칙(검색 입력·폴더 상자 등)을 따르므로 여기 ref 를 얹지 않는다(WD-1422 리뷰 후속).
      ref={recurringActionRef}
      variant="outline"
      size="sm"
      onClick={() => {
        // 초기화로 버튼이 사라지기 전에 초점을 표로 옮긴다.
        focusTableForRefetch();
        // 이름과 동작을 빈 행과 1:1 로 맞춘다 — 「필터 초기화」는 여섯 필터·쪽만, 「검색 초기화」는 검색어·쪽만 비운다.
        // 필터가 걸린 채 검색도 걸렸으면 빈 행이 필터 버튼을 숨기듯 여기도 필터만 푼다(라벨이 검색까지 지우면 어긋난다).
        if (filtersActive) resetFilters();
        else if (search) patchParams({ q: null, page: null });
      }}
    >
      {filtersActive ? '필터 초기화' : '검색 초기화'}
    </Button>
  ) : undefined;

  /**
   * 삭제 처리기가 읽는 「마지막으로 commit 된 렌더」의 값 (WD-1394).
   * 왜: handleDelete 를 useCallback([]) 로 고정해 행(memo)이 페이지 재렌더 때 다시 그려지지 않게 하려면, 렌더마다 바뀌는 값
   * (datasets.length·page·searchParams·patchParams·removeRecent)을 클로저로 잡을 수 없다. 대신 ref 로 읽는다.
   * 클릭은 항상 commit 뒤에 일어나므로, useLayoutEffect 로 갱신한 이 값은 예전 「클릭을 처리하던 렌더」의 값과 같다 —
   * 아래 WD-1062 의 「같은 렌더의 page·datasets·searchParams」 기준이 그대로 유지된다(렌더 중 ref 대입은 버려진 렌더가 값을 건드리므로 피한다).
   */
  const deleteContext = { datasetCount: datasets.length, page, params: searchParams.toString(), patchParams, removeRecent };
  const deleteContextRef = useRef(deleteContext);
  useLayoutEffect(() => {
    deleteContextRef.current = deleteContext;
  });

  // mutateAsync 는 useMutation 이 안정적으로 유지한다 — 결과 객체 전체가 아니라 이 함수만 의존성으로 쓴다(WD-1394)
  const { mutateAsync: deleteDatasetAsync } = deleteDataset;
  const { mutateAsync: setFavoriteAsync } = setFavorite;

  const handleDelete = useCallback(async (id: number, name: string) => {
    try {
      // 삭제 응답을 기다리는 사이 사용자가 필터·정렬을 바꿀 수 있어, 시작 시점의 주소를 기억해 둔다(WD-1062).
      // 왜: 아래 nextPage 가 렌더된 page·datasets 로 계산되므로 기준 주소도 같은 렌더의 searchParams 여야 한다(getLatestParams 는 이미 다른 주소일 수 있다)
      // WD-1394: 「같은 렌더」 = 클릭 시점에 마지막으로 commit 된 렌더 — deleteContextRef 가 그 값을 들고 있다.
      const start = deleteContextRef.current;
      const paramsAtStart = start.params;
      await deleteDatasetAsync(id);
      // 지운 데이터셋 카드가 「최근 접근」에 남지 않게 뺀다 (WD-390)
      start.removeRecent(id);
      // 현재 페이지의 마지막 항목을 삭제한 경우, 페이지를 앞으로 보정해
      // "검색 결과 없음" 오표시(#549)를 방지한다. page 는 URL 쿼리 파라미터라
      // setPage 대신 patchParams 로 갱신한다 (0 페이지는 파라미터 제거로 표현).
      const nextPage = getPageAfterDelete(start.datasetCount, start.page);
      // 왜: nextPage 는 클릭 시점의 page·행 수로 계산한 값이다. 그 사이 주소가 바뀌었다면(다른 필터 → page 초기화 등)
      // 이미 새 조건의 첫 쪽을 보고 있으므로 낡은 page 를 되쓰면 새 주소를 덮어쓴다 — 주소가 그대로일 때만 보정한다.
      if (nextPage !== start.page && !addressChangedSince(paramsAtStart)) {
        // patchParams 는 setSearchParams 때문에 주소가 바뀔 때마다 새로 만들어지므로 ref 에서 최신 것을 쓴다
        deleteContextRef.current.patchParams({ page: nextPage === 0 ? null : nextPage });
      }
      toast.success(`데이터셋 "${name}"${iGa(name)} 삭제되었습니다.`);
    } catch (error) {
      handleApiError(error, '데이터셋 삭제에 실패했습니다.');
    }
  }, [deleteDatasetAsync, addressChangedSince]);

  const handleToggleFavorite = useCallback(async (e: React.MouseEvent, id: number, name: string, isFavorite: boolean) => {
    e.stopPropagation();
    try {
      // 화면에 보이는 반대 상태를 원하는 상태로 보내고, 안내는 서버가 돌려준 실제 결과로 고른다(WD-388)
      const { favorited } = await setFavoriteAsync({ id, favorite: !isFavorite });
      toast.success(favorited ? `"${name}" 즐겨찾기 추가` : `"${name}" 즐겨찾기 해제`);
    } catch {
      toast.error('즐겨찾기 변경에 실패했습니다.');
    }
  }, [setFavoriteAsync]);

  // 행 콜백 — 모두 id·name 인자를 받아 행마다 새 함수를 만들지 않는다. 안정된 참조라 memo 행이 모달·필터 상태 변경 때 건너뛴다(WD-1394)
  const handleOpen = useCallback((id: number) => navigate(`/data/datasets/${id}`), [navigate]);
  const handleProfile = useCallback((id: number) => navigate(`/data/datasets/${id}?tab=data`), [navigate]);
  const handlePreview = useCallback((id: number, name: string) => {
    setPreviewDatasetId(id);
    setPreviewDatasetName(name);
    setPreviewOpen(true);
  }, []);
  const handleExport = useCallback((id: number, name: string) => {
    setExportDatasetId(id);
    setExportDatasetName(name);
    setExportOpen(true);
  }, []);

  // WD-1415: 미리보기·내보내기 시트를 연 행은 화면 밖으로 스크롤해도 그려 둔다 — 닫을 때 초점이 그 행 버튼으로 돌아가야 한다(리뷰)
  const pinnedRowIds = useMemo(() => {
    const ids: number[] = [];
    if (previewOpen && previewDatasetId !== null) ids.push(previewDatasetId);
    if (exportOpen && exportDatasetId !== null) ids.push(exportDatasetId);
    return ids;
  }, [previewOpen, previewDatasetId, exportOpen, exportDatasetId]);
  // tbody 가 그릴 갈래 — 아래 tbody 와 aria-rowcount·aria-rowindex 가 이 값 하나를 함께 쓴다(리뷰 후속: 조건을 손으로 베껴 어긋나지 않게).
  // 스켈레톤·오프라인·오류 줄일 때(이전 쪽 행이 placeholder 로 남아 있어도) 전체 행 수를 알리면 보조기술이 없는 행을 세므로, 'rows' 일 때만 알린다
  const bodyState: 'loading' | 'offline' | 'error' | 'rows' | 'empty' =
    isLoading || pageOutOfRange || waiting
      ? 'loading'
      : offline
        ? 'offline'
        // WD-1422: 캐시된 빈 목록 위 재조회 실패도 오류로 본다 — `!datasetsData` 는 빈 배열도 data 로 쳐 「데이터셋이 없습니다」만 그리던 자리다
        : isError && !hasVisibleRows(datasetsData)
          ? 'error'
          : datasets.length > 0
            ? 'rows'
            : 'empty';
  const showingRows = bodyState === 'rows';
  const virtualRows = showingRows && datasets.length > VIRTUALIZE_THRESHOLD;


  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <PageHeading>데이터셋 관리</PageHeading>
        {canWriteDataset && (
          <Button onClick={() => setTypeModalOpen(true)}>
            <Plus className="h-4 w-4" />
            새 데이터셋
          </Button>
        )}
      </div>

      {/* Recent Datasets */}
      {noFiltersActive && recents.length > 0 && (
        <section aria-label="최근 접근" className="space-y-2">
          <div className="flex items-center gap-2 text-sm font-medium text-muted-foreground">
            <History className="h-4 w-4" />
            <span>최근 접근</span>
          </div>
          <div className="flex overflow-x-auto gap-3 pb-2">
            {/* 키보드 접근성(WD-396): 카드는 상세 링크다 — Tab 으로 닿고 Enter 로 열린다(예전엔 div onClick 이라 마우스로만 열렸다).
                WD-755: hover 는 단색 — design-tokens §1-7 */}
            {recents.map((recent) => (
              <Link
                key={recent.id}
                to={`/data/datasets/${recent.id}`}
                className="block p-3 min-w-[200px] max-w-[250px] cursor-pointer hover:bg-accent transition-colors flex-shrink-0 rounded-lg border bg-card shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <p className="font-medium truncate">{recent.name}</p>
                <p className="text-xs text-muted-foreground font-mono truncate mt-0.5">
                  {recent.tableName}
                </p>
                <p className="text-xs text-muted-foreground mt-1">
                  {formatRelativeTime(recent.accessedAt)}
                </p>
              </Link>
            ))}
          </div>
        </section>
      )}

      {/* Filters */}
      <div className="space-y-3">
        <div className="flex items-center gap-3 flex-wrap">
          <SearchInput
            placeholder="데이터셋 검색..."
            // 1280px 에서 검색이 240px 아래로 줄지 않게 — 플레이스홀더가 잘리지 않고, 폭이 모자라면 대신 뒤쪽 토글이 다음 줄로 내려간다(WD-1206)
            className="min-w-60"
            inputRef={searchInputRef}
            // 입력이 멈춘 뒤 한 번만 검색한다(WD-513) — 글자마다 목록 요청·페이지 초기화가 나가지 않게
            debounceMs={DATASET_SEARCH_DEBOUNCE_MS}
            value={search}
            onChange={(value) => {
              patchParams({ q: value, page: null });
            }}
          />
          {/* 저장 방식 필터 */}
          <Select
            value={storageType || '__all__'}
            onValueChange={(v) => patchParams({ storageType: v === '__all__' ? null : v, page: null })}
          >
            {/* 값을 고른 뒤에도 무엇을 거르는 상자인지 읽히게 접근 이름을 붙인다 (WD-398) */}
            <SelectTrigger className="w-[140px]" aria-label="저장 방식 필터">
              <SelectValue placeholder="전체 저장방식" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="__all__">전체 저장방식</SelectItem>
              {/* 선택지는 저장 방식 라벨 맵에서 만든다(WD-760) — 하드코딩하면 새 저장 방식(파일)이 빠져 거를 수 없었다 */}
              {STORAGE_TYPE_OPTIONS.map((option) => (
                <SelectItem key={option.value} value={option.value}>
                  {option.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {/* 출처 필터 */}
          <Select
            value={originType || '__all__'}
            onValueChange={(v) => patchParams({ originType: v === '__all__' ? null : v, page: null })}
          >
            <SelectTrigger className="w-[140px]" aria-label="출처 필터">
              <SelectValue placeholder="전체 출처" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="__all__">전체 출처</SelectItem>
              <SelectItem value="SOURCE">원본</SelectItem>
              <SelectItem value="DERIVED">파생</SelectItem>
              <SelectItem value="TEMP">임시</SelectItem>
            </SelectContent>
          </Select>

          {/* Status filter */}
          <Select
            value={statusFilter || '__all__'}
            onValueChange={(value) => {
              patchParams({ status: value === '__all__' ? null : value, page: null });
            }}
          >
            <SelectTrigger className="w-[140px]" aria-label="상태 필터">
              <SelectValue placeholder="전체 상태" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="__all__">전체 상태</SelectItem>
              <SelectItem value="CERTIFIED">인증됨</SelectItem>
              <SelectItem value="DEPRECATED">사용 중단</SelectItem>
              <SelectItem value="NONE">상태 없음</SelectItem>
            </SelectContent>
          </Select>

          {/* Security level filter — 서버 쿼리 파라미터 securityLevelId 로 나간다 */}
          <Select
            value={securityLevelParam || '__all__'}
            onValueChange={(value) => {
              patchParams({ securityLevel: value === '__all__' ? null : value, page: null });
            }}
          >
            <SelectTrigger className="w-[140px]" aria-label="보안 등급 필터">
              {/* 다른 필터처럼 「전체 ○○」 문구 (WD-1119) */}
              <SelectValue placeholder="전체 보안 등급" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="__all__">전체 보안 등급</SelectItem>
              {(levels ?? []).map((l) => (
                <SelectItem key={l.id} value={String(l.id)}>
                  {l.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          {/* Favorite toggle — 켜짐 상태를 aria-pressed 로 알린다(스크린리더가 토글 버튼으로 읽고, 테스트가 화면 반영을 기다릴 기준이 된다).
              size 를 두지 않아 기본 크기(h-9, 36px)를 쓴다 — 같은 줄 검색 input·필터 Select 가 36px 인데 size="sm"(32px) 이면 4px 작아 라인이 어긋났다(WD-1207). */}
          <Button
            variant={favoriteOnly ? 'default' : 'outline'}
            aria-pressed={favoriteOnly}
            onClick={() => {
              patchParams({ favorite: toggledValue('favorite', 'true'), page: null });
            }}
            className="gap-1.5"
          >
            <Star className={`h-4 w-4 ${favoriteOnly ? 'fill-current' : ''}`} />
            즐겨찾기
          </Button>

          {/* 보기 옵션 「임시 데이터셋 보기」(WD-754) — 즐겨찾기 토글과 같은 모양·aria-pressed.
              출처 필터가 골라져 있으면(WD-776 — 「임시」뿐 아니라 무엇이든) 서버가 그 출처만 주므로 비활성으로 두고,
              공용 비활성 사유 래퍼로 포커스·호버 때 이유를 툴팁으로 알린다.
              size 를 두지 않아 기본 크기(h-9, 36px) — 즐겨찾기 토글과 함께 툴바 한 줄 높이를 통일한다(WD-1207). */}
          <ExportBlockedTooltip
            blocked={tempToggleBlocked}
            message={ORIGIN_FILTER_HINT}
            label="임시 데이터셋 보기"
          >
            <Button
              variant={tempShown ? 'default' : 'outline'}
              aria-pressed={tempShown}
              onClick={() => {
                patchParams({ showTemp: toggledValue('showTemp', '1'), page: null });
              }}
              className="gap-1.5"
            >
              <Hourglass className="h-4 w-4" />
              임시 데이터셋 보기
            </Button>
          </ExportBlockedTooltip>
        </div>

        {/* Category Chip Filter — 한 줄로 접고 「+N 더 보기」 로 펼친다(WD-1073). 칩 접근성은 컴포넌트가 맡는다(WD-396). */}
        <DatasetCategoryChips
          categories={categories}
          selectedId={categoryId}
          onSelect={(id) => {
            // 「전체」(null)는 필터를 지우고, 칩은 눌림 표시와 같은 파싱(parseCategoryId)으로 최신 주소와 비교해 끈다 —
            // ?categoryId=03 처럼 문자열이 달라도 같은 분류면 꺼진다
            const toggled = parseCategoryId(readLatestParam('categoryId')) === id ? null : id;
            patchParams({ categoryId: id === null ? null : toggled, page: null });
          }}
        />
      </div>

      {/* WD-1393: 받아 둔 행이 보이는 채 재조회가 실패하면 표 위에 낡은 목록 배너 */}
      {staleBanner}
      {/* WD-634·WD-658: --k = 헤더 선언 폭 합 + 선언 폭 없는 칸(이름) 1rem 여백. 남는 폭 R = 100cqw − --k 은 태그가 0.35 몫, 나머지는 이름이 쓴다. */}
      <div className="@container [--k:calc(2rem_+_6.25rem_+_5rem_+_7rem_+_6rem_+_6.75rem_+_9.75rem_+_1rem)] rounded-md border">
        <Table
          aria-label="데이터셋 목록"
          // WD-1415: 가상화 중에는 DOM 에 일부 행만 있으므로 전체 행 수(머리 행 포함)를 보조기술에 알린다
          aria-rowcount={virtualRows ? datasets.length + 1 : undefined}
          {...tableProps}
        >
          <TableHeader>
            <TableRow aria-rowindex={virtualRows ? 1 : undefined}>
              {/* WD-1255: 즐겨찾기 열 머리글 — 스크린리더 표 모드에서 열 이름을 읽히게 sr-only 로 이름을 둔다 */}
              <TableHead className="w-[2rem]"><span className="sr-only">즐겨찾기</span></TableHead>
              <SortableHeader
                direction={sortKey === 'name' ? sortOrder : 'none'}
                onSort={() => toggleSort('name')}
                // WD-2045: 다른 칸은 폭을 선언하고 이름만 남는 폭을 받아, 표가 좁아지면 이름이 가장 먼저 줄었다.
                // 이름 머리글에 바닥 폭을 둬 모자라면 표가 가로 스크롤되게 한다. 선언 폭이 아니라 바닥이라 --k 에는 넣지 않는다.
                className="min-w-[8rem]"
              >
                이름
                <SortPendingIcon show={pendingSortColumn === 'name'} />
              </SortableHeader>
              <TableHead className="w-[6.25rem]">보안 등급</TableHead>
              <TableHead className="w-[5rem]">태그</TableHead>
              <TableHead className="w-[7rem]">유형</TableHead>
              <TableHead className="w-[6rem]">카테고리</TableHead>
              <SortableHeader
                className="w-[6.75rem]"
                direction={sortKey === 'createdAt' ? sortOrder : 'none'}
                onSort={() => toggleSort('createdAt')}
              >
                생성일
                <SortPendingIcon show={pendingSortColumn === 'createdAt'} />
              </SortableHeader>
              {/* WD-1255: 작업 열 머리글 — 스크린리더 표 모드에서 열 이름을 읽히게 sr-only 로 이름을 둔다 */}
              <TableHead className="w-[9.75rem]"><span className="sr-only">작업</span></TableHead>
            </TableRow>
          </TableHeader>
          <tbody ref={setTbodyEl} {...bodyProps}>
            {bodyState === 'loading' ? (
              <TableSkeletonRows columns={8} rows={5} />
            ) : bodyState === 'offline' ? (
              // WD-982: placeholder 갈래는 실제 오프라인일 때만 — 온라인인데 다음 쪽 재시도가 탭 숨김으로 멈춘 paused 에서는 이전 행을 그대로 둔다.
              // WD-982: 오프라인에서 쪽을 옮기면 placeholder 로 datasetsData 가 차 있어도 새 쪽은 못 받는 중이므로 흐린 이전 행 대신 안내를 보인다(페이지네이션은 표 밖이라 남는다).
              // 데이터 없는 paused 쿼리 중 실제 오프라인만 여기로 온다 — 온라인인데 paused(탭 숨김으로 재시도 멈춤)면 위 스켈레톤 분기가 받는다.
              // 데이터 없는 paused 쿼리(오프라인)는 isLoading 도 isError 도 아니라 빈 분기(「데이터셋이 없습니다」)로 떨어지므로 오류·빈 분기보다 먼저 잡는다(WD-966).
              // 실패가 아닌 중립 대기 상태라 alert(assertive) 대신 TableEmptyRow 의 role=status(polite)로 알린다.
              // 검색어·emptyAction 은 넘기지 않아 안내 문구만 보이고 버튼은 없다 — 연결되면 자동으로 다시 불러오므로 눌러서 할 일이 없다. 이전 데이터가 있으면 목록을 유지한다.
              <TableEmptyRow colSpan={8} message={offlineListMessage('데이터셋')} />
            ) : bodyState === 'error' ? (
              // 조회 실패를 「데이터셋이 없습니다」로 그리지 않는다 — 서버·권한 오류를 데이터가 없다고 오해하게 된다(WD-146).
              // 보이는 행이 있는 재조회 실패는 이 분기를 지나 아래 목록 분기가 그 데이터를 그대로 그린다(WD-1422).
              <TableErrorRow
                colSpan={8}
                className="py-12 font-medium"
                // 문구·tone(403 은 muted 권한 안내)은 다른 목록과 같은 공용 규칙으로 정한다(WD-990).
                {...listLoadErrorProps(datasetsError, '데이터셋')}
                action={(retryAction || resetFiltersAction) && (
                  <div className="flex flex-wrap justify-center gap-x-2 [&>button]:mt-3">
                    {retryAction}
                    {resetFiltersAction}
                  </div>
                )}
              />
            ) : bodyState === 'rows' ? (
              // WD-1415: 행 목록은 따로 그린다 — 스크롤로 보이는 범위가 바뀔 때 페이지 전체가 아니라 이 목록만 다시 그려지게.
              // 인쇄도 화면 근처 행만 나온다(가상화 중, 30행 초과일 때) — 리뷰에서 받아들인 제약.
              <DatasetRowsWindow
                datasets={datasets}
                tbody={tbodyEl}
                canDelete={canDeleteDataset}
                pinnedIds={pinnedRowIds}
                onOpen={handleOpen}
                onToggleFavorite={handleToggleFavorite}
                onPreview={handlePreview}
                onProfile={handleProfile}
                onExport={handleExport}
                onDelete={handleDelete}
              />
            ) : (
              <TableEmptyRow
                colSpan={8}
                resetFocusRef={searchInputRef}
                // 임시가 숨겨진 상태면 0건이어도 임시 데이터셋은 있을 수 있다 — 어디서 보는지 함께 알린다(WD-754).
                // 필터로 걸러져 0건이면 「조건에 맞는」 문구를 쓴다 — 데이터가 없는 게 아니라 조건에 맞는 게 없다는 뜻이다(WD-879).
                // 임시 안내(emptyTempHint)는 상황별로 달라 위에서 따로 만든다 — 규칙은 그쪽 주석 참고.
                // 검색어가 있으면 TableEmptyRow 가 검색 결과 안내를 대신 보이므로 아래 아이콘·제목·설명은 쓰이지 않는다.
                // WD-1579: 검색 0건(아이콘 + 굵은 제목 + 안내 + 버튼)과 같은 4요소로 맞춘다 — 제목(message)은 「없다」만 말하고,
                // 임시 안내·기본 설명은 같은 status 안 설명 줄(description)로 둬 함께 낭독되되 제목 노드에 섞이지 않게 한다.
                // 설명 줄 규칙은 위 emptyDescription 주석 참고.
                message={filtersActive ? '조건에 맞는 데이터셋이 없습니다.' : '데이터셋이 없습니다.'}
                description={emptyDescription}
                icon={filtersActive ? FilterX : Database}
                searchKeyword={search || undefined}
                onResetSearch={search ? () => { patchParams({ q: null, page: null }); } : undefined}
                // 만들 권한이 없으면 안내 문구만 둔다 — "데이터셋이 없습니다." 는 버튼 없이도 그대로 읽힌다(WD-144)
                emptyAction={
                  // 검색어가 있으면 TableEmptyRow 가 검색 안내만 보이고 emptyAction 은 쓰지 않는다
                  filtersActive ? (
                    // 필터 때문에 비었으면 만들기 대신 필터를 풀어 다시 보게 한다(WD-879)
                    <Button size="sm" variant="outline" onClick={resetFilters}>
                      필터 초기화
                    </Button>
                  ) : noFiltersActive && canWriteDataset ? (
                    <Button size="sm" variant="outline" onClick={() => setTypeModalOpen(true)}>
                      <Plus className="h-4 w-4" />
                      새 데이터셋 만들기
                    </Button>
                  ) : undefined
                }
              />
            )}
          </tbody>
        </Table>
      </div>

      <SimplePagination
        page={page}
        totalPages={totalPages}
        onPageChange={(p) => patchParams({ page: p === 0 ? null : p })}
        totalElements={totalElements}
        pageSize={size}
        onPageSizeChange={(newSize) => {
          patchParams({ size: newSize === 10 ? null : newSize, page: null });
        }}
      />

      {/* Dataset Preview Dialog */}
      {previewDatasetId !== null && (
        <DatasetPreviewSheet
          datasetId={previewDatasetId}
          datasetName={previewDatasetName}
          open={previewOpen}
          onOpenChange={(open) => {
            setPreviewOpen(open);
            if (!open) setPreviewDatasetId(null);
          }}
        />
      )}

      {/* Export Dialog (refs #95) — 호버 액션 '내보내기' 버튼에서 트리거 */}
      {exportDatasetId !== null && (
        <ExportDialog
          datasetId={exportDatasetId}
          datasetName={exportDatasetName}
          open={exportOpen}
          onOpenChange={(open) => {
            setExportOpen(open);
            if (!open) setExportDatasetId(null);
          }}
        />
      )}

      {/* 데이터셋 생성 유형 선택 모달 — 선택 완료 시 URL 쿼리로 유형을 전달하며 생성 폼으로 이동 */}
      <DatasetTypeModal
        open={typeModalOpen}
        onOpenChange={setTypeModalOpen}
        onSelect={(s: DatasetTypeSelection) =>
          navigate(`/data/datasets/new?storageType=${s.storageType}&originType=${s.originType}`)
        }
      />
    </div>
  );
}
