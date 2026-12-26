// 출처가 없어진 옛 속성값 지우기 (WD-1864) — 다시 적재할 때 읽지 못했거나 문서에서 빠진 값 중 출처가 하나도 남지 않은 것을 지운다.
// 속성을 지우는 조건: 이번에 그 속성의 항목을 실제로 뺐고, 남은 항목이 없고, 사람이 정정한(correctedProperties) 값이 아니다.
// 유일한 예외는 출처 기록이 없는 없는 날짜다. 노드·관계와 sourceChunkIds·sourceDatasetIds 는 건드리지 않는다.
import { safeStringListCypher, toStringList } from './aliases-cypher.js';
import { WriteTargetGoneError, writeGraph } from './graph-write.js';
import { readNamedMergeRedirects, redirectKey } from './merge-redirects.js';
import { getSession } from './neo4j-client.js';
import { isImpossibleDate } from './property-normalizer.js';
import {
  PROPERTY_SOURCES_KEY, chunkSourcePrefix, parsePropertySource, sameValue, sourceProperty, tableSourcePrefix,
} from './property-sources.js';
import { userProps } from './reserved-node-keys.js';
import { VerifiedOntologyId, ontologyIdParam } from './verified-ontology-id.js';

/**
 * 검수 등록까지 마친 「이 묶음에서 읽지 못한 속성」 하나.
 * readers 는 같은 묶음에서 그 속성을 읽어 적재한 다른 노드와 그 값이다 — 적재하는 사이 합쳐졌으면 읽은 값은 남아야 한다.
 */
export interface UnreadProperty {
  entityKey: string; propertyName: string; chunkId: number; dataType: 'text' | 'number' | 'date';
  readers?: { entityKey: string; value: number | string }[];
}

/** 지울지 판단할 때 보는 노드 — 락을 잡은 뒤의 값이다. props 는 예약 속성을 뺀 사용자 속성. */
export interface PrunableNode {
  key: string; type: string; props: Record<string, unknown>;
  sources: string[]; corrected: string[]; hasTableSource: boolean;
}

/**
 * 노드 하나에서 뺄 것 — dropSources 가 참인 출처 항목, 그리고 출처와 상관없이 지울 속성.
 * 사람이 정정한 속성은 어느 쪽으로도 값이 지워지지 않는다(applyDecision 이 뺀다).
 */
export interface PruneDecision { dropSources: (entry: string) => boolean; dropProperties: string[] }

/**
 * 잠근 노드에서 뺄 것을 정한다. requested 는 부르는 쪽이 준 key 중 이 노드로 온 것(합쳐 없앤 key 포함),
 * keptKeyOf 는 key 를 지금 병합 표로 존치 key 로 바꾼다. 트랜잭션을 다시 하면 또 불리므로 바깥 상태를 바꾸지 않는다.
 */
export type DecidePrune = (node: PrunableNode, requested: string[], keptKeyOf: (key: string) => string) => PruneDecision;

/** 정리가 도중에 실패했다 — removed 는 실패하기 전에 커밋해 이미 지운 속성 수다. */
export class PropertyPruneError extends Error {
  constructor(readonly removed: number, cause: unknown) {
    super(`옛 속성값 ${removed}건을 지운 뒤 실패했습니다.`, { cause });
  }
}

/** 한 트랜잭션이 잠그는 노드 수 — 트랜잭션이 너무 커지지 않게 나눈다. */
const PRUNE_BATCH = 1000;

// 먼저 써서 노드 쓰기 락을 잡고 그 뒤의 값을 읽는다 — 읽고 나서 잠그면 그 사이 다른 적재가 더한 출처를 못 보고 값을 지운다.
// key 를 정렬해 보내 동시에 도는 정리끼리 락 순서가 같게 한다.
export const LOCK_AND_READ =
  'UNWIND $keys AS key '
  + 'MATCH (n:Entity {key: key}) WHERE n.ontologyId = $ontologyId '
  + 'SET n._writeLock = true REMOVE n._writeLock '
  + 'RETURN n.key AS key, n.type AS type, properties(n) AS props';

// 지울 속성은 null 맵으로 없애고, 출처 목록이 비면 속성 자체를 없앤다.
const APPLY_PRUNE =
  'UNWIND $updates AS u '
  + 'MATCH (n:Entity {key: u.key}) '
  + `SET n += u.removed, n.${PROPERTY_SOURCES_KEY} = CASE WHEN size(u.sources) = 0 THEN null ELSE u.sources END`;

