import { sectionDisplayName } from '@/lib/template-section-types';

import { canHoldChildren, type DropPosition, type FlatItem, groupMayMoveTo, samePath } from './useSectionTree';

/** 놓을 자리: 대상 행 경로 + 그 행의 앞·안·뒤. moveSection 의 (overPath, position) 인자와 같다. */
export interface DropTarget {
  overPath: number[];
  position: DropPosition;
}

/** 행에 그릴 표시: 그룹 전체 강조(inside) 또는 위/아래 줄(깊이만큼 들여씀). */
export type DropIndicator = { kind: 'inside' } | { kind: 'line'; edge: 'top' | 'bottom'; depth: number };

/** 경로가 prefix 로 시작하는지(같은 경로 포함) 확인한다 — 지우는 행과 그 후손을 가려내는 SectionTreeBuilder 도 같은 비교를 쓴다(WD-1382). */
export function startsWith(path: number[], prefix: number[]): boolean {
  return prefix.length <= path.length && prefix.every((v, i) => path[i] === v);
}

/** 보이는 행 목록에서 경로가 같은 행을 찾는다(없으면 undefined). */
function findRow(flatItems: FlatItem[], path: number[]): FlatItem | undefined {
  return flatItems.find((f) => samePath(f.path, path));
}

/**
 * 포인터 높이로 놓을 자리를 정한다.
 * 「안」을 받을 수 있는 그룹 행(활성이 그룹이 아닐 때)은 위 25% 앞 · 가운데 50% 안 · 아래 25% 뒤,
 * 그 밖은 위/아래 반반. 행 밖이면 가까운 쪽(앞/뒤).
 */
export function positionFromPointer(args: {
  /** over 가 그룹이고 하위를 더 받을 수 있는지(canHoldChildren) — 최대 깊이의 그룹은 「안」 자리가 없다 */
  overAcceptsInside: boolean;
  activeIsGroup: boolean;
  pointerY: number;
  rect: { top: number; height: number };
}): DropPosition {
  const { overAcceptsInside, activeIsGroup, pointerY, rect } = args;
  if (pointerY < rect.top) return 'before';
  if (pointerY > rect.top + rect.height) return 'after';
  const ratio = rect.height > 0 ? (pointerY - rect.top) / rect.height : 0.5;
  // 끌기로는 그룹을 다른 그룹 안에 넣지 않으므로(groupMayMoveTo) 활성이 그룹이면 inside 후보에서 뺀다
  if (overAcceptsInside && !activeIsGroup) {
    if (ratio < 0.25) return 'before';
    if (ratio < 0.75) return 'inside';
    return 'after';
  }
  return ratio < 0.5 ? 'before' : 'after';
}

/**
 * 마우스로 끌 때의 최종 놓을 자리. 자기 자신·자기 하위 위는 무효(null).
 * 그룹은 루트나 지금 부모 안에만 둘 수 있으므로(groupMayMoveTo), 그 밖 단계의 행 위로 끌면
 * 그런 부모 아래에 있는 가장 가까운 조상의 뒤로 보정한다. 그룹 위 inside 는 뒤로 보정한다.
 */
export function mouseDropTarget(
  flatItems: FlatItem[],
  activePath: number[],
  overPath: number[],
  position: DropPosition,
): DropTarget | null {
  if (startsWith(overPath, activePath)) return null;
  const active = findRow(flatItems, activePath);
  if (active?.section.type === 'group') {
    let target = overPath;
    while (!groupMayMoveTo(activePath, target.slice(0, -1))) target = target.slice(0, -1);
    if (target !== overPath || position === 'inside') return { overPath: target, position: 'after' };
  } else if (position === 'inside' && !canHoldChildren(overPath)) {
    // 최대 깊이의 그룹은 하위를 받을 수 없다 — 놓은 뒤 깊이 검사로 거절되지 않게 뒤로 보정한다
    return { overPath, position: 'after' };
  }
  return { overPath, position };
}

/**
 * 키보드로 고를 수 있는 놓을 자리를 화면 순서대로 만든다.
 * 보이는 행(flatItems)만으로 트리를 복원해 각 부모의 틈(parent,k)을 순회한다.
 * 틈 표현: 끝이면 마지막 형제 뒤, 앞 형제가 그룹이면 그 그룹 뒤(줄이 그룹 블록 아래에 그려지게),
 * 그 밖은 k번째 형제 앞. 보이는 하위가 없는 그룹(접힘·빈 그룹)은 하위를 더 받을 수 있을 때만 inside 자리를 낸다.
 * 활성이 그룹이면 루트와 지금 부모 단계의 틈만 낸다(groupMayMoveTo) — 지금 부모까지 내려가는 길의 그룹만 따라 들어간다.
 * 활성의 원래 자리 직후 틈은 같은 위치라 빼고, 원래 자리는 startIndex 로 돌려준다.
 * 원래 자리를 못 찾으면(접힌 그룹 안처럼 보이지 않는 단계) startIndex 는 -1 이다.
 */
