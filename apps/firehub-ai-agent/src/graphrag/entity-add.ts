// HITL 승인된 저신뢰 엔티티를 Neo4j에 적재한다(엔티티 추출 검수 승인).
// ingest 시 보류돼 그래프에 없던 엔티티를 as-extracted 타입/이름으로 노드 MERGE하고,
// 함께 보류됐던 관계는 "상대 끝점이 이미 존재할 때만" MERGE한다(양쪽 보류 관계는 마지막 승인 시 생성).
// loader.ts와 동일한 예약키 방어·sourceChunkIds 누적 관용구를 재사용한다.
import { VerifiedOntologyId, ontologyIdParam } from './verified-ontology-id.js';
import neo4j from 'neo4j-driver';
import { getSession } from './neo4j-client.js';
import { assertNoneGone, goneCountCypher, writeGraph } from './graph-write.js';
import { RESERVED_NODE_KEYS } from './loader.js';
import { EntityType, Ontology, RelationType, entityTypeId } from './ontology.js';
import { collapseSpaces, entityKey, entityKeyTypeId, entityTypeNameOfKey, findRelationByKeys } from './resolver.js';
import { assertEntityNameLength, assertEntityTypeDefined } from './graph-mutation-guard.js';
import { appendAliasCypher, releaseOverwrittenCypher } from './aliases-cypher.js';

function sanitizeProperties(properties?: Record<string, number | string>): Record<string, number | string> {
  if (!properties) return {};
  return Object.fromEntries(Object.entries(properties).filter(([k]) => !RESERVED_NODE_KEYS.has(k)));
}

export interface AddEntityInput {
  entityType: EntityType;
  name: string;
  properties?: Record<string, number | string>;
  sourceChunkIds: number[];
  relations: { relType: RelationType; direction: 'out' | 'in'; otherKey: string }[];
}

/**
 * 승인 결과 — mergedIntoName(WD-1668): 다른 표기로 기존 노드에 합쳐졌으면 처음 이름, 아니면 null.
 * skippedRelations(WD-1672): 지금 온톨로지에 정의가 없어 건너뛴 딸린 관계 수(엔티티 노드는 항상 적재된다).
 */
export interface AddEntityResult { mergedIntoName: string | null; skippedRelations: number; }

/**
 * 승인된 저신뢰 엔티티와 딸린 관계를 적재한다. 보류 시점과 승인 시점 사이에 온톨로지가 바뀔 수 있어
 * (관계 정의 삭제·타입 삭제), 딸린 관계는 **지금** 온톨로지의 (주어, 관계, 목적어) 정의로 대조한다 —
 * 정의가 없는 관계는 그 관계만 건너뛰고(엔티티는 적재) 건수를 돌려준다. 정의가 있으면 간선에 relationId 를 쓴다.
 */
