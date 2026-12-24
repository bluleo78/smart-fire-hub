// 문서 적재의 동의어 해소와 검수 병합 기록을 잇는다(WD-1909).
// 순서: 추출한 이름 그대로 먼저 묶고(그래야 없앤 이름과만 비슷한 변형도 따라온다), 그 묶음을 존치 노드로 돌린다.
// 검수 큐·결정 조회에는 없앤 이름 대신 존치 이름이 나가야 한다(합쳐 없앤 노드는 그래프에 없다).
import type { EntityType, Ontology } from './ontology.js';
import { entityTypeId } from './ontology.js';
import { entityKey, type ResolvedEntity, type ResolvedGraph } from './resolver.js';
import { type LookupFn, type RecordFn } from './semantic-resolver.js';
import type { LinkFn } from './semantic-link.js';
import { keptNameOf, redirectKey, type NamedMergeRedirects } from './merge-redirects.js';

/** 병합으로 다른 노드에 옮겨지는 key 인지. */
export function isMoved(merge: NamedMergeRedirects, key: string): boolean {
  return redirectKey(merge.redirects, key) !== key;
}

/** 옮겨지는 key 의 존치 이름 — 옮겨지지 않거나 쓸 이름이 없는 옛 노드면 undefined. */
function movedName(merge: NamedMergeRedirects, key: string): string | undefined {
  return isMoved(merge, key) ? keptNameOf(merge, redirectKey(merge.redirects, key)) : undefined;
}

/**
 * 묶기 입력에 더할 존치 이름 엔티티. 없앤 이름만 나온 문서에서도 존치 이름과 비슷한 변형이 존치 노드로 가게 한다.
 * 근거 청크는 없앤 이름의 것을 쓴다(검수 등록의 원문 근거). 쓸 존치 이름이 없는 옛 노드는 더하지 않는다.
 */
export function keptNameSeeds(entities: ResolvedEntity[], merge: NamedMergeRedirects): ResolvedEntity[] {
  return entities.flatMap((e) => {
    const name = movedName(merge, e.key);
    const key = redirectKey(merge.redirects, e.key);
    return name === undefined ? [] : [{ key, type: e.type, name, sourceChunkIds: e.sourceChunkIds }];
  });
}

/**
 * 추출 이름으로 만든 canonical map 을 존치 노드로 돌린다. 반환: 추출 key → 최종 canonical, 그리고 병합으로 옮겨 받은 key.
 * 같은 존치 노드를 가리키는 묶음은 하나로 본다. 존치 노드가 하나면 묶음 전체가 그 노드로 가고,
 * 둘 이상이면 서로 합치지 않는다 — 각자 자기 노드로 가고, 어느 쪽도 아닌 변형은 추출 표기 그대로 둔다
 * (어느 쪽과 비슷해서 묶였는지 알 수 없어, 합치는 것보다 따로 두는 편이 안전하다).
 * 없앤 이름이 나오지 않아도, 존치 이름과 비슷해 묶인 더 긴 표기는 존치 노드로 간다(WD-1915) —
 * 그대로 두면 가장 긴 표기가 묶음의 대표가 되어 새 노드가 생긴다.
 * rejected: 사람이 「존치 이름 ↔ 변형」을 다르다고 결정했으면 true — 없앤 이름과 비슷해도 그 변형은 합치지 않는다.
 */
