import { type QueryClient, useMutation, useQueryClient } from '@tanstack/react-query';
import { isAxiosError } from 'axios';
import { Plus, X } from 'lucide-react';
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';

import { datasetsApi } from '../../../api/datasets';
import { securityLevelsApi } from '../../../api/security-levels';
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
import { Badge } from '../../../components/ui/badge';
import { Button } from '../../../components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '../../../components/ui/card';
import { InlineBanner } from '../../../components/ui/inline-banner';
import { SecurityLevelBadge } from '../../../components/ui/SecurityLevelBadge';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../../../components/ui/table';
import { datasetDetailKey, useDatasetPermissions } from '../../../hooks/queries/useDatasets';
import { useAccessGrants } from '../../../hooks/queries/useSecurityLevels';
import { useAuth } from '../../../hooks/useAuth';
import { useRecentDatasets } from '../../../hooks/useRecentDatasets';
import { handleApiError } from '../../../lib/api-error';
import { formatDateShort } from '../../../lib/formatters';
import { policyChips } from '../../../lib/security-level';
import type { DatasetDetailResponse } from '../../../types/dataset';
import type { AccessGrant } from '../../../types/security-level';
import { AddAccessGrantDialog } from '../components/AddAccessGrantDialog';

/**
 * 등급 부족 허용 항목 배지의 보충 설명(WD-292). 역할 항목은 같은 사람이 등급 높은 다른 역할로 볼 수도 있어 「이 역할만으로는」이라고 한다.
 */
function insufficientGrantTitle(g: AccessGrant, levelName: string): string {
  const current = g.subjectClearance?.levelName;
  if (g.type === 'ROLE') {
    return `역할 열람 등급${current ? `(${current})` : ''}이 데이터셋 등급(${levelName})보다 낮아 이 역할만으로는 볼 수 없습니다.`;
  }
  return current
    ? `열람 등급(${current})이 데이터셋 등급(${levelName})보다 낮아 볼 수 없습니다.`
    : `열람 등급이 있는 역할이 없어 볼 수 없습니다.`;
}

/**
 * 접근을 잃은 데이터셋의 `['datasets', id]` 접두 캐시(상세·허용 목록·데이터 등)를 지운다 — 남기면 다시 방문할 때 낡은 상세가 잠깐 보인다.
 * 상세 쿼리를 보는 화면이 있는 동안 지우면 곧바로 다시 조회해 404 → 일반 "찾을 수 없습니다" 토스트가 뜨므로, 보는 화면이 없어진 뒤로 미룬다.
 * 탭의 언마운트가 아니라 쿼리 구독으로 판정하는 이유: 응답 전에 탭이나 데이터셋을 바꾸면 이 탭은 이미 언마운트돼 있다 (WD-1893).
 */
function removeDatasetCacheWhenUnobserved(qc: QueryClient, datasetId: number) {
  const remove = () => qc.removeQueries({ queryKey: datasetDetailKey(datasetId) });
  const cache = qc.getQueryCache();
  const detail = cache.find({ queryKey: datasetDetailKey(datasetId), exact: true });
  if (!detail || detail.getObserversCount() === 0) {
    remove();
    return;
  }
  const unsubscribe = cache.subscribe((event) => {
    if (event.query !== detail) return;
    // 그 전에 다른 까닭(캐시 비우기 등)으로 지워졌으면 구독만 푼다
    if (event.type === 'removed') unsubscribe();
    if (event.type !== 'observerRemoved' || detail.getObserversCount() > 0) return;
    unsubscribe();
    remove();
  });
}

/**
 * 「보안」 탭(목업 s2) — "무엇이 제한되나 / 누가 볼 수 있나". 모든 데이터셋 유형(표·문서·파일) 공통.
 * 잠김 방지 규칙(마지막 항목 제거 불가·본인 제거 확인)은 서버가 강제하고, 여기서는 미리 막거나 확인을 받아 놀라지 않게 한다.
 */
