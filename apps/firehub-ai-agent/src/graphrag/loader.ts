// ResolvedGraph를 Neo4j에 MERGE로 멱등 적재한다.
// 모델: (:Entity {key,type,name,sourceChunkIds|sourceDatasetIds,propertySources,schemaVersion})-[:REL {type,...}]->(:Entity)
// 문서 파이프라인(loadGraph)은 provenance=sourceChunkIds, 표 투영(loadTableGraph)은 sourceDatasetIds.
import { VerifiedOntologyId } from './verified-ontology-id.js';
import neo4j from 'neo4j-driver';
import { affectedCount } from './graph-mutation-guard.js';
import { ontologyIdParam } from './verified-ontology-id.js';
import { getSession } from './neo4j-client.js';
import { assertNoneGone, goneCountCypher, writeGraph } from './graph-write.js';
import { RESERVED_NODE_KEYS } from './reserved-node-keys.js';
import { appendAliasCypher, releaseOverwrittenCypher, safeStringListCypher } from './aliases-cypher.js';
import { ResolvedGraph, collapseSpaces } from './resolver.js';
import { assertNotRedirected, readNamedMergeRedirects, redirectResolvedGraph } from './merge-redirects.js';
import { chunkSourcePrefix, recordSourcesCypher, tableSourcePrefix } from './property-sources.js';
import { moveRenamedCorrectionsOf } from './corrected-rename.js';
import type { Ontology } from './ontology.js';

// 노드 정체성 필드 — 속성명이 이 중 하나면 `SET n += props`가 정체성 필드를 덮어써 노드가 깨진다.
// api(OntologyRules.RESERVED_PROPERTY_NAMES)가 편집 시점에 막지만, 과거 데이터·직접 DB조작 등
// 우회 경로에 대비해 적재 직전에도 한 번 더 방어한다(defense-in-depth).
// 두 provenance 필드(sourceChunkIds/sourceDatasetIds) 모두 방어 대상에 포함한다.
// 그래프 노드 속성 중 사용자 입력과 충돌하면 안 되는 예약 키 — identity/provenance 필드.
// entity-add.ts, property-mutation.ts도 이 상수를 그대로 재사용한다(로컬 복제 금지 — 드리프트 방지).
// 정의는 reserved-node-keys.ts(그래프 읽기와 함께 쓰려고 순환 import 없이 분리, WD-382).
export { RESERVED_NODE_KEYS } from './reserved-node-keys.js';

function sanitizeProperties(
  properties: Record<string, number | string> | undefined,
): Record<string, number | string> {
  if (!properties) return {};
  return Object.fromEntries(
    Object.entries(properties).filter(([k]) => !RESERVED_NODE_KEYS.has(k)),
  );
}

// 표 적재 전용(WD-1832) — 검수로 정정한 속성값이 표 값으로 되돌아가지 않게, 속성 병합 앞에서 정정 값을 담고 뒤에서 되돌린다.
// 한 질의 안에서 끝낸다: 따로 읽고 쓰면 그 사이에 검수 승인이 끼어 정정값을 덮을 수 있다.
// 한 질의여도 안전한 것은 앞의 SET(n.type 등)이 노드 쓰기 락을 먼저 잡아, kept 를 읽은 뒤 커밋까지 다른 정정이 끼지 못하기 때문이다.
const KEEP_CORRECTED =
  `WITH n, e, [p IN ${safeStringListCypher('n', 'correctedProperties')} WHERE n[p] IS NOT NULL | [p, n[p]]] AS kept`;
const RESTORE_CORRECTED = 'FOREACH (kv IN kept | SET n[kv[0]] = kv[1])';

// 돌려 쓰면 두 관계가 같은 (주어, 타입, 목적어)가 될 수 있다 — MERGE 는 행마다 세므로 하나로 모아야 건수가 맞다(WD-1909).
// relationId 는 있는 쪽을 남긴다.
function uniqueRelations(relations: ResolvedGraph['relations']): ResolvedGraph['relations'] {
  const byEdge = new Map<string, ResolvedGraph['relations'][number]>();
  for (const r of relations) {
    const id = JSON.stringify([r.subjectKey, r.type, r.objectKey]);
    const prev = byEdge.get(id);
    if (!prev || (prev.relationId === undefined && r.relationId !== undefined)) byEdge.set(id, r);
  }
  return [...byEdge.values()];
}