/** 읽은 노드 속성을 판단에 쓰는 모양으로 바꾼다. 문자열 리스트가 아닌 옛 목록 값은 빈 목록이다. */
export function toPrunableNode(key: string, type: string, all: Record<string, unknown>): PrunableNode {
  const tables = all.sourceDatasetIds;
  return {
    key, type,
    props: userProps(all),
    sources: toStringList(all[PROPERTY_SOURCES_KEY]),
    corrected: toStringList(all.correctedProperties),
    hasTableSource: Array.isArray(tables) && tables.length > 0,
  };
}

// 판단 하나를 노드에 적용한 결과 — 바꿀 것이 없으면 undefined. deleted 는 실제로 없어지는 속성 이름이다.
function applyDecision(node: PrunableNode, { dropSources, dropProperties }: PruneDecision) {
  const dropped = node.sources.filter(dropSources);
  const kept = node.sources.filter((entry) => !dropSources(entry));
  const stillSourced = new Set(kept.map(sourceProperty));
  const orphaned = dropped.map(sourceProperty).filter((p): p is string => p !== undefined && !stillSourced.has(p));
  // 정정값 보호는 여기 한 곳에서 한다 — 부르는 쪽이 dropProperties 에서 빠뜨려도 지워지지 않는다(WD-1864).
  const deleted = [...new Set([...orphaned, ...dropProperties])]
    .filter((p) => Object.hasOwn(node.props, p) && !node.corrected.includes(p));
  if (dropped.length === 0 && deleted.length === 0) return undefined;
  // 지운 속성의 항목은 남기지 않는다.
  const sources = kept.filter((entry) => !deleted.includes(sourceProperty(entry) ?? ''));
  return { key: node.key, sources, removed: Object.fromEntries(deleted.map((p) => [p, null])), deleted };
}

/**
 * keys 의 노드 중 이 온톨로지의 것을 잠그고 읽어, decide 가 정한 출처 항목을 빼고 출처가 없어진 속성을 지운다.
 * 그사이 병합으로 없앤 key 는 존치 노드로 돌린다. 옛 key 의 노드가 되살아나 있으면 그 노드도 함께 본다.
 * batchSize 개씩 한 트랜잭션이며, 지운 속성 수를 돌려준다. 실패하면 커밋한 묶음에서 지운 수를 실은 PropertyPruneError 를
 * 던진다(커밋한 묶음은 남고, 다시 돌리면 이어진다).
 */
export async function pruneProperties(
  ontologyId: VerifiedOntologyId, keys: string[], decide: DecidePrune, batchSize = PRUNE_BATCH,
): Promise<number> {
  const sorted = [...new Set(keys)].sort();
  const scope = { ontologyId: ontologyIdParam(ontologyId) };
  const session = getSession();
  let removed = 0;
  try {
    for (let i = 0; i < sorted.length; i += batchSize) {
      const batch = sorted.slice(i, i + batchSize);
      // writeGraph 는 work 를 다시 부를 수 있어 지운 수는 커밋된 결과로만 더한다.
      removed += await writeGraph(session, async (tx) => {
        const before = (await readNamedMergeRedirects(tx, ontologyId)).redirects;
        // 잠글 노드 key → 그 노드로 온 요청 key.
        const requestedBy = new Map<string, string[]>();
        for (const key of batch) {
          for (const target of new Set([key, redirectKey(before, key)])) {
            requestedBy.set(target, [...(requestedBy.get(target) ?? []), key]);
          }
        }
        const locked = await tx.run(LOCK_AND_READ, { ...scope, keys: [...requestedBy.keys()].sort() });
        // 락을 기다리는 사이 커밋된 병합까지 보도록 표를 다시 읽는다. 잠그지 않은 노드로 돌아가게 됐으면 처음부터 다시 한다.
        const { redirects } = await readNamedMergeRedirects(tx, ontologyId);
        const keptKeyOf = (key: string) => redirectKey(redirects, key);
        if (batch.some((key) => !requestedBy.has(keptKeyOf(key)))) {
          throw new WriteTargetGoneError('정리하던 노드가 그사이 승인된 병합으로 합쳐졌습니다.');
        }
        // 락을 기다리는 사이 지워진 노드는 key 가 null 이다 — 지울 것이 없으니 넘어간다.
        const nodes = locked.records.filter((r) => r.get('key') != null)
          .map((r) => toPrunableNode(r.get('key'), r.get('type'), r.get('props')));
        const updates = nodes.flatMap((node) =>
          applyDecision(node, decide(node, requestedBy.get(node.key)!, keptKeyOf)) ?? []);
        if (updates.length > 0) await tx.run(APPLY_PRUNE, { updates });
        return updates.reduce((sum, u) => sum + u.deleted.length, 0);
      });
    }
    return removed;
  } catch (err) {
    throw new PropertyPruneError(removed, err);
  } finally {
    await session.close();
  }
}

