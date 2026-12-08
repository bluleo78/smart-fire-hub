import {
  closestCenter,
  DndContext,
  type DragEndEvent,
  DragOverlay,
  type DragStartEvent,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
} from '@dnd-kit/core';
import {
  SortableContext,
  sortableKeyboardCoordinates,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { Plus } from 'lucide-react';
import { useState } from 'react';

import type { SectionType,TemplateSection } from '@/api/proactive';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { ScrollArea } from '@/components/ui/scroll-area';
import { SECTION_TYPES } from '@/lib/template-section-types';

import type { FlatItem } from '../hooks/useSectionTree';
import { SectionTreeItem, SectionTreeOverlayItem } from './SectionTreeItem';

interface SectionTreeBuilderProps {
  sections: TemplateSection[];
  selectedKey: string | null;
  collapsedKeys: Set<string>;
  flatItems: FlatItem[];
  onSelect: (key: string) => void;
  onMove: (activeId: string, overId: string) => void;
  onAdd: (type: SectionType, parentKey?: string) => void;
  /** 삭제 — 중복 key로 인한 오삭제를 막기 위해 인덱스 경로로 전달한다 (#361) */
  onRemove: (path: number[]) => void;
  onToggleCollapse: (key: string) => void;
}

export function SectionTreeBuilder({
  selectedKey,
  collapsedKeys,
  flatItems,
  onSelect,
  onMove,
  onAdd,
  onRemove,
  onToggleCollapse,
}: SectionTreeBuilderProps) {
  const [activeId, setActiveId] = useState<string | null>(null);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    // 방향키 한 번에 다음 항목 자리로 옮기도록 정렬 목록용 좌표 계산을 쓴다 — 없으면 dnd-kit 기본 25px 걸음이라
    // 행 높이(약 40~44px)보다 작아 방향키 두 번이 한 칸이 될 수 있다(WD-1258 리뷰)
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  // 행 고유 id — 끌기 id 이자 React key. 자리(path)가 아니라 섹션 key 로 잡아, 키보드로 놓은 뒤에도 포커스된
  // DOM 행이 옮긴 섹션을 계속 따라가게 한다(자리 key 면 React 가 그 DOM 을 다른 섹션에 다시 쓴다).
  // 섹션 key 가 겹칠 수 있어(#361) 두 번째부터는 순번을 붙여 구분한다 — 같은 id 면 한쪽 행은 끌기가 시작되지 않는다(WD-1263).
  const seenKeys = new Map<string, number>();
  const rowIds = flatItems.map(({ section }) => {
    const n = seenKeys.get(section.key) ?? 0;
    seenKeys.set(section.key, n + 1);
    return n === 0 ? section.key : `${section.key}#${n}`;
  });

  function handleDragStart(event: DragStartEvent) {
    setActiveId(String(event.active.id));
  }

  // 행 고유 id → 섹션 key. 이동 로직(useSectionTree)은 섹션 key 로 대상을 찾는다
  const keyOfId = new Map(flatItems.map((f, i) => [rowIds[i], f.section.key]));

  function handleDragEnd(event: DragEndEvent) {
    setActiveId(null);
    const { active, over } = event;
    if (over && active.id !== over.id) {
      const activeKey = keyOfId.get(String(active.id));
      const overKey = keyOfId.get(String(over.id));
      // key 가 같은 두 행 사이 이동은 옮길 곳이 달라지지 않으므로 넘기지 않는다
      if (activeKey !== undefined && overKey !== undefined && activeKey !== overKey) {
        onMove(activeKey, overKey);
      }
    }
  }

  const activeItem = activeId
    ? flatItems.find((_, i) => rowIds[i] === activeId)
    : null;

  return (
    <div className="flex flex-col h-full">
      {/* Header */}
      <div className="flex items-center justify-between px-4 py-3 border-b">
        {/* WD-811: h2 로 단계를 잇되, 배지와 한 줄에 놓이는 툴바형 헤더라 ReportModal(#788) 예외처럼 16px 로 둔다 */}
        <h2 className="text-base leading-6 font-semibold">섹션 구조</h2>
        <Badge variant="secondary" className="text-xs">
          {flatItems.length}개
        </Badge>
      </div>

      {/* Tree */}
      <ScrollArea className="flex-1">
        <div className="p-2">
          <DndContext
            sensors={sensors}
            collisionDetection={closestCenter}
            onDragStart={handleDragStart}
            onDragEnd={handleDragEnd}
          >
            <SortableContext items={rowIds} strategy={verticalListSortingStrategy}>
              {flatItems.map(({ section, depth, path }, i) => (
                <SectionTreeItem
                  key={rowIds[i]}
                  sortableId={rowIds[i]}
                  section={section}
                  depth={depth}
                  isSelected={section.key === selectedKey}
                  isCollapsed={collapsedKeys.has(section.key)}
                  onSelect={() => onSelect(section.key)}
                  onRemove={() => onRemove(path)}
                  onToggleCollapse={() => onToggleCollapse(section.key)}
                  onAddChild={section.type === 'group' ? (type) => onAdd(type, section.key) : undefined}
                />
              ))}
            </SortableContext>

            <DragOverlay>
              {activeItem ? (
                <SectionTreeOverlayItem
                  sortableId={String(activeId)}
                  section={activeItem.section}
                  depth={0}
                  isSelected={false}
                  isCollapsed={false}
                  onSelect={() => {}}
                  onRemove={() => {}}
                  onToggleCollapse={() => {}}
                />
              ) : null}
            </DragOverlay>
          </DndContext>
        </div>
      </ScrollArea>

      {/* Add buttons */}
      <div className="flex gap-2 p-3 border-t">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" size="sm" className="flex-1 border-dashed">
              <Plus className="h-3.5 w-3.5" /> 섹션 추가
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            {SECTION_TYPES
              .filter(t => t.type !== 'group')
              .map(t => (
                <DropdownMenuItem key={t.type} onClick={() => onAdd(t.type as SectionType)}>
                  <t.icon aria-hidden="true" /> {t.label}
                </DropdownMenuItem>
              ))}
          </DropdownMenuContent>
        </DropdownMenu>
        <Button
          variant="outline"
          size="sm"
          className="flex-1 border-dashed"
          onClick={() => onAdd('group' as SectionType)}
        >
          <Plus className="h-3.5 w-3.5" /> 그룹 추가
        </Button>
      </div>
    </div>
  );
}
