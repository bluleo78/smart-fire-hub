import { zodResolver } from '@hookform/resolvers/zod';
import { useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Plus, Trash2 } from 'lucide-react';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { useForm } from 'react-hook-form';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';

import { PageHeading } from '@/components/PageHeading';
import { PendingSubmitButton } from '@/components/PendingSubmitButton';
import { TruncatedLink } from '@/components/TruncatedLink';
import { DeleteConfirmDialog } from '@/components/ui/delete-confirm-dialog';
import { FormField } from '@/components/ui/form-field';
import { InlineBanner } from '@/components/ui/inline-banner';
import { TableEmptyRow, TableErrorRow } from '@/components/ui/table-empty';
import { TableSkeletonRows } from '@/components/ui/table-skeleton';
import { TruncatedText } from '@/components/ui/truncated-text';
import { ROLE_LIST_POLL_MS, useRoles } from '@/hooks/queries/useRoles';
import { useRoleClearance } from '@/hooks/queries/useSecurityLevels';
import { useCloseGeneration } from '@/hooks/useCloseGeneration';
import { useListRetryFocus } from '@/hooks/useListRetryFocus';
import { offlineListMessage, useOfflinePaused } from '@/hooks/useOnlineStatus';
import { useGuardedSubmit } from '@/hooks/useSubmitGuard';
import { extractApiError, handleApiError, handleLateApiError, isBadRequestError, isNotFoundError, isRetryableLoadError, listLoadErrorProps, mapFieldErrors } from '@/lib/api-error';
import { rowClickProps } from '@/lib/row-click';
import { iGa } from '@/lib/utils';

import { ROLE_LIST_KEY, rolesApi } from '../../api/roles';
import { Badge } from '../../components/ui/badge';
import { Button } from '../../components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '../../components/ui/dialog';
import { Input } from '../../components/ui/input';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '../../components/ui/table';
import { useMyPermissions } from '../../hooks/queries/useMyPermissions';
import type { CreateRoleFormData } from '../../lib/validations/role';
import { createRoleSchema, ROLE_DESCRIPTION_RULE, ROLE_NAME_RULE } from '../../lib/validations/role';
import type { RoleResponse } from '../../types/role';

/**
 * 사용자 정의 역할의 삭제 버튼 + 확인 창 (WD-123).
 * 지우면 이 역할을 쓰는 사용자가 이 역할의 권한을 잃으므로, 창을 열 때마다 사용자 수를 새로 물어 영향 안내를 보인다
 * (역할 상세 열람 등급 카드와 같은 수). 다른 화면에서 역할을 부여·회수했을 수 있어 캐시를 쓰지 않고(staleTime 0),
 * 수를 확인하는 동안에는 안내를 보기 전에 지우지 않도록 삭제 버튼을 막는다. 조회가 실패하면 경고만 하고 삭제는 막지 않는다.
 */