// 적재 한 번의 출처 — 문서 묶음과 표는 provenance 필드명·파라미터와 속성 출처 접두가 다르다.
// provField/provParam/ownNodeExpr 은 호출측(loadGraph/loadTableGraph)이 고정 리터럴로만 넘기는 코드 상수(사용자 입력 아님)라
// Cypher 문자열에 안전하게 보간한다.
interface Provenance {
  provField: 'sourceChunkIds' | 'sourceDatasetIds';
  provParam: 'chunkId' | 'datasetId';
  provValue: number;
  // 속성 출처 접두와, 기록 없는 같은 값을 이번 출처의 것으로 볼지 정하는 식(WD-1864, recordSourcesCypher).
  sourcePrefix: string;
  ownNodeExpr: string;
  ownNodeParams: Record<string, unknown>;
}

// 문서/표 공통 MERGE 로직 — 출처(Provenance)가 다르고,
// 표 적재만 검수로 정정한 속성을 지킨다(WD-1832). 문서 적재는 last-write-wins 그대로이고, 덮은 속성의 정정 표시만 지운다.
async function mergeGraph(
  graph: ResolvedGraph,
  provenance: Provenance,
  schemaVersion: number,
  ontologyId: VerifiedOntologyId,
  ontology?: Ontology,
): Promise<{ nodes: number; relations: number }> {
  const { provField, provParam, provValue, sourcePrefix, ownNodeExpr, ownNodeParams } = provenance;
  const session = getSession();
  try {
    // 노드 MERGE — key 기준. provenance(provField) 누적 + 정규화 속성 병합(예약키는 sanitizeProperties로 제거 후).
    // 속성은 SET n += e.properties(last-write-wins). Incident 는 문서당 1개(exact)라 동일값 전제하 허용.
    // schemaVersion도 n.type/n.name과 동일하게 last-write-wins — 같은 엔티티 key를 여러 데이터셋/문서가
    // 공유할 때 나중 적재가 더 낮은 버전으로 덮어쓸 수 있으나, 아직 이 값을 소비하는 재적재/drift 로직이
    // 없어 방어 로직은 추가하지 않는다(YAGNI, 슬라이스 5-4 설계 참조).
    // 드라이버는 plain JS number를 Cypher FLOAT로 직렬화한다 — 그대로 넘기면 schemaVersion이 1.0(FLOAT)로
    // 저장돼 읽기측 Integer 가정이 깨진다(#308). 정수 의미가 명확한 값이므로 neo4j.int()로 INTEGER 바인딩한다.
    const schemaVersionInt = neo4j.int(schemaVersion);
    // ontologyId도 schemaVersion과 동일하게 last-write-wins로 스탬프한다 — schema_version은
    // 온톨로지마다 독립적으로 매겨지는 숫자라, 어느 온톨로지의 버전인지 함께 남기지 않으면
    // "구버전" 판정 자체가 불가능하다(#678). INTEGER 바인딩 근거는 ontologyIdParam 참고(#308).
    const ontologyIdInt = ontologyIdParam(ontologyId);
    // WD-1832: 표 적재는 정정 값을 담았다가 되돌리고, 문서 적재는 값을 덮으면서 정정 표시를 지운다.
    const isTable = provField === 'sourceDatasetIds';
    const beforeProps = isTable ? KEEP_CORRECTED : releaseOverwrittenCypher('n', 'e.properties');
    const afterProps = isTable ? RESTORE_CORRECTED : '';
    // WD-1864: 속성 출처는 값·정정 표시가 바뀌기 전, 이번 출처를 provField 에 더하기 전의 노드를 보고 적는다.
    const recordSources = recordSourcesCypher('n', {
      propsExpr: 'e.properties', prefixesExpr: '$sourcePrefixes', ownNodeExpr, keepsCorrected: isTable,
    });
    // WD-1668: name 은 공백을 접은 alias 로 ON CREATE 때만 쓰고(처음 이름을 지킴), 같은 key 의 다른 표기는 aliases 에 한 번만 모은다.
    const nodeCypher =
      `UNWIND $entities AS e
       MERGE (n:Entity {key: e.key})
       ON CREATE SET n.name = e.alias
       SET n.type = e.type, n.schemaVersion = $schemaVersion, n.ontologyId = $ontologyId
       SET ${appendAliasCypher('n', 'e.alias', 'e.name')}
       ${recordSources}
       ${beforeProps}
       SET n += coalesce(e.properties, {})
       ${afterProps}
       SET n.${provField} =
         CASE WHEN $${provParam} IN coalesce(n.${provField}, [])
              THEN n.${provField} ELSE coalesce(n.${provField}, []) + $${provParam} END
       RETURN ${goneCountCypher('n.key')}`;
    // 관계 MERGE — (subjectKey)-[:REL {type}]->(objectKey). provenance(provField) 동일 누적.
    // 양 끝점에 ontologyId 술어를 건다: 이 배치에 함께 실린 노드는 바로 위에서 이 온톨로지로 스탬프됐으니
    // 무해하고, **배치에 없는 키**(다른 온톨로지의 기존 노드)로 엣지를 긋는 것만 막힌다. 그렇게 생긴
    // 크로스 온톨로지 엣지는 읽기측 양끝점 술어를 통과하지 못해 조용히 사라지는 엣지가 된다.
    // schemaVersion은 저장만 하고 읽기 API(GraphEdge)에는 노출하지 않는다(소비자 생기면 노출 — 노드측
    // 소비자(NodeDetailDrawer)만 우선 구현).
    // relationId(WD-1672)도 schemaVersion 과 같은 이유로 neo4j.int 로 바인딩한다(#308). 없으면 null 이라
    // 위 coalesce 가 기존 간선 값을 지우지 않는다(relationId 없는 옛 경로의 재적재가 값을 null 로 덮지 않음).
    const relCypher =
      `UNWIND $rels AS r
       MATCH (a:Entity {key: r.subjectKey}), (b:Entity {key: r.objectKey})
       WHERE a.ontologyId = $ontologyId AND b.ontologyId = $ontologyId
       MERGE (a)-[x:REL {type: r.type}]->(b)
       SET x.schemaVersion = $schemaVersion, x.ontologyId = $ontologyId
       SET x.relationId = coalesce(r.relationId, x.relationId)
       SET x.${provField} =
         CASE WHEN $${provParam} IN coalesce(x.${provField}, [])
              THEN x.${provField} ELSE coalesce(x.${provField}, []) + $${provParam} END
       RETURN count(x) AS merged, ${goneCountCypher('x.type')}`;
    // 노드와 관계를 한 트랜잭션에 쓴다(WD-1832) — 따로 커밋하면 그 사이에 승인된 병합이 방금 쓴 노드를 지워 관계가 끝점을 못 찾고
    // 조용히 빠진다. 기다리던 노드나 관계가 지워졌으면(gone) 쓴 것이 사라졌으므로 처음부터 다시 한다.
    const common = { [provParam]: provValue, schemaVersion: schemaVersionInt, ontologyId: ontologyIdInt };
    // WD-1909: 문서 적재는 시도마다 병합 표를 읽어 원본 청크 그래프를 다시 돌린다 — 적재 도중 승인된 병합을 따라야 한다.
    // 표 적재는 부르는 쪽이 이미 돌린 그래프를 그대로 쓴다.
    const written = await writeGraph(session, async (tx) => {
      let current = graph;
      if (!isTable) {
        const redirected = redirectResolvedGraph(graph, await readNamedMergeRedirects(tx, ontologyId));
        current = { entities: redirected.entities, relations: uniqueRelations(redirected.relations) };
        // 이름이 바뀐 속성의 정정값을 먼저 옮긴다(WD-1912). 표 적재는 투영이 첫 쓰기 전에 한꺼번에 옮긴다.
        if (ontology) await moveRenamedCorrectionsOf(tx, ontologyId, ontology, current.entities.map((e) => e.key));
      }
      const entities = current.entities.map((e) => ({
        ...e, properties: sanitizeProperties(e.properties), alias: collapseSpaces(e.name),
      }));
      const rels = current.relations.map((r) => ({
        ...r, relationId: r.relationId !== undefined ? neo4j.int(r.relationId) : null,
      }));
      const nodeParams = { entities, sourcePrefixes: [sourcePrefix], ...ownNodeParams, ...common };
      assertNoneGone(await tx.run(nodeCypher, nodeParams), '노드');
      const relResult = await tx.run(relCypher, { rels, ...common });
      assertNoneGone(relResult, '관계');
      // 노드 MERGE 가 잠그지 않는 관계 끝점까지 보도록 관계를 쓴 뒤에 확인한다.
      if (!isTable) {
        await assertNotRedirected(tx, ontologyId, [
          ...current.entities.map((e) => e.key),
          ...current.relations.flatMap((r) => [r.subjectKey, r.objectKey]),
        ]);
      }
      return { nodes: current.entities.length, relResult };
    });
    // 요청한 건수가 아니라 **실제로 MERGE 된 건수**를 돌려준다. 끝점이 없거나(적재 순서) 다른
    // 온톨로지 소속이면 위 MATCH 가 그 행을 버리는데, 예전처럼 graph.relations.length 를 그대로
    // 보고하면 적재 요약이 "다 들어갔다"고 거짓말한다 — #310 이 다른 모든 변형 경로에서 막은
    // 무음 유실이 적재 경로에만 남아 있던 셈이다. 차이가 나면 호출부 요약에 그대로 드러난다.
    return { nodes: written.nodes, relations: affectedCount(written.relResult, 'merged') };
  } finally { await session.close(); }
}

