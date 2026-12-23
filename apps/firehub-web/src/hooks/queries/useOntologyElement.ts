import type { QueryClient } from '@tanstack/react-query';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import axios from 'axios';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';

import { ontologyApi } from '@/api/ontology';
import { ontologyElementApi } from '@/api/ontology-element';
import { useCloseGeneration } from '@/hooks/useCloseGeneration';
import { extractApiError, handleApiError, isEditConflict, isNotFoundError, isRetryableLoadError } from '@/lib/api-error';
import { isMappingInUseError, isMappingTypeConflictError } from '@/lib/ontology-mapping-usage';
import { shouldRetryQuery } from '@/lib/query-retry';
import type {
  CreateEntityTypeRequest,
  CreatePropertyRequest,
  CreateRelationRequest,
  EntityTypeMutation,
  OntologySchema,
  OntologySummary,
  PatchOntologyRequest,
  PropertyMutation,
  RelationMutation,
  UpdateEntityTypeRequest,
  UpdatePropertyRequest,
  UpdateRelationRequest,
} from '@/types/ontology';

import { ontologyGraphKey } from './useOntology';

export type SaveState = 'idle' | 'saving' | 'saved' | 'deleted' | 'error';

/** 온톨로지를 바꿔 편집 충돌을 버릴 때의 안내(WD-1723 리뷰 후속). */
const DROPPED_CONFLICT_MESSAGE = '보던 온톨로지가 바뀌어, 충돌한 변경은 저장하지 않았습니다.';

/** 「다시 불러오기」가 캐시 버전을 따라잡으려 다시 받는 횟수 상한(WD-1723 리뷰 후속). */
const RELOAD_CATCH_UP_LIMIT = 3;

/** 쿼리를 거치지 않고 스키마를 받되, 다시 하면 될 실패는 전역 쿼리와 같은 규칙으로 한 번 더 시도한다(WD-1723 리뷰 후속).
 * 그만둔 조회(isCancelled — 기다리는 사이 충돌 창을 닫음, WD-1729)는 결과를 버리므로 다시 받지 않는다. */
async function fetchSchemaWithRetry(ontologyId: number, isCancelled: () => boolean): Promise<OntologySchema> {
  for (let failureCount = 0; ; failureCount++) {
    try {
      return (await ontologyApi.getOntologyById(ontologyId)).data;
    } catch (error) {
      // 404 같은 4xx 는 다시 해도 같은 답이라 바로 알린다(isRetryableLoadError).
      if (isCancelled() || !shouldRetryQuery(failureCount, error) || !isRetryableLoadError(error)) throw error;
      // TanStack Query 의 첫 재시도 대기와 같은 1초
      await new Promise((resolve) => setTimeout(resolve, 1000));
      if (isCancelled()) throw error;
    }
  }
}

/**
 * 타입 추가·삭제 뒤 ['ontologies'] 목록 캐시(상태별 키 모두)의 그 온톨로지 entityCount 를 응답만큼 고친다(WD-1710).
 * 재조회(invalidate) 대신 직접 고치는 이유: 이 훅의 규약은 "응답으로 캐시를 직접 갱신"이다. 목록 entityCount 가
 * 낡으면 데이터셋 매핑 탭의 상태 배너가 타입을 이미 만든 초안의 「활성화」를 막거나, 관리 표 개수가 틀린다.
 * 요소 뮤테이션과 목록 요약은 서버의 같은 ontology.schema_version 을 쓰므로 버전으로 가른다(WD-1710 리뷰 후속):
 *  - 요약이 응답 바로 앞 버전(응답 - 1)일 때만 ±1 하고 그 버전으로 맞춘다 — 그때만 차이가 이 변경 하나임을 안다.
 *  - 요약이 응답과 같거나 크면 재조회가 이미 이 변경을 담아 왔으니 건드리지 않는다(두 번 더해짐 방지).
 *  - 그 사이 버전이 건너뛰었으면(남의 편집·순서가 뒤바뀐 응답) ±1 로는 맞출 수 없어 목록을 다시 받는다.
 *  - 목록 재조회가 진행 중이면 고친 값을 그 옛 응답이 덮으므로 고친 뒤 다시 받는다(commitMutation 의 WD-1605 와 같은 이유).
 */
function adjustSummaryEntityCount(queryClient: QueryClient, ontologyId: number, delta: number, schemaVersion: number) {
  let needsRefetch = queryClient.isFetching({ queryKey: ['ontologies'] }) > 0;
  queryClient.setQueriesData<OntologySummary[]>({ queryKey: ['ontologies'] }, (list) => {
    // ['ontologies'] 접두어라 목록이 아닌 값이 걸릴 수 있어 배열만 본다. 고칠 것이 없는 목록은 참조를 그대로 둔다(불필요한 리렌더 방지)
    if (!Array.isArray(list)) return list;
    const target = list.find((o) => o.id === ontologyId);
    if (!target || target.schemaVersion >= schemaVersion) return list;
    if (target.schemaVersion !== schemaVersion - 1) {
      needsRefetch = true;
      return list;
    }
    return list.map((o) =>
      o.id === ontologyId ? { ...o, entityCount: Math.max(0, o.entityCount + delta), schemaVersion } : o,
    );
  });
  if (needsRefetch) queryClient.invalidateQueries({ queryKey: ['ontologies'] });
}

/** WD-1730: 요청이 성공으로 끝났을 때의 칩 상태 — 삭제를 「저장됨」이라 알리지 않게 가른다 */
type DoneState = Extract<SaveState, 'saved' | 'deleted'>;

/**
 * WD-1693: 뮤테이션 결과를 호출부 폼에 알리는 콜백과 완료 상태 종류(WD-1730)의 묶음. 토스트가 사라지면 남지 않는 서버 사유를
 * 폼 자리(속성 추가 인라인 오류)에 답기 위해 쓴다. 같은 객체가 재시도 클로저에도 넘어가므로,
 * 칩의 「재시도」로 성공해도 폼은 onSucceeded 로 오류·입력을 한 번에 정리한다.
 */
export type MutationFeedback = {
  /** 실패 사유 — 지우지 않으면 이 콜백이 없을 때의 토스트(handleApiError) 대신 불린다 */
  onFailed?: (message: string) => void;
  /** 성공 — 캐시 갱신(onSuccess) 뒤에 불린다 */
  onSucceeded?: () => void;
  /** WD-1730: 성공으로 끝났을 때의 칩 상태. 없으면 'saved' */
  doneState?: DoneState;
};

/** WD-1730: 삭제 셋이 함께 쓰는 feedback — 재시도 클로저가 그대로 넘겨받아 재시도 성공도 「삭제됨」이 된다 */
const DELETE_FEEDBACK: MutationFeedback = { doneState: 'deleted' };

/**
 * WD-1720: 충돌 창에 묶인 칸 하나의 덮어쓰기 재전송 결과.
 * none 은 아직 보내지 않음, saved 는 저장됨, failedFinal 은 404·400·403 처럼 다시 보내도 같은 실패(토스트가 까닭을 알린다),
 * failedRetryable 은 다시 보내면 될 수 있는 실패(네트워크·5xx·408·429 — isRetryableResendError)다.
 */
type ResendResult = 'none' | 'saved' | 'failedFinal' | 'failedRetryable';

/**
 * WD-1720 리뷰 후속: 저장 요청 하나가 고치는 칸과 그 순번. 같은 칸(key)의 더 새 요청이 나가면 옛 요청의 덮어쓰기는 버린다 —
 * 덮어쓰기는 기준값 없이 나가므로, 옛 값을 뒤늦게 다시 보내면 새로 저장한 값을 경고 없이 되돌린다.
 */
interface EditedCell {
  ontologyId: number;
  /** 온톨로지·대상·고치는 필드로 만든 칸 이름(editedCellOf) */
  key: string;
  /** 사용자가 낸 저장 요청의 순번 — 클수록 새 요청이다 */
  seq: number;
  /** 요청이 저장하려는 값 — 새 요청이 같은 값을 다시 보낸 것인지(초점 이동으로 같은 저장이 또 나감) 가른다 */
  value: string;
}

/**
 * WD-1720 리뷰 후속: 칸의 마지막 저장 요청과 그 진행 상태. settled 는 저장됐거나 다시 보내도 소용없는 답(409 충돌 포함)을 받은 것 —
 * 그때부터 그 칸의 상태는 이 요청이 맡는다. failedRetryable 이면 서버에 아무것도 남기지 못했으니 앞선 덮어쓰기 실패가 아직 살아 있다.
 */
interface CellRequest extends EditedCell {
  state: 'pending' | 'settled' | 'failedRetryable';
}

