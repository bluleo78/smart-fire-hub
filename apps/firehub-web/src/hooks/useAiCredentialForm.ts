import axios from 'axios';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';

import { settingsApi } from '../api/settings';
import type { AgentType } from '../lib/ai-credential';
import { AGENT_TYPES, CREDENTIAL_FIELDS } from '../lib/ai-credential';
import { hasTypeChangedFromSaved, KEPT_SECRET_TARGET_NOTICE, lostSecretMessage } from '../lib/ai-credential-screen';
import {
  extractApiError,
  handleApiError,
  isEditConflict,
  OVERWRITE_CONFLICT_MESSAGE,
  STALE_CONFLICT_MESSAGE,
} from '../lib/api-error';
import type { HostingLocation } from '../lib/hosting-location';
import { isSameTransportTarget, normalizeHosting } from '../lib/hosting-location';
import type {
  AiCredentialProbeRequest,
  AiCredentialProbeResponse,
  AiCredentialResponse,
  AiCredentialSaveResponse,
  AiCredentialUpsertPayload,
} from '../types/settings';
import { useCloseGeneration } from './useCloseGeneration';

/**
 * 최초 조회가 오기 전 화면이 잠깐 보여줄 기본값. `sdk` 인 이유는 백엔드
 * `AiCredentialService.DEFAULT_AGENT_TYPE` 과 같다 — 테넌트에 자격증명 행이 없을 때 서버가
 * 돌려주는 빈 문서(`configured:false`)의 유형과 화면 초기값을 맞춰 둔다.
 */
const DEFAULT_AGENT_TYPE: AgentType = 'sdk';

/** 충돌 창의 「다시 불러오기」에서 자격증명만 다시 읽지 못했을 때의 안내(WD-2029). */
const CREDENTIAL_RELOAD_FAILED_MESSAGE =
  '다른 설정은 최신 내용으로 바꿨지만 자격증명을 다시 읽지 못했습니다. 지금 보이는 자격증명은 서버 상태와 다를 수 있습니다 — 새로고침하세요.';

/** 키별 수정 시각이 모두 같은가 — 행이 생기거나 사라진 것도 다른 것이다. */
function isSameVersions(a: Record<string, string>, b: Record<string, string>): boolean {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => a[key] === b[key]);
}

/** payload 필드가 문자열이 아닌 값을 담고 있으면 무시한다 — 이 화면이 정의한 필드는 전부 text/select 이고, 서버 `Map<String,Object>` 가 줄 수 있는 다른 타입을 화면이 렌더할 방법이 없다. */
function toStringPayload(raw: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  Object.entries(raw).forEach(([key, value]) => {
    if (typeof value === 'string') out[key] = value;
  });
  return out;
}

/**
 * opencode 호출의 실제 목적지를 정하는 payload 필드 — api `AiCredentialService.TRANSPORT_TARGET_FIELDS` 와 같다. 이 값이
 * 바뀌면 기존 자체 호스팅 선언은 새 목적지에 대한 것이 아니므로 유지되지 않는다(서버도 같은 규칙으로 강등·권한 판정).
 */
const TRANSPORT_TARGET_FIELDS = ['providerId', 'baseURL'] as const;

/**
 * 저장·dirty 비교에 쓸 payload 필드 값. `hosting` 은 빈 값·모르는 값을 'EXTERNAL' 로 정규화한다 — 서버는 빈 문자열
 * hosting 을 400 으로 거부하고, 키가 없는 저장 문서(=외부)와 화면의 '외부 서비스' 선택이 dirty 로 갈리면 안 되기 때문이다.
 */
function payloadFieldValue(payload: Record<string, string>, name: string): string {
  return name === 'hosting' ? normalizeHosting(payload.hosting) : (payload[name] ?? '');
}

/**
 * `save()` 선택 인자(WD-778). `model` 을 주면 같은 자격증명 PUT 에 실어 자격증명과 `ai.model` 을 한 짝으로
 * 저장한다 — 이유는 서버 `SettingsService.saveChatCredential` 참고.
 */
export interface AiCredentialSaveOptions {
  model?: string;
  /**
   * 저장이 거부됐을 때 실패 토스트 끝에 덧붙일 안내(WD-778). 묶음 저장이 거부되면 호출부가 함께 보내려던 다른
   * 설정도 보내지 않으므로, 그 사실을 같은 토스트로 알린다(토스트를 하나 더 띄우면 거부 사유와 따로 읽힌다).
   */
  failureNote?: string;
  /** 충돌 창의 「덮어쓰기」(WD-2011) — 기준을 보내지 않아 서버가 비교 없이 저장한다. */
  overwrite?: boolean;
  /**
   * 호출부가 함께 들고 있는 값(모델·동작 설정)이 저장을 누른 뒤 바뀌었는가(WD-2011) — 이 폼의 편집은 훅이 스스로 본다.
   * 충돌로 거부됐을 때(WD-2011)와 저장 성공 뒤 재조회를 반영할 때(WD-2034) 묻는다.
   */
  isStale?: () => boolean;
  /**
   * 호출부가 들고 있는 모델이 저장을 누른 뒤 바뀌었는가(WD-2034). 모델은 접속 대상의 짝이라, 그사이 남이 대상을 바꿨으면 내 대상도
   * 남긴다. `isStale` 로 대신하지 않는다 — 온도처럼 대상과 무관한 설정만 고쳐도 참이다.
   */
  isModelEdited?: () => boolean;
  /**
   * 함께 저장하는 모델의 편집 충돌 기준(WD-2029) — `expected` 는 그때 저장 행이 없었으면 null 이다. 저장에 성공하면
   * 새 시각을 `onSaved` 로 돌려준다(본문 없는 응답이면 undefined). 모델 기준은 호출부가 들고 있는다.
   */
  modelVersion?: { expected: string | null; onSaved: (updatedAt: string | undefined) => void };
}

/** 저장 직후 서버가 확정한 값 — dirty 판정과 `canLoadModels` 의 "저장된 키" 가드에 쓴다. */
interface OriginalSnapshot {
  agentType: AgentType;
  payload: Record<string, string>;
  /** 테넌트에 자격증명 행이 실제로 있는지(서버 `configured`). 미설정 안내·유형 전환 경고에 쓴다. */
  configured: boolean;
}

/**
 * 최초 조회 전(혹은 실패·403 후) 초기값. `configured:false` 는 "서버가 없다고 답했다"가 아니라
 * "아직 모른다"이다 — 그래서 화면은 `loadFailed`/`isLocked` 일 때 이 값으로 미설정 안내를 그리지
 * 않는다(`AiCredentialFieldset` 참고).
 */
const EMPTY_ORIGINAL: OriginalSnapshot = {
  agentType: DEFAULT_AGENT_TYPE,
  payload: {},
  configured: false,
};

/**
 * 저장을 누른 뒤 무언가 바뀌었을 때, 재조회를 반영하며 견줄 "누른 때의 값"(WD-2034). payload·secretInputs 는 실제로 보낸
 * 값이고 original 은 누른 때의 저장 스냅샷, updatedAtByKey 는 PUT 응답의 기준이다.
 */
interface SubmittedEdits {
  agentType: AgentType;
  payload: Record<string, string>;
  secretInputs: Record<string, string>;
  original: OriginalSnapshot;
  updatedAtByKey?: Record<string, string>;
  /** 호출부가 들고 있는 모델을 누른 뒤 고쳤는가 — 모델도 접속 대상의 짝이다. */
  modelEdited: boolean;
  /** 누른 뒤 지금 접속 대상에 호스팅을 직접 골랐는가 — 저장 전 대상으로 돌아왔어도 그 선언은 새것이다. */
  hostingChosen: boolean;
}

/** 입력된 비밀이 하나라도 있는가 — 빈 칸은 「유지」라 입력으로 세지 않는다. */
const hasTypedSecret = (inputs: Record<string, string>) => Object.values(inputs).some((value) => value.trim() !== '');

/** 두 payload 의 전송 대상(공급자·기본 URL)이 다른가. */
const differsInTarget = (a: Record<string, string>, b: Record<string, string>) =>
  TRANSPORT_TARGET_FIELDS.some((f) => !isSameTransportTarget(a[f], b[f]));

/** 저장 문서와 유형이나 전송 대상이 다른가 — 다르면 그 문서의 자체 호스팅 선언은 이 값에 대한 것이 아니다. */
function differsFromDocument(
  agentType: AgentType,
  payload: Record<string, string>,
  document: { agentType: AgentType; payload: Record<string, string> },
): boolean {
  return agentType !== document.agentType || differsInTarget(payload, document.payload);
}

