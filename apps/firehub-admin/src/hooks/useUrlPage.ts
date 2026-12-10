import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';

import { parseNonNegativeInt, patchSearchParams } from '@/lib/search-params';

/** page 는 0 이 기본값이라 주소에서 지운다(WD-1352) — patchSearchParams 의 defaults 로 넘긴다. */
const PAGE_DEFAULTS = { page: 0 };

/**
 * 주소 `page` 를 읽고, 이 화면의 입력이 만든 검색어 변경에서만 page 를 0 으로 되돌리는 상태 기계 (WD-1352).
 *
 * 계정 목록·감사 로그가 같은 보정을 따로 들고 있던 것을 한곳으로 모았다. 규칙:
 * - 조회에 쓰는 검색어(디바운스 반영, `debounced`)가 바뀌면 같은 렌더 안에서 page 를 0 으로 읽는다.
 *   입력 즉시 page 를 지우면 "이전 검색어 + 0쪽" 요청이, useEffect 로 지우면 "새 검색어 + 이전 쪽" 요청이 한 번 더 나가기 때문이다.
 * - 되돌리는 것은 이 화면의 입력·초기화가 만든 변경(`markOwn` 이 기억한 값)일 때뿐이다 — 링크·뒤로가기처럼 주소가
 *   밖에서 바뀐 경우는 주소가 싣고 온 page 를 그대로 둔다.
 * - 주소의 page 는 보정이 일어날 때 지운다: 그 순간의 주소 page 를 `staleUrlPage` 로 기억해 그 값이 주소에 남아 있는 동안만
 *   0 쪽으로 읽고, effect 가 주소의 page 를 지우면 기억도 렌더 중에 비운다.
 *
 * @param debounced 조회에 실제로 쓰이는(trim 된) 검색어들 — 키는 호출부가 정한다(예: `{ q }`, `{ actor, target }`).
 *   매 렌더 새 객체여도 된다(키별 값으로 비교한다).
 * @returns `page` 주소의 page 원값, `effectivePage` 조회·표시에 쓸 page, `markOwn` 입력이 바꾼 검색어를 알리는 함수
 *   (문자열은 trim 해 기억하고, null 은 기억을 지운다).
 */
export function useUrlPage<K extends string>(debounced: Record<K, string>) {
  const [searchParams, setSearchParams] = useSearchParams();
  const page = parseNonNegativeInt(searchParams.get('page'), 0);
  // 이 화면의 입력이 내보낸 값 — 디바운스가 이 값에 도달했을 때만 "내가 만든 변경"으로 본다.
  const [own, setOwn] = useState<Partial<Record<K, string | null>>>({});
  const [applied, setApplied] = useState(debounced);
  const [staleUrlPage, setStaleUrlPage] = useState<number | null>(null);

  let effectivePage = staleUrlPage !== null && page === staleUrlPage ? 0 : page;
  const keys = Object.keys(debounced) as K[];
  const changed = keys.filter((k) => applied[k] !== debounced[k]);
  if (changed.length > 0) {
    setApplied(debounced);
    const hit = changed.filter((k) => own[k] === debounced[k]);
    if (hit.length > 0) {
      const nextOwn = { ...own };
      for (const k of hit) nextOwn[k] = null;
      setOwn(nextOwn);
      setStaleUrlPage(page === 0 ? null : page);
      effectivePage = 0;
    }
  } else if (staleUrlPage !== null && page !== staleUrlPage) {
    setStaleUrlPage(null);
  }
  useEffect(() => {
    if (staleUrlPage !== null && page === staleUrlPage) {
      patchSearchParams(setSearchParams, { page: 0 }, PAGE_DEFAULTS);
    }
  }, [staleUrlPage, page, setSearchParams]);

  /** 이 화면의 입력·초기화가 검색어를 바꿨다 — 디바운스가 따라오면 page 를 0 으로 되돌릴 값으로 기억한다. */
  const markOwn = (patch: Partial<Record<K, string | null>>) => {
    setOwn((prev) => {
      const next = { ...prev };
      for (const k of Object.keys(patch) as K[]) {
        const v = patch[k];
        next[k] = typeof v === 'string' ? v.trim() : null;
      }
      return next;
    });
  };

  return { page, effectivePage, markOwn };
}

/**
 * 주소의 page 가 마지막 쪽을 넘으면(손으로 고친 주소·그 사이 줄어든 데이터) 마지막 쪽으로 고쳐 쓴다(WD-1352).
 * 자리표시(이전) 데이터의 totalPages 로는 판단하지 않는다 — 새 응답이 와야 실제 범위를 안다.
 * useUrlPage 와 따로 둔 이유: effectivePage 로 조회한 뒤에야 totalPages 를 알기 때문이다(호출 순서).
 *
 * @param enabled false 면 판단하지 않는다(예: 조회를 보류한 상태)
 * @returns 범위를 넘어 보정 중인지 — 이 동안 빈 상태 대신 스켈레톤을 보이고 페이지네이션을 숨기는 데 쓴다.
 */
export function useClampUrlPage(
  effectivePage: number,
  totalPages: number,
  isPlaceholderData: boolean,
  enabled = true,
): boolean {
  const [, setSearchParams] = useSearchParams();
  const outOfRange = enabled && !isPlaceholderData && totalPages > 0 && effectivePage >= totalPages;
  useEffect(() => {
    if (outOfRange) patchSearchParams(setSearchParams, { page: totalPages - 1 }, PAGE_DEFAULTS);
  }, [outOfRange, totalPages, setSearchParams]);
  return outOfRange;
}
