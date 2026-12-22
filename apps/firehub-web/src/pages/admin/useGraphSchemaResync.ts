import { useEffect, useMemo, useRef } from 'react';

/**
 * 다시 받는 시점(에피소드 시작 기준). 서버가 그래프를 읽는 시점에 노드 타입 이름을 지금 온톨로지에 맞추므로(WD-1669)
 * 보통은 첫 시도로 맞는다. 뒤의 간격은 모르는 타입이 남은 경우(재조회의 일시 실패, 서버가 맞추지 않는 옛 형식 key,
 * 그래프가 스키마보다 새로운 순서 차이)에만 쓴다.
 */
export const RESYNC_DELAYS_MS = [0, 5_000, 30_000] as const;

/**
 * 스키마(60초 폴링)와 인스턴스 그래프(수 MB 라 폴링 안 함)의 타입 이름이 어긋나면 다시 받는다(WD-1700).
 * 다른 세션이 타입 이름을 바꾸면 칩(스키마)과 노드 타입(그래프)이 갈라지기 때문이다.
 *
 * - unknown: 스키마에 없는 타입의 노드가 있다.
 * - renamed: 같은 온톨로지의 직전 타입(id 기준)이 이름이 바뀌었거나 사라졌다.
 *
 * 둘 중 하나면 에피소드를 연다. unknown 만으로는 같은 스키마 서명을 다시 열지 않고(고아 타입이 무한히 다시 받게 하지 않도록),
 * renamed 는 항상 다시 연다.
 *
 * paused(수정 모드 — 스키마를 다시 받지 않는 동안)에서 쓴 시도는 헛돌았을 수 있어, 풀린 뒤 모르는 타입이 남아 있으면 그 서명을 한 번 다시 연다.
 */
export function useGraphSchemaResync({
  ontologyId,
  entities,
  nodes,
  refetchGraph,
  refetchSchema,
  paused = false,
}: {
  ontologyId: number | null | undefined;
  entities: ReadonlyArray<{ id?: number | null; type: string }> | undefined;
  nodes: ReadonlyArray<{ type: string }> | undefined;
  /** fresh: 이름 변경 전에 출발한 요청의 응답은 쓰면 안 된다(이름 변경의 첫 시도). 아니면 진행 중 요청에 합류해도 된다. */
  refetchGraph: (options: { fresh: boolean }) => unknown;
  refetchSchema: () => unknown;
  paused?: boolean;
}): void {
  // 로딩 중(undefined)은 "어긋남 없음"이 아니라 "아직 모름"이라 따로 구분한다.
  const loaded = entities !== undefined && nodes !== undefined;
  // 그래프 노드가 수천 개일 수 있어 입력이 바뀔 때만 다시 훑는다.
  const unknown = useMemo(() => {
    if (!entities || !nodes) return false;
    const known = new Set(entities.map((e) => e.type));
    return nodes.some((n) => !known.has(n.type));
  }, [entities, nodes]);
  // 에피소드 키 — 설명만 바뀐 새 배열이나 순서 변경에는 같은 값이 나오도록 id:type 을 정렬한다.
  // id 는 숫자거나 비어 있어 첫 ':' 로 갈리고, 바깥 JSON 이 타입 이름 사이의 경계를 지킨다.
  const key = useMemo(
    () =>
      ontologyId == null || !entities
        ? null
        : JSON.stringify([ontologyId, entities.map((e) => `${e.id ?? ''}:${e.type}`).sort()]),
    [ontologyId, entities],
  );

  // 타이머와 아래 effect 가 읽는 최신 값. 콜백 참조가 렌더마다 바뀌어도 타이머를 다시 걸지 않기 위해 ref 로 둔다.
  const latest = useRef({ entities, unknown, paused, refetchGraph, refetchSchema });
  useEffect(() => {
    latest.current = { entities, unknown, paused, refetchGraph, refetchSchema };
  });

  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  // 연 에피소드의 키 → 멈춘(paused) 동안 시도를 썼는지. 키별이라 온톨로지를 오간 뒤에도 다시 열 수 있다.
  const opened = useRef(new Map<string, boolean>());
  const previous = useRef<{ ontologyId: number; types: Map<number, string> } | null>(null);

  // 키가 바뀌거나 언마운트되면 남은 시도를 버린다.
  useEffect(() => {
    const openedKeys = opened.current;
    return () => {
      const unfinished = timers.current.length > 0;
      timers.current.forEach(clearTimeout);
      timers.current = [];
      // 끝내지 못하고 취소한 에피소드는 다시 열 수 있어야 한다(StrictMode 의 effect 재실행 포함).
      if (unfinished && key !== null) openedKeys.delete(key);
    };
  }, [key]);

  useEffect(() => {
    const current = latest.current.entities;
    if (key === null || ontologyId == null || !current) return;

    // id 없는 타입은 이름이 바뀐 것을 알 수 없어 비교에서 뺀다.
    const types = new Map<number, string>();
    for (const e of current) if (e.id != null) types.set(e.id, e.type);
    const before = previous.current;
    const renamed =
      before?.ontologyId === ontologyId && [...before.types].some(([id, type]) => types.get(id) !== type);
    previous.current = { ontologyId, types };

    // 어긋남이 풀린 키는 닫아 두지 않는다 — 다시 어긋나면 새로 시도한다.
    if (loaded && !unknown) opened.current.delete(key);
    if (!paused && opened.current.get(key)) opened.current.delete(key);
    // 실제 이름 변경은 시도를 마친 서명으로 되돌아온 것이어도 다시 연다(고아 타입이 있으면 그 키가 닫히지 않아서다).
    if (!renamed && (!unknown || opened.current.has(key))) return;

    opened.current.set(key, false);
    timers.current.forEach(clearTimeout);
    timers.current = RESYNC_DELAYS_MS.map((delay, attempt) =>
      setTimeout(() => {
        // 마지막 타이머가 돌면 비워, 정리 effect 가 끝난 에피소드를 취소로 보지 않게 한다(고아 타입 루프 방지).
        if (attempt === RESYNC_DELAYS_MS.length - 1) timers.current = [];
        const now = latest.current;
        // 두 타입이 이름을 맞바꾸거나 타입이 삭제되면 노드 이름이 모두 아는 이름이어도 그래프는 옛 상태일 수 있어,
        // unknown 이 아니어도 한 번은 받는다.
        if (!(now.unknown || (renamed && attempt === 0))) return;
        if (now.paused) opened.current.set(key, true);
        // 이름 변경 전에 시작한 요청은 옛 이름을 가져올 수 있어, 이름 변경의 첫 시도만 새 요청을 요구한다.
        void now.refetchGraph({ fresh: renamed && attempt === 0 });
        // 그래프가 스키마보다 새로운 경우를 위해 첫 시도에는 스키마도 받는다.
        if (attempt === 0 && now.unknown) void now.refetchSchema();
      }, delay),
    );
  }, [key, loaded, unknown, ontologyId, paused]);
}