export function DatasetSecurityTab({ dataset }: { dataset: DatasetDetailResponse }) {
  const level = dataset.securityLevel;
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { user, roles } = useAuth();
  const { removeRecent } = useRecentDatasets();
  const { canGrant } = useDatasetPermissions();
  const { data: grants = [] } = useAccessGrants(dataset.id, !!level?.allowlistRequired);
  const [addOpen, setAddOpen] = useState(false);
  const [selfRemoval, setSelfRemoval] = useState<AccessGrant | null>(null);

  /** 본인 사용자 항목이거나 본인이 가진 역할 항목인가 — 제거하면 본인이 잠길 수 있어 확인을 받는다. */
  const isOwnEntry = (g: AccessGrant) =>
    g.type === 'USER' ? g.subjectId === user?.id : roles.some((r) => r.id === g.subjectId);

  const remove = useMutation({
    mutationFn: (grantId: number) => securityLevelsApi.removeGrant(dataset.id, grantId),
    // 누른 순간의 주소 — 응답이 왔을 때 아직 이 데이터셋을 보고 있는지 가린다 (WD-1893)
    onMutate: () => ({ sourcePath: window.location.pathname }),
    onSuccess: async (_data, _grantId, context) => {
      // 제거 뒤 여전히 볼 수 있는지 캐시 밖에서 확인한다. 숨김 데이터셋은 어디서나 404 라서,
      // 캐시된 상세를 그냥 무효화하면 페이지가 "찾을 수 없습니다" 오류로 튕겨 원인을 알 수 없다.
      // 관리자 우회·역할 항목 등으로 계속 보이면 그대로 머문다.
      const stillVisible = await datasetsApi
        .getDatasetById(dataset.id)
        .then((r) => r.data)
        .catch((e: unknown) => (isAxiosError(e) && e.response?.status === 404 ? null : undefined));
      if (stillVisible === null) {
        // 마운트된 상세 쿼리가 404 로 재조회되지 않도록 refetch 없이 stale 표시만 하고 목록으로 보낸다.
        // 이 데이터셋 캐시는 상세를 보는 화면이 없어진 뒤에 지우고, 최근 본 데이터셋 바로가기에서도 뺀다.
        removeRecent(dataset.id);
        void qc.invalidateQueries({ queryKey: ['datasets'], refetchType: 'none' });
        toast.info('허용 목록에서 제거했습니다. 더 이상 이 데이터셋에 접근할 수 없습니다.');
        // 다른 화면·데이터셋으로 옮겼으면 안내만 하고 끌고 가지 않는다 (WD-1893).
        // 이 탭의 언마운트(useIsMounted)는 보지 않는다 — 같은 데이터셋의 다른 탭으로 바꾸거나 A→B→A 로 돌아온 경우는
        // 탭이 새것이어도 접근을 잃은 상세를 보고 있으므로 목록으로 보내야 한다. 그래서 주소만으로 판정한다.
        if (window.location.pathname === context.sourcePath) navigate('/data/datasets');
        removeDatasetCacheWhenUnobserved(qc, dataset.id);
        return;
      }
      toast.success('허용 목록에서 제거했습니다');
      if (stillVisible) qc.setQueryData(['datasets', dataset.id], stillVisible);
      void qc.invalidateQueries({ queryKey: ['datasets', dataset.id, 'access-grants'] });
    },
    // ALLOWLIST_LAST_ENTRY·ALLOWLIST_LAST_SUFFICIENT_ENTRY·GRANT_NOT_FOUND 는 서버가 한국어 message 를 싣는다.
    onError: (e) => {
      handleApiError(e, '허용 목록 제거에 실패했습니다.');
      // 409(마지막 항목·자격 충분한 마지막 항목 보호)는 화면의 허용 목록이 낡았다는 뜻일 수 있다 — 다른 곳에서 대상의 열람 등급이
      // 바뀌었는데 목록을 다시 읽지 않았다면 「제거」 버튼이 활성으로 남아 누를 때마다 같은 오류가 난다(WD-1408 리뷰 후속).
      // 목록을 다시 읽어 버튼 상태(비활성·안내 문구)를 서버 판정과 맞춘다.
      if (isAxiosError(e) && e.response?.status === 409) {
        void qc.invalidateQueries({ queryKey: ['datasets', dataset.id, 'access-grants'] });
      }
    },
  });

  // 생성 응답 등에서 등급이 비어 올 수 있다 — 깨지지 않고 한 줄 안내로 대체한다.
  if (!level) {
    return <p className="text-sm text-muted-foreground">보안 등급 정보를 불러올 수 없습니다.</p>;
  }
  const chips = policyChips(level);
  const isLast = grants.length <= 1;
  // WD-1408: 항목 수만 보면 「열람 자격이 충분한 항목이 0개」가 되는 삭제를 못 막는다. 자격 미달 항목만 남으면
  // 데이터셋 접근 검사가 모든 요청을 막아 관리자까지 허용 목록·등급을 고칠 수 없는 고아가 되므로(서버가 409 로 거부),
  // 자격이 충분한 항목이 정확히 하나뿐이면 그 항목의 제거를 미리 막는다. 서버와 같은 기준 — sufficientClearance 가
  // false 인 것만 미달이고, 값이 없는 이전 응답은 충분으로 본다(판단하지 않으면 막지도 않는다).
  const sufficientGrants = grants.filter((g) => g.sufficientClearance !== false);
  const lastSufficientId = sufficientGrants.length === 1 ? sufficientGrants[0].id : null;

  return (
    <div className="space-y-4">
      {dataset.securityLevelAutoRaisedAt && (
        <InlineBanner variant="info">
          {`입력 데이터셋의 등급에 따라 '${level.name}'(으)로 자동 상향되었습니다 (${formatDateShort(dataset.securityLevelAutoRaisedAt)}).`}
        </InlineBanner>
      )}
      <Card>
        <CardHeader>
          <CardTitle>보안 등급</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-wrap items-center gap-2">
          <SecurityLevelBadge level={level} />
          {chips.length === 0 ? (
            <span className="text-sm text-muted-foreground">제한 없음</span>
          ) : (
            chips.map((c) => (
              <Badge key={c} variant="outline">
                {c}
              </Badge>
            ))
          )}
        </CardContent>
      </Card>
      {level.allowlistRequired ? (
        <Card>
          <CardHeader className="flex flex-row items-center justify-between">
            <CardTitle>허용 목록</CardTitle>
            {canGrant && (
              <Button size="sm" variant="outline" onClick={() => setAddOpen(true)}>
                <Plus className="h-4 w-4" />
                추가
              </Button>
            )}
          </CardHeader>
          <CardContent>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>유형</TableHead>
                  <TableHead>이름</TableHead>
                  <TableHead>추가한 사람</TableHead>
                  <TableHead>추가일</TableHead>
                  {/* WD-1255: 작업 열 머리글 — 스크린리더 표 모드에서 열 이름을 읽히게 sr-only 로 이름을 둔다 */}
                  <TableHead className="w-[48px]"><span className="sr-only">작업</span></TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {grants.map((g) => {
                  // 이 항목이 자격 충분한 마지막 항목인가 — 자격 미달 항목은 지워도 충분 항목 수가 줄지 않아 막지 않는다.
                  const isLastSufficient = g.id === lastSufficientId;
                  const removeBlocked = isLast || isLastSufficient;
                  return (
                  <TableRow key={g.id}>
                    <TableCell>{g.type === 'ROLE' ? '역할' : '사용자'}</TableCell>
                    <TableCell>
                      <span className="inline-flex flex-wrap items-center gap-1.5">
                        {g.subjectName}
                        {/* WD-292: 대상 열람 등급이 데이터셋 등급보다 낮으면 이 항목만으로는 볼 수 없다 — 색이 아닌 글자로 알린다.
                            서버가 판정값을 주지 않으면(이전 응답) 표시하지 않는다. */}
                        {g.sufficientClearance === false && (
                          <Badge variant="warning" title={insufficientGrantTitle(g, level.name)}>
                            등급 부족 — 볼 수 없음
                          </Badge>
                        )}
                      </span>
                    </TableCell>
                    <TableCell>{g.grantedByName ?? '-'}</TableCell>
                    <TableCell>{formatDateShort(g.grantedAt)}</TableCell>
                    <TableCell>
                      {canGrant && (
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          aria-label={`${g.subjectName} 제거`}
                          title={
                            isLast
                              ? '마지막 항목은 제거할 수 없습니다'
                              : isLastSufficient
                                ? '자격이 충분한 마지막 항목은 제거할 수 없습니다'
                                : undefined
                          }
                          disabled={removeBlocked || remove.isPending}
                          // 본인 사용자·본인 역할 항목은 확인을 받는다 — 제거하는 순간 본인이 잠길 수 있다.
                          onClick={() => (isOwnEntry(g) ? setSelfRemoval(g) : remove.mutate(g.id))}
                        >
                          <X className="h-4 w-4" />
                        </Button>
                      )}
                    </TableCell>
                  </TableRow>
                  );
                })}
              </TableBody>
            </Table>
            {/* 항목이 하나면 기존 문구, 자격 충분 항목이 하나뿐이면 그 사정(WD-1408)을 안내한다. */}
            <p className="mt-2 text-xs text-muted-foreground">
              {!isLast && lastSufficientId !== null
                ? '열람 자격이 충분한 마지막 항목은 제거할 수 없습니다. 먼저 자격이 충분한 대상을 추가하세요.'
                : '마지막 항목은 제거할 수 없습니다.'}
            </p>
          </CardContent>
        </Card>
      ) : (
        <p className="text-sm text-muted-foreground">{`열람 등급이 '${level.name}' 이상인 역할은 누구나 볼 수 있습니다.`}</p>
      )}
      <AddAccessGrantDialog datasetId={dataset.id} level={level} open={addOpen} onOpenChange={setAddOpen} />
      <AlertDialog open={!!selfRemoval} onOpenChange={(o) => !o && setSelfRemoval(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {selfRemoval?.type === 'ROLE'
                ? '본인이 속한 역할을 허용 목록에서 제거할까요?'
                : '본인을 허용 목록에서 제거할까요?'}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {selfRemoval?.type === 'ROLE'
                ? '다른 항목으로 허용되지 않았다면, 제거 후 이 데이터셋에 더 이상 접근할 수 없습니다.'
                : '제거하면 이 데이터셋에 더 이상 접근할 수 없습니다.'}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>취소</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                if (selfRemoval) remove.mutate(selfRemoval.id);
                setSelfRemoval(null);
              }}
            >
              제거
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
