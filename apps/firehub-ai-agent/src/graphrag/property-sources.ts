// 노드 속성값마다의 출처(propertySources) — 항목 모양과, 속성을 쓰는 질의 안에서 목록을 함께 고치는 Cypher 절 (WD-1864).
// 왜: 속성은 한 번 저장되면 지워지지 않아, 어느 문서·표가 말한 값인지 남겨야 출처가 없어진 옛 값을 지울 수 있다.
// 항목은 `종류:데이터셋:묶음:속성명` 이다. 속성명은 마지막에 두어 ':' 가 들어가도 읽을 수 있다.
import neo4j from 'neo4j-driver';
import { safeStringListCypher } from './aliases-cypher.js';

/** 노드의 예약 속성 이름(글자 목록). */
export const PROPERTY_SOURCES_KEY = 'propertySources';

/** 문서 묶음에서 온 값의 접두. */
export const chunkSourcePrefix = (datasetId: number, chunkId: number): string => `c:${datasetId}:${chunkId}:`;
/** 표에서 온 값의 접두. */
export const tableSourcePrefix = (datasetId: number): string => `t:${datasetId}::`;
/** 어디서 왔는지 알 수 없는 값의 접두 — 이 항목이 있으면 다른 출처가 모두 사라져도 값을 남긴다. */
export const UNKNOWN_SOURCE_PREFIX = 'u:::';

export interface PropertySource { kind: 'c' | 't' | 'u'; datasetId?: number; chunkId?: number; property: string }

/** 항목 하나를 읽는다. 모양이 다르면 undefined. */
export function parsePropertySource(entry: string): PropertySource | undefined {
  const m = /^(?:c:(\d+):(\d+)|t:(\d+):|u::):([\s\S]+)$/.exec(entry);
  if (!m) return undefined;
  const [, chunkDataset, chunkId, tableDataset, property] = m;
  if (chunkDataset !== undefined) return { kind: 'c', datasetId: Number(chunkDataset), chunkId: Number(chunkId), property };
  if (tableDataset !== undefined) return { kind: 't', datasetId: Number(tableDataset), property };
  return { kind: 'u', property };
}

/** 항목이 가리키는 속성명. 모양이 다르면 undefined. */
export const sourceProperty = (entry: string): string | undefined => parsePropertySource(entry)?.property;

/** 동의어 병합에서 한 노드의 상태 — props 는 예약 속성을 뺀 사용자 속성, sources·corrected 는 그 노드의 출처 항목·정정 속성명 목록. */
export interface PropertyNode { props: Record<string, unknown>; sources: string[]; corrected: string[] }

// Cypher 의 = 처럼 값이 같은지 본다 — 저장된 INTEGER 3500(드라이버의 Integer 객체)과 숫자 3500 은 같다.
// 속성 쓰기 경로(문서 적재·표 투영·승인·정정)는 숫자와 글자만 저장한다.
export function sameValue(a: unknown, b: unknown): boolean {
  const plain = (v: unknown) => (neo4j.isInt(v) ? v.toNumber() : v);
  return plain(a) === plain(b);
}

/**
 * 동의어 병합에서 남는 노드(keeper)의 출처 목록을 만든다 (WD-1864) — 병합 뒤 남는 값을 말한 출처만, 빠짐없이 적는다.
 * - 지워지는 노드의 정정값이 옮겨지면(synonym-merge 의 CARRY_CORRECTED 와 같은 조건) 지워지는 노드의 항목을 쓰고,
 *   그 밖에는 남는 노드의 항목을 둔다. 버려지는 값의 항목은 옮기지 않는다.
 * - 두 값이 같으면 다른 쪽 항목도 더한다. 한쪽만 기록이 있고 기록 없는 쪽이 정정값도 아니면 알 수 없음을 더한다 —
 *   누가 말했는지 모르는 값을 다른 쪽 출처가 사라질 때 함께 지우지 않으려는 것이다.
 */
export function mergePropertySources(keeper: PropertyNode, loser: PropertyNode): string[] {
  const entriesOf = (node: PropertyNode, property: string) =>
    node.sources.filter((entry) => sourceProperty(entry) === property);
  const has = (node: PropertyNode, property: string) => Object.hasOwn(node.props, property);
  const moved = new Set(loser.corrected.filter(
    (p) => has(loser, p) && (!keeper.corrected.includes(p) || !has(keeper, p)),
  ));

  const merged: string[] = [];
  for (const property of new Set([...Object.keys(keeper.props), ...moved])) {
    const [winner, other] = moved.has(property) ? [loser, keeper] : [keeper, loser];
    const own = entriesOf(winner, property);
    merged.push(...own);
    if (!has(winner, property) || !has(other, property) || !sameValue(winner.props[property], other.props[property])) {
      continue;
    }
    const added = entriesOf(other, property);
    merged.push(...added);
    const unrecorded = own.length === 0 ? winner : other;
    if ((own.length === 0) !== (added.length === 0) && !unrecorded.corrected.includes(property)) {
      merged.push(UNKNOWN_SOURCE_PREFIX + property);
    }
  }
  return [...new Set(merged)];
}

