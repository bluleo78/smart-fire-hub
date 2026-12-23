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
  const saved = col.description ?? '';
  // 사용자가 고친 글 — 손대지 않았으면 null 이고 칸은 저장된 설명을 따라간다. 열어만 둔 칸이 그사이 바뀐 서버 설명과 달라져
  // 저장하지 않은 글로 세이거나, 그대로 누른 Enter 가 새 설명을 옛 글로 덮지 않게 (WD-1789)
  const [draft, setDraft] = React.useState<string | null>(null);
  const value = draft ?? saved;
  /** 친 글을 담는다 — 저장된 설명과 같아지면 손대지 않은 것으로 되돌린다 */
  const setValue = (next: string) => setDraft(next === saved ? null : next);
  const [saving, setSaving] = React.useState(false);
  // 저장을 보낸 칸은 성공·Esc 까지 스스로 열려 있다 — 그 사이 다른 칸을 열어 isEditing 이 꺼져도 친 글이 남게 (WD-1771)
  const [held, setHeld] = React.useState(false);
  const open = isEditing || held;
  const inputRef = React.useRef<HTMLInputElement>(null);
  const updateColumn = useUpdateColumn(datasetId, col.id);

  // 칸이 열려 있고 저장된 설명과 다른 글이 있으면 잃을 것이 있다 — 저장 실패로 남은 칸도 포함한다 (WD-1789)
  const dirty = !!onStartEdit && open && value !== saved;
  React.useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);
  // 탭 전환 등으로 unmount 될 때 false 로 정리해 부모 쪽 가드가 남지 않게 한다 (WD-1789)
  React.useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);

  // next 는 상태가 아니라 DOM 값이다 — 조합이 끝나는 순간에는 상태가 아직 옛 값일 수 있다(WD-1755).
  const handleSave = async (next: string) => {
    // 상태를 보낼 값에 맞춘다 — 실패해 입력이 남을 때 옛 상태가 마지막 글자를 되돌리지 않게 (WD-1771).
    // 저장된 설명과 같아도 친 글로 담는다 — 저장 중 온 재조회가 보낸 글을 다른 설명으로 바꿔 보이지 않게 (WD-1789)
    setDraft(next);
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
      setDraft(null);
      // 저장 중 입력이 꺼지면 확정 Enter 의 keyup 이 오지 않는다 — 남은 거르기 표시가 다음 편집의 Enter 를 먹지 않게 비운다(WD-1755)
      reset();
    }
  }, [open, reset]);

  // 저장이 끝났는데 입력이 남아 있으면(실패) 다시 칠 수 있게 되돌린다 (WD-1771)
  React.useEffect(() => {
    if (saving || !inputRef.current) return;
    // 잠긴 동안에는 확정 Enter 의 keyup 이 오지 않는다 — 남은 거르기 표시가 다음 Enter 를 먹지 않게 비운다
    reset();
    // 저장 중 사용자가 다른 곳으로 옮긴 초점은 빼앗지 않고, 스크롤해 둔 화면도 끌고 돌아오지 않는다
    if (isFocusDropped(document.activeElement)) inputRef.current.focus({ preventScroll: true });
  }, [saving, reset]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') {
      // 한글 조합 중 Esc 는 조합 취소용 — 편집을 닫거나 값을 되돌리지 않는다 (WD-1751)
      if (isImeComposing(e.nativeEvent)) return;
      // 이 Escape 는 편집 취소에 썼다고 표시한다 — AI 알림 패널 등 바깥 겹이 다시 써서 함께 닫히지 않게 (WD-1754)
      e.preventDefault();
      setDraft(null);
      setHeld(false);
      onEndEdit();
      return;
    }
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

  return (
    <div
      className="group flex items-center gap-1 cursor-pointer max-w-xs"
      onClick={onStartEdit}
    >
      {/* 말줄임돼도 마우스를 올리면 전체 설명이 보이게 한다 — 설명 없으면 title 없음 (WD-1027) */}
      <span className="truncate text-sm" title={col.description || undefined}>
        {col.description || <span className="text-muted-foreground">-</span>}
      </span>
      <Pencil
        size={14}
        className="shrink-0 text-muted-foreground opacity-0 group-hover:opacity-100 focus-visible:opacity-100 transition-opacity"
      />
    </div>
  );
}
