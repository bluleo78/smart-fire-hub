import { zodResolver } from '@hookform/resolvers/zod';
import { AlertTriangle, ArrowLeft, Copy, Pencil, Trash2 } from 'lucide-react';
import { type ReactNode, startTransition, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { useForm, useWatch } from 'react-hook-form';
import { matchPath, type NavigateFunction, useNavigate, useParams } from 'react-router-dom';
import { toast } from 'sonner';

import { proactiveApi, type ReportTemplate, type ReportTemplateSummary, type TemplateSection, type UpdateReportTemplateRequest, type UpdateReportTemplateResponse } from '@/api/proactive';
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
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { FormField } from '@/components/ui/form-field';
import { InlineBanner } from '@/components/ui/inline-banner';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { DelayedStatus } from '@/components/ui/table-empty';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { useCanWriteProactive,useCreateProactiveTemplate, useDeleteProactiveTemplate, useFetchLatestProactiveTemplate, useInvalidateTemplateListOnEntryNotFound, useIsDeletingProactiveTemplate, useIsSavingProactiveTemplate, useProactiveJobs, useProactiveTemplate, useProactiveTemplates, useUpdateProactiveTemplate } from '@/hooks/queries/useProactiveMessages';
import { useEditModeFocus } from '@/hooks/useEditModeFocus';
import { useMediaQuery } from '@/hooks/useMediaQuery';
import { offlineMessage, PERMISSIONS_OFFLINE_MESSAGE, useOfflinePaused } from '@/hooks/useOnlineStatus';
import { useStillHere } from '@/hooks/useStillHere';
import { useTabFocusGuard } from '@/hooks/useTabFocusGuard';
import { useUnsavedChangesGuard } from '@/hooks/useUnsavedChangesGuard';
import { applyDuplicateNameError, applyFieldErrors, handleApiError, isDuplicateName, isEditConflict, isForbiddenError, isNotFoundError } from '@/lib/api-error';
import { createWithUniqueCloneName } from '@/lib/clone-name';
import { parseUtcDate } from '@/lib/formatters';
import { parseRouteId } from '@/lib/route-id';
import {
  checkSectionKeys,
  checkSectionsForSave,
  findSaveProblem,
  getTemplateJsonParseError,
  isDuplicateSectionKey,
  parseTemplateSections,
  type SectionProblem,
  serializeTemplateStructure,
} from '@/lib/template-section-types';
import { cn } from '@/lib/utils';
import { type ReportTemplateFormValues, reportTemplateSchema } from '@/lib/validations/report-template';

import { ProactiveReadForbiddenNotice } from './components/ProactiveReadForbiddenNotice';
import { ProactiveWriteNotice } from './components/ProactiveWriteNotice';
import { SectionPreview } from './components/SectionPreview';
import { SectionPropertyEditor } from './components/SectionPropertyEditor';
import { SectionTreeBuilder } from './components/SectionTreeBuilder';
import { TemplateJsonEditor } from './components/TemplateJsonEditor';
import { rowIdOf } from './hooks/sectionRowId';
import { getAtPath, useSectionTree } from './hooks/useSectionTree';
import { notifyActionFailure } from './job-action-toast';
import { navLocationKey } from './nav-location';

const DEFAULT_STRUCTURE = serializeTemplateStructure([]);

/** 서버 검증 400 의 필드 오류를 입력 아래에 보일 폼 필드(WD-501) — 그 밖의 필드 문구는 토스트로 띄운다. */
const TEMPLATE_FORM_FIELDS = Object.keys(reportTemplateSchema.shape);

/** 편집 빌더가 두 열(섹션 구조 | 섹션 편집)로 놓이는 폭 — `lg:grid-cols-5` 와 같은 기준이다(WD-376). */
const TWO_COLUMN_MQ = '(min-width: 1024px)';

/**
 * 지금 브라우저 주소가 그 양식의 상세인가 — 화면이 사라진 뒤에도 물을 수 있게 주소를 본다(isAtJob 과 같은 규칙).
 * 떠났다 같은 양식으로 돌아와 있으면 참이다 (WD-1903)
 */
function isAtTemplate(templateId: number): boolean {
  return parseRouteId(matchPath('/ai-insights/templates/:id', navLocationKey())?.params.id) === templateId;
}

/**
 * JSON 글을 섹션 트리로 읽는다 (WD-2098) — 입력 중 트리 반영과 「JSON→빌더」 전환이 같은 기준을 쓰게 한다.
 * 문법·문서 모양 → 섹션 형태·key(checkSectionKeys) 순으로 보고, 못 받으면 사용자에게 보일 이유를 돌려준다. 빈 라벨은 막지 않는다.
 */
function readTreeJson(json: string): { sections: TemplateSection[]; error: null } | { sections: null; error: string } {
  const parseError = getTemplateJsonParseError(json);
  if (parseError) return { sections: null, error: parseError.message };
  const sections = parseTemplateSections(json) ?? [];
  const keyError = checkSectionKeys(sections);
  return keyError ? { sections: null, error: keyError } : { sections, error: null };
}

/**
 * 목록 요약(ReportTemplateSummary)을 폴백용 ReportTemplate 형태로 변환한다(#632).
 * 단건 조회(getTemplate)가 실패했을 때만 쓰이는 드문 경로이며, 요약에는 sections/style이
 * 없으므로 빈 값으로 채운다 — 이름/설명 등 메타데이터는 보존해 화면이 완전히 비지 않도록 한다.
 */
function toFallbackTemplate(summary: ReportTemplateSummary | undefined): ReportTemplate | undefined {
  if (!summary) return undefined;
  const { id, name, description, builtin, createdAt, updatedAt } = summary;
  return { id, name, description, builtin, createdAt, updatedAt, sections: [], style: null };
}

/**
 * 주소 id 를 읽어 새 양식(`new`)·기존 양식·잘못된 id 로 가른다.
 * 주소 id 는 숫자만 받는다(WD-628) — `Number('1e1')` 은 10 이라 다른 양식을 열었다.
 * 잘못된 id 를 0 으로 바꿔 넘기면 조회 훅의 enabled 조건에만 기대고 저장·삭제·다시 불러오기도 0 으로 나갈 수 있었다(WD-652).
 * 여기서 명시적으로 갈라 잘못된 id 면 본문(조회·저장·삭제 훅)을 아예 그리지 않는다.
 */
export default function ReportTemplateDetailPage() {
  const { id } = useParams<{ id: string }>();
  const isNew = !id || id === 'new';
  const parsedId = isNew ? undefined : parseRouteId(id);

  // key — 복제 후 새 id 로 이동하는 등 id 가 바뀌면 이전 양식의 편집 상태를 들고 가지 않게 새로 마운트한다
  if (isNew) return <ReportTemplateDetailContent key="new" templateId={null} />;
  if (parsedId == null) return <InvalidTemplateId />;
  return <ReportTemplateDetailContent key={parsedId} templateId={parsedId} />;
}

/** 「리포트 양식을 찾을 수 없습니다」 토스트 id — 잘못된 주소 id 와 없는 양식이 같은 id 를 써 StrictMode 이중 실행에도 하나만 뜬다 */
const TEMPLATE_NOT_FOUND_TOAST_ID = 'template-not-found';
/** 떠난 뒤의 알림은 앞에 양식 이름을 붙여 쓴다 (WD-1903) */
const TEMPLATE_NOT_FOUND_MESSAGE = '리포트 양식을 찾을 수 없습니다. 이미 삭제되었을 수 있습니다.';

/** 「불러오는 데 실패」 토스트 id(WD-661) — 같은 실패를 여러 번 알려도(StrictMode 이중 실행 등) 토스트가 하나만 뜬다 */
const TEMPLATE_LOAD_FAILED_TOAST_ID = 'template-load-failed';
/** 「JSON→빌더」 탭 전환이 막힐 때(JSON 파싱 실패·키 오류)의 토스트 — 한 클릭이 두 번 처리돼도 하나만 뜨게 id 를 고정한다(WD-1403 리뷰 후속) */
const TAB_SWITCH_ERROR_TOAST_ID = 'template-tab-switch-error';

/** 「리포트 양식을 찾을 수 없습니다」 토스트 — 이동 방식이 다른 호출부(없는 양식·편집 중 지워짐)가 같은 문구·id 를 쓰도록 한곳에 둔다(WD-1500) */
function toastTemplateNotFound() {
  toast.error(TEMPLATE_NOT_FOUND_MESSAGE, { id: TEMPLATE_NOT_FOUND_TOAST_ID });
}

/**
 * 「리포트 양식을 찾을 수 없습니다」 안내 후 양식 목록으로 보낸다(WD-652).
 * 잘못된 주소 id 와 조회 결과 없음(본문의 effect)이 같은 문구·토스트 id·이동을 쓰도록 한곳에 둔다.
 * replace — 뒤로 가기가 다시 없는 양식 주소로 돌아가 같은 안내를 반복하지 않게 한다.
 */
function notifyTemplateNotFound(navigate: NavigateFunction) {
  toastTemplateNotFound();
  navigate('/ai-insights/templates', { replace: true });
}

/**
 * 잘못된 주소 id — 이 화면의 「없는 양식」 처리와 같게 토스트 후 양식 목록으로 보낸다(WD-628·WD-652).
 * API 는 부르지 않는다. 이동 전까지는 아무것도 그리지 않는다.
 */
function InvalidTemplateId() {
  const navigate = useNavigate();
  useEffect(() => {
    notifyTemplateNotFound(navigate);
  }, [navigate]);
  return null;
}

/**
 * 본문 대신 안내만 보이는 분기(오프라인 대기·조회 권한 없음·쓰기 권한 없음)의 공통 틀 — 「목록으로」 버튼과 제목 아래에 안내를 둔다.
 * WD-1198 에서 오프라인 분기가 늘며 같은 머리가 세 번 되풀이되어 한곳으로 모았다.
 */
function TemplateNoticeShell({ title, onBack, children }: { title: string; onBack: () => void; children: ReactNode }) {
  return (
    <div className="space-y-6">
      <div className="flex items-center gap-3">
        <Button variant="ghost" size="icon" onClick={onBack} aria-label="목록으로">
          <ArrowLeft className="h-4 w-4" />
        </Button>
        <PageHeading>{title}</PageHeading>
      </div>
      {children}
    </div>
  );
}

/**
 * 요약 폴백 안내 문구(WD-1209) — 섹션·스타일을 아직 못 받았다는 사실과, 쓸 수 있는 사람에게만 「그 전에는 무엇을 못 하는지」를 알린다.
 * 조회 전용 사용자에게 「다 불러온 뒤 편집·복제할 수 있다」고 하면 옆 권한 안내와 어긋나고, 기본 양식은 원래 복제만 있어 편집을 말하지 않는다.
 * @param offline 오프라인으로 단건 조회가 멈췄는지 — 아니면 받는 중으로 본다
 * @param blocked 지금 꺼진 동작 이름(「편집·복제」·「복제」), 쓸 권한이 없으면 null
 */
function summaryOnlyNotice(offline: boolean, blocked: string | null): string {
  if (offline) {
    const base = '인터넷 연결이 없어 섹션·스타일을 아직 불러오지 못했습니다.';
    return blocked
      ? `${base} 연결되면 자동으로 다시 불러오며, 그 전에는 ${blocked}할 수 없습니다.`
      : `${base} 연결되면 자동으로 다시 불러옵니다.`;
  }
  return blocked ? `양식 전체를 불러오는 중입니다. 다 불러온 뒤 ${blocked}할 수 있습니다.` : '양식 전체를 불러오는 중입니다.';
}

/**
 * 리포트 양식 상세·편집 본문.
 * templateId 가 null 이면 새 양식 만들기, 아니면 검증된 양의 정수 id 의 양식이다.
 */
function ReportTemplateDetailContent({ templateId }: { templateId: number | null }) {
  const navigate = useNavigate();
  // 새 양식 여부는 이 변수 하나로 가른다 — const 별칭 조건이라 isNew 가 false 인 분기에서 templateId 는 number 로 좁혀진다
  const isNew = templateId == null;

  // 새 양식(null)이면 훅이 조회하지 않는다(skipToken) — 잘못된 주소 id 는 바깥에서 이미 걸러졌다
  const templateQuery = useProactiveTemplate(templateId);
  const { data: templateDirect, isLoading: isLoadingDirect, isError: isErrorDirect, error: errorDirect, isPaused: isPausedDirect, refetch: refetchDirect, isFetching: isFetchingDirect } = templateQuery;
  // 목록에서 눌러 들어온 양식이 이미 지워져 첫 조회가 404 면 양식 목록 캐시를 무효화한다 — 안 하면 돌아간 목록에 지워진 행이 다음 재조회까지 남는다(WD-1609). 새 양식 경로는 skipToken 이라 오류가 없어 무해하다
  useInvalidateTemplateListOnEntryNotFound(templateQuery);
  // 조회 권한 부족(403) — 「불러오는 데 실패」 토스트 + 목록 이동 대신 이 화면에 권한 안내를 보이는 기준 (WD-137).
  // 목록으로 보내 봐야 목록도 같은 권한으로 막혀 있어, 사용자는 왜 튕겼는지 모른 채 다른 안내를 보게 된다.
  const isForbiddenDirect = isErrorDirect && isForbiddenError(errorDirect);
  const { data: templatesData, isLoading: isLoadingList, isPaused: isPausedList } = useProactiveTemplates();
  // 기본값 없이 받아 「목록 데이터 없음」과 「빈 목록」을 구분한다 — 멈춤 판정(useOfflinePaused)은 data === undefined 를 본다 (WD-1198)
  const templates = templatesData ?? [];
  // 삭제 시 영향받는 스마트 작업을 고지하기 위한 조회 (#364)
  // FK가 ON DELETE SET NULL이라 삭제 자체는 막히지 않고, 참조 작업이 조용히 기본 형식으로 전환된다.
  const { data: allJobs = [] } = useProactiveJobs();
  // 생성·수정·삭제·복제(POST /proactive/templates)는 서버가 proactive:write 로 막는다 — 권한이 없으면 진입점을 숨기고
  // 조회 전용으로 보인다(WD-133). 최종 판정은 서버이고 여기는 노출 결정용이다.
  const { canWrite, isLoading: isPermissionsLoading, isOfflinePaused: isPermissionsOfflinePaused } = useCanWriteProactive();
  // Fallback: use list data if single-item API fails
  // #632: 목록 응답이 요약(ReportTemplateSummary)으로 축소되어 sections/style을 포함하지 않는다.
  // 이 폴백은 단건 조회 실패라는 드문 경로뿐 아니라, 단건 조회가 아직 pending인 정상 경로에서도
  // 항상 거쳐가는 흔한 경로다(목록 캐시가 warm하고 단건 조회가 로딩 중인 동안).
  // toFallbackTemplate()는 매 호출마다 새 객체를 반환하므로, 아래 「템플릿 로드 시 구조/스타일 동기화」처럼 결과를 참조
  // 동일성(!==)으로 비교해 렌더 중 state를 조정하는 코드와 만나면 매 렌더마다 값이 "바뀐 것"으로
  // 오인되어 무한 리렌더에 빠진다(#633). summary(목록에서 찾은 원본 객체)는 react-query 캐시가
  // 안정적으로 유지하는 참조이므로, 이를 의존성으로 useMemo에 넣어 fallback 객체 자체도 같은
  // summary에 대해 항상 같은 참조를 반환하도록 고정한다.
  const fallbackSummary = templates.find((t) => t.id === templateId);
  const fallbackTemplate = useMemo(() => toFallbackTemplate(fallbackSummary), [fallbackSummary]);
  const template = templateDirect ?? fallbackTemplate;
  // 요약 폴백 여부(WD-1209) — 단건 조회 없이 목록 캐시 요약(sections [], style null)으로만 그리는 상태.
  // 이때 편집·복제를 열어 두면 빈 섹션·스타일이 저장·복제되므로 둘을 끄고, 빈 섹션 영역도 숨긴다.
  const isSummaryOnly = !isNew && !templateDirect && !!fallbackTemplate;
  // 두 쿼리 중 하나라도 진행 중이면 "로딩 중"으로 본다 — 둘 다 끝난 뒤에만 아래 「없는 양식」 판정을 한다.
  // (만들기·복제 뒤 새 id 로 가면 바깥에서 key 로 새로 마운트하므로, 같은 인스턴스가 id 만 바뀌며 옛 로딩 상태를 들고 오는 일은 없다)
  // 오프라인으로 단건·목록 조회가 모두 멈춘 채 양식(캐시·목록 요약 포함)이 없으면 「없는 양식」이 아니라 「아직 못 받음」이다 (WD-1198).
  // 멈춘 쿼리는 isLoading·isError 둘 다 false 라 아래 「없는 양식」 판정으로 떨어져 토스트+목록 이동을 했었다.
  // 캐시가 있으면 template 이 있으므로 이 분기는 타지 않는다 — 새 양식(isNew)은 단건 조회가 없어 영향 없다.
  const pausedDirect = useOfflinePaused({ data: templateDirect, isPaused: isPausedDirect });
  // 단건 조회가 오프라인으로 멈춘 채 요약 폴백을 실제로 그린 적이 있는지(WD-1209 리뷰 — 숨은 탭으로 재시도만 멈춘 온라인 상태는 세지 않는다) — 그 뒤 재연결로 다시 받는 동안만 골격을 건너뛴다.
  // 온라인 첫 진입(단건 GET 진행 중)은 그린 적이 없으니 지금처럼 골격을 보여, 요약 안내가 잠깐 비쳤다 바뀌지 않게 한다.
  // 렌더 중 맞추기(React 「prop 바뀔 때 상태 맞추기」) — 양식 id 가 바뀌면 컴포넌트가 key 로 새로 마운트돼 함께 초기화된다.
  const [summaryShownWhilePaused, setSummaryShownWhilePaused] = useState(false);
  if (!summaryShownWhilePaused && isSummaryOnly && pausedDirect.offline) {
    setSummaryShownWhilePaused(true);
  }
  const pausedList = useOfflinePaused({ data: templatesData, isPaused: isPausedList });
  // 단건 조회가 실패(isErrorDirect)했으면 오프라인 목록 멈춤이 겹쳐도 실패가 이긴다 — 안내를 그리면서 실패 토스트·목록 이동이 함께 일어나는 모순을 막는다 (WD-1198)
  const noTemplateByPause = !isNew && !template && !isErrorDirect;
  // 온라인인데 멈춤(탭 숨김 등) — 곧 이어질 조회라 로딩 스켈레톤으로 본다
  const isWaitingPaused = noTemplateByPause && (pausedDirect.waiting || pausedList.waiting);
  // 실제 오프라인 — 연결 대기 안내를 그린다
  const isOfflinePaused = noTemplateByPause && (pausedDirect.offline || pausedList.offline);
  // 단건 조회가 이미 왔으면 전체 목록(양식이 많으면 여러 페이지 — WD-1321)을 기다리지 않는다. 목록은 단건이 없을 때의 요약 폴백에만 쓰인다.
  const isLoading = isLoadingDirect || (isLoadingList && !templateDirect) || isWaitingPaused;

  useEffect(() => {
    if (isNew) return;
    // 에러 케이스는 위 조회 실패 useEffect(isErrorDirect)가 별도 toast/navigate 로 처리한다.
    // 둘 다 발화하면 toast 2개가 동시 노출되어 strict-mode locator 검증이 실패하므로 분리.
    if (isErrorDirect) return;
    // 오프라인 멈춤으로 양식이 없는 것은 「없는 양식」이 아니다 — 토스트·이동 없이 안내 분기가 그린다 (WD-1198)
    if (!isLoading && !template && !isOfflinePaused) {
      notifyTemplateNotFound(navigate);
    }
  }, [isErrorDirect, isLoading, isNew, isOfflinePaused, navigate, template]);

  const createMutation = useCreateProactiveTemplate();
  const updateMutation = useUpdateProactiveTemplate();
  const deleteMutation = useDeleteProactiveTemplate();
  // 지우는 중인 양식은 떠났다 다시 열어도 잠근다 — mutation 의 isPending 은 언마운트되면 사라진다 (WD-1903)
  const isDeleting = useIsDeletingProactiveTemplate(templateId);
  // 저장 중인 양식도 같다 — 다시 연 화면이 옛 버전으로 편집을 열면 자기 저장과 충돌한다 (WD-1932)
  const isSavingTemplate = useIsSavingProactiveTemplate(templateId);
  // 저장·만들기를 기다리는 동안 화면을 잠그는 기준(WD-1932). 복제도 createMutation 을 쓰므로 기존 양식에는 합치지 않는다 — 복제 중 시작한 편집은 잠기지 않는다
  const isSaving = isNew ? createMutation.isPending : isSavingTemplate;
  // 저장·삭제를 기다리는 양식에는 복제·편집·삭제를 새로 시작하지 않는다
  const isEntryLocked = isDeleting || isSavingTemplate;
  const markHere = useStillHere();

  const [isEditing, setIsEditing] = useState(isNew);
  // 복제를 누른 뒤 편집을 연 적이 있는지 — 누를 때의 클로저 값으로는 기다리는 동안 시작한 편집을 모른다 (WD-1903).
  // 지금 편집 중인지만 보면 그사이 저장까지 마친 사람을 복제본으로 끌고 간다 (WD-1932)
  const editedSinceCloneRef = useRef(false);
  // 「편집」으로 편집 폼이 열리면 첫 칸으로, 「취소」·「저장」 뒤에는 「편집」 버튼으로 포커스를 옮긴다(WD-415)
  const { editButtonRef, editRegionRef } = useEditModeFocus(isEditing);
  const [structureJson, setStructureJson] = useState(DEFAULT_STRUCTURE);
  const [styleText, setStyleText] = useState('');
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<'builder' | 'json'>('builder');
  // 편집기 안내와 저장·탭 전환 차단에 같은 구문 오류를 쓴다.
  const jsonParseError = useMemo(
    () => activeTab === 'json' ? getTemplateJsonParseError(structureJson) : null,
    [activeTab, structureJson],
  );
  // 저장을 막는 섹션 오류도 편집기 아래에 그대로 남긴다(WD-1626) — 저장·탭 전환은 토스트로만 알려, 토스트가 사라진 뒤에는
  // 「저장이 안 됐는데 이유가 없다」로 보였다. 구문 오류가 있으면 그것을 먼저 보인다(파싱할 수 없어 섹션을 볼 수 없다).
  // 저장과 같은 순서(형태·라벨·타입 → key)로 검사해 토스트와 안내가 같은 문구가 되게 한다(WD-1626 리뷰 후속 — 예전엔 key 만 봐
  // 라벨이 빈 섹션은 안내가 없었다). 렌더 중 부르므로 던지지 않는 check* 를 쓴다 — 아주 깊은 중첩으로 재귀가 던지면 화면이 무너졌다.
  const jsonSectionError = useMemo(() => {
    if (activeTab !== 'json' || jsonParseError) return null;
    const sections = parseTemplateSections(structureJson) ?? [];
    return checkSectionsForSave(sections);
  }, [activeTab, jsonParseError, structureJson]);
  // 사용자가 마지막으로 고른 탭(전환이 아직 그려지기 전이라도) — Radix Tabs 는 지금 그려진 값(activeTab)과 같은 탭의 클릭을 무시하므로,
  // 전환이 끝나기 전에 원래 탭을 다시 누르면 그 클릭이 사라졌다(WD-1403 최종 리뷰). 이 ref 와 비교해 그런 클릭만 직접 처리한다.
  const requestedTabRef = useRef<'builder' | 'json'>('builder');
  // 토스트가 되돌린 초점이 탭을 고르지 않게 한다(WD-1902). 전환이 그려지기 전에도 마지막으로 고른 탭이 지금 탭이라 ref 를 본다
  const guardTab = useTabFocusGuard(() => requestedTabRef.current);
  // JSON 탭 내용을 감싼 요소 — 「JSON→빌더」 전환이 그려지기를 기다리는 동안 이 요소에 inert 를 달아 입력을 막는다(WD-1403 리뷰 후속).
  // React 상태로 두지 않는 까닭: 상태가 바뀌면 큰 페이지 전체가 클릭 처리 중 한 번 더 동기 렌더돼 전환의 이득이 깎인다(aria-busy 와 같은 이유).
  const jsonPaneRef = useRef<HTMLDivElement>(null);

  // 사용자 상호작용 후 변경 여부 추적 (이슈 #58)
  // - 초기 로드(template 동기화)는 변경으로 간주하지 않기 위해 명시적으로 markDirty()를 호출
  // - 이름/설명 폼, 스타일 텍스트, 섹션 트리, JSON 텍스트 변경 시 dirty=true
  const [isDirty, setIsDirty] = useState(false);
  const markDirty = useCallback(() => setIsDirty(true), []);

  // 이탈 확인 다이얼로그 상태 — 뒤로가기/취소 클릭 시 dirty면 오픈
  const [leaveDialogOpen, setLeaveDialogOpen] = useState(false);
  // 이탈 다이얼로그 확인 후 실행할 동작 — 'back'(목록 이동) 또는 'cancel-edit'(편집 취소)
  const [leaveAction, setLeaveAction] = useState<'back' | 'cancel-edit'>('back');

  const tree = useSectionTree([]);

  // 좁은 화면(한 열)에서는 섹션 편집 칸이 섹션 구조 카드 아래에 쌓여, 섹션을 눌러도 편집 칸이 화면 밖에 열린다(WD-376).
  // 그래서 한 열일 때만 섹션을 고르면 편집 칸으로 스크롤한다 — 두 열이면 편집 칸이 바로 옆에 보이므로 화면을 움직이지 않는다.
  const isTwoColumn = useMediaQuery(TWO_COLUMN_MQ, true);
  const sectionEditorRef = useRef<HTMLDivElement>(null);
  const { selectSection } = tree;
  const handleSelectSection = useCallback(
    (rowId: string) => {
      selectSection(rowId);
      if (isTwoColumn) return;
      // 선택한 섹션의 편집 칸이 그려진 뒤에 스크롤해야 바뀐 높이 기준으로 맞춰진다.
      // scroll-mt-16 은 휴대폰 폭 머리의 고정 버튼(메뉴·AI 상태)에 편집 칸 윗부분이 가리지 않게 하는 여백이다.
      requestAnimationFrame(() => {
        sectionEditorRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    },
    [selectSection, isTwoColumn],
  );

  // 빌더의 섹션 Label·Key 칸 — 저장이 그 칸 때문에 막힐 때 초점을 옮길 곳(WD-1992)
  const labelInputRef = useRef<HTMLInputElement>(null);
  const keyInputRef = useRef<HTMLInputElement>(null);
  // 섹션 구조 카드 — 두 열에서는 높이가 고정돼 안에서 스크롤하므로, 고른 행을 보이게 할 때 찾는다(WD-1992)
  const treeCardRef = useRef<HTMLDivElement>(null);
  const { expandAncestors, setTypedSections } = tree;
  /**
   * 빌더에서 저장이 막히면 토스트가 말한 섹션으로 데려간다(WD-1992) — 접힌 조상 그룹을 펴고 행을 고른 뒤 틀린 칸(Label·Key)에 초점.
   * key 는 겹칠 수 있어(#361) 경로로 찾은 행 id 로 고른다. 빌더 칸으로 고칠 수 없는 문제(field 없음)면 아무것도 하지 않는다.
   */
  const revealProblem = ({ path, field }: SectionProblem) => {
    const section = field && getAtPath(tree.sections, path);
    if (!section) return;
    // 고른 섹션의 칸이 그려진 뒤에 초점을 줘야 하므로 상태를 바로 반영한다
    flushSync(() => {
      expandAncestors(path);
      handleSelectSection(rowIdOf(section));
    });
    // 두 열에서는 섹션이 많으면 고른 행이 목록 밖에 있을 수 있어 보이는 곳까지 스크롤한다
    if (isTwoColumn) {
      treeCardRef.current?.querySelector(`[data-row-path="${path.join('.')}"]`)?.scrollIntoView({ block: 'nearest' });
    }
    // 한 열 화면은 handleSelectSection 이 편집 칸으로 스크롤하므로 초점이 화면을 따로 움직이지 않게 한다
    const input = field === 'label' ? labelInputRef : keyInputRef;
    input.current?.focus({ preventScroll: !isTwoColumn });
  };

  // 이전 값 추적용 state (React 19 권장: 렌더링 중 state 조정 시 ref 대신 state 사용)
  // 초깃값을 지금 양식이 아니라 undefined 로 둔다(WD-364) — 상세 캐시가 있는 채로 다시 들어오면 첫 렌더의 양식이 초깃값과 같아
  // 아래 동기화가 건너뛰어져, 섹션은 빈 채로·기준 버전은 null 로 남았다(저장이 비교 없이 섹션을 지우며 덮어씀).
  const [prevTemplate, setPrevTemplate] = useState<ReportTemplate | undefined>(undefined);
  const [prevTreeSections, setPrevTreeSections] = useState(tree.sections);

  /**
   * 지금 화면 내용(섹션·스타일)의 기준 버전 — 그 내용을 채운(또는 저장한) 시점의 서버 updatedAt(WD-364 낙관적 잠금).
   * 저장할 때 expectedUpdatedAt 으로 보내 그 사이 다른 곳에서 저장됐으면 서버가 409 EDIT_CONFLICT 로 거부한다.
   * 섹션은 전체 교체라 이 장치가 없으면 나중 저장이 먼저 저장된 섹션을 통째로 되돌린다.
   * 섹션을 서버 값으로 채우는 곳(아래 동기화·편집 취소·다시 불러오기)에서만 함께 바꾼다 — 편집 중 재조회는 섹션을 바꾸지 않으므로
   * 기준도 넘기지 않는다. 서버 문자열 그대로 둔다(Date 로 바꾸면 마이크로초가 잘려 매번 충돌한다).
   */
  const [baseUpdatedAt, setBaseUpdatedAt] = useState<string | null>(null);
  // 마지막 저장이 편집 충돌로 거부됐는가 — 참이면 EditConflictDialog 를 띄운다
  const [editConflict, setEditConflict] = useState(false);
  // 충돌 창을 닫으면 늦게 온 조회 결과를 버려야 하므로 창 열림을 넘긴다(WD-1740)
  const fetchLatestTemplate = useFetchLatestProactiveTemplate(editConflict);
  // 충돌 창의 「다시 불러오기」 진행 중 — 저장 중과 함께 창의 버튼을 막는다
  const [isReloading, setIsReloading] = useState(false);

  // mode: 'all' — onChange + onBlur + onSubmit 모든 시점에 유효성 검사를 수행한다.
  // 이름 필드를 Ctrl+A → Backspace로 지운 후에도 isValid가 즉시 false로 갱신되도록 'all'을 사용한다.
  // (이슈 #200: mode: 'onChange'만으로는 field 비움 후 isValid 갱신이 지연되는 문제)
  const form = useForm<ReportTemplateFormValues>({
    resolver: zodResolver(reportTemplateSchema),
    mode: 'all',
    values: template ? { name: template.name, description: template.description ?? '' } : { name: '', description: '' },
  });

  // WD-812: 새 양식에서 이름이 비어 「만들기」가 꺼져 있을 때 그 이유를 칸 아래 안내로 보인다.
  // watch() 대신 useWatch 를 쓴다 — React Compiler 린트가 watch() 를 막는다. 큰 페이지라 이름 글자마다 다시 그리지 않게
  // compute 로 「비었는가」만 구독한다(비었다↔찼다로 바뀔 때만 다시 그린다).
  const nameEmpty = useWatch({ control: form.control, name: 'name', compute: (v) => !(v ?? '').trim() });
  // 오류 문구가 이미 보이면 안내를 그리지 않는다(겹침 방지). 공백만 넣어도 오류가 뜨므로 그때는 오류만 보인다.
  const showNameHint = isNew && nameEmpty && !form.formState.errors.name;

  // 템플릿 로드 시 구조/스타일 동기화 — 렌더링 중 state 조정 (React 권장 패턴)
  // 주의(#633): 이 비교는 참조 동일성(!==)에 의존한다. `template`을 만들어내는 계산(위 fallbackTemplate 등)이
  // 매 렌더마다 새 객체를 반환하면 이 비교가 항상 true가 되어 무한 리렌더에 빠진다 — `template` 값에
  // 관여하는 모든 계산은 반드시 useMemo 등으로 참조를 안정화해야 한다.
  if (template && template !== prevTemplate && !isEditing) {
    setPrevTemplate(template);
    const sections = Array.isArray(template.sections) ? template.sections : [];
    setStructureJson(serializeTemplateStructure(sections));
    setStyleText(template.style ?? '');
    tree.setSections(sections);
    setBaseUpdatedAt(template.updatedAt);
    // 초기 로드는 dirty가 아님 (이슈 #58)
    setIsDirty(false);
  }

  // tree.sections → structureJson 동기화 — 렌더링 중 state 조정
  if (tree.sections !== prevTreeSections) {
    setPrevTreeSections(tree.sections);
    setStructureJson(serializeTemplateStructure(tree.sections));
  }

  // 사이드바 메뉴 클릭(SPA 내부 네비게이션) · 브라우저 뒤로/앞으로 · 탭 닫기·새로고침 가드 (이슈 #552)
  // - 페이지 내 명시적 "뒤로가기"/"취소" 버튼은 아래 handleBackClick/handleCancelEdit이 별도로 처리한다
  //   (leaveAction으로 back/cancel-edit을 구분해야 하므로 이 공용 훅으로 대체할 수 없음)
  // - 이슈 #58에서 커버하던 beforeunload도 이 훅이 함께 처리하므로 페이지 자체의 중복 리스너는 제거한다
  // 충돌 창에서 삭제를 알게 되면 그 창이 닫히며 확인 창이 열려, 확인 창이 기억한 버튼이 사라진다 — 「취소」 뒤 초점은 삭제 배너의 버튼에 둔다(WD-2063)
  const goneBannerActionRef = useRef<HTMLButtonElement>(null);
  const { dialog: unsavedChangesDialog, requestNavigate } = useUnsavedChangesGuard(isDirty, { restoreFocusRef: goneBannerActionRef });

  // 편집 중 양식이 지워진 것을 알았는가(WD-1500) — 저장·재조회가 404 를 받은 뒤 「취소」로 편집기에 남은 상태다.
  // 이 동안 「저장」을 끄고 삭제 안내 배너를 보인다(눌러도 다시 404 라서). 재조회 404 는 아래 isRefetchGone 이 같은 상태를 만든다.
  const [deletedWhileEditing, setDeletedWhileEditing] = useState(false);
  // 편집 중이라 목록 이동 대신 확인 창을 띄운 적이 있는가 — 「취소」로 편집기에 남았을 때만 안내 배너를 보이는 기준(WD-1500 리뷰 후속).
  const [staysAfterNotice, setStaysAfterNotice] = useState(false);
  // 같은 실패 구간에서 토스트·확인 창을 한 번만 띄우기 위한 표시 — 아래 조회 실패 effect 와 notifyGoneWhileEditing 이 함께 쓴다.
  const refetchFailureNotifiedRef = useRef(false);

  // 이미 양식을 받은 뒤 재조회가 실패한 상태(WD-1500) — 확인 창에서 「취소」해 남았거나 다른 가드가 막아 남은 경우다.
  // 첫 조회 실패(받은 양식이 없음)는 아래 effect 의 기존 동작(안내 후 목록)이 맡는다. 403 은 권한 안내 분기가 맡는다.
  const isRefetchFailed = !isNew && isErrorDirect && !!templateDirect && !isForbiddenDirect;
  // 그중 404 — 다른 곳에서 지워졌다. 다시 불러와도 같으므로 「다시 불러오기」를 두지 않는다.
  const isRefetchGone = isRefetchFailed && isNotFoundError(errorDirect);
  // 지워진 양식을 편집기에 붙들고 있는 상태 — 저장 404 와 재조회 404 를 한 안내로 묶는다
  const isGone = deletedWhileEditing || isRefetchGone;
  // 지워진 양식은 덮어쓸 수도 다시 불러올 수도 없으니 충돌 창을 닫는다(WD-2063) — 저장·「다시 불러오기」·뒤에서 도는 재조회 중 무엇으로 알게 됐든 같다.
  // 숨기지 않고 지워야 재조회가 다시 성공해도 옛 충돌 창이 저절로 뜨지 않는다.
  if (editConflict && isGone) setEditConflict(false);

  /**
   * 지워졌거나 못 받는 양식에서 목록으로 나간다(WD-1500 리뷰 후속).
   * 편집 중(dirty)이면 떠나기 가드로 확인을 거친다. 아니면 replace 로 간다(WD-661) — push 면 뒤로 가기가 지워진
   * 상세 주소로 돌아와 다시 404 → 다시 목록으로 push 하는 고리가 되어 상세 이전 화면으로 돌아갈 수 없다.
   */
  const leaveToList = useCallback(() => {
    if (isDirty) {
      // true 일 때만(막을 가드가 있어 확인 창이 떴을 때) 「남음」 표시 — false 면 requestNavigate 가 바로 이동한 것이다
      if (requestNavigate('/ai-insights/templates')) setStaysAfterNotice(true);
    } else navigate('/ai-insights/templates', { replace: true });
  }, [isDirty, navigate, requestNavigate]);

  /**
   * 편집 중 양식이 지워진 것을 알린다(WD-1500) — 저장 404·재조회 404 가 함께 쓴다.
   * 토스트(id 고정으로 한 번만) 뒤 떠나기 가드로 목록 이동을 요청한다: 편집 중이면 「저장하지 않은 변경사항」 확인 창,
   * 아니면 바로 목록으로. 「취소」로 남으면 배너가 이 상태를 계속 알리고 「저장」은 꺼진 채라 입력값은 화면에 남는다(복사 가능).
   */
  const notifyGoneWhileEditing = useCallback(() => {
    // 재조회 실패 알림도 이미 한 것으로 친다(WD-1500 리뷰 후속) — 안 그러면 저장 404 뒤 「취소」로 남은 상태에서 창 포커스·재연결로
    // 단건이 다시 받아져 404 가 오면 effect 가 토스트·확인 창을 한 번 더 띄운다. 알림 규칙을 호출처마다 흩지 않으려고 여기서 켠다.
    refetchFailureNotifiedRef.current = true;
    toastTemplateNotFound();
    leaveToList();
  }, [leaveToList]);

  // 조회 실패 처리 — 존재하지 않는 템플릿 ID 접근 시 toast + 목록 페이지로 이동 (#38)
  // 이미 받은 양식의 재조회 실패(WD-1500)는 가드 없이 직접 navigate 하면 편집 중인 내용이 확인 없이 사라지므로 가드를 거친다.
  // 같은 실패 구간에서는 토스트·확인 창을 한 번만 띄운다(「취소」 뒤 재시도가 또 실패해도 다시 묻지 않는다 — 데이터셋 상세와 같게).
  // useEffect를 훅 순서 보장을 위해 조건부 return 이전에 배치한다
  // 직전 실행에서 재조회가 실패 상태였는가 — 실패가 「실제로 풀릴 때」(true→false)만 알림 표시를 되돌리려고 쓴다.
  // effect 의존성(leaveToList·notifyGoneWhileEditing 은 isDirty 로 바뀐다)이 바뀌어 다시 돌 때마다 되돌리면, 저장 404 로 켠 표시가
  // 「편집 취소」 같은 폼 변화만으로 지워져 배너가 사라지고 단건 재조회 404 가 오면 토스트·확인 창이 다시 뜬다.
  const wasErrorDirectRef = useRef(false);
  useEffect(() => {
    const wasErrorDirect = wasErrorDirectRef.current;
    wasErrorDirectRef.current = isErrorDirect;
    if (isNew) return;
    // 권한 부족은 아래 렌더 분기가 권한 안내로 처리한다 — 토스트·이동을 하지 않는다 (WD-137).
    if (isForbiddenDirect) return;
    if (!isErrorDirect) {
      if (wasErrorDirect) {
        // 조회 실패가 풀렸으니 다음 실패를 새로 알리고, 「확인 창을 띄운 뒤 남음」 표시도 지운다(안 지우면 다음 실패의 이동 직전에 배너가 한 프레임 보인다)
        refetchFailureNotifiedRef.current = false;
        setStaysAfterNotice(false);
      }
      return;
    }
    // 이미 양식을 받은 뒤의 재조회 실패 — 같은 실패 구간에서는 한 번만 알린다(가드 확인 창이 반복되지 않게).
    // 첫 조회 실패(받은 양식 없음)는 편집 내용이 없으니 이 제한 없이 기존대로 한 번 처리하고 목록으로 나간다.
    if (templateDirect) {
      if (refetchFailureNotifiedRef.current) return;
      refetchFailureNotifiedRef.current = true;
    }
    // 404 는 「불러오기 실패」가 아니라 없는 양식 안내다(WD-1498). 받은 양식이 있으면(편집 중일 수 있음) 가드를 거치고, 없으면 바로 보낸다.
    if (isNotFoundError(errorDirect)) {
      if (templateDirect) notifyGoneWhileEditing();
      else notifyTemplateNotFound(navigate);
      return;
    }
    // 그 밖(500·네트워크) — 토스트 id 를 고정하고 leaveToList(깨끗하면 replace)로 보낸다(WD-661): push 면 뒤로 가기가 이 실패한
    // 주소로 돌아와 다시 실패 → 다시 목록으로 push 하는 고리가 되어 상세 이전 화면으로 돌아갈 수 없었다. 편집 중이면 가드 확인을 거친다.
    toast.error('리포트 양식 정보를 불러오는 데 실패했습니다.', { id: TEMPLATE_LOAD_FAILED_TOAST_ID });
    leaveToList();
  }, [errorDirect, isErrorDirect, isForbiddenDirect, isNew, navigate, leaveToList, notifyGoneWhileEditing, templateDirect]);

  // 뒤로가기 버튼 클릭 핸들러 — dirty면 다이얼로그 표시, 아니면 즉시 이동 (이슈 #58)
  const handleBackClick = () => {
    if (isDirty) {
      setLeaveAction('back');
      setLeaveDialogOpen(true);
    } else {
      navigate('/ai-insights/templates');
    }
  };

  // structureJson onChange — JSON 탭 직접 편집 시 dirty 마킹 (이슈 #58)
  // 받을 수 있는 글이면 바로 왼쪽 트리에도 넣는다(WD-2098) — 안 넣으면 왼쪽 편집이 옛 트리로 친 글을 덮어쓴다.
  const handleStructureJsonChange = useCallback(
    (next: string) => {
      setStructureJson(next);
      markDirty();
      const { sections } = readTreeJson(next);
      if (!sections) return;
      setTypedSections(sections);
      // 이미 맞춘 트리로 적어 둔다 — 친 서식이 그대로 남도록 structureJson 으로 다시 쓰지 않는다
      setPrevTreeSections(sections);
    },
    [markDirty, setTypedSections],
  );

  /**
   * 왼쪽에서 섹션 구조를 바꿔도 되는가 (WD-2098) — 트리에 못 넣은 JSON 글이 있으면 왼쪽 편집이 그 글을 덮어쓰므로 막고 까닭을 알린다.
   * 글이 트리를 그대로 옮긴 것(key 가 겹친 옛 저장 양식 등)이면 잃을 것이 없어 왼쪽에서 고칠 수 있게 둔다.
   */
  const canEditTree = () => {
    if (activeTab !== 'json') return true;
    const { error } = readTreeJson(structureJson);
    if (error === null || structureJson === serializeTemplateStructure(tree.sections)) return true;
    // 까닭 중에는 마침표 없이 끝나는 것(중복 key 등)이 있어, 뒤 문장과 붙어 읽히지 않게 채운다
    const reason = error.endsWith('.') ? error : `${error}.`;
    toast.error(`섹션 구조를 바꿀 수 없습니다. ${reason} JSON 을 먼저 고쳐 주세요.`, { id: 'template-tree-edit-blocked' });
    return false;
  };

  // 스타일 텍스트 변경 — 사용자 입력 시 dirty 마킹 (이슈 #58)
  const handleStyleTextChange = (next: string) => {
    setStyleText(next);
    markDirty();
  };

  // Handle tab switching with JSON -> builder sync
  const handleTabChange = useCallback(
    (tab: string) => {
      const next = tab as 'builder' | 'json';
      // 이미 그 탭으로 가려고 요청했으면(전환이 그려지기 전) 다시 처리하지 않는다 — 보통 탭 클릭은 Radix 가 mousedown 과 focus 에서
      // onValueChange 를 두 번 부르는데(전환 동안 Tabs 의 값은 옛 탭이라), 두 번째가 JSON 파싱·키 검증을 되풀이했다(WD-1403 리뷰 후속).
      if (next === requestedTabRef.current) return;
      if (tab === 'builder' && activeTab === 'json') {
        // 못 받는 글(문법·형태 WD-1625·불량/중복 key #361)이면 빌더로 넘기지 않는다 — 넘어가면 트리 조작이 오작동한다.
        // 받을 수 있는 글은 칠 때 이미 트리에 넣었으므로 여기서 다시 넣지 않는다(WD-2098).
        // 편집기 아래 안내(jsonSectionError)는 저장 순서(라벨·타입 → key)라, 빈 라벨과 key 오류가 함께 있으면 안내는 라벨,
        // 이 토스트는 전환을 막는 key 오류를 알린다. 빈 라벨은 빌더에서 고칠 수 있어 전환은 막지 않는다(WD-1625)
        const { error } = readTreeJson(structureJson);
        if (error) {
          // id 를 고정한다 — 한 번의 탭 클릭이 mousedown·focus 로 이 함수를 두 번 부르면 같은 토스트가 둘 뜨던 것을 하나로 합친다(WD-1403 리뷰 후속)
          toast.error(error, { id: TAB_SWITCH_ERROR_TOAST_ID });
          return;
        }
      }
      // WD-1403: 탭 전환은 독립 전환(startTransition)으로 — 빌더↔JSON 은 속성 편집기·CodeMirror 편집기를 통째로 마운트해
      // 클릭 처리 안에서 동기로 그리면 4x 저사양에서 click 이벤트가 약 630ms 걸렸다(전환으로 약 60ms).
      // 클릭 때는 아무것도 그리지 않고 새 탭 내용은 시간을 쪼개 클릭 뒤에 그려진다.
      // useTransition 의 isPending 을 상태로 쓰지 않는다 — 바뀌는 순간 큰 페이지 전체가 클릭 처리 중 한 번 더 동기 렌더돼 이득이 깎인다(360~384ms 측정).
      requestedTabRef.current = next;
      // JSON→빌더 전환은 위에서 지금 글을 검사했다 — 전환이 그려지기 전(4x 에서 수백 ms)에 친 글자가 못 받는 글이면
      // 트리에 없어 다음 트리 변경 때 structureJson 이 다시 만들어지며 사라진다. 그동안 편집기를 잠그고(inert), 다시 JSON 을 고르면 푼다.
      if (next === 'builder') jsonPaneRef.current?.setAttribute('inert', '');
      else jsonPaneRef.current?.removeAttribute('inert');
      startTransition(() => setActiveTab(next));
    },
    [activeTab, structureJson],
  );

  /**
   * 전환이 그려지기 전에 옛 탭(지금 그려진 탭)을 다시 고르는 동작이면 그 탭으로 되돌린다 — Radix 는 이 동작을 무시한다.
   * @param tabValue 사용자가 고른 탭(마우스·키보드 어느 쪽이든)
   */
  const revertPendingTab = (tabValue: 'builder' | 'json') => {
    if (tabValue === activeTab && requestedTabRef.current !== tabValue) {
      handleTabChange(tabValue);
    }
  };


  /**
   * 서버 검증 400 의 필드 오류를 이름·설명 입력 아래로 옮긴다(WD-501, WD-270 패턴) — 토스트로만 띄우면 어느 칸인지 모른다.
   * 폼에 입력이 없는 필드(섹션·스타일)의 문구(root)는 지금처럼 토스트로 띄운다 — 폼 안에 두면 섹션을 고쳐도 지워지지 않고
   * 섹션 편집기 쪽으로 스크롤해 있으면 보이지 않는다.
   * @returns 처리했으면 true — 호출부는 자체 폴백 토스트를 건너뛴다.
   */
  const applyTemplateFieldErrors = (err: unknown) =>
    applyDuplicateNameError(form.setError, err) ||
    applyFieldErrors<ReportTemplateFormValues>(
      err,
      (name, error, options) => (name === 'root' ? toast.error(error.message) : form.setError(name, error, options)),
      TEMPLATE_FORM_FIELDS,
    );

  /**
   * 새 양식 만들기 — mutate 콜백은 화면이 언마운트되면 불리지 않아 promise 를 기다린다.
   * 떠났으면 이름을 넣어 알리기만 하고, 화면 이동·칸 오류는 하지 않는다 (WD-1903)
   */
  const createNewTemplate = async (payload: Parameters<typeof createMutation.mutateAsync>[0]) => {
    const stillHere = markHere();
    let created: ReportTemplate;
    try {
      created = await createMutation.mutateAsync(payload);
    } catch (err) {
      const away = !stillHere();
      if (!away && applyTemplateFieldErrors(err)) return;
      // 서버의 이름 중복 문구(「다른 이름을 입력하세요」)는 떠난 화면의 이름 칸을 가리켜 쓰지 않는다
      if (away && isDuplicateName(err)) {
        toast.error(`「${payload.name}」 리포트 양식을 만들지 못했습니다 — 같은 이름의 양식이 이미 있습니다.`);
        return;
      }
      notifyActionFailure(err, payload.name, '리포트 양식 생성에 실패했습니다.', away);
      return;
    }
    if (!stillHere()) {
      toast.success(`「${payload.name}」 리포트 양식이 생성되었습니다.`);
      return;
    }
    toast.success('리포트 양식이 생성되었습니다.');
    // 저장 성공 → dirty 해제 후 신규 템플릿 상세로 이동 (이슈 #58)
    setIsDirty(false);
    setIsEditing(false);
    navigate(`/ai-insights/templates/${created.id}`);
  };

  /** 떠난 뒤 온 수정 실패 알림 — 충돌 창·칸 오류를 보일 화면이 없어 이름을 넣은 토스트로만 알린다 (WD-1903) */
  const notifyUpdateFailureAway = (err: unknown, savedName: string, newName: string) => {
    if (isNotFoundError(err)) {
      toast.error(`「${savedName}」 ${TEMPLATE_NOT_FOUND_MESSAGE}`);
    } else if (isEditConflict(err)) {
      // 서버 문구(「다시 불러온 뒤 저장하세요」)는 사라진 편집 화면을 가리켜 쓰지 않는다
      toast.error(`「${savedName}」 리포트 양식을 저장하지 못했습니다 — 편집하는 동안 다른 곳에서 변경되었습니다.`);
    } else if (isDuplicateName(err)) {
      toast.error(`「${savedName}」 리포트 양식을 저장하지 못했습니다 — 「${newName}」 양식이 이미 있습니다.`);
    } else {
      notifyActionFailure(err, savedName, '리포트 양식 수정에 실패했습니다.', true);
    }
  };

  /**
   * 기존 양식 저장 — 만들기처럼 promise 를 기다려, 떠난 뒤에도 결과를 이름과 함께 알린다 (WD-1903).
   * 실패는 여기서 모두 처리하고 던지지 않는다 — 충돌 창이 저장 끝까지 잠기게 호출부가 이 promise 를 기다린다(WD-678).
   */
  const updateTemplate = async (id: number, data: UpdateReportTemplateRequest & { name: string }) => {
    const stillHere = markHere();
    // 실패하면 서버에는 옛 이름이 남으므로 실패 알림은 누를 때의 저장된 이름으로 부른다
    const savedName = template?.name ?? data.name;
    let updated: UpdateReportTemplateResponse;
    try {
      updated = await updateMutation.mutateAsync({ id, data });
    } catch (err) {
      if (!stillHere()) {
        notifyUpdateFailureAway(err, savedName, data.name);
        return;
      }
      // 편집 충돌은 토스트 대신 안내 창으로 — 사용자가 다시 불러올지 덮어쓸지 고른다(WD-364)
      if (isEditConflict(err)) {
        setEditConflict(true);
        return;
      }
      // 편집 중 다른 곳에서 지워진 양식(WD-1500) — 일반 실패 토스트로는 다시 눌러도 같은 실패만 반복된다.
      // 찾을 수 없다고 알리고 떠나기 가드로 목록 이동을 묻는다. 「취소」로 남으면 배너·꺼진 저장이 상태를 알린다.
      if (isNotFoundError(err)) {
        setDeletedWhileEditing(true);
        notifyGoneWhileEditing();
        return;
      }
      if (applyTemplateFieldErrors(err)) return;
      handleApiError(err, '리포트 양식 수정에 실패했습니다.');
      return;
    }
    if (!stillHere()) {
      toast.success(`「${data.name}」 리포트 양식이 수정되었습니다.`);
      return;
    }
    // 새 버전을 바로 기준으로 삼는다 — 재조회를 기다리면 그 사이 다시 고쳐 저장할 때 자기 저장과 충돌한다.
    // 본문이 없으면(옛 서버·204 모킹) null — 다음 저장은 비교 없이 나간다(자기 충돌보다 안전한 쪽)
    setBaseUpdatedAt(updated?.updatedAt ?? null);
    setEditConflict(false);
    toast.success('리포트 양식이 수정되었습니다.');
    // 수정 성공 → dirty 해제 후 읽기 모드로 복귀 (이슈 #58)
    setIsDirty(false);
    setIsEditing(false);
  };

  /** force: 기준 버전을 보내지 않아 서버가 비교하지 않는다 — 편집 충돌 뒤 「내 변경으로 덮어쓰기」(WD-364) */
  const submitTemplate = (force: boolean) => form.handleSubmit((values) => {
    // JSON 탭 활성 시 현재 structureJson을 파싱하여 sections 반영 (#37)
    let resolvedSections = tree.sections;
    if (activeTab === 'json') {
      if (jsonParseError) {
        toast.error(jsonParseError.message);
        return;
      }
      resolvedSections = parseTemplateSections(structureJson) ?? [];
    }

    // 형태·라벨·타입(WD-1625) → key 형식·중복(#36, #38, #361) 순으로 검사한다 — 편집기 아래 안내(jsonSectionError)와 같은 함수다.
    // 깊은 중첩에서 던져도 화면이 무너지지 않게 감싼 함수다(WD-1626)
    const problem = findSaveProblem(resolvedSections);
    if (problem) {
      toast.error(problem.message);
      // JSON 탭은 편집기 아래 안내가 그 역할이라 빌더 탭에서만 옮긴다
      if (activeTab === 'builder') revealProblem(problem);
      return;
    }

    // 비운 설명·작성 스타일은 빈 문자열로 보낸다 — 필드를 빼면 서버는 "바꾸지 않음"으로 받아 옛 값이 남는다 (WD-135).
    // 서버가 빈 값을 NULL 로 저장한다.
    const payload = {
      name: values.name,
      description: values.description ?? '',
      sections: resolvedSections,
      style: styleText.trim(),
    };

    // isNew 가 false 인 수정 분기에서는 templateId 가 number 로 좁혀진다 — 0 같은 대체값이 나갈 수 없다(WD-652)
    if (isNew) {
      return createNewTemplate(payload);
    } else {
      // 단건(전체 양식)을 못 받은 요약 폴백이면 저장하지 않는다 — 빈 섹션·스타일이 덮어써지는 것을 막는 마지막 방어(WD-1209).
      // 버튼을 꺼도 단축 경로·경합으로 들어올 수 있어 여기서도 막는다.
      if (isSummaryOnly) {
        toast.error('양식 전체를 아직 불러오지 못해 저장할 수 없습니다.');
        return;
      }
      // 편집 기준 버전(WD-364) — 그 사이 다른 곳에서 저장됐으면 서버가 409 EDIT_CONFLICT 로 거부한다
      return updateTemplate(templateId, force ? payload : { ...payload, expectedUpdatedAt: baseUpdatedAt });
    }
  });
  const handleSave = submitTemplate(false);

  /**
   * 편집 충돌의 「다시 불러오기」(WD-364) — 최신 양식을 서버에서 새로 받아 이름·설명·섹션·스타일·기준 버전을 그것으로 바꾸고 내 변경을 버린다.
   * 편집 중에는 위 동기화가 섹션을 다시 채우지 않으므로 직접 채운다. 편집 모드는 유지해 이어 고칠 수 있게 한다.
   */
  const handleReloadLatest = async () => {
    if (isNew) return;
    setIsReloading(true);
    try {
      const latest = await fetchLatestTemplate(templateId);
      // 그사이 충돌 창이 닫혔다(WD-1740)
      if (!latest) return;
      form.reset({ name: latest.name, description: latest.description ?? '' });
      const sections = Array.isArray(latest.sections) ? latest.sections : [];
      setStructureJson(serializeTemplateStructure(sections));
      setStyleText(latest.style ?? '');
      tree.setSections(sections);
      setActiveTab('builder');
      requestedTabRef.current = 'builder';
      setPrevTemplate(latest);
      setBaseUpdatedAt(latest.updatedAt);
      setIsDirty(false);
      setEditConflict(false);
    } catch (error) {
      // 지워진 양식(404)은 저장 404 와 똑같이 바로 알린다(WD-2063) — 상세를 다시 읽어 확인하면 재시도까지 2초 남짓 충돌 창이 남는다.
      // 일반 오류 알림보다 먼저 본다 — 뒤에 두면 같은 뜻의 토스트가 두 개 뜬다
      if (isNotFoundError(error)) {
        setDeletedWhileEditing(true);
        notifyGoneWhileEditing();
        return;
      }
      handleApiError(error, '최신 내용을 불러오지 못했습니다.');
      // 직접 조회는 상세 쿼리를 오류 상태로 만들지 않아 403 이면 상세를 다시 읽는다. 기다려서 충돌 창을 잠가 둬 덮어쓰기를 막는다(WD-1740)
      if (isForbiddenError(error)) await refetchDirect();
    } finally {
      setIsReloading(false);
    }
  };

  const handleDelete = async () => {
    // 새 양식 화면에는 삭제 버튼이 없지만, 이 검사로 아래 templateId 가 number 로 좁혀져 타입으로도 막힌다(WD-652)
    if (isNew) return;
    setDeleteDialogOpen(false);
    // 응답이 온 뒤에는 화면이 없을 수 있어 이름은 누를 때 잡는다. 요청을 보내고 떠나도 알리게 promise 를 기다린다 (WD-1903)
    const name = template?.name ?? '';
    try {
      await deleteMutation.mutateAsync(templateId);
    } catch (err) {
      const away = !isAtTemplate(templateId);
      // 이미 지워진 양식(WD-1500) — 지우려던 대상이 없으니 결과는 같다. 실패가 아니라 「찾을 수 없음」으로 알리고 목록으로 보낸다.
      // 목록 캐시는 훅이 무효화하므로 지워진 양식이 목록에 다시 보이지 않는다. 떠났으면 옮기지 않는다.
      if (isNotFoundError(err)) {
        if (away) toast.error(`「${name}」 ${TEMPLATE_NOT_FOUND_MESSAGE}`);
        else notifyTemplateNotFound(navigate);
        return;
      }
      notifyActionFailure(err, name, '리포트 양식 삭제에 실패했습니다.', away);
      return;
    }
    if (!isAtTemplate(templateId)) {
      toast.success(`「${name}」 리포트 양식이 삭제되었습니다.`);
      return;
    }
    toast.success('리포트 양식이 삭제되었습니다.');
    // replace — push 면 뒤로 가기가 지운 양식 주소로 돌아가 「찾을 수 없습니다」가 뜬다 (WD-1903)
    navigate('/ai-insights/templates', { replace: true });
  };

  /**
   * 양식 복제 — 서버에 복제 API 가 없어 이름을 웹이 만들어 일반 생성 API 로 보낸다. 「<이름> (복사본)」이 이미 있으면(409 DUPLICATE_NAME)
   * 「(복사본 2)」… 로 번호를 올려 다시 시도한다(WD-824). 200자에 가까운 이름도 접미사가 들어갈 만큼 잘라 보낸다(WD-430).
   */
  const handleClone = async () => {
    if (!template) return;
    // 요약 폴백(단건 미수신)이면 빈 섹션·스타일로 복제되므로 막는다 — 버튼 비활성의 마지막 방어(WD-1209)
    if (isSummaryOnly) {
      toast.error('양식 전체를 아직 불러오지 못해 복제할 수 없습니다.');
      return;
    }
    const stillHere = markHere();
    editedSinceCloneRef.current = false;
    let created: ReportTemplate;
    try {
      created = await createWithUniqueCloneName(template.name, '복사본', (name) =>
        createMutation.mutateAsync({
          name,
          description: template.description ?? undefined,
          sections: Array.isArray(template.sections) ? template.sections : [],
          style: template.style ?? undefined,
        }),
        proactiveApi.getAllTemplateNames,
      );
    } catch (err) {
      notifyActionFailure(err, template.name, '리포트 양식 복제에 실패했습니다.', !stillHere());
      return;
    }
    toast.success(`"${created.name}" 리포트 양식이 복제되었습니다.`);
    // 떠났거나 기다리는 동안 편집을 시작했으면 끌고 가지 않는다 — 쓰던 값이 확인 없이 사라진다 (WD-1903)
    if (stillHere() && !editedSinceCloneRef.current) navigate(`/ai-insights/templates/${created.id}`);
  };

  // 편집 취소 본 동작 — 폼/구조/스타일/탭 초기화 (이슈 #58: dirty 가드 분리)
  const performCancelEdit = useCallback(() => {
    if (template) {
      form.reset({ name: template.name, description: template.description ?? '' });
      const sections = Array.isArray(template.sections) ? template.sections : [];
      setStructureJson(serializeTemplateStructure(sections));
      setStyleText(template.style ?? '');
      tree.setSections(sections);
      // 화면을 캐시의 양식으로 되돌렸으니 기준도 그 버전이다(WD-364)
      setBaseUpdatedAt(template.updatedAt);
    }
    setActiveTab('builder');
    requestedTabRef.current = 'builder';
    setIsEditing(false);
    setIsDirty(false);
  }, [form, template, tree]);

  // 취소 버튼 클릭 — dirty면 다이얼로그 표시, 아니면 즉시 취소 (이슈 #58)
  const handleCancelEdit = () => {
    if (isDirty) {
      setLeaveAction('cancel-edit');
      setLeaveDialogOpen(true);
    } else {
      performCancelEdit();
    }
  };

  // 다이얼로그에서 '이탈' 클릭 — leaveAction에 따라 분기 (이슈 #58)
  const handleLeaveConfirm = () => {
    setLeaveDialogOpen(false);
    setIsDirty(false);
    if (leaveAction === 'back') {
      navigate('/ai-insights/templates');
    } else {
      performCancelEdit();
    }
  };

  // 훅은 조건부 return 이전에 반드시 호출해야 한다 (Rules of Hooks 준수)
  const isBuiltin = template?.builtin ?? false;
  // 요약 폴백 안내가 말할 꺼진 동작(WD-1209) — 머리 버튼 노출 규칙(쓸 권한, 기본 양식은 복제만)과 같게 정한다. 쓸 권한이 없으면 말하지 않는다
  const summaryBlockedActions = canWrite ? (isBuiltin ? '복제' : '편집·복제') : null;
  const sections = useMemo(() => parseTemplateSections(structureJson) ?? [], [structureJson]);

  // 이 템플릿을 참조하는 스마트 작업 목록 (#364)
  const affectedJobs = useMemo(
    () => (isNew ? [] : allJobs.filter((j) => j.templateId === templateId)),
    [allJobs, isNew, templateId],
  );

  // 안내 분기(오프라인·403·쓰기 권한 없음)의 「목록으로」가 함께 쓰는 이동 (WD-1198 정리)
  const goToList = () => navigate('/ai-insights/reports?tab=templates');

  // 새 템플릿 화면은 권한을 알기 전까지 빌더를 그리지 않는다 — 조회 전용 사용자에게 폼이 잠깐 비쳤다 사라지지 않게 한다.
  // 멈춘 채 요약 폴백을 이미 그렸으면(WD-1209) 재연결 뒤 단건을 받는 동안에도 골격으로 갈아 끼우지 않는다 — 화면·열린 삭제 확인이 깜빡이며 사라지지 않게.
  // 권한 조회가 오프라인으로 멈춘 새 양식 화면은 골격이 끝나지 않으므로 연결 대기 안내를 보인다(WD-1234) — 연결되면 자동 재조회로 풀린다.
  if (isNew && isPermissionsLoading && isPermissionsOfflinePaused) {
    return (
      <TemplateNoticeShell title="새 리포트 양식" onBack={goToList}>
        <ConnectionWaitingNotice message={PERMISSIONS_OFFLINE_MESSAGE} data-testid="template-permission-offline" />
      </TemplateNoticeShell>
    );
  }

  if ((!isNew && isLoading && !(summaryShownWhilePaused && template)) || (isNew && isPermissionsLoading)) {
    return (
      <div className="space-y-6" data-testid="template-detail-skeleton">
        <div className="h-8 w-64 bg-muted animate-pulse rounded" />
        <div className="h-96 bg-muted animate-pulse rounded" />
      </div>
    );
  }

  // 오프라인이라 양식을 못 받는 중 — 403 분기와 같은 머리 아래 연결 대기 안내(role=status)를 보인다 (WD-1198).
  // 연결되면 TanStack Query 가 자동 재조회해 이 분기가 저절로 풀린다.
  if (isOfflinePaused) {
    return (
      <TemplateNoticeShell title="리포트 양식" onBack={goToList}>
        <ConnectionWaitingNotice message={offlineMessage('리포트 양식을')} data-testid="template-offline" />
      </TemplateNoticeShell>
    );
  }

  // 조회 권한이 없으면 복제·편집·삭제 버튼과 쓰기 안내 없이 권한 안내만 보인다 (WD-137).
  if (!isNew && isForbiddenDirect) {
    return (
      <TemplateNoticeShell title="리포트 양식" onBack={goToList}>
        <ProactiveReadForbiddenNotice subject="리포트 양식" testId="template-forbidden" />
      </TemplateNoticeShell>
    );
  }

  // 쓰기 권한 없이 /ai-insights/templates/new 로 직접 들어오면 저장할 수 없는 빌더 대신 안내만 보인다(WD-133).
  if (isNew && !canWrite) {
    return (
      <TemplateNoticeShell title="새 리포트 양식" onBack={goToList}>
        <ProactiveWriteNotice subject="리포트 양식" testId="template-readonly-notice" />
        <Button variant="outline" size="sm" onClick={goToList}>
          <ArrowLeft className="h-4 w-4" />
          목록으로 돌아가기
        </Button>
      </TemplateNoticeShell>
    );
  }

  // 제출 버튼 한 벌 — 헤더(기존 양식 편집)와 신규 폼 하단 바가 같은 선언을 쓴다(WD-1524).
  // 같은 블록을 두 곳에 붙여 그리면 「만들기」가 2개가 되어 Playwright strict mode 단언이 깨진다 —
  // 선언은 한 번만 두고 isNew 로 렌더 자리를 갈라, 한 화면에 항상 1개만 그린다.
  // isValid: 이름 필드가 비어 있으면 생성/저장 버튼 비활성화(WD-812)
  const submitActions = (
    // 진행 중 잠금은 pending — disabled 면 누른 버튼의 초점이 body 로 떨어진다(WD-1932)
    <PendingButton
      variant="default"
      size="sm"
      onClick={handleSave}
      pending={isSaving}
      disabled={!form.formState.isValid || isGone}
    >
      {isSaving ? (isNew ? '만드는 중...' : '저장 중...') : isNew ? '만들기' : '저장'}
    </PendingButton>
  );

  return (
    <div className="space-y-6">
      {/* 탭 제목에 서버에서 불러온 저장된 이름을 붙인다 (WD-534) */}
      <DetailPageTitle name={template?.name} />
      {/* 사이드바 링크 클릭 등 SPA 내부 네비게이션 가드 다이얼로그 (이슈 #552) */}
      {unsavedChangesDialog}
      {/* 헤더 */}
      {/* 좁은 화면에서 버튼 줄이 아래로 내려가 줄바꿈되게 한다 — 스마트 작업 상세와 같은 처리(WD-295) */}
      <header className="flex flex-wrap items-center justify-between gap-3">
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
            <PageHeading className="break-words">
              {isNew ? '새 리포트 양식' : (template?.name ?? '-')}
            </PageHeading>
            <div className="flex flex-wrap items-center gap-2 mt-1">
              {!isNew && template && (
                <Badge variant={isBuiltin ? 'secondary' : 'default'}>
                  {isBuiltin ? '기본' : '커스텀'}
                </Badge>
              )}
              {/* 미저장 변경사항 표시 — ChartBuilderPage/QueryEditorPage와 동일 시각 패턴 (이슈 #58) */}
              {isDirty && (
                <span className="text-xs text-muted-foreground flex items-center gap-1">
                  <span className="text-muted-foreground">●</span>
                  미저장 변경사항
                </span>
              )}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* 복제(POST)·편집(PUT)·삭제(DELETE)는 모두 쓰기 권한이 있을 때만 보인다(WD-133) — 기본 템플릿의 복제도 마찬가지 */}
          {!isNew && !isEditing && canWrite && (
            <>
              <Button variant="outline" size="sm" onClick={handleClone} disabled={createMutation.isPending || isSummaryOnly || isEntryLocked}>
                <Copy className="h-3.5 w-3.5" />
                복제
              </Button>
              {!isBuiltin && (
                <>
                  <Button
                    ref={editButtonRef}
                    variant="outline"
                    size="sm"
                    onClick={(e) => {
                      // WD-1403: 편집 폼·섹션 트리·속성 편집기·CodeMirror 를 클릭 처리 안에서 동기로 마운트하면
                      // 4x 저사양에서 click 이벤트가 약 900~1070ms 걸렸다 — 독립 전환으로 나눠 클릭 때는 그리지 않고 뒤에서 쪼개 그린다(약 40ms).
                      // 진행 표시(aria-busy)는 React 상태(isPending) 없이 속성만 직접 단다 — 상태를 바꾸면 큰 페이지가
                      // 클릭 중 한 번 더 동기 렌더돼 이득이 깎인다(184~224ms 측정). 버튼은 편집이 켜지면 언마운트되므로 되돌릴 필요가 없고,
                      // 취소·저장 뒤 다시 그려진 새 버튼에는 속성이 없다.
                      e.currentTarget.setAttribute('aria-busy', 'true');
                      editedSinceCloneRef.current = true;
                      startTransition(() => setIsEditing(true));
                    }}
                    disabled={isSummaryOnly || isGone || isEntryLocked}
                  >
                    <Pencil className="h-3.5 w-3.5" />
                    편집
                  </Button>
                  <Button
                    variant="destructive"
                    size="sm"
                    onClick={() => setDeleteDialogOpen(true)}
                    disabled={isEntryLocked}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    삭제
                  </Button>
                </>
              )}
            </>
          )}
          {/* 신규 폼의 제출은 하단 액션 바가 맡는다(WD-1524) — 신규일 때는 이 자리(헤더)를 그리지 않아
              「만들기」가 헤더·하단 두 곳에 렌더되지 않는다(중복이면 strict mode 단언이 깨진다). */}
          {isEditing && !isNew && (
            <>
              {/* 저장 중에는 취소도 잠근다 — 보낸 요청은 되돌릴 수 없다(WD-1932) */}
              <PendingButton variant="ghost" size="sm" pending={isSaving} onClick={handleCancelEdit}>
                취소
              </PendingButton>
              {submitActions}
            </>
          )}
        </div>
      </header>

      {/* 삭제·재조회 실패 안내(WD-1500) — 편집 중 다른 곳에서 양식이 지워졌거나(404) 최신 내용을 받지 못한(500·네트워크) 뒤 확인 창에서
          「취소」로 남았을 때 이 상태를 계속 알린다. 404 는 다시 불러와도 같으므로 「다시 불러오기」를 두지 않는다.
          목록 이동은 편집 중이면 떠나기 확인을 거친다. */}
      {/* staysAfterNotice·deletedWhileEditing(저장 404 는 편집 중에만 일어나 깨끗한 폼의 이동과 겹치지 않는다): 깨끗한 폼은 replace 로 바로 목록에 가므로 이동 직전 한 프레임 배너가 보이거나 낭독되지 않게, 편집 중이라 확인 창을 띄운 뒤(「취소」로 남은 상태)에만 보인다. */}
      {(staysAfterNotice || deletedWhileEditing) && (isGone || isRefetchFailed) && (
        <InlineBanner
          variant="warning"
          icon={<AlertTriangle />}
          actions={
            <>
              {!isGone && (
                // 진행 중 잠금은 pending — disabled 면 누른 버튼의 포커스가 body 로 떨어진다(WD-637)
                <PendingButton
                  size="sm"
                  variant="outline"
                  pending={isFetchingDirect}
                  // 사용자가 누른 재시도의 실패는 직접 알린다 — 실패 알림은 실패 구간당 한 번이라 effect 가 다시 알리지 않는다
                  onClick={() =>
                    void refetchDirect().then((result) => {
                      if (!result.isError) return;
                      // 그사이 지워진 양식이면(404) 「잠시 후 다시 시도」가 아니라 없는 양식 안내를 한다
                      if (isNotFoundError(result.error)) toastTemplateNotFound();
                      else toast.error('리포트 양식을 다시 불러오지 못했습니다. 잠시 후 다시 시도하세요.');
                    })
                  }
                >
                  다시 불러오기
                </PendingButton>
              )}
              <Button ref={goneBannerActionRef} size="sm" variant="outline" onClick={leaveToList}>
                목록으로
              </Button>
            </>
          }
        >
          {isGone
            ? '이 리포트 양식은 삭제되었거나 볼 수 없게 되었습니다. 화면은 마지막으로 불러온 내용입니다.'
            : '최신 리포트 양식을 불러오지 못했습니다. 화면이 실제 내용과 다를 수 있습니다.'}
        </InlineBanner>
      )}

      {/* 요약 폴백 안내(WD-1209) — 섹션·스타일을 아직 못 받아 편집·복제가 꺼진 이유를 알린다. 오프라인이면 연결 안내, 아니면 받는 중 안내.
          옆 연결 대기 안내(template-offline)처럼 DelayedStatus 로 감싸 짧은 끊김에 바로 낭독되지 않게 한다 — 늦추는 것은 낭독뿐이고 문구·점선 칸은 처음부터 보인다. */}
      {isSummaryOnly && (
        <div
          data-testid="template-summary-only"
          className="rounded-md border border-dashed p-3 text-sm text-muted-foreground"
        >
          <DelayedStatus>{summaryOnlyNotice(pausedDirect.offline, summaryBlockedActions)}</DelayedStatus>
        </div>
      )}

      {/* 조회만 가능한 사용자에게 버튼이 없는 이유를 알린다 — 권한을 불러오는 중에는 깜빡이지 않게 숨긴다. */}
      {!isPermissionsLoading && !canWrite && (
        <ProactiveWriteNotice subject="리포트 양식" testId="template-readonly-notice" />
      )}

      {/* 메타 정보 (읽기 모드) */}
      {!isNew && !isEditing && template && (
        <div className="space-y-1">
          <div className="text-sm text-muted-foreground flex gap-4">
            {/* 긴 설명이 헤더를 무한정 늘리지 않도록 2줄로 제한하고, title로 전체 텍스트를 확인할 수 있게 한다 */}
            {template.description && (
              <span className="line-clamp-2 min-w-0 flex-1" title={template.description}>
                {template.description}
              </span>
            )}
            <span className="shrink-0">생성: {parseUtcDate(template.createdAt).toLocaleDateString('ko-KR')}</span>
            <span className="shrink-0">수정: {parseUtcDate(template.updatedAt).toLocaleDateString('ko-KR')}</span>
          </div>
          {template.style && (
            <div className="text-sm text-muted-foreground">
              <span className="font-medium text-foreground">스타일: </span>
              {/* 줄바꿈 없는 긴 텍스트가 뷰포트 밖으로 잘려 사라지지 않도록 줄바꿈 허용 + 2줄 제한 */}
              <span className="line-clamp-2 break-words" title={template.style}>
                {template.style}
              </span>
            </div>
          )}
        </div>
      )}

      {/* 이름/설명 편집 (편집 모드) */}
      {isEditing && (
        <Card
          ref={(el) => {
            editRegionRef.current = el;
          }}
        >
          <CardContent className="pt-6">
            <div className="grid grid-cols-2 gap-4">
              {/* 필수 표시(*)·오류·안내 연결을 FormField 에 맡긴다(WD-812) — 오류 문구도 이름 칸에 이어진다 */}
              <FormField
                label="이름"
                htmlFor="tpl-name"
                required
                error={form.formState.errors.name?.message}
                hint={showNameHint ? '이름을 입력하면 만들 수 있습니다.' : undefined}
              >
                <Input
                  id="tpl-name"
                  {...form.register('name', {
                    onChange: markDirty,
                  })}
                  placeholder="리포트 양식 이름"
                  // 저장·만들기 중에 쓴 값은 응답 뒤 말없이 사라진다 — 읽기 전용으로 잠근다(초점 유지, WD-1932)
                  readOnly={isSaving}
                  className="read-only:opacity-50"
                />
              </FormField>
              <div className="space-y-2">
                <Label htmlFor="tpl-desc">설명 (선택)</Label>
                <Input
                  id="tpl-desc"
                  {...form.register('description', {
                    onChange: markDirty,
                  })}
                  placeholder="리포트 양식 설명을 입력하세요"
                  readOnly={isSaving}
                  className="read-only:opacity-50"
                />
                {form.formState.errors.description && (
                  <p className="text-sm text-destructive">{form.formState.errors.description.message}</p>
                )}
              </div>
              <div className="col-span-2 space-y-2">
                <Label htmlFor="tpl-style">작성 스타일 (선택)</Label>
                <Textarea
                  id="tpl-style"
                  value={styleText}
                  onChange={(e) => handleStyleTextChange(e.target.value)}
                  placeholder="AI가 리포트를 작성할 때의 스타일을 기술하세요 (예: 경영진 보고서 스타일, 기술 분석 스타일 등)"
                  rows={2}
                  readOnly={isSaving}
                  className="read-only:opacity-50"
                />
              </div>
            </div>
          </CardContent>
        </Card>
      )}

      {/* 본문: 편집 모드 = 빌더 2-column, 읽기 모드 = 미리보기 */}
      {isEditing ? (
        // 저장·만들기 중에는 섹션 영역 전체를 누르지도 초점이 들어가지도 않게 한다(WD-1932).
        // 흐림에 `inert:` 변형을 쓰지 않는다 — 조상이 inert 여도 걸려, 확인 창만 열어도 흐려진다
        <div className={cn('grid grid-cols-1 lg:grid-cols-5 gap-6', isSaving && 'opacity-50')} inert={isSaving}>
          {/* Left column: meta + tree builder */}
          <div className="lg:col-span-2 space-y-4">
            {/* 고정 높이는 두 열일 때만 — 한 열에서는 섹션 수만큼만 차지해 빈 공간이 편집 칸을 밀어내지 않는다(WD-376) */}
            <Card ref={treeCardRef} className="lg:h-[calc(100vh-320px)] lg:min-h-[400px]">
              <SectionTreeBuilder
                sections={tree.sections}
                selectedRowId={tree.selectedRowId}
                collapsedRowIds={tree.collapsedRowIds}
                flatItems={tree.flatItems}
                onSelect={handleSelectSection}
                onMove={(...args) => {
                  markDirty();
                  tree.moveSection(...args);
                }}
                onAdd={(...args) => {
                  markDirty();
                  tree.addSection(...args);
                }}
                onRemove={(...args) => {
                  markDirty();
                  tree.removeSection(...args);
                }}
                onToggleCollapse={tree.toggleCollapsed}
                locked={isSaving}
                canEdit={canEditTree}
              />
            </Card>
          </div>

          {/* Right column: Builder/JSON tabs */}
          <div ref={sectionEditorRef} className="lg:col-span-3 scroll-mt-16">
            <Tabs value={activeTab} onValueChange={handleTabChange}>
              <TabsList>
                {/* 탭 전환이 전환(startTransition)이라 그려지기 전까지 Tabs 의 값은 옛 탭이다 — 그 옛 탭을 다시 고르는 동작(=되돌리기)은
                    Radix 가 「이미 선택됨」으로 보고 onValueChange 를 부르지 않으므로 여기서 직접 처리한다(WD-1403).
                    Radix 가 탭을 고르는 세 경로(마우스 mousedown·키보드 화살표로 초점 이동·Enter/Space)를 모두 덮는다(리뷰 후속).
                    다른 탭을 고르는 보통 동작은 Radix 가 handleTabChange 를 부르니 겹쳐 부르지 않게 옛 탭일 때만 본다. */}
                {(['builder', 'json'] as const).map((tabValue) => {
                  const guard = guardTab(tabValue);
                  return (
                    <TabsTrigger
                      key={tabValue}
                      value={tabValue}
                      onMouseDown={(e) => {
                        if (e.button === 0 && !e.ctrlKey) revertPendingTab(tabValue);
                      }}
                      {...guard}
                      onFocus={(e) => {
                        // 가드가 막은 초점(토스트가 되돌린 것)으로는 되돌리기도 하지 않는다(WD-1902)
                        guard.onFocus(e);
                        if (!e.defaultPrevented) revertPendingTab(tabValue);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') revertPendingTab(tabValue);
                      }}
                    >
                      {tabValue === 'builder' ? '빌더' : 'JSON'}
                    </TabsTrigger>
                  );
                })}
              </TabsList>
              <TabsContent value="builder" className="mt-4">
                <SectionPropertyEditor
                  section={tree.selectedSection}
                  labelInputRef={labelInputRef}
                  keyInputRef={keyInputRef}
                  isDuplicateKey={!!tree.selectedSection && isDuplicateSectionKey(tree.selectedSection.key, tree.sections)}
                  onUpdate={(patch) => {
                    if (tree.selectedRowId) {
                      markDirty();
                      // WD-1265: 선택이 key 가 아니라 행 id 라 key 를 바꿔도 같은 행을 계속 가리킨다 —
                      // 예전 #535 의 「key 바뀌면 선택 key 따라가기」는 필요 없어 지웠다.
                      tree.updateSection(tree.selectedRowId, patch);
                    }
                  }}
                />
              </TabsContent>
              <TabsContent value="json" className="mt-4">
                <Card>
                  <CardHeader>
                    {/* WD-811 — 섹션 제목을 데이터셋 상세와 같은 h2 20px 로 통일 */}
                    <h2 data-slot="card-title" className="text-xl leading-7 font-semibold">섹션 구조 (JSON)</h2>
                  </CardHeader>
                  <CardContent>
                    <div ref={jsonPaneRef}>
                      <TemplateJsonEditor
                        value={structureJson}
                        onChange={handleStructureJsonChange}
                        errorMessage={jsonParseError?.message ?? jsonSectionError ?? undefined}
                        readonly={false}
                      />
                    </div>
                  </CardContent>
                </Card>
              </TabsContent>
            </Tabs>
          </div>
        </div>
      ) : isSummaryOnly ? null : (
        // 요약 폴백(WD-1209)에서는 섹션 구조·미리보기를 그리지 않는다 — 빈 JSON·「섹션이 없습니다」가 양식이 빈 것처럼 보이기 때문
        <div className="grid grid-cols-1 lg:grid-cols-5 gap-6">
          <div className="lg:col-span-3">
            {/* h-full — 같은 행 우측 미리보기 카드가 더 높아도 좌측 카드가 행 높이를 채워 아래 변이 맞는다(우측과 동일, WD-1365) */}
            <Card className="h-full">
              <CardHeader>
                {/* 같은 h2 20px 섹션 제목 (WD-811) */}
                <h2 data-slot="card-title" className="text-xl leading-7 font-semibold">섹션 구조</h2>
              </CardHeader>
              <CardContent>
                <TemplateJsonEditor
                  value={structureJson}
                  onChange={setStructureJson}
                  readonly
                />
              </CardContent>
            </Card>
          </div>
          <div className="lg:col-span-2">
            <Card className="h-full">
              {/* WD-1364: 제목을 좌측 카드와 같은 CardHeader 안에 둔다 — CardContent 의 pt-6 + h2 mb-4 로 직접 쌓으면 좌측 제목보다 24px 아래에 놓인다 */}
              <CardHeader>
                {/* 같은 h2 20px 섹션 제목 (WD-811) */}
                <h2 data-slot="card-title" className="text-xl leading-7 font-semibold">섹션 구조 미리보기</h2>
              </CardHeader>
              <CardContent>
                {/* 빈 섹션 안내는 헤더 「편집」을 누를 수 있을 때만 넘긴다 — 버튼이 없는 조회 전용·기본 양식이나 버튼이 꺼진 지워진 양식에서 누르라고 하지 않게(WD-1949).
                    저장·삭제를 기다리는 동안(isEntryLocked)은 잠깐이라 안내가 깜빡이지 않게 그대로 둔다 */}
                <SectionPreview
                  sections={sections}
                  emptyHint={canWrite && !isBuiltin && !isGone ? '「편집」을 눌러 섹션을 추가해보세요.' : undefined}
                />
              </CardContent>
            </Card>
          </div>
        </div>
      )}

      {/* 신규 폼 하단 액션 바 — 헤더가 스크롤아웃돼 제출이 불가능하다(WD-1524) — 데이터셋 생성과 같은 하단 버튼 패턴.
          제출 힌트는 따로 없다(이름 안내는 칸 아래에 있다) — 만들기 한 개만 위 submitActions 를 그대로 그려
          같은 블록이 두 곳에 렌더되지 않는다.
          좁은 화면에서 줄바꿈·정렬을 잃지 않게(WD-1524 리뷰 지적) — 스마트 작업 하단 바와 통일. */}
      {isNew && (
        <div className="flex flex-wrap items-center gap-2" data-testid="template-create-bottom-action">
          {submitActions}
          {/* 취소는 헤더 뒤로가기(aria-label 목록으로)와 같은 handleBackClick — 떠나기 가드를 그대로 지난다.
              높이는 submitActions 의 만들기(size="sm")와 같도록 sm — 두 버튼이 다른 높이로 나란히 보이지 않게 */}
          <PendingButton variant="outline" size="sm" pending={isSaving} onClick={handleBackClick}>
            취소
          </PendingButton>
        </div>
      )}

      {/* 삭제 확인 다이얼로그 */}
      <Dialog open={deleteDialogOpen} onOpenChange={setDeleteDialogOpen}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>리포트 양식 삭제</DialogTitle>
            <DialogDescription className="sr-only">리포트 양식을 삭제합니다. 되돌릴 수 없습니다.</DialogDescription>
          </DialogHeader>
          {/*
            삭제 영향 범위 고지 (#364) — 삭제를 막지는 않는다(FK가 SET NULL이라 DB도 허용).
            대신 어떤 템플릿인지와, 이 템플릿을 쓰는 작업이 기본 형식으로 전환된다는 사실을 알린다.
          */}
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">
              {template?.name ? `"${template.name}" 리포트 양식을 삭제하시겠습니까? 되돌릴 수 없습니다.` : '이 리포트 양식을 삭제하시겠습니까? 되돌릴 수 없습니다.'}
            </p>
            {affectedJobs.length > 0 && (
              // WD-632·WD-648: inline-block 인 작업명 버튼은 최소 내용 폭까지 넓어지므로 버튼에만 wrap-anywhere 를 준다.
              <div className="rounded-md border border-destructive/40 bg-destructive/5 p-3" data-testid="template-delete-impact">
                <p className="text-sm font-medium text-destructive">
                  이 양식을 사용하는 스마트 작업 {affectedJobs.length}개가 기본 형식으로 전환됩니다.
                </p>
                {/* 글머리표는 바깥(list-outside + pl-4)에 둔다 — list-inside 면 inline-block 버튼인 긴 작업명이
                    글머리표 다음 줄로 통째로 떨어져 글머리표만 한 줄을 차지한다. 버튼의 align-top 은 여러 줄로 감긴
                    버튼의 기준선이 마지막 줄이 되어 글머리표가 맨 아래 줄에 붙는 것을 막고 첫 줄 옆에 두려는 것이다 (WD-632) */}
                <ul className="mt-2 list-outside list-disc space-y-1 pl-4 text-sm text-muted-foreground">
                  {affectedJobs.map((job) => (
                    <li key={job.id}>
                      {/* 공백 없는 긴 작업명(최대 200자)도 상자 안에서 줄바꿈해 전부 읽히게 한다 — 삭제 영향 고지이므로 자르지 않는다 (WD-558) */}
                      <button
                        type="button"
                        className="align-top text-left wrap-anywhere underline underline-offset-2 hover:text-foreground"
                        onClick={() => navigate(`/ai-insights/jobs/${job.id}`)}
                      >
                        {job.name}
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDeleteDialogOpen(false)}>취소</Button>
            <Button variant="destructive" onClick={handleDelete} disabled={isEntryLocked}>
              삭제
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/*
        이탈 확인 다이얼로그 — 뒤로가기/취소 클릭 시 dirty면 표시 (이슈 #58)
        취소 시 머무름, 확인 시 변경사항 버리고 이탈/취소 동작 실행
      */}
      {/* 편집 충돌 안내 창(WD-364) — 저장이 409 EDIT_CONFLICT 로 거부되면 뜬다 */}
      <EditConflictDialog
        open={editConflict}
        onOpenChange={(open) => {
          if (!open) setEditConflict(false);
        }}
        resourceLabel="리포트 양식"
        onReload={handleReloadLatest}
        onOverwrite={() => submitTemplate(true)()}
        pending={isSaving || isReloading}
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
