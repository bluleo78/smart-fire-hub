// 추출된 엔티티를 정규화 키로 병합하고, 관계를 키 기반으로 재작성한다(엔티티 해소).
import { ExtractionResult, EntityType, RelationType, RelationDef, Ontology, entityTypeId, findRelation, relationIdOf } from './ontology.js';

export interface ResolvedEntity { key: string; type: EntityType; name: string; properties?: Record<string, number | string>; sourceChunkIds?: number[]; confidence?: number; reason?: string; }
export interface ResolvedRelation { subjectKey: string; type: RelationType; objectKey: string; confidence?: number; reason?: string;
  // 온톨로지 관계 정의 id(WD-1672) — 간선 [:REL] 에 relationId 로 적혀, 관계명이 바뀌어도 id 로 간선을 찾게 한다.
  // 정의에 id 가 없으면(구버전 응답) 키 자체가 없다.
  relationId?: number;
}
export interface ResolvedGraph { entities: ResolvedEntity[]; relations: ResolvedRelation[]; }

// 앞뒤 공백 제거 + 연속 공백 1칸 + 소문자화. 표기 변형을 흡수하는 최소 정규화.
export function normalizeName(name: string): string {
  return name.trim().replace(/\s+/g, ' ').toLowerCase();
}
// 엔티티 병합 키 = "<entity_type_id>:<정규화이름>"(5-6). Neo4j 노드 유일성 기준.
// 타입 "문자열"이 아니라 api가 보존하는 안정적 id를 쓰므로, 타입 리네임이 일어나도 이 key는
// 바뀌지 않는다(리네임은 이제 순수 DB 연산 — OntologyRepository 참조).
/**
 * 한 엔티티 타입의 노드 key 가 모두 공유하는 접두어(`<typeId>:`). key 형식의 정본이 여기라, 타입 단위로 노드를 고르는 곳
 * (entity-type-nodes.ts — WD-1646)도 이 함수를 써서 형식이 갈라지지 않게 한다. 콜론까지 포함해야 타입 1 이 '12:x' 를 잡지 않는다.
 */
export function entityKeyPrefix(typeId: number): string {
  return `${typeId}:`;
}

/**
 * key 의 `<정수>:` 접두어에서 엔티티 타입 id 를 되읽는다 — `entityKeyPrefix` 의 역함수(형식 정본을 이 파일에 둔다).
 * 접두어가 정수가 아닌 옛 형식 key(`Vehicle:x`)나 콜론 없는 key 는 undefined — 적재 마무리 맞추기(WD-1657)가
 * 이런 key 를 대상에서 빼, 이번 적재와 무관한 노드를 건드리지 않게 한다.
 */
export function entityKeyTypeId(key: string): number | undefined {
  const m = /^(\d+):/.exec(key);
  return m ? Number(m[1]) : undefined;
}

/**
 * 표기의 앞뒤 공백을 걷고 안쪽 연속 공백을 하나로 접는다(WD-1668).
 * 같은 key 의 다른 표기를 aliases 로 모을 때 「공백만 다른 표기」를 같은 표기로 보려는 기준 — 쓰기 경로
 * (resolver·loader·entity-add)가 한 식을 공유해 비교 기준이 갈라지지 않게 여기 한 곳에 둔다.
 */
export function collapseSpaces(name: string): string {
  return name.trim().replace(/\s+/g, ' ');
}

/**
 * key 의 타입 id 로 지금 온톨로지의 엔티티 타입 이름을 찾는다. key 형식을 못 읽거나 그 id 의 타입이 없으면 undefined.
 * key 형식 정본(entityKeyTypeId)과 같은 파일에 둔다 — ontology.ts 에 두면 resolver.ts 와 순환 import 가 된다.
 */
export function entityTypeNameOfKey(ontology: Ontology, key: string): EntityType | undefined {
  const id = entityKeyTypeId(key);
  return id === undefined ? undefined : ontology.entities.find((e) => e.id === id)?.type;
}

