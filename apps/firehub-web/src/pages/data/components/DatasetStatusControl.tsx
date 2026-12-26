import { useQueryClient } from '@tanstack/react-query';
import { Shield } from 'lucide-react';
import { useRef, useState } from 'react';
import { toast } from 'sonner';

import { Button } from '../../../components/ui/button';
import { Input } from '../../../components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '../../../components/ui/popover';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../../components/ui/select';
import { datasetDetailKey, useUpdateStatus } from '../../../hooks/queries/useDatasets';
import { keepOpenOnImeEscape } from '../../../hooks/useOverlayEscape';
import { handleApiError, isEditConflict } from '../../../lib/api-error';
import type { DatasetDetailResponse } from '../../../types/dataset';

/** 상태 노트 최대 길이(WD-381) — api UpdateStatusRequest.NOTE_MAX_LENGTH 와 같은 값. 머리에 보이는 짧은 사유라 길게 받지 않는다. */
const STATUS_NOTE_MAX_LENGTH = 500;

/** 편집 충돌 뒤 「저장」을 잠근 채 재조회를 기다리는 상한(ms) — 넘으면 잠금을 풀고, 늦게 온 값은 그때 반영한다 (WD-1914) */
const REBASE_LOCK_MS = 5_000;

/** 데이터셋의 상태·노트를 창 입력 모양으로 — 상태가 비면 「없음」, 노트가 비면 빈 글이다 */
function toStatusValues(dataset: DatasetDetailResponse): { status: string; note: string } {
  return { status: dataset.status || 'NONE', note: dataset.statusNote || '' };
}

/**
 * 머리글의 「상태 변경」 버튼과 팝오버.
 * 열림·입력·저장 요청을 여기서 가져, 페이지가 key 로 데이터셋마다 새로 만들면 앞 데이터셋에서 연 팝오버와 친 값이 남지 않고
 * 앞 데이터셋의 늦은 저장 응답이 다음 데이터셋의 팝오버를 닫지 않는다 (WD-1893)
 *
 * 입력은 창을 여는 순간에 채운다 — 화면을 연 뒤 바뀐 값이나 고치다 버린 값이 남으면, 노트만 고쳐 저장해도 옛 상태로 되돌아간다.
 * 저장이 도는 중이거나 실패했으면 닫을 때의 입력을 되살린다 — 실패한 입력은 「취소」로만 버린다. 열려 있는 동안 데이터셋이 다시 읽혀도 치던 내용은 덮지 않는다.
 * 저장 응답은 저장을 누른 때 그대로인 창만 닫는다 — 그 사이 다시 열거나 더 친 입력이 늦은 응답에 사라지지 않게 (WD-1906)
 * 저장에는 입력을 채운 때의 상태·노트를 함께 보내, 다른 곳의 변경을 옛 화면이 되돌리지 않게 한다 (WD-1914)
 */
