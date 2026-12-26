import {
  type Announcements,
  closestCenter,
  type CollisionDetection,
  DndContext,
  type DragCancelEvent,
  type DragEndEvent,
  type DragMoveEvent,
  DragOverlay,
  type DragStartEvent,
  KeyboardSensor,
  PointerSensor,
  pointerWithin,
  useSensor,
  useSensors,
} from '@dnd-kit/core';
import { SortableContext } from '@dnd-kit/sortable';
import { Plus } from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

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
import { SECTION_TYPES, sectionDisplayName } from '@/lib/template-section-types';

import {
  buildKeyboardSlots,
  describeSlot,
  type DropTarget,
  indicatorFor,
  mouseDropTarget,
  positionFromPointer,
  startsWith,
  stepSlot,
} from '../hooks/sectionDropSlots';
import { rowIdOf } from '../hooks/sectionRowId';
import { canHoldChildren, countDescendants, type DropPosition, type FlatItem, moveSectionInTree, samePath } from '../hooks/useSectionTree';
import { SectionTreeItem, SectionTreeOverlayItem } from './SectionTreeItem';

/** 끄는 동안 행을 비켜 움직이지 않는 정렬 전략 — 렌더마다 새 함수를 만들지 않게 모듈에 둔다(WD-1261) */
const noShiftStrategy = () => null;

/**
 * dnd-kit 기본 낭독을 끄는 안내 모음 — 모든 훅이 undefined 를 돌려주면 assertive live region 이 비어 있다.
 * 기본 낭독은 영문이고 내부 행 id 를 그대로 읽어 한국어 사용자에게 뜻이 없다. 놓을 자리는 section-drop-announce 가,
 * 놓은 결과는 section-drop-result-announce 가 한국어로 알리므로 중복·영문 낭독을 막는다(WD-1551).
 */
const SILENT_ANNOUNCEMENTS: Announcements = {
  onDragStart: () => undefined,
  onDragMove: () => undefined,
  onDragOver: () => undefined,
  onDragEnd: () => undefined,
  onDragCancel: () => undefined,
};

/** 손잡이에 연결되는 사용법 안내(aria-describedby) — dnd-kit 기본 영문 대신 한국어로 둔다(WD-1551) */
const SCREEN_READER_INSTRUCTIONS = {
  draggable:
    '섹션 순서를 바꾸려면 Space 나 Enter 로 집은 뒤 위·아래 방향키로 놓을 자리를 고르고, Space 나 Enter 로 놓습니다. Esc 를 누르면 취소합니다.',
};

interface SectionTreeBuilderProps {
  sections: TemplateSection[];
  /** 선택·접힘은 key 가 아니라 행 id 로 들어 key 가 같은 행도 구분한다 (WD-1265) */
  selectedRowId: string | null;
  collapsedRowIds: Set<string>;
  flatItems: FlatItem[];
  onSelect: (rowId: string) => void;
  /** 이동 — key 중복에도 정확한 행을 옮기도록 행 path 로 전달한다 (WD-1263) */
  onMove: (activePath: number[], overPath: number[], position: DropPosition) => void;
  onAdd: (type: SectionType, parentRowId?: string) => void;
  /** 삭제 — 중복 key로 인한 오삭제를 막기 위해 인덱스 경로로 전달한다 (#361) */
  onRemove: (path: number[]) => void;
  onToggleCollapse: (rowId: string) => void;
  /** 저장·만들기를 기다리는 중 — 집어 둔 섹션을 놓아도 옮기지 않는다 (WD-1932) */
  locked: boolean;
  /** 섹션 구조를 지금 바꿔도 되는가 — 막히면 부모가 까닭을 알리고 false 를 돌려준다 (WD-2098) */
  canEdit: () => boolean;
}

