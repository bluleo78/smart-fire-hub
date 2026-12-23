// 표 데이터셋 행을 승인된 매핑에 따라 그래프로 결정적 투영한다(exact 키만, LLM/임베딩 미사용).
import { VerifiedOntologyId } from './verified-ontology-id.js';
import { Ontology, entityTypeId, relationIdOf } from './ontology.js';
import { ResolvedGraph, ResolvedEntity, ResolvedRelation, entityKey } from './resolver.js';
import { ReconcileCounts, ReconcileDeps, reconcileAfterWrite } from './ingest-reconcile.js';
import { collectWrittenEdge, type WrittenEdge } from './relation-reconcile.js';
import { createLongNameSkips, dropLongNames, skippedLongNamesPart, warnLongNameSkips, type SkippedLongNames } from './long-names.js';

// api MappingResponse.spec 구조의 TS 미러(엔티티 인덱스 참조 관계).
export interface MappingSpec {
  entities: { entityType: string; nameColumn: string; properties: { column: string; propertyName: string }[] }[];
  relations: { subjectRef: number; relation: string; objectRef: number }[];
}
// getDatasetMapping 반환.
export interface DatasetMapping { spec: MappingSpec; status: string; ontologyId: number; }
// queryDatasetData 응답 중 투영에 필요한 부분.
export interface DataPage { rows: Record<string, unknown>[]; totalPages: number; }

export interface ProjectTableDeps {
  fetchRows(datasetId: number, page: number, size: number): Promise<DataPage>;
  load(
    graph: ResolvedGraph, datasetId: number, schemaVersion: number, ontologyId: VerifiedOntologyId,
  ): Promise<{ nodes: number; relations: number }>;
  // 투영 마무리 맞추기(WD-1657) — 생략 시 맞추지 않는다(하위호환).
  reconcile?: ReconcileDeps;
  // 한 쪽(page)의 투영을 마쳤을 때(load 성공, 또는 쓸 그래프가 없어 건너뜀) 그 쪽의 행 수로 부른다(WD-1664).
  // 왜: 도중 실패 시 FAILED 이력에 "실제로 투영을 마친 행 수"를 남기려면 쪽이 끝난 때를 아는 이 루프가 알려 줘야 한다.
  onPageProjected?(rows: number): void;
}
export interface ProjectionSummary {
  datasetId: number; rowCount: number; nodeCount: number; edgeCount: number; pageCount: number;
  // 마무리 맞추기로 지운·이름 바꾼 노드 수(온톨로지가 투영 도중 안 바뀌었으면 0).
  reconciled: ReconcileCounts;
  // 이름이 500자를 넘어 적재하지 않은 엔티티·관계 수(WD-1726) — 없으면 키가 없다.
  skippedLongNames?: SkippedLongNames;
}

const PAGE_SIZE = 200; // GET /datasets/{id}/data 최대 페이지 크기

// 매핑의 관계마다 온톨로지 관계 id 를 찾는다(mapping.relations 와 같은 순서). 정의/id 가 없으면 undefined.
// id 는 행이 아니라 매핑(타입 트리플)에만 달려 있어, 행마다 찾지 않고 투영 시작에 한 번만 구한다.
function relationIdsOfMapping(ontology: Ontology, mapping: MappingSpec): (number | undefined)[] {
  return (mapping.relations ?? []).map((rm) => {
    // 잘못된 ref(범위 밖)는 행 단계에서 끝점이 없어 skip 되던 것이므로 여기서도 던지지 않고 id 없음으로 둔다.
    const subject = mapping.entities[rm.subjectRef]?.entityType;
    const object = mapping.entities[rm.objectRef]?.entityType;
    return subject !== undefined && object !== undefined ? relationIdOf(ontology, subject, rm.relation, object) : undefined;
  });
}

