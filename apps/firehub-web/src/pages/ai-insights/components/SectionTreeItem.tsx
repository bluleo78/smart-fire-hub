import { useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { ChevronDown, ChevronRight, GripVertical, Plus,Trash2 } from 'lucide-react';
import { useId } from 'react';

import type { SectionType,TemplateSection } from '@/api/proactive';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { DeleteConfirmDialog } from '@/components/ui/delete-confirm-dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { getSectionTypeDef, SECTION_TYPES, sectionDisplayName, sectionText } from '@/lib/template-section-types';
import { cn } from '@/lib/utils';

import type { DropIndicator } from '../hooks/sectionDropSlots';
import { countDescendants } from '../hooks/useSectionTree';
import { SectionTypeIcon } from './SectionTypeIcon';

interface SectionTreeItemProps {
  section: TemplateSection;
  depth: number;
  isSelected: boolean;
  isCollapsed: boolean;
  /** 끌기 중 이 행에 그릴 놓을 자리 표시(줄 또는 그룹 안 강조) */
  dropIndicator?: DropIndicator;
  /** 행 경로 — 키보드 끌기가 놓을 자리 행을 찾아 스크롤하는 데 쓰는 data-row-path 가 된다 */
  rowPath?: number[];
  isDragOverlay?: boolean;
  onSelect: () => void;
  /** 삭제 — 확인 창에서 「삭제」를 눌렀을 때만 불린다(WD-1382) */
  onRemove: () => void;
  /** 삭제를 시작해도 되는가 — false 면 확인 창을 열지 않는다 (WD-2098) */
  canRemove?: () => boolean;
  /**
   * 삭제 확인 창이 닫힐 때 포커스를 받을 요소 — 지운 행의 버튼은 사라지므로 트리 쪽이 삭제 뒤 남은 행을 여기에 채운다(WD-1382).
   * 비어 있으면(취소 등) 공용 대화상자가 기본대로 삭제 버튼(트리거)으로 돌려보낸다.
   */
  restoreFocusRef?: React.RefObject<HTMLElement | null>;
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
  dropIndicator,
  rowPath,
  onSelect,
  onRemove,
  canRemove,
  restoreFocusRef,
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

  const def = getSectionTypeDef(section.type);
  const isStatic = section.static || section.type === 'divider';
  const isGroup = section.type === 'group';
  // 그룹을 지우면 하위 섹션도 함께 사라지므로 확인 창에서 그 수를 알린다(WD-1382)
  const descendantCount = countDescendants(section);
  // 보조기기에 알릴 섹션 이름 — 라벨이 비거나 공백뿐이면 「 순서 바꾸기」처럼 대상 없는 이름이 되므로
  // 종류 이름으로 대신한다(WD-1260 리뷰 후속: 공백만인 라벨도 대체)
  const accessibleName = sectionDisplayName(section);
  // 행 이름을 섹션 이름만으로 좁히면서 빠진 종류·필수·정적 정보를 설명(aria-describedby)으로 알린다(WD-1260 리뷰 후속)
  const descriptionId = useId();
  const description = [section.type, section.required && '필수', isStatic && '정적'].filter(Boolean).join(', ');

  // WD-1260: 행은 끌기 activator 가 아니라 단순한 선택 대상이라 dnd-kit attributes 대신 role·tabIndex 를 직접 둔다.
  // 오버레이 사본은 표시 전용이라 상호작용 속성을 한곳에서 모두 빼고, 사본 전체를 보조기기에서 숨기고
  // 비활성(inert)으로 둔다 — 안쪽 접기·하위 추가·삭제 버튼이 이름·포커스를 가진 채 남지 않게(WD-1260 리뷰 후속).
  // aria-pressed 로 선택 상태를 알리고, 행 자신이 포커스일 때만(target===currentTarget) Enter·Space 로 고른다 —
  // 안쪽 손잡이·접기·추가·삭제 버튼의 키는 그 버튼 몫이다. Space 의 기본 동작(페이지 스크롤)은 막는다.
  // 행 이름은 섹션 이름만 준다 — 주지 않으면 안쪽 버튼 이름까지 합쳐 길게 읽힌다(WD-1260 리뷰 후속).
  const rowInteraction = isDragOverlay
    ? { 'aria-hidden': true, inert: true }
    : {
        role: 'button',
        tabIndex: 0,
        'aria-label': accessibleName,
        'aria-describedby': descriptionId,
        'aria-pressed': isSelected,
        onKeyDown: (e: React.KeyboardEvent<HTMLDivElement>) => {
          if ((e.key === 'Enter' || e.key === ' ') && e.target === e.currentTarget) {
            e.preventDefault();
            onSelect();
          }
        },
      };

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    paddingLeft: depth * 16,
  };

  return (
    <div
      ref={setNodeRef}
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
        dropIndicator?.kind === 'inside' && 'ring-2 ring-primary bg-primary/10',
      )}
      data-row-path={rowPath?.join('.')}
      data-drop={dropIndicator?.kind === 'inside' ? 'inside' : undefined}
      onClick={onSelect}
      data-testid="section-tree-item"
      {...rowInteraction}
    >
      {/* WD-1261: 놓을 자리 줄 — 행 위/아래 가장자리에 그리고 깊이만큼 들여써 어느 단계에 들어가는지 보여 준다 */}
      {dropIndicator?.kind === 'line' && (
        <div
          aria-hidden="true"
          data-testid="section-drop-line"
          data-depth={dropIndicator.depth}
          data-edge={dropIndicator.edge}
          className="absolute right-2 h-0.5 bg-primary pointer-events-none"
          style={{
            left: dropIndicator.depth * 16 + 8,
            [dropIndicator.edge === 'top' ? 'top' : 'bottom']: -1,
          }}
        />
      )}
      {/* WD-1260: 끌기 손잡이 — 진짜 <button> 이라 포커스·이름·Enter/Space 가 정상 동작한다.
          dnd-kit 의 activator·attributes·포인터/키보드 리스너를 모두 여기에 두어, KeyboardSensor 가
          target===activator 일 때 시작하는 규칙을 행 우회 없이 지킨다. 놓은 뒤 dnd-kit 이 포커스를
          activator(손잡이)로 돌려준다.
          WD-1383: 아이콘(16px) 크기 그대로는 클릭 영역이 16×16 밖에 안 돼 터치 기기에서 잡기 어려웠다 —
          `size-8` 로 32×32(디자인 가이드 최소, WCAG 2.5.8 24px 보다 큰 쪽)를 확보하고 아이콘은
          `flex items-center justify-center` 로 가운데로 모은다(행 높이 44px 안에 들어간다).
          WD-412 의 「평소엔 숨기고 hover·포커스 때 보인다」는 규칙은 이어 가되, 완전 투명이라 호버 없는
          화면에선 손잡이가 아예 없어 보였기에 상시 `opacity-50` 반투명 힌트를 남기고 hover·포커스 때만
          100 으로 올린다(WD-1383). */}
      <button
        type="button"
        ref={setActivatorNodeRef}
        {...attributes}
        {...listeners}
        // 오버레이 사본은 행 전체가 숨김·inert 라 이름을 주지 않는다(진짜 행의 손잡이만 이름으로 잡힌다)
        aria-label={isDragOverlay ? undefined : `${accessibleName} 순서 바꾸기`}
        // 손잡이 클릭이 행 고르기(onSelect)로 번지지 않게 한다
        onClick={(e) => e.stopPropagation()}
        // 키보드 포커스 때 브라우저 기본 outline 대신 디자인 토큰의 링을 보인다(WD-1260 리뷰 후속)
        className="size-8 shrink-0 flex items-center justify-center opacity-50 group-hover:opacity-100 focus-visible:opacity-100 transition-opacity cursor-grab active:cursor-grabbing bg-transparent p-0 border-0 rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
        data-testid="section-tree-handle"
      >
        <GripVertical className="h-4 w-4 text-muted-foreground" />
      </button>

      {/* Group collapse toggle */}
      {isGroup && (
        <button
          type="button"
          // WD-1260: 이름 없는 아이콘 버튼이라 「버튼」으로만 읽혔다 — 펼침 상태와 함께 이름으로 알린다
          aria-label={`${accessibleName} ${isCollapsed ? '펼치기' : '접기'}`}
          aria-expanded={!isCollapsed}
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

      {/* 행 설명(종류·필수·정적) — 보조기기 전용. 오버레이 사본은 행 전체가 숨김이라 두지 않는다 */}
      {!isDragOverlay && (
        <span id={descriptionId} className="sr-only">
          {description}
        </span>
      )}

      {/* Icon + Label */}
      <SectionTypeIcon def={def} />
      <span className={cn('flex-1 truncate', isGroup && 'font-medium')} data-testid="section-tree-label">
        {sectionText(section.label)}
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

      {/* Delete button - visible on hover.
          WD-1382: 누르면 바로 지우지 않고 확인 창을 연다(되돌릴 수 없는 삭제 + 그룹은 하위까지 사라짐).
          trigger 의 click 은 공용 대화상자가 stopPropagation 하므로 행 고르기로 번지지 않는다.
          열릴 때 restoreFocusRef 를 비워, 이전 삭제가 남긴 값 때문에 취소 시 엉뚱한 곳으로 포커스가 가지 않게 한다. */}
      <DeleteConfirmDialog
        entityName="섹션"
        itemName={accessibleName}
        onConfirm={onRemove}
        restoreFocusRef={restoreFocusRef}
        onOpenChange={(open) => {
          if (open && restoreFocusRef) restoreFocusRef.current = null;
        }}
        details={
          descendantCount > 0 ? (
            <p className="text-sm text-muted-foreground" data-testid="section-delete-descendants">
              이 그룹 안의 하위 섹션 {descendantCount}개도 함께 삭제됩니다.
            </p>
          ) : undefined
        }
        trigger={
          <Button
            variant="ghost"
            size="icon-sm"
            className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
            aria-label={`${accessibleName} 섹션 삭제`}
            data-testid="section-delete"
            // 막힌 상태면 기본 동작을 취소해 Radix 트리거가 창을 열지 않게 한다 (WD-2098)
            onClick={(e) => {
              if (canRemove?.() === false) e.preventDefault();
            }}
          >
            <Trash2 className="h-3 w-3" />
          </Button>
        }
      />
    </div>
  );
}