/** `mergeEditsAfterSave` 의 결과. `hostingDemoted` 가 null 이면 지금 강등 표시를 그대로 둔다. */
interface MergedEdits {
  payload: Record<string, string>;
  secretInputs: Record<string, string>;
  hostingDemoted: boolean | null;
  /** 접속 대상까지 내 것을 남겼는가 — 폼 밖의 짝(분류 모델)도 내 것을 남겨야 한다. */
  keptMine: boolean;
}

/**
 * 저장을 누른 뒤 고친 칸만 서버 값 위에 남긴다(WD-2034). 고치지 않은 칸은 서버 값을 받는다 — 서버가 기본 URL 을 정규화하므로
 * 보낸 값을 그대로 두면 저장하지 않은 변경으로 보인다.
 *
 * 접속 대상·호스팅 선언·비밀은 서로에 대한 값이라 한 묶음이다. 내가 대상을 고쳤거나, PUT 과 재조회 사이에 남이 다른 대상으로
 * 저장했는데 호스팅·비밀·모델을 고쳤으면 묶음째 내 것을 남긴다 — 섞으면 내 키가 남의 주소로 나간다.
 * 지금·보낸·서버 유형이 하나라도 다르면 칸끼리 견줄 수 없어 지금 입력을 통째로 둔다.
 */
function mergeEditsAfterSave(
  current: { agentType: AgentType; payload: Record<string, string>; secretInputs: Record<string, string> },
  submitted: SubmittedEdits,
  saved: { agentType: AgentType; payload: Record<string, string>; secretFieldNames: string[] },
): MergedEdits {
  const isEdited = (name: string) =>
    payloadFieldValue(current.payload, name) !== payloadFieldValue(submitted.payload, name);
  const isTypeEdited = current.agentType !== submitted.agentType;
  const isTypeMixed = isTypeEdited || submitted.agentType !== saved.agentType;
  const isTargetEdited = TRANSPORT_TARGET_FIELDS.some(isEdited);

  // 화면은 저장 전 문서와 견줘 자체 호스팅을 강등하므로, 저장 중 저장 전 대상으로 되돌아온 선언만 강등하지 못했다. 다른 대상의
  // 자체 호스팅이나 돌아온 뒤 직접 고른 것은 사용자의 새 선언이라 남긴다. 유형·대상을 내가 바꾼 적이 없으면 방금 저장한 선언이다.
  const isStaleDeclaration =
    !submitted.hostingChosen &&
    (isTypeEdited || isTargetEdited) &&
    normalizeHosting(current.payload.hosting) === 'SELF_HOSTED' &&
    differsFromDocument(current.agentType, current.payload, saved) &&
    !differsFromDocument(current.agentType, current.payload, submitted.original);
  const hosting = isStaleDeclaration ? 'EXTERNAL' : payloadFieldValue(current.payload, 'hosting');
  const hostingDemoted = isStaleDeclaration ? true : null;

  if (isTypeMixed) {
    return {
      payload: isStaleDeclaration ? { ...current.payload, hosting } : current.payload,
      secretInputs: current.secretInputs,
      hostingDemoted,
      keptMine: true,
    };
  }

  const payload = { ...saved.payload };
  CREDENTIAL_FIELDS[current.agentType]
    .filter((field) => field.plane === 'payload' && isEdited(field.name))
    .forEach((field) => {
      payload[field.name] = current.payload[field.name] ?? '';
    });
  // 보낸 값 그대로인 비밀 칸은 비운다(이미 저장됐다).
  const editedSecrets = Object.fromEntries(
    Object.entries(current.secretInputs).filter(([name, value]) => value !== (submitted.secretInputs[name] ?? '')),
  );

  // 비밀을 지우기만 했으면 남길 비밀이 없어 고친 것으로 보지 않는다.
  const hasNewSecret = hasTypedSecret(editedSecrets);
  // 내 대상이 서버의 것과 같으면(남이 같은 주소로 저장했을 때 포함) 서버의 비밀·호스팅·모델이 그 대상의 것이라 묶음을 남기지 않는다.
  if (
    differsInTarget(current.payload, saved.payload) &&
    (isTargetEdited || isEdited('hosting') || hasNewSecret || submitted.modelEdited)
  ) {
    TRANSPORT_TARGET_FIELDS.forEach((name) => {
      payload[name] = current.payload[name] ?? '';
    });
    payload.hosting = hosting;
    return {
      payload,
      // 남이 대상을 바꿨으면 서버의 비밀은 그 대상용이다 — 보낸 비밀도 다시 보내도록 남긴다.
      secretInputs: differsInTarget(saved.payload, submitted.payload) ? current.secretInputs : editedSecrets,
      hostingDemoted,
      keptMine: true,
    };
  }
  // 대상은 같아도 서버에 없는 비밀은(남이 키 없이 저장) 보낸 것을 남긴다 — 비우면 키가 안내 없이 사라진다.
  const isSameTarget = !differsInTarget(current.payload, saved.payload);
  const unsavedSecrets = Object.fromEntries(
    Object.entries(current.secretInputs).filter(
      ([name]) => name in editedSecrets || !saved.secretFieldNames.includes(name),
    ),
  );
  // 주소를 쳤다가 되돌려도 강등된 hosting 은 남으므로, hosting 이 보낸 값과 다르면 안내도 둔다.
  return {
    payload,
    secretInputs: isSameTarget ? unsavedSecrets : editedSecrets,
    hostingDemoted: isEdited('hosting') ? null : false,
    keptMine: false,
  };
}

/**
 * 폼이 부르는 엔드포인트 묶음. 채팅(`ai.credential`)과 분류(`ai.classify_credential`, #707)가 같은
 * 문서 구조라 폼 상태 기계를 그대로 공유하고 경로만 갈아 끼운다.
 */
export interface AiCredentialEndpoints<R extends AiCredentialResponse = AiCredentialResponse> {
  get: () => Promise<{ data: R }>;
  // 응답의 warning(WD-52)과 updatedAtByKey(다음 저장의 기준, WD-2011)를 save() 가 쓰므로 버리지 않는다.
  put: (data: AiCredentialUpsertPayload) => Promise<{ data?: AiCredentialSaveResponse }>;
  probe: (data: AiCredentialProbeRequest) => Promise<{ data: AiCredentialProbeResponse }>;
}

/**
 * 채팅 자격증명 엔드포인트(기본값). 화살표로 감싸 호출 시점에 `settingsApi` 를 읽는다 — 테스트가
 * `settingsApi` 를 모듈 mock 으로 갈아 끼워도 그대로 따라간다.
 */
export const CHAT_CREDENTIAL_ENDPOINTS: AiCredentialEndpoints = {
  get: () => settingsApi.getAiCredential(),
  put: (data) => settingsApi.putAiCredential(data),
  probe: (data) => settingsApi.probeAiCredential(data),
};

/** `useAiCredentialForm` 선택 인자 — 전부 생략하면 기존 채팅 탭 동작과 같다. */
export interface UseAiCredentialFormOptions<R extends AiCredentialResponse> {
  /** 엔드포인트. 생략하면 채팅 자격증명. */
  api?: AiCredentialEndpoints<R>;
  /** 거짓이면 최초 조회를 미룬다 — 분류 탭은 처음 열릴 때만 조회한다(다른 탭 화면에 요청을 만들지 않게). */
  enabled?: boolean;
  /**
   * 조회 응답마다 불린다 — 분류 탭이 이 문서 밖의 값(모델)을 받아 가는 통로. 참조를 안정적으로 넘길 것.
   * `keptMine` 은 저장 중 고친 입력을 유형·접속 대상까지 남겼다는 뜻이다 — 그 짝인 값도 서버 것으로 바꾸지 않는다(WD-2034).
   */
  onResponse?: (data: R, keptMine: boolean) => void;
  /** 최초 조회 실패 토스트 문구. */
  loadErrorMessage?: string;
}