/** 문서 적재의 출처 — 묶음 하나와, 그 데이터셋의 지금 묶음 전체(기록 없는 옛 값이 이 데이터셋에서만 왔는지 판단, WD-1864). */
export interface ChunkSource { datasetId: number; chunkId: number; datasetChunkIds: number[] }

// 문서 청크 → 그래프 적재(provenance=sourceChunkIds). ontology 를 주면 이름이 바뀐 속성의 정정값을 옮긴 뒤에 쓴다(WD-1912) —
// 추출에 쓴 것이 아니라 적재 직전에 새로 읽은 것이어야 한다(moveRenamedCorrectionsOf 참고).
export async function loadGraph(
  graph: ResolvedGraph, source: ChunkSource, schemaVersion: number, ontologyId: VerifiedOntologyId, ontology?: Ontology,
): Promise<{ nodes: number; relations: number }> {
  return mergeGraph(graph, {
    provField: 'sourceChunkIds', provParam: 'chunkId', provValue: source.chunkId,
    sourcePrefix: chunkSourcePrefix(source.datasetId, source.chunkId),
    // 표 출처가 없고 청크 출처가 하나 이상이며 모두 이 데이터셋의 지금 묶음.
    ownNodeExpr: 'size(coalesce(n.sourceDatasetIds, [])) = 0 AND size(coalesce(n.sourceChunkIds, [])) > 0 '
      + 'AND all(c IN n.sourceChunkIds WHERE c IN $datasetChunkIds)',
    ownNodeParams: { datasetChunkIds: source.datasetChunkIds },
  }, schemaVersion, ontologyId, ontology);
}

// 표 행 → 그래프 결정적 투영(provenance=sourceDatasetIds). 문서 경로와 동일 exact-key MERGE.
export async function loadTableGraph(
  graph: ResolvedGraph, datasetId: number, schemaVersion: number, ontologyId: VerifiedOntologyId,
): Promise<{ nodes: number; relations: number }> {
  return mergeGraph(graph, {
    provField: 'sourceDatasetIds', provParam: 'datasetId', provValue: datasetId,
    sourcePrefix: tableSourcePrefix(datasetId),
    // 청크 출처 속성이 없고(빈 목록은 청크 없이 승인한 것) 표 출처가 이 데이터셋뿐.
    ownNodeExpr: 'n.sourceChunkIds IS NULL AND size(coalesce(n.sourceDatasetIds, [])) > 0 '
      + 'AND all(d IN n.sourceDatasetIds WHERE d = $datasetId)',
    ownNodeParams: {},
  }, schemaVersion, ontologyId);
}
