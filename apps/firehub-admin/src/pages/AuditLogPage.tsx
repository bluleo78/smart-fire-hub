import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useId, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';

import { auditLogsApi } from '@/api/audit-logs';
import { FilterSelect, type FilterSelectOption } from '@/components/FilterSelect';
import { PermissionDeniedBanner } from '@/components/PermissionDeniedBanner';
import { TableErrorRow } from '@/components/TableErrorRow';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { SearchInput } from '@/components/ui/search-input';
import { SimplePagination } from '@/components/ui/simple-pagination';
import { StatusBadge } from '@/components/ui/status-badge';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { TableEmptyRow } from '@/components/ui/table-empty';
import { TableSkeletonRows } from '@/components/ui/table-skeleton';
import { useDebounceValue } from '@/hooks/useDebounceValue';
import { useListRetryFocus } from '@/hooks/useListRetryFocus';
import { useClampUrlPage, useUrlPage } from '@/hooks/useUrlPage';
import { formatDateTimeSecond, localMidnightIso } from '@/lib/formatters';
import { isForbidden, listLoadErrorMessage } from '@/lib/http-errors';
import { clampToMaxLength, MAX_AUDIT_SEARCH_LENGTH } from '@/lib/search-limits';
import { patchSearchParams, readDateParam, readOptionParam } from '@/lib/search-params';
import type { PlatformAuditLogResponse } from '@/types/platform';

const PAGE_SIZE = 20;
const COLUMNS = 6;
const ALL = 'ALL';

/**
 * 플랫폼 감사 로그에 실제로 남는 액션의 한국어 라벨. 새 플랫폼 감사 액션이 생기면 여기 더한다 —
 * 매핑이 없으면 원문을 그대로 보여 준다(모르는 값을 숨기지 않는다).
 */
const ACTION_LABELS: Record<string, string> = {
  ACCOUNT_CREATE: '계정 생성',
  ACCOUNT_DEACTIVATE: '계정 비활성화',
  ACCOUNT_REACTIVATE: '계정 재활성화',
  TENANT_CREATE: '테넌트 생성',
  TENANT_SUSPEND: '테넌트 정지',
  TENANT_ACTIVATE: '테넌트 활성화',
  LOGIN: '로그인',
  LOGOUT: '로그아웃',
  // WD-290: 워크스페이스가 하나로 정해지지 않는 계정의 잠금·비밀번호 변경도 여기 남는다(없는 아이디는 로그인 실패 행만).
  ACCOUNT_LOCKED: '계정 잠금',
  PASSWORD_CHANGE: '비밀번호 변경',
  // WD-1132: 운영자 콘솔의 소유자 지정(OWNER_TRANSFER)과 그때 새로 준 ADMIN 역할(ROLE_ASSIGN) — 라벨이 없으면 원문 코드가 보인다.
  OWNER_TRANSFER: '소유권 이전',
  ROLE_ASSIGN: '역할 부여',
  // WD-1157: 테넌트 멤버 추가(PlatformTenantMemberService)·저장소 연결 확인/스크립트 재발급(TenantDataStoreSetupService)·
  // 최초 운영자 가입(PlatformAuthService)도 플랫폼 감사 로그에 남는다 — 라벨이 없으면 원문 코드가 보인다.
  MEMBER_ADD: '멤버 추가',
  TENANT_DATA_STORE_VERIFY: '저장소 연결 확인',
  TENANT_DATA_STORE_SCRIPT_REISSUE: '저장소 스크립트 재발급',
  BOOTSTRAP_SIGNUP: '최초 운영자 가입',
};

/**
 * 테넌트 표기 한 곳(WD-1180) — 이름이 있으면 "이름 (slug)", 이름 키가 없는 옛 행은 slug 만.
 * 저장소 확인·재발급, 멤버 추가·역할 부여, 소유권 이전이 모두 이 표기를 쓴다.
 */
