import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { startTransition, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';

import { accountsApi, PLATFORM_ACCOUNTS_KEY } from '@/api/accounts';
import { AccountStatusBadge } from '@/components/AccountStatusBadge';
import { CreateAccountDialog } from '@/components/CreateAccountDialog';
import { PermissionDeniedBanner } from '@/components/PermissionDeniedBanner';
import { TableErrorRow } from '@/components/TableErrorRow';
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
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { SearchInput } from '@/components/ui/search-input';
import { SimplePagination } from '@/components/ui/simple-pagination';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { TableEmptyRow } from '@/components/ui/table-empty';
import { TableSkeletonRows } from '@/components/ui/table-skeleton';
import { useAuth } from '@/hooks/useAuth';
import { useDebounceValue } from '@/hooks/useDebounceValue';
import { useListRetryFocus } from '@/hooks/useListRetryFocus';
import { PLATFORM_USER_SEARCH_KEY } from '@/hooks/usePlatformUserSearch';
import { useClampUrlPage, useUrlPage } from '@/hooks/useUrlPage';
import { ARIA_DISABLED_CLASS } from '@/lib/ariaDisabled';
import { formatDateOnly } from '@/lib/formatters';
import { isForbidden, listLoadErrorMessage, serverMessage } from '@/lib/http-errors';
import { preventEnterRepeat } from '@/lib/key-repeat';
import { listSyncInterval } from '@/lib/list-sync';
import { MAX_QUERY_LENGTH } from '@/lib/search-limits';
import { patchSearchParams } from '@/lib/search-params';
import type { PageResponse, PlatformAccountResponse } from '@/types/platform';

/** 한 페이지 행 수 — 감사 로그·테넌트 목록과 같은 20. */
const PAGE_SIZE = 20;

/** 비활성화 실패 시 서버 문구를 그대로 보여 줄 상태: 400(자기 자신)·409(운영자). 재활성화는 이런 거절이 없다. */
const SERVER_REASON_STATUSES = [400, 409];

/** 주소에서 지울 기본값 — 검색어 빈 값은 patchSearchParams 가 알아서 지운다(WD-1352). */
const URL_DEFAULTS = { page: 0 };

/** WD-1612: 보일 행이 있는지 — 주기 조회(listSyncInterval)와 useListRetryFocus 가 같은 기준을 쓴다. */
const hasAccountRows = (d?: PageResponse<PlatformAccountResponse>) => (d?.content.length ?? 0) > 0;

/**
 * 계정 생성 버튼 + 대화상자 — 열림 상태를 이 작은 컴포넌트에 둔다(WD-1597).
 * 상태가 페이지에 있으면 열고 닫을 때마다 목록 표 전체(20행)가 다시 렌더되어 그 커밋이 닫기·열기 처리에 얹힌다.
 * WD-1559: 열기는 전환 업데이트로 해 클릭 페인트를 먼저 내보낸다(대화상자 마운트가 클릭 한 번에 몰려 저사양 4x 에서 464ms 걸렸다).
 */
function CreateAccountAction() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button onClick={() => startTransition(() => setOpen(true))}>
        <Plus className="h-4 w-4" aria-hidden="true" />
        계정 생성
      </Button>
      <CreateAccountDialog open={open} onOpenChange={setOpen} finishLabel="확인" />
    </>
  );
}

/**
 * 비활성화·재활성화 뮤테이션 골격 — 성공 토스트+무효화, 실패 시 서버가 아는 사유는 그 문구를, 아니면
 * fallback 을 보여 준다. 두 동작이 문구와 사유 상태만 다르다.
 */
function useAccountMutation(
  fn: (id: number) => Promise<unknown>,
  onDone: () => Promise<unknown>,
  okMessage: string,
  failMessage: string,
  reasonStatuses?: number[],
) {
  return useMutation({
    mutationFn: fn,
    onSuccess: () => {
      toast.success(okMessage);
      // WD-1975: 재조회가 끝날 때까지 pending 을 유지한다 — 옛 상태의 버튼을 다시 눌러 요청이 겹치지 않게.
      return onDone();
    },
    onError: (error) => toast.error(serverMessage(error, reasonStatuses) ?? failMessage),
  });
}

