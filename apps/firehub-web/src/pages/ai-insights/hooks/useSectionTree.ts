import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';

import type { SectionType,TemplateSection } from '@/api/proactive';
import { flattenSections, MAX_SECTION_DEPTH, validateSectionDepth } from '@/lib/template-section-types';

import { hasRowId, keepRowId, rowIdOf } from './sectionRowId';

export interface FlatItem {
  section: TemplateSection;
  depth: number;
  parentKey: string | null;
  /**
   * 루트부터의 인덱스 경로 (예: [1, 0] = 두 번째 최상위 섹션의 첫 자식) — #361
   * key는 중복될 수 있어 노드를 유일하게 가리키지 못하므로, 삭제 같은 파괴적 동작은
   * 이 경로를 기준으로 수행한다.
   */
  path: number[];
}

/**
 * 이전 트리의 행 id 를 새 트리가 이어받게 한다 (WD-1265).
 * JSON 탭 왕복처럼 같은 내용이 새 객체로 다시 들어오면 행 id 가 새로 매겨져 선택·접힘이 풀리므로,
 * 같은 path 에 key·type 이 같은 노드가 있고 새 노드가 아직 행 id 를 받지 않았으면 이어받게 한다.
 * (이미 id 가 있는 노드는 이동·수정으로 만든 것이라 건드리지 않는다.)
 * 재사용 객체와 새 객체가 섞인 트리에서 같은 id 가 두 행에 붙지 않도록(WD-1263 재발 방지),
 * 새 트리에 이미 쓰인 id 와 이미 넘겨 준 id 는 다시 주지 않는다.
 * gone 이 있으면 prev 에서 못 이은 노드를 앞서 사라진 행(key → 노드)에서 한 번 더 찾는다 (WD-2098).
 */
function carryOverRowIds(prev: TemplateSection[], next: TemplateSection[], gone?: Map<string, TemplateSection>): void {
  // 새 트리에서 쓰일 id — 이미 id 를 가진 노드와, 앞 트리에서 그대로 넘어온(재사용된) 객체의 id.
  // 재사용 객체는 아직 id 가 없어도 지금 정해 둔다 — 안 그러면 같은 key·type 의 새 객체가 그 객체의 id 를 받아
  // 두 행이 같은 id 를 갖는다(WD-1265 리뷰 후속, WD-1263 재발). rowIdOf 는 id 를 새로 만들므로 그 밖의 노드는 읽지 않는다.
  const prevNodes = new Set(flattenSections(prev));
  const used = new Set<string>();
  flattenSections(next).forEach((node) => {
    if (hasRowId(node) || prevNodes.has(node)) used.add(rowIdOf(node));
  });
  carryLevel(prev, next, used);
  carryByUniqueKey(prev, next, used);
  if (!gone) return;
  flattenSections(next).forEach((node) => {
    const old = gone.get(node.key);
    if (old && old.type === node.type) adoptRowId(old, node, used);
  });
}

/**
 * path 로 못 이은 새 노드를 key 로 한 번 더 잇는다 (WD-1265).
 * JSON 탭에서 앞쪽에 섹션을 넣거나 빼거나 순서를 바꾸면 뒤 행의 path 가 모두 밀려 path 맞춤이 실패하는데,
 * 예전(key 기준 상태)에는 이때도 선택·접힘이 남았다. 이전 트리에서 key 가 하나뿐인 노드만 대상으로 삼아
 * 중복 key(#361)가 엉뚱한 행으로 이어지지 않게 하고, type 이 같을 때만 잇는다.
 */
function carryByUniqueKey(prev: TemplateSection[], next: TemplateSection[], used: Set<string>): void {
  const byKey = new Map<string, TemplateSection | null>();
  flattenSections(prev).forEach((node) => {
    // 두 번 나온 key 는 null 로 막아 둔다 — 어느 행인지 정할 수 없다
    byKey.set(node.key, byKey.has(node.key) ? null : node);
  });
  flattenSections(next).forEach((node) => {
    const old = byKey.get(node.key);
    if (old && old.type === node.type) adoptRowId(old, node, used);
  });
}

/**
 * 새 노드가 아직 행 id 가 없고 옛 노드의 id 가 아직 아무 데도 쓰이지 않았을 때만 옛 id 를 넘겨 준다 (WD-1265).
 * path 잇기·key 잇기가 같은 규칙을 쓰게 한 곳에 둔다 — 같은 id 가 두 행에 붙지 않게(WD-1263 재발 방지).
 */
