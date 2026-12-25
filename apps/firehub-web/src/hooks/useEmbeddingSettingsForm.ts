import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';

import {
  embeddingApi,
  type EmbeddingConfigRequest,
  type EmbeddingConfigView,
  type EmbeddingImpact,
  type EmbeddingProviderType,
  type EmbeddingStatus,
} from '../api/embedding';
import { type FieldErrors, focusFirstError, withoutKeys } from '../lib/api-connection-form';
import { extractApiError, handleApiError, isEditConflict, OVERWRITE_CONFLICT_MESSAGE } from '../lib/api-error';
import type { HostingLocation } from '../lib/hosting-location';
import { isSameTransportTarget, normalizeHosting } from '../lib/hosting-location';
import { EMBEDDING_STATUS_KEY, useEmbeddingStatus, useReindexAllEmbeddings } from './queries/useEmbedding';
import { EMBEDDING_CONFIG_KEY, useEmbeddingConfig, useSaveEmbeddingConfig } from './queries/useEmbeddingSettings';
import { usePlatformDbFeatures } from './queries/usePlatformDbCapabilities';
import { useConflictReload } from './useConflictReload';

/** 임베딩 provider 폼 값. */
export interface EmbeddingForm {
  provider: EmbeddingProviderType;
  model: string;
  baseUrl: string;
  apiKey: string;
  /** 공급자 호스팅 위치 선언(S3 §5-5). 기본 외부. */
  hosting: HostingLocation;
}

// 미설정 테넌트의 시작 폼. 기본값을 "적용 중인 값"처럼 보이지 않게 모델·주소는 비워 둔다. 호스팅은 기본 외부(fail-safe).
const EMPTY: EmbeddingForm = { provider: 'OLLAMA', model: '', baseUrl: '', apiKey: '', hosting: 'EXTERNAL' };

// 서버 설정 → 폼. 키는 값으로 내려오지 않으므로 항상 빈 칸에서 시작한다(비우면 유지).
function toForm(config: EmbeddingConfigView): EmbeddingForm {
  if (!config.configured) return EMPTY;
  return {
    provider: config.provider ?? 'OLLAMA',
    model: config.model ?? '',
    baseUrl: config.baseUrl ?? '',
    apiKey: '',
    hosting: normalizeHosting(config.hosting),
  };
}

// 저장 요청 뒤 입력이 바뀌어 저장을 멈췄을 때의 안내(#716).
const STALE_SAVE_MESSAGE = '저장 중 입력이 바뀌어 저장하지 않았습니다. 다시 저장하세요.';

/**
 * 필수 칸 빈 값 오류의 칸 key(WD-862) — 오류 맵 자체는 공용 {@link FieldErrors} 로 쓴다.
 * 칸별로 따로 둬 여러 칸이 한꺼번에 비어도 각 칸 아래에 보인다(WD-643 다중 오류 규칙).
 */
export type EmbeddingFieldKey = 'model' | 'baseUrl';

/**
 * 빈 값 검사 대상 칸과 그 화면 순서(WD-862·WD-643) — `blockIfBlank` 가 이 칸들을 검사하고,
 * 공용 {@link focusFirstError} 가 같은 순서로 첫 오류 칸을 고른다.
 */
const EMBEDDING_FIELD_ORDER: readonly EmbeddingFieldKey[] = ['model', 'baseUrl'];

/** 칸 key → 입력 element id — 공용 {@link focusFirstError} 가 포커스할 대상. */
const EMBEDDING_FIELD_ID: Record<EmbeddingFieldKey, string> = {
  model: 'embedding-model',
  baseUrl: 'embedding-base-url',
};

export type EmbeddingTestState =
  | { ok: true; dimension: number }
  | { ok: false; message: string }
  | null;

/** 저장 확인 창에 필요한 값 — 클라이언트가 먼저 잰 차원과 영향도(서버 PUT 은 다시 probe 한다). */
export interface EmbeddingPendingSave {
  request: EmbeddingConfigRequest;
  dimension: number;
  impact: EmbeddingImpact;
}

