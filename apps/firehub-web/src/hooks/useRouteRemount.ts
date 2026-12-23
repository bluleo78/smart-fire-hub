import { useState } from 'react';

/**
 * 「다른 항목으로 바뀌면 편집 화면 본문을 다시 마운트한다」 공용 훅 (WD-1746, 차트 빌더의 WD-1371·WD-1377 규칙).
 *
 * 무엇을: routeKey 가 바뀔 때마다 key 를 올린다. 래퍼는 이 값을 본문의 key 로 쓴다.
 * 왜: 같은 라우트 요소는 주소만 바뀌면 React 가 인스턴스를 재사용해 앞 항목의 state 가 다음 항목에 남는다.
 *
 * 예외는 하나뿐이다 — 새 항목을 저장해 /new → /:id 로 바뀌는 것은 같은 화면이므로(WD-1239) 본문이 저장 직후
 * keepFor(id) 로 알리면 그 id 로의 바로 다음 전환에서는 올리지 않는다(알림은 state 로 들고 렌더에서 읽는다 —
 * ref 는 렌더에서 읽지 않는다). 렌더 중 이전 값과 비교하므로(useEffect 가 아님) 앞 항목 값이 한 프레임도 비치지 않는다.
 *
 * @param routeKey 「같은 화면의 같은 입력」을 가리는 문자열
 * @param id 지금 주소의 항목 조각 — keepFor 로 알린 id 와 비교한다
 */
export function useRouteRemount(
  routeKey: string,
  id: string | undefined,
): {
  /** 본문의 key — routeKey 가 바뀌면 오른다 */
  key: number;
  /** 방금 만든 id 로 가는 바로 다음 전환에서는 다시 마운트하지 않는다 */
  keepFor: (id: number) => void;
} {
  const [prevRouteKey, setPrevRouteKey] = useState(routeKey);
  const [epoch, setEpoch] = useState(0);
  const [justCreatedId, setJustCreatedId] = useState<number | null>(null);
  if (routeKey !== prevRouteKey) {
    setPrevRouteKey(routeKey);
    // 길이 바뀔 때마다 표식을 비운다 — 표식은 바로 그 전환 한 번만 유효하다
    // (id 가 없으면 String(justCreatedId) 와 같지 않으므로 별도 검사가 필요 없다).
    const savedFromNew = justCreatedId !== null && id === String(justCreatedId);
    setJustCreatedId(null);
    if (!savedFromNew) setEpoch((e) => e + 1);
  }
  return { key: epoch, keepFor: setJustCreatedId };
}