export interface UseAiCredentialFormResult {
  /** 최초 조회가 아직 끝나지 않았다. */
  isLoading: boolean;
  /** 최초 조회가 실패했다(403 이 아닌 다른 오류 — 네트워크 오류 등). */
  loadFailed: boolean;
  /**
   * 조회 권한이 없다 — 최초 GET 이 <b>403</b> 으로 응답했다(라우트 권한 `ai:settings` 없음).
   * 이 전용 엔드포인트 응답에는 필드 단위 편집 가능 플래그가 없어, "편집 불가"의 유일한 실재
   * 신호가 이것이다. 잠김은 고장이 아니라 정상적인 권한 상태라 오류 토스트를 띄우지 않고,
   * 그 외 실패는 `loadFailed` 로 가른다. 이때 폼 값은 전부 초기값(모름)이다.
   */
  isLocked: boolean;
  /**
   * 테넌트에 자격증명이 저장돼 있는가(마지막 GET/저장 시점, 서버 `configured`). 테넌트 전용
   * 자격증명이므로 `false` 면 이 조직의 AI 기능은 동작하지 않는다 — 화면이 그 사실을
   * 안내한다. <b>`loadFailed`/`isLocked` 일 때는 의미가 없다</b>(초기값일 뿐이다).
   */
  configured: boolean;
  agentType: AgentType;
  /** 서버와 마지막으로 동기화된(=저장된) 유형 — 유형 전환 경고·저장 확인 다이얼로그의 비교 기준. */
  savedAgentType: AgentType;
  /** 저장된 자격증명이 있고 유형이 그것과 달라졌는가 — 저장 시 이전 유형의 비밀이 폐기된다(설계서 §193). */
  typeChanged: boolean;
  /**
   * 유형 전환. <b>이전 유형의 `payload`/`secretInputs` 를 전부 비운다.</b> 서버가 유형이
   * 바뀌면 payload/secret 을 통째로 새로 시작하는 것과 같은 규칙이다(`AiCredentialService#save`
   * javadoc: "agentType 이 바뀌면 payload 도 통째로 새로 시작한다" / "secret 을 통째로 비우고
   * 새로 받은 것만 넣는다"). 이름이 겹치는 필드(`apiKey`)가 있어도 예외 없이 비운다 —
   * `Sdk.apiKey`(Anthropic)와 `Opencode.apiKey`(OpenAI 호환)는 이름만 같고 다른 비밀이라,
   * 남겨두면 화면이 "이어지는 값"처럼 보여주는 거짓 신호가 된다.
   *
   * 저장을 기다리는 동안 보낸 유형으로 돌아온 것이면 비우지 않고 보낸 값을 복원한다(`restoreSubmitted`, WD-2034).
   */
  setAgentType: (agentType: AgentType) => void;
  /** 현재 유형의 `payload`(평문) 필드 값. 서버 필드명을 그대로 키로 쓴다. */
  payload: Record<string, string>;
  /**
   * payload 필드 하나를 갱신한다. `baseURL` 을 바꾸면 이미 불러온 모델 목록을 무효화한다 —
   * "기본 URL 을 고치면 모델 칸이 미로드로 돌아간다"(설계서 "모델 칸 4상태" 절).
   */
  setPayloadField: (name: string, value: string) => void;
  /**
   * 전송 대상(공급자·기본 URL)이 바뀌어 자체 호스팅 선언을 외부로 되돌렸는가(S3 §5-5). 서버도 대상이 바뀌면 선언을
   * 유지하지 않으므로, 화면이 먼저 같은 결과를 보여 주고 그 사실을 알린다 — 조용히 바뀌면 저장 뒤에야 알게 된다.
   * 호스팅을 다시 고르거나 다시 시드·되돌리기·유형 전환하면 내려간다.
   */
  hostingDemoted: boolean;
  /**
   * 저장된 자체 호스팅 선언을 그대로 유지할 수 있는 상태인가 — 저장된 유형·전송 대상이 그대로이고 저장값이 자체
   * 호스팅이다. 서버(`HostingDeclarationPolicy`)는 이 경우 security:settings 없이도 자체 호스팅 유지를 허용하므로,
   * 화면도 권한 없는 사용자에게 이때만 자체 호스팅 라디오를 열어 둔다.
   */
  canKeepSavedSelfHosted: boolean;
  /** 서버와 마지막으로 동기화된(=저장된) 호스팅 위치 — AI 분류 탭의 "채팅 설정 사용 중" 요약이 보여 준다. */
  savedHosting: HostingLocation;
  /**
   * 사용자가 지금 타이핑 중인 비밀 값. <b>빈 값 = 유지</b> — 저장 시 이 맵에서 비어 있지 않은
   * 값만 요청에 싣는다(생략된 필드는 서버가 "현재 값 유지"로 해석한다, PUT 계약). 서버 마스크를
   * 절대 시드하지 않는다 — 그런 값 자체가 서버에서 오지 않는다(`secretFieldNames` 는 이름만
   * 준다, 값은 어떤 경로로도 내려오지 않는다).
   */
  secretInputs: Record<string, string>;
  setSecretInput: (name: string, value: string) => void;
  /**
   * "값이 실재하는 비밀 필드" 목록 — <b>지금 화면이 보여주는 유형의 문서에만</b> 한정한다.
   * 서버가 준 원본은 GET 시점(혹은 마지막 저장 시점) 문서 기준이라, 로컬에서 유형만 바꾸면
   * (§`setAgentType`) 원본은 이전 유형 문서의 비밀 이름이 되어 새 유형 폼에 "현재 값이 설정되어
   * 있습니다"를 잘못 붙이게 된다. 그래서 `agentType === 원본 agentType` 일 때만 원본을 내주고
   * 그 밖에는 빈 배열이다 — 화면이 이 판단을 다시 하지 않아도 된다.
   */
  secretFieldNames: string[];
  models: string[] | null;
  /**
   * opencode 모델 목록을 불러온다. <b>내부적으로 `canLoadModels` 를 강제하지 않는다</b> — 그
   * 판정은 화면이 버튼 `disabled` 로 미리 막는 UI 게이트이고, 이 함수 자체는 "지금 이
   * baseURL/키로 프로브를 실행하라"는 명령이다. 가드를 훅 안에 중복해서 두면 한쪽만 고치는
   * 사고가 난다 — 권위는 `canLoadModels` 하나다.
   */
  loadModels: () => Promise<void>;
  modelsError: string | null;
  /**
   * 모델 불러오기가 기본 URL 자체의 문제(형식·스킴·포트)로 실패했을 때의 안내 — 모델 칸이 아니라
   * 「기본 URL」 칸 아래에 보여 준다(WD-319). 그 밖의 실패는 `modelsError` 로 간다.
   */
  baseUrlError: string | null;
  /**
   * [모델 불러오기] 활성 조건 — 설계서 "화면" 절: "기본 URL 이 있고, 요청에 실을 키가 있거나
   * `secretFieldNames` 에 `apiKey` 가 있을 때".
   *
   * "저장된 키" 쪽은 위 `secretFieldNames`(이미 유형으로 걸러진 값)에 `apiKey` 가 있고, <b>거기에
   * 더해</b> 기본 URL 이 저장된 문서의 것과 같을 때만 참이다. 프로브가 `apiKey` 를 생략하면 서버는
   * 테넌트에 저장된 키를 재사용하는데(`OpencodeProbeService`), 유형을 로컬에서만 바꾼 경우엔
   * 저장된 문서가 이전 유형이라 그 키를 재사용하면 안 된다(유형 필터가 막는다).
   *
   * <b>기본 URL 조건이 필요한 이유</b>: 스펙 "프로브" 절은 "baseURL 이 저장된 값과 다르면
   * apiKey 를 요청에 반드시 포함해야 한다"고 규정하고, 서버는 이것을 `MSG_BASE_URL_MISMATCH`
   * → 400 으로 강제한다. 저장된 키가 있어도 사용자가 기본 URL 만 고친 상태에서 키를 생략한
   * 프로브를 보내면 그 400 을 그대로 맞는다 — 버튼이 활성인데 누르면 늘 실패하는 막다른 길이다.
   */
  canLoadModels: boolean;
  /**
   * `loadModels` 요청이 <b>지금 폼 값에 대해</b> 진행 중인가(#721). 버튼을 "불러오는 중..."으로 잠가
   * 프로브가 두 번 나가지 않게 한다. 요청 중 기본 URL·유형이 바뀌면 그 요청은 버려지므로 즉시 false 로
   * 돌아간다 — 새 값으로 곧바로 다시 불러올 수 있어야 한다.
   */
  isLoadingModels: boolean;
  /**
   * 유형·payload·비밀 입력 중 <b>아직 저장하지 않은 변경</b>이 있는가. 저장 확인 다이얼로그가
   * 페이지의 "저장" 활성화·dirty 보고·이탈 가드와 "인증 확인" 버튼 잠금에 쓴다.
   */
  hasUnsavedInput: boolean;
  /** 유형·payload·비밀 입력이 바뀔 때마다 새 참조가 된다 — 저장 중 편집 여부를 호출부가 견줄 때 쓴다(WD-2029). */
  edits: object;
  /**
   * 저장 성공 뒤 재조회는 누른 뒤 고친 입력을 남긴다(WD-2034) — 고친 것이 없으면 전체를 서버 값으로 바꾼다.
   *
   * 쓰기(PUT)가 실제로 성공했는지 알려준다(Ruling #42, fix round 1). 재조회
   * (`fetchAndApply`)가 실패해도 쓰기 자체가 성공했으면 `true` 다 — 호출자가 알아야 하는 것은
   * "서버에 반영됐는가"이지 "화면이 최신인가"가 아니다(후자는 `staleNotice` 가 별도로 말한다).
   *
   * <b>페이지가 이 값으로 하는 일</b>: 저장이 실제로 성공했을 때만 `verifyAuth()` 를 불러야
   * 한다 — 실패한 쓰기 뒤에 인증 확인을 돌리면 여전히 낡은(그러나 여전히 유효할 수 있는) 자격
   * 증명을 검사해 사용자를 혼란스럽게 한다. 이전에는 이 값이 없어(반환 타입이 `void`) 무조건
   * 다시 불렀다.
   */
  save: (options?: AiCredentialSaveOptions) => Promise<boolean>;
  /**
   * 저장은 성공했지만 재조회가 실패했을 때 세우는 지속 안내. SMTP/AI 다른 탭과 같은 어휘를
   * 쓴다 — 같은 사건에 화면마다 다른 말을 쓰면 사용자가 둘을 다른 사건으로 읽는다.
   */
  staleNotice: string | null;
  /**
   * 빈 비밀 칸으로 덮어쓴 뒤 비밀을 다시 넣어야 할 때의 지속 안내(WD-2011) — 상대가 유형을 바꾸거나 해제해 「설정됨」이던
   * 비밀이 없어졌거나, 상대가 접속 대상을 바꾸며 넣은 키가 내 주소와 짝지어졌을 수 있는 경우다. 값이 다시 저장되거나 유형이
   * 바뀌거나 설정이 해제될 때까지 남는다.
   */
  secretNotice: string | null;
  /**
   * 로컬 편집(유형·payload·비밀 입력)을 마지막으로 <b>서버와 동기화된 상태</b>로
   * 되돌린다(Ruling #41, fix round 1) — 네트워크 호출 없이, `original` 스냅샷으로 되돌아간다.
   * "되돌리기" 버튼이 동작 설정 6키만 되돌리고 자격증명은 그대로 남겨두면, 사용자에게는 한
   * 화면·한 버튼인데 절반만 되돌아가는 것이 설명되지 않는다 — 페이지가 `handleReset()`(동작
   * 설정)과 함께 이 함수도 불러야 한다.
   *
   * 비밀 입력은 애초에 원본이 없으므로(서버가 값을 절대 안 돌려준다) 빈 맵으로, 모델 로딩
   * 상태(`models`/`modelsError`)도 지금 편집과 무관해졌으니 함께 비운다.
   */
  reset: () => void;
  /**
   * 저장을 기다리는 동안 보낸 유형으로 돌아왔을 때 보낸 유형·payload·비밀을 복원한다(WD-2034) — `reset` 은 저장 전 값으로 돌아가,
   * 저장이 끝나면 저장 전 값이 변경으로 남는다. 저장 중이 아니거나 보낸 유형이 아니면 아무것도 하지 않고 false 다.
   * `setAgentType` 도 안에서 부른다 — 직접 부르는 것은 모델까지 함께 복원해야 하는 분류 훅뿐이다.
   */
  restoreSubmitted: (agentType: AgentType) => boolean;
  /**
   * 서버 상태로 다시 시드한다(최초 조회와 같은 경로·같은 실패 처리). 분류 탭의 "설정 해제"
   * 뒤처럼, 폼 밖의 쓰기가 서버 문서를 바꿨을 때 쓴다.
   */
  reload: () => Promise<void>;
  /** 로딩 표시 없이 서버 상태로 다시 시드한다 — 충돌 창을 띄운 채 화면을 갱신할 때 쓴다. 실패는 던진다. */
  refresh: () => Promise<void>;
  /** 편집 충돌의 기준(WD-2011) — 마지막 GET·PUT 응답의 키별 수정 시각. 미설정이면 빈 객체다. */
  baseline: Record<string, string>;
  /** 저장·해제가 편집 충돌(409 EDIT_CONFLICT)로 거부돼 충돌 창이 열려 있는가. */
  conflictOpen: boolean;
  /** 마지막으로 충돌한 일 — 창의 문구와 덮어쓰기가 할 일을 가른다. 닫아도 남긴다(닫히는 동안 문구 유지). */
  conflictAction: 'save' | 'clear';
  setConflictOpen: (open: boolean) => void;
  /** 거부된 일을 기억하고 충돌 창을 연다. */
  openConflict: (action: 'save' | 'clear') => void;
  /**
   * 충돌 창 「다시 불러오기」 — 최신 값·기준을 받아 내 편집을 버리고 창을 닫는다. 실패하면 창을 둔 채 알린다.
   * `alongside` 는 함께 갱신할 다른 자원의 조회다(반영 함수를 돌려준다). 둘 다 성공했을 때만 한꺼번에 반영한다.
   * 반영 함수는 자격증명도 최신 문서로 바뀌었는지를 받는다.
   * `alongsideConflict` 는 충돌한 것이 그 다른 자원뿐이라는 뜻이다(WD-2029) — 자격증명은 그사이 바뀌었을 때만 반영하고(그대로면
   * 비밀 불일치 안내를 남긴다), 자격증명 조회가 실패해도 다른 자원은 반영한 뒤 화면이 낡았을 수 있다고 알린다.
   */
  handleConflictReload: (
    alongside?: () => Promise<(credentialChanged: boolean) => void>,
    options?: { alongsideConflict?: boolean },
  ) => Promise<void>;
}

