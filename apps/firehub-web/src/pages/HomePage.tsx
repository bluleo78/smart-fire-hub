import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Circle,
  Clock,
  Database,
  GitBranch,
  LayoutDashboard,
  ListChecks,
  Loader2,
  Terminal,
  Upload,
  XCircle,
} from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';

import { PageHeading } from '@/components/PageHeading';

import { PendingButton } from '../components/PendingButton';
import { Badge } from '../components/ui/badge';
import { Button } from '../components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '../components/ui/card';
import { FreshnessBar } from '../components/ui/freshness-bar';
import { Label } from '../components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../components/ui/select';
import { Separator } from '../components/ui/separator';
import { Skeleton } from '../components/ui/skeleton';
import { Sparkline } from '../components/ui/sparkline';
import { DelayedStatus } from '../components/ui/table-empty';
import { useDashboards } from '../hooks/queries/useAnalytics';
import {
  activityItemKey,
  flattenActivityPages,
  hasActivityFeedDrift,
  useActivityFeed,
  useAttentionItems,
  useDashboardStats,
  useSystemHealth,
} from '../hooks/queries/useDashboard';
import { useDatasetPermissions, useDatasets } from '../hooks/queries/useDatasets';
import { usePipelinePermissions } from '../hooks/queries/usePipelines';
import { useAuth } from '../hooks/useAuth';
import { isFocusDropped } from '../lib/focus-lost';
import { getOriginTypeLabel, getStatusBadgeVariant, getStatusLabel, getStorageTypeLabel, timeAgo } from '../lib/formatters';
import { cn } from '../lib/utils';

/**
 * 건강 상태바 지표 버튼(파이프라인·데이터셋·대시보드) 공통 클래스(WD-898).
 * 세 지표가 같은 모양이라 같은 크기여야 하므로 한 곳에 둔다. min-h-8(32px)은 클릭·터치 영역 확보용 —
 * 예전엔 텍스트 높이(24px)뿐이라 누르기 어려웠다.
 * rounded-md·focus-visible 링은 세 지표가 Tab 대상인데 기본 outline 이 없어 포커스 위치가 안 보일 수 있어서 —
 * shadcn 과 같은 포커스 링을 준다(알파 수식자는 대비 게이트가 금지해 단색).
 */
const HEALTH_METRIC_BUTTON_CLASS =
  'flex min-h-8 min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-left rounded-md outline-none focus-visible:ring-[3px] focus-visible:ring-ring hover:opacity-80 transition-opacity cursor-pointer';

/**
 * 최근 사용 카드의 작은 텍스트 링크(「전체 보기」·「만들기」)용 클릭 영역 확장 클래스 (WD-1115).
 * 글자 크기 그대로면 박스 높이가 16~17px 뿐이라 디자인 가이드의 최소 클릭 타깃 32×32 에 못 미친다.
 * min-h-8/min-w-8 로 박스 자체를 32px 이상으로 키우고(글자 크기·색은 그대로, 가운데 정렬),
 * -my-1.5 음수 세로 여백으로 늘어난 만큼(위·아래 6px)을 되돌려 카드 머리줄·빈 상태 문장의 줄 높이는 늘지 않게 한다.
 * 머리줄이 줄바꿈되면 링크 박스가 윗줄 제목 위로 6px 파고드므로, 머리줄 행 간격(gap-y)을 같은 6px(gap-y-1.5)로 둬
 * 겹침을 없앤다 — 한 줄일 때는 행 간격이 쓰이지 않아 머리줄 높이는 그대로다.
 */
const HOME_LINK_HIT_AREA = 'inline-flex min-h-8 min-w-8 items-center justify-center -my-1.5';

function ActivityIcon({ eventType }: { eventType: string }) {
  const t = eventType.toUpperCase();
  if (t.includes('FAIL') || t.includes('ERROR')) return <XCircle className="h-4 w-4 text-destructive shrink-0" />;
  if (t.includes('WARN')) return <AlertTriangle className="h-4 w-4 text-warning shrink-0" />;
  if (t.includes('SUCCESS') || t.includes('COMPLETED')) return <CheckCircle2 className="h-4 w-4 text-success shrink-0" />;
  if (t.includes('RUN') || t.includes('START')) return <Terminal className="h-4 w-4 text-info shrink-0" />;
  return <Circle className="h-4 w-4 text-muted-foreground shrink-0" />;
}

/**
 * 홈 카드의 조회 실패 안내 — 실패를 「없습니다」·0 개로 그리면 데이터가 사라졌다고 오해하므로(WD-333),
 * 무엇을 불러오지 못했는지와 「다시 시도」를 그 자리에 보인다.
 */
function HomeLoadError({
  message,
  onRetry,
  className,
  retrying = false,
}: {
  message: string;
  onRetry: () => void;
  className?: string;
  /** 재조회 진행 중 — 버튼을 잠그고 「다시 시도 중…」으로 바꿔 눌렸음을 알린다(WD-1337) */
  retrying?: boolean;
}) {
  return (
    <div role="alert" className={`flex flex-wrap items-center gap-2 text-sm ${className ?? ''}`}>
      <span className="text-destructive">{message}</span>
      {/* 높이를 덮어쓰지 않는다 — size="sm"(h-8)이 최소 클릭 영역 32px 를 지킨다.
          진행 중 잠금은 disabled 가 아니라 aria-disabled(PendingButton) — 누른 버튼의 포커스를 지킨다 */}
      <PendingButton variant="outline" size="sm" className="text-xs px-2" pending={retrying} onClick={onRetry}>
        {retrying && <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />}
        {retrying ? '다시 시도 중…' : '다시 시도'}
      </PendingButton>
    </div>
  );
}

/**
 * 건강 상태바 지표의 총계 「N개」와 뒤 배지와의 구분(WD-1205).
 * - 구분점은 뒤에 배지가 하나라도 있을 때만 그린다 — 없으면 「3개 ·」처럼 뒤가 빈 점이 남는다.
 * - 점은 보기 전용(aria-hidden)이고, 낭독에는 sr-only 쉼표를 둬 「3개 2 빈 데이터」처럼 숫자가 이어 읽히지 않게 한다.
 * - 총계와 점을 한 whitespace-nowrap 묶음으로 둬 좁은 폭(320px)에서 점이 줄 머리에 혼자 오지 않게 한다.
 */
