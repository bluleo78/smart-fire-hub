// 검수 항목의 그래프 대상이 아직 있는지 일괄 확인한다(WD-1695).
// 승인 때 비로소 409 로 알게 되던 「대상 노드 없음·타입 삭제」를 목록에서 미리 보이려는 읽기 전용 확인이다.
import { getSession } from './neo4j-client.js';
import { Ontology, isEntityType, entityTypeId } from './ontology.js';
import { checkEndpointTriple } from './endpoint-triple.js';
import { entityKey } from './resolver.js';
import { alreadyMerged, loadMergeRedirects, redirectKey, type MergeRedirects } from './merge-redirects.js';
import { VerifiedOntologyId, ontologyIdParam } from './verified-ontology-id.js';
import { OntologyNotBoundError } from './ontology-source.js';

/** 이름으로 대상을 가리키는 항목 한 쪽(타입 문자열 + 이름). */
export interface TypedName { entityType: string; name: string; }

/** 조합을 판정할 관계(양 끝점 노드 키 + 관계 타입). */
export interface TargetRelation { subjectKey: string; relType: string; objectKey: string; }

/** 확인 요청 한 건. ref 는 호출자가 결과를 되찾는 표식이다. */
export interface TargetCheckItem { ref: string; datasetId: number; keys?: string[]; typedNames?: TypedName[]; relation?: TargetRelation; }

/**
 * 확인 결과 — 그래프에 없는 키, 없는 이름, 온톨로지에서 삭제된 타입.
 * collapsedKeys 는 keys 의 서로 다른 key 가 병합으로 한 노드에 모였을 때만 있는 칸이다(WD-1913).
 * disallowedRelation 은 온톨로지가 관계 조합을 허용하지 않을 때만 있는 칸이다
 * (끝점 타입의 지금 이름, 지운 타입이면 노드에 저장된 이름).
 */
export interface TargetCheckResult {
  ref: string; missingKeys: string[]; missingNames: string[]; missingTypes: string[];
  disallowedRelation?: { subjectType: string; objectType: string };
  collapsedKeys?: true;
}

// 병합 표를 기다리는 시간(ms). api 는 확인 전체를 5초만 기다린다 — 노드가 많은 온톨로지에서 이 읽기가 길어지면 같은 묶음의
// 다른 항목 판정까지 버려지므로, 앞의 노드 조회 몫을 남기고 먼저 포기한다(WD-1888).
const REDIRECTS_TIME_LIMIT_MS = 2_000;

export type DatasetOntologyResolver = (datasetId: number) => Promise<{ ontology: Ontology; ontologyId: VerifiedOntologyId }>;

interface Plan {
  item: TargetCheckItem;
  // 관계 조합 판정에 쓸, 이 항목 데이터셋의 온톨로지.
  ontology: Ontology;
  ontologyId: VerifiedOntologyId;
  // 확인할 노드 키 → 사용자에게 보일 이름(키 직접 지정이면 undefined). 같은 키는 한 번만 담는다.
  nodes: Map<string, string | undefined>;
  missingTypes: string[];
}

/**
 * 항목들의 대상 노드 존재를 확인한다.
 * - datasetId 별로 온톨로지를 한 번만 해소하고, 해소 실패(미연결 등 OntologyNotBoundError)한 항목은 결과에서 뺀다
 *   (판정 못 함 = 사유 없음, 다른 항목 판정은 계속).
 * - Cypher 는 온톨로지별로 한 번 — 같은 쪽에 서로 다른 데이터셋 항목이 섞여도 각자 자기 온톨로지로 본다.
 * - 온톨로지에 없는 타입은 missingTypes 로만 보고하고 그 이름의 노드 확인은 하지 않는다.
 * - nameA·nameB 가 정규화 후 같은 키면 노드 하나만 확인한다.
 * - 이름 두 개가 이미 한 노드로 합쳐졌으면 없는 이름으로 보고하지 않는다(WD-1888) — 다시 승인하면 성공한다.
 *   합쳐 없앤 이름이 다시 자기 노드로 생겼으면 남은 없는 이름을 보고한다.
 * - 없는 key(keys·관계 끝점)는 병합 기록의 존치 key 로 돌려 본다(WD-1913) — 승인이 존치 노드에 반영하므로 없는 key 가 아니다.
 *   돌린 노드도 없으면 돌리기 전 key 를 보고한다. 서로 다른 keys 가 한 노드로 모였으면 collapsedKeys 를 돌려준다.
 * - relation 이 있고 두 끝점 노드가 모두 있으면 승인과 같은 규칙으로 타입 조합을 판정한다(WD-1797).
 */