export async function redirectCanonicalMap(
  map: Map<string, ResolvedEntity>, entities: ResolvedEntity[], merge: NamedMergeRedirects,
  rejected: (keptName: string, variantName: string, type: EntityType) => Promise<boolean>,
): Promise<{
  canonicalMap: Map<string, ResolvedEntity>;
  mergedKeys: Set<string>;
  // 추출 key 가 최종적으로 모이는 key — 엔티티가 없는 관계 끝점도 돌린다.
  finalKeyOf: (key: string) => string;
  // 존치 노드로 접혀 자기 노드가 없는 key 인지 — 없앤 이름과, 비슷해서 그 노드로 간 변형.
  foldedInto: (key: string) => boolean;
}> {
  const keptEnds = new Set([...merge.redirects.keys()].map((k) => redirectKey(merge.redirects, k)));
  const byKey = new Map<string, ResolvedEntity>();
  for (const e of entities) if (!byKey.has(e.key)) byKey.set(e.key, e);
  // 그 key 가 속한 존치 노드 — 돌아가는 key 이거나 존치 노드 자신일 때만 있다.
  const targetOf = (key: string): string | undefined => {
    const moved = redirectKey(merge.redirects, key);
    return moved !== key || keptEnds.has(key) ? moved : undefined;
  };

  // 묶음(canonical key) 사이를 존치 노드로 잇는 union-find.
  const parent = new Map<string, string>();
  const find = (id: string): string => {
    const up = parent.get(id);
    if (up === undefined) return id;
    const root = find(up);
    parent.set(id, root);
    return root;
  };
  const clusterOfTarget = new Map<string, string>();
  for (const key of byKey.keys()) {
    const target = targetOf(key);
    if (target === undefined) continue;
    const cluster = find(map.get(key)!.key);
    const other = clusterOfTarget.get(target);
    if (other === undefined) clusterOfTarget.set(target, cluster);
    else if (find(other) !== cluster) parent.set(cluster, find(other));
  }
  const groups = new Map<string, ResolvedEntity[]>();
  for (const e of byKey.values()) {
    const root = find(map.get(e.key)!.key);
    const group = groups.get(root);
    if (group) group.push(e);
    else groups.set(root, [e]);
  }

  const canonicalMap = new Map<string, ResolvedEntity>();
  const mergedKeys = new Set<string>();
  for (const members of groups.values()) {
    const targets = [...new Set(members.flatMap((m) => targetOf(m.key) ?? []))];
    // 존치 노드가 없으면 묶은 그대로 둔다.
    if (targets.length === 0) {
      for (const m of members) canonicalMap.set(m.key, map.get(m.key)!);
      continue;
    }
    // 존치 노드의 canonical — 이름을 못 쓰는 옛 노드는 그 노드로 가는 추출 표기를 둔다(변형 이름은 alias 로 남으면 안 된다).
    const keptEntity = (target: string, type: EntityType): ResolvedEntity => {
      const name = keptNameOf(merge, target)
        ?? (byKey.get(target) ?? members.find((m) => targetOf(m.key) === target)!).name;
      return { key: target, type, name };
    };
    for (const target of targets) mergedKeys.add(target);
    for (const m of members) {
      let target = targetOf(m.key);
      if (target === undefined && targets.length === 1
        && !await rejected(keptEntity(targets[0], m.type).name, m.name, m.type)) target = targets[0];
      // 존치 노드와 key 가 같은 표기(대소문자·공백만 다름)는 추출 표기를 넘겨야 적재가 aliases 에 모은다(WD-1668).
      canonicalMap.set(m.key, target !== undefined && target !== m.key
        ? keptEntity(target, m.type)
        : { key: m.key, type: m.type, name: m.name });
    }
  }
  const finalKeyOf = (key: string): string => canonicalMap.get(key)?.key ?? redirectKey(merge.redirects, key);
  const foldedInto = (key: string): boolean => finalKeyOf(key) !== key && mergedKeys.has(finalKeyOf(key));
  return { canonicalMap, mergedKeys, finalKeyOf, foldedInto };
}

/**
 * 병합으로 두 끝이 같은 노드가 되는 관계를 뺀 그래프를 만들고, 존치 노드로 접히는 엔티티를 앞에 둔다
 * (applyCanonicalMap 은 겹치는 속성에서 뒤 것이 이기므로 존치 이름 쪽이 우선한다).
 * 없앤 이름뿐 아니라 존치 이름과 비슷해 접힌 더 긴 표기도 앞에 둔다(WD-1915).
 */
export function prepareForRedirect(
  graph: ResolvedGraph, merge: NamedMergeRedirects,
  { canonicalMap, mergedKeys, finalKeyOf, foldedInto }: Awaited<ReturnType<typeof redirectCanonicalMap>>,
): ResolvedGraph {
  const order = (e: ResolvedEntity): number => (foldedInto(e.key) ? 0 : 1);
  return {
    entities: [...graph.entities].sort((a, b) => order(a) - order(b)),
    relations: graph.relations.flatMap((r) => {
      const subjectKey = finalKeyOf(r.subjectKey);
      // 원래부터 자기 참조였던 관계는 데이터가 말한 것이라 남긴다.
      if (r.subjectKey !== r.objectKey && subjectKey === finalKeyOf(r.objectKey) && mergedKeys.has(subjectKey)) return [];
      // 엔티티가 없는 끝점은 map 에 없으므로 여기서 미리 돌린다.
      const redirected = (key: string) => (canonicalMap.has(key) ? key : redirectKey(merge.redirects, key));
      return [{ ...r, subjectKey: redirected(r.subjectKey), objectKey: redirected(r.objectKey) }];
    }),
  };
}

/**
 * 동의어 판정(결정 조회·LLM·검수 등록)이 없앤 이름 대신 존치 이름을 보게 감싼다.
 * 두 이름이 같은 노드면 조회 없이 승인된 것으로 보고, 같은 쌍은 LLM 에 한 번만 묻는다.
 * 검수 등록은 모아 두었다가 돌려 쓴 뒤 flush 한다 — 이번 적재에서 같은 노드가 된 쌍은 검수할 것이 없고,
 * 다른 노드로 접힌 표기는 자기 노드가 없어 승인할 수 없으므로 그 노드의 이름으로 올린다(WD-1915).
 */