export async function addEntity(
  ontology: Ontology, ontologyId: VerifiedOntologyId, input: AddEntityInput,
): Promise<AddEntityResult> {
  // WD-429: 타입이 온톨로지에 없으면 entityTypeId() 의 일반 Error(→ 502 「잠시 후 다시 시도」)가 아니라 사유가 담긴 409 로 거절한다.
  assertEntityTypeDefined(ontology, input.entityType);
  const key = entityKey(entityTypeId(ontology, input.entityType), input.name);
  const props = sanitizeProperties(input.properties);
  // 공백을 접은 표기 — 노드 name(ON CREATE)·aliases 후보와 반환 판정이 같은 값을 쓴다(WD-1668).
  const alias = collapseSpaces(input.name);
  // WD-1724: 상한을 넘는 이름은 그래프를 건드리기 전에 거절한다. 실제로 저장되는 표기(alias)로 재야
  // 줄바꿈·연속 공백 때문에 원문만 긴 정상 이름을 막지 않는다.
  assertEntityNameLength(alias);
  // plain JS number를 그대로 바인딩하면 Cypher FLOAT로 저장돼 읽기측 Integer 가정이 깨진다(#308).
  // 노드/관계 쿼리 모두 이 값을 재사용하므로 한 번만 INTEGER로 감싼다.
  const schemaVersion = neo4j.int(ontology.schemaVersion);
  // ontologyId도 schemaVersion과 동일하게 last-write-wins로 스탬프한다(loader.ts와 동일 관용구, #678).
  const ontologyIdInt = ontologyIdParam(ontologyId);
  let skippedRelations = 0;
  // 보류 관계 — 상대 끝점 존재 시에만 MERGE(MATCH 미스면 자연 no-op). 양쪽 보류는 마지막 승인 때 생성.
  // 상대 끝점(otherKey)에는 ontologyId 술어를 건다: otherKey 는 호출자가 준 문자열이라, 스코프가
  // 없으면 남의 온톨로지 노드로 엣지를 그어 두 그래프를 이어붙일 수 있다(근거는 verified-ontology-id.ts).
  // 내 노드(a=$key)는 같은 트랜잭션에서 먼저 이 온톨로지로 MERGE 하므로 술어가 불필요하다.
  const relationWrites: { query: string; params: Record<string, unknown> }[] = [];
  for (const r of input.relations) {
    // 지금 온톨로지 정의와 대조한다: 상대 타입을 key 접두에서 얻어 방향대로 (주어, 목적어)를 세우고 정의를 찾는다.
    // 건너뛴 관계는 건수만 돌려주면 어느 것이 왜 빠졌는지 알 수 없어, 사유와 함께 한 건씩 경고로 남긴다.
    const skipReason = (reason: string) => {
      skippedRelations++;
      console.warn(
        `[graph] 승인 엔티티의 관계를 건너뜀 — 엔티티=${key}, 관계=${r.relType}, 방향=${r.direction}, 상대=${r.otherKey}, 사유=${reason}`,
      );
    };
    const otherTypeId = entityKeyTypeId(r.otherKey);
    if (otherTypeId === undefined) { skipReason('상대 key 형식을 읽을 수 없음'); continue; }
    if (entityTypeNameOfKey(ontology, r.otherKey) === undefined) { skipReason('상대 타입이 온톨로지에 없음'); continue; }
    // 'out' 이면 이 엔티티가 주어, 'in' 이면 목적어 — (주어 key, 목적어 key) 순서로 정의를 찾는다.
    const def = r.direction === 'out'
      ? findRelationByKeys(ontology, key, r.relType, r.otherKey)
      : findRelationByKeys(ontology, r.otherKey, r.relType, key);
    if (!def) { skipReason('관계 정의 없음'); continue; }
    // 두 방향은 MERGE 패턴(화살표 방향)만 다르고 뒤의 SET 은 같다 — 본문을 하나로 둔다.
    const pattern = r.direction === 'out' ? '(a)-[x:REL {type: $relType}]->(b)' : '(b)-[x:REL {type: $relType}]->(a)';
    const query = `MATCH (a:Entity {key: $key}), (b:Entity {key: $otherKey})
         WHERE b.ontologyId = $ontologyId
         MERGE ${pattern}
         SET x.schemaVersion = $schemaVersion, x.ontologyId = $ontologyId
         SET x.relationId = coalesce($relationId, x.relationId)
         SET x.sourceChunkIds = coalesce(x.sourceChunkIds, []) + [c IN $sourceChunkIds WHERE NOT c IN coalesce(x.sourceChunkIds, [])]
         RETURN ${goneCountCypher('x.type')}`;
    relationWrites.push({ query, params: {
      key, otherKey: r.otherKey, relType: r.relType, schemaVersion, ontologyId: ontologyIdInt,
      sourceChunkIds: input.sourceChunkIds,
      // INTEGER 로 바인딩(plain number 는 FLOAT 로 저장된다, #308). id 없는 구버전 응답이면 null → coalesce 가 기존 값을 지킨다.
      relationId: def.id === undefined ? null : neo4j.int(def.id),
    } });
  }
  const session = getSession();
  try {
    // 노드 MERGE(loader.ts 관용구) — 예약키 제거 속성 병합 + sourceChunkIds 누적(dedup).
    // WD-1668: name 은 ON CREATE 로만 쓰고, 다른 표기(공백을 접은 alias)는 aliases 에 한 번만 모은다(loader.ts mergeGraph 와 같은 규칙).
    // 새 노드의 name 도 공백을 접은 표기로 저장하고, 옛 노드의 앞뒤 공백 이름은 trim 비교로 같은 표기로 본다.
    // 승인한 값이 검수 정정을 덮으면 그 속성의 정정 표시도 지운다(WD-1832, releaseOverwrittenCypher).
    // 실제로 남은 노드 이름을 RETURN 해, 입력과 다르면(합쳐졌으면) 호출자가 처음 이름을 안내할 수 있게 한다.
    // 병합·정리와 겹쳐 실패하거나 기다리던 노드·관계가 지워졌으면(key·type 이 null) 다시 한다(WD-1832).
    // 관계도 같은 트랜잭션에 쓴다 — 따로 커밋하면 그 사이에 승인된 병합이 이 노드를 지워 관계가 조용히 빠진다.
    const nodeName = await writeGraph(session, async (tx) => {
      const nodeResult = await tx.run(
        `MERGE (n:Entity {key: $key})
       ON CREATE SET n.name = $alias
       SET n.type = $type, n.schemaVersion = $schemaVersion, n.ontologyId = $ontologyId
       SET ${appendAliasCypher('n', '$alias', '$name')}
       ${releaseOverwrittenCypher('n', '$props')}
       SET n += $props
       SET n.sourceChunkIds = coalesce(n.sourceChunkIds, []) + [c IN $sourceChunkIds WHERE NOT c IN coalesce(n.sourceChunkIds, [])]
       RETURN n.name AS name, ${goneCountCypher('n.key')}`,
        { key, type: input.entityType, name: input.name, alias, schemaVersion, ontologyId: ontologyIdInt, props, sourceChunkIds: input.sourceChunkIds },
      );
      assertNoneGone(nodeResult, '노드');
      for (const w of relationWrites) assertNoneGone(await tx.run(w.query, w.params), '관계');
      // 이름이 없는 옛 노드는 안내할 처음 이름이 없으니 합쳐지지 않은 것으로 돌려준다.
      return (nodeResult.records[0].get('name') as string | null) ?? input.name;
    });
    // 입력 그대로이거나 공백만 접은 이름이면 합쳐진 게 아니다(null) — 다른 표기로 기존 노드에 들어갔을 때만 처음 이름을 돌려준다.
    // 옛 노드의 이름에 앞뒤 공백이 남아 있어도(trim 한 이름이 접은 입력과 같으면) 같은 표기다.
    return { mergedIntoName: nodeName !== input.name && nodeName.trim() !== alias ? nodeName : null, skippedRelations };
  } finally {
    await session.close();
  }
}
