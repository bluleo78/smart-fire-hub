// 배치 오케스트레이션: 청크 bulk-read → 청크별 LLM 추출/해소(로컬) → 전역 시맨틱 해소 → Neo4j 적재.
// 의존성 주입으로 LLM/임베딩/Neo4j를 분리해 유닛 테스트 가능하게 한다.
//
// 2단계 구조인 이유: 임베딩 기반 클러스터링(semantic-resolver.ts)은 데이터셋 전체 엔티티를
// 한 번에 봐야 청크를 넘나드는 표기 변형("스프링클러" vs "스프링클러 설비")을 병합할 수 있다.
// 청크마다 즉시 적재하는 이전 방식은 청크 간 클러스터링이 불가능했다.
import { findPropertyId } from './corrected-property-ids.js';
import { ExtractionResult, Ontology, EntityType, RelationType, entityTypeId, PropertyReviewCandidate } from './ontology.js';
import { resolveExtraction, ResolvedGraph, entityKey } from './resolver.js';
import { buildCanonicalMap, applyCanonicalMap, EmbedFn, LookupFn, RecordFn } from './semantic-resolver.js';
import { LinkFn } from './semantic-link.js';
import { ReconcileCounts, ReconcileDeps, reconcileAfterWrite } from './ingest-reconcile.js';
import { collectWrittenEdge, type WrittenEdge } from './relation-reconcile.js';
import type { ChunkSource } from './loader.js';
import type { ReviewCleanup } from '../mcp/api-client/review-api.js';
import type { NamedMergeRedirects } from './merge-redirects.js';
import { keptNameSeeds, prepareForRedirect, redirectCanonicalMap, redirectSynonymFns } from './ingest-redirects.js';
import { PropertyPruneError, type UnreadProperty } from './property-cleanup.js';
import { createLongNameSkips, dropLongNames, skippedLongNamesPart, warnLongNameSkips, type SkippedLongNames } from './long-names.js';

// 추출 신뢰도 임계값 — 집계(max) confidence가 이 미만이면 Neo4j 미적재·검수 보류(승인 시 적재).
export const CONFIDENCE_THRESHOLD = 0.6;

// canonical 키별로 집계된 엔티티(신뢰도 max, 출처/속성 병합) — 보류 판정·큐 등록의 단위.
interface AggregatedEntity {
  key: string; type: EntityType; name: string;
  confidence: number; reason?: string;
  properties: Record<string, number | string>;
  sourceChunkIds: number[];
}

// canonical 엣지별로 집계된 관계(신뢰도 max, 출처 합집합) — 보류 판정·큐 등록의 단위.
interface AggregatedRelation {
  subjectKey: string; relType: RelationType; objectKey: string;
  subjectName: string; objectName: string;
  confidence: number; reason?: string; sourceChunkIds: number[];
  // 관계 정의 id — 같은 canonical 엣지(주어·관계·목적어)는 타입 쌍이 같아 id 도 같다. 정의/id 가 없으면 키가 없다.
  relationId?: number;
}