/**
 * 주어·목적어 key 와 관계 이름으로 지금 온톨로지의 관계 정의를 찾는다. 어느 끝점 타입이든 못 찾으면 undefined.
 * 승인·보류 경로가 id 와 허용 여부를 한 번에 얻으려는 것이다.
 */
export function findRelationByKeys(
  ontology: Ontology, subjectKey: string, relation: RelationType, objectKey: string,
): RelationDef | undefined {
  const subject = entityTypeNameOfKey(ontology, subjectKey);
  const object = entityTypeNameOfKey(ontology, objectKey);
  return subject !== undefined && object !== undefined ? findRelation(ontology, subject, relation, object) : undefined;
}

export function entityKey(typeId: number, name: string): string {
  return `${entityKeyPrefix(typeId)}${normalizeName(name)}`;
}

export function resolveExtraction(extraction: ExtractionResult, ontology: Ontology): ResolvedGraph {
  // 이름(원표기)→키, 키→정규 엔티티. 첫 등장 표기를 대표 name으로 보존.
  const byKey = new Map<string, ResolvedEntity>();
  const keyByName = new Map<string, string>();
  for (const e of extraction.entities) {
    const key = entityKey(entityTypeId(ontology, e.type), e.name);
    keyByName.set(e.name, key);
    const existing = byKey.get(key);
    // 최초 등장 엔티티를 대표로 등록(속성/신뢰도/사유 최초분 전달).
    if (!existing) {
      byKey.set(key, {
        key, type: e.type, name: collapseSpaces(e.name),
        ...(e.properties ? { properties: e.properties } : {}),
        ...(e.confidence !== undefined ? { confidence: e.confidence } : {}),
        ...(e.reason ? { reason: e.reason } : {}),
      });
    } else {
      // 같은 청크 내 중복 등장 — 속성은 앞 언급이 우선이고 앞에 없는 것은 뒤 언급에서 채운다. 버리면 이 묶음이 읽은 값이
      // 출처에 남지 않아 다시 적재할 때 지워진다(WD-1864). 새 객체를 만들어 추출 원본은 고치지 않는다.
      if (e.properties) existing.properties = { ...e.properties, ...existing.properties };
      // confidence는 max로 집계(가장 확신한 mention 채택), 사유도 그 mention 것으로.
      if (e.confidence !== undefined && (existing.confidence === undefined || e.confidence > existing.confidence)) {
        existing.confidence = e.confidence;
        existing.reason = e.reason ?? existing.reason;
      }
    }
  }
  // 관계를 키로 재작성 + (subjectKey,type,objectKey) 중복 제거. 같은 엣지 중복은 confidence를 max로 집계.
  const relByDedup = new Map<string, ResolvedRelation>();
  for (const r of extraction.relations) {
    const sk = keyByName.get(r.subject), ok = keyByName.get(r.object);
    if (!sk || !ok) continue;
    const dedup = `${sk}|${r.type}|${ok}`;
    const existing = relByDedup.get(dedup);
    if (!existing) {
      // 트리플(주어 타입·관계·목적어 타입)로 온톨로지 관계 id 를 찾는다. dedup 키가 같으면 타입 쌍도 같아 id 도 같다.
      const subjectType = byKey.get(sk)!.type, objectType = byKey.get(ok)!.type;
      const relationId = relationIdOf(ontology, subjectType, r.type, objectType);
      relByDedup.set(dedup, {
        subjectKey: sk, type: r.type, objectKey: ok,
        ...(relationId !== undefined ? { relationId } : {}),
        ...(r.confidence !== undefined ? { confidence: r.confidence } : {}),
        ...(r.reason ? { reason: r.reason } : {}),
      });
    } else if (r.confidence !== undefined && (existing.confidence === undefined || r.confidence > existing.confidence)) {
      existing.confidence = r.confidence;
      existing.reason = r.reason ?? existing.reason;
    }
  }
  return { entities: [...byKey.values()], relations: [...relByDedup.values()] };
}
