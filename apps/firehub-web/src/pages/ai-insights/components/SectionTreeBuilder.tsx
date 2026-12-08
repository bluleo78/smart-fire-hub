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

import { rowIdOf } from '../hooks/sectionRowId';
import type { FlatItem } from '../hooks/useSectionTree';
import { SectionTreeItem, SectionTreeOverlayItem } from './SectionTreeItem';

interface SectionTreeBuilderProps {
  sections: TemplateSection[];
  /** 선택·접힘은 key 가 아니라 행 id 로 들어 key 가 같은 행도 구분한다 (WD-1265) */
  selectedRowId: string | null;
  collapsedRowIds: Set<string>;
  flatItems: FlatItem[];
  onSelect: (rowId: string) => void;
  /** 이동 — key 중복에도 정확한 행을 옮기도록 행 path 로 전달한다 (WD-1263) */
  onMove: (activePath: number[], overPath: number[]) => void;
  onAdd: (type: SectionType, parentRowId?: string) => void;
  /** 삭제 — 중복 key로 인한 오삭제를 막기 위해 인덱스 경로로 전달한다 (#361) */
  onRemove: (path: number[]) => void;
  onToggleCollapse: (rowId: string) => void;
}

export function SectionTreeBuilder({
  selectedRowId,
  collapsedRowIds,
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

  // 행 고유 id — 끌기 id 이자 React key. 섹션 객체마다 붙는 안정 uid(key 와 무관)라 key 가 겹쳐도 행이 구분되고,
  // 옮긴 뒤에도 같은 섹션이 같은 id 를 유지해 포커스된 DOM 행이 그 섹션을 계속 따라간다(WD-1263).
  const rowIds = flatItems.map(({ section }) => rowIdOf(section));

  function handleDragStart(event: DragStartEvent) {
    setActiveId(String(event.active.id));
  }

  function handleDragEnd(event: DragEndEvent) {
    setActiveId(null);
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    // 행 id → 펼친 목록의 인덱스 → path. 못 찾으면 무시한다
    const from = rowIds.indexOf(String(active.id));
    const to = rowIds.indexOf(String(over.id));
    if (from === -1 || to === -1) return;
    onMove(flatItems[from].path, flatItems[to].path);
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
                  isSelected={rowIds[i] === selectedRowId}
                  isCollapsed={collapsedRowIds.has(rowIds[i])}
                  onSelect={() => onSelect(rowIds[i])}
                  onRemove={() => onRemove(path)}
                  onToggleCollapse={() => onToggleCollapse(rowIds[i])}
                  onAddChild={section.type === 'group' ? (type) => onAdd(type, rowIds[i]) : undefined}
                />
              ))}
            </SortableContext>

            <DragOverlay>
              {activeItem ? (
                <SectionTreeOverlayItem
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
