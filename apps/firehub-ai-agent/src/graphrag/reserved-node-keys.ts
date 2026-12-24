// 그래프 노드 속성 중 사용자 입력과 충돌하면 안 되는 예약 키 — identity/provenance 필드.
// loader 가 정의하던 것을 따로 둔 이유(WD-382): neo4j-client(그래프 읽기)도 노드의 사용자 속성만 골라내려고
// 이 목록이 필요한데, loader 가 neo4j-client 를 import 하므로 loader 에서 가져오면 순환 import 가 된다.
// entity-add.ts·property-mutation.ts 는 지금처럼 loader 의 재내보내기를 쓴다(로컬 복제 금지 — 드리프트 방지).
export const RESERVED_NODE_KEYS: ReadonlySet<string> = new Set([
  'key', 'type', 'name', 'sourceChunkIds', 'sourceDatasetIds', 'schemaVersion', 'ontologyId',
  // WD-1668: 같은 key 의 다른 표기 목록(사용자 속성 덮어쓰기 방지).
  'aliases',
  // WD-1832: 검수로 정정한 속성 이름 목록(표 투영이 덮어쓰지 않을 속성의 표시 — 사용자 속성이 덮어쓰면 안 된다).
  'correctedProperties',
  // WD-1832: 병합할 때마다 바뀌는 표시(정리가 병합이 끼었는지 알아본다 — 사용자 속성이 덮어쓰면 살아 있는 노드를 지울 수 있다).
  'mergeRevision',
  // WD-1864: 속성값의 출처 목록(사용자 속성이 덮어쓰면 살아 있는 값을 지우거나 옛 값이 남는다).
  'propertySources',
  // WD-1912: 정정한 속성의 "<속성 id>:<이름>" 목록(속성 이름을 바꿔도 정정값을 따라 옮기려는 표시).
  'correctedPropertyIds',
]);

/** 예약 속성(식별·출처 표시)을 뺀 사용자 속성만 남긴다(WD-1864). */
export function userProps(props: Record<string, unknown> | null | undefined): Record<string, unknown> {
  return Object.fromEntries(Object.entries(props ?? {}).filter(([name]) => !RESERVED_NODE_KEYS.has(name)));
}