/**
 * WD-1720 리뷰 후속: 아직 서버에 없는 충돌 칸을 지금 누가 맡고 있는가.
 * conflict 는 409 를 받고 아직 고르지 않은 칸, overwriting 은 충돌 창이 덮어쓰는 칸, handedOff 는 창이 닫혀 칩 「재시도」로 넘긴 칸이다.
 */
type UnsavedOwner = 'conflict' | 'overwriting' | 'handedOff';

/** 온톨로지 안 대상 하나의 칸 이름 접두사 — 대상이 삭제되면 이 접두사로 시작하는 칸을 모두 버린다(속성은 엔티티 타입 아래에 둔다) */
const cellPrefix = (ontologyId: number, target: string) => `${ontologyId}/${target}/`;

/** 요청이 실제로 바꾸는 필드만 모아 칸 이름과 값을 만든다 — PATCH 에서 null 은 「변경 없음」이고 expected 는 기준값이라 뺀다 */
function editedCellOf(ontologyId: number, target: string, req: object): Pick<EditedCell, 'key' | 'value'> {
  const changes = Object.entries(req)
    .filter(([name, value]) => name !== 'expected' && value != null)
    .sort(([a], [b]) => a.localeCompare(b));
  return {
    key: cellPrefix(ontologyId, target) + changes.map(([name]) => name).join(','),
    value: JSON.stringify(changes),
  };
}

/** 같은 칸에 같은 값을 저장하려는 요청인가 */
const isSameEdit = (a: EditedCell, b: EditedCell | undefined) => a.key === b?.key && a.value === b.value;

/** 두 충돌의 칸을 합친다 — 같은 칸이면 새 요청 것만 남긴다(응답이 뒤바뀌어 와도 순번으로 가른다). 둘 다 두면 옛 값이 새 값을 되돌릴 수 있다 */
function mergeConflictParts(prev: ConflictPart[], next: ConflictPart[]): ConflictPart[] {
  return [
    ...prev.filter((p) => !next.some((n) => n.key === p.key && n.seq >= p.seq)),
    ...next.filter((n) => !prev.some((p) => p.key === n.key && p.seq > n.seq)),
  ];
}

/**
 * WD-1720: 충돌 창에 묶인 칸 하나. overwrite 는 기준값 없이 같은 요청을 다시 보내고 칸이 끝났는지(saved·failedFinal)를 돌려준다 —
 * 이미 끝난 칸은 다시 불러도 보내지 않고, 진행 중이면 그 요청을 함께 기다린다(두 번 눌러도 한 번만 나간다).
 * onReload 는 다시 불러온 뒤 그 칸의 입력값을 서버 값으로 맞추는 일(호출부가 칸을 안다).
 */
export interface ConflictPart extends EditedCell {
  overwrite: () => Promise<boolean>;
  result: () => ResendResult;
  /** 재전송이 진행 중인가 — 그 사이 창을 닫으면 결과를 기다리는 overwriteConflict 가 칩으로 넘길지 정한다 */
  busy: () => boolean;
  onReload?: () => void;
}

/**
 * WD-1671: 요소 수정이 409 EDIT_CONFLICT 로 거부됐을 때 충돌 창이 쓰는 정보.
 * label 은 창 문구의 대상 이름, parts 는 이 창이 다루는 칸들이다 — 창이 열린 채 다른 칸의 409 가 오면 parts 를 이어 붙여 합친다(WD-1720).
 */
export interface EditConflictInfo {
  label: string;
  parts: ConflictPart[];
}

/** 수정 훅 호출부가 넘기는 선택 인자 — 충돌 창의 「다시 불러오기」가 그 칸 입력값을 되돌리는 데 쓴다. */
export interface UpdateOptions {
  onReload?: () => void;
}

/**
 * WD-1720: 충돌 창 덮어쓰기 재전송의 결과를 runMutation 이 알려 주는 자리.
 * runMutation 은 오류를 삼키고 undefined 만 돌려주므로, 성공했는지(반환값으로 가르면 본문 없는 성공을 실패로 읽는다)와
 * 다시 보내면 될 실패인지는 여기로만 알 수 있다. finish() 앞에서 알려야 칩 상태가 낡은 결과로 정해지지 않는다.
 * 이 자리를 넘긴 재전송은 저장 칩의 「재시도」를 걸지 않는다 — 창이 열려 있는 동안 다시 보내는 길은 충돌 창 하나로 둬야
 * 칩으로 이미 저장된 칸을 창이 모른 채 또 보내지 않는다(창이 닫히면 unsavedPartsRef 의 handedOff 로 칩에 넘긴다).
 */
interface ResendOutcome {
  settle: (result: Exclude<ResendResult, 'none'>) => void;
}

/**
 * WD-1720 리뷰 후속: 덮어쓰기 재전송을 다시 보내면 될 수 있는 실패인가 — 공용 규칙(isRetryableLoadError: 5xx·네트워크·408·429)에
 * 요청 취소(ERR_CANCELED)를 뺀다. 취소는 앱이 스스로 끊은 요청이라 다시 보낼 일이 아니다.
 */
function isRetryableResendError(error: unknown): boolean {
  return isRetryableLoadError(error) && !(axios.isAxiosError(error) && error.code === 'ERR_CANCELED');
}

/** WD-1720 리뷰 후속: 요청의 진행 상태를 칸에 적으며 보낸다 — runMutation 이 칩 상태를 정하기 전에 적혀 있어야 해서 요청 자체를 감싼다 */
async function trackCell<T>(cell: CellRequest, fn: () => Promise<T>): Promise<T> {
  cell.state = 'pending';
  try {
    const response = await fn();
    cell.state = 'settled';
    return response;
  } catch (error) {
    cell.state = isRetryableResendError(error) ? 'failedRetryable' : 'settled';
    throw error;
  }
}

/** WD-1720: 칸들을 차례로 덮어쓴다 — 모두 끝났으면 true. 앞 칸이 실패해도 뒤 칸은 보낸다(앞 칸에 묶이지 않게). 차례로 보내는 까닭: 응답마다 schemaVersion 이 하나씩 올라야 commitMutation 이 남의 편집으로 오인해 다시 받지 않는다 */
async function overwriteParts(
  parts: readonly ConflictPart[],
  // 앞 칸을 기다리는 사이 같은 칸에 새 값이 저장 요청됐으면 옛 값을 보내지 않는다 — 보낼 차례마다 다시 본다(WD-1720 리뷰 후속)
  shouldSkip: (part: ConflictPart) => boolean,
): Promise<boolean> {
  let allDone = true;
  for (const part of parts) {
    if (shouldSkip(part)) continue;
    if (!(await part.overwrite())) allDone = false;
  }
  return allDone;
}

/**
 * WD-1671·WD-1720: 기준값(expected)이 실린 수정 요청의 충돌 정보. 기준값이 없으면(이미 덮어쓰기 재전송) 충돌 창을 열지 않는다.
 * 엔티티 타입·속성·관계·도메인 수정이 같은 규칙을 쓰도록 한 곳에 둔다.
 */
function editConflictFor<R extends { expected?: unknown }>(
  label: string,
  r: R,
  send: (r: R, resend: ResendOutcome) => Promise<unknown>,
  cell: EditedCell,
  onReload?: () => void,
): EditConflictInfo | undefined {
  if (!r.expected) return undefined;
  let result: ResendResult = 'none';
  let inflight: Promise<boolean> | null = null;
  const isDone = () => result === 'saved' || result === 'failedFinal';
  const overwrite = (): Promise<boolean> => {
    if (isDone()) return Promise.resolve(true);
    if (inflight) return inflight;
    inflight = (async () => {
      await send({ ...r, expected: undefined }, { settle: (next) => (result = next) });
      inflight = null;
      return isDone();
    })();
    return inflight;
  };
  return { label, parts: [{ ...cell, overwrite, result: () => result, busy: () => inflight !== null, onReload }] };
}

/**
 * WD-129: 요소별 데이터셋 매핑 사용처 캐시 키. ['ontology', id] 아래에 두지 않는다 — 그 키는 스키마 캐시라
 * commitMutation 이 그 모양(OntologySchema)을 전제로 읽고 쓴다.
 */
export const MAPPING_USAGE_QUERY_PREFIX = 'ontology-mapping-usage';
export const mappingUsageQueryKey = (ontologyId: number) => [MAPPING_USAGE_QUERY_PREFIX, ontologyId] as const;

/**
 * WD-129: 요소별 데이터셋 매핑 사용처. 삭제 확인 창이 확정 전에 "이 요소를 쓰는 데이터셋 매핑"을 보여 주고 확인을 막는다.
 * 응답이 요소 id 키라 리네임으로는 낡지 않는다. 조회 실패·조회 중에는 막지 않는다 — 최종 판정은 삭제 API 의 409 다.
 * ontologyId 가 -1(미선택 자리값, OntologyPage)이면 묻지 않는다.
 */
