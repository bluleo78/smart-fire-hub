import { zodResolver } from '@hookform/resolvers/zod';
import axios from 'axios';
import { Activity, ArrowLeft, Copy } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useForm, useWatch } from 'react-hook-form';
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';

import { proactiveApi, type ProactiveJob } from '@/api/proactive';
import { ConnectionWaitingNotice } from '@/components/ConnectionWaitingNotice';
import { EditConflictDialog } from '@/components/EditConflictDialog';
import { PageHeading } from '@/components/PageHeading';
import { DetailPageTitle } from '@/components/PageTitleSync';
import { PendingButton } from '@/components/PendingButton';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { DeleteConfirmDialog } from '@/components/ui/delete-confirm-dialog';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { cloneBlockedReason, cloneSuccessMessage, isAwaitingRun, useCanWriteProactive,useCloneProactiveJob, useCreateProactiveJob, useCreateProactiveTemplate, useDeleteProactiveJob, useDeleteProactiveTemplate, useDisableProactiveJob, useExecuteProactiveJob, useFetchLatestProactiveJob, useIsDeletingProactiveJob, useProactiveJob, useProactiveTemplates, useRefreshExecutionsOnNewRun, useUpdateProactiveJob } from '@/hooks/queries/useProactiveMessages';
import { focusFirstEditField, useEditModeFocus } from '@/hooks/useEditModeFocus';
import { useInvalidFlag } from '@/hooks/useInvalidFlag';
import { PERMISSIONS_OFFLINE_MESSAGE, useOfflinePaused } from '@/hooks/useOnlineStatus';
import { useRemovedItemFocus } from '@/hooks/useRemovedItemFocus';
import { useTabReselect } from '@/hooks/useTabReselect';
import { useUnsavedChangesGuard } from '@/hooks/useUnsavedChangesGuard';
import { applyDuplicateNameError, handleApiError, isDuplicateName, isEditConflict, isForbiddenError, isGoneError, isJobAlreadyRunning, NameRetryExhaustedError } from '@/lib/api-error';
import { createWithNumberedName } from '@/lib/clone-name';
import { isEditableTarget } from '@/lib/editable-target';
import { externalEmailError } from '@/lib/email-recipients';
import { focusFirstInvalidInteger } from '@/lib/focus-invalid-integer';
import { ignoreEnterRepeat } from '@/lib/ignoreEnterRepeat';
import { parseRouteId } from '@/lib/route-id';
import { resolveTabParam } from '@/lib/tab-param';
import { cn } from '@/lib/utils';
import { createProactiveJobSchema, hasAnomalyRangeError, numberedGoalTemplateName, type ProactiveJobFormValues, proactiveJobSchema } from '@/lib/validations/proactive-job';

import { buildDefaultValues } from './buildDefaultValues';
import type { EmailDraft } from './components/EmailTagInput';
import { JobExecutionStatusLine, type JobExecutionView } from './components/JobExecutionStatusLine';
import { OwnerIneligibleBadge } from './components/OwnerIneligibleBadge';
import { ProactiveReadForbiddenNotice } from './components/ProactiveReadForbiddenNotice';
import { ProactiveWriteNotice } from './components/ProactiveWriteNotice';
import { notifyActionFailure, notifyJobAlreadyRunning } from './job-action-toast';
import { focusSelectedTab, isAtJob, JOB_TABS, jobPath, jobTabUrl, moveStrandedTabFocus, NEW_JOB_TABS, tabInUrl, useOpenJobTab } from './job-tab-nav';
import { navLocationKey } from './nav-location';
import JobExecutionsTab from './tabs/JobExecutionsTab';
import JobMonitoringTab from './tabs/JobMonitoringTab';
import JobOverviewTab from './tabs/JobOverviewTab';

/** ReportBuilderWidget 저장 버튼으로부터 전달된 프리필 데이터 타입 */
interface ReportPrefillState {
  name?: string;
  prompt?: string;
}

/** 「지금 실행」 뒤 새 실행을 기다리는 상한 — 앞선 실행들에 밀려 대기열에서 몇 분 기다릴 수 있어 넉넉히 둔다(WD-2009) */
const AWAIT_RUN_LIMIT_MS = 10 * 60_000;

/** 새 작업 화면의 이동 state — 프리필에 더해, 탭 전환이 지금 초안을 이어 가도록 초안의 키를 싣는다(WD-1942) */
interface NewJobState extends ReportPrefillState {
  draftKey?: string;
}

/** 폼 밖의 칸(AI 챗 등)에 글을 쓰는 중인가 — 늦게 옮기는 초점이 쓰던 자리를 빼앗지 않게 먼저 본다(WD-1936) */
function isTypingOutside(region: HTMLElement | null): boolean {
  const active = document.activeElement;
  return isEditableTarget(active) && !region?.contains(active);
}

