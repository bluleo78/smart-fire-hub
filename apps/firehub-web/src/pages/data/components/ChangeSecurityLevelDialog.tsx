import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Pencil } from 'lucide-react';
import { useId, useState } from 'react';
import { toast } from 'sonner';

import { securityLevelsApi } from '../../../api/security-levels';
import { RequiredMark } from '../../../components/RequiredMark';
import { Button } from '../../../components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../../../components/ui/dialog';
import { InlineBanner } from '../../../components/ui/inline-banner';
import { Label } from '../../../components/ui/label';
import { RadioGroup, RadioGroupItem } from '../../../components/ui/radio-group';
import { SecurityLevelBadge } from '../../../components/ui/SecurityLevelBadge';
import { Textarea } from '../../../components/ui/textarea';
import { useMyClearance, useSecurityLevels } from '../../../hooks/queries/useSecurityLevels';
import { handleApiError, isEditConflict } from '../../../lib/api-error';
import { MIN_DOWNGRADE_REASON } from '../../../lib/security-level';
import type { MyClearance, SecurityLevel, SecurityLevelSummary } from '../../../types/security-level';

/**
 * 「보안 등급 변경」 연필 버튼과 변경 창. 열림 상태를 여기서 가져, 페이지가 key 로 데이터셋마다 새로 만들면
 * 앞 데이터셋에서 연 창이 다음 데이터셋(등급이 같아도)에 남거나 돌아왔을 때 다시 열리지 않는다 (WD-1893).
 * 표시 여부(등급 있음·dataset:classify)는 페이지가 정한다.
 */
export function SecurityLevelControl({ datasetId, current }: { datasetId: number; current: SecurityLevelSummary }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label="보안 등급 변경"
        title="보안 등급 변경"
        onClick={() => setOpen(true)}
      >
        <Pencil className="h-3.5 w-3.5" />
      </Button>
      <ChangeSecurityLevelDialog datasetId={datasetId} current={current} open={open} onOpenChange={setOpen} />
    </>
  );
}

/**
 * 데이터셋 등급 변경(목업 s2, dataset:classify). 본인 자격보다 높은 등급은 비활성, 하향은 사유 필수, 허용 목록 필요 등급으로 올리면
 * 서버가 필요할 때 본인을 허용 목록에 넣는다(판단 사항 11 — 안내 배너로 알린다).
 * 서버 거부(CLASSIFY_ABOVE_CLEARANCE·DOWNGRADE_REASON_REQUIRED·EDIT_CONFLICT)는 한국어 message 를 싣고 오므로 handleApiError 로 그대로 보여 준다.
 */
function ChangeSecurityLevelDialog({
  datasetId,
  current,
  open,
  onOpenChange,
}: {
  datasetId: number;
  current: SecurityLevelSummary;
  open: boolean;
  onOpenChange: (o: boolean) => void;
}) {
  const { data: levels = [] } = useSecurityLevels();
  const { data: mine, isSuccess: clearanceLoaded } = useMyClearance();

  // 입력(선택·사유)은 내부 폼이 갖는다 — DialogContent 는 닫히면 내용을 언마운트하므로, 다시 열 때마다 현재 등급 선택·빈 사유로 새로
  // 시작한다(취소 후 재오픈에 이전 입력이 남지 않고, 변경 성공 후 재오픈엔 새 현재 등급이 선택된다 — 코드리뷰 CR6). 닫기마다 직접 초기화할 필요가 없다.
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        {/* 창이 열린 채 현재 등급이 바뀌면 폼만 key 로 새로 마운트해 새 「(현재)」 선택·빈 사유로 시작한다. 창에 key 를 두면
            창 전체가 다시 마운트돼 깜빡이고 초점을 잃는다 (WD-2062). 재조회가 실패하면 current 가 그대로라 입력도 남는다. */}
        <ChangeSecurityLevelForm
          key={current.id}
          datasetId={datasetId}
          current={current}
          levels={levels}
          mine={mine}
          clearanceLoaded={clearanceLoaded}
          onClose={() => onOpenChange(false)}
        />
      </DialogContent>
    </Dialog>
  );
}

