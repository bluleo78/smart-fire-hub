import { useQueryClient } from '@tanstack/react-query';
import {
  LayoutDashboard,
  Pencil,
  Plus,
  RefreshCw,
  Settings,
  Share2,
  Trash2,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';

import { analyticsApi } from '../../api/analytics';
import { DashboardShareNotice } from '../../components/analytics/DashboardShareNotice';
import { WorkspaceAnalyticsTable } from '../../components/analytics/WorkspaceAnalyticsTable';
import { EditConflictDialog } from '../../components/EditConflictDialog';
import { PageHeading } from '../../components/PageHeading';
import { RequiredMark } from '../../components/RequiredMark';
import { TruncatedLink } from '../../components/TruncatedLink';
import { Badge } from '../../components/ui/badge';
import { Button } from '../../components/ui/button';
import { DeleteConfirmDialog } from '../../components/ui/delete-confirm-dialog';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../../components/ui/dialog';
import { FormField } from '../../components/ui/form-field';
import { Input } from '../../components/ui/input';
import { Label } from '../../components/ui/label';
import { SearchInput } from '../../components/ui/search-input';
import { SimplePagination } from '../../components/ui/simple-pagination';
import { Switch } from '../../components/ui/switch';
import {
  Table,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '../../components/ui/table';
import { TableEmptyRow, TableErrorRow } from '../../components/ui/table-empty';
import { TableSkeletonRows } from '../../components/ui/table-skeleton';
import { Tabs, TabsControlsContent, TabsList, TabsTrigger } from '../../components/ui/tabs';
import { Textarea } from '../../components/ui/textarea';
import {
  DASHBOARD_LIST_POLL_MS,
  useCanAdminAnalytics,
  useCreateDashboard,
  useDashboards,
  useDashboardShareImpact,
  useDeleteDashboard,
  useUpdateDashboard,
} from '../../hooks/queries/useAnalytics';
import { useConflictReload } from '../../hooks/useConflictReload';
import { useIsOwner } from '../../hooks/useIsOwner';
import { useLastPageInfo } from '../../hooks/useLastPageInfo';
import { hasVisibleRows, useListRetryFocus } from '../../hooks/useListRetryFocus';
import { offlineListMessage, useOfflinePaused } from '../../hooks/useOnlineStatus';
import { useSubmitGuard } from '../../hooks/useSubmitGuard';
import { useTabFocusGuard } from '../../hooks/useTabFocusGuard';
import { extractApiError, handleApiError, isDuplicateName, isEditConflict, isForbiddenError, listLoadErrorProps } from '../../lib/api-error';
import { formatDateShort, formatRelativeTime } from '../../lib/formatters';
import { getPageAfterDelete } from '../../lib/pagination';
import { rowClickProps } from '../../lib/row-click';
import { isIntegerSyntax } from '../../lib/settings-number';
import { hasVisibleText } from '../../lib/text-rules';
import { iGa } from '../../lib/utils';
import {
  type CreateDashboardRequest,
  type DashboardListItem,
  MAX_AUTO_REFRESH_SECONDS,
  MAX_DASHBOARD_DESCRIPTION_LENGTH,
  MIN_AUTO_REFRESH_SECONDS,
} from '../../types/analytics';

/**
 * "자동 새로고침 (초)" 입력 원문을 검증한다 — 빈 칸(공백뿐 포함)은 "수동"(null), 부호 없는 십진 정수만 숫자로 받는다.
 * 칸이 type=number 면 브라우저가 덜 된 숫자(1e, 5., -)를 "" 로 넘겨 "수동"으로 저장돼 저장된 주기가 조용히 지워졌다.
 * 그래서 텍스트 칸의 원문을 직접 검증하고, IME 전각 숫자(３０)는 NFKC 로 반각으로 바꿔 받는다(WD-888).
 * 숫자 표기가 아니거나(5.5·1e3·+5) 5 미만이면 하한 문구, 24시간(86400초) 초과면 상한 문구다(#568, WD-327).
 */
function parseAutoRefreshInput(raw: string): { value: number | null } | { error: string } {
  const trimmed = raw.normalize('NFKC').trim();
  if (!trimmed) return { value: null };
  const num = Number(trimmed);
  if (!isIntegerSyntax(trimmed) || num < MIN_AUTO_REFRESH_SECONDS) {
    return { error: `자동 새로고침은 ${MIN_AUTO_REFRESH_SECONDS} 이상의 정수(초)로 입력해 주세요.` };
  }
  if (num > MAX_AUTO_REFRESH_SECONDS) {
    return { error: `자동 새로고침은 ${MAX_AUTO_REFRESH_SECONDS}초(${MAX_AUTO_REFRESH_SECONDS / 3600}시간) 이하로 입력해 주세요.` };
  }
  return { value: num };
}

// 자동 새로고침 칸 id — 칸에 주는 id 와 검증 실패 때 포커스를 옮길 id 가 어긋나지 않게 한 곳에 둔다(WD-876)
const CREATE_REFRESH_ID = 'dash-refresh';
const EDIT_REFRESH_ID = 'edit-dash-refresh';

/**
 * 검증에 걸린 칸으로 포커스를 옮긴다(WD-876) — 같은 잘못된 값으로 다시 눌러 오류 문구가 그대로여도
 * (React 가 같은 문구를 다시 그리지 않아 role=alert 가 다시 읽히지 않는다) 포커스가 칸으로 가 연결된 오류를 읽게 한다.
 * 제출 잠금(guardSubmit)에 넘기는 함수 안에서 ref 를 읽으면 react-hooks/refs 규칙에 걸려 id 로 찾는다.
 * 포커스는 오류가 그려진 **뒤**(setTimeout 0)에 옮긴다 — setRefreshError 직후 바로 옮기면 포커스가 닿는 순간 칸에
 * 아직 aria-invalid·오류 id 를 가리키는 aria-describedby 가 없어 화면낭독기가 라벨·안내만 읽고, 오류는 role=alert 도
 * 없어(announceError={false}) 처음 실패한 오류가 아예 읽히지 않는다(WD-876 리뷰 후속 반려).
 */
function focusById(id: string) {
  setTimeout(() => document.getElementById(id)?.focus(), 0);
}

/**
 * "자동 새로고침 (초)" 입력 칸 — 허용 범위 안내(description)와 검증 오류(error)를 칸 곁에 함께 보인다(WD-876).
 * 토스트는 몇 초 뒤 사라져 무엇이 틀렸는지 다시 볼 수 없고 칸과 이어지지 않아, 칸 아래 인라인 오류로 둔다.
 * 라벨·오류·안내의 aria 연결은 공용 FormField 가 한다(오류 → 안내 순으로 읽힌다).
 * 오류 때 화면이 이 칸으로 포커스를 옮기므로 오류 문구의 role=alert 는 끈다(announceError={false}) — 켜 두면
 * alert 낭독과 포커스 뒤 aria-describedby 낭독이 같은 문장을 두 번 읽는다(WD-876 리뷰 후속).
 */
function AutoRefreshField({
  id,
  value,
  onChange,
  error,
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  error: string | null;
}) {
  return (
    <FormField
      label="자동 새로고침 (초)"
      htmlFor={id}
      error={error ?? undefined}
      announceError={false}
      description={`${MIN_AUTO_REFRESH_SECONDS}~${MAX_AUTO_REFRESH_SECONDS}초(${MAX_AUTO_REFRESH_SECONDS / 3600}시간) 사이의 정수. 비워 두면 수동 새로고침`}
    >
      <Input
        id={id}
        // 텍스트 칸으로 원문을 받는다 — 까닭은 parseAutoRefreshInput 주석(WD-888)
        type="text"
        inputMode="numeric"
        placeholder="비워두면 수동 새로고침"
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
    </FormField>
  );
}

interface CreateDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: (id: number) => void;
}

function CreateDashboardDialog({ open, onOpenChange, onCreated }: CreateDialogProps) {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [isShared, setIsShared] = useState(false);
  const [autoRefresh, setAutoRefresh] = useState('');
  // 이름 중복 409(WD-824)의 서버 문구 — 이름 칸 아래에 보이고 이름을 고치면 사라진다
  const [nameError, setNameError] = useState<string | null>(null);
  // 자동 새로고침 검증 오류(WD-876) — 토스트 대신 입력 칸 아래에 보이고 값을 고치면 사라진다
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const createDashboard = useCreateDashboard();
  // 이름이 비어 「만들기」가 꺼진 이유를 이름 칸 아래에 알린다(WD-1213) — 중복 오류(WD-824)가 보이면 오류만 둔다.
  // 판정은 한 번만 계산해 안내 표시와 aria-describedby 가 어긋나지 않게 한다.
  const nameHint = !hasVisibleText(name) && !nameError ? '이름을 입력하면 만들 수 있습니다.' : undefined;
  // isPending은 mutateAsync 호출 후 리렌더를 거쳐야 반영되는 비동기 상태라,
  // 같은 틱에 도착하는 빠른 연속 클릭(더블클릭)을 막지 못한다(#546).
  // 클릭 즉시 동기로 잠그는 공용 제출 잠금으로 재진입을 막는다(WD-688 — 화면 전용 ref 플래그를 옮김).
  const guardSubmit = useSubmitGuard();

  const handleSubmit = guardSubmit(async () => {
    if (!hasVisibleText(name)) return;
    setNameError(null);
    setRefreshError(null);
    const parsedAutoRefresh = parseAutoRefreshInput(autoRefresh);
    if ('error' in parsedAutoRefresh) {
      setRefreshError(parsedAutoRefresh.error);
      focusById(CREATE_REFRESH_ID);
      return;
    }
    const req: CreateDashboardRequest = {
      name: name.trim(),
      description: description.trim() || undefined,
      isShared,
      autoRefreshSeconds: parsedAutoRefresh.value,
    };
    try {
      const result = await createDashboard.mutateAsync(req);
      toast.success(`대시보드 "${result.name}"${iGa(result.name)} 생성되었습니다.`);
      onCreated(result.id);
      onOpenChange(false);
      setName('');
      setDescription('');
      setIsShared(false);
      setAutoRefresh('');
      setRefreshError(null);
    } catch (error) {
      // 이름 중복(409 DUPLICATE_NAME, WD-824)은 서버 문구를 이름 칸 아래에 보이고 토스트는 생략한다
      if (isDuplicateName(error)) {
        setNameError(extractApiError(error, '이미 있는 대시보드 이름입니다. 다른 이름을 입력하세요.'));
        return;
      }
      handleApiError(error, '대시보드 생성에 실패했습니다.');
    }
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>새 대시보드</DialogTitle>
          <DialogDescription className="sr-only">새 대시보드 이름과 설명을 입력하여 생성합니다.</DialogDescription>
        </DialogHeader>
        <div className="space-y-4 py-2">
          <div className="space-y-1.5">
            {/* WD-964: 별표는 aria-hidden, 필수는 aria-required 로 알린다(native required 는 쓰지 않음) */}
            <Label htmlFor="dash-name">
              <span>
                이름 <RequiredMark />
              </span>
            </Label>
            <Input
              id="dash-name"
              aria-required="true"
              placeholder="대시보드 이름"
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                setNameError(null);
              }}
              maxLength={200}
              aria-invalid={nameError ? true : undefined}
              aria-describedby={nameError ? 'dash-name-error' : nameHint ? 'dash-name-hint' : undefined}
            />
            {nameHint && (
              <p id="dash-name-hint" className="text-sm text-muted-foreground">
                {nameHint}
              </p>
            )}
            {nameError && (
              <p id="dash-name-error" role="alert" className="text-sm text-destructive">
                {nameError}
              </p>
            )}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="dash-desc">설명</Label>
            <Textarea
              id="dash-desc"
              placeholder="설명 (선택)"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              rows={2}
              // 서버 상한과 같은 길이까지만 입력받는다 — 넘으면 저장이 400 으로 거부된다(WD-425)
              maxLength={MAX_DASHBOARD_DESCRIPTION_LENGTH}
            />
          </div>
          <AutoRefreshField
            id={CREATE_REFRESH_ID}
            value={autoRefresh}
            onChange={(v) => {
              setAutoRefresh(v);
              setRefreshError(null);
            }}
            error={refreshError}
          />
          <div className="space-y-1.5">
            <div className="flex items-center gap-2">
              <Switch id="dash-shared" checked={isShared} onCheckedChange={setIsShared} />
              <Label htmlFor="dash-shared">공개 대시보드</Label>
            </div>
            {/* 새 대시보드는 위젯이 없어 개수 없이 앞으로 넣는 차트·쿼리가 함께 공개된다고만 알린다(WD-325) */}
            <DashboardShareNotice wasShared={false} isShared={isShared} />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>취소</Button>
          <Button
            onClick={() => handleSubmit()}
            disabled={!hasVisibleText(name) || createDashboard.isPending}
          >
            만들기
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** 대시보드 메타데이터 편집 다이얼로그 */
interface EditDialogProps {
  dashboard: DashboardListItem | null;
  onClose: () => void;
}

function EditDashboardDialog({ dashboard, onClose }: EditDialogProps) {
  const [name, setName] = useState(dashboard?.name ?? '');
  const [description, setDescription] = useState(dashboard?.description ?? '');
  const [isShared, setIsShared] = useState(dashboard?.isShared ?? false);
  const [autoRefresh, setAutoRefresh] = useState(
    dashboard?.autoRefreshSeconds != null ? String(dashboard.autoRefreshSeconds) : '',
  );
  // 이름 중복 409(WD-824)의 서버 문구 — 이름 칸 아래에 보이고 이름을 고치면 사라진다
  const [nameError, setNameError] = useState<string | null>(null);
  // 자동 새로고침 검증 오류(WD-876) — 토스트 대신 입력 칸 아래에 보이고 값을 고치면 사라진다
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const updateDashboard = useUpdateDashboard();
  // 이름이 비어 「저장」이 꺼진 이유를 이름 칸 아래에 알린다(WD-1213) — 중복 오류가 보이면 오류만 둔다
  const nameHint = !hasVisibleText(name) && !nameError ? '이름을 입력하면 저장할 수 있습니다.' : undefined;
  // 공유 스위치 안내용 영향 개수(WD-325) — 창이 열려 있을 때만 센다. 실패하면 개수 없는 안내로 물러난다
  const { data: shareImpact } = useDashboardShareImpact(dashboard?.id);
  const queryClient = useQueryClient();
  // isPending 비동기 반영 지연으로 인한 중복 제출 방지용 동기 잠금 (CreateDashboardDialog와 동일, #546, WD-688).
  // 저장·「내 변경으로 덮어쓰기」가 같은 잠금을 나눠 써, 한쪽이 진행 중이면 다른 쪽을 무시한다.
  // 무시된 덮어쓰기는 진행 중 저장이 끝날 때 끝나므로 충돌 창이 그보다 먼저 잠금을 풀지 않는다(WD-678).
  const guardSubmit = useSubmitGuard();
  /**
   * 지금 폼 내용의 기준 버전 — 그 내용을 채운(창을 연 / 다시 불러온) 시점의 서버 updatedAt(WD-364 낙관적 잠금).
   * 저장할 때 expectedUpdatedAt 으로 보내 그 사이 다른 곳에서 저장됐으면 서버가 409 EDIT_CONFLICT 로 거부한다.
   * 서버 문자열 그대로 둔다(Date 로 바꾸면 마이크로초가 잘려 매번 충돌한다).
   */
  const [baseUpdatedAt, setBaseUpdatedAt] = useState<string | null>(dashboard?.updatedAt ?? null);
  // 마지막 저장이 편집 충돌로 거부됐는가 — 참이면 EditConflictDialog 를 설정 창 위에 띄운다
  const [editConflict, setEditConflict] = useState(false);
  // 「다시 불러오기」 조회 중 충돌 창을 닫으면 늦게 온 결과를 버린다(WD-1740)
  const { fetchLatest } = useConflictReload(editConflict);
  // 충돌 창의 「다시 불러오기」 진행 중 — 저장 중과 함께 창의 버튼을 막는다
  const [isReloading, setIsReloading] = useState(false);

  // dashboard prop 변경 시 폼 필드 초기화 (render-time 조정 패턴)
  // 취소 후 재오픈 시 부모가 동일 참조의 dashboard 객체를 다시 넘기므로
  // (null -> 객체 전환에서만) truthy 변경만 감지하면 리셋이 스킵된다(#553).
  // 닫힐 때(dashboard가 null이 됨) prevDashboard도 null로 되돌려 두면
  // 다음에 같은 참조로 다시 열려도 "null -> 객체" 전환으로 인식되어 리셋이 항상 일어난다.
  const [prevDashboard, setPrevDashboard] = useState(dashboard);
  if (dashboard && prevDashboard !== dashboard) {
    setPrevDashboard(dashboard);
    setName(dashboard.name);
    setDescription(dashboard.description ?? '');
    setIsShared(dashboard.isShared);
    setAutoRefresh(dashboard.autoRefreshSeconds != null ? String(dashboard.autoRefreshSeconds) : '');
    // 폼을 채운 목록 행의 버전이 기준이다(WD-364)
    setBaseUpdatedAt(dashboard.updatedAt);
    setEditConflict(false);
    setNameError(null);
    setRefreshError(null);
  } else if (!dashboard && prevDashboard) {
    setPrevDashboard(null);
  }

  /** force: 기준 버전을 보내지 않아 서버가 비교하지 않는다 — 편집 충돌 뒤 「내 변경으로 덮어쓰기」(WD-364) */
  const submitSettings = async (force: boolean) => {
    if (!dashboard || !hasVisibleText(name)) return;
    setNameError(null);
    setRefreshError(null);
    const parsedAutoRefresh = parseAutoRefreshInput(autoRefresh);
    if ('error' in parsedAutoRefresh) {
      setRefreshError(parsedAutoRefresh.error);
      focusById(EDIT_REFRESH_ID);
      return;
    }
    try {
      await updateDashboard.mutateAsync({
        id: dashboard.id,
        data: {
          name: name.trim(),
          // 지운 설명은 빈 문자열로 보낸다 — undefined 면 필드가 빠져 서버가 "변경 없음"으로 보고 옛 설명을 남긴다(WD-197).
          description: description.trim(),
          isShared,
          autoRefreshSeconds: parsedAutoRefresh.value,
          // 값을 지워 "수동"으로 되돌리는 요청임을 명시. 백엔드는 autoRefreshSeconds가 null이어도
          // 이 플래그가 없으면 "미제공(변경 없음)"으로 해석해 기존 값을 유지한다(#568).
          clearAutoRefresh: parsedAutoRefresh.value === null,
          // 편집 기준 버전(WD-364) — 그 사이 다른 곳에서 저장됐으면 서버가 409 EDIT_CONFLICT 로 거부한다
          ...(force ? {} : { expectedUpdatedAt: baseUpdatedAt }),
        },
      });
      setEditConflict(false);
      toast.success(`대시보드 "${name}"${iGa(name)} 수정되었습니다.`);
      onClose();
    } catch (error) {
      // 편집 충돌은 토스트 대신 안내 창으로 — 사용자가 다시 불러올지 덮어쓸지 고른다(WD-364)
      if (isEditConflict(error)) {
        setEditConflict(true);
        return;
      }
      // 이름 중복(409 DUPLICATE_NAME, WD-824)은 서버 문구를 이름 칸 아래에 보이고 토스트는 생략한다
      if (isDuplicateName(error)) {
        setNameError(extractApiError(error, '이미 있는 대시보드 이름입니다. 다른 이름을 입력하세요.'));
        return;
      }
      handleApiError(error, '대시보드 수정에 실패했습니다.');
    }
  };
  const handleSave = guardSubmit(() => submitSettings(false));
  const handleOverwrite = guardSubmit(() => submitSettings(true));

  /**
   * 편집 충돌의 「다시 불러오기」(WD-364) — 최신 대시보드를 서버에서 새로 받아 폼과 기준 버전을 그것으로 바꾸고 내 변경을 버린다.
   * 목록 행은 낡았을 수 있어 상세를 읽는다. 설정 창은 열어 둔다 — 최신 값을 보고 이어 고칠 수 있게 한다.
   */
  const handleReloadLatest = async () => {
    if (!dashboard) return;
    setIsReloading(true);
    try {
      const latest = await fetchLatest(['analytics', 'dashboards', dashboard.id], () =>
        analyticsApi.getDashboard(dashboard.id).then((r) => r.data),
      );
      // 그사이 충돌 창이 닫혔다(WD-1740)
      if (!latest) return;
      setName(latest.name);
      setDescription(latest.description ?? '');
      setIsShared(latest.isShared);
      setAutoRefresh(latest.autoRefreshSeconds != null ? String(latest.autoRefreshSeconds) : '');
      // 서버 값으로 바꿨으니 앞서 내 입력에 붙은 검증 오류는 지운다 — 남기면 올바른 값에 오류·aria-invalid 가 남는다(WD-876 리뷰 후속)
      setRefreshError(null);
      setBaseUpdatedAt(latest.updatedAt);
      setEditConflict(false);
      // 목록 행(이름·공개 여부)도 최신으로 맞춘다
      queryClient.invalidateQueries({ queryKey: ['analytics', 'dashboards'] });
    } catch (error) {
      handleApiError(error, '최신 내용을 불러오지 못했습니다.');
    } finally {
      setIsReloading(false);
    }
  };

  return (
    <Dialog open={!!dashboard} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>대시보드 설정</DialogTitle>
          <DialogDescription className="sr-only">대시보드 이름, 설명, 공개 여부, 자동 새로고침을 수정합니다.</DialogDescription>
        </DialogHeader>
        <div className="space-y-4 py-2">
          <div className="space-y-1.5">
            {/* WD-964: 별표는 aria-hidden, 필수는 aria-required 로 알린다(native required 는 쓰지 않음) */}
            <Label htmlFor="edit-dash-name">
              <span>
                이름 <RequiredMark />
              </span>
            </Label>
            <Input
              id="edit-dash-name"
              aria-required="true"
              placeholder="대시보드 이름"
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                setNameError(null);
              }}
              maxLength={200}
              aria-invalid={nameError ? true : undefined}
              aria-describedby={nameError ? 'edit-dash-name-error' : nameHint ? 'edit-dash-name-hint' : undefined}
            />
            {nameHint && (
              <p id="edit-dash-name-hint" className="text-sm text-muted-foreground">
                {nameHint}
              </p>
            )}
            {nameError && (
              <p id="edit-dash-name-error" role="alert" className="text-sm text-destructive">
                {nameError}
              </p>
            )}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="edit-dash-desc">설명</Label>
            <Textarea
              id="edit-dash-desc"
              placeholder="설명 (선택)"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              rows={2}
              // 서버 상한과 같은 길이까지만 입력받는다 — 넘으면 저장이 400 으로 거부된다(WD-425)
              maxLength={MAX_DASHBOARD_DESCRIPTION_LENGTH}
            />
          </div>
          <AutoRefreshField
            id={EDIT_REFRESH_ID}
            value={autoRefresh}
            onChange={(v) => {
              setAutoRefresh(v);
              setRefreshError(null);
            }}
            error={refreshError}
          />
          <div className="space-y-1.5">
            <div className="flex items-center gap-2">
              <Switch id="edit-dash-shared" checked={isShared} onCheckedChange={setIsShared} />
              <Label htmlFor="edit-dash-shared">공개 대시보드</Label>
            </div>
            {/* 함께 공개될·계속 공개로 남는 내 차트·쿼리 개수 안내(WD-325) */}
            <DashboardShareNotice
              wasShared={dashboard?.isShared ?? false}
              isShared={isShared}
              impact={shareImpact}
            />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>취소</Button>
          <Button
            onClick={() => handleSave()}
            disabled={!hasVisibleText(name) || updateDashboard.isPending}
          >
            저장
          </Button>
        </DialogFooter>
      </DialogContent>
      {/* 편집 충돌 안내 창(WD-364) — 저장이 409 EDIT_CONFLICT 로 거부되면 설정 창 위에 뜬다 */}
      <EditConflictDialog
        open={editConflict}
        onOpenChange={(open) => {
          if (!open) setEditConflict(false);
        }}
        resourceLabel="대시보드"
        onReload={handleReloadLatest}
        onOverwrite={handleOverwrite}
        pending={updateDashboard.isPending || isReloading}
      />
    </Dialog>
  );
}