function adoptRowId(old: TemplateSection, node: TemplateSection, used: Set<string>): void {
  if (hasRowId(node)) return;
  const oldId = rowIdOf(old);
  if (used.has(oldId)) return;
  keepRowId(old, node);
  used.add(oldId);
}

/** carryOverRowIds 의 재귀 본체 — used 는 트리 전체에서 공유한다 */
function carryLevel(prev: TemplateSection[], next: TemplateSection[], used: Set<string>): void {
  next.forEach((node, i) => {
    const old = prev[i];
    if (!old || old === node) return;
    // 부모가 같은 섹션(key·type 일치)일 때만 이어받고 자식으로 내려간다 — 다른 그룹의 자식이 id 를 얻지 않게
    if (old.key !== node.key || old.type !== node.type) return;
    adoptRowId(old, node, used);
    if (node.children && old.children) carryLevel(old.children, node.children, used);
  });
}

/** 행 id 로 노드를 찾는다 — 없으면 null */
function findByRowId(items: TemplateSection[], rowId: string): TemplateSection | null {
  return flattenSections(items).find((s) => rowIdOf(s) === rowId) ?? null;
}

/** 접힘 집합에서 트리에 남아 있는 행 id 만 남긴다 — 바뀐 것이 없으면 같은 Set 을 돌려 다시 그리지 않는다 */
function keepIdsIn(ids: Set<string>, items: TemplateSection[]): Set<string> {
  if (ids.size === 0) return ids;
  const present = new Set(flattenSections(items).filter(hasRowId).map(rowIdOf));
  const kept = new Set([...ids].filter((id) => present.has(id)));
  return kept.size === ids.size ? ids : kept;
}

/** 노드와 그 하위 중 행 id 가 rowId 인 것이 있는지 */
function containsRowId(section: TemplateSection, rowId: string): boolean {
  return findByRowId([section], rowId) !== null;
}

/**
 * 섹션 트리 상태 훅 — 선택·접힘·수정·하위 추가를 섹션 key 가 아닌 행 id(rowIdOf)로 다룬다 (WD-1265).
 * key 는 옛 데이터에서 겹칠 수 있어(#361) key 로 고르면 같은 key 의 다른 행까지 따라 움직였다.
 */