function tenantLabelOf(m: { tenantSlug: string; tenantName?: unknown }): string {
  return typeof m.tenantName === 'string' ? `${m.tenantName} (${m.tenantSlug})` : m.tenantSlug;
}

/**
 * 대상: 계정 조치는 metadata.targetUsername, 테넌트 생명주기는 "이름 (slug)"(WD-12 — 숫자 id 는 운영자에게 의미가 없다),
 * 둘 다 없으면 resourceId, 그것도 없으면 '-'.
 * WD-1158: 소유권 이전(OWNER_TRANSFER)은 "옛1, 옛2 → 새 · 테넌트", 옛 소유자가 없던 테넌트의 복구 지정은 "→ 새 · 테넌트",
 * 이름 키가 없는 옛 행은 기존 테넌트 표기 그대로.
 * WD-1180: 최초 운영자 가입(BOOTSTRAP_SIGNUP)은 계정 숫자 id 대신 metadata.username, 멤버 추가(MEMBER_ADD)·그 짝 역할 부여(ROLE_ASSIGN)는
 * "멤버 · 테넌트"(누가 추가됐는지가 빠져 있었다). 테넌트 부분은 서버가 싣는 tenantSlug·tenantName 으로 모두 "이름 (slug)" 가 되고,
 * tenantName 이 없는 옛 행은 slug 만 보인다.
 * 해당 키가 없는 옛 행은 기존 표기(resourceId 등) 그대로.
 */
function targetOf(log: PlatformAuditLogResponse): string {
  const m = log.metadata;
  if (typeof m?.targetUsername === 'string') return m.targetUsername;
  // WD-1180: 부트스트랩 가입 행은 resourceId 가 계정 숫자 id 라 의미가 없다 — 가입한 아이디를 보인다.
  if (log.actionType === 'BOOTSTRAP_SIGNUP' && typeof m?.username === 'string') return m.username;
  if (typeof m?.tenantSlug === 'string') {
    const tenant = tenantLabelOf({ tenantSlug: m.tenantSlug, tenantName: m.tenantName });
    // WD-1158: 소유권 이전은 옛 소유자 → 새 소유자 이름을 앞에 붙인다(서버가 이름을 못 찾은 사용자는 이미 뺀다).
    // 이름 키가 없는 옛 행은 기존 테넌트 표기 그대로.
    // 옛 소유자가 없던 테넌트(복구 지정)는 fromUsernames 가 비거나 없다 — 그래도 새 소유자 이름은 보여야 한다.
    if (log.actionType === 'OWNER_TRANSFER' && typeof m.toUsername === 'string') {
      const from = Array.isArray(m.fromUsernames) ? m.fromUsernames.filter((n): n is string => typeof n === 'string') : [];
      return from.length > 0 ? `${from.join(', ')} → ${m.toUsername} · ${tenant}` : `→ ${m.toUsername} · ${tenant}`;
    }
    // WD-1180: 멤버 추가·역할 부여는 추가된 멤버를 앞에 붙인다(소유권 이전과 같은 " · " 구분). username 이 없는 행(소유권 이전이 남기는
    // ROLE_ASSIGN 등)은 기존 테넌트 표기 그대로.
    if ((log.actionType === 'MEMBER_ADD' || log.actionType === 'ROLE_ASSIGN') && typeof m.username === 'string') {
      return `${m.username} · ${tenant}`;
    }
    return tenant;
  }
  return log.resourceId ?? '-';
}

/** 액션 필터 옵션 — 「전체」 + 액션 라벨(WD-1559). 매 렌더 새로 만들지 않게 모듈 상수로 둔다. */
const ACTION_SELECT_OPTIONS: FilterSelectOption[] = [
  { value: ALL, label: '전체' },
  ...Object.entries(ACTION_LABELS).map(([value, label]) => ({ value, label })),
];

/** 주소에서 지울 기본값 — 빈 문자열은 patchSearchParams 가 알아서 지운다(WD-1352). */
const URL_DEFAULTS = { action: ALL, page: 0 };

