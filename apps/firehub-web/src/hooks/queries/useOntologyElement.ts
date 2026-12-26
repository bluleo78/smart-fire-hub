import type { QueryClient } from '@tanstack/react-query';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import axios from 'axios';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';

import { ontologyApi } from '@/api/ontology';
import { ontologyElementApi } from '@/api/ontology-element';
import { useCloseGeneration } from '@/hooks/useCloseGeneration';
import { useIsMounted } from '@/hooks/useIsMounted';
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

import { MAPPING_USAGE_QUERY_PREFIX, ontologyGraphKey } from './useOntology';

export type SaveState = 'idle' | 'saving' | 'saved' | 'deleted' | 'error';

/** 온톨로지를 바꿔 편집 충돌을 버릴 때의 안내(WD-1723 리뷰 후속). */
const DROPPED_CONFLICT_MESSAGE = '보던 지식 모델이 바뀌어, 충돌한 변경은 저장하지 않았습니다.';
/** 위와 같되 이미 덮어쓰기를 보낸 칸도 있을 때(WD-1734) — 보낸 것까지 버렸다고 읽히지 않게 가른다. */
const PARTLY_DROPPED_CONFLICT_MESSAGE = '보던 지식 모델이 바뀌어, 충돌한 변경 중 아직 보내지 않은 것은 저장하지 않았습니다.';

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
 * WD-1720 리뷰 후속: 칸의 마지막 저장 요청과 그 진행 상태. settled 는 저장됐거나 다시 보내도 소용없는 답(400·404 등)을 받은 것 —
 * 그때부터 그 칸의 상태는 이 요청이 맡는다. failedRetryable 이면 서버에 아무것도 남기지 못했으니 앞선 덮어쓰기 실패가 아직 살아 있다.
 * conflicted(409 편집 충돌, WD-1734)도 저장한 것이 없어, 그 충돌 칸을 아직 들고 있을 때만 앞선 칸을 넘겨받는다(takenOver).
 */
interface CellRequest extends EditedCell {
  state: 'pending' | 'settled' | 'failedRetryable' | 'conflicted';
  /** WD-1734: edit 는 요소의 칸 저장(update·도메인), action 은 추가·삭제 동작 */
  kind: 'edit' | 'action';
  /** WD-1734: 실패했던 추가를 다시 보내는 중에 새 추가가 나왔다 — 또 실패해도 장부에 적지 않는다 */
  superseded?: boolean;
  /**
   * 이미 있는 대상을 고치거나 지우는 요청이면 그 대상의 칸 접두사 — 404 면 그 아래 칸을 모두 버린다. 추가는 대상이 아직 없어 비우되,
   * 속성 추가처럼 이미 있는 부모에 붙이면 부모의 접두사다(WD-1750)
   */
  target?: string;
  /** 호출부가 넘긴 저장됨·거부됨 알림(UpdateOptions) */
  onSaved?: () => void;
  onRejected?: () => void;
  /** WD-1750: 이 요청이 실은 기준값(req.expected) — 거짓 409 로 다시 보내면 그때 실은 값이다(sendEdit) */
  expected?: object;
  /** WD-1791: 마지막으로 보낸 순번(savedRef 의 sentAt 과 견준다) */
  sentAt?: number;
  /** WD-1750: 이 요청의 기준값이 「아직 나가 있던 앞 저장의 값」이면 그 앞 요청 — 그것이 실패하면 이 요청의 409 는 거짓 충돌이다 */
  basedOn?: CellRequest;
  /**
   * WD-1750: 이 요청을 낼 때 나가 있던 가장 나중 요청 — 기준값과도 이 요청과도 다른 값을 보낸 것(「재시도」 등)만 적는다.
   * 그것이 저장되면 서버 값이 내 기준값과 달라져, 이 요청의 409 는 거짓 충돌이다
   */
  overtakenBy?: CellRequest;
  /** WD-1750: 마지막으로 보낸 것이 저장됐는가. state 의 settled 는 400 같은 거부도 담아 따로 적는다 */
  saved?: boolean;
  /** WD-1750: 마지막으로 보낸 것이 성패와 상관없이 끝나면 풀린다 — 다시 보낼 때마다 새로 만든다 */
  done?: Promise<void>;
}

/** WD-1734: 실패 장부의 한 줄 — 칸(동작)마다 가장 새 요청의 실패 하나만 둔다 */
interface FailedRequest {
  cell: CellRequest;
  /** 칩 「재시도」가 다시 보내는 일 — 다시 보내면 될 칸 실패(isRetryableResendError)와 동작의 실패에만 있다 */
  run?: () => Promise<unknown>;
}

/**
 * WD-1734: 다음 저장이 시작되면 거둘 실패인가 — 동작의 실패, 그리고 입력 칸이 그 값을 들고 있지 않은 끝난 칸 실패.
 * 다시 보내면 될 칸 실패와, 화면의 입력 칸에 값이 남아 있는 끝난 실패는 남긴다(held).
 */
const isTransient = (f: FailedRequest, held: ReadonlyMap<string, CellRequest>) =>
  f.cell.kind === 'action' || (!f.run && !held.has(f.cell.key));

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

/** 칸 요청이 바꾸는 필드와 값(editedCellOf 가 적은 것) */
const changesOf = (cell: EditedCell) => JSON.parse(cell.value) as [string, unknown][];

/** 같은 칸에 같은 값을 저장하려는 요청인가 */
const isSameEdit = (a: EditedCell, b: EditedCell | undefined) => a.key === b?.key && a.value === b.value;

/** WD-1734: 처리한 창(done)의 칸만 남았으면 닫는다. 새 충돌이 합쳐 들었으면 둔다 — 그사이 저장된 칸이 빠져 객체가 바뀌었을 수 있어 칸으로 가른다 */
const closeIfHandled = (cur: EditConflictInfo | null, done: EditConflictInfo | null) =>
  cur?.parts.every((part) => done?.parts.includes(part)) ? null : cur;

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

/**
 * WD-1734: 입력 칸이 자기가 낸 저장을 놓는 함수 — 'reverted' 는 입력을 서버 값으로 되돌림(그 칸의 실패·충돌을 거둔다),
 * 'unmounted' 는 칸이 화면에서 사라짐(표시만 지운다).
 * WD-1750: restore 는 'reverted' 에 함께 넘기는 「되돌린 값을 다시 저장하는 일」이다 — 나가 있던 요청이 성공해 서버에 버린 값이
 * 남게 될 때만, 그 성공한 요청의 값(savedValue)을 넘겨 부른다 — 겹친 요청 중 무엇이 성공할지는 되돌릴 때 알 수 없다. 요청 중 입력을 잠그는 칸(캔버스 이름 입력)은 넘기지 않는다.
 */
export type ReleaseCell = (why: 'reverted' | 'unmounted', restore?: (savedValue: string) => void) => void;

/**
 * 수정 훅 호출부가 넘기는 선택 인자. onReload 는 충돌 창의 「다시 불러오기」가 그 칸 입력값을 되돌리는 데 쓰고,
 * onClaim 은 값을 들고 있는 입력 칸(글 칸·선택 상자·캔버스 이름 입력)이 넘긴다 — 받은 함수로 그 칸을 놓는다(WD-1734).
 */
export interface UpdateOptions {
  onReload?: () => void;
  onClaim?: (release: ReleaseCell) => void;
  /** 이 값이 저장됐다 — 「덮어쓰기」·「재시도」로 나중에 저장된 때도 부른다(처음 요청의 결과로는 알 수 없다, WD-1734) */
  onSaved?: () => void;
  /**
   * 저장이 거부돼 「재시도」가 없을 때(400·404·매핑 자료형 409, 충돌 창을 고르지 않고 닫음), 또는 대상이 사라져 이 칸을 버릴 때
   * (다른 칸의 404, 사라진 뒤 늦게 온 실패, 내가 지움 — WD-1750) — 선택 상자가 고른 값을 서버 값으로 되돌린다.
   * 보이는 값을 다시 골라도 이벤트가 나지 않아, 되돌리지 않으면 같은 값을 다시 저장할 길이 없다. 글 칸은 blur 로 다시 보내므로 넘기지 않는다(WD-1734).
   */
  onRejected?: () => void;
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
  cell.saved = false;
  let finishSend!: () => void;
  cell.done = new Promise<void>((resolve) => {
    finishSend = resolve;
  });
  try {
    const response = await fn();
    cell.state = 'settled';
    cell.saved = true;
    // 저장된 요청은 거슬러 볼 일이 없다 — 겹친 저장이 이어져도 앞 요청들을 붙들지 않게 끊는다(WD-1750)
    cell.basedOn = undefined;
    cell.overtakenBy = undefined;
    return response;
  } catch (error) {
    if (isRetryableResendError(error)) cell.state = 'failedRetryable';
    else cell.state = isEditConflict(error) ? 'conflicted' : 'settled';
    throw error;
  } finally {
    // 기다리던 뒤 저장(sendEdit)은 위에서 적은 state·saved 를 보고 정한다
    finishSend();
  }
}

/**
 * WD-1750: 409 를 받은 요청이 실었어야 할 기준값 — 앞 요청들의 결과를 기다려 서버에 실제로 있는 값을 찾는다. 남이 정말 바꾼 것이면 undefined.
 * 기준값과 다른 값을 보내던 앞 요청(overtakenBy)이 저장됐으면 그 값이다. 앞 저장(basedOn)이 실패했으면 그것도 저장 안 된 값을 기준으로
 * 했을 수 있어, 저장된 값에 닿을 때까지 거슬러 올라간다. 기다리는 대상은 늘 먼저 낸 요청이라 서로 기다리는 고리가 생기지 않는다.
 */
async function actualBaseline(cell: CellRequest): Promise<object | undefined> {
  let base = cell;
  for (;;) {
    const { basedOn, overtakenBy } = base;
    await overtakenBy?.done;
    if (overtakenBy?.saved) return Object.fromEntries(changesOf(overtakenBy));
    if (!basedOn) return base === cell ? undefined : base.expected;
    await basedOn.done;
    if (basedOn.state === 'conflicted') return undefined;
    if (basedOn.saved) return base.expected;
    base = basedOn;
  }
}

/**
 * WD-1750: 요소 수정 요청을 보낸다. 앞 저장이 나가 있는 사이 낸 저장은 앞 저장의 값을 기준값으로 실으므로, 앞 저장이
 * 실패하면 남이 바꾸지 않았는데도 409 가 온다. 그때는 앞 저장을 기다렸다가 서버에 실제로 있는 기준값으로 한 번만 다시 보낸다.
 * 앞 저장이 충돌이었으면 남이 정말 바꾼 것이라 그대로 알린다. 기준값이 없는 「덮어쓰기」의 409 도 그대로 알린다.
 * 기다리는 사이 입력을 되돌렸거나 더 새 다른 값이 저장됐으면(isObsolete, WD-1791) 버린 값이라 다시 보내지 않는다.
 */
