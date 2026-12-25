import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Circle,
  Clock,
  Terminal,
  XCircle,
} from 'lucide-react';
import { memo, useDeferredValue, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';

import { Badge } from '../../components/ui/badge';
import { Button } from '../../components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '../../components/ui/card';
import { Label } from '../../components/ui/label';
import { LoadMoreFailure, LoadMoreOfflineNotice } from '../../components/ui/load-more-failure';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../components/ui/select';
import { Separator } from '../../components/ui/separator';
import { Skeleton } from '../../components/ui/skeleton';
import { DelayedStatus } from '../../components/ui/table-empty';
import { activityItemKey, flattenActivityPages, hasActivityFeedDrift, useActivityFeed } from '../../hooks/queries/useDashboard';
import { useNextPageFailure } from '../../hooks/useNextPageFailure';
import { offlineListMessage, useOfflinePaused } from '../../hooks/useOnlineStatus';
import { useRemovedItemFocus } from '../../hooks/useRemovedItemFocus';
import { LOAD_FAILURE_FOCUS_SELECTOR } from '../../lib/focus-lost';
import { FOCUS_RING_INSET } from '../../lib/focus-ring';
import { timeAgo } from '../../lib/formatters';
import { cn } from '../../lib/utils';
import type { ActivityItem } from '../../types/dashboard';
import { HomeLoadError } from './HomeLoadError';

/**
 * 활동 이벤트 유형(eventType) 문자열에 따라 행 앞 아이콘·색을 고른다 — 실패·경고·성공·실행 중은 색으로, 그 밖은 중립 점으로 구분한다.
 * 홈 분리(WD-1392) 때 HomePage 에서 이 카드로 옮겼고 동작은 그대로다.
 */
function ActivityIcon({ eventType }: { eventType: string }) {
  const t = eventType.toUpperCase();
  if (t.includes('FAIL') || t.includes('ERROR')) return <XCircle className="h-4 w-4 text-destructive shrink-0" />;
  if (t.includes('WARN')) return <AlertTriangle className="h-4 w-4 text-warning shrink-0" />;
  if (t.includes('SUCCESS') || t.includes('COMPLETED')) return <CheckCircle2 className="h-4 w-4 text-success shrink-0" />;
  if (t.includes('RUN') || t.includes('START')) return <Terminal className="h-4 w-4 text-info shrink-0" />;
  return <Circle className="h-4 w-4 text-muted-foreground shrink-0" />;
}

/**
 * 활동 행을 눌렀을 때 갈 주소 (WD-1958).
 * PIPELINE 활동은 id 가 실행 id, entityId 가 파이프라인 id 라 그 실행 화면으로, 그 밖(DATASET)은 entityId 의 데이터셋 화면으로 간다.
 */
function activityHref(item: ActivityItem): string {
  return item.entityType === 'PIPELINE'
    ? `/pipelines/${item.entityId}/executions/${item.id}`
    : `/data/datasets/${item.entityId}`;
}

/**
 * 활동 피드 한 행 — memo. props 는 item(서버 응답 객체, 같은 항목이면 참조가 같다)과 tick 두 개다.
 * tick 은 본문에서 읽지 않고 memo 비교용으로만 받는다 — 같은 필터의 첫 쪽(전체)을 다시 조회한 응답이 왔을 때만 값이 바뀌어
 * 상대 시간(「방금 전」)을 다시 계산시킨다. 필터 클릭·placeholder 전환·흐림 처리·다음 쪽 추가로 카드가 다시 렌더돼도
 * item 참조와 tick 이 같으므로 이미 그려진 행은 건너뛴다 (WD-1392).
 * 흐림(opacity)은 행이 아니라 부모 래퍼에만 걸어 행 props 가 바뀌지 않게 한다.
 */
const ActivityRow = memo(function ActivityRow({ item }: { item: ActivityItem; tick: number }) {
  // 상대 시간(「방금 전」·「3분 전」)은 렌더 때 현재 시각으로 계산한다. 재조회가 같은 응답이면 item 참조가 그대로(structural sharing)라
  // memo 가 행을 건너뛰어 시간이 굳는다 — 재조회 때만 바뀌는 tick prop(본문에서는 안 쓰고 memo 비교용)으로 그때 다시 렌더시킨다.
  const relativeTime = timeAgo(item.occurredAt);
  return (
    // WD-1958: 행 전체가 대상 화면 링크 — 새 탭 열기·키보드가 그대로 된다. 초점 링은 스크롤 상자에 잘리지 않게 안쪽(inset)
    <Link
      to={activityHref(item)}
      // 초점을 가진 행이 사라졌을 때 이웃 행을 찾는 표지
      data-activity-row
      // WD-755: 행 아래 선은 row-divider(design-tokens §1-7)
      className={`flex items-start gap-2.5 py-2 row-divider row-hover ${FOCUS_RING_INSET} ${
        !item.isResolved ? 'border-l-2 border-l-destructive pl-2.5' : 'pl-[12px]'
      }`}
    >
      <div className="mt-0.5">
        <ActivityIcon eventType={item.eventType} />
      </div>
      <div className="flex-1 min-w-0">
        {/* WD-1534: 제목을 2줄로 제한(line-clamp-2)해 긴 제목이 3줄 이상으로 늘어 행 높이가 들쭉날쭉해지지 않게 한다.
            break-words 는 공백 없는 긴 단어도 칸 밖으로 넘치지 않고 2줄 안에서 끊기게 유지하고,
            잘린 전체 제목은 title(hover)로 볼 수 있게 한다(설명의 WD-1003 과 같은 방식). */}
        <p className="text-sm leading-tight break-words line-clamp-2" title={item.title}>{item.title}</p>
        {item.description && (
          // 말줄임된 설명을 마우스 올리면 전체로 볼 수 있게 title 부여(WD-1003)
          <p className="text-xs text-muted-foreground mt-0.5 truncate" title={item.description}>{item.description}</p>
        )}
        <div className="flex items-center gap-2 mt-1">
          {!item.isResolved && (
            <Badge variant="destructive" className="text-xs h-4 px-1.5">미해결</Badge>
          )}
          <span className="text-[11px] text-muted-foreground flex items-center gap-1">
            <Clock className="h-3 w-3" />
            {relativeTime}
          </span>
        </div>
      </div>
    </Link>
  );
});

/**
 * 홈의 활동 피드 카드(ZONE 5) — 필터 state·조회·무한 스크롤을 이 카드 안에 가둔다 (WD-1392).
 * 이전에는 필터 state 가 HomePage 에 있어 유형 칩·상태 선택을 누를 때마다 홈 전체(건강 상태·최근 카드 등 수천 노드)가
 * 다시 렌더돼 4x CPU 제한에서 INP 가 나빠졌다. 이제 클릭은 이 카드만 다시 그린다.
 * memo: 부모(HomePage)가 다른 이유로 다시 렌더돼도 props(권한 둘·파이프라인 개수)가 같으면 카드는 건너뛴다.
 * 동작·DOM 은 분리 전과 같다.
 */
export const ActivityFeedCard = memo(function ActivityFeedCard({
  canReadPipeline,
  canWritePipeline,
  pipelineTotal,
}: {
  canReadPipeline: boolean;
  /** 파이프라인 생성 권한 — 「새 파이프라인」 버튼(/pipelines/new)은 쓰기 권한이 있을 때만 */
  canWritePipeline: boolean;
  /** 홈 건강 상태의 파이프라인 총 개수 — 0 이면 아직 만든 게 없는 것, undefined 는 모름(목록으로 안내) */
  pipelineTotal: number | undefined;
}) {
  // 빈 상태 버튼(「새 파이프라인」·「파이프라인 목록」) 이동용 — 카드가 navigate 를 직접 쓴다(부모에서 함수를 받으면 memo 가 깨진다)
  const navigate = useNavigate();

  // 활동 피드: 필터 상태만 보관. 페이지는 useInfiniteQuery가 내부적으로 관리한다 (이슈 #226).
  const [selectedTypeFilter, setTypeFilter] = useState('');
  // 「파이프라인」 필터는 조회 권한이 있을 때만 있다 — 권한이 빠진 뒤 남은 선택값은 「전체」로 본다(WD-272)
  const typeFilter = selectedTypeFilter === 'PIPELINE' && !canReadPipeline ? '' : selectedTypeFilter;
  const [severityFilter, setSeverityFilter] = useState('');
  // 필터를 바꾼 결과로 낭독할 건수 — 'pending' 은 새 조건의 조회가 끝나기를 기다리는 중, null 은 낭독할 것이 없음.
  // 사용자가 바꾼 결과만 한 번 알린다: 홈 첫 로드와 배경 갱신으로 달라진 건수까지 읽으면 다른 카드를 보는 중에 끼어든다 (WD-1990)
  const [countToAnnounce, setCountToAnnounce] = useState<number | 'pending' | null>(null);
  // 활동 피드 필터의 이름 연결용 id — 하드코딩 id 는 충돌할 수 있어 useId 로 만든다(WD-339)
  const activityFilterId = useId();
  const {
    data: activityFeedPages,
    isLoading: isActivityLoading,
    isError: isActivityError,
    // 「더 보기」 실패 안내의 문구·재낭독에 쓴다 (WD-1878)
    error: activityError,
    errorUpdatedAt: activityErrorUpdatedAt,
    refetch: refetchActivity,
    fetchNextPage,
    hasNextPage,
    isFetchingNextPage,
    // 데이터가 있는 상태에서 다음 쪽 조회가 실패한 상태 — 안내와 「다시 시도」를 보인다 (WD-1392 리뷰 후속)
    isFetchNextPageError,
    isFetching: isActivityFetching,
    isPaused: isActivityPaused,
    // 새 조건을 처음 불러오는 동안 이전 조건 목록이 placeholder 로 남아 있는 상태 (WD-1392)
    isPlaceholderData,
    dataUpdatedAt: activityUpdatedAt,
  } = useActivityFeed({
    size: 20,
    type: typeFilter || undefined,
    severity: severityFilter || undefined,
  });

  // 오프라인(재시도 멈춤)에서 필터를 바꾸면 새 조건 조회가 paused 인 채 이전 조건 행만 placeholder 로 남는다 —
  // 안내 없이 흐린 비활성 행이 영원히 보이지 않도록 연결 대기 안내로 바꾼다. 연결되면 자동 재조회로 풀린다 (WD-1392)
  const { offline: activityOffline, waiting: activityWaiting } = useOfflinePaused({
    data: activityFeedPages,
    isPaused: isActivityPaused,
    isPlaceholderData,
  });

  // 모든 페이지의 items를 평탄화 — 서버가 오프셋 페이징이라 페이지 사이에 새 활동이 끼면 경계 항목이
  // 다음 페이지에 다시 오므로 키(eventType-id) 중복은 첫 등장만 남긴다 (WD-1312)
  const activityItems = useMemo(
    () => flattenActivityPages(activityFeedPages?.pages ?? []),
    [activityFeedPages],
  );
  // 목록(행)은 한 박자 늦게 따라가게 한다 — 캐시된 여러 페이지 조건으로 돌아갈 때 클릭 commit 이 수십 행을 새로 그리면
  // INP 가 길어진다. 클릭 commit 은 칩(aria-pressed)만 바꾸고, 행 교체는 뒤따르는 낮은 우선순위 렌더에서 한다 (WD-1392)
  const deferredItems = useDeferredValue(activityItems);
  // 목록이 아직 이전 「필터」의 것인 구간 — placeholder 와 똑같이 취급한다. 같은 필터에서 다음 페이지가 붙는 지연은 해당 없다
  // (그 동안 흐림·aria-busy 가 깜빡이지 않게 목록 참조가 아니라 필터 키로 비교한다)
  const filterKey = `${typeFilter}|${severityFilter}`;
  const listFilterKey = useDeferredValue(filterKey);
  const listLagging = listFilterKey !== filterKey;
  // 필터가 바뀌어 뒤처진 동안에만 이전 목록을 보이고, 같은 필터의 첫 로드·다음 페이지 추가는 즉시 반영한다
  // (첫 로드에 deferred 빈 목록이 보여 「활동 내역이 없습니다」가 깜빡이거나 sentinel 이 늦게 붙는 일을 막는다)
  // 단, 뒤처진 이전 목록이 0건이면 그대로 쓰지 않는다 — 비어 있는 목록에는 늦춰 줄 만큼의 비용이 없고,
  // 쓰면 현재 필터의 행이 있는데도 빈 상태 안내(또는 골격)가 한 번 번쩍인다 (WD-1392 리뷰 후속)
  const listItems = listLagging && deferredItems.length > 0 ? deferredItems : activityItems;
  // 「총 N건」은 가장 최근에 받은 페이지의 값 — 첫 페이지 값은 새 활동이 끼면 옛 값이 된다 (WD-1312)
  const activityTotalCount = activityFeedPages?.pages.at(-1)?.totalCount;

  // 페이지 사이에 목록이 바뀌었으면(드리프트) 모든 페이지를 한 시점 기준으로 다시 불러온다.
  // 다시 불러온 뒤에도 계속 어긋나거나(서버가 계속 바뀜) 다시 불러오기가 실패해도 무한 반복하지 않도록,
  // 시도했을 때의 페이지 수를 기억해 같은 페이지 수에서는 한 번만 시도한다. 사용자가 다음 페이지를 더 불러
  // 페이지 수가 늘면 그 페이지로 다시 어긋날 수 있으니 한 번 더 시도하고, 일치로 돌아오면 기록을 지운다 (WD-1312 리뷰 후속)
  // 드리프트 판정은 페이지 데이터가 바뀔 때만 한다 — isFetching 만 바뀐 재실행에서 다시 훑지 않게 (WD-1312 리뷰 후속)
  const activityPageCount = activityFeedPages?.pages.length ?? 0;
  const activityFeedDrift = useMemo(
    () => !!activityFeedPages && hasActivityFeedDrift(activityFeedPages.pages),
    [activityFeedPages],
  );
  // 조회가 정말 끝났는지 — 오프라인이면 재조회가 멈춘 채(paused) isFetching 만 거짓이 되므로 둘을 함께 본다.
  // 멈춘 조회를 끝난 것으로 읽으면 아직 옛 값인 목록·건수를 새 결과로 다루게 된다 (WD-1990 리뷰 후속)
  const activitySettled = !isActivityFetching && !isActivityPaused;
  // 다음 쪽 실패 안내는 배경 재조회가 쿼리의 실패 표시를 지워도 다음 쪽이 붙거나 필터가 바뀔 때까지 남긴다.
  // 남아 있는 동안에는 sentinel 도 두지 않아 저절로 다시 부르지 않는다 (WD-1878)
  const nextPageFailure = useNextPageFailure({
    isFetchNextPageError,
    settled: activitySettled,
    error: activityError,
    errorUpdatedAt: activityErrorUpdatedAt,
    pageCount: activityPageCount,
    hasNextPage,
    resetKey: filterKey,
  });
  const hasNextPageFailure = nextPageFailure !== null;

  // 0 = 아직 시도 안 함(페이지 수는 늘 1 이상)
  const driftRefetchedAtPagesRef = useRef(0);
  useEffect(() => {
    if (!activityFeedDrift) {
      driftRefetchedAtPagesRef.current = 0;
      return;
    }
    // 다른 fetch(알림 무효화 등)가 도는 중이면 끝난 뒤 다시 본다 — isFetching 이 의존성이라 끝나면 재실행된다 (WD-1312)
    // placeholder(이전 조건 목록)는 새 조건의 드리프트가 아니다 — 새 조건 응답이 오면 그때 판정한다 (WD-1392)
    if (isActivityFetching || isPlaceholderData) return;
    if (activityPageCount <= driftRefetchedAtPagesRef.current) return;
    driftRefetchedAtPagesRef.current = activityPageCount;
    void refetchActivity();
  }, [activityFeedDrift, activityPageCount, isActivityFetching, isPlaceholderData, refetchActivity]);

  // 유형·상태 필터가 하나라도 걸려 있는지 — 0건일 때 「데이터 자체가 없음」과 「필터 때문에 비었음」을 구분한다(WD-875)
  const activityFiltersActive = !!typeFilter || !!severityFilter;

  // 필터를 바꾸면 스크롤을 맨 위로 되돌린다 — 이전 조건 목록을 남겨 둔 채 새 목록으로 바뀌므로, 아래로 스크롤한 위치가
  // 그대로 남으면 새 조건의 중간부터 보이거나 곧바로 다음 페이지 감지가 걸린다. 같은 핸들러에서 해야 한 번의 커밋에 반영된다 (WD-1392)
  const activityScrollRef = useRef<HTMLDivElement>(null);

  function applyFilter(type: string, severity: string) {
    if (type !== typeFilter || severity !== severityFilter) {
      if (activityScrollRef.current) activityScrollRef.current.scrollTop = 0;
      setCountToAnnounce('pending');
    }
    setTypeFilter(type);
    setSeverityFilter(severity);
  }

  const feedStale = isPlaceholderData || listLagging;

  // 낭독할 건수 정하기 — 조회가 끝난 뒤의 값으로 정한다. 캐시된 조건으로 돌아가면 옛 건수가 먼저 보이고 다시 조회되므로,
  // 도는 중이나 오프라인으로 멈춘 동안에 읽으면 틀린 건수가 들린다. 정한 뒤 건수가 달라지면(배경 갱신) 낭독을 거둔다.
  // 렌더 중 setState 는 React 공식 파생 패턴(아래 timeTick 과 같다) (WD-1990)
  if (countToAnnounce !== null && activityTotalCount != null && !feedStale) {
    if (countToAnnounce === 'pending') {
      if (activitySettled) setCountToAnnounce(activityTotalCount);
    } else if (countToAnnounce !== activityTotalCount) {
      setCountToAnnounce(null);
    }
  }

  // 흐린 이전 목록은 휠로 스크롤할 수 있어(pointer-events 를 막지 않는다) applyFilter 의 맨 위 되돌림이 새 조건 응답 전에
  // 사용자가 다시 내린 스크롤로 무효가 될 수 있다. 새 조건의 목록이 처음 보이는 순간(stale → 아님)에 한 번 더 맨 위로 맞춘다 —
  // 새 행이 중간부터 열리거나 sentinel 이 곧바로 보여 요청하지 않은 page=1 을 부르는 일을 막는다.
  // useLayoutEffect: 그려지기 전에 되돌려 위치가 번쩍이지 않고, sentinel 을 거는 effect 보다 먼저 실행돼 관찰이 맨 위 기준으로 시작한다 (WD-1392 리뷰 후속)
  const wasFeedStaleRef = useRef(false);
  useLayoutEffect(() => {
    if (wasFeedStaleRef.current && !feedStale && activityScrollRef.current) {
      activityScrollRef.current.scrollTop = 0;
    }
    wasFeedStaleRef.current = feedStale;
  }, [feedStale]);

  // 「다시 시도」 잠금: 같은 무한 쿼리의 조회가 도는 중(isActivityFetching — 다음 쪽 조회, 백그라운드·드리프트 다시 불러오기 모두 포함)이거나 연결 대기(paused) 중.
  // sentinel 과 같은 규칙(isActivityFetching) — fetchNextPage 가 진행 중인 refetch 를 취소해 낡은 페이지 위에 이어 붙이지 않게 한다.
  // 오프라인에서 누르면 조회가 멈춘 채(paused) 남으므로 연결될 때까지 잠그고, 아래 LoadMoreOfflineNotice 가 이유를 알린다
  const retryLocked = !activitySettled;

  // 행 상대 시간 갱신용 tick — 「같은 필터의 기존 쪽을 다시 조회한 응답」이 올 때만 바뀐다 (WD-1392 리뷰).
  // 필터를 바꿀 때(placeholder·캐시 복귀)와 다음 쪽을 붙일 때는 dataUpdatedAt 이 달라져도 tick 을 건드리지 않아,
  // 그때 이미 그려진 행이 다시 렌더되지 않는다(새로 붙는 쪽의 행만 그려진다). 쪽 수가 늘어난 변화는 다음 쪽 추가로 본다.
  // seen = 마지막으로 본 dataUpdatedAt, pages = 마지막으로 본 쪽 수. 렌더 중 setState 는 React 공식 파생 패턴.
  const [timeTick, setTimeTick] = useState({
    key: filterKey,
    seen: activityUpdatedAt,
    pages: activityPageCount,
    tick: activityUpdatedAt,
  });
  if (!isPlaceholderData && activityFeedPages) {
    if (timeTick.key !== filterKey) {
      setTimeTick({ key: filterKey, seen: activityUpdatedAt, pages: activityPageCount, tick: timeTick.tick });
    } else if (timeTick.seen !== activityUpdatedAt || timeTick.pages !== activityPageCount) {
      const appended = activityPageCount > timeTick.pages;
      setTimeTick({
        key: filterKey,
        seen: activityUpdatedAt,
        pages: activityPageCount,
        tick: appended ? timeTick.tick : activityUpdatedAt,
      });
    }
  }

  // sentinel 감지: 하단 sentinel이 시야에 들어오면 다음 페이지 자동 fetch.
  // 컨테이너 내부 스크롤(`h-[32rem]`)이므로 root를 스크롤 컨테이너로 지정해야 한다.
  const activitySentinelRef = useRef<HTMLDivElement>(null);
  // 「필터 초기화」 후 포커스를 옮길 유형 「전체」 버튼 (WD-875)
  const typeAllButtonRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const sentinel = activitySentinelRef.current;
    const root = activityScrollRef.current;
    // 어떤 fetch(다음 페이지·드리프트 다시 불러오기 등)든 도는 중에는 다음 페이지를 부르지 않는다 —
    // fetchNextPage 가 진행 중인 refetch 를 취소해 낡은 페이지 위에 이어 붙이지 않게 (WD-1312)
    // placeholder 동안은 이전 조건의 hasNextPage 라 새 조건 page=1 을 잘못 부르게 된다 — 새 조건 page=0 이 온 뒤에만 관찰한다 (WD-1392)
    // 다음 쪽 조회가 실패한 동안에는 관찰하지 않는다 — sentinel 이 여전히 보여 안내 없이 재시도를 되풀이하지 않게,
    // 「다시 시도」 버튼으로만 이어 받는다 (WD-1392 리뷰 후속)
    if (!sentinel || !root || !hasNextPage || isActivityFetching || feedStale || hasNextPageFailure) return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) {
          fetchNextPage();
        }
      },
      { root, rootMargin: '100px' },
    );
    io.observe(sentinel);
    return () => io.disconnect();
  }, [hasNextPage, isActivityFetching, feedStale, hasNextPageFailure, fetchNextPage, activityItems.length]);

  // 초점을 가진 실패 안내가 사라지면(「다시 시도」 성공, 배경 재조회로 더 받을 쪽이 없어짐) 스크롤 상자가 받는다 —
  // 안내는 특정 행에 속하지 않으므로 행 링크가 아니라 읽던 자리인 스크롤 상자로
  // 돌려보낸다 (WD-1958). 사용자가 다른 곳으로 옮긴 초점은 훅이 빼앗지 않는다 (WD-1878)
  const failureFocus = useRemovedItemFocus({
    selector: LOAD_FAILURE_FOCUS_SELECTOR,
    fallbackFocusRef: () => {
      // 초점을 받는 동안만 tabindex 를 둔다 — 늘 -1 이면 브라우저가 스크롤 상자에 주는 Tab 초점이 없어진다
      activityScrollRef.current?.setAttribute('tabindex', '-1');
      // 목록이 비어 상자째 사라졌으면 행과 같은 자리(유형 「전체」)가 받는다 (WD-1958)
      return activityScrollRef.current ?? typeAllButtonRef.current;
    },
  });
  // 행이 링크라 초점을 가진다 — 배경 재조회로 그 행이 받은 범위 밖으로 밀려 사라지면 같은 자리의 이웃 행으로 옮긴다 (WD-1958).
  // 실패 안내와 선택자를 나눈다 — 안내가 사라졌을 때 행이 아니라 스크롤 상자로 가는 동작(WD-1878)을 지키려고.
  // 목록이 비면 이웃이 없으므로 늘 있는 유형 「전체」 버튼이 받는다(「필터 초기화」 뒤와 같은 자리)
  const rowFocus = useRemovedItemFocus({ selector: '[data-activity-row]', fallbackFocusRef: typeAllButtonRef, preventScroll: true });

  // 본문 분기 조건에 이름을 붙인다 — 동작은 그대로, 아래 삼항이 이름으로 읽히게 한다 (WD-1392)
  // 새 조건의 placeholder 가 0건인 상태: 응답 전에 「조건에 맞는 활동이 없습니다」를 잘못 알리지 않도록 Skeleton 으로 가린다.
  // deferred 지연(listLagging)만으로는 켜지 않는다 — 그때는 현재 필터의 목록이 이미 있어 골격이 번쩍일 이유가 없다.
  // feedStale: 화면의 목록이 현재 필터의 것이 아닌 모든 구간(placeholder 이거나 deferred 로 아직 이전 목록).
  // 이 동안은 총 건수·끝 안내·sentinel 을 새 조건의 것처럼 보이지 않게 숨기고 목록은 흐리게 둔다
  const isStaleEmpty = isPlaceholderData && listItems.length === 0;
  // activityWaiting: 온라인인데 받은 목록 없이 조회가 멈춘 순간(탭 숨김 등) — 빈 상태 안내 대신 골격 (useOfflinePaused 문서)
  const showSkeleton = isActivityLoading || isStaleEmpty || activityWaiting;
  // 보여줄 데이터가 없는 채 조회가 실패했을 때만 오류 화면. v5 는 오류 상태에서 placeholder 를 쓰지 않아 이전 목록이 남지 않는다.
  // 데이터가 있는 상태의 실패(다음 쪽 조회)는 목록을 지우지 않고 아래 LoadMoreFailure 로 알린다
  const showError = isActivityError && !activityFeedPages;

  return (
    <Card className="lg:col-span-2 py-2 gap-1 flex flex-col card-hover">
      <CardHeader className="px-3 pb-0">
        <div className="flex items-center justify-between">
          <CardTitle className="text-sm font-semibold flex items-center gap-2">
            <Activity className="h-4 w-4 text-muted-foreground" />
            {/* h2: ZONE 5 활동 피드 (페이지 1단계 섹션) */}
            <h2 className="text-sm font-semibold m-0">활동 피드</h2>
          </CardTitle>
          {/* placeholder 동안의 총 건수는 이전 조건의 값이라 숨긴다 (WD-1392) */}
          {activityTotalCount != null && !feedStale && (
            // WD-1990: 필터를 바꾼 결과 건수는 role=status 영역에 그려 화면 낭독기에 몇 건인지 알린다.
            // 0건은 영역 밖에 둔다 — 그때는 아래 빈 상태 안내가 낭독되므로 두 번 읽히지 않게.
            // 필터를 바꿀 때마다 pending 을 거쳐 영역이 다시 마운트되므로 건수가 같아도 새로 낭독된다.
            countToAnnounce === activityTotalCount && activityTotalCount > 0 ? (
              <DelayedStatus className="text-xs text-muted-foreground">
                총 {activityTotalCount}건
              </DelayedStatus>
            ) : (
              <span className="text-xs text-muted-foreground">총 {activityTotalCount}건</span>
            )
          )}
        </div>
        {/* Filters */}
        <div className="flex flex-wrap items-center gap-3 pt-1">
          {/* WD-339: 유형 버튼은 그룹 이름 「유형」과 aria-pressed 로 선택 상태를 알린다 — 색만으로는 스크린리더가
              지금 어떤 유형으로 걸렀는지 알 수 없었다. */}
          <div role="group" aria-labelledby={`${activityFilterId}-type`} className="flex items-center gap-1.5">
            <span id={`${activityFilterId}-type`} className="text-xs text-muted-foreground">유형</span>
            {[
              { label: '전체', value: '' },
              // 파이프라인 필터는 조회 권한이 있을 때만 — 없으면 서버가 파이프라인 이벤트를 싣지 않아 늘 빈 결과다(WD-272)
              ...(canReadPipeline ? [{ label: '파이프라인', value: 'PIPELINE' }] : []),
              { label: '데이터셋', value: 'DATASET' },
            ].map((opt) => (
              <Button
                key={opt.value}
                ref={opt.value === '' ? typeAllButtonRef : undefined}
                variant={typeFilter === opt.value ? 'default' : 'outline'}
                aria-pressed={typeFilter === opt.value}
                size="sm"
                // WD-897: h-6(24px)을 뺀다 — size="sm" 규칙이 32px 를 주므로 최소 히트 영역을 채우고 상태 선택 상자와 높이가 같아진다.
                className="text-xs px-2"
                onClick={() => applyFilter(opt.value, severityFilter)}
              >
                {opt.label}
              </Button>
            ))}
          </div>
          <div className="flex items-center gap-1.5">
            <Label htmlFor={`${activityFilterId}-severity`} className="text-xs font-normal text-muted-foreground">
              상태
            </Label>
            <Select
              value={severityFilter || 'ALL'}
              onValueChange={(v) => applyFilter(typeFilter, v === 'ALL' ? '' : v)}
            >
              {/* WD-339: 옆 「상태」 레이블과 연결 — 없으면 이름 없는 콤보박스(값 「전체」만)로 읽혔다 */}
              {/* WD-897: className h-6 은 shadcn 의 data-[size=default]:h-9 에 져서 36px 가 됐다 —
                  size="sm"(data-[size=sm]:h-8 = 32px)으로 유형 칩과 높이를 맞추고 h-6 은 뺀다. */}
              <SelectTrigger id={`${activityFilterId}-severity`} size="sm" className="text-xs w-[80px] px-2">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {/* WD-1938: 「경고」는 두지 않는다 — 서버 피드가 WARNING 을 내지 않아 고르면 늘 0건이다 */}
                <SelectItem value="ALL">전체</SelectItem>
                <SelectItem value="CRITICAL">실패</SelectItem>
                <SelectItem value="INFO">정보</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>
      </CardHeader>
      <Separator />
      <CardContent className="px-3 pt-1 pb-2">
        {activityOffline ? (
          // 실패가 아닌 중립 대기 상태라 role=status 로 알린다. Skeleton·흐린 이전 행보다 먼저 본다 (WD-1392)
          <DelayedStatus className="py-8 text-center text-sm text-muted-foreground">{offlineListMessage('활동')}</DelayedStatus>
        ) : showSkeleton ? (
          // placeholder 가 0건이면 새 조건 응답 전에 「조건에 맞는 활동이 없습니다」를 잘못 알리지 않도록 Skeleton 을 보인다 (WD-1392)
          <div className="space-y-1.5">
            {[...Array(5)].map((_, i) => (
              <Skeleton key={i} className="h-10 w-full" />
            ))}
          </div>
        ) : showError ? (
          <HomeLoadError message="활동 내역을 불러오지 못했습니다." onRetry={() => void refetchActivity()} className="justify-center py-8" />
        ) : listItems.length > 0 ? (
          <div
            ref={activityScrollRef}
            data-testid="activity-feed-scroll"
            // 새 조건을 불러오는 중에는 이전 행을 흐리게 두어 로딩임을 알린다 (WD-1392).
            // pointer-events 는 막지 않는다 — 막으면 휠·터치 스크롤까지 멈춘다 (리뷰 후속).
            // 흐린 이전 행(링크)을 눌러도 그 행 자신의 대상으로 간다 (WD-1958)
            aria-busy={feedStale ? 'true' : undefined}
            // 고대비 초점 복귀 지점 표지 — 이유는 index.css 참조(WD-949)
            data-focus-return
            onFocus={(e) => {
              failureFocus.onFocus(e);
              rowFocus.onFocus(e);
            }}
            onBlur={(e) => {
              failureFocus.onBlur(e);
              rowFocus.onBlur(e);
              // 창을 벗어날 때의 blur 는 activeElement 가 그대로다 — 돌아왔을 때 초점을 지키게 tabindex 를 남긴다
              if (e.target === e.currentTarget && document.activeElement !== e.currentTarget) e.currentTarget.removeAttribute('tabindex');
            }}
            /*
             * 높이를 뷰포트에 연동한다. `h-[32rem]`(512px)은 화면 크기와 무관한 고정값이라
             * 홈에서 main(457px 오버플로)·이 피드(604px)·다른 카드(191px)가 동시에 스크롤됐고,
             * 화면이 낮을수록 나빠졌다(피드 하나가 뷰포트보다 커지는 구간이 생긴다).
             * 내부 스크롤 자체는 #225에서 확정된 설계라 유지하고, 높이 산정만 고친다.
             */
            className={cn(
              'overflow-y-auto overscroll-contain max-h-[min(32rem,50dvh)] pr-2',
              'rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring',
              feedStale && 'opacity-60',
            )}
          >
            {listItems.map((item) => (
              <ActivityRow key={activityItemKey(item)} item={item} tick={timeTick.tick} />
            ))}
            {/* sentinel: 시야에 들어오면 IntersectionObserver가 fetchNextPage 호출 */}
            {hasNextPage && !feedStale && (
              nextPageFailure ? (
                // 이어 받기 실패 — 이미 받은 행은 그대로 두고 안내와 「다시 시도」를 보인다. 이 동안은 sentinel 을 두지 않아 자동 재시도가 없다
                <LoadMoreFailure
                  error={nextPageFailure.error}
                  noun="활동"
                  announceKey={nextPageFailure.errorUpdatedAt}
                  pending={retryLocked}
                  onRetry={() => void fetchNextPage()}
                />
              ) : (
                <div
                  ref={activitySentinelRef}
                  data-testid="activity-feed-sentinel"
                  className="py-2 text-center text-xs text-muted-foreground"
                >
                  {isFetchingNextPage ? '불러오는 중...' : ''}
                </div>
              )
            )}
            {/* 오프라인에서 「다시 시도」를 눌러 멈춘 동안의 연결 대기 안내 — 다른 목록 화면과 같은 공용 안내 */}
            {!feedStale && <LoadMoreOfflineNotice waiting={retryLocked} isPaused={isActivityPaused} label="활동" />}
            {/* 끝 도달 안내 — 두 번째 페이지 이상 로드 후 더 이상 없을 때만 표시 (단일 페이지에서는 노이즈) */}
            {!hasNextPage && !feedStale && activityPageCount > 1 && (
              <div className="py-2 text-center text-xs text-muted-foreground">
                더 이상 항목이 없습니다.
              </div>
            )}
          </div>
        ) : (
          <div className="flex flex-col items-center gap-2 py-8 text-center">
            <Activity className="h-8 w-8 text-muted-foreground/50" />
            {/* 필터 때문에 비었으면 원인을 알리고 필터를 풀 수단을 준다(WD-875).
                DelayedStatus: 스크린리더가 빈 상태 문구를 낭독하도록 한다(공용 TableEmptyRow 와 동일) */}
            {/* announceKey 에 필터 값을 넣어, 캐시된 0건 필터 사이를 오갈 때(A→B)도 새 노드로 갈아 끼워 다시 낭독한다 */}
            <DelayedStatus
              announceKey={activityFiltersActive ? `filtered:${typeFilter}:${severityFilter}` : 'empty'}
            >
              <p className="text-sm text-muted-foreground">
                {activityFiltersActive ? '조건에 맞는 활동이 없습니다.' : '활동 내역이 없습니다.'}
              </p>
            </DelayedStatus>
            {activityFiltersActive ? (
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  applyFilter('', '');
                  // 눌린 버튼이 사라지면 포커스가 body 로 떨어지므로, 항상 렌더되는 유형 「전체」로 옮겨
                  // 키보드·스크린리더 사용자가 자리를 잃지 않게 한다(WD-875)
                  typeAllButtonRef.current?.focus();
                }}
              >
                필터 초기화
              </Button>
            ) : (
              // 파이프라인이 하나도 없으면 「실행하기」가 헛되므로 만들기로 안내하고(쓰기 권한 필요),
              // 있거나 개수를 모르면 목록으로 보낸다. 두 경우 모두 조회 권한이 전제다(WD-272, WD-1506)
              canReadPipeline &&
              (pipelineTotal === 0 ? (
                canWritePipeline && (
                  <Button variant="outline" size="sm" onClick={() => navigate('/pipelines/new')}>
                    새 파이프라인
                  </Button>
                )
              ) : (
                <Button variant="outline" size="sm" onClick={() => navigate('/pipelines')}>
                  파이프라인 목록
                </Button>
              ))
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
});