export interface IngestDeps {
  listChunks(datasetId: number): Promise<{ chunkId: number; content: string }[]>;
  extract(text: string): Promise<ExtractionResult>;
  load(
    graph: ResolvedGraph, source: ChunkSource, schemaVersion: number, ontologyId: number,
  ): Promise<{ nodes: number; relations: number }>;
  embed: EmbedFn;
  // 근접쌍(코사인 0.5~0.78) LLM 재판단 — 생략 시 semantic-resolver.ts가 기존 임베딩-only 동작을 유지한다.
  link?: LinkFn;
  // HITL 근접쌍 기존 결정 조회/등록 — 생략 시 매 ingest마다 LLM 재판단만 하고 대기열 등록 없이 병합 보류.
  lookupDecision?: LookupFn;
  recordPending?: RecordFn;
  // 정규화 실패 속성 검수 등록(교정형) — 생략 시 등록 없이 기존 동작 유지(하위호환).
  // entityName: 추출된 원래 표기 — 검수 화면에서 정규화 키 대신 사람이 읽을 이름을 보여주기 위함(WD-1643, 선택).
  recordPropertyReview?(
    datasetId: number, chunkId: number, entityKey: string, entityType: EntityType,
    propertyName: string, dataType: 'text' | 'number' | 'date', rawText: string,
    entityName?: string,
    // number 속성의 단위(WD-1900, 선택).
    unit?: string,
    // 속성 id(WD-1920, 선택) — 승인 때 이름이 바뀐 속성도 id 로 찾도록.
    propertyId?: number,
  ): Promise<void>;
  // 저신뢰 엔티티 기존 검수 결정 조회 — approved면 적재, rejected면 조용히 보류(재큐잉 X), 없으면 보류+큐.
  lookupEntityDecision?(entityType: EntityType, name: string): Promise<'approved' | 'rejected' | undefined>;
  // 저신뢰 엔티티(+보류 관계)를 검수 큐에 등록. best-effort(실패해도 ingest 계속).
  recordPendingEntity?(item: {
    // entityTypeId: 엔티티 타입 id — api 가 승인 때 이름이 바뀐 타입도 id 로 찾도록(WD-1672).
    datasetId: number; entityType: EntityType; entityTypeId: number; name: string;
    properties?: Record<string, number | string>; sourceChunkIds: number[];
    // propertyIds: properties 의 이름 → 속성 정의 id — api 가 승인 때 이름이 바뀐 속성도 id 로 찾도록(WD-1922).
    // id 를 모르는 속성은 빠지고, 하나도 없으면 키 자체가 없다.
    propertyIds?: Record<string, number>;
    confidence: number; reason?: string;
    // relationId: 관계 정의 id — 정의를 못 찾으면 키 자체가 없다.
    relations: { relType: RelationType; direction: 'out' | 'in'; otherKey: string; relationId?: number }[];
  }): Promise<void>;
  // 저신뢰 관계 기존 검수 결정 조회 — approved면 적재, rejected면 조용히 보류(재큐잉 X), 없으면 보류+큐.
  lookupRelationDecision?(subjectKey: string, relType: RelationType, objectKey: string): Promise<'approved' | 'rejected' | undefined>;
  // 저신뢰 관계를 검수 큐에 등록. best-effort(실패해도 ingest 계속).
  recordPendingRelation?(item: {
    datasetId: number; subjectKey: string; relType: RelationType; objectKey: string;
    subjectName: string; objectName: string; sourceChunkIds: number[];
    confidence: number; reason?: string;
    // relationId: 관계 정의 id — 정의를 못 찾으면 키 자체가 없다(WD-1672).
    relationId?: number;
  }): Promise<void>;
  // 검수로 합친 이름을 존치 노드로 돌려 쓰는 표(WD-1909) — 생략 시 돌리지 않는다. 실패하면 적재를 멈춘다.
  loadRedirects?(): Promise<NamedMergeRedirects>;
  // 적재 마무리 맞추기(WD-1657) — 생략 시 맞추지 않는다(하위호환).
  reconcile?: ReconcileDeps;
  // 근거가 사라진 검수 항목 정리(WD-1764) — 빠짐없이 성공했을 때만 부른다. 생략 시 정리하지 않는다.
  cleanupLostEvidence?(datasetId: number, chunkIds: number[]): Promise<ReviewCleanup>;
  // 출처가 없어진 옛 속성값 지우기(WD-1864) — 생략 시 지우지 않는다. 둘 다 지운 속성 수를 돌려준다.
  propertyCleanup?: {
    removeUnread(items: UnreadProperty[]): Promise<number>;
    removeVanished(chunkIds: number[]): Promise<number>;
  };
}
export interface IngestSummary {
  datasetId: number;
  chunks: number;
  entities: number;
  relations: number;
  extractionFailures?: number;
  // 이름이 500자를 넘어 적재하지 않은 엔티티·관계 수(WD-1726) — 없으면 키가 없다.
  skippedLongNames?: SkippedLongNames;
  // 마무리 맞추기로 지운·이름 바꾼 노드 수(온톨로지가 적재 도중 안 바뀌었으면 0).
  reconciled: ReconcileCounts;
  // 근거가 사라진 검수 항목 정리 결과(WD-1764) — 정리 의존성이 없으면 키가 없다.
  reviewCleanup?: ReviewCleanup;
  // 지운 옛 속성 수(WD-1864) — skippedReason 은 다 정리하지 못한 까닭. 정리 의존성이 없으면 키가 없다.
  propertyCleanup?: { removed: number; skippedReason?: string };
}

// 정리를 건너뛰는 까닭(WD-1764) — 여럿이면 앞 단계 것 하나만 알린다. 모두 성공이면 undefined.
// 적재에 「실패를 무시하고 계속」하는 단계를 더할 때는 그 실패가 정리를 막아야 하는지 함께 본다(WD-1864) —
// 그 실패로 이번에 빠진 값·항목이 있으면, 정리가 문서에 그대로 있는 것을 없어진 것으로 보고 지운다.
function cleanupSkipReason(
  failedExtractions: number, linkFailures: number, lookupFailures: number, recordFailures: number, reconcileFailed?: boolean,
): string | undefined {
  if (failedExtractions > 0) return `문장 묶음 ${failedExtractions}개의 추출에 실패해 정리하지 않았습니다`;
  if (linkFailures > 0) return `동의어 판정 ${linkFailures}건에 실패해 정리하지 않았습니다`;
  if (lookupFailures > 0) return `검수 결정 조회 ${lookupFailures}건에 실패해 정리하지 않았습니다`;
  if (recordFailures > 0) return `검수 항목 등록 ${recordFailures}건에 실패해 정리하지 않았습니다`;
  if (reconcileFailed) return '적재 마무리에 실패해 정리하지 않았습니다';
  return undefined;
}

