// HITL 승인된 저신뢰 엔티티를 Neo4j에 적재한다(엔티티 추출 검수 승인).
// ingest 시 보류돼 그래프에 없던 엔티티를 as-extracted 타입/이름으로 노드 MERGE하고,
// 함께 보류됐던 관계는 "상대 끝점이 이미 존재할 때만" MERGE한다(양쪽 보류 관계는 마지막 승인 시 생성).
// loader.ts와 동일한 예약키 방어·sourceChunkIds 누적 관용구를 재사용한다.
import { VerifiedOntologyId, ontologyIdParam } from './verified-ontology-id.js';
import neo4j from 'neo4j-driver';
import { getSession } from './neo4j-client.js';
import { RESERVED_NODE_KEYS } from './loader.js';
import { EntityType, Ontology, RelationType, entityTypeId } from './ontology.js';
import { collapseSpaces, entityKey } from './resolver.js';
import { assertEntityTypeDefined } from './graph-mutation-guard.js';
import { appendAliasCypher } from './aliases-cypher.js';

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

export async function addEntity(ontology: Ontology, ontologyId: VerifiedOntologyId, input: AddEntityInput): Promise<{ mergedIntoName: string | null }> {
  // WD-429: 타입이 온톨로지에 없으면 entityTypeId() 의 일반 Error(→ 502 「잠시 후 다시 시도」)가 아니라 사유가 담긴 409 로 거절한다.
  assertEntityTypeDefined(ontology, input.entityType);
  const key = entityKey(entityTypeId(ontology, input.entityType), input.name);
  const props = sanitizeProperties(input.properties);
  // 공백을 접은 표기 — 노드 name(ON CREATE)·aliases 후보와 반환 판정이 같은 값을 쓴다(WD-1668).
  const alias = collapseSpaces(input.name);
  // plain JS number를 그대로 바인딩하면 Cypher FLOAT로 저장돼 읽기측 Integer 가정이 깨진다(#308).
  // 노드/관계 쿼리 모두 이 값을 재사용하므로 한 번만 INTEGER로 감싼다.
  const schemaVersion = neo4j.int(ontology.schemaVersion);
  // ontologyId도 schemaVersion과 동일하게 last-write-wins로 스탬프한다(loader.ts와 동일 관용구, #678).
  const ontologyIdInt = ontologyIdParam(ontologyId);
  const session = getSession();
  try {
    // 노드 MERGE(loader.ts 관용구) — 예약키 제거 속성 병합 + sourceChunkIds 누적(dedup).
    // WD-1668: name 은 ON CREATE 로만 쓰고, 다른 표기(공백을 접은 alias)는 aliases 에 한 번만 모은다(loader.ts mergeGraph 와 같은 규칙).
    // 새 노드의 name 도 공백을 접은 표기로 저장하고, 옛 노드의 앞뒤 공백 이름은 trim 비교로 같은 표기로 본다.
    // 실제로 남은 노드 이름을 RETURN 해, 입력과 다르면(합쳐졌으면) 호출자가 처음 이름을 안내할 수 있게 한다.
    const nodeResult = await session.run(
      `MERGE (n:Entity {key: $key})
       ON CREATE SET n.name = $alias
       SET n.type = $type, n.schemaVersion = $schemaVersion, n.ontologyId = $ontologyId
       SET ${appendAliasCypher('n', '$alias', '$name')}
       SET n += $props
       SET n.sourceChunkIds = coalesce(n.sourceChunkIds, []) + [c IN $sourceChunkIds WHERE NOT c IN coalesce(n.sourceChunkIds, [])]
       RETURN n.name AS name`,
      { key, type: input.entityType, name: input.name, alias, schemaVersion, ontologyId: ontologyIdInt, props, sourceChunkIds: input.sourceChunkIds },
    );
    const nodeName: string = nodeResult.records[0].get('name');
    // 보류 관계 — 상대 끝점 존재 시에만 MERGE(MATCH 미스면 자연 no-op). 양쪽 보류는 마지막 승인 때 생성.
    // 상대 끝점(otherKey)에는 ontologyId 술어를 건다: otherKey 는 호출자가 준 문자열이라, 스코프가
    // 없으면 남의 온톨로지 노드로 엣지를 그어 두 그래프를 이어붙일 수 있다(근거는 verified-ontology-id.ts).
    // 내 노드(a=$key)는 바로 위에서 이 온톨로지로 MERGE 했으므로 술어가 불필요하다.
    for (const r of input.relations) {
      const query = r.direction === 'out'
        ? `MATCH (a:Entity {key: $key}), (b:Entity {key: $otherKey})
           WHERE b.ontologyId = $ontologyId
           MERGE (a)-[x:REL {type: $relType}]->(b)
           SET x.schemaVersion = $schemaVersion, x.ontologyId = $ontologyId
           SET x.sourceChunkIds = coalesce(x.sourceChunkIds, []) + [c IN $sourceChunkIds WHERE NOT c IN coalesce(x.sourceChunkIds, [])]`
        : `MATCH (b:Entity {key: $otherKey}), (a:Entity {key: $key})
           WHERE b.ontologyId = $ontologyId
           MERGE (b)-[x:REL {type: $relType}]->(a)
           SET x.schemaVersion = $schemaVersion, x.ontologyId = $ontologyId
           SET x.sourceChunkIds = coalesce(x.sourceChunkIds, []) + [c IN $sourceChunkIds WHERE NOT c IN coalesce(x.sourceChunkIds, [])]`;
      await session.run(query, {
        key, otherKey: r.otherKey, relType: r.relType, schemaVersion, ontologyId: ontologyIdInt,
        sourceChunkIds: input.sourceChunkIds,
      });
    }
    // 입력 그대로이거나 공백만 접은 이름이면 합쳐진 게 아니다(null) — 다른 표기로 기존 노드에 들어갔을 때만 처음 이름을 돌려준다.
    // 옛 노드의 이름에 앞뒤 공백이 남아 있어도(trim 한 이름이 접은 입력과 같으면) 같은 표기다.
    return { mergedIntoName: nodeName !== input.name && nodeName.trim() !== alias ? nodeName : null };
  } finally {
    await session.close();
  }
}
