// 지식 모델에서 속성 이름을 바꾼 뒤, 검수 정정값과 그 표시를 지금 이름으로 옮긴다 (WD-1912).
// 왜: 정정 표시(correctedProperties)는 이름으로 지키므로, 옮기지 않고 표를 적재하면 새 이름에 표 값이 들어가 정정값이 묻힌다.
// 정본은 correctedProperties 이고 correctedPropertyIds 는 그 이름이 어느 속성이었는지만 알려 준다.
// 최종 상태만 보므로 투영 없이 여러 번 바꿨거나(A→B→C) 맞바꿨거나(A↔B) 다시 돌려도 결과가 같다.
import { type ManagedTransaction } from 'neo4j-driver';
import { getSession } from './neo4j-client.js';
import { writeGraph } from './graph-write.js';
import { VerifiedOntologyId, ontologyIdParam } from './verified-ontology-id.js';
import { safeStringListCypher } from './aliases-cypher.js';
import { RESERVED_NODE_KEYS } from './reserved-node-keys.js';
import { formatCorrectedRef, parseCorrectedRef } from './corrected-property-ids.js';
import { PROPERTY_SOURCES_KEY, sourceProperty } from './property-sources.js';
import { entityKeyTypeId } from './resolver.js';
import type { Ontology, PropertyDef } from './ontology.js';

/** 정정 표시가 있는 노드 하나 — props 는 정정한 이름들의 지금 값(값이 없으면 키가 없다). */
export interface CorrectedNode {
  key: string; type: string; corrected: string[]; refs: string[]; props: Record<string, unknown>;
}
/** 노드에 쓸 것 — props 는 `SET n += ` 맵(없앨 이름은 null), 나머지는 두 목록의 새 값. */
export interface CorrectedRename { props: Record<string, unknown>; corrected: string[]; refs: string[] }

// 정정 하나가 갈 곳. rank 는 같은 이름에 여럿이 모일 때의 우선순위다:
// 3 그 이름으로 직접 정정(살아 있는 id) > 2 옮겨 옴(살아 있는 id) > 1 이름만 있음 > 0 값이 없음.
interface Claim { source: string; target: string; id: number | undefined; rank: number }

// 순서를 빼고 같은 목록인가 — 순서만 다른 것은 다시 쓰지 않는다.
function sameItems(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && [...a].sort().join('\n') === [...b].sort().join('\n');
}

// 정정 이름 하나의 목표를 정한다. 옮길 값이 없는데 이름이 바뀌었으면 undefined(목록에서 뺀다).
function claimOf(node: CorrectedNode, source: string, properties: readonly PropertyDef[]): Claim | undefined {
  const ids = node.refs.map(parseCorrectedRef).flatMap((ref) => (ref?.name === source ? [ref.id] : []));
  const live = properties.filter((p) => p.id !== undefined && ids.includes(p.id));
  const property = live.find((p) => p.name === source) ?? live[0];
  // 지운 속성의 id 는 버리고 이름만 있는 것으로 다룬다 — 같은 이름의 속성이 있으면 그 id 를 새로 적는다.
  const id = property?.id ?? properties.find((p) => p.name === source)?.id;
  const target = property?.name ?? source;
  const hasValue = Object.hasOwn(node.props, source) && node.props[source] != null;
  // 예약 이름은 정체성 필드라 거기로도, 거기서도 옮기지 않는다 — 표시는 있던 그대로 둔다.
  if (RESERVED_NODE_KEYS.has(target) || RESERVED_NODE_KEYS.has(source)) {
    return { source, target: source, id: ids[0], rank: 1 };
  }
  if (!hasValue) return target === source ? { source, target, id, rank: 0 } : undefined;
  if (!property) return { source, target, id, rank: 1 };
  return { source, target, id, rank: target === source ? 3 : 2 };
}

/**
 * 노드의 정정값·표시를 지금 온톨로지의 속성 이름으로 옮기는 계획을 만든다. 바꿀 것이 없으면 null.
 * corrected 에 없는 이름의 항목은 버린다. 타입을 못 찾으면 아무것도 바꾸지 않는다.
 */