// 한 행 → 그래프 조각. 빈 nameColumn 엔티티와 끝점이 빠진 관계는 생성하지 않는다.
// relationIds: mapping.relations 와 같은 순서의 관계 id(생략 시 여기서 계산 — 행 단위로 부르는 호출부 호환).
export function rowToGraph(
  row: Record<string, unknown>, ontology: Ontology, mapping: MappingSpec,
  relationIds: (number | undefined)[] = relationIdsOfMapping(ontology, mapping),
): ResolvedGraph {
  const entities: ResolvedEntity[] = [];
  const keyByRef = new Map<number, string>();

  mapping.entities.forEach((em, idx) => {
    const rawName = row[em.nameColumn];
    if (rawName == null || String(rawName).trim() === '') return; // 이름 없으면 노드 없음
    const name = String(rawName);
    const key = entityKey(entityTypeId(ontology, em.entityType), name);
    const def = ontology.entities.find((e) => e.type === em.entityType);
    const properties: Record<string, number | string> = {};
    for (const pm of em.properties ?? []) {
      const raw = row[pm.column];
      if (raw == null || String(raw).trim() === '') continue; // 빈 값 제외
      const dataType = def?.properties?.find((p) => p.name === pm.propertyName)?.dataType;
      if (dataType === 'number') {
        const num = Number(raw);
        properties[pm.propertyName] = Number.isFinite(num) ? num : String(raw); // 파싱 실패 시 원문 보존
      } else {
        properties[pm.propertyName] = String(raw);
      }
    }
    entities.push({
      key, type: em.entityType, name,
      ...(Object.keys(properties).length > 0 ? { properties } : {}),
    });
    keyByRef.set(idx, key);
  });

  const relations: ResolvedRelation[] = [];
  (mapping.relations ?? []).forEach((rm, i) => {
    const subjectKey = keyByRef.get(rm.subjectRef);
    const objectKey = keyByRef.get(rm.objectRef);
    if (subjectKey == null || objectKey == null) return; // 끝점 하나라도 없으면 관계 skip
    // 온톨로지 관계 id 를 싣는다(WD-1672). 정의/id 가 없으면 키를 만들지 않는다.
    const relationId = relationIds[i];
    relations.push({ subjectKey, type: rm.relation, objectKey, ...(relationId !== undefined ? { relationId } : {}) });
  });
  return { entities, relations };
}

// 데이터셋 전체를 페이지 순회하며 투영. 페이지마다 그래프를 모아 1회 load(멱등 MERGE).
export async function projectTableDataset(
  deps: ProjectTableDeps, datasetId: number, ontology: Ontology, ontologyId: VerifiedOntologyId, mapping: MappingSpec,
): Promise<ProjectionSummary> {
  const distinctNodeKeys = new Set<string>();
  // 이번 실행이 쓴 간선(WD-1672) — 키 `subject|type|object` 로 중복을 없앤다. edgeCount 도 이 크기다.
  const writtenEdges = new Map<string, WrittenEdge>();
  let rowCount = 0;
  let page = 0;
  let totalPages = 1;
  // 관계 id 는 매핑에만 달려 있어 행마다 다시 찾지 않고 한 번만 구한다.
  const relationIds = relationIdsOfMapping(ontology, mapping);
  // 이름이 너무 길어 건너뛴 것(WD-1726).
  const longNameSkips = createLongNameSkips();

  try {
    do {
      const dataPage = await deps.fetchRows(datasetId, page, PAGE_SIZE);
      totalPages = dataPage.totalPages;
      const pageGraph: ResolvedGraph = { entities: [], relations: [] };
      for (const row of dataPage.rows) {
        rowCount += 1;
        const rowGraph = rowToGraph(row, ontology, mapping, relationIds);
        pageGraph.entities.push(...rowGraph.entities);
        pageGraph.relations.push(...rowGraph.relations);
      }
      // 긴 이름과 그 관계는 key·간선 수집 전에 거른다(WD-1726) — 요약 수·맞추기 대상이 실제 적재와 같게.
      const graph = dropLongNames(pageGraph, longNameSkips);
      // key 는 load 전에 모은다 — load 가 도중에 실패해도 그 페이지에서 일부 쓴 노드까지 아래 맞추기 대상에 넣는다.
      for (const e of graph.entities) distinctNodeKeys.add(e.key);
      for (const r of graph.relations) collectWrittenEdge(writtenEdges, r);
      if (graph.entities.length > 0 || graph.relations.length > 0) {
        await deps.load(graph, datasetId, ontology.schemaVersion, ontologyId);
      }
      deps.onPageProjected?.(dataPage.rows.length);
      page += 1;
    } while (page < totalPages);
  } catch (err) {
    // 쓰기가 중간에 실패해도 이미 쓴 노드는 남는다(WD-1657) — 그사이 지운·이름 바뀐 타입에 맞춘 뒤 원래 오류를 던진다.
    await reconcileAfterWrite(deps.reconcile, distinctNodeKeys, writtenEdges.values(), ontology.schemaVersion, 'project-table');
    throw err;
  } finally {
    // 도중에 실패해도 건너뛴 수는 남긴다(WD-1726).
    warnLongNameSkips(longNameSkips, 'project-table');
  }

  // 모든 페이지를 쓴 뒤 온톨로지를 다시 읽어, 투영 도중 바뀐 타입에 이번에 쓴 노드를 맞춘다(WD-1657).
  const reconciled = await reconcileAfterWrite(deps.reconcile, distinctNodeKeys, writtenEdges.values(), ontology.schemaVersion, 'project-table');

  return {
    datasetId, rowCount,
    nodeCount: distinctNodeKeys.size, edgeCount: writtenEdges.size, pageCount: page,
    reconciled,
    ...skippedLongNamesPart(longNameSkips),
  };
}