export function useOntologyMappingUsage(ontologyId: number) {
  return useQuery({
    queryKey: mappingUsageQueryKey(ontologyId),
    queryFn: () => ontologyElementApi.getMappingUsage(ontologyId).then((r) => r.data),
    enabled: ontologyId > 0,
    // 인스펙터·확인 창이 마운트될 때마다 다시 묻는다. 낡은 "사용 중" 은 사용자가 매핑에서 뺀 뒤에도 확인 버튼을 막아 되돌릴 길이
    // 없으므로(서버 409 와 달리 화면이 스스로 풀지 못한다) 캐시를 믿지 않는다. 응답은 요소 id 목록뿐이라 작다.
    staleTime: 0,
  });
}

/**
 * 뮤테이션 응답 공통 처리.
 * ① updater로 캐시를 직접 갱신한다 — 매번 전체 재조회하면 자동 저장 특성상 타이핑 중
 *    화면이 자주 깜빡인다.
 * ② 응답 schemaVersion이 "직전 값 + 1"(내가 유발한 증가분)보다 크면 그 사이 남이 편집한
 *    것이므로 조용히 전체 재조회한다. 내 편집 자체는 이미 성공했으므로 에러를 띄우지 않는다.
 * 캐시가 비어 있으면(다른 화면에서 아직 조회 전 등) 갱신할 대상이 없으므로 아무 것도 하지 않는다.
 */
function commitMutation(
  queryClient: QueryClient,
  queryKey: readonly unknown[],
  schemaVersion: number,
  updater: (schema: OntologySchema) => OntologySchema,
) {
  const prev = queryClient.getQueryData<OntologySchema>(queryKey);
  if (!prev) return;
  // 저장 전에 출발한 스키마 조회가 저장 뒤 도착하면 옛 schemaVersion 으로 캐시를 되돌리므로 갱신 전에 끊는다(WD-1605).
  // 끊은 조회가 남의 변경을 받으려던 것(무효화·포커스·재연결 재조회)일 수 있어 갱신 뒤 다시 건다 — 저장 뒤 출발해 내 저장이 담겨 온다.
  const cancelsInflightFetch = queryClient.getQueryState(queryKey)?.fetchStatus === 'fetching';
  void queryClient.cancelQueries({ queryKey });
  const expected = prev.schemaVersion + 1;
  // updater는 entities/relations/domain 등 요소별 변경만 신경 쓰면 된다 — schemaVersion 갱신은
  // 여기서 일괄 적용해, 훅마다 반복해서 실어 보내다 깜빡 빠뜨리는 실수를 막는다.
  queryClient.setQueryData<OntologySchema>(queryKey, (old) =>
    old ? { ...updater(old), schemaVersion } : old,
  );
  if (schemaVersion > expected || cancelsInflightFetch) {
    queryClient.invalidateQueries({ queryKey });
  }
}

/**
 * 지식 모델 요소 단위 편집 뮤테이션 훅(S2). 전체 문서를 왕복시키던 PUT 기반 모달을 대체하며,
 * 요소마다 독립적으로 저장한다. saveState는 진행 중인 뮤테이션 개수를 세어 계산한다 —
 * 여러 요청이 겹칠 수 있는데(자동 저장) 하나가 끝났다고 바로 'saved'로 떨어뜨리면
 * 아직 저장 중인 다른 요청이 가려지기 때문이다.
 */
