// 엔티티 타입 삭제·이름 바꾸기(WD-1646)를 Neo4j 노드에 반영한다.
// 타입은 api(PG)가 소유하지만 적재된 노드는 여기(Neo4j)에만 있어, api 가 타입을 지우거나 이름을 바꾸면
// 이 함수들이 노드를 따라가게 해야 그래프 탐색에 유령 타입·옛 이름이 남지 않는다.
import neo4j from 'neo4j-driver';
import { getSession } from './neo4j-client.js';
import { VerifiedOntologyId, ontologyIdParam } from './verified-ontology-id.js';
import { affectedCount } from './graph-mutation-guard.js';
// key 형식(`<typeId>:<name>`)의 정본은 resolver.ts 다 — 접두어를 여기서 다시 만들지 않는다.
import { entityKeyPrefix, entityKeyTypeId } from './resolver.js';
import type { Ontology } from './ontology.js';
import type { NodeReconcileCounts } from './ingest-reconcile.js';

/**
 * 타입 노드 삭제·이름 바꾸기의 Neo4j 트랜잭션 timeout(ms, WD-1646 리뷰 후속).
 * api 는 이 호출을 PG 트랜잭션(행 잠금) 안에서 10초(GraphMutationClient.TYPE_EDIT_TIMEOUT)만 기다린다. Neo4j 쪽이 그보다 먼저
 * 스스로 끝나게(넘으면 서버가 트랜잭션을 통째로 버림) 해 두어야, api 가 포기하고 PG 를 롤백한 뒤에 노드 삭제·이름 바꾸기가 늦게
 * 커밋되는 일(타입은 남았는데 노드만 지워짐, 또는 보상보다 늦게 커밋돼 새 이름이 남음)이 없다. 네트워크 여유로 2초를 둔다.
 */
export const TYPE_EDIT_TX_TIMEOUT_MS = 8_000;

/**
 * 온톨로지 ontologyId 안에서 entityTypeId 타입으로 적재된 노드를 관계째(DETACH) 지우고 지운 수를 돌려준다.
 * 대상이 0개여도 오류가 아니다 — 적재 전인 타입을 지우는 정상 흐름이다(GraphTargetMissing 을 던지지 않는다).
 * ontologyId 술어는 남의 온톨로지의 같은 key 접두어 노드를 건드리지 않게 하며, 되돌릴 수 없는 연산이라 필수다.
 * 건수는 지운 행 수(count(*))다 — 집계라 대상이 없어도 0 인 행 하나가 나온다. collect 로 모든 노드를 한 목록에 모으지 않아
 * 노드가 많은 타입에서도 메모리가 목록 크기만큼 늘지 않는다.
 */
export async function deleteEntityTypeNodes(ontologyId: VerifiedOntologyId, entityTypeId: number): Promise<number> {
  const session = getSession();
  try {
    const result = await session.run(
      'MATCH (n:Entity) WHERE n.ontologyId = $ontologyId AND n.key STARTS WITH $prefix '
        + 'DETACH DELETE n RETURN count(*) AS deleted',
      { ontologyId: ontologyIdParam(ontologyId), prefix: entityKeyPrefix(entityTypeId) },
      { timeout: TYPE_EDIT_TX_TIMEOUT_MS },
    );
    return affectedCount(result, 'deleted');
  } finally {
    await session.close();
  }
}

/**
 * 온톨로지 ontologyId 안에서 entityTypeId 타입 노드의 type 속성을 새 이름으로 맞추고 바꾼 수를 돌려준다.
 * key 는 타입 id 기반이라 바뀌지 않는다(이름 바꾸기는 순수 라벨 변경). 대상 0개도 성공(0)이다.
 *
 * expectedType 이 있으면 조건부 쓰기다(WD-1646 리뷰 후속) — type 이 지금 그 값인 노드만 바꾼다. api 의 롤백 보상(새 이름 → 옛 이름)이
 * 늦게 도착해 그사이 커밋된 다른 이름 바꾸기를 덮지 않게 한다. 없으면(옛 api) 예전처럼 그 타입 노드를 모두 바꾼다.
 */
export async function renameEntityTypeNodes(
  ontologyId: VerifiedOntologyId, entityTypeId: number, newType: string, expectedType?: string,
): Promise<number> {
  const session = getSession();
  try {
    // 쿼리는 하나로 고정한다 — expectedType 이 null 이면 type 조건이 풀린다(무조건 쓰기).
    const result = await session.run(
      'MATCH (n:Entity) WHERE n.ontologyId = $ontologyId AND n.key STARTS WITH $prefix '
        + 'AND ($expectedType IS NULL OR n.type = $expectedType) '
        + 'SET n.type = $newType RETURN count(n) AS updated',
      {
        ontologyId: ontologyIdParam(ontologyId), prefix: entityKeyPrefix(entityTypeId), newType,
        expectedType: expectedType ?? null,
      },
      { timeout: TYPE_EDIT_TX_TIMEOUT_MS },
    );
    return affectedCount(result, 'updated');
  } finally {
    await session.close();
  }
}

