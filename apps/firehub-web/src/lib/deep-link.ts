import type { Location } from 'react-router-dom';

/**
 * 라우터 state 에 실린 「열려던 주소」(state.from)를 경로+쿼리+해시 문자열로 만든다. 없으면 홈(`/`).
 *
 * <p>로그인 화면(#675)과 비밀번호 변경 화면(WD-2094)이 같이 쓴다 — 조립 규칙이 갈라지면 한쪽만 쿼리·해시를 잃을 수 있다.
 * state.from 은 ProtectedRoute 의 useLocation() 이 만든 내부 객체이므로 외부 입력으로 조작할 수 없다(open redirect 위험 없음).
 */
export function deepLinkPath(state: unknown): string {
  const from = (state as { from?: Location } | null)?.from;
  return from ? `${from.pathname}${from.search}${from.hash}` : '/';
}
