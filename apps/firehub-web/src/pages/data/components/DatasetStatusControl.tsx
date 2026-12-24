import { Shield } from 'lucide-react';
import { useState } from 'react';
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
 */
export function DatasetStatusControl({ dataset }: { dataset: DatasetDetailResponse }) {
  const updateStatus = useUpdateStatus(dataset.id);
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState<string>(dataset.status || 'NONE');
  const [note, setNote] = useState(dataset.statusNote || '');
  // 입력 칸 maxLength 는 붙여 넣기·타이핑만 막는다 — 상한 이전에 저장된 긴 노트를 불러온 경우를 따로 본다(WD-381)
  const noteTooLong = note.length > STATUS_NOTE_MAX_LENGTH;

  /** 고른 상태와 노트를 저장한다 — 떠난 뒤 온 결과도 토스트로는 알린다 */
  const handleSave = async () => {
    try {
      await updateStatus.mutateAsync({ status, note: note || undefined });
      setOpen(false);
      toast.success('상태가 변경되었습니다.');
    } catch (error) {
      // 서버 검증 사유(예: 「상태 노트는 500자 이하여야 합니다.」)를 그대로 보인다(WD-381)
      handleApiError(error, '상태 변경에 실패했습니다.');
    }
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="sm" className="gap-1 text-xs text-muted-foreground">
          <Shield className="h-3 w-3" />
          상태 변경
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-72 space-y-3" onEscapeKeyDown={keepOpenOnImeEscape}>
        <p className="text-sm font-medium">데이터셋 상태 변경</p>
        <Select value={status} onValueChange={setStatus}>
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
            onChange={(e) => setNote(e.target.value)}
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
          <Button size="sm" variant="outline" onClick={() => setOpen(false)}>
            취소
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