export function useSectionTree(initialSections: TemplateSection[]) {
  const [sections, setSectionsRaw] = useState<TemplateSection[]>(initialSections);
  const [selectedRowId, setSelectedRowId] = useState<string | null>(null);
  const [collapsedRowIds, setCollapsedRowIds] = useState<Set<string>>(new Set());

  // 마지막으로 그려진 트리 — setSections 가 행 id 를 이을 기준. 렌더 때 잡힌 sections 를 쓰면 「다시 불러오기」처럼
  // await 뒤에 부를 때 가져오기 전의 낡은 트리로 잇게 된다 (리뷰 후속)
  const latestSections = useRef(sections);
  useLayoutEffect(() => {
    latestSections.current = sections;
  }, [sections]);

  /** 새 트리를 넣고 접힘 집합에는 keep 에 있는 행 id 만 남긴다 — 행 id 잇기는 부르는 쪽이 먼저 한다 */
  const commitTree = useCallback((next: TemplateSection[], keep = next) => {
    latestSections.current = next;
    setSectionsRaw(next);
    setCollapsedRowIds((prev) => keepIdsIn(prev, keep));
  }, []);

  /**
   * 통째로 바꿔 넣되 앞 트리의 행 id 를 이어받는다 (WD-1265).
   * 행 id 잇기(WeakMap 쓰기)는 setState updater 안에서 하지 않는다 — updater 는 두 번 돌거나 버려진 렌더의 prev 로
   * 돌 수 있다(리뷰 후속). 잇기는 같은 입력에 같은 결과라 페이지가 렌더 중에 부르는 경우(StrictMode 두 번 렌더)도 결과가 바뀌지 않는다.
   * 접힘 집합에서는 새 트리에 없는 id 를 지운다 — 남겨 두면 뒤에 그 id 를 이어받은 그룹이 접힌 채 열린다.
   */
  const setSections = useCallback(
    (next: TemplateSection[]) => {
      carryOverRowIds(latestSections.current, next);
      commitTree(next);
    },
    [commitTree],
  );

  // JSON 을 치는 동안 사라진 행(key → 마지막 노드) — setTypedSections 만 쓴다 (WD-2098)
  const goneRows = useRef(new Map<string, TemplateSection>());

  /**
   * JSON 탭에서 친 글로 트리를 바꾼다 (WD-2098). 칠 때마다 불려 「잘라내기 → 붙여넣기」·「key 고쳤다 되돌리기」의
   * 중간 글도 들어오므로, 친 글에서 사라진 행을 기억해 두고 같은 key·type 으로 돌아오면 그 행 id 를 이어받게 한다.
   * 돌아올 수 있는 행의 접힘은 지우지 않는다.
   */
  const setTypedSections = useCallback(
    (next: TemplateSection[]) => {
      const prev = latestSections.current;
      const gone = goneRows.current;
      carryOverRowIds(prev, next, gone);
      const kept = new Set(flattenSections(next).filter(hasRowId).map(rowIdOf));
      flattenSections(prev).forEach((node) => {
        if (hasRowId(node) && !kept.has(rowIdOf(node))) gone.set(node.key, node);
      });
      commitTree(next, [...next, ...gone.values()]);
    },
    [commitTree],
  );

  // 선택은 state setter 를 그대로 쓴다(안정된 참조라 감쌀 필요 없음)
  const selectSection = setSelectedRowId;

  // DFS flatten for dnd-kit — produces visible items respecting collapsed state
  const flatItems = useMemo<FlatItem[]>(() => {
    const result: FlatItem[] = [];
    function walk(items: TemplateSection[], depth: number, parentKey: string | null, base: number[]) {
      items.forEach((item, index) => {
        const path = [...base, index];
        result.push({ section: item, depth, parentKey, path });
        if (item.type === 'group' && item.children && !collapsedRowIds.has(rowIdOf(item))) {
          walk(item.children, depth + 1, item.key, path);
        }
      });
    }
    walk(sections, 0, null, []);
    return result;
  }, [sections, collapsedRowIds]);

  // 선택된 섹션 — 행 id 로 찾는다(노드가 없어지면 null)
  const selectedSection = useMemo<TemplateSection | null>(() => {
    if (!selectedRowId) return null;
    return findByRowId(sections, selectedRowId);
  }, [sections, selectedRowId]);

  // Generate unique key
  const generateKey = useCallback(
    (type: string): string => {
      const allKeys = flattenSections(sections).map((s) => s.key);
      let counter = 1;
      let key = `${type}_${counter}`;
      while (allKeys.includes(key)) {
        counter++;
        key = `${type}_${counter}`;
      }
      return key;
    },
    [sections],
  );

  // Add section — 부모는 행 id 로 가리키고, 새 섹션 객체의 행 id 를 골라 둔다 (WD-1265)
  const addSection = useCallback(
    (type: SectionType, parentRowId?: string) => {
      const key = generateKey(type);
      const newSection: TemplateSection = {
        key,
        type,
        label: type === 'group' ? '새 그룹' : type === 'divider' ? '구분선' : `새 ${type} 섹션`,
        ...(type === 'group' ? { children: [] } : {}),
        ...(type === 'divider' ? { static: true } : {}),
      };

      setSectionsRaw((prev) => {
        if (!parentRowId) return [...prev, newSection];
        return addToParent(prev, parentRowId, newSection);
      });
      setSelectedRowId(rowIdOf(newSection));
    },
    [generateKey],
  );

  /**
   * 섹션 삭제 — 인덱스 경로로 **정확히 그 노드 하나만** 제거한다 (#361).
   * key 기준 필터는 중복 키가 존재할 때 무관한 섹션까지 함께 지워 무음 유실을 일으켰다.
   */
  const removeSection = useCallback(
    (path: number[]) => {
      // 삭제 대상이거나 그 하위에 선택 노드가 있었다면 선택 해제 (WD-1265)
      const target = getAtPath(sections, path);
      if (target && selectedRowId && containsRowId(target, selectedRowId)) setSelectedRowId(null);
      // 지운 행과 그 하위의 id 는 접힘 집합에서도 뺀다 — 지운 뒤 트리에 남은 id 만 남긴다 (리뷰 후속)
      setCollapsedRowIds((prev) => keepIdsIn(prev, removeAtPath(sections, path)));
      setSectionsRaw((prev) => removeAtPath(prev, path));
    },
    [sections, selectedRowId],
  );

  // Update section properties
  // 행 id 로 고쳐 key 가 같은 다른 행은 건드리지 않고, key 를 바꿔도 선택이 유지된다 (WD-1265)
  const updateSection = useCallback((rowId: string, patch: Partial<TemplateSection>) => {
    setSectionsRaw((prev) => updateInTree(prev, rowId, patch));
  }, []);

  // 섹션 이동 (dnd-kit onDragEnd) — 놓을 자리(over 의 앞·안·뒤)를 호출자가 정한다 (WD-1261)
  // 이동 대상은 key 가 아니라 행 path 로 가리킨다 — key 가 겹쳐도(#361) 끌던 그 행이 옮겨진다(WD-1263)
  const moveSection = useCallback((activePath: number[], overPath: number[], position: DropPosition) => {
    setSectionsRaw((prev) => {
      const moved = moveSectionInTree(prev, activePath, overPath, position);
      if (!validateSectionDepth(moved)) {
        toast.error(`최대 ${MAX_SECTION_DEPTH}단계까지 중첩 가능합니다.`);
        return prev;
      }
      return moved;
    });
  }, []);

  // Toggle collapsed — 행 id 기준이라 key 가 같은 그룹이 함께 접히지 않는다 (WD-1265)
  const toggleCollapsed = useCallback((rowId: string) => {
    setCollapsedRowIds((prev) => {
      const next = new Set(prev);
      if (next.has(rowId)) next.delete(rowId);
      else next.add(rowId);
      return next;
    });
  }, []);

  // 그 경로의 행이 보이도록 접힌 조상 그룹만 편다 — 저장이 막힌 섹션으로 데려갈 때 쓴다(WD-1992).
  // 그 행 자신과 다른 그룹의 접힘은 그대로 둔다.
  const expandAncestors = useCallback((path: number[]) => {
    const ancestorIds = path.slice(0, -1).flatMap((_, i) => {
      const node = getAtPath(latestSections.current, path.slice(0, i + 1));
      return node ? [rowIdOf(node)] : [];
    });
    setCollapsedRowIds((prev) => {
      // 펼 것이 없으면 같은 Set 을 돌려 다시 그리지 않는다
      if (!ancestorIds.some((id) => prev.has(id))) return prev;
      return new Set([...prev].filter((id) => !ancestorIds.includes(id)));
    });
  }, []);

  return {
    sections,
    setSections,
    setTypedSections,
    selectedRowId,
    selectSection,
    selectedSection,
    addSection,
    removeSection,
    updateSection,
    moveSection,
    toggleCollapsed,
    expandAncestors,
    collapsedRowIds,
    flatItems,
  };
}

