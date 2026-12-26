// HITL 승인된 저신뢰 관계를 Neo4j에 적재한다(관계 추출 검수 승인).
// ingest 시 보류됐던 엣지를, 양 끝점 노드가 존재할 때만 MERGE한다.
// 끝점이 없으면 MATCH가 0행이 되어 MERGE가 통째로 no-op이 되는데(에러 없음), 예전에는 이를 성공으로 보고해
// 검수 항목만 approved로 바뀌고 엣지는 없는 무음 유실이 발생했다(#310 — 저신뢰 엔티티를 먼저 [거부]한 뒤
// 그 엔티티를 참조하는 관계를 [적재]하면 재현). 이제 반영 건수를 확인해 0이면 실패로 전파한다.
// loader.ts / entity-add.ts와 동일한 sourceChunkIds 누적 관용구를 재사용한다.
// 검수에서 합쳐 없앤 노드의 key 는 존치 key 로 돌려 쓴다(WD-1913).
import neo4j from 'neo4j-driver';
import { getSession } from './neo4j-client.js';
import { assertNoneGone, goneCountCypher, writeGraph } from './graph-write.js';
import { VerifiedOntologyId, ontologyIdParam } from './verified-ontology-id.js';
import { Ontology, RelationType, isRelationType } from './ontology.js';
import { checkEndpointTriple } from './endpoint-triple.js';
import {
  GraphTargetMissingError, OntologyConformanceError, RelationCollapsedError, affectedCount,
} from './graph-mutation-guard.js';
import { assertNotRedirected, readNamedMergeRedirects, redirectKey } from './merge-redirects.js';

/**
 * 승인된 관계를 적재한다. schemaVersion만이 아니라 ontology 전체를 받는 이유는 스키마 준수(conformance)
 * 검증 때문이다(#319) — 예전에는 relType이 온톨로지 대조 없이 그대로 Cypher에 바인딩돼, 스키마에 없는
 * 관계 타입의 엣지가 실제로 생성됐다(add-entity는 entityTypeId()가 우연히 막아주지만 여기엔 그런 후속 조회가 없다).
 */