/**
 * 읽지 못한 값: 그 (노드, 속성, 묶음)의 출처 항목을 뺀다. 출처 기록이 아예 없는 날짜 속성에 없는 날짜가 저장돼 있으면
 * 그 값도 지운다 — 표 출처가 있는 노드(표가 말했을 수 있다)는 빼고. 적재하는 사이 이 노드로 합쳐진 상대가 같은 묶음에서 읽은 값과 같으면 남긴다.
 * 정정한 속성은 pruneProperties 가 지키므로 여기서 거르지 않는다.
 */
export async function removeUnreadProperties(
  ontologyId: VerifiedOntologyId, datasetId: number, items: UnreadProperty[],
): Promise<number> {
  const byKey = new Map<string, UnreadProperty[]>();
  for (const item of items) byKey.set(item.entityKey, [...(byKey.get(item.entityKey) ?? []), item]);
  return pruneProperties(ontologyId, [...byKey.keys()], (node, requested, keptKeyOf) => {
    const mine = requested.flatMap((key) => byKey.get(key)!)
      .filter((u) => !u.readers?.some((r) => keptKeyOf(r.entityKey) === node.key && sameValue(r.value, node.props[u.propertyName])));
    // 항목 전체를 맞춰 본다 — 속성명에 ':' 가 있어도 다른 속성의 항목을 건드리지 않는다.
    const entries = new Set(mine.map((u) => chunkSourcePrefix(datasetId, u.chunkId) + u.propertyName));
    const recorded = new Set(node.sources.map(sourceProperty));
    const impossible = mine.filter(({ dataType, propertyName }) =>
      dataType === 'date' && !node.hasTableSource && !recorded.has(propertyName) && isImpossibleDate(node.props[propertyName]));
    return { dropSources: (entry) => entries.has(entry), dropProperties: impossible.map((u) => u.propertyName) };
  });
}

/**
 * 접두가 prefix 인 출처 항목 중 drop 이 참인 것을 이 온톨로지의 모든 노드에서 빼고, 출처가 없어진 속성을 지운다.
 * 후보는 락 없이 찾고, 실제 판단은 pruneProperties 가 잠근 뒤의 값으로 다시 한다.
 */
async function pruneSourceEntries(
  ontologyId: VerifiedOntologyId, prefix: string, drop: (entry: string) => boolean,
): Promise<number> {
  const session = getSession();
  let keys: string[];
  try {
    const found = await session.run(
      'MATCH (n:Entity) WHERE n.ontologyId = $ontologyId '
        + `AND any(x IN ${safeStringListCypher('n', PROPERTY_SOURCES_KEY)} WHERE x STARTS WITH $prefix) `
        + `RETURN n.key AS key, n.${PROPERTY_SOURCES_KEY} AS sources`,
      { ontologyId: ontologyIdParam(ontologyId), prefix },
    );
    keys = found.records.filter((r) => toStringList(r.get('sources')).some(drop)).map((r) => r.get('key'));
  } finally {
    await session.close();
  }
  return pruneProperties(ontologyId, keys, () => ({ dropSources: drop, dropProperties: [] }));
}

/**
 * 삭제한 표 데이터셋의 값(WD-2041): 이 데이터셋의 표 출처 항목을 모두 뺀다 — 다른 출처와 함께 쓰는 노드에
 * 지운 표만 말한 값이 남으면, 열람이 다시 열린 뒤 지운 데이터의 값이 보인다. 정정한 속성은 pruneProperties 가 지킨다.
 */
export async function removeTableSourcedProperties(
  ontologyId: VerifiedOntologyId, datasetId: number,
): Promise<number> {
  const prefix = tableSourcePrefix(datasetId);
  return pruneSourceEntries(ontologyId, prefix, (entry) => entry.startsWith(prefix));
}

/**
 * 빠진 값: 이 온톨로지의 모든 노드에서, 이 데이터셋의 지금 묶음에 없는 묶음의 출처 항목을 뺀다.
 * 문서가 그대로인지(묶음 목록을 믿어도 되는지)는 부르는 쪽이 확인한다.
 */
export async function removeVanishedProperties(
  ontologyId: VerifiedOntologyId, datasetId: number, currentChunkIds: number[],
): Promise<number> {
  const current = new Set(currentChunkIds);
  const vanished = (entry: string) => {
    const source = parsePropertySource(entry);
    return source?.kind === 'c' && source.datasetId === datasetId && !current.has(source.chunkId!);
  };
  return pruneSourceEntries(ontologyId, `c:${datasetId}:`, vanished);
}