/** 기본 URL 값 자체가 잘못돼 생기는 프로브 실패 종류 — 서버 `ProbeResult.Reason` 이름(WD-319). */
const BASE_URL_PROBE_REASONS = new Set(['INVALID_URL', 'SCHEME_NOT_ALLOWED', 'PORT_NOT_ALLOWED']);

/**
 * AI 자격증명(`ai.credential`) 전용 폼 상태 기계 — `useSettingsOverrideForm` 의 관용구(로드 →
 * 폼/원본 분리 → 변경분만 전송 → `staleNotice`)를 따르되, <b>비밀은 원본을 갖지 않는다</b>.
 * 서버가 비밀 값을 절대 돌려주지 않으므로(`secretFieldNames` 는 이름만 준다) "바뀌지 않았다"를
 * 표현할 원본 자체가 존재할 수 없다 — 대신 "입력이 비어 있으면 보내지 않는다"(생략=유지)로
 * 같은 효과를 낸다.
 *
 * `useSettingsOverrideForm` 을 재사용하지 않는 이유: 그 훅은 `GET /settings?prefix=` (여러
 * 평면 키의 배열)를 전제하는데, `ai.credential` 은 하나의 JSON 문서를 돌려주는 전용 엔드포인트
 * (Task 7)를 쓴다 — 응답 모양 자체가 다르다(`{agentType, payload, secretFieldNames,
 * configured}` vs `ResolvedSettingResponse[]`).
 *
 * 자격증명은 테넌트 전용이다(#706) — 이 폼은 항상
 * "우리 조직 자격증명" 하나만 편집하고, 저장은 언제나 PUT 이다.
 *
 * `options.api` 로 엔드포인트를 갈아 끼우면 같은 상태 기계를 AI 분류 전용 공급자(#707) 폼에도
 * 쓴다 — 두 자원이 같은 문서 구조라 규칙(비밀 생략=유지, 유형 전환 초기화 등)을 한 곳에 둔다.
 */