/** 주소 action 으로 읽을 수 있는 값 — 모르는 값은 「전체」로 읽는다(WD-1352). */
const ACTION_OPTIONS = [ALL, ...Object.keys(ACTION_LABELS)];

/** 주소의 from·to 를 읽는다 — 형식이 틀린 값은 빈 값, 역전 범위는 둘 다 빈 범위로 읽는다(WD-1352). */
function readUrlRange(params: URLSearchParams): { from: string; to: string } {
  const from = readDateParam(params.get('from'));
  const to = readDateParam(params.get('to'));
  return from && to && from > to ? { from: '', to: '' } : { from, to };
}

/**
 * 운영자 콘솔 "감사 로그" 화면(WD-4) — 테넌트에 속하지 않는 감사 행만 본다.
 *
 * 워크스페이스 안의 활동은 각 워크스페이스의 감사 로그에서 본다(운영자가 테넌트 행을 보면 권한 상승이다).
 * 기간은 운영자 브라우저의 하루다 — 시작일 자정과 종료일 다음 날 자정을 절대 시각으로 보내고, 표의 시각도 같은
 * 브라우저 로컬로 그리므로 화면의 날짜와 조회 범위가 같다(WD-11).
 */
export default function AuditLogPage() {
  const actorId = useId();
  const targetId = useId();
  const fromId = useId();
  const toId = useId();
  // 「필터 초기화」는 누르면 사라지므로(WD-1272) 초점을 돌려줄 첫 필터 입력(행위자)을 쥔다.
  const actorInputRef = useRef<HTMLInputElement>(null);
  // 다섯 필터와 page 는 주소 쿼리가 원본이다(WD-1352) — 새로고침·뒤로가기·링크 공유에서 조건이 남고, 상단 링크 등
  // 화면 안 주소 변경에도 입력·결과가 따라온다. 잘못된 값은 기본값으로 읽되 주소를 고쳐 쓰지는 않는다.
  const [searchParams, setSearchParams] = useSearchParams();
  // 손으로 고친 긴 주소가 서버 상한(1,000자)을 넘겨 400 이 나지 않게 표시·조회에 쓰는 값을 자른다(주소는 고쳐 쓰지 않는다).
  const actor = clampToMaxLength(searchParams.get('actor') ?? '', MAX_AUDIT_SEARCH_LENGTH);
  const target = clampToMaxLength(searchParams.get('target') ?? '', MAX_AUDIT_SEARCH_LENGTH);
  const actionType = readOptionParam(searchParams.get('action'), ACTION_OPTIONS, ALL);
  const urlRange = readUrlRange(searchParams);
  // 날짜 칸에서 만든 역전 범위는 주소에 쓰지 않고 여기에 들고 있다(경고·조회 중지용). 만들 때의 주소 범위를 함께 기억해,
  // 주소의 범위가 따로 바뀌면(링크·뒤로가기) 이 값을 버리고 주소를 따른다.
  const [editedRange, setEditedRange] = useState<{ from: string; to: string; baseFrom: string; baseTo: string } | null>(null);
  let range = urlRange;
  if (editedRange) {
    // 기준 범위는 changeDate 가 기억할 때와 같은 live 주소(window.location)에서 읽어 비교한다 — 이 렌더의 urlRange 는 주소 갱신
    // transition 이 끝나기 전엔 낡아서, 시작일을 바꾼 직후 역전된 종료일을 고르면 기준이 어긋나 편집이 경고 없이 지워진다(WD-1352 후속).
    // 뒤로가기·링크로 주소가 따로 바뀌면 location 도 바뀌므로 그때는 여전히 편집을 버리고 주소를 따른다.
    const live = readUrlRange(new URLSearchParams(window.location.search));
    if (editedRange.baseFrom !== live.from || editedRange.baseTo !== live.to) setEditedRange(null);
    else range = editedRange;
  }
  const { from, to } = range;
  const delayedActor = useDebounceValue(actor, 300).trim();
  const delayedTarget = useDebounceValue(target, 300).trim();
  // 검색어(디바운스 반영)가 바뀌면 같은 렌더 안에서 page 를 0 으로 되돌린다 — 이 화면의 입력·초기화가 만든 변경일 때만(WD-1352, useUrlPage).
  // 액션·기간은 바꿀 때 핸들러가 page 를 함께 쓰므로 여기서 다루지 않는다.
  // 바깥 주소 변경(뒤로가기·링크)이면 디바운스 없이 주소 검색어를 바로 쓴다 — page 와 어긋난 요청을 막는다(WD-1352 후속).
  const { terms, effectivePage, markOwn } = useUrlPage(
    { actor: actor.trim(), target: target.trim() },
    { actor: delayedActor, target: delayedTarget },
  );
  const debouncedActor = terms.actor;
  const debouncedTarget = terms.target;
  // 날짜 입력은 세그먼트 단위 편집이라 역전 상태가 실제로 생긴다 — 조회를 보류하고 이유를 말한다(서버도 400).
  const inverted = Boolean(from && to && from > to);
  // WD-1577: 역전 오류 문구(<p role="alert">)의 id — 두 날짜 칸이 이 문구를 가리켜, 낭독기가 칸에 포커스할 때
  // 「오류 상태」와 사유를 함께 읽게 한다. useId 라 페이지 안 다른 role=alert(재조회 실패 배너 등)와 겹치지 않는다.
  const dateRangeErrorId = useId();
  // 두 칸이 같은 연결 규칙을 쓰도록 한 번만 만든다. 역전이 아니면 undefined 라 속성 자체가 DOM 에 없다(false·'' 금지).
  const dateRangeAria = {
    'aria-invalid': inverted ? true : undefined,
    'aria-describedby': inverted ? dateRangeErrorId : undefined,
  } as const;
  // WD-15: 필터가 하나라도 걸려 있는지 — 빈 결과를 "기록 없음" 과 "조건에 맞는 기록 없음" 으로 구분한다.
  // WD-1274: 입력 즉시 값이 아니라 디바운스 반영 값으로 센다 — 즉시 값을 읽으면 한 글자만 쳐도(또는 초기화만 눌러도)
  // 조회가 나가기 전에 문구가 먼저 바뀐다. 실제 문구는 아래 shown 을 거쳐 응답이 온 뒤에만 바뀐다.
  const hasFilter = Boolean(debouncedActor || debouncedTarget || actionType !== ALL || from || to);
  /** 모든 필터를 비운다 — 주소의 키를 한 번에 지운다(page 포함). */
  const resetFilters = () => {
    setEditedRange(null);
    // 비울 텍스트(디바운스에 아직 옛 값이 남은 것)는 따라온 뒤 아래 보정이 page 를 0 으로 되돌리게 한다 — 지금 page 를 쓰면
    // 옛 검색어 + 0쪽 요청이 한 번 더 나간다. 즉시 바뀌는 필터(액션·기간)가 있으면 어차피 새 조회라 page 0 을 함께 쓴다.
    markOwn({ actor: debouncedActor ? '' : null, target: debouncedTarget ? '' : null });
    // 기간은 화면의 from·to 만 본다 — 역전 편집(editedRange)은 둘 다 채워져 있고, 아니면 from·to 가 곧 주소 범위다.
    const immediateChanged = actionType !== ALL || Boolean(from || to);
    patchSearchParams(
      setSearchParams,
      { actor: '', target: '', action: ALL, from: '', to: '', ...(immediateChanged ? { page: 0 } : {}) },
      URL_DEFAULTS,
    );
  };
  /** 날짜 칸 변경 — 역전이 아니면 주소에 쓰고, 역전이면 로컬에만 두어 경고·조회 중지를 한다(역전이 풀리면 그때 쓴다). */
  const changeDate = (key: 'from' | 'to', value: string) => {
    // 다른 쪽 날짜는 이 렌더의 값이 아니라 지금 주소에서 읽는다 — react-router 는 주소 갱신을 transition 으로 적용해서,
    // 시작일·종료일을 연달아 바꾸면 첫 변경이 반영되기 전 렌더의 낡은 값으로 방금 쓴 날짜를 덮어쓰기 때문이다.
    // 단, 아직 주소에 못 쓴 역전 편집이 있으면 그 값을 바탕으로 한다.
    // editedRange 의 기준 범위(baseFrom·baseTo)도 같은 live 주소에서 잡는다 — 이 렌더의 urlRange 는 낡았을 수 있어, 주소 갱신 transition 이
    // 끝난 뒤 기준이 달라 보이면 방금 만든 역전 편집이 버려진다.
    const live = readUrlRange(new URLSearchParams(window.location.search));
    const base = editedRange ?? live;
    const next = { from: base.from, to: base.to, [key]: value };
    if (next.from && next.to && next.from > next.to) {
      setEditedRange({ ...next, baseFrom: live.from, baseTo: live.to });
    } else {
      setEditedRange(null);
      patchSearchParams(setSearchParams, { from: next.from, to: next.to, page: 0 }, URL_DEFAULTS);
    }
  };

  /** 행위자·대상 입력 변경 — 디바운스가 따라오면 page 를 되돌리도록 알리고 주소의 해당 키만 쓴다. */
  const changeText = (key: 'actor' | 'target', value: string) => {
    markOwn({ [key]: value });
    patchSearchParams(setSearchParams, { [key]: value }, URL_DEFAULTS);
  };

  const params = {
    actor: debouncedActor || undefined,
    target: debouncedTarget || undefined,
    actionType: actionType === ALL ? undefined : actionType,
    // WD-11: 저장 TZ 는 서버만 안다 — 로컬 자정 순간을 보내고 서버가 저장 벽시계로 바꾼다. 종료일은 다음 날 자정 미만.
    from: from ? localMidnightIso(from) : undefined,
    to: to ? localMidnightIso(to, 1) : undefined,
    page: effectivePage,
    size: PAGE_SIZE,
  };
  const query = useQuery({
    queryKey: ['platform-audit-logs', params],
    queryFn: () => auditLogsApi.search(params).then((r) => r.data),
    enabled: !inverted,
    // 페이지 이동 중 이전 결과를 유지해 페이지네이션이 사라졌다 나타나지 않게 한다.
    placeholderData: keepPreviousData,
  });

  // 주소의 page 가 마지막 쪽을 넘으면 마지막 쪽으로 고쳐 쓴다(WD-1352) — 조회를 보류한 역전 기간에는 판단하지 않는다.
  const outOfRange = useClampUrlPage(
    effectivePage,
    query.data?.totalPages ?? 0,
    query.isPlaceholderData,
    !inverted,
    query.data?.content.length === 0,
  );

  // WD-1351: 서버 사유 + 「다시 시도」 와 초점 복귀. keepPreviousData 라 placeholder 여부를 넘긴다.
  // 필터는 주소 쿼리(WD-1352)라 재조회해도 그대로 실린다.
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
    hasRows: (query.data?.content.length ?? 0) > 0,
  });

  // WD-1269·WD-1274: 빈 상태의 문구(message·필터 초기화 버튼 유무)와 재낭독 키는 「지금 필터의 응답이 도착한 뒤」에만 바꾼다.
  // keepPreviousData 라 필터를 바꾸면 새 응답 전까지 이전 결과가 화면에 남는데, 그 사이 문구·키를 바꾸면
  // 이전 결과를 새 필터 결과인 것처럼 (틀린 문구로) 낭독하게 된다. isPlaceholderData 동안은 앞 값을 유지한다.
  // (렌더 중 보정 — 위 appliedFilterKey 와 같은 방식이라 효과(useEffect) 한 틱을 거치지 않는다)
  const filterKey = [debouncedActor, debouncedTarget, actionType, from, to].join('\u0000');
  const [shown, setShown] = useState({ key: filterKey, hasFilter });
  if (!query.isPlaceholderData && (shown.key !== filterKey || shown.hasFilter !== hasFilter)) {
    setShown({ key: filterKey, hasFilter });
  }

  if (query.isError && isForbidden(query.error)) {
    return (
      <div className="space-y-6">
        <h1 className="text-[28px] leading-[36px] font-semibold tracking-tight">감사 로그</h1>
        <PermissionDeniedBanner />
      </div>
    );
  }

  const data = query.data;

  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <h1 className="text-[28px] leading-[36px] font-semibold tracking-tight">감사 로그</h1>
        <p className="text-sm text-muted-foreground">
          워크스페이스에 속하지 않는 기록입니다 — 테넌트 생성·정지·활성화, 전역 계정 비활성화·재활성화, 워크스페이스가 정해지지 않은 로그인이 남습니다.
          워크스페이스 안의 활동은 각 워크스페이스의 감사 로그에서 확인합니다.
        </p>
      </div>

      <div className="flex flex-wrap items-end gap-3">
        <div className="space-y-1">
          <Label htmlFor={actorId}>행위자</Label>
          <SearchInput plain inputRef={actorInputRef} id={actorId} className="w-48" placeholder="아이디 일부" maxLength={MAX_AUDIT_SEARCH_LENGTH} value={actor} onChange={(v) => changeText('actor', v)} />
        </div>
        <div className="space-y-1">
          <Label htmlFor={targetId}>대상</Label>
          <SearchInput plain id={targetId} className="w-64" placeholder="아이디·테넌트 이름·식별자 일부" maxLength={MAX_AUDIT_SEARCH_LENGTH} value={target} onChange={(v) => changeText('target', v)} />
        </div>
        <div className="space-y-1">
          <span className="text-sm font-medium">액션</span>
          {/* 비모달 FilterSelect(WD-1559): Radix Select 는 열 때 문서 전체를 잠가 저사양에서 느렸다 */}
          <FilterSelect
            aria-label="액션"
            className="w-40"
            value={actionType}
            onValueChange={(v) => patchSearchParams(setSearchParams, { action: v, page: 0 }, URL_DEFAULTS)}
            options={ACTION_SELECT_OPTIONS}
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor={fromId}>시작일</Label>
          <Input id={fromId} type="date" className="w-40" max={to || undefined} {...dateRangeAria} value={from} onChange={(e) => changeDate('from', e.target.value)} />
        </div>
        <div className="space-y-1">
          <Label htmlFor={toId}>종료일</Label>
          <Input id={toId} type="date" className="w-40" min={from || undefined} {...dateRangeAria} value={to} onChange={(e) => changeDate('to', e.target.value)} />
        </div>
      </div>

      {/* 기간 역전은 필드 유효성 오류 — 배너가 아니라 인라인 오류 문구(06 패턴 선택 가이드, 웹 #541 과 통일). */}
      {inverted && (
        <p id={dateRangeErrorId} role="alert" className="text-sm text-destructive">
          시작일이 종료일보다 늦습니다. 기간을 다시 고르세요.
        </p>
      )}

      {/* 행이 보이는 채 재조회가 실패하면 표 위에서 알린다 (WD-1393) */}
      {staleBanner}

      <div className="rounded-md border">
        <Table aria-label="플랫폼 감사 로그" {...tableProps}>
          <TableHeader>
            <TableRow>
              <TableHead>시간</TableHead>
              <TableHead>행위자</TableHead>
              <TableHead>액션</TableHead>
              <TableHead>대상</TableHead>
              <TableHead>설명</TableHead>
              <TableHead>결과</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {inverted ? (
              // 조회를 보류한 상태 — "결과 없음" 으로 보이면 기간이 틀린 것과 기록이 없는 것을 구분할 수 없다.
              <TableEmptyRow colSpan={COLUMNS} message="기간을 고치면 결과가 표시됩니다." />
            ) : query.isLoading || outOfRange ? (
              <TableSkeletonRows columns={COLUMNS} rows={5} />
            ) : showRetry ? (
              // 훅의 showRetry(보일 행이 없는 실패, 403 은 위에서 배너로 끝남) 일 때만 오류 행 — 행이 있는 채 재조회만 실패하면 행을 지우지 않는다(WD-1351)
              <TableErrorRow colSpan={COLUMNS} message={listLoadErrorMessage(query.error, '감사 로그')} action={retryAction} announceKey={String(query.errorUpdatedAt)} />
            ) : data && data.content.length > 0 ? (
              data.content.map((log) => (
                <TableRow key={log.id}>
                  <TableCell className="whitespace-nowrap tabular-nums">{formatDateTimeSecond(log.actionTime)}</TableCell>
                  {/* 행위자 칸 — 공백 없는 긴 이메일이 열을 밀지 않도록 안쪽 div 로 폭을 묶고 어디서든 줄바꿈한다(WD-1158).
                      anywhere 는 칸의 최소 폭을 글자 하나로 만들어 좁은 화면에서 이 칸부터 눌리므로, lg 미만에서는 내용 폭(상한 안)을
                      지키고 표를 가로로 밀게 한다. lg 이상은 결과 배지가 밀리지 않게 그대로 둔다(WD-2089) */}
                  <TableCell className="whitespace-normal">
                    <div className="max-w-[240px] [overflow-wrap:anywhere] max-lg:w-max">{log.username}</div>
                  </TableCell>
                  <TableCell>{ACTION_LABELS[log.actionType] ?? log.actionType}</TableCell>
                  {/* 대상 칸 — 소유권 이전 행은 「옛 소유자들 → 새 소유자 · 테넌트」로 길어질 수 있다. 셀의 max-width 는 표 열 폭을 못 묶고 공백 없는 긴 이메일은 꺾이지 않으므로, 안쪽 div 로 폭을 묶고 anywhere 로 어디서든 줄바꿈해 결과 칸이 밀리지 않게 한다(WD-1158). lg 미만의 내용 폭은 행위자 칸과 같다(WD-2089) */}
                  <TableCell className="whitespace-normal">
                    <div className="max-w-[320px] [overflow-wrap:anywhere] max-lg:w-max">{targetOf(log)}</div>
                  </TableCell>
                  {/* 설명 칸 — td 의 max-width 는 열 폭을 못 묶으므로 안쪽 div 에서 말줄임해 긴 설명이 열을 넓히지 않게 한다(WD-1158) */}
                  <TableCell>
                    <div className="max-w-[280px] truncate" title={log.description ?? undefined}>
                      {log.description ?? '-'}
                    </div>
                  </TableCell>
                  <TableCell>
                    {log.result === 'SUCCESS' ? (
                      <StatusBadge type="success">성공</StatusBadge>
                    ) : (
                      <StatusBadge type="error">실패</StatusBadge>
                    )}
                  </TableCell>
                </TableRow>
              ))
            ) : (
              // WD-15: 필터가 걸린 빈 결과는 "기록 없음" 과 구분하고 한 번에 되돌릴 행동을 준다.
              <TableEmptyRow
                colSpan={COLUMNS}
                message={shown.hasFilter ? '조건에 맞는 감사 로그가 없습니다.' : '감사 로그가 없습니다.'}
                // 0건인 채 필터만 바뀌어도 같은 문구를 다시 낭독한다 — 새 필터의 응답이 온 뒤에만(WD-1269)
                announceKey={shown.key}
                // 「필터 초기화」 뒤 초점은 첫 필터(행위자) 입력으로 — 누른 버튼이 사라져 body 로 떨어지지 않게(WD-1272).
                // 버튼은 지금 조건의 응답이 온 뒤의 필터 여부(shown.hasFilter)로만 보인다(WD-1274).
                onResetFilters={shown.hasFilter ? resetFilters : undefined}
                filterResetFocusRef={actorInputRef}
              />
            )}
          </TableBody>
        </Table>
      </div>

      {data && !inverted && !outOfRange && (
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
    </div>
  );
}