type Decision = 'approved' | 'rejected' | undefined;

// 검수 결정 조회 — 존치 쪽에 결정이 없을 때만 존치 노드로 옮겨 간 이름(없앤 이름·접힌 변형)의 결정을 본다(WD-1909): api 는 병합 때 결정의 key 를 옮기지 않는다.
// 그중 approved 가 하나라도 있으면 approved. rejected 는 언급이 모두 거절된 이름에서 나왔을 때만 따른다
// (onlyOriginals) — 존치 이름이나 결정 없는 이름으로도 나왔으면 그 표기는 거절된 적이 없으므로 검수에 올린다. 조회 실패는 결정 없음이다.
// 존치 쪽 조회가 실패하면 폴백하지 않는다 — 존치 쪽이 거절됐을 수 있는데 옛 승인으로 적재하면 안 되므로 보류·큐로 둔다.
async function decisionWithFallback(
  current: () => Promise<Decision>, originals: (() => Promise<Decision>)[], onlyOriginals: boolean,
): Promise<Decision> {
  const safe = async (lookup: () => Promise<Decision>): Promise<Decision> => {
    try { return await lookup(); } catch { return undefined; }
  };
  let own: Decision;
  try { own = await current(); } catch { return undefined; }
  if (own !== undefined) return own;
  const found = await Promise.all(originals.map(safe));
  if (found.includes('approved')) return 'approved';
  return onlyOriginals && found.length > 0 && found.every((d) => d === 'rejected') ? 'rejected' : undefined;
}

// 청크별 그래프의 항목에 출처 chunkId 를 붙여 하나로 모은다.
function stamped<T>(
  chunks: { chunkId: number; graph: ResolvedGraph }[], pick: (graph: ResolvedGraph) => T[],
): (T & { sourceChunkIds: number[] })[] {
  return chunks.flatMap(({ chunkId, graph }) => pick(graph).map((item) => ({ ...item, sourceChunkIds: [chunkId] })));
}

// canonical 엣지의 정체성 — 결정 폴백용 기록과 신뢰도 집계가 같은 문자열을 써야 서로 찾는다.
function edgeIdOf(subjectKey: string, relType: RelationType, objectKey: string): string {
  return `${subjectKey}|${relType}|${objectKey}`;
}