export async function addRelation(
  ontology: Ontology, ontologyId: VerifiedOntologyId, subjectKey: string, relType: RelationType, objectKey: string,
  sourceChunkIds: number[],
): Promise<void> {
  // 1차: 관계 타입 자체가 온톨로지에 존재하는가. 그래프를 건드리기 전에 거른다.
  // 관계 id 가 있는 항목은 api 가 지금 이름을 찾아 보내므로, 대개 승인하는 사이에 이름이 바뀐 때다. 다시 승인하면
  // 새 이름으로 통과하니 거부를 권하지 않는다 — 안내대로 거부하면 정상 관계를 잃는다(WD-1814).
  if (!isRelationType(ontology, relType)) {
    throw new OntologyConformanceError(
      `지식 모델에 정의되지 않은 관계 타입이라 관계를 적재할 수 없습니다(${relType}). 잠시 후 다시 승인해 보세요.`,
    );
  }
  // 끝점 조회와 MERGE 가 같은 값을 재사용한다(INTEGER 바인딩 근거는 ontologyIdParam 참고).
  const ontologyIdInt = ontologyIdParam(ontologyId);
  const session = getSession();
  try {
    // 병합·정리와 겹쳐 실패하면 다시 한다(WD-1832). 기다리던 간선이 지워졌을 때(gone)도 다시 해 새로 만든다.
    // WD-1913: 병합 표 읽기부터 MERGE 까지 한 트랜잭션에서 한다 — 다시 할 때 새 표로 돌려 써야 한다.
    await writeGraph(session, async (tx) => {
      // 검수에서 합쳐 없앤 노드를 쥔 항목은 존치 노드로 돌려 적재한다(WD-1913).
      const { redirects } = await readNamedMergeRedirects(tx, ontologyId);
      const keys = { subjectKey: redirectKey(redirects, subjectKey), objectKey: redirectKey(redirects, objectKey) };
      // 병합된 두 이름 사이의 관계는 돌리면 자기 참조가 된다. 원래부터 자기 참조였던 관계는 그대로 적재한다.
      if (subjectKey !== objectKey && keys.subjectKey === keys.objectKey) throw new RelationCollapsedError();

      // 끝점이 안 잡히면 표를 읽은 뒤 커밋된 병합인지 먼저 본다 — 그렇다면 처음부터 다시 해 존치 노드에 쓴다(WD-1913).
      const failMissing = async (): Promise<never> => {
        await assertNotRedirected(tx, ontologyId, [keys.subjectKey, keys.objectKey]);
        // 사유 문구에는 검수 항목이 쥔 입력 key 를 싣는다.
        throw new GraphTargetMissingError(
          `주어/목적어 엔티티가 그래프에 없어 관계를 적재할 수 없습니다(subject=${subjectKey}, object=${objectKey}).`,
        );
      };

      // 2차: 양 끝점의 엔티티 타입으로 (주어타입, 관계, 목적어타입) 트리플까지 검증한다.
      // 끝점 조회를 겸하므로, 여기서 0행이면 대상 부재(GraphTargetMissingError)로 곧장 갈린다.
      // 양 끝점 모두 이 온톨로지 소속이어야 한다(근거는 verified-ontology-id.ts). 스코프 밖 키는
      // "없는 키"와 똑같이 0행이 되어 동일한 GraphTargetMissingError 로 갈린다 — 이 대칭이 깨지면
      // 아래 conformance 409 가 남의 노드 타입을 사유 문구에 실어 돌려주는 읽기 오라클이 된다.
      const endpoints = await tx.run(
        `MATCH (a:Entity {key: $subjectKey}), (b:Entity {key: $objectKey})
       WHERE a.ontologyId = $ontologyId AND b.ontologyId = $ontologyId
       RETURN a.type AS subjectType, b.type AS objectType`,
        { ...keys, ontologyId: ontologyIdInt },
      );
      const endpoint = endpoints.records[0];
      if (!endpoint) return failMissing();
      const subjectType = endpoint.get('subjectType') as string | null;
      const objectType = endpoint.get('objectType') as string | null;
      // 타입 스탬프가 없는 노드(구버전 적재 등)는 트리플 대조 자체가 불가능하므로 1차 검증만으로 통과시킨다 —
      // 여기서 막으면 정상 승인이 진단 불가능한 사유로 거부된다.
      // 판정 한 번으로 허용 여부와 관계 정의(id)를 함께 얻는다. 타입은 노드 키의 타입 id 로 풀어
      // 이름 변경 직후의 옛 스탬프 때문에 거부되지 않게 한다(WD-1813).
      const verdict = checkEndpointTriple(
        ontology, { key: keys.subjectKey, type: subjectType }, relType, { key: keys.objectKey, type: objectType },
      );
      if (!verdict.allowed) {
        // 지식 모델이 그대로면 다시 승인해도 통과하지 못하므로 사유 끝에 거부 안내를 붙인다(WD-1814).
        throw new OntologyConformanceError(
          `지식 모델이 허용하지 않는 관계라 적재할 수 없습니다(${verdict.subjectType} -${relType}-> ${verdict.objectType}). 거부로 정리해 주세요.`,
        );
      }

      const schemaVersion = ontology.schemaVersion;
      // 트리플 정의가 있으면 그 관계 id 를 간선에 쓴다. 타입 스탬프 없는 노드는 트리플을 만들 수 없어 SET 하지 않는다(null → coalesce 가 기존 값 유지).
      const defId = verdict.def?.id;
      const written = await tx.run(
        // 위 끝점 조회가 이미 같은 술어로 걸렀지만 여기서도 건다 — 두 문장 사이에 동시 변경이
        // 끼어들 수 있는 TOCTOU 창이고, 이쪽이 실제로 엣지를 쓰는 문장이다.
        `MATCH (a:Entity {key: $subjectKey}), (b:Entity {key: $objectKey})
       WHERE a.ontologyId = $ontologyId AND b.ontologyId = $ontologyId
       MERGE (a)-[x:REL {type: $relType}]->(b)
       SET x.schemaVersion = $schemaVersion, x.ontologyId = $ontologyId
       SET x.relationId = coalesce($relationId, x.relationId)
       SET x.sourceChunkIds = coalesce(x.sourceChunkIds, []) + [c IN $sourceChunkIds WHERE NOT c IN coalesce(x.sourceChunkIds, [])]
       RETURN count(x) AS merged, ${goneCountCypher('x.type')}`,
        // schemaVersion도 INTEGER로 바인딩한다 — plain number는 FLOAT로 저장돼 읽기측이 깨진다(#308).
        // ontologyId 스탬프는 loader.ts/entity-add.ts와 동일한 last-write-wins 관용구다(#678).
        { ...keys, relType, schemaVersion: neo4j.int(schemaVersion), ontologyId: ontologyIdInt, sourceChunkIds,
          relationId: defId === undefined ? null : neo4j.int(defId) },
      );
      assertNoneGone(written, '관계');
      // 판정 기준은 "MATCH가 양 끝점을 바인딩했는가"(=MERGE가 실행됐는가)이지 "엣지가 새로 생겼는가"가 아니다.
      // 이미 같은 엣지가 있으면 relationshipsCreated는 0이지만 원하는 상태는 충족된 것이므로 성공이어야 한다.
      if (affectedCount(written, 'merged') === 0) await failMissing();
    });
  } finally {
    await session.close();
  }
}
