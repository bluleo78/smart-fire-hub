// 지운 표 데이터셋의 내용이 남았는지 가릴 수 없는 노드의 판정(WD-2041) — dataset-cleanup.ts 가 이 노드의 출처를 떼지 않아 열람을 계속 막는다.
import { toStringList } from './aliases-cypher.js';
import { toPrunableNode, type PrunableNode } from './property-cleanup.js';
import { parsePropertySource } from './property-sources.js';

/**
 * 이 노드에 누가 말했는지 알 수 없는 값이 있는가 — 살아 있는 출처의 기록이 없고, 지운 데이터셋(deleted)의 기록만으로 지워지지도 않는 값이다
 * (기록이 없는 옛 값, 알 수 없음 표시만 남는 값). 지운 표의 값일 수 있다. 사람이 정정한 값은 사람이 말한 것이라 뺀다.
 */
export function hasUnattributedValue(node: PrunableNode, deleted: ReadonlySet<number>): boolean {
  const sources = node.sources.map(parsePropertySource);
  return Object.keys(node.props).some((property) => {
    if (node.corrected.includes(property)) return false;
    const mine = sources.filter((s) => s?.property === property);
    if (mine.some((s) => s!.kind !== 'u' && !deleted.has(s!.datasetId!))) return false;
    return mine.length === 0 || mine.some((s) => s!.kind === 'u');
  });
}

/**
 * 살아 있는 출처와 함께 쓰는 노드인데 지운 데이터셋의 내용이 남았는지 가릴 수 없는가. 별칭에는 출처 기록이 없어(병합하면 없앤 노드의
 * 이름이 별칭으로 남는다) 별칭이 있으면 가릴 수 없다고 본다. 이런 노드의 출처를 떼면 다음 정리 때 되짚을 수 없다.
 * 남은 출처가 모두 지운 데이터셋이면 노드째 지우므로 가릴 것이 없다.
 *
 * all 은 노드 속성 전체다 — 노드를 잠근 뒤에 읽은 값이어야 한다. 잠그기 전에 판단하면 그 사이의 반영·병합을 놓친다.
 */
export function isUndecidable(key: string, type: string, all: Record<string, unknown>, deleted: ReadonlySet<number>): boolean {
  const tables = Array.isArray(all.sourceDatasetIds) ? all.sourceDatasetIds : [];
  // sourceChunkIds 는 빈 목록이어도 출처다(table-cleanup.ts 맨 위 주석). 데이터셋 번호는 INTEGER 객체이거나 FLOAT 이다.
  const shared = all.sourceChunkIds != null || tables.some((id) => !deleted.has(Number(id)));
  if (!shared) return false;
  return toStringList(all.aliases).length > 0 || hasUnattributedValue(toPrunableNode(key, type, all), deleted);
}