async function sendEdit<R extends { expected?: object }, T>(
  cell: CellRequest,
  r: R,
  isObsolete: (cell: CellRequest) => boolean,
  call: (r: R) => Promise<T>,
): Promise<T> {
  try {
    return await call(r);
  } catch (error) {
    if (!isEditConflict(error) || !r.expected) throw error;
    const expected = await actualBaseline(cell);
    if (!expected || isObsolete(cell)) throw error;
    cell.expected = expected;
    return call({ ...r, expected });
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

/** WD-129: 한 온톨로지의 요소별 데이터셋 매핑 사용처 캐시 키(접두사는 useOntology 의 MAPPING_USAGE_QUERY_PREFIX) */
export const mappingUsageQueryKey = (ontologyId: number) => [MAPPING_USAGE_QUERY_PREFIX, ontologyId] as const;

/**
 * WD-129: 요소별 데이터셋 매핑 사용처. 삭제 확인 창이 확정 전에 "이 요소를 쓰는 데이터셋 매핑"을 보여 주고 확인을 막는다.
 * 응답이 요소 id 키라 리네임으로는 낡지 않는다. 받은 값 없이 조회가 실패했거나 조회 중이면 막지 않는다 — 최종 판정은 삭제 API 의 409 다.
 * 받아 둔 값이 있으면 다시 묻는 동안과 재조회 실패 뒤에도 그 값을 쓴다(창을 다시 열면 또 묻는다).
 * ontologyId 가 -1(미선택 자리값, OntologyPage)이면 묻지 않는다.
 */
export function useOntologyMappingUsage(ontologyId: number, options?: { staleTime?: number }) {
  return useQuery({
    queryKey: mappingUsageQueryKey(ontologyId),
    queryFn: () => ontologyElementApi.getMappingUsage(ontologyId).then((r) => r.data),
    enabled: ontologyId > 0,
    // 낡은 "사용 중" 은 사용자가 매핑에서 뺀 뒤에도 확인 버튼을 막아 되돌릴 길이 없으므로(서버 409 와 달리 화면이 스스로 풀지
    // 못한다), 확인 창이 열리는 순간에는 반드시 다시 묻는다. 기본 0 은 열 때 마운트되는 캔버스 확인 창의 몫이고, 늘 떠 있는
    // 인스펙터는 캐시를 쓰되 창을 열 때 다시 묻는다(useInspectorMappingUsage, WD-1741).
    staleTime: options?.staleTime ?? 0,
  });
}

/**
 * WD-1741: 인스펙터용 매핑 사용처 — 탭 왕복·타입 전환마다 같은 사용처를 다시 받지 않게 5분간 믿는다.
 * 대신 삭제 확인 창의 onOpenChange 에 refetchOnOpen 을 넘겨 열 때 다시 묻는다 — 다른 세션이 매핑에서 뺀 낡은 「사용 중」이
 * 스스로 풀리게(WD-129). 캐시와 재조회를 한 훅으로 묶어 한쪽만 쓰는 일을 막는다. 같은 세션의 매핑 편집은 무효화(useMapping)로 바로 반영된다.
 */
export function useInspectorMappingUsage(ontologyId: number) {
  const { data: mappingUsage, refetch } = useOntologyMappingUsage(ontologyId, { staleTime: 5 * 60 * 1000 });
  // memo 된 속성 행에 넘기므로 참조를 고정한다(WD-1355)
  const refetchOnOpen = useCallback(
    (open: boolean) => {
      if (open) void refetch();
    },
    [refetch],
  );
  return { mappingUsage, refetchOnOpen };
}

/**
 * 뮤테이션 응답 공통 처리.
 * ① updater로 캐시를 직접 갱신한다 — 매번 전체 재조회하면 자동 저장 특성상 타이핑 중
 *    화면이 자주 깜빡인다.
 * ② 응답 schemaVersion이 "직전 값 + 1"(내가 유발한 증가분)보다 크면 그 사이 남이 편집한
 *    것이므로 조용히 전체 재조회한다. 내 편집 자체는 이미 성공했으므로 에러를 띄우지 않는다.
 * ③ 응답이 캐시보다 낮은 버전이어도 다시 받는다(WD-1750) — 늦게 온 추가 응답은 그사이 지워진 요소를 되살릴 수 있다.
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
  // 응답은 더 새 응답보다 늦게 올 수 있어 버전은 낮추지 않는다(WD-1750)
  queryClient.setQueryData<OntologySchema>(queryKey, (old) =>
    old ? { ...updater(old), schemaVersion: Math.max(old.schemaVersion, schemaVersion) } : old,
  );
  if (schemaVersion > expected || schemaVersion < prev.schemaVersion || cancelsInflightFetch) {
    queryClient.invalidateQueries({ queryKey });
  }
}

/**
 * WD-1750: 요소 수정 응답을 캐시에 쓴다. 수정 응답은 요소 전체를 담아, 늦게 온 옛 응답을 그대로 쓰면 그 칸은 물론
 * 다른 칸의 새 값까지 되돌린다. 같은 칸의 나중 저장이 이미 끝났으면(isStale) 캐시를 그대로 두고 다시 받는다.
 * 응답 버전만 캐시보다 낮으면 이 요청(cell)이 바꾼 칸만 옮기고 다시 받는다 — 버전은 스키마 전체에 하나라 다른 요소의 새 응답이
 * 먼저 왔을 수 있고, 그때 캐시에는 이 변경이 없어 그대로 두면 입력이 앞 저장의 값으로 돌아간다.
 * 단, 캐시의 칸이 아직 이 요청의 기준값(expected)일 때만 옮긴다 — 다르면 재조회가 남의 더 새 값을 담아 온 것일 수 있어,
 * 덮으면 다시 받을 때까지 옛 값이 보인다. 기준값이 없는 요청도 가릴 수 없으니 재조회를 기다린다.
 * updater 는 응답의 요소를 take 로 캐시의 요소에 합쳐 쓴다.
 */
function commitEdit(
  queryClient: QueryClient,
  queryKey: readonly unknown[],
  schemaVersion: number,
  cell: CellRequest,
  updater: (schema: OntologySchema, take: <E extends object>(cached: E, response: E) => E) => OntologySchema,
  isStale: boolean,
) {
  if (isStale) {
    void queryClient.invalidateQueries({ queryKey });
    return;
  }
  const cachedVersion = queryClient.getQueryData<OntologySchema>(queryKey)?.schemaVersion ?? 0;
  const isOlder = schemaVersion < cachedVersion;
  const take = <E extends object>(cached: E, response: E): E => {
    if (!isOlder) return response;
    const expected = new Map<string, unknown>(Object.entries(cell.expected ?? {}));
    const next = { ...cached };
    for (const [name] of changesOf(cell)) {
      const field = name as keyof E;
      // 서버의 빈 값(단위 등)은 null 이지만 입력 칸의 기준값은 빈 문자열이다
      if ((cached[field] ?? '') === expected.get(name)) next[field] = response[field];
    }
    return next;
  };
  commitMutation(queryClient, queryKey, schemaVersion, (schema) => updater(schema, take));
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
  // WD-1734: 실패 장부(칸 키 → 그 칸의 실패). 겹친 요청 중 하나라도 실패하면 다른 요청이 성공해도 'error'를 유지해야 하고,
  // 「재시도」가 새 값을 옛 값으로 덮지 않아야 해서 실패를 칸마다 따로 기억한다. 충돌 칸은 unsavedPartsRef 가 맡는다.
  const failuresRef = useRef(new Map<string, FailedRequest>());
  // 지금 돌고 있는 「재시도」 묶음에서 차례를 기다리는 실패 — 묶음이 끝나기 전에 오류로 세거나 또 보내지 않는다.
  const queuedFailuresRef = useRef(new Set<FailedRequest>());
  // 사라진 대상의 칸 접두사 → 이 순번 전에 낸 요청은 뒤늦게 실패해도 알리지 않는다. 내가 지운 대상은 끝이 없고(id 는 다시 쓰이지 않는다),
  // 404 로 알게 된 대상은 그때까지만이다 — 일시적인 404 였다면 다시 받은 화면에서 새로 낸 저장의 실패는 알려야 한다.
  const deletedTargetsRef = useRef(new Map<string, number>());
  // 404·400 처럼 다시 보내도 같은 답인 실패는 'error'지만 재시도가 없다 — 즉 "saveState==='error' ⟺ 재시도 가능"은
  // **성립하지 않는다**(Task 4 리뷰 I-2). SaveStatusChip은 saveState만으로 재시도 버튼 노출 여부를 판단할 수 없고,
  // 장부는 ref라 값이 바뀌어도 리렌더를 유발하지 않으므로 렌더에 참여하는 state로 별도로 노출한다.
  const [canRetry, setCanRetry] = useState(false);
  // 「재시도」·「덮어쓰기」 묶음(runBatch)이 도는 수 — 캔버스 이름 입력이 그동안 잠긴다(WD-1734)
  const [resendCount, setResendCount] = useState(0);
  const [saveState, setSaveState] = useState<SaveState>('idle');
  // WD-1671: 열려 있는 편집 충돌 창 정보. 한 번에 하나만 둔다 — 같은 칸의 재시도나 다른 칸의 409 가 와도 창이 겹치지 않게 합친다.
  const [editConflict, setEditConflict] = useState<EditConflictInfo | null>(null);
  // WD-1720 리뷰 후속: 덮어쓰기 응답이 돌아온 때 창에 무엇이 열려 있는지(닫혔는지) 보려고 최신 값을 담아 둔다 —
  // overwriteConflict 는 누른 때의 editConflict 를 클로저로 들고 있어 그사이 닫힌 것을 모른다.
  // WD-1734: effect 로 따라가면 늦다 — 창이 열리자마자 다른 칸의 blur 가 저장을 내므로 상태와 같은 자리에서 바꾼다(updateEditConflict).
  const editConflictRef = useRef<EditConflictInfo | null>(null);
  // WD-1729: 「다시 불러오기」가 기다리는 사이 창이 닫혔는지 가른다. 창 정보 객체를 비교하지 않는 까닭은
  // 창이 열린 채 다른 칸의 409 가 합쳐지면 객체가 바뀌어, 닫지 않았는데 닫은 것으로 보이기 때문이다.
  const { capture: captureConflictClose } = useCloseGeneration(editConflict !== null);
  const isMounted = useIsMounted();
  const updateEditConflict = useCallback((next: (prev: EditConflictInfo | null) => EditConflictInfo | null) => {
    editConflictRef.current = next(editConflictRef.current);
    setEditConflict(editConflictRef.current);
  }, []);
  // runMutation 자기 자신을 재시도 클로저 안에서 이름으로 참조하면(recursion) lint가
  // "선언 전 접근"으로 막는다(react-hooks 플러그인이 TDZ를 정적으로 못 검증) — 매 렌더 최신
  // runMutation을 담아두는 ref로 우회한다. ref 갱신은 렌더마다 일어나는 대입일 뿐이라 안전하다.
  const runMutationRef = useRef<
    (<T>(
      fn: () => Promise<{ data: T }>,
      onSuccess: (data: T, isStale: boolean) => void,
      cell: CellRequest,
      feedback?: MutationFeedback,
      conflict?: EditConflictInfo,
      resend?: ResendOutcome,
    ) => Promise<T | undefined>) | null
  >(null);

  // WD-1720 리뷰 후속: 칸마다 사용자가 마지막으로 낸 저장 요청의 순번. 덮어쓰기 재전송은 새 요청이 아니라 세지 않는다.
  const requestSeqRef = useRef(0);
  const latestCellRef = useRef(new Map<string, CellRequest>());
  // WD-1750: 지금 나가 있는 요청들 — 끝나면 빼고 「재시도」로 다시 보내면 다시 든다. 칸의 마지막 요청이 먼저 끝나도
  // 앞 요청이 아직 나가 있을 수 있어, 새 저장이 기댄 요청(basedOn)은 마지막 요청이 아니라 여기서 찾는다
  const pendingCellsRef = useRef(new Set<CellRequest>());
  // WD-1750: 입력을 서버 값으로 되돌린 칸 → 나가 있던 요청이 그래도 성공하면 되돌린 값을 다시 저장하는 일. 새 저장을 내면 그 값이 마지막이라 지운다
  const restoreRef = useRef(new Map<string, (savedValue: string) => void>());
  // WD-1734: 입력 칸이 값을 들고 있는 칸(칸 키 → 그 값을 낸 요청)
  const heldRef = useRef(new Map<string, CellRequest>());
  // WD-1734: 칸별 마지막 저장 성공 기록 — 요청이 나간 뒤 같은 값이 저장됐으면 그 요청의 늦은 실패는 실패가 아니다.
  // 값만 비교하면 남이 바꾼 뒤 옛 값을 다시 넣은 실패를 숨기므로 성공한 순번(at)을 함께 둔다
  // sentAt 은 그 저장이 나간 순번이다(재시도는 다시 나간 때) — 응답이 뒤바뀌어 와도 어느 저장이 나중인지 가른다
  const savedRef = useRef(new Map<string, { value: string; at: number; sentAt: number; data: unknown }>());
  // WD-1734: 입력을 서버 값으로 되돌린 순번(칸 키별). 충돌 창의 「다시 불러오기」도 되돌리기다. 그 전에 낸 요청(재시도·덮어쓰기 재전송·앞선 저장)은 버린 것이다.
  // 칸 객체가 아니라 키로 적는다 — 충돌 창의 칸은 복사본이고, 초점 이동으로 또 나간 저장이 더 새 요청일 수 있다
  const revertedRef = useRef(new Map<string, number>());
  const isReverted = useCallback(
    (c: Pick<EditedCell, 'key' | 'seq'>) => (revertedRef.current.get(c.key) ?? 0) > c.seq,
    [],
  );
  // WD-1791: 이 요청보다 나중에 나간 다른 값이 이미 저장됐는가
  const isOutsaved = useCallback((cell: CellRequest) => {
    const saved = savedRef.current.get(cell.key);
    return saved !== undefined && saved.sentAt > cell.sentAt! && saved.value !== cell.value;
  }, []);
  // 낡은 화면을 최신으로 맞춘다 — 404(이미 지워진 요소)와 창 없이 끝낸 409(WD-1791)가 쓴다.
  // WD-1734: 「재시도」는 다른 온톨로지를 보는 중에도 올 수 있어 요청의 온톨로지로 무효화한다.
  // 목록 요약(타입 수·도메인 이름)도 다시 받는다 — 이미 지워진 타입을 지우려다 404 가 나면 응답으로 고칠 값이 없어 목록
  // entityCount 가 높게 남고(WD-1710 리뷰 후속), 남이 바꾼 도메인 이름은 선택기·관리 창이 목록에서 읽는다. 둘 다 드문 낡은 화면
  // 신호라 칸을 가리지 않고 요청 하나를 더 내는 편이 분기를 늘리는 것보다 단순하다
  const refetchOntology = useCallback(
    (id: number) => {
      queryClient.invalidateQueries({ queryKey: ['ontology', id] });
      queryClient.invalidateQueries({ queryKey: ['ontologies'] });
    },
    [queryClient],
  );
  // WD-1791: 이 요청보다 나중에 낸 다른 값이 아직 나가 있는가 — 마지막 요청만 보면 그것이 먼저 실패했을 때
  // 아직 나가 있는 가운데 요청을 놓친다
  const hasNewerPending = useCallback(
    (cell: CellRequest) =>
      [...pendingCellsRef.current].some((c) => c.key === cell.key && c.seq > cell.seq && c.value !== cell.value),
    [],
  );
  // WD-1791: 거짓 409 라도 다시 보내면 안 되는 옛 값인가 — 되돌렸거나 더 새 다른 값이 저장됐다
  const isObsolete = useCallback((cell: CellRequest) => isReverted(cell) || isOutsaved(cell), [isReverted, isOutsaved]);
  // WD-1734: 사라진 대상 아래로 나간 요청인가. 칸의 순번이 아니라 보낸 때(sentAt)로 가른다 — 덮어쓰기·재시도는 옛 칸으로 새로 보낸다
  const isDeletedTarget = useCallback(
    (cell: CellRequest, sentAt: number) =>
      [...deletedTargetsRef.current].some(([prefix, until]) => sentAt < until && cell.key.startsWith(prefix)),
    [],
  );
  // 입력 칸이 이 요청의 값을 더는 들고 있지 않다고 적는다 — 그사이 새 요청이 맡았으면 둔다
  const unhold = useCallback((cell: CellRequest) => {
    if (heldRef.current.get(cell.key) === cell) heldRef.current.delete(cell.key);
  }, []);
  // 거부된 칸의 고른 값을 되돌린다(onRejected). 그사이 새 요청이 맡은 칸은 두고, 더는 값을 들고 있지 않으니 표시도 지운다
  const rejectCell = useCallback((cell: CellRequest | undefined) => {
    if (!cell?.onRejected || latestCellRef.current.get(cell.key) !== cell) return;
    unhold(cell);
    cell.onRejected();
  }, [unhold]);
  // WD-1730: 성공으로 끝날 때 쓸 상태. 요청을 시작할 때마다 덮어써, 겹치면 가장 나중에 시작한 요청의 종류가 남는다.
  // WD-1734: 어느 칸이 정했는지도 적는다 — 그 대상이 삭제되면 「저장됨」이 아니라 「삭제됨」이다.
  const doneRef = useRef<{ state: DoneState; key: string }>({ state: 'saved', key: '' });
  // WD-1734: 추가·삭제의 요청 칸. 삭제는 대상마다 하나, 추가는 요청마다 따로 두되 새로 내면 같은 곳의 앞선 실패한 추가를 버린다
  // (고쳐 낸 것을 두고 옛 것까지 만들지 않게). 진행 중인 추가끼리는 서로 지우지 않는다.
  // WD-1750: parent 는 추가가 붙는 이미 있는 대상이다 — 그 추가가 404 면 부모가 지워진 것이라 부모 아래 칸을 거둔다
  const claimAction = useCallback(
    (target: string, name: 'add' | 'delete', parent?: string): CellRequest => {
      const owner = name === 'delete' ? target : parent;
      const seq = ++requestSeqRef.current;
      const prefix = cellPrefix(ontologyId, target) + (name === 'add' ? '+' : '#delete');
      const key = name === 'add' ? prefix + seq : prefix;
      // 재시도 묶음에 든(보내는 중이거나 차례를 기다리는) 추가도 한 번 실패한 추가라 함께 버린다.
      // 처음 보낸 추가끼리는 묶음에 없어 서로 지우지 않는다.
      if (name === 'add') {
        for (const { cell } of queuedFailuresRef.current) {
          if (cell.key.startsWith(prefix)) cell.superseded = true;
        }
      }
      for (const failedKey of failuresRef.current.keys()) {
        if (failedKey.startsWith(prefix)) failuresRef.current.delete(failedKey);
      }
      const cell: CellRequest = {
        ontologyId,
        seq,
        key,
        value: '',
        state: 'pending',
        kind: 'action',
        target: owner ? cellPrefix(ontologyId, owner) : undefined,
      };
      latestCellRef.current.set(key, cell);
      return cell;
    },
    [ontologyId],
  );
  // 같은 칸에 나간 더 새 요청(없으면 undefined).
  const newerRequest = useCallback((part: Pick<EditedCell, 'key' | 'seq'>) => {
    const latest = latestCellRef.current.get(part.key);
    return latest && latest.seq > part.seq ? latest : undefined;
  }, []);
  // 더 새 요청의 값이 다를 때만 옛 값이다. 충돌 창이 열리며 초점이 옮겨 가면 같은 값의 저장이 한 번 더 나가는데,
  // 그것까지 옛 값으로 보면 「내 변경으로 덮어쓰기」가 아무것도 보내지 않고 창만 닫는다.
  const isOutdated = useCallback(
    (part: EditedCell) => {
      const newer = newerRequest(part);
      return newer !== undefined && newer.value !== part.value;
    },
    [newerRequest],
  );
  // WD-1720 리뷰 후속: 아직 서버에 없는 충돌 칸들. 칩의 오류·재시도를 이 목록에서 매번 다시 계산하므로(refreshChip),
  // 나중에 저장되거나 새 요청에 밀려 빠진 칸의 오류가 칩에 남지 않고, 남은 칸의 오류를 다른 저장의 성공이 덮지도 않는다.
  const unsavedPartsRef = useRef(new Map<ConflictPart, UnsavedOwner>());
  // 이 칸의 상태를 더 새 요청이 맡았는가. 값이 다르면 옛 값이라 바로 넘어간다(settled). 같은 값이면 그 요청의 결과를 따른다 —
  // 진행 중이면 기다리고(pending), 다시 보내면 될 실패면 아무도 저장하지 못한 것이라 이 칸이 계속 맡는다(undefined).
  // WD-1734: 409 편집 충돌로 끝난 요청도 저장한 것이 없다 — 그 충돌 칸을 아직 들고 있고 이 칸이 나가 있지 않을 때만 넘겨받는다.
  const takenOver = useCallback(
    (part: ConflictPart): 'settled' | 'pending' | undefined => {
      if (isOutdated(part)) return 'settled';
      const newer = newerRequest(part);
      if (newer?.state === 'conflicted') {
        const tracked = [...unsavedPartsRef.current.keys()].some((p) => p.seq === newer.seq);
        return tracked && !part.busy() ? 'settled' : undefined;
      }
      return newer?.state === 'failedRetryable' ? undefined : newer?.state;
    },
    [isOutdated, newerRequest],
  );

  // 지금 돌고 있는 묶음(runBatch)이 다시 보내는 칸들 — 차례를 기다리거나 응답 전인 칸의 앞선 실패를 묶음이 끝나기 전에 오류로 보이지 않게.
  const queuedPartsRef = useRef(new Set<ConflictPart>());
  // 지금 보고 있는 온톨로지 — 칩과 「재시도」는 이 온톨로지의 실패만 본다. 앞 온톨로지의 다시 보내면 될 칸은
  // 장부에 남아 돌아오면 다시 보인다(WD-1734).
  const shownOntologyIdRef = useRef(ontologyId);
  // WD-1734: 온톨로지를 바꿔 버린 칸 — 돌고 있던 덮어쓰기 묶음은 돌아온 뒤에도 보내지 않는다
  const droppedPartsRef = useRef(new WeakSet<ConflictPart>());
  // WD-1734: 지금 보는 온톨로지의 것인가
  const isShown = useCallback((c: Pick<EditedCell, 'ontologyId'>) => c.ontologyId === shownOntologyIdRef.current, []);
  // WD-1734: 같은 값을 보내며 나가 있는 덮어쓰기 — 되돌리기·다시 불러오기로 버린 것은 실패해도 아무도 맡지 않으니 뺀다
  const flyingOverwrite = useCallback(
    (c: EditedCell) => [...queuedPartsRef.current].find((p) => p.busy() && !isReverted(p) && isSameEdit(p, c)),
    [isReverted],
  );
  // 칩 상태를 다시 정한다. settledState 는 진행 중인 요청도 실패도 없을 때 보일 상태다.
  const refreshChip = useCallback(
    (settledState: SaveState = 'saved') => {
      let hasUnsaved = false;
      let hasHandedOff = false;
      for (const [part, owner] of unsavedPartsRef.current) {
        const result = part.result();
        const takenOverState = takenOver(part);
        // 저장됐거나, 끝난 실패(장부가 맡는다)거나, 새 요청이 맡았으면 뺀다
        if (result === 'saved' || result === 'failedFinal' || takenOverState === 'settled') {
          unsavedPartsRef.current.delete(part);
          continue;
        }
        // WD-1734: 다른 온톨로지의 칸은 지우지 않고 세지만 않는다 — 돌아오면 다시 보인다
        if (!isShown(part)) continue;
        // 묶음이 다시 보내는 중이거나 같은 값의 새 요청이 진행 중이면 그 결과를 기다린다
        if (queuedPartsRef.current.has(part) || takenOverState === 'pending') continue;
        hasUnsaved = true;
        if (owner === 'handedOff') hasHandedOff = true;
      }
      // 「재시도」 묶음이 차례를 기다리게 한 실패는 그 결과를 기다린다(queuedPartsRef 와 같다)
      const failures = [...failuresRef.current.values()].filter(
        (f) => isShown(f.cell) && !queuedFailuresRef.current.has(f),
      );
      setCanRetry(failures.some((f) => f.run) || hasHandedOff);
      if (failures.length > 0 || hasUnsaved) setSaveState('error');
      else setSaveState(pendingRef.current > 0 ? 'saving' : settledState);
    },
    [isShown, takenOver],
  );

  // WD-1734: 칸을 되돌린다 — at 까지 낸 요청은 버린 것이라 실패·충돌을 거두고, 나가 있는 것이 실패해도 적지 않는다(isReverted).
  // 이미 더 늦게 되돌린 기록은 앞당기지 않는다. 거둔 것이 있으면 true.
  const revertCell = useCallback(
    (key: string, at: number): boolean => {
      revertedRef.current.set(key, Math.max(revertedRef.current.get(key) ?? 0, at));
      let removed = false;
      const failed = failuresRef.current.get(key);
      if (failed && isReverted(failed.cell)) removed = failuresRef.current.delete(key);
      for (const part of unsavedPartsRef.current.keys()) {
        if (part.key === key && isReverted(part)) removed = unsavedPartsRef.current.delete(part);
      }
      return removed;
    },
    [isReverted],
  );
  const claimCell = useCallback(
    (target: string, req: { expected?: object }, opts?: UpdateOptions): CellRequest => {
      const cell: CellRequest = {
        ontologyId,
        seq: ++requestSeqRef.current,
        state: 'pending',
        kind: 'edit',
        target: cellPrefix(ontologyId, target),
        onSaved: opts?.onSaved,
        onRejected: opts?.onRejected,
        ...editedCellOf(ontologyId, target, req),
        expected: req.expected,
      };
      // WD-1750: 기준값이 같은 칸의 나가 있는 저장의 값이면 그중 가장 나중 요청을 적어 둔다(sendEdit)
      // 가장 나중 요청의 값이 기준값과 다르면 따로 적는다(overtakenBy) — 앞의 요청이면 그 뒤 요청의 값이 기준값이라 볼 것이 없다
      if (req.expected) {
        const expectedValue = editedCellOf(ontologyId, target, req.expected).value;
        const sent = [...pendingCellsRef.current].filter((c) => c.key === cell.key).sort((a, b) => b.seq - a.seq);
        cell.basedOn = sent.find((c) => c.value === expectedValue);
        if (sent[0] !== cell.basedOn && sent[0].value !== cell.value) cell.overtakenBy = sent[0];
      }
      latestCellRef.current.set(cell.key, cell);
      restoreRef.current.delete(cell.key);
      // WD-1734: 이제 칸의 상태는 새 요청이 맡는다 — 옛 실패를 남기면 「재시도」가 새 값을 옛 값으로 되돌린다
      failuresRef.current.delete(cell.key);
      if (!opts?.onClaim) {
        heldRef.current.delete(cell.key);
        return cell;
      }
      heldRef.current.set(cell.key, cell);
      opts.onClaim((why, restore) => {
        // 그사이 새 요청이 맡은 칸은 건드리지 않는다. 표시(heldRef)가 아니라 마지막 요청으로 가른다 —
        // 칸이 사라져 표시를 지운 뒤에도 남은 디바운스가 되돌리기를 알릴 수 있다
        unhold(cell);
        if (why === 'unmounted' || latestCellRef.current.get(cell.key) !== cell) return;
        // WD-1750: 아직 성패를 모르는 요청이라 지금 보내면 기준값을 정할 수 없다 — 성공했을 때 runMutation 이 부른다
        // 마지막 요청이 먼저 실패했어도 앞 저장이 아직 나가 있을 수 있어, 요청이 아니라 칸에 적는다
        if (restore) restoreRef.current.set(cell.key, restore);
        // 버린 값이 「재시도」로 나가지 않게 — 나가 있는 요청이 실패해도 적지 않고(isReverted), 덮어쓰는 중인 칸도
        // 빼서 칩 「재시도」로 넘기지 않는다
        // 거둔 것이 없으면(저장된 칸을 그냥 지나감) 칩은 그대로 둔다
        if (revertCell(cell.key, ++requestSeqRef.current)) refreshChip('idle');
      });
      return cell;
    },
    [ontologyId, refreshChip, revertCell, unhold],
  );

  // 사라진 대상(칸 접두사) 아래의 실패·충돌 칸을 버린다 — 남기면 칩 「재시도」가 404 만 받는다. until 은 deletedTargetsRef 를 보라.
  // WD-1750: 거둔 칸의 고른 값은 되돌린다(rejectCell) — 「재시도」도 충돌 창도 사라져 선택 상자가 다시 보낼 길이 없다.
  // except 는 404 를 받은 요청 자신이다 — 호출부가 따로 되돌리므로 두 번 부르지 않는다.
  const discardTarget = useCallback((prefix: string, until: number, except?: CellRequest) => {
    // 두 장부를 모두 거둔 뒤 한꺼번에 되돌린다 — 충돌과 실패에 함께 든 칸도 한 번만 되돌리게 모은다
    const rejected = new Set<CellRequest>();
    for (const part of unsavedPartsRef.current.keys()) {
      if (!part.key.startsWith(prefix)) continue;
      unsavedPartsRef.current.delete(part);
      // 충돌 칸은 요청의 복사본이라, 그 칸의 마지막 요청이 같은 순번일 때만 그 요청으로 되돌린다
      const latest = latestCellRef.current.get(part.key);
      if (latest?.seq === part.seq) rejected.add(latest);
    }
    // WD-1734: 장부도 비우고, 뒤늦게 올 실패도 넘기도록 접두사를 적어 둔다
    for (const [key, { cell }] of failuresRef.current) {
      if (!key.startsWith(prefix)) continue;
      failuresRef.current.delete(key);
      rejected.add(cell);
    }
    deletedTargetsRef.current.set(prefix, Math.max(until, deletedTargetsRef.current.get(prefix) ?? 0));
    if (except) rejected.delete(except);
    rejected.forEach(rejectCell);
  }, [rejectCell]);
  // WD-1720 리뷰 후속: 내가 삭제한 요소의 칸을 버린다 — 남기면 삭제가 성공했는데도 칩이 「저장 실패」다.
  const discardDeleted = useCallback(
    (target: string) => {
      const prefix = cellPrefix(ontologyId, target);
      discardTarget(prefix, Infinity);
      // 지운 대상의 저장이 완료 상태를 정해 둔 채면 「삭제됨」으로 바꾼다. 다른 칸이 정한 것은 둔다
      if (doneRef.current.key.startsWith(prefix)) doneRef.current.state = 'deleted';
    },
    [discardTarget, ontologyId],
  );

  // 진행 중인 요청도, 다시 보낼 실패도 없으면 남은 오류 표시(까닭은 토스트가 이미 알림)를 거둔다 — 화면을 새로 맞춘 때(다시 불러오기)에 쓴다.
  const clearSettledError = useCallback(() => {
    // 재시도가 남아 있으면 그대로 둔다(칩은 어차피 오류다). 남은 것이 끝난 실패뿐일 때 거둔다 —
    // WD-1734: 입력 칸이 아직 값을 들고 있는 실패는 남긴다
    // WD-1734: 다른 온톨로지에 남겨 둔 실패는 이 화면의 재시도가 아니다
    const hasRun = [...failuresRef.current.values()].some((f) => f.run && isShown(f.cell));
    if (pendingRef.current > 0 || hasRun) return;
    for (const [key, failed] of failuresRef.current) {
      if (isTransient(failed, heldRef.current)) failuresRef.current.delete(key);
    }
  }, [isShown]);

  // WD-1734: 온톨로지를 바꾸면 앞 온톨로지에서는 다시 보내면 될 칸 실패와 진행 중인 덮어쓰기만 남긴다(돌아오면 다시 보인다).
  // 끝난 실패·동작·고르지 않은 충돌은 버린다. 장부가 비어 있었으면 칩은 건드리지 않는다 — 앞 화면에서 끝나지 않은
  // 자동 저장의 상태는 그대로 보여야 한다.
  useEffect(() => {
    if (shownOntologyIdRef.current === ontologyId) return;
    shownOntologyIdRef.current = ontologyId;
    const hadEntries = failuresRef.current.size > 0 || unsavedPartsRef.current.size > 0;
    // WD-1723 리뷰 후속: 앞 온톨로지의 충돌 창은 닫는다 — 삭제돼 화면이 바뀐 뒤 「덮어쓰기」가 없는 온톨로지로 나가지 않게.
    // 창의 칸과, 창은 닫혔지만 덮어쓰기 묶음이 차례로 보내는 중인 칸을 함께 본다.
    const parts = new Set(editConflictRef.current?.parts);
    for (const [part, owner] of unsavedPartsRef.current) {
      if (owner === 'overwriting') parts.add(part);
    }
    let unsent = false;
    let sent = false;
    for (const part of parts) {
      if (part.ontologyId === ontologyId) continue;
      if (part.busy() || part.result() !== 'none') {
        sent = true;
        // 창이 열린 채 다시 보내면 될 실패로 끝나 있던 칸은 「계속 편집」으로 닫은 것처럼 칩 「재시도」로 넘긴다
        if (!part.busy() && part.result() === 'failedRetryable' && unsavedPartsRef.current.has(part)) {
          unsavedPartsRef.current.set(part, 'handedOff');
        }
        continue;
      }
      // WD-1734: 같은 값의 덮어쓰기가 나가 있으면 이 중복 충돌은 「저장하지 않은 변경」이 아니다
      const flying = flyingOverwrite(part);
      // 이 칸을 버리면 나가 있는 덮어쓰기가 다시 칸을 맡는다 — 창의 「덮어쓰기」가 장부에서 뺐어도 실패하면 재시도할 수 있게
      if (flying && !unsavedPartsRef.current.has(flying)) unsavedPartsRef.current.set(flying, 'handedOff');
      // 같은 칸에 더 새 요청이 있으면 그 요청이 맡으므로 「저장하지 않았다」고 알리지 않는다
      if (unsavedPartsRef.current.delete(part) && !flying && !newerRequest(part)) unsent = true;
      droppedPartsRef.current.add(part);
    }
    // WD-1734: 중복 409 에 밀려 장부에서 이미 빠진 칸도 묶음에서 차례를 기다린다 — 돌아온 뒤에 보내지 않게 함께 버린다
    for (const part of queuedPartsRef.current) {
      if (part.ontologyId === ontologyId || part.busy()) continue;
      const result = part.result();
      if (result === 'none' || (result === 'failedRetryable' && !unsavedPartsRef.current.has(part))) {
        droppedPartsRef.current.add(part);
      }
    }
    // 「계속 편집」으로 닫아 둔 충돌은 조용히 버린다
    for (const [part, owner] of unsavedPartsRef.current) {
      if (owner === 'conflict' && part.ontologyId !== ontologyId) unsavedPartsRef.current.delete(part);
    }
    for (const [key, { cell, run }] of failuresRef.current) {
      if (cell.ontologyId !== ontologyId && !(cell.kind === 'edit' && run)) failuresRef.current.delete(key);
    }
    // 아직 보내지 않은 칸이 있을 때만 알린다 — 나간 요청은 성공하면 저장된 것이고 실패하면 토스트가 뜬다
    if (unsent) toast.error(sent ? PARTLY_DROPPED_CONFLICT_MESSAGE : DROPPED_CONFLICT_MESSAGE);
    updateEditConflict(() => null);
    if (hadEntries) refreshChip('idle');
  }, [ontologyId, flyingOverwrite, newerRequest, refreshChip, updateEditConflict]);

  // 앞선 실패 표시를 지운다 — 진행 중인 요청이 없을 때 새 저장·재시도가 시작되면 부른다.
  // WD-1734: 다시 보내면 될 칸 실패는 다른 칸의 새 저장이 시작돼도 남긴다(isTransient). keep 은 「재시도」가 지금 보낼 실패를 지키는 데 쓴다.
  const resetErrors = useCallback((keep?: (f: FailedRequest) => boolean) => {
    for (const [key, failed] of failuresRef.current) {
      if (isTransient(failed, heldRef.current) && !keep?.(failed)) failuresRef.current.delete(key);
    }
    // 고르지 않고 닫은 충돌(「계속 편집」)의 오류 표시도 다른 실패와 같이 새 저장이 시작되면 거둔다 —
    // WD-1734: 창이 아직 열려 있거나 입력 칸이 값을 들고 있는 칸은 남긴다
    const open = editConflictRef.current?.parts ?? [];
    for (const [part, owner] of unsavedPartsRef.current) {
      if (owner === 'conflict' && !open.includes(part) && !heldRef.current.has(part.key)) unsavedPartsRef.current.delete(part);
    }
    setCanRetry(false);
  }, []);
  const begin = useCallback((doneState: DoneState, cell: CellRequest, sentAt: number) => {
    // WD-1734: 지운 대상에 나가는 요청(열려 있던 충돌 창의 덮어쓰기)은 아무것도 저장하지 못하니 완료 상태를 바꾸지 않는다
    if (!isDeletedTarget(cell, sentAt)) doneRef.current = { state: doneState, key: cell.key };
    if (pendingRef.current === 0) resetErrors();
    pendingRef.current += 1;
    setSaveState('saving');
  }, [isDeletedTarget, resetErrors]);

  // 실패는 장부(failuresRef)에 먼저 적고 finish 를 부른다 — refreshChip 이 장부를 읽어 즉시 'error'로 표시한다.
  // 아직 다른 요청이 진행 중이어도 사용자에게 실패를 숨기지 않는다 — 자동 저장은 침묵하는 실패가 가장 위험하다.
  // cleanState: 실패가 하나도 없을 때의 상태 — 없으면 doneRef(저장됨·삭제됨), 저장하지 않고 버린 요청은 'idle' 을 준다.
  // 마지막으로 끝난 요청의 값을 lastCleanStateRef 에 남겨, 그 요청을 감싼 묶음(runBatch)이 끝날 때도 같은 상태를 보인다.
  const lastCleanStateRef = useRef<SaveState>('saved');
  const finish = useCallback((cleanState: SaveState = doneRef.current.state) => {
    pendingRef.current = Math.max(0, pendingRef.current - 1);
    lastCleanStateRef.current = cleanState;
    refreshChip(cleanState);
  }, [refreshChip]);

  // WD-1720 리뷰 후속: 여러 칸을 차례로 다시 보내는 묶음을 요청 하나처럼 센다 — 칸 사이에 진행 중 요청이 0 이 되면
  // 다음 칸의 begin() 이 앞 칸의 실패·재시도를 지워, 일부만 저장됐는데 「저장됨」이 된다.
  // 묶음 자체는 앞선 실패를 지우지 않는다 — 덮어쓰기는 다른 칸(또는 같은 칸의 새 값)의 실패를 대신 저장해 주지 않는다.
  const runBatch = useCallback(
    async (parts: readonly ConflictPart[], send: () => Promise<void>, failures: readonly FailedRequest[] = []) => {
      pendingRef.current += 1;
      setResendCount((n) => n + 1);
      setSaveState('saving');
      lastCleanStateRef.current = 'saved';
      parts.forEach((part) => queuedPartsRef.current.add(part));
      failures.forEach((failed) => queuedFailuresRef.current.add(failed));
      try {
        await send();
      } finally {
        setResendCount((n) => n - 1);
        parts.forEach((part) => queuedPartsRef.current.delete(part));
        failures.forEach((failed) => queuedFailuresRef.current.delete(failed));
        // 묶음 안의 요청이 저장하지 않고 버려졌거나(WD-1723 앞 온톨로지의 늦은 409) 삭제였으면(WD-1730) 「저장됨」으로 덮지 않는다
        finish(lastCleanStateRef.current);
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
      onSuccess: (data: T, isStale: boolean) => void,
      cell: CellRequest,
      feedback?: MutationFeedback,
      conflict?: EditConflictInfo,
      resend?: ResendOutcome,
    ): Promise<T | undefined> => {
      const sentAt = ++requestSeqRef.current;
      cell.sentAt = sentAt;
      begin(feedback?.doneState ?? 'saved', cell, sentAt);
      try {
        pendingCellsRef.current.add(cell);
        const { data } = await trackCell(cell, fn).finally(() => pendingCellsRef.current.delete(cell));
        // WD-1734: 이 요청보다 나중에 나간 다른 값이 이미 저장됐으면 늦게 온 옛 성공이다 — 지금 서버 값이라고 볼 수 없으니 그 뒤에 난 같은 값의
        // 실패·충돌을 끝난 것으로 치지 않는다. WD-1750: 캐시에도 쓰지 않도록 onSuccess 앞에서 가려 넘긴다
        const isStale = isOutsaved(cell);
        // WD-1750: 입력을 되돌린 사이의 요청(「재시도」·앞선 저장)이 성공했다 — 서버에는 버린 값이 있으니 되돌린 값을 이어 저장한다.
        // 캐시 갱신(onSuccess)보다 앞에 둔 것은 방어적이다 — 둘은 같은 틱이라 지금은 순서에 따른 차이가 없지만,
        // 입력 칸의 저장 중 표시를 버린 값이 캐시에 들어오기 전에 올려 둔다.
        const restore = restoreRef.current.get(cell.key);
        if (!isStale && restore) {
          restoreRef.current.delete(cell.key);
          // 다시 저장할 기준값은 방금 성공한 이 요청의 값이다. 입력 칸의 요청은 칸 하나에 입력값을 그대로 싣는다
          const [[, savedValue]] = changesOf(cell);
          restore(savedValue as string);
        }
        onSuccess(data, isStale);
        feedback?.onSucceeded?.();
        resend?.settle('saved');
        if (!isStale) {
          savedRef.current.set(cell.key, { value: cell.value, at: ++requestSeqRef.current, sentAt, data });
          // WD-1734: 같은 값이 저장됐으면 그 실패는 끝났다. 더 새 다른 값의 실패는 남긴다
          if (failuresRef.current.get(cell.key)?.cell.value === cell.value) failuresRef.current.delete(cell.key);
          cell.onSaved?.();
          // WD-1734: 같은 값의 충돌 칸도 끝났다 — 창에서도 빼고, 남은 칸이 없으면 닫는다. 나가 있는 칸은 자기 응답이 정한다
          const isDone = (part: ConflictPart) => !part.busy() && isSameEdit(part, cell);
          for (const part of unsavedPartsRef.current.keys()) {
            if (isDone(part)) unsavedPartsRef.current.delete(part);
          }
          updateEditConflict((cur) => {
            if (!cur?.parts.some(isDone)) return cur;
            const rest = cur.parts.filter((part) => !isDone(part));
            return rest.length > 0 ? { ...cur, parts: rest } : null;
          });
        }
        finish();
        return data;
      } catch (error) {
        // WD-1734: 지금 보는 온톨로지의 요청이 아니면 늦은 실패가 이 화면의 칩을 「저장됨」·오류로 만들지 않는다
        const elsewhere = !isShown(cell);
        // WD-1734: 그사이 삭제에 성공한 대상의 실패는 알릴 것도 다시 보낼 것도 없다
        if (isDeletedTarget(cell, sentAt)) {
          // WD-1750: 「재시도」 없이 버리는 고른 값이라 되돌린다
          rejectCell(cell);
          resend?.settle('failedFinal');
          finish(elsewhere ? 'idle' : undefined);
          return undefined;
        }
        // WD-1734: 이 요청이 나간 뒤 같은 값이 저장됐으면(덮어쓰기 등) 실패가 아니다. 그 응답을 돌려줘야
        // 입력 칸이 낡은 기준값으로 되돌아가 거짓 409 를 내지 않는다
        const saved = savedRef.current.get(cell.key);
        if (saved && saved.value === cell.value && saved.at > cell.seq) {
          cell.state = 'settled';
          resend?.settle('saved');
          finish();
          return saved.data as T;
        }
        // WD-1791: 더 새 다른 값이 저장됐거나 나가 있으면 옛 저장의 409 는 조용히 끝낸다. 새 요청이 이 요청의 done 을
        // 기다릴 수 있어 그 결과를 여기서 기다리지 않는다(교착). 남이 정말 바꿨으면 새 요청의 409 가 창을 연다(새 요청이 503 이면 「재시도」의,
        // 400·404 면 다음 저장의 409 가 연다)
        const isConflict = conflict !== undefined && isEditConflict(error);
        // WD-1791: 창을 열지 않고 끝내는 충돌은 최신 서버 값을 다시 받는다 — 남이 바꾼 값을 모른 채 되돌린 옛 값이 「편집 없음」으로
        // 입력에 남지 않게. 내 새 값이 이미 저장됐으면(outsaved) 받을 것이 없다
        const outsaved = isOutsaved(cell);
        if (isConflict && (outsaved || hasNewerPending(cell))) {
          if (!outsaved) refetchOntology(cell.ontologyId);
          finish(elsewhere ? 'idle' : undefined);
          return undefined;
        }
        // WD-1734: 입력을 서버 값으로 되돌리기 전에 낸 요청(재시도·덮어쓰기 재전송 포함)의 실패는 알릴 것이 없고(충돌 창도 열지 않는다), 저장한 것도 없으니
        // 「저장됨」이 아니다. 404 만은 화면을 새로 받아야 하므로 아래로 흘려보낸다
        const discarded = isReverted(cell);
        if (discarded && !isNotFoundError(error)) {
          if (isConflict) refetchOntology(cell.ontologyId);
          resend?.settle('failedFinal');
          finish('idle');
          return undefined;
        }
        // WD-1720: 덮어쓰기 재전송의 실패 종류 — 아래 마지막 else(그 밖의 실패)에서만 다시 보낼 만한지 가린다
        let failure: 'failedFinal' | 'failedRetryable' = 'failedFinal';
        // WD-1734: 실패를 장부에 적는다. 같은 칸에 더 새 요청이 있으면 그 요청이 맡으므로 적지 않는다 — 예외로 덮어쓰기의
        // 끝난 실패는, 더 새 요청이 같은 값(초점 이동으로 또 나간 저장)이고 진행 중이 아니면 적는다.
        const record = (run?: () => Promise<unknown>) => {
          if (cell.superseded || discarded) return;
          // WD-1734: 앞 온톨로지의 실패는 돌아와 다시 보낼 칸만 적는다 — 끝난 실패·동작은 전환 때 버리는 것과 같다
          if (elsewhere && !(cell.kind === 'edit' && run)) return;
          const latest = latestCellRef.current.get(cell.key);
          if (latest && latest.seq > cell.seq) {
            if (!resend || latest.value !== cell.value || latest.state === 'pending') return;
          }
          failuresRef.current.set(cell.key, { cell, run });
        };
        // WD-1734: 앞 온톨로지의 폼은 화면에서 사라졌으므로 인라인 대신 토스트로 알린다
        const onFailed = elsewhere ? undefined : feedback?.onFailed;
        if (isConflict) {
          // WD-1723 리뷰 후속: 이미 다른 온톨로지를 보고 있으면(칩 「재시도」 포함) 앞 온톨로지의 충돌로 창을 열지 않고 알리기만 한다.
          // 지금 화면의 저장 실패가 아니므로 칩에는 오류를 남기지 않는다.
          if (elsewhere) {
            // WD-1734: 같은 값의 덮어쓰기가 나가 있으면 「저장하지 않았습니다」가 아니다(버린 덮어쓰기는 뺀다)
            if (!flyingOverwrite(cell)) toast.error(DROPPED_CONFLICT_MESSAGE);
            resend?.settle('failedFinal');
            finish('idle');
            return undefined;
          }
          // WD-1671: 다른 사용자·탭이 같은 칸을 먼저 저장했다. 토스트 대신 공용 충돌 창을 띄운다.
          // 같은 기준값으로 다시 보내면 같은 409 라 재시도 어포던스는 주지 않는다(창에서 고르게 한다).
          // 이미 창이 열려 있으면 새 충돌을 버리지 않고 합친다 — 다시 불러오기·덮어쓰기가 그 칸도 함께 처리하게.
          // 라벨이 서로 다르면(타입·속성 등) 한 쪽 이름만 말하면 사용자에게 틀린 대상을 알리게 되므로 중립 라벨 「항목」을 쓴다
          // (창 문구 「다른 사용자가 이 <대상>을(를) 먼저 수정했습니다」 에 그대로 들어가도 자연스럽다).
          conflict.parts.forEach((part) => unsavedPartsRef.current.set(part, 'conflict'));
          updateEditConflict((prev) => {
            if (!prev) return conflict;
            // WD-1720: 칸들을 이어 붙인다(같은 칸은 새 것만) — 칸마다 끝났는지는 각 칸(editConflictFor)이 기억해, 다시 덮어쓸 때 남은 칸만 나간다.
            return {
              label: prev.label === conflict.label ? prev.label : '항목',
              parts: mergeConflictParts(prev.parts, conflict.parts),
            };
          });
        } else if (isNotFoundError(error)) {
          const message = '이미 삭제된 요소입니다 — 최신 상태로 새로고침했습니다.';
          if (onFailed) onFailed(message);
          else toast.error(message);
          refetchOntology(cell.ontologyId);
          // WD-1734: 404·매핑 409 는 입력 칸이 값을 들고 있어도 다음 저장이 거두는 실패다
          unhold(cell);
          // 대상이 사라졌으니 그 아래 다른 칸의 실패도 버린다
          if (cell.target) discardTarget(cell.target, ++requestSeqRef.current, cell);
          record();
          rejectCell(cell);
        } else if (isMappingInUseError(error)) {
          // WD-129: 데이터셋 매핑이 쓰는 요소의 삭제 거부(409). 서버 문구(어느 데이터셋인지)를 그대로 보이고, 매핑에서 빼기
          // 전에는 다시 해도 같은 409 라 재시도를 주지 않는다(404 와 같은 이유). 확인 창이 낡은 사용처로 열렸던 것이므로
          // 사용처를 다시 받아 다음 확인 창부터 미리 막는다.
          handleApiError(error, '매핑에서 사용 중이라 삭제할 수 없습니다.');
          queryClient.invalidateQueries({ queryKey: mappingUsageQueryKey(cell.ontologyId) });
          unhold(cell);
          record();
        } else if (isMappingTypeConflictError(error)) {
          // WD-185: 매핑이 연결한 컬럼과 맞지 않는 자료형으로의 변경 거부(409). 서버 문구(어느 데이터셋의 어느 컬럼인지)를 그대로
          // 보이고, 매핑에서 연결을 바꾸기 전엔 다시 해도 같은 409 라 재시도를 주지 않는다. 자료형 선택 칸은 고른 값을 들고 있으므로
          // 서버에 있는 원래 값으로 되돌린다(rejectCell).
          handleApiError(error, '매핑에 연결된 컬럼과 맞지 않아 자료형을 바꿀 수 없습니다.');
          unhold(cell);
          record();
          rejectCell(cell);
        } else {
          // 인라인 경로만 사유를 한 번 계산해 쓴다 — 토스트 경로는 handleApiError 가 내부에서 같은
          // extractApiError 로 문구를 뽑으므로 둘의 문구는 어긋나지 않는다(WD-1693).
          if (onFailed) onFailed(extractApiError(error, '저장에 실패했습니다.'));
          else handleApiError(error, '저장에 실패했습니다.');
          const resendable = isRetryableResendError(error);
          if (resend && resendable) {
            // WD-1720: 충돌 창 덮어쓰기 재전송이면 칩 재시도 대신 창이 다시 보내게 알린다(ResendOutcome 주석).
            // 다시 보내면 될 실패만 남긴다 — 400·403 등은 끝난 것으로 보고 창을 닫게(isRetryableResendError)
            failure = 'failedRetryable';
          } else {
            // 동작(추가·삭제)은 400 에도 다시 보내기를 주고(WD-1693), 칸은 다시 보내면 될 실패에만 준다
            const retryable = cell.kind === 'action' || resendable;
            record(retryable ? async () => runMutationRef.current?.(fn, onSuccess, cell, feedback, conflict) : undefined);
            if (!retryable) rejectCell(cell);
          }
        }
        resend?.settle(failure);
        finish(discarded || elsewhere ? 'idle' : undefined);
        return undefined;
      }
    },
    [begin, discardTarget, finish, flyingOverwrite, hasNewerPending, isDeletedTarget, isOutsaved, isReverted, isShown, queryClient, refetchOntology, rejectCell, unhold, updateEditConflict],
  );
  // 렌더 중 ref를 직접 대입하면 안 되므로(react-hooks 규칙) 커밋 이후 effect에서 동기화한다 —
  // runMutation은 통상 안정적이라 재시도 시점에는 이미 최신 값으로 갱신돼 있다.
  useEffect(() => {
    runMutationRef.current = runMutation;
  }, [runMutation]);

  // 실패한 요청 재시도. canRetry===true일 때만 의미 있게 동작한다(위 canRetry 주석 참고 —
  // saveState==='error'만으로는 404 실패와 구분할 수 없다). 참조 identity를 안정적으로 유지해
  // (deps 는 모두 고정된 콜백) SaveStatusChip에 prop으로 내려가도 불필요한 재생성이 없다.
  // WD-1720 리뷰 후속: 창이 닫힌 뒤 넘겨받은 덮어쓰기 실패 칸도 함께 다시 보낸다(결과는 refreshChip 이 칩에 반영한다).
  // WD-1734: 장부의 실패와 넘겨받은 칸을 모두 요청 순서대로 하나씩 보낸다(overwriteParts 와 같은 이유) —
  // 한꺼번에 보내면 응답 순서가 뒤바뀌어 화면에 옛 값이 남을 수 있다.
  const retry = useCallback(async () => {
    // WD-1734: 지금 보는 온톨로지의 것만 보낸다
    const failures = [...failuresRef.current.values()].filter(
      (f) => f.run && isShown(f.cell) && !queuedFailuresRef.current.has(f),
    );
    const parts = [...unsavedPartsRef.current]
      .filter(([part, owner]) => owner === 'handedOff' && isShown(part) && !queuedPartsRef.current.has(part))
      .map(([part]) => part);
    if (failures.length === 0 && parts.length === 0) return;
    if (pendingRef.current === 0) resetErrors((f) => f.run !== undefined);
    // WD-1734: 기다리는 사이 온톨로지를 바꿨거나 입력을 되돌려 버린 것은 보내지 않는다 — 저장한 것이 없으니
    // 「저장됨」도 아니다. 장부에 남은 것은 돌아오면 다시 보낼 수 있다
    const skipDiscarded = (c: EditedCell) => {
      if (isShown(c) && !isReverted(c)) return false;
      lastCleanStateRef.current = 'idle';
      return true;
    };
    const jobs = [
      ...failures.map((failed) => ({
        seq: failed.cell.seq,
        send: async () => {
          if (skipDiscarded(failed.cell)) return;
          // 기다리는 사이 새 요청·삭제가 거둔 실패는 보내지 않는다
          if (failuresRef.current.get(failed.cell.key) !== failed) return;
          // 넘겨받은 칸과 같은 값이면 덮어쓰기만 보낸다 — 기준값이 실린 쪽을 다시 보내면 이미 고른 충돌을 또 묻는다.
          // 실패는 남겨 둔다: 덮어쓰기가 저장되면 runMutation 이 거두고, 보내지 못하면 사라지지 않아야 한다
          if (parts.some((part) => isSameEdit(part, failed.cell))) return;
          // 꺼내서 보낸다 — 또 실패하면 runMutation 이 다시 적는다
          failuresRef.current.delete(failed.cell.key);
          await failed.run?.();
        },
      })),
      ...parts.map((part) => ({
        seq: part.seq,
        send: async () => {
          if (skipDiscarded(part)) return;
          // 기다리는 사이 삭제로 빠졌거나 새 요청이 맡은 칸은 보내지 않는다
          if (unsavedPartsRef.current.has(part) && takenOver(part) === undefined) await part.overwrite();
        },
      })),
    ].sort((a, b) => a.seq - b.seq);
    await runBatch(
      parts,
      async () => {
        for (const job of jobs) await job.send();
      },
      failures,
    );
  }, [isReverted, isShown, resetErrors, runBatch, takenOver]);

  const patchDomain = useCallback(
    (req: PatchOntologyRequest, opts?: UpdateOptions) => {
      // WD-1716: 기준값(expected)이 실린 요청만 충돌 창을 연다. 「덮어쓰기」는 같은 요청을 기준값 없이 다시 보낸다.
      // 충돌 창의 「다시 불러오기」는 ['ontology', id] 스키마 캐시만 다시 받으므로, 선택기·관리 창이 읽는
      // ['ontologies'] 목록도 함께 무효화한다 — 안 그러면 목록이 옛 도메인을 계속 보여 준다(onSuccess 의 NEW-2 와 같은 어긋남).
      const onSuccess = (data: { schemaVersion: number }, isStale: boolean) => {
        commitEdit(queryClient, queryKey, data.schemaVersion, cell, (schema, take) =>
          take(schema, { ...schema, domain: req.domain }), isStale);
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
      const cell = claimCell('domain', req, opts);
      const send = (r: PatchOntologyRequest, resend?: ResendOutcome): Promise<unknown> =>
        runMutation(
          () => sendEdit(cell, r, isObsolete, (body) => ontologyElementApi.patchDomain(ontologyId, body)),
          onSuccess,
          cell,
          undefined,
          editConflictFor('도메인', r, send, cell, onReload),
          resend,
        );
      return send(req);
    },
    [ontologyId, queryClient, queryKey, runMutation, claimCell, isObsolete],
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
            // WD-1750: 더 새 응답·재조회로 이미 들어와 있으면 그쪽을 둔다(아래 속성·관계 추가도 같다)
            entities: schema.entities.some((e) => e.id === data.entityType.id)
              ? schema.entities
              : [...schema.entities, data.entityType],
          }));
        },
        claimAction('entity-type', 'add'),
      ),
    [ontologyId, queryClient, queryKey, runMutation, claimAction],
  );

  const updateEntityType = useCallback(
    (etId: number, req: UpdateEntityTypeRequest, opts?: UpdateOptions) => {
      // WD-1671: 기준값(expected)이 실린 요청만 충돌 창을 연다. 「덮어쓰기」는 같은 요청을 기준값 없이 다시 보낸다.
      const cell = claimCell(`entity-type:${etId}`, req, opts);
      const send = (r: UpdateEntityTypeRequest, resend?: ResendOutcome): Promise<unknown> =>
        runMutation(
          () => sendEdit(cell, r, isObsolete, (body) => ontologyElementApi.updateEntityType(ontologyId, etId, body)),
          onSuccess,
          cell,
          undefined,
          editConflictFor('엔티티 타입', r, send, cell, opts?.onReload),
          resend,
        );
      const onSuccess = (data: EntityTypeMutation, isStale: boolean) => {
        // WD-1646: 서버가 이름 바뀜에 맞춰 적재 노드의 type 도 고쳤으므로 인스턴스 그래프 캐시를 낡았다고 표시한다.
        // 요청에 type 이 실렸는지로 판정한다 — 캐시의 옛 이름과 비교하면 캐시가 비었거나 이미 갱신된 경우를 놓친다.
        // 설명만 바꾼 저장(type 없음)은 노드가 안 바뀌므로 건드리지 않는다.
        if (req.type != null) {
          queryClient.invalidateQueries({ queryKey: graphQueryKey });
        }
        commitEdit(queryClient, queryKey, data.schemaVersion, cell, (schema, take) => {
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
          if (!prevEntity) return schema;
          const nextEntity = take(prevEntity, data.entityType);
          return {
            ...schema,
            entities: schema.entities.map((e) => (e.id === etId ? nextEntity : e)),
            relations: prevEntity.type !== nextEntity.type
              ? schema.relations.map((r) => ({
                  ...r,
                  subject: r.subject === prevEntity.type ? nextEntity.type : r.subject,
                  object: r.object === prevEntity.type ? nextEntity.type : r.object,
                }))
              : schema.relations,
          };
        }, isStale);
      };
      return send(req);
    },
    [ontologyId, queryClient, queryKey, graphQueryKey, runMutation, claimCell, isObsolete],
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
        claimAction(`entity-type:${etId}`, 'delete'),
        DELETE_FEEDBACK,
      ),
    [ontologyId, queryClient, queryKey, graphQueryKey, runMutation, discardDeleted, claimAction],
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
              e.id === etId && !e.properties.some((p) => p.id === data.property.id)
                ? { ...e, properties: [...e.properties, data.property] }
                : e,
            ),
          })),
        claimAction(`entity-type:${etId}/property`, 'add', `entity-type:${etId}`),
        feedback,
      ),
    [ontologyId, queryClient, queryKey, runMutation, claimAction],
  );

  const updateProperty = useCallback(
    (etId: number, propId: number, req: UpdatePropertyRequest, opts?: UpdateOptions) => {
      // WD-1671: 엔티티 타입과 같은 규칙 — 기준값이 실린 요청만 충돌 창을 연다.
      const onSuccess = (data: PropertyMutation, isStale: boolean) =>
        commitEdit(queryClient, queryKey, data.schemaVersion, cell, (schema, take) => ({
          ...schema,
          entities: schema.entities.map((e) =>
            e.id === etId
              ? { ...e, properties: e.properties.map((p) => (p.id === propId ? take(p, data.property) : p)) }
              : e,
          ),
        }), isStale);
      const cell = claimCell(`entity-type:${etId}/property:${propId}`, req, opts);
      const send = (r: UpdatePropertyRequest, resend?: ResendOutcome): Promise<unknown> =>
        runMutation(
          () => sendEdit(cell, r, isObsolete, (body) => ontologyElementApi.updateProperty(ontologyId, etId, propId, body)),
          onSuccess,
          cell,
          undefined,
          editConflictFor('속성', r, send, cell, opts?.onReload),
          resend,
        );
      return send(req);
    },
    [ontologyId, queryClient, queryKey, runMutation, claimCell, isObsolete],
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
        claimAction(`entity-type:${etId}/property:${propId}`, 'delete'),
        DELETE_FEEDBACK,
      ),
    [ontologyId, queryClient, queryKey, runMutation, discardDeleted, claimAction],
  );

  const addRelation = useCallback(
    (req: CreateRelationRequest) =>
      runMutation(
        () => ontologyElementApi.addRelation(ontologyId, req),
        (data) =>
          commitMutation(queryClient, queryKey, data.schemaVersion, (schema) => ({
            ...schema,
            relations: schema.relations.some((r) => r.id === data.relation.id)
              ? schema.relations
              : [...schema.relations, data.relation],
          })),
        claimAction('relation', 'add'),
      ),
    [ontologyId, queryClient, queryKey, runMutation, claimAction],
  );

  const updateRelation = useCallback(
    (relId: number, req: UpdateRelationRequest, opts?: UpdateOptions) => {
      // WD-1671: 엔티티 타입과 같은 규칙 — 기준값이 실린 요청만 충돌 창을 연다.
      const cell = claimCell(`relation:${relId}`, req, opts);
      const send = (r: UpdateRelationRequest, resend?: ResendOutcome): Promise<unknown> =>
        runMutation(
          () => sendEdit(cell, r, isObsolete, (body) => ontologyElementApi.updateRelation(ontologyId, relId, body)),
          onSuccess,
          cell,
          undefined,
          editConflictFor('관계', r, send, cell, opts?.onReload),
          resend,
        );
      const onSuccess = (data: RelationMutation, isStale: boolean) => {
        // WD-1674: 서버가 관계 이름 바뀜에 맞춰 적재 간선의 type 도 고친다 — 캐시된 인스턴스 그래프가 옛 이름을 세지 않게
        // (삭제 확인 창의 「적재된 관계 N개」 가 0 으로 어긋난다) 낡았다고 표시한다. 요청에 relation 이 실렸는지로 판정하고
        // (타입 이름 변경 경로와 같은 이유), 설명만 바꾼 저장은 간선이 안 바뀌므로 건드리지 않는다.
        if (req.relation != null) {
          queryClient.invalidateQueries({ queryKey: graphQueryKey });
        }
        commitEdit(queryClient, queryKey, data.schemaVersion, cell, (schema, take) => ({
          ...schema,
          relations: schema.relations.map((r) => (r.id === relId ? take(r, data.relation) : r)),
        }), isStale);
      };
      return send(req);
    },
    [ontologyId, queryClient, queryKey, graphQueryKey, runMutation, claimCell, isObsolete],
  );

  // WD-1671: 충돌 창의 세 선택. 다시 불러오기 = 스키마를 다시 받고 그 칸 입력값을 서버 값으로 맞춘다(내 입력 버림).
  // 덮어쓰기 = 기준값 없이 같은 요청 재전송. 계속 편집 = 창만 닫는다(입력값은 남고 저장 안 됨으로 보인다).
  const reloadConflict = useCallback(async () => {
    const info = editConflict;
    // WD-1729: 조회 중 Esc 로 닫으면 불러오기를 그만둔 것이다. 늦게 온 응답·실패는 입력·저장 상태는 물론 캐시에도 쓰지 않는다
    // (캐시만 바꿔도 손대지 않은 칸은 서버 값을 따라 바뀐다). 기다림이 끝날 때마다 다시 보며, 캐시를 쓴 직후 닫혔으면 고친 입력과 저장 상태만 지킨다.
    const { isStale: isDismissed } = captureConflictClose();
    // WD-1861: 화면을 떠나거나 다른 온톨로지로 옮긴 것도 닫힘이다 — 창만 닫은 것과 달리 지킬 입력이 없다.
    const hasLeft = () => !isMounted() || shownOntologyIdRef.current !== ontologyId;
    // 받은 값을 캐시에 쓰기 전에 그만둘 때, 떠났으면 옛 값임을 아는 캐시를 무효화한다 — 같은 스키마를 띄워 둔 다른 화면
    // (데이터셋의 매핑·문서 탭)은 바로, 아니면 다음에 열 때 다시 받는다. 불러오기가 실패했으면 낡음 표시만 한다('none') —
    // 바로 다시 받다 또 실패하면, 그사이 다시 연 편집기가 오류 안내로 바뀌어 치던 입력을 잃는다.
    // 목록도 함께 무효화한다 — 떠나지 않았으면 이름 변경·삭제(404)를 아래에서 목록에 반영했을 것이라, 다른 화면의 목록에 옛 이름이 남지 않게.
    const refreshList = () => void queryClient.invalidateQueries({ queryKey: ['ontologies'] });
    const giveUp = (refetchType: 'active' | 'none' = 'active') => {
      if (!hasLeft()) return;
      void queryClient.invalidateQueries({ queryKey, exact: true, refetchType });
      refreshList();
    };
    // WD-1734: 누른 때까지 낸 요청만 버린다 — 불러오는 사이 새로 낸 저장은 버린 값이 아니다
    const reloadedAt = ++requestSeqRef.current;
    // 쿼리를 다시 돌리지 않고 API 를 직접 부른다(WD-1723) — refetchQueries 가 실패하면 쿼리가 오류 상태가 되어 화면이 편집기를
    // 오류 안내로 바꾸고, 여기서는 실패를 알 수 없어 창을 닫고 입력을 옛 캐시 값으로 되돌렸다.
    let fresh: OntologySchema;
    try {
      // 조회 중 내 다른 저장이 캐시 버전을 올렸으면 그 캐시는 저장한 칸만 고친 것이라 남의 변경이 빠졌을 수 있다 — 따라잡을 때까지 다시 받는다.
      // 서버 버전이 캐시보다 계속 낮으면(DB 복원 등) 끝나지 않으므로 RELOAD_CATCH_UP_LIMIT 번에서 그만두고 실패로 알린다.
      for (let attempt = 1; ; attempt++) {
        fresh = await fetchSchemaWithRetry(ontologyId, isDismissed);
        if (isDismissed()) return giveUp();
        if ((queryClient.getQueryData<OntologySchema>(queryKey)?.schemaVersion ?? 0) <= fresh.schemaVersion) break;
        if (attempt >= RELOAD_CATCH_UP_LIMIT) {
          toast.error('최신 내용을 불러오지 못했습니다.');
          return;
        }
      }
    } catch (error) {
      if (isDismissed()) return giveUp('none');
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
    if (isDismissed()) return giveUp();
    queryClient.setQueryData<OntologySchema>(queryKey, (cur) => (cur && cur.schemaVersion > fresh.schemaVersion ? cur : fresh));
    // 재조회 결과가 화면에 그려지고 effect 가 끝난 뒤 입력값을 맞춘다(옛 값으로 맞춰지는 틈을 없앤다).
    await new Promise((resolve) => setTimeout(resolve, 0));
    if (isDismissed()) {
      // 스키마는 방금 새 값을 썼으니 두고, 옛 이름이 남았을 수 있는 목록만 떠난 뒤에 무효화한다(WD-1861 리뷰 후속)
      if (hasLeft()) refreshList();
      return;
    }
    // 그사이 온톨로지가 바뀌었으면 앞 온톨로지의 입력 칸·저장 상태를 건드리지 않는다(창은 전환 때 닫혔다).
    if (shownOntologyIdRef.current !== ontologyId) return;
    // WD-1734: 「다시 불러오기」는 창의 칸을 되돌린 것이다 — 그 전에 낸 요청(나가 있는 「재시도」 포함)의 충돌·실패를 버린다.
    // 불러오는 사이 창에 합쳐 든 더 새 충돌은 누르기 전에 낸 요청이어도 남긴다.
    for (const { key, seq, onReload } of info?.parts ?? []) {
      const merged = editConflictRef.current?.parts.find((p) => p.key === key && p.seq > seq);
      revertCell(key, Math.min(reloadedAt, merged?.seq ?? reloadedAt));
      // 입력 칸이 더 새 요청의 값을 들고 있으면 그 입력은 두고, 도메인 이름이 보이는 목록만 새로 받는다
      const held = heldRef.current.get(key);
      if (held && !isReverted(held)) queryClient.invalidateQueries({ queryKey: ['ontologies'] });
      else onReload?.();
    }
    updateEditConflict((cur) => closeIfHandled(cur, info));
    // 버린 칸의 오류 표시를 거둔다. 다른 칸의 실패나 진행 중인 저장이 있으면 칩은 그 상태를 보인다(WD-1720 리뷰 후속).
    clearSettledError();
    refreshChip('idle');
  }, [captureConflictClose, isMounted, editConflict, ontologyId, queryClient, queryKey, clearSettledError, isReverted, refreshChip, revertCell, updateEditConflict]);
  const overwriteConflict = useCallback(async () => {
    const info = editConflict;
    if (!info) return;
    info.parts.forEach((part) => unsavedPartsRef.current.set(part, 'overwriting'));
    // WD-1734: 창에서 「덮어쓰기」를 고르면 창의 칸이 그 칸을 맡는다 — 앞선 칸(칩 「재시도」로 나가 있는 것 포함)을
    // 남기면 그 실패가 창 밖의 「재시도」가 된다
    for (const older of unsavedPartsRef.current.keys()) {
      if (info.parts.some((part) => part.key === older.key && part.seq > older.seq)) unsavedPartsRef.current.delete(older);
    }
    await runBatch(info.parts, async () => {
      // WD-1720: 다시 보내면 될 실패가 남으면 창을 닫지 않는다 — 닫으면 저장 안 된 변경이 안내 없이 사라진 것처럼 보인다.
      // 404 처럼 다시 보내도 소용없는 실패는 끝난 것으로 보고 닫는다(토스트가 까닭을 알리고, 남겨 두면 같은 실패만 되풀이한다).
      // WD-1734: 차례를 기다리는 사이 입력을 되돌렸거나 온톨로지를 바꾼 칸은 보내지 않고, 「저장됨」으로 끝내지도 않는다
      const shouldSkip = (part: ConflictPart) => {
        const switched = droppedPartsRef.current.has(part) || !isShown(part);
        if (!switched && !isReverted(part)) return isOutdated(part);
        lastCleanStateRef.current = 'idle';
        return true;
      };
      if (await overwriteParts(info.parts, shouldSkip)) updateEditConflict((cur) => closeIfHandled(cur, info));
      // WD-1720 리뷰 후속: 그사이 창이 닫혔으면(요청 중 Esc 등) 다시 보낼 길이 없으니 남은 실패 칸을 칩 「재시도」로 넘긴다.
      // 이미 빠진 칸(삭제·온톨로지 전환 때 버린 것)은 되살리지 않고, 새 요청이 맡은 칸은 refreshChip 이 뺀다.
      const open = editConflictRef.current?.parts ?? [];
      for (const part of info.parts) {
        if (unsavedPartsRef.current.has(part) && !open.includes(part)) unsavedPartsRef.current.set(part, 'handedOff');
      }
    });
  }, [editConflict, isOutdated, isReverted, isShown, runBatch, updateEditConflict]);
  // WD-1720 리뷰 후속: 재전송이 다시 보내면 될 실패로 남은 채 「계속 편집」·Esc 로 닫으면 칩 「재시도」로 넘긴다.
  // 덮어쓰기를 한 번도 고르지 않은 채 닫은 칸은 넘기지 않는다 — 입력을 남겨 두고 계속 고치겠다는 뜻이다.
  // 재전송이 진행 중이면 넘기지 않는다 — 그 결과를 기다리는 overwriteConflict 가 창이 닫힌 것을 보고 정한다(성공하면 넘길 것이 없다).
  const dismissConflict = useCallback(() => {
    const info = editConflictRef.current;
    updateEditConflict(() => null);
    // WD-1734: 덮어쓰기를 고르지 않은 선택 상자는 되돌린다 — 글 칸처럼 다시 보낼 길이 없다
    // WD-1750: 충돌한 요청이 그 칸의 마지막일 때만 — 더 새 저장이 나가 있으면 그 값은 그 요청의 결과가 정한다
    for (const part of info?.parts ?? []) {
      const latest = latestCellRef.current.get(part.key);
      if (!part.busy() && part.result() === 'none' && latest?.seq === part.seq) rejectCell(latest);
    }
    // WD-1734: 이미 빠진 칸(요소 삭제·새 요청이 맡음)은 되살리지 않는다
    const failed =
      info?.parts.filter(
        (part) => !part.busy() && part.result() === 'failedRetryable' && unsavedPartsRef.current.has(part),
      ) ?? [];
    if (failed.length === 0) return;
    failed.forEach((part) => unsavedPartsRef.current.set(part, 'handedOff'));
    refreshChip();
  }, [refreshChip, rejectCell, updateEditConflict]);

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
        claimAction(`relation:${relId}`, 'delete'),
        DELETE_FEEDBACK,
      ),
    [ontologyId, queryClient, queryKey, graphQueryKey, runMutation, discardDeleted, claimAction],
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
      resending: resendCount > 0,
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
      resendCount,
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
