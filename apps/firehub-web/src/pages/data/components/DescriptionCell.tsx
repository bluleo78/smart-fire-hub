import { Loader2,Pencil } from 'lucide-react';
import React from 'react';
import { toast } from 'sonner';

import { Input } from '../../../components/ui/input';
import { useUpdateColumn } from '../../../hooks/queries/useDatasets';
import { useImeSafeEnter } from '../../../hooks/useImeSafeEnter';
import { isImeComposing } from '../../../hooks/useOverlayEscape';
import type { ReportDirty } from '../../../hooks/useUnsavedChangesGuard';
import { handleApiError } from '../../../lib/api-error';
import { isFocusDropped } from '../../../lib/focus-lost';
import { FOCUS_RING } from '../../../lib/focus-ring';
import { cn } from '../../../lib/utils';
import type { DatasetColumnResponse } from '../../../types/dataset';

interface DescriptionCellProps {
  col: DatasetColumnResponse;
  datasetId: number;
  isEditing: boolean;
  /**
   * 클릭 편집 시작. 미지정이면 편집 불가 — 클릭·연필 아이콘 없이 글만 보인다. 설명 저장(PUT 컬럼)은 dataset:write 라
   * 권한이 없는 사용자에겐 넘기지 않는다 (WD-139, 툴바 버튼과 같은 "콜백 없음 = 진입점 없음" 규칙).
   */
  onStartEdit?: () => void;
  onEndEdit: () => void;
  /** 저장하지 않은 글이 있는지 부모에 알린다 — 탭·화면 이동 전에 확인하기 위한 것 (WD-1789) */
  onDirtyChange?: ReportDirty;
}