/** 타입 노드 맞추기(syncEntityTypeNodes) 한 묶음의 노드 수 — 묶음마다 자동 커밋이라 한 트랜잭션이 커지지 않는다. */
export const TYPE_SYNC_BATCH = 1000;

/** syncEntityTypeNodes 가 실제로 지운·이름을 바꾼 노드 수. */
export interface TypeSyncCounts { deleted: number; renamed: number }

/**
 * 엔티티 타입 entityTypeId 의 노드를 지금 온톨로지(current)에 맞춘다(WD-1669) — api 의 outbox 워커가 PG 트랜잭션 밖에서 부른다.
 * - 타입이 current 에 없으면(지워짐): 그 타입 노드를 관계째(DETACH) 지운다.
 * - 타입이 있으면: type 이 지금 이름과 다른 노드만 type 을 맞춘다(같은 노드는 건드리지 않아 멱등).
 * 노드가 많아도 한 트랜잭션이 커지지 않게 TYPE_SYNC_BATCH 개씩 한 세션에서 반복한다 — 한 묶음이 TYPE_SYNC_BATCH 미만이면 끝이다.
 * 정확히 TYPE_SYNC_BATCH 개였다면 한 번 더 돌아 0 을 확인한다. 이름 바꾸기는 `n.type <> $type` 조건 덕에 맞춘 노드가 다음 묶음에서 빠져 반복이 끝난다.
 * 트랜잭션 timeout 은 걸지 않는다(묶음이 작고, 호출자가 PG 트랜잭션을 쥐고 기다리지 않는다). ontologyId·key 접두어 술어는 남의 온톨로지·다른 타입을 건드리지 않게 하는 필수 장치다.
 * 실패는 던진다 — 앞 묶음은 이미 커밋됐고 이 함수는 멱등이라, 워커가 재시도하면 남은 노드부터 이어 맞춘다.
 */
export async function syncEntityTypeNodes(
  ontologyId: VerifiedOntologyId, entityTypeId: number, current: Ontology,
): Promise<TypeSyncCounts> {
  // 지금 타입 이름 — undefined 면 지워진 타입이다.
  const name = current.entities.find((e) => e.id === entityTypeId)?.type;
  const baseParams = {
    ontologyId: ontologyIdParam(ontologyId), prefix: entityKeyPrefix(entityTypeId),
    // LIMIT 은 정수 바인딩이어야 한다(JS number 는 float 로 가 거부된다).
    batch: neo4j.int(TYPE_SYNC_BATCH),
  };
  // 삭제/이름 맞추기 중 무엇을 할지는 반복 도중 바뀌지 않으므로 루프 밖에서 한 번 고른다.
  const pass = name === undefined
    ? {
      cypher: 'MATCH (n:Entity) WHERE n.ontologyId = $ontologyId AND n.key STARTS WITH $prefix '
        + 'WITH n LIMIT $batch DETACH DELETE n RETURN count(*) AS deleted',
      params: baseParams, field: 'deleted',
    }
    : {
      cypher: 'MATCH (n:Entity) WHERE n.ontologyId = $ontologyId AND n.key STARTS WITH $prefix AND n.type <> $type '
        + 'WITH n LIMIT $batch SET n.type = $type RETURN count(n) AS renamed',
      params: { ...baseParams, type: name }, field: 'renamed',
    };
  const session = getSession();
  try {
    let total = 0;
    for (;;) {
      const count = affectedCount(await session.run(pass.cypher, pass.params), pass.field);
      total += count;
      if (count < TYPE_SYNC_BATCH) break;
    }
    return name === undefined ? { deleted: total, renamed: 0 } : { deleted: 0, renamed: total };
  } finally {
    await session.close();
  }
}

// 맞추기 Cypher 한 번에 보내는 key 수 — 한 트랜잭션이 너무 커지지 않게 나눈다.
export const RECONCILE_BATCH = 2000;

