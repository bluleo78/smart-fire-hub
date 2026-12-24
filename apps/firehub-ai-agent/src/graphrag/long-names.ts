// 문서 인제스트·표 투영이 함께 쓰는 「긴 이름 건너뛰기」(WD-1726).
// 왜 던지지 않고 거르나: 묶음 적재는 긴 이름 하나 때문에 나머지가 멈추면 안 된다(검수 승인 경로는 assertEntityNameLength 로 거절한다).
import { MAX_ENTITY_NAME_LENGTH } from './graph-mutation-guard.js';
import { collectWrittenEdge, type WrittenEdge } from './relation-reconcile.js';
import { ResolvedGraph, collapseSpaces } from './resolver.js';

/** 실행 한 번 동안 이름이 길어 건너뛴 엔티티 key 와 관계(키 `주어|관계|목적어`) — 되풀이는 한 번으로 센다. */
export interface LongNameSkips {
  entityKeys: Set<string>;
  edges: Map<string, WrittenEdge>;
}

/** 실행마다 새로 만드는 빈 기록. */
export function createLongNameSkips(): LongNameSkips {
  return { entityKeys: new Set(), edges: new Map() };
}

/**
 * 긴 이름 엔티티와 끝점이 그 엔티티인 관계를 뺀 새 그래프를 돌려주고, 뺀 것을 skips 에 더한다.
 * 길이는 저장 표기(공백을 접은 이름) 기준이며 정확히 상한까지는 남긴다.
 */
export function dropLongNames(graph: ResolvedGraph, skips: LongNameSkips): ResolvedGraph {
  const entities = graph.entities.filter((e) => {
    if (collapseSpaces(e.name).length <= MAX_ENTITY_NAME_LENGTH) return true;
    skips.entityKeys.add(e.key);
    return false;
  });
  // 끝점이 없는 간선은 쓸 수 없으므로 함께 뺀다.
  const relations = graph.relations.filter((r) => {
    if (!skips.entityKeys.has(r.subjectKey) && !skips.entityKeys.has(r.objectKey)) return true;
    collectWrittenEdge(skips.edges, r);
    return false;
  });
  return { entities, relations };
}

/** 결과 요약에 싣는 수. */
export interface SkippedLongNames {
  entities: number;
  relations: number;
}

/**
 * 적재 도구 설명에 붙이는 안내 — 건너뛴 수를 사용자에게 알리게 한다.
 * 프롬프트가 아니라 도구 설명에 두는 이유: 메인·subagent·opencode 는 프롬프트가 서로 달라도 도구 설명은 모두 읽는다.
 */
export const SKIPPED_LONG_NAMES_NOTICE =
  `결과에 skippedLongNames 가 있으면 이름이 ${MAX_ENTITY_NAME_LENGTH}자를 넘어 적재하지 않은 엔티티(entities)·관계(relations) 수를 이유와 함께 사용자에게 알린다.`;

/** 요약에 펼쳐 넣을 조각 — 건너뛴 엔티티가 없으면 {}(키 자체를 만들지 않는다). */
export function skippedLongNamesPart(skips: LongNameSkips): { skippedLongNames?: SkippedLongNames } {
  if (skips.entityKeys.size === 0) return {};
  return { skippedLongNames: { entities: skips.entityKeys.size, relations: skips.edges.size } };
}

/** 건너뛴 것이 있으면 수만 담은 경고 한 줄을 남긴다(이름은 싣지 않는다 — 로그가 긴 이름으로 채워지지 않게). */
export function warnLongNameSkips(skips: LongNameSkips, label: string): void {
  if (skips.entityKeys.size === 0) return;
  console.warn(
    `[${label}] 이름이 ${MAX_ENTITY_NAME_LENGTH}자를 넘는 엔티티 ${skips.entityKeys.size}개와 그 관계 ${skips.edges.size}개를 적재하지 않고 건너뛰었습니다.`,
  );
}
