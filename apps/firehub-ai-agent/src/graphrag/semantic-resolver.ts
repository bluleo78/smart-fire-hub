// 임베딩 기반 시맨틱 엔티티 해소 — resolver.ts의 정확 문자열 병합을 보완한다.
// 같은 EntityType 내에서 표기가 달라도 의미가 같은 엔티티(예: "스프링클러" vs "스프링클러 설비")를
// 코사인 유사도로 클러스터링해 하나의 canonical 엔티티로 합친다.
// 코사인이 임계값 미달이지만 완전히 무관하지도 않은 근접쌍(0.5~0.78)은 옵션으로 주입된 LinkFn(LLM)에게
// 재판단시켜, 표기 변형을 넘어선 의미적 동의어(semantic-link.ts 참고)를 추가로 병합한다.
import { EntityType, Ontology, entityResolutionPolicy, entityTypeId } from './ontology.js';
import { entityKey, ResolvedEntity, ResolvedGraph } from './resolver.js';
import { cosineSimilarity } from './embedding.js';
import { LinkFn } from './semantic-link.js';

// 근접쌍 기존 결정 조회 — approved면 union, rejected면 스킵(둘 다 LLM 미호출). 결정 없으면(undefined) 기존처럼 LLM 호출.
// 조회 자체가 실패(네트워크 등)해도 undefined로 취급해 LLM 호출로 폴백한다(clusterNames 내부에서 try/catch).
export type LookupFn = (nameA: string, nameB: string, entityType: EntityType) => Promise<'approved' | 'rejected' | undefined>;
// LLM이 "같다"고 판정한 근접쌍을 검수 대기열에 등록한다. 실패해도 ingest를 막지 않는다(clusterNames 내부에서 try/catch).
// datasetId/sourceChunkIds는 원문 근거 표시용 — 없으면(구 경로) 근거 없이 등록된다.
export type RecordFn = (nameA: string, nameB: string, entityType: EntityType, similarity: number, rationale: string, datasetId?: number, sourceChunkIds?: number[]) => Promise<void>;

// bge-m3 실측 검증값: 변형 표기(동의어) ≥0.78, 서로 다른 엔티티는 ≤0.755로 명확히 분리됨.
// ⚠️ 임베딩 provider가 바뀌면(예: OLLAMA→OPENAI) 이 값을 재측정해야 한다 — 아래 NEAR_MISS_LOW도 동일.
export const MERGE_THRESHOLD = 0.78;

// 근접쌍 재판단 하한선 — 이 미만은 LLM에게도 묻지 않고 확정적으로 별개 처리한다(비용 통제,
// 명백히 무관한 쌍 배제). A1 평가 하네스에서 실측된 "전기적 요인"↔"분전반의 누전"(코사인 0.42)처럼
// 이 하한보다 낮은 딥 변형은 이번 슬라이스로도 잡히지 않는다(알려진 한계).
const NEAR_MISS_LOW = 0.5;

// 텍스트 배열 → 벡터 배열. 실제 구현(graphrag-tools.ts)은 apiClient.embed(firehub-api 활성 provider에 위임)를
// 주입하고, 테스트에서는 결정적 mock을 주입해 외부 의존 없이 검증한다.
export interface EmbedFn { (texts: string[]): Promise<number[][]>; }