/** 임베딩 탭이 그리는 데 필요한 전부. */
export interface EmbeddingSettingsFormState {
  isLoading: boolean;
  /** 설정 조회 자체가 실패했는가 — 탭은 편집 가능한 빈 폼 대신 재시도 화면을 그린다. */
  isError: boolean;
  retryLoad: () => void;
  config: EmbeddingConfigView | undefined;
  status: EmbeddingStatus | undefined;
  form: EmbeddingForm;
  hasChanges: boolean;
  /**
   * provider·Base URL 이 바뀌어 자체 호스팅 선언을 외부로 되돌렸는가. 서버도 전송 대상이 바뀌면 선언을 유지하지 않으므로
   * (231008d7) 화면이 먼저 같은 결과를 보여 주고 그 사실을 알린다.
   */
  hostingDemoted: boolean;
  /** 저장된 자체 호스팅 선언을 같은 전송 대상 그대로 유지하는 상태인가 — 이때는 security:settings 없이도 서버가 허용한다. */
  canKeepSavedSelfHosted: boolean;
  testState: EmbeddingTestState;
  /** 비운 채 연결 테스트·저장을 눌렀을 때 빈 칸별 안내(WD-862). 그 칸을 고치면 그 칸 것만 사라진다. */
  fieldErrors: FieldErrors<EmbeddingFieldKey>;
  pending: EmbeddingPendingSave | null;
  busy: boolean;
  isSaving: boolean;
  isReindexing: boolean;
  setField: (patch: Partial<EmbeddingForm>) => void;
  handleTest: () => Promise<void>;
  handleSave: () => Promise<void>;
  confirmPendingSave: () => void;
  cancelPendingSave: () => void;
  handleReindexAll: () => void;
  /** 저장이 편집 충돌(409 EDIT_CONFLICT)로 거부돼 충돌 창이 열려 있는가(WD-2011). */
  conflictOpen: boolean;
  setConflictOpen: (open: boolean) => void;
  /** 충돌 창 「다시 불러오기」 — 최신 값·기준으로 다시 시드하고 내 편집을 버린다. 실패하면 창을 둔 채 알린다. */
  handleConflictReload: () => Promise<void>;
  /** 충돌 창 「덮어쓰기」 — 거부된 그 요청을 기준 없이 저장한다(연결 확인·재임베딩 확인은 이미 했다). */
  handleConflictOverwrite: () => Promise<void>;
}

/**
 * 임베딩 설정 탭의 폼 상태 기계(#713 리뷰 fix round 1) — SMTP/AI 분류 탭과 같은 패턴으로
 * <b>인스턴스를 `SettingsPage` 가 소유한다</b>. Radix `TabsContent` 는 비활성 탭을 언마운트하므로,
 * 탭 컴포넌트가 이 상태를 직접 소유하면 다른 탭에 다녀오는 순간 입력한 모델·키가 경고 없이
 * 사라진다(이슈 #86 의 재발) — `useSmtpSettingsForm` 도 같은 이유로 페이지에 산다.
 *
 * <b>조회 실패는 종단 상태다.</b> `isError` 를 삼키고 빈 폼을 그리면 "미설정"으로 오인해 저장으로
 * 기존 설정을 덮어쓸 수 있다 — 탭은 이 값을 보고 편집 폼 대신 재시도 화면을 그려야 한다.
 */