export function planCorrectedRename(node: CorrectedNode, ontology: Ontology): CorrectedRename | null {
  const typeId = entityKeyTypeId(node.key);
  // 옛 형식 key(`Vehicle:x`)는 타입 id 가 없어 타입 이름으로 찾는다.
  const def = ontology.entities.find((e) => (typeId === undefined ? e.type === node.type : e.id === typeId));
  if (!def) return null;

  const winners = new Map<string, Claim>();
  const claims: Claim[] = [];
  for (const source of new Set(node.corrected)) {
    const claim = claimOf(node, source, def.properties ?? []);
    if (!claim) continue;
    claims.push(claim);
    const rival = winners.get(claim.target);
    // 순위가 같으면(A·B 를 정정한 뒤 둘이 같은 속성이 된 경우) 목록에서 뒤에 있는 것을 쓴다.
    if (!rival || claim.rank >= rival.rank) winners.set(claim.target, claim);
  }

  const kept = claims.filter((claim) => winners.get(claim.target) === claim);
  const props: Record<string, unknown> = {};
  // 옮겨 간 값과 진 값의 옛 이름은 없앤다. 어느 정정이든 목표로 삼은 이름(제자리에 남는 것 포함)은 덮지 않는다.
  for (const claim of claims) {
    if (claim.rank > 0 && !winners.has(claim.source)) props[claim.source] = null;
  }
  // 값은 모두 옮기기 전의 것에서 읽는다 — 맞바꾸기에서 값이 섞이지 않는다.
  for (const claim of kept) {
    if (claim.target !== claim.source) props[claim.target] = node.props[claim.source];
  }

  const corrected = kept.map((claim) => claim.target);
  const refs = kept.flatMap((claim) => (claim.id === undefined ? [] : [formatCorrectedRef(claim.id, claim.target)]));
  if (Object.keys(props).length === 0 && sameItems(corrected, node.corrected) && sameItems(refs, node.refs)) return null;
  return { props, corrected, refs };
}

// 정정 노드를 읽는 열 — 값은 정정한 이름의 것만 [이름, 값] 쌍으로 가져온다.
const CORRECTED_COLUMNS =
  `WITH n, ${safeStringListCypher('n', 'correctedProperties')} AS corrected `
  + `RETURN n.key AS key, n.type AS type, corrected, ${safeStringListCypher('n', 'correctedPropertyIds')} AS refs, `
  + `${safeStringListCypher('n', PROPERTY_SOURCES_KEY)} AS sources, `
  + '[p IN corrected WHERE n[p] IS NOT NULL | [p, n[p]]] AS entries';

// 문자열 목록이 아닌 옛 값은 빈 목록으로 보여 후보가 되지 않는다(그 값을 덮어쓰지 않는다).
const FIND_CORRECTED =
  'MATCH (n:Entity) WHERE n.ontologyId = $ontologyId '
  + `AND size(${safeStringListCypher('n', 'correctedProperties')}) > 0 ${CORRECTED_COLUMNS}`;

// 먼저 써서 쓰기 락을 잡고 그 뒤에 읽는다 — 읽고 쓰는 사이에 승인된 정정·병합을 옛 값으로 덮지 않게.
// 락은 병합(synonym-merge)처럼 key 순으로 잡는다 — 잠금 순서가 엇갈려 교착되지 않게.
// 정정이 없는 노드도 함께 잠근다 — 부르는 쪽이 곧 쓸 노드라, 정정 노드만 먼저 잠그면 그 순서가 깨진다.
const LOCK_CORRECTED =
  'UNWIND $keys AS key MATCH (n:Entity {key: key}) WHERE n.ontologyId = $ontologyId '
  + 'WITH n ORDER BY n.key SET n._renameLock = true REMOVE n._renameLock '
  + `WITH n WHERE size(${safeStringListCypher('n', 'correctedProperties')}) > 0 ${CORRECTED_COLUMNS}`;

const WRITE_RENAMED =
  'UNWIND $items AS it MATCH (n:Entity {key: it.key}) WHERE n.ontologyId = $ontologyId '
  + 'SET n += it.props, n.correctedProperties = it.corrected, n.correctedPropertyIds = it.refs, '
  + `n.${PROPERTY_SOURCES_KEY} = it.sources`;

