import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, UserPlus } from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';

import { PLATFORM_ACCOUNTS_KEY } from '@/api/accounts';
import { TENANT_MEMBERS_KEY, tenantsApi } from '@/api/tenants';
import { CardSectionHeading } from '@/components/CardSectionHeading';
import { DetailPageTitle, PageTitleOverride } from '@/components/PageTitleSync';
import { PendingButton } from '@/components/PendingButton';
import { PermissionDeniedBanner } from '@/components/PermissionDeniedBanner';
import { StaleDataBanner } from '@/components/StaleDataBanner';
import { AddTenantMemberDialog } from '@/components/tenant/AddTenantMemberDialog';
import { AssignTenantOwnerDialog } from '@/components/tenant/AssignTenantOwnerDialog';
import { TenantDataStoreCard } from '@/components/tenant/TenantDataStoreCard';
import { TenantMemberRows } from '@/components/tenant/TenantMemberRows';
import { TenantVectorStoreCard } from '@/components/tenant/TenantVectorStoreCard';
import { TenantStatusBadge } from '@/components/TenantStatusBadge';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { InlineBanner } from '@/components/ui/inline-banner';
import { SimplePagination } from '@/components/ui/simple-pagination';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Table,
  TableBody,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { TableEmptyRow } from '@/components/ui/table-empty';
import { TableSkeletonRows } from '@/components/ui/table-skeleton';
import { useAuth } from '@/hooks/useAuth';
import { useFocusTargetAfterRemoval } from '@/hooks/useFocusTargetAfterRemoval';
import { HEADING_FOCUS_RETURN_CLASS } from '@/lib/focus-after-removal';
import { formatDateTimeMinute } from '@/lib/formatters';
import { isForbidden, isNotFound, serverMessage } from '@/lib/http-errors';
import { NOT_FOUND_TITLE } from '@/lib/page-title';
import { parseNonNegativeInt, patchSearchParams } from '@/lib/search-params';
import { cn, eulReul } from '@/lib/utils';
import type { TenantMemberResponse } from '@/types/platform';

/**
 * 멤버 표 한 페이지의 행 수 (WD-1405).
 *
 * `GET /tenants/{id}/members` 는 페이징 파라미터 없이 멤버 전체 배열을 준다. 이를 한 번에 `TableRow` 로 그리면
 * 300명 기준 진입 때마다 긴 작업(longtask)이 한 덩어리로 돈다(개발 서버·e2e 모킹 측정: 1x 표시 1672ms·longtask [630,155]ms,
 * CPU 4x 표시 4692ms·longtask 최대 2903ms). 그래서 이미 받은 배열을 화면에서 50명씩 잘라 그린다 —
 * 서버 페이징 API 는 백엔드 변경이 필요한 별건이라 두지 않는다.
 */
const MEMBER_PAGE_SIZE = 50;

/** 멤버를 아직 못 받았을 때 쓰는 빈 배열. 매 렌더 새 `[]` 를 만들지 않아 아래 useMemo 의 의존값이 흔들리지 않는다. */
const NO_MEMBERS: TenantMemberResponse[] = [];

/**
 * 테넌트 상세.
 *
 * 기본 정보는 `TenantSummaryResponse` 그대로다 — 목록 행과 **같은 DTO** 라서 상세에만 있는
 * 필드가 존재하지 않는다. 수정 엔드포인트도 없으므로 편집 UI 를 두지 않는다.
 */