export async function checkTargets(items: TargetCheckItem[], resolve: DatasetOntologyResolver): Promise<TargetCheckResult[]> {
  const resolved = new Map<number, Promise<Awaited<ReturnType<DatasetOntologyResolver>> | null>>();
  const resolveOnce = (datasetId: number) => {
    let p = resolved.get(datasetId);
    if (!p) {
      // 해소 실패는 그 데이터셋 항목만 판정 없음으로 둔다 — 삭제됐거나(404) 볼 수 없는(403) 데이터셋 하나 때문에
      // 묶음 전체가 502 로 실패하면 다른 항목의 「처리 불가」 판정까지 사라진다. 미연결은 흔한 상태라 로그를 남기지 않는다.
      p = resolve(datasetId).catch((e) => {
        if (!(e instanceof OntologyNotBoundError)) {
          console.warn(`[graph] check-targets 데이터셋 ${datasetId} 온톨로지 해소 실패 — 그 항목 판정 생략: ${(e as Error)?.message ?? e}`);
        }
        return null;
      });
      resolved.set(datasetId, p);
    }
    return p;
  };

  // 서로 다른 데이터셋의 해소는 먼저 모두 시작해 함께 기다린다(순차 왕복 방지). 같은 id 는 resolveOnce 가 합친다.
  const resolvedItems = await Promise.all(items.map((item) => resolveOnce(item.datasetId)));

  const plans: Plan[] = [];
  for (const [i, item] of items.entries()) {
    const r = resolvedItems[i];
    if (!r) continue;
    const nodes = new Map<string, string | undefined>();
    for (const k of item.keys ?? []) if (!nodes.has(k)) nodes.set(k, undefined);
    const missingTypes: string[] = [];
    for (const t of item.typedNames ?? []) {
      if (!isEntityType(r.ontology, t.entityType)) {
        if (!missingTypes.includes(t.entityType)) missingTypes.push(t.entityType);
        continue;
      }
      const key = entityKey(entityTypeId(r.ontology, t.entityType), t.name);
      if (!nodes.has(key)) nodes.set(key, t.name);
    }
    plans.push({ item, ontology: r.ontology, ontologyId: r.ontologyId, nodes, missingTypes });
  }

  // 온톨로지별로 키를 모아 한 번에 조회한다.
  // 해소가 돌려준 VerifiedOntologyId 를 그대로 들고 다닌다 — 브랜드 타입은 ontology-source.ts 에서만 만든다(캐스팅 금지).
  const keysByOntology = new Map<number, { ontologyId: VerifiedOntologyId; keys: Set<string> }>();
  for (const p of plans) {
    const group = keysByOntology.get(p.ontologyId) ?? { ontologyId: p.ontologyId, keys: new Set<string>() };
    p.nodes.forEach((_, k) => group.keys.add(k));
    // 관계 끝점은 타입을 읽으려고 함께 조회할 뿐이다 — nodes 에 넣지 않아 missingKeys 보고 대상이 되지 않는다.
    if (p.item.relation) group.keys.add(p.item.relation.subjectKey).add(p.item.relation.objectKey);
    keysByOntology.set(p.ontologyId, group);
  }
  // 온톨로지별 「있는 노드 키 → 타입 스탬프(없으면 null)」.
  const existing = new Map<number, Map<string, string | null>>();
  // 병합 표는 없는 key·이름이 있을 때만, 온톨로지마다 한 번 읽는다. 못 읽거나 늦으면 없는 것으로 보고한다(WD-1888·WD-1913).
  const redirectsFor = new Map<number, MergeRedirects>();
  const session = getSession();
  try {
    for (const [id, { ontologyId, keys }] of keysByOntology) {
      existing.set(id, await findNodes(session, ontologyId, [...keys]));
    }

    // 표가 필요한 온톨로지는 함께 읽는다 — 차례로 기다리면 2초씩 쌓여 api 의 5초를 넘긴다(WD-1913).
    await Promise.all([...keysByOntology].map(async ([id, { ontologyId }]) => {
      const found = existing.get(id)!;
      const needed = plans.some((p) => p.ontologyId === id
        && (directKeys(p).some((k) => !found.has(k)) || needsMergedPair(p, found)));
      if (!needed) return;
      try {
        redirectsFor.set(id, await loadRedirectsInTime(ontologyId));
      } catch (e) {
        console.warn(`[graph] check-targets 온톨로지 ${id} 병합 표 읽기 실패: ${(e as Error)?.message ?? e}`);
      }
    }));

    // 없는 key 를 존치 key 로 돌려, 아직 조회하지 않은 것만 온톨로지마다 한 번 더 조회한다(WD-1913).
    for (const [id, { ontologyId, keys }] of keysByOntology) {
      const redirects = redirectsFor.get(id);
      if (!redirects) continue;
      const found = existing.get(id)!;
      const moved = new Set(
        plans.filter((p) => p.ontologyId === id).flatMap(directKeys)
          .filter((k) => !found.has(k))
          .map((k) => redirectKey(redirects, k))
          .filter((k) => !keys.has(k)),
      );
      for (const [key, type] of await findNodes(session, ontologyId, [...moved])) found.set(key, type);
    }
  } finally {
    await session.close();
  }

  return plans.map((p) => {
    const found = existing.get(p.ontologyId)!;
    const redirects: MergeRedirects = redirectsFor.get(p.ontologyId) ?? new Map();
    const missingKeys: string[] = [];
    const missingNames: string[] = [];
    for (const [key, name] of p.nodes) {
      if (name === undefined) {
        if (nodeKeyOf(found, redirects, key) === undefined) missingKeys.push(key);
      } else if (!found.has(key)) {
        missingNames.push(name);
      }
    }
    if (mergedPair(p, found, redirects)) missingNames.length = 0;
    const disallowedRelation = disallowedTypes(p, found, redirects);
    return {
      ref: p.item.ref, missingKeys, missingNames, missingTypes: p.missingTypes,
      ...(disallowedRelation && { disallowedRelation }),
      ...(keysCollapsed(p, found, redirects) && { collapsedKeys: true as const }),
    };
  });
}