function toNode(record: { get(key: string): unknown }): CorrectedNode {
  return {
    key: record.get('key') as string,
    type: record.get('type') as string,
    corrected: record.get('corrected') as string[],
    refs: record.get('refs') as string[],
    props: Object.fromEntries(record.get('entries') as [string, unknown][]),
  };
}

/**
 * keys 노드의 정정값을 지금 이름으로 옮기고 바꾼 노드 수를 돌려준다. 부르는 쪽의 트랜잭션에서 돈다.
 * 속성을 쓰는 다른 길(문서 적재·엔티티 승인·정정 승인·동의어 병합)도 쓰기 전에 부른다 — 이름을 바꾸고 표가 다시 반영되기 전에
 * 새 이름에 쓰면, 다음 반영이 그 값을 옛 정정값으로 덮는다.
 * ontology 는 방금 읽은 것이어야 한다 — 옛 이름을 쥐고 부르면 이미 옮긴 값을 옛 이름으로 되돌린다.
 */
export async function moveRenamedCorrectionsOf(
  tx: ManagedTransaction, ontologyId: VerifiedOntologyId, ontology: Ontology, keys: readonly string[],
): Promise<number> {
  // 속성 id 가 하나도 없는 옛 응답이면 이름이 바뀐 것을 알 수 없다.
  if (!ontology.entities.some((e) => e.properties?.some((p) => p.id !== undefined))) return 0;
  const params = { ontologyId: ontologyIdParam(ontologyId) };
  const locked = await tx.run(LOCK_CORRECTED, { ...params, keys: [...new Set(keys)] });
  const items = locked.records.flatMap((record) => {
    const node = toNode(record);
    const plan = planCorrectedRename(node, ontology);
    if (!plan) return [];
    // 값이 바뀐 이름의 출처 항목은 뺀다 — 옮겨 온 정정값은 그 문서·표가 말한 값이 아니다(setEntityProperty 와 같다).
    const sources = (record.get('sources') as string[]).filter((entry) => !Object.hasOwn(plan.props, sourceProperty(entry) ?? ''));
    // 빈 목록은 null 로 써서 속성을 남기지 않는다.
    return [{
      key: node.key, props: plan.props,
      corrected: plan.corrected.length > 0 ? plan.corrected : null,
      refs: plan.refs.length > 0 ? plan.refs : null,
      sources: sources.length > 0 ? sources : null,
    }];
  });
  if (items.length > 0) await tx.run(WRITE_RENAMED, { ...params, items });
  return items.length;
}

/**
 * 이 온톨로지의 정정 노드마다 planCorrectedRename 을 적용하고 바꾼 노드 수를 돌려준다. 실패하면 던진다(다시 돌리면 이어진다).
 * onBatch(선택)는 묶음 하나를 커밋할 때마다 부른다 — 던지면 다음 묶음은 쓰지 않는다.
 */
export async function moveRenamedCorrections(
  ontologyId: VerifiedOntologyId, ontology: Ontology, onBatch?: () => void, batchSize = 500,
): Promise<number> {
  const params = { ontologyId: ontologyIdParam(ontologyId) };
  const session = getSession();
  try {
    const found = await session.run(FIND_CORRECTED, params);
    // 후보를 읽은 뒤 묶음을 잠그기 전에 동의어 병합이 커밋되면 옛 이름에 정정이 남을 수 있다 — 다음 투영이 옮긴다.
    // key 순으로 묶음을 자른다 — 겹쳐 도는 투영끼리 같은 순서로 잠가 교착을 피한다.
    const keys = found.records.map(toNode).filter((node) => planCorrectedRename(node, ontology)).map((node) => node.key)
      .sort();
    let moved = 0;
    for (let i = 0; i < keys.length; i += batchSize) {
      // writeGraph: 동시 적재·병합과 겹쳐 실패하면 그 묶음을 다시 읽어 계산한다.
      const batch = keys.slice(i, i + batchSize);
      moved += await writeGraph(session, (tx) => moveRenamedCorrectionsOf(tx, ontologyId, ontology, batch));
      onBatch?.();
    }
    return moved;
  } finally {
    await session.close();
  }
}