export function buildKeyboardSlots(
  flatItems: FlatItem[],
  activePath: number[],
): { slots: DropTarget[]; startIndex: number } {
  const active = findRow(flatItems, activePath);
  const activeIsGroup = active?.section.type === 'group';

  // 부모 경로 문자열 -> 보이는 자식 행들(화면 순서)
  const byParent = new Map<string, FlatItem[]>();
  for (const item of flatItems) {
    const parentKey = item.path.slice(0, -1).join('.');
    const list = byParent.get(parentKey);
    if (list) list.push(item);
    else byParent.set(parentKey, [item]);
  }

  const slots: DropTarget[] = [];
  let startIndex = -1;
  const activeParentKey = activePath.slice(0, -1).join('.');
  const activeIndex = activePath[activePath.length - 1];

  const isGroup = (item: FlatItem) => item.section.type === 'group';

  const walkLevel = (parentKey: string) => {
    const siblings = byParent.get(parentKey) ?? [];
    // 그룹을 끌 때는 루트·지금 부모 단계만 놓을 자리다 — 지나가는 중간 단계는 틈을 내지 않는다
    const emit = !activeIsGroup || parentKey === '' || parentKey === activeParentKey;
    for (let k = 0; k <= siblings.length; k++) {
      const isActiveNext = parentKey === activeParentKey && k === activeIndex + 1;
      if (emit && !isActiveNext) {
        // 마지막 틈이거나 앞 형제가 그룹이면 「앞 형제 뒤」(줄이 그룹 블록 아래에 그려지게), 아니면 「다음 형제 앞」
        const target: DropTarget =
          k === siblings.length || (k > 0 && isGroup(siblings[k - 1]))
            ? { overPath: siblings[k - 1].path, position: 'after' }
            : { overPath: siblings[k].path, position: 'before' };
        if (parentKey === activeParentKey && k === activeIndex) startIndex = slots.length;
        slots.push(target);
      }
      if (k < siblings.length && isGroup(siblings[k])) {
        const childKey = siblings[k].path.join('.');
        if (activeIsGroup) {
          // 지금 부모로 가는 길의 그룹만 따라 들어간다(그 밖 그룹 안은 그룹을 둘 수 없다)
          if (startsWith(activePath.slice(0, -1), siblings[k].path) && byParent.has(childKey)) walkLevel(childKey);
        } else if (byParent.has(childKey)) walkLevel(childKey);
        else if (canHoldChildren(siblings[k].path)) slots.push({ overPath: siblings[k].path, position: 'inside' });
      }
    }
  };
  walkLevel('');
  return { slots, startIndex };
}

/** 자리 인덱스를 delta 만큼 옮기되 0..length-1 범위로 자른다. */
export function stepSlot(index: number, length: number, delta: 1 | -1): number {
  return Math.min(Math.max(index + delta, 0), Math.max(length - 1, 0));
}

/**
 * 놓을 자리를 행별 표시로 바꾼다(키는 행 path 의 `join('.')`).
 * after 가 보이는 하위를 가진 그룹이면 줄을 마지막 보이는 자손 행 아래에 그려 그룹 블록 뒤임을 보여 준다.
 */
export function indicatorFor(target: DropTarget | null, flatItems: FlatItem[]): Map<string, DropIndicator> {
  const result = new Map<string, DropIndicator>();
  if (!target) return result;
  const row = findRow(flatItems, target.overPath);
  if (!row) return result;
  if (target.position === 'inside') {
    result.set(row.path.join('.'), { kind: 'inside' });
  } else if (target.position === 'before') {
    result.set(row.path.join('.'), { kind: 'line', edge: 'top', depth: row.depth });
  } else {
    let last = row;
    for (const item of flatItems) {
      if (item.path.length > row.path.length && startsWith(item.path, row.path)) last = item;
    }
    result.set(last.path.join('.'), { kind: 'line', edge: 'bottom', depth: row.depth });
  }
  return result;
}

/** 놓을 자리별 낭독 끝말 */
const SLOT_SUFFIX: Record<DropPosition, string> = { before: '앞', after: '뒤', inside: '안' };

/** 스크린리더용 낭독 문구: 「라벨」 앞/뒤/안. 라벨이 비면 화면에 보이는 종류 이름(없으면 type)을 쓴다. */
export function describeSlot(target: DropTarget, flatItems: FlatItem[]): string {
  const row = findRow(flatItems, target.overPath);
  // 행이 없으면 「」 앞 같은 빈 낭독이 되지 않도록 비운다
  if (!row) return '';
  const name = sectionDisplayName(row.section);
  return `「${name}」 ${SLOT_SUFFIX[target.position]}`;
}