/** 다이얼로그 내용 — 열릴 때 마운트되어 선택·사유 상태를 처음부터 갖는다. */
function ChangeSecurityLevelForm({
  datasetId,
  current,
  levels,
  mine,
  clearanceLoaded,
  onClose,
}: {
  datasetId: number;
  current: SecurityLevelSummary;
  levels: SecurityLevel[];
  mine: MyClearance | undefined;
  clearanceLoaded: boolean;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const [selected, setSelected] = useState<string>(String(current.id));
  const [reason, setReason] = useState('');
  // 라디오 라벨-입력 연결용 id 접두(09-form-patterns §J — 반복 행은 `${baseId}-${id}`).
  const baseId = useId();
  const target = levels.find((l) => String(l.id) === selected);
  const downgrade = !!target && target.rank < current.rank;
  const enteringAllowlist = !!target && target.allowlistRequired && !current.allowlistRequired;
  const valid =
    !!target && target.id !== current.id && (!downgrade || reason.trim().length >= MIN_DOWNGRADE_REASON);

  const change = useMutation({
    mutationFn: (levelId: number) =>
      securityLevelsApi.changeDatasetLevel(datasetId, {
        securityLevelId: levelId,
        ...(downgrade ? { reason: reason.trim() } : {}),
        // 편집 충돌 기준값 — 이 폼이 「(현재)」로 보여 주는 등급 (WD-2062)
        expectedSecurityLevelId: current.id,
      }),
    onSuccess: () => {
      toast.success('보안 등급을 변경했습니다');
      // ['datasets'] 접두 무효화 — 상세·목록·허용 목록(서버가 본인을 시드했을 수 있음)을 함께 갱신한다.
      void qc.invalidateQueries({ queryKey: ['datasets'] });
      onClose();
    },
    onError: (e) => {
      handleApiError(e, '보안 등급 변경에 실패했습니다.');
      // 그사이 등급이 바뀌었으면 다시 읽어 지금 등급을 보여 주고 다시 고르게 한다. EditConflictDialog(덮어쓰기)는 쓰지 않는다 —
      // 보지 못한 등급을 덮으면 모르는 채 하향(사유 없이)할 수 있어, 지금 등급을 확인한 뒤 새로 판단해야 한다 (WD-2062)
      if (isEditConflict(e)) void qc.invalidateQueries({ queryKey: ['datasets'] });
    },
  });

  return (
    <>
      <DialogHeader>
        <DialogTitle>보안 등급 변경</DialogTitle>
        <DialogDescription>본인 열람 등급 이하의 등급으로만 지정할 수 있습니다.</DialogDescription>
      </DialogHeader>
      <RadioGroup value={selected} onValueChange={setSelected} aria-label="보안 등급" className="space-y-2">
        {levels.map((l) => {
          // 자격 로딩 중엔 일단 비활성만 하고 안내 문구는 띄우지 않는다(로딩 깜빡임에 "선택 불가"가 모든 줄에 뜨지 않도록).
          // 자격이 정말 없으면(rank null) 어떤 등급도 지정할 수 없다 — 서버도 거부한다.
          const aboveMine = !clearanceLoaded || mine?.rank == null || l.rank > mine.rank;
          const isCurrent = l.id === current.id;
          return (
            <Label
              key={l.id}
              htmlFor={`${baseId}-${l.id}`}
              className={`flex items-center gap-2 font-normal ${aboveMine ? 'opacity-60' : ''}`}
            >
              <RadioGroupItem
                id={`${baseId}-${l.id}`}
                value={String(l.id)}
                disabled={aboveMine}
                aria-label={isCurrent ? `${l.name} (현재)` : l.name}
              />
              {/* WD-864: 배지·안내를 줄바꿈 묶음으로 — 좁은 폭에서 안내가 다음 줄로 내려가 짧은 이름이 글자 단위로 꺾이지 않는다.
                  min-w-0: 묶음이 남은 폭을 넘지 않아 긴 이름 배지는 그 안에서 줄바꿈된다. */}
              <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                <SecurityLevelBadge level={l} />
                {isCurrent && <span className="text-xs text-muted-foreground">(현재)</span>}
                {clearanceLoaded && aboveMine && (
                  <span className="text-xs text-muted-foreground">본인 열람 등급보다 높아 선택 불가</span>
                )}
              </span>
            </Label>
          );
        })}
      </RadioGroup>
      {downgrade && (
        <div className="space-y-1.5">
          <Label htmlFor="downgrade-reason"><span>하향 사유 <RequiredMark /></span></Label>
          <Textarea
            id="downgrade-reason"
            // 하향일 때만 보이는 필수 칸 — aria-required 로 알린다(WD-964)
            aria-required="true"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder={`${MIN_DOWNGRADE_REASON}자 이상`}
          />
          <p className="text-xs text-muted-foreground">
            등급을 낮추면 더 많은 사람이 볼 수 있게 됩니다. 사유는 감사 로그에 남습니다.
          </p>
        </div>
      )}
      {enteringAllowlist && (
        <InlineBanner variant="info">
          허용 목록이 필요한 등급입니다. 변경 후에도 본인이 접근할 수 있도록, 필요하면 본인을 허용 목록에 자동으로 추가합니다.
        </InlineBanner>
      )}
      <DialogFooter className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button variant="outline" onClick={onClose}>
          취소
        </Button>
        <Button disabled={!valid || change.isPending} onClick={() => target && change.mutate(target.id)}>
          변경
        </Button>
      </DialogFooter>
    </>
  );
}