// --- Tree manipulation helpers ---

// 행 id 가 일치하는 첫 그룹 하나에만 하위를 더한다 (WD-1265)
function addToParent(
  sections: TemplateSection[],
  parentRowId: string,
  newSection: TemplateSection,
): TemplateSection[] {
  return sections.map((s) => {
    if (rowIdOf(s) === parentRowId && s.type === 'group') {
      return keepRowId(s, { ...s, children: [...(s.children || []), newSection] });
    }
    if (s.children && containsRowId(s, parentRowId)) {
      return keepRowId(s, { ...s, children: addToParent(s.children, parentRowId, newSection) });
    }
    return s;
  });
}

/**
 * 인덱스 경로가 가리키는 노드를 반환한다. 경로가 유효하지 않으면 null (#361).
 */
export function getAtPath(sections: TemplateSection[], path: number[]): TemplateSection | null {
  if (path.length === 0) return null;
  let current: TemplateSection | undefined = sections[path[0]];
  for (let i = 1; i < path.length; i++) {
    if (!current?.children) return null;
    current = current.children[path[i]];
  }
  return current ?? null;
}

/**
 * 인덱스 경로가 가리키는 노드 **하나만** 제거한다 (#361).
 * key 기반 필터와 달리 동일 key가 여러 곳에 있어도 대상 외 노드는 보존된다.
 */
