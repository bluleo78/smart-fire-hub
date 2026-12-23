/**
 * 그래프 탐색·지식 모델의 온톨로지 선택 보존 도우미 (WD-1692).
 * 주소 쿼리(?ontology=<id>)와 사용자·테넌트별 localStorage 기억값, 이동의 기준 주소(WD-1822)를 다루는 순수 함수 모음이다.
 * 화면(OntologyPage)이 우선순위 판단을 이 모듈에 맡겨 로직을 단순하게 유지한다.
 */

/** 선택한 온톨로지 id 를 담는 주소 쿼리 이름. */
export const ONTOLOGY_QUERY_KEY = 'ontology';

/** 이동의 기준으로 쓰는 주소 조각. */
export type AddressParts = { pathname: string; search: string };

// 지식 모델·그래프 탐색 주소(끝의 / 허용)
const ONTOLOGY_SCREEN_PATH = /^\/knowledge-graph\/(explore|model)\/?$/;

/**
 * 이동의 기준으로 쓸 실제 주소를 돌려준다(WD-1822). navigate 직후 window.location 은 바로 바뀌지만 렌더 값(useLocation)은
 * 라우터 transition 뒤에 바뀌어, 렌더 값을 기준으로 잇달아 옮기면 앞 이동이 버려진다.
 * 실제 주소가 다른 화면이면 null — 그 화면의 쿼리를 이 화면으로 끌어오지 않는다.
 * window.location 은 이동하면 값이 바뀌는 객체라 복사해 돌려준다.
 */
export function liveOntologyAddress(rendered: AddressParts, actual: AddressParts): AddressParts | null {
  const { pathname, search } = actual;
  if (pathname !== rendered.pathname && !ONTOLOGY_SCREEN_PATH.test(pathname)) return null;
  return { pathname, search };
}

/** 주소의 다른 쿼리는 그대로 두고 ontology 만 바꾼 이동 대상(경로+쿼리)을 만든다(WD-1822). */
export function withOntology({ pathname, search }: AddressParts, id: number): string {
  const next = new URLSearchParams(search);
  next.set(ONTOLOGY_QUERY_KEY, String(id));
  return `${pathname}?${next}`;
}

/**
 * 쿼리 문자열을 온톨로지 id 로 해석한다.
 * 양의 정수 문자열만 허용한다 — 'abc'·'-5'·'1.5'·'0' 같은 값은 오류 없이 폴백시키기 위해 null.
 */
export function parseOntologyId(raw: string | null | undefined): number | null {
  if (raw == null || !/^[1-9]\d*$/.test(raw)) return null;
  const n = Number(raw);
  return Number.isSafeInteger(n) ? n : null;
}

/**
 * 마지막 선택 기억 키. 사용자·테넌트가 다르면 기억이 섞이지 않도록 둘 다 키에 넣고,
 * 하나라도 없으면 null(읽지도 쓰지도 않음).
 */
export function lastOntologyStorageKey(
  userId: number | null | undefined,
  tenantId: number | null | undefined,
): string | null {
  if (userId == null || tenantId == null) return null;
  return `ontology-explore:last:${userId}:${tenantId}`;
}

/** 기억된 id 를 읽는다. 키가 없거나 스토리지 오류·숫자 아님이면 null. */
export function readLastOntologyId(key: string | null): number | null {
  if (!key) return null;
  try {
    return parseOntologyId(localStorage.getItem(key));
  } catch {
    // 스토리지 차단(사생활 보호 모드 등)이어도 화면은 기억 없이 동작해야 한다.
    return null;
  }
}

/** id 를 기억한다. 키가 없으면 무동작, id 가 null 이면 항목 삭제, 스토리지 오류는 무시. */
export function writeLastOntologyId(key: string | null, id: number | null): void {
  if (!key) return;
  try {
    if (id == null) localStorage.removeItem(key);
    else localStorage.setItem(key, String(id));
  } catch {
    // 쓰기 실패는 기능 저하일 뿐이므로 무시한다.
  }
}

/** 화면이 직전에 믿을 수 있는 목록에서 실제로 보여 준 온톨로지 기억(WD-1715). scope 는 기억 키(사용자·테넌트). */
export type ShownOntology = { id: number; domain: string; scope: string | null };

/**
 * 보던 온톨로지가 다른 세션에서 삭제됐는지 판정한다(WD-1715).
 * 기억(prev)이 있고, 목록이 믿을 수 있는 상태(fresh)이며, 같은 사용자·테넌트(scope)의 목록인데 prev.id 가 없을 때만 prev 를 돌려준다.
 * - fresh 가 아니면(다시 받는 중·실패·오프라인 보류) 옛 목록일 수 있어 「사라짐」을 단정하지 않는다.
 * - scope 가 다르면 테넌트 전환으로 목록이 통째로 바뀐 것이라 삭제로 보지 않는다.
 */
export function detectDeletedOntology(
  prev: ShownOntology | null,
  ontologies: readonly { id: number }[] | undefined,
  fresh: boolean,
  scope: string | null,
): ShownOntology | null {
  if (!prev || !fresh || !ontologies || prev.scope !== scope) return null;
  return ontologies.some((o) => o.id === prev.id) ? null : prev;
}

/**
 * 주소 id → 기억 id 순으로, 목록에 실제 있는 첫 id 를 고른다.
 * 둘 다 없으면 null — 기존 폴백(고정 → 첫 활성 → 첫 항목)은 호출 쪽이 맡는다.
 */
export function resolveOntologyId<T extends { id: number }>(
  ontologies: readonly T[] | undefined,
  urlId: number | null,
  storedId: number | null,
): number | null {
  if (!ontologies) return null;
  const has = (id: number | null): id is number => id != null && ontologies.some((o) => o.id === id);
  if (has(urlId)) return urlId;
  if (has(storedId)) return storedId;
  return null;
}
