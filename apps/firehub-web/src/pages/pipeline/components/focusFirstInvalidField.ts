import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * root 안에서 DOM 순서상 첫 `[aria-invalid="true"]` 칸에 포커스를 준다 (WD-1225).
 *
 * - DOM 순서 = 사용자가 화면에서 보는 위·아래 순서이므로 가장 먼저 고쳐야 할 칸으로 간다.
 * - 입력칸은 aria-describedby 로 오류 문구와 연결돼 있어, 포커스가 가면 스크린리더가 칸 이름과 오류 문구를 함께 읽는다.
 *   오류 문구에 role="alert" 를 다는 대신 이 방식을 쓰는 까닭: 포커스 낭독과 겹쳐 두 번 읽히는 것을 피한다.
 *
 * @returns 포커스할 칸을 찾았으면 true
 */
export function focusFirstInvalidField(root: ParentNode | null | undefined): boolean {
  const el = root?.querySelector<HTMLElement>('[aria-invalid="true"]');
  if (!el) return false;
  el.focus();
  return true;
}

/**
 * 제출이 검증 오류로 막혔을 때 대화상자 안 첫 오류 칸으로 포커스를 옮기는 훅 (WD-1225).
 * 트리거 생성·편집 대화상자가 같은 상태·ref·effect 를 되풀이하지 않게 한곳에 둔다.
 *
 * - `contentRef` 는 대화상자 내용(DialogContent)에 단다 — 질의 범위를 그 안으로 한정한다.
 * - `notifyBlocked()` 는 검증 오류를 상태에 넣은 직후 부른다. 포커스는 그 오류(aria-invalid)가 DOM 에 그려진 뒤
 *   effect 에서 한다. 막힌 횟수를 의존값으로 써 같은 오류로 다시 눌러도 다시 옮긴다.
 */
export function useFocusFirstInvalidOnBlocked() {
  const [blockedCount, setBlockedCount] = useState(0);
  const contentRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (blockedCount > 0) focusFirstInvalidField(contentRef.current);
  }, [blockedCount]);

  const notifyBlocked = useCallback(() => setBlockedCount((n) => n + 1), []);
  return { contentRef, notifyBlocked };
}
