import { useMutation, useQueryClient } from '@tanstack/react-query';
import axios from 'axios';
import { Plus } from 'lucide-react';
import { type MouseEvent, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';

import { CardSectionHeading } from '@/components/CardSectionHeading';
import { PendingButton } from '@/components/PendingButton';

import { securityLevelsApi } from '../../../api/security-levels';
import { EditConflictDialog } from '../../../components/EditConflictDialog';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '../../../components/ui/alert-dialog';
import { Button } from '../../../components/ui/button';
import {
  Card,
  CardContent,
  CardHeader,
} from '../../../components/ui/card';
import { Checkbox } from '../../../components/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../../../components/ui/dialog';
import { InlineBanner } from '../../../components/ui/inline-banner';
import { Input } from '../../../components/ui/input';
import { Label } from '../../../components/ui/label';
import { Skeleton } from '../../../components/ui/skeleton';
import {
  useSecurityLevels,
  useSecurityLevelUsage,
} from '../../../hooks/queries/useSecurityLevels';
import { useConflictReload } from '../../../hooks/useConflictReload';
import { handleApiError, isEditConflict } from '../../../lib/api-error';
import { isFocusDropped } from '../../../lib/focus-lost';
import type {
  ReorderPreview,
  SecurityLevel,
  SecurityLevelRequest,
} from '../../../types/security-level';
import { ReassignDeleteDialog } from './ReassignDeleteDialog';
import { SecurityLevelRow } from './SecurityLevelRow';

/** 이름 중복 — 백엔드 409 + code. 토스트 대신 이름 입력란 아래에 인라인으로 보여 준다. */
const NAME_DUPLICATE_CODE = 'SECURITY_LEVEL_NAME_DUPLICATE';
const NAME_DUPLICATE_MESSAGE = '같은 이름의 보안 등급이 이미 있습니다.';
const isNameDuplicate = (e: unknown) =>
  axios.isAxiosError(e) &&
  e.response?.status === 409 &&
  e.response.data?.code === NAME_DUPLICATE_CODE;

/** 델타 표기 — 음수는 유니코드 마이너스(목업 "−4"). */
const formatDelta = (n: number) => (n > 0 ? `+${n}` : `−${Math.abs(n)}`);

/** 저장된 순서를 등급 목록에 입힌다 — 서버처럼 rank 를 1부터 다시 매기고, 순서에 없는 등급(그사이 추가됨)은 끝에 둔다. */
const applyOrder = (levels: SecurityLevel[], ids: number[]): SecurityLevel[] => {
  const byId = new Map(levels.map((l) => [l.id, l]));
  const ordered = ids.flatMap((id) => byId.get(id) ?? []);
  return [
    ...ordered.map((l, i) => ({ ...l, rank: i + 1 })),
    ...levels.filter((l) => !ids.includes(l.id)),
  ];
};

/**
 * 설정 › 데이터 보안 탭(화면 1). 등급 목록(rank 오름차순 = 화면 위→아래), 순서 변경은 로컬에서 바꾼 뒤 "적용" 확인 단계(영향 수치)를 거친다.
 */
export default function SecuritySettingsTab() {
  const qc = useQueryClient();
  const { data: levels, isLoading } = useSecurityLevels();
  const {
    data: usage,
    isLoading: usageLoading,
    isError: usageError,
  } = useSecurityLevelUsage(true);
  // 로컬에서 바꾼 순서. null 이면 서버 순서 그대로(이펙트로 동기화하지 않고 파생한다 — 적용·되돌리기 후엔 null 로).
  const [localOrder, setLocalOrder] = useState<number[] | null>(null);
  // ids 는 영향을 확인한 순서 — 창이 열린 사이 목록이 바뀌어도 확인한 그대로 저장한다
  const [reorderPreview, setReorderPreview] = useState<(ReorderPreview & { ids: number[] }) | null>(
    null,
  );
  const [pendingAllowlist, setPendingAllowlist] = useState<{
    level: SecurityLevel;
    req: SecurityLevelRequest;
    impact: number;
  } | null>(null);
  const [seedViewers, setSeedViewers] = useState(true);
  // "허용 목록 채우기" 체크박스 라벨-입력 연결용 id(09-form-patterns §J).
  const seedViewersId = useId();
  const [deleting, setDeleting] = useState<SecurityLevel | null>(null);
  // WD-407: 삭제 창을 연 ⋯ 메뉴 버튼 — 창이 닫힌 뒤 포커스를 돌려준다(메뉴 항목은 이미 사라져 Radix 가 돌려줄 곳을 잃는다).
  const deleteMenuButton = useRef<HTMLElement | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [newName, setNewName] = useState('');
  // 이름 중복 인라인 오류 — 행 저장은 등급 id, 추가 다이얼로그는 'new' 로 구분한다.
  const [nameErrors, setNameErrors] = useState<Record<string, string>>({});
  const setNameError = (key: string, msg?: string) =>
    setNameErrors((m) => {
      if (!msg && !(key in m)) return m;
      const next = { ...m };
      if (msg) next[key] = msg;
      else delete next[key];
      return next;
    });

  const serverOrder = useMemo(() => (levels ?? []).map((l) => l.id), [levels]);
  // 편집 중 서버 목록이 바뀌어도(등급 추가·삭제) 사라진 id 는 빼고 새 id 는 끝에 붙여 일관성을 유지한다.
  const order = useMemo(() => {
    if (!localOrder) return serverOrder;
    const known = new Set(serverOrder);
    const kept = localOrder.filter((id) => known.has(id));
    const keptSet = new Set(kept);
    return [...kept, ...serverOrder.filter((id) => !keptSet.has(id))];
  }, [localOrder, serverOrder]);
  const byId = useMemo(
    () => new Map((levels ?? []).map((l) => [l.id, l])),
    [levels],
  );
  const usageById = useMemo(
    () => new Map((usage ?? []).map((u) => [u.levelId, u])),
    [usage],
  );
  const orderKey = order.join(',');
  const dirtyOrder = orderKey !== serverOrder.join(',');
  // 서버와 같아진 로컬 순서(제자리로 되돌림·다시 받은 목록이 따라옴)는 버린다 — 남겨 두면 다른 관리자가 바꾼 순서를 덮어쓴다 (WD-1973)
  if (localOrder && !dirtyOrder) setLocalOrder(null);

  // 마지막으로 누른 이동 버튼. scroll 은 키보드로 눌러 아직 화면 안으로 옮기지 않았다는 표시다 (WD-1973)
  const lastMove = useRef<{ button: HTMLButtonElement; scroll: boolean } | null>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const applyButton = useRef<HTMLButtonElement>(null);
  // 키보드로 여러 번 옮기면 초점 있는 버튼이 화면 밖으로 나간다 — 순서가 바뀐 뒤 초점이 아직 그 버튼에 있을 때만 따라간다.
  // 한 번 쓰면 끈다. DatasetColumnsTab 의 필드 이동과 같은 처리다 (WD-1853)
  useLayoutEffect(() => {
    const move = lastMove.current;
    if (!move?.scroll) return;
    move.scroll = false;
    if (move.button === document.activeElement) move.button.scrollIntoView({ block: 'nearest' });
  }, [orderKey]);
  /** 순서 변경 안내 줄과 함께 사라진 버튼의 초점을 마지막으로 누른 이동 버튼에 준다 — 그 행이 없어졌으면 「등급 추가」 */
  const focusLastMove = () => {
    const button = lastMove.current?.button;
    const target = button?.isConnected ? button : addButton.current;
    target?.focus({ preventScroll: true });
    // 마우스로 눌렀을 때는 화면을 움직이지 않는다
    if (target?.matches(':focus-visible')) target.scrollIntoView({ block: 'nearest' });
  };
  // 「되돌리기」·「적용」으로 안내 줄이 사라져 초점이 body 로 떨어졌을 때만 옮긴다 (WD-1973)
  useLayoutEffect(() => {
    if (!dirtyOrder && lastMove.current && isFocusDropped()) focusLastMove();
  }, [dirtyOrder]);

  const invalidate = () =>
    qc.invalidateQueries({ queryKey: ['security-levels'] });

  // 등급 저장이 편집 충돌(409 EDIT_CONFLICT)로 거부된 요청(WD-440) — 그사이 다른 관리자가 이 등급을 바꿨다. 덮어쓰기는 이 요청을 기준 없이 다시 보낸다.
  const [conflict, setConflict] = useState<{ id: number; req: SecurityLevelRequest } | null>(null);
  // 「다시 불러오기」 조회 중 창을 닫으면 늦게 온 응답·실패를 버린다(WD-1740)
  const conflictReload = useConflictReload(!!conflict);
  // 「다시 불러오기」 때 그 등급 행을 새로 그려(키 변경) 편집 중이던 폼을 버리고 최신 값으로 시작하게 한다.
  const [rowResets, setRowResets] = useState<Record<number, number>>({});

  const save = useMutation({
    mutationFn: ({ id, req }: { id: number; req: SecurityLevelRequest }) =>
      securityLevelsApi.update(id, req),
    onSuccess: (_d, { id }) => {
      toast.success('보안 등급을 저장했습니다');
      setNameError(String(id));
      setConflict(null);
      void invalidate();
    },
    onError: (e, vars) => {
      if (isEditConflict(e)) setConflict(vars);
      else if (isNameDuplicate(e)) setNameError(String(vars.id), NAME_DUPLICATE_MESSAGE);
      else handleApiError(e, '보안 등급 저장에 실패했습니다.');
    },
  });
  const reorder = useMutation({
    mutationFn: (ids: number[]) => securityLevelsApi.reorder(ids),
    onSuccess: (_d, ids) => {
      toast.success('등급 순서를 적용했습니다');
      setReorderPreview(null);
      // 새 목록을 받기 전에 옛 순서가 보이거나 그 위에서 이동해 저장한 순서를 되돌리지 않게, 적용한 순서를 먼저 반영한다 (WD-1973)
      qc.setQueryData<SecurityLevel[]>(['security-levels'], (old) => old && applyOrder(old, ids));
      setLocalOrder(null);
      void invalidate();
    },
    onError: (e) => handleApiError(e, '순서 적용에 실패했습니다.'),
  });
  const previewReorder = useMutation({
    mutationFn: (ids: number[]) => securityLevelsApi.previewReorder(ids),
    onSuccess: ({ data }, ids) => setReorderPreview({ ...data, ids }),
    onError: (e) => handleApiError(e, '순서 변경 영향을 확인하지 못했습니다.'),
  });
  // 영향 확인·적용 요청 중에는 순서를 바꾸지 못하게 잠근다 — 확인한 영향과 다른 순서를 저장하거나, 응답이 그사이의 이동을 지우지 않게 (WD-1973)
  const orderLocked = previewReorder.isPending || reorder.isPending;
  const remove = useMutation({
    mutationFn: ({
      id,
      to,
      reason,
    }: {
      id: number;
      to: number | null;
      reason: string | null;
    }) => securityLevelsApi.remove(id, { reassignToLevelId: to, reason }),
    onSuccess: () => {
      toast.success('보안 등급을 삭제했습니다');
      setDeleting(null);
      void invalidate();
    },
    onError: (e) => handleApiError(e, '보안 등급 삭제에 실패했습니다.'),
  });
  const setDefault = useMutation({
    mutationFn: (id: number) => securityLevelsApi.setDefault(id),
    onSuccess: () => {
      toast.success('기본 등급을 변경했습니다');
      void invalidate();
    },
    onError: (e) => handleApiError(e, '기본 등급 변경에 실패했습니다.'),
  });
  const create = useMutation({
    mutationFn: (name: string) =>
      securityLevelsApi.create({
        name,
        allowlistRequired: false,
        adminBypass: false,
        exportPolicy: 'ALLOW',
        aiPolicy: 'ALL',
        sharePolicy: 'ALLOW',
        auditAccess: false,
      }),
    onSuccess: () => {
      toast.success('보안 등급을 추가했습니다');
      setAddOpen(false);
      setNewName('');
      setNameError('new');
      void invalidate();
    },
    onError: (e) => {
      if (isNameDuplicate(e)) setNameError('new', NAME_DUPLICATE_MESSAGE);
      else handleApiError(e, '보안 등급 추가에 실패했습니다.');
    },
  });

  /** 허용 목록을 새로 켜는 저장은 영향 수를 먼저 보여준다(스펙 §4.7). */
  const handleSave = async (
    level: SecurityLevel,
    req: SecurityLevelRequest,
    wasAllowlist: boolean,
  ) => {
    if (req.allowlistRequired && !wasAllowlist) {
      try {
        const { data } = await securityLevelsApi.allowlistImpact(level.id);
        setSeedViewers(true);
        setPendingAllowlist({
          level,
          req,
          impact: data.datasetsWithoutAllowlist,
        });
      } catch (e) {
        handleApiError(e, '영향 범위를 확인하지 못했습니다.');
      }
      return;
    }
    save.mutate({ id: level.id, req });
  };

  const move = (event: MouseEvent<HTMLButtonElement>, index: number, delta: -1 | 1) => {
    // detail 0 은 키보드 — 마우스로 누르면 버튼이 이미 보이므로 스크롤하지 않는다
    lastMove.current = { button: event.currentTarget, scroll: event.detail === 0 };
    const next = [...order];
    [next[index], next[index + delta]] = [next[index + delta], next[index]];
    setLocalOrder(next);
  };

  if (isLoading || !levels) return <Skeleton className="h-64 w-full" />;

  return (
    <div className="space-y-4">
      <InlineBanner variant="info">
        등급은 아래로 갈수록 높습니다. 사용자는 자기 역할의 최대 열람 등급 이하
        데이터셋만 볼 수 있습니다.
      </InlineBanner>
      {dirtyOrder && (
        <InlineBanner
          variant="info"
          title="저장되지 않은 순서 변경"
          actions={
            <>
              <PendingButton
                pending={orderLocked}
                variant="outline"
                size="sm"
                onClick={() => setLocalOrder(null)}
              >
                되돌리기
              </PendingButton>
              <PendingButton
                ref={applyButton}
                pending={orderLocked}
                size="sm"
                onClick={() => previewReorder.mutate(order)}
              >
                적용
              </PendingButton>
            </>
          }
        />
      )}
      <Card className="card-hover">
        <CardHeader className="flex flex-row items-center justify-between">
          <CardSectionHeading>보안 등급</CardSectionHeading>
          <Button ref={addButton} size="sm" variant="outline" onClick={() => setAddOpen(true)}>
            <Plus className="h-4 w-4" />
            등급 추가
          </Button>
        </CardHeader>
        <CardContent className="space-y-2">
          {order.map((id, i) => {
            const level = byId.get(id);
            if (!level) return null;
            return (
              <SecurityLevelRow
                key={`${level.id}-${rowResets[level.id] ?? 0}`}
                level={level}
                usage={usageById.get(level.id)}
                upLocked={i === 0 || orderLocked}
                downLocked={i === order.length - 1 || orderLocked}
                onMoveUp={(e) => move(e, i, -1)}
                onMoveDown={(e) => move(e, i, 1)}
                onSave={(req, was) => void handleSave(level, req, was)}
                onSetDefault={() => setDefault.mutate(level.id)}
                onDelete={(menuButton) => {
                  deleteMenuButton.current = menuButton;
                  setDeleting(level);
                }}
                saving={save.isPending}
                nameError={nameErrors[String(level.id)]}
                onNameEdit={() => setNameError(String(level.id))}
              />
            );
          })}
        </CardContent>
      </Card>

      {/* 등급 저장 편집 충돌 안내(WD-440) — 다시 불러오기는 최신 값으로 그 행을 새로 그리고, 덮어쓰기는 기준 없이 다시 저장한다 */}
      <EditConflictDialog
        open={!!conflict}
        onOpenChange={(o) => !o && setConflict(null)}
        resourceLabel="보안 등급"
        pending={save.isPending}
        // pending(save.isPending)은 다시 불러오기를 덮지 않는다 — 불러오기 중 잠금은 돌려준 Promise 가 맡는다(WD-678)
        onReload={() => {
          if (!conflict) return;
          const { id } = conflict;
          // invalidateQueries 는 응답이 오는 즉시 캐시를 바꿔 폼이 따라 바뀌므로, 목록을 직접 받아 창이 그대로일 때만 반영한다(WD-1740)
          return conflictReload
            .fetchLatest(['security-levels'], () => securityLevelsApi.list().then((r) => r.data))
            .then((latest) => {
              if (!latest) return;
              // 사용량·내 등급 같은 하위 쿼리만 새로 읽는다 — 목록은 방금 받아 썼으므로 다시 조회하지 않는다
              void qc.invalidateQueries({ queryKey: ['security-levels'], predicate: (q) => q.queryKey.length > 1 });
              setRowResets((r) => ({ ...r, [id]: (r[id] ?? 0) + 1 }));
              setConflict(null);
            })
            .catch((e) => handleApiError(e, '최신 내용을 불러오지 못했습니다.'));
        }}
        onOverwrite={() => {
          if (!conflict) return;
          // 성공·실패 안내는 useMutation 의 onSuccess/onError 가 그대로 맡는다 — 거부는 충돌 창이 잠금만 풀고 삼킨다
          return save.mutateAsync({ id: conflict.id, req: { ...conflict.req, expected: undefined } });
        }}
      />

      {/* 허용 목록 켜기 확인 */}
      <AlertDialog
        open={!!pendingAllowlist}
        onOpenChange={(o) => !o && setPendingAllowlist(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>허용 목록을 켤까요?</AlertDialogTitle>
            <AlertDialogDescription>
              {`이 등급 데이터셋 ${pendingAllowlist?.impact ?? 0}개의 허용 목록이 비어 있어 저장 즉시 아무도 볼 수 없게 됩니다.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <Label
            htmlFor={seedViewersId}
            className="flex items-center gap-2 font-normal"
          >
            <Checkbox
              id={seedViewersId}
              checked={seedViewers}
              onCheckedChange={(v) => setSeedViewers(v === true)}
              aria-label="현재 열람 가능한 역할로 허용 목록 채우기"
            />
            현재 열람 가능한 역할로 허용 목록 채우기
          </Label>
          <AlertDialogFooter>
            <AlertDialogCancel>취소</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (pendingAllowlist)
                  save.mutate({
                    id: pendingAllowlist.level.id,
                    req: {
                      ...pendingAllowlist.req,
                      seedAllowlistFromViewers: seedViewers,
                    },
                  });
                setPendingAllowlist(null);
              }}
            >
              저장
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* 순서 적용 확인 — 영향은 개수만 */}
      <AlertDialog
        open={!!reorderPreview}
        onOpenChange={(o) => !o && setReorderPreview(null)}
      >
        <AlertDialogContent
          // 창이 닫히기 전에 적용이 끝나면 초점을 돌려줄 「적용」 버튼이 이미 없다 (WD-1973)
          onCloseAutoFocus={(e) => {
            if (applyButton.current) return;
            e.preventDefault();
            focusLastMove();
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>순서를 적용할까요?</AlertDialogTitle>
            <AlertDialogDescription>
              {reorderPreview && reorderPreview.roles.length > 0
                ? `역할 ${reorderPreview.roles.length}개의 열람 범위가 달라집니다.`
                : '열람 범위가 달라지는 역할이 없습니다.'}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <ul className="space-y-1 text-sm">
            {reorderPreview?.roles.map((r) => (
              <li
                key={r.roleId}
              >{`· ${r.roleName}: 데이터셋 ${formatDelta(r.datasetDelta)}`}</li>
            ))}
          </ul>
          {/* 델타는 역할 단위 데이터셋 수다 — 허용 목록 등급은 역할에 직접 허용된 경우만 세며, 사용자 개별 허용·사용자 수는 포함하지 않는다. */}
          {reorderPreview && reorderPreview.roles.length > 0 && (
            <p className="text-xs text-muted-foreground">
              역할 기준 데이터셋 수 변화입니다. 허용 목록 등급은 역할에 직접
              허용된 데이터셋만 반영하며, 사용자 개별 허용은 포함하지 않습니다.
            </p>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel>취소</AlertDialogCancel>
            <AlertDialogAction onClick={() => reorderPreview && reorder.mutate(reorderPreview.ids)}>
              적용
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <ReassignDeleteDialog
        key={deleting?.id ?? 'none'}
        level={deleting}
        levels={levels}
        usage={deleting ? usageById.get(deleting.id) : undefined}
        usageState={
          usageError ? 'error' : usageLoading || !usage ? 'loading' : 'ready'
        }
        open={!!deleting}
        onOpenChange={(o) => !o && setDeleting(null)}
        onConfirm={(to, reason) =>
          deleting && remove.mutate({ id: deleting.id, to, reason })
        }
        pending={remove.isPending}
        onCloseAutoFocus={(e) => {
          if (!deleteMenuButton.current?.isConnected) return;
          e.preventDefault();
          deleteMenuButton.current.focus();
        }}
      />

      <Dialog
        open={addOpen}
        onOpenChange={(o) => {
          setAddOpen(o);
          if (!o) {
            setNameError('new');
            setNewName('');
          }
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>등급 추가</DialogTitle>
            <DialogDescription>
              새 등급은 가장 높은 등급으로 추가됩니다. 순서는 ↑↓ 로 조정하세요.
            </DialogDescription>
          </DialogHeader>
          {/* form 으로 감싸 Enter 로도 추가된다(중복 제출은 isPending 으로 막는다). */}
          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              if (newName.trim() && !create.isPending)
                create.mutate(newName.trim());
            }}
          >
            <div className="space-y-1.5">
              <Label htmlFor="new-level-name">이름</Label>
              <Input
                id="new-level-name"
                value={newName}
                maxLength={50}
                aria-invalid={nameErrors.new ? true : undefined}
                aria-describedby={
                  nameErrors.new ? 'new-level-name-error' : undefined
                }
                onChange={(e) => {
                  setNewName(e.target.value);
                  setNameError('new');
                }}
              />
              {nameErrors.new && (
                <p
                  id="new-level-name-error"
                  role="alert"
                  className="text-xs text-destructive"
                >
                  {nameErrors.new}
                </p>
              )}
            </div>
            <DialogFooter className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <Button
                type="button"
                variant="outline"
                onClick={() => setAddOpen(false)}
              >
                취소
              </Button>
              <Button
                type="submit"
                disabled={!newName.trim() || create.isPending}
              >
                추가
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