// 이름들 사이에서 union-find로 유사도 클러스터를 찾는다.
// link가 주입되면 코사인이 [NEAR_MISS_LOW, threshold) 구간인 쌍만 근접쌍 처리 대상이 된다.
// HITL: lookupDecision으로 기존 결정을 먼저 확인 → approved만 union, rejected는 스킵.
// 결정이 없으면 link(LLM)를 호출하되, same=true여도 union하지 않고 recordPending으로 대기열에만 등록한다
// (사람 승인 전까지 그래프 반영 보류 — 병합 오류가 병합 누락보다 위험하다는 판단).
async function clusterNames(
  names: string[],
  vectors: number[][],
  threshold: number,
  entityType: EntityType,
  link?: LinkFn,
  lookupDecision?: LookupFn,
  recordPending?: RecordFn,
  chunkIdsByIndex?: number[][], // names[]와 인덱스 정렬된 각 이름의 출처 chunkId(키 드리프트 방지).
  datasetId?: number,
): Promise<string[][]> {
  const parent = names.map((_, i) => i);
  function find(i: number): number {
    if (parent[i] !== i) parent[i] = find(parent[i]);
    return parent[i];
  }
  function union(i: number, j: number): void {
    const ri = find(i), rj = find(j);
    if (ri !== rj) parent[ri] = rj;
  }
  for (let i = 0; i < names.length; i += 1) {
    for (let j = i + 1; j < names.length; j += 1) {
      const sim = cosineSimilarity(vectors[i], vectors[j]);
      if (sim >= threshold) {
        union(i, j);
      } else if (link && sim >= NEAR_MISS_LOW && find(i) !== find(j)) {
        let decision: 'approved' | 'rejected' | undefined;
        if (lookupDecision) {
          try {
            decision = await lookupDecision(names[i], names[j], entityType);
          } catch {
            decision = undefined; // 조회 실패 → LLM 호출로 폴백.
          }
        }
        if (decision === 'approved') {
          union(i, j);
        } else if (decision === 'rejected') {
          // 스킵 — LLM 미호출, union 안 함.
        } else {
          const verdict = await link(names[i], names[j], entityType);
          if (verdict.same && recordPending) {
            try {
              // 두 이름의 출처 청크 합집합(dedup) — 인덱스 정렬된 chunkIdsByIndex에서만 취득(이름 재조회 없음).
              const sourceChunkIds = [...new Set([...(chunkIdsByIndex?.[i] ?? []), ...(chunkIdsByIndex?.[j] ?? [])])];
              await recordPending(names[i], names[j], entityType, sim, verdict.rationale, datasetId, sourceChunkIds);
            } catch (err) {
              console.warn('[semantic-resolver] 근접쌍 대기열 등록 실패(무시하고 계속):', err);
            }
          }
          // verdict.same이어도 union하지 않는다 — 사람 승인 전까지 병합 보류(HITL).
        }
      }
    }
  }
  const groups = new Map<number, string[]>();
  for (let i = 0; i < names.length; i += 1) {
    const root = find(i);
    const arr = groups.get(root) ?? [];
    arr.push(names[i]);
    groups.set(root, arr);
  }
  return [...groups.values()];
}

// 클러스터 내 canonical 이름 선택: 가장 긴 이름 우선, 길이가 같으면 사전순으로 가장 앞선 것.
// synonym-merge.ts의 HITL 승인 병합 keeper 선정도 이 규칙을 그대로 재사용한다(규칙 불일치 시 승인 병합이 재적재 때 되돌아감).
export function pickCanonicalName(names: string[]): string {
  return [...names].sort((a, b) => (b.length - a.length) || a.localeCompare(b))[0];
}