export function redirectSynonymFns(
  merge: NamedMergeRedirects, ontology: Ontology,
  fns: { link?: LinkFn; lookupDecision?: LookupFn; recordPending?: RecordFn },
): {
  link?: LinkFn;
  lookupDecision: LookupFn;
  recordPending?: RecordFn;
  flush: (redirected: Awaited<ReturnType<typeof redirectCanonicalMap>>) => Promise<void>;
} {
  const rawKeyOf = (name: string, type: EntityType) => entityKey(entityTypeId(ontology, type), name);
  const keyOf = (name: string, type: EntityType) => redirectKey(merge.redirects, rawKeyOf(name, type));
  const keptName = (name: string, type: EntityType) => {
    return movedName(merge, rawKeyOf(name, type)) ?? name;
  };
  const pairOf = (names: string[], type: EntityType) => `${type}|${[...names].sort().join('|')}`;
  const verdicts = new Map<string, ReturnType<LinkFn>>();
  const decisions = new Map<string, ReturnType<LookupFn>>();
  const pending: Parameters<RecordFn>[] = [];
  const { link, lookupDecision, recordPending } = fns;
  // 옛 이름과 존치 이름 시드가 같은 쌍을 묻게 되므로 한 번만 조회한다.
  const cachedDecision: LookupFn = (a, b, type) => {
    const pair = pairOf([a, b], type);
    const decision = decisions.get(pair) ?? lookupDecision!(a, b, type);
    decisions.set(pair, decision);
    return decision;
  };
  const decisionOf: LookupFn = async (a, b, type) => {
    if (keyOf(a, type) === keyOf(b, type)) return 'approved';
    if (!lookupDecision) return undefined;
    const [x, y] = [keptName(a, type), keptName(b, type)];
    const decision = await cachedDecision(x, y, type);
    // 병합 전에 옛 이름으로 남긴 결정.
    return decision ?? (x === a && y === b ? undefined : cachedDecision(a, b, type));
  };
  return {
    link: link && ((a, b, type) => {
      const names = [keptName(a, type), keptName(b, type)] as const;
      const pair = pairOf([...names], type);
      const verdict = verdicts.get(pair) ?? link(names[0], names[1], type);
      verdicts.set(pair, verdict);
      return verdict;
    }),
    lookupDecision: decisionOf,
    recordPending: recordPending && (async (...args) => { pending.push(args); }),
    flush: async ({ canonicalMap, finalKeyOf }) => {
      const storedName = (name: string, type: EntityType): string => {
        const key = rawKeyOf(name, type);
        return finalKeyOf(key) !== key ? canonicalMap.get(key)?.name ?? name : name;
      };
      // 이름을 바꾸면 같아지는 쌍은 한 건으로 모으고 근거 청크를 합친다. 유사도·판정 이유는 검수 화면에 보일 이름으로 잰 것이
      // 맞으므로 이름을 바꾸지 않은 쌍의 것을 쓰고, 없으면 유사도가 높은 쪽을 쓴다.
      const pairs = new Map<string, { args: Parameters<RecordFn>; renamed: boolean }>();
      for (const [a, b, type, similarity, rationale, datasetId, sourceChunkIds] of pending) {
        const finalKeys = [a, b].map((name) => finalKeyOf(rawKeyOf(name, type)));
        if (finalKeys[0] === finalKeys[1]) continue;
        const [x, y] = [storedName(a, type), storedName(b, type)];
        // 이름이 바뀐 쌍은 판정 때 조회한 쌍과 다르다 — 바뀐 이름으로 이미 거절했으면 다시 묻지 않는다(조회 실패는 결정 없음).
        // 승인한 쌍은 여기서 아직 다른 노드이므로 올려 보낸다 — 다른 데이터셋의 승인이면 새 검수 항목이 되고,
        // 같은 데이터셋이면 api 가 중복으로 무시한다(이 길로는 다시 합칠 수 없다).
        const renamed = x !== a || y !== b;
        if (renamed && await decisionOf(x, y, type).catch(() => undefined) === 'rejected') continue;
        // 이름은 대소문자·공백이 다를 수 있어 노드 key 로 같은 쌍인지 본다.
        const pair = finalKeys.sort().join('|');
        const prev = pairs.get(pair);
        const chunkIds = [...new Set([...(prev?.args[6] ?? []), ...(sourceChunkIds ?? [])])];
        const wins = !prev || (prev.renamed !== renamed ? prev.renamed : similarity > prev.args[3]);
        if (wins) pairs.set(pair, { args: [x, y, type, similarity, rationale, datasetId, chunkIds], renamed });
        else prev.args[6] = chunkIds;
      }
      for (const { args } of pairs.values()) {
        try {
          await recordPending!(...args);
        } catch (err) {
          console.warn('[ingest] 동의어 검수 등록 실패(무시하고 계속):', err);
        }
      }
    },
  };
}
