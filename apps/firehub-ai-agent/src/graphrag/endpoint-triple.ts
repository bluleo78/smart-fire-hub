// 관계 끝점 조합의 허용 판정(WD-1797 규칙, WD-1813 에서 키 기준으로 바꿈).
// ontology.ts 가 아니라 별도 파일인 이유: 키 해석 정본(resolver.ts)을 ontology.ts 에서 import 하면 순환 참조가 된다.
import { entityKeyTypeId, entityTypeNameOfKey } from './resolver.js';
import { EntityType, Ontology, RelationDef, RelationType, findRelation } from './ontology.js';

/** 관계 끝점 노드 — 그래프 키와 노드에 저장된 타입 이름. */
export interface EndpointNode { key: string; type: EntityType | null | undefined; }

/** 판정 결과 — 거부면 사유 문구에 쓸 두 타입 이름을 함께 준다. */
export type EndpointTripleVerdict =
  | { allowed: true; def?: RelationDef }
  | { allowed: false; subjectType: EntityType; objectType: EntityType };

/**
 * 끝점 하나의 지금 타입 이름을 구한다. 타입 이름 변경은 DB 에 먼저 커밋되고 노드의 `type` 은 동기화 작업이
 * 뒤에 맞추므로, 저장된 이름 대신 변경에도 그대로인 키의 타입 id 로 지금 이름을 찾는다.
 * 그 id 가 온톨로지에 없으면(지운 타입) undefined — 같은 이름의 새 타입이 있어도 다른 타입이라 저장된 이름으로 대조하면 안 된다.
 * 타입 id 가 없는 옛 형식 키는 저장된 이름이 유일한 근거다.
 */
function currentTypeName(ontology: Ontology, key: string, storedType: EntityType): EntityType | undefined {
  return entityKeyTypeId(key) === undefined ? storedType : entityTypeNameOfKey(ontology, key);
}

/**
 * 두 끝점 노드의 (주어타입, 관계, 목적어타입) 조합이 허용되는지 판정한다.
 * 승인(relation-add)과 사전 확인(target-check)이 같은 규칙을 써야 목록의 「처리 불가」와 승인 결과가 어긋나지 않는다.
 * 저장된 타입이 하나라도 없으면(구버전 적재 노드 등) 대조할 수 없으므로 막지 않고, def 도 없다.
 */
export function checkEndpointTriple(
  ontology: Ontology, subject: EndpointNode, relation: RelationType, object: EndpointNode,
): EndpointTripleVerdict {
  if (!subject.type || !object.type) return { allowed: true };
  const subjectType = currentTypeName(ontology, subject.key, subject.type);
  const objectType = currentTypeName(ontology, object.key, object.type);
  const def = subjectType && objectType ? findRelation(ontology, subjectType, relation, objectType) : undefined;
  // 지운 타입은 지금 이름이 없으므로 사유에는 저장된 이름을 쓴다.
  return def
    ? { allowed: true, def }
    : { allowed: false, subjectType: subjectType ?? subject.type, objectType: objectType ?? object.type };
}
