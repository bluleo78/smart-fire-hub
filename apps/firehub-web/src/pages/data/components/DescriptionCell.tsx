import { Loader2,Pencil } from 'lucide-react';
import React, { useCallback } from 'react';
import { toast } from 'sonner';

import { Input } from '../../../components/ui/input';
import { useUpdateColumn } from '../../../hooks/queries/useDatasets';
import { isImeComposing } from '../../../hooks/useOverlayEscape';
import { handleApiError } from '../../../lib/api-error';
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
}

export function DescriptionCell({
  col,
  datasetId,
  isEditing,
  onStartEdit,
  onEndEdit,
}: DescriptionCellProps) {
  const [value, setValue] = React.useState(col.description ?? '');
  const [saving, setSaving] = React.useState(false);
  const updateColumn = useUpdateColumn(datasetId, col.id);

  React.useEffect(() => {
    if (!isEditing) {
      setValue(col.description ?? '');
    }
  }, [col.description, isEditing]);

  const handleSave = useCallback(async () => {
    setSaving(true);
    try {
      await updateColumn.mutateAsync({ description: value });
      toast.success('설명이 저장되었습니다.');
      onEndEdit();
    } catch (error) {
      handleApiError(error, '설명 저장에 실패했습니다.');
      setValue(col.description ?? '');
      onEndEdit();
    } finally {
      setSaving(false);
    }
  }, [value, col.description, updateColumn, onEndEdit]);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLInputElement>) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        handleSave();
      } else if (e.key === 'Escape') {
        // 한글 조합 중 Esc 는 조합 취소용 — 편집을 닫거나 값을 되돌리지 않는다 (WD-1751)
        if (isImeComposing(e.nativeEvent)) return;
        // 이 Escape 는 편집 취소에 썼다고 표시한다 — AI 알림 패널 등 바깥 겹이 다시 써서 함께 닫히지 않게 (WD-1754)
        e.preventDefault();
        setValue(col.description ?? '');
        onEndEdit();
      }
    },
    [handleSave, col.description, onEndEdit]
  );

  // 조회 전용 — 연필만 숨기면 클릭 편집이 그대로 살아 있으므로 클릭 핸들러째 없는 표시 전용으로 그린다.
  if (!onStartEdit) {
    return (
      // 말줄임돼도 마우스를 올리면 전체 설명이 보이게 한다 — 설명이 없어 「-」 를 보일 땐 title 없음 (WD-1027)
      <span className="block truncate text-sm max-w-xs" title={col.description || undefined}>
        {col.description || <span className="text-muted-foreground">-</span>}
      </span>
    );
  }

  if (isEditing) {
    return (
      <div className="flex items-center gap-1">
        <Input
          className="h-7 text-sm py-0 px-2"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={handleKeyDown}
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
