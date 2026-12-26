import { useCallback, useEffect, useRef } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';

import { PageHeading } from '@/components/PageHeading';
import { TruncatedLink } from '@/components/TruncatedLink';
import { Button } from '@/components/ui/button';
import { SearchInput } from '@/components/ui/search-input';
import { SimplePagination } from '@/components/ui/simple-pagination';
import { TableEmptyRow, TableErrorRow } from '@/components/ui/table-empty';
import { TableSkeletonRows } from '@/components/ui/table-skeleton';
import { TruncatedText } from '@/components/ui/truncated-text';
import { useDebounceValue } from '@/hooks/useDebounceValue';
import { useLastPageInfo } from '@/hooks/useLastPageInfo';
import { hasVisibleRows, useListRetryFocus } from '@/hooks/useListRetryFocus';
import { offlineListMessage, useOfflinePaused } from '@/hooks/useOnlineStatus';
import { isForbiddenError, isRetryableLoadError, listLoadErrorProps } from '@/lib/api-error';
import { membershipRoleLabel } from '@/lib/membership-role';
import { parseNonNegativeInt } from '@/lib/pagination';
import { rowClickProps } from '@/lib/row-click';

import { Badge } from '../../components/ui/badge';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '../../components/ui/table';
import { LIST_SYNC_INTERVAL_MS } from '../../hooks/queries/listSync';
import { useMyPermissions } from '../../hooks/queries/useMyPermissions';
import { useUsers } from '../../hooks/queries/useUsers';
import { AccountDisabledBadge } from './components/AccountDisabledBadge';
import { AddMemberDialog } from './components/AddMemberDialog';