// 주어진 key 가운데 그래프에 있는 것의 「key → 타입 스탬프」. 물을 key 가 없으면 조회하지 않는다.
async function findNodes(
  session: ReturnType<typeof getSession>, ontologyId: VerifiedOntologyId, keys: string[],
): Promise<Map<string, string | null>> {
  if (keys.length === 0) return new Map();
  const res = await session.run(
    'MATCH (n:Entity) WHERE n.key IN $keys AND n.ontologyId = $ontologyId RETURN n.key AS key, n.type AS type',
    { keys, ontologyId: ontologyIdParam(ontologyId) },
  );
  return new Map(res.records.map((r) => [r.get('key') as string, r.get('type') as string | null]));
}

// 항목이 key 로 직접 가리킨 노드(keys·관계 끝점). 이름으로 만든 key 는 이름 판정이 따로 본다.
function directKeys(p: Plan): string[] {
  const rel = p.item.relation;
  return [...(p.item.keys ?? []), ...(rel ? [rel.subjectKey, rel.objectKey] : [])];
}

// key 가 실제로 가리키는 노드 — 있으면 자신, 없으면 병합으로 옮겨 간 존치 노드, 그것도 없으면 undefined(WD-1913).
function nodeKeyOf(found: ReadonlyMap<string, unknown>, redirects: MergeRedirects, key: string): string | undefined {
  if (found.has(key)) return key;
  const kept = redirectKey(redirects, key);
  return found.has(kept) ? kept : undefined;
}