export function useOntologyElementMutations(ontologyId: number) {
  const queryClient = useQueryClient();
  // 매 렌더 새 배열이면 이 값을 deps로 쓰는 아래 콜백 전부가 매번 재생성된다 —
  // ontologyId가 바뀔 때만 새로 만든다.
  const queryKey = useMemo(() => ['ontology', ontologyId] as const, [ontologyId]);

  // 인스턴스 그래프 캐시 키(useOntologyGraph 와 같은 팩토리) — 타입 삭제·이름 바꾸기가 Neo4j 노드에 영향을 주므로 무효화 대상이다.
  const graphQueryKey = useMemo(() => ontologyGraphKey(ontologyId), [ontologyId]);

  const pendingRef = useRef(0);
  // 겹친 요청 중 하나라도 실패하면 끝까지 'error'를 유지해야 한다 — 그 뒤에 다른 요청이
  // 성공해서 pending이 0으로 떨어졌다고 곧장 'saved'로 덮으면 실패가 조용히 사라진다.
  // 어느 칸인지 아는 실패(409·덮어쓰기 실패는 unsavedPartsRef, 마지막 저장 실패는 lastFailedRef)는 여기 넣지 않는다 —
  // 나중에 저장되거나 버려지면 그 오류만 거둬야 해서다(WD-1720 리뷰 후속).
  const hadErrorRef = useRef(false);
  // 마지막으로 실패한 뮤테이션을 다시 실행하는 클로저(재시도 어포던스, Task 3 리뷰 IMP-5).
  // 새 저장이 시작될 때 hadErrorRef 와 함께 지우고(resetErrors), 그 칸이 저장되거나 버려지거나 새 요청이 맡으면 그것만 놓는다.
  // part 는 그 요청이 고치는 칸(기준값이 실린 수정 요청만) — 재시도 때 같은 칸의 덮어쓰기와 겹치는지 본다(retry).
  const lastFailedRef = useRef<{ run: () => Promise<unknown>; part?: ConflictPart } | null>(null);
  // 404는 saveState를 'error'로 만들지만 lastFailedRef는 채우지 않는다(대상이 이미 삭제돼
  // 재시도해도 소용없으므로) — 즉 "saveState==='error' ⟺ 재시도 가능"은 **성립하지 않는다**
  // (Task 4 리뷰 I-2, 이전 주석이 이걸 성립한다고 잘못 단언했었다). SaveStatusChip은 saveState만으로
  // 재시도 버튼 노출 여부를 판단할 수 없으므로, lastFailedRef가 채워졌는지를 렌더에 참여하는
  // state로 별도로 노출한다 — lastFailedRef 자체는 ref라 값이 바뀌어도 리렌더를 유발하지 않는다.
  const [canRetry, setCanRetry] = useState(false);
  const [saveState, setSaveState] = useState<SaveState>('idle');
  // WD-1671: 열려 있는 편집 충돌 창 정보. 한 번에 하나만 둔다 — 같은 칸의 재시도나 다른 칸의 409 가 와도 창이 겹치지 않게 합친다.
  const [editConflict, setEditConflict] = useState<EditConflictInfo | null>(null);
  // WD-1720 리뷰 후속: 덮어쓰기 응답이 돌아온 때 창에 무엇이 열려 있는지(닫혔는지) 보려고 최신 값을 담아 둔다 —
  // overwriteConflict 는 누른 때의 editConflict 를 클로저로 들고 있어 그사이 닫힌 것을 모른다.
  const editConflictRef = useRef<EditConflictInfo | null>(null);
  useEffect(() => {
    editConflictRef.current = editConflict;
  }, [editConflict]);
  // WD-1729: 「다시 불러오기」가 기다리는 사이 창이 닫혔는지 가른다. 창 정보 객체를 비교하지 않는 까닭은
  // 창이 열린 채 다른 칸의 409 가 합쳐지면 객체가 바뀌어, 닫지 않았는데 닫은 것으로 보이기 때문이다.
  const { capture: captureConflictClose } = useCloseGeneration(editConflict !== null);
  // runMutation 자기 자신을 재시도 클로저 안에서 이름으로 참조하면(recursion) lint가
  // "선언 전 접근"으로 막는다(react-hooks 플러그인이 TDZ를 정적으로 못 검증) — 매 렌더 최신
  // runMutation을 담아두는 ref로 우회한다. ref 갱신은 렌더마다 일어나는 대입일 뿐이라 안전하다.
  const runMutationRef = useRef<
    (<T>(
      fn: () => Promise<{ data: T }>,
      onSuccess: (data: T) => void,
      feedback?: MutationFeedback,
      conflict?: EditConflictInfo,
      resend?: ResendOutcome,
    ) => Promise<T | undefined>) | null
  >(null);

  // WD-1720 리뷰 후속: 칸마다 사용자가 마지막으로 낸 저장 요청의 순번. 덮어쓰기 재전송은 새 요청이 아니라 세지 않는다.
  const requestSeqRef = useRef(0);
  const latestCellRef = useRef(new Map<string, CellRequest>());
  const claimCell = useCallback(
    (target: string, req: object): CellRequest => {
      const cell: CellRequest = {
        ontologyId,
        seq: ++requestSeqRef.current,
        state: 'pending',
        ...editedCellOf(ontologyId, target, req),
      };
      latestCellRef.current.set(cell.key, cell);
      return cell;
    },
    [ontologyId],
  );
  // 같은 칸에 나간 더 새 요청(없으면 undefined).
  const newerRequest = useCallback((part: ConflictPart) => {
    const latest = latestCellRef.current.get(part.key);
    return latest && latest.seq > part.seq ? latest : undefined;
  }, []);
  // 더 새 요청의 값이 다를 때만 옛 값이다. 충돌 창이 열리며 초점이 옮겨 가면 같은 값의 저장이 한 번 더 나가는데,
  // 그것까지 옛 값으로 보면 「내 변경으로 덮어쓰기」가 아무것도 보내지 않고 창만 닫는다.
  const isOutdated = useCallback(
    (part: ConflictPart) => {
      const newer = newerRequest(part);
      return newer !== undefined && newer.value !== part.value;
    },
    [newerRequest],
  );
  // 이 칸의 상태를 더 새 요청이 맡았는가. 값이 다르면 옛 값이라 바로 넘어간다(settled). 같은 값이면 그 요청의 결과를 따른다 —
  // 진행 중이면 기다리고(pending), 다시 보내면 될 실패면 아무도 저장하지 못한 것이라 이 칸이 계속 맡는다(undefined).
  const takenOver = useCallback(
    (part: ConflictPart): 'settled' | 'pending' | undefined => {
      if (isOutdated(part)) return 'settled';
      const state = newerRequest(part)?.state;
      return state === 'failedRetryable' ? undefined : state;
    },
    [isOutdated, newerRequest],
  );

  // WD-1720 리뷰 후속: 아직 서버에 없는 충돌 칸들. 칩의 오류·재시도를 이 목록에서 매번 다시 계산하므로(refreshChip),
  // 나중에 저장되거나 새 요청에 밀려 빠진 칸의 오류가 칩에 남지 않고, 남은 칸의 오류를 다른 저장의 성공이 덮지도 않는다.
  const unsavedPartsRef = useRef(new Map<ConflictPart, UnsavedOwner>());
  // 지금 돌고 있는 묶음(runBatch)이 다시 보내는 칸들 — 차례를 기다리거나 응답 전인 칸의 앞선 실패를 묶음이 끝나기 전에 오류로 보이지 않게.
  const queuedPartsRef = useRef(new Set<ConflictPart>());
  // 지금 보고 있는 온톨로지 — 덮어쓰기에 실패한 칸은 이 온톨로지 것만 둔다(다른 온톨로지의 실패가 이 화면의 칩에 뜨거나 재시도되지 않게).
  const shownOntologyIdRef = useRef(ontologyId);
  // 칩 상태를 다시 정한다. settledState 는 진행 중인 요청도 실패도 없을 때 보일 상태다.
  const refreshChip = useCallback(
    (settledState: SaveState = 'saved') => {
      let hasUnsaved = false;
      let hasHandedOff = false;
      // 마지막으로 실패한 저장도 그 칸을 더 새 요청이 맡았으면 놓는다
      const failedPart = lastFailedRef.current?.part;
      if (failedPart && takenOver(failedPart) === 'settled') lastFailedRef.current = null;
      for (const [part, owner] of unsavedPartsRef.current) {
        const result = part.result();
        // 같은 칸·같은 값의 저장이 실패했어도 덮어쓰기로 저장됐으면 그 실패는 끝난 것이다
        if (result === 'saved' && isSameEdit(part, lastFailedRef.current?.part)) lastFailedRef.current = null;
        const takenOverState = takenOver(part);
        // 저장됐거나, 끝난 실패(hadErrorRef 가 맡는다)거나, 새 요청이 맡았거나, 앞 온톨로지의 칸이면 뺀다
        if (
          result === 'saved' ||
          result === 'failedFinal' ||
          takenOverState === 'settled' ||
          (owner !== 'conflict' && part.ontologyId !== shownOntologyIdRef.current)
        ) {
          unsavedPartsRef.current.delete(part);
          continue;
        }
        // 묶음이 다시 보내는 중이거나 같은 값의 새 요청이 진행 중이면 그 결과를 기다린다
        if (queuedPartsRef.current.has(part) || takenOverState === 'pending') continue;
        hasUnsaved = true;
        if (owner === 'handedOff') hasHandedOff = true;
      }
      setCanRetry(lastFailedRef.current !== null || hasHandedOff);
      if (hadErrorRef.current || lastFailedRef.current !== null || hasUnsaved) setSaveState('error');
      else setSaveState(pendingRef.current > 0 ? 'saving' : settledState);
    },
    [takenOver],
  );

  // WD-1720 리뷰 후속: 삭제된 요소의 칸을 버린다 — 남기면 삭제가 성공했는데도 칩이 「저장 실패」이고 재시도는 404 만 받는다.
  const discardDeleted = useCallback(
    (target: string) => {
      for (const part of unsavedPartsRef.current.keys()) {
        if (part.key.startsWith(cellPrefix(ontologyId, target))) unsavedPartsRef.current.delete(part);
      }
    },
    [ontologyId],
  );

  // 진행 중인 요청도, 다시 보낼 실패도 없으면 남은 오류 표시(까닭은 토스트가 이미 알림)를 거둔다 — 화면을 새로 맞춘 때(온톨로지 전환·다시 불러오기)에 쓴다.
  const clearSettledError = useCallback(() => {
    if (pendingRef.current === 0 && lastFailedRef.current === null) hadErrorRef.current = false;
  }, []);

  // WD-1720 리뷰 후속: 온톨로지를 바꾸면 앞 온톨로지에서 덮어쓰기에 실패한 칸을 비우고, 그 칸 때문에 뜬 칩 오류·재시도를 거둔다.
  // 그런 칸이 없었으면 칩은 건드리지 않는다 — 앞 화면에서 끝나지 않은 자동 저장의 상태는 그대로 보여야 한다.
  useEffect(() => {
    if (shownOntologyIdRef.current === ontologyId) return;
    shownOntologyIdRef.current = ontologyId;
    // WD-1723 리뷰 후속: 앞 온톨로지의 충돌 창은 닫는다 — 삭제돼 화면이 바뀐 뒤 「덮어쓰기」가 없는 온톨로지로 나가지 않게.
    // 조용히 버리지 않고 알리며, 그 충돌로 뜬 칩 오류도 아래에서 함께 거둔다.
    const droppedConflict = editConflictRef.current !== null;
    if (droppedConflict) {
      toast.error(DROPPED_CONFLICT_MESSAGE);
      setEditConflict(null);
      // 버린 충돌 칸은 여기서 뺀다 — refreshChip 은 고르지 않은 충돌(conflict)을 온톨로지가 바뀌어도 남긴다
      for (const [part, owner] of unsavedPartsRef.current) {
        if (owner === 'conflict' && part.ontologyId !== ontologyId) unsavedPartsRef.current.delete(part);
      }
    } else if ([...unsavedPartsRef.current.values()].every((owner) => owner === 'conflict')) {
      return;
    }
    // 앞 온톨로지의 나머지 칸은 refreshChip 이 뺀다(위에서 shownOntologyIdRef 를 바꿨다)
    clearSettledError();
    refreshChip('idle');
  }, [ontologyId, clearSettledError, refreshChip]);

  // 앞선 실패 표시를 지운다 — 진행 중인 요청이 없을 때 새 저장·재시도가 시작되면 부른다.
  const resetErrors = useCallback(() => {
    hadErrorRef.current = false;
    lastFailedRef.current = null;
    // 고르지 않고 닫은 충돌(「계속 편집」)의 오류 표시도 다른 실패와 같이 새 저장이 시작되면 거둔다
    for (const [part, owner] of unsavedPartsRef.current) {
      if (owner === 'conflict') unsavedPartsRef.current.delete(part);
    }
    setCanRetry(false);
  }, []);
  // WD-1730: 성공으로 끝날 때 쓸 상태. 요청을 시작할 때마다 덮어써, 겹치면 가장 나중에 시작한 요청의 종류가 남는다.
  const doneStateRef = useRef<DoneState>('saved');
  const begin = useCallback((doneState: DoneState) => {
    doneStateRef.current = doneState;
    if (pendingRef.current === 0) resetErrors();
    pendingRef.current += 1;
    setSaveState('saving');
  }, [resetErrors]);

  // isError=true면 즉시 'error'로 표시한다(refreshChip). 아직 다른 요청이 진행 중이어도 사용자에게
  // 실패를 숨기지 않는다 — 자동 저장은 침묵하는 실패가 가장 위험하다.
  // cleanState: 실패가 하나도 없을 때의 상태 — 없으면 doneStateRef(저장됨·삭제됨), 저장하지 않고 버린 요청은 'idle' 을 준다.
  // 마지막으로 끝난 요청의 값을 lastCleanStateRef 에 남겨, 그 요청을 감싼 묶음(runBatch)이 끝날 때도 같은 상태를 보인다.
  const lastCleanStateRef = useRef<SaveState>('saved');
  const finish = useCallback((isError: boolean, cleanState: SaveState = doneStateRef.current) => {
    pendingRef.current = Math.max(0, pendingRef.current - 1);
    if (isError) hadErrorRef.current = true;
    lastCleanStateRef.current = cleanState;
    refreshChip(cleanState);
  }, [refreshChip]);

  // WD-1720 리뷰 후속: 여러 칸을 차례로 다시 보내는 묶음을 요청 하나처럼 센다 — 칸 사이에 진행 중 요청이 0 이 되면
  // 다음 칸의 begin() 이 앞 칸의 실패·재시도를 지워, 일부만 저장됐는데 「저장됨」이 된다.
  // 묶음 자체는 앞선 실패를 지우지 않는다 — 덮어쓰기는 다른 칸(또는 같은 칸의 새 값)의 실패를 대신 저장해 주지 않는다.
  const runBatch = useCallback(
    async (parts: readonly ConflictPart[], send: () => Promise<void>) => {
      pendingRef.current += 1;
      setSaveState('saving');
      lastCleanStateRef.current = 'saved';
      parts.forEach((part) => queuedPartsRef.current.add(part));
      try {
        await send();
      } finally {
        parts.forEach((part) => queuedPartsRef.current.delete(part));
        // 묶음 안의 요청이 저장하지 않고 버려졌거나(WD-1723 앞 온톨로지의 늦은 409) 삭제였으면(WD-1730) 「저장됨」으로 덮지 않는다
        finish(false, lastCleanStateRef.current);
      }
    },
    [finish],
  );

  // 요소 뮤테이션 공통 실행기. 404는 "낡은 화면이 이미 삭제된 요소를 지목"한 경우이므로
  // 사용자 입력 오류로 다루지 않는다 — 전용 문구 + 전체 재조회로 화면을 최신화한다.
  // 전역 인터셉터(client.ts)에 넣지 않는 이유: 다른 도메인의 404까지 재조회를 유발하게 된다.
  // WD-1693: feedback 을 넘기면 실패 사유를 토스트 대신 onFailed 로, 성공을 onSucceeded 로 부른다 —
  // 호출부(속성 추가 폼)가 자기 자리에 인라인 오류를 답고 지우기 위해서다. 안 넘기면 지금처럼
  // 토스트(handleApiError)만 뜬다. 재시도 클로저도 같은 feedback 을 그대로 넘긴다 — 칩 「재시도」로
  // 성공했을 때도 폼이 인라인 오류와 입력값을 지울 수 있게(재시도 성공 → 오류 잔류 결함 방지).
  const runMutation = useCallback(
    async <T,>(
      fn: () => Promise<{ data: T }>,
      onSuccess: (data: T) => void,
      feedback?: MutationFeedback,
      conflict?: EditConflictInfo,
      resend?: ResendOutcome,
    ): Promise<T | undefined> => {
      begin(feedback?.doneState ?? 'saved');
      try {
        const { data } = await fn();
        onSuccess(data);
        feedback?.onSucceeded?.();
        resend?.settle('saved');
        finish(false);
        return data;
      } catch (error) {
        // WD-1720: 덮어쓰기 재전송의 실패 종류 — 아래 마지막 else(그 밖의 실패)에서만 다시 보낼 만한지 가린다
        let failure: 'failedFinal' | 'failedRetryable' = 'failedFinal';
        // 칸별로 세는 실패(unsavedPartsRef·lastFailedRef)는 hadErrorRef 에 남기지 않는다
        let trackedByCell = false;
        // 404는 "낡은 화면" 신호일 뿐 재시도로 해결되지 않는다(대상 자체가 이미 없음) — lastFailedRef를
        // 채우지 않는다. 그 외 실패(네트워크/5xx 등)만 같은 요청을 다시 시도할 가치가 있다.
        if (conflict && isEditConflict(error)) {
          // WD-1723 리뷰 후속: 이미 다른 온톨로지를 보고 있으면(칩 「재시도」 포함) 앞 온톨로지의 충돌로 창을 열지 않고 알리기만 한다.
          // 지금 화면의 저장 실패가 아니므로 칩에는 오류를 남기지 않는다.
          if (conflict.parts[0].ontologyId !== shownOntologyIdRef.current) {
            toast.error(DROPPED_CONFLICT_MESSAGE);
            resend?.settle('failedFinal');
            finish(false, 'idle');
            return undefined;
          }
          // WD-1671: 다른 사용자·탭이 같은 칸을 먼저 저장했다. 토스트 대신 공용 충돌 창을 띄운다.
          // 같은 기준값으로 다시 보내면 같은 409 라 재시도 어포던스는 주지 않는다(창에서 고르게 한다).
          // 이미 창이 열려 있으면 새 충돌을 버리지 않고 합친다 — 다시 불러오기·덮어쓰기가 그 칸도 함께 처리하게.
          // 라벨이 서로 다르면(타입·속성 등) 한 쪽 이름만 말하면 사용자에게 틀린 대상을 알리게 되므로 중립 라벨 「항목」을 쓴다
          // (창 문구 「다른 사용자가 이 <대상>을(를) 먼저 수정했습니다」 에 그대로 들어가도 자연스럽다).
          conflict.parts.forEach((part) => unsavedPartsRef.current.set(part, 'conflict'));
          trackedByCell = true;
          setEditConflict((prev) => {
            if (!prev) return conflict;
            // WD-1720: 칸들을 이어 붙인다(같은 칸은 새 것만) — 칸마다 끝났는지는 각 칸(editConflictFor)이 기억해, 다시 덮어쓸 때 남은 칸만 나간다.
            return {
              label: prev.label === conflict.label ? prev.label : '항목',
              parts: mergeConflictParts(prev.parts, conflict.parts),
            };
          });
        } else if (axios.isAxiosError(error) && error.response?.status === 404) {
          const message = '이미 삭제된 요소입니다 — 최신 상태로 새로고침했습니다.';
          if (feedback?.onFailed) feedback.onFailed(message);
          else toast.error(message);
          queryClient.invalidateQueries({ queryKey });
          // 목록 요약(타입 수 등)도 다시 받는다 — 이미 지워진 타입을 지우려다 404 가 나면 응답으로 고칠 값이 없어
          // 목록 entityCount 가 높게 남는다(WD-1710 리뷰 후속). 이 분기는 모든 요소 뮤테이션이 함께 써서 속성·관계의 404 도
          // 목록을 다시 받지만, 404 는 드문 낡은 화면 신호라 요청 하나를 더 내는 편이 분기를 늘리는 것보다 단순하다
          queryClient.invalidateQueries({ queryKey: ['ontologies'] });
        } else if (isMappingInUseError(error)) {
          // WD-129: 데이터셋 매핑이 쓰는 요소의 삭제 거부(409). 서버 문구(어느 데이터셋인지)를 그대로 보이고, 매핑에서 빼기
          // 전에는 다시 해도 같은 409 라 재시도를 주지 않는다(404 와 같은 이유). 확인 창이 낡은 사용처로 열렸던 것이므로
          // 사용처를 다시 받아 다음 확인 창부터 미리 막는다.
          handleApiError(error, '매핑에서 사용 중이라 삭제할 수 없습니다.');
          queryClient.invalidateQueries({ queryKey: mappingUsageQueryKey(ontologyId) });
        } else if (isMappingTypeConflictError(error)) {
          // WD-185: 매핑이 연결한 컬럼과 맞지 않는 자료형으로의 변경 거부(409). 서버 문구(어느 데이터셋의 어느 컬럼인지)를 그대로
          // 보이고, 매핑에서 연결을 바꾸기 전엔 다시 해도 같은 409 라 재시도를 주지 않는다. 캐시는 성공 때만 갱신되므로(commitMutation)
          // 자료형 선택 칸은 서버에 있는 원래 값으로 되돌아가 보인다.
          handleApiError(error, '매핑에 연결된 컬럼과 맞지 않아 자료형을 바꿀 수 없습니다.');
        } else {
          // 인라인 경로만 사유를 한 번 계산해 쓴다 — 토스트 경로는 handleApiError 가 내부에서 같은
          // extractApiError 로 문구를 뽑으므로 둘의 문구는 어긋나지 않는다(WD-1693).
          if (feedback?.onFailed) feedback.onFailed(extractApiError(error, '저장에 실패했습니다.'));
          else handleApiError(error, '저장에 실패했습니다.');
          if (resend) {
            // WD-1720: 충돌 창 덮어쓰기 재전송이면 칩 재시도 대신 창이 다시 보내게 알린다(ResendOutcome 주석).
            // 다시 보내면 될 실패만 남긴다 — 400·403 등은 끝난 것으로 보고 창을 닫게(isRetryableResendError)
            if (isRetryableResendError(error)) {
              failure = 'failedRetryable';
              // 온톨로지를 바꿔 칸을 이미 비웠으면 셀 곳이 없으니 일반 오류로 남긴다
              trackedByCell = shownOntologyIdRef.current === ontologyId;
            }
          } else {
            // 재시도는 마지막 실패 하나만 맡는다 — 다른 칸의 앞선 실패를 밀어내면 그 오류는 hadErrorRef 에 남긴다
            const displaced = lastFailedRef.current;
            if (displaced && (!displaced.part || displaced.part.key !== conflict?.parts[0].key)) hadErrorRef.current = true;
            trackedByCell = true;
            lastFailedRef.current = {
              run: async () => runMutationRef.current?.(fn, onSuccess, feedback, conflict),
              part: conflict?.parts[0],
            };
          }
        }
        resend?.settle(failure);
        finish(!trackedByCell);
        return undefined;
      }
    },
    [begin, finish, ontologyId, queryClient, queryKey],
  );
  // 렌더 중 ref를 직접 대입하면 안 되므로(react-hooks 규칙) 커밋 이후 effect에서 동기화한다 —
  // runMutation은 통상 안정적이라 재시도 시점에는 이미 최신 값으로 갱신돼 있다.
  useEffect(() => {
    runMutationRef.current = runMutation;
  }, [runMutation]);

  // 마지막 실패 뮤테이션 재시도. canRetry===true일 때만 의미 있게 동작한다(위 canRetry 주석 참고 —
  // saveState==='error'만으로는 404 실패와 구분할 수 없다). 참조 identity를 안정적으로 유지해
  // (deps 는 모두 고정된 콜백) SaveStatusChip에 prop으로 내려가도 불필요한 재생성이 없다.
  // WD-1720 리뷰 후속: 창이 닫힌 뒤 넘겨받은 덮어쓰기 실패 칸도 함께 다시 보낸다(결과는 refreshChip 이 칩에 반영한다).
  // 하나씩 차례로 보낸다(overwriteParts 와 같은 이유) — 한꺼번에 보내면 응답 순서가 뒤바뀌어 화면에 옛 값이 남을 수 있다.
  const retry = useCallback(async () => {
    // 꺼내서 다시 보낸다 — 또 실패하면 runMutation 이 다시 채운다
    const lastFailed = lastFailedRef.current;
    const parts = [...unsavedPartsRef.current].filter(([, owner]) => owner === 'handedOff').map(([part]) => part);
    if (!lastFailed && parts.length === 0) return;
    // 마지막 실패가 넘긴 칸과 같은 값의 저장이면 덮어쓰기만 보낸다 — 기준값이 실린 쪽을 다시 보내면 이미 고른 충돌을 또 묻는다
    const sameCell = parts.some((part) => isSameEdit(part, lastFailed?.part));
    lastFailedRef.current = null;
    if (pendingRef.current === 0) resetErrors();
    await runBatch(parts, async () => {
      if (!sameCell) await lastFailed?.run();
      // 기다리는 사이 온톨로지 전환·삭제로 빠졌거나 새 요청이 맡은 칸은 보내지 않는다
      await overwriteParts(parts, (part) => !unsavedPartsRef.current.has(part) || takenOver(part) !== undefined);
    });
  }, [resetErrors, runBatch, takenOver]);

  const patchDomain = useCallback(
    (req: PatchOntologyRequest, opts?: UpdateOptions) => {
      // WD-1716: 기준값(expected)이 실린 요청만 충돌 창을 연다. 「덮어쓰기」는 같은 요청을 기준값 없이 다시 보낸다.
      // 충돌 창의 「다시 불러오기」는 ['ontology', id] 스키마 캐시만 다시 받으므로, 선택기·관리 창이 읽는
      // ['ontologies'] 목록도 함께 무효화한다 — 안 그러면 목록이 옛 도메인을 계속 보여 준다(onSuccess 의 NEW-2 와 같은 어긋남).
      const onSuccess = (data: { schemaVersion: number }) => {
        commitMutation(queryClient, queryKey, data.schemaVersion, (schema) => ({
          ...schema,
          domain: req.domain,
        }));
        // ['ontology', id] 스키마 캐시만 갱신하면 ['ontologies'] 목록 캐시(OntologySelect/
        // OntologyManageDialog가 읽는 domain)는 낡은 채로 남는다(NEW-2, Task 6 리뷰 라운드2) —
        // 도메인명을 고친 직후 같은 툴바 안에서 아웃라인은 새 이름을, 선택기는 옛 이름을 동시에
        // 보여주는 어긋남이 생긴다. useOntology.ts의 다른 뮤테이션들이 이미 이 키를 무효화하는
        // 관례를 따른다. entityCount 등 요소 CRUD로 인한 나머지 필드의 staleness는 Task 1부터
        // 있던 별개의 기존 문제라 여기서 함께 고치지 않는다 — 도메인명은 사용자가 방금 타이핑한
        // 문자열이라 어긋남이 유독 눈에 띄어 우선 처리한다.
        queryClient.invalidateQueries({ queryKey: ['ontologies'] });
      };
      const onReload = () => {
        queryClient.invalidateQueries({ queryKey: ['ontologies'] });
        opts?.onReload?.();
      };
      // WD-1720 리뷰 후속: 다른 칸과 같은 editConflictFor 를 써야 「엔티티 타입 + 도메인」 합친 덮어쓰기도
      // 칸마다 성공 여부를 알고 실패한 칸만 다시 보낸다.
      const cell = claimCell('domain', req);
      const send = (r: PatchOntologyRequest, resend?: ResendOutcome): Promise<unknown> =>
        runMutation(
          () => trackCell(cell, () => ontologyElementApi.patchDomain(ontologyId, r)),
          onSuccess,
          undefined,
          editConflictFor('도메인', r, send, cell, onReload),
          resend,
        );
      return send(req);
    },
    [ontologyId, queryClient, queryKey, runMutation, claimCell],
  );

  const addEntityType = useCallback(
    (req: CreateEntityTypeRequest) =>
      runMutation(
        () => ontologyElementApi.addEntityType(ontologyId, req),
        (data) => {
          // 목록 캐시의 타입 수도 함께 올린다 — 스키마 캐시가 비어 commitMutation 이 일찍 끝나도 빠지지 않게 앞에서 건다
          adjustSummaryEntityCount(queryClient, ontologyId, 1, data.schemaVersion);
          commitMutation(queryClient, queryKey, data.schemaVersion, (schema) => ({
            ...schema,
            entities: [...schema.entities, data.entityType],
          }));
        },
      ),
    [ontologyId, queryClient, queryKey, runMutation],
  );

  const updateEntityType = useCallback(
    (etId: number, req: UpdateEntityTypeRequest, opts?: UpdateOptions) => {
      // WD-1671: 기준값(expected)이 실린 요청만 충돌 창을 연다. 「덮어쓰기」는 같은 요청을 기준값 없이 다시 보낸다.
      const cell = claimCell(`entity-type:${etId}`, req);
      const send = (r: UpdateEntityTypeRequest, resend?: ResendOutcome): Promise<unknown> =>
        runMutation(
          () => trackCell(cell, () => ontologyElementApi.updateEntityType(ontologyId, etId, r)),
          onSuccess,
          undefined,
          editConflictFor('엔티티 타입', r, send, cell, opts?.onReload),
          resend,
        );
      const onSuccess = (data: EntityTypeMutation) => {
        // WD-1646: 서버가 이름 바뀜에 맞춰 적재 노드의 type 도 고쳤으므로 인스턴스 그래프 캐시를 낡았다고 표시한다.
        // 요청에 type 이 실렸는지로 판정한다 — 캐시의 옛 이름과 비교하면 캐시가 비었거나 이미 갱신된 경우를 놓친다.
        // 설명만 바꾼 저장(type 없음)은 노드가 안 바뀌므로 건드리지 않는다.
        if (req.type != null) {
          queryClient.invalidateQueries({ queryKey: graphQueryKey });
        }
        commitMutation(queryClient, queryKey, data.schemaVersion, (schema) => {
          // relations[].subject/object는 타입 "이름"을 사람이 읽는 표시용으로 들고 있다.
          // (S3 Task 1 갱신) SchemaGraph의 cytoscape 노드/엣지 id는 더 이상 이 이름이 아니라
          // entityTypeId라, 캔버스는 이 remap에 의존하지 않는다 — 리네임 후 remap을 생략해도
          // 캔버스가 크래시하지는 않는다. 하지만 이 remap을 지우면 안 된다: ModelOutline·
          // RelationInspector·GraphKeyboardList는 여전히 relations[].subject/object를 화면에
          // 그대로 찍는 "이름 기반 표시 소비자"라, remap이 없으면 리네임 후 관계 목록이 옛 이름을
          // 계속 보여준다(크래시가 아니라 조용한 표시 오류라 e2e가 놓치기 쉽다). 리네임 전 이름은
          // 이 업데이터만 교체 전/후 스키마를 동시에 보고 있어 여기서 읽어야 한다 — 호출부
          // (EntityInspector)에서 넘겨받으면 낙관적 갱신이 겹칠 때 어느 시점의 이름인지 보장할 수 없다.
          const prevEntity = schema.entities.find((e) => e.id === etId);
          const renamed = prevEntity != null && prevEntity.type !== data.entityType.type;
          return {
            ...schema,
            entities: schema.entities.map((e) => (e.id === etId ? data.entityType : e)),
            relations: renamed
              ? schema.relations.map((r) => ({
                  ...r,
                  subject: r.subject === prevEntity.type ? data.entityType.type : r.subject,
                  object: r.object === prevEntity.type ? data.entityType.type : r.object,
                }))
              : schema.relations,
          };
        });
      };
      return send(req);
    },
    [ontologyId, queryClient, queryKey, graphQueryKey, runMutation, claimCell],
  );

  const deleteEntityType = useCallback(
    (etId: number) =>
      runMutation(
        () => ontologyElementApi.deleteEntityType(ontologyId, etId),
        (data) => {
          discardDeleted(`entity-type:${etId}`);
          data.deletedRelationIds.forEach((relId) => discardDeleted(`relation:${relId}`));
          // WD-1646: 서버가 이 타입의 적재 노드도 지웠다 — 캐시된 인스턴스 그래프에 유령 노드가 남지 않게 무효화한다.
          // commitMutation 은 스키마 캐시가 비어 있으면 일찍 끝나므로 그 앞에서 무조건 건다.
          queryClient.invalidateQueries({ queryKey: graphQueryKey });
          // 목록 캐시의 타입 수도 함께 내린다(WD-1710 — 위 adjustSummaryEntityCount 주석)
          adjustSummaryEntityCount(queryClient, ontologyId, -1, data.schemaVersion);
          commitMutation(queryClient, queryKey, data.schemaVersion, (schema) => ({
            ...schema,
            entities: schema.entities.filter((e) => e.id !== etId),
            // FK CASCADE로 함께 사라진 관계들 — 서버가 삭제 직전에 조회해 담아 준다.
            relations: schema.relations.filter((r) => !data.deletedRelationIds.includes(r.id as number)),
          }));
        },
        DELETE_FEEDBACK,
      ),
    [ontologyId, queryClient, queryKey, graphQueryKey, runMutation, discardDeleted],
  );

  const addProperty = useCallback(
    // WD-1693: 속성 추가는 실패 사유를 호출부 폼에 인라인으로 보여 주므로 feedback 을 그대로 받는다
    // (그 밖의 뮤테이션은 손대지 않는다 — 토스트만 뜨는 기존 동작 유지). 재시도까지 같은 feedback 을
    // 써서, 칩 「재시도」로 성공하면 폼이 인라인 오류와 입력값을 함께 지운다.
    (etId: number, req: CreatePropertyRequest, feedback?: MutationFeedback) =>
      runMutation(
        () => ontologyElementApi.addProperty(ontologyId, etId, req),
        (data) =>
          commitMutation(queryClient, queryKey, data.schemaVersion, (schema) => ({
            ...schema,
            entities: schema.entities.map((e) =>
              e.id === etId ? { ...e, properties: [...e.properties, data.property] } : e,
            ),
          })),
        feedback,
      ),
    [ontologyId, queryClient, queryKey, runMutation],
  );

  const updateProperty = useCallback(
    (etId: number, propId: number, req: UpdatePropertyRequest, opts?: UpdateOptions) => {
      // WD-1671: 엔티티 타입과 같은 규칙 — 기준값이 실린 요청만 충돌 창을 연다.
      const onSuccess = (data: PropertyMutation) =>
        commitMutation(queryClient, queryKey, data.schemaVersion, (schema) => ({
          ...schema,
          entities: schema.entities.map((e) =>
            e.id === etId
              ? { ...e, properties: e.properties.map((p) => (p.id === propId ? data.property : p)) }
              : e,
          ),
        }));
      const cell = claimCell(`entity-type:${etId}/property:${propId}`, req);
      const send = (r: UpdatePropertyRequest, resend?: ResendOutcome): Promise<unknown> =>
        runMutation(
          () => trackCell(cell, () => ontologyElementApi.updateProperty(ontologyId, etId, propId, r)),
          onSuccess,
          undefined,
          editConflictFor('속성', r, send, cell, opts?.onReload),
          resend,
        );
      return send(req);
    },
    [ontologyId, queryClient, queryKey, runMutation, claimCell],
  );

  const deleteProperty = useCallback(
    (etId: number, propId: number) =>
      runMutation(
        () => ontologyElementApi.deleteProperty(ontologyId, etId, propId),
        (data) => {
          discardDeleted(`entity-type:${etId}/property:${propId}`);
          commitMutation(queryClient, queryKey, data.schemaVersion, (schema) => ({
            ...schema,
            entities: schema.entities.map((e) =>
              e.id === etId ? { ...e, properties: e.properties.filter((p) => p.id !== propId) } : e,
            ),
          }));
        },
        DELETE_FEEDBACK,
      ),
    [ontologyId, queryClient, queryKey, runMutation, discardDeleted],
  );

  const addRelation = useCallback(
    (req: CreateRelationRequest) =>
      runMutation(
        () => ontologyElementApi.addRelation(ontologyId, req),
        (data) =>
          commitMutation(queryClient, queryKey, data.schemaVersion, (schema) => ({
            ...schema,
            relations: [...schema.relations, data.relation],
          })),
      ),
    [ontologyId, queryClient, queryKey, runMutation],
  );

  const updateRelation = useCallback(
    (relId: number, req: UpdateRelationRequest, opts?: UpdateOptions) => {
      // WD-1671: 엔티티 타입과 같은 규칙 — 기준값이 실린 요청만 충돌 창을 연다.
      const cell = claimCell(`relation:${relId}`, req);
      const send = (r: UpdateRelationRequest, resend?: ResendOutcome): Promise<unknown> =>
        runMutation(
          () => trackCell(cell, () => ontologyElementApi.updateRelation(ontologyId, relId, r)),
          onSuccess,
          undefined,
          editConflictFor('관계', r, send, cell, opts?.onReload),
          resend,
        );
      const onSuccess = (data: RelationMutation) => {
        // WD-1674: 서버가 관계 이름 바뀜에 맞춰 적재 간선의 type 도 고친다 — 캐시된 인스턴스 그래프가 옛 이름을 세지 않게
        // (삭제 확인 창의 「적재된 관계 N개」 가 0 으로 어긋난다) 낡았다고 표시한다. 요청에 relation 이 실렸는지로 판정하고
        // (타입 이름 변경 경로와 같은 이유), 설명만 바꾼 저장은 간선이 안 바뀌므로 건드리지 않는다.
        if (req.relation != null) {
          queryClient.invalidateQueries({ queryKey: graphQueryKey });
        }
        commitMutation(queryClient, queryKey, data.schemaVersion, (schema) => ({
          ...schema,
          relations: schema.relations.map((r) => (r.id === relId ? data.relation : r)),
        }));
      };
      return send(req);
    },
    [ontologyId, queryClient, queryKey, graphQueryKey, runMutation, claimCell],
  );

  // WD-1671: 충돌 창의 세 선택. 다시 불러오기 = 스키마를 다시 받고 그 칸 입력값을 서버 값으로 맞춘다(내 입력 버림).
  // 덮어쓰기 = 기준값 없이 같은 요청 재전송. 계속 편집 = 창만 닫는다(입력값은 남고 저장 안 됨으로 보인다).
  const reloadConflict = useCallback(async () => {
    const info = editConflict;
    // WD-1729: 조회 중 Esc 로 닫으면 불러오기를 그만둔 것이다. 늦게 온 응답·실패는 입력·저장 상태는 물론 캐시에도 쓰지 않는다
    // (캐시만 바꿔도 손대지 않은 칸은 서버 값을 따라 바뀐다). 기다림이 끝날 때마다 다시 보며, 캐시를 쓴 직후 닫혔으면 고친 입력과 저장 상태만 지킨다.
    const { isStale: isDismissed } = captureConflictClose();
    // 쿼리를 다시 돌리지 않고 API 를 직접 부른다(WD-1723) — refetchQueries 가 실패하면 쿼리가 오류 상태가 되어 화면이 편집기를
    // 오류 안내로 바꾸고, 여기서는 실패를 알 수 없어 창을 닫고 입력을 옛 캐시 값으로 되돌렸다.
    let fresh: OntologySchema;
    try {
      // 조회 중 내 다른 저장이 캐시 버전을 올렸으면 그 캐시는 저장한 칸만 고친 것이라 남의 변경이 빠졌을 수 있다 — 따라잡을 때까지 다시 받는다.
      // 서버 버전이 캐시보다 계속 낮으면(DB 복원 등) 끝나지 않으므로 RELOAD_CATCH_UP_LIMIT 번에서 그만두고 실패로 알린다.
      for (let attempt = 1; ; attempt++) {
        fresh = await fetchSchemaWithRetry(ontologyId, isDismissed);
        if (isDismissed()) return;
        if ((queryClient.getQueryData<OntologySchema>(queryKey)?.schemaVersion ?? 0) <= fresh.schemaVersion) break;
        if (attempt >= RELOAD_CATCH_UP_LIMIT) {
          toast.error('최신 내용을 불러오지 못했습니다.');
          return;
        }
      }
    } catch (error) {
      if (isDismissed()) return;
      // WD-1723 리뷰 후속: 조회 중 온톨로지가 바뀌었으면 앞 온톨로지의 실패를 지금 화면에 알리지 않는다.
      if (shownOntologyIdRef.current !== ontologyId) return;
      // 404 는 다른 세션이 지운 것일 수 있다 — 목록을 다시 받아 화면이 삭제를 알아채게 한다(runMutation 의 404 와 같게).
      if (isNotFoundError(error)) queryClient.invalidateQueries({ queryKey: ['ontologies'] });
      // 실패하면 창·입력·저장 상태를 그대로 두어 다시 누를 수 있게 한다.
      handleApiError(error, '최신 내용을 불러오지 못했습니다.');
      return;
    }
    // 진행 중인 옛 조회가 늦게 도착해 덮지 않게 취소하고, 그사이 더 새 버전이 캐시에 들어왔으면 그쪽을 남긴다.
    await queryClient.cancelQueries({ queryKey, exact: true });
    if (isDismissed()) return;
    queryClient.setQueryData<OntologySchema>(queryKey, (cur) => (cur && cur.schemaVersion > fresh.schemaVersion ? cur : fresh));
    // 재조회 결과가 화면에 그려지고 effect 가 끝난 뒤 입력값을 맞춘다(옛 값으로 맞춰지는 틈을 없앤다).
    await new Promise((resolve) => setTimeout(resolve, 0));
    if (isDismissed()) return;
    // 그사이 온톨로지가 바뀌었으면 앞 온톨로지의 입력 칸·저장 상태를 건드리지 않는다(창은 전환 때 닫혔다).
    if (shownOntologyIdRef.current !== ontologyId) return;
    info?.parts.forEach((part) => part.onReload?.());
    // 기다리는 사이 합쳐 들어온 새 충돌(다른 객체)은 지우지 않는다 — 내가 처리한 그 충돌일 때만 닫는다.
    setEditConflict((cur) => (cur === info ? null : cur));
    // 다시 불러와 버린 칸의 오류 표시를 거둔다. 다른 칸의 실패나 진행 중인 저장이 있으면 칩은 그 상태를 보인다(WD-1720 리뷰 후속).
    // 같은 칸에서 넘긴 옛 실패는 그 칸의 새 요청이 맡은 것이라 refreshChip 이 뺀다 — 버린 값이 나중에 칩 「재시도」로 나가지 않는다.
    // 같은 칸의 실패한 저장도 함께 버린 것이다 — 남기면 「재시도」가 버린 값을 다시 보낸다.
    info?.parts.forEach((part) => {
      unsavedPartsRef.current.delete(part);
      if (lastFailedRef.current?.part?.key === part.key) lastFailedRef.current = null;
    });
    clearSettledError();
    refreshChip('idle');
  }, [captureConflictClose, editConflict, ontologyId, queryClient, queryKey, clearSettledError, refreshChip]);
  const overwriteConflict = useCallback(async () => {
    const info = editConflict;
    if (!info) return;
    info.parts.forEach((part) => unsavedPartsRef.current.set(part, 'overwriting'));
    await runBatch(info.parts, async () => {
      // WD-1720: 다시 보내면 될 실패가 남으면 창을 닫지 않는다 — 닫으면 저장 안 된 변경이 안내 없이 사라진 것처럼 보인다.
      // 404 처럼 다시 보내도 소용없는 실패는 끝난 것으로 보고 닫는다(토스트가 까닭을 알리고, 남겨 두면 같은 실패만 되풀이한다).
      if (await overwriteParts(info.parts, isOutdated)) setEditConflict((cur) => (cur === info ? null : cur));
      // WD-1720 리뷰 후속: 그사이 창이 닫혔으면(요청 중 Esc 등) 다시 보낼 길이 없으니 남은 실패 칸을 칩 「재시도」로 넘긴다.
      // 이미 빠진 칸(삭제·온톨로지 전환)은 되살리지 않고, 새 요청이 맡은 칸은 refreshChip 이 뺀다.
      const open = editConflictRef.current?.parts ?? [];
      for (const part of info.parts) {
        if (unsavedPartsRef.current.has(part) && !open.includes(part)) unsavedPartsRef.current.set(part, 'handedOff');
      }
    });
  }, [editConflict, isOutdated, runBatch]);
  // WD-1720 리뷰 후속: 재전송이 다시 보내면 될 실패로 남은 채 「계속 편집」·Esc 로 닫으면 칩 「재시도」로 넘긴다.
  // 덮어쓰기를 한 번도 고르지 않은 채 닫은 칸은 넘기지 않는다 — 입력을 남겨 두고 계속 고치겠다는 뜻이다.
  // 재전송이 진행 중이면 넘기지 않는다 — 그 결과를 기다리는 overwriteConflict 가 창이 닫힌 것을 보고 정한다(성공하면 넘길 것이 없다).
  const dismissConflict = useCallback(() => {
    const info = editConflictRef.current;
    setEditConflict(null);
    const failed = info?.parts.filter((part) => !part.busy() && part.result() === 'failedRetryable') ?? [];
    if (failed.length === 0) return;
    failed.forEach((part) => unsavedPartsRef.current.set(part, 'handedOff'));
    refreshChip();
  }, [refreshChip]);

  const deleteRelation = useCallback(
    (relId: number) =>
      runMutation(
        () => ontologyElementApi.deleteRelation(ontologyId, relId),
        (data) => {
          discardDeleted(`relation:${relId}`);
          // WD-1674: 서버가 이 관계의 적재 간선도 지웠다 — 캐시된 인스턴스 그래프에 유령 간선이 남지 않게 무효화한다.
          // commitMutation 은 스키마 캐시가 비어 있으면 일찍 끝나므로 그 앞에서 무조건 건다.
          queryClient.invalidateQueries({ queryKey: graphQueryKey });
          commitMutation(queryClient, queryKey, data.schemaVersion, (schema) => ({
            ...schema,
            relations: schema.relations.filter((r) => r.id !== relId),
          }));
        },
        DELETE_FEEDBACK,
      ),
    [ontologyId, queryClient, queryKey, graphQueryKey, runMutation, discardDeleted],
  );

  // 반환 객체를 메모한다(WD-1355) — 매 렌더 새 객체면 이 값을 prop 으로 받는 메모 컴포넌트(지식 모델 인스펙터)가
  // 부모가 다시 그려질 때마다 함께 다시 그려진다. 안의 함수들은 이미 useCallback 이라, 실제로 바뀌는 건 저장 상태뿐이다.
  return useMemo(
    () => ({
      // WD-129: 하위 편집기(EntityInspector 등)가 같은 온톨로지의 매핑 사용처를 묻는 데 쓴다 — ontologyId 를 따로 prop 으로
      // 받으면 mutations 와 다른 id 를 가리킬 수 있어(Task 4 리뷰 M-4) 이 값 하나만 진실의 원천으로 둔다.
      ontologyId,
      patchDomain,
      addEntityType,
      updateEntityType,
      deleteEntityType,
      addProperty,
      updateProperty,
      deleteProperty,
      addRelation,
      updateRelation,
      deleteRelation,
      saveState,
      retry,
      canRetry,
      editConflict,
      reloadConflict,
      overwriteConflict,
      dismissConflict,
    }),
    [
      ontologyId,
      patchDomain,
      addEntityType,
      updateEntityType,
      deleteEntityType,
      addProperty,
      updateProperty,
      deleteProperty,
      addRelation,
      updateRelation,
      deleteRelation,
      saveState,
      retry,
      canRetry,
      editConflict,
      reloadConflict,
      overwriteConflict,
      dismissConflict,
    ],
  );
}

// EntityInspector/RelationInspector(Task 4/5)가 이 훅을 직접 호출하지 않고 OntologyPage의 단일
// 인스턴스를 prop으로 받기 위한 타입(Task 4 리뷰 IMP-1) — 여기서 다시 호출하면 saveState가
// 인스턴스마다 갈라져 툴바 칩이 조용히 멈춘다.
export type OntologyElementMutations = ReturnType<typeof useOntologyElementMutations>;