export async function ingestDataset(
  deps: IngestDeps, datasetId: number, ontology: Ontology, ontologyId: number,
): Promise<IngestSummary> {
  const chunks = await deps.listChunks(datasetId);
  const datasetChunkIds = chunks.map((c) => c.chunkId);

  // 1단계(수집): 청크별 추출→로컬 해소. confidence는 resolveExtraction이 엔티티에 실어 온다.
  const extracted: { chunkId: number; graph: ResolvedGraph; candidates: PropertyReviewCandidate[] }[] = [];
  let extractionFailures = 0;
  // 호출 실패·읽지 못한 응답인 묶음 수(WD-1764) — extractionFailures 는 뽑을 것이 없는 묶음도 센다.
  let failedExtractions = 0;
  // 이름이 너무 길어 건너뛴 것(WD-1726).
  const longNameSkips = createLongNameSkips();
  for (const chunk of chunks) {
    const extraction = await deps.extract(chunk.content);
    if (extraction.entities.length === 0 && extraction.relations.length === 0) extractionFailures += 1;
    if (extraction.failed) failedExtractions += 1;
    // 긴 이름은 전역 해소 전에 거른다(WD-1726) — 대표 이름 선정·임베딩·검수 큐에 끼지 않게.
    const graph = dropLongNames(resolveExtraction(extraction, ontology), longNameSkips);
    extracted.push({ chunkId: chunk.chunkId, graph, candidates: extraction.propertyReviewCandidates ?? [] });
  }
  warnLongNameSkips(longNameSkips, 'ingest');

  // 1.5단계(WD-1909): 합친 이름을 존치 노드로 돌린다. 추출이 오래 걸리므로 그사이 승인된 병합까지 보도록 추출이 끝난 뒤에 읽는다.
  // 읽기 실패는 그대로 던진다(표 투영과 같이) — 돌리지 않고 쓰면 합쳐 없앤 노드가 되살아난다.
  const merge: NamedMergeRedirects = (await deps.loadRedirects?.()) ?? { redirects: new Map(), names: new Map() };
  // 출처 chunkId 스탬프(confidence/속성은 그대로 유지) → 2단계 전역 해소까지 운반.
  const allEntities = stamped(extracted, (g) => g.entities);

  // 판정·등록 실패 수(WD-1764) — 하나라도 있으면 이번에 다시 올라오지 못한 항목이 있을 수 있어 정리하지 않는다.
  let linkFailures = 0;
  let recordFailures = 0;
  // 검수 결정 조회 실패 수(WD-1864) — 결정 없음으로 보고 계속하므로, 승인된 엔티티가 보류되거나 승인된 동의어가 안 합쳐졌을 수 있다.
  // 관계 결정 조회는 세지 않는다 — 관계만 빠질 뿐 속성값과 그 출처는 그대로이고, 적재는 관계를 지우지 않는다.
  let lookupFailures = 0;
  // 동의어·엔티티 결정 조회는 이것으로 감싼다 — 세고 나서 다시 던진다. 결정 없음으로 삼키는 것은 부르는 쪽(semantic-resolver·
  // redirectCanonicalMap·decisionWithFallback)이 맡으므로, 존치 이름과 없앤 이름 어느 쪽의 조회가 실패해도 여기서 세어진다.
  const countedLookup = <A extends unknown[]>(lookup: ((...args: A) => Promise<Decision>) | undefined) =>
    lookup && (async (...args: A): Promise<Decision> => {
      try {
        return await lookup.apply(deps, args);
      } catch (err) {
        lookupFailures += 1;
        throw err;
      }
    });
  const lookupDecision = countedLookup(deps.lookupDecision);
  const lookupEntityDecision = countedLookup(deps.lookupEntityDecision);
  const link: LinkFn | undefined = deps.link && (async (a, b, type) => {
    const verdict = await deps.link!(a, b, type);
    if (verdict.failed) linkFailures += 1;
    return verdict;
  });
  // 검수 등록은 모두 이것으로 감싼다 — 세고 나서 다시 던져, 무시하고 계속하는 것과 경고 로그는 부르는 쪽이 맡는다.
  const counted = <A extends unknown[]>(record: ((...args: A) => Promise<void>) | undefined) =>
    record && (async (...args: A): Promise<void> => {
      try {
        await record.apply(deps, args);
      } catch (err) {
        recordFailures += 1;
        throw err;
      }
    });
  const recordPending = counted(deps.recordPending);
  const recordPropertyReview = counted(deps.recordPropertyReview);
  const recordPendingEntity = counted(deps.recordPendingEntity);
  const recordPendingRelation = counted(deps.recordPendingRelation);

  // 2단계(전역 해소): 추출 표기 그대로 묶은 뒤 존치 노드로 돌린다(WD-1909).
  const synonym = redirectSynonymFns(merge, ontology, { link, lookupDecision, recordPending });
  const clusterInput = [...allEntities, ...keptNameSeeds(allEntities, merge)];
  const resolvedMap = await buildCanonicalMap(
    clusterInput, deps.embed, ontology, undefined,
    synonym.link, synonym.lookupDecision, synonym.recordPending, datasetId,
  );
  const redirected = await redirectCanonicalMap(
    resolvedMap, clusterInput, merge,
    async (keptName, variant, type) => {
      try { return await synonym.lookupDecision(keptName, variant, type) === 'rejected'; } catch { return false; }
    },
  );
  const { canonicalMap, finalKeyOf, foldedInto } = redirected;
  const perChunk = extracted.map((c) => ({ ...c, graph: prepareForRedirect(c.graph, merge, redirected) }));
  await synonym.flush(redirected);

  // 검수 결정 폴백용 — 존치 노드로 옮겨 간 언급(없앤 이름과 접힌 변형)만 (최종 key·간선 → 원래 이름·양 끝 key) 를 기억하고,
  // 제 표기 그대로인 언급이 있었는지도 센다.
  const originalNames = new Map<string, Set<string>>();
  const currentKeys = new Set<string>();
  const originalEdges = new Map<string, [string, string][]>();
  const currentEdges = new Set<string>();
  for (const { graph } of extracted) {
    for (const e of graph.entities) {
      const finalKey = finalKeyOf(e.key);
      if (foldedInto(e.key)) originalNames.set(finalKey, (originalNames.get(finalKey) ?? new Set()).add(e.name));
      else currentKeys.add(finalKey);
    }
    for (const r of graph.relations) {
      const subjectKey = finalKeyOf(r.subjectKey);
      const objectKey = finalKeyOf(r.objectKey);
      const edgeId = edgeIdOf(subjectKey, r.type, objectKey);
      if (!foldedInto(r.subjectKey) && !foldedInto(r.objectKey)) {
        currentEdges.add(edgeId);
        continue;
      }
      // 옮겨지지 않은 끝은 예전 적재가 결정을 남긴 최종(클러스터 뒤) key 를 쓴다.
      const pair: [string, string] = [
        foldedInto(r.subjectKey) ? r.subjectKey : subjectKey, foldedInto(r.objectKey) ? r.objectKey : objectKey,
      ];
      const pairs = originalEdges.get(edgeId) ?? [];
      if (!pairs.some(([s, o]) => s === pair[0] && o === pair[1])) originalEdges.set(edgeId, [...pairs, pair]);
    }
  }

  // 집계는 돌려 쓴 청크 그래프에서 모은다 — 병합으로 자기 참조가 되는 관계가 빠지고, 존치 쪽 속성이 뒤에 와 이긴다.
  const preparedEntities = stamped(perChunk, (g) => g.entities);
  const preparedRelations = stamped(perChunk, (g) => g.relations);

  // 2.5단계(신뢰도 집계): 필터는 canonical 해소 "이후" 집계 엔티티 기준(어드바이저).
  // 저신뢰 mention이 고신뢰 클러스터에 병합되면 corroboration으로 flag 자동 해제(confidence=max),
  // 보류 엔티티 key = 최종 canonical key(키 드리프트 없음 → payload key가 승인 적재 key와 동일).
  const aggregated = new Map<string, AggregatedEntity>();
  for (const e of preparedEntities) {
    const canon = canonicalMap.get(e.key) ?? e;
    const conf = e.confidence ?? 1; // 미신고 = 고신뢰(1) → 하위호환(보류 없음).
    const prev = aggregated.get(canon.key);
    if (!prev) {
      aggregated.set(canon.key, {
        key: canon.key, type: canon.type, name: canon.name,
        confidence: conf, reason: e.reason,
        properties: { ...(e.properties ?? {}) },
        sourceChunkIds: [...(e.sourceChunkIds ?? [])],
      });
    } else {
      if (conf > prev.confidence) { prev.confidence = conf; prev.reason = e.reason ?? prev.reason; }
      prev.properties = { ...prev.properties, ...(e.properties ?? {}) };
      prev.sourceChunkIds = [...new Set([...prev.sourceChunkIds, ...(e.sourceChunkIds ?? [])])];
    }
  }

  // 보류 판정: confidence<임계값이면서 lookup이 approved가 아닌 키. none만 큐 등록 대상.
  const withheldKeys = new Set<string>();
  const queueKeys = new Set<string>();
  for (const agg of aggregated.values()) {
    if (agg.confidence >= CONFIDENCE_THRESHOLD) continue; // 고신뢰 — 정상 적재.
    // 조회 실패 → none 취급(보류+큐). 존치 이름이든 옛 이름이든 실패는 세어져 정리를 막는다(WD-1864).
    const lookup = lookupEntityDecision;
    const decision = lookup && await decisionWithFallback(
      () => lookup(agg.type, agg.name),
      [...(originalNames.get(agg.key) ?? [])].map((name) => () => lookup(agg.type, name)),
      !currentKeys.has(agg.key),
    );
    if (decision === 'approved') continue; // 승인됨 — 정상 적재(보류 안 함).
    withheldKeys.add(agg.key);
    if (decision === undefined) queueKeys.add(agg.key); // rejected는 보류하되 큐 등록 안 함(조용히).
  }

  // 2.6단계(관계 신뢰도 집계): allRelations를 canonical 엣지 정체성 기준 max 집계(엔티티 패스와 동일 구조).
  // 엔드포인트 키/이름은 canonicalMap에서 취득(remap 후 최종 엣지 = 승인 적재 엣지와 동일).
  const aggregatedRel = new Map<string, AggregatedRelation>();
  for (const r of preparedRelations) {
    const cs = canonicalMap.get(r.subjectKey);
    const co = canonicalMap.get(r.objectKey);
    const subjectKey = cs?.key ?? r.subjectKey;
    const objectKey = co?.key ?? r.objectKey;
    const edgeId = edgeIdOf(subjectKey, r.type, objectKey);
    const conf = r.confidence ?? 1; // 미신고 = 고신뢰(1) → 하위호환.
    const prev = aggregatedRel.get(edgeId);
    if (!prev) {
      aggregatedRel.set(edgeId, {
        subjectKey, relType: r.type, objectKey,
        subjectName: cs?.name ?? r.subjectKey, objectName: co?.name ?? r.objectKey,
        confidence: conf, reason: r.reason, sourceChunkIds: [...r.sourceChunkIds],
        ...(r.relationId !== undefined ? { relationId: r.relationId } : {}),
      });
    } else {
      if (conf > prev.confidence) { prev.confidence = conf; prev.reason = r.reason ?? prev.reason; }
      prev.sourceChunkIds = [...new Set([...prev.sourceChunkIds, ...r.sourceChunkIds])];
    }
  }

  // 관계 보류 판정: confidence<임계값 + 양 끝점이 엔티티-보류가 아닐 것(끝점 우선). none만 큐.
  const relWithheldEdges = new Set<string>();
  const relQueueEdges = new Set<string>();
  for (const [edgeId, agg] of aggregatedRel) {
    if (agg.confidence >= CONFIDENCE_THRESHOLD) continue; // 고신뢰 — 정상 적재.
    // 끝점 우선: 끝점 엔티티가 슬라이스1로 보류된 관계는 여기서 다루지 않음(엔티티 승인 시 함께 적재).
    if (withheldKeys.has(agg.subjectKey) || withheldKeys.has(agg.objectKey)) continue;
    const lookup = deps.lookupRelationDecision;
    const decision = lookup && await decisionWithFallback(
      () => lookup.call(deps, agg.subjectKey, agg.relType, agg.objectKey),
      (originalEdges.get(edgeId) ?? []).map(([s, o]) => () => lookup.call(deps, s, agg.relType, o)),
      !currentEdges.has(edgeId),
    );
    if (decision === 'approved') continue; // 승인됨 — 정상 적재.
    relWithheldEdges.add(edgeId);
    if (decision === undefined) relQueueEdges.add(edgeId);
  }

  // 3단계(적재): canonical 재작성 후 보류 엔티티/관계를 제외하고 Neo4j에 멱등 적재.
  // withheldKeys가 비면 필터는 no-op → 기존과 그래프-동일(판별 불변식).
  const distinctEntityKeys = new Set<string>();
  // 이번 실행이 쓴 간선(WD-1672) — 마무리 맞추기가 지금 온톨로지에 맞출 대상. 키 `subject|type|object` 로 중복을 없앤다.
  const writtenEdges = new Map<string, WrittenEdge>();
  // 큐 등록 엔티티의 incident 관계 수집(canonical-remap 뒤, 엔티티별 dedup).
  type PendingRel = { relType: RelationType; direction: 'out' | 'in'; otherKey: string; relationId?: number };
  const relByKey = new Map<string, PendingRel[]>();
  const relSeen = new Map<string, Set<string>>();
  const addRel = (k: string, rel: PendingRel) => {
    const seen = relSeen.get(k) ?? new Set<string>();
    const sig = `${rel.direction}|${rel.relType}|${rel.otherKey}`;
    if (seen.has(sig)) return;
    seen.add(sig); relSeen.set(k, seen);
    const arr = relByKey.get(k) ?? []; arr.push(rel); relByKey.set(k, arr);
  };

  // 읽지 못해 검수에 올린 속성(WD-1864) — 모든 묶음을 쓴 뒤 옛 값을 지울 대상이다.
  const unreadProperties: UnreadProperty[] = [];

  try {
    for (const { chunkId, graph, candidates } of perChunk) {
      const remapped = applyCanonicalMap(graph, canonicalMap);
      const filtered: ResolvedGraph = {
        entities: remapped.entities.filter((e) => !withheldKeys.has(e.key)),
        relations: remapped.relations.filter((r) =>
          !withheldKeys.has(r.subjectKey) && !withheldKeys.has(r.objectKey)
          && !relWithheldEdges.has(edgeIdOf(r.subjectKey, r.type, r.objectKey))),
      };
      // key 는 load 전에 모은다 — load 가 도중에 실패해도 그 청크에서 일부 쓴 노드까지 아래 맞추기 대상에 넣는다.
      for (const e of filtered.entities) distinctEntityKeys.add(e.key);
      // 간선도 같은 이유로 load 전에 모은다. 보류로 걸러진 간선은 filtered 에 없어 쓰이지 않았으니 맞출 대상도 아니다.
      for (const r of filtered.relations) collectWrittenEdge(writtenEdges, r);
      // 출처에는 이 데이터셋의 지금 묶음 전체를 함께 넘긴다 — 기록 없는 옛 값이 이 데이터셋에서만 왔는지 판단한다(WD-1864).
      await deps.load(filtered, { datasetId, chunkId, datasetChunkIds }, ontology.schemaVersion, ontologyId);

      // 큐 등록 엔티티가 끌린 관계 수집(상대가 보류든 아니든 — 승인 시 끝점 존재하면 MERGE).
      for (const r of remapped.relations) {
        // 'out' 이면 대기 엔티티가 주어, 'in' 이면 목적어 — 어느 쪽이든 (주어 key, 목적어 key) 순서는 같다.
        // relationId 는 resolveExtraction 이 싣고 applyCanonicalMap 이 보존한 값을 그대로 쓴다 — 승인 때 api 가 id 로 지금 정의를 대조한다.
        const idPart = r.relationId !== undefined ? { relationId: r.relationId } : {};
        if (queueKeys.has(r.subjectKey)) addRel(r.subjectKey, { relType: r.type, direction: 'out', otherKey: r.objectKey, ...idPart });
        if (queueKeys.has(r.objectKey)) addRel(r.objectKey, { relType: r.type, direction: 'in', otherKey: r.subjectKey, ...idPart });
      }

      // 정규화 실패 속성 검수(기존 동작 유지 — 보류 엔티티라도 그대로 등록, 승인 전엔 노드 없어 no-op 될 뿐).
      if (recordPropertyReview) {
        // 같은 묶음이 같은 노드(표기가 달라도 합쳐진 뒤 같으면)의 그 속성을 읽었으면 옛 값을 지우지 않는다(WD-1864).
        // 다른 노드가 읽어 적재했으면 그 값을 함께 넘긴다 — 지우기 전에 검수에서 두 노드를 합쳤을 수 있다. 보류한 노드의 값은 그래프에 없다.
        const readsOf = (propertyName: string, entities: ResolvedGraph['entities']) => entities.flatMap(
          ({ key, properties = {} }) => (Object.hasOwn(properties, propertyName) ? [{ entityKey: key, value: properties[propertyName] }] : []),
        );
        for (const c of candidates) {
          const localKey = entityKey(entityTypeId(ontology, c.entityType), c.entityName);
          // 긴 이름으로 건너뛴 엔티티는 노드가 없으므로 속성 검수도 등록하지 않는다(WD-1726).
          if (longNameSkips.entityKeys.has(localKey)) continue;
          const finalKey = finalKeyOf(localKey);
          try {
            // entityKey 는 canonical 최종 key 그대로, entityName 은 추출 당시 원래 표기(c.entityName)를 별도로 전달한다.
            await recordPropertyReview(datasetId, chunkId, finalKey, c.entityType, c.propertyName, c.dataType, c.rawText, c.entityName, c.unit, c.propertyId);
            // 등록에 성공한 것만 — 검수에 올리지 못한 값은 사람이 되살릴 길이 없어 남긴다(WD-1864).
            if (!readsOf(c.propertyName, remapped.entities).some((r) => r.entityKey === finalKey)) {
              const readers = readsOf(c.propertyName, filtered.entities);
              unreadProperties.push({
                entityKey: finalKey, propertyName: c.propertyName, chunkId, dataType: c.dataType,
                ...(readers.length > 0 ? { readers } : {}),
              });
            }
          } catch (err) {
            console.warn('[ingest] 속성 검수 등록 실패(무시하고 계속):', err);
          }
        }
      }
    }
  } catch (err) {
    // 쓰기가 중간에 실패해도 이미 쓴 노드는 남는다(WD-1657) — 그사이 지운·이름 바뀐 타입에 맞춘 뒤 원래 오류를 던진다.
    await reconcileAfterWrite(deps.reconcile, distinctEntityKeys, writtenEdges.values(), ontology.schemaVersion, 'ingest');
    throw err;
  }

  // 4단계(큐 등록): 보류-신규 엔티티를 관계와 함께 검수 큐에 등록(best-effort).
  if (recordPendingEntity) {
    for (const key of queueKeys) {
      const agg = aggregated.get(key)!;
      // 등록 시점 타입 정의에서 속성 이름별 id 를 찾는다(WD-1922).
      const propertyIds = Object.fromEntries(Object.keys(agg.properties).flatMap((name) => {
        const id = findPropertyId(ontology, key, name);
        return id === undefined ? [] : [[name, id]];
      }));
      try {
        await recordPendingEntity({
          datasetId, entityType: agg.type, entityTypeId: entityTypeId(ontology, agg.type), name: agg.name,
          ...(Object.keys(agg.properties).length > 0 ? { properties: agg.properties } : {}),
          ...(Object.keys(propertyIds).length > 0 ? { propertyIds } : {}),
          sourceChunkIds: agg.sourceChunkIds,
          confidence: agg.confidence, reason: agg.reason,
          relations: relByKey.get(key) ?? [],
        });
      } catch (err) {
        console.warn('[ingest] 엔티티 검수 등록 실패(무시하고 계속):', err);
      }
    }
  }

  // 4.5단계(관계 큐 등록): 보류-신규 저신뢰 관계를 검수 큐에 등록(best-effort).
  if (recordPendingRelation) {
    for (const edgeId of relQueueEdges) {
      const agg = aggregatedRel.get(edgeId)!;
      try {
        await recordPendingRelation({
          datasetId, subjectKey: agg.subjectKey, relType: agg.relType, objectKey: agg.objectKey,
          subjectName: agg.subjectName, objectName: agg.objectName,
          sourceChunkIds: agg.sourceChunkIds, confidence: agg.confidence, reason: agg.reason,
          ...(agg.relationId !== undefined ? { relationId: agg.relationId } : {}),
        });
      } catch (err) {
        console.warn('[ingest] 관계 검수 등록 실패(무시하고 계속):', err);
      }
    }
  }

  // 5단계(마무리 맞추기, WD-1657): 모든 쓰기가 끝난 뒤 온톨로지를 다시 읽어, 적재 도중 타입이 지워지거나
  // 이름이 바뀌었으면 이번에 적재한 노드·간선(보류 제외)을 맞춘다. 실패해도 적재 결과는 그대로 돌려준다.
  const reconciled = await reconcileAfterWrite(deps.reconcile, distinctEntityKeys, writtenEdges.values(), ontology.schemaVersion, 'ingest');

  // 5.5단계(읽지 못한 값, WD-1864): 모든 묶음의 값과 출처를 쓴 뒤 한 번 — 다른 묶음이 말한 값은 남는다.
  // 다른 묶음의 추출이 실패한 회차에도 한다. 정리는 부가 작업이라 실패해도 적재 결과는 그대로 돌려준다.
  let removedProperties = 0;
  let propertyCleanupFailed = false;
  const prune = async (run: () => Promise<number>) => {
    try {
      removedProperties += await run();
    } catch (err) {
      console.warn('[ingest] 옛 속성값 정리 실패(무시하고 계속):', err);
      // 나눠 커밋하므로 실패하기 전에 지운 것은 되돌아가지 않는다 — 지운 수에 넣는다.
      if (err instanceof PropertyPruneError) removedProperties += err.removed;
      propertyCleanupFailed = true;
    }
  };
  const propertyCleanup = deps.propertyCleanup;
  if (propertyCleanup) await prune(() => propertyCleanup.removeUnread(unreadProperties));

  // 6단계(정리, WD-1764): 다시 올라올 항목이 모두 등록된 뒤에만, 근거가 사라진 옛 대기 항목을 지운다.
  let reviewCleanup: ReviewCleanup | undefined;
  if (deps.cleanupLostEvidence) {
    const skippedReason = cleanupSkipReason(failedExtractions, linkFailures, lookupFailures, recordFailures, reconciled.failed);
    if (skippedReason) {
      reviewCleanup = { removed: 0, skippedReason };
    } else {
      try {
        reviewCleanup = await deps.cleanupLostEvidence(datasetId, datasetChunkIds);
      } catch (err) {
        // 정리는 부가 작업이라 적재 결과는 그대로 돌려준다.
        console.warn('[ingest] 근거가 사라진 검수 항목 정리 실패(무시하고 계속):', err);
        reviewCleanup = { removed: 0, skippedReason: '정리 요청에 실패했습니다' };
      }
    }
  }

  // 7단계(빠진 값, WD-1864): 검수 항목 정리가 까닭 없이 끝난 회차에만 — 그래야 지금 묶음 목록을 믿고 지울 수 있다.
  // 검수 항목 정리 의존성이 없으면 확인할 수 없으므로 지우지 않는다.
  if (propertyCleanup && reviewCleanup && !reviewCleanup.skippedReason) {
    await prune(() => propertyCleanup.removeVanished(datasetChunkIds));
  }
  const propertySkippedReason = propertyCleanupFailed ? '속성 정리에 실패했습니다' : reviewCleanup?.skippedReason;

  return {
    datasetId, chunks: chunks.length,
    entities: distinctEntityKeys.size, relations: writtenEdges.size,
    ...(extractionFailures > 0 ? { extractionFailures } : {}),
    ...skippedLongNamesPart(longNameSkips),
    reconciled,
    ...(reviewCleanup ? { reviewCleanup } : {}),
    ...(propertyCleanup ? {
      propertyCleanup: {
        removed: removedProperties,
        ...(propertySkippedReason ? { skippedReason: propertySkippedReason } : {}),
      },
    } : {}),
  };
}
