import { truncateUtf16 } from './utf16';

/**
 * 검색 입력이 서버와 맞추는 한도. 하한·결과 상한은 Owner 검색(OwnerPicker)만 쓰고(계정 화면은 WD-47 부터 페이지 목록), 길이 상한은 두 화면이 함께 쓴다.
 * 서버 한도(PlatformUserService·PlatformAccountService)가 바뀌면 여기 한 곳만 고친다.
 */

/** 서버가 강제하는 검색어 하한. 이보다 짧으면 400 이므로 호출조차 하지 않는다. */
export const MIN_QUERY_LENGTH = 2;

/** 서버가 돌려주는 검색 결과 상한 — 안내 문구가 이 값을 말한다. */
export const MAX_SEARCH_RESULTS = 20;

/**
 * 서버가 강제하는 검색어 길이 상한(MAX_QUERY_LENGTH). 넘기면 400 이 나 화면에 「불러오지 못함」만 떠 장애처럼 보였다 —
 * 입력란이 이 길이에서 막히게 해 서버로 보내지 않는다(WD-317).
 */
export const MAX_QUERY_LENGTH = 100;

/**
 * 플랫폼 감사 로그 검색(행위자·대상) 입력 길이 상한. 서버 SearchQueryLimits.MAX_QUERY_LENGTH(1,000자)와 짝이다 —
 * 넘기면 서버가 400 을 돌려 목록이 실패로 보이므로 입력란이 이 길이에서 막히게 한다(WD-1130).
 * 위 계정 검색용 MAX_QUERY_LENGTH(100)와는 서버 한도가 달라 별도 상수로 둔다.
 */
export const MAX_AUDIT_SEARCH_LENGTH = 1000;

/**
 * 값을 maxLength(UTF-16 코드 유닛 기준 — input maxlength 와 같은 단위)로 자른다(WD-1131, 웹 원본과 같은 이름·동작).
 * 한글 IME 조합이 끝나는 순간처럼 브라우저가 maxlength 를 지키지 않고 값을 넘겨 주는 경우에도
 * 서버 상한을 넘겨 400 이 나는 검색어가 부모로 나가지 않게 하려고 컴포넌트가 직접 자른다. maxLength 가 없으면 그대로 돌려준다.
 */
export function clampToMaxLength(value: string, maxLength?: number): string {
  return maxLength === undefined ? value : truncateUtf16(value, maxLength);
}
