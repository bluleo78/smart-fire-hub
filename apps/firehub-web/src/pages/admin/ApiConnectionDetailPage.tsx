import { useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Copy, HelpCircle } from 'lucide-react';
import { useEffect, useEffectEvent, useId, useMemo, useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { toast } from 'sonner';

import { apiConnectionsApi } from '@/api/api-connections';
import { StatusBadge } from '@/components/api-connection/StatusBadge';
import { CardSectionHeading } from '@/components/CardSectionHeading';
import { PageHeading } from '@/components/PageHeading';
import { DetailPageTitle } from '@/components/PageTitleSync';
import { PendingButton } from '@/components/PendingButton';
import { FormField } from '@/components/ui/form-field';
import { useConflictReload } from '@/hooks/useConflictReload';
import { useEditModeFocus } from '@/hooks/useEditModeFocus';
import {
  type ExtraHeaderRow,
  extraHeaderRowErrors,
  extraHeaderRowsFromConfig,
  extraHeadersToConfig,
  focusFirstExtraHeaderError,
  normalizedExtraHeaderName,
  renamedDeletedNotice,
  type RenamedPair,
  withoutChangedRowErrors,
  withoutExtraHeaders,
} from '@/lib/api-connection-extra-headers';
import {
  API_BASE_URL_PLACEHOLDER,
  AUTH_FIELD_KEYS,
  AUTH_TYPE_LABEL,
  AUTH_TYPE_OPTIONS,
  authNameError,
  authTypeBadgeVariant,
  authTypeLabel,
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
import { handleApiError, isEditConflict, isGoneError, isNotFoundError } from '@/lib/api-error';
import { formatDateTime } from '@/lib/formatters';
import { isSameLocationPath } from '@/lib/location-path';
import { parseRouteId } from '@/lib/route-id';
import { stripEdgeSpace } from '@/lib/text-rules';
import { MAX_DESCRIPTION_LENGTH } from '@/lib/validations/description';

import { EditConflictDialog } from '../../components/EditConflictDialog';
import { Badge } from '../../components/ui/badge';
import { Button } from '../../components/ui/button';
import { Card, CardContent, CardHeader } from '../../components/ui/card';
import { Input } from '../../components/ui/input';
import { Label } from '../../components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../../components/ui/select';
import { Separator } from '../../components/ui/separator';
import { Skeleton } from '../../components/ui/skeleton';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '../../components/ui/tooltip';
import {
  API_CONNECTION_LIST_KEY,
  API_CONNECTIONS_QUERY_KEY,
  useApiConnection,
  useDeleteApiConnection,
  useTestApiConnection,
  useUpdateApiConnection,
} from '../../hooks/queries/useApiConnections';
import { useInvalidateListsOnEntryNotFound } from '../../hooks/queries/useInvalidateListsOnEntryNotFound';
import { useMyPermissions } from '../../hooks/queries/useMyPermissions';
import { useStillHere } from '../../hooks/useStillHere';
import { useSubmitGuard } from '../../hooks/useSubmitGuard';
import { useUnsavedChangesGuard } from '../../hooks/useUnsavedChangesGuard';
import type {
  ApiConnectionAuthType,
  ApiConnectionResponse,
  StoredApiConnectionAuthType,
  TestConnectionResponse,
} from '../../types/api-connection';
import type { UpdateApiConnectionRequest } from '../../types/api-connection';
import { ApiConnectionDeleteConfirmDialog } from './components/ApiConnectionDeleteConfirmDialog';
import { BasicAuthFields } from './components/BasicAuthFields';
import { ExtraHeadersFields } from './components/ExtraHeadersFields';

/** 기본 정보 카드에서 인라인 오류를 보일 수 있는 칸 (WD-561, 헬스체크 경로는 WD-937) — 선언 순서가 화면 순서(첫 오류 포커스 기준)다. */
const INFO_FIELD_ORDER = ['name', 'baseUrl', 'healthCheckPath'] as const;
type InfoFieldKey = (typeof INFO_FIELD_ORDER)[number];
/** 인증 편집 칸 (WD-561) — 유형·위치에 따라 보이는 칸만 검사한다. 순서·key 는 생성 대화상자와 같은 공용 상수다(WD-666). */
type AuthFieldKey = (typeof AUTH_FIELD_KEYS)[number];

/**
 * (WD-1333) 인증 방식마다 화면에 보이는 인증 칸 — 인증 저장의 서버 필드 오류를 칸 오류로 받을 칸이다.
 * 표에 없는 방식(옛 OAUTH2)이나 보이지 않는 칸의 오류는 칸에 달면 문구가 사라지므로 받지 않고 토스트로 알린다.
 */
const AUTH_SERVER_FIELDS_BY_TYPE: Partial<Record<StoredApiConnectionAuthType, readonly AuthFieldKey[]>> = {
  API_KEY: ['authName', 'apiKey'],
  BASIC: ['username', 'password'],
  BEARER: ['token'],
};

/**
 * 인증 칸 기준 스냅샷(WD-763 리뷰·WD-777) — 인증 편집의 기준이다. 늘 마지막으로 받은 서버 응답으로 만든다.
 * 편집 중 「고쳤는지」(미저장 경고·재조회 때 칸별 병합)와 비밀 유지 판단(가린 키·비밀번호)을 이 값으로 본다.
 * 재조회 때마다 새 응답으로 바꿔(칸별 병합과 함께) 옛 응답의 가린 키를 보내지 않는다(WD-777 결함 2).
 */
interface AuthSeed {
  authType: StoredApiConnectionAuthType;
  placement: string;
  headerName: string;
  paramName: string;
  username: string;
  /** 기준 추가 헤더 행 — 고쳤는지는 행 내용(행 수·행별 이름·값)으로 비교한다(rowsEqual·EXTRA_ROW_CONTENT_KEYS, WD-777) */
  extraHeaderRows: ExtraHeaderRow[];
  /** 키 칸을 비워 두면 유지할 저장 키(가린 값) — API_KEY 로 저장됐고 가린 키가 있을 때만(WD-480·WD-666) */
  maskedKey?: string;
  /** 비밀번호 칸을 비워 두면 유지할 저장 비밀번호(가린 값) — BASIC 으로 저장됐고 가린 비밀번호가 있을 때만(WD-681) */
  maskedPassword?: string;
  /** 토큰 칸을 비워 두면 유지할 저장 Bearer 토큰(가린 값) — BEARER 로 저장됐고 가린 토큰이 있을 때만(WD-1346) */
  maskedToken?: string;
}

/** 인증 기준 스냅샷과 그것을 만든 연결 응답(WD-777) — 편집 중 새 응답이 왔는지(참조가 from 과 다른지) 알려고 함께 둔다. */
interface AuthSnapshot {
  seed: AuthSeed;
  from: ApiConnectionResponse;
}

/**
 * 조회한 연결로 인증 칸 스냅샷을 만든다(WD-763 리뷰).
 * 메인 인증 칸은 추가 헤더 키(extraHeader:…)를 뺀 값으로 채운다(WD-753) — 추가 헤더는 행(extraHeaderRows)으로 따로 둔다.
 * 추가 헤더 행은 인자 응답에서 바로 만든다(WD-777) — 다른 응답에서 만든 행이 섞이지 않게 한다.
 */
function authSeedFrom(connection: ApiConnectionResponse): AuthSeed {
  const mc = withoutExtraHeaders(connection.maskedAuthConfig);
  return {
    authType: connection.authType,
    placement: mc.placement ?? 'header',
    headerName: mc.headerName ?? '',
    paramName: mc.paramName ?? '',
    // (WD-681) 아이디는 비밀이 아니라 가리지 않고 내려온다 — 그대로 채운다
    username: mc.username ?? '',
    extraHeaderRows: extraHeaderRowsFromConfig(connection.maskedAuthConfig),
    maskedKey: connection.authType === 'API_KEY' ? mc.apiKey || undefined : undefined,
    maskedPassword: connection.authType === 'BASIC' ? mc.password || undefined : undefined,
    maskedToken: connection.authType === 'BEARER' ? mc.token || undefined : undefined,
  };
}

/**
 * 연결 응답에서 기본 정보 칸 값(빈 값은 '')을 뽑는다 — 재조회 병합과 충돌 창 다시 불러오기가 같은 모양을 쓰게(WD-1446).
 */
function infoSnapshotFrom(conn: ApiConnectionResponse) {
  return {
    name: conn.name,
    description: conn.description ?? '',
    baseUrl: conn.baseUrl,
    healthCheckPath: conn.healthCheckPath ?? '',
  };
}

/** 연결을 불러오지 못했을 때의 안내(목록 이동·재조회 실패 공통). 재조회 실패는 배경 재조회와 「다시 불러오기」가 같은 id 를 써 토스트 하나로 합친다(WD-1446). */
const LOAD_FAILED_MESSAGE = '연결 정보를 불러오는 데 실패했습니다.';
/** 지워진 연결(404)을 열었거나, 연 사이 지워져 저장·확인·삭제가 404 를 받았을 때(WD-2002)의 안내 — 다른 세션이 지웠을 수 있음을 알린다(WD-1607). 403·잘못된 id·5xx 는 LOAD_FAILED_MESSAGE 를 쓴다. */
const NOT_FOUND_MESSAGE = '연결을 찾을 수 없습니다. 이미 삭제되었을 수 있습니다.';
/** 목록으로 돌려보내는 안내의 토스트 id — 로드 실패 효과와 저장·확인·삭제의 404 가 같이 써 하나만 보이게 한다(WD-2002). */
const NOT_FOUND_TOAST_ID = 'api-connection-not-found';
const REFETCH_FAILED_TOAST_ID = 'api-connection-refetch-failed';

/**
 * 재조회 병합의 칸 하나(WD-777) — 3-way: 기준이 없거나(첫 응답) 지금 값이 이전 기준과 같으면(고치지 않음) 새 값으로 바꾼다.
 * 값이 실제로 달라질 때만 set 하고 true 를 돌려줘, 부르는 쪽이 그 칸 오류만 지울 수 있게 한다(오류 key 가 없는 칸은 반환값을 무시한다).
 */
function mergeField<T>(cur: T, prev: T | undefined, next: T, set: (value: T) => void): boolean {
  if (prev !== undefined && cur !== prev) return false;
  if (cur === next) return false;
  set(next);
  return true;
}

/** 추가 헤더 행 「내용」 비교 키 — 고쳤는지(미저장 경고·재조회 때 덩어리를 지킬지)를 본다(WD-777). */
const EXTRA_ROW_CONTENT_KEYS = ['name', 'value'] as const;
/**
 * 추가 헤더 행 「저장값까지」 비교 키(WD-777) — 고치지 않은 행을 새 행으로 바꿀지 볼 때 쓴다.
 * 이름·값이 같아도 서버의 가린 값이 바뀌었으면 새 행으로 바꿔야 저장 때 새 가린 값을 보낸다.
 */
const EXTRA_ROW_STORED_KEYS = ['name', 'value', 'storedMasked', 'storedName'] as const;

/**
 * 추가 헤더 행 목록이 같은지(WD-777) — 행 수와 행별 keys 값이 같으면 같다(화면 안 id 는 무시, 빈 행도 한 행으로 센다).
 * 내용 키로 「건드렸는지」와 「고쳤는지」를 한 번에 본다 — 빈 행을 더하면 고친 것(미저장 경고), 더했다 지우면 처음과 같아 고치지 않은 것이다.
 * 예전엔 배열 참조로 건드림을 봐서, 빈 행을 더했다 지워도 계속 「건드림」이라 재조회 값을 받지 못하고 덮어썼다(WD-777 결함 3).
 */
function rowsEqual(
  a: ExtraHeaderRow[],
  b: ExtraHeaderRow[],
  keys: readonly (keyof ExtraHeaderRow)[],
): boolean {
  return a.length === b.length && a.every((row, i) => keys.every((key) => row[key] === b[i][key]));
}

/** 고친 추가 헤더 덩어리를 새 기준에 맞춘 결과(WD-788) — rows 는 바꿀 것이 없으면 입력과 같은 배열 참조다. */
interface SyncedStoredRows {
  rows: ExtraHeaderRow[];
  /** 새 기준에 없어(다른 곳에서 지워져) 빼거나 새 행으로 바꾼 저장 행의 원래 이름 — 토스트 안내용 */
  removedNames: string[];
  /** 이전 기준에 없고 새 기준에만 있어(다른 곳에서 더함·이름 변경의 새 이름) 새 기준 순서 자리에 넣은 저장 행의 이름 — 토스트 안내용(WD-796) */
  addedNames: string[];
  /**
   * 사용자가 지운 저장 헤더가 다른 곳에서 대소문자만 바뀐 이름으로 와 되살리지 않은 쌍(WD-804 반려) — 토스트 안내용.
   * from = 사용자가 지운 이전 기준의 저장 이름, to = 새 기준의 이름. 이름이 정확히 같으면 호출 앞쪽에서 이미 걸러져 여기 오지 않는다.
   * 새 기준에서 옛 이름(from)이 사라졌고 대소문자 변형이 정확히 하나일 때만 넣는다. 옛 이름이 남았거나(X-Id 와 x-id 함께) 변형이 둘 이상(X-ID 와 x-id)이면
   * 이름 변경이 아니라 더해진 것이라 넣지 않는다 — 보통의 「더해져」 흐름으로 목록에 들어간다.
   * 사용자가 같은 이름(대소문자 무시)으로 보낼 행을 이미 갖고 있으면 저장 때 서버에서 지워지지 않으므로 넣지 않고, 저장 행도 끼우지 않는다.
   */
  renamedDeleted: RenamedPair[];
}

/**
 * 고친 추가 헤더 덩어리 안의 저장 행(storedName 있음)을 새 기준에 맞춘다(WD-777 리뷰·WD-788).
 * 손대지 않은 저장 행 = 이전 기준에 원래 이름·이름·값이 같은 행이 있는 행이다.
 * - 새 기준에 원래 이름이 같은 행이 있으면: 값을 비워 둔 행(손대지 않은 행·이름 공백만 바꾼 행)은 가린 값을 새 값으로 바꾼다(옛 가린 값을 보내 서버가 400 으로 거절하지 않게).
 * - 새 기준에 그 이름이 없으면(다른 곳에서 지워짐, WD-788):
 *   - 손대지 않은 행은 목록에서 뺀다 — 지워진 헤더를 다시 보내지 않게 한다.
 *   - 손댄 행은 storedName·storedMasked 를 지워 새 행으로 바꾼다 — 사용자가 쓴 이름·값은 지키고, 지워진 헤더의 가린 값은 절대 보내지 않는다
 *     (예전엔 이름 앞뒤 공백만 바꾼 행이 값을 비워도 옛 가린 값을 보내 서버가 거절했다). 값이 비면 저장 때 행 검증이 「값 필수」로 잡는다.
 *   행 id 는 그대로라 남은 행의 오류는 둔다(뺀 행의 오류는 부르는 쪽이 지운다).
 * - 새 기준에만 있는 저장 헤더(다른 곳에서 더함·이름 변경의 새 이름)는 새 기준 순서 자리에 넣는다(WD-796) — 새 기준에서 그 행보다 앞에 있는
 *   저장 이름 중 결과에 있는 마지막 것 바로 뒤, 그런 것이 없으면 맨 앞이다. 끝에 붙이면 새 기준(서버 순서)과 행 순서가 어긋나, 사용자가 고친 행을
 *   원래대로 되돌려도 순서까지 비교하는 미저장 판정(rowsEqual)이 계속 「다름」으로 봐 경고가 남는다. 사용자 새 행은 섞여 있어도 상대 순서만 지키고,
 *   앞선 저장 행 바로 뒤에 이어진 사용자 새 행은 건너뛰어 그 뒤에 넣는다(써 둔 행이 자리를 옮기지 않게).
 *   「새 기준에만」= 이전 기준에도, 맞춘 결과에도 그 원래 이름이 없는 행이다 — 사용자가 덩어리에서 지운 저장 헤더는 이전 기준에 있으므로
 *   재조회로 되살리지 않는다. 이름은 서버 키(storedName) 그대로 비교해, 대소문자만 다른 사용자 새 행과 합치지 않는다(저장 때 중복 검증이 잡는다).
 *   예외(WD-804): 이전 기준에 대소문자만 다른 같은 헤더가 있었는데 지금 행에 그 저장 행이 없으면(사용자가 지움) 아래 규칙을 따른다.
 *     - 사용자가 같은 이름(대소문자 무시)의 행을 이미 갖고 있으면 저장 행을 넣지 않는다 — 사용자의 행이 저장되고, 둘을 함께 두면 중복 검증이 저장을 막는다.
 *     - 새 기준에서 옛 이름이 사라졌고 대소문자 변형이 정확히 하나면 지운 헤더의 이름 변경이므로 되살리지 않고 renamedDeleted 로 알린다.
 *     - 그 밖(옛 이름이 남았거나 변형이 둘 이상)은 어느 것이 옛 헤더인지 알 수 없는 「더해진」 헤더라 모두 보통 흐름으로 넣고 알린다(말없는 삭제 방지).
 */
function syncStoredRows(
  rows: ExtraHeaderRow[],
  prevRows: ExtraHeaderRow[],
  nextRows: ExtraHeaderRow[],
): SyncedStoredRows {
  let changed = false;
  const removedNames: string[] = [];
  const addedNames: string[] = [];
  const renamedDeleted: RenamedPair[] = [];
  const synced: ExtraHeaderRow[] = [];
  for (const row of rows) {
    if (row.storedName === undefined) {
      synced.push(row);
      continue;
    }
    const fresh = nextRows.find((n) => n.storedName === row.storedName);
    if (!fresh) {
      // 서버에서 지워진 헤더(WD-788) — 손대지 않았으면 빼고, 손댔으면 저장값 없는 새 행으로 바꾼다
      const untouched = prevRows.some(
        (p) => p.storedName === row.storedName && p.name === row.name && p.value === row.value,
      );
      changed = true;
      removedNames.push(row.storedName);
      if (!untouched) synced.push({ id: row.id, name: row.name, value: row.value });
      continue;
    }
    // 값을 비워 둔 행은 저장 때 가린 값을 그대로 보낼 수 있다(이름 앞뒤 공백만 바꾼 행 포함 — keptStoredMasked) — 그래서 손댔는지와
    // 상관없이 값이 비었으면 가린 값을 새 기준으로 맞춘다(WD-788 코드 리뷰). 값을 쓴 행은 그 값을 보내므로 가린 값과 무관하다.
    if (row.value === '' && fresh.storedMasked !== row.storedMasked) {
      changed = true;
      synced.push({ ...row, storedMasked: fresh.storedMasked });
      continue;
    }
    synced.push(row);
  }
  // (WD-796) 다른 곳에서 더한 저장 헤더 — 예전엔 고친 덩어리를 지키느라 새 헤더를 버려, 인증 저장이 그 헤더를 말없이 지웠다.
  // 그래서 목록에 넣고 알린다. 행 id 는 새 기준의 것(extraHeaderRowsFromConfig 가 만든 새 id)이라 남은 행 id 와 겹치지 않는다.
  // 넣는 자리는 새 기준 순서를 따른다 — 되돌리면 새 기준과 순서까지 같아져 미저장 경고가 풀리게 한다(WD-796).
  // 새 기준 순서대로 처리하므로 앞서 넣은 행도 「결과에 있는 것」으로 보아 그 뒤에 이어 넣는다.
  nextRows.forEach((fresh, freshIndex) => {
    if (fresh.storedName === undefined) return;
    const name = fresh.storedName;
    if (prevRows.some((p) => p.storedName === name)) return;
    // (WD-804) 사용자가 지운 헤더(이전 기준에 대소문자 무시로 같은 저장 행이 있었는데 지금 행엔 없음)가 대소문자만 바뀌어 오면 되살리지 않는다.
    // 손대지 않은 X-Id 행이 아직 있으면 지운 게 아니므로 이름 변경(지워짐+더해짐)으로 그대로 더한다. 규칙 전체는 SyncedStoredRows.renamedDeleted 참고.
    const lowerName = name.toLowerCase();
    const hasStoredIgnoringCase = (list: ExtraHeaderRow[]) =>
      list.some((r) => r.storedName?.toLowerCase() === lowerName);
    const prev = prevRows.find((p) => p.storedName?.toLowerCase() === lowerName);
    if (prev?.storedName !== undefined && !hasStoredIgnoringCase(rows)) {
      const from = prev.storedName;
      // 새 기준에 옛 이름이 그대로 남아 있거나 대소문자 변형이 둘 이상이면(X-Id·x-id 함께, 또는 X-ID·x-id) 이름이 바뀐 것이 아니라 더해진 것으로 본다.
      // 이름 변경으로 보는 것은 「옛 이름이 사라졌고 대소문자 변형이 정확히 하나」일 때뿐이다 — 변형이 여럿이면 어느 것이 옛 헤더의 새 이름인지 알 수 없어
      // 하나라도 되살리지 않고 넘기면 다른 관리자가 더한 헤더를 인증 저장이 서버에서 말없이 지운다(WD-804 반려). 그래서 모두 아래 「더한 헤더」 흐름으로 넘겨
      // 목록에 넣고 알린다 — 쓸모없는 행이 보이면 사용자가 다시 지우면 되지만, 데이터 손실은 되돌릴 수 없다.
      // 사용자가 같은 이름(대소문자·앞뒤 공백 무시)의 행을 이미 갖고 있으면 저장 때 그 행이 나가므로, 저장 행을 끼워 중복 검증이 저장을 막게 하지 않고
      // 사용자의 행이 이기게 한다(안내도 없다 — 서버에서 지워지지 않고 사용자의 행으로 덮인다).
      if (rows.some((r) => normalizedExtraHeaderName(r.name) === lowerName)) return;
      // 이 행(name)은 옛 이름(from)과 다르다(같으면 위 prevRows 검사에서 이미 끝났다). 그래서 대소문자 변형이 이 행 하나뿐이면 옛 이름은 새 기준에서
      // 사라진 것이고, 그때만 이름 변경이다 — 두 조건을 따로 셀 필요가 없다.
      if (nextRows.filter((n) => n.storedName?.toLowerCase() === lowerName).length === 1) {
        // 되살리지 않되 조용히 넘기지 않는다 — 이름 변경을 알릴 수 있게 모은다.
        renamedDeleted.push({ from, to: name });
        return;
      }
    }
    if (synced.some((s) => s.storedName === name)) return;
    changed = true;
    addedNames.push(name);
    // 새 기준에서 이 행 앞에 있는 저장 이름을 가까운 것부터 보며, 결과에 있는 첫 행(= 결과에 있는 마지막 앞선 행) 바로 뒤에 넣는다
    let insertAt = 0;
    for (let i = freshIndex - 1; i >= 0; i--) {
      const before = nextRows[i].storedName;
      const pos = synced.findIndex((s) => s.storedName !== undefined && s.storedName === before);
      if (pos >= 0) {
        insertAt = pos + 1;
        break;
      }
    }
    // 앞선 저장 행 바로 뒤에 이어진 사용자 새 행(storedName 없음)은 건너뛴다 — 사용자가 써 둔 행이 자리를 옮기지 않게 한다
    // (같은 이름의 새 행이면 저장 때 중복 오류가 뒤의 더한 행에 붙는다). 새 행은 새 기준에 없어 순서 비교·되돌리기와 무관하다.
    if (insertAt > 0) {
      while (insertAt < synced.length && synced[insertAt].storedName === undefined) insertAt++;
    }
    synced.splice(insertAt, 0, fresh);
  });
  return { rows: changed ? synced : rows, removedNames, addedNames, renamedDeleted };
}

/**
 * API 연결 상세 페이지 — 주소 id 를 읽어 본문을 그 id 로 key 해 그린다(WD-763 리뷰, UserDetailPage·ReportTemplateDetailPage 와 같은 방식).
 * 라우트 요소는 :id 로 key 되지 않아, 앱 안 링크로 다른 연결로 옮기면 같은 컴포넌트가 남은 채 id 만 바뀐다.
 * 그러면 인증 편집 상태·입력한 키·토큰·비밀번호·최근 테스트 결과가 새 연결 화면에 남는다 — key 로 다시 만들어 모든 상태를 새로 시작한다.
 */
export default function ApiConnectionDetailPage() {
  const { id } = useParams<{ id: string }>();
  // 숫자가 아닌 id(WD-434)는 null — 본문이 조회 없이 「불러오기 실패」로 안내한다(:id 라우트라 id 가 없는 경우는 없다)
  return <ApiConnectionDetailView key={id} connectionId={parseRouteId(id) ?? null} />;
}

/** API 연결 상세 본문 — 기본 정보/인증/연결 상태 확인/삭제. connectionId 가 null 이면 잘못된 주소 id 다. */
function ApiConnectionDetailView({ connectionId }: { connectionId: number | null }) {
  const navigate = useNavigate();
  // 목록에서 넘겨준 그 목록의 page·검색어(?page=·?q=) — 돌아갈 때 보던 쪽으로 간다(WD-1557). 주소로 바로 들어오면 없다.
  const location = useLocation();
  const listSearch = (location.state as { listSearch?: string } | null)?.listSearch ?? '';
  const listPath = `/admin/api-connections${listSearch === '?' ? '' : listSearch}`;
  // 숫자가 아닌 id(WD-434)는 조회가 꺼져 로딩·오류·데이터가 모두 없는 빈 화면이 됐다 — 없는 id 와 같게 안내한다
  const isInvalidId = connectionId == null;
  const { data: connection, error: loadError, isLoading, isError, isLoadingError, refetch } = useApiConnection(connectionId);
  // 지워진 연결(404)의 상세에 들어온 뒤 목록으로 돌아가면 지워진 행이 남지 않게 목록 쿼리만 무효화한다(WD-1607)
  const queryClient = useQueryClient();
  useInvalidateListsOnEntryNotFound({ isLoadingError, error: loadError }, API_CONNECTION_LIST_KEY);
  const updateMutation = useUpdateApiConnection();
  const deleteMutation = useDeleteApiConnection();
  const testMutation = useTestApiConnection();
  // 지금 확인(POST /{id}/test)·기본 정보 저장·인증 정보 변경 = apiconnection:write, 삭제 = apiconnection:delete (WD-121).
  // 권한이 없으면 버튼은 숨기고 입력은 잠근다 — 입력이 열려 있으면 고친 값이 저장할 수 없는 「미저장 변경」 경고로 남는다.
  // 권한은 렌더마다 읽는다(첫 렌더 값을 고정하지 않는다) — 가드는 오프라인 멈춤 때 ADMIN 을 권한을 모르는 채 들이므로(WD-1234),
  // 권한을 받으면 버튼이 뒤따라 바뀐다. 고정이 필요하면 PermissionsReadyGate 로 감싼다(WD-1238). 서버에 관리자 우회가 없으므로 권한 코드만 본다.
  const { permissions } = useMyPermissions();
  const canWrite = permissions.has('apiconnection:write');
  const canDelete = permissions.has('apiconnection:delete');
  // 마지막 "지금 확인" 응답을 저장 — 상태코드/응답 본문/헤더/요청 URL 노출 (#76)
  const [lastTestResult, setLastTestResult] = useState<TestConnectionResponse | null>(null);
  // WD-920: 연타 가드
  const guardSubmit = useSubmitGuard();

  // 접근성: 라벨↔입력 연결용 id 접두사 (#432).
  // 하드코딩 대신 useId() 를 써서 같은 폼이 여러 번 렌더돼도 id 충돌이 없게 한다.
  // 조기 return(로딩/미존재) 이 아래에 있으므로 반드시 훅 구간 최상단에서 호출한다.
  const baseId = useId();

  /**
   * 편집 기준 시각(WD-1446) — 섹션(기본 정보·인증)마다 따로 둔 낙관적 잠금 기준. 저장 요청에 expectedUpdatedAt 으로 싣는다.
   * 한 기준을 같이 쓰면, 한 섹션을 서버 값으로 다시 불러올 때 아직 고치는 중인 다른 섹션의 기준까지 앞서 가서
   * 그 사이 다른 사람이 바꾼 값을 조용히 덮어쓰게 된다 — 그래서 각 섹션은 자기 폼이 서버 값과 맞춰질 때만 자기 기준을 올린다.
   * - 불러올 때 connection.updatedAt, 재조회 값은 그 섹션을 고치는 중이 아닐 때만 받는다(adoptBaseline).
   * - 내 저장이 성공하면 내 섹션 기준은 응답 값으로 올리고, 다른 섹션은 내가 보낸 기준과 같았을 때만 올린다(applySavedBaseline)
   *   — 그 사이 다른 사람의 변경이 없었다는 뜻이므로 내 연속 저장끼리는 충돌하지 않는다.
   * 서버가 준 문자열 그대로 둔다(Date 로 바꾸면 마이크로초가 잘려 매번 충돌한다).
   */
  const [infoBase, setInfoBase] = useState<string | null>(null);
  const [authBase, setAuthBase] = useState<string | null>(null);
  /** 충돌 창이 가리키는 섹션 — null 이면 창이 닫혀 있다. 다시 불러오기·덮어쓰기가 이 섹션만 다룬다. */
  const [conflictSection, setConflictSection] = useState<'info' | 'auth' | null>(null);
  // 조회 중 창을 닫으면 늦게 온 응답·실패를 버린다(WD-1740)
  const conflictReload = useConflictReload(conflictSection !== null);

  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  // 신규 필드: baseUrl, healthCheckPath
  const [baseUrl, setBaseUrl] = useState('');
  const [healthCheckPath, setHealthCheckPath] = useState('');

  // Auth edit state
  const [isEditingAuth, setIsEditingAuth] = useState(false);
  // (WD-1048) 인증 편집 열림·닫힘 초점은 다른 화면과 같은 공통 훅(WD-415)에 맡긴다 — 직접 짠 ref·effect 를 쓰지 않는다.
  // 열면 편집 영역 첫 칸으로(「인증 정보 변경」이 사라져 초점이 body 로 떨어지던 결함), 닫히면 다시 그려진 「인증 정보 변경」으로 옮긴다.
  // 저장이 비동기로 끝나는 사이 사용자가 다른 칸(예: 이름)으로 옮겼으면 훅이 초점을 빼앗지 않는다.
  const { editButtonRef: authChangeButtonRef, editRegionRef: authEditRef } = useEditModeFocus(isEditingAuth);
  // (WD-1048) 어느 저장 버튼이 진행 중인지 명시 상태로 둔다 — 「저장 중...」 문구를 payload(authType 유무) 추론 대신 이 값으로 가린다.
  // 잠금 자체는 두 버튼 모두 updateMutation.isPending 으로 건다.
  const [savingSection, setSavingSection] = useState<'info' | 'auth' | null>(null);

  // 조회한 방식(옛 OAUTH2 포함)을 그대로 들고 시작하므로 조회 값 범위로 둔다
  const [authType, setAuthType] = useState<StoredApiConnectionAuthType>('API_KEY');
  const [placement, setPlacement] = useState('header');
  const [headerName, setHeaderName] = useState('');
  const [paramName, setParamName] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [token, setToken] = useState('');
  // (WD-681) Basic 인증 — 아이디는 조회값(가리지 않음)으로 채우고, 비밀번호는 다른 비밀처럼 비워 둔 채 시작한다
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  // (WD-753) 추가 인증 헤더 행 — 저장된 헤더는 이름과 가린 값(storedMasked)으로 시작하고 값 칸은 비운다
  const [extraHeaders, setExtraHeaders] = useState<ExtraHeaderRow[]>([]);
  const [extraHeaderErrors, setExtraHeaderErrors] = useState<Record<string, string>>({});

  // (WD-561) 칸별 검증 오류 — 예전엔 토스트로만 알려 어느 칸이 틀렸는지 알기 어려웠다.
  // 기본 정보와 인증은 저장 버튼이 따로라 오류도 따로 둔다(한쪽 저장이 다른 쪽 오류를 건드리지 않게).
  const [infoErrors, setInfoErrors] = useState<FieldErrors<InfoFieldKey>>({});
  const [authErrors, setAuthErrors] = useState<FieldErrors<AuthFieldKey>>({});
  // (WD-1333) 인증 저장이 받은 Base URL 서버 오류 — 기본 정보 오류(infoErrors)와 따로 두고 Base URL 칸에 함께 보인다.
  // 출처가 나뉘어 있어 인증 편집을 닫거나 방식을 바꿀 때 이 오류만 지우면 되고, 기본 정보 쪽 오류는 건드리지 않는다.
  const [authSaveBaseUrlError, setAuthSaveBaseUrlError] = useState<string | undefined>();

  /** 칸 key → 입력 id. 첫 오류 칸 포커스용(FormField htmlFor 와 같은 값). */
  const infoFieldId: Record<InfoFieldKey, string> = {
    name: `${baseId}-name`,
    baseUrl: `${baseId}-base-url`,
    healthCheckPath: `${baseId}-health-path`,
  };
  const authFieldId: Record<AuthFieldKey, string> = {
    authName: `${baseId}-auth-name`,
    apiKey: `${baseId}-api-key`,
    token: `${baseId}-token`,
    username: `${baseId}-username`,
    password: `${baseId}-password`,
  };

  /**
   * 인증 기준 스냅샷과 그 응답(WD-763 리뷰·WD-777) — 편집을 열 때(applyAuthSeed)와 편집 중 재조회 때(mergeAuthFields) 새 응답으로 바꾼다.
   * 렌더 중 비교(고쳤는지·비밀 유지 판단)에 쓰므로 ref 가 아닌 state 로 둔다(react-hooks/refs 룰, 기본 정보의 initialInfo 와 같다).
   * 기준과 그 응답을 한 state 로 묶어, 예전 authSeededFromRef(응답)와 authSeed(기준)가 따로 어긋날 틈을 없앤다.
   */
  const [authSnapshot, setAuthSnapshot] = useState<AuthSnapshot | null>(null);
  const authSeed = authSnapshot?.seed ?? null;

  // 키·비밀번호·토큰 칸을 비워 두면 유지할 저장 가린 값과 그 유지 안내 id — 필수 표시·유지 안내·저장 판단이 이 값 하나를 본다
  // (WD-480·WD-666·WD-681·WD-1346, 칸을 채운 스냅샷 기준). 안내 id 는 입력의 aria-describedby 가 가리킨다.
  const storedMaskedKey = authSeed?.maskedKey;
  const apiKeyHintId = `${baseId}-api-key-keep-hint`;
  const storedMaskedPassword = authSeed?.maskedPassword;
  const passwordHintId = `${baseId}-password-keep-hint`;
  const storedMaskedToken = authSeed?.maskedToken;
  const tokenHintId = `${baseId}-token-keep-hint`;

  /**
   * 저장된 추가 헤더 행(WD-753 리뷰) — 조회한 가린 config 가 바뀔 때만 한 번 만든다(읽기 보기용).
   * 예전엔 렌더마다 다시 만들어 행 id 순번을 계속 올렸다(렌더 중 부수효과). 인증 칸 스냅샷은 응답에서 따로 만든다(authSeedFrom, WD-777).
   */
  const storedExtraHeaderRows = useMemo(
    () => extraHeaderRowsFromConfig(connection?.maskedAuthConfig),
    [connection?.maskedAuthConfig],
  );

  /**
   * 인증 칸(인증 방식·키 위치·헤더/파라미터 이름·Basic 아이디·추가 헤더 행)과 그 스냅샷을 연결 응답으로 모두 채우고 인라인 오류를 비운다
   * (WD-753 리뷰·WD-763). 편집을 열 때(startAuthEdit) 쓴다 — 편집 중 재조회는 칸별 병합(mergeAuthFields)을 쓰고, 닫힌 동안은 읽기 보기가 connection 을 바로 그려 채우지 않는다.
   */
  const applyAuthSeed = (conn: ApiConnectionResponse) => {
    const seed = authSeedFrom(conn);
    setAuthSnapshot({ seed, from: conn });
    fillMainAuthFields(seed);
    setExtraHeaders(seed.extraHeaderRows);
    // 인증 칸을 새 값으로 다시 채우면 이전 값에 대한 인라인 오류도 비운다(WD-666) — 지난 오류 문구가 남지 않게 한다.
    setAuthErrors({});
    setExtraHeaderErrors({});
  };

  /**
   * 메인 인증 칸(방식·키 위치·헤더/파라미터 이름·Basic 아이디)을 스냅샷 값으로 채운다 — 편집을 열 때와, 재조회로 인증 방식이 바뀔 때(WD-788)
   * 함께 쓴다. 칸 목록을 한 곳에 둬 새 인증 칸을 더할 때 한쪽만 빠지지 않게 한다. 추가 헤더·비밀 칸은 부르는 쪽이 정한다.
   */
  function fillMainAuthFields(seed: AuthSeed) {
    setAuthType(seed.authType);
    setPlacement(seed.placement);
    setHeaderName(seed.headerName);
    setParamName(seed.paramName);
    setUsername(seed.username);
  }

  /** 입력한 비밀(키·토큰·비밀번호)을 비운다 — 편집을 닫을 때와 재조회로 인증 방식이 바뀔 때(WD-788) 쓴다. */
  function clearSecretInputs() {
    setApiKey('');
    setToken('');
    setPassword('');
  }

  /** 인증 편집을 연다 — 지금 연결 값으로 칸을 채운다(WD-763 리뷰 — 취소·저장으로 닫았다 다시 열어도 저장값으로 시작한다). */
  const startAuthEdit = () => {
    if (!connection) return;
    applyAuthSeed(connection);
    // 칸을 지금 연결 값으로 다시 채우니 인증 기준도 그 값에 맞춘다(WD-1446) — 안 그러면 이전 편집 중 재조회가 가져온 남의 변경을
    // 칸은 보여 주면서 기준은 옛 값이라, 그대로 저장해도 가짜 충돌이 난다. 내 저장 뒤 재조회 전·실패여도 캐시는 저장 응답이다
    // (useUpdateApiConnection 이 응답을 캐시에 쓴다, WD-1446 리뷰 후속) — 칸과 기준이 같은 응답에서 온다.
    setAuthBase(connection.updatedAt);
    setIsEditingAuth(true);
  };

  /**
   * 인증 편집을 닫는다 — 입력한 키·토큰·비밀번호를 비운다(남은 비밀이 다음 편집에 실리지 않게).
   * 다른 칸과 오류는 다음에 열 때(startAuthEdit) 저장값으로 다시 채운다.
   */
  const closeAuthEdit = () => {
    // WD-1333: 저장이 통과했거나 취소로 그만뒀으니 인증 저장이 받은 Base URL 오류는 더 이상 맞지 않다
    setAuthSaveBaseUrlError(undefined);
    setIsEditingAuth(false);
    clearSecretInputs();
  };

  /** 추가 헤더 행을 고친다(WD-753) — 고치거나 지운 행의 오류만 지운다. */
  const handleExtraHeadersChange = (next: ExtraHeaderRow[]) => {
    setExtraHeaderErrors((prev) => withoutChangedRowErrors(prev, extraHeaders, next));
    setExtraHeaders(next);
  };

  // 서버에서 로드된 기본 정보 초기값 스냅샷 — 이탈 가드용 dirty 비교 기준 (#551)
  // render 중 비교에 사용하므로 ref가 아닌 state로 관리한다 (react-hooks/refs 룰).
  const [initialInfo, setInitialInfo] = useState<{
    name: string;
    description: string;
    baseUrl: string;
    healthCheckPath: string;
  } | null>(null);

  /**
   * 404 등 오류 응답 시 목록으로 리다이렉트 — UserDetailPage와 동일 패턴.
   * 이미 보여 줄 연결이 있으면(충돌 창의 다시 불러오기 재조회가 5xx·네트워크 오류로 실패한 경우 등) 옮기지 않는다 —
   * 고치던 입력이 사라지고 토스트가 겹친다(WD-1446). 다만 다른 곳에서 지워졌거나(404) 권한이 사라진(403) 연결은
   * 캐시가 있어도 더 보여 줄 수 없으니 옮긴다.
   */
  const hasConnection = connection !== undefined;
  const isGone = isGoneError(loadError);
  const isNotFound = isNotFoundError(loadError);
  useEffect(() => {
    // 보여 줄 연결이 있는데 재조회가 404·403 이 아닌 이유(5xx·네트워크)로 실패하면 옮기지 않고 알리기만 한다(WD-1446 리뷰 후속) —
    // 예전엔 이 경우 아무 신호가 없었다. 다시 불러오기 경로도 같은 id 로 알려 토스트가 겹치지 않는다.
    if (!isInvalidId && isError && hasConnection && !isGone) {
      toast.error(LOAD_FAILED_MESSAGE, { id: REFETCH_FAILED_TOAST_ID });
      return;
    }
    if (!isInvalidId && !(isError && (!hasConnection || isGone))) return;
    // 이미 다른 화면으로 떠나는 중이면(주소는 바뀌었고 새 화면을 받는 동안 이 화면이 잠시 남음) 끌고 오지 않는다(WD-2002 리뷰 후속) —
    // 삭제 성공이 이 상세까지 다시 읽어 받은 404 로, 떠난 사용자를 옮기거나 성공한 삭제에 오류 안내를 덧붙이지 않게 한다.
    if (!isSameLocationPath(location.pathname, window.location.pathname)) return;
    // 숫자가 아닌 id 는 마운트 즉시 알린다 — 개발 모드 StrictMode 의 이중 실행에도 토스트가 하나만 남게 id 를 준다
    // 404 면 삭제 안내, 그 밖(403·잘못된 id)은 기존 실패 문구(WD-1607)
    toast.error(isNotFound ? NOT_FOUND_MESSAGE : LOAD_FAILED_MESSAGE, { id: NOT_FOUND_TOAST_ID });
    // 이미 받은 상세를 재조회했더니 404(다른 곳에서 삭제)·403(권한 사라짐)이면 첫 조회 404 와 달리 위 훅이 못 잡으니
    // 돌아갈 목록 캐시를 여기서 바로잡는다 — 둘 다 목록에서 보이는 것이 바뀌었을 수 있다(WD-1607)
    if (isGone && hasConnection) void queryClient.invalidateQueries({ queryKey: API_CONNECTION_LIST_KEY });
    // 다시 열어도 볼 수 없는 상세(404·403·잘못된 id)는 기록을 목록으로 바꾼다 — 쌓으면 목록에서 뒤로 갈 때 그 상세를 열었다가
    // 다시 목록으로 튕긴다(WD-2002 리뷰 후속). 일시 장애(5xx·네트워크)는 쌓아 둬, 뒤로 가기로 다시 열어 볼 수 있게 한다.
    navigate(listPath, { replace: isGone || isInvalidId });
  }, [isError, hasConnection, isGone, isNotFound, isInvalidId, navigate, listPath, location.pathname, queryClient]);

  const markHere = useStillHere();
  /**
   * 저장·「지금 확인」·삭제가 404 면 연 사이 다른 곳에서 지워진 것이라, 내부 번호가 든 서버 문구 대신 삭제 안내를 띄우고 목록으로 간다(WD-2002).
   * 지킬 대상이 사라졌으니 고친 칸이 있어도 이탈 확인은 묻지 않는다. 404 가 아니면 false.
   * @param stillHere 요청 전에 markHere() 로 잡아 둔 판정 — 응답 전에 떠난 사용자를 목록으로 끌고 오지 않는다
   */
  const leaveIfDeleted = (error: unknown, stillHere: () => boolean): boolean => {
    if (!isNotFoundError(error)) return false;
    // 삭제 성공 때처럼 이 연결이 든 캐시(목록·선택 목록·상세)를 모두 낡게 하되, 지금 다시 읽는 것은 목록뿐이다 — 지워진 상세를 읽어 404 를 또 받지 않게
    void queryClient.invalidateQueries({ queryKey: [API_CONNECTIONS_QUERY_KEY], refetchType: 'none' });
    void queryClient.invalidateQueries({ queryKey: API_CONNECTION_LIST_KEY });
    const here = stillHere();
    // 떠난 뒤면 지금 보는 화면의 일로 읽히지 않게 연결 이름을 붙인다
    toast.error(here ? NOT_FOUND_MESSAGE : `"${connection?.name}" ${NOT_FOUND_MESSAGE}`, { id: NOT_FOUND_TOAST_ID });
    // 뒤로 가기가 지워진 상세로 돌아오지 않게 기록을 바꾼다 — 위 조회 실패 effect 와 같다
    if (here) navigate(listPath, { replace: true });
    return true;
  };

  /**
   * 연결 응답을 기본 정보 칸에 칸별로 병합한다(WD-777) — 효과 안에서 부르는 effect event 라 늘 지금 칸 값·기준(initialInfo)을 읽는다.
   * - 처음 받은 응답(기준 없음)이면 모두 채운다.
   * - 재조회면 칸마다: 지금 값 == 이전 기준 값(고치지 않음)이면 새 값으로 바꾸고, 다르면(고침) 지금 값을 둔다.
   *   예전엔 재조회마다 모두 서버 값으로 덮어, 저장 안 한 설명이 인증 저장 뒤 사라졌다(WD-777 결함 1).
   * - 기준은 새 응답 값으로 바꾼다 — 고친 칸은 여전히 「고침」이라 미저장 경고가 남는다(#551).
   * - 새 값으로 바꾼 칸의 인라인 오류만 지운다(WD-666·WD-777 결함 5) — 지킨 칸은 여전히 틀릴 수 있어 오류를 둔다.
   * - 저장 전에 떠난 옛 응답은 여기로 오지 않는다 — 저장 성공 무효화(cancelRefetch)가 버린다(useUpdateApiConnection, WD-1173).
   */
  const mergeInfoFields = useEffectEvent((conn: ApiConnectionResponse) => {
    const next = infoSnapshotFrom(conn);
    // 기준이 없으면(첫 응답) 모든 칸을 채운다 — mergeField 가 prev 없음을 「새 값으로 채움」으로 본다
    const prev = initialInfo ?? undefined;
    // 새 값으로 바꾼(값이 실제로 달라진) 칸 — 그 칸 오류만 지운다
    const replaced: InfoFieldKey[] = [];
    if (mergeField(name, prev?.name, next.name, setName)) replaced.push('name');
    mergeField(description, prev?.description, next.description, setDescription);
    if (mergeField(baseUrl, prev?.baseUrl, next.baseUrl, setBaseUrl)) {
      replaced.push('baseUrl');
      // WD-1333 리뷰 후속: 인증 저장이 받은 Base URL 오류도 옛 값에 대한 것이라 지운다 — 새 값 아래 옛 거절 문구가 남지 않게
      setAuthSaveBaseUrlError(undefined);
    }
    // 헬스체크 경로도 재조회로 새 값이 되면 그 칸 오류를 지운다 — 채워진 값 옆에 이전 값의 오류가 남지 않게 (WD-937)
    if (mergeField(healthCheckPath, prev?.healthCheckPath, next.healthCheckPath, setHealthCheckPath)) replaced.push('healthCheckPath');
    if (replaced.length > 0) setInfoErrors((errs) => withoutKeys(errs, ...replaced));
    // dirty 비교 기준 스냅샷 갱신 (#551) — 저장 없이 사이드바 이동 시 유실 경고용
    setInitialInfo(next);
  });

  /**
   * 재조회한 연결의 updatedAt 을 편집 기준으로 받는다(WD-1446) — 첫 응답이거나, 기본 정보·인증 어느 쪽도 고치는 중이 아닐 때만.
   * 고치는 중(미저장 변경이 있거나 인증 편집이 열림)이면 옛 기준을 지켜, 그동안 다른 사람이 저장했으면 저장 때 충돌로 드러나게 한다.
   * effect event 라 늘 지금 렌더의 dirty·편집 상태를 읽는다.
   */
  const adoptBaseline = useEffectEvent((conn: ApiConnectionResponse) => {
    if (infoBase === null || !isInfoDirty) setInfoBase(conn.updatedAt);
    if (authBase === null || !isEditingAuth) setAuthBase(conn.updatedAt);
  });

  /**
   * 내 저장이 성공했을 때 기준을 올린다(WD-1446). sent 는 그 저장이 보낸 기준(덮어쓰기면 undefined), saved 는 응답의 updatedAt.
   * 내 섹션은 응답 값으로, 다른 섹션은 sent 와 같았을 때만(그 사이 남의 변경이 없었을 때만) 응답 값으로 올린다.
   */
  const applySavedBaseline = (section: 'info' | 'auth', sent: string | undefined, saved: string | undefined) => {
    if (!saved) return;
    const follow = (cur: string | null) => (sent !== undefined && cur === sent ? saved : cur);
    if (section === 'info') {
      setInfoBase(saved);
      setAuthBase(follow);
    } else {
      setAuthBase(saved);
      setInfoBase(follow);
    }
  };

  /**
   * 연결 응답이 새로 오면(첫 조회·재조회) 기본 정보를 칸별로 병합한다(WD-777). connection 참조는 TanStack Query 가 같은 응답이면 공유하므로
   * 실제로는 첫 조회·재조회 때만 실행된다. 인증 칸은 여기서 채우지 않는다(WD-763) — 편집을 열 때와 편집 중 재조회 때(아래 효과)만 채운다.
   */
  useEffect(() => {
    if (!connection) return;
    mergeInfoFields(connection);
    adoptBaseline(connection);
  }, [connection]);

  // 기본 정보 폼이 로드된 초기값과 달라졌는지 여부 (#551)
  const isInfoDirty =
    initialInfo !== null &&
    (name !== initialInfo.name ||
      description !== initialInfo.description ||
      baseUrl !== initialInfo.baseUrl ||
      healthCheckPath !== initialInfo.healthCheckPath);
  /**
   * 방식에 딸린 메인 인증 칸(위치·헤더/파라미터 이름·Basic 아이디)이 기준과 다르거나 새 비밀을 입력했는지(WD-788).
   * 미저장 경고(isAuthDirty)와 재조회로 방식이 바뀔 때의 안내(mergeAuthFields)가 같은 칸 목록으로 보게 한 곳에 둔다.
   */
  function mainAuthEdited(seed: AuthSeed): boolean {
    return (
      placement !== seed.placement ||
      headerName !== seed.headerName ||
      paramName !== seed.paramName ||
      username !== seed.username ||
      apiKey.trim() !== '' ||
      token.trim() !== '' ||
      password !== ''
    );
  }

  /** 편집 중일 때의 스냅샷 — 닫혀 있으면 null 이라 아래 판정이 모두 거짓이 된다 */
  const editingSeed = isEditingAuth ? authSeed : null;
  /**
   * 인증 편집에서 고친 것이 있는지 — 미저장 경고(#551) 판단에 쓴다. 기준 스냅샷(늘 마지막 응답)과 비교한다(WD-763 리뷰·WD-777).
   * - 메인 인증 칸(방식·위치·헤더/파라미터 이름)이나 Basic 아이디가 기준과 다르다.
   * - 새 키·토큰·비밀번호를 입력했다(#551·WD-681).
   * - 추가 헤더 행 내용(행 수·이름·값, 빈 행 포함)이 기준과 다르다(WD-753·WD-777).
   */
  const isAuthDirty =
    editingSeed !== null &&
    (authType !== editingSeed.authType ||
      mainAuthEdited(editingSeed) ||
      !rowsEqual(extraHeaders, editingSeed.extraHeaderRows, EXTRA_ROW_CONTENT_KEYS));

  /**
   * 편집 중 새 연결 응답을 인증 칸에 칸별로 병합한다(WD-777) — 효과 안에서 부르는 effect event 라 늘 지금 칸 값·스냅샷을 읽는다.
   * 같은 응답(스냅샷의 from 과 같은 참조)이면 아무것도 하지 않는다 — 편집을 연 직후(startAuthEdit 가 이미 채움)도 여기에 걸린다.
   * - 인증 방식·키 위치·헤더 이름·파라미터 이름·Basic 아이디: 칸마다 지금 값 == 이전 기준 값이면 새 값, 다르면(고침) 지금 값을 둔다.
   * - 추가 헤더 행: 한 덩어리로 — 지금 행 내용이 이전 기준과 같으면 새 행으로 바꾼다(행에 서버 쪽 안정 id 가 없어 행끼리 짝지을 수 없다).
   * - 비밀 칸(키·토큰·비밀번호)은 채우지 않는다 — 입력한 비밀은 서버 값과 비교할 수 없다. 비워 두면 유지할 가린 값은 새 기준의 값이다(결함 2).
   * - 기준은 새 응답으로 바꾼다 — 고친 칸은 여전히 「고침」이라 미저장 경고가 남는다.
   * - 새 값으로 바꾼 칸의 오류만 지운다(결함 5): 헤더/파라미터 이름·키 위치 → authName, 아이디 → username, 추가 헤더를 바꿨을 때만 행 오류 전체.
   * - 사용자는 방식을 고치지 않았는데 재조회로 방식이 바뀌면(WD-788), 방식에 딸린 칸은 칸별 병합하지 않고 모두 새 기준 값으로 바꾼다(아래 주석).
   */
  const mergeAuthFields = useEffectEvent((conn: ApiConnectionResponse) => {
    if (!authSnapshot || authSnapshot.from === conn) return;
    const prev = authSnapshot.seed;
    const next = authSeedFrom(conn);
    // 새 값으로 바꾼(값이 실제로 달라진) 칸의 오류 key
    const cleared: AuthFieldKey[] = [];
    if (authType === prev.authType && next.authType !== prev.authType) {
      // (WD-788) 다른 곳에서 인증 방식이 바뀌었다 — 옛 방식에서 고친 칸(헤더 이름 등)을 지키면 새 방식 화면에서 숨은 채 남아,
      // 저장할 수 없는 미저장 경고가 계속 뜨고 옛 방식의 키를 새 방식에 보낼 수 있다. 그래서 딸린 칸(위치·헤더/파라미터 이름·아이디)은
      // 새 기준 값으로, 입력한 비밀(키·토큰·비밀번호)은 비운다. 추가 헤더는 방식과 무관해 아래 규칙 그대로 둔다.
      const editedDependent = mainAuthEdited(prev);
      fillMainAuthFields(next);
      clearSecretInputs();
      // 칸이 모두 새 방식 값으로 바뀌어 지난 인증 칸 오류는 어느 칸에도 맞지 않는다
      cleared.push(...AUTH_FIELD_KEYS);
      // 고친 것을 말없이 버리지 않게 알린다 — StrictMode 이중 실행에도 하나만 남게 id 를 준다.
      // 방식 이름은 괄호로 감싼다(WD-796) — 「API Key으로」처럼 이름 끝소리에 따라 조사가 틀리지 않게 조사를 이름에 붙이지 않는다.
      if (editedDependent) {
        toast.info(
          `다른 곳에서 인증 방식이 바뀌어(${authTypeLabel(next.authType, 'full')}), 고친 인증 칸을 새 값으로 바꿨습니다.`,
          { id: 'api-connection-auth-type-changed' },
        );
      }
    } else {
      mergeField(authType, prev.authType, next.authType, setAuthType);
      // 위치가 바뀌면 이름 칸이 헤더 이름 ↔ 파라미터 이름으로 바뀌어, 지난 이름 칸 오류가 다른 칸에 붙지 않게 지운다
      if (mergeField(placement, prev.placement, next.placement, setPlacement)) cleared.push('authName');
      if (mergeField(headerName, prev.headerName, next.headerName, setHeaderName)) cleared.push('authName');
      if (mergeField(paramName, prev.paramName, next.paramName, setParamName)) cleared.push('authName');
      if (mergeField(username, prev.username, next.username, setUsername)) cleared.push('username');
    }
    // 추가 헤더는 덩어리로 — 고치지 않았고 새 행이 (가린 값까지) 다를 때만 바꾸고 행 오류를 비운다(행 id 가 바뀌어 지난 오류가 남지 않게)
    if (rowsEqual(extraHeaders, prev.extraHeaderRows, EXTRA_ROW_CONTENT_KEYS)) {
      if (!rowsEqual(extraHeaders, next.extraHeaderRows, EXTRA_ROW_STORED_KEYS)) {
        setExtraHeaders(next.extraHeaderRows);
        setExtraHeaderErrors({});
      }
    } else {
      // 고친 덩어리는 지키되, 그 안의 손대지 않은 저장 행(이전 기준 행과 이름·값이 같은 행)의 가린 값은 새 기준의 같은 이름 행 값으로 맞춘다
      // (WD-777 리뷰) — 메인 키처럼 「기준은 늘 최신」이라, 옛 응답의 가린 값을 보내 서버가 400 으로 거절하는 일을 막는다.
      // 값을 쓴 행은 그 값을 보내므로 가린 값을 건드리지 않는다(값을 비운 행은 손댔어도 맞춘다 — syncStoredRows). 새 기준에 그 이름이 없으면(다른 곳에서 지워짐) 손대지 않은 행은 빼고
      // 손댄 행은 새 행으로 바꾼다(WD-788). 남은 행은 id 가 그대로라 행 오류도 두고, 뺀 행의 오류만 지운다.
      const synced = syncStoredRows(extraHeaders, prev.extraHeaderRows, next.extraHeaderRows);
      if (synced.rows !== extraHeaders) {
        setExtraHeaderErrors((errs) => withoutChangedRowErrors(errs, extraHeaders, synced.rows));
        setExtraHeaders(synced.rows);
      }
      if (synced.removedNames.length > 0) {
        toast.info(`다른 곳에서 추가 헤더(${synced.removedNames.join(', ')})가 지워져 목록을 맞췄습니다.`, {
          // 이름 목록을 id 에 넣어 다른 안내는 서로 덮어쓰지 않고 같은 병합의 이중 실행(StrictMode)은 하나로 모은다(WD-804)
          id: `api-connection-extra-headers-removed:${synced.removedNames.join(',')}`,
        });
      }
      // (WD-796) 다른 곳에서 더한 헤더를 목록(새 기준 순서 자리)에 넣었음을 알린다 — 이름 변경이면 위의 「지워짐」과 함께 떠 바뀐 것을 둘 다 보게 한다
      if (synced.addedNames.length > 0) {
        toast.info(`다른 곳에서 추가 헤더(${synced.addedNames.join(', ')})가 더해져 목록에 넣었습니다.`, {
          // 이름 목록을 id 에 넣는다 — 4초 안의 두 번째 재조회 안내가 첫 안내를 덮어쓰지 않게(WD-804)
          id: `api-connection-extra-headers-added:${synced.addedNames.join(',')}`,
        });
      }
      // (WD-804 반려) 사용자가 지운 헤더가 다른 곳에서 대소문자만 바뀌어 왔다 — 지운 대로 두되 알린다. 여럿이면 `옛→새` 쌍을 한 토스트에 이어 넣는다.
      if (synced.renamedDeleted.length > 0) {
        const pairs = synced.renamedDeleted.map((r) => `${r.from}→${r.to}`).join(', ');
        toast.info(renamedDeletedNotice(synced.renamedDeleted), {
          // 이름 쌍 목록을 id 에 넣어 「더해짐」 등 다른 안내와 서로 덮어쓰지 않게 한다
          id: `api-connection-extra-headers-renamed-deleted:${pairs}`,
        });
      }
    }
    if (cleared.length > 0) setAuthErrors((errs) => withoutKeys(errs, ...cleared));
    setAuthSnapshot({ seed: next, from: conn });
  });

  /**
   * 편집 중 연결이 다시 불러와지면 인증 칸을 칸별로 병합한다(WD-763·WD-777).
   * 연결은 기본 정보 저장·인증 저장 뒤 무효화(invalidateQueries — 저장 응답이 끝나도 재조회는 기다리지 않는다)와, 마운트 때 staleTime(30초)이
   * 지난 캐시로 그린 뒤의 배경 재조회로 다시 불러와진다(창 포커스 재조회는 lib/query-client.ts 에서 꺼 두었다).
   * - 닫혀 있으면 채우지 않는다 — 읽기 보기는 connection 을 바로 그리고, 열 때(startAuthEdit) 그때의 연결로 채운다.
   * - 의존성은 연결 응답과 편집 여부뿐이다 — 타이핑(고친 칸을 기준 값으로 되돌림 등)으로 다시 채우지 않는다(WD-777 결함 4).
   * 다른 연결로 옮기면 페이지가 그 id 로 다시 마운트돼(바깥 ApiConnectionDetailPage 의 key) 편집이 닫히고 입력한 비밀도 사라진다.
   */
  useEffect(() => {
    if (!connection || !isEditingAuth) return;
    mergeAuthFields(connection);
  }, [connection, isEditingAuth]);

  const { dialog: unsavedChangesDialog, requestNavigate } = useUnsavedChangesGuard(
    isInfoDirty || isAuthDirty,
  );

  /**
   * 기본 정보(이름/설명/baseUrl/healthCheckPath) 저장.
   * (WD-561) 이름·Base URL·헬스체크 경로(WD-937)를 한꺼번에 검사해 칸마다 인라인 오류를 달고, 첫 오류 칸으로 포커스를 옮긴다.
   */
  const handleSaveInfo = async (overwrite = false) => {
    // 숫자만으로 된 주소 id(connectionId)로만 저장한다(WD-628) — 화면도 그 id 로 조회했다
    if (connectionId == null) return;
    const nextErrors: FieldErrors<InfoFieldKey> = {
      name: connectionNameError(name),
      // Base URL은 API 연결의 필수 값 — 빈 값으로 저장하면 백엔드가 null 처리해 무음으로 무시하므로 클라이언트에서 차단 (#124)
      // 형식도 생성 대화상자와 같은 규칙으로 클라이언트에서 막는다(WD-909).
      baseUrl: baseUrlError(baseUrl),
      // 헬스체크 경로는 입력했다면 /로 시작해야 한다 — 서버(UpdateApiConnectionRequest)도 400 으로 거절하므로, 요청 전에
      // 생성 대화상자와 같은 공용 규칙으로 칸 아래에 알린다(예전엔 토스트로만 알려 어느 칸인지 몰랐다, WD-937)
      healthCheckPath: healthCheckPathError(healthCheckPath),
    };
    setInfoErrors(nextErrors);
    if (focusFirstError(INFO_FIELD_ORDER, nextErrors, infoFieldId)) {
      // 덮어쓰기 중이면 충돌 창이 칸 오류를 가리지 않게 닫는다
      setConflictSection(null);
      return;
    }
    // 이 저장이 보내는 기준(덮어쓰기는 없음) — 성공 때 다른 섹션 기준을 따라 올릴지 가르는 데 쓴다
    const sentBase = overwrite || infoBase === null ? undefined : infoBase;
    setSavingSection('info');
    const stillHere = markHere();
    // WD-1162: 이름을 안 고쳤으면 저장 이름을 그대로 보내 서버가 이름을 건드리지 않게 하고, 고쳤으면 서버와 같은 유니코드 공백 기준으로 다듬는다.
    const sentName = name === initialInfo?.name ? name : stripEdgeSpace(name);
    try {
      const saved = await updateMutation.mutateAsync({
        id: connectionId,
        data: {
          name: sentName,
          description: description.trim() || undefined,
          baseUrl: baseUrl.trim(),
          // 빈 문자열도 그대로 전달해야 backend 가 명시적 clear 로 인식한다 (#115)
          healthCheckPath: healthCheckPath.trim(),
          // 편집 기준 시각(WD-1446) — 덮어쓰기는 키를 빼서 서버가 비교하지 않게 한다
          ...(sentBase === undefined ? {} : { expectedUpdatedAt: sentBase }),
        },
      });
      setConflictSection(null);
      // 내 저장이 서버 기준을 올렸다 — 이어지는 저장(인증 포함)이 자기 저장과 충돌하지 않게 응답 값으로 맞춘다
      applySavedBaseline('info', sentBase, saved?.updatedAt);
      toast.success('연결 정보가 업데이트되었습니다.');
      // WD-1333 리뷰 후속: 서버가 지금 Base URL 을 받아들였으니 인증 저장이 받은 Base URL 오류는 낡았다 — 성공일 때만 지운다
      // (요청 전 검증 실패·실패 응답에는 서버가 다시 판정하지 않았을 수 있다).
      setAuthSaveBaseUrlError(undefined);
      // WD-1162: 서버가 겹침 때문에 공백을 안 다듬고 저장 이름을 유지했으면(공백 차이일 때만) 알린다.
      if (
        saved?.name !== undefined &&
        saved.name !== sentName &&
        stripEdgeSpace(saved.name) === stripEdgeSpace(sentName)
      ) {
        toast.info(`같은 이름의 연결이 있어 앞뒤 공백을 다듬지 않고 저장된 이름 「${saved.name}」을 유지했습니다.`);
      }
      // 저장 성공 시 dirty 기준 스냅샷을 갱신한다 (#551)
      // 설명·baseUrl·healthCheckPath 는 trim() 전 원본 상태값을 그대로 기준으로 삼아야 이후 dirty 비교가 실제 입력창 값과 어긋나지 않는다.
      // WD-1162 리뷰 후속: 이름은 입력값이 아니라 서버가 저장한 이름(saved.name)을 기준·칸 값으로 둔다 — 입력값을 기준으로 두면
      //   재조회 전(또는 재조회 실패) 다시 저장할 때 다듬지 않은 이름을 「고침」으로 보고 다듬어 보내, 겹침이 없어도 서버가 돌려준
      //   이름과 달라 유지 안내가 잘못 뜬다. 저장 중 사용자가 이름을 또 고쳤으면(칸 값이 보낸 때와 다름) 그 입력은 덮지 않는다.
      const savedName = saved?.name ?? sentName;
      setName((current) => (current === name ? savedName : current));
      setInitialInfo({ name: savedName, description, baseUrl, healthCheckPath });
    } catch (error) {
      // 편집 충돌(409 EDIT_CONFLICT, WD-1446)은 토스트·칸 오류 없이 충돌 창으로 알린다
      if (isEditConflict(error)) {
        setConflictSection('info');
        return;
      }
      // 덮어쓰기 재시도가 다른 이유로 실패하면 창을 닫아 그 오류(토스트·칸 오류)가 보이게 한다
      setConflictSection(null);
      if (leaveIfDeleted(error, stillHere)) return;
      // WD-1333: 서버가 칸을 지목한 400(errors.baseUrl 등)은 토스트가 아니라 그 칸의 인라인 오류·포커스로 보인다
      // (목록 대화상자 WD-1249 와 같은 규칙). 화면이 모르는 칸이 섞였거나 errors 가 없으면 null → 기존대로 토스트.
      // 칸 오류는 그 칸을 고치면 입력 핸들러가 지운다.
      const fieldErrs = serverFieldErrors(error, INFO_FIELD_ORDER);
      if (fieldErrs) {
        setInfoErrors((prev) => ({ ...prev, ...fieldErrs }));
        focusFirstError(INFO_FIELD_ORDER, fieldErrs, infoFieldId);
        return;
      }
      handleApiError(error, '연결 정보 업데이트에 실패했습니다.');
    } finally {
      setSavingSection(null);
    }
  };

  /**
   * 인증 설정 저장.
   * (WD-561) 지금 보이는 인증 칸을 한꺼번에 검사해 칸마다 인라인 오류를 달고, 첫 오류 칸으로 포커스를 옮긴다.
   */
  const handleSaveAuth = async (overwrite = false) => {
    if (connectionId == null) return;

    const nextErrors: FieldErrors<AuthFieldKey> = {};
    const authConfig: Record<string, string> = { authType };
    if (authType === 'API_KEY') {
      authConfig.placement = placement;
      // 키 칸을 비워 두면 「저장된 키 유지」(WD-480): 조회로 받은 가린 값(****XXXX)을 그대로 보내면
      // 서버(resolveMaskedSecrets, WD-179)가 저장 원문을 유지한다. 유지 가능 여부는 필수 표시·안내 문구와 같은
      // storedMaskedKey 하나로 정한다(WD-666) — 인증 방식을 바꾸거나 저장된 키가 없으면 새 키를 반드시 받아야 한다.
      // 빈 키 판정은 생성·저장 전 테스트·서버와 같은 공용 헬퍼로 한다(WD-639).
      const missingKey = missingSecretMessage('API_KEY', apiKey);
      const keyValue = missingKey ? storedMaskedKey : apiKey;
      nextErrors.authName = authNameError(placement, placement === 'header' ? headerName : paramName);
      // 유지할 저장 키도 없을 때만 키 칸 오류다
      if (!keyValue && missingKey) nextErrors.apiKey = missingKey;
      if (placement === 'header') authConfig.headerName = headerName;
      else authConfig.paramName = paramName;
      if (keyValue) authConfig.apiKey = keyValue;
    } else if (authType === 'BASIC') {
      // (WD-681) 비밀번호 칸을 비워 두면 키 칸과 같이 조회로 받은 가린 값을 그대로 보내 저장된 비밀번호를 유지한다.
      // 유지할 비밀번호가 없을 때(다른 방식에서 바꾸는 중 등)만 비밀번호 칸 오류다. 아이디는 서버처럼 그대로 보낸다.
      const missingPassword = missingSecretMessage('BASIC', password);
      const passwordValue = missingPassword ? storedMaskedPassword : password;
      nextErrors.username = basicUsernameError(username);
      if (!passwordValue && missingPassword) nextErrors.password = missingPassword;
      authConfig.username = username;
      if (passwordValue) authConfig.password = passwordValue;
    } else {
      // 접두어만 있는 토큰(「Bearer 」)도 빈 토큰이다 — 생성·저장 전 테스트·서버와 같은 규칙·문구(WD-639).
      const missingToken = missingSecretMessage('BEARER', token);
      // (WD-1346) 토큰 칸을 비워 두면 키·비밀번호처럼 조회로 받은 가린 값을 보내 서버가 저장 원문을 유지한다.
      // 비우고 보내면 토큰이 지워지거나 저장이 막혀, 추가 헤더만 고치는 저장도 못 했다. 유지할 토큰이 없을 때만 오류.
      const tokenValue = missingToken ? storedMaskedToken : token;
      if (!tokenValue && missingToken) nextErrors.token = missingToken;
      if (tokenValue) authConfig.token = tokenValue;
    }

    // (WD-753) 추가 헤더 행도 검사한다 — 메인 인증 칸 다음 화면 순서라 메인 칸 오류가 먼저 포커스를 받는다
    const nextExtraErrors = extraHeaderRowErrors(extraHeaders);
    setAuthErrors(nextErrors);
    setExtraHeaderErrors(nextExtraErrors);
    if (focusFirstError(AUTH_FIELD_KEYS, nextErrors, authFieldId) || focusFirstExtraHeaderError(extraHeaders, nextExtraErrors)) {
      // 덮어쓰기 중이면 충돌 창이 칸 오류를 가리지 않게 닫는다
      setConflictSection(null);
      return;
    }
    const sentBase = overwrite || authBase === null ? undefined : authBase;

    // 서버는 authConfig 를 통째로 바꿔 저장하므로 추가 헤더 조각을 반드시 함께 싣는다 — 빼면 저장된 추가 헤더가 지워진다.
    // 값을 비운 저장 행은 가린 값을 보내 서버가 저장 원문을 유지한다(방식을 바꾸는 저장도 같다).
    const data: UpdateApiConnectionRequest = {
      authType,
      authConfig: { ...authConfig, ...extraHeadersToConfig(extraHeaders) },
      // 편집 기준 시각(WD-1446) — 덮어쓰기는 키를 빼서 서버가 비교하지 않게 한다
      ...(sentBase === undefined ? {} : { expectedUpdatedAt: sentBase }),
    };
    setSavingSection('auth');
    const stillHere = markHere();
    try {
      const saved = await updateMutation.mutateAsync({ id: connectionId, data });
      setConflictSection(null);
      applySavedBaseline('auth', sentBase, saved?.updatedAt);
      toast.success('인증 정보가 업데이트되었습니다.');
      closeAuthEdit();
    } catch (error) {
      // 편집 충돌(409 EDIT_CONFLICT, WD-1446)은 토스트·칸 오류 없이 충돌 창으로 알린다 — 인증 편집과 입력값은 그대로 둔다
      if (isEditConflict(error)) {
        setConflictSection('auth');
        return;
      }
      setConflictSection(null);
      if (leaveIfDeleted(error, stillHere)) return;
      // WD-1333: 서버가 칸을 지목한 400 은 토스트 대신 그 칸의 인라인 오류·포커스로 보인다. baseUrl 은 기본 정보 칸이라
      // 따로 떼어 infoErrors 로 보내고 나머지는 인증 칸(authErrors)으로 보낸다. 화면이 모르는 칸이 섞였거나 errors 가
      // 없으면 null → 기존대로 토스트. 인증 편집은 그대로 열어 두어 입력값을 지키고, 칸 오류는 그 칸을 고치면 지워진다.
      // 지금 인증 방식·위치에서 보이는 인증 칸 + baseUrl 만 칸 오류로 받는다 — 보이지 않는 칸이 섞이면 null → 토스트.
      // 인증 저장은 baseUrl 을 보내지 않아 서버는 저장된 Base URL 을 본다 — Base URL 칸을 고쳐 두고 저장하지 않았으면
      // 칸에 보이는 값이 서버가 거절한 값이 아니므로 칸 오류로 달지 않고(모르는 칸으로 보아 null) 토스트로 알린다.
      const visibleAuthFields = AUTH_SERVER_FIELDS_BY_TYPE[authType] ?? [];
      const baseUrlShowsSaved = baseUrl === initialInfo?.baseUrl;
      const fieldErrs = serverFieldErrors(error, baseUrlShowsSaved ? [...visibleAuthFields, 'baseUrl'] : visibleAuthFields);
      if (fieldErrs) {
        const { baseUrl: baseUrlMessage, ...authPart } = fieldErrs;
        setAuthSaveBaseUrlError(baseUrlMessage);
        setAuthErrors((prev) => ({ ...prev, ...authPart }));
        // 인증 칸 오류가 있으면 지금 편집 중인 인증 칸을 먼저 포커스하고, 없을 때(baseUrl 만)에만 기본 정보 칸으로 옮긴다
        if (!focusFirstError(AUTH_FIELD_KEYS, authPart, authFieldId) && baseUrlMessage) {
          document.getElementById(infoFieldId.baseUrl)?.focus();
        }
        return;
      }
      handleApiError(error, '인증 정보 업데이트에 실패했습니다.');
    } finally {
      setSavingSection(null);
    }
  };

  /**
   * 충돌 창의 「다시 불러오기」(WD-1446) — 상세를 다시 받아 충돌한 섹션만 서버 값으로 되돌리고 기준 시각을 맞춘 뒤 창을 닫는다.
   * 다른 섹션의 입력은 건드리지 않는다. 돌려준 Promise 로 창이 불러오는 동안 잠긴다(WD-678). 실패하면 창을 열어 둔 채 알린다.
   */
  const reloadConflictSection = async () => {
    const section = conflictSection;
    if (!section || connectionId == null) return;
    // refetch 는 응답이 오는 즉시 캐시를 바꿔 폼이 따라 바뀌므로, API 를 직접 부르고 창이 그대로일 때만 캐시에 쓴다(WD-1740).
    let fresh: ApiConnectionResponse | undefined;
    try {
      fresh = await conflictReload.fetchLatest([API_CONNECTIONS_QUERY_KEY, connectionId], () =>
        apiConnectionsApi.getById(connectionId).then((r) => r.data),
      );
    } catch (error) {
      // 지워졌거나(404) 권한이 없으면(403) 상세 쿼리를 오류 상태로 만들어 목록 이동은 위 효과에 맡긴다(토스트도 거기서 한 번).
      // 재조회가 끝날 때까지 창을 잠가 두고 먼저 닫지 않는다 — 닫으면 지워진 연결의 폼을 고칠 수 있다(WD-1740 리뷰 후속).
      // 재조회가 404·403 이 아니면 아래처럼 창을 둔 채 알려 다시 누르게 한다
      if (isGoneError(error)) {
        const { error: detailError } = await refetch();
        if (isGoneError(detailError)) return;
      }
      // 그 밖의 실패는 입력·창을 그대로 두고 여기서 토스트 한 번만 띄운다
      toast.error(LOAD_FAILED_MESSAGE, { id: REFETCH_FAILED_TOAST_ID });
      return;
    }
    // 그사이 창이 닫혔다(WD-1740)
    if (!fresh) return;
    // 다시 불러온 섹션의 칸과 기준만 바꾼다 — 다른 섹션은 아직 서버 값과 맞춰지지 않았을 수 있다(WD-1446)
    setAuthSaveBaseUrlError(undefined);
    if (section === 'info') {
      const next = infoSnapshotFrom(fresh);
      setName(next.name);
      setDescription(next.description);
      setBaseUrl(next.baseUrl);
      setHealthCheckPath(next.healthCheckPath);
      setInitialInfo(next);
      setInfoErrors({});
      setInfoBase(fresh.updatedAt);
    } else {
      // 인증 칸·스냅샷·행을 서버 값으로 다시 채우고 입력한 비밀은 비운다 — 편집은 열어 둔다
      applyAuthSeed(fresh);
      clearSecretInputs();
      setAuthBase(fresh.updatedAt);
    }
    setConflictSection(null);
  };

  /** 연결 즉시 테스트 */
  const handleTest = guardSubmit(async () => {
    if (!connection) return;
    const stillHere = markHere();
    try {
      const result = await testMutation.mutateAsync(connection.id);
      // 응답 본문/헤더 등 디버깅 정보를 카드로 노출 (#76)
      setLastTestResult(result);
      if (result.ok) {
        toast.success(`연결 정상 (HTTP ${result.status ?? '-'}, ${result.latencyMs}ms)`);
      } else {
        toast.error(`연결 이상: ${result.errorMessage ?? '알 수 없는 오류'}`);
      }
    } catch (error) {
      // WD-920: 실패 시 낡은 결과 비움
      setLastTestResult(null);
      if (leaveIfDeleted(error, stillHere)) return;
      handleApiError(error, '연결 테스트에 실패했습니다.');
    }
  });

  /**
   * 응답 본문을 Content-Type 또는 첫 글자 기반으로 JSON pretty-print.
   * 파싱 실패 시 원본을 그대로 반환 (HTML 에러 페이지 등).
   */
  const formatResponseBody = (body: string | null, contentType: string | null): string => {
    if (!body) return '';
    const looksJson =
      (contentType ?? '').toLowerCase().includes('json') ||
      body.trimStart().startsWith('{') ||
      body.trimStart().startsWith('[');
    if (!looksJson) return body;
    try {
      return JSON.stringify(JSON.parse(body), null, 2);
    } catch {
      return body;
    }
  };

  /** 클립보드 복사 — 비동기 실패 시 토스트 안내 */
  const handleCopy = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast.success(`${label} 복사됨`);
    } catch {
      toast.error('복사에 실패했습니다.');
    }
  };

  const handleDelete = async () => {
    if (connectionId == null || !connection) return;
    const stillHere = markHere();
    try {
      await deleteMutation.mutateAsync(connectionId);
      toast.success(`"${connection.name}" 연결이 삭제되었습니다.`);
      // 응답 전에 다른 화면으로 떠났으면 끌고 오지 않는다. 기록은 leaveIfDeleted 와 같은 까닭으로 바꾼다(WD-2002 리뷰 후속)
      if (stillHere()) navigate(listPath, { replace: true });
    } catch (error) {
      if (leaveIfDeleted(error, stillHere)) return;
      handleApiError(error, 'API 연결 삭제에 실패했습니다.');
    }
  };

  if (isLoading) {
    return (
      <div className="mx-auto max-w-2xl space-y-6">
        <Skeleton className="h-8 w-48" />
        <Card>
          <CardContent className="space-y-4 pt-6">
            <Skeleton className="h-4 w-64" />
            <Skeleton className="h-4 w-48" />
          </CardContent>
        </Card>
      </div>
    );
  }

  if (!connection) return null;

  // 읽기 보기의 메인 인증 칸은 추가 헤더 키를 뺀 값, 추가 헤더는 이름·가린 값 행(storedExtraHeaderRows, 훅 구간의 useMemo)으로 따로 보인다(WD-753)
  const mc = withoutExtraHeaders(connection.maskedAuthConfig);

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      {/* 탭 제목에 서버에서 불러온 저장된 이름을 붙인다 (WD-534) */}
      <DetailPageTitle name={connection.name} />
      {/* 미저장 변경사항 이탈 가드 다이얼로그 (#551) */}
      {unsavedChangesDialog}
      {/* 동시 수정 충돌 안내(WD-1446) — 다시 불러오기는 충돌한 섹션을 서버 값으로 되돌리고, 덮어쓰기는 같은 내용을 기준 시각 없이 다시 저장한다 */}
      <EditConflictDialog
        open={conflictSection !== null}
        onOpenChange={(open) => {
          if (!open) setConflictSection(null);
        }}
        resourceLabel="API 연결"
        pending={updateMutation.isPending}
        onReload={reloadConflictSection}
        onOverwrite={() => (conflictSection === 'auth' ? handleSaveAuth(true) : handleSaveInfo(true))}
      />
      <div className="flex items-center gap-4">
        {/* API 연결 목록으로 돌아가는 뒤로가기 버튼 — 접근성 보강 (#102)
            (#634) navigate() 직접 호출 대신 requestNavigate 사용 — dirty 상태면 이탈 가드 다이얼로그를 띄운다 */}
        <Button variant="ghost" size="icon" onClick={() => requestNavigate(listPath)} aria-label="목록으로 돌아가기" title="목록으로 돌아가기">
          <ArrowLeft className="h-4 w-4" />
        </Button>
        <PageHeading>API 연결 상세</PageHeading>
        {/* 배지 문구는 목록과 같은 공용 표(WD-681) — 모르는 값은 서버 값을 그대로 보인다 */}
        <Badge variant={authTypeBadgeVariant(connection.authType)}>
          {authTypeLabel(connection.authType, 'badge')}
        </Badge>
      </div>

      {/* 연결 상태 카드: lastStatus/latency/error 표시 + 즉시 테스트 버튼 */}
      <Card>
        <CardHeader>
          {/* WD-1361: 카드 제목을 h2 로 두어 스크린리더 제목 목록에서 섹션을 찾게 한다(모양은 CardTitle 과 동일) */}
          <CardSectionHeading>연결 상태</CardSectionHeading>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex items-center gap-3">
            <StatusBadge
              status={connection.lastStatus}
              checkedAt={connection.lastCheckedAt}
              healthCheckPath={connection.healthCheckPath}
            />
            {connection.lastLatencyMs !== null && (
              <p className="text-sm text-muted-foreground">지연: {connection.lastLatencyMs}ms</p>
            )}
          </div>
          {connection.lastErrorMessage && (
            <p className="text-sm text-destructive">{connection.lastErrorMessage}</p>
          )}
          {canWrite && (
            // WD-920: 초점 유지
            <PendingButton
              variant="outline"
              size="sm"
              onClick={() => handleTest()}
              pending={testMutation.isPending}
            >
              {testMutation.isPending ? '확인 중...' : '지금 확인'}
            </PendingButton>
          )}
        </CardContent>
      </Card>

      {/* 최근 테스트 결과 카드 (#76): 응답 상태코드/본문/헤더/요청 URL을 함께 노출하여 디버깅 지원 */}
      {lastTestResult && (
        // WD-920: 토스트가 이미 낭독해 live 아님
        <Card
          data-testid="test-result-card"
          role="region"
          aria-labelledby={`${baseId}-test-result-title`}
        >
          <CardHeader>
            <CardSectionHeading id={`${baseId}-test-result-title`}>최근 테스트 결과</CardSectionHeading>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex flex-wrap items-center gap-2">
              <Badge
                variant={lastTestResult.ok ? 'default' : 'destructive'}
                data-testid="test-result-status"
              >
                {lastTestResult.ok ? '성공' : '실패'}
              </Badge>
              <span className="text-sm font-mono">
                HTTP {lastTestResult.status ?? '-'}
              </span>
              <span className="text-sm text-muted-foreground">
                · {lastTestResult.latencyMs}ms
              </span>
            </div>

            {lastTestResult.errorMessage && (
              <p className="text-sm text-destructive">{lastTestResult.errorMessage}</p>
            )}

            {/* 요청 URL */}
            {lastTestResult.requestUrl && (
              <div className="space-y-1">
                <div className="flex items-center justify-between">
                  {/* 대응하는 입력 컨트롤이 없는 표시 전용 제목이라 label 이 아닌 span 으로 둔다 (#432).
                      Label 기본 스타일(leading-none/font-medium)을 직접 보충해 시각 결과를 유지. */}
                  <span className="text-xs leading-none font-medium text-muted-foreground">요청 URL</span>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="px-2"
                    onClick={() => handleCopy(lastTestResult.requestUrl ?? '', '요청 URL')}
                    aria-label="요청 URL 복사"
                  >
                    <Copy className="h-3 w-3" />
                  </Button>
                </div>
                <p className="text-xs font-mono break-all rounded bg-muted px-2 py-1">
                  {lastTestResult.requestUrl}
                </p>
              </div>
            )}

            {/* 응답 헤더 */}
            {Object.keys(lastTestResult.responseHeaders ?? {}).length > 0 && (
              <details className="space-y-2" data-testid="test-result-headers">
                <summary className="cursor-pointer text-sm font-medium">
                  응답 헤더 ({Object.keys(lastTestResult.responseHeaders).length})
                </summary>
                <div className="overflow-x-auto rounded border">
                  <table className="w-full text-xs">
                    <tbody>
                      {Object.entries(lastTestResult.responseHeaders).map(([k, v]) => (
                        <tr key={k} className="row-divider">
                          <td className="px-2 py-1 font-mono text-muted-foreground whitespace-nowrap align-top">
                            {k}
                          </td>
                          <td className="px-2 py-1 font-mono break-all">{v}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </details>
            )}

            {/* 응답 본문 */}
            {lastTestResult.responseBodyPreview !== null &&
              lastTestResult.responseBodyPreview !== undefined && (
                <div className="space-y-1" data-testid="test-result-body">
                  <div className="flex items-center justify-between">
                    {/* 위와 동일 — <pre> 출력의 제목일 뿐 입력 컨트롤이 없다 (#432) */}
                    <span className="text-xs leading-none font-medium text-muted-foreground">응답 본문</span>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="px-2"
                      onClick={() =>
                        handleCopy(lastTestResult.responseBodyPreview ?? '', '응답 본문')
                      }
                      aria-label="응답 본문 복사"
                    >
                      <Copy className="h-3 w-3" />
                    </Button>
                  </div>
                  <pre className="max-h-[400px] overflow-auto rounded bg-muted px-3 py-2 text-xs font-mono whitespace-pre-wrap break-all">
                    {formatResponseBody(
                      lastTestResult.responseBodyPreview,
                      lastTestResult.responseContentType,
                    ) || '(빈 응답)'}
                  </pre>
                </div>
              )}
          </CardContent>
        </Card>
      )}

      {/* Basic Info */}
      <Card>
        <CardHeader>
          <CardSectionHeading>기본 정보</CardSectionHeading>
        </CardHeader>
        <CardContent className="space-y-4">
          {/* (WD-561) 필수 칸은 FormField 로 감싸 * 표시·인라인 오류·aria 연결을 한 곳에서 처리한다 */}
          <FormField label="연결 이름" htmlFor={infoFieldId.name} error={infoErrors.name} required announceError={false}>
            <Input
              id={infoFieldId.name}
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                setInfoErrors((prev) => withoutKeys(prev, 'name'));
              }}
              disabled={!canWrite}
            />
          </FormField>
          <div className="space-y-2">
            {/* 필수 칸은 FormField 의 *, 선택 칸은 라벨의 「(선택)」 — 생성 대화상자와 같은 표시(WD-666) */}
            <Label htmlFor={`${baseId}-description`}>설명 (선택)</Label>
            <Input id={`${baseId}-description`} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="연결에 대한 설명" disabled={!canWrite} maxLength={MAX_DESCRIPTION_LENGTH} />
          </div>
          {/* Base URL: 외부 API 기본 주소 */}
          <FormField
            label="Base URL"
            htmlFor={infoFieldId.baseUrl}
            error={infoErrors.baseUrl ?? authSaveBaseUrlError}
            required
            announceError={false}
          >
            <Input
              id={infoFieldId.baseUrl}
              value={baseUrl}
              onChange={(e) => {
                setBaseUrl(e.target.value);
                setInfoErrors((prev) => withoutKeys(prev, 'baseUrl'));
                setAuthSaveBaseUrlError(undefined); // WD-1333: 칸을 고치면 인증 저장이 받은 오류도 지운다
              }}
              // 예시 플레이스홀더 — 까닭은 공용 상수 설명(WD-887)
              placeholder={API_BASE_URL_PLACEHOLDER}
              disabled={!canWrite}
            />
          </FormField>
          {/* 헬스체크 경로 */}
          {/* WD-937 리뷰 후속: 도움말은 FormField description 으로 넘겨 오류가 입력 바로 아래에 오고, 입력과의 연결(#432)도 FormField 가 맡는다.
              기본 정보 세 칸은 announceError=false — 틀린 칸이 여럿이어도 첫 오류 칸 포커스가 오류를 읽어 role=alert 가 겹치지 않는다. */}
          <FormField
            label="헬스체크 경로 (선택)"
            htmlFor={infoFieldId.healthCheckPath}
            error={infoErrors.healthCheckPath}
            description={HEALTH_CHECK_PATH_HELP}
            announceError={false}
          >
            <Input
              id={infoFieldId.healthCheckPath}
              value={healthCheckPath}
              onChange={(e) => {
                setHealthCheckPath(e.target.value);
                // 고치기 시작하면 오류를 지운다(WD-937)
                setInfoErrors((prev) => withoutKeys(prev, 'healthCheckPath'));
              }}
              placeholder="/health"
              disabled={!canWrite}
            />
          </FormField>
          <div className="grid grid-cols-2 gap-4 text-sm text-muted-foreground">
            {/* WD-1523: 관리 영역 공통 표기(zero-pad) — 같은 기능 안에서 목록(생성일)은 로케일 점 표기, 상세는 날짜+시각으로 갈리던 차이를 없앤다 */}
            <div>생성일: {formatDateTime(connection.createdAt)}</div>
            <div>수정일: {formatDateTime(connection.updatedAt)}</div>
          </div>
          {canWrite && (
            // (WD-1048) 저장 중에도 초점이 남도록 disabled 대신 aria-disabled(PendingButton)로 잠근다.
            // 두 저장 버튼이 같은 mutation 을 쓰므로 잠금은 함께 걸리되, 「저장 중...」 문구는 누른 쪽에만 보인다
            // (인증 저장만 data.authType 을 싣는다).
            <PendingButton onClick={() => handleSaveInfo()} pending={updateMutation.isPending}>
              {updateMutation.isPending && savingSection === 'info' ? '저장 중...' : '저장'}
            </PendingButton>
          )}
        </CardContent>
      </Card>

      <Separator />

      {/* Auth Config */}
      <Card>
        <CardHeader>
          <div className="flex items-center justify-between">
            <CardSectionHeading>인증 설정</CardSectionHeading>
            {canWrite && !isEditingAuth && (
              <Button ref={authChangeButtonRef} variant="outline" size="sm" onClick={startAuthEdit}>
                인증 정보 변경
              </Button>
            )}
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          {!isEditingAuth ? (
            /* 읽기 전용 마스킹 뷰 */
            <div className="space-y-3">
              <div className="grid grid-cols-[120px_1fr] gap-2 text-sm">
                <span className="text-muted-foreground">인증 유형</span>
                <span>{authTypeLabel(connection.authType, 'full')}</span>
              </div>
              {connection.authType === 'API_KEY' && (
                <>
                  <div className="grid grid-cols-[120px_1fr] gap-2 text-sm">
                    <span className="text-muted-foreground">위치</span>
                    <span>{mc.placement === 'query' ? 'Query Parameter' : 'Header'}</span>
                  </div>
                  <div className="grid grid-cols-[120px_1fr] gap-2 text-sm">
                    <span className="text-muted-foreground">{mc.placement === 'query' ? '파라미터 이름' : '헤더 이름'}</span>
                    <span>{mc.placement === 'query' ? mc.paramName : mc.headerName}</span>
                  </div>
                  <div className="grid grid-cols-[120px_1fr] gap-2 text-sm">
                    <span className="text-muted-foreground flex items-center gap-1">
                      키 값
                      {/* (#92) 마스킹 정책 안내 — 평문 노출은 보안상 차단되며 변경 시 재입력 필요. */}
                      <TooltipProvider>
                        <Tooltip>
                          <TooltipTrigger asChild>
                            {/* WD-886 — 클릭 대상 32×32(.design §2.12): 공용 icon-sm(32px) 버튼, 음수 세로 여백으로 행 높이(text-sm 20px) 유지.
                                아이콘은 size-3.5 로 적어야 Button 의 svg 기본 크기(16px)에 덮이지 않고 14px 그대로다 */}
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon-sm"
                              aria-label="키 값 마스킹 정책 안내"
                              data-testid="masked-key-help"
                              className="-my-1.5 text-muted-foreground hover:text-foreground"
                            >
                              <HelpCircle className="size-3.5" />
                            </Button>
                          </TooltipTrigger>
                          <TooltipContent className="max-w-[260px] text-xs">
                            보안 정책상 마지막 4자리만 표시됩니다. 전체 키 확인이 필요하면 "인증 정보 변경"으로 재입력하세요.
                          </TooltipContent>
                        </Tooltip>
                      </TooltipProvider>
                    </span>
                    <span className="font-mono">{mc.apiKey ?? '****'}</span>
                  </div>
                </>
              )}
              {connection.authType === 'BEARER' && (
                <div className="grid grid-cols-[120px_1fr] gap-2 text-sm">
                  <span className="text-muted-foreground flex items-center gap-1">
                    토큰
                    {/* (#92) 마스킹 정책 안내 — Bearer 토큰도 동일 정책 적용. */}
                    <TooltipProvider>
                      <Tooltip>
                        <TooltipTrigger asChild>
                          {/* WD-886 — 클릭 대상 32×32(.design §2.12): 공용 icon-sm(32px) 버튼, 음수 세로 여백으로 행 높이(text-sm 20px) 유지.
                              아이콘은 size-3.5 로 적어야 Button 의 svg 기본 크기(16px)에 덮이지 않고 14px 그대로다 */}
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-sm"
                            aria-label="토큰 마스킹 정책 안내"
                            data-testid="masked-token-help"
                            className="-my-1.5 text-muted-foreground hover:text-foreground"
                          >
                            <HelpCircle className="size-3.5" />
                          </Button>
                        </TooltipTrigger>
                        <TooltipContent className="max-w-[260px] text-xs">
                          보안 정책상 마지막 4자리만 표시됩니다. 전체 토큰 확인이 필요하면 "인증 정보 변경"으로 재입력하세요.
                        </TooltipContent>
                      </Tooltip>
                    </TooltipProvider>
                  </span>
                  <span className="font-mono">{mc.token ?? '****'}</span>
                </div>
              )}
              {/* (WD-681) Basic — 아이디는 그대로, 비밀번호는 서버가 가린 값(다른 비밀과 같은 정책) */}
              {connection.authType === 'BASIC' && (
                <>
                  <div className="grid grid-cols-[120px_1fr] gap-2 text-sm">
                    <span className="text-muted-foreground">아이디</span>
                    <span className="font-mono break-all">{mc.username ?? '-'}</span>
                  </div>
                  <div className="grid grid-cols-[120px_1fr] gap-2 text-sm">
                    <span className="text-muted-foreground">비밀번호</span>
                    <span className="font-mono">{mc.password ?? '****'}</span>
                  </div>
                </>
              )}
              {/* (WD-753) 추가 인증 헤더 — 이름과 서버가 가린 값만 보인다(원문은 화면에 오지 않는다) */}
              {storedExtraHeaderRows.length > 0 && (
                <div className="grid grid-cols-[120px_1fr] gap-2 text-sm">
                  <span className="text-muted-foreground">추가 헤더</span>
                  <ul className="space-y-1">
                    {storedExtraHeaderRows.map((header) => (
                      <li key={header.name} className="font-mono break-all">
                        {`${header.name}: ${header.storedMasked}`}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          ) : (
            /* 편집 모드 */
            <div ref={authEditRef as React.RefObject<HTMLDivElement>} className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor={`${baseId}-auth-type`}>인증 유형</Label>
                {/* 유형·위치를 바꾸면 인증 칸 오류를 비운다 — 숨겨진 칸 오류가 남아 사라진 칸으로 포커스가 가지 않게(WD-561) */}
                <Select
                  value={authType}
                  onValueChange={(v) => {
                    setAuthType(v as ApiConnectionAuthType);
                    setAuthErrors({});
                    setAuthSaveBaseUrlError(undefined); // WD-1333: 인증 방식이 바뀌면 인증 저장이 받은 Base URL 오류도 낡았다
                  }}
                >
                  {/* shadcn Select 는 트리거가 실제 포커스 대상이라 id 를 트리거에 건다 */}
                  <SelectTrigger id={`${baseId}-auth-type`}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {/* 선택지·이름은 만들기 대화상자와 같은 공용 표(WD-681) */}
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
                      value={placement}
                      onValueChange={(v) => {
                        setPlacement(v);
                        setAuthErrors({});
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
                  {/* 라벨만 placement 따라 바뀌고 입력은 하나라 id 고정. 오류는 초점+aria-describedby 로 읽어 role=alert 는 끈다(WD-1007) */}
                  <FormField
                    label={placement === 'query' ? '파라미터 이름' : '헤더 이름'}
                    htmlFor={authFieldId.authName}
                    error={authErrors.authName}
                    required
                    announceError={false}
                  >
                    <Input
                      id={authFieldId.authName}
                      placeholder={placement === 'query' ? 'api_key' : 'Authorization'}
                      value={placement === 'query' ? paramName : headerName}
                      onChange={(e) => {
                        if (placement === 'query') setParamName(e.target.value);
                        else setHeaderName(e.target.value);
                        setAuthErrors((prev) => withoutKeys(prev, 'authName'));
                      }}
                    />
                  </FormField>
                  {/* 유지할 저장 키가 있으면 비워 둬도 되므로 * 없이 안내 문구를 보이고, 없으면 필수(*)다(WD-480·WD-666 — 저장 판단과 같은 조건) */}
                  <FormField
                    label="키 값"
                    htmlFor={authFieldId.apiKey}
                    error={authErrors.apiKey}
                    required={!storedMaskedKey}
                    announceError={false}
                  >
                    <Input
                      id={authFieldId.apiKey}
                      type="password"
                      placeholder="새 API 키를 입력하세요"
                      // 유지 안내 문구를 스크린리더가 함께 읽도록 잇는다(WD-666). 오류가 생기면 FormField 가 이 id 뒤에 오류 id 를 붙인다.
                      aria-describedby={storedMaskedKey ? apiKeyHintId : undefined}
                      value={apiKey}
                      onChange={(e) => {
                        setApiKey(e.target.value);
                        setAuthErrors((prev) => withoutKeys(prev, 'apiKey'));
                      }}
                    />
                    {/* 저장된 키가 있으면 비워 둬도 된다는 걸 알려 준다 — 이름·위치만 고칠 때 키 재입력 불필요(WD-480) */}
                    {storedMaskedKey && (
                      <p id={apiKeyHintId} className="text-xs text-muted-foreground">
                        비워 두면 저장된 키를 그대로 사용합니다.
                      </p>
                    )}
                  </FormField>
                </>
              )}

              {authType === 'BEARER' && (
                // 유지할 저장 토큰이 있으면 비워 둬도 되므로 * 없이 안내 문구를 보이고, 없으면 필수(*)다(WD-1346 — 저장 판단과 같은 조건)
                <FormField
                  label="Bearer Token"
                  htmlFor={authFieldId.token}
                  error={authErrors.token}
                  required={!storedMaskedToken}
                  announceError={false}
                >
                  <Input
                    id={authFieldId.token}
                    type="password"
                    placeholder="새 토큰을 입력하세요"
                    // 유지 안내 문구를 스크린리더가 함께 읽도록 잇는다(WD-1346, 키 칸 WD-666 과 같은 모양)
                    aria-describedby={storedMaskedToken ? tokenHintId : undefined}
                    value={token}
                    onChange={(e) => {
                      setToken(e.target.value);
                      setAuthErrors((prev) => withoutKeys(prev, 'token'));
                    }}
                  />
                  {/* 저장된 토큰이 있으면 비워 둬도 된다는 걸 알려 준다(WD-1346) */}
                  {storedMaskedToken && (
                    <p id={tokenHintId} className="text-xs text-muted-foreground">
                      비워 두면 저장된 토큰을 그대로 사용합니다.
                    </p>
                  )}
                </FormField>
              )}

              {/* (WD-681) Basic — 아이디·비밀번호. 비밀번호는 키 칸처럼 저장된 값이 있으면 비워 둬도 된다 */}
              {authType === 'BASIC' && (
                <BasicAuthFields
                  usernameId={authFieldId.username}
                  passwordId={authFieldId.password}
                  username={username}
                  password={password}
                  usernameError={authErrors.username}
                  passwordError={authErrors.password}
                  onUsernameChange={(value) => {
                    setUsername(value);
                    setAuthErrors((prev) => withoutKeys(prev, 'username'));
                  }}
                  onPasswordChange={(value) => {
                    setPassword(value);
                    setAuthErrors((prev) => withoutKeys(prev, 'password'));
                  }}
                  passwordPlaceholder="새 비밀번호를 입력하세요"
                  keepPasswordHintId={storedMaskedPassword ? passwordHintId : undefined}
                />
              )}

              {/* (WD-753) 추가 인증 헤더 — 방식과 무관하게 메인 인증 칸 아래에 둔다. 값을 비운 저장 행은 저장값을 유지한다 */}
              <ExtraHeadersFields
                rows={extraHeaders}
                onChange={handleExtraHeadersChange}
                errors={extraHeaderErrors}
              />

              <div className="flex gap-2">
                {/* (WD-1048) aria-disabled 로 잠가 초점을 지킨다. 문구는 인증 저장 중일 때만 「저장 중...」 */}
                <PendingButton onClick={() => handleSaveAuth()} pending={updateMutation.isPending}>
                  {updateMutation.isPending && savingSection === 'auth' ? '저장 중...' : '인증 저장'}
                </PendingButton>
                {/* (WD-1048) 저장 중엔 취소를 잠근다 — 취소로 닫힌 뒤 늦게 끝난 저장이 closeAuthEdit 를 또 불러 다시 연 편집을 닫고 비밀을 지우는 것을 막는다 */}
                <PendingButton variant="outline" onClick={closeAuthEdit} pending={updateMutation.isPending}>
                  취소
                </PendingButton>
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Delete — apiconnection:delete 가 있을 때만(WD-121) */}
      {canDelete && (
        <>
          <Separator />
          <Card>
            <CardContent className="pt-6">
              {/* WD-1334: 이 연결을 쓰는 파이프라인을 창 안에서 미리 보이고, 있으면 삭제를 막는다(서버도 FK 로 409). */}
              <ApiConnectionDeleteConfirmDialog
                connectionId={connection.id}
                itemName={connection.name}
                // (#647) 이름이 같은 다른 연결과 혼동해 잘못 삭제하지 않도록 ID/Base URL을 함께 표시
                extraDetail={`ID: ${connection.id} · ${connection.baseUrl}`}
                onConfirm={handleDelete}
                trigger={
                  <Button variant="destructive">
                    이 연결 삭제
                  </Button>
                }
              />
            </CardContent>
          </Card>
        </>
      )}
    </div>
  );
}
