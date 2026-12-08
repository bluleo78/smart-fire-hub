import { getSectionTypeDef } from '@/lib/template-section-types';

import { type DropPosition, type FlatItem, samePath } from './useSectionTree';

/** 놓을 자리: 대상 행 경로 + 그 행의 앞·안·뒤. moveSection 의 (overPath, position) 인자와 같다. */
export interface DropTarget {
  overPath: number[];
  position: DropPosition;
}

/** 행에 그릴 표시: 그룹 전체 강조(inside) 또는 위/아래 줄(깊이만큼 들여씀). */
export type DropIndicator = { kind: 'inside' } | { kind: 'line'; edge: 'top' | 'bottom'; depth: number };

/** 경로가 prefix 로 시작하는지(같은 경로 포함) 확인한다. */
function startsWith(path: number[], prefix: number[]): boolean {
  return prefix.length <= path.length && prefix.every((v, i) => path[i] === v);
}

/** 보이는 행 목록에서 경로가 같은 행을 찾는다(없으면 undefined). */
function findRow(flatItems: FlatItem[], path: number[]): FlatItem | undefined {
  return flatItems.find((f) => samePath(f.path, path));
}

/**
 * 포인터 높이로 놓을 자리를 정한다.
 * 그룹 행(활성이 그룹이 아닐 때)은 위 25% 앞 · 가운데 50% 안 · 아래 25% 뒤,
 * 그 밖은 위/아래 반반. 행 밖이면 가까운 쪽(앞/뒤).
 */
export function positionFromPointer(args: {
  overIsGroup: boolean;
  activeIsGroup: boolean;
  pointerY: number;
  rect: { top: number; height: number };
}): DropPosition {
  const { overIsGroup, activeIsGroup, pointerY, rect } = args;
  if (pointerY < rect.top) return 'before';
  if (pointerY > rect.top + rect.height) return 'after';
  const ratio = rect.height > 0 ? (pointerY - rect.top) / rect.height : 0.5;
  // 그룹은 그룹 안에 넣을 수 없어(최대 1단계 그룹) inside 후보에서 뺀다
  if (overIsGroup && !activeIsGroup) {
    if (ratio < 0.25) return 'before';
    if (ratio < 0.75) return 'inside';
    return 'after';
  }
  return ratio < 0.5 ? 'before' : 'after';
}

/**
 * 마우스로 끌 때의 최종 놓을 자리. 자기 자신·자기 하위 위는 무효(null).
 * 그룹을 다른 그룹의 하위 행 위로 끌면 그룹은 중첩할 수 없으므로 그 루트 조상 뒤로 보정한다.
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
    // 그룹은 그룹 안으로 못 들어가므로 하위 행 위는 그 루트 조상 뒤로, 그룹 위 inside 는 뒤로 보정한다
    if (overPath.length > 1) return { overPath: overPath.slice(0, 1), position: 'after' };
    if (position === 'inside') return { overPath, position: 'after' };
  }
  return { overPath, position };
}

/**
 * 키보드로 고를 수 있는 놓을 자리를 화면 순서대로 만든다.
 * 보이는 행(flatItems)만으로 트리를 복원해 각 부모의 틈(parent,k)을 순회한다.
 * 틈 표현: 끝이면 마지막 형제 뒤, 앞 형제가 그룹이면 그 그룹 뒤(줄이 그룹 블록 아래에 그려지게),
 * 그 밖은 k번째 형제 앞. 보이는 하위가 없는 그룹(접힘·빈 그룹)은 inside 자리를 낸다.
 * 활성의 원래 자리 직후 틈은 같은 위치라 빼고, 원래 자리는 startIndex 로 돌려준다.
 * 원래 자리를 못 찾으면(그룹 안에 중첩된 그룹처럼 순회하지 않는 단계) startIndex 는 -1 이다.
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
    for (let k = 0; k <= siblings.length; k++) {
      const isActiveNext = parentKey === activeParentKey && k === activeIndex + 1;
      if (!isActiveNext) {
        // 마지막 틈이거나 앞 형제가 그룹이면 「앞 형제 뒤」(줄이 그룹 블록 아래에 그려지게), 아니면 「다음 형제 앞」
        const target: DropTarget =
          k === siblings.length || (k > 0 && isGroup(siblings[k - 1]))
            ? { overPath: siblings[k - 1].path, position: 'after' }
            : { overPath: siblings[k].path, position: 'before' };
        if (parentKey === activeParentKey && k === activeIndex) startIndex = slots.length;
        slots.push(target);
      }
      if (k < siblings.length && isGroup(siblings[k]) && !activeIsGroup) {
        const childKey = siblings[k].path.join('.');
        if (byParent.has(childKey)) walkLevel(childKey);
        else slots.push({ overPath: siblings[k].path, position: 'inside' });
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
  const name = row.section.label?.trim() || getSectionTypeDef(row.section.type)?.label || row.section.type;
  return `「${name}」 ${SLOT_SUFFIX[target.position]}`;
}
