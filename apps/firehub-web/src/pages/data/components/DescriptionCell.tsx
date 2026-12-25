import { Loader2,Pencil } from 'lucide-react';
import React from 'react';
import { toast } from 'sonner';

import { datasetsApi } from '../../../api/datasets';
import { Input } from '../../../components/ui/input';
import { datasetDetailKey, useOnColumnSaved, useUpdateColumn } from '../../../hooks/queries/useDatasets';
import { useConflictReload } from '../../../hooks/useConflictReload';
import { useImeSafeEnter } from '../../../hooks/useImeSafeEnter';
import { isImeComposing } from '../../../hooks/useOverlayEscape';
import type { ReportDirty } from '../../../hooks/useUnsavedChangesGuard';
import { handleApiError, handleLateApiError, isEditConflict } from '../../../lib/api-error';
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
  const saved = col.description ?? '';
  // 사용자가 고친 글 — 손대지 않았으면 null 이고 칸은 저장된 설명을 따라간다. 열어만 둔 칸이 그사이 바뀐 서버 설명과 달라져
  // 저장하지 않은 글로 세이거나, 그대로 누른 Enter 가 새 설명을 옛 글로 덮지 않게 (WD-1789)
  // base 는 고치기 시작할 때 본 설명이다 — 저장할 때 함께 보내, 그사이 남이 바꾼 설명을 알림 없이 덮지 않게 한다 (WD-1953)
  const [draft, setDraft] = React.useState<{ text: string; base: string } | null>(null);
  const { text: value, base } = draft ?? { text: saved, base: saved };
  /** 친 글을 담는다 — 저장된 설명과 같아지면 손대지 않은 것으로 되돌린다 */
  const setValue = (next: string) => setDraft(next === saved ? null : { text: next, base });
  // 「필드 수정」 창에서 보낸 내 저장이 고치는 사이 설명을 바꿨으면 그 값이 본 값이다 — 내 저장과 충돌하지 않게 (WD-1953)
  useOnColumnSaved(datasetId, col.id, ({ description }) => {
    if (description !== undefined) setDraft((current) => current && { ...current, base: description ?? '' });
  });
  const [saving, setSaving] = React.useState(false);
  // 저장된 설명과 다른 친 글 — 있으면 다른 칸을 열어도 닫지 않는다(실패한 저장 포함). 같은 설명이 되면 잃을 것이 없어 닫힌다 (WD-1803)
  const hasUnsavedDraft = value !== saved;
  // 저장 중인 칸은 응답까지 열려 있다 — 다른 칸을 열어 isEditing 이 꺼져도, 저장 중 재조회가 보낸 글과 같은 설명을
  // 가져와도 입력이 남게 (WD-1771)
  const open = isEditing || saving || hasUnsavedDraft;
  const buttonRef = React.useRef<HTMLButtonElement | null>(null);
  // 앞 렌더의 열림 상태 — 「열림 → 닫힘」 순간만 골라내기 위한 것 (WD-1790)
  const wasOpenRef = React.useRef(open);
  const updateColumn = useUpdateColumn();
  const { fetchLatest } = useConflictReload(open);

  // 저장된 설명과 다른 친 글이 있으면 잃을 것이 있다 — 저장 실패·다른 칸을 열어 남은 칸도 포함한다 (WD-1789)
  const dirty = !!onStartEdit && hasUnsavedDraft;
  React.useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);
  // 탭 전환 등으로 unmount 될 때 false 로 정리해 부모 쪽 가드가 남지 않게 한다 (WD-1789)
  React.useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);

  /**
   * 편집 충돌 뒤 지금 설명을 읽어 알리고 기준을 그 값으로 올린다 (WD-1953) — 친 글은 남아, 안내를 보고 다시 저장하면 덮어쓴다.
   * 못 읽었으면 기준을 그대로 둔다 — 못 본 설명을 다음 저장이 덮지 않고 다시 충돌로 알려지게.
   */
  const showConflict = async (error: unknown, text: string) => {
    let latest: DatasetColumnResponse | undefined;
    try {
      const detail = await fetchLatest(datasetDetailKey(datasetId), () =>
        datasetsApi.getDatasetById(datasetId).then((r) => r.data),
      );
      latest = detail?.columns.find((c) => c.id === col.id);
    } catch {
      // 못 읽은 까닭보다 저장되지 않은 까닭이 먼저다 — 아래에서 서버의 충돌 문구로 알린다
    }
    if (!latest) {
      // 칸을 떠난 뒤일 수도 있어 어느 필드인지 넣는다
      handleLateApiError(error, `「${col.columnName}」 설명 저장에 실패했습니다`);
      return;
    }
    const current = latest.description ?? '';
    setDraft({ text, base: current });
    // 할 일을 앞에 두고 긴 설명은 줄인다 — 알림이 길어져 할 일이 묻히지 않게. 전문은 Esc 로 되돌리면 칸에 보인다
    const shown = current.length > 100 ? `${current.slice(0, 100)}…` : current;
    toast.error(
      `「${latest.columnName}」 설명이 다른 곳에서 먼저 바뀌었습니다. 다시 저장하면 친 글로 바뀌고, Esc 를 누르면 그대로 둡니다. ${shown ? `지금 설명: 「${shown}」` : '지금은 설명이 없습니다.'}`,
    );
  };

  // next 는 상태가 아니라 DOM 값이다 — 조합이 끝나는 순간에는 상태가 아직 옛 값일 수 있다(WD-1755).
  const handleSave = async (next: string) => {
    // 저장 중에도 초점이 남아 Enter 가 온다 — 같은 저장을 두 번 보내지 않는다 (WD-1771)
    if (saving) return;
    // 상태를 보낼 값에 맞춘다 — 실패해 입력이 남을 때 옛 상태가 마지막 글자를 되돌리지 않게 (WD-1771).
    // 저장된 설명과 같아도 친 글로 담는다 — 저장 중 온 재조회가 보낸 글을 다른 설명으로 바꿔 보이지 않게 (WD-1789)
    setDraft({ text: next, base });
    setSaving(true);
    try {
      await updateColumn.mutateAsync({ datasetId, columnId: col.id, data: { description: next, expected: { description: base } } });
      toast.success('설명이 저장되었습니다.');
      // 친 글도 함께 비운다 — 상세 캐시가 아직 화면에 오지 않아 옛 설명과 달라 보여도 칸이 닫히게 (WD-1803)
      setDraft(null);
      onEndEdit();
    } catch (error) {
      // 실패해도 편집을 닫지 않는다 — 친 글을 남겨 바로 다시 저장하거나 Esc 로 버릴 수 있게 (WD-1771)
      if (isEditConflict(error)) await showConflict(error, next);
      else handleApiError(error, '설명 저장에 실패했습니다.');
    } finally {
      setSaving(false);
    }
  };

  // 한글 조합 중 Enter 한 번이 확정된 값으로 한 번만 저장되게 한다(WD-1755).
  const ime = useImeSafeEnter(handleSave);
  const { reset } = ime;

  React.useEffect(() => {
    if (!open) setDraft(null);
  }, [open]);

  // 확정 Enter 의 keyup 은 오지 않을 수 있다(IME·입력칸 닫힘) — 저장이 끝나거나 칸이 닫히면 남은 거르기 표시를 비워
  // 다음 Enter(다시 연 편집 포함)를 먹지 않게 한다 (WD-1755)
  React.useEffect(() => {
    if (!saving) reset();
  }, [open, saving, reset]);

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
      // 이미 보낸 저장은 되돌릴 수 없다 — 응답이 올 때까지 닫지 않는다 (WD-1771)
      if (saving) return;
      setDraft(null);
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
          // 친 글이 남은 칸과 편집 중인 칸이 함께 열릴 수 있어, 어느 필드의 설명인지 이름으로 구분한다 (WD-1771)
          aria-label={`${col.columnName} 설명`}
          className={cn('h-7 text-sm py-0 px-2', saving && 'opacity-50')}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={handleKeyDown}
          // 초점을 받은 칸이 편집 중인 칸이 된다 — 남아 있던 칸을 원래 글로 되돌리는 순간 닫히지 않게 (WD-1803)
          onFocus={onStartEdit}
          onCompositionStart={ime.onCompositionStart}
          onCompositionEnd={ime.onCompositionEnd}
          onKeyUp={ime.onKeyUp}
          onBlur={ime.onBlur}
          // disabled 로 잠그면 브라우저가 초점을 떼어 가, 두 칸의 저장이 겹칠 때 초점이 엉뚱한 칸으로 돌아간다 — readOnly 는 초점을 남긴다 (WD-1771)
          readOnly={saving}
          aria-busy={saving}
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