export function useEmbeddingSettingsForm(): EmbeddingSettingsFormState {
  const { data: config, isLoading, isError, refetch } = useEmbeddingConfig();
  const save = useSaveEmbeddingConfig();
  // WD-495: 벡터 검색이 꺼진 설치본(Tibero)은 탭이 안내만 보이고 현황을 그리지 않는다 — 진행률 폴링(3초)을 멈춘다.
  // 조회 중·실패면 켜짐이라 PG 설치본은 그대로 폴링한다. 설정 조회·저장·dirty 흐름은 현황과 무관해 건드리지 않는다.
  const { vectorSearch } = usePlatformDbFeatures();
  const { data: status } = useEmbeddingStatus({ enabled: vectorSearch });
  const reindex = useReindexAllEmbeddings();

  const [form, setForm] = useState<EmbeddingForm>(EMPTY);
  // dirty 판정 기준 — 서버에서 마지막으로 확정된(또는 방금 저장에 성공한) 값.
  const [original, setOriginal] = useState<EmbeddingForm>(EMPTY);
  const [testState, setTestState] = useState<EmbeddingTestState>(null);
  const [pending, setPending] = useState<EmbeddingPendingSave | null>(null);
  const [busy, setBusy] = useState(false);
  const [hostingDemoted, setHostingDemoted] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors<EmbeddingFieldKey>>({});
  // 편집 충돌의 기준(WD-2011) — 폼을 시드한 응답과 저장 응답에서만 옮긴다. 백그라운드 재조회로 바뀐 `config` 의 시각을
  // 쓰면 화면은 옛 값인데 기준만 새것이라 충돌을 놓친다.
  const [baseline, setBaseline] = useState<Record<string, string>>({});
  const [conflictOpen, setConflictOpen] = useState(false);
  // 충돌로 거부된 저장 — 「덮어쓰기」가 같은 요청을 다시 보낸다.
  const rejectedRef = useRef<{ request: EmbeddingConfigRequest; seq: number } | null>(null);
  // 「다시 불러오기」 조회 중 창을 닫으면 늦게 온 응답·실패를 버린다
  const { fetchLatest } = useConflictReload(conflictOpen);
  const queryClient = useQueryClient();

  // 서버 응답 하나를 폼·dirty 기준·충돌 기준에 함께 반영한다 — 최초 시드와 충돌 「다시 불러오기」가 쓴다.
  const applySnapshot = useCallback((snapshot: EmbeddingConfigView) => {
    const seeded = toForm(snapshot);
    setForm(seeded);
    setOriginal(seeded);
    // 시각은 받은 문자열 그대로 둔다 — Date 를 거치면 마이크로초가 잘려 늘 충돌한다.
    setBaseline(snapshot.updatedAtByKey ?? {});
  }, []);

  // 최초 성공 로드 때 한 번만 시드한다(useSmtpSettingsForm 의 didInitialLoad 와 같은 규칙) — config 가 바뀔
  // 때마다 시드하면 백그라운드 재조회(창 포커스·무효화)가 편집 중인 입력과 dirty 를 조용히 덮어쓴다. 저장 성공
  // 뒤의 폼·기준값은 commitSave 가 직접 갱신한다. 데이터가 있을 때만 표식을 세우므로 조회 실패 → 재시도로
  // 처음 성공한 로드도 시드된다.
  const didInitialLoad = useRef(false);
  useEffect(() => {
    if (!config || didInitialLoad.current) return;
    didInitialLoad.current = true;
    applySnapshot(config);
  }, [config, applySnapshot]);

  // 폼 값 세대(#716) — 입력이 바뀔 때마다 올린다. 연결 테스트·저장은 시작할 때의 세대를 기억했다가 응답이
  // 도착했을 때 세대가 달라졌으면(=요청 이후 사용자가 입력을 고쳤으면) 그 응답을 지금 폼의 결과로 쓰지 않는다.
  // setField 가 이미 도착한 결과만 지울 수 있고 진행 중 요청의 늦은 응답은 막지 못하기 때문이다.
  const formSeqRef = useRef(0);

  // 입력이 바뀌면 직전 연결 테스트 결과는 더 이상 이 폼 값의 결과가 아니다 — 지워서 "연결 성공 · N차원"이
  // 바뀐 주소·모델에 대한 것처럼 보이지 않게 한다. 세대도 올려 진행 중 요청의 늦은 응답이 다시 채우지 못하게 한다.
  // 전송 대상(provider·Base URL)이 저장값과 다른가 — api EmbeddingConfigService.targetChanged 와 같은 규칙(미설정은 "바뀜",
  // Base URL 은 앞뒤 공백·끝 슬래시 무시). 모델은 목적지를 바꾸지 않으므로 보지 않는다.
  const isTargetChanged = useCallback(
    (f: EmbeddingForm) =>
      !config?.configured || f.provider !== original.provider || !isSameTransportTarget(f.baseUrl, original.baseUrl),
    [config?.configured, original],
  );

  const setField = useCallback(
    (patch: Partial<EmbeddingForm>) => {
      formSeqRef.current += 1;
      // 한 이벤트에 한 번 불리는 입력 핸들러라 클로저의 form 으로 다음 값을 계산한다 — 호스팅 강등을 같은 갱신에 묶는다.
      const next: EmbeddingForm = { ...form, ...patch };
      if ('hosting' in patch) {
        setHostingDemoted(false);
      } else if (
        ('provider' in patch || 'baseUrl' in patch) &&
        next.hosting === 'SELF_HOSTED' &&
        isTargetChanged(next)
      ) {
        // 자체 호스팅 선언은 "그 목적지"에 대한 것이라 목적지가 바뀌면 유지하지 않는다 — 그대로 실어 보내면 권한 없는
        // 사용자는 403, 있는 사용자는 확인 창 없는 새 선언이 된다.
        next.hosting = 'EXTERNAL';
        setHostingDemoted(true);
      }
      setForm(next);
      setTestState(null);
      // 고친 칸의 빈 값 안내만 지운다(WD-862) — 다른 빈 칸의 안내는 그 칸을 채울 때까지 남긴다.
      // 복사·삭제 대신 공용 withoutKeys 를 쓴다 — 지울 오류가 없으면 같은 참조를 돌려
      // 키 입력마다 새 객체로 다시 그리는 것을 막는다(WD-643 과 같은 규칙 한 곳).
      const changed = EMBEDDING_FIELD_ORDER.filter((key) => key in patch);
      setFieldErrors((prev) => withoutKeys(prev, ...changed));
    },
    [form, isTargetChanged],
  );

  const canKeepSavedSelfHosted =
    !!config?.configured && original.hosting === 'SELF_HOSTED' && !isTargetChanged(form);

  const hasChanges =
    form.provider !== original.provider ||
    form.model !== original.model ||
    form.baseUrl !== original.baseUrl ||
    form.apiKey !== original.apiKey ||
    form.hosting !== original.hosting;

  // 빈 키는 보내지 않는다 — 서버 계약상 "생략 = 기존 키 유지"다.
  const buildRequest = (): EmbeddingConfigRequest => ({
    provider: form.provider,
    model: form.model.trim(),
    baseUrl: form.baseUrl.trim(),
    ...(form.provider === 'OPENAI' && form.apiKey ? { apiKey: form.apiKey } : {}),
    // 생략하면 서버가 대상 변경 여부로 유지/외부를 정한다 — 화면과 저장 결과가 어긋나지 않게 항상 지금 선택값을 싣는다.
    hosting: form.hosting,
  });

  /**
   * 모델·Base URL 이 비었는지(trim 후) 검사한다(WD-862). 서버도 거절하지만 화면이 먼저 칸 단위로 알려 주면
   * 불필요한 외부 호출(probe)을 막고 어느 칸이 문제인지 바로 보인다. 비었으면 오류를 채우고 결과 줄을 지운 뒤
   * 첫 빈 칸(모델 → Base URL 순)에 포커스를 옮겨 true 를 돌려준다 — 호출자는 API 를 부르지 않고 멈춘다.
   */
  const blockIfBlank = (): boolean => {
    const errors: FieldErrors<EmbeddingFieldKey> = {};
    if (!form.model.trim()) errors.model = '모델을 입력하세요';
    if (!form.baseUrl.trim()) errors.baseUrl = 'Base URL 을 입력하세요';
    if (!errors.model && !errors.baseUrl) return false;
    setFieldErrors(errors);
    setTestState(null);
    // 첫 빈 칸 고르기·포커스는 공용 focusFirstError 가 한다(WD-643 포커스 규칙 한 곳).
    // 타이밍만 미룬다 — 오류가 렌더돼 aria-describedby 가 붙은 뒤에 포커스해야 스크린리더가 안내 문구를 함께 읽는다.
    setTimeout(() => focusFirstError(EMBEDDING_FIELD_ORDER, errors, EMBEDDING_FIELD_ID), 0);
    return true;
  };

  const handleTest = async () => {
    if (blockIfBlank()) return;
    const seq = formSeqRef.current;
    setBusy(true);
    try {
      const { data } = await embeddingApi.testConfig(buildRequest());
      // 요청 뒤 입력이 바뀌었으면 이 결과는 옛 값의 것이다 — 결과 줄에 붙이지 않는다(#716).
      if (seq !== formSeqRef.current) return;
      setTestState({ ok: true, dimension: data.dimension });
    } catch (e) {
      if (seq !== formSeqRef.current) return;
      setTestState({ ok: false, message: extractApiError(e, '연결 테스트에 실패했습니다.') });
    } finally {
      setBusy(false);
    }
  };

  /**
   * 저장 PUT 을 보내고 dirty 기준값을 저장된 값으로 옮긴다.
   * @param seq 저장을 시작할 때의 폼 세대. PUT 이 도는 동안 사용자가 입력을 고쳤다면(세대 불일치) 기준값만
   *            옮기고 폼은 덮어쓰지 않는다 — 고친 입력이 조용히 사라지지 않고 미저장 편집으로 남게 한다(#716).
   * @param overwrite 충돌 창의 「덮어쓰기」 — 기준을 보내지 않아 서버가 비교 없이 저장한다.
   */
  const commitSave = async (request: EmbeddingConfigRequest, seq: number, overwrite = false) => {
    let response: EmbeddingConfigView;
    try {
      // 기준은 빈 객체여도 보낸다 — 필드를 빼면 서버가 비교 없이 덮어쓴다(WD-2011).
      response = await save.mutateAsync(overwrite ? request : { ...request, expectedUpdatedAt: baseline });
    } catch (e) {
      // 편집 충돌은 토스트 없이 창으로 알린다 — 덮어쓰기도 서버의 검사와 저장 사이에 다른 저장이 끼면 409 일 수 있다.
      if (!isEditConflict(e)) throw e;
      setPending(null);
      // 요청 뒤 입력이 바뀌었으면 거부된 것은 옛 값이다 — 덮어쓰기를 권하지 않고 다시 저장하게 한다(#716).
      if (seq !== formSeqRef.current) {
        setConflictOpen(false);
        toast.info(STALE_SAVE_MESSAGE);
        return;
      }
      rejectedRef.current = { request, seq };
      // 덮어쓰기까지 거부되면 창이 그대로라 토스트로 알린다(첫 충돌은 창만).
      if (overwrite) toast.error(OVERWRITE_CONFLICT_MESSAGE);
      setConflictOpen(true);
      return;
    }
    // 다음 저장의 기준은 방금 저장한 응답의 것이다 — 재조회를 기다리면 자기 저장과 충돌할 수 있다.
    setBaseline(response.updatedAtByKey ?? {});
    setConflictOpen(false);
    toast.success('임베딩 설정을 저장했습니다');
    setPending(null);
    // 저장 성공 즉시 dirty 를 해제한다(재조회를 기다리지 않는다 — 재조회가 실패해도 이 사실은 참이다).
    const saved: EmbeddingForm = {
      provider: request.provider,
      model: request.model,
      baseUrl: request.baseUrl,
      apiKey: '',
      hosting: normalizeHosting(request.hosting),
    };
    if (seq === formSeqRef.current) {
      setForm(saved);
      setHostingDemoted(false);
    }
    setOriginal(saved);
  };

  const handleSave = async () => {
    if (blockIfBlank()) return;
    const request = buildRequest();
    const seq = formSeqRef.current;
    // 요청 뒤 입력이 바뀌었는가 — 그렇다면 이 저장은 지금 화면의 값에 대한 것이 아니다(#716).
    const isStale = () => seq !== formSeqRef.current;
    setBusy(true);
    try {
      const probe = await embeddingApi.testConfig(request).then(
        (r) => r.data,
        (e: unknown) => {
          // 저장 흐름의 probe 실패도 연결 테스트 실패다 — 결과 줄을 실패로 바꿔 직전 "연결 성공"이 남지 않게 한다.
          // 단, 입력이 이미 바뀌었으면 옛 값의 실패를 새 입력의 결과처럼 붙이지 않는다.
          if (!isStale()) {
            setTestState({ ok: false, message: extractApiError(e, '연결 테스트에 실패했습니다.') });
          }
          throw e;
        },
      );
      // probe 가 도는 동안 입력이 바뀌었으면 옛 값으로 저장하지 않고 멈춘다 — 사용자가 고친 값이 요청 당시 값으로
      // 덮어써지거나, 화면과 다른 값이 저장되는 것을 막는다. 조용한 무동작이 되지 않게 이유를 알린다.
      if (isStale()) {
        toast.info(STALE_SAVE_MESSAGE);
        return;
      }
      setTestState({ ok: true, dimension: probe.dimension });
      const { data: impact } = await embeddingApi.getImpact({
        model: request.model,
        dimension: probe.dimension,
      });
      if (isStale()) {
        toast.info(STALE_SAVE_MESSAGE);
        return;
      }
      if (impact.chunks + impact.datasets + impact.rowSearchIndexes > 0) {
        setPending({ request, dimension: probe.dimension, impact });
      } else {
        await commitSave(request, seq);
      }
    } catch (e) {
      // probe·영향도·PUT 어느 단계가 실패했든, 요청 뒤 입력이 바뀌었으면 그 실패 사유는 옛 값의 것이다 — 서버
      // 문구를 지금 화면의 입력 옆에 띄우지 않고, 성공 분기와 같은 재저장 안내로 통일한다(#716 회귀).
      if (isStale()) {
        toast.info(STALE_SAVE_MESSAGE);
        return;
      }
      toast.error(extractApiError(e, '임베딩 설정을 저장하지 못했습니다.'));
    } finally {
      setBusy(false);
    }
  };

  const confirmPendingSave = () => {
    if (!pending) return;
    // 확인 창이 열려 있는 동안은 모달이 입력을 막으므로 지금 세대가 곧 확인한 값의 세대다.
    commitSave(pending.request, formSeqRef.current).catch((e) =>
      toast.error(extractApiError(e, '임베딩 설정을 저장하지 못했습니다.')),
    );
  };

  const cancelPendingSave = () => setPending(null);

  const handleReindexAll = () => reindex.mutate();

  const handleConflictOverwrite = async () => {
    const rejected = rejectedRef.current;
    if (!rejected) return;
    try {
      await commitSave(rejected.request, rejected.seq, true);
    } catch (e) {
      // 충돌이 아닌 실패는 창을 둔 채 알린다 — 다시 누르거나 편집으로 돌아갈 수 있다.
      toast.error(extractApiError(e, '임베딩 설정을 저장하지 못했습니다.'));
    }
  };

  const handleConflictReload = async () => {
    let latest: EmbeddingConfigView | undefined;
    try {
      // react-query 의 refetch 를 쓰지 않는다 — 실패하면 isError 가 서서 탭이 조회 실패 화면으로 바뀌고 창과 편집이 사라진다.
      latest = await fetchLatest(EMBEDDING_CONFIG_KEY, async () => (await embeddingApi.getConfig()).data);
    } catch (e) {
      handleApiError(e, '최신 내용을 불러오지 못했습니다.');
      return;
    }
    // 조회 중 창을 닫았으면 폼을 건드리지 않는다
    if (!latest) return;
    // 다른 관리자가 모델을 바꿨으면 재임베딩 현황도 옛것이다
    void queryClient.invalidateQueries({ queryKey: EMBEDDING_STATUS_KEY });
    formSeqRef.current += 1;
    applySnapshot(latest);
    setTestState(null);
    setFieldErrors({});
    setHostingDemoted(false);
    setConflictOpen(false);
  };

  return {
    isLoading,
    isError,
    retryLoad: () => void refetch(),
    config,
    status,
    form,
    hasChanges,
    hostingDemoted,
    canKeepSavedSelfHosted,
    testState,
    fieldErrors,
    pending,
    busy,
    isSaving: save.isPending,
    isReindexing: reindex.isPending,
    setField,
    handleTest,
    handleSave,
    confirmPendingSave,
    cancelPendingSave,
    handleReindexAll,
    conflictOpen,
    setConflictOpen,
    handleConflictReload,
    handleConflictOverwrite,
  };
}