/**
 * 적재가 쓴 노드(keys)를 지금 온톨로지(current)에 맞춘다(WD-1657) — 적재 도중 타입이 지워지거나 이름이 바뀐 경우를 마무리에서 바로잡는다.
 * - 타입 id 가 current 에 없는 key: 관계째(DETACH) 지운다(스키마에 없는 타입 노드가 탐색에 남지 않게).
 * - 타입 id 가 있는 key: 노드 type 이 지금 이름과 다를 때만 type 을 맞춘다 — 같은 노드는 SET·집계하지 않아
 *   버전이 다른 이유(속성 추가 등)로 renamed 가 부풀지 않는다.
 * 타입 id 를 읽을 수 없는 옛 형식 key 는 무시한다(이번 적재와 무관한 노드 보호). 목록이 빈 쪽은 Cypher 를 보내지 않고 0.
 * ontologyId 술어는 남의 온톨로지 노드를 건드리지 않게 하는 필수 장치다(삭제는 되돌릴 수 없다). 건수는 affectedCount 로 읽는다.
 *
 * 남는 경합 창(알고 둔 것 — 수 ms, 다음 이름 바꾸기·삭제나 다시 적재하면 맞춰진다):
 * - 재조회 뒤 이 Cypher 전에 이름이 또 바뀌면, WD-1646 이 새 이름으로 맞춘 노드를 여기서 재조회한 옛 이름으로 되돌릴 수 있다.
 * - WD-1646 의 즉시 정리는 api 트랜잭션 커밋 전에 Neo4j 를 고친다 — 그 사이에 마지막 쓰기와 재조회가 모두 끼면
 *   재조회가 옛 schemaVersion 을 봐 맞추기를 건너뛴다.
 */
export async function reconcileIngestedNodes(
  ontologyId: VerifiedOntologyId, keys: readonly string[], current: Ontology,
): Promise<NodeReconcileCounts> {
  // 지금 타입 id → 지금 이름. key 의 타입 id 가 여기 없으면 지워진 타입이다.
  const nameById = new Map<number, string>();
  for (const e of current.entities) nameById.set(e.id, e.type);

  const deleteKeys: string[] = [];
  const renameItems: { key: string; type: string }[] = [];
  // 같은 key 가 겹쳐 들어와도 한 번만 다룬다 — 한 UNWIND 안에서 이미 지운 노드를 다시 잡지 않게 한다.
  for (const key of new Set(keys)) {
    const typeId = entityKeyTypeId(key);
    if (typeId === undefined) continue; // 옛 형식 key — 대상 아님.
    const name = nameById.get(typeId);
    if (name === undefined) deleteKeys.push(key);
    else renameItems.push({ key, type: name });
  }

  let deleted = 0;
  let renamed = 0;
  if (deleteKeys.length === 0 && renameItems.length === 0) return { deleted, renamed };

  const session = getSession();
  try {
    // 큰 적재(수만 key)를 한 UNWIND·한 트랜잭션으로 보내면 메모리·시간 한도로 통째로 실패한다(WD-1657) —
    // RECONCILE_BATCH 개씩 나눠 보낸다. 묶음마다 자동 커밋이라 앞 묶음은 뒤 묶음이 실패해도 남는다(멱등이라 다음 적재가 이어 맞춘다).
    // 그래서 도중 실패는 던지지 않고 그때까지 실제로 맞춘 수에 failed 를 실어 돌려준다 — {0,0} 으로 보고하면 이미 지운 노드를 숨긴다.
    for (let i = 0; i < deleteKeys.length; i += RECONCILE_BATCH) {
      const result = await session.run(
        'UNWIND $keys AS k MATCH (n:Entity {key: k}) WHERE n.ontologyId = $ontologyId '
          + 'DETACH DELETE n RETURN count(*) AS deleted',
        { ontologyId: ontologyIdParam(ontologyId), keys: deleteKeys.slice(i, i + RECONCILE_BATCH) },
      );
      deleted += affectedCount(result, 'deleted');
    }
    for (let i = 0; i < renameItems.length; i += RECONCILE_BATCH) {
      const result = await session.run(
        'UNWIND $items AS it MATCH (n:Entity {key: it.key}) WHERE n.ontologyId = $ontologyId AND n.type <> it.type '
          + 'SET n.type = it.type RETURN count(n) AS renamed',
        { ontologyId: ontologyIdParam(ontologyId), items: renameItems.slice(i, i + RECONCILE_BATCH) },
      );
      renamed += affectedCount(result, 'renamed');
    }
  } catch (err) {
    console.warn('[reconcile] 적재 마무리 맞추기 — 묶음 실패, 그때까지 맞춘 수만 보고:', err);
    return { deleted, renamed, failed: true };
  } finally {
    await session.close();
  }
  return { deleted, renamed };
}
