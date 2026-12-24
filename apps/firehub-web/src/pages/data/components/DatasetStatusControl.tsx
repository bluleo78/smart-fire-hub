import { Shield } from 'lucide-react';
import { useRef, useState } from 'react';
import { toast } from 'sonner';

import { Button } from '../../../components/ui/button';
import { Input } from '../../../components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '../../../components/ui/popover';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../../components/ui/select';
import { useUpdateStatus } from '../../../hooks/queries/useDatasets';
import { keepOpenOnImeEscape } from '../../../hooks/useOverlayEscape';
import { handleApiError } from '../../../lib/api-error';
import type { DatasetDetailResponse } from '../../../types/dataset';

/** 상태 노트 최대 길이(WD-381) — api UpdateStatusRequest.NOTE_MAX_LENGTH 와 같은 값. 머리에 보이는 짧은 사유라 길게 받지 않는다. */
const STATUS_NOTE_MAX_LENGTH = 500;

/**
 * 머리글의 「상태 변경」 버튼과 팝오버.
 * 열림·입력·저장 요청을 여기서 가져, 페이지가 key 로 데이터셋마다 새로 만들면 앞 데이터셋에서 연 팝오버와 친 값이 남지 않고
 * 앞 데이터셋의 늦은 저장 응답이 다음 데이터셋의 팝오버를 닫지 않는다 (WD-1893)
 *
 * 입력은 창을 여는 순간에 채운다 — 화면을 연 뒤 바뀐 값이나 고치다 버린 값이 남으면, 노트만 고쳐 저장해도 옛 상태로 되돌아간다.
 * 저장이 도는 중이거나 실패했으면 닫을 때의 입력을 되살린다 — 실패한 입력은 「취소」로만 버린다. 열려 있는 동안 데이터셋이 다시 읽혀도 치던 내용은 덮지 않는다.
 * 저장 응답은 저장을 누른 때 그대로인 창만 닫는다 — 그 사이 다시 열거나 더 친 입력이 늦은 응답에 사라지지 않게 (WD-1906)
 */
export function DatasetStatusControl({ dataset }: { dataset: DatasetDetailResponse }) {
  const updateStatus = useUpdateStatus(dataset.id);
  // 열림과 입력을 한 객체로 둔다 — 열거나 고칠 때마다 새 객체가 되어, 저장 응답이 왔을 때 창이 저장을 누른 때 그대로인지 객체로 가른다.
  // 처음 입력 값은 화면에 쓰이지 않는다 — 창을 열 때마다 handleOpenChange 가 채운다(WD-1906)
  // base 는 그 입력을 채운 데이터셋 값이다 — 되살릴 때 견준다
  const saved: { status: string; note: string } = { status: dataset.status || 'NONE', note: dataset.statusNote || '' };
  const [form, setForm] = useState({ open: false, ...saved, base: saved });
  const { open, status, note, base } = form;
  const sentForm = useRef(form);
  // 입력 칸 maxLength 는 붙여 넣기·타이핑만 막는다 — 상한 이전에 저장된 긴 노트를 불러온 경우를 따로 본다(WD-381)
  const noteTooLong = note.length > STATUS_NOTE_MAX_LENGTH;

  /**
   * 여는 순간에 입력을 채운다 — 저장이 도는 중이거나 실패했으면 닫을 때의 입력, 아니면 데이터셋의 값.
   * 되살릴 때는 입력을 채운 뒤 다른 사람이 바꾼 값과 견준다: 바뀐 상태는 새 값으로 옮기고(노트만 고친 저장이 되돌리지 않게),
   * 노트는 손대지 않았을 때만 새 값으로 옮긴다(친 글은 지킨다) (WD-1906)
   */
  const handleOpenChange = (next: boolean) => {
    if (!next) {
      setForm({ ...form, open: false });
      return;
    }
    const keep = updateStatus.isPending || updateStatus.isError;
    setForm({
      open: true,
      status: keep && saved.status === base.status ? status : saved.status,
      note: keep && note !== base.note ? note : saved.note,
      base: saved,
    });
  };

  /** 「취소」 — 고친 입력을 버린다. 저장이 도는 중이면 보낸 입력만 남겨, 실패했을 때 다시 열어 고칠 수 있게 한다(WD-1906) */
  const handleCancel = () => {
    if (updateStatus.isPending) {
      setForm({ ...sentForm.current, open: false });
      return;
    }
    updateStatus.reset();
    setForm({ ...form, open: false });
  };

  /** 고른 상태와 노트를 저장한다 — 떠난 뒤 온 결과도 토스트로는 알린다 */
  const handleSave = async () => {
    sentForm.current = form;
    try {
      await updateStatus.mutateAsync({ status, note: note || undefined });
      // 그 사이 다시 열거나 더 친 창은 닫지 않는다. 결과 토스트는 창과 상관없이 띄운다(WD-1906)
      setForm((current) => (current === form ? { ...current, open: false } : current));
      toast.success('상태가 변경되었습니다.');
    } catch (error) {
      // 서버 검증 사유(예: 「상태 노트는 500자 이하여야 합니다.」)를 그대로 보인다(WD-381)
      handleApiError(error, '상태 변경에 실패했습니다.');
    }
  };

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="sm" className="gap-1 text-xs text-muted-foreground">
          <Shield className="h-3 w-3" />
          상태 변경
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-72 space-y-3" onEscapeKeyDown={keepOpenOnImeEscape}>
        <p className="text-sm font-medium">데이터셋 상태 변경</p>
        {/* 상태를 고르면 상태 기준도 지금 값으로 옮긴다 — 바뀐 상태를 보고 고른 것은 되살릴 때 덮지 않는다(WD-1906) */}
        <Select
          value={status}
          onValueChange={(value) => setForm({ ...form, status: value, base: { ...base, status: saved.status } })}
        >
          <SelectTrigger className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="NONE">상태 없음</SelectItem>
            <SelectItem value="CERTIFIED">인증됨 (Certified)</SelectItem>
            <SelectItem value="DEPRECATED">사용 중단 (Deprecated)</SelectItem>
          </SelectContent>
        </Select>
        <div className="space-y-1">
          <Input
            placeholder="상태 노트 (선택)"
            aria-label="상태 노트"
            value={note}
            onChange={(e) => setForm({ ...form, note: e.target.value })}
            maxLength={STATUS_NOTE_MAX_LENGTH}
            aria-invalid={noteTooLong ? true : undefined}
            aria-describedby="status-note-count"
          />
          {/* 글자 수 안내(WD-381) — 상한 이전에 저장된 긴 노트를 고칠 때는 넘친 만큼 빨갛게 보이고 저장을 막는다 */}
          <p
            id="status-note-count"
            className={`text-right text-xs ${noteTooLong ? 'text-destructive' : 'text-muted-foreground'}`}
          >
            {note.length.toLocaleString('ko-KR')}/{STATUS_NOTE_MAX_LENGTH}
          </p>
        </div>
        <div className="flex gap-2">
          <Button size="sm" onClick={handleSave} disabled={updateStatus.isPending || noteTooLong}>
            저장
          </Button>
          <Button size="sm" variant="outline" onClick={handleCancel}>
            취소
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
