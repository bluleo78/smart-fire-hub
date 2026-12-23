import { useQuery } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { useEffect, useMemo, useRef } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';

import { tenantsApi } from '@/api/tenants';
import { FilterSelect, type FilterSelectOption } from '@/components/FilterSelect';
import { PermissionDeniedBanner } from '@/components/PermissionDeniedBanner';
import { TableErrorRow } from '@/components/TableErrorRow';
import { TenantStatusBadge } from '@/components/TenantStatusBadge';
import { Button } from '@/components/ui/button';
import { SearchInput } from '@/components/ui/search-input';
import { SimplePagination } from '@/components/ui/simple-pagination';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { DelayedStatus, TableEmptyRow } from '@/components/ui/table-empty';
import { TableSkeletonRows } from '@/components/ui/table-skeleton';
import { useAuth } from '@/hooks/useAuth';
import { useDebounceValue } from '@/hooks/useDebounceValue';
import { useListRetryFocus } from '@/hooks/useListRetryFocus';
import { formatDateOnly } from '@/lib/formatters';
import { isForbidden, listLoadErrorMessage } from '@/lib/http-errors';
import { listSyncInterval } from '@/lib/list-sync';
import { classifyRowClick, ROW_NAVIGATE_DELAY_MS, type RowClickAction } from '@/lib/row-click';
import { parseNonNegativeInt, patchSearchParams, readOptionParam } from '@/lib/search-params';
import type { TenantSummaryResponse } from '@/types/platform';

const PAGE_SIZE = 20;

/** 상태 필터 값. 첫 항목이 기본값이라 주소에서는 생략한다(WD-1352). */
const STATUS_OPTIONS = ['ALL', 'ACTIVE', 'SUSPENDED'] as const;
/** 상태 필터 문구 — 키를 STATUS_OPTIONS 로 묶어 값을 더하면 문구가 빠졌을 때 타입 오류가 난다. */
const STATUS_LABELS: Record<(typeof STATUS_OPTIONS)[number], string> = {
  ALL: '전체',
  ACTIVE: '활성',
  SUSPENDED: '정지됨',
};
/** 상태 필터 옵션(WD-1559) — STATUS_OPTIONS 에서 만들어 두 목록이 어긋나지 않는다. */
const STATUS_SELECT_OPTIONS: FilterSelectOption[] = STATUS_OPTIONS.map((value) => ({
  value,
  label: STATUS_LABELS[value],
}));

/** 주소에서 지울 기본값 — 검색어 빈 값은 patchSearchParams 가 알아서 지운다. */
const URL_DEFAULTS = { status: 'ALL', page: 0 };

/** WD-1612: 보일 행이 있는지 — 주기 조회(listSyncInterval)와 useListRetryFocus 가 같은 기준을 쓴다(필터 전 서버 목록). */
const hasTenantRows = (d?: TenantSummaryResponse[]) => (d?.length ?? 0) > 0;

/** 테넌트 상세 경로. 같은 탭 이동·새 탭·키보드가 같은 주소를 쓰도록 한 곳에서 만든다. */
const tenantPath = (id: number) => `/tenants/${id}`;

/** 이벤트 대상이 행 안의 <a> 링크인지. 링크의 브라우저 기본 동작을 행 핸들러가 가로채지 않게 가른다. */
const isInsideLink = (e: { target: EventTarget }) => (e.target as Element).closest('a') !== null;

/** 행의 가운데 버튼 기본 동작을 막는다(링크 안은 제외) — 누를 때(자동 스크롤)와 뗄 때(리눅스 붙여넣기) 같은 기준을 쓴다. */
const blockMiddleDefault = (e: React.MouseEvent) => {
  if (e.button === 1 && !isInsideLink(e)) e.preventDefault();
};