function MetricTotal({ total, className, hasBadges }: { total: number; className: string; hasBadges: boolean }) {
  return (
    <span className="whitespace-nowrap">
      <span className={`${className} font-medium`}>{total}개</span>
      {hasBadges && (
        <>
          <span className="sr-only">,</span>
          <span aria-hidden="true" className="ml-1.5 text-muted-foreground">
            ·
          </span>
        </>
      )}
    </span>
  );
}

export default function HomePage() {
  const navigate = useNavigate();
  const { user } = useAuth();

  // 조회 실패(isError)와 「정말 비어 있음」을 구분한다 — 이전 데이터 없이 실패하면 카드마다 실패 안내를 보인다(WD-333)
  const {
    data: health,
    isLoading: isHealthLoading,
    isError: isHealthError,
    refetch: refetchHealth,
  } = useSystemHealth();
  const {
    data: stats,
    isError: isStatsError,
    fetchStatus: statsFetchStatus,
    errorUpdatedAt: statsErrorUpdatedAt,
    refetch: refetchStats,
  } = useDashboardStats();
  const {
    data: attentionItems,
    isError: isAttentionError,
    refetch: refetchAttention,
  } = useAttentionItems();
  const {
    data: dashboardsData,
    isLoading: isDashboardsLoading,
    isError: isDashboardsError,
    refetch: refetchDashboards,
  } = useDashboards({ page: 0, size: 5 });
  // 「최근」 카드이므로 최신 생성 순으로 요청한다(WD-874) — 정렬 인자가 없으면 서버 기본(id 오름차순)이라
  // 가장 오래된 5건이 보였다.
  const {
    data: datasetsData,
    isLoading: isDatasetsLoading,
    isError: isDatasetsError,
    refetch: refetchDatasets,
  } = useDatasets({ page: 0, size: 5, sortBy: 'createdAt', sortDir: 'desc' });
  const healthFailed = isHealthError && !health;
  const attentionFailed = isAttentionError && !attentionItems;
  const dashboardsFailed = isDashboardsError && !dashboardsData;
  // 대시보드 지표 수치(WD-898) — 실패 표시는 dashboardsFailed 로 따로 처리
  const dashboardCount = dashboardsData?.totalElements ?? 0;
  // 대시보드 지표의 화면 수치(text)와 접근 이름(label)을 한곳에서 함께 정한다(WD-898 리뷰 후속).
  // - 실패: 0 대신 「—」 — 대시보드가 없는 것처럼 보이지 않게(WD-333)
  // - 첫 로딩(isDashboardsLoading): 수치를 아직 모르므로 「0개」(빈 상태 모양) 대신 로딩 표시 — 있다가 바뀌어 보이지 않게
  // - 받음: 다른 두 지표처럼 단위 「개」
  // label 은 aria-label 로 써서 화면 글자(라벨·수치 두 span) 사이 공백 계산에 기대지 않는다.
  const dashboardMetricText = dashboardsFailed ? '—' : `${dashboardCount}개`;
  const dashboardMetricLabel = dashboardsFailed
    ? '대시보드 — 불러오지 못함'
    : isDashboardsLoading
      ? '대시보드 — 불러오는 중'
      : `대시보드 ${dashboardMetricText}`;
  const datasetsFailed = isDatasetsError && !datasetsData;
  // 데이터셋 생성 바로가기는 생성 권한(dataset:write)이 있을 때만 보인다 — 없으면 생성 화면이 권한 안내만 보이므로(WD-144)
  const { canWriteDataset } = useDatasetPermissions();
  // 파이프라인 요약·바로가기·필터는 조회 권한(pipeline:read)이 있을 때만 보인다 — 없으면 파이프라인 화면이 권한 안내만 보이고,
  // 서버도 홈 API 에서 파이프라인 정보를 빼고 보낸다(WD-272)
  const {
    canReadPipeline,
    canExecutePipeline,
    isLoading: isPermissionsLoading,
    isOfflinePaused: isPermissionsOfflinePaused,
    isFailedUnknown: isPermissionsFailedUnknown,
    refetchPermissions,
  } = usePipelinePermissions();
  // 권한을 아직 모른다 — 오프라인으로 권한 조회가 멈춘 동안은 기다리지 않는다(WD-1234). 건강 상태줄과 통계 실패 카드가 같은 규칙을 쓴다(WD-1337)
  // 권한 조회가 실패했거나 오프라인으로 멈췄으면 「없음」이 아니라 「모름」이다 — 기다리지도, 없다고 단정하지도 않는다(WD-1337)
  const isPermissionsUnknown = isPermissionsOfflinePaused || isPermissionsFailedUnknown;
  // 통계 실패 카드용 판정 — 실패한 권한 재조회 중에도 카드는 「모름」 문구로 유지한다.
  const isPermissionsPending = isPermissionsLoading && !isPermissionsUnknown;
  // 건강 상태줄용 판정 — 처음 권한을 기다리는 동안만 골격을 그린다(오프라인 멈춤은 WD-1234 대로 제외).
  // 권한 조회가 실패한 적 있는(isFailedUnknown) 재조회 중에는 골격 대신 줄을 유지한다(WD-1375):
  // 줄이 이미 「권한을 불러오지 못했습니다」 안내로 자리를 잡고 있어 파이프라인 요약이 늦게 끼어들며 밀리는 일(WD-272)이 없고,
  // 골격으로 바꾸면 누른 「다시 시도」 버튼이 사라져 진행 표시(「다시 시도 중…」)와 포커스를 잃는다.
  const isPermissionsPendingForHealth =
    isPermissionsLoading && !isPermissionsOfflinePaused && !isPermissionsFailedUnknown;

  // 권한 「다시 시도」를 사용자가 눌렀는지 — 성공하면 눌렀던 버튼이 사라지므로 초점을 파이프라인 요약으로 옮기기 위한 표지(WD-1375).
  // 첫 진입 등 사용자가 누르지 않은 경우에는 초점을 가져가지 않는다.
  const permissionRetryFocusRef = useRef(false);
  const pipelineSummaryButtonRef = useRef<HTMLButtonElement>(null);
  // 요약이 없을 때(권한 없음·건강 상태 실패) 초점을 받을 자리 — tabIndex=-1 로 프로그램 초점만 받는다
  const healthSectionRef = useRef<HTMLElement>(null);

  // 권한 「다시 시도」 클릭 — 성공 뒤 초점 이동 표지를 세우고 재조회한다
  const handlePermissionRetry = () => {
    permissionRetryFocusRef.current = true;
    void refetchPermissions();
  };

  // 다시 시도가 끝나면 사라진 「다시 시도」 버튼 대신 파이프라인 요약(없으면 건강 상태 영역)으로 초점을 옮긴다 —
  // 안 옮기면 초점이 body 로 떨어진다. 단, 초점이 아직 버튼에 있거나 사라졌을 때(body)만 옮긴다:
  // 그사이 사용자가 다른 곳으로 옮겼으면(느린 망·오프라인 뒤 늦게 성공) 가로채지 않고 표지만 거둔다.
  useEffect(() => {
    if (!permissionRetryFocusRef.current) return;
    // 초점을 잃었는지는 공용 판정(isFocusDropped — body·없음)을 쓴다. 본문 바로가기로 main 에 둔 초점은 가로채지 않는다(WD-1039)
    const active = document.activeElement;
    const focusLost = isFocusDropped(active);
    // 초점이 제자리(잃었거나 아직 「다시 시도」 버튼 등 건강 상태 영역 안)인가 — 아니면 사용자가 옮긴 것이라 가로채지 않는다
    const onTarget = focusLost || !!(active && healthSectionRef.current?.contains(active));
    // 아직 결과를 기다리는 중(재조회·오프라인 대기·건강 상태 로딩)이고 초점이 제자리면 기다린다
    const waiting = isPermissionsLoading || isPermissionsOfflinePaused || isHealthLoading;
    if (waiting && onTarget) return;
    // 재조회가 또 실패해 버튼이 남아 있으면 초점을 잃었을 때만 옮긴다(버튼에 있으면 그대로 둔다)
    const canMove = isPermissionsFailedUnknown ? focusLost : onTarget;
    permissionRetryFocusRef.current = false;
    if (!waiting && canMove) {
      // 권한이 없거나(요약 없음) 건강 상태 조회가 실패해 요약이 없으면 건강 상태 영역 자체로 옮긴다
      (pipelineSummaryButtonRef.current ?? healthSectionRef.current)?.focus();
    }
    // canReadPipeline — 요약 버튼이 나타나는 렌더에 다시 돌아 그 버튼으로 옮기기 위해 둔다
  }, [canReadPipeline, isPermissionsLoading, isPermissionsOfflinePaused, isPermissionsFailedUnknown, isHealthLoading]);
  // 재조회가 진행 중이거나 오프라인으로 멈춰 기다리는 중 — isFetching 은 멈춤(paused)에서 거짓이라 쓰지 않는다
  const isStatsFetchPending = statsFetchStatus !== 'idle';

  // 활동 피드: 필터 상태만 보관. 페이지는 useInfiniteQuery가 내부적으로 관리한다 (이슈 #226).
  const [selectedTypeFilter, setTypeFilter] = useState('');
  // 「파이프라인」 필터는 조회 권한이 있을 때만 있다 — 권한이 빠진 뒤 남은 선택값은 「전체」로 본다(WD-272)
  const typeFilter = selectedTypeFilter === 'PIPELINE' && !canReadPipeline ? '' : selectedTypeFilter;
  const [severityFilter, setSeverityFilter] = useState('');
  // 활동 피드 필터의 이름 연결용 id — 하드코딩 id 는 충돌할 수 있어 useId 로 만든다(WD-339)
  const activityFilterId = useId();
  const {
    data: activityFeedPages,
    isLoading: isActivityLoading,
    isError: isActivityError,
    refetch: refetchActivity,
    fetchNextPage,
    hasNextPage,
    isFetchingNextPage,
    isFetching: isActivityFetching,
  } = useActivityFeed({
    size: 20,
    type: typeFilter || undefined,
    severity: severityFilter || undefined,
  });

  // 모든 페이지의 items를 평탄화 — 서버가 오프셋 페이징이라 페이지 사이에 새 활동이 끼면 경계 항목이
  // 다음 페이지에 다시 오므로 키(eventType-id) 중복은 첫 등장만 남긴다 (WD-1312)
  const activityItems = useMemo(
    () => flattenActivityPages(activityFeedPages?.pages ?? []),
    [activityFeedPages],
  );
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
  // 0 = 아직 시도 안 함(페이지 수는 늘 1 이상)
  const driftRefetchedAtPagesRef = useRef(0);
  useEffect(() => {
    if (!activityFeedDrift) {
      driftRefetchedAtPagesRef.current = 0;
      return;
    }
    // 다른 fetch(알림 무효화 등)가 도는 중이면 끝난 뒤 다시 본다 — isFetching 이 의존성이라 끝나면 재실행된다 (WD-1312)
    if (isActivityFetching) return;
    if (activityPageCount <= driftRefetchedAtPagesRef.current) return;
    driftRefetchedAtPagesRef.current = activityPageCount;
    void refetchActivity();
  }, [activityFeedDrift, activityPageCount, isActivityFetching, refetchActivity]);

  // 유형·상태 필터가 하나라도 걸려 있는지 — 0건일 때 「데이터 자체가 없음」과 「필터 때문에 비었음」을 구분한다(WD-875)
  const activityFiltersActive = !!typeFilter || !!severityFilter;

  function applyFilter(type: string, severity: string) {
    setTypeFilter(type);
    setSeverityFilter(severity);
  }

  // sentinel 감지: 하단 sentinel이 시야에 들어오면 다음 페이지 자동 fetch.
  // 컨테이너 내부 스크롤(`h-[32rem]`)이므로 root를 스크롤 컨테이너로 지정해야 한다.
  const activityScrollRef = useRef<HTMLDivElement>(null);
  const activitySentinelRef = useRef<HTMLDivElement>(null);
  // 「필터 초기화」 후 포커스를 옮길 유형 「전체」 버튼 (WD-875)
  const typeAllButtonRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const sentinel = activitySentinelRef.current;
    const root = activityScrollRef.current;
    // 어떤 fetch(다음 페이지·드리프트 다시 불러오기 등)든 도는 중에는 다음 페이지를 부르지 않는다 —
    // fetchNextPage 가 진행 중인 refetch 를 취소해 낡은 페이지 위에 이어 붙이지 않게 (WD-1312)
    if (!sentinel || !root || !hasNextPage || isActivityFetching) return;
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
  }, [hasNextPage, isActivityFetching, fetchNextPage, activityItems.length]);

  const ph = health?.pipelineHealth;
  const dh = health?.datasetHealth;

  // 전체 시스템에 문제가 없는지 판단 — 파이프라인을 볼 수 없으면 서버가 0 으로 보내 판단할 수 없으므로 표시하지 않는다(WD-272)
  // 주의 필요 항목을 불러오지 못했으면 정상이라고 말할 수 없다(WD-333)
  const hasNoIssues = canReadPipeline && ph && dh
    && ph.failing === 0 && dh.stale === 0 && dh.empty === 0
    && !attentionFailed
    && (!attentionItems || attentionItems.length === 0);

  // WD-1116: 「최근 사용」은 대시보드·데이터셋 카드가 항상 있고 임포트·실행 카드는 데이터가 있을 때만 그려진다.
  // 정확히 3장이면 sm 이상 2열 그리드의 오른쪽 아래 칸이 비므로, 마지막 카드(임포트 또는 실행)가 두 칸을 채운다.
  // 2장·4장이거나 모바일(1열)이면 그대로 둔다.
  // WD-1337: 통계 조회가 이전 데이터 없이 실패하면 임포트·실행 카드가 조용히 사라져 「데이터 없음」과 구분되지 않는다.
  // WD-333 규칙대로 실패 안내와 「다시 시도」를 보인다(stats 는 한 요청이라 실패 카드도 하나).
  // 권한을 불러오는 동안은 그리지 않는다 — 그동안 canReadPipeline 이 false 라 권한 있는 사용자에게
  // 「최근 임포트를 …」 알림이 먼저 떴다가 「최근 임포트·실행을 …」으로 바뀌어 낭독이 틀린다.
  // 오프라인으로 권한 조회가 멈췄으면 기다리지 않는다(건강 상태줄과 같은 규칙, WD-1234).
  // 이전 데이터 없이 실패한 쿼리는 「다시 시도」로 재조회를 시작하는 순간 status 가 pending 으로 돌아가(isError 거짓) 실패 카드가
  // 사라졌다 다시 나타난다 — 눌렀는지 알 수 없고 카드가 깜빡인다. 실패한 적이 있는(errorUpdatedAt > 0) 재조회 중에는 카드를 유지한다.
  const statsFailedBefore = isStatsError || (isStatsFetchPending && statsErrorUpdatedAt > 0);
  const statsFailed = statsFailedBefore && !stats && !isPermissionsPending;
  // 실패 카드 제목 — pipeline:read 가 없으면 서버가 실행 정보를 주지 않으므로 임포트만 말한다.
  // 안내 문구는 조사(을/를)가 달라 제목에서 만들지 않고 따로 적는다
  // 권한을 모르면(조회 실패·멈춤) 임포트만 말하지 않고 중립 문구를 쓴다 — pipeline:read 가 있는 사용자에게 실행이 빠졌다고 말하면 틀린다
  const recentActivityLabel = isPermissionsUnknown ? '최근 활동' : canReadPipeline ? '최근 임포트·실행' : '최근 임포트';
  const recentActivityErrorMessage = isPermissionsUnknown
    ? '최근 활동을 불러오지 못했습니다.'
    : canReadPipeline
      ? '최근 임포트·실행을 불러오지 못했습니다.'
      : '최근 임포트를 불러오지 못했습니다.';
  const showImportsCard = !!stats && stats.recentImports.length > 0;
  // 권한을 「모름」(조회 실패·오프라인)일 때도 서버가 실행을 보냈다면 보인다 — 서버는 pipeline:read 가 없으면
  // 통계에서 실행을 빼고 보내므로(WD-272) 데이터가 있다는 것 자체가 권한이 있다는 뜻이다. 모름을 「없음」으로 취급해 숨기지 않는다.
  const showExecutionsCard =
    (canReadPipeline || isPermissionsUnknown) && !!stats && stats.recentExecutions.length > 0;
  const lastCardSpansTwo = showImportsCard !== showExecutionsCard;

  return (
    <div className="space-y-6">
      {/* Page header */}
      <div>
        <PageHeading>홈</PageHeading>
        <p className="text-muted-foreground mt-1">환영합니다, {user?.name}님!</p>
      </div>

      {/* ZONE 1 — 시스템 건강 상태바 (컴팩트 인라인) */}
      {/* SR 네비게이션을 위한 sr-only 헤딩 — 시각 디자인은 유지 */}
      <section
        ref={healthSectionRef}
        tabIndex={-1}
        aria-labelledby="home-system-health-heading"
        className="rounded-lg border bg-card px-6 py-3 focus-visible:outline-none"
      >
        <h2 id="home-system-health-heading" className="sr-only">시스템 건강 상태</h2>
        {/* 권한을 불러오는 동안도 스켈레톤 — 파이프라인 요약이 늦게 끼어들며 줄이 밀리지 않게(WD-272) */}
        {/* 권한 조회가 오프라인으로 멈춘 동안은 골격으로 막지 않는다 — 건강 상태줄은 그대로 보이고 파이프라인 요약만 권한을 알 때까지 숨는다(WD-1234) */}
        {isHealthLoading || isPermissionsPendingForHealth ? (
          <div className="flex gap-4">
            <Skeleton className="h-5 w-48" />
            <Skeleton className="h-5 w-48" />
          </div>
        ) : healthFailed ? (
          <HomeLoadError message="시스템 상태를 불러오지 못했습니다." onRetry={() => void refetchHealth()} />
        ) : (
          // 요약 버튼·숫자 묶음도 줄을 바꿀 수 있게 한다(WD-574, WCAG 1.4.10 Reflow) — 항목마다 whitespace-nowrap 이라
          // 버튼이 한 줄로 고정되면 320px 폭(400% 확대)에서 main 밖으로 넘쳐 가로 스크롤이 생겼다. 낱말(「빈 데이터」)은 그대로 한 덩어리.
          <div className="flex flex-wrap items-center gap-x-6 gap-y-2 [word-break:keep-all]">
            {/* 권한 조회 실패(오프라인 멈춤 제외) — 파이프라인 요약 자리에 안내와 다시 시도를 보인다(WD-1375).
                다른 지표는 그대로 둬 권한 하나 때문에 건강 상태줄 전체가 막히지 않게 한다 */}
            {isPermissionsFailedUnknown && !isPermissionsOfflinePaused && (
              <>
                <HomeLoadError
                  message="권한을 불러오지 못했습니다."
                  retrying={isPermissionsLoading}
                  onRetry={handlePermissionRetry}
                />
                <div className="h-4 w-px bg-border" />
              </>
            )}
            {/* Pipeline summary — 조회 권한이 있을 때만(WD-272) */}
            {canReadPipeline && (
              <>
                <button
                  ref={pipelineSummaryButtonRef}
                  type="button"
                  className={HEALTH_METRIC_BUTTON_CLASS}
                  onClick={() => navigate('/pipelines')}
                >
                  <GitBranch className="h-4 w-4 text-pipeline shrink-0" />
                  <span className="text-sm font-medium text-pipeline whitespace-nowrap">파이프라인</span>
                  {ph && ph.total > 0 ? (
                    <span className="flex flex-wrap items-center gap-x-1.5 text-sm tabular-nums">
                      {/* WD-1205: 세 지표가 「총계 먼저」 한 규칙이 되도록 파이프라인도 배지 앞에 총계를 보인다 */}
                      <MetricTotal
                        total={ph.total}
                        className="text-pipeline"
                        hasBadges={ph.failing + ph.running + ph.healthy + ph.disabled > 0}
                      />
                      {ph.failing > 0 && (
                        <span className="text-destructive font-semibold whitespace-nowrap">{ph.failing} 실패</span>
                      )}
                      {ph.running > 0 && (
                        <span className="text-info font-semibold whitespace-nowrap">{ph.running} 실행중</span>
                      )}
                      {ph.healthy > 0 && (
                        <span className="text-success font-semibold whitespace-nowrap">{ph.healthy} 정상</span>
                      )}
                      {ph.disabled > 0 && (
                        <span className="text-muted-foreground whitespace-nowrap">{ph.disabled} 비활성</span>
                      )}
                    </span>
                  ) : (
                    <span className="text-sm text-muted-foreground tabular-nums whitespace-nowrap">0개</span>
                  )}
                  {/* #669: 하드코딩 배열 대신 백엔드가 계산한 최근 7일 실제 실행 추이(ph.trend) 사용 */}
                  <Sparkline
                    data={ph?.trend ?? []}
                    color="pipeline"
                    className="mt-1"
                    ariaLabel="최근 7일 파이프라인 실행 추이"
                    testId="pipeline-sparkline"
                  />
                </button>

                <div className="h-4 w-px bg-border" />
              </>
            )}

            {/* Dataset summary */}
            <button
              type="button"
              className={HEALTH_METRIC_BUTTON_CLASS}
              onClick={() => navigate('/data/datasets')}
            >
              <Database className="h-4 w-4 text-primary shrink-0" />
              <span className="text-sm font-medium text-primary whitespace-nowrap">데이터셋</span>
              {dh && dh.total > 0 ? (
                <span className="flex flex-wrap items-center gap-x-1.5 text-sm tabular-nums">
                  {/* WD-1205: 빈 데이터·오래됨·최신은 서로 겹치는 축이라 배지 합이 총계를 넘을 수 있다 —
                      배지만 보면 합이 전체로 읽혀 오해하므로 총계를 먼저 보인다.
                      total 은 어느 배지에도 들지 않는 데이터셋(행 있는 TABLE·DOCUMENT 등)도 세므로 배지가 모두 0일 수 있다 */}
                  <MetricTotal
                    total={dh.total}
                    className="text-primary"
                    hasBadges={dh.empty + dh.stale + dh.fresh > 0}
                  />
                  {dh.empty > 0 && (
                    <span className="text-destructive font-semibold whitespace-nowrap">{dh.empty} 빈 데이터</span>
                  )}
                  {dh.stale > 0 && (
                    <span className="text-warning font-semibold whitespace-nowrap">{dh.stale} 오래됨</span>
                  )}
                  {dh.fresh > 0 && (
                    <span className="text-success font-semibold whitespace-nowrap">{dh.fresh} 최신</span>
                  )}
                </span>
              ) : (
                <span className="text-sm text-muted-foreground tabular-nums whitespace-nowrap">0개</span>
              )}
              {/* #669: 하드코딩 배열 대신 백엔드가 계산한 최근 7일 실제 임포트/변경 추이(dh.trend) 사용 */}
              <Sparkline
                data={dh?.trend ?? []}
                color="dataset"
                className="mt-1"
                ariaLabel="최근 7일 데이터셋 변경 추이"
                testId="dataset-sparkline"
              />
            </button>

            <div className="h-4 w-px bg-border" />

            {/* 대시보드 지표 — 파이프라인·데이터셋과 같은 모양인데 눌러도 반응이 없던 문제(WD-898):
                같은 button 으로 만들어 /analytics/dashboards 로 이동시키고 크기·터치 영역도 맞춘다 */}
            <button
              type="button"
              className={HEALTH_METRIC_BUTTON_CLASS}
              aria-label={dashboardMetricLabel}
              aria-busy={isDashboardsLoading}
              onClick={() => navigate('/analytics/dashboards')}
            >
              <LayoutDashboard className="h-4 w-4 shrink-0 text-dashboard-accent" />
              <span className="text-sm font-medium text-dashboard-accent whitespace-nowrap">대시보드</span>
              {/* 첫 로딩 중에는 수치 대신 Skeleton 모양(WD-898 리뷰 후속). button 안에는 div(공용 Skeleton)를 둘 수 없어
                  같은 모양의 span 으로 그리고, 높이는 text-sm 줄 높이(20px)와 맞춰 수치가 들어올 때 줄이 흔들리지 않게 한다 */}
              {isDashboardsLoading ? (
                <span
                  aria-hidden="true"
                  data-testid="dashboard-count-skeleton"
                  className="inline-block h-5 w-8 rounded-md bg-accent animate-pulse"
                />
              ) : (
                <span
                  className={cn(
                    'text-sm tabular-nums whitespace-nowrap',
                    // 0개면 다른 두 지표의 「0개」와 같은 흐린 색(WD-898)
                    !dashboardsFailed && dashboardCount === 0 ? 'text-muted-foreground' : 'text-dashboard-accent',
                  )}
                >
                  {dashboardMetricText}
                </span>
              )}
            </button>

            {stats && stats.recentImports.length > 0 && (
              <>
                <div className="h-4 w-px bg-border" />
                <div className="flex items-center gap-1.5 text-sm text-muted-foreground whitespace-nowrap">
                  <Upload className="h-3.5 w-3.5 shrink-0" />
                  최근 임포트 {stats.recentImports.length}건
                </div>
              </>
            )}

            {/* 모든 시스템 정상 표시 */}
            {hasNoIssues && (
              <div className="flex items-center gap-1.5 text-sm text-success ml-auto whitespace-nowrap">
                <CheckCircle2 className="h-4 w-4 shrink-0" />
                모든 시스템 정상
              </div>
            )}
          </div>
        )}
      </section>

      {/* ZONE 2 — 주의 필요 (이슈가 있을 때만 표시). 조회 실패 시에는 사라지지 않고 실패를 알린다(WD-333) */}
      {attentionFailed && (
        <Card className="py-2 px-4">
          <HomeLoadError message="주의 필요 항목을 불러오지 못했습니다." onRetry={() => void refetchAttention()} />
        </Card>
      )}
      {attentionItems && attentionItems.length > 0 && (
        <Card className="py-2 gap-1 flex flex-col card-hover">
          <CardHeader className="px-4 pb-0">
            <div className="flex items-center justify-between">
              <CardTitle className="text-sm font-semibold flex items-center gap-2">
                <AlertTriangle className="h-4 w-4 text-warning" />
                {/* h2: 페이지 내 1단계 섹션 헤딩 (SR 네비게이션 지원) */}
                <h2 className="text-sm font-semibold m-0">주의 필요</h2>
                <span className="inline-flex items-center justify-center rounded-full bg-destructive/10 text-destructive text-[11px] font-semibold px-1.5 py-0 min-w-[1.25rem] h-[1.25rem] leading-none">
                  {attentionItems.length}
                </span>
              </CardTitle>
            </div>
          </CardHeader>
          <Separator />
          <CardContent className="px-3 pt-1 pb-2">
            <div
              className="space-y-1.5 overflow-y-auto overscroll-contain max-h-[11.5rem] pr-2"
            >
              {attentionItems.map((item, idx) => (
                <button
                  key={idx}
                  className="w-full text-left"
                  onClick={() =>
                    navigate(
                      item.entityType === 'PIPELINE'
                        ? `/pipelines/${item.entityId}`
                        : `/data/datasets/${item.entityId}`
                    )
                  }
                >
                  <div
                    className={`rounded-lg border cursor-pointer transition-colors hover:bg-accent border-l-4 px-4 py-2.5 flex items-center gap-3 ${
                      item.severity === 'CRITICAL'
                        ? 'border-l-destructive'
                        : 'border-l-warning'
                    }`}
                  >
                    {item.severity === 'CRITICAL' ? (
                      <XCircle className="h-4 w-4 text-destructive shrink-0" />
                    ) : (
                      <AlertTriangle className="h-4 w-4 text-warning shrink-0" />
                    )}
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-medium leading-tight">{item.title}</p>
                      <p className="text-xs text-muted-foreground mt-0.5">{item.description}</p>
                    </div>
                    <Badge
                      variant={item.severity === 'CRITICAL' ? 'destructive' : 'secondary'}
                      className="shrink-0"
                    >
                      {item.severity === 'CRITICAL' ? '긴급' : '경고'}
                    </Badge>
                  </div>
                </button>
              ))}
            </div>
          </CardContent>
        </Card>
      )}

      {/* ZONE 3 — 퀵 액션
          WD-1339: 라벨을 사이드바 메뉴 용어와 맞춘다. 이동 대상이 목록 화면인 버튼은 「○○ 목록」 한 패턴으로 통일한다
          (예전 「SQL 편집기」·「대시보드 관리」는 도착 화면과 이름이 달랐다). 생성 화면으로 가는 「새 데이터셋」은 디자인 시스템
          (04-components 「버튼 문구」, WD-516)의 「새 X」 규칙대로 둔다 — 목록 화면의 버튼·생성 화면 제목과 한 흐름으로 읽힌다.
          아이콘·이동 경로·권한 조건은 그대로다. */}
      <section aria-labelledby="home-quick-actions-heading" className="flex flex-wrap gap-2">
        <h2 id="home-quick-actions-heading" className="sr-only">퀵 액션</h2>
        {canWriteDataset && (
          <Button variant="outline" size="sm" onClick={() => navigate('/data/datasets/new')}>
            <Database className="h-4 w-4" />
            새 데이터셋
          </Button>
        )}
        {canReadPipeline && (
          <Button variant="outline" size="sm" onClick={() => navigate('/pipelines')}>
            <ListChecks className="h-4 w-4" />
            파이프라인 목록
          </Button>
        )}
        <Button variant="outline" size="sm" onClick={() => navigate('/analytics/queries')}>
          <Terminal className="h-4 w-4" />
          쿼리 목록
        </Button>
        <Button variant="outline" size="sm" onClick={() => navigate('/analytics/dashboards')}>
          <LayoutDashboard className="h-4 w-4" />
          대시보드 목록
        </Button>
      </section>

      {/* ZONE 4 + ZONE 5 — 2컬럼
          WD-332: 그리드 칸·카드의 기본 최소 너비(auto)는 내용(줄바꿈 안 되는 긴 이름)만큼이라, 모바일에서 카드가 화면보다
          넓어져 「전체 보기」·시각·배지가 잘렸다. 바깥·안쪽 그리드 모두 grid-cols-1(minmax(0,1fr))로 칸 최소 너비를 0 으로 둬 칸 폭 안에
          가두고 이름은 말줄임한다. 좁은 카드에서는 머리줄의 「총 N개·전체 보기」가 다음 줄로 내려간다. */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-5">
        {/* ZONE 4 — 최근 사용 (좌측 3cols, 2x2 위젯 그리드)
            WD-1071: 자체 h2 가 없어 카드 h3 가 「퀵 액션」 h2 아래로 묶였다. section + sr-only h2 로 영역을 분리한다(시각 불변). */}
        <section aria-labelledby="home-recent-heading" className="lg:col-span-3 grid grid-cols-1 gap-4 sm:grid-cols-2">
          <h2 id="home-recent-heading" className="sr-only">최근 사용</h2>
          {/* 최근 대시보드 */}
          <Card className="py-2 gap-1 flex flex-col card-hover">
            <CardHeader className="px-3 pb-0">
              <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1.5">
                <CardTitle className="text-sm font-semibold flex items-center gap-2">
                  <LayoutDashboard className="h-4 w-4 text-muted-foreground" />
                  {/* h3: 최근 사용(h2) 아래 하위 섹션 헤딩 (WD-1071) */}
                  <h3 className="text-sm font-semibold m-0">최근 대시보드</h3>
                </CardTitle>
                <div className="flex items-center gap-2">
                  {dashboardsData?.totalElements != null && (
                    <span className="text-xs text-muted-foreground">총 {dashboardsData.totalElements}개</span>
                  )}
                  <Link
                    to="/analytics/dashboards"
                    className={`${HOME_LINK_HIT_AREA} text-xs text-muted-foreground hover:text-foreground transition-colors`}
                  >
                    전체 보기
                  </Link>
                </div>
              </div>
            </CardHeader>
            <Separator />
            <CardContent className="px-3 pt-1 pb-2">
              {isDashboardsLoading ? (
                <div className="space-y-1.5">
                  {[...Array(3)].map((_, i) => (
                    <Skeleton key={i} className="h-7 w-full" />
                  ))}
                </div>
              ) : dashboardsFailed ? (
                <HomeLoadError message="대시보드를 불러오지 못했습니다." onRetry={() => void refetchDashboards()} className="py-1.5" />
              ) : dashboardsData?.content && dashboardsData.content.length > 0 ? (
                <div className="overflow-y-auto overscroll-contain max-h-[13rem] pr-2">
                  {dashboardsData.content.map((dashboard) => (
                    <button
                      key={dashboard.id}
                      className="w-full text-left flex items-center justify-between py-1.5 px-1.5 -mx-1.5 rounded hover:bg-accent transition-colors group"
                      onClick={() => navigate(`/analytics/dashboards/${dashboard.id}`)}
                    >
                      {/* WD-1338: 말줄임된 이름을 hover 로 전체 확인 */}
                      <span className="text-sm truncate group-hover:text-foreground" title={dashboard.name || undefined}>{dashboard.name}</span>
                      <span className="text-xs text-muted-foreground shrink-0 ml-2">위젯 {dashboard.widgetCount ?? 0}개</span>
                    </button>
                  ))}
                </div>
              ) : (
                <p className="text-sm text-muted-foreground py-1.5">
                  대시보드가 없습니다.{' '}
                  <Link to="/analytics/dashboards" className={`${HOME_LINK_HIT_AREA} text-primary hover:underline`}>만들기</Link>
                </p>
              )}
            </CardContent>
          </Card>

          {/* 최근 데이터셋 */}
          <Card className="py-2 gap-1 flex flex-col card-hover">
            <CardHeader className="px-3 pb-0">
              <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1.5">
                <CardTitle className="text-sm font-semibold flex items-center gap-2">
                  <Database className="h-4 w-4 text-muted-foreground" />
                  <h3 className="text-sm font-semibold m-0">최근 데이터셋</h3>
                </CardTitle>
                <div className="flex items-center gap-2">
                  {datasetsData?.totalElements != null && (
                    <span className="text-xs text-muted-foreground">총 {datasetsData.totalElements}개</span>
                  )}
                  <Link
                    to="/data/datasets"
                    className={`${HOME_LINK_HIT_AREA} text-xs text-muted-foreground hover:text-foreground transition-colors`}
                  >
                    전체 보기
                  </Link>
                </div>
              </div>
            </CardHeader>
            <Separator />
            <CardContent className="px-3 pt-1 pb-2">
              {isDatasetsLoading ? (
                <div className="space-y-1.5">
                  {[...Array(3)].map((_, i) => (
                    <Skeleton key={i} className="h-7 w-full" />
                  ))}
                </div>
              ) : datasetsFailed ? (
                <HomeLoadError message="데이터셋을 불러오지 못했습니다." onRetry={() => void refetchDatasets()} className="py-1.5" />
              ) : datasetsData?.content && datasetsData.content.length > 0 ? (
                <div className="overflow-y-auto overscroll-contain max-h-[13rem] pr-2">
                  {datasetsData.content.map((ds) => (
                    <button
                      key={ds.id}
                      className="w-full text-left flex items-center justify-between py-1.5 px-1.5 -mx-1.5 rounded hover:bg-accent transition-colors group"
                      onClick={() => navigate(`/data/datasets/${ds.id}`)}
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        {/* WD-1338: 말줄임된 이름을 hover 로 전체 확인 */}
                        <span className="text-sm truncate group-hover:text-foreground" title={ds.name || undefined}>{ds.name}</span>
                        <FreshnessBar lastUpdated={ds.createdAt} className="shrink-0" />
                        <Badge variant="outline" className="shrink-0 text-xs px-1.5 py-0">
                          {/* 출처 라벨은 데이터셋 목록과 같은 매핑을 쓴다(WD-296) — 예전에는 DERIVED 밖을 모두 「원본」으로 보여
                              파이프라인 자동 생성 임시(TEMP) 데이터셋이 사용자가 올린 원본처럼 보였다.
                              테이블이 아닌 저장 방식(문서·파일)은 저장 방식 라벨을 보인다(WD-760) — 예전에는 DOCUMENT 만
                              골라내 파일(FILE) 데이터셋이 「원본」 같은 출처 라벨로 보여 테이블과 구분되지 않았다. */}
                          {ds.storageType !== 'TABLE' ? getStorageTypeLabel(ds.storageType) : getOriginTypeLabel(ds.originType)}
                        </Badge>
                      </div>
                    </button>
                  ))}
                </div>
              ) : (
                <p className="text-sm text-muted-foreground py-1.5">
                  데이터셋이 없습니다.
                  {canWriteDataset && (
                    <>
                      {' '}
                      <Link to="/data/datasets/new" className={`${HOME_LINK_HIT_AREA} text-primary hover:underline`}>만들기</Link>
                    </>
                  )}
                </p>
              )}
            </CardContent>
          </Card>

          {/* WD-1337: 통계 조회 실패 — 최근 임포트·실행 카드 자리에 실패 안내(WD-333 규칙).
              pipeline:read 가 없으면 서버가 실행 정보를 주지 않으므로 「최근 임포트」만 말한다. */}
          {statsFailed && (
            <Card className="py-2 gap-1 flex flex-col card-hover sm:col-span-2">
              <CardHeader className="px-3 pb-0">
                <div className="flex items-center justify-between">
                  <CardTitle className="text-sm font-semibold flex items-center gap-2">
                    <Upload className="h-4 w-4 text-muted-foreground" />
                    <h3 className="text-sm font-semibold m-0">
                      {recentActivityLabel}
                    </h3>
                  </CardTitle>
                </div>
              </CardHeader>
              <Separator />
              <CardContent className="px-3 pt-1 pb-2">
                <HomeLoadError
                  message={recentActivityErrorMessage}
                  onRetry={() => void refetchStats()}
                  retrying={isStatsFetchPending}
                  className="py-1.5"
                />
              </CardContent>
            </Card>
          )}

          {/* 최근 임포트 */}
          {showImportsCard && (
            <Card className={cn('py-2 gap-1 flex flex-col card-hover', lastCardSpansTwo && 'sm:col-span-2')}>
              <CardHeader className="px-3 pb-0">
                <div className="flex items-center justify-between">
                  <CardTitle className="text-sm font-semibold flex items-center gap-2">
                    <Upload className="h-4 w-4 text-muted-foreground" />
                    <h3 className="text-sm font-semibold m-0">최근 임포트</h3>
                  </CardTitle>
                  <span className="text-xs text-muted-foreground">총 {stats.recentImports.length}건</span>
                </div>
              </CardHeader>
              <Separator />
              <CardContent className="px-3 pt-1 pb-2">
                <div>
                  {stats.recentImports.slice(0, 5).map((imp) => (
                    <div key={imp.id} className="flex items-center justify-between py-1.5">
                      <div className="min-w-0 flex-1">
                        {/* WD-1338: 말줄임된 이름·파일명을 hover 로 전체 확인 */}
                        <p className="truncate text-sm" title={imp.datasetName || undefined}>{imp.datasetName}</p>
                        <p className="text-xs text-muted-foreground truncate" title={imp.fileName || undefined}>{imp.fileName}</p>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0 ml-2">
                        <Badge variant={getStatusBadgeVariant(imp.status)} className="text-xs px-1.5 py-0">
                          {getStatusLabel(imp.status)}
                        </Badge>
                        <span className="text-xs text-muted-foreground">{timeAgo(imp.createdAt)}</span>
                      </div>
                    </div>
                  ))}
                </div>
              </CardContent>
            </Card>
          )}

          {/* 최근 실행 */}
          {showExecutionsCard && (
            <Card className={cn('py-2 gap-1 flex flex-col card-hover', lastCardSpansTwo && 'sm:col-span-2')}>
              <CardHeader className="px-3 pb-0">
                <div className="flex items-center justify-between">
                  <CardTitle className="text-sm font-semibold flex items-center gap-2">
                    <GitBranch className="h-4 w-4 text-muted-foreground" />
                    <h3 className="text-sm font-semibold m-0">최근 실행</h3>
                  </CardTitle>
                  <span className="text-xs text-muted-foreground">총 {stats.recentExecutions.length}건</span>
                </div>
              </CardHeader>
              <Separator />
              <CardContent className="px-3 pt-1 pb-2">
                <div>
                  {stats.recentExecutions.slice(0, 5).map((exec) => (
                    <div key={exec.id} className="flex items-center justify-between py-1.5">
                      {/* WD-1338: 말줄임된 이름을 hover 로 전체 확인 */}
                      <p className="truncate text-sm min-w-0 flex-1" title={exec.pipelineName || undefined}>{exec.pipelineName}</p>
                      <div className="flex items-center gap-1.5 shrink-0 ml-2">
                        <Badge variant={getStatusBadgeVariant(exec.status)} className="text-xs px-1.5 py-0">
                          {getStatusLabel(exec.status)}
                        </Badge>
                        <span className="text-xs text-muted-foreground">{timeAgo(exec.createdAt)}</span>
                      </div>
                    </div>
                  ))}
                </div>
              </CardContent>
            </Card>
          )}
        </section>

        {/* ZONE 5 — 활동 피드 (우측 2cols) */}
        <Card className="lg:col-span-2 py-2 gap-1 flex flex-col card-hover">
          <CardHeader className="px-3 pb-0">
            <div className="flex items-center justify-between">
              <CardTitle className="text-sm font-semibold flex items-center gap-2">
                <Activity className="h-4 w-4 text-muted-foreground" />
                {/* h2: ZONE 5 활동 피드 (페이지 1단계 섹션) */}
                <h2 className="text-sm font-semibold m-0">활동 피드</h2>
              </CardTitle>
              {activityTotalCount != null && (
                <span className="text-xs text-muted-foreground">총 {activityTotalCount}건</span>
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
                    <SelectItem value="ALL">전체</SelectItem>
                    <SelectItem value="CRITICAL">실패</SelectItem>
                    <SelectItem value="WARNING">경고</SelectItem>
                    <SelectItem value="INFO">정보</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
          </CardHeader>
          <Separator />
          <CardContent className="px-3 pt-1 pb-2">
            {isActivityLoading ? (
              <div className="space-y-1.5">
                {[...Array(5)].map((_, i) => (
                  <Skeleton key={i} className="h-10 w-full" />
                ))}
              </div>
            ) : isActivityError && !activityFeedPages ? (
              <HomeLoadError message="활동 내역을 불러오지 못했습니다." onRetry={() => void refetchActivity()} className="justify-center py-8" />
            ) : activityItems.length > 0 ? (
              <div
                ref={activityScrollRef}
                data-testid="activity-feed-scroll"
                /*
                 * 높이를 뷰포트에 연동한다. `h-[32rem]`(512px)은 화면 크기와 무관한 고정값이라
                 * 홈에서 main(457px 오버플로)·이 피드(604px)·다른 카드(191px)가 동시에 스크롤됐고,
                 * 화면이 낮을수록 나빠졌다(피드 하나가 뷰포트보다 커지는 구간이 생긴다).
                 * 내부 스크롤 자체는 #225에서 확정된 설계라 유지하고, 높이 산정만 고친다.
                 */
                className="overflow-y-auto overscroll-contain max-h-[min(32rem,50dvh)] pr-2"
              >
                {activityItems.map((item) => (
                  <div
                    key={activityItemKey(item)}
                    // WD-755: 행 아래 선은 row-divider(design-tokens §1-7)
                    className={`flex items-start gap-2.5 py-2 row-divider row-hover ${
                      !item.isResolved ? 'border-l-2 border-l-destructive pl-2.5' : 'pl-[12px]'
                    }`}
                  >
                    <div className="mt-0.5">
                      <ActivityIcon eventType={item.eventType} />
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-sm leading-tight break-words">{item.title}</p>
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
                          {timeAgo(item.occurredAt)}
                        </span>
                      </div>
                    </div>
                  </div>
                ))}
                {/* sentinel: 시야에 들어오면 IntersectionObserver가 fetchNextPage 호출 */}
                {hasNextPage && (
                  <div
                    ref={activitySentinelRef}
                    data-testid="activity-feed-sentinel"
                    className="py-2 text-center text-xs text-muted-foreground"
                  >
                    {isFetchingNextPage ? '불러오는 중...' : ''}
                  </div>
                )}
                {/* 끝 도달 안내 — 두 번째 페이지 이상 로드 후 더 이상 없을 때만 표시 (단일 페이지에서는 노이즈) */}
                {!hasNextPage && activityFeedPages && activityFeedPages.pages.length > 1 && (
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
                  // 파이프라인 목록(조회)으로 가서 실행하므로 조회·실행 권한이 모두 있을 때만 보인다(WD-272)
                  canReadPipeline &&
                  canExecutePipeline && (
                    <Button variant="outline" size="sm" onClick={() => navigate('/pipelines')}>
                      파이프라인 실행하기
                    </Button>
                  )
                )}
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