function RoleDeleteButton({
  role,
  onConfirm,
  onOpenChange,
}: {
  role: RoleResponse;
  onConfirm: () => void;
  /** 확인 창 열림이 바뀔 때 알린다 — 목록이 열린 동안 주기 재조회를 멈추는 데 쓴다(WD-1611) */
  onOpenChange?: (open: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  // 열림을 목록에 알린다(WD-1611) — 정리 함수는 닫힐 때뿐 아니라 창이 열린 채 행이 사라져(다른 경로의 목록 무효화) 이 버튼이
  // 내려갈 때도 돌아, 목록의 「창 열림」이 켜진 채 남아 주기 재조회가 체류 내내 멈추는 일이 없게 한다.
  useEffect(() => {
    if (!open) return;
    onOpenChange?.(true);
    return () => onOpenChange?.(false);
  }, [open, onOpenChange]);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const { data, isFetching, isError } = useRoleClearance(role.id, { enabled: open, staleTime: 0 });

  let impact: ReactNode = null;
  if (isFetching) {
    impact = <p className="text-sm text-muted-foreground">이 역할을 쓰는 사용자를 확인하는 중…</p>;
  } else if (isError || !data) {
    impact = (
      <InlineBanner variant="warning" icon={<AlertTriangle />}>
        이 역할을 쓰는 사용자 수를 불러오지 못했습니다. 사용자가 있다면 이 역할의 권한을 잃습니다.
      </InlineBanner>
    );
  } else if (data.userCount > 0) {
    impact = (
      <InlineBanner variant="destructive" icon={<AlertTriangle />} data-testid="role-delete-impact">
        이 역할을 쓰는 사용자 {data.userCount}명이 이 역할의 권한을 즉시 잃습니다.
      </InlineBanner>
    );
  }

  return (
    <>
      {/* 삭제 버튼 — 아이콘만 있으므로 스크린 리더를 위해 aria-label 필수 */}
      <Button
        ref={triggerRef}
        variant="outline"
        size="sm"
        aria-label={`${role.name} 역할 삭제`}
        onClick={(e) => {
          // 행 클릭(상세로 이동)으로 번지지 않게 막는다 — DeleteConfirmDialog 의 트리거 모드와 같은 처리.
          e.stopPropagation();
          setOpen(true);
        }}
      >
        <Trash2 className="h-4 w-4" />
      </Button>
      <DeleteConfirmDialog
        open={open}
        onOpenChange={setOpen}
        entityName="역할"
        itemName={role.name}
        onConfirm={onConfirm}
        restoreFocusRef={triggerRef}
        details={impact}
        confirmDisabled={isFetching}
      />
    </>
  );
}

export default function RoleListPage() {
  const navigate = useNavigate();
  // 역할 추가(POST /roles) = role:write, 삭제(DELETE /roles/{id}) = role:delete — 서버가 막는 진입점은 숨긴다(WD-121).
  // 서버에 관리자 우회가 없으므로(ADMIN 역할이 권한을 가짐) 권한 코드만 본다. 권한은 렌더마다 읽는다 —
  // 가드는 오프라인 멈춤 때 ADMIN 을 권한을 모르는 채 들이므로(WD-1234) 첫 렌더 값을 고정하지 않는다(WD-1238).
  const { permissions } = useMyPermissions();
  const canWriteRole = permissions.has('role:write');
  const canDeleteRole = permissions.has('role:delete');
  // 역할 목록 조회(WD-1350): 실패를 「역할이 없습니다.」 빈 목록과 구분하려고 TanStack Query 로 읽는다 — 오류 행·「다시 시도」를 붙이는 근거(isError)가 필요하다.
  // 삭제 확인 창이 열려 있는지(WD-1611 리뷰) — 열린 동안 주기 재조회가 그 역할 행을 지우면 창이 행과 함께 사라지고 초점을 잃는다.
  // 창이 열린 동안은 재조회를 멈추고, 그사이 지워졌다면 확인 뒤 기존 404 안내(WD-287)와 목록 재조회로 알린다.
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  // WD-1611: 목록을 열어 둔 채 다른 세션이 역할을 만들거나 지워도 60초 안에 반영한다(예전엔 다시 열기 전까지 낡은 행이 남았다).
  // pauseOnError — 행 없이 실패한 동안(오류 행·「다시 시도」)에는 같은 실패를 주기마다 되풀이하지 않는다. 재시도가 성공하면 다시 주기를 따른다.
  const { data: roles, isLoading, isPending, isFetching, isError, error: rolesError, errorUpdatedAt, isPaused, refetch } = useRoles({
    refetchInterval: deleteDialogOpen ? undefined : ROLE_LIST_POLL_MS,
    pauseOnError: true,
  });
  // 오프라인 멈춤 판정·재시도 뒤 초점 처리는 다른 관리 목록(사용자 관리)과 같은 공용 훅이 맡는다(WD-966·WD-1348)
  const { waiting, offline } = useOfflinePaused({ data: roles, isPaused, isPlaceholderData: false });
  // 받아 둔 목록이 빈 배열([])이면 「보이는 행이 없는」 캐시라 재조회 실패는 데이터 없는 실패와 같게 다룬다 — 훅이 「다시 시도」를
  // 두려면 data 가 비어 있어야 하므로(!data) 빈 배열은 undefined 로 넘긴다. 아니면 오류 행은 보이는데 버튼이 없다(WD-1350 리뷰 후속).
  const { tableProps, bodyProps, retryAction, staleBanner } = useListRetryFocus({
    isPending,
    isError,
    isFetching,
    isPaused,
    data: roles && roles.length > 0 ? roles : undefined,
    error: rolesError,
    errorUpdatedAt,
    refetch,
  });
  const [dialogOpen, setDialogOpen] = useState(false);
  // 생성 실패 서버 오류 — 이름 칸 오류(400: 이름 중복 등, 칸에 이어 읽힘)와 이름과 무관한 폼 오류(그 밖, 폼 문단 알림)는
  // 동시에 나지 않으므로 한 상태에 field 로 구분해 담는다. 지울 때는 안정적인 setter 하나만 부르면 된다.
  const [serverError, setServerError] = useState<{ field: 'name' | 'form'; message: string } | null>(null);

  const form = useForm<CreateRoleFormData>({
    resolver: zodResolver(createRoleSchema),
    defaultValues: {
      name: '',
      description: '',
    },
  });

  // 생성·삭제 뒤 목록을 다시 읽는다 — refetch 가 아니라 공용 키를 무효화해, 같은 캐시를 보는 멤버 추가 창 등도 함께 낡음 표시가 되게 한다
  const queryClient = useQueryClient();
  const fetchRoles = () => {
    void queryClient.invalidateQueries({ queryKey: ROLE_LIST_KEY });
  };

  // 역할 이름 입력값이 바뀌면 이전 서버 중복 에러를 지운다.
  // (제출 시에만 초기화하면, 값만 고치고 아직 제출 전인 상태에서 stale 에러가 남는 문제가 있었다 - #558)
  const nameValue = form.watch('name');
  useEffect(() => {
    setServerError(null);
  }, [nameValue]);

  // 설명 입력값이 바뀌면 폼 오류('form')만 지운다(WD-865 리뷰 후속).
  // 모르는 필드 400 문구는 어느 칸 문제인지 알 수 없어 칸을 고치면 사라져야 하지만,
  // 이름 중복 같은 이름 칸 오류('name')는 설명을 고쳐도 여전히 유효하므로 남겨 둔다.
  const descriptionValue = form.watch('description');
  useEffect(() => {
    setServerError((prev) => (prev?.field === 'form' ? null : prev));
  }, [descriptionValue]);

  // 닫힘 세대(WD-819) — 요청 중 닫힘·다시 열림 판정(상세는 훅 JSDoc)
  const closeGen = useCloseGeneration(dialogOpen);

  const onCreateSubmit = async (data: CreateRoleFormData) => {
    const { isStale, isReopened } = closeGen.capture();
    try {
      setServerError(null);
      await rolesApi.createRole({
        name: data.name,
        description: data.description || undefined,
      });
      // 늦은 성공(창을 닫았거나 화면을 떠남)은 눈앞에 결과가 없으므로 만든 이름을 알린다(WD-1889)
      toast.success(isStale() ? `역할 "${data.name}"${iGa(data.name)} 생성되었습니다.` : '역할이 생성되었습니다.');
      // 늦은 성공 + 다시 열려 있음(WD-819): 입력 중일 수 있어 열림·폼은 건드리지 않고 목록만 갱신한다.
      // (다시 열지 않았다면 아래 평소 경로 — 이미 닫혀 있어도 폼은 비워야 다음에 열 때 값이 남지 않는다.)
      if (isReopened()) {
        fetchRoles();
        return;
      }
      setDialogOpen(false);
      form.reset();
      fetchRoles();
    } catch (error) {
      // 요청 중에 닫혔다면 칸 오류 대신 토스트로 알린다(다시 열었을 때 묵은 오류가 남지 않게, WD-819)
      // 어느 역할인지 알 수 있게 보낸 이름을 넣는다(WD-1889)
      if (isStale()) {
        handleLateApiError(error, `역할 "${data.name}" 생성에 실패했습니다`);
        return;
      }
      const message = extractApiError(error, '역할 생성에 실패했습니다.');
      // 400 의 필드별 오류(errors)는 해당 칸에 붙이고 첫 오류 칸으로 포커스한다(WD-865) — 설명 255자 초과가 이름 칸 오류로 읽히던 문제.
      // 대화상자는 root 를 그리지 않으므로 이름·설명 외 필드 문구는 폼 오류 영역으로 보낸다(모르는 필드만 있어도 이름 칸에 붙이지 않는다).
      // errors 가 {} 이거나 문구가 모두 빈 400 은 mapFieldErrors 가 null 이라 아래 기존 400 분기로 간다.
      const mapped = mapFieldErrors(error, form.setError, ['name', 'description']);
      if (mapped) {
        // 칸 오류가 있을 때만 포커스를 옮긴다 — 모르는 필드만 있으면 이름 칸 오류로 오인시키지 않고 폼 오류 영역에만 보인다.
        if (mapped.setFields.length > 0) {
          form.setFocus(mapped.setFields.includes('name') ? 'name' : 'description');
        }
        if (mapped.unknownMessage) setServerError({ field: 'form', message: mapped.unknownMessage });
      } else if (isBadRequestError(error)) {
        // 필드 오류가 없는 400(예: 이름 중복)은 이름 문제다 — 이름 칸 오류로 이어 읽히게 하고 칸으로 포커스를 돌린다.
        setServerError({ field: 'name', message });
        form.setFocus('name');
      } else {
        setServerError({ field: 'form', message });
      }
    }
  };

  const submitCreate = useGuardedSubmit(form.handleSubmit, onCreateSubmit);

  const handleDelete = async (role: RoleResponse) => {
    try {
      await rolesApi.deleteRole(role.id);
      toast.success(`역할 "${role.name}"${iGa(role.name)} 삭제되었습니다.`);
      fetchRoles();
    } catch (error) {
      handleApiError(error, '역할 삭제에 실패했습니다.');
      // 이미 다른 곳에서 삭제된 역할(404)이면 서버의 「…이미 삭제되었을 수 있습니다.」 안내 뒤 목록을 다시 읽어 남은 행을 지운다(WD-287).
      if (isNotFoundError(error)) fetchRoles();
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <PageHeading>역할 관리</PageHeading>
        {canWriteRole && (
          <Dialog
            open={dialogOpen}
            onOpenChange={(next) => {
              // 닫힐 때(취소·X·ESC·바깥 클릭 모두) 서버 오류를 지워 다시 열었을 때 묵은 오류가 남지 않게 한다.
              if (!next) {
                setServerError(null);
              }
              setDialogOpen(next);
            }}
          >
            <DialogTrigger asChild>
              <Button>
                <Plus className="h-4 w-4" />
                새 역할
              </Button>
            </DialogTrigger>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>새 역할</DialogTitle>
                <DialogDescription className="sr-only">새로운 사용자 역할을 생성합니다.</DialogDescription>
              </DialogHeader>
              <form onSubmit={submitCreate} className="space-y-4">
                {/* WD-817: 필수 표시와 입력 규칙(createRoleSchema 의 정규식)을 입력 전에 보인다 — 예전에는 제출해야만 규칙을 알 수 있었다.
                    규칙 문구는 FormField 의 description 으로 그려 aria-describedby 로 칸에 늘 잇는다. */}
                <FormField
                  label="역할 이름"
                  htmlFor="role-name"
                  required
                  error={form.formState.errors.name?.message ?? (serverError?.field === 'name' ? serverError.message : undefined)}
                  description={ROLE_NAME_RULE}
                >
                  {/* * 는 눈으로만 보이므로 보조 기술에는 aria-required 로 필수를 알린다(브라우저 기본 검증 말풍선을 피해 required 는 쓰지 않는다) */}
                  <Input
                    id="role-name"
                    aria-required
                    {...form.register('name')}
                  />
                </FormField>
                <FormField
                  label="설명 (선택)"
                  htmlFor="role-description"
                  error={form.formState.errors.description?.message}
                  description={ROLE_DESCRIPTION_RULE}
                >
                  <Input
                    id="role-description"
                    {...form.register('description')}
                  />
                </FormField>
                {serverError?.field === 'form' && (
                  <p role="alert" className="text-sm text-destructive">{serverError.message}</p>
                )}
                <PendingSubmitButton className="w-full" pending={form.formState.isSubmitting}>
                  {form.formState.isSubmitting ? '만드는 중...' : '만들기'}
                </PendingSubmitButton>
              </form>
            </DialogContent>
          </Dialog>
        )}
      </div>

      {/* WD-1393: 받아 둔 행이 보이는 채 재조회가 실패하면 표 위에 낡은 목록 배너 */}
      {staleBanner}
      {/* WD-634: 긴 값 상한 = (표 폭 100cqw − --k) × 몫. --k = 짧은 칸 선언 폭(유형·삭제) + 긴 값 칸 여백 */}
      <div className="@container [--k:calc(6rem_+_3.75rem_+_2rem)] rounded-md border">
        <Table aria-label="역할 목록" {...tableProps}>
          <TableHeader>
            <TableRow>
              <TableHead>이름</TableHead>
              <TableHead className="w-[6rem]">유형</TableHead>
              <TableHead>설명</TableHead>
              {/* WD-1255: 작업 열 머리글 — 스크린리더 표 모드에서 열 이름을 읽히게 sr-only 로 이름을 둔다 */}
              <TableHead className="w-[3.75rem]"><span className="sr-only">작업</span></TableHead>
            </TableRow>
          </TableHeader>
          <TableBody {...bodyProps}>
            {isLoading || waiting ? (
              <TableSkeletonRows columns={4} rows={3} />
            ) : offline ? (
              <TableEmptyRow colSpan={4} message={offlineListMessage('역할')} />
            ) : isError && (!roles || roles.length === 0) ? (
              // 받아 둔 목록에 행이 있으면(배경 재조회 실패) 행을 그대로 두고 배너로 알리고, 보여 줄 행이 없는 실패는 오류 행으로 보인다 — 「역할이 없습니다.」는 실제 0건일 때만 (WD-1350).
              // 캐시가 빈 배열([])이어도 같다: 비어 있던 목록 위에서 재조회가 실패하면 「없음」이 아니라 「읽지 못함」이다(WD-1350 리뷰 후속).
              // 403 은 권한 안내, 그 밖은 서버 사유·기본 문구. 5xx·네트워크 실패만 「다시 시도」를 둔다(다른 관리 목록과 같은 규칙, WD-990·WD-1348).
              <TableErrorRow
                colSpan={4}
                {...listLoadErrorProps(rolesError, '역할')}
                action={isRetryableLoadError(rolesError) ? retryAction : undefined}
              />
            ) : roles && roles.length > 0 ? (
              roles.map((role) => (
                <TableRow
                  key={role.id}
                  className="cursor-pointer hover:bg-muted/50 transition-colors row-hover"
                  // 행 클릭은 글자 선택·Shift 는 무시, Ctrl/Cmd/가운데는 새 탭 — 판정은 row-click.ts(WD-1290·WD-1291)
                  {...rowClickProps(`/admin/roles/${role.id}`, navigate)}
                >
                  {/* WD-559·WD-634: 긴 값은 표 컨테이너 비례 상한(cqw)으로 말줄임 — 이유는 TruncatedText 설명 */}
                  <TableCell className="font-medium">
                    {/* 키보드 접근성(WD-286): 행 클릭은 마우스 전용이라 이름을 상세 링크로 둔다 */}
                    <TruncatedLink to={`/admin/roles/${role.id}`} value={role.name} className="max-w-[min(20rem,calc((100cqw_-_var(--k))_*_0.38))]" />
                  </TableCell>
                  <TableCell>
                    {role.isSystem ? (
                      <Badge variant="outline">시스템</Badge>
                    ) : (
                      <Badge variant="secondary">사용자 정의</Badge>
                    )}
                  </TableCell>
                  <TableCell>
                    <TruncatedText value={role.description} className="max-w-[min(32rem,calc((100cqw_-_var(--k))_*_0.62))]" />
                  </TableCell>
                  <TableCell>
                    {canDeleteRole && !role.isSystem && (
                      <RoleDeleteButton role={role} onConfirm={() => handleDelete(role)} onOpenChange={setDeleteDialogOpen} />
                    )}
                  </TableCell>
                </TableRow>
              ))
            ) : (
              <TableEmptyRow colSpan={4} message="역할이 없습니다." />
            )}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}