/**
 * 운영자 콘솔 "계정" 화면(#784) — 전역 계정(`user.is_active`) 목록·생성(WD-46)·비활성화·재활성화.
 *
 * WD-2 이후 워크스페이스 화면의 활성 스위치는 "그 워크스페이스 멤버십 정지" 라 전역 잠금 수단이 여기뿐이다.
 * WD-47: 검색 전용(2자·20건 상한)에서 전체 목록 + 서버 페이지네이션으로 바꿨다 — 첫 진입에 생성 최신순 목록을 보이고,
 * 검색창은 1자부터 필터로 쓴다. 소속 수 열로 아무 워크스페이스에도 속하지 않은 계정("미소속")을 바로 찾는다.
 * 비활성화는 확인 다이얼로그(D-2: 범위·즉시/지연·되돌릴 수 있음을 말한다), 재활성화는 복구 방향이라 즉시.
 */
export default function AccountListPage() {
  const { hasPermission } = useAuth();
  const queryClient = useQueryClient();
  // 검색어·페이지는 주소 쿼리가 원본이다(WD-1352) — 새로고침·뒤로가기·링크 공유에서 조건이 남는다.
  const [searchParams, setSearchParams] = useSearchParams();
  // 검색어는 주소에서 직접 읽는다 — 상단 링크 등 화면 안 주소 변경에도 입력·결과가 따라온다(IME 조합은 SearchInput 의 draft 가 보호).
  const keyword = searchParams.get('q') ?? '';
  // 「검색 초기화」 버튼은 누르면 사라지므로(WD-1270), 초점을 검색 입력으로 되돌릴 대상으로 ref 를 둔다.
  const searchInputRef = useRef<HTMLInputElement>(null);
  const debouncedKeyword = useDebounceValue(keyword, 300).trim();
  const canChange = hasPermission('platform:tenant:suspend');
  const [target, setTarget] = useState<PlatformAccountResponse | null>(null);
  // 계정 생성(WD-46)은 테넌트 생성의 앞단이라 같은 권한을 쓴다(서버 PlatformAccountController#create 주석).
  const canCreate = hasPermission('platform:tenant:create');
  const columns = canChange ? 6 : 5;

  // 검색어(디바운스 반영)가 바뀌면 같은 렌더 안에서 page 를 0 으로 되돌린다 — 이 화면의 입력이 만든 변경일 때만(WD-1352, useUrlPage).
  // 바깥 주소 변경(뒤로가기·링크)이면 디바운스 없이 주소 검색어를 바로 쓴다 — page 와 어긋난 요청을 막는다(WD-1352 후속).
  const { terms, effectivePage, markOwn } = useUrlPage({ q: keyword.trim() }, { q: debouncedKeyword });
  const debounced = terms.q;

  /** 이 화면의 입력이 검색어를 바꿨다 — 디바운스가 따라오면 page 를 되돌리도록 알리고 주소의 q 만 쓴다. */
  const changeKeyword = (value: string) => {
    markOwn({ q: value });
    patchSearchParams(setSearchParams, { q: value }, URL_DEFAULTS);
  };

  const params = { q: debounced || undefined, page: effectivePage, size: PAGE_SIZE };
  const query = useQuery({
    queryKey: [PLATFORM_ACCOUNTS_KEY, params],
    queryFn: () => accountsApi.list(params).then((r) => r.data),
    // 페이지 이동 중 이전 결과를 유지해 표·페이지네이션이 사라졌다 나타나지 않게 한다.
    placeholderData: keepPreviousData,
    // WD-1612: 목록에 머무는 동안 60초마다 지금 보는 쪽을 다시 조회해 다른 세션의 생성·비활성화를 반영한다.
    refetchInterval: listSyncInterval(hasAccountRows),
  });

  // 주소의 page 가 마지막 쪽을 넘으면 마지막 쪽으로 고쳐 쓴다(WD-1352).
  const outOfRange = useClampUrlPage(
    effectivePage,
    query.data?.totalPages ?? 0,
    query.isPlaceholderData,
    true,
    query.data?.content.length === 0,
  );

  // WD-1351: 서버 사유 + 「다시 시도」 와 초점 복귀. keepPreviousData 라 placeholder 여부를 넘긴다.
  // hasRows: 0건을 받아 둔 채 재조회가 실패하면 data 는 있어도 보일 행이 없으므로 오류 행을 보이게 한다.
  const { showRetry, tableProps, retryAction, staleBanner } = useListRetryFocus({
    isPending: query.isPending,
    isPlaceholderData: query.isPlaceholderData,
    isError: query.isError,
    isFetching: query.isFetching,
    isPaused: query.isPaused,
    error: query.error,
    errorUpdatedAt: query.errorUpdatedAt,
    refetch: query.refetch,
    hasRows: hasAccountRows(query.data),
  });

  // WD-1274: 빈 상태 문구의 검색어는 「지금 검색어의 응답이 도착한 뒤」에만 바꾼다. keepPreviousData 라 검색어를 바꾸면
  // 새 응답 전까지 이전 결과가 남는데, 그 사이 문구를 바꾸면 아직 오지 않은 결과를 "없다"고 낭독하게 된다.
  // (렌더 중 보정 — 위 appliedKeyword 와 같은 방식이라 효과 한 틱을 거치지 않는다)
  const [shownKeyword, setShownKeyword] = useState(debounced);
  if (!query.isPlaceholderData && shownKeyword !== debounced) {
    setShownKeyword(debounced);
  }

  /**
   * 성공 후 무효화. Owner 검색(`PLATFORM_USER_SEARCH_KEY`)도 넣는 이유: 그 검색은 비활성 계정을 빼므로, 캐시가 남아
   * 있으면 방금 비활성화한 계정을 테넌트 Owner 로 고를 수 있다(아무도 못 들어가는 테넌트).
   */
  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: [PLATFORM_USER_SEARCH_KEY] });
    // WD-1975: 계정 목록 재조회만 기다린다(Owner 검색은 이 화면의 버튼 상태와 무관).
    return queryClient.invalidateQueries({ queryKey: [PLATFORM_ACCOUNTS_KEY] });
  };

  const deactivateMutation = useAccountMutation(
    (id) => accountsApi.deactivate(id),
    invalidate,
    '계정을 비활성화했습니다.',
    '계정 비활성화에 실패했습니다.',
    SERVER_REASON_STATUSES,
  );
  const activateMutation = useAccountMutation(
    (id) => accountsApi.activate(id),
    invalidate,
    '계정을 재활성화했습니다.',
    '계정 재활성화에 실패했습니다.',
  );
  // WD-1975: 버튼이 하나라 문구가 바뀌는 사이 다른 쪽 요청과 겹치지 않게 두 mutation 을 합쳐 본다.
  const pending = deactivateMutation.isPending || activateMutation.isPending;

  if (query.isError && isForbidden(query.error)) {
    return (
      <div className="space-y-6">
        <h1 className="text-[28px] leading-[36px] font-semibold tracking-tight">계정</h1>
        <PermissionDeniedBanner />
      </div>
    );
  }

  const data = query.data;
  const rows = data?.content ?? [];

  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <div className="flex items-center justify-between gap-4">
          <h1 className="text-[28px] leading-[36px] font-semibold tracking-tight">계정</h1>
          {canCreate && <CreateAccountAction />}
        </div>
        <p className="text-sm text-muted-foreground">
          전역 계정을 비활성화하면 모든 워크스페이스에 로그인할 수 없습니다. 한 워크스페이스에서만 막으려면 그
          워크스페이스 관리자가 멤버십을 정지합니다.
        </p>
      </div>

      <div className="space-y-2">
        <SearchInput
          inputRef={searchInputRef}
          placeholder="이메일·이름·아이디로 검색..."
          aria-label="계정 검색"
          maxLength={MAX_QUERY_LENGTH}
          value={keyword}
          onChange={changeKeyword}
        />
      </div>

      {/* 행이 보이는 채 재조회가 실패하면 표 위에서 알린다 (WD-1393) */}
      {staleBanner}

      <div className="rounded-md border">
        <Table aria-label="계정 목록" {...tableProps}>
          <TableHeader>
            <TableRow>
              <TableHead>이름</TableHead>
              <TableHead>아이디</TableHead>
              <TableHead>소속</TableHead>
              <TableHead>상태</TableHead>
              <TableHead>생성일</TableHead>
              {canChange && <TableHead className="text-right">작업</TableHead>}
            </TableRow>
          </TableHeader>
          <TableBody>
            {query.isLoading || outOfRange ? (
              <TableSkeletonRows columns={columns} rows={5} />
            ) : showRetry ? (
              // 훅의 showRetry(보일 행이 없는 실패, 403 은 위에서 배너로 끝남) 일 때만 오류 행 — 행이 있는 채 재조회만 실패하면 행을 지우지 않는다(WD-1351)
              <TableErrorRow colSpan={columns} message={listLoadErrorMessage(query.error, '계정')} action={retryAction} announceKey={String(query.errorUpdatedAt)} />
            ) : rows.length > 0 ? (
              rows.map((a) => (
                <TableRow key={a.id}>
                  {/* 이름 전문과 userId 를 하나의 title 로 합친다 — 칸 title 과 span title 이 겹쳐 userId 쪽이 가려지고,
                      이름과 같은 title 이 스크린리더에 두 번 읽히던 문제를 함께 없앤다(WD-1628 리뷰 지적 5). */}
                  <TableCell className="font-medium">
                    <span className="inline-flex items-center gap-2">
                      <span className="max-w-[16rem] truncate" title={`${a.name} (userId: ${a.id})`}>{a.name}</span>
                      {a.operator && <Badge variant="outline">운영자</Badge>}
                    </span>
                  </TableCell>
                  {/* WD-15: 아이디는 이메일 형식이 강제된다 — 같은 값을 두 열에 반복하지 않고, 이메일이 다를 때만 보조 줄.
                      대소문자만 다른 주소는 같은 메일함이라 반복으로 본다. */}
                  <TableCell>
                    {/* WD-1644: 아이디·이메일이 길면(공백 없는 값) 칸이 넓어져 소속·상태·생성일·작업 열이 밀려나므로
                        13rem(208px)으로 폭을 제한하고 말줄임 처리한다.
                        16rem 이 아니라 13rem 인 이유 — 운영자 배지·작업 칸 안내까지 겹친 가장 넓은 행도 1440 뷰포트에서
                        16rem 이름 칸 옆에 가로 넘침 없이 들어오게 하기 위함이다. 잘린 전문은 title 로 남긴다(이메일 title 은 「이메일 」 접두어 제외). */}
                    <div className="max-w-[13rem] truncate" title={a.username}>{a.username}</div>
                    {a.email && a.email.toLowerCase() !== a.username.toLowerCase() && (
                      <div className="max-w-[13rem] truncate text-xs text-muted-foreground" title={a.email}>이메일 {a.email}</div>
                    )}
                  </TableCell>
                  {/* 소속 0 은 숫자 "0개" 대신 배지로 — 아무 워크스페이스에도 못 들어가는 계정을 훑어보며 찾게 한다. */}
                  <TableCell>
                    {a.membershipCount > 0 ? (
                      <span className="tabular-nums">{a.membershipCount}개</span>
                    ) : (
                      <Badge variant="secondary">미소속</Badge>
                    )}
                  </TableCell>
                  <TableCell>
                    <AccountStatusBadge active={a.active} />
                  </TableCell>
                  <TableCell className="tabular-nums">{formatDateOnly(a.createdAt)}</TableCell>
                  {canChange && (
                    <TableCell className="text-right">
                      {/* WD-1975: 두 상태가 버튼 요소 하나를 같이 쓰고 문구·동작만 바꾼다 — 상태가 바뀌어도 키보드 초점이 그 자리에 남는다. */}
                      <div className="flex flex-col items-end gap-1">
                        <Button
                          variant="outline"
                          size="sm"
                          aria-label={`${a.name} 계정 ${a.active ? '비활성화' : '재활성화'}`}
                          disabled={a.active && a.operator}
                          // WD-1975: 처리 중에는 disabled 대신 aria-disabled + 클릭 가드 — disabled 는 초점을 body 로 떨어뜨린다.
                          aria-disabled={pending || undefined}
                          className={ARIA_DISABLED_CLASS}
                          onKeyDown={preventEnterRepeat}
                          onClick={() => {
                            if (pending) return;
                            if (a.active) setTarget(a);
                            else activateMutation.mutate(a.id);
                          }}
                        >
                          {a.active ? '비활성화' : '재활성화'}
                        </Button>
                        {/* 운영자 계정은 서버가 409 로 막는다 — 꺼진 이유를 눈에 보이게(WD-1527).
                            비활성 버튼은 pointer-events: none 이라 title 툴팁이 뜨지 않는다. */}
                        {a.active && a.operator && (
                          <span className="text-xs text-muted-foreground">운영자 계정은 비활성화할 수 없습니다</span>
                        )}
                      </div>
                    </TableCell>
                  )}
                </TableRow>
              ))
            ) : (
              // 검색 중 빈 결과와 전체가 빈 상태를 나눈다 — 검색 중이면 검색어와 초기화 버튼을 보인다.
              <TableEmptyRow
                colSpan={columns}
                message="등록된 계정이 없습니다."
                searchKeyword={shownKeyword || undefined}
                // q 만 지운다 — page 는 디바운스가 따라온 뒤 보정이 0 으로 되돌린다(지금 쓰면 이전 검색어 + 0쪽 요청이 한 번 더 나간다).
                onResetSearch={() => changeKeyword('')}
                resetFocusRef={searchInputRef}
              />
            )}
          </TableBody>
        </Table>
      </div>

      {data && data.totalPages > 0 && !outOfRange && (
        <SimplePagination
          page={effectivePage}
          totalPages={data.totalPages}
          onPageChange={(p) => patchSearchParams(setSearchParams, { page: p }, URL_DEFAULTS)}
          totalElements={data.totalElements}
          pageSize={PAGE_SIZE}
          // 새 응답 전(이전 결과를 들고 있는 동안)에는 건수를 낭독하지 않는다 — 틀린 건수 낭독 방지(WD-1554)
          announce={!query.isPlaceholderData}
        />
      )}

      {/*
        DeleteConfirmDialog 를 쓰지 않는다 — "되돌릴 수 없습니다" 고정 문구가 거짓이다(D-2).
        본문에 반드시: 이름+아이디, 범위(모든 워크스페이스), 즉시 막히는 것(권한을 검사하는 요청만 — 예약 실행 전체가 멈추는 것은 아니다), 남는 것(최대 30분), 되돌릴 수 있음.
        "즉시 거부"는 PermissionRepository 의 user 활성 조인에 기대는 문장이다 — 그 조인을 빼면 이 문구도 고친다.
      */}
      <AlertDialog open={target !== null} onOpenChange={(open) => !open && setTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>계정 비활성화</AlertDialogTitle>
            <AlertDialogDescription>
              {target &&
                `"${target.name}"(${target.username}) 계정을 비활성화합니다. 모든 워크스페이스에서 로그인할 수 없고, 권한이 필요한 작업은 즉시 거부됩니다. 이미 열린 화면은 최대 30분간 일부 보일 수 있습니다. 재활성화하면 다시 로그인해 쓸 수 있습니다.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>취소</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                if (target) deactivateMutation.mutate(target.id);
                setTarget(null);
              }}
            >
              비활성화
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
