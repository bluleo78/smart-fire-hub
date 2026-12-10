// 출처: apps/firehub-web/src/lib/focus-lost.ts 중 admin 이 쓰는 부분만 옮김(WD-1351).
// admin 셸의 main 에는 건너뛰기 링크용 id 가 없어 웹의 「main#main-content 도 잃음」 판정은 가져오지 않는다.

/**
 * 포커스를 잃었는지 판정한다.
 * 무엇: 포커스가 있던 요소(예: 「다시 시도」 버튼)가 사라진 뒤 포커스가 갈 곳 없이 body 로 떨어졌는지 본다.
 * 왜: 이때만 훅이 표로 초점을 옮긴다 — 사용자가 일부러 다른 곳에 둔 초점은 빼앗지 않는다.
 * @param active 볼 요소(기본: 지금 document.activeElement)
 * @returns 포커스가 없거나 body 에 있으면 true
 */
export function isFocusLost(active: Element | null = document.activeElement): boolean {
  return !active || active === document.body;
}
