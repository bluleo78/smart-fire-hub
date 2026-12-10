import type { SetURLSearchParams } from 'react-router-dom';

/**
 * 목록 화면의 검색·필터·페이지를 주소 쿼리로 읽고 쓰는 도우미 모음 (WD-1352).
 *
 * 주소에 담아 두면 새로고침·뒤로가기·링크 공유에서 조건이 유지된다. 규칙은 세 가지다.
 *  1. 쓸 때는 늘 `replace: true` — 글자 하나마다 히스토리가 쌓이지 않게 한다.
 *  2. 기본값('' · ALL · page 0)은 주소에서 지운다 — 기본 상태의 주소는 깨끗하게 둔다.
 *  3. 읽을 때 잘못된 값은 기본값으로 읽고, 주소를 고쳐 쓰지는 않는다.
 */

/**
 * 주소 쿼리의 일부 키만 고쳐 쓴다.
 * 비동기 렌더 사이에 낡은 `searchParams` 로 다른 키를 덮어쓰지 않도록, 현재 주소(`window.location.search`)에서 시작한다.
 * 값이 null/undefined/''/기본값(defaults)과 같으면 키를 지우고, 아니면 문자열로 설정한다.
 */
export function patchSearchParams(
  setSearchParams: SetURLSearchParams,
  patch: Record<string, string | number | null | undefined>,
  defaults: Record<string, string | number> = {},
): void {
  const next = new URLSearchParams(window.location.search);
  for (const [key, value] of Object.entries(patch)) {
    const isDefault = key in defaults && String(defaults[key]) === String(value);
    if (value === null || value === undefined || value === '' || isDefault) next.delete(key);
    else next.set(key, String(value));
  }
  setSearchParams(next, { replace: true });
}

/** 0 이상의 정수 문자열만 받는다. 음수·소수·문자·null 은 fallback — `Number()` 의 관대함(공백·지수 표기)을 피한다. */
export function parseNonNegativeInt(raw: string | null, fallback: number): number {
  if (raw === null || !/^\d+$/.test(raw)) return fallback;
  const n = Number(raw);
  return Number.isSafeInteger(n) ? n : fallback;
}

/** 허용 목록에 있는 값만 받고, 아니면 fallback. */
export function readOptionParam<T extends string>(
  raw: string | null,
  allowed: readonly T[],
  fallback: T,
): T {
  return allowed.find((option) => option === raw) ?? fallback;
}

/** `YYYY-MM-DD` 형식이면서 실제로 있는 날짜일 때만 그대로 돌려주고, 아니면 빈 문자열(미지정). */
export function readDateParam(raw: string | null): string {
  if (raw === null || !/^\d{4}-\d{2}-\d{2}$/.test(raw)) return '';
  const [y, m, d] = raw.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  // 13월·2월 30일 같은 값은 Date 가 다음 달로 굴리므로, 되읽어 같은지로 실재 여부를 가른다.
  const valid =
    date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
  return valid ? raw : '';
}