/**
 * 테넌트 목록.
 *
 * `GET /tenants` 는 쿼리 파라미터가 없고 배열을 통째로 준다 — 검색·상태 필터·페이징이 전부
 * 클라이언트인 것은 서버가 그렇게 생겼기 때문이다. 서버 페이징을 흉내 내면 두 번째 페이지가
 * 존재하지 않는 요청을 보내게 된다.
 *
 * 행 안에 인라인 정지 버튼을 두지 않는다(D-2): 행 클릭이 상세 이동이라 히트 타깃이 겹치고,
 * 무엇보다 `memberCount` 를 읽은 뒤 누르게 만드는 편이 안전하다.
 */
export default function TenantListPage() {
  const navigate = useNavigate();
  const { hasPermission } = useAuth();
  // 검색·상태·페이지는 주소 쿼리가 원본이다(WD-1352) — 새로고침·뒤로가기·링크 공유에서 조건이 남는다.
  const [searchParams, setSearchParams] = useSearchParams();
  // 검색어도 주소에서 직접 읽는다 — 사이드바 링크·navigate 등 화면 안 주소 변경에도 입력·결과가 따라온다.
  // IME 조합 보호는 SearchInput 내부 draft 가 맡는다.
  const search = searchParams.get('q') ?? '';
  // 「검색 초기화」 버튼은 누르면 사라지므로(WD-1270), 초점을 검색 입력으로 되돌릴 대상으로 ref 를 둔다.
  const searchInputRef = useRef<HTMLInputElement>(null);
  // 「필터 초기화」 버튼도 누르면 사라지므로(WD-1272), 이 버튼이 나타난 원인인 상태 필터로 초점을 돌려줄 ref.
  const statusFilterRef = useRef<HTMLButtonElement>(null);
  const debouncedSearch = useDebounceValue(search, 300);
  // 잘못된 값은 기본값으로 읽는다(주소를 고쳐 쓰지는 않는다).
  const status = readOptionParam(searchParams.get('status'), STATUS_OPTIONS, 'ALL');
  const page = parseNonNegativeInt(searchParams.get('page'), 0);

  // 같은 탭 이동을 미루는 타이머(WD-1294). 더블·트리플 클릭이 이어지면 취소해야 하므로 ref 로 쥔다.
  const pendingNavRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancelPendingNav = () => {
    if (pendingNavRef.current !== null) {
      clearTimeout(pendingNavRef.current);
      pendingNavRef.current = null;
    }
  };
  // 언마운트 뒤에 늦게 navigate 되지 않게 정리한다.
  useEffect(() => cancelPendingNav, []);
  // 미룬 이동이 걸려 있는 사이 검색·상태 필터·페이지가 바뀌면 보이는 목록이 달라졌으니 옛 행 상세로 튀지 않게 취소한다(WD-1294 리뷰).
  useEffect(() => {
    cancelPendingNav();
  }, [search, status, page]);

  /**
   * 행 클릭 분류 결과를 실행한다.
   * 행 전체 onClick 이 글자 선택(복사)과 Ctrl/Cmd/Shift·가운데 클릭(새 탭 열기)을 가로채지 않도록,
   * 같은 탭 이동은 'navigate' 일 때만 하고 새 탭은 'new-tab' 일 때만 연다. 'ignore' 는 아무것도 하지 않는다.
   */
  const openTenant = (action: RowClickAction, id: number) => {
    if (action === 'navigate') {
      // 더블·트리플 클릭의 첫 click 도 detail 1 이라 바로 이동하면 단어를 고르려는 사용자가 튕긴다(WD-1294).
      // 그래서 이동을 잠깐 미루고, 뒤따르는 click(detail >= 2)이 오면 onClick 첫머리의 cancelPendingNav 가 취소한다.
      // 타이머가 울릴 때 글자가 골라져 있으면(드래그 직후 등) 이동하지 않는다.
      pendingNavRef.current = setTimeout(() => {
        pendingNavRef.current = null;
        if ((window.getSelection()?.toString().trim() ?? '') !== '') return;
        navigate(tenantPath(id));
      }, ROW_NAVIGATE_DELAY_MS);
    } else if (action === 'new-tab') window.open(tenantPath(id), '_blank', 'noopener');
  };

  const { data, isLoading, isPending, isError, isFetching, isPaused, error, errorUpdatedAt, refetch } = useQuery({
    queryKey: ['platform-tenants'],
    queryFn: () => tenantsApi.list().then((r) => r.data),
    // WD-1612: 목록에 머무는 동안 60초마다 다시 조회해 다른 세션의 생성·정지를 반영한다.
    refetchInterval: listSyncInterval(hasTenantRows),
  });

  const filtered = useMemo(() => {
    const keyword = debouncedSearch.trim().toLowerCase();
    return (data ?? [])
      .filter((t) => (status === 'ALL' ? true : t.status === status))
      .filter(
        (t) =>
          keyword === '' ||
          t.name.toLowerCase().includes(keyword) ||
          t.slug.toLowerCase().includes(keyword),
      )
      // 최근 생성이 운영 관심사라 createdAt 내림차순이 기본이다.
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }, [data, debouncedSearch, status]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  // 도구 막대의 건수 문구 — 보이는 글과 낭독 키(announceKey)에 같이 쓴다(WD-1554)
  const tenantCountText = `총 ${filtered.length}개`;
  const safePage = Math.min(page, totalPages - 1);
  const pageRows = filtered.slice(safePage * PAGE_SIZE, safePage * PAGE_SIZE + PAGE_SIZE);

  // WD-1351: 보일 행이 없는 실패일 때 서버 사유 + 「다시 시도」 와 초점 복귀를 맡는다(placeholder 를 쓰지 않는 목록).
  // hasRows: 0건을 받아 둔 채 재조회가 실패하면 data 는 있어도 보일 행이 없으므로 오류 행을 보이게 한다.
  // 기준은 필터 전 서버 목록(data) 이다 — 받아 둔 테넌트가 있는데 검색·상태 필터가 다 가렸을 뿐이면 「검색 결과 없음」을 그대로 둔다.
  const { showRetry, tableProps, retryAction, staleBanner } = useListRetryFocus({
    isPending,
    isError,
    isFetching,
    isPaused,
    error,
    errorUpdatedAt,
    refetch,
    hasRows: hasTenantRows(data),
  });

  const resetSearch = () => {
    patchSearchParams(setSearchParams, { q: '', page: 0 }, URL_DEFAULTS);
  };

  // 상태 필터가 걸린 빈 결과는 「테넌트 없음」이 아니라 조건 결과다(WD-318) — 감사 로그(WD-15)처럼 한 번에 되돌린다.
  const hasStatusFilter = status !== 'ALL';
  const resetFilters = () => {
    patchSearchParams(setSearchParams, { q: '', status: 'ALL', page: 0 }, URL_DEFAULTS);
  };

  // 403 은 토스트가 아니라 본문 교체다 — 재시도할 것이 없다.
  if (isError && isForbidden(error)) {
    return (
      <div className="space-y-6">
        <h1 className="text-[28px] leading-[36px] font-semibold tracking-tight">테넌트</h1>
        <PermissionDeniedBanner />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <h1 className="text-[28px] leading-[36px] font-semibold tracking-tight">테넌트</h1>
        {hasPermission('platform:tenant:create') && (
          <Button asChild>
            <Link to="/tenants/new">
              <Plus className="h-4 w-4" />
              테넌트 생성
            </Link>
          </Button>
        )}
      </div>

      <div className="flex items-center gap-3">
        <SearchInput
          inputRef={searchInputRef}
          placeholder="이름 또는 식별자로 검색..."
          value={search}
          onChange={(value) => {
            patchSearchParams(setSearchParams, { q: value, page: 0 }, URL_DEFAULTS);
          }}
        />
        {/* 비모달 FilterSelect(WD-1559): Radix Select 는 열 때 문서 전체를 잠가 저사양에서 느렸다 */}
        <FilterSelect
          triggerRef={statusFilterRef}
          aria-label="상태 필터"
          className="w-36"
          value={status}
          onValueChange={(value) => {
            patchSearchParams(setSearchParams, { status: value, page: 0 }, URL_DEFAULTS);
          }}
          options={STATUS_SELECT_OPTIONS}
        />
        {/* 목록이 아직 없거나 실패 행을 보이는 중이면(첫 조회·실패·다시 시도 중) 「총 0개」로 오해하지 않게 카운터를 숨긴다(WD-1351) */}
        {/* 1건 이상이면 role=status 로 낭독한다(WD-1554). 0건은 표의 빈 안내(role=status)가 이미 읽히므로 겹치지 않게 일반 문구로 둔다.
            여러 쪽이면 아래 페이지네이션이 「총 N건 중 a-b」를 낭독하므로 같은 건수를 두 번 읽지 않게 여기는 일반 문구로 둔다 */}
        {data && !showRetry && (
          // DelayedStatus 의 낭독 리전 div 가 flex 자식이 되므로 오른쪽 정렬(ml-auto)은 바깥 래퍼가 맡는다
          <div className="ml-auto">
            {filtered.length > 0 && totalPages <= 1 ? (
              <DelayedStatus announceKey={tenantCountText} className="text-sm text-muted-foreground tabular-nums">
                {tenantCountText}
              </DelayedStatus>
            ) : (
              <span className="text-sm text-muted-foreground tabular-nums">{tenantCountText}</span>
            )}
          </div>
        )}
      </div>

      {/* 행이 보이는 채 재조회가 실패하면 표 위에서 알린다 (WD-1393) */}
      {staleBanner}

      <div className="rounded-md border">
        <Table aria-label="테넌트 목록" {...tableProps}>
          <TableHeader>
            <TableRow>
              <TableHead>이름</TableHead>
              <TableHead>식별자</TableHead>
              <TableHead>상태</TableHead>
              <TableHead className="text-right">멤버</TableHead>
              <TableHead>생성일</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading ? (
              <TableSkeletonRows columns={5} rows={5} />
            ) : showRetry ? (
              // 훅의 showRetry(보일 행이 없는 실패, 403 은 위에서 배너로 끝남) 일 때만 오류 행 — 행이 있는 채 재조회만 실패하면 행을 지우지 않는다(WD-1351)
              <TableErrorRow colSpan={5} message={listLoadErrorMessage(error, '테넌트')} action={retryAction} announceKey={String(errorUpdatedAt)} />
            ) : pageRows.length > 0 ? (
              pageRows.map((t) => (
                // WD-1271(WCAG 1.3.1): 행에 role="button"·aria-label 을 달면 표의 행 의미가 사라져
                // 스크린리더가 열·셀 관계를 읽지 못한다. 행은 role=row 그대로 두고, 행 클릭은 마우스
                // 사용자용 보조 히트 영역으로만 남기며, 키보드·보조기기 진입점은 이름 칸의 링크가 맡는다.
                <TableRow
                  key={t.id}
                  className="cursor-pointer transition-colors hover:bg-muted/50"
                  // 행 안의 <a> 링크를 눌렀다면 행 핸들러는 아무것도 하지 않는다 — 링크의 브라우저 기본
                  // 동작(새 탭·같은 탭 이동)을 가로채거나 이중으로 열지 않게 하기 위해서다.
                  onClick={(e) => {
                    if (isInsideLink(e)) return;
                    // 연속 클릭이면 앞 클릭이 걸어 둔 지연 이동을 먼저 취소한다(WD-1294).
                    cancelPendingNav();
                    openTenant(classifyRowClick(e, window.getSelection()?.toString() ?? ''), t.id);
                  }}
                  // 가운데 버튼 자동 스크롤(커서)은 mousedown 에서 시작하므로 여기서 막아야 한다. 링크 안은 제외.
                  onMouseDown={blockMiddleDefault}
                  // WD-1728: 리눅스는 가운데 버튼을 뗄 때 고른 글자를 포커스된 입력에 붙인다. 위에서 mousedown 을 막아
                  // 포커스가 검색칸에 남으므로 검색어가 더럽혀진다. mouseup 도 막는다(auxclick 은 그대로 온다).
                  onMouseUp={blockMiddleDefault}
                  // 가운데 클릭은 브라우저가 click 이 아니라 auxclick 으로 쏜다 — 새 탭 열기를 여기서 받는다.
                  // (자동 스크롤 방지는 mousedown 에서 한다. 여기 preventDefault 는 auxclick 기본 동작 방지용.)
                  onAuxClick={(e) => {
                    // 앞 클릭이 미룬 같은 탭 이동이 가운데 클릭(새 탭)과 겹쳐 지금 탭까지 옮기지 않게 취소한다(WD-1294 리뷰).
                    cancelPendingNav();
                    if (e.button !== 1 || isInsideLink(e)) return;
                    e.preventDefault();
                    openTenant(classifyRowClick(e, ''), t.id);
                  }}
                >
                  <TableCell>
                    {/* 링크 클릭이 행 onClick 으로 번져 navigate 가 두 번 호출되지 않게 막는다.
                        inline-block + align-bottom 으로 링크가 글자 폭만 차지하게 해, 이름 칸 빈 오른쪽 클릭은
                        행 onClick(WD-1294) 에 남고 링크로 가지 않게 한다(WD-1628 리뷰 지적 4). */}
                    <Link
                      to={`/tenants/${t.id}`}
                      onClick={(e) => {
                        // 앞 행 클릭이 미룬 이동이 링크로 간 뒤 다시 옮겨 놓지 않게 취소한다(WD-1294 리뷰).
                        cancelPendingNav();
                        e.stopPropagation();
                      }}
                      className="inline-block max-w-[20rem] truncate align-bottom font-medium rounded-sm hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      title={t.name}
                    >
                      {t.name}
                    </Link>
                  </TableCell>
                  <TableCell className="font-mono text-[13px] text-muted-foreground">
                    {/* WD-1644: 공백 없는 긴 식별자가 칸을 넓혀 상태·멤버·생성일 열을 밀어내지 않도록
                        16rem 폭 제한 + 말줄임, 전문은 title 로 남긴다. */}
                    <span className="block max-w-[16rem] truncate" title={t.slug}>{t.slug}</span>
                  </TableCell>
                  <TableCell>
                    <TenantStatusBadge status={t.status} />
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{t.memberCount}</TableCell>
                  <TableCell>{formatDateOnly(t.createdAt)}</TableCell>
                </TableRow>
              ))
            ) : hasStatusFilter ? (
              // 상태 필터가 걸리면 검색어가 있어도 이 문구다 — 「검색 초기화」만으로는 필터가 남아 여전히 비어 보인다.
              <TableEmptyRow
                colSpan={5}
                message="조건에 맞는 테넌트가 없습니다."
                // 0건인 채 상태 필터·검색어만 바뀌어도 같은 문구를 다시 낭독한다(WD-1269)
                announceKey={`${status}\u0000${debouncedSearch.trim().toLowerCase()}`}
                // 「필터 초기화」 뒤 초점은 이 버튼이 나타난 원인인 상태 필터로 — 누른 버튼이 사라져 body 로 떨어지지 않게(WD-1272).
                onResetFilters={resetFilters}
                filterResetFocusRef={statusFilterRef}
              />
            ) : (
              <TableEmptyRow
                colSpan={5}
                message="등록된 테넌트가 없습니다."
                searchKeyword={debouncedSearch || undefined}
                onResetSearch={search ? resetSearch : undefined}
                resetFocusRef={searchInputRef}
              />
            )}
          </TableBody>
        </Table>
      </div>

      <SimplePagination
        page={safePage}
        totalPages={totalPages}
        onPageChange={(p) => patchSearchParams(setSearchParams, { page: p }, URL_DEFAULTS)}
        totalElements={filtered.length}
        pageSize={PAGE_SIZE}
      />
    </div>
  );
}