// 입력 엔티티 전체를 EntityType별로 그룹핑 후 임베딩 클러스터링하여,
// 모든 입력 엔티티 key → 해당 클러스터의 canonical ResolvedEntity로 매핑하는 테이블을 만든다.
export async function buildCanonicalMap(
  entities: ResolvedEntity[],
  embed: EmbedFn,
  ontology: Ontology,
  threshold: number = MERGE_THRESHOLD,
  link?: LinkFn,
  lookupDecision?: LookupFn,
  recordPending?: RecordFn,
  datasetId?: number,
): Promise<Map<string, ResolvedEntity>> {
  // key 기준 dedupe(같은 엔티티가 여러 청크에서 중복 등장 가능) — 이때 sourceChunkIds는 합집합으로 보존한다.
  const distinct = new Map<string, ResolvedEntity>();
  for (const e of entities) {
    const existing = distinct.get(e.key);
    if (!existing) {
      distinct.set(e.key, { ...e, sourceChunkIds: [...(e.sourceChunkIds ?? [])] });
    } else if (e.sourceChunkIds?.length) {
      existing.sourceChunkIds = [...new Set([...(existing.sourceChunkIds ?? []), ...e.sourceChunkIds])];
    }
  }

  // 타입별로 그룹핑.
  const byType = new Map<EntityType, ResolvedEntity[]>();
  for (const e of distinct.values()) {
    const arr = byType.get(e.type) ?? [];
    arr.push(e);
    byType.set(e.type, arr);
  }

  const result = new Map<string, ResolvedEntity>();
  for (const [type, list] of byType) {
    // 'exact' 정책 타입(Incident/Damage 등 수치·고유 엔티티)은 임베딩 클러스터링을 건너뛰고
    // 각 엔티티를 그대로 자기 자신에 매핑한다 — 표기가 비슷해도 값이 다르면 병합 금지.
    if (entityResolutionPolicy(ontology, type) === 'exact') {
      for (const e of list) result.set(e.key, e);
      continue;
    }

    const names = list.map((e) => e.name);
    // names[]와 인덱스 정렬된 출처 chunkId 배열 — recordPending 근거로 clusterNames까지 그대로 운반.
    const chunkIdsByIndex = list.map((e) => e.sourceChunkIds ?? []);
    const vectors = await embed(names);
    const clusters = await clusterNames(names, vectors, threshold, type, link, lookupDecision, recordPending, chunkIdsByIndex, datasetId);

    for (const clusterNames_ of clusters) {
      const canonicalName = pickCanonicalName(clusterNames_);
      const canonical: ResolvedEntity =
        { key: entityKey(entityTypeId(ontology, type), canonicalName), type, name: canonicalName };
      for (const name of clusterNames_) {
        // 같은 이름을 가진 모든 원본 엔티티(중복 name)를 canonical로 매핑.
        for (const e of list) if (e.name === name) result.set(e.key, canonical);
      }
    }
  }
  return result;
}

// ResolvedGraph의 엔티티/관계를 canonical map으로 재작성한다(순수 함수, 부수효과 없음).
// map에 없는 키는 원본 그대로 통과시킨다.
// 엔티티의 정체(key·type·name)는 canonical 것을, 속성은 이 그래프(묶음 하나)의 언급에서만 가져온다(WD-1864·WD-1909) —
// canonical 의 속성을 쓰면 말하지 않은 묶음이 그 값의 출처로 적히고, 이 묶음이 말한 값은 빠진다.
// 같은 canonical 로 모인 언급의 속성은 합치고 겹치면 뒤 값이 이긴다 — ingest-redirects 의 prepareForRedirect 가 이 순서에 기댄다.
export function applyCanonicalMap(graph: ResolvedGraph, map: Map<string, ResolvedEntity>): ResolvedGraph {
  const entityByKey = new Map<string, ResolvedEntity>();
  for (const e of graph.entities) {
    const { properties: _canonicalProperties, ...canonical } = map.get(e.key) ?? e;
    const prev = entityByKey.get(canonical.key)?.properties;
    const properties = prev || e.properties ? { ...prev, ...e.properties } : undefined;
    entityByKey.set(canonical.key, properties ? { ...canonical, properties } : canonical);
  }

  const relSeen = new Set<string>();
  const relations: ResolvedGraph['relations'] = [];
  for (const r of graph.relations) {
    const subjectKey = map.get(r.subjectKey)?.key ?? r.subjectKey;
    const objectKey = map.get(r.objectKey)?.key ?? r.objectKey;
    const dedup = `${subjectKey}|${r.type}|${objectKey}`;
    if (relSeen.has(dedup)) continue;
    relSeen.add(dedup);
    // relationId(WD-1672)는 재작성해도 유지한다 — 안 그러면 문서 적재 경로(ingest)가 간선에 relationId 를 못 쓴다.
    // dedup 키(주어·관계·목적어)가 같으면 relationId 도 같아 첫 항목 것을 써도 무방하다.
    relations.push({ subjectKey, type: r.type, objectKey, ...(r.relationId !== undefined ? { relationId: r.relationId } : {}) });
  }

  return { entities: [...entityByKey.values()], relations };
}
