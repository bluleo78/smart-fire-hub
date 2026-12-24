import { CheckCircle2, Plug, Plus, XCircle } from 'lucide-react';
import { type KeyboardEvent, startTransition, useCallback, useEffect, useId, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';

import { apiConnectionsApi } from '@/api/api-connections';
import { PageHeading } from '@/components/PageHeading';
import { PendingButton } from '@/components/PendingButton';
import { FormField } from '@/components/ui/form-field';
import { SearchInput } from '@/components/ui/search-input';
import { SimplePagination } from '@/components/ui/simple-pagination';
import { TableEmptyRow, TableErrorRow } from '@/components/ui/table-empty';
import { TableSkeletonRows } from '@/components/ui/table-skeleton';
import {
  type ExtraHeaderRow,
  extraHeaderRowErrors,
  extraHeadersToConfig,
  focusFirstExtraHeaderError,
  withoutChangedRowErrors,
} from '@/lib/api-connection-extra-headers';
import {
  API_BASE_URL_PLACEHOLDER,
  AUTH_FIELD_KEYS,
  AUTH_TYPE_LABEL,
  AUTH_TYPE_OPTIONS,
  authNameError,
  baseUrlError,
  basicUsernameError,
  connectionNameError,
  type FieldErrors,
  focusFirstError,
  HEALTH_CHECK_PATH_HELP,
  healthCheckPathError,
  serverFieldErrors,
  withoutKeys,
} from '@/lib/api-connection-form';
import { missingSecretMessage } from '@/lib/api-connection-secret';
import {
  extractApiError,
  handleApiError,
  isForbiddenError,
  isRetryableLoadError,
  isUserSwitchedError,
  listLoadErrorProps,
} from '@/lib/api-error';
import { useE2ERenderCount } from '@/lib/e2e-render-count';
import { parseNonNegativeInt } from '@/lib/pagination';
import { hasVisibleText } from '@/lib/text-rules';
import { MAX_DESCRIPTION_LENGTH } from '@/lib/validations/description';
import type { ApiConnectionAuthType, TestConnectionResponse } from '@/types/api-connection';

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
import { Label } from '../../components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../../components/ui/select';
import {
  Table,
  TableBody,
  TableHead,
  TableHeader,
  TableRow,
} from '../../components/ui/table';
import { LIST_SYNC_INTERVAL_MS } from '../../hooks/queries/listSync';
import {
  useApiConnections,
  useApiConnectionsRefreshJob,
  useCreateApiConnection,
  useDeleteApiConnection,
  useRefreshAllApiConnections,
} from '../../hooks/queries/useApiConnections';
import { useMyPermissions } from '../../hooks/queries/useMyPermissions';
import { useCloseGeneration } from '../../hooks/useCloseGeneration';
import { useDebounceValue } from '../../hooks/useDebounceValue';
import { useLastPageInfo } from '../../hooks/useLastPageInfo';
import { hasVisibleRows, useListRetryFocus } from '../../hooks/useListRetryFocus';
import { offlineListMessage, useOfflinePaused } from '../../hooks/useOnlineStatus';
import type { CreateApiConnectionRequest } from '../../types/api-connection';
import { ApiConnectionRow } from './components/ApiConnectionRow';
import { BasicAuthFields } from './components/BasicAuthFields';
import { ExtraHeadersFields } from './components/ExtraHeadersFields';

/** 새 연결 다이얼로그에서 인라인 오류를 보일 수 있는 칸 (WD-561) — 선언 순서가 곧 화면 순서(첫 오류 포커스 기준)다. */
const CREATE_FIELD_ORDER = ['name', 'baseUrl', 'healthCheckPath', ...AUTH_FIELD_KEYS] as const;
type CreateFieldKey = (typeof CREATE_FIELD_ORDER)[number];
type CreateFieldErrors = FieldErrors<CreateFieldKey>;

/** 같은 이름의 만들기가 아직 진행 중일 때 이름 칸에 다는 안내 — 그 요청이 끝나면 지운다 (WD-1795) */
const SAME_NAME_PENDING = '같은 이름의 연결을 만드는 중입니다. 잠시 뒤 다시 시도하세요.';

/**
 * 저장 전 연결 테스트 한 번(WD-1784) — 시험한 값의 키와 그 결과를 한 덩어리로 둔다(result 가 null 이면 진행 중).
 * 키가 지금 폼 값과 같을 때만 화면에 보이므로, 값 칸마다 결과를 지우는 처리를 두지 않아도 옛 결과가 새 값 옆에 남지 않는다.
 */
interface DryRun {
  key: string;
  result: TestConnectionResponse | null;
}

/**
 * (WD-1855·WD-1867) Enter 를 누르고 있을 때의 자동 반복이 동작을 또 일으키는 버튼에 단다 — 진행 중에도 포커스가 남는 버튼은 결과가
 * 온 직후 같은 요청을 또 보내고, 창을 여는 버튼은 만들기에 성공해 초점이 돌아온 직후 창을 다시 연다.
 * Enter 반복만 버린다(Tab 반복까지 막으면 포커스가 버튼에 갇힌다).
 */
function ignoreEnterRepeat(event: KeyboardEvent<HTMLElement>): void {
  if (event.repeat && event.key === 'Enter') event.preventDefault();
}

/** API 연결 목록 페이지 — 생성/삭제/상태 확인 기능 포함 */
export default function ApiConnectionListPage() {
  // E2E 전용 — 페이지 본문이 커밋된 횟수를 센다(WD-1296, 운영 빌드에서는 빈 함수)
  useE2ERenderCount('__wd1296Commits', 'page');
  // 새 연결·연결 테스트·전체 갱신 = apiconnection:write, 삭제 = apiconnection:delete — 서버가 막는 진입점은 숨긴다(WD-121).
  // 일반 USER 도 조회(apiconnection:read)는 가지므로 이 화면에 들어온다. 서버에 관리자 우회가 없어 권한 코드만 본다.
  const { permissions, isLoading: permLoading, isFailedUnknown: permFailedUnknown } = useMyPermissions();
  const canWrite = permissions.has('apiconnection:write');
  const canDelete = permissions.has('apiconnection:delete');
  // 권한을 실제로 받았는지 — 불러오는 중·받지 못한 채 실패한 동안은 빈 집합이라 「없음」이 아니라 「모름」이다(WD-1234·WD-1586 리뷰).
  // 이때 빈 상태에 「만들기 권한이 없습니다」를 보이면 쓰기 권한자(ADMIN 등)에게 틀린 안내가 낭독되므로 설명을 비운다.
  const permissionsKnown = !permLoading && !permFailedUnknown;
  // 「검색 초기화」 뒤 초점이 body 로 떨어지지 않게 이 화면의 검색 입력으로 보낸다(WD-985)
  const searchInputRef = useRef<HTMLInputElement>(null);
  // 페이지·검색어는 주소 쿼리(?page=·?q=)를 단일 진실 소스로 둔다 — 상세에 다녀와도 보던 위치로 돌아오게(WD-1557, 사용자 목록 WD-283 과 같은 규칙).
  // 입력칸은 주소에 바로 묶고(로컬 상태와 어긋나지 않게), 조회만 디바운스한다.
  const [searchParams, setSearchParams] = useSearchParams();
  const search = searchParams.get('q') ?? '';
  // 손으로 고친 주소(?page=abc, -1)는 첫 페이지로 읽는다
  const page = parseNonNegativeInt(searchParams.get('page'), 0);
  const debouncedSearch = useDebounceValue(search, 300);
  const pageSize = 20;

  /** 주소 쿼리 갱신 — 빈 값·첫 페이지는 키를 지워 주소를 깔끔히 두고, 기록을 쌓지 않게 replace 한다. */
  const patchParams = useCallback(
    (patch: { q?: string; page?: number }) => {
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          for (const [key, value] of Object.entries(patch)) {
            if (value === '' || value === 0) next.delete(key);
            else if (value !== undefined) next.set(key, String(value));
          }
          return next;
        },
        { replace: true },
      );
    },
    [setSearchParams],
  );
  const setPage = (next: number) => patchParams({ page: next });
  // 검색어가 바뀌면 첫 쪽으로 돌아간다
  const handleSearchChange = (value: string) => patchParams({ q: value, page: 0 });
  // 상세로 갈 때 넘길 현재 목록 쿼리 — 행이 router state(listSearch)로 실어 상세의 「목록으로 돌아가기」가 이 위치로 오게 한다(문자열이라 행 memo 를 깨지 않는다).
  const listSearch = `?${searchParams.toString()}`;

  // 목록 훅과 쪽 수 기억(useLastPageInfo)이 같은 조회 조건 객체를 쓴다
  const listParams = {
    search: debouncedSearch || undefined,
    page,
    size: pageSize,
  };
  const {
    data: connections,
    isLoading,
    isPending,
    isPaused,
    isFetching,
    isError,
    error: connectionsError,
    errorUpdatedAt,
    isPlaceholderData,
    refetch,
  } = useApiConnections(listParams, { refetchInterval: LIST_SYNC_INTERVAL_MS }); // WD-1607: 머무는 동안 60초마다 다시 조회해 다른 세션의 생성·삭제를 반영한다
  // 데이터 없이 paused(오프라인·재시도 멈춤)면 빈 목록 안내 대신 연결 대기로 그린다(WD-971). 쪽 이동 placeholder 중 오프라인이면 안내를 보인다.
  const { waiting, offline } = useOfflinePaused({ data: connections, isPaused, isPlaceholderData });

  // 「다시 시도」 포커스(WD-987): 실패한 목록에서 누르면 표로 초점을 옮겼다가 다시 실패하면 버튼으로 되돌린다.
  // 쪽 이동 중 표 흐림·aria-busy·inert 도 이 훅이 맡는다(bodyProps, WD-1348). 403 은 다시 해도 같으므로 버튼을 두지 않는다
  const { tableProps, bodyProps, retryAction, staleBanner, recurringActionRef, focusTableForRefetch } = useListRetryFocus({
    isPending,
    isPlaceholderData: isPlaceholderData && !offline,
    isError,
    isFetching,
    isPaused,
    data: connections,
    error: connectionsError,
    errorUpdatedAt,
    refetch,
  });

  // 5xx·네트워크 실패만 「다시 시도」를 둔다 — 오류 행의 동작 자리에만 쓴다
  const loadRetryAction = isRetryableLoadError(connectionsError) ? retryAction : undefined;
  // 오류 행의 검색 초기화 — 검색어만으로 목록이 오류 행으로 비면 벗어날 길이 없으므로 둔다(403 은 제외, 사용자 목록 WD-1422 와 같은 규칙)
  const resetFiltersAction = Boolean(search) && !isForbiddenError(connectionsError) ? (
    <Button
      ref={recurringActionRef}
      variant="outline"
      size="sm"
      onClick={() => {
        // 초기화로 버튼이 사라지기 전에 초점을 표로 옮긴다.
        focusTableForRefetch();
        patchParams({ q: '', page: 0 });
      }}
    >
      검색 초기화
    </Button>
  ) : undefined;

  const { totalPages, totalElements } = useLastPageInfo(connections, listParams);

  // 범위 밖 페이지(북마크·연결이 줄어든 뒤 돌아옴·마지막 쪽 마지막 연결 삭제)는 빈 목록을 「없습니다」로 오해하지 않게 마지막 페이지로 옮긴다.
  // placeholder(쪽 이동 중 이전 쪽 data)의 totalPages 로는 판정하지 않는다 — 실제 응답이 와야 판정한다
  const pageOutOfRange = !!connections && !isPlaceholderData && page > 0 && page >= Math.max(connections.totalPages, 1);
  useEffect(() => {
    if (!pageOutOfRange || !connections) return;
    patchParams({ page: Math.max(connections.totalPages - 1, 0) });
  }, [pageOutOfRange, connections, patchParams]);
  const createMutation = useCreateApiConnection();
  const { mutateAsync: deleteConnection } = useDeleteApiConnection();
  const refreshAllMutation = useRefreshAllApiConnections();
  // (#548) 전체 갱신은 백엔드에서 비동기 Job으로 실행된다 — 트리거 응답의 jobId를
  // useApiConnectionsRefreshJob으로 추적해 완료/실패 시점에 목록을 다시 반영한다.
  const [refreshJobId, setRefreshJobId] = useState<string | null>(null);
  const refreshJobProgress = useApiConnectionsRefreshJob(refreshJobId);
  const isRefreshJobActive = refreshJobId !== null && refreshJobProgress?.stage !== 'COMPLETED' && refreshJobProgress?.stage !== 'FAILED';
  const isRefreshing = refreshAllMutation.isPending || isRefreshJobActive;

  // Job이 종료(완료/실패)되면 추적을 멈추고 결과를 토스트로 알린다.
  useEffect(() => {
    if (!refreshJobId || !refreshJobProgress) return;
    if (refreshJobProgress.stage === 'COMPLETED') {
      toast.success('전체 연결 상태 갱신이 완료되었습니다.');
      // eslint-disable-next-line react-hooks/set-state-in-effect -- 작업 종료(외부 진행 상태)를 알린 뒤 추적을 멈춘다. 종료마다 한 번만 돈다.
      setRefreshJobId(null);
    } else if (refreshJobProgress.stage === 'FAILED') {
      toast.error(refreshJobProgress.errorMessage || '전체 갱신 중 오류가 발생했습니다.');
      setRefreshJobId(null);
    }
  }, [refreshJobId, refreshJobProgress]);

  // 접근성: 라벨↔입력 연결용 id 접두사 (#432).
  // 다이얼로그가 여러 번 열리거나 다른 폼과 공존해도 id 가 겹치지 않도록 useId() 로 만든다.
  const baseId = useId();

  const [dialogOpen, setDialogOpen] = useState(false);
  // 요청 뒤 다이얼로그가 닫힌 적이 있는지(WD-1249 리뷰, 공용 훅 WD-819) — 요청 중에 닫으면 resetForm 이 이미 돌아, 칸 오류를 달면
  // 닫힌 폼에 묻혀 실패가 보이지 않고 다시 연 빈 칸에 옛 오류가 남는다. 그때는 토스트로 알린다.
  const closeGen = useCloseGeneration(dialogOpen);
  // (WD-1795) 지금 창의 만들기 진행 상태 — 공용 mutation 의 isPending 은 닫은 창의 요청까지 따라가 다시 연 창을 막으므로 창마다 따로 둔다.
  // 창을 닫으면 resetForm 이 풀고, 닫힌 창의 늦은 응답은 건드리지 않는다.
  const [creating, setCreating] = useState(false);
  // (WD-1795) 아직 끝나지 않은 만들기의 이름(서버 중복 판정에 맞춰 공백 제거·소문자) — 창을 닫았다 다시 열어 같은 연결을
  // 두 번 보내지 않게 한다. 닫힌 창의 요청도 끝날 때까지 남아야 하므로 resetForm 이 비우지 않고, 화면에 그리지 않아 ref 로 둔다.
  const creatingNamesRef = useRef<Set<string>>(new Set());
  // (WD-1795) 이름 칸에 마지막으로 단 SAME_NAME_PENDING 이 가리키는 이름 — 그 요청이 끝날 때만 안내를 지운다.
  const pendingNameErrorKeyRef = useRef<string | null>(null);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [authType, setAuthType] = useState<ApiConnectionAuthType>('API_KEY');
  const [placement, setPlacement] = useState('header');
  const [headerName, setHeaderName] = useState('');
  const [paramName, setParamName] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [token, setToken] = useState('');
  // (WD-681) Basic 인증 아이디·비밀번호
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  // 신규 필드: baseUrl, healthCheckPath
  const [baseUrl, setBaseUrl] = useState('');
  const [healthCheckPath, setHealthCheckPath] = useState('');
  // (#90) 저장 전 연결 테스트 — 진행 중·결과를 시험한 값과 함께 담는다(WD-1784)
  const [dryRun, setDryRun] = useState<DryRun | null>(null);
  // (WD-561) 칸별 검증 오류 — 예전엔 첫 실패 하나만 사라지는 토스트로 알려 어느 칸이 틀렸는지 알기 어려웠다.
  const [errors, setErrors] = useState<CreateFieldErrors>({});
  // (WD-753) 추가 인증 헤더 행과 행별 오류(행 id → 문구) — 인증 방식과 무관하게 모든 방식에 붙는다
  const [extraHeaders, setExtraHeaders] = useState<ExtraHeaderRow[]>([]);
  const [extraHeaderErrors, setExtraHeaderErrors] = useState<Record<string, string>>({});

  /** 칸 key → 입력 id. 첫 오류 칸으로 포커스를 옮길 때 쓴다(FormField htmlFor 와 같은 값). */
  const fieldId: Record<CreateFieldKey, string> = {
    name: `${baseId}-name`,
    baseUrl: `${baseId}-base-url`,
    healthCheckPath: `${baseId}-health-path`,
    authName: `${baseId}-auth-name`,
    apiKey: `${baseId}-api-key`,
    token: `${baseId}-token`,
    username: `${baseId}-username`,
    password: `${baseId}-password`,
  };

  /** 사용자가 그 칸을 고치면 그 칸의 오류만 지운다 — 다른 칸 오류는 고칠 때까지 남겨 둔다. */
  const clearError = (key: CreateFieldKey) => {
    setErrors((prev) => withoutKeys(prev, key));
  };

  /**
   * 인증 유형·위치를 바꾸면 인증 칸 오류를 모두 지운다 — 숨겨진 칸의 오류가 남으면
   * 다음 제출 때 사라진 칸으로 포커스를 옮기려 하거나, 다른 칸 라벨의 오류처럼 보인다.
   */
  const clearAuthErrors = () => {
    setErrors((prev) => withoutKeys(prev, ...AUTH_FIELD_KEYS));
  };

  /**
   * 대화상자 열림 상태 변경 — 열기는 전환(startTransition)으로 미뤄 클릭 처리 안에서 대화상자가 동기 커밋되지 않게 하고(WD-1593),
   * 닫기는 입력 폼 초기화(resetForm)가 즉시 반영돼야 다시 열었을 때 이전 입력이 비치지 않아 동기로 처리한다.
   * 머리말 트리거(Radix onOpenChange)·빈 상태 버튼이 같은 경로를 쓴다.
   */
  const handleDialogOpenChange = (open: boolean) => {
    if (open) {
      startTransition(() => setDialogOpen(true));
      return;
    }
    setDialogOpen(false);
    resetForm();
  };

  const resetForm = () => {
    setName('');
    setDescription('');
    setAuthType('API_KEY');
    setPlacement('header');
    setHeaderName('');
    setParamName('');
    setApiKey('');
    setToken('');
    setUsername('');
    setPassword('');
    setBaseUrl('');
    setHealthCheckPath('');
    setDryRun(null);
    setErrors({});
    setExtraHeaders([]);
    setExtraHeaderErrors({});
    setCreating(false);
  };

  /**
   * 추가 헤더 행을 고친다(WD-753) — 고친 행의 오류만 지운다(다른 행 오류는 고칠 때까지 남긴다). 지운 행의 오류는 행과 함께 사라진다.
   */
  const handleExtraHeadersChange = (next: ExtraHeaderRow[]) => {
    setExtraHeaderErrors((prev) => withoutChangedRowErrors(prev, extraHeaders, next));
    setExtraHeaders(next);
  };

  /**
   * 지금 보이는 인증 방식의 비밀(과 Basic 아이디) 칸 오류 — 만들기·저장 전 테스트가 같은 규칙을 쓴다(WD-681).
   * Basic 은 아이디(비었는지·콜론)와 비밀번호(비었는지)를 함께 본다 — 서버 AuthConfigValidator 와 같은 순서·문구다.
   */
  const secretFieldErrors = (): CreateFieldErrors => {
    if (authType === 'API_KEY') return { apiKey: missingSecretMessage('API_KEY', apiKey) ?? undefined };
    if (authType === 'BASIC') {
      return {
        username: basicUsernameError(username),
        password: missingSecretMessage('BASIC', password) ?? undefined,
      };
    }
    return { token: missingSecretMessage('BEARER', token) ?? undefined };
  };

  /**
   * 지금 보이는 인증 방식의 칸만 담은 authConfig 를 만든다 — 저장 전 테스트·만들기가 같이 쓴다(WD-681).
   * 다른 방식의 칸 값은 싣지 않는다(서버는 authConfig 를 통째로 저장한다). Basic 아이디·비밀번호는 서버가 그대로 쓰므로 정리하지 않는다.
   * omitBlankAuthName: 저장 전 테스트는 헤더·파라미터 이름 칸을 검사하지 않으므로, 비어 있으면 빼서 서버가 기본값·사유로 안내하게 한다.
   * (WD-753) 추가 헤더는 방식과 무관하게 `extraHeader:<이름>` 키로 함께 싣는다 — 저장 전 테스트도 저장과 같은 헤더를 보내야 결과가 같다.
   */
  const buildAuthConfig = ({ omitBlankAuthName }: { omitBlankAuthName: boolean }): Record<string, string> => {
    const authConfig: Record<string, string> = { authType };
    if (authType === 'API_KEY') {
      authConfig.placement = placement;
      const authNameKey = placement === 'header' ? 'headerName' : 'paramName';
      const authNameValue = placement === 'header' ? headerName : paramName;
      if (!omitBlankAuthName || authNameValue.trim()) authConfig[authNameKey] = authNameValue;
      authConfig.apiKey = apiKey;
    } else if (authType === 'BASIC') {
      authConfig.username = username;
      authConfig.password = password;
    } else {
      authConfig.token = token;
    }
    return { ...authConfig, ...extraHeadersToConfig(extraHeaders) };
  };

  // (WD-1784) 지금 폼 값 중 연결 테스트에 쓰는 것 — 요청 본문과 비교 키를 같은 객체로 만들어 시험한 값과 키가 어긋나지 않게 한다.
  // 이름·설명은 테스트 결과를 바꾸지 않으므로 넣지 않는다. 비어 있는 헤더·파라미터 이름은 빼서 서버 기본값을 쓰게 한다.
  const dryRunInput = {
    authType,
    authConfig: buildAuthConfig({ omitBlankAuthName: true }),
    baseUrl: baseUrl.trim(),
    healthCheckPath: healthCheckPath.trim() || undefined,
  };
  const dryRunKey = JSON.stringify(dryRunInput);
  // 지금 값으로 시험한 것만 화면에 보인다 — 값을 고치면 결과·진행 표시가 바로 사라진다
  const currentDryRun = dryRun?.key === dryRunKey ? dryRun : null;
  const testing = currentDryRun !== null && currentDryRun.result === null;
  const testResult = currentDryRun?.result ?? null;
  // 늦은 실패가 올 때의 폼 값 키 — 요청 함수가 쥔 값은 옛것이라 ref 로 읽는다(렌더 중 ref 쓰기는 금지라 effect 에서 갱신)
  const dryRunKeyRef = useRef(dryRunKey);
  useEffect(() => {
    dryRunKeyRef.current = dryRunKey;
  }, [dryRunKey]);
  // (WD-1795) 지금 창의 만들기가 진행 중인지 — 테스트가 늦게 실패할 때 읽는다(dryRunKeyRef 와 같은 이유로 ref)
  const creatingRef = useRef(creating);
  useEffect(() => {
    creatingRef.current = creating;
  }, [creating]);
  // 마지막으로 시작한 테스트 — 새 테스트로 대체된 옛 테스트의 실패를 알리지 않으려고 둔다
  const latestRunRef = useRef<DryRun | null>(null);

  /**
   * 서버가 칸을 지목한 400(예: Base URL 거절)이면 그 칸에 인라인 오류를 달고 포커스를 옮긴다(WD-1249).
   * 만들기·테스트가 같은 방식으로 쓴다. 처리했으면 true — 호출부는 토스트를 건너뛴다(같은 문구가 두 번 보이지 않게).
   * 칸 오류는 그 칸을 고치면 기존 입력 핸들러가 지운다. 응답이 지금 폼의 것이 아니면(isStale — 요청 뒤 다이얼로그가 닫힌 적이
   * 있거나, 테스트의 경우 시험한 값이 바뀜(WD-1784)·만들기가 진행 중임(WD-1795)) false(토스트로 알림).
   */
  const showServerFieldErrors = (error: unknown, request: { isStale: () => boolean }): boolean => {
    if (request.isStale()) return false;
    const fieldErrs = serverFieldErrors(error, CREATE_FIELD_ORDER);
    if (!fieldErrs) return false;
    setErrors((prev) => ({ ...prev, ...fieldErrs }));
    focusFirstError(CREATE_FIELD_ORDER, fieldErrs, fieldId);
    return true;
  };

  /**
   * (#90) 입력값으로 dry-run 헬스체크 호출. 저장 없이 인라인 결과 표시.
   * 주소·경로 검증은 handleCreate와 같은 규칙을 쓴다. 헤더·파라미터 이름은 비어 있어도 서버가 기본값·사유로 안내하므로 막지 않는다.
   *
   * 비밀 값(API 키·Bearer 토큰)이 비면 호출하지 않고 바로 안내한다(WD-623) — 서버도 저장 전 테스트에서 빈 비밀을 400
   * 「… 입력하세요」로 거절한다(대상 서버의 401/403 대신 무엇을 빠뜨렸는지 보이려는 것). 저장에도 비밀이 필수라 공개 엔드포인트
   * 용도로 빈 비밀 테스트를 허용할 이유가 없다. 문구는 서버 안내와 같게 맞춘다. 빈 값 판정은 서버와 같은 규칙(「Bearer 」 접두어만
   * 있어도 빈 토큰)을 쓰는 공용 헬퍼 하나로 한다(WD-639).
   *
   * WD-666: 칸 검증 실패는 만들기와 같은 방식(칸마다 인라인 오류 + 첫 오류 칸 포커스)으로 알린다 — 예전엔 테스트만 토스트로 알려
   * 한 대화상자에 두 방식이 섞였다. 테스트를 누를 때마다 지난 인라인 오류(앞선 만들기·테스트의 것)를 지우고, 테스트에 필요한 칸만 다시 단다
   * (연결 이름·헤더 이름은 테스트에 없어도 되므로 오류를 달지 않는다). 테스트 결과(성공·실패)는 예전처럼 대화상자 안 결과 상자로,
   * 서버 호출 실패는 토스트로 알리되, 서버가 Base URL 등 칸을 지목한 400(errors)은 만들기처럼 칸 오류·포커스로 보인다(WD-1249).
   *
   * WD-1007: 연결 이름은 비어 있으면 'dry-run' 으로 보내 막지 않지만, 입력했는데 서버 한도(100자)를 넘으면 만들기와 같은
   * 인라인 오류·포커스로 막는다(그대로 보내면 서버 400 토스트만 떴다). 빈 이름은 길이 오류가 아니므로 통과시킨다.
   */
  const handleTest = async () => {
    // (WD-1867) 성공해 닫히는 중인 창(닫힘 애니메이션)의 버튼은 아직 눌린다 — 비운 폼을 검사해 다음에 연 창에
    // 빈 값 오류가 남지 않게 닫힌 뒤의 누름은 버린다
    if (!dialogOpen) return;
    // WD-1114: 보이지 않는 문자만인 이름은 「빈 이름」 — 오류를 달지 않고 아래에서 'dry-run' 으로 보낸다(한 판정을 두 곳에서 쓴다)
    const nameBlank = !hasVisibleText(name);
    const nextErrors: CreateFieldErrors = {
      name: nameBlank ? undefined : connectionNameError(name),
      baseUrl: baseUrlError(baseUrl),
      healthCheckPath: healthCheckPathError(healthCheckPath),
      ...secretFieldErrors(),
    };
    // (WD-753) 추가 헤더 행도 같은 규칙으로 검사한다 — 화면 순서상 메인 칸 다음이라 메인 칸 오류가 먼저 포커스를 받는다
    const nextExtraErrors = extraHeaderRowErrors(extraHeaders);
    setErrors(nextErrors);
    setExtraHeaderErrors(nextExtraErrors);
    if (focusFirstError(CREATE_FIELD_ORDER, nextErrors, fieldId)) return;
    if (focusFirstExtraHeaderError(extraHeaders, nextExtraErrors)) return;

    // (WD-1784) 늦은 응답은 이 객체가 아직 상태에 남아 있을 때만 쓴다 — 창을 닫았거나 새 테스트를 눌렀으면 버린다
    const run: DryRun = { key: dryRunKey, result: null };
    setDryRun(run);
    latestRunRef.current = run;
    const request = closeGen.capture();
    try {
      const response = await apiConnectionsApi.testPayload({
        // 빈 이름은 'dry-run' 으로 — 그대로 보내면 서버 HAS_TEXT 400(WD-1114)
        name: nameBlank ? 'dry-run' : name.trim(),
        description: undefined,
        // 위에서 비밀 값이 비지 않았음을 확인했으므로 그대로 싣는다
        ...dryRunInput,
      });
      setDryRun((prev) => (prev === run ? { ...run, result: response.data } : prev));
    } catch (error) {
      // 새 테스트를 이미 눌렀으면 옛 실패는 알리지 않는다 — 새 결과 옆에 뜨면 방금 한 테스트가 실패한 것으로 읽힌다
      // (WD-1861) 요청 뒤 창이 닫힌 적이 있거나 화면을 떠났을 때도 버린다 — 지금 창·화면의 테스트 실패로 읽힌다
      if (latestRunRef.current !== run || request.isStale()) return;
      setDryRun((prev) => (prev === run ? null : prev));
      // 시험한 값을 그 사이 고쳤으면 고친 칸에 옛 오류를 달지 않고 토스트로 알린다(WD-1784)
      // (WD-1795) 만드는 중이면 칸이 잠겨 포커스를 받지 못하므로 칸 오류 대신 토스트로 알린다
      const isStale = () => dryRunKeyRef.current !== run.key || creatingRef.current;
      if (showServerFieldErrors(error, { isStale })) return;
      handleApiError(error, '연결 테스트에 실패했습니다.');
    }
  };

  /**
   * 새 연결 만들기. (WD-561) 모든 칸을 한꺼번에 검사해 틀린 칸마다 인라인 오류를 달고,
   * 하나라도 있으면 저장하지 않고 화면 순서상 첫 오류 칸으로 포커스를 옮긴다.
   * 서버가 칸을 지목한 400(Base URL 거절 등, errors)은 그 칸의 인라인 오류·포커스로 보이고(WD-1249),
   * 그 밖의 서버 오류(중복 이름 등)는 그대로 토스트로 알린다.
   */
  const handleCreate = async () => {
    // (WD-1855) 성공해 닫히는 중인 창(닫힘 애니메이션)의 버튼은 포커스를 쥔 채 남는다 — 비운 폼을 검사해 다음에 연 창에
    // 빈 값 오류가 남지 않게 닫힌 뒤의 누름은 버린다
    if (!dialogOpen) return;
    // 칸 규칙·문구는 상세 편집과 같은 공용 도우미(api-connection-form)로 한다(WD-666) — 비었으면 빈 값 안내,
    // Base URL 은 http/https 시작·호스트 있음·공백 없음(서버 URI.create 가 거절), 헬스체크 경로는 입력했다면 / 시작.
    const nextErrors: CreateFieldErrors = {
      name: connectionNameError(name),
      baseUrl: baseUrlError(baseUrl),
      healthCheckPath: healthCheckPathError(healthCheckPath),
    };

    // (WD-1795) 같은 이름의 만들기가 아직 진행 중이면 보내지 않고 이름 칸에 알린다 — 「연결 테스트」는 막지 않는다
    const nameKey = name.trim().toLowerCase();
    if (!nextErrors.name && creatingNamesRef.current.has(nameKey)) {
      nextErrors.name = SAME_NAME_PENDING;
      pendingNameErrorKeyRef.current = nameKey;
    }

    // 인증 칸은 지금 보이는 칸만 검사한다(유형·위치에 따라 칸이 바뀐다)
    // 빈 비밀 판정·문구는 저장 전 테스트·서버와 같은 공용 헬퍼로 한다(WD-639) — 「Bearer 」 만 있어도 빈 토큰
    Object.assign(nextErrors, secretFieldErrors());
    if (authType === 'API_KEY') {
      nextErrors.authName = authNameError(placement, placement === 'header' ? headerName : paramName);
    }

    const nextExtraErrors = extraHeaderRowErrors(extraHeaders);
    setErrors(nextErrors);
    setExtraHeaderErrors(nextExtraErrors);
    if (focusFirstError(CREATE_FIELD_ORDER, nextErrors, fieldId)) return;
    if (focusFirstExtraHeaderError(extraHeaders, nextExtraErrors)) return;

    // 만들기는 위에서 헤더·파라미터 이름도 검사했으므로 그대로 싣는다
    const authConfig = buildAuthConfig({ omitBlankAuthName: false });

    const data: CreateApiConnectionRequest = {
      name: name.trim(),
      description: description.trim() || undefined,
      authType,
      authConfig,
      baseUrl: baseUrl.trim(),
      healthCheckPath: healthCheckPath.trim() || undefined,
    };

    const request = closeGen.capture();
    // (WD-1795) 만드는 동안 입력을 잠근다 — 보낸 값과 화면 값이 어긋나거나 성공하며 고친 값이 사라지지 않게
    setCreating(true);
    creatingNamesRef.current.add(nameKey);
    try {
      await createMutation.mutateAsync(data);
      // (WD-1795) 닫힌 창의 요청이면 이름을 넣는다 — 지금 창에서 만드는 연결의 결과로 읽히지 않게
      toast.success(request.isStale() ? `"${data.name}" 연결이 생성되었습니다.` : 'API 연결이 생성되었습니다.');
      // (WD-1784) 요청 뒤 창이 닫힌 적이 있으면 지금 창·입력은 이 요청의 것이 아니다 — 닫을 때 이미 폼을 비웠으므로 건드리지 않는다
      if (!request.isStale()) {
        setDialogOpen(false);
        resetForm();
      }
    } catch (error) {
      // (WD-1795) 오류 칸으로 포커스를 옮기기 전에 잠금을 DOM 에 먼저 반영한다 — 브라우저는 disabled 칸의 focus() 를 무시한다.
      // 닫힌 창의 늦은 실패는 지금 창의 진행 상태를 풀지 않는다.
      if (!request.isStale()) flushSync(() => setCreating(false));
      if (showServerFieldErrors(error, request)) return;
      // (WD-1795) 닫힌 창의 실패에는 이름과 사유를 함께 알린다. 사용자 바뀜은 handleApiError 처럼 알리지 않는다(화면이 곧 다시 열린다)
      if (request.isStale() && !isUserSwitchedError(error)) {
        const reason = extractApiError(error, '');
        toast.error(`"${data.name}" 연결 생성에 실패했습니다${reason ? ` — 사유: ${reason}` : '.'}`);
        return;
      }
      handleApiError(error, 'API 연결 생성에 실패했습니다.');
    } finally {
      // (WD-1795) 닫힌 창의 요청(stale)이어도 끝났으면 같은 이름을 다시 만들 수 있게 푼다
      creatingNamesRef.current.delete(nameKey);
      // 이 요청 때문에 단 「만드는 중」 안내가 남아 있으면 지운다 — 그사이 붙은 다른 이름 오류는 그대로 둔다
      if (pendingNameErrorKeyRef.current === nameKey) {
        setErrors((prev) => (prev.name === SAME_NAME_PENDING ? withoutKeys(prev, 'name') : prev));
      }
    }
  };

  // 행(memo)에 넘기므로 useCallback 으로 참조를 고정한다 — 새 함수가 매번 만들어지면 memo 가 무력해진다(WD-1296).
  // mutateAsync 는 react-query 가 안정된 참조를 주므로 mutation 객체 대신 이것만 의존성에 둔다.
  const handleDelete = useCallback(
    async (id: number, connName: string) => {
      try {
        await deleteConnection(id);
        toast.success(`"${connName}" 연결이 삭제되었습니다.`);
      } catch (error) {
        handleApiError(error, 'API 연결 삭제에 실패했습니다.');
      }
    },
    [deleteConnection],
  );

  const handleRefreshAll = async () => {
    try {
      const { jobId } = await refreshAllMutation.mutateAsync();
      // (#548) 트리거 직후엔 헬스체크가 아직 끝나지 않았으므로 jobId를 저장해 추적을 시작한다.
      setRefreshJobId(jobId);
      toast.success('전체 연결 상태 갱신을 시작했습니다.');
    } catch (error) {
      handleApiError(error, '전체 갱신에 실패했습니다.');
    }
  };

  return (
    <div className="space-y-6">
      {/* 좁은 화면(375)에서 버튼 묶음이 제목을 밀어 「API 연결 관 / 리」처럼 음절 중간에서 끊겼다(WD-356).
          제목은 단어 단위로만 줄바꿈하고(break-keep), 자리가 모자라면 버튼 묶음이 다음 줄로 내려간다(flex-wrap). */}
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
        <PageHeading className="break-keep">API 연결 관리</PageHeading>
        {canWrite && (
          <div className="flex items-center gap-2">
            {/* 전체 갱신: 모든 연결의 헬스체크 즉시 트리거.
                (WD-1867) 진행 중 잠금은 pending(aria-disabled) — disabled 는 키보드로 누른 버튼의 포커스를 body 로 떨어뜨린다. */}
            <PendingButton
              variant="outline"
              onClick={handleRefreshAll}
              onKeyDown={ignoreEnterRepeat}
              pending={isRefreshing}
            >
              {isRefreshing ? '갱신 중...' : '전체 갱신'}
            </PendingButton>

            <Dialog open={dialogOpen} onOpenChange={handleDialogOpenChange}>
              <DialogTrigger asChild>
                {/* (WD-1867) 창이 닫히면 초점이 여기로 돌아온다 — 누르고 있던 Enter 의 반복이 창을 다시 열지 않게 버린다 */}
                <Button onKeyDown={ignoreEnterRepeat}>
                  <Plus className="h-4 w-4" />
                  새 연결
                </Button>
              </DialogTrigger>
              {/* WD-1123: max-h/overflow 는 공용 DialogContent(100dvh-4rem + overflow-y-auto)에 맡겨 모바일 주소창 변동에도 화면 안에 들어오게 한다. */}
              <DialogContent className="overscroll-contain">
                <DialogHeader>
                  <DialogTitle>새 API 연결</DialogTitle>
                  <DialogDescription className="sr-only">새 외부 API 연결을 추가합니다.</DialogDescription>
                </DialogHeader>
                <div className="space-y-4">
                  {/* (WD-1795) 만드는 동안 입력을 한꺼번에 잠근다. min-w-0 — fieldset 기본 min-width:min-content 가 넘침을 만든다 */}
                  <fieldset disabled={creating} className="min-w-0 space-y-4">
                    {/* (WD-561) 필수 칸은 FormField 로 감싸 * 표시·인라인 오류·aria 연결을 한 곳에서 처리한다 */}
                    <FormField label="연결 이름" htmlFor={fieldId.name} error={errors.name} required announceError={false}>
                      <Input
                        id={fieldId.name}
                        placeholder="예: Make.com API"
                        value={name}
                        onChange={(e) => {
                          setName(e.target.value);
                          clearError('name');
                        }}
                      />
                    </FormField>
                    <div className="space-y-2">
                      <Label htmlFor={`${baseId}-description`}>설명 (선택)</Label>
                      <Input
                        id={`${baseId}-description`}
                        placeholder="연결에 대한 설명"
                        value={description}
                        onChange={(e) => setDescription(e.target.value)}
                        maxLength={MAX_DESCRIPTION_LENGTH}
                      />
                    </div>

                    {/* Base URL: 외부 API의 기본 URL */}
                    <FormField label="Base URL" htmlFor={fieldId.baseUrl} error={errors.baseUrl} required announceError={false}>
                      <Input
                        id={fieldId.baseUrl}
                        // 예시 플레이스홀더 — 까닭은 공용 상수 설명(WD-887)
                        placeholder={API_BASE_URL_PLACEHOLDER}
                        value={baseUrl}
                        onChange={(e) => {
                          setBaseUrl(e.target.value);
                          clearError('baseUrl');
                        }}
                      />
                    </FormField>

                    {/* 헬스체크 경로: 10분마다 자동 상태 점검 */}
                    {/* WD-937 리뷰 후속: 도움말은 FormField description 으로 넘겨 상세 화면과 같은 마크업·크기로 맞춘다(입력과의 연결(#432)도 FormField 가 맡는다) */}
                    <FormField
                      label="헬스체크 경로 (선택)"
                      htmlFor={fieldId.healthCheckPath}
                      error={errors.healthCheckPath}
                      description={HEALTH_CHECK_PATH_HELP}
                      announceError={false}
                    >
                      <Input
                        id={fieldId.healthCheckPath}
                        placeholder="/health"
                        value={healthCheckPath}
                        onChange={(e) => {
                          setHealthCheckPath(e.target.value);
                          clearError('healthCheckPath');
                        }}
                      />
                    </FormField>

                    <div className="space-y-2">
                      <Label htmlFor={`${baseId}-auth-type`}>인증 유형</Label>
                      {/* (WD-1795) Radix Select 는 자기 disabled 만 보고 pointerdown 에 열려 fieldset 잠금이 닿지 않는다 — 따로 잠근다(위치도 같다) */}
                      <Select
                        disabled={creating}
                        value={authType}
                        onValueChange={(v) => {
                          setAuthType(v as ApiConnectionAuthType);
                          clearAuthErrors();
                        }}
                      >
                        {/* shadcn Select 는 트리거가 실제 포커스 대상이라 id 를 트리거에 건다 */}
                        <SelectTrigger id={`${baseId}-auth-type`}>
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {/* 선택지·이름은 상세 화면과 같은 공용 표(WD-681) */}
                          {AUTH_TYPE_OPTIONS.map((type) => (
                            <SelectItem key={type} value={type}>
                              {AUTH_TYPE_LABEL[type].full}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>

                    {authType === 'API_KEY' && (
                      <>
                        <div className="space-y-2">
                          <Label htmlFor={`${baseId}-placement`}>위치</Label>
                          <Select
                            disabled={creating}
                            value={placement}
                            onValueChange={(v) => {
                              setPlacement(v);
                              clearAuthErrors();
                            }}
                          >
                            <SelectTrigger id={`${baseId}-placement`}>
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="header">Header</SelectItem>
                              <SelectItem value="query">Query Parameter</SelectItem>
                            </SelectContent>
                          </Select>
                        </div>
                        {/* 라벨 텍스트만 placement 에 따라 바뀌고 입력은 하나뿐이라 id 는 고정한다 */}
                        <FormField
                          label={placement === 'query' ? '파라미터 이름' : '헤더 이름'}
                          htmlFor={fieldId.authName}
                          error={errors.authName}
                          required
                          announceError={false}
                        >
                          <Input
                            id={fieldId.authName}
                            placeholder={placement === 'query' ? 'api_key' : 'Authorization'}
                            value={placement === 'query' ? paramName : headerName}
                            onChange={(e) => {
                              if (placement === 'query') setParamName(e.target.value);
                              else setHeaderName(e.target.value);
                              clearError('authName');
                            }}
                          />
                        </FormField>
                        <FormField label="키 값" htmlFor={fieldId.apiKey} error={errors.apiKey} required announceError={false}>
                          <Input
                            id={fieldId.apiKey}
                            type="password"
                            placeholder="API 키를 입력하세요"
                            value={apiKey}
                            onChange={(e) => {
                              setApiKey(e.target.value);
                              clearError('apiKey');
                            }}
                          />
                        </FormField>
                      </>
                    )}

                    {authType === 'BEARER' && (
                      <FormField label="Bearer Token" htmlFor={fieldId.token} error={errors.token} required announceError={false}>
                        <Input
                          id={fieldId.token}
                          type="password"
                          placeholder="토큰을 입력하세요"
                          value={token}
                          onChange={(e) => {
                            setToken(e.target.value);
                            clearError('token');
                          }}
                        />
                      </FormField>
                    )}

                    {/* (WD-681) Basic 인증 — 아이디·비밀번호. baseUrl 에 아이디:비밀번호@ 를 넣는 대신 이 두 칸을 쓴다
                        (baseUrl 에 넣어도 서버가 이 칸으로 옮긴다). 비밀번호는 다른 비밀처럼 가린 입력이다. */}
                    {authType === 'BASIC' && (
                      <BasicAuthFields
                        usernameId={fieldId.username}
                        passwordId={fieldId.password}
                        username={username}
                        password={password}
                        usernameError={errors.username}
                        passwordError={errors.password}
                        onUsernameChange={(value) => {
                          setUsername(value);
                          clearError('username');
                        }}
                        onPasswordChange={(value) => {
                          setPassword(value);
                          clearError('password');
                        }}
                      />
                    )}

                    {/* (WD-753) 추가 인증 헤더 — 인증 방식과 무관하게 메인 인증 칸 아래에 둔다 */}
                    <ExtraHeadersFields
                      rows={extraHeaders}
                      onChange={handleExtraHeadersChange}
                      errors={extraHeaderErrors}
                    />
                  </fieldset>

                  {/* (#90) 인라인 연결 테스트 결과 표시 */}
                  {testResult && (
                    <div
                      role="status"
                      aria-live="polite"
                      className={`rounded-md border p-3 text-sm ${
                        testResult.ok
                          ? 'border-green-500/40 bg-green-500/5 text-green-700 dark:text-green-400'
                          : 'border-destructive/40 bg-destructive/5 text-destructive'
                      }`}
                    >
                      <div className="flex items-center gap-2 font-medium">
                        {testResult.ok ? (
                          <CheckCircle2 className="h-4 w-4" />
                        ) : (
                          <XCircle className="h-4 w-4" />
                        )}
                        <span>
                          {testResult.ok ? '연결 성공' : '연결 실패'}
                          {testResult.status != null && ` · HTTP ${testResult.status}`}
                          {` · ${testResult.latencyMs}ms`}
                        </span>
                      </div>
                      {testResult.errorMessage && (
                        <p className="mt-1 break-all text-xs">{testResult.errorMessage}</p>
                      )}
                      {testResult.requestUrl && (
                        <p className="mt-1 break-all font-mono text-xs opacity-80">
                          {testResult.requestUrl}
                        </p>
                      )}
                    </div>
                  )}

                  <div className="flex gap-2">
                    {/* (WD-1867) 테스트 중 잠금도 pending(aria-disabled) — disabled 는 누른 버튼의 포커스를 body 로 떨어뜨린다.
                        disabled 는 포커스가 「만들기」에 있는 만드는 중에만 걸린다. */}
                    <PendingButton
                      variant="outline"
                      className="flex-1"
                      onClick={handleTest}
                      onKeyDown={ignoreEnterRepeat}
                      pending={testing}
                      disabled={creating}
                    >
                      {testing ? '테스트 중...' : '연결 테스트'}
                    </PendingButton>
                    {/* (WD-1855) 진행 중 잠금은 disabled 가 아니라 aria-disabled(PendingButton) — disabled 는 누른 버튼의 포커스를
                        body 로 떨어뜨려, 칸을 지목하지 않은 실패(409·500) 뒤 키보드 사용자가 자리를 잃는다. 중복 클릭도 PendingButton 이 막는다. */}
                    <PendingButton
                      className="flex-1"
                      onClick={handleCreate}
                      onKeyDown={ignoreEnterRepeat}
                      pending={creating}
                    >
                      {creating ? '만드는 중...' : '만들기'}
                    </PendingButton>
                  </div>
                </div>
              </DialogContent>
            </Dialog>
          </div>
        )}
      </div>

      <SearchInput
        placeholder="이름으로 검색..."
        inputRef={searchInputRef}
        value={search}
        onChange={handleSearchChange}
      />

      {/* WD-1393: 받아 둔 행이 보이는 채 재조회가 실패하면 표 위에 낡은 목록 배너 */}
      {staleBanner}
      {/* WD-634: 긴 값 상한 = (표 폭 100cqw − --k) × 몫. --k = 짧은 칸 선언 폭(인증 유형·상태·생성일·삭제) + 긴 값 칸 여백
          WD-650: 상태 칸은 가장 넓은 배지가 들어가도록 둔다 — WD-753 부터 헬스체크 경로 없는 연결의 「점검 안 함」(배지+칸 여백 약 84px)이
          가장 넓어 4.5rem(「미확인」 기준)에서 5.25rem 으로 넓혔다 */}
      <div className="@container [--k:calc(5.25rem_+_5.25rem_+_5.75rem_+_3.75rem_+_3rem)] rounded-md border">
        <Table
          aria-label="API 연결 목록"
          {...tableProps}
        >
          <TableHeader>
            <TableRow>
              <TableHead>이름</TableHead>
              <TableHead className="w-[5.25rem]">인증 유형</TableHead>
              <TableHead>Base URL</TableHead>
              <TableHead className="w-[5.25rem]">상태</TableHead>
              <TableHead>설명</TableHead>
              <TableHead className="w-[5.75rem]">생성일</TableHead>
              {/* WD-1255: 작업 열 머리글 — 스크린리더 표 모드에서 열 이름을 읽히게 sr-only 로 이름을 둔다 */}
              <TableHead className="w-[3.75rem]"><span className="sr-only">작업</span></TableHead>
            </TableRow>
          </TableHeader>
          <TableBody {...bodyProps}>
            {isLoading || waiting || pageOutOfRange ? (
              <TableSkeletonRows columns={7} rows={3} />
            ) : offline ? (
              // 실패가 아닌 중립 대기 상태라 TableEmptyRow 의 role=status(polite)로 알린다. 연결되면 자동 재조회하므로 버튼은 두지 않는다(WD-971).
              <TableEmptyRow colSpan={7} message={offlineListMessage('API 연결')} />
            ) : isError && !hasVisibleRows(connections) ? (
              // WD-978: 첫 조회가 실패하면 빈 목록(「등록된 API 연결이 없습니다.」·만들기 버튼)으로 오인되지 않게 공용 실패 안내를 보인다.
              // 보이는 행이 있는 재조회 실패는 이 분기를 지나 그대로 두고, 보이는 행 없는 실패만 여기로 온다(WD-146·WD-1422). 쓰기 권한과 무관하게 보인다.
              <TableErrorRow
                colSpan={7}
                // 403 은 권한 안내(흐린 톤), 그 밖은 서버 사유 — 권한 문제를 일시 장애처럼 보이지 않게 한다 (WD-978 리뷰 후속)
                {...listLoadErrorProps(connectionsError, 'API 연결')}
                action={(loadRetryAction || resetFiltersAction) && (
                  <div className="flex flex-wrap justify-center gap-x-2 [&>button]:mt-3">
                    {loadRetryAction}
                    {resetFiltersAction}
                  </div>
                )}
              />
            ) : connections && connections.content.length > 0 ? (
              connections.content.map((conn) => (
                <ApiConnectionRow key={conn.id} conn={conn} canDelete={canDelete} onDelete={handleDelete} listSearch={listSearch} />
              ))
            ) : (
              <TableEmptyRow
                colSpan={7}
                message="등록된 API 연결이 없습니다."
                // 첫 사용 빈 상태를 다른 목록과 같은 아이콘·제목·설명·버튼 4요소로 맞춘다(WD-1586).
                // 공용 TableEmptyRow 의 기존 icon·description prop 을 재사용하며, 검색 0건에서는 공용이 둘을 무시하고 SearchX 만 그린다.
                // 설명은 버튼이 없는 이유(권한)를 알리도록 canWrite 로 갈라 낭독에 제목과 함께 읽힌다. 권한을 모르면(불러오는 중·실패) 설명을 두지 않는다.
                icon={Plug}
                description={canWrite ? '새 API 연결을 만들어 시작하세요.' : permissionsKnown ? 'API 연결 만들기 권한이 없습니다.' : undefined}
                resetFocusRef={searchInputRef}
                searchKeyword={debouncedSearch || undefined}
                onResetSearch={search ? () => patchParams({ q: '', page: 0 }) : undefined}
                // 빈 목록에서 바로 만들 수 있게 다른 목록과 같은 버튼을 둔다(WD-621). 머리말 「새 연결」과 같은 권한·같은 창을 쓴다.
                // 검색 결과 0건(searchKeyword)에서는 TableEmptyRow 가 이 버튼을 그리지 않고 검색 초기화 안내만 보인다.
                emptyAction={
                  canWrite ? (
                    <Button size="sm" variant="outline" onClick={() => handleDialogOpenChange(true)}>
                      <Plus className="h-4 w-4" />
                      새 API 연결 만들기
                    </Button>
                  ) : undefined
                }
              />
            )}
          </TableBody>
        </Table>
      </div>

      {/* 늘 그린다 — 쪽 이동 중·실패 중에도 이전 쪽으로 돌아갈 수 있게. 쪽 수가 1 이하면 컴포넌트가 스스로 숨긴다 */}
      <SimplePagination
        page={page}
        totalPages={totalPages}
        onPageChange={setPage}
        totalElements={totalElements}
        pageSize={pageSize}
      />
    </div>
  );
}