// 항목에서 속성명(네 번째 조각부터 다시 이은 것)을 꺼내는 식. 조각이 모자란 항목은 null 이라 어느 속성과도 맞지 않는다.
// 끝 글자 비교(ENDS WITH)를 쓰지 않는 이유: 「비고:기타」의 항목이 「기타」의 것으로 잡힌다.
function propertyOfCypher(entry: string): string {
  return `reduce(name = split(${entry}, ':')[3], part IN split(${entry}, ':')[4..] | name + ':' + part)`;
}

/**
 * 속성을 쓰기 직전(값과 correctedProperties 가 바뀌기 전, 노드 쓰기 락을 잡은 뒤)에 넣는 절 — 이번에 쓰는 속성의 출처를 고친다.
 * - 값이 없었거나 다르면: 그 속성의 옛 항목을 빼고 이번 출처만 적는다.
 * - 값이 같으면: 이번 출처를 더한다. 기록도 정정 표시도 없는 값이고 노드의 출처가 이번 출처만이 아니면(ownNodeExpr 거짓)
 *   알 수 없음도 적는다 — 누가 말했는지 모르는 값을 이번 출처가 사라질 때 함께 지우지 않으려는 것이다.
 * - 표 투영(keepsCorrected)이 정정값과 다른 값을 가져오면 값이 지켜지므로 항목도 그대로 둔다.
 * 쓰는 속성이 없으면 아무것도 쓰지 않고, 목록이 비면 속성을 없앤다.
 *
 * propsExpr 은 쓸 속성 맵 식(null 가능), prefixesExpr 은 이번 출처 접두 목록 식, ownNodeExpr 은 「노드 출처가 모두 이번 출처의 것」 식이다.
 */
export function recordSourcesCypher(nodeVar: string, opts: {
  propsExpr: string; prefixesExpr: string; ownNodeExpr: string; keepsCorrected: boolean;
}): string {
  const { propsExpr, prefixesExpr, ownNodeExpr, keepsCorrected } = opts;
  const current = safeStringListCypher(nodeVar, PROPERTY_SOURCES_KEY);
  const corrected = safeStringListCypher(nodeVar, 'correctedProperties');
  // 값이 지금과 같은가 — 저장된 값이 없으면 거짓이다. 정수로 저장된 3500 과 3500.0 은 같다.
  const same = `coalesce(${nodeVar}[p] = ${propsExpr}[p], false)`;
  const protectedByCorrection = keepsCorrected
    ? ` AND NOT (p IN ${corrected} AND ${nodeVar}[p] IS NOT NULL AND NOT ${same})`
    : '';
  const written = `[p IN keys(coalesce(${propsExpr}, {})) WHERE ${propsExpr}[p] IS NOT NULL${protectedByCorrection}]`;
  const changed = `[p IN written WHERE NOT ${same}]`;
  const unknown = `[p IN written WHERE ${same} AND NOT p IN ${corrected} `
    + `AND NOT any(x IN ${current} WHERE coalesce(${propertyOfCypher('x')} = p, false)) AND NOT (${ownNodeExpr}) `
    + `| '${UNKNOWN_SOURCE_PREFIX}' + p]`;
  const added = `reduce(acc = [], p IN written | acc + [s IN ${prefixesExpr} | s + p]) + ${unknown}`;
  const kept = `[x IN ${current} WHERE NOT coalesce(${propertyOfCypher('x')} IN changed, false)]`;
  // FOREACH 는 WITH 없이 중간 값을 담는 자리다 — 한 항목 목록 안의 [name IN [식] | ...] 로 written·changed 를 묶는다.
  return `FOREACH (next IN
         [w IN [${written}] WHERE size(w) > 0 |
           head([written IN [w] |
             head([changed IN [${changed}] |
               reduce(acc = ${kept}, a IN ${added} | CASE WHEN a IN acc THEN acc ELSE acc + a END)])])] |
         SET ${nodeVar}.${PROPERTY_SOURCES_KEY} = CASE WHEN size(next) = 0 THEN null ELSE next END)`;
}