export function useAiCredentialForm<R extends AiCredentialResponse = AiCredentialResponse>(
  options: UseAiCredentialFormOptions<R> = {},
): UseAiCredentialFormResult {
  // 기본값은 채팅 엔드포인트다. R 이 기본(AiCredentialResponse)일 때만 성립하는 좁힘이라 단언한다 —
  // 분류 탭처럼 R 을 넓히는 호출부는 반드시 자기 api 를 넘긴다.
  const api = options.api ?? (CHAT_CREDENTIAL_ENDPOINTS as unknown as AiCredentialEndpoints<R>);
  const { enabled = true, onResponse, loadErrorMessage = 'AI 자격증명을 불러오지 못했습니다.' } = options;
  const [isLoading, setIsLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [isLocked, setIsLocked] = useState(false);
  const [staleNotice, setStaleNotice] = useState<string | null>(null);
  // 저장 뒤 사라진 비밀 필드와 그 유형 — 아직 다시 저장되지 않은 것만 남긴다.
  const [lostSecrets, setLostSecrets] = useState<{ agentType: AgentType; names: string[] } | null>(null);

  // 덮어쓰며 유지한 비밀이 상대가 바꾼 다른 접속 대상용일 수 있는가 — 비밀을 다시 저장할 때까지 남긴다.
  const [keptSecretMismatch, setKeptSecretMismatch] = useState(false);

  const [agentType, setAgentTypeState] = useState<AgentType>(DEFAULT_AGENT_TYPE);
  const [payload, setPayloadState] = useState<Record<string, string>>({});
  const [secretInputs, setSecretInputsState] = useState<Record<string, string>>({});
  const [secretFieldNames, setSecretFieldNames] = useState<string[]>([]);
  const [models, setModels] = useState<string[] | null>(null);
  const [modelsError, setModelsError] = useState<string | null>(null);
  const [baseUrlError, setBaseUrlError] = useState<string | null>(null);
  const [isLoadingModels, setIsLoadingModels] = useState(false);
  const [original, setOriginal] = useState<OriginalSnapshot>(EMPTY_ORIGINAL);
  // 저장을 누른 때의 편집과 지금 편집이 같은지 참조로 견준다(WD-2011) — 입력·되돌리기마다 새 참조가 된다.
  const edits = useMemo(() => ({ agentType, payload, secretInputs }), [agentType, payload, secretInputs]);
  const latestEditsRef = useRef(edits);
  useLayoutEffect(() => {
    latestEditsRef.current = edits;
  }, [edits]);
  const [hostingDemoted, setHostingDemoted] = useState(false);
  const [baseline, setBaseline] = useState<Record<string, string>>({});
  // `baseline` 시각의 payload — 저장 중 편집을 남기면 기준은 내 저장인데 `original` 은 더 새 문서라 둘이 다르다(WD-2034).
  const baselinePayloadRef = useRef<Record<string, string>>({});
  // 저장 중일 때만 보낸 유형·payload·비밀과 강등 안내를 담는다(WD-2034).
  const submittedRef = useRef<
    (Pick<SubmittedEdits, 'agentType' | 'payload' | 'secretInputs'> & { hostingDemoted: boolean }) | null
  >(null);
  // 저장을 누르거나 접속 대상을 바꾼 뒤 호스팅을 직접 골랐는가(WD-2034).
  const hostingChosenRef = useRef(false);
  const [conflictOpen, setConflictOpen] = useState(false);
  const [conflictAction, setConflictAction] = useState<'save' | 'clear'>('save');
  const openConflict = useCallback((action: 'save' | 'clear') => {
    setConflictAction(action);
    setConflictOpen(true);
  }, []);
  // 「다시 불러오기」 조회 중 창을 닫으면 늦게 온 응답·실패를 버린다(WD-2011)
  const { capture: captureConflict } = useCloseGeneration(conflictOpen);

  /**
   * 모델 목록 세대(#721). `loadModels` 가 시작할 때 올리고 자기 번호를 기억했다가, 응답이 도착했을 때
   * 번호가 달라졌으면(=그 사이 기본 URL·유형이 바뀌었거나 폼이 다시 시드됐으면) 그 응답을 버린다.
   * `setModels(null)` 은 이미 도착한 결과만 지울 수 있고, 진행 중 요청의 늦은 응답은 막지 못하기 때문이다
   * (#716 임베딩 탭과 같은 처방).
   */
  const modelsSeqRef = useRef(0);
  /** 지금 세대에서 진행 중인 요청의 번호 — 렌더를 기다리지 않고 같은 틱의 중복 호출을 막는다. */
  const inFlightModelsSeqRef = useRef<number | null>(null);

  /**
   * 모델 목록을 미로드로 되돌리고 진행 중 요청을 버린다. 목록을 무효화하는 <b>모든</b> 경로(기본 URL 변경,
   * 유형 전환, 재시드, 되돌리기)가 이 함수 하나를 쓴다 — 한 곳만 세대를 안 올리면 그 경로로 옛 응답이 샌다.
   */
  const invalidateModels = useCallback(() => {
    modelsSeqRef.current += 1;
    inFlightModelsSeqRef.current = null;
    setModels(null);
    setModelsError(null);
    setBaseUrlError(null);
    setIsLoadingModels(false);
  }, []);

  /**
   * GET 응답을 모든 폼 상태에 반영한다. 최초 조회와 저장 후 재조회가 둘 다 쓴다 — 두 경로가
   * 각자 시딩 로직을 복제하면 한쪽만 고치는 사고가 난다(이 프로젝트에서 반복된 실수 패턴).
   *
   * <b>비밀 입력(`secretInputs`)을 항상 빈 맵으로 되돌린다.</b> 서버는 비밀 "값"을 절대
   * 돌려주지 않으므로 여기서 시드할 원본이 없다 — 시드할 것이 있다는 착각으로 `secretFieldNames`
   * 의 이름을 플레이스홀더 값으로 채워 넣으면(예: `secretInputs.apiKey = '설정됨'`), 다음
   * `save()` 가 그 플레이스홀더를 <b>진짜 비밀값</b>인 양 그대로 암호화해 저장해 버린다 —
   * 마스크 오염 버그의 이 화면 버전이다.
   *
   * `submitted` 는 저장을 누른 뒤 무언가 바뀐 저장 성공 재조회에만 준다(WD-2034). 저장된 기준은 서버 값으로 옮기되,
   * 입력은 `mergeEditsAfterSave` 로 고친 것을 남긴다. 유형·접속 대상까지 내 것을 남겼으면 true 를 돌려준다.
   */
  const applyResponse = useCallback((data: AiCredentialResponse, submitted?: SubmittedEdits): boolean => {
    // 알 수 없는 agentType(손으로 고친 행, 롤백된 배포)은 화면 안전을 위해 sdk 로 보인다 —
    // 저장을 누르지 않는 한 실제 문서는 그대로다. 서버 쪽 판정(`resolve()`)은 fail-closed 로
    // 별도로 막혀 있으므로, 여기서의 표시 폴백이 실제 호출 경로에 영향을 주지 않는다.
    const nextAgentType: AgentType = (AGENT_TYPES as readonly string[]).includes(data.agentType)
      ? (data.agentType as AgentType)
      : DEFAULT_AGENT_TYPE;
    const nextPayload = toStringPayload(data.payload);
    let keptMine = false;

    if (!submitted) {
      setAgentTypeState(nextAgentType);
      setPayloadState(nextPayload);
      setSecretInputsState({});
      setHostingDemoted(false);
      invalidateModels();
    } else {
      const current = latestEditsRef.current;
      const merged = mergeEditsAfterSave(current, submitted, {
        agentType: nextAgentType,
        payload: nextPayload,
        secretFieldNames: data.secretFieldNames,
      });
      keptMine = merged.keptMine;
      setPayloadState(merged.payload);
      setSecretInputsState(merged.secretInputs);
      if (merged.hostingDemoted !== null) setHostingDemoted(merged.hostingDemoted);
      // 모델 목록은 남긴 주소로 불러온 것이라 둔다 — 서버가 다른 주소를 돌려줬을 때만 버린다.
      if (!isSameTransportTarget(merged.payload.baseURL, current.payload.baseURL)) invalidateModels();
    }
    setSecretFieldNames(data.secretFieldNames);
    // 다시 채워졌거나 유형이 바뀌었거나 해제됐으면 「사라진 비밀」 안내는 더 이상 사실이 아니다.
    setLostSecrets((prev) => {
      if (!prev || !data.configured || data.agentType !== prev.agentType) return null;
      const names = prev.names.filter((name) => !data.secretFieldNames.includes(name));
      return names.length > 0 ? { ...prev, names } : null;
    });
    // 접속 대상은 opencode 에만 있다 — 다른 유형으로 바뀌었거나 해제됐으면 짝 어긋남 안내도 내린다.
    if (!data.configured || data.agentType !== 'opencode') setKeptSecretMismatch(false);
    // 시각은 받은 문자열 그대로 둔다 — Date 를 거치면 마이크로초가 잘려 늘 충돌한다.
    // 저장 중 편집을 남길 때는 내 저장(PUT 응답)의 시각이 기준이다 — PUT 과 GET 사이에 남이 저장했으면 다음 저장이 충돌로 알린다.
    setBaseline(submitted?.updatedAtByKey ?? data.updatedAtByKey ?? {});
    baselinePayloadRef.current = submitted?.updatedAtByKey ? submitted.payload : nextPayload;
    setOriginal({
      agentType: nextAgentType,
      payload: nextPayload,
      configured: data.configured,
    });
    return keptMine;
  }, [invalidateModels]);

  /** 다시 읽은 문서 하나를 화면 전체에 반영한다 — 재조회와 충돌 「다시 불러오기」가 함께 쓴다. */
  const applyFetched = useCallback(
    (data: R, submitted?: SubmittedEdits) => {
      const keptMine = applyResponse(data, submitted);
      // 폼 문서 밖의 값(분류 모델 등)은 호출부가 받아 간다.
      onResponse?.(data, keptMine);
      // 다시 읽는 데 성공했으면 「다시 읽지 못했습니다」 안내는 더 이상 사실이 아니다(저장·해제 뒤 재조회 모두).
      setStaleNotice(null);
    },
    [applyResponse, onResponse],
  );

  /** 순수 네트워크 호출 — 실패를 <b>호출자에게</b> 던진다. `load`(최초 조회)와 `save`(저장 후
   * 재조회)가 실패를 다르게 다뤄야 해서(전자는 `loadFailed`/`isLocked`, 후자는 `staleNotice`)
   * 상태 갱신과 오류 처리를 분리한다. */
  const fetchAndApply = useCallback(async (getSubmitted?: () => SubmittedEdits | undefined) => {
    const { data } = await api.get();
    // 저장 뒤 재조회는 응답이 온 뒤에 묻는다 — 조회를 기다리는 동안의 편집도 남겨야 한다(WD-2034).
    applyFetched(data, getSubmitted?.());
    return data;
  }, [api, applyFetched]);

  /** 밖으로 내주는 조용한 재조회 — 응답은 감춘다. 참조를 고정해 해제 콜백이 매 렌더 새로 생기지 않게 한다. */
  const refresh = useCallback(async () => {
    await fetchAndApply();
  }, [fetchAndApply]);

  const load = useCallback(async () => {
    setIsLoading(true);
    try {
      await fetchAndApply();
      setLoadFailed(false);
      setIsLocked(false);
    } catch (err) {
      if (axios.isAxiosError(err) && err.response?.status === 403) {
        // 서버가 편집 불가로 보고한 유일한 신호 — 위 인터페이스 `isLocked` 주석 참고.
        // 오류 토스트를 띄우지 않는다: 잠김은 고장이 아니라 정상적인 권한 상태다.
        setIsLocked(true);
        setLoadFailed(false);
      } else {
        setLoadFailed(true);
        setIsLocked(false);
        toast.error(loadErrorMessage);
      }
    } finally {
      setIsLoading(false);
    }
  }, [fetchAndApply, loadErrorMessage]);

  // 최초 1회만 조회한다 — `useSettingsOverrideForm` 과 같은 가드다. StrictMode 이중 실행이나
  // `load` 참조 변동으로 재조회가 걸리면 `original` 이 다시 시드되어, 사용자가 입력 중이던
  // payload 편집이 조용히 덮인다. `enabled` 가 거짓인 동안은 미루고, 처음 참이 되는 순간 한 번 조회한다.
  const didInitialLoad = useRef(false);
  useEffect(() => {
    if (!enabled || didInitialLoad.current) return;
    didInitialLoad.current = true;
    void load();
  }, [enabled, load]);

  const restoreSubmitted = useCallback((next: AgentType) => {
    const submitted = submittedRef.current;
    if (submitted?.agentType !== next) return false;
    setAgentTypeState(submitted.agentType);
    setPayloadState(submitted.payload);
    // 저장이 거부될 수 있으므로 보낸 비밀도 되살린다 — 비우면 다시 저장할 때 옛 비밀이 새 주소와 짝지어진다. 성공하면 재조회가 비운다.
    setSecretInputsState(submitted.secretInputs);
    setHostingDemoted(submitted.hostingDemoted);
    invalidateModels();
    return true;
  }, [invalidateModels]);

  const setAgentType = useCallback(
    (next: AgentType) => {
      // 같은 값을 다시 고른 것이면 아무 일도 하지 않는다 — Select 가 같은 옵션을 다시 선택해
      // onChange 를 쏘는 경우까지 payload/secret 을 지울 이유가 없다.
      if (next === agentType) return;
      // 저장 중 보낸 유형으로 돌아온 것이면 보낸 값으로 — 비우면 저장이 끝난 뒤 빈 칸이 변경으로 남는다(WD-2034).
      if (restoreSubmitted(next)) return;
      setAgentTypeState(next);
      // 유형이 바뀌면 payload/secret 모두 새로 시작한다 — 위 인터페이스 setAgentType 주석 참고.
      setPayloadState({});
      setSecretInputsState({});
      setHostingDemoted(false);
      invalidateModels();
    },
    [agentType, restoreSubmitted, invalidateModels],
  );

  /**
   * 이 payload 의 전송 대상이 저장된 문서와 다른가 — api `AiCredentialService.hostingOutcome` 의 targetChanged 와 같은
   * 규칙(저장된 행 없음·유형 변경도 "바뀜", 값은 앞뒤 공백·끝 슬래시를 무시하고 비교).
   */
  const isTargetChanged = useCallback(
    (p: Record<string, string>) =>
      !original.configured || differsFromDocument(agentType, p, original),
    [agentType, original],
  );

  const setPayloadField = useCallback((name: string, value: string) => {
    // 한 이벤트에 한 번 불리는 입력 핸들러라 클로저의 payload 로 다음 값을 계산한다 — 호스팅 강등을 같은 갱신에 묶어야
    // "주소는 바뀌었는데 화면은 아직 자체 호스팅"인 중간 상태가 생기지 않는다.
    const next = { ...payload, [name]: value };
    const isTargetField = (TRANSPORT_TARGET_FIELDS as readonly string[]).includes(name);
    if (name === 'hosting') hostingChosenRef.current = true;
    else if (isTargetField) hostingChosenRef.current = false;
    if (name === 'hosting') {
      setHostingDemoted(false);
    } else if (isTargetField && next.hosting === 'SELF_HOSTED' && isTargetChanged(next)) {
      // 자체 호스팅 선언은 "그 목적지"에 대한 것이다 — 목적지가 바뀌면 서버도 선언을 유지하지 않는다(231008d7). 화면이
      // 자체 호스팅을 그대로 실어 보내면 권한 없는 사용자는 403 을, 있는 사용자는 확인 없는 새 선언을 하게 된다.
      next.hosting = 'EXTERNAL';
      setHostingDemoted(true);
    }
    setPayloadState(next);
    if (name === 'baseURL') {
      // 기본 URL 이 바뀌면 그 URL 로 불러온 모델 목록은 더 이상 유효하지 않다 — 진행 중 요청의
      // 늦은 응답도 함께 버린다(#721).
      invalidateModels();
    }
  }, [payload, isTargetChanged, invalidateModels]);

  const canKeepSavedSelfHosted =
    original.configured &&
    agentType === original.agentType &&
    normalizeHosting(original.payload.hosting) === 'SELF_HOSTED' &&
    !isTargetChanged(payload);

  const setSecretInput = useCallback((name: string, value: string) => {
    setSecretInputsState((prev) => ({ ...prev, [name]: value }));
  }, []);

  /** `secretFieldNames` 의 노출본 — 현재 유형이 원본 문서 유형과 같을 때만(인터페이스 주석 참고). */
  const visibleSecretFieldNames = agentType === original.agentType ? secretFieldNames : [];

  // canLoadModels 의 "저장된 키" 절반 — 유형 불일치는 `visibleSecretFieldNames` 가 이미 걸렀고,
  // 여기서는 기본 URL 일치 조건만 더한다(인터페이스 canLoadModels 주석).
  const hasStoredApiKey =
    (payload.baseURL ?? '') === (original.payload.baseURL ?? '') &&
    visibleSecretFieldNames.includes('apiKey');
  const canLoadModels =
    (payload.baseURL ?? '').trim() !== '' &&
    (Boolean((secretInputs.apiKey ?? '').trim()) || hasStoredApiKey);

  const loadModels = useCallback(async () => {
    // 지금 폼 값에 대한 요청이 이미 돌고 있으면 또 보내지 않는다(#721) — 버튼 비활성은 다음 렌더에야
    // 반영되므로, 같은 틱의 연속 호출은 ref 로 막는다.
    if (inFlightModelsSeqRef.current !== null) return;
    const seq = ++modelsSeqRef.current;
    inFlightModelsSeqRef.current = seq;
    // 응답이 도착했을 때 이 요청이 여전히 지금 폼의 것인가 — 아니면 성공·실패 어느 쪽도 반영하지 않는다.
    const isCurrent = () => seq === modelsSeqRef.current;
    setIsLoadingModels(true);
    setModelsError(null);
    setBaseUrlError(null);
    const body: AiCredentialProbeRequest = { baseURL: payload.baseURL ?? '' };
    const typedKey = (secretInputs.apiKey ?? '').trim();
    // 생략하면 서버가 테넌트 저장값을 재사용한다 — 타이핑한 값이 있을 때만 싣는다.
    if (typedKey !== '') body.apiKey = typedKey;
    try {
      const { data } = await api.probe(body);
      if (!isCurrent()) return;
      if (data.ok) {
        setModels(data.models);
      } else {
        // upstream 실패 — 응답은 200 + ok:false 로 온다(SMTP 연결 테스트 선례).
        setModels(null);
        const message = data.message ?? '모델 목록을 불러오지 못했습니다.';
        // 기본 URL 값 자체가 문제인 실패는 그 칸 아래에 붙인다 — 모델 칸 아래에 뜨면 어느 칸을 고칠지 알 수 없다.
        if (data.reason && BASE_URL_PROBE_REASONS.has(data.reason)) setBaseUrlError(message);
        else setModelsError(message);
      }
    } catch (err) {
      // 옛 값의 실패를 새 입력 옆에 붙이지 않는다 — 성공 분기와 똑같이 걸러야 한다(#716 회귀 전례).
      if (!isCurrent()) return;
      // 요청 형태 오류(4xx) — ok:false 로 오지 않고 HTTP 오류로 온다.
      setModels(null);
      setModelsError(extractApiError(err, '모델 목록을 불러오지 못했습니다.'));
    } finally {
      // 버려진 요청은 진행 표시를 건드리지 않는다 — 그 사이 시작된 새 요청의 "불러오는 중"을 끄면
      // 버튼이 다시 열려 중복 전송이 가능해진다(무효화 시점에 이미 꺼 두었다).
      if (isCurrent()) {
        inFlightModelsSeqRef.current = null;
        setIsLoadingModels(false);
      }
    }
  }, [api, payload.baseURL, secretInputs.apiKey]);

  const hasUnsavedInput =
    agentType !== original.agentType ||
    CREDENTIAL_FIELDS[agentType]
      .filter((field) => field.plane === 'payload')
      .some((field) => payloadFieldValue(payload, field.name) !== payloadFieldValue(original.payload, field.name)) ||
    hasTypedSecret(secretInputs);

  /**
   * 내 기준(마지막 조회나 내 저장) 뒤 다른 관리자가 접속 대상을 바꿨고, 그 대상이 지금 보낼 것과도 다른가(WD-2011). 최신 문서를 읽지 못하면 거짓이다 —
   * 안내를 위한 조회라 덮어쓰기를 막지 않는다.
   */
  const wasTargetChangedByOther = useCallback(
    async (outgoing: Record<string, string>) => {
      try {
        const { data } = await api.get();
        if (data.agentType !== original.agentType) return false;
        const latest = toStringPayload(data.payload);
        return differsInTarget(latest, baselinePayloadRef.current) && differsInTarget(latest, outgoing);
      } catch {
        return false;
      }
    },
    [api, original.agentType],
  );

  const runSave = useCallback(async (options?: AiCredentialSaveOptions): Promise<boolean> => {
    // 현재 유형의 필드만 골라 보낸다. 다른 유형의 필드가 로컬 상태에 남아 있어도(정상적으로는
    // setAgentType 이 비우므로 없어야 한다) 여기서 다시 한번 CREDENTIAL_FIELDS 로 걸러 싣지 않는다.
    const fields = CREDENTIAL_FIELDS[agentType];
    const payloadOut: Record<string, string> = {};
    fields
      .filter((field) => field.plane === 'payload')
      .forEach((field) => {
        payloadOut[field.name] = payloadFieldValue(payload, field.name);
      });
    const secretOut: Record<string, string> = {};
    fields
      .filter((field) => field.plane === 'secret')
      .forEach((field) => {
        const typed = secretInputs[field.name];
        // 빈 값 = 유지(생략). 서버 계약상 ''는 "삭제"라, 실으면 손대지 않은 비밀이 저장 한 번에
        // 사라진다 — 이 폼에는 필드 단위 삭제 제스처가 없으므로 빈 문자열은 절대 보내지 않는다.
        if (typed && typed.trim() !== '') secretOut[field.name] = typed;
      });
    // 화면이 「설정됨」으로 보였는데 이번에 보내지 않는 비밀 — 저장 뒤에도 남아 있어야 한다.
    // 이 화면이 모르는 비밀 이름은 안내에 쓸 라벨이 없어 뺀다.
    const keptSecrets = fields
      .filter((field) => field.plane === 'secret' && !(field.name in secretOut))
      .map((field) => field.name)
      .filter((name) => agentType === original.agentType && secretFieldNames.includes(name));
    // 저장을 누른 뒤 이 폼이나 호출부의 값이 바뀌었는가 — 409 응답과 저장 성공 뒤 재조회가 함께 묻는다.
    const changedWhileSaving = () =>
      latestEditsRef.current !== edits || Boolean(options?.isStale?.() || options?.isModelEdited?.());
    let saveWarning: string | undefined;
    let savedUpdatedAt: Record<string, string> | undefined;
    const sent = { agentType, payload: payloadOut, secretInputs: secretOut };
    submittedRef.current = { ...sent, hostingDemoted };
    hostingChosenRef.current = false;
    // 덮어쓰면 상대의 접속 대상은 사라지고 키만 남는다 — 사라지기 전에 읽어 내 주소와 어긋날 수 있는지 본다.
    // 접속 대상은 opencode 에만 있어 다른 유형은 읽지 않는다.
    const mismatched =
      Boolean(options?.overwrite) &&
      agentType === 'opencode' &&
      keptSecrets.length > 0 &&
      (await wasTargetChangedByOther(payloadOut));
    try {
      // 모델은 함께 저장하라고 받았을 때만 싣는다(WD-778) — 키 자체가 없으면 서버는 자격증명만 저장한다.
      // 기준은 빈 객체여도 보낸다 — 필드를 빼면 서버가 비교 없이 덮어쓴다(WD-2011).
      const response = await api.put({
        agentType,
        payload: payloadOut,
        secret: secretOut,
        ...(options?.model !== undefined && { model: options.model }),
        ...(!options?.overwrite && {
          expectedUpdatedAt: options?.modelVersion
            ? { ...baseline, 'ai.model': options.modelVersion.expected }
            : baseline,
        }),
      });
      // 경고는 완전 검증은 못 했지만 저장은 한 경우에만 온다(PROVIDER_REJECTED 등, WD-52).
      saveWarning = response.data?.warning;
      // 기준을 저장 응답으로 먼저 옮긴다 — 아래 재조회가 실패해도 다음 저장이 자기 저장과 충돌하지 않는다.
      // `ai.model` 시각은 떼어 낸다 — 이 기준에 섞이면 이후 자격증명만 저장할 때도 남의 모델 변경에 거부된다(WD-2029).
      const { 'ai.model': modelUpdatedAt, ...ownUpdatedAt } = response.data?.updatedAtByKey ?? {};
      if (response.data?.updatedAtByKey) {
        savedUpdatedAt = ownUpdatedAt;
        setBaseline(ownUpdatedAt);
      }
      options?.modelVersion?.onSaved(modelUpdatedAt);
      baselinePayloadRef.current = payloadOut;
      // 되돌리기의 기준도 보낸 값으로 옮긴다 — 재조회가 실패했을 때 「되돌리기」가 저장 전 값을 되살리고, 다음 저장이 방금
      // 저장한 것을 알림 없이 되돌리지 않게. `configured` 는 서버가 답한 값만 담으므로 재조회에 맡긴다.
      setOriginal((prev) => ({ ...prev, agentType, payload: payloadOut }));
      // 비밀 이름도 새 문서의 것으로 맞춘다 — 유형을 바꿨으면 이전 유형의 비밀은 폐기됐다. 덮어썼으면 보내지 않은 비밀이 서버에
      // 남아 있는지 모르므로(상대가 유형을 바꿨다면 이미 없다) 재조회가 확인해 줄 때까지 「설정됨」으로 보이지 않는다.
      setSecretFieldNames([...(options?.overwrite ? [] : keptSecrets), ...Object.keys(secretOut)]);
      setConflictOpen(false);
      // 비밀을 새로 보냈으면 짝이 맞춰졌다. 아니면 이미 떠 있던 안내는 그대로 둔다.
      if (mismatched) setKeptSecretMismatch(true);
      else if (Object.keys(secretOut).length > 0) setKeptSecretMismatch(false);
    } catch (err) {
      // 편집 충돌은 토스트 없이 창으로 알린다 — 편집은 두고 어느 쪽을 남길지 사용자가 고른다.
      // 덮어쓰기도 서버의 검사와 저장 사이에 다른 저장이 끼면 409 일 수 있어 창을 다시 연다.
      if (isEditConflict(err)) {
        // 기다리는 동안 편집이 바뀌었으면(되돌리기 포함) 거부된 것은 옛 값이다 — 그대로 덮어쓰면 화면 검증과 유형 변경 확인을
        // 거치지 않은 값이 나가거나 아무것도 나가지 않으므로, 덮어쓰기를 권하지 않고 다시 저장하게 한다.
        if (changedWhileSaving()) {
          setConflictOpen(false);
          toast.info(STALE_CONFLICT_MESSAGE);
          return false;
        }
        if (options?.overwrite) toast.error(OVERWRITE_CONFLICT_MESSAGE);
        openConflict('save');
        return false;
      }
      // 서버 400(비밀 필수 규칙 등)의 한국어 메시지를 그대로 보여준다.
      const reason = extractApiError(err, '저장에 실패했습니다.');
      toast.error(options?.failureNote ? `${reason} ${options.failureNote}` : reason);
      return false;
    }

    // 쓰기는 성공했다 — 서버가 확정한 값으로 다시 시드한다(비밀 입력도 함께 비워진다). 누른 뒤 고친 것이 있으면
    // 그 입력은 남긴다(WD-2034).
    // 재조회가 실패해도 쓰기 자체는 이미 성공했으므로 아래에서 항상 true 를 돌려준다 — 실패는
    // staleNotice 로만 알린다(Ruling #42, fix round 1: save() 는 "쓰기가 성공했는가"를
    // 보고하지 "화면이 최신인가"를 보고하지 않는다).
    try {
      const saved = await fetchAndApply(() =>
        changedWhileSaving()
          ? {
              ...sent,
              original,
              updatedAtByKey: savedUpdatedAt,
              modelEdited: Boolean(options?.isModelEdited?.()),
              hostingChosen: hostingChosenRef.current,
            }
          : undefined,
      );
      const lost = keptSecrets.filter((name) => !saved.secretFieldNames.includes(name));
      // WD-52: 경고가 있으면 "저장했습니다" 로 뭉개지 않고 서버 메시지를 그대로 보여준다.
      if (saveWarning) toast.warning(saveWarning);
      if (lost.length > 0) {
        // 서버는 opencode 의 키 없는 저장을 받는다 — 성공으로만 알리면 AI 호출이 실패할 때에야 드러난다(WD-2011).
        setLostSecrets({ agentType, names: lost });
        toast.error(lostSecretMessage(agentType, lost));
      } else if (mismatched) {
        toast.error(KEPT_SECRET_TARGET_NOTICE);
      } else if (!saveWarning) {
        toast.success('저장했습니다.');
      }
    } catch {
      // 저장은 성공했고 다시 읽기가 실패했다. 보낸 그대로인 비밀은 이미 저장됐으니 칸을 비운다(WD-2029) — 남겨 두면 미저장으로 보여
      // 다음 저장·덮어쓰기가 다시 보내고, 그사이 남이 바꾼 키를 덮는다. 기다리는 동안 새로 입력한 값은 남긴다.
      setSecretInputsState((prev) =>
        Object.fromEntries(Object.entries(prev).filter(([name, value]) => value !== secretOut[name])),
      );
      // SMTP/AI 다른 탭과 같은 문구.
      const message =
        '저장은 완료됐지만 화면을 다시 읽지 못했습니다. 지금 보이는 값은 서버 상태와 다를 수 있습니다 — 새로고침하세요.';
      setStaleNotice(message);
      toast.error(message);
    }
    return true;
  }, [
    api,
    agentType,
    original,
    payload,
    secretInputs,
    hostingDemoted,
    edits,
    secretFieldNames,
    baseline,
    fetchAndApply,
    openConflict,
    wasTargetChangedByOther,
  ]);

  // 어느 길로 끝나든 「저장 중」 기록을 지운다 — 남으면 다음 유형 전환이 옛 저장 값을 되살린다.
  const save = useCallback(
    async (options?: AiCredentialSaveOptions) => {
      try {
        return await runSave(options);
      } finally {
        submittedRef.current = null;
      }
    },
    [runSave],
  );

  const handleConflictReload = useCallback(
    async (
      alongside?: () => Promise<(credentialChanged: boolean) => void>,
      options?: { alongsideConflict?: boolean },
    ) => {
      const { isStale } = captureConflict();
      // 충돌한 것이 다른 자원뿐이면 자격증명 조회 실패가 그 반영을 막지 않는다 — null 로 받아 아래에서 알린다.
      const fetchCredential = () => (options?.alongsideConflict ? api.get().catch(() => null) : api.get());
      try {
        // load() 를 쓰지 않는다 — isLoading 이 충돌 창을 언마운트한다.
        const [fetched, applyAlongside] = await Promise.all([fetchCredential(), alongside?.()]);
        if (isStale()) return;
        const changed =
          fetched !== null && (!options?.alongsideConflict || !isSameVersions(fetched.data.updatedAtByKey ?? {}, baseline));
        // 저장 뒤 재조회가 실패해 낡아 있던 화면(staleNotice)은 시각이 같아도 맞춘다 — 그래야 낡음 안내도 사라진다.
        if (fetched && (changed || staleNotice)) applyFetched(fetched.data);
        if (changed) setKeptSecretMismatch(false);
        applyAlongside?.(changed);
        // 처음부터 읽지 못했거나 볼 권한이 없으면 화면이 이미 그렇게 알리고 있다.
        if (!fetched && !loadFailed && !isLocked) {
          setStaleNotice(CREDENTIAL_RELOAD_FAILED_MESSAGE);
          toast.error(CREDENTIAL_RELOAD_FAILED_MESSAGE);
        }
        setConflictOpen(false);
      } catch (error) {
        if (isStale()) return;
        handleApiError(error, '최신 내용을 불러오지 못했습니다.');
      }
    },
    [api, applyFetched, baseline, captureConflict, isLocked, loadFailed, staleNotice],
  );

  /**
   * 로컬 편집을 마지막 `original` 스냅샷으로 되돌린다(Ruling #41, fix round 1) — 인터페이스
   * `reset` 주석 참고. 네트워크 호출 없이 즉시 반영된다.
   */
  const reset = useCallback(() => {
    hostingChosenRef.current = false;
    setAgentTypeState(original.agentType);
    setPayloadState(original.payload);
    setSecretInputsState({});
    setHostingDemoted(false);
    invalidateModels();
  }, [original, invalidateModels]);

  return {
    isLoading,
    loadFailed,
    isLocked,
    configured: original.configured,
    agentType,
    savedAgentType: original.agentType,
    typeChanged: hasTypeChangedFromSaved(agentType, original.agentType, original.configured),
    setAgentType,
    payload,
    setPayloadField,
    hostingDemoted,
    canKeepSavedSelfHosted,
    savedHosting: normalizeHosting(original.payload.hosting),
    secretInputs,
    setSecretInput,
    secretFieldNames: visibleSecretFieldNames,
    models,
    loadModels,
    modelsError,
    baseUrlError,
    canLoadModels,
    isLoadingModels,
    hasUnsavedInput,
    edits,
    save,
    staleNotice,
    secretNotice:
      lostSecrets && lostSecrets.agentType === agentType
        ? lostSecretMessage(lostSecrets.agentType, lostSecrets.names)
        : keptSecretMismatch && agentType === original.agentType
          ? KEPT_SECRET_TARGET_NOTICE
          : null,
    reset,
    restoreSubmitted,
    // 최초 조회와 같은 경로(`load`)를 그대로 내준다 — 실패 처리(loadFailed/isLocked)도 같다.
    reload: load,
    refresh,
    baseline,
    conflictOpen,
    conflictAction,
    setConflictOpen,
    openConflict,
    handleConflictReload,
  };
}