// keys 의 서로 다른 key 가 한 노드에 모였는가(WD-1913). 노드가 없는 key 는 missingKeys 가 알리므로 세지 않는다.
function keysCollapsed(p: Plan, found: ReadonlyMap<string, unknown>, redirects: MergeRedirects): boolean {
  const nodeKeys = [...new Set(p.item.keys)].map((k) => nodeKeyOf(found, redirects, k)).filter((k) => k !== undefined);
  return new Set(nodeKeys).size < nodeKeys.length;
}

// 병합 표를 읽되 REDIRECTS_TIME_LIMIT_MS 가 지나면 던진다. Neo4j 에도 같은 제한을 주어 남은 질의를 끊지만, 끊는 때가 확인 주기만큼
// 늦을 수 있어 기다림은 여기서 따로 끝낸다.
async function loadRedirectsInTime(ontologyId: VerifiedOntologyId): Promise<MergeRedirects> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${REDIRECTS_TIME_LIMIT_MS}ms 를 넘겼습니다`)), REDIRECTS_TIME_LIMIT_MS);
  });
  try {
    return await Promise.race([loadMergeRedirects(ontologyId, REDIRECTS_TIME_LIMIT_MS), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

// 이름 두 개로 가리킨 항목(병합 검수)인데 없는 이름이 있어 합쳐졌는지 봐야 하는가. 지운 타입이 있으면 판정하지 않는다.
function needsMergedPair(p: Plan, found: ReadonlyMap<string, unknown>): boolean {
  return p.item.typedNames?.length === 2 && p.missingTypes.length === 0
    && [...p.nodes].some(([key, name]) => name !== undefined && !found.has(key));
}

// 병합 검수의 두 이름이 이미 한 노드로 합쳐졌는가.
function mergedPair(p: Plan, found: ReadonlyMap<string, unknown>, redirects: MergeRedirects): boolean {
  if (!needsMergedPair(p, found)) return false;
  const [keyA, keyB] = p.item.typedNames!.map((t) => entityKey(entityTypeId(p.ontology, t.entityType), t.name));
  return alreadyMerged(redirects, keyA, keyB, found);
}

// 관계 조합이 허용되지 않으면 판정이 알려준 두 끝점의 타입 이름을 돌려준다. 끝점 노드가 없으면 「대상 없음」만 알리므로 판정하지 않는다.
// 합쳐 없앤 끝점은 존치 노드의 타입으로 보고, 병합으로 양 끝이 같아진 관계는 조합을 말하지 않는다(WD-1913).
function disallowedTypes(
  p: Plan, found: Map<string, string | null>, redirects: MergeRedirects,
): TargetCheckResult['disallowedRelation'] {
  const rel = p.item.relation;
  if (!rel) return undefined;
  const subjectKey = nodeKeyOf(found, redirects, rel.subjectKey);
  const objectKey = nodeKeyOf(found, redirects, rel.objectKey);
  if (subjectKey === undefined || objectKey === undefined) return undefined;
  if (rel.subjectKey !== rel.objectKey && subjectKey === objectKey) return undefined;
  const verdict = checkEndpointTriple(
    p.ontology,
    { key: subjectKey, type: found.get(subjectKey) },
    rel.relType,
    { key: objectKey, type: found.get(objectKey) },
  );
  return verdict.allowed ? undefined : { subjectType: verdict.subjectType, objectType: verdict.objectType };
}