export function DescriptionCell({
  col,
  datasetId,
  isEditing,
  onStartEdit,
  onEndEdit,
  onDirtyChange,
}: DescriptionCellProps) {
  const [value, setValue] = React.useState(col.description ?? '');
  const [saving, setSaving] = React.useState(false);
  // 저장을 보낸 칸은 성공·Esc 까지 스스로 열려 있다 — 그 사이 다른 칸을 열어 isEditing 이 꺼져도 친 글이 남게 (WD-1771)
  const [held, setHeld] = React.useState(false);
  const open = isEditing || held;
  const inputRef = React.useRef<HTMLInputElement>(null);
  const buttonRef = React.useRef<HTMLButtonElement | null>(null);
  // 앞 렌더의 열림 상태 — 「열림 → 닫힘」 순간만 골라내기 위한 것 (WD-1790)
  const wasOpenRef = React.useRef(open);
  const updateColumn = useUpdateColumn(datasetId, col.id);

  // 칸이 열려 있고 저장된 설명과 다른 글이 있으면 잃을 것이 있다 — 저장 실패로 남은 칸도 포함한다 (WD-1789)
  const dirty = !!onStartEdit && open && value !== (col.description ?? '');
  React.useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);
  // 탭 전환 등으로 unmount 될 때 false 로 정리해 부모 쪽 가드가 남지 않게 한다 (WD-1789)
  React.useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);

  // next 는 상태가 아니라 DOM 값이다 — 조합이 끝나는 순간에는 상태가 아직 옛 값일 수 있다(WD-1755).
  const handleSave = async (next: string) => {
    // 상태를 보낼 값에 맞춘다 — 실패해 입력이 남을 때 옛 상태가 마지막 글자를 되돌리지 않게 (WD-1771)
    setValue(next);
    setSaving(true);
    setHeld(true);
    try {
      await updateColumn.mutateAsync({ description: next });
      toast.success('설명이 저장되었습니다.');
      setHeld(false);
      onEndEdit();
    } catch (error) {
      // 실패해도 편집을 닫지 않는다 — 친 글을 남겨 바로 다시 저장하거나 Esc 로 버릴 수 있게 (WD-1771)
      handleApiError(error, '설명 저장에 실패했습니다.');
    } finally {
      setSaving(false);
    }
  };

  // 한글 조합 중 Enter 한 번이 확정된 값으로 한 번만 저장되게 한다(WD-1755).
  const ime = useImeSafeEnter(handleSave);
  const { reset } = ime;

  React.useEffect(() => {
    if (!open) {
      setValue(col.description ?? '');
      // 저장 중 입력이 꺼지면 확정 Enter 의 keyup 이 오지 않는다 — 남은 거르기 표시가 다음 편집의 Enter 를 먹지 않게 비운다(WD-1755)
      reset();
    }
  }, [col.description, open, reset]);

  // 저장이 끝났는데 입력이 남아 있으면(실패) 다시 칠 수 있게 되돌린다 (WD-1771)
  React.useEffect(() => {
    if (saving || !inputRef.current) return;
    // 잠긴 동안에는 확정 Enter 의 keyup 이 오지 않는다 — 남은 거르기 표시가 다음 Enter 를 먹지 않게 비운다
    reset();
    // 저장 중 사용자가 다른 곳으로 옮긴 초점은 빼앗지 않고, 스크롤해 둔 화면도 끌고 돌아오지 않는다
    if (isFocusDropped(document.activeElement)) inputRef.current.focus({ preventScroll: true });
  }, [saving, reset]);

  // 닫히며 입력이 사라져 초점이 body 로 떨어졌을 때만 설명 칸 버튼으로 돌려준다 — 키보드 사용자가 표에서 보던 자리를 잃지 않게.
  // 사용자가 다른 버튼·다른 칸의 입력으로 옮긴 초점은 빼앗지 않고(빈 곳을 누른 것은 초점을 잃은 것과 구분되지 않아 돌려준다), 스크롤해 둔 화면도 끌고 돌아오지 않는다 (WD-1790)
  React.useEffect(() => {
    const wasOpen = wasOpenRef.current;
    wasOpenRef.current = open;
    if (wasOpen && !open && isFocusDropped()) buttonRef.current?.focus({ preventScroll: true });
  }, [open]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') {
      // 한글 조합 중 Esc 는 조합 취소용 — 편집을 닫거나 값을 되돌리지 않는다 (WD-1751)
      if (isImeComposing(e.nativeEvent)) return;
      // 이 Escape 는 편집 취소에 썼다고 표시한다 — AI 알림 패널 등 바깥 겹이 다시 써서 함께 닫히지 않게 (WD-1754)
      e.preventDefault();
      setValue(col.description ?? '');
      setHeld(false);
      onEndEdit();
      return;
    }
    // 누르고 있는 Enter 의 반복 입력은 useImeSafeEnter 가 버린다 — 버튼에서 연 그 누름이 곧바로 저장되지 않는다 (WD-1790)
    ime.onKeyDown(e);
  };

  // 조회 전용 — 연필만 숨기면 클릭 편집이 그대로 살아 있으므로 클릭 핸들러째 없는 표시 전용으로 그린다.
  if (!onStartEdit) {
    return (
      // 말줄임돼도 마우스를 올리면 전체 설명이 보이게 한다 — 설명이 없어 「-」 를 보일 땐 title 없음 (WD-1027)
      <span className="block truncate text-sm max-w-xs" title={col.description || undefined}>
        {col.description || <span className="text-muted-foreground">-</span>}
      </span>
    );
  }

  if (open) {
    return (
      <div className="flex items-center gap-1">
        <Input
          ref={inputRef}
          // 실패로 남은 칸과 편집 중인 칸이 함께 열릴 수 있어, 어느 필드의 설명인지 이름으로 구분한다 (WD-1771)
          aria-label={`${col.columnName} 설명`}
          className="h-7 text-sm py-0 px-2"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={handleKeyDown}
          onCompositionStart={ime.onCompositionStart}
          onCompositionEnd={ime.onCompositionEnd}
          onKeyUp={ime.onKeyUp}
          onBlur={ime.onBlur}
          disabled={saving}
          autoFocus
        />
        {saving && <Loader2 className="animate-spin shrink-0" size={14} />}
      </div>
    );
  }

  // 보기 상태는 네이티브 버튼 — Tab 으로 닿고 Enter·Space 로 열린다. 이름에 설명을 붙여 스크린 리더에서 글이 사라지지 않게 한다 (WD-1790)
  const label = `${col.columnName} 설명 편집`;

  return (
    <button
      ref={buttonRef}
      type="button"
      className={cn(
        'group flex min-h-8 w-full max-w-xs cursor-pointer items-center gap-1 rounded-sm text-left',
        FOCUS_RING,
      )}
      aria-label={col.description ? `${label}: ${col.description}` : label}
      onClick={onStartEdit}
      // 저장 뒤 초점이 돌아온 버튼에서 Enter 를 계속 누르고 있어도 다시 열리지 않게 반복 입력의 클릭을 막는다 (WD-1790)
      onKeyDown={(e) => {
        if (e.key === 'Enter' && e.repeat) e.preventDefault();
      }}
    >
      {/* 말줄임돼도 마우스를 올리면 전체 설명이 보이게 한다 — 설명 없으면 title 없음 (WD-1027) */}
      <span className="min-w-0 truncate text-sm" title={col.description || undefined}>
        {col.description || <span className="text-muted-foreground">-</span>}
      </span>
      {/* 초점은 svg 가 아니라 버튼이 받으므로 group-focus-visible 로 연필을 보인다 (WD-1790) */}
      <Pencil
        size={14}
        aria-hidden="true"
        className="shrink-0 text-muted-foreground opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100 transition-opacity"
      />
    </button>
  );
}