export default function ProactiveJobDetailPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const location = useLocation();
  // 토스트 버튼의 이동 — 지금 화면의 이탈 확인을 거친다 (WD-1799)
  const openJobTab = useOpenJobTab();
  const [searchParams, setSearchParams] = useSearchParams();
  const isNew = !id || id === 'new';
  // 공백(`%20`)·`0` 은 `Number()` 가 0 이라 `Number.isFinite` 를 통과해 이름 `-` 인 유령 상세와
  // 실행·삭제 버튼이 보였다(WD-568). parseRouteId 로 숫자만·양의 정수만 받고, 그 밖은 null(없는 id)로 다룬다.
  const parsedId = isNew ? 0 : parseRouteId(id);
  // id가 'abc'처럼 숫자로 변환 불가능한 경우 — Number()가 NaN을 반환하면
  // useProactiveJob의 enabled:!!id가 항상 false가 되어 쿼리 자체가 실행되지 않고
  // isLoading/isError가 영구히 false로 남아 유령 상세 화면이 렌더링된다 (#545).
  // 이런 경우를 별도 플래그로 구분해 아래 에러 뷰 조건에 합류시킨다.
  const isInvalidId = !isNew && parsedId == null;
  const jobId = parsedId ?? 0;

  // ReportBuilderWidget 저장 버튼에서 전달된 프리필 데이터 (이슈 #213)
  const prefill = isNew ? (location.state as NewJobState | null) : null;

  // 새 작업엔 「실행 이력」 탭이 없으므로 허용 목록을 isNew 로 정한다 — 그 밖의 값은 「개요」로 보정 (WD-871)
  const validTabs = isNew ? NEW_JOB_TABS : JOB_TABS;
  const activeTab = resolveTabParam(searchParams.get('tab'), validTabs, 'overview');

  // 「지금 실행」 뒤 기다리는 실행 (WD-2009) — 실행 API 는 실행 id 를 주지 않아, 요청 직전의 마지막 실행 id(afterId)를
  // 기억해 그보다 새 실행이 올 때까지 「새 실행」으로 보인다. 작업 id 와 함께 들어 다른 작업 화면에 섞이지 않게 한다.
  const [awaitedRun, setAwaitedRun] = useState<{ jobId: number; afterId: number | null } | null>(null);
  const awaitRunAfter = awaitedRun?.jobId === jobId ? awaitedRun.afterId : undefined;
  const { data: job, isLoading, isError, error, refetch: refetchJob } = useProactiveJob(jobId, { awaitRunAfter });
  const awaitingRun = job !== undefined && isAwaitingRun(job, awaitRunAfter);
  // 새 실행이 보이면 실행 이력 탭의 표도 다시 읽는다 (WD-2009)
  useRefreshExecutionsOnNewRun(jobId, job && (job.lastExecution?.id ?? null));
  // 실행 행이 끝내 만들어지지 않으면(대기 중 서버 재시작 등) 「새 실행」이 영영 남는다 — 상한이 지나면 마지막 실행으로 돌아간다.
  // 이때 상태 줄을 새로 시작한다(giveUpCount 가 key) — 그대로 두면 이전 실행의 끝남을 방금 끝난 것처럼 안내한다
  const [giveUpCount, setGiveUpCount] = useState(0);
  useEffect(() => {
    if (!awaitingRun) return;
    const timer = setTimeout(() => {
      setAwaitedRun(null);
      setGiveUpCount((count) => count + 1);
    }, AWAIT_RUN_LIMIT_MS);
    return () => clearTimeout(timer);
  }, [awaitingRun, awaitedRun]);
  const {
    data: templatesData,
    isPaused: isTemplatesPaused,
    isError: isTemplatesError,
    error: templatesError,
    isFetching: isTemplatesFetching,
    refetch: refetchTemplates,
  } = useProactiveTemplates();
  // 기본값 없이 받아 「목록 없음」과 「빈 목록」을 구분한다 — 오프라인으로 멈춘 채 데이터가 없으면 양식 고르기가
  // 「기본」 하나뿐인 것이 진짜 없는 것처럼 보이므로 JobOverviewTab 이 비활성 + 연결 대기 안내를 그린다 (WD-1198)
  const templates = templatesData ?? [];
  const templatesPaused = useOfflinePaused({ data: templatesData, isPaused: isTemplatesPaused });
  // 목록을 한 번도 받지 못한 채 실패했을 때만 고르기에 실패 안내·「다시 시도」를 넘긴다 (WD-1321 리뷰 후속)
  // 데이터 없는 쿼리는 재조회 때 status 가 pending(error=null)으로 돌아가 isError 가 풀린다. 그대로면 「다시 시도」를 누르는 순간
  // 실패 줄과 버튼이 사라지고 고르기가 「기본」만 든 채 다시 켜진다 — 마지막으로 본 오류를 들고 재조회 중에도 실패 줄을 유지한다
  // (ReportTemplatesTab 의 WD-1250 lastError 와 같은 렌더 중 파생 패턴)
  const [lastTemplatesError, setLastTemplatesError] = useState<unknown>(null);
  if (isTemplatesError && templatesData === undefined && templatesError !== lastTemplatesError) {
    setLastTemplatesError(templatesError);
  }
  if (templatesData !== undefined && lastTemplatesError !== null) setLastTemplatesError(null);
  const templatesLoadError = templatesData === undefined && (isTemplatesError || lastTemplatesError !== null)
    ? {
        error: isTemplatesError ? templatesError : lastTemplatesError,
        retrying: isTemplatesFetching,
        onRetry: () => { void refetchTemplates(); },
      }
    : null;
  // 생성·수정·삭제·복제·지금 실행은 서버가 proactive:write 로 막는다 — 권한이 없으면 폼을 다 채운 뒤에야 403 을 받던
  // 진입점을 숨기고 조회 전용으로 보인다(WD-133). 최종 판정은 서버이고 여기는 노출 결정용이다.
  const { canWrite, isLoading: isPermissionsLoading, isOfflinePaused: isPermissionsOfflinePaused } = useCanWriteProactive();

  // 이동 state 의 편집 시작 표시 — 복제 직후(WD-996)와 목록·상세의 막힌 복제 토스트 「편집」(WD-1026·WD-1779)이 넘긴다
  const startEditingState = (location.state as { startEditing?: boolean } | null)?.startEditing === true;
  // 지우는 중인 작업은 고쳐도 저장할 수 없어 편집을 열지 않는다 — 다른 작업의 편집은 그대로 (WD-1848).
  // 화면을 떠났다 다시 열어도 잠기도록 mutation 캐시에서 읽는다 (WD-1895)
  const isDeletingJob = useIsDeletingProactiveJob(jobId);
  const opensEditing = startEditingState && !isDeletingJob;
  // 목록에서 「편집」 안내로 처음 들어올 때(새로 마운트)도 startEditing 이면 편집 모드로 시작한다 —
  // 라우트 정체 변경 재설정(아래)은 이미 마운트된 페이지의 id→id 이동에서만 돌기 때문이다 (WD-1026)
  const [isEditing, setIsEditing] = useState(isNew || opensEditing);
  // 「편집」으로 편집 폼이 열리면 첫 칸으로, 「취소」·「저장」 뒤에는 「편집」 버튼으로 포커스를 옮긴다(WD-415)
  // 실행 이력 탭에는 고칠 칸이 없다 — 「더 보기」 대신 선택된 탭에 둬 화살표 키로 편집할 탭에 갈 수 있게 한다(WD-1942)
  const tabListRef = useRef<HTMLDivElement>(null);
  const { editButtonRef, editRegionRef } = useEditModeFocus(isEditing, () => focusSelectedTab(tabListRef.current));
  // 늦게 온 응답 처리가 읽는 지금의 편집 여부 — 요청 때 만든 콜백은 누를 때의 isEditing=false 를 들고 있다 (WD-1848)
  const isEditingRef = useRef(isEditing);
  useLayoutEffect(() => {
    isEditingRef.current = isEditing;
  }, [isEditing]);

  // 「직접 입력」 칸에 사용자가 넣은 값(WD-962) — 기존 작업의 개요 탭은 다른 탭으로 가면 언마운트되므로 페이지가 들고 있다.
  // 읽기 전용으로 돌아가면(저장·취소) 지운다 — 다시 편집할 때 저장된 주기대로 보이게.
  const [customCronValue, setCustomCronValue] = useState<string | null>(null);
  if (customCronValue !== null && !isEditing) setCustomCronValue(null);

  // 치던 외부 이메일(WD-1926) — 형식이 틀렸거나 이미 있는 주소는 폼에 들어가지 않으므로, 위와 같은 이유로 페이지가 든다.
  const [emailDraft, setEmailDraft] = useState<EmailDraft>(null);
  if (emailDraft !== null && !isEditing) setEmailDraft(null);
  // 저장·만들기를 기다리는 동안 편집 탭을 잠근다 — 그사이 쓴 값은 성공 순간 말없이 사라진다(WD-1936).
  // mutation 의 isPending 을 쓰지 않는 까닭: 양식 저장과 작업 만들기 사이에 잠금이 풀리고, 다른 작업·왕복해 돌아온 폼까지 잠근다.
  const [isFormLocked, setIsFormLocked] = useState(false);
  // 모니터링 탭의 커스텀 메트릭 창이 열려 있는가 — 뒤로 가기 판정(keepsEditsAcrossTabs)이 읽는다(WD-1926)
  const [customMetricOpen, setCustomMetricOpen] = useState(false);
  // 저장을 기다리는 사이 연 창이 다음 「편집」 때 저절로 다시 열리지 않게 한다
  if (customMetricOpen && !isEditing) setCustomMetricOpen(false);

  // 사용자 상호작용 후 변경 여부 추적 (이슈 #59)
  // - 초기 로드(values 동기화)는 변경으로 간주하지 않기 위해 명시적으로 markDirty()를 호출
  // - 작업명/프롬프트/템플릿/트리거/주기/타임존/채널/이상 탐지 설정 등 편집 모드 입력 시 dirty=true
  const [isDirty, setIsDirty] = useState(false);
  const markDirty = useCallback(() => setIsDirty(true), []);
  // 모니터링 탭의 숫자 칸(쿨다운·폴링 주기)이 표기 오류인 채인가 — 마지막 올바른 값이 말없이 저장되지 않게 저장을 막는다 (WD-906 후속)
  const [integerInvalid, handleIntegerValidity] = useInvalidFlag();

  // 이탈 확인 다이얼로그 상태 — 뒤로가기/취소 클릭 시 dirty면 오픈 (이슈 #59)
  const [leaveDialogOpen, setLeaveDialogOpen] = useState(false);
  // 이탈 다이얼로그 확인 후 실행할 동작 — 'back'(목록 이동) 또는 'cancel-edit'(편집 취소)
  const [leaveAction, setLeaveAction] = useState<'back' | 'cancel-edit'>('back');

  // 폼 기본값의 원천 — 조회 재조회로 job 이 바뀌면 여기에 먼저 반영된다.
  // 편집 중·미저장인 동안에는 재조회 결과로 폼을 다시 채우지 않는다: 저장 성공이 목록·상세를 재조회하면
  // RHF `values` 재동기화가 지금 다시 채운 내용을 서버 값으로 덮어 지운다 — 저장 요청이 도는 동안 다른
  // 화면을 거쳐 같은 작업으로 돌아와 다시 쓴 내용이 늦은 응답으로 사라지는 경로(WD-1042 완료 기준 1).
  // 편집이 끝나면(저장 성공·취소) 다시 조회 값에 맞추고, 한 번도 채워 본 적 없는 job(첫 로드)은 막지 않는다.
  // 값 시드만 막고 기준 버전은 서버 값을 따라가면, 폼은 옛 값인데 기준만 앞으로 가 편집 중 다른 곳에서 저장된
  // 변경이 409 없이 내 저장으로 덮어써진다(WD-364 낙관적 잠금 무력화) — 그래서 기준도 함께 막는다(baseJob).
  const [seedSource, setSeedSource] = useState(job);
  const holdFormSeed = isEditing && isDirty && !isNew && !!seedSource;
  useEffect(() => {
    if (!holdFormSeed) setSeedSource(job);
  }, [job, holdFormSeed]);

  // 저장 기준이 되는 job — 시드를 멈춘 동안(편집·미저장)에는 멈춘 시점의 조회 결과를 그대로 쓰고,
  // 그 밖에는 최신 조회 값을 쓴다. 기준 버전(baseUpdatedAt)과 주기 비교(cronUnchanged)가 이 값을 따르므로,
  // 시드와 기준이 어긋나지 않는다. 기준은 저장 성공 응답으로도 앞으로 밀지 않는다 — 왕복 재편집으로 늦은 응답이
  // 가드에 걸려 isDirty 를 못 풀면 폼은 늘 첫 저장 이전 내용이라, 그 위 재저장은 서버(첫 저장 반영)와 버전이
  // 달라야 409 로 막힌다. 버전만 앞당기면 재저장이 첫 저장 내용을 충돌 없이 되돌린다(WD-1042 반려 3).
  // 멈춘 동안 다른 곳이 서버 값을 바꾸면 내 저장은 기준 버전이 달라 409 EDIT_CONFLICT 로 충돌 창으로 간다(WD-1042 반려).
  const baseJob = holdFormSeed ? seedSource : job;

  // prefill이 있으면 기본값에 리포트 제목/질문을 덮어씌워 폼을 미리 채운다 (이슈 #213)
  // 기본값도 baseJob 을 쓴다 — 멈춰 있지 않을 때는 seedSource(이펙트라 한 렌더 늦다) 대신 지금 job 을 바로 쓰므로
  // 첫 로드·/jobs/new 로 가는 프레임에 옛 내용이 한 프레임 비치지 않는다. 멈춰 있을 때는 둘이 같다(WD-1042 반려 후속).
  const defaultValues = buildDefaultValues(baseJob);
  if (prefill && isNew) {
    if (prefill.name) defaultValues.name = prefill.name;
    if (prefill.prompt) defaultValues.prompt = prefill.prompt;
  }

  // 수정이면 저장된 트리거·주기를 기준으로 「안 건드린 주기는 필수 아님」 규칙을 적용한다(WD-995). 작업이 로드되면 resolver 도 바뀐다.
  // 기준은 폼 시드·주기 비교(cronUnchanged)와 같은 baseJob 이다 — 편집 중 재조회로 job 이 바뀌면 멈춘 폼과 어긋나,
  // 남이 바꾼 주기 덕분에 내 빈 주기가 필수로 뒤바뀌어 저장이 막힌다(WD-1109).
  const jobLoaded = !!job;
  const jobTriggerType = baseJob?.triggerType;
  const jobCron = baseJob?.cronExpression;
  const resolverSchema = useMemo(
    () =>
      isNew || !jobLoaded
        ? proactiveJobSchema
        : createProactiveJobSchema({ triggerType: jobTriggerType, cronExpression: jobCron }),
    [isNew, jobLoaded, jobTriggerType, jobCron],
  );
  const form = useForm<ProactiveJobFormValues>({
    resolver: zodResolver(resolverSchema),
    values: defaultValues,
  });

  // 이상 탐지 숫자 칸이 하한보다 작으면 스키마가 저장을 막는다 — 칸이 안 보이는 탭에서도 이유를 알리려고 값을 지켜본다(WD-2097)
  const anomalyValues = useWatch({ control: form.control, name: 'config.anomaly' });
  const anomalyRangeInvalid = hasAnomalyRangeError(anomalyValues);

  // 만들기는 아래 submitJob 에서 mutateAsync 로 기다려 결과를 처리한다 — mutate(...) 의 onSuccess/onError 는 화면이
  // 언마운트되면 실행되지 않지만 mutateAsync 의 promise 는 마운트와 무관하게 끝나, 이탈 뒤 늦게 온 성공·실패도 같은 처리가 돈다(WD-1109 반려 3, WD-1153).
  const createMutation = useCreateProactiveJob({ silentError: true }); // 이 화면은 토스트·칸 오류를 직접 처리하므로 기본 토스트를 끈다(WD-1156)
  // 목표 기반 작업은 섹션 구성을 리포트 양식으로 먼저 저장한 뒤 연결한다(WD-297). 작업 생성이 실패하면 방금 만든 양식을 지운다.
  const createTemplateMutation = useCreateProactiveTemplate();
  const deleteTemplateMutation = useDeleteProactiveTemplate();
  // 양식 저장을 기다리는 동안 isSaving 이 버튼에 반영되기 전 두 번째 클릭으로 양식·작업이 두 번 만들어지지 않게 막는다(#49 와 같은 이유).
  const isCreatingRef = useRef(false);
  const updateMutation = useUpdateProactiveJob();
  // 마지막 저장이 편집 충돌로 거부됐는가 — 참이면 EditConflictDialog 를 띄운다(WD-364)
  const [editConflict, setEditConflict] = useState(false);
  // 충돌 창을 닫으면 늦게 온 조회 결과를 버려야 하므로 창 열림을 넘긴다(WD-1740)
  const fetchLatestJob = useFetchLatestProactiveJob(editConflict);

  // 상세 ↔ 새 작업은 같은 라우트 요소라 이동해도 컴포넌트가 재사용돼 상태가 남는다 — 상세→뒤로→/jobs/new 에 「만들기」 없이
  // 읽기 모드로 남고, 새 작업 폼에서 앞으로 가면 편집·변경 사항 표시가 남는다. 라우트 정체(새 작업의 초안 키 또는 id)가 바뀐 렌더에서 화면 상태를 다시 잡는다.
  // id→id(복제 뒤 뒤로 가기 등)도 같은 이유로 포함한다. 복제 직후만 편집 모드여야 하므로 이동 state 의 startEditing 으로 구분한다.
  // key 로 페이지를 재마운트하지 않는 이유: 만들기 뒤 new→id 이동의 WD-415 「편집」 포커스(useEditModeFocus)를 지키기 위해서다 (WD-996)
  // 새 작업에 머문 채 다시 들어온 것도 새 초안이다 — 프리필이 앞과 같아도 이동마다 다른 location.key 로 가려 화면 상태·폼을
  // 새로 시작한다. 탭 전환은 handleTabChange 가 지금 키를 state 로 이어 주므로 초안이 남는다(WD-1942)
  const draftKey = prefill?.draftKey ?? location.key;
  const routeKey = isNew ? `new:${draftKey}` : id;
  const [prevRouteKey, setPrevRouteKey] = useState(routeKey);
  const deleteMutation = useDeleteProactiveJob();
  // 이동 카운터 — 라우트가 바뀔 때마다 1 증가한다. 문자열(routeKey) 비교는 요청 중 A → /jobs/new → A 되돌아오기처럼
  // 같은 경로로 돌아오면 값이 다시 같아 가드가 무력화되지만, 카운터는 되돌아와도 계속 커져 시작 시점 값과 반드시 어긋난다 (WD-1042)
  const navSeqRef = useRef(0);
  // 라우트 정체가 이번 렌더에서 바뀌었는가 — 아래 파생 상태 재설정의 조건. 카운터(ref)는 렌더에서 건드리지 않는다.
  const routeChanged = prevRouteKey !== routeKey;
  if (routeChanged) {
    setPrevRouteKey(routeKey);
    setIsEditing(isNew || opensEditing);
    setIsDirty(false);
    setEditConflict(false);
    setLeaveDialogOpen(false);
    setCustomCronValue(null);
    setEmailDraft(null);
    setCustomMetricOpen(false);
    setIsFormLocked(false);
  }
  // 상세의 토스트 「편집」은 같은 작업에 머문 채(라우트 그대로) startEditing 을 넘기기도 하므로 위 다시 잡기와 따로 켠다.
  // 편집 모드만 켠다 — 이미 쓰던 폼 값과 미저장 표시는 그대로 둔다. state 가 새로 온 렌더에서만 켠다:
  // state 를 지우는 이동(transition)이 커밋되기 전에 「취소」를 누르면 값이 남아 있는 동안 편집이 다시 켜진다 (WD-1779)
  const [prevStartEditing, setPrevStartEditing] = useState(startEditingState);
  if (prevStartEditing !== startEditingState) {
    setPrevStartEditing(startEditingState);
    if (opensEditing) setIsEditing(true);
  }
  // 카운터 증가는 커밋 직후(useLayoutEffect)로 옮긴다 — 렌더 중 ref 쓰기는 버려진 렌더(뒤에 다시 그려지지 않을 렌더)에서도
  // 값이 올라가, 화면은 그대로인데 「멈춘 이동」으로 읽혀 저장 성공 뒤에도 편집 모드·미저장 표시가 남았다(WD-1109).
  // 의존 값은 routeChanged 가 아니라 routeKey 자체다 — routeChanged 는 위 렌더 중 setPrevRouteKey 재설정 때문에
  // 두 번째 렌더(실제 커밋되는 렌더)에선 항상 false 로 남아, [routeChanged] 로 두면 effect 가 한 번도 안 돌아
  // 카운터 축이 죽는다(왕복 가드 회귀로 확인됨). routeKey 는 두 렌더에서 같은 새 값이라 커밋의 의존 비교에 걸려
  // 라우트가 바뀔 때마다 한 번씩 오르고, 마운트 때 1 오른 것은 모든 판정이 시작 시점 값과 상대 비교라 무방하다.
  // 늦게 온 응답은 여전히 카운터 축 가드에 걸린다(WD-1042 두 축 구조 유지).
  useLayoutEffect(() => {
    navSeqRef.current += 1;
  }, [routeKey]);
  // 새 초안이면 폼을 직접 비운다 — values 동기화는 기본값이 앞과 같으면(같은 리포트를 다시 「저장」) 돌지 않아
  // 고친 값이 남는다(WD-1942). 기본값은 탭 전환 같은 다른 렌더에서도 새 객체라, 키가 바뀐 때만 한 번 되돌린다.
  const seededKeyRef = useRef(routeKey);
  useLayoutEffect(() => {
    if (seededKeyRef.current === routeKey) return;
    seededKeyRef.current = routeKey;
    if (isNew) form.reset(defaultValues);
  }, [routeKey, isNew, form, defaultValues]);
  // 화면이 사라질 때도 떠남으로 센다 — 같은 경로로 돌아와도 옛 요청의 판정이 「떠남」으로 읽히게 한다(WD-1153).
  // 라우트 이동 증가와 같은 useLayoutEffect 로 두어 언마운트 커밋 즉시 반영한다.
  useLayoutEffect(() => {
    const seqRef = navSeqRef; // react-hooks/exhaustive-deps 가 정리 함수의 ref.current 읽기를 경고하므로 별칭 유지
    return () => {
      seqRef.current += 1;
    };
  }, []);
  /**
   * 요청을 시작한 시점(카운터·위치)과 지금을 비교해 그 사이 화면이 바뀌었는지 한 곳에서 판정한다.
   *
   * 카운터만 비교하면 같은 작업으로 왕복하는 동안 늦게 온 응답이 지금 화면을 덮고, 위치만 비교하면
   * 왕복 뒤 값이 다시 같아 가드가 무력화된다 — 두 축이 함께여야 가드가 선다(WD-996, WD-1042).
   * 위치 축은 경로(navLocationKey) 로만 비교한다 — 쿼리·해시(탭 전환)는 이 페이지 안의 일이라 떠남이 아니다(WD-1109 반려 1).
   */
  const movedAway = (seq: number, locationKey: string) =>
    navSeqRef.current !== seq || navLocationKey() !== locationKey;
  // 요청을 시작한 방문일 때만 잠금을 푼다(WD-1936). movedAway 와 달리 경로는 보지 않는다 — 주소만 바뀌고 화면이 아직 이 폼이면 풀어야 한다.
  const unlockForm = (seq: number) => {
    if (navSeqRef.current === seq) setIsFormLocked(false);
  };
  // 편집 시작 state(startEditing)는 복제 직후(WD-996)와 막힌 복제 토스트 「편집」(WD-1026·WD-1779)에서 오며,
  // 새로 마운트될 때도 같은 화면에 머문 채로도 올 수 있다. 어느 쪽이든 한 번만 쓴다 — 기록에 남으면
  // 저장·취소 뒤 뒤로→앞으로 갈 때 다시 편집 모드로 열린다.
  // 같은 경로로 replace 하므로 라우트 정체(routeKey)가 바뀌지 않아 위 다시 잡기는 돌지 않는다.
  // 편집 폼이 그려진 뒤 첫 칸으로 포커스를 한 번 옮겨야 하는지 — 처음부터 편집 모드로 마운트되거나 토스트 버튼에서 들어오면
  // useEditModeFocus(WD-415)가 건너뛰어 포커스가 body 로 떨어지므로 직접 옮긴다 (WD-1026)
  const pendingEditFocusRef = useRef(false);
  const hasJob = !!job;
  useEffect(() => {
    if (startEditingState) {
      pendingEditFocusRef.current = true;
      navigate(
        { pathname: location.pathname, search: location.search, hash: location.hash },
        { replace: true, state: null },
      );
    }
  }, [startEditingState, navigate, location.pathname, location.search, location.hash]);
  // 폼(개요 탭·불러온 작업·편집 모드)이 실제로 그려진 뒤에 한 번만 첫 편집 칸으로 포커스한다 — 로딩 중이면 다음 렌더에 다시 시도
  useEffect(() => {
    // 편집이 끝났으면 못 옮긴 요청을 버린다 — 저장이 성공해 읽기 모드가 된 뒤, 다음 편집에서 뒤늦게 초점을 빼앗지 않게(WD-1936)
    if (!isEditing) pendingEditFocusRef.current = false;
    if (!pendingEditFocusRef.current) return;
    // 저장을 기다리며 잠긴(inert) 칸은 초점을 받지 못한다 — 옮긴 것으로 치지 않고 풀린 뒤에 옮긴다(WD-1936)
    if (isFormLocked) return;
    if (!isEditing || isNew || !hasJob || isLoading || activeTab !== 'overview') return;
    // 탭 내용이 막 마운트된 같은 커밋에서는 칸이 아직 포커스를 받지 못하므로(숨김 상태) 다음 프레임에 옮긴다.
    // 아직 못 옮겼으면 플래그를 남겨 다음 렌더에 다시 시도한다.
    const frame = requestAnimationFrame(() => {
      // 잠김이 풀리기를 기다리는 사이 폼 밖의 칸(AI 챗 등)에 글을 쓰기 시작했으면 빼앗지 않고 요청을 버린다(WD-1936)
      if (isTypingOutside(editRegionRef.current)) {
        pendingEditFocusRef.current = false;
        return;
      }
      if (focusFirstEditField(editRegionRef.current)) pendingEditFocusRef.current = false;
    });
    return () => cancelAnimationFrame(frame);
    // 작업 객체 대신 유무만 본다 — 재조회로 객체가 바뀔 때마다 예약한 프레임을 취소·재예약하지 않게
    // startEditingState 도 본다 — 이미 개요에서 편집 중이면 다른 값이 안 바뀌어도 토스트 「편집」의 포커스 요청에 다시 돌아야 한다.
    // state 를 지우는 렌더에서 예약이 취소돼도 플래그가 남아 다시 예약한다 (WD-1779)
  }, [isEditing, isFormLocked, isNew, hasJob, isLoading, activeTab, editRegionRef, startEditingState]);
  // 충돌 창의 「다시 불러오기」 진행 중 — 저장 중과 함께 창의 버튼을 막는다
  const [isReloading, setIsReloading] = useState(false);
  /**
   * 저장의 기준 버전(WD-364 낙관적 잠금) — 서버 값과 다르면 409 EDIT_CONFLICT. 서버 문자열 그대로 보낸다(Date 로 바꾸면 마이크로초가 잘린다).
   *
   * 기준은 위 `baseJob` 을 따른다 — 시드를 멈춘 동안(미저장 편집 중)에는 그 시점의 조회 결과로 고정되고,
   * 그 밖에는 최신 조회 값을 쓴다. 폼 내용(시드)과 기준이 한 쌍이어야, 편집 중 다른 곳에서 저장된 뒤 재조회가
   * 와도 내 저장이 409 없이 그 변경을 덮어쓰지 않는다(WD-1042 반려 — WD-364 무력화).
   *
   * 편집 중 재조회가 와도 기준이 따라가지 않는 대신, 그 사이 서버 값이 바뀌면 저장이 409 로 막혀 충돌 창으로
   * 간다. 그때 「다시 불러오기」는 최신 값으로 시드를 다시 받고, 「내 변경으로 덮어쓰기」는 기준을 빼고 보낸다.
   * 기준이 앞으로 가는 것은 저장 응답이 아니라 재조회뿐이다 — useUpdateProactiveJob 이 성공 응답의 updatedAt 을
   * 캐시에 먼저 반영하고, 그 성공이 isDirty 를 풀어 시드가 최신 조회 값을 다시 따르게 하기 때문이다(WD-364 재조회 전 재저장 대비).
   * 왕복 재편집으로 그 성공의 가드 판정이 걸려 isDirty 를 못 풀면(시드·기준은 멈춘 채로) 재저장은 첫 저장 이전
   * 버전을 든다 — 왕복 후 폼은 늘 첫 저장 이전 내용이라 그 재저장의 409 는 맞는 충돌이고, 충돌 창의
   * 「다시 불러오기」로 첫 저장 내용을 다시 받아 쓴다. 기준을 응답으로 밀면 재저장이 첫 저장을 충돌 없이
   * 되돌려 버린다(WD-1042 반려 3).
   *
   * 다른 편집 화면과 달리 편집 시작 시점에 무조건 고정하지 않는 이유: 폼이 없는 상태(초기 로드)나 미저장 상태에서는
   * 서버 값이 곧 기준이다 — 그렇게 두지 않으면 내 「끄기」나 폴링 뒤 저장이 자기 변경과 충돌한다.
   */
  const baseUpdatedAt = baseJob?.updatedAt ?? null;
  const disableMutation = useDisableProactiveJob();
  const executeMutation = useExecuteProactiveJob({ readBaseline: true });
  const cloneMutation = useCloneProactiveJob();
  const headingRef = useRef<HTMLHeadingElement>(null);

  // 「끄기」는 성공하면 버튼이 사라져 초점이 body 로 떨어진다 — 그때 작업 제목으로 옮긴다 (WD-1979).
  // 옆에 남는 「삭제」로 보내지 않는 것은 이어 누른 Enter 가 삭제 확인을 열지 않게 하기 위해서다
  const disableButtonFocus = useRemovedItemFocus({ selector: '[data-job-disable]', fallbackFocusRef: headingRef, preventScroll: true });

  // 토스트 버튼이나 브라우저 뒤로 가기로 탭이 바뀌면 포커스가 옛 탭에 남는다 (WD-1779).
  // 주소가 이미 다음 탭으로 갔으면(화살표 키를 빠르게 누름) 곧 다시 그려지므로 앞선 포커스를 되돌리지 않게 넘긴다.
  useEffect(() => {
    if (tabInUrl(validTabs) === activeTab) moveStrandedTabFocus(tabListRef.current);
  }, [activeTab, validTabs]);

  // 새 작업은 탭을 바꿔도 이동 state(리포트 프리필)와 초안 키를 이어 넘긴다 — 버리면 새 초안으로 읽혀 폼 전체가 되돌아간다.
  // 기존 작업은 startEditing state 가 따라가면 안 돼 넘기지 않는다(WD-1942)
  const handleTabChange = (tab: string) => setSearchParams({ tab }, isNew ? { state: { ...prefill, draftKey } } : undefined);
  // 이름 중복 409 를 이름 칸 오류로 붙인다. 이름 칸은 개요 탭에 있어 다른 탭에서 저장하면 오류가 보이지 않으므로
  // 개요 탭으로 옮기고 이름 칸에 초점을 준다(WD-1942). 처리했으면 true
  const pendingNameFocusRef = useRef(false);
  // 못 옮긴 요청이 다른 작업·새 초안이나 편집이 끝난 뒤까지 남아 초점을 빼앗지 않게 버린다
  useLayoutEffect(() => {
    pendingNameFocusRef.current = false;
  }, [routeKey, isEditing]);
  const showDuplicateName = (err: unknown) => {
    if (!applyDuplicateNameError(form.setError, err)) return false;
    if (tabInUrl(validTabs) !== 'overview') {
      pendingNameFocusRef.current = true;
      handleTabChange('overview');
    }
    return true;
  };
  useEffect(() => {
    // 숨은 탭·잠긴(inert) 칸은 초점을 받지 못한다 — 개요 탭이 보이고 잠금이 풀린 뒤에 옮긴다
    if (!pendingNameFocusRef.current || activeTab !== 'overview' || isFormLocked) return;
    const frame = requestAnimationFrame(() => {
      pendingNameFocusRef.current = false;
      // 기다리는 사이 폼 밖의 칸(AI 챗 등)에 글을 쓰기 시작했으면 빼앗지 않는다(위 편집 시작 초점과 같은 규칙, WD-1936)
      if (isTypingOutside(editRegionRef.current)) return;
      document.getElementById('job-name')?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [activeTab, isFormLocked, editRegionRef]);
  // 전환이 끝나기 전에 원래 탭을 다시 눌러도 마지막 누름이 이기게 한다(WD-1823)
  const { selectTab, onListKeyDown, tabReselectProps } = useTabReselect(handleTabChange, () => tabInUrl(validTabs));

  // 사이드바 메뉴 클릭(SPA 내부 네비게이션) · 브라우저 뒤로/앞으로 · 탭 닫기·새로고침 가드 (이슈 #640)
  // - 페이지 내 명시적 "뒤로가기"/"취소" 버튼은 아래 handleBackClick/handleCancelEdit이 별도로 처리한다
  //   (leaveAction으로 back/cancel-edit을 구분해야 하므로 이 공용 훅으로 대체할 수 없음)
  // - 이슈 #59에서 커버하던 beforeunload도 이 훅이 함께 처리하므로 페이지 자체의 중복 리스너는 제거한다
  // 탭만 바뀌는 뒤로·앞으로 가기는 묻지 않는다(WD-1926) — 폼·미저장 표시를 페이지가 들고 있어 탭이 바뀌어도 편집이 남는다.
  // 다만 커스텀 메트릭 창이 열려 있으면 묻는다 — 탭만 바뀌고 창이 다른 탭 위에 남는다. 창에 치던 값은 폼의 미저장으로 잡히지
  // 않으므로 창이 열린 것만으로도 가드를 켠다.
  // 외부 이메일처럼 blur 때에야 폼에 넣는 칸은 뒤로·앞으로 가기가 blur 를 내지 않아 폼에 빠진 채 저장될 수 있다.
  // 그래서 이동 전에 직접 blur 해 탭 클릭과 같게 한다. 탭 버튼(초점 이동이 깨진다)과 편집 영역 밖의 칸은 건드리지 않는다.
  const keepsEditsAcrossTabs = () => {
    if (customMetricOpen) return true;
    const active = document.activeElement;
    if (active instanceof HTMLInputElement && editRegionRef.current?.contains(active)) active.blur();
    return false;
  };
  // 새 작업은 탭만 바꿔도 잃는 것은 없지만 그대로 묻는다. 같은 주소로 다시 들어오면(AI 챗의 이동 위젯 등) 새 초안이 시작되므로
  // 이동 state 가 없어도 묻는다(WD-1942).
  const { dialog: unsavedChangesDialog } = useUnsavedChangesGuard(isDirty || customMetricOpen, {
    interceptSamePathSearch: isNew ? undefined : keepsEditsAcrossTabs,
    interceptSamePath: isNew,
    // 「이탈」해도 같은 작업의 탭만 바뀌면 페이지가 남으므로, 창을 닫아 다른 탭 위에 남지 않게 한다
    onLeave: () => setCustomMetricOpen(false),
  });

  // 뒤로가기 버튼 클릭 핸들러 — dirty면 다이얼로그 표시, 아니면 즉시 이동 (이슈 #59)
  const handleBackClick = () => {
    if (isDirty) {
      setLeaveAction('back');
      setLeaveDialogOpen(true);
    } else {
      navigate('/ai-insights/jobs');
    }
  };

  // 편집 취소 본 동작 — 폼 초기화 후 읽기 모드로 복귀 (이슈 #59)
  const performCancelEdit = useCallback(() => {
    if (job) {
      form.reset(buildDefaultValues(job));
    }
    setIsEditing(false);
    setIsDirty(false);
  }, [form, job]);

  // 취소 버튼 클릭 — dirty면 다이얼로그 표시, 아니면 즉시 취소 (이슈 #59)
  const handleCancelEdit = () => {
    if (isDirty) {
      setLeaveAction('cancel-edit');
      setLeaveDialogOpen(true);
    } else {
      performCancelEdit();
    }
  };

  // 다이얼로그에서 '이탈' 클릭 — leaveAction에 따라 분기 (이슈 #59)
  const handleLeaveConfirm = () => {
    setLeaveDialogOpen(false);
    setIsDirty(false);
    if (leaveAction === 'back') {
      navigate('/ai-insights/jobs');
    } else {
      performCancelEdit();
    }
  };


  /**
   * 칸에 남은 외부 이메일을 저장 직전에 폼에 넣고 칸을 비운다 — 넣지 못한 주소가 남으면 true 를 돌려준다(WD-1934).
   * 보통은 버튼을 누를 때의 blur 가 넣지만, 겹치던 태그·등록 사용자를 빼서 올바르게 된 주소는 칸에 포커스가 없어 blur 가 나지 않는다.
   * 등록 사용자와의 중복은 칸이 이미 판정했다(남아 있으면 error). 놓친 것은 서버가 발송할 때 한 번만 보낸다.
   */
  const commitEmailDraft = () => {
    const typed = emailDraft?.value.trim();
    if (!typed) return false;
    const channels = form.getValues('config.channels') ?? [];
    const emailChannel = channels.find((c) => c.type === 'EMAIL');
    if (emailDraft?.error || !emailChannel || externalEmailError(typed, emailChannel.recipientEmails, [])) return true;
    form.setValue(
      'config.channels',
      channels.map((c) => (c === emailChannel ? { ...c, recipientEmails: [...c.recipientEmails, typed] } : c)),
    );
    setEmailDraft(null);
    return false;
  };

  // handleSubmit 을 렌더 중이 아니라 클릭 때 부른다 — 콜백이 isCreatingRef 를 읽기 때문이다(react-hooks/refs).
  /**
   * force: 기준 버전을 보내지 않아 서버가 비교하지 않는다 — 편집 충돌 뒤 「내 변경으로 덮어쓰기」(WD-364)
   * unacceptedEmail: 외부 이메일 칸에 넣지 못한 주소가 남았다 — 보내지 않고 알린다(WD-1934)
   */
  const sendJob = (force: boolean, unacceptedEmail: boolean, e?: React.BaseSyntheticEvent) => form.handleSubmit(async (values) => {
    // 숫자 칸 오류가 보이는 채로는 저장하지 않는다 (버튼 외 경로 — 충돌 창의 「내 변경으로 덮어쓰기」 — 방어).
    // 말없이 끝나지 않게 이유를 알리고 오류 칸으로 초점을 옮긴다.
    if (integerInvalid) {
      toast.error('모니터링 탭의 숫자 칸 오류를 고친 뒤 저장하세요.', { id: 'job-integer-invalid' });
      focusFirstInvalidInteger();
      return;
    }
    // 받지 못한 외부 이메일은 폼 값에 없어 저장하면 말없이 빠진다 — 칸에 남아 있으면 보내지 않고 알린다 (WD-1934).
    // 버튼 조건(emailInvalid)과 달리 오류가 아직 없는 치던 주소도 본다 —
    // blur 없이 들어오는 길(충돌 창의 「내 변경으로 덮어쓰기」 등)에서도 치던 주소를 잃지 않게.
    // 공백만 있는 칸은 잃을 주소가 없으므로 막지 않는다 (WD-1934).
    if (unacceptedEmail) {
      toast.error('개요 탭의 외부 이메일 칸에 남은 주소를 고치거나 지운 뒤 저장하세요.', { id: 'job-email-invalid' });
      return;
    }
    // 수정에서 저장값 그대로인 주기는 보내지 않는다 — 서버는 생략(null)이면 저장값을 그대로 둔다(WD-995).
    // 스키마가 이미 trim 한 값과 저장 원값을 그대로 비교하므로, 앞뒤 공백만 붙은 옛 주기는 잘린 값이 나가 정리된다.
    // 서버는 공백만 다른 값을 변경으로 보지 않아 감사에도 남지 않는다.
    // 충돌 뒤 덮어쓰기(force)는 늘 보낸다 — baseJob 은 미저장 편집 중에는 편집 기준 시점의 캐시라, 다른 탭이 주기·트리거를
    // 바꿨으면 빼고 보낼 때 사용자가 못 본 주기가 남거나 주기 없는 정기 트리거로 400 이 난다(WD-995 리뷰).
    // 화면에 보이는 그대로 덮어쓴다.
    // 비교 대상도 baseJob 이다 — 폼(시드)은 멈춘 시점의 주기를 들고 있으니, 서버 값과 비교하면 안 건드린 주기가
    // 바뀐 것으로 잘못 잡혀 남의 주기를 내 값으로 되돌린다(WD-1042 반려 — 기준 버전과 같은 쌍이어야 한다).
    const cronUnchanged = !force && !isNew && !!baseJob && (values.cronExpression ?? '') === (baseJob.cronExpression ?? '');
    const payload = {
      name: values.name,
      prompt: values.prompt,
      templateId: values.templateId ?? null,
      ...(cronUnchanged ? {} : { cronExpression: values.cronExpression ?? '' }),
      timezone: values.timezone,
      triggerType: values.triggerType,
      config: values.config,
    };

    if (isNew) {
      if (isCreatingRef.current) return;
      isCreatingRef.current = true;
      // 만들기 요청 시작 시점의 이동 카운터 — 늦게 온 성공은 이동을, 실패는 지금 폼의 칸 오류를 막는다.
      // 양식 저장(await) 앞에서 잡는다 — 그 대기 동안 화면이 바뀌어도 가드 창이 이미 시작돼 요청 전체가 가드에 들어가기 때문이다.
      // 콜백은 숫자만 클로저로 받고 비교 대상은 매번 navSeqRef.current 를 새로 읽는다(WD-1042)
      const startSeq = navSeqRef.current;
      // 카운터는 커밋이 끝나야 늘어나는데 react-router 의 갱신은 startTransition 안에 있어 그 사이 창이 남는다 —
      // window.location 은 history 를 건드리는 순간 바뀌므로 카운터와 함께 봐야 그 창까지 덮는다.
      // 비교 값은 경로만 — 탭 전환(?tab)은 떠남이 아니므로 세지 않는다(WD-1042 반려 재검, WD-1109 반려 1)
      const startPath = navLocationKey();
      setIsFormLocked(true);
      // 목표 기반 구성이 있으면 먼저 「<작업 이름> 양식」으로 저장해 그 양식을 작업에 연결한다(WD-297, 사람 결정 A안).
      let goalTemplateId: number | null = null;
      if (values.generatedSections?.length) {
        try {
          // 양식 이름은 작업 이름에서 파생된 것이라 사용자가 정한 적이 없다 — 작업을 지워도 양식은 남아 같은 작업 이름을 다시 쓰면 겹친다(WD-824).
          // 409 DUPLICATE_NAME 이면 「<작업> 양식 (2)」 … 로 번호를 올려 다시 저장하고, 그 밖의 오류는 아래 catch 로 넘긴다.
          const sections = values.generatedSections;
          const template = await createWithNumberedName(
            (attempt) => numberedGoalTemplateName(values.name, attempt),
            (templateName) =>
              createTemplateMutation.mutateAsync({
                name: templateName,
                description: `목표 기반 작업 「${values.name}」의 질문으로 만든 양식`,
                sections,
              }),
            {
              // 첫 409 뒤 양식 이름을 한 번 읽어 이미 쓰인 번호를 건너뛴다(WD-837) — 읽기 실패는 순차 재시도로 이어진다
              loadExistingNames: proactiveApi.getAllTemplateNames,
              // 안내의 양식 이름은 엔진이 넘기는 1회차 저장 이름(200자 자르기 반영)을 그대로 쓴다
              // 소진은 사용자가 정한 이름이 아니라 아래 catch 의 토스트(handleApiError)로 할 일을 안내한다 — 이름 칸 오류로 보내지 않는다
              onExhausted: (firstName) =>
                new NameRetryExhaustedError(
                  `자동 양식 이름을 정하지 못했습니다. 쓰지 않는 「${firstName}」 양식을 지우거나 작업 이름을 바꾼 뒤 다시 저장하세요.`,
                ),
            },
          );
          goalTemplateId = template.id;
        } catch (err) {
          isCreatingRef.current = false;
          unlockForm(startSeq);
          handleApiError(err, '리포트 양식 저장에 실패해 작업을 만들지 않았습니다.');
          return;
        }
      }
      // mutateAsync 의 promise 는 화면이 언마운트돼도 끝까지 이어져 이탈 뒤 도착한 결과도 아래에서 처리된다(WD-1153).
      // 성공 처리는 try 밖에 둔다 — 이동 같은 후속 처리의 예외를 이미 서버에서 만든 작업의 생성 실패로 오인하지 않기 위해서다.
      let created: ProactiveJob;
      try {
        created = await createMutation.mutateAsync(goalTemplateId == null ? payload : { ...payload, templateId: goalTemplateId });
      } catch (err) {
        unlockForm(startSeq);
        // 서버가 거절한 경우에만 작업 없이 남는 양식을 지운다(삭제 실패는 사용자 오류 안내가 먼저라 조용히 넘긴다).
        // 응답 없는 실패(시간 초과·연결 끊김)는 서버가 작업을 이미 만들었을 수 있어 지우지 않는다 — 지우면 그 작업의 양식이 끊긴다(ON DELETE SET NULL).
        if (goalTemplateId != null && axios.isAxiosError(err) && err.response) deleteTemplateMutation.mutate(goalTemplateId);
        // 이동 뒤에도 서버 사유(400·403)를 잃지 않는다 — 칸 오류는 이미 다른 화면이라 붙이지 않고 토스트만 남긴다(WD-1109)
        if (movedAway(startSeq, startPath)) {
          // 이름 중복은 서버 문구(「이미 있는 … 다른 이름을 입력하세요」)가 이미 떠난 칸을 가리키는 말이라 맥락이 없다 —
          // 보낸 이름을 넣어 어떤 작업이 안 만들어졌는지 알려 준다(WD-1153)
          if (isDuplicateName(err)) {
            toast.error(`「${payload.name}」 작업을 만들지 못했습니다 — 같은 이름의 작업이 이미 있습니다.`);
          } else {
            handleApiError(err, '작업 생성에 실패했습니다.');
          }
          return;
        }
        // 이름 중복 409(WD-824)는 서버 문구를 이름 칸 오류로 붙이고 토스트는 생략한다
        if (showDuplicateName(err)) return;
        handleApiError(err, '작업 생성에 실패했습니다.');
        return;
      } finally {
        // 만드는 일 한 번의 끝에서 중복 클릭 가드만 푼다
        isCreatingRef.current = false;
      }
      // 요청 중 다른 화면(예: 작업 상세)으로 옮겨 갔으면 새 작업 상세로 끌고 가지 않는다 (WD-1042)
      if (movedAway(startSeq, startPath)) {
        // 상세로 이동하지 않는 길에서만 푼다 — 이동하면 라우트가 바뀌며 풀리고, 이동이 그려지기 전에 폼이 다시 열리지 않는다(WD-1936)
        unlockForm(startSeq);
        // 떠난 화면에서는 어떤 작업이 만들어졌는지 서버가 돌려준 이름으로 알린다 — 알림은 글로벌이라 화면을 덮지 않는다(WD-1153)
        toast.success(`「${created.name}」 작업이 생성되었습니다.`);
        return;
      }
      toast.success('작업이 생성되었습니다.');
      // 저장 성공 → dirty 해제 후 신규 작업 상세로 이동 (이슈 #59)
      setIsDirty(false);
      setIsEditing(false);
      navigate(jobPath(created.id));
    } else {
      // 「기본 (선택 안 함)」을 고르면 templateId 가 null 이 되는데, 서버는 null 을 "바꾸지 않음"으로 받는다.
      // 해제 의도를 clearTemplate 로 함께 보내야 옛 템플릿이 남지 않는다 (WD-136).
      // 충돌 창이 저장 끝까지 잠기게 하는 Promise 는 바깥의 submitJob 감싸기가 돌려준다(WD-678).
      // 저장 요청 중 다른 작업·새 작업으로 옮겨 가면 늦게 온 응답이 새 화면의 편집 상태를 덮지 않게, 요청 시작 시점의
      // 이동 카운터를 기억한다 — 같은 작업으로 왕복해도 카운터는 계속 커져 가드가 풀리지 않는다 (WD-996, WD-1042).
      // 카운터는 커밋이 끝나야 늘어나고 react-router 의 갱신은 startTransition 안이라 그 사이 창이 남기에,
      // history 를 건드리는 순간 바뀌는 window.location 을 카운터와 함께 비교한다 — 값은 경로만(WD-1042 반려 재검,
      // WD-1109 반려 1 — 탭 전환은 떠남이 아니다)
      const savedSeq = navSeqRef.current;
      const savedPath = navLocationKey();
      setIsFormLocked(true);
      try {
        await updateMutation.mutateAsync({
          id: jobId,
          data: {
            ...payload,
            clearTemplate: payload.templateId == null,
            // 편집 기준 버전(WD-364) — 그 사이 다른 곳에서 저장됐으면 서버가 409 EDIT_CONFLICT 로 거부한다
            ...(force ? {} : { expectedUpdatedAt: baseUpdatedAt }),
          },
        });
      } catch (err) {
        // 그 사이 화면을 옮겼으면 충돌 창·칸 오류를 새 화면에 띄우지 않고 실패만 알린다 (WD-996, WD-1042)
        if (movedAway(savedSeq, savedPath)) {
          handleApiError(err, '작업 저장에 실패했습니다.');
          return;
        }
        // 편집 충돌은 토스트 대신 안내 창으로 — 사용자가 다시 불러올지 덮어쓸지 고른다(WD-364)
        if (isEditConflict(err)) {
          // 기다리는 동안 머리글의 뒤로 가기로 연 이탈 확인 창이 충돌 창과 겹치지 않게 닫는다(WD-1936)
          setLeaveDialogOpen(false);
          setEditConflict(true);
          return;
        }
        if (showDuplicateName(err)) return;
        handleApiError(err, '작업 저장에 실패했습니다.');
        return;
      } finally {
        unlockForm(savedSeq);
      }
      // 성공 처리는 try 밖에 둔다 — 토스트·가드 판정 같은 후속 처리의 예외를 이미 서버에 저장된 작업의 실패로 오인하지 않기 위해서다.
      // 알림은 글로벌이라 화면을 덮지 않는다 — 가드 판정과 무관하게 띄운다
      toast.success('작업이 저장되었습니다.');
      // 시드 기준 버전은 여기서 앞으로 밀지 않는다 — 왕복 재편집으로 아래 가드에 걸려 isDirty 를 못 풀면
      // 폼은 늘 첫 저장 이전 내용이라, 그 위 재저장은 서버(첫 저장 반영)와 버전이 달라야 409 로 막힌다.
      // 버전만 내 응답으로 밀면 재저장이 첫 저장 내용을 충돌 없이 되돌려 버린다(WD-1042 반려 3).
      // 정상 경로(가드가 풀린 저장)의 전진은 성공이 isDirty 를 풀어 시드가 최신 조회 값을 다시 따를 때 이뤄진다.
      // 그 사이 화면을 옮겼으면 새 화면의 충돌 창·편집 상태를 바꾸지 않는다 (WD-996, WD-1042)
      if (movedAway(savedSeq, savedPath)) return;
      // 저장 성공 → 충돌 창 닫고 dirty 해제 후 읽기 모드로 복귀 (이슈 #59)
      setEditConflict(false);
      // 기다리는 동안 머리글의 뒤로 가기로 연 이탈 확인 창도 닫는다 — 저장돼 잃을 변경이 없다(WD-1936)
      setLeaveDialogOpen(false);
      setIsDirty(false);
      setIsEditing(false);
    }
  })(e)
    // 이 콜백(제출 핸들러 전체)이 던져도 호출처에 처리되지 않은 rejection 이 남지 않게 막는다(WD-1156, 편집 분기와 같은 방식).
    // 오류는 각 분기의 try/catch 가 이미 잡으므로 여기까지 오는 것은 성공 후속(토스트·navigate) 예외다 —
    // 기록 없이 삼키지 않도록 콘솔에 남긴다(리뷰 후속 지적 2), 메시지는 콜백 전체를 가리키게 넓힌다.
    .catch((err) => console.error('스마트 작업 저장 처리 실패:', err));
  // 칸에 남은 외부 이메일을 폼 검증보다 먼저 넣어야 이번 저장 값에 실린다
  const submitJob = (force: boolean) => (e?: React.BaseSyntheticEvent) => sendJob(force, commitEmailDraft(), e);
  const handleSave = submitJob(false);

  /**
   * 편집 충돌의 「다시 불러오기」(WD-364) — 최신 작업을 서버에서 새로 받아 폼을 그것으로 바꾸고 내 변경을 버린다.
   * 캐시 갱신만으로는 폼 필드가 같을 때 폼이 다시 채워지지 않아(내 변경이 남는다) 직접 reset 한다. 편집 모드는 유지한다.
   */
  const handleReloadLatest = async () => {
    if (!jobId) return;
    setIsReloading(true);
    const requestedSeq = navSeqRef.current;
    // 위치 축도 경로만 — 「다시 불러오기」는 이 페이지 안의 일이라 탭이 바뀌어도 결과를 반영한다(WD-1109 반려 1)
    const requestedPath = navLocationKey();
    try {
      const latest = await fetchLatestJob(jobId);
      // 그사이 충돌 창이 닫혔다(WD-1740)
      if (!latest) return;
      // 요청 중 다른 작업·새 작업으로 옮겨 갔다면 도착한 응답으로 폼을 덮지 않는다 (WD-996, WD-1042)
      if (movedAway(requestedSeq, requestedPath)) return;
      form.reset(buildDefaultValues(latest));
      // 내 변경을 버렸으니 「직접 입력」 선택도 버린다 — 최신 값이 내가 친 값과 같아도 저장된 주기대로 보인다(WD-962)
      setCustomCronValue(null);
      setEmailDraft(null);
      setIsDirty(false);
      setEditConflict(false);
    } catch (err) {
      handleApiError(err, '최신 내용을 불러오지 못했습니다.');
      // 직접 조회는 상세 쿼리를 오류 상태로 만들지 않아 404/403 이면 상세를 다시 읽는다. 기다려서 충돌 창을 잠가 둬 덮어쓰기를 막는다(WD-1740)
      if (isGoneError(err)) await refetchJob();
    } finally {
      setIsReloading(false);
    }
  };

  // 아래 넷(삭제·끄기·실행·복제)은 화면을 떠난 뒤에도 결과를 알려야 해 mutate 의 콜백(언마운트되면 불리지 않는다)이 아니라
  // mutateAsync 를 기다린다 (WD-1895)
  // 어느 화면에 있는지는 응답이 온 순간의 주소로 정한다 — 다시 마운트된 화면에서도 옛 처리기가 이동을 맡는다 (WD-1895)
  const handleDelete = async () => {
    if (!job) return;
    // try 에는 요청만 둔다 — 성공 뒤 알림·이동의 예외가 삭제 실패로 읽히지 않게 (WD-1895)
    try {
      await deleteMutation.mutateAsync(jobId);
    } catch (err) {
      notifyActionFailure(err, job.name, '작업 삭제에 실패했습니다.', !isAtJob(jobId));
      return;
    }
    // 다른 화면에 있으면 끌고 가지 않는다 — 거기서 쓰던 값이 사라진다. 복제의 movedAway 를 쓰지 않는 것은
    // 왕복해 돌아온 경우도 「떠남」이 돼 지워진 작업 화면에 남기 때문이다 (WD-1848)
    if (!isAtJob(jobId)) {
      toast.success(`「${job.name}」 작업이 삭제되었습니다.`);
      return;
    }
    toast.success('작업이 삭제되었습니다.');
    navigate('/ai-insights/jobs');
  };

  // 끄기 — 쓰기 권한이 없는 작성자도 쓸 수 있는 끄기 전용 API (WD-192). 켜기는 편집(쓰기 권한)으로만 한다.
  const handleDisable = async () => {
    if (!job) return;
    try {
      await disableMutation.mutateAsync(jobId);
    } catch (err) {
      notifyActionFailure(err, job.name, '작업을 끄지 못했습니다.', !isAtJob(jobId));
      return;
    }
    toast.success(isAtJob(jobId) ? '작업이 비활성화되었습니다.' : `「${job.name}」 작업이 비활성화되었습니다.`);
  };

  const handleExecute = async () => {
    if (!job) return;
    // 「결과 보기」·「실행 이력」 공통
    const openExecutions = () => openJobTab(job.id, 'executions');
    let started;
    try {
      started = await executeMutation.mutateAsync(jobId);
    } catch (err) {
      // 이미 실행 중(409)은 목록 화면과 같은 안내로 알린다 (WD-368, WD-1904)
      if (isJobAlreadyRunning(err)) {
        notifyJobAlreadyRunning(err, job.name, !isAtJob(jobId), openExecutions);
        return;
      }
      notifyActionFailure(err, job.name, '실행에 실패했습니다.', !isAtJob(jobId));
      return;
    }
    // 줄을 바로 「새 실행」으로 옮긴다 — 실패(409 등) 경로에서는 이 상태가 바뀌지 않아 이전 실행 줄이 그대로다(WD-1550, WD-2009)
    setAwaitedRun({ jobId: job.id, afterId: started.previousExecutionId });
    // 떠났어도 그대로 알린다 — 문구에 이미 작업 이름이 있다 (WD-1895)
    toast.success(`"${job.name}" 실행이 시작되었습니다.`, {
      action: { label: '결과 보기', onClick: openExecutions },
    });
  };

  const handleClone = async () => {
    if (!job) return;
    // 주기 없는 작업은 서버가 400 으로 거절하므로 요청 전에 이유를 알리고, 「편집」으로 원본 개요를 편집 상태로 연다(WD-1026)
    const blockedReason = cloneBlockedReason(job);
    if (blockedReason) {
      const sourceId = job.id;
      toast.error(blockedReason, {
        // 같은 id 로 다시 누르면 같은 토스트를 갱신해 겹겹이 쌓이지 않게 한다
        id: `clone-blocked-${sourceId}`,
        action: {
          label: '편집',
          // 토스트는 탭·작업·화면이 바뀐 뒤에도(옛 화면이 사라진 뒤에도) 눌리므로 화면 상태를 직접 바꾸지 않는다 (WD-1779)
          onClick: () => openJobTab(sourceId, 'overview', { startEditing: true }),
        },
      });
      return;
    }
    const startSeq = navSeqRef.current;
    const startPath = navLocationKey();
    let created;
    try {
      created = await cloneMutation.mutateAsync(job);
    } catch (err) {
      notifyActionFailure(err, job.name, '작업 복제에 실패했습니다.', !isAtJob(jobId));
      return;
    }
    toast.success(cloneSuccessMessage(created.name));
    // 기다리는 동안 화면을 옮겼거나 편집을 시작했으면 끌고 가지 않는다 — 확인 없이 쓰던 값이 사라진다 (WD-1848)
    if (movedAway(startSeq, startPath) || isEditingRef.current) return;
    // 편집 모드 시작은 이동 state 로 넘긴다 — 라우트가 바뀐 렌더의 다시 잡기가 setIsEditing 을 덮어쓰기 때문 (WD-996)
    navigate(jobTabUrl(created.id, 'overview'), { state: { startEditing: true } });
  };

  // 저장 진행 표시는 화면 종류로 나눈다 — 버튼 라벨(isNew ? '만들기' : '저장')과 같은 축이다 (WD-1042 검토 반려 1·3)
  // · 수정 화면(isNew 아님): updateMutation 이 끝날 때까지 라우트와 상관없이 잠긴다. 저장 시작 카운터와 같을 때만
  //   잠그면 A 저장 중 A → /jobs/new → A 되돌아오기나 B 이동에서 잠금이 풀려 두 번째 PUT 이 나가
  //   내 저장끼리 409 충돌 창을 냈다 — 고치기 전엔 잠겨 있던 것이라 회귀다(반려 1·2).
  // · 새 작업 화면(isNew): 만들기(create)·양식 저장(createTemplate)이 pending 인 동안에만 잠긴다. 작업 상세에서 편집을
  //   시작해도 남의 만들기 진행으로 「저장 중...」에 잠기지 않게 하는 거울 결함 방지다(반려 3).
  const isSaving = isNew
    ? createMutation.isPending || createTemplateMutation.isPending
    : updateMutation.isPending;
  // 더블클릭 중복 실행 방지용 ref — disabled 상태 전파 지연 대응 (#49)
  const isExecutingRef = useRef(false);

  const handleExecuteSafe = () => {
    if (isExecutingRef.current) return;
    isExecutingRef.current = true;
    void handleExecute();
    setTimeout(() => { isExecutingRef.current = false; }, 1000);
  };

  // 새 작업 화면은 권한을 알기 전까지 폼을 그리지 않는다 — 조회 전용 사용자에게 폼이 잠깐 비쳤다 사라지지 않게 한다.
  // 권한 조회가 오프라인으로 멈춘 새 작업 화면은 골격이 끝나지 않으므로 연결 대기 안내를 보인다(WD-1234) — 연결되면 자동 재조회로 풀린다.
  if (isNew && isPermissionsLoading && isPermissionsOfflinePaused) {
    return (
      <div className="space-y-6">
        <div className="flex items-center gap-3">
          <Button variant="ghost" size="icon" onClick={() => navigate('/ai-insights/jobs')} aria-label="목록으로">
            <ArrowLeft className="h-4 w-4" />
          </Button>
          <PageHeading>새 스마트 작업</PageHeading>
        </div>
        <ConnectionWaitingNotice message={PERMISSIONS_OFFLINE_MESSAGE} data-testid="job-permission-offline" />
      </div>
    );
  }

  if ((!isNew && isLoading) || (isNew && isPermissionsLoading)) {
    return (
      <div className="space-y-6">
        <div className="h-8 w-64 bg-muted animate-pulse rounded" />
        <div className="h-96 bg-muted animate-pulse rounded" />
      </div>
    );
  }

  // 조회 권한이 없으면(403) 「작업을 찾을 수 없습니다」는 거짓 안내다 — 작업은 있는데 볼 권한이 없을 뿐이다 (WD-137).
  // 아래 not-found 분기보다 먼저 보고, 편집·삭제 버튼과 쓰기 안내 없이 권한 안내만 보인다.
  if (!isNew && isError && isForbiddenError(error)) {
    return (
      <div className="space-y-6">
        <div className="flex items-center gap-3">
          <Button variant="ghost" size="icon" onClick={() => navigate('/ai-insights/jobs')} aria-label="목록으로">
            <ArrowLeft className="h-4 w-4" />
          </Button>
          <PageHeading>스마트 작업</PageHeading>
        </div>
        <ProactiveReadForbiddenNotice subject="스마트 작업" testId="job-forbidden" />
      </div>
    );
  }

  // 존재하지 않는 작업 ID 접근 시 에러 상태 처리 (#47)
  // NaN 등 비숫자 ID는 쿼리가 아예 실행되지 않아 isError가 true가 되지 않으므로
  // isInvalidId를 함께 확인한다 (#545)
  if (!isNew && (isError || isInvalidId)) {
    return (
      <div className="space-y-6">
        <div className="flex items-center gap-3">
          <Button variant="ghost" size="icon" onClick={() => navigate('/ai-insights/jobs')} aria-label="목록으로">
            <ArrowLeft className="h-4 w-4" />
          </Button>
          <PageHeading>작업을 찾을 수 없습니다</PageHeading>
        </div>
        <p className="text-muted-foreground text-sm">요청하신 작업이 존재하지 않거나 삭제되었습니다.</p>
        <Button variant="outline" size="sm" onClick={() => navigate('/ai-insights/jobs')}>
          <ArrowLeft className="h-4 w-4" />
          목록으로 돌아가기
        </Button>
      </div>
    );
  }

  // 쓰기 권한 없이 /ai-insights/jobs/new 로 직접 들어오면 채워도 저장할 수 없는 폼 대신 안내만 보인다(WD-133).
  if (isNew && !canWrite) {
    return (
      <div className="space-y-6">
        <div className="flex items-center gap-3">
          <Button variant="ghost" size="icon" onClick={() => navigate('/ai-insights/jobs')} aria-label="목록으로">
            <ArrowLeft className="h-4 w-4" />
          </Button>
          <PageHeading>새 스마트 작업</PageHeading>
        </div>
        <ProactiveWriteNotice subject="스마트 작업" testId="job-readonly-notice" />
        <Button variant="outline" size="sm" onClick={() => navigate('/ai-insights/jobs')}>
          <ArrowLeft className="h-4 w-4" />
          목록으로 돌아가기
        </Button>
      </div>
    );
  }

  // 외부 이메일 칸에 받지 못한 주소(형식 오류·중복)가 남아 있는가 — 저장·만들기를 막는다 (WD-1934).
  // 치는 중(오류 없음)에는 끄지 않는다: 올바른 주소를 쓰고 바로 누르는 저장은 blur 가 먼저 주소를 폼에 넣는다.
  const emailInvalid = !!emailDraft?.error;
  // 숫자 칸의 표기 오류(WD-906)와 범위 오류(WD-2097)는 같은 안내 하나로 알린다
  const numberInvalid = integerInvalid || anomalyRangeInvalid;
  // 이상 탐지를 끄면 범위 오류 칸이 사라진다 — 그때는 켜야 고칠 수 있다고 알린다(표기 오류 칸은 꺼지면 함께 풀린다)
  const numberHint = !integerInvalid && !anomalyValues?.enabled
    ? '모니터링 탭에서 이상 탐지를 켜고 숫자 칸 오류를 고치세요'
    : '모니터링 탭의 숫자 칸 오류를 고치세요';
  // 버튼이 꺼진 이유로 지금 보이는 안내들의 id — 둘 다 틀리면 둘 다 잇는다 (WD-1934)
  const submitHintIds = [numberInvalid && 'job-integer-invalid-hint', emailInvalid && 'job-email-invalid-hint']
    .filter(Boolean)
    .join(' ');

  // 제출 힌트·버튼 한 벌(submitHints·submitButton) — 헤더(기존 작업 편집)와 신규 폼 하단 바가 같은 선언을 쓴다(WD-1524).
  // 같은 블록을 두 곳에 붙여 그리면 「만들기」가 2개가 되고 id="job-integer-invalid-hint" 가 중복 렌더되어
  // aria-describedby 가 갈라진다 — 선언은 한 번만 하고 렌더는 한 곳에서만 한다.
  // 안내와 버튼을 나눠 두는 이유(WD-1934): 외부 이메일 오류는 blur 순간에 생긴다. 버튼을 누르는 도중(mousedown) 안내가 나타나
  // 버튼이 밀리면 mouseup 이 빗나가 클릭이 사라진다. 그래서 안내는 버튼을 밀지 않는 곳에 둔다 —
  // 헤더(편집)에서는 배치 흐름 밖(헤더 아래 여백에 absolute), 왼쪽 정렬인 하단 바(새 작업)에서는 버튼들 뒤.
  const submitHints = (
    <>
      {/* 폼이 유효하지 않으면(필수 필드 미입력 등) 저장/생성 버튼 비활성화 — #52 */}
      {/* 비활성 버튼은 title 툴팁이 뜨지 않으므로 이유를 버튼 옆에 보이는 문구로 둔다 */}
      {numberInvalid && (
        <span id="job-integer-invalid-hint" role="status" className="text-xs text-destructive">
          {numberHint}
        </span>
      )}
      {emailInvalid && (
        <span id="job-email-invalid-hint" role="status" className="text-xs text-destructive">
          개요 탭의 외부 이메일 칸 오류를 고치세요
        </span>
      )}
    </>
  );
  // isSaving 은 떠났다 돌아온 폼의 중복 저장을 막고, isFormLocked 는 양식 저장과 만들기 사이를 메운다(WD-1936).
  const isSubmitting = isSaving || isFormLocked;
  // 진행 중 잠금은 disabled 가 아니라 pending — 누른 버튼의 포커스를 지킨다(WD-1936)
  const submitButton = (
    <PendingButton
      size="sm"
      onClick={handleSave}
      pending={isSubmitting}
      disabled={!form.formState.isValid || numberInvalid || emailInvalid}
      aria-describedby={submitHintIds || undefined}
    >
      {isSubmitting ? (isNew ? '만드는 중...' : '저장 중...') : isNew ? '만들기' : '저장'}
    </PendingButton>
  );

  // 실행 상태 줄에 넘길 실행 한 줄 계산 (WD-1550, WD-2009)
  //  - 「지금 실행」을 눌렀고 서버 마지막 실행이 기준보다 새롭지 않으면 번호 없는 실행중(「새 실행」),
  //  - 그 밖에는 서버 lastExecution 그대로(새 실행이 오면 번호·상태·링크가 생긴다),
  //  - 둘 다 없으면(실행 전·요청 실패, 실행 이력 없는 작업) 줄 자체를 그리지 않는다.
  const lastRun = job?.lastExecution;
  const executionView: JobExecutionView | undefined =
    job !== undefined && awaitingRun
      ? { id: null, jobId: job.id, status: 'RUNNING', errorMessage: null, deliveredChannels: null }
      : job !== undefined && lastRun
        ? {
            id: lastRun.id,
            jobId: job.id,
            status: lastRun.status,
            errorMessage: lastRun.errorMessage,
            // 발송 채널도 함께 넘긴다 — 카드와 같은 입력으로 「발송 실패」를 판정하기 위해서(WD-1550 자체 리뷰)
            deliveredChannels: lastRun.deliveredChannels ?? null,
          }
        : undefined;

  return (
    <div className="space-y-6">
      {/* 탭 제목에 서버에서 불러온 저장된 이름을 붙인다 (WD-534) */}
      <DetailPageTitle name={job?.name} />
      {/* 헤더 — 좁은 화면에서 제목과 버튼 줄이 한 줄에 다 안 들어가면 버튼 줄이 아래로 내려가고, 버튼끼리도 줄바꿈해
          본문이 옆으로 밀리지 않게 한다(WD-295). */}
      <header className="relative flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <Button
            variant="ghost"
            size="icon"
            onClick={handleBackClick}
            aria-label="목록으로"
          >
            <ArrowLeft className="h-4 w-4" />
          </Button>
          <div className="min-w-0">
            <PageHeading
              ref={headingRef}
              tabIndex={-1}
              className="break-words focus-visible:outline-2 focus-visible:outline-ring"
            >
              {isNew ? '새 스마트 작업' : (job?.name ?? '-')}
            </PageHeading>
            <div className="flex flex-wrap items-center gap-2 mt-1">
              {!isNew && job && (
                <Badge variant={job.enabled ? 'default' : 'secondary'}>
                  {job.enabled ? '활성' : '비활성'}
                </Badge>
              )}
              {/* 「활성」이어도 작성자 자격이 없으면 실행 때마다 건너뛴다 — 정상처럼 보이지 않게 배지로 알린다 (WD-192) */}
              {!isNew && job?.ownerEligible === false && (
                <OwnerIneligibleBadge reason={job.ownerIneligibleReason} variant="badge" />
              )}
              {/* 미저장 변경사항 표시 — #56/#57/#58과 동일 시각 패턴 (이슈 #59) */}
              {isDirty && (
                <span className="text-xs text-muted-foreground flex items-center gap-1">
                  <span className="text-muted-foreground">●</span>
                  미저장 변경사항
                </span>
              )}
            </div>
          </div>
        </div>

        {/* 신규 폼의 제출은 하단 바가 맡는다(WD-1524) — 신규일 때는 이 버튼 줄 자체를 그리지 않아
            의미 없이 빈 div 가 머리글에 남지 않게 한다. */}
        {!isNew && (
          <div className="flex flex-wrap items-center gap-2" {...disableButtonFocus}>
            {/* 복제(POST)·지금 실행·편집(PUT)·삭제(DELETE)는 모두 쓰기 권한이 있을 때만 보인다(WD-133) */}
            {!isEditing && canWrite && (
              <>
                {/* 복제·실행·끄기 요청 중에는 disabled 대신 pending 으로 잠근다 — 누른 버튼의 초점이 body 로 떨어지지 않게 (WD-1979).
                    초점이 남는 만큼, 누르고 있던 Enter 가 응답 뒤 요청을 또 보내지 않게 자동 반복은 버린다 */}
                <PendingButton
                  variant="outline"
                  size="sm"
                  onClick={handleClone}
                  onKeyDown={ignoreEnterRepeat}
                  pending={cloneMutation.isPending}
                  disabled={isDeletingJob}
                >
                  <Copy className="h-3.5 w-3.5" />
                  복제
                </PendingButton>
                <PendingButton
                  variant="outline"
                  size="sm"
                  onClick={handleExecuteSafe}
                  onKeyDown={ignoreEnterRepeat}
                  pending={executeMutation.isPending}
                  disabled={isDeletingJob}
                >
                  지금 실행
                </PendingButton>
                <Button
                  ref={editButtonRef}
                  variant="outline"
                  size="sm"
                  onClick={() => setIsEditing(true)}
                  disabled={isDeletingJob}
                >
                  편집
                </Button>
                {/* 삭제 확인 다이얼로그 (#37) */}
                <DeleteConfirmDialog
                  entityName="스마트 작업"
                  itemName={job?.name ?? ''}
                  onConfirm={handleDelete}
                  trigger={
                    <Button
                      variant="destructive"
                      size="sm"
                      disabled={isDeletingJob}
                    >
                      삭제
                    </Button>
                  }
                />
              </>
            )}
            {/* 쓰기 권한이 없는 작성자에게는 끄기·삭제만 보인다 (WD-192) — 권한을 잃은 뒤에도 자기 작업을 정리할 수 있게.
                서버는 끄기·삭제를 읽기 권한으로 허용하고 편집·켜기·복제·지금 실행은 여전히 쓰기 권한을 요구한다. */}
            {!isEditing && !isPermissionsLoading && !canWrite && job && (
              <>
                {job.enabled && (
                  <PendingButton
                    data-job-disable
                    variant="outline"
                    size="sm"
                    onClick={handleDisable}
                    onKeyDown={ignoreEnterRepeat}
                    pending={disableMutation.isPending}
                    disabled={isDeletingJob}
                  >
                    끄기
                  </PendingButton>
                )}
                <DeleteConfirmDialog
                  entityName="스마트 작업"
                  itemName={job.name}
                  onConfirm={handleDelete}
                  trigger={
                    <Button variant="destructive" size="sm" disabled={isDeletingJob}>
                      삭제
                    </Button>
                  }
                />
              </>
            )}
            {/* 신규 폼의 힌트·제출 버튼은 아래 하단 바에 있다(WD-1524) — 이 자리는 기존 작업 편집 전용 */}
            {isEditing && (
              <>
                <PendingButton variant="outline" size="sm" onClick={handleCancelEdit} pending={isFormLocked}>
                  취소
                </PendingButton>
                {submitButton}
              </>
            )}
          </div>
        )}

        {/* 편집의 저장 막힘 안내(WD-1934) — 버튼 줄에 순서를 바꿔 넣는 것으로는 부족하다: 머리글이 flex-wrap 이라 버튼 줄이
            제목 아래로 내려가면 왼쪽 정렬이 되어 앞의 안내가 버튼을 밀고, 중간 폭에서는 안내의 폭 때문에 줄이 바뀐다.
            흐름 안의 별도 줄은 본문 전체를 밀어 본문 클릭이 빗나간다. 그래서 흐름에서 빼 머리글 아래 여백
            (space-y-6 = 24px)에 그린다 — 안내 하나(16px)는 탭과 겹치지 않는다. 둘이 좁은 폭에서
            두 줄이 되면 아래와 조금 겹치므로, 아래 탭·링크의 클릭을 가로채지 않게 한다(pointer-events-none). */}
        {!isNew && isEditing && (
          <div className="pointer-events-none absolute top-full right-0 mt-0.5 flex max-w-full flex-wrap justify-end gap-x-2 leading-4">
            {submitHints}
          </div>
        )}
      </header>

      {/* 조회만 가능한 사용자에게 버튼이 없는 이유를 알린다 — 권한을 불러오는 중에는 깜빡이지 않게 숨긴다. */}
      {!isPermissionsLoading && !canWrite && (
        <ProactiveWriteNotice subject="스마트 작업" testId="job-readonly-notice" />
      )}

      {/* 실행 상태 줄 — 헤더 아래·탭 위(WD-1550). 신규(isNew)·권한 안내 화면에는 job 이 없어 자연스럽게 안 그린다.
          끝남 안내( role="status" )는 컴포넌트 안에서 한 번만 하므로 이 페이지는 시그니처만 넘긴다. */}
      {/* 작업이 바뀌면 안내 상태를 새로 시작한다 — 앞 작업의 「새 실행」이 다른 작업의 끝난 실행으로 이어지지 않게(WD-2009) */}
      <JobExecutionStatusLine key={`${jobId}-${giveUpCount}`} execution={executionView} />

      {/* 탭 */}
      {/* 편집 폼 영역 — 지금 보이는 탭의 첫 편집 칸으로 포커스를 옮긴다(WD-415) */}
      <Tabs
        ref={(el) => {
          editRegionRef.current = el;
        }}
        value={activeTab}
        onValueChange={selectTab}
      >
        <TabsList ref={tabListRef} onKeyDown={onListKeyDown}>
          {/* 탭을 추가하면 위 NEW_JOB_TABS/JOB_TABS 에도 넣어야 한다 — 빠지면 그 탭으로 가는 링크가 「개요」로 보정된다 */}
          <TabsTrigger value="overview" {...tabReselectProps('overview')}>개요</TabsTrigger>
          <TabsTrigger value="monitoring" {...tabReselectProps('monitoring')}>
            <Activity className="h-3.5 w-3.5" />
            모니터링
          </TabsTrigger>
          {!isNew && <TabsTrigger value="executions" {...tabReselectProps('executions')}>실행 이력</TabsTrigger>}
        </TabsList>

        {/* 저장을 기다리는 동안 편집 칸 잠금(WD-1936). inert: 변형을 쓰지 않는 것은 확인 창의 배경 inert 에도 흐려지기 때문 */}
        {/* 새 작업은 개요 탭을 내리지 않고 숨긴다 — 목표 문구·진행 중인 생성이 탭 전환에 사라지지 않게(WD-1942) */}
        <TabsContent
          value="overview"
          forceMount={isNew || undefined}
          inert={isFormLocked}
          className={cn('data-[state=inactive]:hidden', isFormLocked && 'opacity-50')}
        >
          {/* key: 라우트가 바뀌거나 새 초안이 시작되면 탭 안 상태(생성 모드·목표 문구 등)를 새로 시작한다. 페이지는 재마운트하지 않는다 (WD-996, WD-1942) */}
          <JobOverviewTab
            key={routeKey}
            job={job}
            // 검증 스키마(resolverSchema)와 같은 기준 — 폼 시드와 같은 멈춘 값(WD-1109 반려 2)
            baseJob={baseJob}
            isNew={isNew}
            isEditing={isEditing}
            form={form}
            templates={templates}
            templatesPaused={templatesPaused}
            templatesLoadError={templatesLoadError}
            onChange={markDirty}
            customCronValue={customCronValue}
            onCustomCronValueChange={setCustomCronValue}
            emailDraft={emailDraft}
            onEmailDraftChange={setEmailDraft}
          />
        </TabsContent>

        {/* forceMount: 다른 탭으로 가도 모니터링 탭을 언마운트하지 않는다. 언마운트하면 오류 칸의 무효 상태가 풀려
            오류가 남은 채 마지막 올바른 값이 저장된다(WD-906 후속).
            Radix 는 forceMount 패널에 hidden 을 주지 않으므로, 비활성일 때 data-[state=inactive]:hidden 으로 화면·접근성 트리에서 숨긴다
            (안 그러면 개요·실행 이력 탭에도 모니터링 내용이 함께 보였다 — 반려 지적). */}
        <TabsContent
          value="monitoring"
          forceMount
          inert={isFormLocked}
          className={cn('data-[state=inactive]:hidden', isFormLocked && 'opacity-50')}
        >
          <JobMonitoringTab
            key={routeKey}
            form={form}
            isEditing={isEditing}
            jobId={jobId}
            onChange={markDirty}
            onIntegerValidityChange={handleIntegerValidity}
            customMetricOpen={customMetricOpen}
            onCustomMetricOpenChange={setCustomMetricOpen}
          />
        </TabsContent>

        {!isNew && (
          <TabsContent value="executions">
            {/* key: 작업이 바뀌면 탭 상태(더 보기 실패 안내 등)를 새로 시작한다 — A 작업의 실패 안내가 B 에 남지 않게 (WD-956 리뷰 후속) */}
            <JobExecutionsTab key={jobId} jobId={jobId} timezone={job?.timezone} />
          </TabsContent>
        )}
      </Tabs>

      {/* 신규 폼 하단 액션 바 — 헤더가 스크롤아웃돼 제출이 불가능하다(WD-1524) — 데이터셋 생성과 같은 하단 버튼 패턴.
          힌트·만들기는 위 submitHints·submitButton 을 그대로 그려 같은 선언이 두 곳에 렌더되지 않는다.
          왼쪽 정렬이라 안내는 버튼들 뒤에 둔다 — 안내가 나타나도 버튼이 밀리지 않게(WD-1934).
          좁은 화면에서 줄바꿈·정렬을 잃지 않게(WD-1524 리뷰 지적) — 헤더가 WD-295 로 가졌던
          flex-wrap(줄바꿈)·items-center(힌트 span 세로 정렬)를 하단 바도 갖는다. */}
      {isNew && (
        <div className="flex flex-wrap items-center gap-2" data-testid="job-create-bottom-action">
          {submitButton}
          {/* 취소는 헤더 뒤로가기(aria-label 목록으로)와 같은 handleBackClick — 떠나기 가드를 그대로 지난다.
              높이는 submitButton 의 만들기(size="sm")와 같도록 sm — 두 버튼이 다른 높이로 나란히 보이지 않게 */}
          <PendingButton variant="outline" size="sm" onClick={handleBackClick} pending={isFormLocked}>
            취소
          </PendingButton>
          {submitHints}
        </div>
      )}

      {/* 사이드바 링크·브라우저 뒤로가기·탭 닫기 이탈 가드 다이얼로그 (#640) — useUnsavedChangesGuard가 렌더 */}
      {unsavedChangesDialog}

      {/*
        이탈 확인 다이얼로그 — 뒤로가기/취소 클릭 시 dirty면 표시 (이슈 #59)
        취소 시 머무름, 확인 시 변경사항 버리고 이탈/취소 동작 실행
      */}
      {/* 편집 충돌 안내 창(WD-364) — 저장이 409 EDIT_CONFLICT 로 거부되면 뜬다 */}
      <EditConflictDialog
        open={editConflict}
        onOpenChange={(open) => {
          if (!open) setEditConflict(false);
        }}
        resourceLabel="작업"
        onReload={handleReloadLatest}
        onOverwrite={() => submitJob(true)()}
        pending={isSubmitting || isReloading}
      />
      <AlertDialog open={leaveDialogOpen} onOpenChange={setLeaveDialogOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>저장하지 않은 변경사항</AlertDialogTitle>
            <AlertDialogDescription>
              저장하지 않은 변경사항이 있습니다. 이탈하시겠습니까?
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>취소</AlertDialogCancel>
            <AlertDialogAction onClick={handleLeaveConfirm}>이탈</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