export function DatasetStatusControl({ dataset }: { dataset: DatasetDetailResponse }) {
  const updateStatus = useUpdateStatus(dataset.id);
  const queryClient = useQueryClient();
  // 열림과 입력을 한 객체로 둔다 — 열거나 고칠 때마다 새 객체가 되어, 저장 응답이 왔을 때 창이 저장을 누른 때 그대로인지 객체로 가른다.
  // 처음 입력 값은 화면에 쓰이지 않는다 — 창을 열 때마다 handleOpenChange 가 채운다(WD-1906)
  // base 는 그 입력을 채운 데이터셋 값이다 — 저장할 때 서버에 함께 보낸다(WD-1914). 상태를 골라도 옮기지 않는다: 창은 옛 값을 보인 채라
  // 그사이 남이 바꾼 상태를 못 봤을 수 있다. pickedOn 은 상태를 고른 때의 데이터셋 상태로, 되살릴 때만 견준다(WD-1906)
  const saved = toStatusValues(dataset);
  const [form, setForm] = useState({ open: false, ...saved, base: saved, pickedOn: saved.status });
  const { open, status, note, base, pickedOn } = form;
  const sentForm = useRef(form);
  // 편집 충돌 뒤 창을 새 값으로 옮기는 중 — 옛 기준으로 다시 저장해 같은 충돌을 받지 않게 「저장」을 잠근다(WD-1914)
  const [rebasing, setRebasing] = useState(false);
  // 입력 칸 maxLength 는 붙여 넣기·타이핑만 막는다 — 상한 이전에 저장된 긴 노트를 불러온 경우를 따로 본다(WD-381)
  const noteTooLong = note.length > STATUS_NOTE_MAX_LENGTH;

  /**
   * 여는 순간에 입력을 채운다 — 저장이 도는 중이거나 실패했으면 닫을 때의 입력, 아니면 데이터셋의 값.
   * 되살릴 때는 입력을 채운 뒤 다른 사람이 바꾼 값과 견준다: 바뀐 상태는 새 값으로 옮기고(노트만 고친 저장이 되돌리지 않게),
   * 노트는 손대지 않았을 때만 새 값으로 옮긴다(친 글은 지킨다) (WD-1906)
   * 고른 상태나 친 글을 남길 때는 그 칸의 기준도 옛 값으로 둔다 — 본 적 없는 남의 값을 expected 로 보내 조용히 덮지 않게.
   * 남긴 값이 지금 저장된 값과 같으면 새 값을 기준으로 삼는다 (WD-1914)
   */
  const handleOpenChange = (next: boolean) => {
    if (!next) {
      setForm({ ...form, open: false });
      return;
    }
    const keep = updateStatus.isPending || updateStatus.isError;
    // 친 노트가 지금 값과 같으면(응답만 잃고 저장된 내 노트) 본 값이므로 기준을 새 값으로 옮긴다
    const keepNote = keep && note !== base.note && note !== saved.note;
    const keepStatus = keep && saved.status === pickedOn && status !== saved.status;
    setForm({
      open: true,
      status: keepStatus ? status : saved.status,
      note: keepNote ? note : saved.note,
      base: {
        status: keepStatus ? base.status : saved.status,
        note: keepNote ? base.note : saved.note,
      },
      pickedOn: saved.status,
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

  /**
   * 편집 충돌 뒤 창을 다시 읽은 값으로 옮긴다 — 손대지 않은 칸만 새 값을 따르고 친 값은 남는다. 열림은 바꾸지 않는다.
   * 다시 저장하면 안내를 본 뒤의 결정이므로 새 값을 기준으로 저장된다. 재조회가 실패했거나 끊겼으면 캐시가 옛 값이라
   * 옮기지 않고, 기다리는 동안 새 저장을 시작했으면 그 저장의 창을 바꾸지 않는다 (WD-1914)
   */
  const rebaseForm = async () => {
    const sent = sentForm.current;
    const detailKey = datasetDetailKey(dataset.id);
    // 409 를 받으며 시작한 상세 조회에 합류한다(cancelRefetch: false) — 요청이 늘지 않는다
    await queryClient.refetchQueries({ queryKey: detailKey, exact: true, type: 'active' }, { cancelRefetch: false });
    const query = queryClient.getQueryState<DatasetDetailResponse>(detailKey);
    // 끊겨 멈춘 조회는 바로 끝난 것으로 돌아오므로 낡음 표시도 본다
    if (sentForm.current !== sent || query?.status !== 'success' || query.isInvalidated || !query.data) return;
    const fresh = toStatusValues(query.data);
    // 기다리는 동안 더 치거나 닫았을 수 있어 지금 창을 기준으로 견준다
    setForm((current) => ({
      ...current,
      status: current.status === current.base.status ? fresh.status : current.status,
      note: current.note === current.base.note ? fresh.note : current.note,
      base: fresh,
      pickedOn: fresh.status,
    }));
  };

  /** 고른 상태와 노트를 저장한다 — 떠난 뒤 온 결과도 토스트로는 알린다 */
  const handleSave = async () => {
    sentForm.current = form;
    try {
      await updateStatus.mutateAsync({
        status,
        note: note || undefined,
        expected: { status: base.status, note: base.note || null },
      });
      // 그 사이 다시 열거나 더 친 창은 닫지 않는다. 결과 토스트는 창과 상관없이 띄운다(WD-1906)
      // 남은 창의 기준은 방금 저장한 값으로 올린다 — 내 저장에 내 다음 저장이 막히지 않게(WD-1914)
      setForm((current) => ({ ...current, open: current !== form && current.open, base: { status, note }, pickedOn: status }));
      toast.success('상태가 변경되었습니다.');
    } catch (error) {
      // 서버 검증 사유(예: 「상태 노트는 500자 이하여야 합니다.」)를 그대로 보인다(WD-381)
      handleApiError(error, '상태 변경에 실패했습니다.');
      // 안내를 먼저 띄운 뒤 창을 옮긴다 — 옮길 때까지만, 길어도 상한까지 「저장」을 잠근다(WD-1914)
      if (isEditConflict(error)) {
        setRebasing(true);
        await Promise.race([rebaseForm(), new Promise((resolve) => setTimeout(resolve, REBASE_LOCK_MS))]);
        setRebasing(false);
      }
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
      {/* 창은 보이는 제목을, 선택 상자는 「상태」를 접근 가능한 이름으로 삼는다 — 이름이 없으면 화면 낭독기가 무슨 창·무슨 값인지 알 수 없다(WD-2112) */}
      <PopoverContent
        className="w-72 space-y-3"
        aria-labelledby="dataset-status-title"
        onEscapeKeyDown={keepOpenOnImeEscape}
      >
        <p id="dataset-status-title" className="text-sm font-medium">
          데이터셋 상태 변경
        </p>
        {/* 고른 때의 데이터셋 상태를 적어 둔다 — 바뀐 상태를 보고 고른 것은 되살릴 때 덮지 않는다(WD-1906). 서버에 보낼 base 는 그대로다 */}
        <Select
          value={status}
          onValueChange={(value) => setForm({ ...form, status: value, pickedOn: saved.status })}
        >
          <SelectTrigger className="w-full" aria-label="상태">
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
          <Button size="sm" onClick={handleSave} disabled={updateStatus.isPending || rebasing || noteTooLong}>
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