export default function TenantDetailPage() {
  const { id } = useParams<{ id: string }>();
  const tenantId = Number(id);
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { hasPermission } = useAuth();
  // WD-1975: 재조회 실패 배너가 사라질 때 「다시 시도」에 있던 초점을 받을 자리.
  const titleRef = useRef<HTMLHeadingElement>(null);
  const staleRetryRef = useFocusTargetAfterRemoval(titleRef);
  const [isSuspendDialogOpen, setIsSuspendDialogOpen] = useState(false);
  const [isAddMemberOpen, setIsAddMemberOpen] = useState(false);
  // 「소유자로 지정」 확인 창의 대상 멤버. null 이면 닫혀 있다.
  const [ownerTarget, setOwnerTarget] = useState<TenantMemberResponse | null>(null);
  // 멤버 표 페이지는 주소(`?page=`, 0 기반)가 원본이다 — TenantListPage 와 같은 방식이라 새로고침·뒤로가기에서 페이지가 남는다.
  const [searchParams, setSearchParams] = useSearchParams();
  // 잘못된 값(음수·문자 등)은 첫 페이지로 읽고 주소는 고쳐 쓰지 않는다.
  const page = parseNonNegativeInt(searchParams.get('page'), 0);

  // 4xx(권한 없음 등)는 재시도해도 결과가 같다 — 이 사실은 화면이 아니라 상태코드의
  // 성질이므로 전역 기본값(main.tsx 의 `retry`)이 판정한다. 화면별로 `retry: false` 를
  // 반복하지 않는다.
  const tenantQuery = useQuery({
    queryKey: ['platform-tenant', tenantId],
    queryFn: () => tenantsApi.get(tenantId).then((r) => r.data),
  });

  const membersQuery = useQuery({
    queryKey: [TENANT_MEMBERS_KEY, tenantId],
    queryFn: () => tenantsApi.members(tenantId).then((r) => r.data),
  });

  // 멤버 표 페이지 계산. 훅이라 아래 early return(로딩·오류 분기)보다 앞에 둔다.
  const allMembers = membersQuery.data ?? NO_MEMBERS;
  const totalPages = Math.max(1, Math.ceil(allMembers.length / MEMBER_PAGE_SIZE));
  // 다른 운영자가 멤버를 정리하는 등으로 재조회(창 포커스 복귀 등) 뒤 멤버가 줄어 주소의 page 가 범위를 넘으면 마지막 페이지로 보정한다.
  const safePage = Math.min(page, totalPages - 1);
  // 현재 페이지 조각을 메모해 고정한다 — memo 된 TenantMemberRows(WD-1302)가 대화상자 열기·닫기 같은 페이지 안 다른 상태
  // 변화에 같은 배열 참조를 받아 다시 그려지지 않게 한다. 매 렌더 slice 하면 참조가 바뀌어 memo 가 무력해진다.
  const pageMembers = useMemo(
    () => allMembers.slice(safePage * MEMBER_PAGE_SIZE, (safePage + 1) * MEMBER_PAGE_SIZE),
    [allMembers, safePage],
  );

  /**
   * 정지/활성화 성공 후 무효화 대상 — 테넌트 상태(상세·목록)만 바뀐다. 멤버십 행은 그대로라 멤버 목록은 다시 읽지 않는다.
   */
  const invalidateTenant = () => {
    void queryClient.invalidateQueries({ queryKey: ['platform-tenants'] });
    // WD-1975: 상세 재조회만 기다릴 수 있게 돌려준다(버튼 상태는 상세가 정하고, 목록은 이 화면과 무관).
    return queryClient.invalidateQueries({ queryKey: ['platform-tenant', tenantId] });
  };

  /**
   * 멤버 추가(WD-750) 성공 후 무효화 대상 — 멤버 표와 인원수(`memberCount` — `platform-tenant`·`platform-tenants` 응답의 필드)를
   * 함께 바꾸므로 테넌트 쿼리에 더해 멤버 목록도 무효화한다.
   *
   * 멤버 목록을 다시 읽은 뒤 새 멤버(`userId`)가 있는 페이지로 옮긴다(WD-1405 리뷰 후속) — 서버는 멤버를 id 순으로 주므로 새 멤버는
   * 맨 끝에 놓이는데, 50명을 넘는 테넌트에서 첫 페이지를 보고 있으면 토스트만 뜨고 표에는 아무 변화가 없어 추가가 안 된 것처럼 보였다.
   * 이미 그 페이지를 보고 있으면 같은 값을 다시 쓰므로 변화가 없다. 목록에서 못 찾으면(재조회 실패 등) 페이지는 그대로 둔다.
   * 재조회가 늦게 끝나는 사이 운영자가 직접 다른 페이지를 골랐으면 그 선택을 덮어쓰지 않는다 — 추가 성공 시점의 주소 page 를 기억해 두고,
   * 재조회가 끝났을 때 주소의 page 가 그대로일 때만 옮긴다.
   *
   * 계정 목록(`platform-accounts` 접두)도 무효화한다(WD-773) — 새 계정 탭이 계정을 만들거나 소속 수(`membershipCount`)가 바뀌었고,
   * 멤버 추가 대화상자의 기존 계정 사전 확인도 이 접두 아래라 다음 열림에 「계정 없음」 캐시로 안내를 놓치지 않게 한다.
   * `refetchType: 'none'` — 낡음 표시만 한다. 이 시점에는 대화상자의 사전 확인 쿼리가 아직 마운트돼 있어 바로 다시 읽으면 곧 사라질
   * 화면을 위한 낭비 요청이 된다. 다음에 마운트될 때(다시 열기·계정 화면 진입) 낡은 쿼리라 다시 읽는다.
   */
  const invalidateAfterMemberAdd = (addedUserId: number) => {
    void invalidateTenant();
    // 지금 주소의 page — 재조회가 끝난 뒤 값이 달라졌으면 운영자가 그사이 직접 옮긴 것이다.
    const readUrlPage = () => parseNonNegativeInt(new URLSearchParams(window.location.search).get('page'), 0);
    const pageAtAdd = readUrlPage();
    void queryClient.invalidateQueries({ queryKey: [TENANT_MEMBERS_KEY, tenantId] }).then(() => {
      if (readUrlPage() !== pageAtAdd) return;
      const list = queryClient.getQueryData<TenantMemberResponse[]>([TENANT_MEMBERS_KEY, tenantId]);
      const index = list?.findIndex((m) => m.userId === addedUserId) ?? -1;
      if (index < 0) return;
      patchSearchParams(setSearchParams, { page: Math.floor(index / MEMBER_PAGE_SIZE) }, { page: 0 });
    });
    void queryClient.invalidateQueries({ queryKey: [PLATFORM_ACCOUNTS_KEY], refetchType: 'none' });
  };

  const suspendMutation = useMutation({
    mutationFn: () => tenantsApi.suspend(tenantId),
    onSuccess: () => {
      toast.success('테넌트를 정지했습니다.');
      // WD-1975: 재조회가 끝날 때까지 pending 을 유지한다 — 옛 상태의 버튼을 다시 눌러 요청이 겹치지 않게.
      return invalidateTenant();
    },
    onError: () => toast.error('테넌트 정지에 실패했습니다.'),
  });

  const activateMutation = useMutation({
    mutationFn: () => tenantsApi.activate(tenantId),
    onSuccess: () => {
      toast.success('테넌트를 활성화했습니다.');
      // WD-1975: 재조회가 끝날 때까지 pending 을 유지한다 — 옛 상태의 버튼을 다시 눌러 요청이 겹치지 않게.
      return invalidateTenant();
    },
    onError: () => toast.error('테넌트 활성화에 실패했습니다.'),
  });

  // WD-1975: 버튼이 하나라 문구가 바뀌는 사이 다른 쪽 요청과 겹치지 않게 두 mutation 을 합쳐 본다.
  const statusPending = suspendMutation.isPending || activateMutation.isPending;

  /**
   * 소유자 지정(WD-1132). 결과 처리는 훅 수준 onSuccess/onError 에 둔다 — 확인 창은 확인 즉시 닫히며 언마운트되는데,
   * `mutate(vars, { onSuccess })` 의 호출별 콜백은 그 컴포넌트가 사라지면 TanStack Query v5 가 버려 응답이 늦을 때 토스트가 사라진다.
   * 소유자가 바뀌면 멤버 역할 열이 달라지므로 멤버 목록을 다시 읽는다.
   */
  const assignOwnerMutation = useMutation({
    mutationFn: (v: { userId: number; confirmName: string }) =>
      tenantsApi.assignOwner(tenantId, v.userId, v.confirmName),
    onSuccess: () => {
      toast.success('소유자를 지정했습니다');
      void queryClient.invalidateQueries({ queryKey: [TENANT_MEMBERS_KEY, tenantId] });
    },
    // 400·404·409 는 서버 문구가 곧 원인 안내다.
    onError: (error) =>
      toast.error(serverMessage(error, [400, 404, 409]) ?? '소유자 지정에 실패했습니다.'),
  });

  if (tenantQuery.isLoading) {
    return (
      <div className="space-y-6">
        <Skeleton className="h-9 w-64" />
        <Skeleton className="h-40 w-full" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }

  // 403 은 재시도해도 소용없는데 아래 포괄 분기(:126)로 흘리면 "다시 시도" 버튼을 주는
  // 실패로 잘못 보인다(M-2). 같은 파일의 membersQuery(:212)는 이미 이 분기를 갖고 있었다 —
  // 여기 없던 것은 태스크 간이 아니라 **파일 안** 불일치였다.
  if (tenantQuery.isError && isForbidden(tenantQuery.error)) {
    return (
      <div className="space-y-4">
        <PermissionDeniedBanner />
        <Link to="/tenants" className="text-sm underline">
          목록으로 돌아가기
        </Link>
      </div>
    );
  }

  // 404("없음")와 그 외 실패(500·네트워크 등, "불러오지 못함")를 구별한다 — 뭉뚱그리면
  // 일시적 장애가 영구적인 "존재하지 않음"으로 보여 운영자를 오도한다.
  if (tenantQuery.isError && isNotFound(tenantQuery.error)) {
    return (
      <div className="space-y-4">
        {/* 없는 테넌트면 탭 제목도 404 제목으로 맞춘다 — 「테넌트」로 두면 화면 안내와 어긋난다 (WD-1553) */}
        <PageTitleOverride label={NOT_FOUND_TITLE} />
        <p className="text-sm text-muted-foreground">테넌트를 찾을 수 없습니다.</p>
        <Link to="/tenants" className="text-sm underline">
          목록으로 돌아가기
        </Link>
      </div>
    );
  }

  // WD-1975: 받아 둔 값이 있으면 여기로 오지 않는다 — 재조회만 실패한 것이라 화면과 초점을 두고 아래 배너로 알린다.
  if (!tenantQuery.data) {
    return (
      <div className="space-y-4">
        {/* TenantListPage 의 조회 실패 문구와 같은 어휘를 쓴다. */}
        <p className="text-sm text-muted-foreground">데이터를 불러오는 데 실패했습니다.</p>
        <div className="flex items-center gap-3">
          <Button variant="outline" size="sm" onClick={() => void tenantQuery.refetch()}>
            다시 시도
          </Button>
          <Link to="/tenants" className="text-sm underline">
            목록으로 돌아가기
          </Link>
        </div>
      </div>
    );
  }

  const tenant = tenantQuery.data;
  const isActive = tenant.status === 'ACTIVE';
  // 멤버 추가 엔드포인트는 테넌트 생성과 같은 권한(platform:tenant:create)을 요구하고, 활성 테넌트에만 넣을 수 있다.
  const canAddMember = isActive && hasPermission('platform:tenant:create');

  return (
    <div className="space-y-6">
      {/* 탭 제목을 「테넌트 이름 · 테넌트 · 브랜드」로 (WD-1553) */}
      <DetailPageTitle name={tenant.name} />
      {/*
        WD-2079: 휴대폰 폭에서는 한 줄에 다 넣으면 제목 칸이 좁아져 단어 중간에서 끊긴다. 줄바꿈을 허용해 배지·버튼이 먼저 내려가게 한다.
        본문 폭이 가득 차는 lg 부터는 긴 이름이어도 지금처럼 제목이 줄어들고 버튼은 같은 줄에 남는다.
      */}
      <div className="flex flex-wrap items-center gap-4 lg:flex-nowrap">
        {/* WD-2079: 뒤로가기와 제목은 한 묶음이라 떨어지지 않는다. grow 를 주지 않아 배지는 제목 바로 옆에 남는다. */}
        <div className="flex min-w-0 items-center gap-4">
          {/* WD-1204: 제목이 줄어들 때 뒤로가기·배지·버튼이 대신 찌그러지지 않게 shrink-0 로 고정한다. */}
          <Button
            variant="ghost"
            size="icon"
            className="shrink-0"
            onClick={() => navigate('/tenants')}
            aria-label="목록으로 돌아가기"
            title="목록으로 돌아가기"
          >
            <ArrowLeft className="h-4 w-4" />
          </Button>
          {/* WD-1204: flex 자식은 min-width:auto 라 공백 없는 긴 이름이 페이지를 넓힌다 — min-w-0 + wrap-break-word 로 줄바꿈한다(자르지 않음). */}
          {/* WD-2079: break-keep 으로 한글 이름도 띄어쓰기에서만 꺾는다. 칸보다 긴 한 단어는 wrap-break-word 가 마저 나눈다. */}
          <h1
            ref={titleRef}
            tabIndex={-1}
            className={cn(
              'min-w-0 text-[28px] leading-[36px] font-semibold tracking-tight break-keep wrap-break-word',
              HEADING_FOCUS_RETURN_CLASS,
            )}
          >
            {tenant.name}
          </h1>
        </div>
        <span className="shrink-0">
          <TenantStatusBadge status={tenant.status} />
        </span>

        {hasPermission('platform:tenant:suspend') && (
          <div className="ml-auto shrink-0">
            {/* WD-1975: 두 상태가 버튼 요소 하나를 같이 쓰고 문구·동작만 바꾼다 — 상태가 바뀌어도 키보드 초점이 그 자리에 남는다. */}
            <PendingButton
              variant={isActive ? 'destructive' : 'default'}
              pending={statusPending}
              onClick={() => {
                // 활성화는 복구 방향이라 확인을 받지 않는다(D-2).
                if (isActive) setIsSuspendDialogOpen(true);
                else activateMutation.mutate();
              }}
            >
              {isActive ? '테넌트 정지' : '테넌트 활성화'}
            </PendingButton>
          </div>
        )}
      </div>

      {tenantQuery.isError && (
        <StaleDataBanner
          message="테넌트 정보를 새로 불러오지 못했습니다."
          retryPending={tenantQuery.isFetching || tenantQuery.isPaused}
          onRetry={() => void tenantQuery.refetch()}
          retryRef={staleRetryRef}
        />
      )}

      <Card>
        <CardHeader>
          <CardSectionHeading>기본 정보</CardSectionHeading>
        </CardHeader>
        <CardContent>
          {/* WD-1204: 1fr 은 min-content 아래로 줄지 않아 긴 이름이 카드를 넓힌다 — minmax(0,1fr) + wrap-break-word. */}
          <div className="grid grid-cols-[120px_minmax(0,1fr)] gap-2 text-sm wrap-break-word">
            <span className="text-muted-foreground">이름</span>
            <span>{tenant.name}</span>
            <span className="text-muted-foreground">식별자</span>
            <span className="font-mono text-[13px]">{tenant.slug}</span>
            <span className="text-muted-foreground">상태</span>
            <span>
              <TenantStatusBadge status={tenant.status} />
            </span>
            <span className="text-muted-foreground">멤버 수</span>
            <span className="tabular-nums">{tenant.memberCount}</span>
            <span className="text-muted-foreground">생성일</span>
            <span>{formatDateTimeMinute(tenant.createdAt)}</span>
          </div>
        </CardContent>
      </Card>

      {/* WD-73: 데이터셋 저장소(PostgreSQL 이면 이름만, 외부 저장소면 접속 정보·상태·확인/재발급). */}
      <TenantDataStoreCard
        tenantId={tenantId}
        canManage={hasPermission('platform:tenant:create')}
      />

      {/* WD-742: 벡터 저장소(공유/전용 Qdrant). 설치가 Qdrant 가 아니면 그리지 않는다. */}
      <TenantVectorStoreCard tenantId={tenantId} />

      <Card>
        <CardHeader className="flex flex-row items-center justify-between gap-2">
          <CardSectionHeading>멤버 ({tenant.memberCount})</CardSectionHeading>
          {/* WD-750: 정지된 테넌트에는 서버가 TENANT_SUSPENDED 로 거절한다 — 누를 수 없는 버튼을 보이지 않는다. */}
          {canAddMember && (
            <Button size="sm" variant="outline" onClick={() => setIsAddMemberOpen(true)}>
              <UserPlus className="h-4 w-4" aria-hidden="true" />
              멤버 추가
            </Button>
          )}
        </CardHeader>
        <CardContent className="space-y-3">
          {membersQuery.isError && isForbidden(membersQuery.error) ? (
            // 기본 정보는 그대로 두고 멤버 카드만 바꾼다 — 나머지 화면을 날릴 이유가 없다.
            <InlineBanner variant="info">멤버를 조회할 권한이 없습니다.</InlineBanner>
          ) : membersQuery.isError ? (
            // 403 이 아닌 실패(500·네트워크 등)를 "멤버 0명"으로 보여주면 안 된다 — 못 불러온
            // 것과 실제로 없는 것은 다르다. TenantListPage 조회 실패 문구와 같은 어휘를 쓴다.
            <InlineBanner
              variant="caution"
              actions={
                <Button variant="outline" size="sm" onClick={() => void membersQuery.refetch()}>
                  다시 시도
                </Button>
              }
            >
              데이터를 불러오는 데 실패했습니다.
            </InlineBanner>
          ) : (
            <>
              <p className="text-sm text-muted-foreground">
                역할은 워크스페이스 내 표시용이며, 실제 권한은 워크스페이스 관리자가 설정합니다.
              </p>
              <div className="rounded-md border">
                <Table aria-label="테넌트 멤버 목록">
                  <TableHeader>
                    <TableRow>
                      {/* WD-7: 이 열은 username 만 보인다(이름 필드가 없다) — 헤더도 "아이디". 계정 식별자는 일반 텍스트(02-typography §4.1). */}
                      <TableHead>아이디</TableHead>
                      <TableHead>이메일</TableHead>
                      <TableHead>역할</TableHead>
                      <TableHead>상태</TableHead>
                      <TableHead className="w-32">
                        <span className="sr-only">작업</span>
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {membersQuery.isLoading ? (
                      // 로딩 중을 "0명"으로 보여주지 않는다 — 위 에러 분기와 같은 이유다.
                      <TableSkeletonRows columns={5} rows={3} />
                    ) : membersQuery.data && membersQuery.data.length > 0 ? (
                      <TenantMemberRows
                        members={pageMembers}
                        canAssignOwner={hasPermission('platform:tenant:create')}
                        assignPending={assignOwnerMutation.isPending}
                        onAssignOwner={setOwnerTarget}
                      />
                    ) : (
                      <TableEmptyRow colSpan={5} message="멤버가 없습니다." />
                    )}
                  </TableBody>
                </Table>
              </div>
              {/* 멤버가 한 페이지 분량 이하면 SimplePagination 이 totalPages<=1 로 스스로 그리지 않는다. 로딩 중에는 0건으로 오해하지 않게 숨긴다. */}
              {!membersQuery.isLoading && (
                <SimplePagination
                  page={safePage}
                  totalPages={totalPages}
                  onPageChange={(p) => patchSearchParams(setSearchParams, { page: p }, { page: 0 })}
                  totalElements={allMembers.length}
                  pageSize={MEMBER_PAGE_SIZE}
                />
              )}
            </>
          )}
        </CardContent>
      </Card>

      <AddTenantMemberDialog
        tenantId={tenantId}
        tenantName={tenant.name}
        open={isAddMemberOpen}
        onOpenChange={setIsAddMemberOpen}
        onAdded={invalidateAfterMemberAdd}
      />

      <AssignTenantOwnerDialog
        target={ownerTarget}
        tenantName={tenant.name}
        onClose={() => setOwnerTarget(null)}
        onConfirm={(userId, confirmName) => {
          setOwnerTarget(null);
          assignOwnerMutation.mutate({ userId, confirmName });
        }}
      />

      {/*
        DeleteConfirmDialog 를 쓰지 않는다 — 그 고정 문구의 "되돌릴 수 없습니다"가 거짓이다.
        본문에 반드시 셋을 넣는다: 이름+slug(잘못된 행을 눌렀는지), 영향 인원, 최대 30분 지연.
        세 번째가 없으면 운영자는 눌렀으니 차단됐다고 믿는다(D-2).
      */}
      <AlertDialog open={isSuspendDialogOpen} onOpenChange={setIsSuspendDialogOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>테넌트 정지</AlertDialogTitle>
            <AlertDialogDescription>
              {/* WD-6: 괄호 뒤 조사는 괄호 앞 이름의 받침에 맞춘다(공백 없이). 이름이 동적이라 "를" 고정은 틀린다. */}
              {`"${tenant.name}"(${tenant.slug})${eulReul(tenant.name)} 정지합니다. 이 워크스페이스의 멤버 ${tenant.memberCount}명은 새로 로그인하거나 세션을 갱신하는 시점부터 접근이 차단됩니다. 이미 발급된 세션은 최대 30분간 유효합니다. 정지는 언제든 되돌릴 수 있습니다.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>취소</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                setIsSuspendDialogOpen(false);
                suspendMutation.mutate();
              }}
            >
              정지
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