export function SectionTreeBuilder({
  sections,
  selectedRowId,
  collapsedRowIds,
  flatItems,
  onSelect,
  onMove,
  onAdd,
  onRemove,
  onToggleCollapse,
  locked,
  canEdit,
}: SectionTreeBuilderProps) {
  const [activeId, setActiveId] = useState<string | null>(null);
  // 지금 가리키는 놓을 자리 — 마우스·키보드 모두 이 값이 onMove 의 근거다(over 는 쓰지 않는다)
  const [dropTarget, setDropTarget] = useState<DropTarget | null>(null);
  // onDragEnd·coordinateGetter 가 오래된 클로저를 보지 않도록 최신 값을 ref 로도 들고 있다
  const dropTargetRef = useRef<DropTarget | null>(null);
  // 키보드로 고를 수 있는 자리 목록과 현재 인덱스(끌기 시작 때 채운다)
  const slotsRef = useRef<DropTarget[]>([]);
  const slotIndexRef = useRef(0);
  // 끌기 중 포인터의 뷰포트 좌표 — collisionDetection 이 매번 최신 값을 받아 적어 둔다
  const pointerRef = useRef<{ x: number; y: number } | null>(null);
  // 놓을 자리 행을 data-row-path 로 찾기 위한 트리 컨테이너
  const containerRef = useRef<HTMLDivElement>(null);
  // WD-1382: 삭제 확인 창이 닫힐 때 포커스를 받을 요소. 지운 행의 버튼은 사라지므로 삭제가 반영된 뒤 남은 행(없으면 「섹션 추가」)을 채운다.
  const restoreFocusRef = useRef<HTMLElement | null>(null);
  const addButtonRef = useRef<HTMLButtonElement>(null);
  // 삭제를 요청한 직후~반영 전까지 들고 있는 「삭제 뒤 포커스 위치」(보이는 행 기준 인덱스)
  const pendingFocusIndexRef = useRef<number | null>(null);
  // 삭제 결과 안내(aria-live) — 행이 사라져도 스크린리더가 무슨 일이 일어났는지 알게 한다.
  // seq 는 같은 문구를 연달아 낼 때도 영역을 새로 마운트 해 다시 낭독되게 하는 key 다(WD-774 패턴).
  const [deleteNotice, setDeleteNotice] = useState({ seq: 0, text: '' });

  // 놓기·취소 결과 안내(aria-live) — dnd-kit 의 onDragEnd 는 앱 핸들러가 먼저 불린 뒤 낭독되어 상태를 읽을 수 없으므로
  // 앱이 직접 결과를 한국어로 알린다. seq 는 deleteNotice 와 같은 재마운트 key 다(WD-1551).
  const [dropNotice, setDropNotice] = useState({ seq: 0, text: '' });

  /** 섹션 추가(루트·그룹·하위 공통) — 편집이 막혀 있으면 더하지 않는다 (WD-2098) */
  function handleAdd(type: SectionType, parentRowId?: string) {
    if (canEdit()) onAdd(type, parentRowId);
  }

  /**
   * 삭제 확정 처리 — 확인 창에서 「삭제」를 누르면 불린다.
   * 지워진 뒤의 보이는 행 수로 포커스 갈 자리(같은 인덱스, 끝이면 마지막 행)를 미리 정해 두고, 안내 문구를 만든 다음 onRemove 한다.
   */
  function handleRemove(path: number[], index: number) {
    const target = flatItems[index];
    // 지울 행과 그 보이는 후손은 사라지므로 남는 행 수는 그만큼 뺀다
    const remaining = flatItems.filter((f) => !startsWith(f.path, path)).length;
    pendingFocusIndexRef.current = Math.min(index, remaining - 1); // 남는 행이 없으면 -1
    const name = sectionDisplayName(target.section);
    const descendants = countDescendants(target.section);
    const text = `"${name}" 섹션을 삭제했습니다${descendants > 0 ? ` (하위 섹션 ${descendants}개 포함)` : ''}. 남은 섹션 ${remaining}개.`;
    setDeleteNotice((prev) => ({ seq: prev.seq + 1, text }));
    onRemove(path);
  }

  // 삭제가 반영돼 flatItems 가 바뀐 commit 직후 — 대화상자 닫힘 포커스(setTimeout) 전에 복귀 대상을 채운다
  useLayoutEffect(() => {
    const idx = pendingFocusIndexRef.current;
    if (idx === null) return;
    pendingFocusIndexRef.current = null;
    const next = idx >= 0 ? flatItems[idx] : undefined;
    restoreFocusRef.current = next
      ? (containerRef.current?.querySelector<HTMLElement>(`[data-row-path="${next.path.join('.')}"]`) ?? addButtonRef.current)
      : addButtonRef.current;
  }, [flatItems]);

  /** 놓을 자리를 갱신한다. 같은 값이면 상태를 바꾸지 않아 pointermove 마다 다시 그리지 않는다. */
  function updateDropTarget(next: DropTarget | null) {
    const prev = dropTargetRef.current;
    const same =
      prev === next ||
      (prev !== null &&
        next !== null &&
        prev.position === next.position &&
        samePath(prev.overPath, next.overPath));
    if (same) return;
    dropTargetRef.current = next;
    setDropTarget(next);
  }
  // useSensor 는 옵션을 메모이즈하므로 coordinateGetter 는 ref 와 안정적인 setter 로만 값을 다룬다.
  // updateDropTarget 은 ref 와 setState 만 쓰므로 첫 렌더의 것을 잡아도 늘 최신 상태로 동작한다.
  const updateDropTargetRef = useRef(updateDropTarget);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    // 키보드는 행을 옮기는 대신 「놓을 자리」 목록을 방향키로 한 칸씩 고른다(WD-1261).
    // 좌표는 움직이지 않으므로 항상 undefined 를 돌려주고, 방향키는 preventDefault 로 ScrollArea 스크롤을 막는다
    // (끝에 걸려 더 못 가도 마찬가지). 그 밖의 키(Tab 등)는 건드리지 않는다.
    useSensor(KeyboardSensor, {
      coordinateGetter: (event) => {
        // code 만 보면 NumLock 끈 숫자패드(code Numpad2, key ArrowDown) 같은 입력을 놓친다 — key 도 함께 본다
        const isDown = event.code === 'ArrowDown' || event.key === 'ArrowDown';
        const isUp = event.code === 'ArrowUp' || event.key === 'ArrowUp';
        if (!isDown && !isUp) return undefined;
        event.preventDefault();
        const slots = slotsRef.current;
        if (slots.length === 0) return undefined;
        slotIndexRef.current = stepSlot(slotIndexRef.current, slots.length, isDown ? 1 : -1);
        updateDropTargetRef.current(slots[slotIndexRef.current]);
        return undefined;
      },
    }),
  );

  // 행 고유 id — 끌기 id 이자 React key. 섹션 객체마다 붙는 안정 uid(key 와 무관)라 key 가 겹쳐도 행이 구분되고,
  // 옮긴 뒤에도 같은 섹션이 같은 id 를 유지해 포커스된 DOM 행이 그 섹션을 계속 따라간다(WD-1263).
  const rowIds = flatItems.map(({ section }) => rowIdOf(section));

  // 포인터가 행 안에 있으면 그 행, 행 사이·밖이면 가장 가까운 행을 대상으로 삼는다
  const collisionDetection: CollisionDetection = (args) => {
    // delta 는 스크롤 보정이 들어가고 over.rect 는 현재 뷰포트 좌표라, activatorEvent.clientY + delta.y 는
    // 끌다가 스크롤하면 어긋난다. 포인터의 실제 뷰포트 좌표를 여기서 받아 handleDragMove 가 쓴다.
    pointerRef.current = args.pointerCoordinates;
    const within = pointerWithin(args);
    return within.length > 0 ? within : closestCenter(args);
  };

  /** 끌기 상태를 모두 비운다(놓기·취소 공통) */
  function resetDrag() {
    setActiveId(null);
    slotsRef.current = [];
    slotIndexRef.current = 0;
    pointerRef.current = null;
    updateDropTarget(null);
  }

  /** 끌기 결과 안내(집기·놓기·취소)를 낸다 — seq 를 올려 같은 문구도 영역을 새로 마운트해 다시 읽히게 한다(WD-1551) */
  function announceDrop(text: string) {
    setDropNotice((prev) => ({ seq: prev.seq + 1, text }));
  }

  /** 보이는 행 인덱스의 섹션 이름을 따옴표로 감싼다 — 안내 문구에서 이름 경계를 분명히 하려고 */
  function quotedNameAt(idx: number) {
    return `"${sectionDisplayName(flatItems[idx].section)}"`;
  }

  function handleDragStart(event: DragStartEvent) {
    setActiveId(String(event.active.id));
    if (!(event.activatorEvent instanceof KeyboardEvent)) return;
    // 키보드 끌기: 보이는 행으로 놓을 자리 목록을 만들고 원래 자리에서 시작한다
    const idx = rowIds.indexOf(String(event.active.id));
    if (idx === -1) return;
    const { slots, startIndex } = buildKeyboardSlots(flatItems, flatItems[idx].path);
    slotsRef.current = slots;
    slotIndexRef.current = startIndex;
    // 원래 자리를 못 찾았으면(startIndex -1) 놓을 자리를 미리 정하지 않는다 — 방향키를 눌러야 정해진다
    updateDropTarget(startIndex >= 0 ? slots[startIndex] : null);
    // WD-1551: dnd-kit 기본 「Picked up …」 안내를 껐으므로 어떤 섹션을 집었는지는 앱이 한국어로 알린다(놓을 자리는 section-drop-announce 가 잇는다)
    announceDrop(`${quotedNameAt(idx)} 섹션을 집었습니다.`);
  }

  /** 마우스 끌기 중 포인터 높이로 앞·안·뒤를 정한다. 키보드 끌기는 coordinateGetter 가 정하므로 건드리지 않는다. */
  function handleDragMove(event: DragMoveEvent) {
    // KeyboardEvent 에는 clientY 가 없어 NaN 이 되고 키보드가 고른 자리를 덮어쓴다
    if (event.activatorEvent instanceof KeyboardEvent) return;
    const { active, over } = event;
    const activeIdx = rowIds.indexOf(String(active.id));
    if (activeIdx === -1) return;
    const overIdx = over ? rowIds.indexOf(String(over.id)) : -1;
    // over 가 없거나 그 행을 못 찾으면 이전 자리를 남기지 않고 비운다(놓아도 아무 일도 없다)
    if (!over || overIdx === -1) {
      updateDropTarget(null);
      return;
    }
    // 포인터 좌표를 아직 못 받았으면 이번 이동은 건너뛴다
    const pointerY = pointerRef.current?.y;
    if (pointerY === undefined) return;
    const position = positionFromPointer({
      overAcceptsInside: flatItems[overIdx].section.type === 'group' && canHoldChildren(flatItems[overIdx].path),
      activeIsGroup: flatItems[activeIdx].section.type === 'group',
      pointerY,
      rect: { top: over.rect.top, height: over.rect.height },
    });
    updateDropTarget(mouseDropTarget(flatItems, flatItems[activeIdx].path, flatItems[overIdx].path, position));
  }

  function handleDragEnd(event: DragEndEvent) {
    // 키보드 끌기는 문서의 keydown 을 들어 화면의 inert 잠금을 지나친다. 저장 중에 옮기면 보낸 내용에 없어
    // 저장이 끝날 때 말없이 사라지므로 취소로 다룬다(WD-1932)
    if (locked) {
      handleDragCancel(event);
      return;
    }
    const target = dropTargetRef.current;
    const activeIdx = rowIds.indexOf(String(event.active.id));
    resetDrag();
    if (activeIdx === -1) return;
    const activePath = flatItems[activeIdx].path;
    const unchanged = !target || moveSectionInTree(sections, activePath, target.overPath, target.position) === sections;
    // 바뀌는 놓기인데 편집이 막혀 있으면 「옮겼습니다」라고 알리기 전에 취소로 다룬다 (WD-2098)
    if (!unchanged && !canEdit()) {
      handleDragCancel(event);
      return;
    }
    // 놓은 결과를 한국어로 알린다 — 같은 자리면 「제자리」, 옮겼으면 「옮겼습니다」
    announceDrop(`${quotedNameAt(activeIdx)} 섹션을 ${unchanged ? '제자리에 두었습니다' : '옮겼습니다'}.`);
    // 놓아도 바뀌는 게 없으면(같은 자리) onMove 를 부르지 않아 폼이 미저장으로 표시되지 않는다
    if (unchanged) return;
    onMove(activePath, target.overPath, target.position);
  }

  /** 끌기 취소(Esc 등) — 상태를 비우고 취소 사실을 한국어로 알린다(WD-1551) */
  function handleDragCancel(event: DragCancelEvent) {
    const idx = rowIds.indexOf(String(event.active.id));
    resetDrag();
    if (idx === -1) return;
    announceDrop(`${quotedNameAt(idx)} 섹션 옮기기를 취소했습니다.`);
  }

  const activeItem = activeId
    ? flatItems.find((_, i) => rowIds[i] === activeId)
    : null;

  // 놓을 자리 → 행별 표시(줄·안 강조). 끌기 중 다른 까닭의 렌더마다 다시 계산하지 않게 메모한다
  const indicatorMap = useMemo(() => indicatorFor(dropTarget, flatItems), [dropTarget, flatItems]);
  // 놓아도 순서가 그대로인 자리인지 — 낭독 「원래 자리」에 쓴다(끌기 중 렌더마다 트리를 다시 만들지 않게 메모)
  const activePath = activeItem?.path;
  const isOriginalSlot = useMemo(
    () =>
      !!activePath &&
      !!dropTarget &&
      moveSectionInTree(sections, activePath, dropTarget.overPath, dropTarget.position) === sections,
    [sections, activePath, dropTarget],
  );

  // 키보드 끌기는 방향키가 스크롤하지 않으므로(preventDefault) 표시가 있는 행을 직접 보이게 한다
  useEffect(() => {
    if (slotsRef.current.length === 0) return;
    const [rowKey] = indicatorMap.keys();
    if (!rowKey) return;
    containerRef.current
      ?.querySelector(`[data-row-path="${rowKey}"]`)
      ?.scrollIntoView?.({ block: 'nearest' });
  }, [indicatorMap]);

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
        <div className="p-2" ref={containerRef}>
          <DndContext
            sensors={sensors}
            collisionDetection={collisionDetection}
            onDragStart={handleDragStart}
            onDragMove={handleDragMove}
            onDragOver={handleDragMove}
            onDragEnd={handleDragEnd}
            onDragCancel={handleDragCancel}
            accessibility={{ announcements: SILENT_ANNOUNCEMENTS, screenReaderInstructions: SCREEN_READER_INSTRUCTIONS }}
          >
            {/* 행은 끌어도 제자리에 둔다(strategy 가 null) — 놓을 자리는 줄·강조로 보여 주므로 행이 밀리면 포인터 위치와 어긋난다 */}
            <SortableContext items={rowIds} strategy={noShiftStrategy}>
              {flatItems.map(({ section, depth, path }, i) => (
                <SectionTreeItem
                  key={rowIds[i]}
                  sortableId={rowIds[i]}
                  section={section}
                  depth={depth}
                  isSelected={rowIds[i] === selectedRowId}
                  isCollapsed={collapsedRowIds.has(rowIds[i])}
                  rowPath={path}
                  dropIndicator={indicatorMap.get(path.join('.'))}
                  onSelect={() => onSelect(rowIds[i])}
                  onRemove={() => handleRemove(path, i)}
                  canRemove={canEdit}
                  restoreFocusRef={restoreFocusRef}
                  onToggleCollapse={() => onToggleCollapse(rowIds[i])}
                  // 최대 깊이 그룹에는 하위 추가를 내놓지 않는다 — 끌어 놓기 「안」 자리와 같은 규칙(WD-1261 리뷰 후속)
                  onAddChild={
                    section.type === 'group' && canHoldChildren(path) ? (type) => handleAdd(type, rowIds[i]) : undefined
                  }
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

      {/* 끌기 중 놓을 자리를 스크린리더에 알린다(예: 「셋째 섹션」 앞). 끌기가 아니면 비워 둔다.
          놓아도 순서가 그대로인 자리(키보드 끌기의 시작 자리 등)는 「끄는 섹션 앞」처럼 뜻 없는 문구 대신 「원래 자리」로 알린다 */}
      <div data-testid="section-drop-announce" aria-live="polite" className="sr-only">
        {activeItem && dropTarget ? (isOriginalSlot ? '원래 자리' : describeSlot(dropTarget, flatItems)) : ''}
      </div>

      {/* WD-1382: 삭제 결과 안내 — 행이 사라진 뒤 남은 개수까지 스크린리더에 알린다.
          key 로 매번 새로 마운트 해 같은 문구가 연달아 나와도 다시 낭독된다(계획·WD-774 패턴) */}
      <div key={`delete-${deleteNotice.seq}`} data-testid="section-delete-announce" role="status" aria-live="polite" className="sr-only">
        {deleteNotice.text}
      </div>

      {/* WD-1551: 놓기·취소 결과 안내 — dnd-kit 기본 영문 낭독 대신 한국어로 알린다 */}
      <div key={`drop-${dropNotice.seq}`} data-testid="section-drop-result-announce" role="status" aria-live="polite" className="sr-only">
        {dropNotice.text}
      </div>

      {/* Add buttons */}
      <div className="flex gap-2 p-3 border-t">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button ref={addButtonRef} variant="outline" size="sm" className="flex-1 border-dashed">
              <Plus className="h-3.5 w-3.5" /> 섹션 추가
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            {SECTION_TYPES
              .filter(t => t.type !== 'group')
              .map(t => (
                <DropdownMenuItem key={t.type} onClick={() => handleAdd(t.type as SectionType)}>
                  <t.icon aria-hidden="true" /> {t.label}
                </DropdownMenuItem>
              ))}
          </DropdownMenuContent>
        </DropdownMenu>
        <Button
          variant="outline"
          size="sm"
          className="flex-1 border-dashed"
          onClick={() => handleAdd('group' as SectionType)}
        >
          <Plus className="h-3.5 w-3.5" /> 그룹 추가
        </Button>
      </div>
    </div>
  );
}
