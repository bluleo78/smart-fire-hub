// 표 데이터셋 행을 승인된 매핑에 따라 그래프로 결정적 투영한다(exact 키만, LLM/임베딩 미사용).
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { VerifiedOntologyId } from './verified-ontology-id.js';
import { Ontology, entityTypeId, relationIdOf } from './ontology.js';
import { ResolvedGraph, ResolvedEntity, ResolvedRelation, entityKey } from './resolver.js';
import { ReconcileCounts, ReconcileDeps, reconcileAfterWrite } from './ingest-reconcile.js';
import { collectWrittenEdge, type WrittenEdge } from './relation-reconcile.js';
import { redirectGraph, redirectKey, type MergeRedirects } from './merge-redirects.js';
import { RESERVED_NODE_KEYS } from './reserved-node-keys.js';
import {
  edgeIdsOf, withoutWritten, type CleanupCounts, type StaleItems, type UnwrittenProperties, type WrittenItems,
} from './table-cleanup.js';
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

/** 취소됐거나 임대를 잃어 멈춘 실행이 던지는 오류(WD-1880) — 정리가 실제 실패와 가려 남은 일을 그만둔다. */
export class RunStoppedError extends Error {}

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
  // 검수에서 병합한 이름 → 존치 key 표(WD-1832) — 생략 시 돌려 쓰지 않는다.
  loadRedirects?(): Promise<MergeRedirects>;
  // 속성 이름을 바꾼 뒤의 검수 정정값을 지금 이름으로 옮긴다(WD-1912) — 첫 적재 전에 한 번. 생략 시 옮기지 않는다.
  moveRenamedCorrections?(ontology: Ontology): Promise<void>;
  // 원본에서 사라진 노드·관계 정리(WD-1832) — 생략 시 정리하지 않는다.
  cleanup?: {
    // unwritten: 이번에 쓴 노드 전부와 그 쓰지 않은 온톨로지 속성(WD-1833) — 비운 칸의 옛 값 후보.
    // propertyNames: 타입 → 온톨로지 속성 이름 — 여기에 없는 이름(바꾸기 전 이름)도 옛 값 후보다.
    findStale(
      written: WrittenItems, unwritten: Iterable<UnwrittenProperties>,
      propertyNames?: ReadonlyMap<string, ReadonlySet<string>>,
    ): Promise<StaleItems>;
    removeStale(stale: StaleItems): Promise<CleanupCounts>;
    // 지금의 매핑 — 없어졌으면 null. 삭제 직전에 읽어 투영 도중 매핑이 바뀌었는지 본다.
    readMapping(): Promise<DatasetMapping | null>;
    // 취소됐거나 임대를 잃었으면 RunStoppedError 를 던진다(WD-1880) — 앞 온톨로지로 넘어가기 전에 본다. 생략 시 끝까지 정리한다.
    assertActive?(): void;
    // 연결을 바꾸기 전 온톨로지마다 하나(WD-1880) — 이 데이터셋의 것을 「이번에 쓴 것 없음」으로 찾고 지운다.
    previous?: {
      findStale(): Promise<StaleItems>;
      removeStale(stale: StaleItems): Promise<CleanupCounts>;
    }[];
  };
}
/** 정리 결과 — skipped·failed 가 있으면 정리를 마치지 못한 것이다. failed 일 때의 0 은 「하나도 안 지웠다」가 아니다. */
export interface ProjectionCleanup extends CleanupCounts {
  // 투영하는 동안 표(rows_changed)·매핑(mapping_changed)·온톨로지(ontology_changed)가 바뀌어 아무것도 지우지 않았다.
  // 매핑·온톨로지는 정리할 것이 없어도 본다 — 옛 것으로 쓴 결과가 성공으로 끝나지 않게.
  skipped?: 'rows_changed' | 'mapping_changed' | 'ontology_changed';
  // 정리 도중 오류 — 앞 묶음은 이미 커밋됐을 수 있고 그 수는 돌아오지 않는다.
  failed?: true;
}
export interface ProjectionSummary {
  datasetId: number; rowCount: number; nodeCount: number; edgeCount: number; pageCount: number;
  // 마무리 맞추기로 지운·이름 바꾼 노드 수(온톨로지가 투영 도중 안 바뀌었으면 0).
  reconciled: ReconcileCounts;
  // 원본에서 사라진 것을 정리한 수(WD-1832).
  cleanup: ProjectionCleanup;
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

// 표를 처음부터 쪽 단위로 읽는다. 투영과 정리 전 확인 읽기가 같은 순서·크기로 읽어야 내용을 견줄 수 있다.
async function* readPages(
  deps: ProjectTableDeps, datasetId: number,
): AsyncGenerator<Record<string, unknown>[]> {
  let page = 0;
  let totalPages = 1;
  do {
    const dataPage = await deps.fetchRows(datasetId, page, PAGE_SIZE);
    totalPages = dataPage.totalPages;
    // 쪽 수를 모르면 첫 쪽만 읽고 끝나 잘린 표를 전부로 알게 된다 — 그 상태로 정리하면 뒤 행의 노드를 지우므로 던진다.
    if (!Number.isInteger(totalPages) || totalPages < 0) {
      throw new Error(`표 조회 응답의 전체 쪽 수가 올바르지 않습니다(totalPages: ${String(totalPages)}).`);
    }
    yield dataPage.rows;
    page += 1;
  } while (page < totalPages);
}

// 읽은 표의 지문 — 행 수와, 행마다 [id, 노드 key·값이 있는 속성 이름, 관계 key] 를 이어 넣은 해시. 행을 메모리에 쌓지 않는다.
// 정리 판단에 쓰이는 것만 담아, 칸이 비거나 채워진 것은 다르다고 보고(WD-1833) 값만 바뀐 것은 다르다고 보지 않는다.
function createFingerprint() {
  const hash = createHash('sha256');
  let rows = 0;
  return {
    add(row: Record<string, unknown>, graph: ResolvedGraph): void {
      rows += 1;
      hash.update(`${JSON.stringify([
        row.id, graph.entities.map((e) => [e.key, Object.keys(e.properties ?? {})]), graph.relations.map((r) => [r.subjectKey, r.type, r.objectKey]),
      ])}\n`);
    },
    digest: (): string => `${rows}:${hash.digest('hex')}`,
  };
}

// 이번 투영이 「아직 표에 있다」고 본 노드·간선 — 긴 이름으로 건너뛴 것도 행은 남아 있으므로 넣는다.
interface SeenInTable { nodeKeys: Iterable<string>; edges: Iterable<WrittenEdge> }

// 정리에서 지킬 이름 목록. 병합 표로 돌린 모양도 더한다 — 투영 도중 병합이 승인되면 존치 key 로 옮겨 가 있다.
function protectedItems(seen: SeenInTable, redirects: MergeRedirects): WrittenItems {
  const nodeKeys = new Set<string>();
  const edgeIds = new Set<string>();
  for (const key of seen.nodeKeys) nodeKeys.add(key).add(redirectKey(redirects, key));
  for (const edge of seen.edges) {
    const redirected = {
      ...edge, subjectKey: redirectKey(redirects, edge.subjectKey), objectKey: redirectKey(redirects, edge.objectKey),
    };
    for (const id of [...edgeIdsOf(edge), ...edgeIdsOf(redirected)]) edgeIds.add(id);
  }
  return { nodeKeys, edgeIds };
}

// 타입 → 온톨로지의 속성 이름(WD-1833). 옛 이름을 가려내는 표라 속성이 없는 타입도 담는다.
function allPropertyNames(ontology: Ontology): Map<string, ReadonlySet<string>> {
  return new Map(ontology.entities.map((def) => [def.type, new Set((def.properties ?? []).map((p) => p.name))]));
}

// 그중 값을 쓰는 이름 — 예약 속성은 적재도 하지 않으므로(loader) 빼고, 남는 것이 없는 타입은 담지 않는다.
function propertyNamesByType(ontology: Ontology): Map<string, ReadonlySet<string>> {
  const byType = new Map<string, ReadonlySet<string>>();
  for (const [type, all] of allPropertyNames(ontology)) {
    const names = [...all].filter((name) => !RESERVED_NODE_KEYS.has(name));
    if (names.length > 0) byType.set(type, new Set(names));
  }
  return byType;
}

// 노드 key 마다 아직 아무 행도 값을 쓰지 않은 속성 이름을 모은다(WD-1833).
// 같은 노드를 쓰는 행·매핑 엔티티가 여럿이어도 하나라도 값을 쓰면 그 이름이 빠진다.
// 큰 표에서 노드마다 집합을 만들지 않게, 아무것도 쓰지 않은 노드는 타입 공용 집합을 가리키고 다 쓴 노드는 지도에서 뺀다.
// firstSeen: 이번 실행이 처음 쓰는 노드인가 — 처음이 아닌데 지도에 없으면 이미 다 쓴 노드라 다시 넣지 않는다.
function collectUnwritten(
  unwritten: Map<string, ReadonlySet<string>>, entity: ResolvedEntity, firstSeen: boolean,
  namesByType: Map<string, ReadonlySet<string>>,
): void {
  const left = firstSeen ? namesByType.get(entity.type) : unwritten.get(entity.key);
  if (!left) return;
  const written = Object.keys(entity.properties ?? {}).filter((name) => left.has(name));
  if (written.length === 0) {
    if (firstSeen) unwritten.set(entity.key, left);
    return;
  }
  // 공용 집합을 고치지 않게 남은 이름으로 새로 만든다(노드마다 많아야 속성 수만큼).
  const rest = [...left].filter((name) => !written.includes(name));
  if (rest.length > 0) unwritten.set(entity.key, new Set(rest));
  else unwritten.delete(entity.key);
}

// 이번에 쓴 노드를 하나씩 내준다 — 다 쓴 노드도 옛 이름의 값이 남았을 수 있어 빈 목록으로 내준다.
function* unwrittenItems(
  keys: Iterable<string>, unwritten: Map<string, ReadonlySet<string>>,
): Generator<UnwrittenProperties> {
  for (const key of keys) yield { key, names: [...(unwritten.get(key) ?? [])] };
}

// 두 병합 표에서 가리키는 곳이 달라진 key 들(양쪽 존치 key). 투영 도중 병합된 노드는 이번에 모은 「쓴 속성」이
// 합쳐진 두 노드로 나뉘어 있어, 비운 칸을 판단할 수 없다(WD-1833).
function mergedSince(before: MergeRedirects, after: MergeRedirects): Set<string> {
  const changed = new Set<string>();
  for (const key of new Set([...before.keys(), ...after.keys()])) {
    const from = redirectKey(before, key);
    const to = redirectKey(after, key);
    if (from !== to) changed.add(from).add(to);
  }
  return changed;
}

// 지금의 병합 표 — 읽는 의존성이 없으면 돌려 쓰지 않는다.
async function readRedirects(deps: ProjectTableDeps): Promise<MergeRedirects> {
  return (await deps.loadRedirects?.()) ?? new Map();
}

const NOTHING_CLEANED: CleanupCounts = {
  nodesDeleted: 0, nodesDetached: 0, nodesKept: 0, edgesDeleted: 0, edgesDetached: 0,
};

// 지금의 매핑이 투영을 시작할 때와 같은가 — 없어졌거나 비활성이거나 온톨로지·spec 이 다르면 아니다.
function sameMapping(latest: DatasetMapping | null, ontologyId: VerifiedOntologyId, spec: MappingSpec): boolean {
  return latest !== null && latest.status === 'active' && latest.ontologyId === ontologyId
    && isDeepStrictEqual(latest.spec, spec);
}

// 지울 후보가 하나도 없는가 — 없으면 확인 읽기와 지우기를 건너뛴다.
function isEmpty({ nodes, edges, properties }: StaleItems): boolean {
  return nodes.length === 0 && edges.length === 0 && properties.length === 0;
}

// 두 온톨로지의 정리 수를 더한다 — 0 이면 싣지 않는 키(CleanupCounts)는 그대로 둔다.
function addCounts(a: CleanupCounts, b: CleanupCounts): CleanupCounts {
  const mergeSkipped = (a.mergeSkipped ?? 0) + (b.mergeSkipped ?? 0);
  const propertiesCleared = (a.propertiesCleared ?? 0) + (b.propertiesCleared ?? 0);
  return {
    nodesDeleted: a.nodesDeleted + b.nodesDeleted,
    nodesDetached: a.nodesDetached + b.nodesDetached,
    nodesKept: a.nodesKept + b.nodesKept,
    edgesDeleted: a.edgesDeleted + b.edgesDeleted,
    edgesDetached: a.edgesDetached + b.edgesDetached,
    ...(mergeSkipped > 0 ? { mergeSkipped } : {}),
    ...(propertiesCleared > 0 ? { propertiesCleared } : {}),
  };
}

// 연결을 바꾸기 전 온톨로지들의 정리(WD-1880) — 이번에 쓴 것도 지금 표의 내용도 상관없으므로 거르거나 다시 읽지 않는다.
// 하나가 실패해도 지금 온톨로지의 결과와 나머지는 살리고, 다시 돌도록 failed 로 알린다.
// 멈춘 실행이면 남은 것을 조회하지 않고 그만둔다 — 정리 실패가 아니므로 멈춤은 로그에 남기지 않는다.
async function cleanupPrevious(cleanup: NonNullable<ProjectTableDeps['cleanup']>, current: CleanupCounts): Promise<ProjectionCleanup> {
  let total = current;
  let failed = false;
  for (const old of cleanup.previous ?? []) {
    try {
      cleanup.assertActive?.();
      const items = await old.findStale();
      if (!isEmpty(items)) total = addCounts(total, await old.removeStale(items));
    } catch (err) {
      failed = true;
      if (err instanceof RunStoppedError) break;
      console.warn('[project-table] 앞 온톨로지 정리 실패(투영 결과는 유지):', err);
    }
  }
  return failed ? { ...total, failed: true } : total;
}

// 모든 쪽을 쓴 뒤 원본에서 사라진 것을 정리한다(WD-1832). 투영은 이미 끝났으므로 실패해도 던지지 않고 failed 로 알린다.
async function cleanupStale(
  deps: ProjectTableDeps, seen: SeenInTable, unwritten: Iterable<UnwrittenProperties>, redirects: MergeRedirects,
  unchanged: () => Promise<boolean>, ontologyId: VerifiedOntologyId, ontology: Ontology, mapping: MappingSpec,
): Promise<ProjectionCleanup> {
  if (!deps.cleanup) return { ...NOTHING_CLEANED };
  try {
    const stale = await deps.cleanup.findStale(protectedItems(seen, redirects), unwritten, allPropertyNames(ontology));
    const nothing = isEmpty(stale);
    // 쪽을 OFFSET 으로 읽어, 도중에 행이 지워지면 뒤 행을 건너뛴다 — 다시 읽어 같을 때만 지운다(지울 것이 있을 때만).
    if (!nothing && !(await unchanged())) return { ...NOTHING_CLEANED, skipped: 'rows_changed' };
    // 「쓰지 않은 것」은 시작 때의 매핑 기준이다 — 그사이 매핑이 바뀌었으면(이름 칸 rename 포함) 지우지 않는다.
    if (!sameMapping(await deps.cleanup.readMapping(), ontologyId, mapping)) {
      return { ...NOTHING_CLEANED, skipped: 'mapping_changed' };
    }
    // 쓴 것도 지울 후보도 시작 때의 온톨로지 기준이다(WD-1833) — 그사이 바뀌었으면 지우지 않고 다시 돌게 한다.
    if (deps.reconcile && (await deps.reconcile.refetchOntology()).schemaVersion !== ontology.schemaVersion) {
      return { ...NOTHING_CLEANED, skipped: 'ontology_changed' };
    }
    let total: CleanupCounts = { ...NOTHING_CLEANED };
    if (!nothing) {
      // 투영이나 확인 읽기 도중 승인된 병합의 존치 노드·간선은 표에 남은 행이 옮겨 간 곳이다 — 병합 표를 다시 읽어 후보에서 뺀다.
      const latest = await readRedirects(deps);
      const { nodes, edges } = withoutWritten(stale, protectedItems(seen, latest));
      // 비운 칸 후보도 그런 병합이 걸렸으면 뺀다. 다음 반영에서 다시 판단하도록 건너뛴 수에 더한다.
      const merged = mergedSince(redirects, latest);
      const properties = stale.properties.filter((item) => !merged.has(item.key));
      const counts = await deps.cleanup.removeStale({ nodes, edges, properties });
      total = addCounts(counts, { ...NOTHING_CLEANED, mergeSkipped: stale.properties.length - properties.length });
    }
    return await cleanupPrevious(deps.cleanup, total);
  } catch (err) {
    console.warn('[project-table] 사라진 것 정리 실패(투영 결과는 유지):', err);
    return { ...NOTHING_CLEANED, failed: true };
  }
}

// 데이터셋 전체를 페이지 순회하며 투영. 페이지마다 그래프를 모아 1회 load(멱등 MERGE).
export async function projectTableDataset(
  deps: ProjectTableDeps, datasetId: number, ontology: Ontology, ontologyId: VerifiedOntologyId, mapping: MappingSpec,
): Promise<ProjectionSummary> {
  const distinctNodeKeys = new Set<string>();
  // 이번 실행이 쓴 간선(WD-1672) — 키 `subject|type|object` 로 중복을 없앤다. edgeCount 도 이 크기다.
  const writtenEdges = new Map<string, WrittenEdge>();
  // 쓴 노드마다 아무 행도 값을 쓰지 않은 온톨로지 속성(WD-1833) — 비운 칸의 옛 값을 지울 때 쓴다.
  const namesByType = propertyNamesByType(ontology);
  const unwritten = new Map<string, ReadonlySet<string>>();
  let rowCount = 0;
  let pageCount = 0;
  // 관계 id 는 매핑에만 달려 있어 행마다 다시 찾지 않고 한 번만 구한다.
  const relationIds = relationIdsOfMapping(ontology, mapping);
  // 이름이 너무 길어 건너뛴 것(WD-1726) — 정리에서도 지킨다(WD-1832).
  const longNameSkips = createLongNameSkips();
  const fingerprint = createFingerprint();
  // 검수에서 병합한 이름은 존치 key 로 돌려 쓴다(WD-1832) — 안 그러면 합쳐 없앤 노드가 되살아난다.
  const redirects = await readRedirects(deps);
  // 정정값을 먼저 옮긴다(WD-1912) — 안 옮기고 적재하면 새 이름에 표 값이 들어간다. 실패하면 적재하지 않는다.
  await deps.moveRenamedCorrections?.(ontology);

  try {
    for await (const rows of readPages(deps, datasetId)) {
      const pageGraph: ResolvedGraph = { entities: [], relations: [] };
      for (const row of rows) {
        rowCount += 1;
        const rowGraph = rowToGraph(row, ontology, mapping, relationIds);
        fingerprint.add(row, rowGraph);
        pageGraph.entities.push(...rowGraph.entities);
        pageGraph.relations.push(...rowGraph.relations);
      }
      // 긴 이름과 그 관계는 key·간선 수집 전에 거른다(WD-1726) — 요약 수·맞추기 대상이 실제 적재와 같게.
      const shortGraph = dropLongNames(pageGraph, longNameSkips);
      // 돌려 쓰면 같은 key 가 겹칠 수 있다 — MERGE 라 그래프는 같고, 아래 수는 집합으로 세어 겹치지 않는다.
      const graph = redirectGraph(shortGraph, redirects);
      // key 는 load 전에 모은다 — load 가 도중에 실패해도 그 페이지에서 일부 쓴 노드까지 아래 맞추기 대상에 넣는다.
      for (const e of graph.entities) {
        collectUnwritten(unwritten, e, !distinctNodeKeys.has(e.key), namesByType);
        distinctNodeKeys.add(e.key);
      }
      for (const r of graph.relations) collectWrittenEdge(writtenEdges, r);
      if (graph.entities.length > 0 || graph.relations.length > 0) {
        await deps.load(graph, datasetId, ontology.schemaVersion, ontologyId);
      }
      deps.onPageProjected?.(rows.length);
      pageCount += 1;
    }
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

  // 정리 전 확인 읽기 — 투영한 행이 아니므로 onPageProjected 를 부르지 않는다(이력의 행 수가 부풀지 않게).
  const unchanged = async () => {
    const again = createFingerprint();
    for await (const rows of readPages(deps, datasetId)) {
      for (const row of rows) again.add(row, rowToGraph(row, ontology, mapping, relationIds));
    }
    return again.digest() === fingerprint.digest();
  };
  const cleanup = await cleanupStale(
    deps,
    {
      nodeKeys: [...distinctNodeKeys, ...longNameSkips.entityKeys],
      edges: [...writtenEdges.values(), ...longNameSkips.edges.values()],
    },
    unwrittenItems(distinctNodeKeys, unwritten), redirects, unchanged, ontologyId, ontology, mapping,
  );

  return {
    datasetId, rowCount,
    nodeCount: distinctNodeKeys.size, edgeCount: writtenEdges.size, pageCount,
    reconciled, cleanup,
    ...skippedLongNamesPart(longNameSkips),
  };
}