export function removeAtPath(sections: TemplateSection[], path: number[]): TemplateSection[] {
  if (path.length === 0) return sections;
  const [index, ...rest] = path;
  if (index < 0 || index >= sections.length) return sections;

  if (rest.length === 0) {
    return sections.filter((_, i) => i !== index);
  }

  const target = sections[index];
  if (!target.children) return sections;
  return sections.map((s, i) =>
    i === index ? keepRowId(s, { ...s, children: removeAtPath(s.children ?? [], rest) }) : s,
  );
}

// 행 id 가 일치하는 노드 하나만 바꾸고 조상은 행 id 를 이어받게 다시 만든다 (WD-1265)
function updateInTree(
  sections: TemplateSection[],
  rowId: string,
  patch: Partial<TemplateSection>,
): TemplateSection[] {
  return sections.map((s) => {
    if (rowIdOf(s) === rowId) return keepRowId(s, { ...s, ...patch });
    if (s.children && containsRowId(s, rowId)) {
      return keepRowId(s, { ...s, children: updateInTree(s.children, rowId, patch) });
    }
    return s;
  });
}

/** 두 경로가 같은지 */
/** 두 행 path 가 같은지 — 자리 계산·빌더도 같은 비교를 쓰도록 내보낸다 */
export const samePath = (a: number[], b: number[]) => a.length === b.length && a.every((v, i) => v === b[i]);

/**
 * 섹션 아래 모든 후손(접힌 그룹 안 포함) 수 — 그룹을 지울 때 함께 사라지는 개수를 확인 창·삭제 안내에 알리는 데 쓴다(WD-1382).
 */
export function countDescendants(section: TemplateSection): number {
  return (section.children ?? []).reduce((n, c) => n + 1 + countDescendants(c), 0);
}

/**
 * 이 path 의 그룹이 하위를 더 받을 수 있는지 — 하위는 path.length + 1 단계가 되므로 최대 깊이를 넘지 않아야 한다.
 * 3단계 그룹에 「안」 자리를 내놓고 놓은 뒤 깊이 검사로 거절하던 것을 막는다(WD-1261 리뷰 후속).
 */
export function canHoldChildren(path: number[]): boolean {
  return path.length + 1 <= MAX_SECTION_DEPTH;
}

/**
 * 그룹을 둘 수 있는 부모인지 — 루트, 또는 지금 들어 있는 부모(같은 단계 안 순서 바꾸기)만 허용한다.
 * 끌기로 그룹을 다른 그룹 안에 새로 넣지는 않지만, JSON 으로 만든 중첩 그룹은 제 부모 안에서 앞·뒤로 옮길 수 있어야 한다(WD-1261 리뷰 후속).
 */
export function groupMayMoveTo(activePath: number[], targetParent: number[]): boolean {
  return targetParent.length === 0 || samePath(targetParent, activePath.slice(0, -1));
}

/**
 * parentPath 가 가리키는 그룹(빈 배열이면 최상위)의 children 의 index 자리에 section 을 끼운다.
 * 그룹을 못 찾으면 그대로 돌려준다. 섹션 객체는 복사하지 않는다.
 */
export function insertAtPath(
  sections: TemplateSection[],
  parentPath: number[],
  index: number,
  section: TemplateSection,
): TemplateSection[] {
  if (parentPath.length === 0) {
    const next = [...sections];
    next.splice(index, 0, section);
    return next;
  }
  const [head, ...rest] = parentPath;
  const target = sections[head];
  if (!target) return sections;
  return sections.map((s, i) =>
    i === head ? keepRowId(s, { ...s, children: insertAtPath(s.children ?? [], rest, index, section) }) : s,
  );
}

/**
 * removed 자리의 노드를 빼고 나면 밀려나는 path 를 보정한다.
 * removed 가 path 의 앞 형제(같은 깊이, 같은 부모 아래)이면 그 깊이 인덱스를 1 줄인다 — 조상이거나 뒤 형제면 path 는 그대로다.
 */
export function shiftPathAfterRemoval(path: number[], removed: number[]): number[] {
  const depth = removed.length - 1;
  if (depth >= path.length) return path;
  for (let i = 0; i < depth; i++) if (path[i] !== removed[i]) return path;
  if (removed[depth] < path[depth]) {
    const next = [...path];
    next[depth] -= 1;
    return next;
  }
  return path;
}