/** 목록 보기 — 「워크스페이스 전체」는 analytics:admin 에게만 보인다(WD-199). */
type ListTab = 'mine' | 'shared' | 'workspace';

export default function DashboardListPage() {
  // WD-985: 「검색 초기화」 뒤 초점이 body 로 떨어지지 않게 이 화면의 검색 입력으로 보낸다
  const searchInputRef = useRef<HTMLInputElement>(null);
  const navigate = useNavigate();
  const [search, setSearch] = useState('');
  const [selectedTab, setSelectedTab] = useState<ListTab>('mine');
  // 관리자(analytics:admin)에게만 「워크스페이스 전체」 보기를 둔다 (WD-199) — 정지·제거된 작성자가 공유한 자산을 정리할 수 있게 한다.
  const { canAdmin } = useCanAdminAnalytics();
  // 관리자 권한이 사라져 「워크스페이스 전체」 탭이 없어지면 「내 …」로 되돌린다 — 없는 탭이 패널에 남지 않게(WD-514)
  const tab: ListTab = selectedTab === 'workspace' && !canAdmin ? 'mine' : selectedTab;
  // 토스트가 되돌린 초점이 탭을 고르지 않게 한다 (WD-1902)
  const guardTab = useTabFocusGuard(() => tab);
  const workspaceView = tab === 'workspace';
  const [page, setPage] = useState(0);
  const [createOpen, setCreateOpen] = useState(false);
  // WD-1505: 홈 「만들기」가 `?new=1` 로 들어오면 만들기 대화상자를 바로 연다 — 목록만 열려 한 번 더 눌러야 하던 문제.
  // 정확히 '1' 일 때만 반응하고(다른 값은 열지도 지우지도 않는다), 연 뒤엔 new 만 replace 로 지운다 —
  // 새로고침·뒤로가기에 대화상자가 다시 뜨지 않게 하고 다른 쿼리 파라미터는 그대로 보존한다. 열기는 멱등이라 StrictMode 이중 실행에도 안전하다.
  const [searchParams, setSearchParams] = useSearchParams();
  useEffect(() => {
    if (searchParams.get('new') !== '1') return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- 주소(외부 상태)의 일회성 신호를 대화상자 열림 상태로 옮기는 것이라 effect 가 맞다
    setCreateOpen(true);
    const next = new URLSearchParams(searchParams);
    next.delete('new');
    setSearchParams(next, { replace: true });
  }, [searchParams, setSearchParams]);
  const [editDashboard, setEditDashboard] = useState<DashboardListItem | null>(null);
  const size = 10;

  const sharedOnly = tab === 'shared';
  // WD-1584: 탭별 첫 사용 빈 상태의 아이콘·설명 — 둘이 함께 바뀌어야 해서 한 곳에서 짝지어 둔다
  const emptyState = sharedOnly
    ? { icon: Share2, description: '대시보드를 만들 때나 설정에서 「공개 대시보드」를 켜면 여기에 표시됩니다.' }
    : { icon: LayoutDashboard, description: '새 대시보드를 만들어 시작하세요.' };
  // 빈 상태의 「새 대시보드 만들기」 — 탭마다 같은 버튼을 한 곳에서 그린다(WD-1236 공유됨 안내와 함께 쓰임).
  const createDashboardButton = (
    <Button size="sm" variant="outline" onClick={() => setCreateOpen(true)}>
      <Plus className="h-4 w-4" />
      새 대시보드 만들기
    </Button>
  );
  // 「내 대시보드」 탭은 내가 만든 대시보드만 — 필터 없이 부르면 서버가 남의 공유 대시보드까지 섞어 준다(WD-328). 「공유됨」은 sharedOnly 그대로.
  const mineOnly = tab === 'mine';

  // 목록 훅과 쪽 수 기억(useLastPageInfo)이 같은 조회 조건 객체를 쓴다
  const dashboardParams = {
    search: search || undefined,
    sharedOnly: sharedOnly || undefined,
    mineOnly: mineOnly || undefined,
    page,
    size,
  };
  // WD-1604: 머무는 동안 다른 세션의 생성·삭제를 같은 조회 조건으로 60초마다 반영한다
  const {
    data: dashboardsData,
    isLoading,
    isPending,
    isFetching,
    isError,
    isPaused,
    isPlaceholderData,
    error: dashboardsError,
    errorUpdatedAt,
    refetch,
  } = useDashboards(dashboardParams, { refetchInterval: DASHBOARD_LIST_POLL_MS, pauseOnError: true });

  // 오프라인 멈춤 판정(공용 useOfflinePaused, WD-966·WD-982·WD-971): 받은 목록 없음 또는 쪽 이동 placeholder + paused 가 실제 오프라인이면 offline(안내),
  // 데이터 없이 온라인인데 paused(탭 숨김으로 재시도 멈춤)면 waiting(스켈레톤). offline 이면 흐림·inert 없이 안내를 보인다
  const { waiting, offline } = useOfflinePaused({ data: dashboardsData, isPaused, isPlaceholderData });

  // 「다시 시도」 포커스(WD-987): 실패한 목록에서 누르면 표로 초점을 옮겼다가 다시 실패하면 버튼으로 되돌린다.
  // 403 은 다시 해도 같으므로 버튼을 두지 않는다
  const { tableProps, bodyProps, retryAction, staleBanner, recurringActionRef, focusTableForRefetch } = useListRetryFocus({
    isPending,
    // WD-982: 쪽 이동 중 이전 쪽 행 처리(pending 판정·흐림·inert)는 훅이 맡는다
    // 오프라인 쪽 이동 대기는 흐림·inert 없이 안내를 보인다(WD-982, useOfflinePaused)
    isPlaceholderData: isPlaceholderData && !offline,
    isError,
    isFetching,
    isPaused,
    data: dashboardsData,
    error: dashboardsError,
    errorUpdatedAt,
    refetch,
  });

  /**
   * 오류 행의 초기화 (WD-1422 반려 지적 ④) — 검색어만으로 목록이 빈 오류 행으로 비면
   * 목록을 벗어날 길이 없으므로 초기화 버튼을 오류 행에도 둔다.
   * 403 은 다시 해도 같으므로 초기화도 두지 않는다 — AuditLogListPage 와 같은 규칙.
   */
  const resetFiltersAction = Boolean(search) && !isForbiddenError(dashboardsError) ? (
    <Button
      // 오류 행 버튼에만 단다 — 초점을 가진 채 오류 행이 사라지면 표로 옮겼다가 오류 행이 다시 생기면 그 버튼으로 되돌린다(WD-1349 리뷰 후속).
      // 빈 행의 초기화 버튼은 화면마다 고유 초점 규칙을 따르므로 여기 ref 를 얹지 않는다(WD-1422 리뷰 후속).
      ref={recurringActionRef}
      variant="outline"
      size="sm"
      onClick={() => {
        // 초기화로 버튼이 사라지기 전에 초점을 표로 옮긴다.
        focusTableForRefetch();
        setSearch('');
        setPage(0);
      }}
    >
      검색 초기화
    </Button>
  ) : undefined;

  const deleteDashboard = useDeleteDashboard();
  // 남이 공유한 대시보드 줄에서는 편집·설정(이름·공유)·삭제를 숨긴다 — 서버가 작성자 외 요청을 404 로 거절한다(WD-196). 줄 클릭으로 보기는 그대로.
  const isOwner = useIsOwner();

  const dashboards = dashboardsData?.content ?? [];
  const { totalPages, totalElements } = useLastPageInfo(dashboardsData, dashboardParams);

  // WD-1604: 다른 세션이 지워 지금 보던 쪽이 비어 돌아오면(주기 재조회 결과) 남은 마지막 쪽으로 옮긴다 —
  // 내 삭제만 보정하던 #549(getPageAfterDelete)를 재조회에도 적용해 없는 쪽의 「결과 없음」 오표시를 막는다.
  // 쪽 이동 중 이전 쪽 placeholder 는 판정하지 않고, 앞쪽으로만 옮겨 되돌림이 반복되지 않게 한다.
  // effect 대신 렌더 중에 보정한다(받은 응답에서 바로 정해지는 파생 상태 — react-hooks/set-state-in-effect)
  if (!isPlaceholderData && dashboardsData?.content.length === 0 && page > 0 && page > dashboardsData.totalPages - 1) {
    setPage(Math.max(0, dashboardsData.totalPages - 1));
  }

  const handleDelete = async (id: number, name: string) => {
    try {
      await deleteDashboard.mutateAsync(id);
      // 현재 페이지의 마지막 항목을 삭제한 경우, 페이지를 앞으로 보정해
      // "검색 결과 없음" 오표시(#549)를 방지한다.
      setPage((prev) => getPageAfterDelete(dashboards.length, prev));
      toast.success(`대시보드 "${name}"${iGa(name)} 삭제되었습니다.`);
    } catch (error) {
      handleApiError(error, '대시보드 삭제에 실패했습니다.');
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <PageHeading>대시보드</PageHeading>
        <Button onClick={() => setCreateOpen(true)}>
          <Plus className="h-4 w-4" />
          새 대시보드
        </Button>
      </div>

      {/* 필터형 탭 — 목록을 TabsControlsContent 로 감싸 선택 탭이 실제 패널을 가리킨다(WD-514, ui/tabs.tsx). gap-6 은 이전 space-y-6 유지 */}
      <Tabs
        className="gap-6"
        value={tab}
        onValueChange={(v) => {
          setSelectedTab(v as ListTab);
          setPage(0);
        }}
      >
        {/* 탭 히트 영역 32px(WD-877)은 공용 tabs.tsx(가로 목록 h-10 + 트리거 min-h-8, WD-883)가 맡는다. */}
        <TabsList>
          <TabsTrigger value="mine" {...guardTab('mine')}>내 대시보드</TabsTrigger>
          <TabsTrigger value="shared" {...guardTab('shared')}>공유됨</TabsTrigger>
          {canAdmin && <TabsTrigger value="workspace" {...guardTab('workspace')}>워크스페이스 전체</TabsTrigger>}
        </TabsList>

        <TabsControlsContent value={tab} className="space-y-6">
          {workspaceView ? (
            <WorkspaceAnalyticsTable kind="dashboards" />
          ) : (
            <>
              <div className="flex items-center gap-3">
                <SearchInput
                  placeholder="대시보드 검색..."
                  inputRef={searchInputRef}
                  // 입력이 멈춘 뒤 한 번만 검색한다(WD-513) — 글자마다 목록 요청·페이지 초기화가 나가지 않게
                  debounceMs={300}
                  value={search}
                  onChange={(value) => {
                    setSearch(value);
                    setPage(0);
                  }}
                  className="w-64"
                />
              </div>

              {/* WD-1393: 받아 둔 행이 보이는 채 재조회가 실패하면 표 위에 낡은 목록 배너 */}
              {staleBanner}
              <div className="rounded-md border">
                <Table
                  aria-label="대시보드 목록"
                  {...tableProps}
                >
                  <TableHeader>
                    <TableRow>
                      <TableHead>이름</TableHead>
                      <TableHead>위젯</TableHead>
                      <TableHead>자동 갱신</TableHead>
                      <TableHead>수정일</TableHead>
                      {/* WD-877 리뷰 후속: 선언 폭을 실제 내용에 맞춘다 — 버튼 32px×3 + 간격 4px×2 = 104px, 셀 좌우 여백 p-2(16px) 포함 120px.
                          (auto 표 레이아웃이라 80px 힌트도 내용 폭으로 늘었지만, 선언과 내용이 어긋나 읽는 사람을 헷갈리게 했다)
                          빈 머리는 스크린리더에 이름 없는 열로 읽혀 sr-only 「작업」 이름을 준다 */}
                      <TableHead className="w-[120px]">
                        <span className="sr-only">작업</span>
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <tbody {...bodyProps}>
                    {isLoading || waiting ? (
                      <TableSkeletonRows columns={5} rows={5} />
                    ) : offline ? (
                      // 오프라인 쪽 이동 대기는 흐림·inert 없이 안내를 보인다(WD-982, useOfflinePaused)
                      <TableEmptyRow colSpan={5} message={offlineListMessage('대시보드')} />
                    ) : isError && !hasVisibleRows(dashboardsData) ? (
                      // 목록 조회 실패 — 0건 안내로 오해되지 않게 실패 안내를 보인다. 보이는 행이 있는 재조회 실패는 이 분기를 지나 아래 목록 분기가 그대로 그린다 (WD-978·WD-1422)
                      <TableErrorRow
                        colSpan={5}
                        // 403 은 권한 안내(흐린 톤), 그 밖은 서버 사유 — 권한 문제를 일시 장애처럼 보이지 않게 한다 (WD-978 리뷰 후속)
                        {...listLoadErrorProps(dashboardsError, '대시보드')}
                        action={(retryAction || resetFiltersAction) && (
                          <div className="flex flex-wrap justify-center gap-x-2 [&>button]:mt-3">
                            {retryAction}
                            {resetFiltersAction}
                          </div>
                        )}
                      />
                    ) : dashboards.length > 0 ? (
                      dashboards.map((dashboard) => (
                        <TableRow
                          key={dashboard.id}
                          className="cursor-pointer hover:bg-muted/50 transition-colors group row-hover"
                          // 행 클릭은 글자 선택·Shift 는 무시, Ctrl/Cmd/가운데는 새 탭 — 판정은 row-click.ts(WD-1290)
                          {...rowClickProps(`/analytics/dashboards/${dashboard.id}`, navigate)}
                        >
                          <TableCell className="font-medium">
                            <div className="flex items-center gap-2">
                              <LayoutDashboard className="h-4 w-4 shrink-0 text-muted-foreground" />
                              {/* min-w-0: flex 아이템 기본값(min-width:auto)이 truncate 축소를 막는 문제 방지 */}
                              <div className="min-w-0">
                                <div className="flex items-center gap-1.5">
                                  {/* WD-877 리뷰 후속: 작업 열이 32px 버튼 3개로 넓어져(120px) 768 폭에서 긴 이름+공유 배지 행이 표를 14px 넘겼다 —
                                      lg 미만에서는 이름 상한을 288px(18rem)로 줄여 표가 컨테이너 안에 들어오게 한다 */}
                                  {/* WD-933: 행 클릭만으로는 키보드 경로가 없어(남이 공유한 대시보드는 편집 버튼도 없다) 이름을 상세 링크로 둔다. title·말줄임은 TruncatedLink 가 한다 */}
                                  <TruncatedLink
                                    to={`/analytics/dashboards/${dashboard.id}`}
                                    value={dashboard.name}
                                    className="block max-w-[18rem] lg:max-w-xs"
                                  />
                                  {dashboard.isShared && (
                                    <Badge variant="secondary" className="text-xs gap-1 py-0">
                                      <Share2 className="h-2.5 w-2.5" />
                                      공유
                                    </Badge>
                                  )}
                                </div>
                                {dashboard.description && (
                                  // 설명은 truncate 로 잘리므로 title 로 전체 내용을 마우스 호버 시 보여 준다(WD-945)
                                  <p
                                    className="text-xs text-muted-foreground truncate max-w-xs mt-0.5"
                                    title={dashboard.description}
                                  >
                                    {dashboard.description}
                                  </p>
                                )}
                                <p className="text-xs text-muted-foreground mt-0.5">
                                  {dashboard.createdByName}
                                </p>
                              </div>
                            </div>
                          </TableCell>
                          <TableCell>
                            <span className="text-sm text-muted-foreground tabular-nums">
                              {dashboard.widgetCount}개
                            </span>
                          </TableCell>
                          <TableCell>
                            {dashboard.autoRefreshSeconds ? (
                              <Badge variant="outline" className="text-xs gap-1">
                                <RefreshCw className="h-2.5 w-2.5" />
                                {dashboard.autoRefreshSeconds}초
                              </Badge>
                            ) : (
                              <span className="text-xs text-muted-foreground">수동</span>
                            )}
                          </TableCell>
                          <TableCell>
                            <span
                              className="text-sm text-muted-foreground"
                              title={formatDateShort(dashboard.updatedAt)}
                            >
                              {formatRelativeTime(dashboard.updatedAt)}
                            </span>
                          </TableCell>
                          <TableCell>
                            {/* 행 작업 버튼 — 마우스를 올리거나 키보드 포커스가 안에 들어오면 보인다(WD-412).
                                WD-877: 28px(h-7 w-7)였던 버튼을 icon-sm(32px)으로 키워 최소 히트 영역을 맞춘다 */}
                            {isOwner(dashboard.createdBy) && (
                              <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
                                <Button
                                  variant="ghost"
                                  size="icon-sm"
                                  title="편집"
                                  // WD-1647: 행마다 같은 「편집」·「설정」이면 스크린리더가 행을 구분할 수 없어 항목 이름을 넣는다(아래 설정 버튼도 같다)
                                  aria-label={`${dashboard.name} 편집`}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    navigate(`/analytics/dashboards/${dashboard.id}`);
                                  }}
                                >
                                  <Pencil className="size-3.5" />
                                </Button>
                                <Button
                                  variant="ghost"
                                  size="icon-sm"
                                  title="설정"
                                  aria-label={`${dashboard.name} 설정`}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setEditDashboard(dashboard);
                                  }}
                                >
                                  <Settings className="size-3.5" />
                                </Button>
                                <DeleteConfirmDialog
                                  entityName="대시보드"
                                  itemName={dashboard.name}
                                  onConfirm={() => handleDelete(dashboard.id, dashboard.name)}
                                  trigger={
                                    <Button
                                      variant="ghost"
                                      size="icon-sm"
                                      // WD-1537: DeleteConfirmDialog trigger 요소에 title을 달아야 호버 툴팁이 뜬다
                                      title="삭제"
                                      // WD-1639: 행마다 같은 「삭제」면 스크린리더가 행을 구분할 수 없어 항목 이름을 넣는다
                                      aria-label={`${dashboard.name} 삭제`}
                                      onClick={(e) => e.stopPropagation()}
                                    >
                                      <Trash2 className="size-3.5" />
                                    </Button>
                                  }
                                />
                              </div>
                            )}
                          </TableCell>
                        </TableRow>
                      ))
                    ) : (
                      <TableEmptyRow
                        colSpan={5}
                        // WD-1236: 「공유됨」 탭이 비었을 때 「대시보드가 없습니다.」 만 보이면 내 대시보드가 없는 것으로 오해되므로 탭 맥락을 문구에 담는다.
                        message={sharedOnly ? '공유된 대시보드가 없습니다.' : '대시보드가 없습니다.'}
                        resetFocusRef={searchInputRef}
                        searchKeyword={search || undefined}
                        onResetSearch={search ? () => { setSearch(''); setPage(0); } : undefined}
                        // WD-1236: 「공유됨」 0건은 어떻게 하면 채워지는지 한 줄 안내를 더한다. 검색 0건에서는 붙이지 않는다.
                        // WD-1242: 안내는 description 으로 넘겨 빈 상태 문구와 같은 라이브 리전 안에서 함께 낭독하고, 버튼은 리전 밖에 둔다.
                        // WD-1584: 검색어 없는 0건(첫 사용 빈 상태)은 아이콘·굵은 제목·설명·버튼 4요소로 보인다.
                        //   탭 맥락의 아이콘·설명은 위 emptyState 가 정한다(내 대시보드 LayoutDashboard·시작 안내, 공유됨 Share2·공유 안내).
                        //   검색 0건은 공용 컴포넌트가 icon 을 무시하고 SearchX 하나만 그리며, 설명도 붙이지 않는다.
                        icon={emptyState.icon}
                        description={search ? undefined : emptyState.description}
                        emptyAction={search ? undefined : createDashboardButton}
                      />
                    )}
                  </tbody>
                </Table>
              </div>

              <SimplePagination
                page={page}
                totalPages={totalPages}
                onPageChange={setPage}
                totalElements={totalElements}
                pageSize={size}
              />
            </>
          )}
        </TabsControlsContent>
      </Tabs>

      <CreateDashboardDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        onCreated={(id) => navigate(`/analytics/dashboards/${id}`)}
      />
      <EditDashboardDialog
        dashboard={editDashboard}
        onClose={() => setEditDashboard(null)}
      />
    </div>
  );
}