export default function UserListPage() {
  // WD-985: 「검색 초기화」 뒤 초점이 body 로 떨어지지 않게 이 화면의 검색 입력으로 보낸다
  const searchInputRef = useRef<HTMLInputElement>(null);
  const navigate = useNavigate();
  // 멤버 추가 버튼 노출(user:write)·역할 지정 가능 여부(role:assign) — 최종 판정은 서버(WD-2).
  const { permissions } = useMyPermissions();
  // 페이지·검색어는 주소 쿼리(?page=·?q=)를 단일 진실 소스로 둔다 — 상세에 다녀와도 보던 위치로 돌아오게(WD-283).
  // 데이터셋 목록과 같은 규칙: 입력칸도 주소에 바로 묶고(로컬 상태와 어긋나지 않게), 조회만 디바운스한다.
  const [searchParams, setSearchParams] = useSearchParams();
  const search = searchParams.get('q') ?? '';
  // 손으로 고친 주소(?page=abc, -1)는 첫 페이지로 읽는다(WD-146 과 같은 처리)
  const page = parseNonNegativeInt(searchParams.get('page'), 0);
  const debouncedSearch = useDebounceValue(search, 300);
  const pageSize = 10;

  /** 주소 쿼리 갱신 — 빈 값·첫 페이지는 키를 지워 주소를 깔끔히 두고, 기록을 쌓지 않게 replace 한다. */
  const patchParams = useCallback(
    (patch: { q?: string; page?: number }) => {
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          for (const [key, value] of Object.entries(patch)) {
            if (value === '' || value === 0) next.delete(key);
            else if (value !== undefined) next.set(key, String(value));
          }
          return next;
        },
        { replace: true },
      );
    },
    [setSearchParams],
  );
  const setPage = (next: number) => patchParams({ page: next });

  const handleSearchChange = (value: string) => {
    patchParams({ q: value, page: 0 });
  };

  /**
   * 상세로 갈 때 넘길 router state — 지금 목록 주소(page·q)를 실어 상세의 「목록으로 돌아가기」가 이 위치로 돌아오게 한다(WD-283).
   * 행 클릭(openUser)과 이름 링크(WD-816)가 같은 값을 쓰도록 한 곳에서 만든다.
   */
  const listState = { listSearch: `?${searchParams.toString()}` };
  const openUser = (id: number) => navigate(`/admin/users/${id}`, { state: listState });

  // 목록 훅과 쪽 수 기억(useLastPageInfo)이 같은 조회 조건 객체를 쓴다
  const userParams = {
    search: debouncedSearch || undefined,
    page,
    size: pageSize,
  };
  const {
    data: users,
    isLoading,
    isPending,
    isFetching,
    isError,
    error: usersError,
    errorUpdatedAt,
    isPlaceholderData,
    isPaused,
    refetch,
  } = useUsers(userParams, {
    // 다른 세션의 멤버 추가·제거를 60초 안팎에 반영한다 — 이미 지워진 행을 눌러 404 를 만나는 일을 줄인다 (WD-1610)
    refetchInterval: LIST_SYNC_INTERVAL_MS,
  });
  // 오프라인 멈춤 판정(공용 useOfflinePaused, WD-966·WD-982·WD-971): 받은 목록 없음 또는 쪽 이동 placeholder + paused 가 실제 오프라인이면 offline(안내),
  // 데이터 없이 온라인인데 paused(탭 숨김으로 재시도 멈춤)면 waiting(스켈레톤). offline 이면 흐림·inert 없이 안내를 보인다
  const { waiting, offline } = useOfflinePaused({ data: users, isPaused, isPlaceholderData });
  // WD-1348: 쪽 이동 중 표 흐림·aria-busy·inert 와 재시도 후 포커스 처리는 공용 훅이 맡는다(오프라인 안내 중에는 placeholder 로 보지 않는다)
  const { tableProps, bodyProps, retryAction, staleBanner, recurringActionRef, focusTableForRefetch } = useListRetryFocus({
    isPending,
    isPlaceholderData: isPlaceholderData && !offline,
    isError,
    isFetching,
    isPaused,
    data: users,
    error: usersError,
    errorUpdatedAt,
    refetch,
  });

  // 5xx·네트워크 실패만 「다시 시도」를 둔다 (WD-1348) — 오류 행의 동작 자리에만 쓴다
  const loadRetryAction = isRetryableLoadError(usersError) ? retryAction : undefined;
  /**
   * 오류 행의 초기화 (WD-1422 반려 지적 ④) — 검색어만으로 목록이 빈 오류 행으로 비면
   * 목록을 벗어날 길이 없으므로 초기화 버튼을 오류 행에도 둔다.
   * 「다시 시도」의 isRetryableLoadError 조건과는 무관하게 붙이고, 403 만 막는다 — AuditLogListPage 와 같은 규칙.
   */
  const resetFiltersAction = Boolean(search) && !isForbiddenError(usersError) ? (
    <Button
      // 오류 행 버튼에만 단다 — 초점을 가진 채 오류 행이 사라지면 표로 옮겼다가 오류 행이 다시 생기면 그 버튼으로 되돌린다(WD-1349 리뷰 후속).
      // 빈 행의 초기화 버튼은 화면마다 고유 초점 규칙을 따르므로 여기 ref 를 얹지 않는다(WD-1422 리뷰 후속).
      ref={recurringActionRef}
      variant="outline"
      size="sm"
      onClick={() => {
        // 초기화로 버튼이 사라지기 전에 초점을 표로 옮긴다.
        focusTableForRefetch();
        patchParams({ q: '', page: 0 });
      }}
    >
      검색 초기화
    </Button>
  ) : undefined;

  const { totalPages, totalElements } = useLastPageInfo(users, userParams);

  // 범위 밖 페이지(북마크·멤버가 줄어든 뒤 돌아옴)는 빈 목록을 「사용자가 없습니다」로 오해하지 않게 마지막 페이지로 옮긴다(데이터셋 목록 WD-146 과 같은 처리).
  // WD-982: placeholder(쪽 이동 중 이전 쪽 data)의 totalPages 로는 판정하지 않는다 — 실제 응답이 와야 판정한다
  // WD-1610: 폴링으로 쪽 수가 줄어도 같은 판정으로 옮긴다. 다만 쪽 이동 때 먼저 보이는 그 쪽의 옛 캐시는 isPlaceholderData 가 false 라,
  // 「받아 둔 응답이 범위 밖」(cachedOutOfRange)만으로는 옮기지 않고 새 응답을 받은 뒤 — 받는 중(isFetching)·멈춤(오프라인 paused)·실패(isError)가
  // 아닐 때 — 에만 옮긴다(옛 totalPages 로 실제로 있는 쪽에서 밀어내지 않게). 받는 동안은 빈 상태 대신 스켈레톤을 보인다
  const cachedOutOfRange = !!users && !isPlaceholderData && page > 0 && page >= Math.max(users.totalPages, 1);
  const pageOutOfRange = cachedOutOfRange && !isFetching && !isPaused && !isError;
  // 스켈레톤은 받는 중일 때만 — 오프라인·실패면 그 안내가 먼저다(스켈레톤이 안내를 가리지 않게)
  const outOfRangeSkeleton = cachedOutOfRange && !offline && !isError;
  useEffect(() => {
    if (!pageOutOfRange || !users) return;
    patchParams({ page: Math.max(users.totalPages - 1, 0) });
  }, [pageOutOfRange, users, patchParams]);

  return (
    <div className="space-y-6">
      {/* 제목 행 오른쪽 주 액션 — RoleListPage 와 같은 배치(와이어프레임 ①). user:write 보유 시만. */}
      <div className="flex items-center justify-between">
        <PageHeading>사용자 관리</PageHeading>
        {/* 역할 지정은 role:assign 에 더해 고를 역할 목록(GET /roles = role:read)도 읽을 수 있어야 한다(WD-121). */}
        {permissions.has('user:write') && (
          <AddMemberDialog
            canAssignRoles={permissions.has('role:assign') && permissions.has('role:read')}
            canReadRoles={permissions.has('role:read')}
          />
        )}
      </div>

      <SearchInput
        placeholder="이름 또는 아이디로 검색..."
        inputRef={searchInputRef}
        value={search}
        onChange={handleSearchChange}
      />

      {/* WD-1393: 받아 둔 행이 보이는 채 재조회가 실패하면 표 위에 낡은 목록 배너 */}
      {staleBanner}
      {/* WD-634: 긴 값 상한 = (표 폭 100cqw − --k) × 몫. --k = 짧은 칸 선언 폭(상태) + 긴 값 칸 여백 */}
      <div className="@container [--k:calc(6rem_+_3rem)] rounded-md border">
        {/* WD-982: 쪽 이동 중 이전 행은 흐리게·누를 수 없게(키보드 포함, tbody inert) 한다 — WD-1348 부터 useListRetryFocus 의 tableProps/bodyProps 가 담당 */}
        <Table aria-label="사용자 목록" {...tableProps}>
          <TableHeader>
            <TableRow>
              <TableHead>이름</TableHead>
              <TableHead>아이디</TableHead>
              <TableHead>이메일</TableHead>
              <TableHead className="w-[6rem]">상태</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody {...bodyProps}>
            {isLoading || waiting || outOfRangeSkeleton ? (
              <TableSkeletonRows columns={4} rows={5} />
            ) : offline ? (
              // 오프라인 쪽 이동 대기는 흐림·inert 없이 안내를 보인다(WD-982, useOfflinePaused)
              <TableEmptyRow colSpan={4} message={offlineListMessage('사용자')} />
            ) : isError && !hasVisibleRows(users) ? (
              // 보이는 행이 있으면(배경 재조회 실패) 그 행을 그대로 두고, 보이는 행이 없는 실패만 오류 행으로 보인다 — 다른 목록과 같은 규칙(WD-1348, 빈 목록 재조회 실패도 오류 행 WD-1422)
              // 403 은 권한 안내, 그 밖은 서버 사유·기본 문구 — 다른 목록과 같은 공용 규칙(WD-990).
              // 5xx·네트워크 실패만 「다시 시도」를 둔다. 4xx·사용자 전환 오류는 다시 해도 같아 두지 않는다 (WD-1348)
              <TableErrorRow
                colSpan={4}
                {...listLoadErrorProps(usersError, '사용자')}
                action={(loadRetryAction || resetFiltersAction) && (
                  <div className="flex flex-wrap justify-center gap-x-2 [&>button]:mt-3">
                    {loadRetryAction}
                    {resetFiltersAction}
                  </div>
                )}
              />
            ) : users && users.content.length > 0 ? (
              users.content.map((u) => (
                <TableRow
                  key={u.id}
                  // 행은 표 행 의미(열 머리글 연동)를 지키려고 button 역할·tabIndex 를 주지 않는다(WD-816).
                  // 키보드·보조기기 진입점은 이름 칸의 링크이고, 행 onClick 은 마우스 편의로만 남긴다.
                  className="cursor-pointer hover:bg-muted/50 transition-colors row-hover"
                  // 일반 클릭은 목록 위치 state 를 싣는 openUser 로 이동하고, Ctrl/Cmd/가운데 새 탭은 state 없이 주소만 연다.
                  // 글자 선택·Shift 는 무시 — 판정은 row-click.ts(WD-1290·WD-1291)
                  {...rowClickProps(`/admin/users/${u.id}`, () => openUser(u.id))}
                >
                  {/* WD-15: 주 식별자(이름)만 굵게 — 보조 식별자(아이디)가 더 굵으면 시선이 역전된다(02 §4.1).
                      역할 라벨은 공용 매핑(lib/membership-role)으로 admin 콘솔과 같은 용어 "소유자". */}
                  {/* WD-559·WD-634: 긴 값은 표 컨테이너 비례 상한(cqw)으로 말줄임 — 이유는 TruncatedText 설명. 소유자 배지는 줄지 않게 둔다 */}
                  <TableCell className="font-medium">
                    {/* 상한은 이름+소유자 배지 묶음에 건다 — 배지가 붙어도 칸 몫을 넘지 않고, 이름(min-w-0)만 줄어든다.
                        좁을수록 줄지 않는 배지가 상한을 차지해 휴대전화 폭에서는 이름 폭이 0 이 된다 — 표 폭 42rem 미만에서는 배지를
                        아랫줄로 내린다(WD-2049). 42rem 은 배지 옆 이름이 약 5rem 이상 남는 폭이다 */}
                    <span className="inline-flex max-w-[min(16rem,calc((100cqw_-_var(--k))_*_0.26))] items-center gap-x-2 gap-y-1 @max-2xl:flex-wrap">
                      <TruncatedLink to={`/admin/users/${u.id}`} state={listState} value={u.name} className="min-w-0" />
                      {u.membershipRole === 'OWNER' && <Badge variant="outline" className="shrink-0">{membershipRoleLabel('OWNER')}</Badge>}
                    </span>
                  </TableCell>
                  <TableCell>
                    <TruncatedText value={u.username} className="max-w-[min(14rem,calc((100cqw_-_var(--k))_*_0.22))]" />
                  </TableCell>
                  <TableCell>
                    <TruncatedText value={u.email} className="max-w-[min(24rem,calc((100cqw_-_var(--k))_*_0.49))]" />
                  </TableCell>
                  <TableCell>
                    {/* 이 워크스페이스 멤버십 상태(전역 계정 아님, WD-2). 색만으로 구분하지 않도록 문구가 다르다.
                        전역 계정이 운영자에게 비활성화됐으면 옆에 계정 배지를 붙인다(WD-3).
                        WD-634: 배지가 둘이면 줄바꿈(flex-wrap)해 칸이 선언 폭(--k 에 포함)을 넘지 않게 한다. */}
                    <span className="inline-flex flex-wrap items-center gap-2">
                      <Badge variant={u.isActive ? 'success' : 'secondary'} title="이 워크스페이스 멤버십">{u.isActive ? '활성' : '정지'}</Badge>
                      {u.accountActive === false && <AccountDisabledBadge />}
                    </span>
                  </TableCell>
                </TableRow>
              ))
            ) : (
              <TableEmptyRow
                colSpan={4}
                message="사용자가 없습니다."
                resetFocusRef={searchInputRef}
                searchKeyword={debouncedSearch || undefined}
                onResetSearch={search ? () => patchParams({ q: '', page: 0 }) : undefined}
              />
            )}
          </TableBody>
        </Table>
      </div>

      {/* WD-982: 늘 그린다 — 쪽 이동 중·실패 중에도 이전 쪽으로 돌아갈 수 있게. 쪽 수가 1 이하면 컴포넌트가 스스로 숨긴다 */}
      <SimplePagination
        page={page}
        totalPages={totalPages}
        onPageChange={setPage}
        totalElements={totalElements}
        pageSize={pageSize}
      />
    </div>
  );
}