/**
 * 이동 전후 트리가 같은 섹션들을 담고 있는지 — 섹션 key 의 다중집합(같은 key 의 개수까지)을 비교한다.
 * 이동은 섹션 자리만 바꾸므로 다중집합이 달라졌다면(삽입처를 못 찾아 사라짐, 하나를 잃고 하나가 중복됨 등)
 * 저장 시 데이터 손실이다 (WD-1262).
 */
export function keepsSameSections(before: TemplateSection[], after: TemplateSection[]): boolean {
  const a = flattenSections(before).map((s) => s.key).sort();
  const b = flattenSections(after).map((s) => s.key).sort();
  return a.length === b.length && a.every((k, i) => k === b[i]);
}

/** 놓을 자리 — over 행의 앞(before)·그룹 안 끝(inside)·뒤(after) (WD-1261) */
export type DropPosition = 'before' | 'inside' | 'after';

/**
 * 섹션을 트리 내에서 이동한다 — 실제 이동은 applyMove, 여기서는 섹션 손실 안전장치를 건다.
 * 이동 뒤 섹션 구성이 달라졌으면(삽입처를 못 찾는 등) 원본을 그대로 돌려준다 (WD-1262).
 */
export function moveSectionInTree(
  sections: TemplateSection[],
  activePath: number[],
  overPath: number[],
  position: DropPosition,
): TemplateSection[] {
  const moved = applyMove(sections, activePath, overPath, position);
  if (moved === sections) return sections;
  return keepsSameSections(sections, moved) ? moved : sections;
}

/**
 * 섹션을 over 의 앞·안·뒤 중 정해 준 자리로 옮긴다. active·over 모두 행 path 로 가리켜 key 가 같은 섹션이 있어도 정확히 그 행만 옮긴다(WD-1263).
 * - inside: over 가 하위를 더 받을 수 있는 그룹(canHoldChildren)이고 active 가 그룹이 아닐 때만 — 그 그룹 children 끝에 넣는다
 * - before/after: over 의 부모 아래 over 인덱스(after 면 +1)에 넣는다. active 가 그룹이면 그 부모가
 *   루트이거나 지금 부모일 때만(groupMayMoveTo) — 끌기로 그룹을 새로 중첩하지 않는다
 * - 같은 path·없는 path·자기 하위·원래와 같은 자리는 원본을 그대로 돌려준다
 * 옮기는 섹션은 복사하지 않고 같은 객체를 쓴다(행 id 유지).
 */
function applyMove(
  sections: TemplateSection[],
  activePath: number[],
  overPath: number[],
  position: DropPosition,
): TemplateSection[] {
  if (samePath(activePath, overPath)) return sections;
  const activeSection = getAtPath(sections, activePath);
  const overSection = getAtPath(sections, overPath);
  if (!activeSection || !overSection) return sections;

  // 자기 하위로는 옮길 수 없다(제거하면 대상도 사라진다)
  if (overPath.length > activePath.length && activePath.every((v, i) => v === overPath[i])) {
    return sections;
  }

  // 제거로 밀린 over 자리 — 삽입 위치는 이 기준으로 정한다
  const shiftedOver = shiftPathAfterRemoval(overPath, activePath);
  const withoutActive = removeAtPath(sections, activePath);

  if (position === 'inside') {
    if (overSection.type !== 'group' || activeSection.type === 'group' || !canHoldChildren(overPath)) return sections;
    // 이미 그 그룹의 마지막 하위면 끝에 다시 넣어도 같은 자리라 옮기지 않는다
    if (
      samePath(activePath.slice(0, -1), overPath) &&
      activePath[activePath.length - 1] === (overSection.children?.length ?? 0) - 1
    ) {
      return sections;
    }
    const group = getAtPath(withoutActive, shiftedOver);
    return insertAtPath(withoutActive, shiftedOver, group?.children?.length ?? 0, activeSection);
  }

  if (activeSection.type === 'group' && !groupMayMoveTo(activePath, overPath.slice(0, -1))) return sections;
  const parent = shiftedOver.slice(0, -1);
  const index = shiftedOver[shiftedOver.length - 1] + (position === 'after' ? 1 : 0);
  // 원래 자리와 같은 자리(같은 부모, 같은 인덱스)면 옮기지 않는다
  if (samePath(parent, activePath.slice(0, -1)) && index === activePath[activePath.length - 1]) return sections;
  return insertAtPath(withoutActive, parent, index, activeSection);
}
