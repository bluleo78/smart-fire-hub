import { useCallback, useMemo,useState } from 'react';
import { toast } from 'sonner';

import type { SectionType,TemplateSection } from '@/api/proactive';
import { flattenSections,validateSectionDepth } from '@/lib/template-section-types';

import { keepRowId } from './sectionRowId';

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

export function useSectionTree(initialSections: TemplateSection[]) {
  const [sections, setSections] = useState<TemplateSection[]>(initialSections);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [collapsedKeys, setCollapsedKeys] = useState<Set<string>>(new Set());

  // DFS flatten for dnd-kit — produces visible items respecting collapsed state
  const flatItems = useMemo<FlatItem[]>(() => {
    const result: FlatItem[] = [];
    function walk(items: TemplateSection[], depth: number, parentKey: string | null, base: number[]) {
      items.forEach((item, index) => {
        const path = [...base, index];
        result.push({ section: item, depth, parentKey, path });
        if (item.type === 'group' && item.children && !collapsedKeys.has(item.key)) {
          walk(item.children, depth + 1, item.key, path);
        }
      });
    }
    walk(sections, 0, null, []);
    return result;
  }, [sections, collapsedKeys]);

  // Selected section object
  const selectedSection = useMemo<TemplateSection | null>(() => {
    if (!selectedKey) return null;
    return flattenSections(sections).find((s) => s.key === selectedKey) ?? null;
  }, [sections, selectedKey]);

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

  // Add section
  const addSection = useCallback(
    (type: SectionType, parentKey?: string) => {
      const key = generateKey(type);
      const newSection: TemplateSection = {
        key,
        type,
        label: type === 'group' ? '새 그룹' : type === 'divider' ? '구분선' : `새 ${type} 섹션`,
        ...(type === 'group' ? { children: [] } : {}),
        ...(type === 'divider' ? { static: true } : {}),
      };

      setSections((prev) => {
        if (!parentKey) return [...prev, newSection];
        return addToParent(prev, parentKey, newSection);
      });
      setSelectedKey(key);
    },
    [generateKey],
  );

  /**
   * 섹션 삭제 — 인덱스 경로로 **정확히 그 노드 하나만** 제거한다 (#361).
   * key 기준 필터는 중복 키가 존재할 때 무관한 섹션까지 함께 지워 무음 유실을 일으켰다.
   */
  const removeSection = useCallback(
    (path: number[]) => {
      // 삭제 대상이 선택 중이었다면 선택 해제
      const target = getAtPath(sections, path);
      if (target && selectedKey === target.key) setSelectedKey(null);
      setSections((prev) => removeAtPath(prev, path));
    },
    [sections, selectedKey],
  );

  // Update section properties
  const updateSection = useCallback((key: string, patch: Partial<TemplateSection>) => {
    setSections((prev) => updateInTree(prev, key, patch));
  }, []);

  // Move section (for dnd-kit onDragEnd)
  // flatItems를 현재 sections 기반으로 재계산하여 그룹 간 이동도 지원
  // 이동 대상은 key 가 아니라 행 path 로 가리킨다 — key 가 겹쳐도(#361) 끌던 그 행이 옮겨진다(WD-1263)
  const moveSection = useCallback((activePath: number[], overPath: number[]) => {
    setSections((prev) => {
      // collapsed 상태와 무관하게 전체 트리를 순회하여 flatItems 재계산
      const currentFlat: FlatItem[] = [];
      function walkForFlat(items: TemplateSection[], depth: number, parentKey: string | null, base: number[]) {
        items.forEach((item, index) => {
          const path = [...base, index];
          currentFlat.push({ section: item, depth, parentKey, path });
          if (item.type === 'group' && item.children) {
            walkForFlat(item.children, depth + 1, item.key, path);
          }
        });
      }
      walkForFlat(prev, 0, null, []);

      const moved = moveSectionInTree(prev, activePath, overPath, currentFlat);
      if (!validateSectionDepth(moved)) {
        toast.error('최대 3단계까지 중첩 가능합니다.');
        return prev;
      }
      return moved;
    });
  }, []);

  // Toggle collapsed
  const toggleCollapsed = useCallback((key: string) => {
    setCollapsedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  return {
    sections,
    setSections,
    selectedKey,
    setSelectedKey,
    selectedSection,
    addSection,
    removeSection,
    updateSection,
    moveSection,
    toggleCollapsed,
    collapsedKeys,
    flatItems,
  };
}

// --- Tree manipulation helpers ---

function addToParent(
  sections: TemplateSection[],
  parentKey: string,
  newSection: TemplateSection,
): TemplateSection[] {
  return sections.map((s) => {
    if (s.key === parentKey && s.type === 'group') {
      return keepRowId(s, { ...s, children: [...(s.children || []), newSection] });
    }
    if (s.children) {
      return keepRowId(s, { ...s, children: addToParent(s.children, parentKey, newSection) });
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

function updateInTree(
  sections: TemplateSection[],
  key: string,
  patch: Partial<TemplateSection>,
): TemplateSection[] {
  return sections.map((s) => {
    if (s.key === key) return keepRowId(s, { ...s, ...patch });
    if (s.children) return keepRowId(s, { ...s, children: updateInTree(s.children, key, patch) });
    return s;
  });
}

/** 두 경로가 같은지 */
const samePath = (a: number[], b: number[]) => a.length === b.length && a.every((v, i) => v === b[i]);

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

/**
 * 섹션을 트리 내에서 이동한다 — 실제 이동은 applyMove, 여기서는 섹션 손실 안전장치를 건다.
 * 이동 뒤 섹션 구성이 달라졌으면(낡은 flatItems 로 삽입처를 못 찾는 등) 원본을 그대로 돌려준다 (WD-1262).
 */
export function moveSectionInTree(
  sections: TemplateSection[],
  activePath: number[],
  overPath: number[],
  flatItems: FlatItem[],
): TemplateSection[] {
  const moved = applyMove(sections, activePath, overPath, flatItems);
  if (moved === sections) return sections;
  return keepsSameSections(sections, moved) ? moved : sections;
}

/**
 * 섹션을 트리 내에서 이동한다. active·over 모두 행 path 로 가리켜 key 가 같은 섹션이 있어도 정확히 그 행만 옮긴다(WD-1263).
 * - 그룹 위에 드롭(active 가 그룹이 아닐 때): 해당 그룹의 children 마지막에 추가
 * - 같은 부모 내: dnd-kit arrayMove 의미 — 아래로 끌면 over 뒤, 위로 끌면 over 앞 (WD-1257/1258)
 * - 다른 부모로: 펼친 순서에서 아래로 끌면 over 뒤, 위로 끌면 over 앞에 삽입
 * 옮기는 섹션은 복사하지 않고 같은 객체를 쓴다(행 id 유지).
 */
function applyMove(
  sections: TemplateSection[],
  activePath: number[],
  overPath: number[],
  flatItems: FlatItem[],
): TemplateSection[] {
  if (samePath(activePath, overPath)) return sections;
  const activeIdx = flatItems.findIndex((f) => samePath(f.path, activePath));
  const overIdx = flatItems.findIndex((f) => samePath(f.path, overPath));
  if (activeIdx === -1 || overIdx === -1) return sections;
  const activeSection = flatItems[activeIdx].section;
  const overSection = flatItems[overIdx].section;

  // 자기 하위로는 옮길 수 없다(제거하면 대상도 사라진다)
  if (overPath.length > activePath.length && activePath.every((v, i) => v === overPath[i])) {
    return sections;
  }

  const withoutActive = removeAtPath(sections, activePath);

  // over 가 group 이고 active 가 group 이 아니면 → 그룹 children 마지막에 추가
  if (overSection.type === 'group' && activeSection.type !== 'group') {
    const groupPath = shiftPathAfterRemoval(overPath, activePath);
    const group = getAtPath(withoutActive, groupPath);
    return insertAtPath(withoutActive, groupPath, group?.children?.length ?? 0, activeSection);
  }

  const activeParent = activePath.slice(0, -1);
  const overParent = overPath.slice(0, -1);
  const overLast = overPath[overPath.length - 1];

  // 같은 부모 내 이동 — arrayMove(from, to): 뺀 뒤 over 의 원래 인덱스에 끼운다
  if (samePath(activeParent, overParent)) {
    return insertAtPath(withoutActive, activeParent, overLast, activeSection);
  }

  // 다른 부모 간 이동 — 제거로 밀린 over 자리 기준으로 뒤/앞에 삽입
  const shiftedOver = shiftPathAfterRemoval(overPath, activePath);
  const shiftedParent = shiftedOver.slice(0, -1);
  const shiftedLast = shiftedOver[shiftedOver.length - 1];
  const index = activeIdx < overIdx ? shiftedLast + 1 : shiftedLast;
  return insertAtPath(withoutActive, shiftedParent, index, activeSection);
}
