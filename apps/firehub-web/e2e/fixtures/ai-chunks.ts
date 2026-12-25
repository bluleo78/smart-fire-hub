/** AI 화면 지연 청크 요청 판정 (WD-452·WD-2007) */

/**
 * AI 화면 컴포넌트의 지연 청크 요청인지 — 서버 모드마다 경로가 다르다.
 * - dev: 원본 모듈 경로(쿼리 ?t=, ?v= 가 붙을 수 있어 pathname 으로 본다)
 * - preview(커밋 훅·push 게이트의 전체 E2E): 번들 청크 `/assets/<이름>-<해시>.js`
 * dev 경로만 잡던 때는 preview 에서 아무것도 붙잡지 못해, 청크가 첫 확인보다 늦게 오기만 바라는 경주가 되었고
 * 부하로 청크가 먼저 오면 재시도까지 실패했다(WD-452).
 */
export const isAIModule = (name: string) => (url: URL) =>
  url.pathname.endsWith(`/src/components/ai/${name}.tsx`) ||
  new RegExp(`/assets/${name}-[\\w-]+\\.js$`).test(url.pathname);
