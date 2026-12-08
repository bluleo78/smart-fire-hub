import { useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { ChevronDown, ChevronRight, GripVertical, Plus,Trash2 } from 'lucide-react';
import { type KeyboardEventHandler, useCallback } from 'react';

import type { SectionType,TemplateSection } from '@/api/proactive';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { getSectionTypeDef, SECTION_TYPES } from '@/lib/template-section-types';
import { cn } from '@/lib/utils';

import { SectionTypeIcon } from './SectionTypeIcon';

interface SectionTreeItemProps {
  section: TemplateSection;
  depth: number;
  isSelected: boolean;
  isCollapsed: boolean;
  isDragOverlay?: boolean;
  onSelect: () => void;
  onRemove: () => void;
  onToggleCollapse: () => void;
  onAddChild?: (type: SectionType) => void;
}

/** useSortable 이 돌려주는 끌기 연결 값 — 행 표시(SectionTreeRow)가 받아 쓴다 */
type SortableBindings = ReturnType<typeof useSortable>;

/**
 * 정렬 가능한 실제 행. useSortable 로 끌기 등록(노드·activator ref)을 하고 표시는 SectionTreeRow 에 맡긴다.
 * DragOverlay 사본은 이 컴포넌트를 쓰지 않는다 — 같은 id 로 useSortable 을 또 부르면 사본이 진짜 행의
 * node·activator 등록을 덮고 내려갈 때 지워 놓은 뒤 포커스 복귀·다음 키보드 끌기가 깨진다(WD-1258 리뷰).
 */
export function SectionTreeItem(
  // sortableId: 끌기용 고유 id — section.key 는 겹칠 수 있어(#361) 행마다 유일한 값을 받는다(WD-1263)
  props: Omit<SectionTreeItemProps, 'isDragOverlay'> & { sortableId: string },
) {
  // key 가 같은 섹션이 둘이면 같은 id 로 등록돼 한쪽이 끌리지 않았다(WD-1263) — 행마다 유일한 id 를 쓴다
  const sortable = useSortable({ id: props.sortableId });
  return <SectionTreeRow {...props} sortable={sortable} />;
}

/** 끌기 중 커서를 따라다니는 표시 전용 사본 — 끌기 등록(useSortable)을 하지 않는다 */
export function SectionTreeOverlayItem(props: Omit<SectionTreeItemProps, 'isDragOverlay'>) {
  return <SectionTreeRow {...props} isDragOverlay />;
}

function SectionTreeRow({
  section,
  depth,
  isSelected,
  isCollapsed,
  isDragOverlay,
  onSelect,
  onRemove,
  onToggleCollapse,
  onAddChild,
  sortable,
}: SectionTreeItemProps & { sortable?: SortableBindings }) {
  // sortable 이 없으면(오버레이 사본) 끌기 연결 없이 모양만 그린다
  const attributes = sortable?.attributes;
  const listeners = sortable?.listeners;
  const setNodeRef = sortable?.setNodeRef;
  const setActivatorNodeRef = sortable?.setActivatorNodeRef;
  const transform = sortable?.transform ?? null;
  const transition = sortable?.transition;
  const isDragging = sortable?.isDragging ?? false;

  // 키보드 끌기(WD-1258): KeyboardSensor 는 keydown 의 target 이 activator 와 같을 때만 시작한다.
  // 그런데 실제로 포커스되는 곳은 attributes(tabindex=0, role=button)를 가진 행이라 손잡이 SPAN 의
  // onKeyDown 은 영원히 호출되지 않는다. 그래서 키보드 핸들러만 행에 두고(행을 activator 로 등록),
  // 포인터 핸들러는 기존처럼 손잡이에 둔다. 행 안 버튼의 keydown 은 target 이 달라 센서가 무시한다.
  const { onKeyDown, ...pointerListeners } = listeners ?? {};
  // dnd-kit 의 리스너 맵은 값이 Function 으로 느슨하게 타입돼 있어 키보드 핸들러 타입으로 좁힌다
  const onRowKeyDown = onKeyDown as KeyboardEventHandler<HTMLDivElement> | undefined;

  // 행 DOM 을 끌기 노드·activator 로 함께 등록하는 ref — 렌더마다 새 함수면 React 가 null → node 로 갈아 끼워
  // dnd-kit 이 매번 다시 측정하므로 useCallback 으로 고정한다(dnd-kit 의 ref 함수는 둘 다 안정적이다)
  const setRowRef = useCallback(
    (node: HTMLDivElement | null) => {
      setNodeRef?.(node);
      setActivatorNodeRef?.(node);
    },
    [setNodeRef, setActivatorNodeRef],
  );

  const def = getSectionTypeDef(section.type);
  const isStatic = section.static || section.type === 'divider';
  const isGroup = section.type === 'group';

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    paddingLeft: depth * 16,
  };

  return (
    <div
      ref={setRowRef}
      onKeyDown={onRowKeyDown}
      style={style}
      className={cn(
        'flex items-center gap-2 rounded-md px-2 py-1.5 text-sm transition-colors group relative cursor-pointer',
        isDragging && 'opacity-40',
        isDragOverlay &&
          'bg-muted border border-border shadow-lg rounded-md opacity-90',
        isSelected
          ? 'bg-accent border-l-2 border-l-primary'
          : `hover:bg-muted/50 border-l-3 ${isStatic ? 'border-l-muted-foreground' : (def?.color ?? 'border-l-gray-500')}`,
        isStatic && 'text-muted-foreground',
      )}
      onClick={onSelect}
      data-testid="section-tree-item"
      {...attributes}
    >
      {/* 끌기 손잡이 — 마우스를 올리거나 키보드 포커스가 오면 보인다(WD-412) */}
      <span
        className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100 transition-opacity cursor-grab active:cursor-grabbing"
        data-testid="section-tree-handle"
        {...pointerListeners}
      >
        <GripVertical className="h-4 w-4 text-muted-foreground" />
      </span>

      {/* Group collapse toggle */}
      {isGroup && (
        <button
          onClick={(e) => {
            e.stopPropagation();
            onToggleCollapse();
          }}
          className="p-0.5"
        >
          {isCollapsed ? (
            <ChevronRight className="h-3.5 w-3.5 text-muted-foreground transition-transform" />
          ) : (
            <ChevronDown className="h-3.5 w-3.5 text-muted-foreground transition-transform" />
          )}
        </button>
      )}

      {/* Icon + Label */}
      <SectionTypeIcon def={def} />
      <span className={cn('flex-1 truncate', isGroup && 'font-medium')} data-testid="section-tree-label">
        {section.label}
      </span>

      {/* Badges */}
      {section.required && (
        <span
          className="w-1.5 h-1.5 rounded-full bg-warning flex-shrink-0"
          title="필수"
        />
      )}
      {isStatic && (
        <Badge variant="secondary" className="text-[10px] h-5">
          정적
        </Badge>
      )}
      <Badge variant="outline" className="text-[10px]">
        {section.type}
      </Badge>

      {/* Add child button for groups */}
      {isGroup && onAddChild && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="icon-sm"
              className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
              // WD-893: 아이콘만 있는 버튼이라 스크린리더가 「버튼」으로만 읽던 것을 이름으로 알린다
              aria-label="하위 섹션 추가"
              onClick={(e) => e.stopPropagation()}
            >
              <Plus className="h-3 w-3" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {SECTION_TYPES
              .filter(t => t.type !== 'group' && t.type !== 'divider')
              .map(t => (
                <DropdownMenuItem
                  key={t.type}
                  onClick={(e) => {
                    e.stopPropagation();
                    onAddChild(t.type as SectionType);
                  }}
                >
                  <t.icon aria-hidden="true" /> {t.label}
                </DropdownMenuItem>
              ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}

      {/* Delete button - visible on hover */}
      <Button
        variant="ghost"
        size="icon-sm"
        className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
        aria-label={`${section.label} 섹션 삭제`}
        data-testid="section-delete"
        onClick={(e) => {
          e.stopPropagation();
          onRemove();
        }}
      >
        <Trash2 className="h-3 w-3" />
      </Button>
    </div>
  );
}
