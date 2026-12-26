package com.smartfirehub.pipeline.service;

import com.smartfirehub.apiconnection.service.ApiConnectionReader;
import com.smartfirehub.dataset.dto.DatasetColumnResponse;
import com.smartfirehub.dataset.repository.DatasetColumnRepository;
import com.smartfirehub.dataset.service.DataTableService;
import com.smartfirehub.dataset.storage.DataStoreBackend;
import com.smartfirehub.dataset.storage.DataStoreResolver;
import com.smartfirehub.dataset.storage.DataTableNames;
import com.smartfirehub.dataset.storage.DataTableStore;
import com.smartfirehub.global.dto.PageResponse;
import com.smartfirehub.global.exception.EditConflictException;
import com.smartfirehub.global.json.JsonConversions;
import com.smartfirehub.global.tenant.DataSchema;
import com.smartfirehub.pipeline.dto.*;
import com.smartfirehub.pipeline.exception.PipelineExecutionActiveException;
import com.smartfirehub.pipeline.exception.PipelineNameConflictException;
import com.smartfirehub.pipeline.exception.PipelineNotFoundException;
import com.smartfirehub.pipeline.exception.UnsafePythonScriptException;
import com.smartfirehub.pipeline.exception.UnsafeSqlException;
import com.smartfirehub.pipeline.repository.PipelineExecutionRepository;
import com.smartfirehub.pipeline.repository.PipelineExecutionRepository.ActiveExecutionState;
import com.smartfirehub.pipeline.repository.PipelineRepository;
import com.smartfirehub.pipeline.repository.PipelineStepRepository;
import com.smartfirehub.pipeline.repository.TriggerRepository;
import com.smartfirehub.pipeline.service.executor.ApiCallException;
import com.smartfirehub.pipeline.service.executor.ApiCallExecutor;
import com.smartfirehub.pipeline.service.executor.RedirectFollower;
import com.smartfirehub.pipeline.service.step.MySqlStepDialect;
import com.smartfirehub.pipeline.service.validator.PythonScriptValidator;
import com.smartfirehub.pipeline.service.validator.SqlValidator;
import com.smartfirehub.securitylevel.access.Clearance;
import com.smartfirehub.securitylevel.access.ClearanceResolver;
import com.smartfirehub.securitylevel.access.DatasetAccessGuard;
import com.smartfirehub.securitylevel.access.DatasetAction;
import com.smartfirehub.securitylevel.access.SqlAccessMode;
import com.smartfirehub.securitylevel.access.SqlAccessResult;
import com.smartfirehub.securitylevel.ai.AiCall;
import com.smartfirehub.securitylevel.ai.AiCallContext;
import com.smartfirehub.securitylevel.ai.AiHostingResolver;
import com.smartfirehub.securitylevel.repository.DatasetAccessRepository.StepDataset;
import com.smartfirehub.user.repository.UserRepository;
import java.math.BigDecimal;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.Set;
import java.util.function.BooleanSupplier;
import java.util.function.Predicate;
import java.util.function.UnaryOperator;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.ObjectMapper;

@Slf4j
@Service
@RequiredArgsConstructor
public class PipelineService {

  private static final Set<String> VALID_OUTPUT_COLUMN_TYPES =
      Set.of("TEXT", "INTEGER", "DECIMAL", "BOOLEAN", "DATE", "TIMESTAMP");
  private static final Set<String> VALID_ON_ERROR = Set.of("CONTINUE", "RETRY_BATCH", "FAIL_STEP");

  // 스텝 출력 컬럼 저장 검증 문구(WD-154) — 웹 편집기(usePipelineValidation)와 같은 문장을 쓴다. 서버는 앞에 「스텝 '<이름>': 」을 붙인다.
  static final String EMPTY_MAPPING_ROW_MESSAGE = "비어 있는 매핑 행이 있습니다 — 채우거나 삭제하세요";
  static final String TARGET_COLUMN_REQUIRED_MESSAGE = "대상 컬럼 이름을 입력하세요";
  static final String SOURCE_FIELD_REQUIRED_MESSAGE = "응답 필드를 입력하세요";
  static final String OUTPUT_COLUMN_NAME_REQUIRED_MESSAGE = "출력 컬럼 이름을 입력하세요";
  static final String INVALID_COLUMN_NAME_MESSAGE = "컬럼 이름은 영문 소문자로 시작하고 영문 소문자·숫자·밑줄만 쓸 수 있습니다: ";
  static final String MISSING_OUTPUT_COLUMN_MESSAGE = "출력 데이터셋에 없는 컬럼입니다: ";

  /**
   * 스텝이 참조한 API 연결이 현재 워크스페이스에서 보이지 않을 때의 저장 거절 문구(WD-176). 다른 워크스페이스의 연결과 없는 연결을 같은 문구·같은 400 으로
   * 거절해야 연결 번호의 존재 여부가 새지 않으므로, 연결 번호를 문구에 넣지 않는다.
   */
  static final String API_CONNECTION_NOT_FOUND_MESSAGE = "선택한 API 연결을 찾을 수 없습니다. 연결 목록에서 다시 선택하세요.";

  // "스텝 참조" 문법({{#N}}) — 실행 시점(PipelineAsyncRunner#resolveStepReferences)과 동일한 패턴을
  // 저장 시점 검증에도 적용해야 두 시점의 검증 대상이 일치한다 (#643).
  private static final Pattern STEP_REFERENCE_PATTERN = Pattern.compile("\\{\\{#(\\d+)\\}\\}");

  private final PipelineRepository pipelineRepository;
  private final PipelineStepRepository stepRepository;
  private final PipelineExecutionRepository executionRepository;
  private final PipelineExecutionService executionService;
  private final UserRepository userRepository;
  private final TriggerRepository triggerRepository;
  private final ObjectMapper objectMapper;

  /**
   * 테넌트 백엔드별 데이터 스키마·검증기 선택(WD-77, 스펙 §5.0). SQL 스텝 검증기와 {@code {{#N}}} 더미 한정 이름을 여기서 얻는다 — PG 테넌트는
   * 기존 검증기 빈·{@code DataSchema.qualify} 그대로라 러너와 같은 선택이 된다.
   */
  private final PipelineDataSchema pipelineDataSchema;

  /** 테넌트 백엔드의 DDL 저장소 — 자동 생성 출력 컬럼의 예약어 규칙(백엔드별, WD-564)을 TEMP 생성과 같게 얻는다. */
  private final DataStoreResolver dataStoreResolver;

  private final PythonScriptValidator pythonScriptValidator;
  private final DatasetColumnRepository columnRepository;
  private final PipelineSecurityGate pipelineSecurityGate;

  /** 상세 응답의 출력 데이터셋 이름 가시성(보안 등급) — 볼 수 없는 출력은 이름만 null(id 는 유지). */
  private final DatasetAccessGuard datasetAccessGuard;

  /** 실행 기록 조회자 자격(WD-27) — 원문 오류·로그를 보여 줄지 판정한다. */
  private final ClearanceResolver clearanceResolver;

  /** AI_CLASSIFY 입력 판정의 분류 공급자 호스팅(S3 §4.3) — 채팅이 아니라 실제로 분류를 맡을 공급자 기준이다. */
  private final AiHostingResolver aiHostingResolver;

  /** AI 대행 요청 판별(S3 §4.3) — 실행 기록 원문이 LLM 으로 갈 때 관련 데이터셋의 AI(+SHARE) 정책까지 본다. */
  private final AiCallContext aiCallContext;

  /**
   * 스텝이 만든 자동 생성 임시 데이터셋 정리(WD-170) — 파이프라인 삭제·스텝 제거 때 메타·물리 테이블을 데이터셋 삭제와 같은 경로({@code
   * DatasetService.deleteDataset})로 지운다.
   */
  private final TempDatasetService tempDatasetService;

  /** 스텝이 참조하는 API 연결이 현재 워크스페이스에서 보이는지 판정(WD-176) — RLS 가 걸린 조회다. */
  private final ApiConnectionReader apiConnectionReader;

  /** 파이프라인 생성·수정·삭제 감사 기록(WD-462). */
  private final PipelineAuditRecorder auditRecorder;

  /**
   * 수정 감사의 바뀐 항목 키 → 설명용 라벨(WD-462). 스텝은 무엇이 바뀌었든(추가·삭제·순서·SQL·설정) "steps" 하나로만 남긴다 — 코드·설정 값은 감사에
   * 싣지 않는다.
   */
  private static final Map<String, String> AUDIT_FIELD_LABELS =
      Map.of("name", "이름", "description", "설명", "isActive", "활성 여부", "steps", "스텝");

  /**
   * 원문 오류를 볼 수 없는 조회자에게 스텝·실행 오류 대신 보여 주는 고정 문구(WD-27). 원문(PG 오류)에는 숨김 테이블명·행 값이 실릴 수 있어 일부만 지우지 않고
   * 통째로 바꾼다. 판정 근거가 없어 가린 경우(숨김 데이터셋이 실제로 없을 수도 있음)에도 사실과 어긋나지 않도록 중립 문구로 둔다.
   */
  public static final String WITHHELD_STEP_ERROR_MESSAGE =
      "이 스텝의 상세 오류는 관련 데이터를 볼 수 있는 사용자에게만 표시됩니다.";

  /** 실행 단위 오류(스텝 밖 최상위 예외)용 가림 문구 — 특정 스텝 오류가 아니므로 "이 스텝의" 대신 "이 실행의" 로 둔다(WD-27). */
  public static final String WITHHELD_EXECUTION_ERROR_MESSAGE =
      "이 실행의 상세 오류는 관련 데이터를 볼 수 있는 사용자에게만 표시됩니다.";

  /**
   * 이름 중복 409 의 사용자 안내 문구(WD-112). 웹이 서버 message 를 그대로 토스트로 보여 주므로 한국어 안내 문장으로 쓴다 — 예전엔 "Pipeline
   * with name '…' already exists" 영어 원문이 그대로 노출됐다. 생성·수정이 같은 문구를 쓰도록 한곳에 둔다.
   */
  static String duplicateNameMessage(String name) {
    return "같은 이름의 파이프라인이 이미 있습니다: '" + name + "'. 다른 이름을 입력하세요.";
  }

  @Transactional
  public PipelineDetailResponse createPipeline(CreatePipelineRequest request, Long userId) {
    // 이름 중복 검사 — 동일 이름의 파이프라인이 존재하면 409 반환 (#181)
    if (pipelineRepository.existsByName(request.name())) {
      throw new PipelineNameConflictException(duplicateNameMessage(request.name()));
    }

    // 스텝 0개 저장 거절(WD-1185) — 스텝 없는 파이프라인은 실행할 수 없다. 이름 중복 409 뒤, 형태 검사 앞.
    if (request.steps() == null || request.steps().isEmpty()) {
      throw new IllegalArgumentException(STEPS_REQUIRED_MESSAGE);
    }

    // 스텝 형태(null 원소·SQL 빈 스크립트) 검사(WD-585) — 이름 중복 409 뒤, DAG 검증 앞. DAG 검증이 null 원소에서 NPE(500)로
    // 터졌다.
    validateStepShapes(request.steps());

    // Validate DAG (cycle detection) — 스텝 이름(빈 값·중복)·선행 스텝 참조·순환을 함께 본다(WD-586·WD-547).
    executionService.validateDAG(request.steps());
    // 스크립트 유형 사전 검증(WD-547) — 파이프라인 행을 만들기 전에 거부해야 아무것도 남지 않는다. 내용(빈 스크립트) 검사는 WD-585 담당.
    validateStepScripts(request.steps());

    // Save pipeline
    PipelineResponse pipeline =
        pipelineRepository.save(request.name(), request.description(), userId);

    // Save steps — 새 파이프라인이므로 요청에 스텝 id 가 와도 무시하고 전부 새로 만든다(matchedSteps = 전부 null).
    saveSteps(pipeline.id(), request.steps(), userId, Set.of(), Set.of(), null, null, Set.of());

    // 감사(WD-462) — 검증·저장이 모두 끝난 뒤 같은 트랜잭션에서 남긴다(스텝 검증 거부면 남지 않는다). 이름·스텝 수만 싣고 스텝 코드는 싣지 않는다.
    int stepCount = request.steps() == null ? 0 : request.steps().size();
    auditRecorder.record(
        userId,
        "CREATE",
        PipelineAuditRecorder.RESOURCE_PIPELINE,
        pipeline.id(),
        "파이프라인 생성: " + request.name(),
        pipelineSnapshot(request.name(), stepCount));

    // Return full detail
    return getPipelineById(pipeline.id());
  }

  /**
   * 스텝 전체를 검증·저장한다.
   *
   * @param editorUserId 저장하는 편집자 — SQL 스텝이 참조하는 데이터셋을 이 사용자가 볼 수 있어야 한다(보안 등급 S2, 스펙 §4.2 5행)
   * @param previouslySavedOutputIds 이 파이프라인에 저장 전부터 있던(해석된) 출력 데이터셋 id — 그대로 되돌아온 id 는 출력 VIEW 판정을
   *     건너뛴다(왕복 보존, 아래 SQL·AI_CLASSIFY 출력 판정 참고). 새 파이프라인은 빈 집합
   * @param previouslySavedInputIds 이 파이프라인에 저장 전부터 있던 입력 데이터셋 id — SQL·PYTHON·API_CALL 입력의 같은 왕복 보존
   *     규칙(WD-21)
   * @param matchedSteps 요청 순서대로, 제자리 갱신할 기존 스텝(새 스텝은 null) — WD-108. null 이면 전부 새 스텝(생성 경로). 저장 전
   *     값은 WD-426 자기 출력 판정이 "바뀐 스텝만" 거부하는 데도 쓴다
   * @param storedStepsInOrder 저장된 스텝 전체를 저장 순서(step_order)대로 담은 목록 — 재저장 예외 판정(mayResave)이 가림 판정에
   *     넘긴다 (WD-1493). 판정은 {@code {{#N}}} 을 step_order 의 N 번째 스텝으로 풀므로 요청 순서로 짝지은 {@code
   *     matchedSteps}(새 스텝 자리는 null)가 아니라 조회·되채움과 같은 이 목록이어야 한다. 생성 경로는 null(저장된 스텝이 없다)
   * @param restoredScriptIndexes 가린 원문을 저장 원문으로 되채운 스텝의 요청 위치(0-기반, WD-1306) — 이 스텝의 스크립트 검증이 실패하면
   *     원문 조각이 실린 검증 문구 대신 원문 없는 문구로 거부한다. 생성 경로는 빈 집합
   */
  private void saveSteps(
      Long pipelineId,
      List<PipelineStepRequest> stepRequests,
      Long editorUserId,
      Set<Long> previouslySavedOutputIds,
      Set<Long> previouslySavedInputIds,
      List<PipelineStepResponse> matchedSteps,
      List<PipelineStepResponse> storedStepsInOrder,
      Set<Integer> restoredScriptIndexes) {
    if (stepRequests == null || stepRequests.isEmpty()) {
      return;
    }
    // 스텝마다 같은 값을 다시 만들지 않게 루프 밖에서 한 번만 꺼낸다(WD-426 자기 출력 판정용). 백엔드 해석은 테넌트 컨텍스트를
    // 요구하므로 SQL 스텝이 있을 때만 한다 — SQL 스텝 검증은 어차피 같은 해석을 거치고, 다른 유형만 있는 저장은 예전처럼 건드리지 않는다.
    boolean anySqlStep = stepRequests.stream().anyMatch(r -> "SQL".equals(r.scriptType()));
    SqlValidator sqlValidator = anySqlStep ? pipelineDataSchema.validator() : null;
    DataStoreBackend selfReferenceBackend =
        anySqlStep ? pipelineDataSchema.backend() : DataStoreBackend.POSTGRESQL;

    // Step 1: Save all steps and build name -> stepId map
    Map<String, Long> stepNameToId = new HashMap<>();
    // 이번 요청에 든 스텝 이름 — AI_CLASSIFY 의 의존 스텝이 실제로 이 파이프라인에 있는지 본다(WD-216). 러너도 같은 파이프라인의 스텝만
    // 이름으로 찾고 없는 이름은 건너뛰므로, 저장 대상 목록이 곧 실행 시점의 해석 범위다.
    Set<String> requestStepNames = new java.util.HashSet<>();
    for (PipelineStepRequest r : stepRequests) {
      requestStepNames.add(r.name());
    }
    // 요청 출력 중 소유 스텝이 있는 러너 TEMP → 소유 스텝 id(WD-224 출력 판정용, 한 번에 읽는다).
    Map<Long, Long> tempOwnerByDatasetId =
        stepRepository.findTempOwnerStepIdsByDatasetIds(
            stepRequests.stream()
                .map(PipelineStepRequest::outputDatasetId)
                .filter(java.util.Objects::nonNull)
                .collect(java.util.stream.Collectors.toSet()));

    for (int i = 0; i < stepRequests.size(); i++) {
      PipelineStepRequest stepRequest = stepRequests.get(i);
      // 짝지은 기존 스텝(새 스텝이면 null) — 제자리 갱신 id·자기 TEMP 판정·WD-426 "바뀐 스텝만" 판정이 함께 쓴다.
      PipelineStepResponse storedStep = matchedSteps != null ? matchedSteps.get(i) : null;
      Long existingStepId = storedStep != null ? storedStep.id() : null;

      // WD-585: PYTHON 스텝의 빈(null·공백) 스크립트는 거부한다 — 웹 편집기가 이미 필수로 막는 값이 API·AI 도구로는 저장돼 실행 시점에야
      // 실패했다. 다만 이 규칙 전에 빈 스크립트로 저장된 PYTHON 스텝을 그대로(빈 채로) 되돌려 보내는 저장은 막지 않는다 — 막으면 설명만
      // 고쳐도 파이프라인을 저장할 수 없다(WD-426 의 "새·바뀐 스텝만 거부"와 같은 이유). 그래서 짝지은 기존 스텝을 아는 여기서 판정한다.
      if ("PYTHON".equals(stepRequest.scriptType())
          && isBlank(stepRequest.scriptContent())
          && !isUnchangedBlankPythonStep(storedStep)) {
        throw new IllegalArgumentException(
            stepLabel(stepRequest.name(), i) + ": " + PYTHON_SCRIPT_EMPTY_MESSAGE);
      }

      // WD-176: 참조할 API 연결이 현재 워크스페이스에서 보여야 한다. 외래키 검사는 RLS 를 우회해 다른 워크스페이스의 연결 번호도 통과시켜,
      // 남의 연결을 참조로 저장(그 워크스페이스는 참조 0건으로 보이는데 삭제가 영영 409)하거나 저장 성공/FK 409 차이로 번호 존재를 떠볼 수
      // 있었다. 스크립트 유형과 무관하게 본다 — 리포지토리는 유형을 가리지 않고 api_connection_id 를 기록하므로 SQL 스텝으로도 같은
      // 참조가 생긴다. 수정 경로에도 왕복 보존 예외를 두지 않는다: 같은 워크스페이스 안에서는 연결의 보임 여부가 사용자마다 갈리지 않으므로,
      // 다시 보낸 값이 안 보인다면 이미 저장된 교차 참조다(되살리지 않는다). null(인라인 인증)은 그대로 허용한다.
      requireVisibleApiConnection(stepRequest);

      // Validate API_CALL step requirements
      if ("API_CALL".equals(stepRequest.scriptType())) {
        // WD-934 리뷰 후속: 빈 설정 판정은 저장될 값(연결이 있으면 낡은 inlineAuth 를 뺀 설정) 기준이다. 원본으로 보면 inlineAuth 하나뿐인
        // 연결 스텝이 {} 로 저장·조회된 뒤 그 조회 값을 되돌려 보낸 다음 저장이 막혔다. 다만 이미 그렇게(빈 설정으로) 저장된 스텝을 그대로
        // 되돌려 보낸 저장은 막지 않는다 — 막으면 다른 스텝만 고쳐도 파이프라인을 저장할 수 없다(WD-585 「새·바뀐 스텝만 거부」와 같은 이유).
        // WD-1467: 빈 설정 재저장 예외도 아래 pagination·크기 한도·메서드와 같은 mayResave 규칙으로 좁힌다 — 가린 스텝에 연결과 빈
        // 설정({} 또는 inlineAuth 뿐)을 직접 보냈을 때 저장본이 비었으면 200·차 있으면 400 으로 갈려 숨은 설정이 비었는지 드러나는
        // 오라클이 되기 때문이다. 예외는 되채운 스텝이거나 조회에서 이 편집자에게 가려지지 않는 스텝에만 준다 — 가림 판정은 조회와 같은
        // isStepTextMaskedFor 를 쓴다(따로 적으면 낡은 inlineAuth 처리처럼 저장·조회 판정이 어긋나 회귀·오라클이 생긴다).
        // 판정이 비싸므로 지연 평가로 넘기고, 예외 후보(연결·빈 설정 일치)일 때만 부른다.
        // 가림 판정이 {{#N}} 을 푸는 목록은 요청 순서로 짝지은 matchedSteps(새 스텝 자리는 null)가 아니라 저장 순서 목록이어야 한다 —
        // 조회·되채움과 같은 목록이어야 판정이 어긋나지 않고(순서를 바꾸면 다른 스텝 출력을 읽는다), 끼운 새 스텝의 null 도 만나지 않는다(WD-1493).
        final PipelineStepResponse storedForResave = storedStep;
        final int stepIndex = i;
        final BooleanSupplier mayResave =
            () ->
                restoredScriptIndexes.contains(stepIndex)
                    || storedForResave == null
                    || !isStepTextMaskedFor(
                        clearanceResolver.current(), storedForResave, storedStepsInOrder);
        if (isEmptyApiCallConfig(stepRequest.apiConfig(), stepRequest.apiConnectionId())
            && !(isUnchangedEmptyConnectionStep(storedStep, stepRequest)
                && mayResave.getAsBoolean())) {
          throw new IllegalArgumentException(
              stepError(stepRequest.name(), "API 호출 설정(apiConfig)이 필요합니다"));
        }
        // 응답 필드 매핑의 빈 행·형식·중복은 데이터를 보지 않는 검사라 보안 판정 전에 둔다(WD-154). 출력 데이터셋에 컬럼이 있는지는
        // 아래 출력 판정 뒤에 본다(존재 오라클 방지).
        try {
          validateApiCallFieldMappings(stepRequest);
          // 재저장 예외는 되채운(가린) 스텝, 설정을 볼 수 있는 편집자의 스텝, 가릴 내용이 없어 조회에서 그대로 보이는 스텝(WD-1467)에만
          // 준다 — 가린 스텝에 직접 보낸 pagination 이 저장본과
          // 같으면 통과·다르면 400 이 되어 숨은 pagination(총 건수 경로 등)을 맞혀 보는 오라클이 되기 때문이다(WD-1454 리뷰 ①, WD-1318
          // 과 같은 규칙).
          // 판정이 비싸므로 비교가 같을 때만 부르도록 지연 평가로 넘긴다. 같은 규칙(mayResave, 블록 처음에 정의)을 응답 크기 한도
          // (WD-1456)와 빈 설정 재저장 예외(WD-1467)도 쓴다.
          validateApiCallPagination(stepRequest, storedStep, mayResave);
          validateApiCallMaxResponseSize(stepRequest, storedStep, mayResave);
          // WD-986 ①: 표준이 아닌 HTTP 메서드는 실행 시점이 아니라 저장 때 막는다 — 안내 문구는 실행기와 같다. 이미 잘못 저장된 스텝을
          // 같은 값으로 되돌려 보내는 저장은 재저장 예외로 통과시킨다(아래 메서드 주석).
          validateApiCallHttpMethod(stepRequest, storedStep, mayResave);
        } catch (IllegalArgumentException e) {
          // WD-1316 최종 리뷰: 되채운(가린) API_CALL 설정이 이미 잘못 저장돼 있으면 중복·형식 문구에 숨긴 대상 컬럼 이름이 실린다 —
          // 원문을 못 보는 편집자에게는 단서 없는 문구로 바꾼다(아래 validateApiCallTargetsExist 와 같은 방식).
          // WD-1445: 페이지네이션·응답 크기 한도·HTTP 메서드 문구도 숨긴 설정 값(범위·메서드 이름)의 단서가 되므로 같은 try 로 감싼다.
          // apiConfig 를 읽는 검증을 더할 때는 이 try 안에 둔다 — 밖에 두면 되채운 설정 값이 문구로 다시 새어 나간다.
          String masked = maskedScriptError(restoredScriptIndexes, i, stepRequest.name());
          throw masked == null ? e : new IllegalArgumentException(masked);
        }
      }

      // Validate AI_CLASSIFY step requirements
      if ("AI_CLASSIFY".equals(stepRequest.scriptType())) {
        validateAiClassifyStep(stepRequest, requestStepNames);
        // 보안 등급(최종 리뷰 C3): AI_CLASSIFY 는 명시 입력 데이터셋을 전부 읽어 LLM 으로 보낸다 — 편집자가 볼 수 없는 입력은 저장할 수
        // 없다(SQL 스텝의 저장 판정과 같은 의미). 의존 스텝 출력 자동 해석분은 실행 시점에 판정된다.
        // 예외(WD-1318): 가린 스텝을 aiConfig 없이 되돌려 보내 서버가 저장본으로 되채운 스텝(restoredScriptIndexes)이 저장본과 그대로면
        // 새 읽기 권한을 만들지 않고 실행 시점이 실행 주체 기준으로 다시 판정하므로 입력 게이트·AI 판정·컬럼 존재 검사를 모두 건너뛴다
        // (WD-585 「새·바뀐 스텝만 거부」와 같은 이유). 편집자가 aiConfig 를 직접 보낸 스텝은 저장본과 같아도 예외가 아니다 — 같으면 200,
        // 다르면 403 이 되어 볼 수 없는 숨은 aiConfig 를 짐작으로 맞혀 보는 오라클이 되기 때문이다(WD-1318 리뷰 ①). 볼 수 있는 스텝도
        // 지금처럼 저장 때 판정한다. 컬럼 검사도 함께 건너뛰는 까닭: 이 검사는 입력 보안·AI 판정 뒤에서만 의미가 있고(볼 수 없는 데이터셋의
        // 컬럼 존재 오라클 방지), 판정을 건너뛴 스텝에서 혼자 돌리면 그 오라클이 된다.
        if (stepRequest.inputDatasetIds() != null
            && !stepRequest.inputDatasetIds().isEmpty()
            && !(restoredScriptIndexes.contains(i)
                && isUnchangedAiClassifyStep(storedStep, stepRequest))) {
          pipelineSecurityGate.checkStepInputsForSave(editorUserId, stepRequest.inputDatasetIds());
          // S3 §4.3: AI_CLASSIFY 입력은 분류 공급자로 간다 — 편집자 기준 AI 판정(분류 호스팅).
          // PipelineSecurityGate(흐름 B 소유)는 고치지 않고 여기서 가드를 직접 부른다.
          // editorUserId 가 null 이면 바로 위 판정이 이미 거부했으므로 여기 오지 않는다.
          datasetAccessGuard.requireAiForDatasets(
              clearanceResolver.resolve(editorUserId),
              stepRequest.inputDatasetIds(),
              new AiCall(aiHostingResolver.classify(), false));
          // WD-215: 고른 입력 컬럼이 명시 입력 데이터셋에 실제로 있는지 — 입력 보안·AI 판정을 지난 뒤에만 본다(앞에 두면 볼 수 없는
          // 데이터셋으로 컬럼 이름을 떠보는 존재 오라클이 된다, WD-154 와 같은 이유).
          validateAiClassifyInputColumnsExist(stepRequest);
        }
      }

      // 보안 등급(코드리뷰 CR2): API_CALL·PYTHON 은 SQL 관문 없이 지정 출력을 비우고(REPLACE) 덮어쓴다 — 편집자가 볼 수 없는 데이터셋을
      // 출력으로 지정한 스텝은 저장할 수 없다. 러너 TEMP(편집 화면이 되돌려 보내는 출력 폴백)는 실행 시점에 판정된다.
      if ("API_CALL".equals(stepRequest.scriptType())
          || "PYTHON".equals(stepRequest.scriptType())) {
        pipelineSecurityGate.checkStepOutputForSave(
            editorUserId,
            stepRequest.outputDatasetId(),
            // Set.of() 는 contains(null) 에서 NPE — null 출력(자동 TEMP)은 헬퍼가 먼저 통과시킨다.
            stepRequest.outputDatasetId() != null
                && previouslySavedOutputIds.contains(stepRequest.outputDatasetId()));
      } else if (stepRequest.outputDatasetId() != null
          && !previouslySavedOutputIds.contains(stepRequest.outputDatasetId())) {
        // TEMP 예외 없이 판정한다(리뷰 M1) — 자기 TEMP 폴백은 previouslySavedOutputIds 가 이미 덮는다.
        // 보안 등급(이름 확인 경로 차단): SQL·AI_CLASSIFY 스텝의 출력 id 는 저장 시 판정이 없어, 임의 id 를 넣고 저장 성공(숨김)·FK
        // 오류(없음)·MERGE PK 안내 차이로 숨김 데이터셋의 존재를 확인할 수 있었다. 새로 지정한 출력은 편집자가 볼 수 있어야 한다 —
        // 숨김·없는 id 는 같은 403(DATASET_SQL_ACCESS_DENIED). MERGE PK 조회·saveStep(FK)보다 먼저 둬야 구분이 사라진다.
        // 이미 이 파이프라인에 있던 출력 id(편집자가 자격을 잃은 뒤 웹이 그대로 되돌려 보내는 값)는 막지 않는다 — 막으면 다른 필드만
        // 고쳐도 저장이 불가능해진다(왕복 보존). 실행 시점에는 실행 주체 기준으로 다시 판정된다(enforceOutputLevel).
        pipelineSecurityGate.checkNewStepReferencesForSave(
            editorUserId, List.of(stepRequest.outputDatasetId()));
      }

      // 보안 등급(WD-21): SQL·PYTHON·API_CALL 의 입력 id 는 메타데이터로만 저장돼 판정이 없었다 — 없는 id 는 FK 오류, 숨김 id 는 저장
      // 성공으로 갈려 존재를 확인할 수 있었다. 새로 추가한 입력만 편집자 VIEW 판정(숨김·없음·null 같은 403), 기존 입력 재전송은 통과(왕복
      // 보존). AI_CLASSIFY 는 위에서 입력 전부를 이미 판정한다(입력을 실제로 읽어 LLM 으로 보내므로 더 엄격 — 그대로 둔다).
      if (!"AI_CLASSIFY".equals(stepRequest.scriptType())
          && stepRequest.inputDatasetIds() != null) {
        List<Long> newInputs = new java.util.ArrayList<>();
        for (Long in : stepRequest.inputDatasetIds()) {
          if (in == null || !previouslySavedInputIds.contains(in)) {
            newInputs.add(in);
          }
        }
        pipelineSecurityGate.checkNewStepReferencesForSave(editorUserId, newInputs);
      }

      // WD-224: 다른 스텝이 소유한 러너 TEMP 는 출력으로 지정할 수 없다. 소유 스텝은 실행마다 그 TEMP 를 자기 결과로 비우고 다시
      // 채우므로(필요하면 다시 만든다, WD-222), 다른 스텝이 같은 TEMP 에 쓰면 두 스텝이 실행될 때마다 서로의 결과를 덮어쓴다.
      // 판정은 보안(가시성) 판정 뒤에 둔다 — 앞에 두면 숨김 데이터셋이 TEMP 인지 400/403 차이로 떠볼 수 있다. 왕복 보존 예외를 두지
      // 않는다: previouslySavedOutputIds 에는 같은 파이프라인 형제 스텝의 TEMP·이미 고정된 남의 TEMP 도 들어 있어, 예외를 두면
      // 그대로 통과한다. 자기 TEMP 는 짝지은 기존 스텝 id 와 소유 스텝 id 를 직접 비교해 허용한다(수정 경로는 앞서 null 로
      // 정규화되지만, 한 스텝에 TEMP 가 여럿인 경우까지 정규화에 기대지 않는다). 소유 스텝이 끊긴 고아 TEMP(같은 저장에서 뺀 스텝의
      // TEMP 를 넘겨받는 경우 등, WD-170)는 덮어쓸 소유자가 없으므로 허용한다.
      Long outputId = stepRequest.outputDatasetId();
      if (outputId != null && tempOwnerByDatasetId.containsKey(outputId)) {
        if (!tempOwnerByDatasetId.get(outputId).equals(existingStepId)) {
          throw new IllegalArgumentException(
              stepError(stepRequest.name(), FOREIGN_TEMP_OUTPUT_MESSAGE));
        }
      }

      // WD-154: API_CALL 매핑의 대상 컬럼이 지정 출력 데이터셋에 실제로 있는지 — 출력·입력 보안 판정을 모두 지난 뒤에만 본다. 앞에 두면 볼
      // 수 없는(또는 없는) 데이터셋 id 로 컬럼 이름을 떠보는 존재 오라클이 된다.
      if ("API_CALL".equals(stepRequest.scriptType())) {
        try {
          validateApiCallTargetsExist(stepRequest, editorUserId);
        } catch (IllegalArgumentException e) {
          // WD-1316: 되채운(가린) API_CALL 설정의 매핑 대상 컬럼 이름이 문구에 실려 원문을 못 보는 편집자에게 드러나지 않게 치환한다.
          String masked = maskedScriptError(restoredScriptIndexes, i, stepRequest.name());
          throw masked == null ? e : new IllegalArgumentException(masked);
        }
      }

      // PYTHON 스텝 escalation 코드(shell/동적실행 등) 차단 — pythonConfig 유무와 무관하게 항상 검증 (#270)
      if ("PYTHON".equals(stepRequest.scriptType())) {
        try {
          pythonScriptValidator.validate(stepRequest.scriptContent());
        } catch (UnsafePythonScriptException e) {
          // 되채운 가린 원문이면 검증 문구(원문 조각이 실릴 수 있다) 대신 원문 없는 문구로 거부한다(WD-1306 리뷰 후속).
          String masked = maskedScriptError(restoredScriptIndexes, i, stepRequest.name());
          throw masked == null ? e : new UnsafePythonScriptException(masked, e);
        }
      }

      // Validate PYTHON step outputColumns
      if ("PYTHON".equals(stepRequest.scriptType()) && stepRequest.pythonConfig() != null) {
        validatePythonStep(stepRequest);
      }

      // MySQL 저장소는 증분({{last_run_at}})을 지원하지 않는다(WD-1516, 스펙 §5.9) — 진행 중 트랜잭션 시작 시각을 안전하게 읽을 방법이
      // 없어 벽시계로 책갈피를 잡으면 늦게 커밋된 행을 조용히 놓친다. 저장이 통과하면 첫 실행에서야 실패하므로 여기서 먼저 400 으로 막는다.
      // SQL 검증보다 앞서야 부수 오류가 아니라 이 이유가 보인다. 실행기 쪽 2차
      // 방어(MySqlStepDialect#captureIncrementalCandidate)와 같은
      // 문구다. 되채운 가린 스텝이면 증분 여부(원문 단서)를 싣지 않는 문구로 바꾼다(WD-1316). 백엔드는 루프 밖에서 이미 구한
      // selfReferenceBackend 를 쓴다 — 증분 스텝은 SQL 스텝이라 SQL 스텝이 있을 때 구한 그 값이 항상 채워져 있어 다시 해석하지 않는다.
      if (selfReferenceBackend == DataStoreBackend.MYSQL
          && LastRunAtPlaceholder.isIncrementalStep(
              stepRequest.scriptType(), stepRequest.scriptContent())) {
        throw new IllegalArgumentException(
            maskIfRestored(
                restoredScriptIndexes,
                i,
                stepRequest.name(),
                MySqlStepDialect.INCREMENTAL_UNSUPPORTED));
      }

      // SQL 스텝 안전 정책(단일 statement + DML + data 스키마 + 위험 함수 차단) 검증 (#136)과 조회/DML 판정(WD-93, 아래
      // MERGE 검증이 쓴다)을 한 번에 한다. {{#N}} 스텝 참조는 유효한 SQL 문법이 아니므로, 실행 시점과 동일하게 먼저 더미
      // 테이블 참조로 치환한 뒤 검증한다 — 그렇지 않으면 UI가 권장하는 표준 사용법이 저장 단계에서 항상 파싱 실패로 거부된다 (#643).
      boolean sqlStepIsQuery = false;
      // 사용자 SQL 만의 참조 판정(WD-426) — 아래 출력 방식이 정해진 뒤 REPLACE 자기 출력 판정에 쓴다. 판정한 문자열도 남겨 둔다.
      SqlAccessResult sqlAccess = null;
      String substituted =
          "SQL".equals(stepRequest.scriptType())
              ? substituteForValidation(stepRequest.scriptContent())
              : null;
      if ("SQL".equals(stepRequest.scriptType())) {
        try {
          sqlStepIsQuery = validateAndJudgeQuery(sqlValidator, substituted);
          // 보안 등급(S2): 편집자가 볼 수 없는 데이터셋을 참조하는 스텝은 저장할 수 없다(스펙 §4.2 5행). 검증한 바로 그
          // 문자열을 판정한다(가드 계약). {{#N}} 더미는 판정에서 빠지고 실행 시점에 실제 테이블로 판정된다(판단 사항 4).
          sqlAccess = pipelineSecurityGate.checkStepSqlForSave(editorUserId, substituted);
        } catch (UnsafeSqlException e) {
          // 되채운 가린 원문이면 검증 문구(파싱 실패 위치의 SQL 조각·테이블 이름이 실린다) 대신 원문 없는 문구로 거부한다 —
          // 원문을 볼 수 없는 편집자에게 저장 오류로 원문이 드러나지 않게(WD-1306 리뷰 후속). 접근 판정도 SQL 을 다시 읽으므로
          // 같이 감싼다. 접근 거부(403)는 다른 예외라 그대로 나간다. 원래 이유는 원인으로 남겨 서버 로그에서 볼 수 있게 한다.
          String masked = maskedScriptError(restoredScriptIndexes, i, stepRequest.name());
          throw masked == null ? e : new UnsafeSqlException(masked, e);
        }
      }

      // 출력 방식 검증 — 문자열로만 저장되던 값을 enum 으로 고정한다(알 수 없는 값이 REPLACE 로 조용히 폴백되던 경로 차단).
      String strategy = stepRequest.loadStrategy() != null ? stepRequest.loadStrategy() : "REPLACE";
      // WD-1327: 러너와 같은 대소문자 무시 해석(소문자 레거시 값 허용). 공백은 다듬지 않는다.
      Optional<LoadStrategy> parsed = LoadStrategy.parse(strategy);
      LoadStrategy ls;
      if (parsed.isPresent()) {
        ls = parsed.get();
      } else if (isMaskedLegacyLoadStrategyRoundTrip(
          restoredScriptIndexes, i, stepRequest, strategy, matchedSteps)) {
        // WD-1316 리뷰 후속: 되채운 가린 SQL·PYTHON·AI_CLASSIFY(WD-1450)·API_CALL(WD-1458) 스텝이 해석할 수 없는 레거시
        // 저장값(예: upsert)을 받은 그대로 돌려보낸 것이면 거부하지 않는다 — 화면 선택이 잠겨 있어, 거부하면 원문을 못 보는
        // 편집자는 그 파이프라인을 영영 저장할 수 없다. 운영 러너의 해석과 같은 값으로 판정한다(runnerLoadStrategy — SQL 은 REPLACE, 그
        // 밖은 APPEND).
        // 저장값과 다른 해석 불가 문자열(오타 등)은 아래에서 그대로 거부한다.
        ls = runnerLoadStrategy(strategy, stepRequest.scriptType());
      } else {
        throw new IllegalArgumentException("알 수 없는 로드 전략입니다: " + strategy);
      }
      // 증분 스텝은 REPLACE 와 양립할 수 없다 — REPLACE 는 매 실행 출력을 비우므로, 변경분만 읽는
      // SELECT 와 합치면 출력에 "이번에 바뀐 행"만 남고 나머지가 전부 사라진다(조용한 데이터 손실).
      // MERGE(권장) 또는 APPEND 를 쓰게 한다.
      // 예외(WD-1450): 되채운 가린 스텝의 로드 전략이 저장본과 실행 동작이 같으면(예: 저장값 upsert 를 받은 그대로 돌려보냄) 새 결정이
      // 아니다 — 실행 시점(PipelineAsyncRunner)이 같은 조합을 거부해 데이터는 안전하고, 막으면 원문을 못 보는 편집자는 그 파이프라인을
      // 저장할 수 없다(WD-585 「새·바뀐 스텝만 거부」). 저장값이 REPLACE 로 해석되는 레거시(해석 불가) 값일 때만 푼다 — 저장값이 정식 REPLACE 인
      // 증분 스텝은 규칙이 있는 저장본이라 지금처럼 거부한다. 동작이 바뀌는 변경(MERGE→APPEND, 추가→교체)과 보이는 스텝은 지금처럼 거부한다.
      // WD-1450: 증분 예외로 통과한 되채운 가린 스텝은 저장값(레거시 문자열)을 정규화하지 않고 그대로 저장한다 — REPLACE 로
      // 정규화하면 다음 저장부터 「저장값이 정식 REPLACE 인 증분 스텝」으로 보여 다시 막힌다(실행기 해석은 같아 실행 동작은 그대로).
      boolean keepStoredLegacyStrategy = false;
      if (ls == LoadStrategy.REPLACE
          && LastRunAtPlaceholder.isIncrementalStep(
              stepRequest.scriptType(), stepRequest.scriptContent())) {
        keepStoredLegacyStrategy =
            isUnchangedMaskedLegacyStrategy(restoredScriptIndexes, i, storedStep, stepRequest);
        if (!keepStoredLegacyStrategy) {
          // WD-1316: 되채운 가린 스텝이면 증분 여부(원문 단서)를 싣지 않는 문구로 바꾼다.
          throw new IllegalArgumentException(
              maskIfRestored(
                  restoredScriptIndexes,
                  i,
                  stepRequest.name(),
                  "{{last_run_at}} 은 REPLACE 와 함께 쓸 수 없습니다(매 실행 출력이 변경분만 남습니다). MERGE 를 사용하세요: "
                      + stepRequest.name()));
        }
      }
      // REPLACE 가 비울 출력을 SQL 이 스스로 읽거나 고치는가(WD-426, 규칙은 OutputSelfReference — 실행 시점도 같은 판정으로 2차
      // 방어한다). 새 스텝이거나 SQL·출력 방식·출력이 바뀐 스텝만 본다 — 규칙 전에 저장된 스텝이 그대로 남았다고 다른 스텝만 고친 저장까지
      // 막으면 파이프라인을 고칠 수 없다(그대로 남은 스텝은 실행 시점 판정이 출력을 지우지 않고 실패시킨다).
      if (sqlAccess != null
          && ls == LoadStrategy.REPLACE
          && !sameSelfReferenceInputs(storedStep, stepRequest, ls)) {
        OutputSelfReference.Plan selfReference =
            OutputSelfReference.plan(
                sqlStepIsQuery,
                selfReferenceBackend,
                sqlAccess,
                () -> sqlValidator.isUpdateOrDelete(substituted),
                stepRequest.outputDatasetId());
        if (selfReference.rejected()) {
          // WD-1316: 되채운 가린 스텝이면 SQL 이 출력을 읽는다는 단서를 싣지 않는다.
          throw new IllegalArgumentException(
              maskIfRestored(
                  restoredScriptIndexes,
                  i,
                  stepRequest.name(),
                  selfReference.message() + ": " + stepRequest.name()));
        }
      }

      if (ls == LoadStrategy.MERGE) {
        if (!"SQL".equals(stepRequest.scriptType())) {
          throw new IllegalArgumentException(
              "MERGE 로드 전략은 SQL 스텝에서만 사용할 수 있습니다: " + stepRequest.name());
        }
        // Fix round 1, must 3 — 사용자가 직접 쓴 INSERT/UPDATE/DELETE 스텝에 MERGE 를 걸면 실행 시점의
        // 출력 비우기 판단과 SELECT 래핑 두 블록이 모두 스킵돼(둘 다 SELECT 자동 적재 경로 전용) MERGE 가
        // 조용히 아무 의미도 없는 채로 사용자 SQL 이 그대로 실행된다 — PK 없음과 같은 무동작 부류라 저장
        // 시점에 막는다.
        if (!sqlStepIsQuery) {
          // WD-1316: 되채운 가린 스텝이면 SELECT 여부(원문 단서)를 싣지 않는다.
          throw new IllegalArgumentException(
              maskIfRestored(
                  restoredScriptIndexes,
                  i,
                  stepRequest.name(),
                  "MERGE 로드 전략은 SELECT 스텝에만 사용할 수 있습니다(INSERT/UPDATE/DELETE 는 지원하지 않습니다): "
                      + stepRequest.name()));
        }
        if (stepRequest.outputDatasetId() == null) {
          throw new IllegalArgumentException("MERGE 로드 전략에는 출력 데이터셋이 필요합니다: " + stepRequest.name());
        }
        boolean hasPk =
            columnRepository.findByDatasetId(stepRequest.outputDatasetId()).stream()
                .anyMatch(DatasetColumnResponse::isPrimaryKey);
        if (!hasPk) {
          // WD-1316: 되채운 가린 스텝이면 숨긴 출력의 PK 유무를 싣지 않는다.
          throw new IllegalArgumentException(
              maskIfRestored(
                  restoredScriptIndexes,
                  i,
                  stepRequest.name(),
                  "MERGE 로드 전략에는 출력 데이터셋의 PK 컬럼이 필요합니다: " + stepRequest.name()));
        }
      }

      // Save step — 기존 스텝이면 id 를 유지한 채 제자리 갱신하고(과거 실행 기록·러너 TEMP 연결 유지, WD-108), 새 스텝만 INSERT 한다.
      // 검증은 위에서 두 경우 모두 똑같이 끝났다.
      // WD-934: 저장된 연결을 쓰는 스텝이면 직접 입력 인증(inlineAuth)은 실행에 쓰이지 않으니 저장 직전에 뺀다(검증은 위에서 원본으로 끝났다).
      // WD-1327: 적재 방식은 대문자 enum 이름으로 정규화해 저장한다 — 소문자 레거시 행이 이 저장으로 바로잡힌다.
      // WD-1450: 증분 예외로 통과한 스텝은 저장값(레거시 문자열)을 그대로 둔다(위 keepStoredLegacyStrategy).
      PipelineStepRequest storedRequest =
          withoutStaleInlineAuth(stepRequest)
              .withLoadStrategy(keepStoredLegacyStrategy ? storedStep.loadStrategy() : ls.name());
      Long stepId;
      if (existingStepId != null) {
        stepRepository.updateStep(pipelineId, existingStepId, storedRequest, i);
        stepId = existingStepId;
      } else {
        stepId = stepRepository.saveStep(pipelineId, storedRequest, i);
      }
      stepNameToId.put(stepRequest.name(), stepId);

      // Save input datasets
      if (stepRequest.inputDatasetIds() != null) {
        for (Long datasetId : stepRequest.inputDatasetIds()) {
          stepRepository.saveStepInput(stepId, datasetId);
        }
      }
    }

    // Step 2: Save dependencies (now that all steps exist)
    for (PipelineStepRequest stepRequest : stepRequests) {
      Long stepId = stepNameToId.get(stepRequest.name());

      if (stepRequest.dependsOnStepNames() != null) {
        for (String dependsOnStepName : stepRequest.dependsOnStepNames()) {
          Long dependsOnStepId = stepNameToId.get(dependsOnStepName);
          // WD-620: 생성·수정 모두 쓰기 전에 validateDAG 가 없는 선행 스텝 이름을 400 으로 거부한다. 예전처럼 조용히 건너뛰면
          // 그 검사가 빠진 새 경로에서 의존이 말없이 사라지므로, 여기 도달하면 불변식 위반 예외로 드러낸다(트랜잭션 롤백, 전역 처리기에서 409).
          if (dependsOnStepId == null) {
            throw new IllegalStateException(
                "선행 스텝 '"
                    + dependsOnStepName
                    + "' 를 찾을 수 없습니다 — 저장 전 검사(validateDAG)에서 걸러졌어야 합니다.");
          }
          stepRepository.saveStepDependency(stepId, dependsOnStepId);
        }
      }
    }
  }

  /**
   * 저장 시점 SQL 구조 검증 전, {{#N}} 스텝 참조를 유효한 더미 테이블 참조로 치환한다.
   *
   * <p>실행 시점({@code PipelineAsyncRunner#resolveStepReferences})은 {{#N}}을 {@link
   * DataSchema#qualify}가 만든 실제 테이블 FQN으로 치환한 뒤 {@link SqlValidator#validate}를 호출하므로 정상 통과한다. 반면 저장
   * 시점은 지금까지 원본(치환 전) SQL을 그대로 파싱했기 때문에, {{#N}}이 SQL 문법상 유효하지 않아(예: FROM절) 항상 파싱 실패로 저장이 거부됐다
   * (#643). 두 시점의 검증 대상을 구조적으로 맞추기 위해, 여기서도 실제 치환과 동일한 형태(현재 테넌트 데이터 스키마 + 식별자)의 더미로 바꿔 넣는다 — 스텝
   * 번호가 유효한지, 참조 대상이 실제로 존재하는지는 실행 시점에만 알 수 있으므로 (저장 시점엔 DAG의 나머지 스텝이 아직 없을 수도 있음) 검사하지 않고, 오직 "SQL
   * 구조가 유효한가"만 본다.
   *
   * <p>공개 정적 메서드인 이유(WD-143): 데이터셋 참조 집계({@code DatasetService#getReferences})도 SQL 스텝 본문을 파싱해 실제로
   * 읽는 테이블을 찾는다. 같은 치환을 거치지 않으면 {{#N}}·{{last_run_at}} 이 든 스텝은 파싱에 실패해 참조에서 조용히 빠진다 — 치환 규칙을 두 곳에
   * 복사하면 한쪽만 바뀌는 순간 다시 갈라지므로 이 한 곳을 같이 쓴다. 인스턴스 상태를 쓰지 않는다 — 더미는 PG 꼴({@link
   * DataSchema#qualify})이다. 파이프라인 저장 검증은 테넌트 백엔드에 맞춘 {@link #substituteForValidation} 을 쓴다(WD-77).
   */
  public static String substituteStepReferencesForValidation(String sql) {
    return substituteStepReferencesForValidation(
        sql, DataSchema::qualify, DataStoreBackend.POSTGRESQL);
  }

  /**
   * 파이프라인 저장 검증용 치환 — 더미 한정 이름을 러너와 같은 {@link PipelineDataSchema#qualify} 로 만든다(WD-77). Tibero 테넌트는
   * {@code "GENIA_T{id}"."STEP_REF_N"}, PG 테넌트는 {@link DataSchema#qualify} 그대로라 정적 변형과 결과가 같다.
   */
  private String substituteForValidation(String sql) {
    return substituteStepReferencesForValidation(
        sql, pipelineDataSchema::qualify, pipelineDataSchema.backend());
  }

  /** 두 치환 변형의 공통 본문. {@code qualifier} 는 {@code {{#N}}} 더미 테이블 이름을 한정하는 함수다. */
  private static String substituteStepReferencesForValidation(
      String sql, UnaryOperator<String> qualifier, DataStoreBackend backend) {
    // null 본문은 그대로 돌려준다(WD-585) — 정규식 매처가 NPE 로 500 을 내지 않게. 빈 SQL 의 거부는 호출부(형태 검사·SqlValidator)가
    // 한다.
    if (sql == null) {
      return null;
    }
    // 증분 플레이스홀더도 여기서 유효한 타임스탬프 리터럴로 바꿔 둔다 — {{last_run_at}} 은 SQL 문법이
    // 아니므로 그대로 두면 저장 시점 SQL 가드(AST 파싱)가 항상 실패해 증분 스텝을 아예 저장할 수 없다.
    // 값 자체는 검증에 영향이 없으므로 고정된 epoch 를 쓴다(실행 시점 값은 러너가 따로 주입한다).
    // 리터럴은 테넌트 방언대로 만든다 — Tibero 검증기(어휘 검사·AST)에 PG 의 {@code ::timestamptz} 캐스트를 넘기지 않는다(WD-77).
    return LastRunAtPlaceholder.substitute(
        substituteStepReferences(sql, qualifier),
        java.time.OffsetDateTime.parse("1970-01-01T00:00:00Z"),
        backend);
  }

  /**
   * 저장된 스텝이 WD-426 자기 출력 판정의 입력(스크립트 유형·SQL·출력 방식·출력)을 이번 요청과 똑같이 갖고 있는가. 같으면 그 판정 규칙이 생기기 전에 저장된
   * 스텝이 그대로 남은 것이므로 저장에서 다시 막지 않는다(다른 스텝만 고친 저장이 막히지 않게) — 실행 시점 판정이 여전히 막는다.
   *
   * <p>출력은 저장값으로 비교한다: 자동 생성 스텝의 조회 응답은 러너 TEMP id 를 채워 주지만(coalesce) 요청은 같은 스텝의 소유 TEMP 를 null 로
   * 정규화해 오므로(normalizeOwnedTempOutputs), 자동 생성이면 저장값을 null 로 본다.
   *
   * <p>출력 방식은 러너와 같은 해석({@link LoadStrategy#parse} — 대소문자 무시, 해석 불가면 REPLACE)으로 비교한다. 저장값에는 레거시
   * 소문자({@code "replace"})가 남아 있을 수 있어 문자열로 비교하면 같은 방식을 "바뀜"으로 본다.
   *
   * @param stored 짝지은 기존 스텝(새 스텝이면 null — 늘 "바뀜")
   * @param strategy 요청의 출력 방식(이미 해석한 값)
   */
  private static boolean sameSelfReferenceInputs(
      PipelineStepResponse stored, PipelineStepRequest request, LoadStrategy strategy) {
    if (stored == null) {
      return false;
    }
    Long storedOutput = stored.outputAutoGenerated() ? null : stored.outputDatasetId();
    LoadStrategy storedStrategy =
        LoadStrategy.parse(stored.loadStrategy()).orElse(LoadStrategy.REPLACE);
    return java.util.Objects.equals(stored.scriptType(), request.scriptType())
        && java.util.Objects.equals(stored.scriptContent(), request.scriptContent())
        && storedStrategy == strategy
        && java.util.Objects.equals(storedOutput, request.outputDatasetId());
  }

  /**
   * SQL 을 검증하고, 실행 시점(PipelineAsyncRunner)이 내릴 것과 <b>똑같은</b> "조회인가" 판정을 돌려준다. 검증에 실패하면 {@link
   * UnsafeSqlException} 을 던진다(저장 거부) — 판정 불가를 DML 로 보고 넘어가는 경로가 없다.
   *
   * <p>판정은 러너와 같은 {@link SqlValidator#validate} 의 반환값(파싱한 AST 의 문장 종류)이다(WD-93). 두 시점의 판단이 갈리면 저장은
   * 조회로 통과했는데 실행은 DML 로 보고 다르게 도는(또는 상세 조회가 실제와 다른 전체 재생성 모드를 보여주는) 결함이 생긴다.
   *
   * @param validator {@code pipelineDataSchema.validator()} — 러너(PipelineAsyncRunner)와 같은 검증기라
   *     저장·실행 판정이 갈리지 않는다. 스텝 저장 루프는 한 번 꺼낸 것을 넘긴다(Tibero 는 꺼낼 때마다 새로 만든다)
   * @param substituted {@link #substituteStepReferencesForValidation} 을 거친 SQL — 러너도 치환한 문자열을 검증한다
   */
  private static boolean validateAndJudgeQuery(SqlValidator validator, String substituted) {
    return validator.validate(substituted) == SqlValidator.StatementKind.QUERY;
  }

  /**
   * 상세 조회용 {@link #validateAndJudgeQuery} — 검증에 실패하면 false. 조회 화면을 검증 실패로 깨면 안 되고, 지금 정책으로 검증을 통과하지
   * 못하는 저장본(정책 강화 이전 행 등)은 실행 시점에도 같은 검증으로 실패하므로 "출력 재생성"이 일어날 일이 없다.
   */
  private boolean judgeQueryOrFalse(String scriptContent) {
    try {
      return validateAndJudgeQuery(
          pipelineDataSchema.validator(), substituteForValidation(scriptContent));
    } catch (UnsafeSqlException e) {
      return false;
    }
  }

  /**
   * {@code {{#N}}} 스텝 참조만 더미 테이블 참조로 치환한다({@code {{last_run_at}}} 은 그대로 둔다).
   *
   * <p>{@link #substituteStepReferencesForValidation}과 분리한 이유(코드리뷰 MEDIUM): {@link
   * SqlValidator#incrementalWarnings}는 <b>{@code {{last_run_at}}} 이 원문에 남아 있어야</b> 동작한다 (없으면 증분 스텝이
   * 아니라고 보고 빈 목록을 돌려준다). 그런데 스텝 참조가 남아 있으면 JSqlParser 파싱이 실패하고, 그 예외는 조용히 삼켜져 역시 빈 목록이 된다 — 즉 두 치환을
   * 한 덩어리로 쓰든 아예 안 쓰든 경고가 영원히 안 나온다. 그래서 "스텝 참조만" 바꾸는 이 단계가 따로 필요하다.
   */
  private static String substituteStepReferences(String sql, UnaryOperator<String> qualifier) {
    // null 본문은 그대로 돌려준다(WD-585) — 조회·참조 판정 등 다른 호출부도 null 스크립트에서 NPE 가 나지 않게.
    if (sql == null) {
      return null;
    }
    Matcher matcher = STEP_REFERENCE_PATTERN.matcher(sql);
    StringBuilder result = new StringBuilder();
    while (matcher.find()) {
      // 러너의 실제 치환과 같은 꼴 — 파이프라인 검증은 PipelineDataSchema.qualify(Tibero 는
      // "GENIA_T{id}"."STEP_REF_N", PG 는 DataSchema.qualify 그대로), 데이터셋 참조 집계는 DataSchema.qualify.
      String dummyTableRef = qualifier.apply("step_ref_" + matcher.group(1));
      matcher.appendReplacement(result, Matcher.quoteReplacement(dummyTableRef));
    }
    matcher.appendTail(result);
    return result.toString();
  }

  @Transactional(readOnly = true)
  public PageResponse<PipelineResponse> getPipelines(int page, int size) {
    List<PipelineResponse> content = pipelineRepository.findAll(page, size);
    long totalElements = pipelineRepository.count();
    int totalPages = (int) Math.ceil((double) totalElements / size);
    return new PageResponse<>(content, page, size, totalElements, totalPages);
  }

  @Transactional(readOnly = true)
  public PipelineDetailResponse getPipelineById(Long id) {
    PipelineResponse pipeline =
        pipelineRepository.findById(id).orElseThrow(PipelineNotFoundException::new);

    Clearance viewer = clearanceResolver.current();
    // 가리기 전 전체 목록 — 판정이 {{#N}} 참조 해석에 다른 스텝의 원문·출력을 쓰므로 가림 적용 전 목록을 판정에 쓴다.
    List<PipelineStepResponse> orderedSteps =
        stepRepository.findByPipelineId(id, datasetAccessGuard.visibility(viewer)).stream()
            .map(this::attachIncrementalMeta)
            .map(PipelineService::withoutStaleInlineAuth)
            .toList();
    // 볼 수 없는 데이터셋을 다루는 스텝은 원문(SQL 의 물리 테이블명 등)을 가린다(WD-1306). 판정 근거가 없는 스텝은 허용한다 —
    // 출력·입력·SQL 이 없어 가릴 단서가 없는 PYTHON/API_CALL 스텝까지 가리면 편집 화면이 쓸모없어진다. 판정 불가 허용은 사람 조회자에게만이고
    // AI 대행 요청도 사람 규칙(canSeeStepScript)으로만 판정한다 — 가림의 목적은 조회자가 못 보는 데이터셋 식별자를 숨기는 것이다.
    List<PipelineStepResponse> steps =
        orderedSteps.stream()
            .map(
                step ->
                    isStepTextMaskedFor(viewer, step, orderedSteps)
                        ? step.withScriptMasked()
                        : step)
            .toList();

    var updatedAt = pipelineRepository.findUpdatedAtById(id).orElse(null);

    String updatedByUsername =
        pipelineRepository
            .findUpdatedByById(id)
            .flatMap(userRepository::findById)
            .map(user -> user.name())
            .orElse(null);

    return new PipelineDetailResponse(
        pipeline.id(),
        pipeline.name(),
        pipeline.description(),
        pipeline.isActive(),
        pipeline.createdBy(),
        steps,
        pipeline.createdAt(),
        updatedAt,
        updatedByUsername);
  }

  /**
   * SQL 스텝에 증분 처리 관련 어드바이저리 경고와 "전체 재생성 예약이 실제로 무엇을 하는가"({@code fullRebuildMode})를 계산해 붙인다(Task 7).
   * 저장을 막지 않는다 — 상세 조회 시 매번 다시 계산해 사용자에게 보여줄 뿐이다.
   *
   * <p>경고:
   *
   * <ul>
   *   <li>{@code {{last_run_at}}} + GROUP BY/집계/윈도우/DISTINCT — {@link
   *       SqlValidator#incrementalWarnings}
   *   <li>{@code {{last_run_at}}} + APPEND — 매 실행 바뀐 행이 추가로 한 번 더 쌓여 중복된다(MERGE 권장)
   *   <li>{@code {{last_run_at}}} + MERGE/APPEND 가 자기 출력을 입력으로도 읽음 — 이 스텝이 쓴 행이 다음 실행에 다시 읽혀 변환이 거듭
   *       적용된다({@link #readsOwnOutputIncrementally}, WD-432)
   * </ul>
   *
   * <p>{@code fullRebuildMode} 는 문자열 경고가 아니라 별도 필드로 노출한다 — 웹 UI(Task 8)가 문구를 파싱하지 않고도 "전체 재생성"(출력
   * 재작성)과 "전체 재읽기"(출력은 그대로, 입력만 전체)를 정확히 갈라 라벨을 붙이도록 하기 위해서다. 판정은 저장 시점 MERGE 검증(#saveSteps)과 같은
   * 검증+판정을 실패 시 false 로 감싼 {@link #judgeQueryOrFalse}로 내린다.
   */
  private PipelineStepResponse attachIncrementalMeta(PipelineStepResponse step) {
    // 증분 스텝이 아니면 경고도 재생성 모드도 없다(둘 다 기본값 유지) — 판정은 실행기와 같은 헬퍼(#739).
    if (!LastRunAtPlaceholder.isIncrementalStep(step.scriptType(), step.scriptContent())) {
      return step;
    }
    // 스텝 참조({{#N}})를 먼저 치환하고 넘긴다 — 원문 그대로 넘기면 JSqlParser 가 파싱에 실패하고
    // incrementalWarnings 가 그 RuntimeException 을 삼켜 항상 빈 목록을 돌려준다(코드리뷰 MEDIUM).
    // 이전 스텝 출력을 읽는 형태가 증분 스텝의 가장 흔한 모양이라, 사실상 경고가 아예 안 나왔다.
    // {{last_run_at}} 은 남겨야 한다 — incrementalWarnings 가 그 존재로 증분 여부를 판단한다.
    List<String> warnings =
        new java.util.ArrayList<>(
            pipelineDataSchema
                .validator()
                .incrementalWarnings(
                    substituteStepReferences(step.scriptContent(), pipelineDataSchema::qualify)));
    // equalsIgnoreCase — 실행기(PipelineAsyncRunner)가 로드 전략을 대소문자 무시로 해석하므로
    // 여기만 대소문자를 가리면 소문자 레거시 행("append")이 APPEND 로 실행되면서 경고만 빠진다.
    if ("APPEND".equalsIgnoreCase(step.loadStrategy())) {
      warnings.add("APPEND 와 {{last_run_at}} 을 함께 쓰면 수정된 행이 한 줄 더 추가되어 중복됩니다. MERGE 를 권장합니다.");
    }
    // 증분 스텝이 자기 출력을 입력으로도 읽으면 이 스텝이 쓴 행이 다음 실행에서 다시 「바뀐 행」으로 읽힌다(WD-432) — 경고만 붙인다.
    if (readsOwnOutputIncrementally(step)) {
      warnings.add(selfReadIncrementalWarning(step.outputDatasetName()));
    }
    String fullRebuildMode =
        judgeQueryOrFalse(step.scriptContent())
            ? PipelineStepResponse.FULL_REBUILD_MODE_REBUILD_OUTPUT
            : PipelineStepResponse.FULL_REBUILD_MODE_READ_ALL;
    return step.withIncrementalMeta(warnings, fullRebuildMode);
  }

  /**
   * 증분 스텝이 자기 출력 데이터셋을 입력으로도 읽는가(WD-432) — {@link #attachIncrementalMeta} 가 증분 스텝에만 부른다.
   *
   * <p>왜 위험한가: 러너는 책갈피 후보를 SQL 실행 <b>전</b>에 잡는다(PipelineAsyncRunner#captureIncrementalCandidate —
   * 실행 중 커밋된 행을 놓치지 않으려는 의도된 설계라 바꾸지 않는다). 그래서 이 스텝이 이번 실행에 출력에 쓴 행은 {@code _updated_at} 이 다음 책갈피보다
   * 늦어, 다음 실행의 {@code WHERE _updated_at >= {{last_run_at}}} 에 다시 걸린다. MERGE 면 같은 변환이 실행마다 거듭
   * 적용되고({@code v || 'x'} → v1x → v1xx …), APPEND 면 방금 추가한 행이 다시 읽혀 실행마다 사본이 불어난다. 외부 변경 없이 조용히
   * 일어나므로 저장을 막지는 않되 상세 조회 경고로 알린다(정당한 쓰임 — 예: 변환이 멱등인 경우 — 이 있을 수 있어 거부하지 않는다).
   *
   * <p>판정:
   *
   * <ul>
   *   <li>적재 방식 MERGE·APPEND 만(대소문자 무시 — 실행기와 같은 해석). REPLACE+증분은 저장에서 이미 거부되고, REPLACE 가 자기 출력을 읽는
   *       경우는 WD-426(OutputSelfReference) 이 따로 다룬다.
   *   <li>선언 입력(inputDatasetIds)에 출력이 있으면 바로 해당 — 파싱·자격이 필요 없다.
   *   <li>아니면 SQL 이 실제로 읽는 데이터셋 — WD-426 과 같이 테이블 이름이 아니라 보안 가드가 SQL 참조를 데이터셋 id 로 풀어 낸 읽기 집합으로
   *       본다(PG·Tibero 이름 규칙을 가드가 맞춰 준다). 저장 판정과 같은 문자열({@link #substituteForValidation})·같은 모드다.
   *       판정은 조회자 자격 기준이라, 조회자가 볼 수 없는 테이블을 함께 읽는 스텝(거부 결과)에서는 이 신호를 쓰지 않는다 — 존재를 드러내지 않는다. {@code
   *       {{#N}}} 더미는 판정에서 빠지므로 스텝 참조로 자기 출력을 읽는 경우는 보지 않는다.
   * </ul>
   *
   * <p>경고 계산이 상세 조회를 깨면 안 되므로 판정 실패(파싱 불가 등)는 "해당 없음"으로 본다.
   */
  private boolean readsOwnOutputIncrementally(PipelineStepResponse step) {
    Long outputId = step.outputDatasetId();
    if (outputId == null
        || !("MERGE".equalsIgnoreCase(step.loadStrategy())
            || "APPEND".equalsIgnoreCase(step.loadStrategy()))) {
      return false;
    }
    if (step.inputDatasetIds() != null && step.inputDatasetIds().contains(outputId)) {
      return true;
    }
    try {
      SqlAccessResult access =
          datasetAccessGuard.checkSql(
              clearanceResolver.current(),
              substituteForValidation(step.scriptContent()),
              SqlAccessMode.PIPELINE_SAVE);
      return access.allowed() && access.readDatasetIds().contains(outputId);
    } catch (UnsafeSqlException e) {
      // 파싱 불가 — 실행 시점 검증이 같은 이유로 실패하므로 경고할 일이 없다.
      return false;
    } catch (RuntimeException e) {
      // 그 밖의 판정 실패(DB 오류 등) — 어드바이저리 경고 때문에 상세 조회를 실패시키지 않는다.
      log.warn("증분 자기 출력 읽기 판정 실패 — 경고를 생략한다: stepId={}", step.id(), e);
      return false;
    }
  }

  /** {@link #readsOwnOutputIncrementally} 경고 문구(WD-432). 출력 이름을 볼 수 없으면(null) 이름 없이 쓴다. */
  static String selfReadIncrementalWarning(String outputDatasetName) {
    String target = outputDatasetName != null ? "(" + outputDatasetName + ")" : "";
    return "{{last_run_at}} 을 쓰는 스텝이 자기 출력 데이터셋"
        + target
        + "을 입력으로도 읽습니다. 이 스텝이 쓴 행이 다음 실행에서 다시 「바뀐 행」으로 읽혀 같은 변환이 실행마다 거듭 적용되거나(MERGE) 행이"
        + " 거듭 쌓일 수 있습니다(APPEND). 입력과 출력을 다른 데이터셋으로 나누거나 {{last_run_at}} 조건을 빼세요.";
  }

  /**
   * 전체 재생성/재읽기 예약(해제). 이 시점에는 데이터를 지우지 않는다 — 다음 실행이 비우기(SELECT 자동 적재 스텝) 또는 전체 읽기(사용자 DML 스텝)를 실제로
   * 한 트랜잭션에서 수행한다.
   *
   * <p><b>주의(운영 문서화 대상) — 사용자가 직접 쓴 INSERT/UPDATE/DELETE 증분 스텝은 "예약"이 출력을 재생성하지 않는다.</b> {@code
   * {{last_run_at}}} 이 {@code -infinity} 로 바뀌어 전체 행을 다시 읽을 뿐이고, 그 다음에 무엇을 하는지는 사용자 SQL
   * 자체(INSERT/UPDATE/DELETE 로직)에 달려 있다. 반면 SELECT 자동 적재 스텝(MERGE/APPEND)은 실행기가 출력을 비우고 전체를 다시 채운다.
   * 두 경우를 뭉뚱그려 "전체 재생성"이라 안내하면 사용자 DML 스텝에서는 거짓 약속이 된다 — 호출부(웹 UI 등)는 스텝의 로드 전략을 보고 문구를 갈라 써야 한다.
   *
   * @throws PipelineNotFoundException 파이프라인에 그 stepId 가 없을 때(다른 파이프라인의 스텝 포함)
   * @throws IllegalArgumentException {@code pending=true} 인데 스텝 SQL 이 {@code {{last_run_at}}} 을 쓰지
   *     않을 때 — 그런 스텝은 실행기가 증분 경로를 타지 않아 예약 플래그를 영원히 해제하지 못한다.
   */
  @Transactional
  public void setFullRebuildPending(Long pipelineId, Long stepId, boolean pending) {
    PipelineStepResponse step =
        stepRepository.findByPipelineId(pipelineId).stream()
            .filter(s -> s.id().equals(stepId))
            .findFirst()
            .orElseThrow(PipelineNotFoundException::step);
    // 실행기와 같은 판정("SQL 스텝 + {{last_run_at}}")으로 거른다(#739). 플레이스홀더만 보면 PYTHON 스텝
    // 스크립트 주석 속 문자열에도 예약이 들어가, 실행기가 소비하지 않는(화면에도 안 보이는) 예약이 남았다가
    // 같은 이름·출력의 증분 SQL 로 바꿔 저장하는 순간 이월되어 확인 없이 출력을 지운다.
    // 해제(pending=false)는 스텝 종류와 무관하게 허용한다 — 이미 남은 예약을 치울 수 있어야 한다.
    if (pending
        && !LastRunAtPlaceholder.isIncrementalStep(step.scriptType(), step.scriptContent())) {
      throw new IllegalArgumentException("{{last_run_at}} 을 쓰는 SQL 스텝만 전체 재생성을 예약할 수 있습니다.");
    }
    stepRepository.setFullRebuildPending(stepId, pending);
  }

  /**
   * 가려서 내려간 스텝을 되돌려 보낸 요청의 스크립트를 저장 원문으로 채운 사본을 만든다(WD-1306).
   *
   * <p>조회가 볼 수 없는 데이터셋을 다루는 스텝의 원문을 null 로 가리므로(scriptMasked), 그 응답을 편집해 저장하면 같은 id 로 {@code
   * scriptContent: null} 이 돌아온다. 이를 저장 원문으로 되돌려 둬야 저장이 "스크립트 없음"으로 실패하거나 원문을 지우지 않는다. 대상은 id 가 있고
   * 스크립트가 빈 값이며 같은 id 의 저장 스텝을 조회자가 볼 수 없는(조회 가림과 같은 판정) 요청뿐이다 — 볼 수 있는 스텝의 빈 SQL 은 그대로 두어 기존 검증이
   * 거부하게 하고, 새 SQL 을 보낸 스텝도 그대로 두어 기존 저장 게이트가 판정하게 한다.
   */
  private RestoredSteps restoreMaskedScripts(
      List<PipelineStepRequest> requests, List<PipelineStepResponse> stored, Clearance viewer) {
    // null 원소는 짝짓기에서 NPE 가 나므로(List.of 는 contains(null) 도 NPE 라 stream 으로 본다) 그대로 넘겨 형태
    // 검사(validateStepShapes)가 400 으로 거부하게 한다. 되채울 후보가 없으면 짝짓기를 하지 않는다 — 짝짓기는 모르는 id·중복 id 를
    // 바로 거부하므로, 후보 없는 저장의 오류 순서(형태·DAG 검증 먼저)를 바꾸지 않게 한다.
    if (requests == null
        || stored == null
        || stored.isEmpty()
        || requests.stream().anyMatch(Objects::isNull)
        || requests.stream().noneMatch(PipelineService::isRestoreCandidate)) {
      return new RestoredSteps(requests, Set.of());
    }
    // 요청 i 번째와 짝지어지는 저장 스텝 — 저장(saveSteps)과 같은 짝짓기(id 먼저, 없으면 이름)를 써야 이름만 보낸 스텝(AI 도구)도
    // 아래 위치 표에 들어가 가린 스텝의 {{#N}} 재번호가 "삭제된 스텝"으로 오판하지 않는다(리뷰 ②).
    List<PipelineStepResponse> matched = matchExistingSteps(stored, requests);
    // 저장 스텝 id → 요청에서의 새 1-기반 위치. 실행기는 {{#N}} 을 step_order 로 풀고 step_order 는 요청 순서로 다시 매겨지므로,
    // 되채우는 원문의 {{#N}} 도 같은 기준으로 옮겨야 다른 스텝 출력을 읽지 않는다.
    Map<Long, Integer> newPosById = new HashMap<>();
    for (int i = 0; i < matched.size(); i++) {
      if (matched.get(i) != null) {
        newPosById.put(matched.get(i).id(), i + 1);
      }
    }
    List<PipelineStepRequest> restored = new ArrayList<>(requests.size());
    Set<Integer> restoredIndexes = new HashSet<>();
    for (int i = 0; i < requests.size(); i++) {
      PipelineStepRequest req = requests.get(i);
      PipelineStepResponse match = matched.get(i);
      // 되채움은 id 로 가리킨 가린 스텝만 한다(가린 스텝은 웹·AI 모두 id 를 보낸다). 스크립트 유형이 저장과 같을 때만 되채운다 —
      // 유형을 바꿔 보낸 요청까지 되채우면 SQL 원문이 SQL 저장 게이트(유형이 SQL 일 때만 판정)를 건너뛰어 다른 유형으로 저장되고,
      // 이후 조회 판정이 SQL 판정을 건너뛰어 숨긴 테이블명이 드러난다.
      if (match != null
          && isRestoreCandidate(req)
          && Objects.equals(req.scriptType(), match.scriptType())
          && isStepTextMaskedFor(viewer, match, stored)) {
        rejectIfMaskedJudgmentChanged(req, match, requests, stored, matched, newPosById);
        // 유형별로 가려진 내용을 되채운다 — AI_CLASSIFY/API_CALL 은 설정(WD-1313), 그 외는 스크립트 원문.
        if ("AI_CLASSIFY".equals(match.scriptType())) {
          restored.add(req.withAiConfig(match.aiConfig()));
        } else if ("API_CALL".equals(match.scriptType())) {
          restored.add(req.withApiConfig(match.apiConfig()));
        } else {
          restored.add(
              req.withScriptContent(
                  renumberStepReferences(match.scriptContent(), stored, newPosById)));
        }
        restoredIndexes.add(i);
      } else {
        restored.add(req);
      }
    }
    return new RestoredSteps(restored, restoredIndexes);
  }

  /**
   * 되채움 결과 — 되채운 요청 목록과, 그중 저장 원문으로 되채운 스텝의 요청 위치(0-기반). 저장 검증이 이 위치의 실패 문구에서 원문을 뺀다(WD-1306 리뷰
   * 후속).
   */
  private record RestoredSteps(List<PipelineStepRequest> steps, Set<Integer> restoredIndexes) {}

  /** 되채울 후보인가 — id 로 기존 스텝을 가리키고 스크립트를 비워 보낸(가린 상세를 되돌려 보낸) 요청. */
  private static boolean isRestoreCandidate(PipelineStepRequest req) {
    if (req.id() == null) {
      return false;
    }
    // 유형별로 "가려서 비운 값" 이 돌아온 모양인지 본다 — AI_CLASSIFY 는 aiConfig, API_CALL 은 apiConfig(WD-1313).
    if ("AI_CLASSIFY".equals(req.scriptType())) {
      return req.aiConfig() == null || req.aiConfig().isEmpty();
    }
    if ("API_CALL".equals(req.scriptType())) {
      return req.apiConfig() == null || req.apiConfig().isEmpty();
    }
    return req.scriptContent() == null || req.scriptContent().isBlank();
  }

  /** 가림 대상 설정이 있는가 — AI_CLASSIFY 의 aiConfig 또는 API_CALL 의 apiConfig 가 비어 있지 않음(WD-1313). */
  private static boolean hasMaskableConfig(PipelineStepResponse step) {
    return ("AI_CLASSIFY".equals(step.scriptType())
            && step.aiConfig() != null
            && !step.aiConfig().isEmpty())
        || ("API_CALL".equals(step.scriptType())
            && step.apiConfig() != null
            && !step.apiConfig().isEmpty());
  }

  /**
   * 가릴(조회)·되채울(저장) 내용 — 스크립트 원문 또는 유형별 설정 — 이 있는가(WD-1313). 조회 가림과 저장 되채움이 같은 판정을 써야 가린 것만 되채운다.
   */
  private static boolean hasMaskableContent(PipelineStepResponse step) {
    return step.scriptContent() != null || hasMaskableConfig(step);
  }

  /**
   * 이 스텝의 원문·설정이 조회자에게 가려지는가 — 조회 가림(getPipelineById)·저장 되채움·저장 재저장 예외(mayResave)가 함께 쓰는 한 판정이다
   * (WD-1467). 가릴 내용은 낡은 inlineAuth 를 뺀 값으로 본다 — 조회 응답이 그 값을 보이므로, 원본으로 보면 inlineAuth 만 남은 옛 행이
   * 조회에선 보이는데 저장에선 가린 것으로 판정돼 판정이 어긋난다.
   */
  private boolean isStepTextMaskedFor(
      Clearance viewer, PipelineStepResponse step, List<PipelineStepResponse> orderedSteps) {
    return hasMaskableContent(withoutStaleInlineAuth(step))
        && !canSeeStepScript(viewer, step, orderedSteps, true);
  }

  /**
   * 되채운 가린 원문이 지금 저장 검증(SQL 안전 정책·PYTHON 차단 규칙)을 통과하지 못할 때의 문구(WD-1306 리뷰 후속) — 원문을 볼 수 없는 편집자에게 검증
   * 문구 속 원문 조각을 보이지 않는다.
   */
  static final String MASKED_SCRIPT_INVALID_MESSAGE =
      "원문을 볼 수 없는 스텝의 스크립트가 지금 저장 규칙을 통과하지 못합니다. 원문을 볼 수 있는 사용자가 고쳐야 저장할 수 있습니다.";

  /**
   * 되채운 가린 스텝이면 그 스텝의 스크립트 검증 실패를 대신할 원문 없는 문구, 아니면 null(원래 검증 문구를 그대로 쓴다) — SQL·PYTHON 검증이 같은 규칙을
   * 쓰게 한 곳에 둔다(WD-1306 리뷰 후속).
   */
  private static String maskedScriptError(
      Set<Integer> restoredIndexes, int index, String stepName) {
    return restoredIndexes.contains(index)
        ? stepError(stepName, MASKED_SCRIPT_INVALID_MESSAGE)
        : null;
  }

  /**
   * 되채운 가린 스텝이면 원문 없는 문구, 아니면 원래 검증 문구 — 로드 전략 검증(증분·자기 출력·MERGE)이 문구를 고르는 같은 분기를 한 곳에 둔다(WD-1316).
   */
  private static String maskIfRestored(
      Set<Integer> restoredIndexes, int index, String stepName, String original) {
    String masked = maskedScriptError(restoredIndexes, index, stepName);
    return masked != null ? masked : original;
  }

  /** 가린 스텝의 판정 근거(출력·입력)를 바꾼 저장을 거부할 때의 문구 — 뒤에 스텝 이름을 붙인다. */
  private static final String MASKED_STEP_CHANGE_MESSAGE =
      "원문을 볼 수 없는 스텝의 출력·입력 데이터셋(또는 그 스텝이 참조하는 스텝의 출력)은 바꿀 수 없습니다: ";

  /** 가린 API_CALL 스텝의 API 연결을 바꾼(또는 빠뜨린) 저장을 거부할 때의 문구 — 뒤에 스텝 이름을 붙인다(WD-1313). */
  private static final String MASKED_CONNECTION_CHANGE_MESSAGE =
      "설정을 볼 수 없는 API 호출 스텝의 API 연결은 바꿀 수 없습니다 — 받은 apiConnectionId 를 그대로 보내세요: ";

  /**
   * 가린 스텝의 로드 전략을 바꾼(또는 빠뜨린) 저장을 거부할 때의 문구 — 뒤에 스텝 이름을 붙인다(WD-1316). 가린 스텝의 로드 전략 검증(증분·MERGE PK
   * 등)이 원문·숨긴 출력을 판정하므로, 바꿔 보내 거부 문구로 그 내용을 떠보지 못하게 바꾸는 것 자체를 막는다.
   */
  static final String MASKED_LOAD_STRATEGY_CHANGE_MESSAGE =
      "원문을 볼 수 없는 스텝의 로드 전략은 바꿀 수 없습니다 — 받은 loadStrategy 를 그대로 보내세요: ";

  /**
   * 가린 AI_CLASSIFY 스텝의 의존(입력이 되는 앞 스텝)을 바꾼(또는 빠뜨린) 저장을 거부할 때의 문구 — 뒤에 스텝 이름을 붙인다(WD-1313 리뷰 후속).
   */
  static final String MASKED_DEPENDENCY_CHANGE_MESSAGE =
      "설정을 볼 수 없는 AI 분류 스텝의 의존 스텝과 그 출력은 바꿀 수 없습니다 — 받은 dependsOnStepNames 와 의존 스텝을 그대로 보내세요: ";

  /**
   * 가린 스텝의 가림 판정 근거가 요청에서 바뀌었으면 거부한다(WD-1306 리뷰 ①).
   *
   * <p>되채움 판정은 저장 스텝으로 하지만 저장은 요청의 설정으로 한다. 원문을 못 본 채 출력을 보이는 데이터셋으로 바꾸거나 숨긴 입력을 빼거나, 참조하는
   * 스텝({{#N}})의 출력을 바꿔 저장하면 원문이 새 설정과 함께 저장돼 다음 조회에서 드러난다. 그래서 판정 근거 — 자기 출력·명시 입력과 참조 스텝의 출력 — 가
   * 저장과 같아야 되채운다. "지금 판정으로 여전히 가려지는가"로 보지 않는 까닭: 자동 생성 TEMP 출력은 지금 숨김 등급이라도, 숨긴 입력을 뺀 뒤 러너가 TEMP 를
   * 다시 만들면 등급이 남은 입력 기준으로 낮아져 원문이 드러난다. SQL 이 읽는 테이블은 원문이 그대로라 바뀌지 않는다.
   *
   * <p>API_CALL 스텝은 API 연결 id 도 같아야 한다 — 연결이 바뀌면 되채운 숨은 설정이 다른 baseUrl 로 전송된다(WD-1313).
   */
  private static void rejectIfMaskedJudgmentChanged(
      PipelineStepRequest req,
      PipelineStepResponse match,
      List<PipelineStepRequest> requests,
      List<PipelineStepResponse> stored,
      List<PipelineStepResponse> matched,
      Map<Long, Integer> newPosById) {
    boolean changed = !sameOutput(req, match) || !sameInputs(req, match);
    // 명시 입력 없는 AI_CLASSIFY 는 의존 스텝도 판정 근거다(WD-1313 리뷰 후속). 문구를 따로 두는 까닭: 의존을 빠뜨린(AI 가 생략한)
    // 저장이 무엇을 고쳐야 하는지 알 수 있게 — API 연결과 같은 이유.
    if (!changed && aiDependencyInputsChanged(req, match, requests, stored, matched, newPosById)) {
      throw new IllegalArgumentException(MASKED_DEPENDENCY_CHANGE_MESSAGE + req.name());
    }
    // API_CALL 은 연결(apiConnectionId)도 판정 근거다(WD-1313). 되채운 숨은 path·헤더·본문은 실행 시 연결의 baseUrl 로 나가므로
    // 공격자가 통제하는 연결로 바꿔 보내면 숨은 설정이 새고(바꾸면 저장된 직접 입력 인증도 지워진다) 거부해야 한다. null 끼리는 같다.
    // 문구를 따로 두는 까닭: 출력·입력은 그대로인데 연결만 빠뜨린(AI 가 생략한) 저장이 무엇을 고쳐야 하는지 알 수 있게.
    if (!changed
        && "API_CALL".equals(match.scriptType())
        && !Objects.equals(req.apiConnectionId(), match.apiConnectionId())) {
      throw new IllegalArgumentException(MASKED_CONNECTION_CHANGE_MESSAGE + req.name());
    }
    // 설정 유형(AI_CLASSIFY·API_CALL)은 스크립트 원문이 없어 {{#N}} 참조 스캔을 건너뛴다(WD-1313).
    if (match.scriptContent() != null) {
      Matcher ref = STEP_REFERENCE_PATTERN.matcher(match.scriptContent());
      while (!changed && ref.find()) {
        int n = Integer.parseInt(ref.group(1));
        if (n < 1 || n > stored.size()) {
          continue; // 범위 밖 번호는 기존 검증 몫(renumberStepReferences 와 같다)
        }
        PipelineStepResponse refStored = stored.get(n - 1);
        Integer newPos = newPosById.get(refStored.id());
        // 참조 스텝이 요청에서 빠진 경우는 renumberStepReferences 가 거부한다.
        changed = newPos != null && !sameOutput(requests.get(newPos - 1), refStored);
      }
    }
    if (changed) {
      throw new IllegalArgumentException(MASKED_STEP_CHANGE_MESSAGE + req.name());
    }
    // WD-1316: SQL·PYTHON 은 로드 전략 검증(증분 {{last_run_at}}·MERGE PK)이 가린 원문·숨긴 출력을 판정하므로 로드 전략을 바꾼 저장을
    // 거부한다.
    // AI_CLASSIFY 는 WD-1318 입력 게이트가 다루고, 설정 유형(API_CALL)의 로드 전략 문구에는 원문 단서가 없어 SQL·PYTHON 만 본다.
    if (("SQL".equals(match.scriptType()) || "PYTHON".equals(match.scriptType()))
        && !sameRequestedLoadStrategy(
            req.loadStrategy(), match.loadStrategy(), match.scriptType())) {
      throw new IllegalArgumentException(MASKED_LOAD_STRATEGY_CHANGE_MESSAGE + req.name());
    }
  }

  /**
   * 명시 입력이 없는 가린 AI_CLASSIFY 의 암묵 입력이 바뀌었는가(WD-1313 리뷰 후속). 러너는 이 스텝의 입력을 의존 스텝({@code
   * dependsOnStepNames})의 출력으로 <b>이름으로</b> 풀므로, 의존을 바꾸거나 의존 이름이 가리키는 스텝·그 출력을 바꿔 저장하면 숨은 프롬프트가 다른
   * 데이터에 돈다 — 명시 입력·{@code {{#N}}} 참조 스텝 출력과 같이 판정 근거로 본다.
   *
   * <p>의존 이름마다 요청에서 그 이름을 가진 스텝을 찾아, 저장 짝짓기({@code matchExistingSteps} — 저장과 같은 규칙)가 그 스텝을 저장의 같은
   * 이름 스텝과 실제로 짝지었는지와 출력이 같은지 본다 — 저장 스텝 id 로 위치를 따라가면 두 스텝의 이름을 맞바꾸거나 의존 스텝을 빼고 다른 스텝에 그 이름을 붙이는
   * 저장을 놓친다(러너는 이름으로 푼다). 요청의 id 만 보지 않는 까닭: 원래 의존 스텝을 id 그대로 이름만 바꾸고 id 없는 새 스텝에 그 이름을 붙이면, 새 스텝은
   * 이미 id 로 짝지어진 저장 스텝과 짝지어지지 않아 새 스텝이 된다(PR #1652 리뷰). 짝지어지지 않았으면 다른 스텝이다.
   */
  private static boolean aiDependencyInputsChanged(
      PipelineStepRequest req,
      PipelineStepResponse match,
      List<PipelineStepRequest> requests,
      List<PipelineStepResponse> stored,
      List<PipelineStepResponse> matched,
      Map<Long, Integer> newPosById) {
    if (!"AI_CLASSIFY".equals(match.scriptType()) || !idSet(match.inputDatasetIds()).isEmpty()) {
      return false;
    }
    Set<String> depNames = nameSet(match.dependsOnStepNames());
    if (!nameSet(req.dependsOnStepNames()).equals(depNames)) {
      return true;
    }
    Map<String, PipelineStepResponse> storedByName = byName(stored, PipelineStepResponse::name);
    // 이름 → 요청 위치(첫 것) — 그 위치의 짝(matched)으로 저장의 어느 스텝인지 안다.
    Map<String, Integer> requestIndexByName = new HashMap<>();
    for (int i = 0; i < requests.size(); i++) {
      requestIndexByName.putIfAbsent(requests.get(i).name(), i);
    }
    for (String depName : depNames) {
      PipelineStepResponse storedDep = storedByName.get(depName);
      Integer reqIndex = requestIndexByName.get(depName);
      if (storedDep == null || reqIndex == null) {
        // 저장에 없던 의존은 판정이 이미 풀 수 없는 근거로 가렸다 — 요청에서 새로 그 이름이 생기거나 사라지면 근거가 바뀐 것이다.
        if ((storedDep == null) != (reqIndex == null)) {
          return true;
        }
        continue;
      }
      PipelineStepResponse paired = matched.get(reqIndex);
      PipelineStepRequest reqDep = requests.get(reqIndex);
      if (paired == null
          || !paired.id().equals(storedDep.id())
          || !sameOutput(reqDep, storedDep)
          || !sameDependencyContent(reqDep, storedDep, stored, newPosById)) {
        return true;
      }
    }
    return false;
  }

  /**
   * 의존 스텝이 만드는 데이터가 저장과 같은가(WD-1313 리뷰 후속) — 의존 스텝의 출력이 「자동 생성」이면 출력을 비워 보내도 같은 출력으로 보므로, 같은 스텝·같은
   * 출력이라도 스크립트·입력·의존·설정을 바꾸면 그 출력에 다른 데이터가 담겨 숨은 프롬프트가 그 데이터에 돈다. 그래서 의존 스텝의 내용도 판정 근거로 본다.
   *
   * <ul>
   *   <li>원문의 {@code {{#N}}} 은 저장 원문을 요청의 새 스텝 순서로 다시 매긴 뒤 비교한다 — 웹 편집기는 스텝을 옮기거나 끼우면 번호를 다시 매기므로
   *       글자 그대로 비교하면 정상 편집이 막히고, 앞에 스텝을 끼우고 옛 번호를 그대로 보내면(다른 스텝 출력을 읽게 됨) 통과한다(PR #1652 리뷰). 저장
   *       원문이 읽던 스텝이 요청에서 빠졌으면 다른 데이터를 읽게 되므로 바뀐 것이다.
   *   <li>비운 원문·설정은 가린 스텝의 되돌려 보내기라 같은 것으로 본다 — 되채움 후보 판정({@link #isRestoreCandidate})과 같은 기준(blank
   *       원문·빈 설정).
   *   <li>API 호출 설정은 저장·조회와 같이 낡은 직접 입력 인증을 뺀 값끼리 비교한다(조회 응답에서 빠진 값을 되돌려 보내도 같게).
   * </ul>
   */
  private static boolean sameDependencyContent(
      PipelineStepRequest req,
      PipelineStepResponse stored,
      List<PipelineStepResponse> storedSteps,
      Map<Long, Integer> newPosById) {
    if (!Objects.equals(req.scriptType(), stored.scriptType())
        || !sameInputs(req, stored)
        || !nameSet(req.dependsOnStepNames()).equals(nameSet(stored.dependsOnStepNames()))
        || !Objects.equals(req.apiConnectionId(), stored.apiConnectionId())) {
      return false;
    }
    if (req.apiConfig() != null
        && !req.apiConfig().isEmpty()
        && !Objects.equals(
            stripStaleInlineAuth(req.apiConfig(), req.apiConnectionId()),
            stripStaleInlineAuth(stored.apiConfig(), stored.apiConnectionId()))) {
      return false;
    }
    if (req.aiConfig() != null
        && !req.aiConfig().isEmpty()
        && !req.aiConfig().equals(stored.aiConfig())) {
      return false;
    }
    if (req.scriptContent() == null || req.scriptContent().isBlank()) {
      return true;
    }
    if (stored.scriptContent() == null) {
      return false;
    }
    try {
      return req.scriptContent()
          .equals(renumberStepReferences(stored.scriptContent(), storedSteps, newPosById));
    } catch (IllegalArgumentException e) {
      return false; // 저장 원문이 읽던 스텝이 요청에서 빠졌다 — 다른 데이터를 읽게 된다
    }
  }

  /** 의존 이름 목록을 집합으로(null 은 빈 집합) — 의존 비교는 순서와 무관하다. */
  private static Set<String> nameSet(List<String> names) {
    return names == null ? Set.of() : new HashSet<>(names);
  }

  /** 이름 → 첫 원소 표(null 원소는 건너뜀) — 러너가 의존을 이름으로 푸는 것과 같은 기준으로 한 번에 찾게 한다. */
  private static <T> Map<String, T> byName(
      List<T> items, java.util.function.Function<T, String> nameOf) {
    Map<String, T> map = new HashMap<>();
    for (T item : items) {
      if (item != null) {
        map.putIfAbsent(nameOf.apply(item), item);
      }
    }
    return map;
  }

  /** 요청 출력이 저장 출력과 같은가 — 기존 「자동 생성」 스텝은 출력을 비워 보내므로(웹 규칙, WD-222) null 도 같은 것으로 본다. */
  private static boolean sameOutput(PipelineStepRequest req, PipelineStepResponse match) {
    return Objects.equals(req.outputDatasetId(), match.outputDatasetId())
        || (req.outputDatasetId() == null && match.outputAutoGenerated());
  }

  /** 요청 명시 입력이 저장 입력과 같은 집합인가(순서 무관, null 은 빈 목록). */
  private static boolean sameInputs(PipelineStepRequest req, PipelineStepResponse match) {
    return idSet(req.inputDatasetIds()).equals(idSet(match.inputDatasetIds()));
  }

  private static Set<Long> idSet(List<Long> ids) {
    return ids == null ? Set.of() : new HashSet<>(ids);
  }

  /**
   * 저장 원문의 {@code {{#N}}} 을 새 스텝 순서 기준으로 다시 매긴다(WD-1306).
   *
   * <p>웹은 브라우저가 가진 원문만 재번호하므로 가린 스텝의 저장 원문은 옛 번호 그대로다. 저장 N 번째 스텝이 요청에서 새 위치로 옮겨졌으면 그 위치로 바꾸고, 요청에서
   * 사라졌으면(삭제) 다른 스텝 출력을 읽게 되므로 거부한다. 범위 밖 번호는 그대로 둔다(기존 검증 몫).
   */
  private static String renumberStepReferences(
      String script, List<PipelineStepResponse> stored, Map<Long, Integer> newPosById) {
    Matcher m = STEP_REFERENCE_PATTERN.matcher(script);
    StringBuilder sb = new StringBuilder();
    while (m.find()) {
      int n = Integer.parseInt(m.group(1));
      String replacement = m.group();
      if (n >= 1 && n <= stored.size()) {
        Integer newPos = newPosById.get(stored.get(n - 1).id());
        if (newPos == null) {
          throw new IllegalArgumentException("가려진 스텝이 참조하는 스텝은 삭제할 수 없습니다.");
        }
        replacement = "{{#" + newPos + "}}";
      }
      m.appendReplacement(sb, Matcher.quoteReplacement(replacement));
    }
    m.appendTail(sb);
    return sb.toString();
  }

  /** 편집 충돌 안내 문구(WD-353) — 웹은 코드로 충돌 창을 띄우고, 코드를 모르는 호출부(AI 도구 등)는 이 문구를 그대로 보인다. */
  static final String EDIT_CONFLICT_MESSAGE = "이 파이프라인은 편집을 시작한 뒤 다른 곳에서 변경되었습니다. 다시 불러온 뒤 저장하세요.";

  /**
   * 파이프라인을 고친다.
   *
   * @return 새로 저장된 수정 시각 — 웹이 다음 저장의 기준 버전으로 쓴다(WD-353). 돌려주지 않으면 저장 직후 재조회가 오기 전에 다시 고쳐 저장할 때 자기
   *     저장과 충돌한다.
   */
  @Transactional
  public LocalDateTime updatePipeline(Long id, UpdatePipelineRequest request, Long userId) {
    // 존재 확인 + 낙관적 잠금(WD-353). 행 잠금을 잡고 수정 시각을 읽어 편집 기준 버전과 비교한다 — 이름 중복·DAG 검증보다
    // 먼저 하는 이유: 낡은 화면에서 저장하면 낡은 내용으로 계산한 검증 오류 대신 "다른 곳에서 바뀌었다"를 먼저 알려야 한다.
    // 잠금은 이 트랜잭션 끝까지 유지되어 동시에 들어온 두 저장이 같은 버전으로 둘 다 통과하지 못한다.
    LocalDateTime currentUpdatedAt =
        pipelineRepository.lockById(id).orElseThrow(PipelineNotFoundException::new).updatedAt();
    EditConflictException.check(
        request.expectedUpdatedAt(), currentUpdatedAt, EDIT_CONFLICT_MESSAGE);

    // 감사용 저장 전 값(WD-462) — 요청이 아니라 저장값끼리 비교해야 "값이 같은 필드를 다시 보낸 저장"을 바뀐 것으로 세지 않는다(웹은 늘 전체를 보낸다).
    PipelineResponse beforeAudit =
        pipelineRepository.findById(id).orElseThrow(PipelineNotFoundException::new);
    List<List<Object>> stepsBeforeAudit = null;

    // 이름 변경 시 중복 검사 — 다른 파이프라인에 동일 이름이 있으면 409 반환 (#181)
    if (request.name() != null) {
      String currentName = pipelineRepository.findNameById(id).orElse(null);
      if (!request.name().equals(currentName) && pipelineRepository.existsByName(request.name())) {
        throw new PipelineNameConflictException(duplicateNameMessage(request.name()));
      }
    }

    // 스텝 0개 저장 거절(WD-1185) — steps 가 null 이면 "기존 스텝 유지"라 통과, 빈 목록만 거절한다. 다른 스텝 검증보다 앞.
    if (request.steps() != null && request.steps().isEmpty()) {
      throw new IllegalArgumentException(STEPS_REQUIRED_MESSAGE);
    }

    // 스텝 형태 검사(WD-585) — 존재(404)·낡은 버전(409)·이름 중복(409) 판정 뒤에 둔다(위 WD-353 순서 주석: 낡은 화면의 저장은 검증 오류보다
    // 충돌을 먼저 알린다). DAG 검증·이름 매칭(steps.get(i).name())보다는 앞이어야 한다 — 뒤면 null 원소가 NPE(500)로 터진다.
    // 저장 스텝은 한 번만 읽어 아래 제자리 갱신 단계와 함께 쓴다(UNRESTRICTED — 가림 판정은 아래에서 조회자 기준으로 따로 한다).
    List<PipelineStepResponse> existingStepsLoaded =
        request.steps() == null ? null : stepRepository.findByPipelineId(id);
    // 되채운 스텝의 요청 위치 — 아래 저장 검증이 이 스텝의 실패를 원문 없는 문구로 바꾼다(WD-1306 리뷰 후속).
    Set<Integer> restoredScriptIndexes = Set.of();
    if (existingStepsLoaded != null) {
      // 가려서 내려간 스텝(scriptContent=null, id 유지)을 되돌려 보낸 저장은 저장 원문으로 되돌린 뒤 검증한다(WD-1306) —
      // 그대로 두면 "스크립트가 비었다"로 거부되거나 PYTHON 스텝 원문이 지워진다. 형태 검사보다 앞이어야 한다.
      RestoredSteps restored =
          restoreMaskedScripts(request.steps(), existingStepsLoaded, clearanceResolver.current());
      request = request.withSteps(restored.steps());
      restoredScriptIndexes = restored.restoredIndexes();
    }
    validateStepShapes(request.steps());

    // Validate DAG if steps provided
    if (request.steps() != null) {
      executionService.validateDAG(request.steps());
      // 스크립트 유형 사전 검증(WD-547) — 메타데이터 갱신·기존 스텝 짝짓기·삭제·의존 비우기 같은 쓰기보다 먼저 둬야, 거부된 수정이
      // 아무것도 바꾸지 않는다(트랜잭션 롤백에만 기대지 않고 쓰기 자체를 하지 않는다). 내용(빈 스크립트) 검사는 WD-585 담당 —
      // SQL 은 위 validateStepShapes, PYTHON 은 기존 스텝과 짝짓는 saveSteps 에서 본다.
      validateStepScripts(request.steps());
    }

    // Update pipeline metadata
    LocalDateTime savedUpdatedAt =
        pipelineRepository.update(
            id, request.name(), request.description(), request.isActive(), userId);

    // 스텝 전체 교체 계약(요청이 스텝 목록 전체를 담는다)은 그대로지만, 저장 방식은 제자리 갱신이다(WD-108).
    // 예전에는 스텝을 전부 지우고 새 id 로 다시 만들었다 — pipeline_step_execution.step_id 가 ON DELETE CASCADE(V3)라
    // 저장 한 번(설명만 바꿔도)에 과거 실행의 스텝 상태·오류·적재 행 수가 통째로 지워졌다. 이제 같은 스텝은 id 를 유지한 채
    // UPDATE, 새 스텝만 INSERT, 요청에서 빠진 스텝만 DELETE 한다(지워진 스텝의 기록은 V139 의 SET NULL + step_name 스냅샷으로
    // 남는다).
    if (request.steps() != null) {
      List<PipelineStepResponse> existingSteps = existingStepsLoaded;
      // 변경 전 투영도 저장 후 값(조회 응답)과 같은 기준으로 만든다 — 연결이 있는 스텝에 DB 에 남은 예전 inlineAuth 를
      // 그대로 비교하면, 아무것도 안 바꾼 저장도 감사에 "steps" 변경으로 남는다(WD-934).
      stepsBeforeAudit =
          auditStepProjection(
              existingSteps.stream().map(PipelineService::withoutStaleInlineAuth).toList());
      // 왕복 보존용 기존 출력·입력 id — 이름이 아니라 파이프라인 전체 집합으로 비교한다(스텝 이름을 바꿔도 같은 출력을
      // 되돌려 보내는 저장이 막히지 않게). 웹은 해석된 출력(TEMP 폴백 포함)을 되돌려 보내므로 해석된 값을 쓴다.
      Set<Long> previouslySavedOutputIds = new java.util.HashSet<>();
      Set<Long> previouslySavedInputIds = new java.util.HashSet<>();
      for (PipelineStepResponse existing : existingSteps) {
        if (existing.outputDatasetId() != null) {
          previouslySavedOutputIds.add(existing.outputDatasetId());
        }
        previouslySavedInputIds.addAll(existing.inputDatasetIds());
      }

      // 1) 요청 스텝 ↔ 기존 스텝 짝짓기(요청 순서대로 짝지은 기존 스텝, 새 스텝은 null).
      List<PipelineStepResponse> matchedSteps = matchExistingSteps(existingSteps, request.steps());
      // Stream.toList() 는 null 원소를 허용한다 — 새 스텝 자리는 null id 로 saveSteps 에 넘어간다.
      List<Long> matchedStepIds =
          matchedSteps.stream().map(m -> m == null ? null : m.id()).toList();
      // 1-1) 자동 생성 출력 정규화(WD-222) — 웹 편집기·AI 도구는 조회 응답의 "해석된" 출력(출력 미지정이면 이 스텝의 러너 TEMP id)을 그대로
      // 되돌려 보낸다. 그대로 저장하면 output_dataset_id 가 TEMP id 로 고정돼 자동 생성 스텝이 "명시 출력" 처럼 보인다. 같은 스텝의
      // 소유 TEMP id 가 오면 미지정(null)으로 저장한다 — 러너도 같은 규칙으로 판정하지만(PipelineAsyncRunner), 저장값을 바로잡아 두면
      // 이미 고정된 기존 스텝도 다음 저장에서 스스로 풀린다. 다른 스텝·다른 파이프라인의 TEMP 는 여기서 바꾸지 않고 saveSteps 가 거부한다(WD-224).
      List<PipelineStepRequest> steps =
          normalizeOwnedTempOutputs(
              request.steps(),
              matchedStepIds,
              stepRepository.findTempDatasetIdsByStepIds(
                  matchedStepIds.stream().filter(java.util.Objects::nonNull).toList()));

      // 2) 요청에서 빠진 스텝만 지운다 — 먼저 지워야 그 이름을 새·이름 바뀐 스텝이 쓸 수 있다(UNIQUE (pipeline_id, name)).
      Set<Long> keptIds = new java.util.HashSet<>(matchedStepIds);
      keptIds.remove(null);
      List<Long> removedIds =
          existingSteps.stream()
              .map(PipelineStepResponse::id)
              .filter(sid -> !keptIds.contains(sid))
              .toList();
      // 2-1) 지울 스텝이 만든 자동 생성 임시 데이터셋을 미리 모아 둔다(WD-170) — 스텝을 지우면 source_pipeline_step_id 가
      // SET NULL(V36)이 되어 더는 찾을 수 없다. 실제 삭제는 저장이 끝난 뒤(7) 출력 참조를 다시 보고 한다.
      List<Long> removedStepTempIds = stepRepository.findAutoTempDatasetIdsByStepIds(removedIds);
      stepRepository.deleteSteps(id, removedIds);

      // 3) 남는 스텝의 입력·의존을 비운다 — 요청이 전체를 다시 보내므로 saveSteps 가 새 이름→id 맵으로 다시 잇는다.
      stepRepository.clearInputsAndDependencies(keptIds);

      // 4) 이름이 바뀌는 스텝은 임시 이름으로 비켜 둔다 — 이름 맞바꾸기(A↔B)도 UNIQUE 에 걸리지 않게(리포지토리 Javadoc).
      for (int i = 0; i < matchedSteps.size(); i++) {
        PipelineStepResponse before = matchedSteps.get(i);
        if (before != null && !before.name().equals(steps.get(i).name())) {
          stepRepository.renameStepTemporarily(id, before.id());
        }
      }

      // 5) 검증 + 제자리 갱신/새로 저장 + 입력·의존 재연결.
      saveSteps(
          id,
          steps,
          userId,
          previouslySavedOutputIds,
          previouslySavedInputIds,
          matchedSteps,
          existingSteps,
          restoredScriptIndexes);

      // 6) 남은 스텝의 증분 책갈피 이월 규칙. 스텝 행이 그대로라 책갈피도 그대로 남아 있으므로 "버려야 할 때"만 되돌린다.
      //
      // 출력 데이터셋이 바뀐 스텝은 책갈피를 버린다 — 새 출력은 과거 실행분을 받은 적이 없는데 책갈피만 이어받으면 그 구간이
      // 영원히 비는(=조용한 데이터 누락) 결과가 된다. 전체 읽기로 되돌리는 쪽이 안전하다. 비교는 "해석된" 출력(지정 출력, 없으면 이
      // 스텝의 러너 TEMP)으로 한다 — 스텝 id 가 유지되므로 출력 미지정 스텝의 러너 TEMP(source_pipeline_step_id = 스텝 id)도
      // 그대로 이어진다. 예전(삭제·재생성)에는 id 가 바뀌어 러너가 빈 TEMP 를 새로 만들었기 때문에 출력 미지정 스텝의 책갈피를 버렸지만,
      // 이제 같은 TEMP 에 계속 쌓이므로 버리면 오히려 전체를 다시 읽어 APPEND 가 중복을 만든다.
      // 스크립트(SQL)만 바뀐 경우는 예전처럼 이어받는다(이름 기준 이월 시절과 같은 의미).
      // 출력을 비워 보낸 스텝의 해석값(러너 TEMP)은 남는 스텝 전체를 한 번에 읽어 둔다(스텝마다 조회하지 않음).
      Map<Long, Long> tempByStepId = stepRepository.findTempDatasetIdsByStepIds(keptIds);
      for (int i = 0; i < matchedSteps.size(); i++) {
        PipelineStepResponse before = matchedSteps.get(i);
        if (before == null) {
          continue; // 새 스텝 — 책갈피 없음(기본값)
        }
        Long sid = before.id();
        PipelineStepRequest s = steps.get(i);
        Long newResolvedOutput =
            s.outputDatasetId() != null ? s.outputDatasetId() : tempByStepId.get(sid);
        boolean sameOutput =
            before.outputDatasetId() != null
                && java.util.Objects.equals(before.outputDatasetId(), newResolvedOutput);
        // 재생성 예약은 새 스텝이 증분 스텝일 때만 이월한다(#734). 실행기(PipelineAsyncRunner)는
        // "SQL 스텝 + {{last_run_at}} 사용"일 때만 증분 경로를 타며 그 경로에서만 예약을 소비·해제한다.
        // 그래서 예약 API(setFullRebuildPending)도 비증분 스텝의 예약을 거부한다 — 저장 경로로 같은
        // 상태를 만들면 화면에 안 보이고 취소도 못 하는 예약이 남았다가, 나중에 {{last_run_at}} 을 다시
        // 넣는 순간 확인 없이 출력 전체를 지운다. 비증분으로 저장하면 예약은 버린다(다시 증분으로
        // 되돌려도 되살아나지 않는다). 책갈피(lastRunAt) 이월 여부는 별개 사안이라 기존대로 둔다.
        boolean newStepIncremental =
            LastRunAtPlaceholder.isIncrementalStep(s.scriptType(), s.scriptContent());
        if (!sameOutput) {
          stepRepository.setCursor(sid, null, false);
        } else if (before.fullRebuildPending() && !newStepIncremental) {
          stepRepository.setCursor(sid, before.lastRunAt(), false);
        }
      }

      // 7) 뺀 스텝이 만든 자동 생성 임시 데이터셋을 지운다(WD-170). 그대로 두면 연결만 끊긴 채 남아, 같은 이름의 스텝을 다시 넣으면
      // 러너가 새 임시 데이터셋을 만들려다 이름(ptmp_<파이프라인 id>_<스텝>) 충돌로 매번 실패한다. 저장(5)이 끝난 뒤에 하는 이유: 같은 저장에서
      // 남는·새 스텝이 그 임시 데이터셋을 출력으로 넘겨받을 수 있다(왕복 보존 출력) — 저장 후 상태로 출력 참조를 봐야 한다.
      // 지울 임시 데이터셋을 편집자가 모두 볼 수 있어야 한다(WD-310) — 못 보면 403 으로 저장 전체가 되돌아간다(같은 트랜잭션).
      // 판정한 목록을 그대로 지운다(판정과 삭제가 다른 목록을 보지 않게).
      AutoTempDeletion temps = planAutoTempDeletion(removedStepTempIds, removedIds);
      pipelineSecurityGate.requireAutoTempsDeletable(userId, temps.deletable());
      deleteAutoTempDatasets(temps);
    }

    // 감사(WD-462) — 모든 검증·저장(위 7 의 403 판정 포함)이 끝난 뒤에 남긴다. 그 전에 거부되면 같은 트랜잭션이라 남지 않는다.
    auditPipelineUpdate(userId, id, beforeAudit, stepsBeforeAudit);
    return savedUpdatedAt;
  }

  /**
   * 수정 감사(WD-462). 저장 전 값과 저장 후 다시 읽은 값을 비교해 바뀐 항목 이름만 모은다 — 바뀐 항목이 없으면 남기지 않는다(ROLE_UPDATE·API 연결
   * 수정과 같은 규칙).
   *
   * <p>metadata: {@code name}(저장 후 이름), {@code changedFields}(name·description·isActive·steps 중 바뀐
   * 키). 스텝 SQL·Python 코드·API/AI 설정 값은 싣지 않는다.
   *
   * @param stepsBefore 저장 전 스텝 투영 — 스텝을 보내지 않은 수정(null)은 스텝을 비교하지 않는다
   */
  private void auditPipelineUpdate(
      Long userId, Long id, PipelineResponse before, List<List<Object>> stepsBefore) {
    PipelineResponse after =
        pipelineRepository.findById(id).orElseThrow(PipelineNotFoundException::new);
    List<String> changed = new ArrayList<>();
    if (!java.util.Objects.equals(before.name(), after.name())) changed.add("name");
    if (!java.util.Objects.equals(before.description(), after.description())) {
      changed.add("description");
    }
    if (before.isActive() != after.isActive()) changed.add("isActive");
    if (stepsBefore != null
        && !stepsBefore.equals(auditStepProjection(stepRepository.findByPipelineId(id)))) {
      changed.add("steps");
    }
    if (changed.isEmpty()) {
      return; // 실제 변경 없음 — 감사 생략
    }
    Map<String, Object> metadata = new java.util.LinkedHashMap<>();
    metadata.put("name", after.name());
    metadata.put("changedFields", changed);
    auditRecorder.record(
        userId,
        "UPDATE",
        PipelineAuditRecorder.RESOURCE_PIPELINE,
        id,
        "파이프라인 수정: "
            + after.name()
            + " (바뀐 항목: "
            + PipelineAuditRecorder.changedLabels(changed, AUDIT_FIELD_LABELS)
            + ")",
        metadata);
  }

  /**
   * 스텝 "변경 여부" 판정용 투영(WD-462) — 저장되는 내용만 순서대로 담는다. 스텝 id(제자리 갱신이라 같은 스텝은 유지되지만 비교 대상이 아님)·증분
   * 책갈피·재생성 예약(저장의 부수 효과)·출력 이름(가시성에 따라 달라짐)은 뺀다. 입력·의존 목록은 조회 순서가 정해져 있지 않아 정렬한다. 값은 비교에만 쓰고 감사에
   * 싣지 않는다.
   */
  private static List<List<Object>> auditStepProjection(List<PipelineStepResponse> steps) {
    return steps.stream()
        .map(
            s ->
                java.util.Arrays.<Object>asList(
                    s.name(),
                    s.description(),
                    s.scriptType(),
                    s.scriptContent(),
                    s.outputDatasetId(),
                    s.inputDatasetIds() == null
                        ? List.of()
                        : s.inputDatasetIds().stream().sorted().toList(),
                    s.dependsOnStepNames() == null
                        ? List.of()
                        : s.dependsOnStepNames().stream().sorted().toList(),
                    s.stepOrder(),
                    s.loadStrategy(),
                    s.apiConfig(),
                    s.aiConfig(),
                    s.pythonConfig(),
                    s.apiConnectionId()))
        .toList();
  }

  /** 생성·삭제 감사 metadata(WD-462) — 이름·스텝 수만. */
  private static Map<String, Object> pipelineSnapshot(String pipelineName, int stepCount) {
    Map<String, Object> snapshot = new java.util.LinkedHashMap<>();
    snapshot.put("name", pipelineName);
    snapshot.put("stepCount", stepCount);
    return snapshot;
  }

  /**
   * 함께 지울 자동 생성 임시 데이터셋만 고른다(WD-170) — 삭제 경로와 삭제 영향 조회가 같은 판정을 쓰게 하는 단일 지점이다(화면의 N 과 실제로 지워지는 개수가
   * 어긋나지 않게).
   *
   * <p>{@code excludedStepIds} 밖의 스텝이 출력({@code output_dataset_id})으로 쓰는 임시 데이터셋은 남긴다 — 데이터셋
   * 삭제({@code DatasetService.deleteDataset})가 출력 참조 시 거부하는 것과 같은 규칙이다. 입력으로만 참조하는 스텝은 막지 않는다(데이터셋
   * 삭제와 같음 — {@code pipeline_step_input.dataset_id} 가 ON DELETE CASCADE 라 그 입력 연결만 함께 사라진다).
   *
   * @param tempIds 후보 임시 데이터셋 id(지울 스텝들이 만든 것)
   * @param excludedStepIds 곧 지워질(또는 이미 지운) 스텝 — 자기 임시 데이터셋을 출력으로 되돌려 저장해 둔 경우를 참조로 세지 않는다
   */
  private List<Long> selectDeletableAutoTemps(
      List<Long> tempIds, Collection<Long> excludedStepIds) {
    Set<Long> usedAsOutput =
        stepRepository.findDatasetIdsUsedAsOutputExcludingSteps(tempIds, excludedStepIds);
    return tempIds.stream().filter(tid -> !usedAsOutput.contains(tid)).toList();
  }

  /**
   * 자동 생성 임시 데이터셋을 데이터셋 삭제 경로로 지운다(WD-170) — 물리 테이블(DROP)·행 검색 색인·컬럼 메타·데이터셋 행(태그·즐겨찾기 등은 FK
   * CASCADE)·감사 로그까지 기존 삭제와 똑같다. 호출자 트랜잭션에 합류하므로(같은 커넥션, PostgreSQL DDL 은 트랜잭션 안) 중간에 실패하면 스텝·파이프라인
   * 삭제까지 함께 되돌아간다 — 반쯤 지워진 상태가 남지 않는다.
   *
   * <p>출력 참조 판정을 먼저 해서 걸러 낸다. 데이터셋 삭제의 출력 참조 거부(DatasetInUseException)는 합류한 트랜잭션을 롤백 전용으로 만들어 잡아도
   * 커밋이 실패하므로, 거부에 기대지 않고 미리 거른다(그 거부는 안전망으로만 남는다). 데이터셋 소유자·보안 등급 확인은 하지 않는다 — 파이프라인을 지울 수 있는 사람이면
   * 그 파이프라인이 만든 임시 데이터셋도 지워져야 한다. 단 호출자가 볼 수 없는 것이 있으면 사용자 요청 경로가 먼저 거부한다(WD-310 — {@link
   * PipelineSecurityGate#requireAutoTempsDeletable}).
   *
   * <p>{@link #planAutoTempDeletion} 이 고른(사용자 경로면 판정까지 마친) 목록을 그대로 지운다 — 여기서 다시 고르지 않는다(판정과 삭제가 다른
   * 목록을 보지 않게).
   */
  private void deleteAutoTempDatasets(AutoTempDeletion temps) {
    // 여러 테이블을 한 트랜잭션에서 지우므로 일괄 삭제 경로로 부른다 — 첫 DROP 보다 먼저 테넌트 PYTHON 읽기 권한 동기화 잠금을 잡는다(WD-629).
    // 이 트랜잭션은 그 전에 메타 행만 고쳐 데이터 테이블 잠금이 없으므로 순서(동기화 잠금 → 테이블 잠금)가 지켜진다.
    tempDatasetService.deleteTempDatasets(temps.deletable());
    if (temps.deletable().size() < temps.candidates().size()) {
      log.info(
          "Kept {} auto temp dataset(s) still used as output by other steps: {}",
          temps.candidates().size() - temps.deletable().size(),
          temps.candidates().stream().filter(t -> !temps.deletable().contains(t)).toList());
    }
  }

  /**
   * 지울 자동 생성 임시 데이터셋 계획(WD-310) — 후보 전체와 그중 실제로 지울 것(다른 스텝이 출력으로 쓰지 않는 것).
   *
   * @param candidates 스텝이 만든 임시 데이터셋 후보 전체(남긴 것을 기록하는 데 쓴다)
   * @param deletable 지울 것 — 사용자 경로는 이 목록을 판정한 뒤 그대로 지운다
   */
  private record AutoTempDeletion(List<Long> candidates, List<Long> deletable) {}

  /** 후보에서 지울 것을 골라 계획으로 묶는다 — 판정·삭제·삭제 영향 조회가 같은 선택을 쓴다. */
  private AutoTempDeletion planAutoTempDeletion(
      List<Long> tempIds, Collection<Long> excludedStepIds) {
    return new AutoTempDeletion(tempIds, selectDeletableAutoTemps(tempIds, excludedStepIds));
  }

  /**
   * 파이프라인을 지우면 함께 지워질 자동 생성 임시 데이터셋 개수(WD-170 — 삭제 확인 창 안내용). 실제 삭제({@link #deletePipeline})와 같은
   * 판정({@link #selectDeletableAutoTemps})을 쓴다. 함께 꺼질 하류 연쇄 트리거 목록도 담는다(WD-419).
   *
   * @throws PipelineNotFoundException 파이프라인이 없을 때
   */
  @Transactional(readOnly = true)
  public PipelineDeleteImpactResponse getDeleteImpact(Long id, Long userId) {
    // 조회 전용 트랜잭션이라 행 잠금(lockById)을 쓸 수 없고 스텝 목록만으로는 "없음"과 "스텝 0개"를 가릴 수 없어, 존재는 여기서 한 번 본다.
    if (!pipelineRepository.existsById(id)) {
      throw new PipelineNotFoundException();
    }
    List<Long> deletable = planPipelineDeletion(id).temps().deletable();
    // 볼 수 없는 것이 있으면 삭제가 403 이다(WD-310) — 확인 창이 미리 막도록 알리고, 개수에는 볼 수 있는 것만 센다(숨긴 개수를 드러내지 않게).
    int hidden = pipelineSecurityGate.hiddenCount(userId, deletable);
    // 진행 중 실행이 있으면 삭제가 409 다(WD-437) — 확인 창이 미리 막고 안내하도록 알린다. 실제 판정은 삭제 시점에 잠금과 함께 다시 한다.
    // 삭제하면 꺼질 하류 연쇄 트리거(WD-419) — 삭제가 조용히 끄던 것을 확인 창에서 미리 알린다. 꺼지는 대상만 보이도록 켜진 것만 담는다.
    return new PipelineDeleteImpactResponse(
        deletable.size() - hidden,
        hidden > 0,
        executionRepository.findActiveExecutionState(id),
        triggerRepository.findEnabledDownstreamChainTriggers(id));
  }

  /**
   * 저장된 연결(apiConnectionId)을 쓰는 스텝의 apiConfig 에서 직접 입력 인증({@code inlineAuth})만 뺀 설정을 돌려준다(WD-934).
   *
   * <p>왜: 연결이 있으면 실행기가 연결의 인증을 쓰고 inlineAuth 는 무시한다. 그런데 화면에서 직접 입력 → 연결로 바꾸면 입력해 둔 비밀값이 안 보이는 채 DB
   * 에 남아 조회 응답으로 되돌아온다. 그래서 저장·조회 양쪽에서 뺀다.
   *
   * <p>연결이 없거나 설정이 없거나 inlineAuth 가 없으면 같은 객체를 그대로 돌려주고, 아니면 원본을 건드리지 않고 inlineAuth 만 뺀 새 맵을 돌려준다.
   */
  static Map<String, Object> stripStaleInlineAuth(
      Map<String, Object> apiConfig, Long apiConnectionId) {
    if (apiConnectionId == null || apiConfig == null || !apiConfig.containsKey("inlineAuth")) {
      return apiConfig;
    }
    Map<String, Object> copy = new java.util.LinkedHashMap<>(apiConfig);
    copy.remove("inlineAuth");
    return copy;
  }

  /**
   * 저장될 기준(연결이 있으면 낡은 inlineAuth 를 뺀)으로 API 호출 설정이 비었는가(WD-934 리뷰 후속).
   *
   * <p>왜: 연결 스텝은 inlineAuth 가 저장·조회에서 빠지므로, 원본에 inlineAuth 만 있으면 실제로는 빈 설정이 저장된다. 판정도 같은 기준이어야 첫
   * 저장은 통과하고 그 조회 값으로 한 다음 저장만 막히는 어긋남이 없다. 연결 스텝도 실행기는 path 가 있어야 호출하므로 빈 설정은 실행할 수 없다.
   */
  private static boolean isEmptyApiCallConfig(Map<String, Object> apiConfig, Long apiConnectionId) {
    Map<String, Object> effective = stripStaleInlineAuth(apiConfig, apiConnectionId);
    return effective == null || effective.isEmpty();
  }

  /**
   * 짝지은 기존 스텝이 연결을 쓰면서 저장 기준으로 빈 설정인 행이고, 요청이 같은 연결로 그 스텝을 되돌려 보낸 것인가(WD-934 리뷰 후속, WD-585 와 같은
   * "바뀌지 않은 스텝" 예외). 예전 버전이 남긴 「연결 + inlineAuth 만」 행과, 그 행을 한 번 재저장해 inlineAuth 가 지워진 「연결 + {}」 행이
   * 여기에 든다 — 둘 다 조회에서 {} 로 보이므로 그 값을 그대로 보낸 저장(다른 곳만 고친 저장)을 막지 않는다. 재저장이 inlineAuth 를 지우므로 「연결 +
   * {}」 행도 받아야 두 번째 저장부터 다시 막히지 않는다.
   *
   * <p>호출부가 이 판정을 mayResave 로 한 번 더 거른다 — 가린 스텝의 직접 전송에는 예외를 주지 않는다(WD-1467).
   *
   * <p>연결을 빼거나 바꾼 요청, 연결 없이 null·{} 로 저장된 행은 예전처럼 「설정이 필요합니다」로 막는다. 요청 설정이 null 이면 예외로 받지 않는다 — 뒤
   * 검증들이 null 이 아닌 맵을 전제로 해 500 이 났고, 조회 응답은 {} 를 주므로 그대로 되돌려 보낸 저장은 null 이 아니다. 저장된 스텝이 API_CALL 일
   * 때만 받는다 — 다른 유형 스텝도 연결 번호가 남을 수 있어(WD-176) SQL 스텝을 빈 API_CALL 로 바꾸는 저장이 통과하지 않게.
   */
  private static boolean isUnchangedEmptyConnectionStep(
      PipelineStepResponse storedStep, PipelineStepRequest stepRequest) {
    return storedStep != null
        && stepRequest.apiConfig() != null
        && "API_CALL".equals(storedStep.scriptType())
        && storedStep.apiConnectionId() != null
        && storedStep.apiConnectionId().equals(stepRequest.apiConnectionId())
        && isEmptyApiCallConfig(storedStep.apiConfig(), storedStep.apiConnectionId());
  }

  /** 저장용: 요청 스텝의 apiConfig 에서 낡은 inlineAuth 를 뺀 요청을 만든다(바뀔 게 없으면 같은 객체, WD-934). */
  private static PipelineStepRequest withoutStaleInlineAuth(PipelineStepRequest s) {
    Map<String, Object> cleaned = stripStaleInlineAuth(s.apiConfig(), s.apiConnectionId());
    if (cleaned == s.apiConfig()) {
      return s;
    }
    return s.withApiConfig(cleaned);
  }

  /** 조회용: 응답 스텝의 apiConfig 에서 이미 저장돼 남은 낡은 inlineAuth 를 가린다(다른 필드는 그대로, WD-934). */
  private static PipelineStepResponse withoutStaleInlineAuth(PipelineStepResponse s) {
    Map<String, Object> cleaned = stripStaleInlineAuth(s.apiConfig(), s.apiConnectionId());
    if (cleaned == s.apiConfig()) {
      return s;
    }
    return s.withApiConfig(cleaned);
  }

  /**
   * 요청 스텝의 출력이 짝지은 기존 스텝 자신의 러너 TEMP id 면 출력 미지정(null)으로 바꾼 목록을 돌려준다(WD-222). 조회 응답이 출력 미지정 스텝에 그
   * 스텝의 TEMP id 를 채워 주므로(PipelineStepRepository#findByPipelineId 의 coalesce — 화면 표시·{{#N}} 참조용),
   * 클라이언트가 그 값을 되돌려 보내도 "자동 생성" 이 유지되게 한다. 새 스텝(짝 없음)·다른 스텝의 TEMP·사용자 데이터셋은 그대로 둔다.
   *
   * @param stepRequests 요청 스텝(요청 순서)
   * @param matchedStepIds 요청 순서대로 짝지은 기존 스텝 id(새 스텝은 null)
   * @param tempByStepId 기존 스텝 id → 그 스텝의 러너 TEMP id
   */
  static List<PipelineStepRequest> normalizeOwnedTempOutputs(
      List<PipelineStepRequest> stepRequests,
      List<Long> matchedStepIds,
      Map<Long, Long> tempByStepId) {
    List<PipelineStepRequest> result = new ArrayList<>(stepRequests.size());
    for (int i = 0; i < stepRequests.size(); i++) {
      PipelineStepRequest s = stepRequests.get(i);
      Long matchedId = matchedStepIds.get(i);
      Long ownTemp = matchedId != null ? tempByStepId.get(matchedId) : null;
      if (s.outputDatasetId() != null && s.outputDatasetId().equals(ownTemp)) {
        s =
            new PipelineStepRequest(
                s.name(),
                s.description(),
                s.scriptType(),
                s.scriptContent(),
                null,
                s.inputDatasetIds(),
                s.dependsOnStepNames(),
                s.loadStrategy(),
                s.apiConfig(),
                s.aiConfig(),
                s.pythonConfig(),
                s.apiConnectionId(),
                s.id());
      }
      result.add(s);
    }
    return result;
  }

  /**
   * 수정 요청의 각 스텝이 어느 기존 스텝과 "같은 스텝"인지 정한다(WD-108). 결과는 요청 순서대로 짝지은 기존 스텝(저장 전 상태)이며 새 스텝은 null 이다.
   *
   * <p>판정 순서:
   *
   * <ol>
   *   <li>요청에 스텝 id 가 있으면 그것으로 찾는다 — 웹 편집기는 상세 응답의 스텝 id 를 그대로 되돌려 보내므로 이름을 바꿔도 같은 스텝으로 남는다. 이
   *       파이프라인의 현재 스텝이 아닌 id(다른 파이프라인의 스텝, 이미 지워진 스텝)는 거부한다 — 그대로 쓰면 다른 파이프라인의 스텝 행을 고치게 되고, 조용히 새
   *       스텝으로 바꾸면 사용자가 모르는 사이 기록이 끊긴다. 한 요청에 같은 id 가 두 번 와도 거부한다.
   *   <li>id 가 없으면 이름으로 찾는다 — AI 에이전트 도구 등 id 를 모르는 클라이언트와 저장 직후 아직 재조회 전인 새 스텝을 위해서다. 이름은 파이프라인
   *       안에서 고유하다({@code UNIQUE (pipeline_id, name)}, V3:24 — 웹도 의존을 이름으로 잇는다). 이미 id 로 짝지어진 스텝은
   *       다시 짝짓지 않는다.
   * </ol>
   */
  private List<PipelineStepResponse> matchExistingSteps(
      List<PipelineStepResponse> existingSteps, List<PipelineStepRequest> stepRequests) {
    Map<Long, PipelineStepResponse> existingById = new HashMap<>();
    Map<String, PipelineStepResponse> existingByName = new HashMap<>();
    for (PipelineStepResponse existing : existingSteps) {
      existingById.put(existing.id(), existing);
      existingByName.put(existing.name(), existing);
    }

    List<PipelineStepResponse> matched =
        new java.util.ArrayList<>(java.util.Collections.nCopies(stepRequests.size(), null));
    Set<Long> claimed = new java.util.HashSet<>();
    // 1차: 명시 id
    for (int i = 0; i < stepRequests.size(); i++) {
      Long requestedId = stepRequests.get(i).id();
      if (requestedId == null) {
        continue;
      }
      if (!existingById.containsKey(requestedId)) {
        throw new IllegalArgumentException(
            "이 파이프라인에 없는 스텝입니다(다른 곳에서 먼저 수정됐을 수 있습니다. 새로고침 후 다시 저장하세요): "
                + stepRequests.get(i).name());
      }
      if (!claimed.add(requestedId)) {
        throw new IllegalArgumentException("같은 스텝이 요청에 두 번 들어 있습니다: " + stepRequests.get(i).name());
      }
      matched.set(i, existingById.get(requestedId));
    }
    // 2차: id 없는 스텝은 아직 짝지어지지 않은 같은 이름의 기존 스텝
    for (int i = 0; i < stepRequests.size(); i++) {
      if (matched.get(i) != null || stepRequests.get(i).id() != null) {
        continue;
      }
      PipelineStepResponse byName = existingByName.get(stepRequests.get(i).name());
      if (byName != null && claimed.add(byName.id())) {
        matched.set(i, byName);
      }
    }
    return matched;
  }

  /**
   * AI_CLASSIFY 스텝 설정을 저장 전에 검증한다 — 프롬프트·출력 컬럼(이름·타입)·배치 크기·오류 처리.
   *
   * <p>출력 컬럼 이름(WD-154): 빈 이름·형식 위반·중복은 실행 시점에야 영어 원문 오류(Invalid name: . Must match …)로 실패했다 — 저장에서
   * 막고 어느 스텝인지 한국어로 알린다. 출력 데이터셋을 자동 생성(TEMP)하는 스텝은 시스템 예약어도 막는다(TEMP 생성이 예약어를 거부한다).
   */
  private void validateAiClassifyStep(PipelineStepRequest step, Set<String> requestStepNames) {
    String stepName = step.name();

    if (step.aiConfig() == null || step.aiConfig().isEmpty()) {
      throw new IllegalArgumentException(stepError(stepName, "AI 분류 설정(aiConfig)이 필요합니다"));
    }

    AiClassifyConfig config =
        JsonConversions.convertValue(objectMapper, step.aiConfig(), AiClassifyConfig.class);

    if (config.prompt() == null || config.prompt().isBlank()) {
      throw new IllegalArgumentException(stepError(stepName, "프롬프트를 입력하세요"));
    }
    if (config.outputColumns() == null || config.outputColumns().isEmpty()) {
      throw new IllegalArgumentException(stepError(stepName, "출력 컬럼을 최소 1개 정의하세요"));
    }
    validateOutputColumnNames(
        stepName,
        config.outputColumns().stream().map(AiClassifyConfig.OutputColumn::name).toList(),
        step.outputDatasetId() == null);
    for (AiClassifyConfig.OutputColumn col : config.outputColumns()) {
      if (col.type() == null || !VALID_OUTPUT_COLUMN_TYPES.contains(col.type())) {
        throw new IllegalArgumentException(
            stepError(stepName, "출력 컬럼 타입은 다음 중 하나여야 합니다: " + VALID_OUTPUT_COLUMN_TYPES));
      }
    }
    if (config.batchSize() != null && (config.batchSize() < 1 || config.batchSize() > 100)) {
      throw new IllegalArgumentException(stepError(stepName, "배치 크기는 1~100 사이여야 합니다"));
    }
    if (config.onError() != null && !VALID_ON_ERROR.contains(config.onError())) {
      throw new IllegalArgumentException(
          stepError(stepName, "오류 처리 방식은 다음 중 하나여야 합니다: " + VALID_ON_ERROR));
    }

    // WD-216: 분류할 입력이 정해져야 한다(설정 자체의 오류를 먼저 알리도록 마지막에 본다) — 명시 입력 데이터셋이 있거나, 같은 파이프라인의 앞 스텝에 연결돼
    // 있어야 한다(러너가 명시 입력이
    // 비었을 때 의존 스텝의 출력 데이터셋을 입력으로 해석한다, PipelineAsyncRunner 의 AI_CLASSIFY 분기). 예전엔 둘 다 없어도 저장되고
    // 실행하면 영어 「No input rows found」와 함께 0행 완료로 끝났다. 의존 스텝이 실제로 출력을 낼지(SQL 조회·AI 분류는 출력 미지정 시
    // 임시 데이터셋을 만든다)는 저장 시점에 단정할 수 없어 보지 않는다 — 실행 시 해석된 입력이 없으면 실행기가 한국어로 실패시킨다.
    // 데이터를 읽지 않는 검사라 보안 판정보다 앞에 두어도 존재 오라클이 되지 않는다.
    boolean hasExplicitInput =
        step.inputDatasetIds() != null
            && step.inputDatasetIds().stream().anyMatch(java.util.Objects::nonNull);
    boolean hasDependency =
        step.dependsOnStepNames() != null
            && step.dependsOnStepNames().stream()
                .anyMatch(n -> n != null && !n.equals(stepName) && requestStepNames.contains(n));
    if (!hasExplicitInput && !hasDependency) {
      throw new IllegalArgumentException(stepError(stepName, AI_CLASSIFY_NO_INPUT_MESSAGE));
    }
  }

  /**
   * AI_CLASSIFY 입력 컬럼({@code aiConfig.inputColumns})이 명시 입력 데이터셋마다 실제로 있는지 확인한다(WD-215).
   *
   * <p>예전에는 없는 칸 이름도 저장에 성공하고, 실행 시 조회 SQL 이 깨지면서 내부 SQL 원문(스키마·테이블 이름)이 스텝 오류에 그대로 보였다. 실행기는 같은 입력
   * 컬럼 목록으로 입력 데이터셋을 하나씩 조회해 이어 붙이므로, 어느 하나에라도 없으면 그 데이터셋 조회가 깨진다 — 그래서 모든 명시 입력에서 본다. 시스템 컬럼(id
   * 등)은 물리 테이블에 늘 있으므로 있는 것으로 본다.
   *
   * <p>명시 입력이 없으면(의존 스텝 출력을 실행 시점에 자동 해석) 저장 시점에는 입력이 정해지지 않았으므로 보지 않는다 — 실행기가 조회 전에 다시 본다. 호출부는 입력
   * 보안 판정을 이미 통과한 뒤에만 부른다.
   */
  private void validateAiClassifyInputColumnsExist(PipelineStepRequest step) {
    if (step.inputDatasetIds() == null || step.inputDatasetIds().isEmpty()) {
      return;
    }
    AiClassifyConfig config =
        JsonConversions.convertValue(objectMapper, step.aiConfig(), AiClassifyConfig.class);
    if (config.inputColumns() == null || config.inputColumns().isEmpty()) {
      return;
    }
    for (Long datasetId : step.inputDatasetIds()) {
      if (datasetId == null) {
        continue;
      }
      Set<String> existing = new java.util.HashSet<>(DataTableService.SYSTEM_COLUMNS);
      for (DatasetColumnResponse col : columnRepository.findByDatasetId(datasetId)) {
        existing.add(col.columnName());
      }
      List<String> missing =
          config.inputColumns().stream().filter(c -> !existing.contains(c)).distinct().toList();
      if (!missing.isEmpty()) {
        throw new IllegalArgumentException(
            stepError(step.name(), missingInputColumnsMessage(missing)));
      }
    }
  }

  /** 입력 데이터셋도 의존 스텝도 없는 AI 분류 스텝의 저장 거부 문구(WD-216). */
  static final String AI_CLASSIFY_NO_INPUT_MESSAGE =
      "입력 데이터셋을 지정하거나 앞 스텝에 연결하세요(AI 분류는 입력 데이터셋이나 앞 스텝의 출력을 분류합니다)";

  /** 없는 입력 컬럼 안내 문구 — 저장 거부와 테스트가 같은 문구를 쓴다(WD-215). */
  static String missingInputColumnsMessage(List<String> missing) {
    return "입력 컬럼 "
        + missing.stream()
            .map(c -> "'" + c + "'")
            .collect(java.util.stream.Collectors.joining(", "))
        + "이(가) 입력 데이터셋에 없습니다. 입력 컬럼 필터에서 다시 고르세요";
  }

  /**
   * PYTHON 출력 컬럼 정의 검증. 타입은 늘, 이름은 출력을 자동 생성할 때만 본다(WD-352) — 자동 생성이면 이 이름으로 TEMP 를 만드는데, 예전에는 이름을
   * 보지 않아 형식이 틀리거나 겹친 이름이 저장되고 실행 시점에야 영어 원문({@code Invalid name: my col. Must match …}) 또는 「이미 있는
   * 필드명입니다」로 실패했다. 편집기도 자동 생성일 때만 컬럼 정의를 보여 주므로, 출력을 지정한 스텝의 남은 정의는 막지 않는다. 규칙·문구는 AI_CLASSIFY 출력
   * 컬럼과 같다.
   */
  private void validatePythonStep(PipelineStepRequest step) {
    PythonStepConfig config =
        JsonConversions.convertValue(objectMapper, step.pythonConfig(), PythonStepConfig.class);
    if (config.outputColumns() != null) {
      // AI_CLASSIFY 와 달리 출력 지정 시에는 정의를 쓰지 않으므로 이름 검사를 통째로 건너뛴다(자동 생성일 때만 — 예약어도 막는다)
      if (step.outputDatasetId() == null) {
        validateOutputColumnNames(
            step.name(),
            config.outputColumns().stream().map(PythonStepConfig.OutputColumn::name).toList(),
            true);
      }
      for (PythonStepConfig.OutputColumn col : config.outputColumns()) {
        if (!isValidOutputColumnType(col.type())) {
          throw new IllegalArgumentException(
              stepError(step.name(), "출력 컬럼 타입은 다음 중 하나여야 합니다: " + VALID_OUTPUT_COLUMN_TYPES));
        }
      }
    }
  }

  /**
   * PYTHON 출력 컬럼 타입이 허용 목록({@link #VALID_OUTPUT_COLUMN_TYPES})에 드는지 — 대소문자 무시. null 은 허용하지 않는다.
   *
   * <p>{@link Locale#ROOT} 로 대문자화해 기본 로캘(예: 터키어 "integer" → "İNTEGER")과 무관하게 판정한다. 로캘 단위 테스트를 위해
   * 패키지 공개 static 이다.
   */
  static boolean isValidOutputColumnType(String type) {
    return type != null && VALID_OUTPUT_COLUMN_TYPES.contains(type.toUpperCase(Locale.ROOT));
  }

  /**
   * 출력 컬럼 이름 검증 — 빈 이름·예약어(자동 생성 시)·형식·길이·중복. AI_CLASSIFY·PYTHON 이 같은 규칙·문구를 쓴다(WD-352 — 화면의
   * validateOutputColumns 와 같다).
   */
  private void validateOutputColumnNames(String stepName, List<String> names, boolean autoOutput) {
    Set<String> seenNames = new java.util.HashSet<>();
    for (String raw : names) {
      String name = raw == null ? "" : raw;
      if (name.isBlank()) {
        throw new IllegalArgumentException(
            stepError(stepName, OUTPUT_COLUMN_NAME_REQUIRED_MESSAGE));
      }
      rejectInvalidColumnName(stepName, name, autoOutput);
      if (!seenNames.add(name)) {
        throw new IllegalArgumentException(stepError(stepName, "출력 컬럼 이름이 중복됩니다: " + name));
      }
    }
  }

  /**
   * 스텝의 apiConnectionId 가 현재 워크스페이스에서 보이는 연결인지 확인한다(WD-176). 없거나 다른 워크스페이스의 연결이면 같은 400 문구로 거절한다 —
   * 응답 차이로 번호 존재 여부가 새지 않게 한다.
   */
  private void requireVisibleApiConnection(PipelineStepRequest stepRequest) {
    Long connectionId = stepRequest.apiConnectionId();
    if (connectionId != null && !apiConnectionReader.isVisible(connectionId)) {
      throw new IllegalArgumentException(
          stepError(stepRequest.name(), API_CONNECTION_NOT_FOUND_MESSAGE));
    }
  }

  /** 스텝 검증 오류 문구 — 어느 스텝의 문제인지 앞에 붙인다(예: 「스텝 'API 호출': 응답 필드를 입력하세요」). */
  /**
   * 다른 스텝(같은 파이프라인 포함)이 소유한 러너 TEMP 를 출력으로 지정했을 때의 안내(WD-224). 데이터셋 이름은 넣지 않는다 — 이미 이 파이프라인에 있던
   * 출력(왕복 보존)은 편집자가 볼 수 없는 데이터셋일 수 있다. 스텝 이름은 {@link #stepError} 가 앞에 붙인다.
   */
  static final String FOREIGN_TEMP_OUTPUT_MESSAGE =
      "출력 데이터셋이 다른 스텝(이 파이프라인 또는 다른 파이프라인)이 자동으로 만든 임시 데이터셋입니다. 임시 데이터셋은 그 스텝이 실행할 때마다 다시"
          + " 채우므로 출력으로 지정할 수 없습니다. 이 스텝의 출력을 새 데이터셋으로 바꾸거나 「자동 생성」으로 두세요.";

  /** 스텝 0개 저장 거절 문구(WD-1185). */
  static final String STEPS_REQUIRED_MESSAGE = "최소 1개의 스텝을 정의하세요.";

  static final String STEP_EMPTY_MESSAGE = "스텝 정보가 비어 있습니다.";
  static final String SQL_SCRIPT_EMPTY_MESSAGE = "SQL 스크립트가 비어 있습니다.";
  static final String PYTHON_SCRIPT_EMPTY_MESSAGE = "Python 스크립트가 비어 있습니다.";

  /**
   * 저장 요청 스텝 목록의 형태 검사(WD-585). 생성·수정 공통으로 DAG 검증·스텝별 판정보다 먼저 부른다(존재·충돌·이름 중복 판정 뒤).
   *
   * <ul>
   *   <li>null 원소({@code "steps":[null]}) — 예전엔 DAG 검증의 {@code steps.get(i).name()} 에서 NPE 로 500
   *       이었다. 몇 번째 스텝인지(1부터) 알려 준다.
   *   <li>SQL 스텝의 null·공백 스크립트 — null 이면 스텝 참조 치환({@link #substituteStepReferences})의 {@code
   *       Pattern.matcher(null)} NPE 로 500 이었다. 빈 문자열이 받던 SqlValidator 의 문구와 같은 문구로 400.
   * </ul>
   *
   * PYTHON 빈 스크립트는 여기서 보지 않는다 — 이미 빈 채로 저장된 스텝의 왕복 저장을 허용해야 해서, 짝지은 기존 스텝을 아는 {@link #saveSteps} 에서
   * 판정한다. API_CALL·AI_CLASSIFY 는 스크립트를 쓰지 않으므로 null 을 그대로 허용하고, scriptType 이 null 인 스텝도 여기서는 건드리지
   * 않는다(기존 동작 유지).
   */
  static void validateStepShapes(List<PipelineStepRequest> steps) {
    if (steps == null) {
      return;
    }
    for (int i = 0; i < steps.size(); i++) {
      PipelineStepRequest step = steps.get(i);
      if (step == null) {
        throw new IllegalArgumentException((i + 1) + "번째 " + STEP_EMPTY_MESSAGE);
      }
      if ("SQL".equals(step.scriptType()) && isBlank(step.scriptContent())) {
        throw new IllegalArgumentException(
            stepLabel(step.name(), i) + ": " + SQL_SCRIPT_EMPTY_MESSAGE);
      }
    }
  }

  /**
   * 오류 문구에서 스텝을 가리키는 말 — 이름이 있으면 「스텝 '이름'」, 없거나 공백이면 「N번째 스텝」(1부터). 이름 없는 요청에서 「스텝 'null'」이 찍히지 않게
   * 한다(WD-585).
   */
  private static String stepLabel(String stepName, int index) {
    return isBlank(stepName) ? (index + 1) + "번째 스텝" : "스텝 '" + stepName + "'";
  }

  private static boolean isBlank(String value) {
    return value == null || value.isBlank();
  }

  /**
   * 저장본과 입력 데이터셋 집합(순서 무관)·출력·적재 방식(loadStrategy — 실행기 해석이 같은 값, {@link
   * #sameRequestedLoadStrategy}; WD-1450)·aiConfig 가 같은 AI_CLASSIFY 스텝인가(WD-1318). 이름·의존
   * 스텝(dependsOnStepNames)은 비교하지 않는다 — 읽는 데이터셋·쓰는 곳·쓰는 방식이 아니어서 입력 게이트의 판정 대상이 아니다.
   *
   * <p>WD-1313 이 볼 수 없는 데이터셋을 다루는 스텝의 aiConfig 를 가리고 저장 때 되채우므로, 낮은 등급 편집자가 가린 스텝을 그대로 두고 다른 스텝만
   * 고쳐도 숨은 입력이 입력 게이트에 걸려 저장이 막혔다. 호출자는 서버가 되채운 스텝에만 이 판정을 쓴다(saveSteps 의 AI_CLASSIFY 입력 게이트). 바뀐
   * 스텝·새 스텝(storedStep 이 null)은 false 라 지금과 똑같이 판정한다.
   *
   * <p>출력을 바꾸면 숨긴 입력을 읽은 결과가 다른 데이터셋으로 가므로 바뀐 스텝으로 보고 게이트를 돈다 — 실행 시점은 같은 등급 지정 출력의 허용 목록을 좁히지
   * 않는다(WD-1318 최종 리뷰). 적재 방식도 같아야 한다 — APPEND→REPLACE 전환은 출력의 기존 행을 지운다(WD-1318 리뷰 ②).
   *
   * @param storedStep 제자리 갱신할 기존 스텝(새 스텝이면 null)
   * @param request 요청 스텝 — 가린 스텝은 aiConfig 가 되채워진 뒤의 값이다
   */
  private static boolean isUnchangedAiClassifyStep(
      PipelineStepResponse storedStep, PipelineStepRequest request) {
    return storedStep != null
        && "AI_CLASSIFY".equals(storedStep.scriptType())
        && sameInputs(request, storedStep)
        && sameOutput(request, storedStep)
        && sameRequestedLoadStrategy(
            request.loadStrategy(), storedStep.loadStrategy(), "AI_CLASSIFY")
        && Objects.equals(request.aiConfig(), storedStep.aiConfig());
  }

  /**
   * 요청과 저장본의 로드 전략이 러너 해석으로 같은가(WD-1316) — 대소문자 무시, null·해석할 수 없는 값은 {@link #runnerLoadStrategy} 로
   * 해석한다. WD-1450: 가린 AI_CLASSIFY 스텝의 적재 방식 비교도 이것을 쓴다 — 해석 불가 레거시 값을 어떤 요청과도 다르다고 보면 받은 그대로 되돌려 보낸
   * 왕복 저장까지 막히기 때문이다. MERGE 는 해석값이 MERGE 라 APPEND 와 여전히 다르다(돌지 않던 스텝이 숨은 입력을 읽게 되면 게이트를 돈다). 해석 불가
   * 저장값(upsert 등)을 화면이 러너 해석대로 보여 그 값으로 돌려보내도 같다고 본다(리뷰 후속 — 실제 동작이 같다).
   */
  private static boolean sameRequestedLoadStrategy(
      String requested, String stored, String scriptType) {
    return runnerLoadStrategy(requested, scriptType) == runnerLoadStrategy(stored, scriptType);
  }

  /**
   * 운영 러너(실행기 켬)가 실행할 적재 방식(WD-1316 리뷰 후속) — null 은 REPLACE. 해석할 수 없는 값은 스텝 종류마다 다르다: SQL 은 REPLACE
   * 로 폴백하고(PipelineAsyncRunner 의 enum 해석), PYTHON·API_CALL·AI_CLASSIFY 실행기는 원문이 "REPLACE" 일 때만
   * 맞바꾸므로 추가(APPEND)로 돈다(WD-1450 — API_CALL·AI_CLASSIFY 도 실행기와 맞춘다). 실행기를 끈 로컬 경로의 PYTHON 은 REPLACE
   * 로 돌아 다르지만(WD-1447) 운영 경로에 맞춘다 — 다르게 저장하면 설명만 바꾼 저장 한 번에 쌓인 출력이 교체로 지워진다.
   */
  private static LoadStrategy runnerLoadStrategy(String value, String scriptType) {
    if (value == null) {
      return LoadStrategy.REPLACE;
    }
    return LoadStrategy.parse(value)
        .orElse("SQL".equals(scriptType) ? LoadStrategy.REPLACE : LoadStrategy.APPEND);
  }

  /**
   * 되채운 가린 스텝의 로드 전략이 저장본과 실행 동작이 같은 해석 불가 레거시 값인가(WD-1450) — 증분 스텝의 「증분+REPLACE」 거부를 풀어도 되는 경우다.
   * 저장값이 정식 값(REPLACE 등)이면 규칙이 있는 저장본이라 false, 바뀐 스텝·보이는 스텝·새 스텝도 false 다. 종류는 요청이 아닌 저장본 기준으로
   * 비교한다.
   */
  private static boolean isUnchangedMaskedLegacyStrategy(
      Set<Integer> restoredScriptIndexes,
      int index,
      PipelineStepResponse storedStep,
      PipelineStepRequest request) {
    return restoredScriptIndexes.contains(index)
        && storedStep != null
        && storedStep.loadStrategy() != null
        && LoadStrategy.parse(storedStep.loadStrategy()).isEmpty()
        && sameRequestedLoadStrategy(
            request.loadStrategy(), storedStep.loadStrategy(), storedStep.scriptType());
  }

  /**
   * 되채운 가린 SQL·PYTHON·AI_CLASSIFY·API_CALL 스텝이 해석할 수 없는 레거시 저장값을 받은 그대로(대소문자 무시) 돌려보냈는가(WD-1316 리뷰
   * 후속, API_CALL 은 WD-1458). API_CALL 도 가려진 설정(apiConfig)을 되채우는 스텝이라 원문을 못 보는 편집자가 레거시 값 때문에 저장하지
   * 못하는 문제가 같다. 저장값이 아닌 해석 불가 문자열(오타 등)은 왕복이 아니므로 false — 보통 스텝처럼 「알 수 없는 로드 전략」으로 거부되게 한다.
   */
  private static boolean isMaskedLegacyLoadStrategyRoundTrip(
      Set<Integer> restoredScriptIndexes,
      int index,
      PipelineStepRequest request,
      String requestedStrategy,
      List<PipelineStepResponse> existingSteps) {
    if (!restoredScriptIndexes.contains(index)
        || existingSteps == null
        || index >= existingSteps.size()
        || existingSteps.get(index) == null) {
      return false;
    }
    if (!"SQL".equals(request.scriptType())
        && !"PYTHON".equals(request.scriptType())
        && !"AI_CLASSIFY".equals(request.scriptType())
        && !"API_CALL".equals(request.scriptType())) {
      return false;
    }
    return requestedStrategy.equalsIgnoreCase(existingSteps.get(index).loadStrategy());
  }

  /** 짝지은 기존 스텝이 이미 빈 스크립트로 저장된 PYTHON 스텝인가 — 그렇다면 빈 채로 되돌려 보낸 저장은 "바뀌지 않은 스텝"이다(WD-585). */
  private static boolean isUnchangedBlankPythonStep(PipelineStepResponse storedStep) {
    return storedStep != null
        && "PYTHON".equals(storedStep.scriptType())
        && isBlank(storedStep.scriptContent());
  }

  private static String stepError(String stepName, String message) {
    return "스텝 '" + stepName + "': " + message;
  }

  /** 저장 가능한 스크립트 유형(WD-547) — DB 체크 제약 pipeline_step_script_type_check(V35)와 같은 목록·순서. */
  static final List<String> SUPPORTED_SCRIPT_TYPES =
      List.of("SQL", "PYTHON", "API_CALL", "AI_CLASSIFY");

  private static final String SUPPORTED_SCRIPT_TYPES_HINT =
      " (" + String.join(", ", SUPPORTED_SCRIPT_TYPES) + " 중 하나)";

  /** 스크립트 유형이 비었을 때의 400 안내(WD-547). 스텝 이름은 {@link #stepError} 가 앞에 붙인다. */
  static final String SCRIPT_TYPE_REQUIRED_MESSAGE = "스크립트 유형을 입력하세요" + SUPPORTED_SCRIPT_TYPES_HINT;

  /** 허용 밖 스크립트 유형의 400 안내(WD-547). */
  static String unsupportedScriptTypeMessage(String scriptType) {
    return "지원하지 않는 스크립트 유형입니다: " + scriptType + SUPPORTED_SCRIPT_TYPES_HINT;
  }

  /**
   * 스텝 스크립트 유형 사전 검증(WD-547). 생성·수정 모두 {@code validateDAG} 직후, 어떤 쓰기보다 먼저 부른다.
   *
   * <p>예전에는 허용 밖 유형(RUBY 등)·null 유형이 저장 단계까지 가서 DB 체크/NOT NULL 제약에 걸려 409 「이미 같은 값이…」류로 나갔다. 사용자가
   * 무엇을 고쳐야 할지 알 수 있게 400 + 스텝 이름이 붙은 한국어 문구로 바꾼다. 대소문자는 구분한다 — 실행기·DB 제약이 대문자만 안다.
   *
   * <p>스크립트 내용(빈 SQL·PYTHON) 검사는 여기서 하지 않는다 — WD-585 가 맡는다: SQL 은 {@link #validateStepShapes},
   * PYTHON 은 이미 빈 채로 저장된 스텝의 왕복 저장을 허용해야 해서 기존 스텝과 짝짓는 {@link #saveSteps} 에서 본다.
   */
  private static void validateStepScripts(List<PipelineStepRequest> steps) {
    if (steps == null) {
      return;
    }
    for (PipelineStepRequest step : steps) {
      if (step == null) {
        continue;
      }
      String type = step.scriptType();
      if (type == null || type.isBlank()) {
        throw new IllegalArgumentException(stepError(step.name(), SCRIPT_TYPE_REQUIRED_MESSAGE));
      }
      if (!SUPPORTED_SCRIPT_TYPES.contains(type)) {
        throw new IllegalArgumentException(
            stepError(step.name(), unsupportedScriptTypeMessage(type)));
      }
    }
  }

  /** API_CALL 응답 필드 매핑 한 행(원문 그대로 — 공백 판정만 trim 으로 한다). */
  private record FieldMappingRow(String sourceField, String targetColumn) {}

  /**
   * apiConfig.fieldMappings 를 행 목록으로 읽는다. 저장 요청의 apiConfig 는 자유 형식 맵이라 레코드 변환 대신 원시 값을 읽는다 — 다른 키의
   * 형식이 어긋나도 매핑 검증이 엉뚱한 변환 오류로 바뀌지 않게. 행이 객체가 아니면 빈 행으로 본다.
   */
  private static List<FieldMappingRow> readFieldMappings(Map<String, Object> apiConfig) {
    Object raw = apiConfig.get("fieldMappings");
    if (!(raw instanceof List<?> list)) {
      return List.of();
    }
    List<FieldMappingRow> rows = new java.util.ArrayList<>();
    for (Object item : list) {
      if (item instanceof Map<?, ?> m) {
        Object source = m.get("sourceField");
        Object target = m.get("targetColumn");
        rows.add(
            new FieldMappingRow(
                source == null ? "" : source.toString(), target == null ? "" : target.toString()));
      } else {
        rows.add(new FieldMappingRow("", ""));
      }
    }
    return rows;
  }

  /**
   * API_CALL 응답 필드 매핑의 행 단위 검증(WD-154) — 빈 행, 한쪽만 채운 행, 대상 컬럼 이름 형식·예약어, 같은 대상 컬럼 중복.
   *
   * <p>왜 저장에서 막나: 빈 대상 컬럼은 실행 시점 적재가 {@code Invalid name: . Must match [a-z][a-z0-9_]*} 영어 원문으로, 같은
   * 대상 컬럼 둘은 INSERT 컬럼 중복(또는 TEMP 생성 실패)으로 실패했다. 빈 행을 조용히 버리지 않는 이유: 사용자가 채우려던 행일 수 있다 — 채우거나 지우게
   * 한다.
   */
  private void validateApiCallFieldMappings(PipelineStepRequest step) {
    String stepName = step.name();
    boolean autoOutput = step.outputDatasetId() == null;
    Set<String> seenTargets = new java.util.HashSet<>();
    for (FieldMappingRow row : readFieldMappings(step.apiConfig())) {
      boolean sourceBlank = row.sourceField().isBlank();
      boolean targetBlank = row.targetColumn().isBlank();
      if (sourceBlank && targetBlank) {
        throw new IllegalArgumentException(stepError(stepName, EMPTY_MAPPING_ROW_MESSAGE));
      }
      if (targetBlank) {
        throw new IllegalArgumentException(stepError(stepName, TARGET_COLUMN_REQUIRED_MESSAGE));
      }
      if (sourceBlank) {
        throw new IllegalArgumentException(stepError(stepName, SOURCE_FIELD_REQUIRED_MESSAGE));
      }
      rejectInvalidColumnName(stepName, row.targetColumn(), autoOutput);
      if (!seenTargets.add(row.targetColumn())) {
        throw new IllegalArgumentException(
            stepError(stepName, "대상 컬럼이 중복됩니다: " + row.targetColumn()));
      }
    }
  }

  /** API_CALL OFFSET 페이지네이션 페이지 크기 허용 범위(WD-362) — 화면 PAGE_SIZE_RANGE 와 같다. */
  static final int MIN_PAGE_SIZE = ApiCallExecutor.MIN_PAGE_SIZE;

  static final int MAX_PAGE_SIZE = ApiCallExecutor.MAX_PAGE_SIZE;

  static final String PAGE_SIZE_RANGE_MESSAGE =
      "페이지 크기는 " + MIN_PAGE_SIZE + "~" + MAX_PAGE_SIZE + " 사이의 정수여야 합니다";

  /**
   * API_CALL OFFSET 페이지네이션의 페이지 크기 검증(WD-362) — 비어 있으면 실행기 기본값(100)을 쓰므로 허용하고, 값이 있으면 1~10000 의 정수만
   * 받는다.
   *
   * <p>왜 저장에서 막나: 0 이하 페이지 크기는 실행기의 「다음 페이지 없음」 판정(받은 행 수 &lt; 페이지 크기)이 결코 참이 되지 않아, 총 건수 경로가 없으면
   * offset 을 0, -5, -10… 으로 줄이며 최대 1만 페이지·최대 실행 시간까지 외부 API 를 반복 호출했다.
   *
   * <p>재저장 예외(WD-1454): 이미 범위 밖 페이지 크기로 저장된 스텝을 저장본과 같은 값으로 되돌려 보내는 저장은 막지 않는다 — 막으면 설명만 고쳐도 파이프라인을
   * 저장할 수 없다(WD-426·WD-810·WD-986 의 "바뀌지 않은 스텝"과 같은 이유). 단 pagination 객체 전체가 저장본과 같을 때만 통과한다 —
   * pageSize 만 보면 같은 요청에서 총 건수 경로 등 다른 칸을 바꿔도 범위 밖 pageSize 가 검증 없이 지나, 총 건수 경로만 지우면 끝없는 페이지 넘김이 새로
   * 생긴다(WD-1454 리뷰). 값이 바뀌었거나 저장본이 없거나 저장본이 OFFSET 페이지네이션이 아니면 새 값 기준으로 지금처럼 검증한다.
   *
   * <p>예외가 열리는 조건(mayResave): 위 비교가 같더라도 {@code mayResave} 가 참일 때만 통과한다 — 되채운(가린 원문을 서버가 되돌려 채운)
   * 스텝이거나 스텝 설정을 볼 수 있는 편집자({@code canSeeStepScript}, WD-1306)일 때다. 그렇지 않은 가린 스텝에 직접 보낸 값은 저장본과 같아도
   * 예외를 주지 않고 새 값 기준 검증(같은 400)으로 보낸다 — 같음·다름이 응답으로 갈리면 숨은 설정을 맞혀 보는 오라클이 되기 때문이다. 판정은 비교가 같을 때만 지연
   * 평가한다.
   *
   * @param storedStep 제자리 갱신할 기존 스텝(새 스텝이면 null) — 재저장 예외 비교용
   * @param mayResave 이 스텝에 재저장 예외를 줘도 되는지(되채운 가린 스텝이거나 설정을 볼 수 있는 편집자) — 가린 스텝에 직접 보낸 값에 예외를 주면
   *     같음·다름이 응답으로 갈려 숨은 설정을 맞혀 보는 오라클이 되므로 예외를 주지 않고 새 값 기준 검증(같은 400)으로 간다
   */
  private static void validateApiCallPagination(
      PipelineStepRequest step, PipelineStepResponse storedStep, BooleanSupplier mayResave) {
    if (!(step.apiConfig().get("pagination") instanceof Map<?, ?> pagination)) {
      return;
    }
    if (!(pagination.get("type") instanceof String type) || !"OFFSET".equalsIgnoreCase(type)) {
      return;
    }
    // 저장본도 OFFSET 페이지네이션이고 pagination 객체 전체가 같으면 재저장 예외로 통과한다(WD-1454).
    if (storedStep != null
        && storedStep.apiConfig() != null
        && storedStep.apiConfig().get("pagination") instanceof Map<?, ?> storedPagination
        && storedPagination.get("type") instanceof String storedType
        && "OFFSET".equalsIgnoreCase(storedType)
        && isUnchangedPagination(pagination, storedPagination)
        && mayResave.getAsBoolean()) {
      return;
    }
    // 정수 범위 검사는 트리거 설정과 같은 해석을 쓴다 — 비어 있으면 통과(실행기 기본값), 소수·숫자 아님·범위 밖은 400.
    DatasetChangeTriggerConfig.requireSecondsInRange(
        pagination.get("pageSize"),
        MIN_PAGE_SIZE,
        MIN_PAGE_SIZE,
        MAX_PAGE_SIZE,
        stepError(step.name(), PAGE_SIZE_RANGE_MESSAGE));
  }

  /**
   * 요청·저장 pagination 객체가 칸 전체로 같은지(WD-1454). 칸 이름 집합이 같고 칸마다 값이 같아야 한다 — pageSize 만 보면 다른 칸(총 건수 경로
   * 등)을 바꾼 요청이 범위 밖 pageSize 를 검증 없이 통과시킨다. 값은 숫자로 읽히면 숫자 값으로 비교하고(jsonb 가 0.0 으로 돌려준 저장값을 편집기가 0
   * 으로 되보내도 같은 값), 아니면 equals 로 비교한다. pageSize 는 null 과 빈 문자열을 둘 다 「비어 있음」으로 같게 본다(칸이 없는 것과도 같다).
   */
  private static boolean isUnchangedPagination(Map<?, ?> requested, Map<?, ?> stored) {
    java.util.Set<Object> keys = new java.util.HashSet<>(requested.keySet());
    keys.addAll(stored.keySet());
    for (Object key : keys) {
      // type 은 검증처럼 대소문자를 가리지 않는다 — 저장 'offset' 을 편집기가 'OFFSET' 으로 되보내도 같은 값이다(WD-1454 리뷰 ②).
      if ("type".equals(key)
          && requested.get(key) instanceof String rt
          && stored.get(key) instanceof String st) {
        if (!rt.trim().equalsIgnoreCase(st.trim())) {
          return false;
        }
        continue;
      }
      if (!isSamePaginationValue(requested.get(key), stored.get(key))) {
        return false;
      }
    }
    return true;
  }

  /** pagination 칸 하나의 값이 같은지 — null 과 공백 문자열은 「비어 있음」으로 같고, 숫자로 읽히면 숫자 값으로 비교한다(WD-1454). */
  private static boolean isSamePaginationValue(Object requested, Object stored) {
    boolean requestedEmpty = requested == null || requested.toString().isBlank();
    boolean storedEmpty = stored == null || stored.toString().isBlank();
    if (requestedEmpty || storedEmpty) {
      return requestedEmpty && storedEmpty;
    }
    if (requested instanceof Map<?, ?>
        || requested instanceof Iterable<?>
        || stored instanceof Map<?, ?>
        || stored instanceof Iterable<?>) {
      return requested.equals(stored);
    }
    String a = requested.toString().trim();
    String b = stored.toString().trim();
    if (a.equals(b)) {
      return true;
    }
    try {
      return new java.math.BigDecimal(a).compareTo(new java.math.BigDecimal(b)) == 0;
    } catch (NumberFormatException e) {
      return false;
    }
  }

  /** API_CALL 응답 크기 한도 허용 범위 안내(WD-810) — 범위는 실행기 상수와 같다. */
  static final String MAX_RESPONSE_SIZE_RANGE_MESSAGE =
      "응답 크기 한도는 "
          + ApiCallExecutor.MIN_MAX_RESPONSE_SIZE_MB
          + "~"
          + ApiCallExecutor.MAX_MAX_RESPONSE_SIZE_MB
          + "MB 사이의 정수여야 합니다";

  /**
   * API_CALL 응답 크기 한도(maxResponseSizeMb)의 저장 검증(WD-810) — 비어 있으면 실행기 기본값을 쓰므로 허용하고, 값이 있으면 1~100 의
   * 정수만 받는다. 상한을 저장에서 막는 근거는 {@link ApiCallExecutor#isRunnableMaxResponseSizeMb}. 단 저장본과 같은 값을 그대로
   * 되돌려 보내는 저장은 통과시킨다.
   *
   * <p>예외가 열리는 조건(mayResave, WD-1456): 저장본과 같더라도 {@code mayResave} 가 참일 때만 통과한다 — 되채운(가린 원문을 서버가
   * 되돌려 채운) 스텝이거나 스텝 설정을 볼 수 있는 편집자의 스텝일 때다. 가린 스텝에 직접 보낸 값에 예외를 주면 같으면 200·다르면 400 이 되어 숨은 응답 크기
   * 한도를 맞혀 보는 오라클이 된다(pagination 의 WD-1454 와 같은 규칙).
   *
   * @param mayResave 이 스텝에 재저장 예외를 줘도 되는지 — 비용이 있어 비교가 같을 때만 평가하도록 지연 평가로 받는다
   */
  private void validateApiCallMaxResponseSize(
      PipelineStepRequest step, PipelineStepResponse storedStep, BooleanSupplier mayResave) {
    Object requested = step.apiConfig().get("maxResponseSizeMb");
    if (storedStep != null
        && storedStep.apiConfig() != null
        && isUnchangedRunnableMaxResponseSize(
            requested, storedStep.apiConfig().get("maxResponseSizeMb"))
        && mayResave.getAsBoolean()) {
      return;
    }
    // 정수 범위 검사는 페이지 크기·트리거 설정과 같은 해석을 쓴다 — 반환값은 쓰지 않고 범위 밖·소수·숫자 아님만 400 으로 막는다.
    DatasetChangeTriggerConfig.requireSecondsInRange(
        step.apiConfig().get("maxResponseSizeMb"),
        ApiCallExecutor.DEFAULT_MAX_RESPONSE_SIZE_MB,
        ApiCallExecutor.MIN_MAX_RESPONSE_SIZE_MB,
        ApiCallExecutor.MAX_MAX_RESPONSE_SIZE_MB,
        stepError(step.name(), MAX_RESPONSE_SIZE_RANGE_MESSAGE));
  }

  /**
   * API_CALL HTTP 메서드의 저장 검증(WD-986 ①) — 표준이 아닌 메서드는 저장 때 안내와 함께 거절한다.
   *
   * <p>왜 저장에서 막나: 예전에는 표준이 아닌 값(예: PROPFIND)이 파이프라인에 저장된 뒤 실행 시점에야 안내 오류로 드러나, 저장은 성공했는데 실행만 실패했다.
   * 판정은 실행기와 같은 한 곳({@link RedirectFollower#resolveMethod})으로 한다 — 자리마다 따로 정하면 목록·문구가 어긋난다.
   *
   * <p>재저장 예외: 이미 잘못 저장된 스텝을 저장본과 같은 값으로 되돌려 보내는 저장은 막지 않는다 — 막으면 설명만 고쳐도 파이프라인을 저장할 수
   * 없다(WD-426·WD-810 의 "바뀌지 않은 스텝"과 같은 이유). 값이 바뀌면 새 값 기준으로 다시 판정한다.
   *
   * <p>예외가 열리는 조건(mayResave, WD-1456): 저장본과 같더라도 {@code mayResave} 가 참일 때만 통과한다 — 되채운(가린 원문을 서버가
   * 되돌려 채운) 스텝이거나 스텝 설정을 볼 수 있는 편집자일 때다. 가린 스텝에 직접 보낸 메서드가 저장본과 같으면 통과·다르면 400 이 되어 숨은 메서드를 맞혀 보는
   * 오라클이 되기 때문이다(pagination·응답 크기 한도와 같은 규칙).
   *
   * @param step 요청 스텝 — apiConfig null 은 앞의 빈 설정 판정이 이미 막는다(그 검사가 먼저 throw), 여기서는 방어만 한다
   * @param storedStep 제자리 갱신할 기존 스텝(새 스텝이면 null) — 재저장 예외 비교용
   * @param mayResave 이 스텝에 재저장 예외를 줘도 되는지 — 비용이 있어 비교가 같을 때만 평가하도록 지연 평가로 받는다
   */
  private void validateApiCallHttpMethod(
      PipelineStepRequest step, PipelineStepResponse storedStep, BooleanSupplier mayResave) {
    Map<String, Object> config = step.apiConfig();
    if (config == null) {
      return;
    }
    Object requested = config.get("method");
    // 비면 실행기가 GET 으로 보낸다(resolveMethod 와 같은 해석) — 막지 않는다.
    if (requested == null || requested.toString().isBlank()) {
      return;
    }
    // 저장본과 같은 값(앞뒤 공백을 뺀 문자열 비교)은 재저장 예외 — WD-810 isUnchangedRunnableMaxResponseSize 와 같은 이유.
    if (storedStep != null && storedStep.apiConfig() != null) {
      Object stored = storedStep.apiConfig().get("method");
      String storedText = stored == null ? "" : stored.toString().trim();
      if (requested.toString().trim().equals(storedText) && mayResave.getAsBoolean()) {
        return;
      }
    }
    try {
      RedirectFollower.resolveMethod(requested.toString());
    } catch (ApiCallException e) {
      // 기존 저장 검증과 같은 예외 타입(IllegalArgumentException → 400)으로 바꿔 던진다 — 실패 문구는 실행기와 같은
      // ApiCallErrorMessages.unsupportedHttpMethod(원본값), stepError 가 스텝 이름을 앞에 붙인다.
      throw new IllegalArgumentException(stepError(step.name(), e.getMessage()));
    }
  }

  /**
   * 요청 값이 저장본 값과 같고 저장본·요청 둘 다 지금도 도는 값인지(WD-810). 상한(100) 이전에 저장된 101~2047 옛 스텝은 편집기가 모르는
   * apiConfig 키를 되돌려 보내므로 같은 값이 다시 온다 — 막으면 설명만 고쳐도 저장할 수 없다(WD-426/WD-585 와 같은 이유). 같은 값은 숫자로 같은
   * 값이다(150.0 과 150 은 같다). 단 저장되어 실행되는 것은 요청 값이므로, 저장본과 요청 모두 실행기와 같은 변환(ObjectMapper → Integer)으로
   * 읽히고 그 결과가 도는 값이어야 통과한다 — 숫자로는 같아도 문자열 "150.0" 은 실행기가 Integer 로 못 바꿔 매 실행이 실패하므로 통과시키지 않는다. 돌지
   * 않는 값은 되돌려 보내도 거부해 사용자가 고치게 한다.
   */
  private boolean isUnchangedRunnableMaxResponseSize(Object requested, Object stored) {
    // 먼저 저장본과 요청 둘 다 실행 때와 같은 변환으로 읽혀 도는 값이어야 한다 — 소수(10.5)는 10, 빈 문자열은 null(기본값)로 돌던 옛 값은 그대로
    // 돈다. 이 관문을 먼저 지나게 하면 실행기가 Integer 로 못 읽는 값(Integer 범위를 넘는 숫자 문자열·큰 지수 등)은 아래 숫자 비교까지 오지 않는다.
    // 그다음 같은 값인지는 숫자 값으로 본다 — null 과 빈 문자열은 둘 다 "비어 있음", "150"·150·150.0 은 모두 같고, 10.5 와 10 은 다르다.
    // jsonb 가 150.0 으로 돌려준 옛 값을 편집기가 150 으로 되돌려 보내도 같은 값이어야 설명만 고치는 저장이 막히지 않는다.
    return isRunnableAsExecutorReads(stored)
        && isRunnableAsExecutorReads(requested)
        && isSameMaxResponseSize(requested, stored);
  }

  /** 값을 실행기와 같은 변환(ObjectMapper → Integer)으로 읽어 비었거나 도는 값이면 true, 변환 실패·돌지 않는 값이면 false(WD-810). */
  private boolean isRunnableAsExecutorReads(Object value) {
    try {
      Integer mb = JsonConversions.convertValue(objectMapper, value, Integer.class);
      return mb == null || ApiCallExecutor.isRunnableMaxResponseSizeMb(mb);
    } catch (IllegalArgumentException e) {
      return false;
    }
  }

  /**
   * 두 응답 크기 한도 값이 같은지 본다(WD-810) — 둘 다 숫자로 읽히면 BigDecimal 크기 비교(150.0 == 150, "10.5" == 10.5)로, 아니면
   * 앞뒤 공백을 뗀 문자열로 비교한다. null 과 빈 문자열은 둘 다 "비어 있음"으로 같다. 지수가 큰 입력("1e999999999")도 compareTo 는 안전하며,
   * 파싱 실패는 숫자가 아닌 것으로 본다.
   */
  private static boolean isSameMaxResponseSize(Object a, Object b) {
    String textA = a == null ? "" : a.toString().trim();
    String textB = b == null ? "" : b.toString().trim();
    if (textA.equals(textB)) {
      return true;
    }
    BigDecimal numA = parseDecimalOrNull(textA);
    BigDecimal numB = parseDecimalOrNull(textB);
    if (numA != null && numB != null) {
      return numA.compareTo(numB) == 0;
    }
    // 맨 위에서 글자가 같으면 이미 true 로 돌아갔으므로, 여기 오면 글자가 다르고 숫자로도 같다고 볼 수 없는 값(한쪽이 숫자가 아닌 경우 포함)이다.
    return false;
  }

  /**
   * {@link #parseDecimalOrNull} 이 파싱을 시도하는 정규화 뒤 글자 길이의 상한 — 응답 크기 한도로 쓸 수 있는 값은 이보다 훨씬 짧다. 원문 길이가
   * 아니라 앞자리 0·소수부 뒤 0 을 걷어낸 뒤의 길이에 건다(WD-836): 앞자리 0 이 붙은 같은 값("000…0150")이 원문이 길다는 이유만으로 숫자가 아닌
   * 것으로 읽혀 같은 값 비교에서 빠지는 일을 막는다.
   */
  private static final int MAX_COMPARED_DECIMAL_TEXT_LENGTH = 30;

  /**
   * 숫자로 읽히면 BigDecimal, 아니면 null — 빈 문자열·숫자 아님·지수 범위 초과·정규화 뒤에도 너무 긴 글자(30 자 초과)는 모두 null. 지수 없는 소수
   * 표기는 {@link #canonicalPlainDecimal} 로 먼저 정규화한 뒤 길이를 잰다(WD-836) — 원문 길이로 막으면 앞자리 0 이 붙은 같은 값이
   * 비교에서 빠진다. 호출부가 실행기 변환 관문을 먼저 거치지만, 길이 상한은 그 관문과 무관하게 수백만 자리 문자열의 파싱 비용(자릿수에 비해 초선형)을 막는 마지막
   * 울타리다(정규화는 선형 한 번 훑기라 비용이 작다). 30 자 안에서는 지수가 커도 compareTo 가 크기(조정 지수)부터 견줘 비용이 작다.
   */
  private static BigDecimal parseDecimalOrNull(String text) {
    String canonical = canonicalPlainDecimal(text);
    if (canonical.isEmpty() || canonical.length() > MAX_COMPARED_DECIMAL_TEXT_LENGTH) {
      return null;
    }
    try {
      return new BigDecimal(canonical);
    } catch (NumberFormatException e) {
      return null;
    }
  }

  /**
   * 지수 없는 {@code [+-]?digits(.digits)?} 꼴이면 같은 값의 정규 글자(앞 '+' 제거, 정수부 앞 0 제거, 소수부 뒤 0 과 빈 소수점 제거)를,
   * 아니면 입력을 그대로 돌려준다(WD-836). 정규식의 역추적 없이 글자를 한 번만 훑어 아주 긴 입력에도 선형 비용이다. 지수 없는 소수 표기끼리는 값이 같으면 정규
   * 글자도 같아져, 길이 상한을 정규화한 글자에 걸 수 있다. 지수 표기는 대상이 아니며, -0 과 0 은 글자가 다르지만 BigDecimal 로는 같다고 비교되므로
   * 무해하다.
   */
  private static String canonicalPlainDecimal(String text) {
    int n = text.length();
    int i = 0;
    boolean negative = false;
    if (i < n && (text.charAt(i) == '+' || text.charAt(i) == '-')) {
      negative = text.charAt(i) == '-';
      i++;
    }
    int intStart = i;
    while (i < n && isAsciiDigit(text.charAt(i))) {
      i++;
    }
    int intEnd = i;
    int fracStart = i;
    int fracEnd = i;
    if (i < n && text.charAt(i) == '.') {
      i++;
      fracStart = i;
      while (i < n && isAsciiDigit(text.charAt(i))) {
        i++;
      }
      fracEnd = i;
    }
    // 정수부가 비었거나 남는 글자(지수·숫자 아님)가 있으면 정규화하지 않고 그대로 둔다.
    if (i != n || intEnd == intStart) {
      return text;
    }
    int intFrom = intStart;
    while (intFrom < intEnd - 1 && text.charAt(intFrom) == '0') {
      intFrom++;
    }
    int fracTo = fracEnd;
    while (fracTo > fracStart && text.charAt(fracTo - 1) == '0') {
      fracTo--;
    }
    StringBuilder sb = new StringBuilder();
    if (negative) {
      sb.append('-');
    }
    sb.append(text, intFrom, intEnd);
    if (fracTo > fracStart) {
      sb.append('.').append(text, fracStart, fracTo);
    }
    return sb.toString();
  }

  /** ASCII 숫자(0~9)인지 — 전각·아랍 숫자 같은 유니코드 숫자는 정규화하지 않고 그대로 두려고 따로 본다(WD-836). */
  private static boolean isAsciiDigit(char c) {
    return c >= '0' && c <= '9';
  }

  /**
   * 출력 컬럼 이름(API_CALL 대상 컬럼·AI_CLASSIFY 출력 컬럼)의 예약어·형식 검사.
   *
   * <p>예약어(현재 테넌트 저장소의 {@link DataTableStore#reservedColumnNames()} — 앱 시스템 컬럼, PG 는 xmin 등 PG 시스템
   * 컬럼까지, WD-564)는 출력 데이터셋을 자동 생성할 때만 막는다 — TEMP 생성이 예약어를 거부하기 때문이다(문구는 데이터셋 생성과 같은 {@link
   * DataTableStore#reservedColumnNameMessage(String)}). 지정 출력 데이터셋에는 이 컬럼들이 물리적으로 있어 적재가 가능하므로 형식
   * 검사만 한다. 형식 규칙은 {@link DataTableNames#isValid} — 공용 영어 문구({@link DataTableNames#validate})는 다른
   * 호출처와 공유하므로 바꾸지 않고 여기서 한국어 안내를 낸다(WD-111 과 같은 문장).
   *
   * <p>순서(형식 → 길이 → 예약어)는 데이터셋 컬럼 검증과 같은 단일 구현 {@link DataTableService#checkNewColumnName} 을
   * 쓰고(WD-635), 여기서는 위반 종류를 스텝 문구로 바꾸기만 한다. 예약어는 자동 생성 출력일 때만 본다.
   */
  private void rejectInvalidColumnName(String stepName, String name, boolean autoOutput) {
    DataTableService.NewColumnNameViolation violation =
        DataTableService.checkNewColumnName(name, autoOutput, dataStoreResolver);
    if (violation == null) {
      return;
    }
    String message =
        switch (violation.kind()) {
          case FORMAT -> INVALID_COLUMN_NAME_MESSAGE + name;
          // 63자를 넘으면 TEMP 생성·적재가 실행 시점에 실패한다 — 저장 시점에 같은 상한으로 막는다(WD-352, 화면 문구와 같다)
          case LENGTH -> "컬럼명은 " + DataTableService.MAX_COLUMN_NAME_LENGTH + "자 이하여야 합니다";
          // 예약어는 테넌트 백엔드마다 다르다 — TEMP 를 만들 저장소와 같은 규칙·문구(PG 는 xmin 등 포함, WD-564)
          case RESERVED -> violation.reservedMessage();
        };
    throw new IllegalArgumentException(stepError(stepName, message));
  }

  /**
   * API_CALL 매핑의 대상 컬럼이 지정 출력 데이터셋에 있는지 검증한다(WD-154). 없는 컬럼은 실행 시점에 {@code bad SQL grammar [INSERT
   * INTO …]} 원문으로 실패했다.
   *
   * <p>검사하지 않는 경우:
   *
   * <ul>
   *   <li>출력 미지정(자동 생성) — 매핑으로 TEMP 를 만들므로 매핑이 곧 스키마다.
   *   <li>편집자가 볼 수 없는 출력(이 파이프라인에 이미 있던 TEMP 의 왕복 보존은 출력 판정을 건너뛴다) — 컬럼 목록을 알려 주면 숨김 데이터셋의 스키마를 떠볼
   *       수 있다. 실행 시점 오류로 남는다.
   * </ul>
   *
   * <p>지정 출력이 러너 TEMP 여도 검사한다 — 두 번째 실행부터 러너는 TEMP 를 매핑에 맞춰 다시 만들지 않고 그대로 적재하므로(해석된 출력 id 가 그대로
   * 들어온다), 없는 컬럼은 실행 시점에 똑같이 실패한다. 시스템 컬럼(id 등)은 물리 테이블에 있으므로 있는 것으로 본다.
   */
  private void validateApiCallTargetsExist(PipelineStepRequest step, Long editorUserId) {
    Long outputId = step.outputDatasetId();
    if (outputId == null || editorUserId == null) {
      return;
    }
    List<FieldMappingRow> rows = readFieldMappings(step.apiConfig());
    if (rows.isEmpty()) {
      return;
    }
    if (!datasetAccessGuard
        .checkDatasetReads(clearanceResolver.resolve(editorUserId), List.of(outputId))
        .allowed()) {
      return;
    }
    Set<String> existing = new java.util.HashSet<>(DataTableService.SYSTEM_COLUMNS);
    for (DatasetColumnResponse col : columnRepository.findByDatasetId(outputId)) {
      existing.add(col.columnName());
    }
    for (FieldMappingRow row : rows) {
      if (!existing.contains(row.targetColumn())) {
        throw new IllegalArgumentException(
            stepError(step.name(), MISSING_OUTPUT_COLUMN_MESSAGE + row.targetColumn()));
      }
    }
  }

  /**
   * 사용자 요청의 파이프라인 삭제(WD-310) — 함께 지워질 자동 생성 임시 데이터셋을 호출자가 모두 볼 수 있을 때만 지운다. 하나라도 못 보면 아무것도 바꾸지 않고
   * 403 {@link PipelineSecurityGate#HIDDEN_TEMP_DATASET_CODE}.
   */
  @Transactional
  public void deletePipeline(Long id, Long userId) {
    // 실행 중 삭제 거부(WD-437) — 대기·실행 중 실행이 있으면 지우지 않는다. 지우면 실행 기록이 CASCADE 로 사라지고 이미 시작한 러너가 출력 데이터셋을
    // 기록 없이 바꾸기 때문이다. 판정은 행 잠금 뒤에 한다 — 실행 생성과의 경쟁 정리는 PipelineRepository#lockById 참고.
    // 잠금이 이 경로의 존재 확인(404)이고, 잠근 행의 이름을 감사에 쓴다(WD-462 — 행이 곧 사라진다).
    String name =
        pipelineRepository.lockById(id).orElseThrow(PipelineNotFoundException::new).name();
    ActiveExecutionState active = executionRepository.findActiveExecutionState(id);
    if (active != ActiveExecutionState.NONE) {
      // 진행 중 실행이 모두 이미 취소 요청 상태면 「취소 진행 중」으로 안내한다 — 다시 취소하라고 하면 헛걸음이다.
      throw new PipelineExecutionActiveException(active == ActiveExecutionState.CANCELLING);
    }
    PipelineDeletionPlan plan = planPipelineDeletion(id);
    // 볼 수 없는 임시 데이터셋이 있으면 무엇이든 바꾸기 전에 거부한다(WD-310). 판정한 목록을 그대로 지운다.
    pipelineSecurityGate.requireAutoTempsDeletable(userId, plan.temps().deletable());
    deletePipeline(id, plan.temps());
    // 감사(WD-462) — 삭제와 같은 트랜잭션이라 삭제가 실패하면 함께 롤백된다. 테스트 정리용 deletePipelineUnchecked 는 사용자 요청이 아니라
    // 남기지 않는다.
    auditRecorder.record(
        userId,
        "DELETE",
        PipelineAuditRecorder.RESOURCE_PIPELINE,
        id,
        "파이프라인 삭제: " + name,
        pipelineSnapshot(name, plan.stepCount()));
  }

  /**
   * 호출자 판정 없이 파이프라인과 그 자동 생성 임시 데이터셋을 지운다 — 테스트 정리처럼 사용자 요청이 아닌 경로 전용이다. 사용자 요청은 반드시 {@link
   * #deletePipeline(Long, Long)} 로 들어온다(WD-310).
   */
  @Transactional
  public void deletePipelineUnchecked(Long id) {
    // 진행 중 실행 판정(WD-437)을 하지 않는다 — 테스트 정리는 끝나지 않은 픽스처 실행(러너 없이 넣은 PENDING 등)이 남은 채로도 지워야 한다.
    // 존재 확인은 사용자 삭제와 같은 행 잠금으로 한다.
    pipelineRepository.lockById(id).orElseThrow(PipelineNotFoundException::new);
    deletePipeline(id, planPipelineDeletion(id).temps());
  }

  /** 삭제 계획 — 함께 지울 자동 생성 임시 데이터셋과 감사에 남길 스텝 수(WD-437: 존재 확인은 호출부가 한 번만 한다). */
  private record PipelineDeletionPlan(AutoTempDeletion temps, int stepCount) {}

  /**
   * 함께 지울 자동 생성 임시 데이터셋을 고른다. 스텝을 지우기 전에 모아 둔다(WD-170) — 스텝을 지우면 source_pipeline_step_id 가 SET
   * NULL(V36)이 되어 찾을 수 없다. 다른 파이프라인 스텝이 출력으로 쓰는 것은 남긴다(이 파이프라인 스텝은 곧 지워지므로 참조로 세지 않는다). 파이프라인 존재는
   * 호출부가 이미 확인했다(WD-437 — 404 경로를 하나로).
   */
  private PipelineDeletionPlan planPipelineDeletion(Long id) {
    List<Long> stepIds = stepRepository.findStepIdsByPipelineId(id);
    return new PipelineDeletionPlan(
        planAutoTempDeletion(stepRepository.findAutoTempDatasetIdsByStepIds(stepIds), stepIds),
        stepIds.size());
  }

  private void deletePipeline(Long id, AutoTempDeletion temps) {
    // Disable chain triggers that reference this pipeline as upstream
    // 꺼진 이유(선행 삭제)는 따로 저장하지 않는다 — 트리거 조회가 선행 존재를 계산해 upstreamMissing 으로 내려 주고, 다시 켜기·저장은
    // TriggerService 가 거부한다(WD-218).
    int disabled = triggerRepository.disableByUpstreamPipelineId(id);
    if (disabled > 0) {
      log.info("Disabled {} chain triggers referencing pipeline {}", disabled, id);
    }

    // Delete steps (cascade deletes inputs and dependencies)
    stepRepository.deleteByPipelineId(id);

    // 임시 데이터셋은 스텝 다음에 지운다(WD-170) — 스텝이 자기 임시 데이터셋을 출력(output_dataset_id, FK RESTRICT)으로 들고 있을
    // 수 있어 먼저 지우면 걸린다. 같은 트랜잭션이라 실패하면 전부 되돌아간다.
    deleteAutoTempDatasets(temps);

    // Delete pipeline
    pipelineRepository.deleteById(id);
  }

  public PipelineExecutionResponse executePipeline(Long pipelineId, Long userId) {
    return executePipeline(pipelineId, userId, "MANUAL", null);
  }

  public PipelineExecutionResponse executePipeline(
      Long pipelineId, Long userId, String triggeredBy, Long triggerId) {
    // 없음·비활성 판정은 실행 서비스가 파이프라인 행을 잠근 뒤 한다(WD-856) — 잠금 없는 읽기로는 커밋 전 비활성화를 놓친다.
    Long executionId = executionService.executePipeline(pipelineId, userId, triggeredBy, triggerId);

    // Get user display name
    String username =
        userRepository.findById(userId).map(user -> user.name()).orElse(String.valueOf(userId));

    // Return execution response
    return new PipelineExecutionResponse(
        executionId,
        pipelineId,
        "PENDING",
        username,
        null,
        null,
        java.time.LocalDateTime.now(),
        triggeredBy,
        null);
  }

  /**
   * 파이프라인 실행 취소(WD-153). 파이프라인이 보이지 않으면(없음·다른 테넌트 — RLS) 404, 실행이 이 파이프라인 것이 아니면 404(#188 과 같은 이유로
   * 존재 여부를 숨긴다). 실제 취소 기록은 {@link PipelineExecutionService#cancelExecution} 이 한다.
   */
  public CancelExecutionResponse cancelExecution(Long pipelineId, Long executionId, Long userId) {
    pipelineRepository.findById(pipelineId).orElseThrow(PipelineNotFoundException::new);
    return executionService.cancelExecution(pipelineId, executionId, userId);
  }

  @Transactional(readOnly = true)
  public PageResponse<PipelineExecutionResponse> getExecutionsByPipelineId(
      Long pipelineId, int page, int size) {
    // 파이프라인 존재 확인
    pipelineRepository.findById(pipelineId).orElseThrow(PipelineNotFoundException::new);

    // WD-532: 최신순 한 페이지와 총 건수 — 화면이 페이지 나눔·「총 N건」을 그린다.
    List<PipelineExecutionResponse> content =
        executionRepository.findExecutionsByPipelineId(pipelineId, page, size);
    long totalElements = executionRepository.countExecutionsByPipelineId(pipelineId);
    int totalPages = (int) Math.ceil((double) totalElements / size);
    return new PageResponse<>(content, page, size, totalElements, totalPages);
  }

  @Transactional(readOnly = true)
  public ExecutionDetailResponse getExecutionById(Long pipelineId, Long executionId) {
    // 파이프라인 존재 확인
    pipelineRepository.findById(pipelineId).orElseThrow(PipelineNotFoundException::new);

    // 실행 조회 후, 해당 실행이 요청한 파이프라인에 속하는지 소유권 검증 (#188).
    // pipelineId가 일치하지 않으면 다른 파이프라인의 실행 상세가 노출되므로
    // 존재 여부 자체를 숨기기 위해 404(PipelineNotFoundException) 반환.
    ExecutionDetailResponse execution =
        executionRepository
            .findExecutionById(executionId)
            .orElseThrow(PipelineNotFoundException::execution);

    if (!pipelineId.equals(execution.pipelineId())) {
      // 크로스-파이프라인 접근 차단. 정보 노출 방지를 위해 없는 실행과 같은 문구로 답한다(WD-226).
      throw PipelineNotFoundException.execution();
    }

    return withholdRawErrorsFromViewer(pipelineId, execution);
  }

  /**
   * 실행 기록의 원문 오류·로그를 조회자 기준으로 가린다(WD-27, 보안 등급 S2).
   *
   * <p>실행 기록은 {@code pipeline:read} 만 있으면 누구나 읽지만, 스텝 오류에는 PG 원문이 그대로 저장된다 — 실행 주체(숨김 데이터셋을 볼 수 있는
   * 사용자)가 돌린 스텝이 실행 중 실패하면 그 문구에 숨김 데이터셋의 테이블명은 물론 <b>행 값</b>까지 실린다(실측: {@code invalid input syntax
   * for type integer: "<숨김 행 값>"}). 이름만 지우는 마스킹으로는 값이 남으므로, 조회자가 그 스텝이 다루는 데이터셋을 전부 볼 수 있을 때만 원문을
   * 보여 주고 아니면 원문 전체를 고정 문구로 바꾼다. 저장 시점이 아니라 조회 시점에 가리는 이유: 저장본을 지우면 볼 자격이 있는 사용자(실행 주체 등)의 디버깅 정보까지
   * 사라진다.
   *
   * <p>"조회 시점"의 판정 대상은 지금 스텝 정의가 아니라 <b>그 실행이 다룬 데이터셋</b>이다(WD-2065) — 러너가 스텝 실행 전에 남긴 기록을 지금
   * 등급(지워졌으면 기록 등급과 삭제 기록, {@link DatasetAccessGuard#hiddenStepDatasets})으로 판정한다. 그래서 스텝을 고치거나 지우거나
   * 순서를 바꿔도 옛 기록의 공개 여부는 그대로다. 실행 주체라도 지금 못 보는 데이터셋이 있으면 가리고, AI 대행 요청은 전부 살아 있고 superseded 가 아니며
   * AI(+SHARE) 허용이어야 한다.
   *
   * <p>기록이 없는 스텝 실행(기록 도입 전, SKIPPED, 출력 없는 PYTHON 등)은 현재 정의 판정({@link #canSeeRawStepText})에 「실행 뒤
   * 파이프라인이 고쳐지지 않음」을 더한다 — 고쳐졌으면 현재 정의가 그때 정의라는 보장이 없어 실행 주체·테넌트 관리자만 본다(AI 대행 요청에는 그 예외도 없다). 지금
   * 판정보다 넓게 보이는 경우는 없다. 저장 문구에 삭제된 테이블 이름이 실린 경우(WD-2043, {@link
   * DatasetAccessGuard#missingTablesMessage})는 두 경우 모두 {@link #canSeeStoredMissingTables} 를 함께 따진다.
   *
   * <p>판정이 모호하면 가린다(과잉 은닉은 허용, 과소 은닉은 불허). 상세 화면은 실행 중 3초마다 폴링하므로, 가릴 원문이 하나도 없으면 판정 자체를 건너뛰고, 기록은
   * 실행당 한 번에 읽으며, 현재 스텝 정의와 수정 시각은 기록 없는 스텝을 판정할 때만 읽는다.
   */
  private ExecutionDetailResponse withholdRawErrorsFromViewer(
      Long pipelineId, ExecutionDetailResponse execution) {
    boolean anyStepText =
        execution.stepExecutions().stream()
            .anyMatch(se -> se.errorMessage() != null || se.log() != null);
    if (!anyStepText && execution.errorMessage() == null) {
      return execution;
    }
    Clearance viewer = clearanceResolver.current();
    Optional<AiCall> ai = aiCallContext.current();
    Map<Long, List<StepDataset>> records = datasetAccessGuard.stepDatasets(execution.id());
    Set<StepDataset> hidden =
        datasetAccessGuard.hiddenStepDatasets(
            viewer, records.values().stream().flatMap(List::stream).toList(), ai);
    CurrentDefinitionJudge current =
        new CurrentDefinitionJudge(pipelineId, execution, viewer, ai.isPresent());
    // 스텝 실행 id → 원문 공개 여부(요청당 한 번만 판정).
    Map<Long, Boolean> verdicts = new HashMap<>();
    Predicate<StepExecutionResponse> canSee =
        se ->
            verdicts.computeIfAbsent(
                se.id(),
                id -> {
                  List<StepDataset> used = records.get(id);
                  return used == null
                      ? current.canSee(se.stepId())
                      : used.stream().noneMatch(hidden::contains);
                });

    List<StepExecutionResponse> steps = new java.util.ArrayList<>();
    for (StepExecutionResponse se : execution.stepExecutions()) {
      boolean hasText = se.errorMessage() != null || se.log() != null;
      // 데이터셋 판정(canSee)에 더해, 저장된 원문에 실린 삭제 테이블 이름도 따진다(WD-2043).
      steps.add(
          hasText
                  && !(canSee.test(se)
                      && canSeeStoredMissingTables(viewer, se.errorMessage())
                      && canSeeStoredMissingTables(viewer, se.log()))
              ? new StepExecutionResponse(
                  se.id(),
                  se.stepId(),
                  se.stepName(),
                  se.status(),
                  se.outputRows(),
                  null,
                  se.errorMessage() != null ? WITHHELD_STEP_ERROR_MESSAGE : null,
                  se.startedAt(),
                  se.completedAt(),
                  se.errorMessage() != null)
              : se);
    }
    // 실행 단위 오류(스텝 밖 최상위 예외)는 어느 스텝에서 왔는지 알 수 없으므로, 이 실행의 스텝 중 하나라도 못 보면 가린다. 기록이 빠진 스텝 실행이 있거나 스텝
    // 실행이 하나도 없으면 무엇을 다뤘는지 다 알 수 없어, 현재 파이프라인 스텝 전부도 통과해야 한다.
    String executionError = execution.errorMessage();
    boolean executionErrorMasked = false;
    if (executionError != null) {
      boolean allRecorded =
          !execution.stepExecutions().isEmpty()
              && execution.stepExecutions().stream().allMatch(se -> records.containsKey(se.id()));
      boolean visible =
          execution.stepExecutions().stream().allMatch(canSee)
              && (allRecorded || current.canSeeAll())
              && canSeeStoredMissingTables(viewer, executionError);
      if (!visible) {
        executionError = WITHHELD_EXECUTION_ERROR_MESSAGE;
        executionErrorMasked = true;
      }
    }
    return new ExecutionDetailResponse(
        execution.id(),
        execution.pipelineId(),
        execution.pipelineName(),
        execution.status(),
        execution.executedBy(),
        steps,
        execution.startedAt(),
        execution.completedAt(),
        execution.createdAt(),
        executionError,
        executionErrorMasked,
        // 취소 요청 정보는 원문 오류가 아니라 가리지 않는다(WD-153) — 가림 대상 조회자에게도 "누가 언제 취소했는지"는 보여야 한다.
        execution.cancelRequestedAt(),
        execution.cancelRequestedBy());
  }

  /**
   * 기록 없는 스텝 실행의 현재 정의 판정(WD-2065) — 요청 하나 동안만 산다. 현재 스텝 정의·실행 주체·수정 시각은 처음 필요할 때 한 번만 읽는다(기록이 모두
   * 있는 실행은 읽지 않는다).
   */
  private final class CurrentDefinitionJudge {
    private final Long pipelineId;
    private final ExecutionDetailResponse execution;
    private final Clearance viewer;

    /** 현재 스텝 정의(step_order 순) — 아직 읽지 않았으면 null. */
    private List<PipelineStepResponse> orderedSteps;

    private final Map<Long, PipelineStepResponse> stepsById = new HashMap<>();

    /** 스텝 id → 판정. 스텝 실행별 판정과 {@link #canSeeAll} 이 같은 스텝의 SQL 을 두 번 풀지 않게 한다. */
    private final Map<Long, Boolean> verdictsByStep = new HashMap<>();

    /** AI 대행 요청인가 — 원문이 LLM 으로 가므로 {@link #exempt} 를 쓰지 않는다. */
    private final boolean aiRequest;

    /** 판정 근거가 없는 스텝·고쳐진 뒤의 원문을 볼 수 있는 조회자(AI 대행이 아닌 실행 주체 본인·테넌트 관리자)인가. */
    private boolean exempt;

    /** 실행이 만들어진 뒤로 파이프라인이 고쳐지지 않았는가. */
    private boolean notEdited;

    CurrentDefinitionJudge(
        Long pipelineId, ExecutionDetailResponse execution, Clearance viewer, boolean aiRequest) {
      this.pipelineId = pipelineId;
      this.execution = execution;
      this.viewer = viewer;
      this.aiRequest = aiRequest;
    }

    /** 판정에 쓸 현재 정의·실행 주체·수정 시각을 한 번만 읽는다 — 기록이 모두 있는 실행은 조회 비용을 내지 않게 처음 필요할 때 부른다. */
    private void load() {
      if (orderedSteps != null) {
        return;
      }
      // 관리자 우회 개념 — DatasetAccessPolicy 와 같은 tenantAdmin.
      Long runAsUserId = executionRepository.findExecutedById(execution.id()).orElse(null);
      exempt =
          !aiRequest
              && (viewer.tenantAdmin() || (runAsUserId != null && runAsUserId == viewer.userId()));
      // 수정 시각을 모르면 고쳐진 것으로 본다(fail-closed). 실행 생성은 파이프라인 행을 잠그고 스텝을 읽으므로,
      // 수정이 실행 생성보다 앞이면 실행이 읽은 정의가 지금 정의다.
      LocalDateTime updatedAt = pipelineRepository.findUpdatedAtById(pipelineId).orElse(null);
      notEdited = updatedAt != null && updatedAt.isBefore(execution.createdAt());
      // 스텝 정의는 step_order 순으로 읽는다 — {{#N}} 은 이 순서의 N 번째 스텝이다(러너 resolveStepReferences 와 같은 해석).
      // 출력 id 는 러너 TEMP 폴백(coalesce)이 반영된 값이다. 이름 가시성 조건은 여기서 쓰지 않는다.
      orderedSteps =
          stepRepository.findByPipelineId(pipelineId, datasetAccessGuard.visibility(viewer));
      orderedSteps.forEach(s -> stepsById.put(s.id(), s));
    }

    /**
     * 그 스텝의 원문을 현재 정의로 보여도 되는가. 고쳐졌으면 실행 주체·관리자만이고, AI 대행 요청은 원문이 LLM 으로 가므로 그 예외 없이 고쳐지지 않았어야 한다.
     * 현재 정의에 없는 스텝(stepId null 포함)은 {@link #canSeeRawStepText} 의 근거 없는 스텝 규칙을 탄다.
     */
    boolean canSee(Long stepId) {
      load();
      return verdictsByStep.computeIfAbsent(
          stepId,
          id ->
              (notEdited || exempt)
                  && canSeeRawStepText(viewer, stepsById.get(id), orderedSteps, exempt));
    }

    /** 현재 파이프라인의 스텝 전부가 {@link #canSee} 를 통과하는가. */
    boolean canSeeAll() {
      load();
      return orderedSteps.stream().allMatch(s -> canSee(s.id()));
    }
  }

  /**
   * 저장된 원문에 삭제 테이블 안내 문구가 있으면 거기 실린 이름을 조회자가 볼 수 있는가(WD-2043). 문구가 없으면 true. 같은 이름의 데이터셋이 다시 생겼어도 옛
   * 삭제 기록의 등급을 요구한다. 이름을 뽑지 못하면 관리자만이고, AI 대행 요청에는 언제나 false — 삭제된 데이터셋의 AI 노출 정책을 알 수 없다.
   */
  private boolean canSeeStoredMissingTables(Clearance viewer, String storedText) {
    Optional<Set<String>> names = DatasetAccessGuard.missingTableNamesIn(storedText);
    if (names.isEmpty()) {
      return true;
    }
    if (aiCallContext.current().isPresent()) {
      return false;
    }
    return names.get().isEmpty()
        ? viewer.tenantAdmin()
        : datasetAccessGuard.canSeeMissingTables(viewer, names.get());
  }

  /**
   * 조회자가 이 스텝의 원문 오류·로그를 볼 수 있는가(실행 기록 가림용 — 파이프라인 상세 가림·저장 되채움은 AI 정책을 뺀 {@link #canSeeStepScript}
   * 를 쓴다) — 스텝이 다루는 데이터셋(출력·명시 입력·SQL 참조 테이블·{@code {{#N}}} 이 가리키는 스텝 출력)을 전부 VIEW 할 수 있어야 한다.
   *
   * <ul>
   *   <li>출력: 러너 TEMP 는 실행 시 입력 최대 등급으로 오르므로(판단 사항 5) 출력 VIEW 가 입력 가시성을 대부분 대신한다.
   *   <li>SQL: 저장 판정과 같은 문자열({@code {{#N}}} 더미 치환)·같은 모드로 조회자 기준 판정 — DML 쓰기 대상과 출력 없는 스텝을 덮는다. 저장
   *       모드는 {@code step_ref_N} 더미를 판정에서 빼므로, {@code {{#N}}} 은 따로 러너와 같은 방식(step_order 의 N 번째 스텝의
   *       해석된 출력)으로 풀어 그 출력을 VIEW 판정한다 — 출력 없는 DML 스텝({@code UPDATE {{#1}} …})이나 첫 실행 probe 실패(이 스텝
   *       TEMP 가 아직 없음)도 참조 스텝의 TEMP 등급으로 가려진다. 풀 수 없는 참조(범위 밖·출력 아직 없음)는 근거 없음으로 다룬다.
   *   <li>판정 근거가 없는 스텝 — 출력도 SQL 도 없는 스텝(출력 미지정 PYTHON 등. 명시 입력은 PYTHON 이 실제로 읽는 범위를 보장하지 않아 근거로 치지
   *       않는다), 파싱할 수 없는 SQL, 풀 수 없는 스텝 참조, 현재 정의에 없는 스텝 — 은 {@code undeterminedAllowed}(실행 주체
   *       본인·테넌트 관리자)일 때만 보인다. 그 외 조회자에게는 가린다(fail-closed). 근거가 있는 스텝은 이 허용을 쓰지 않는다 — 관리자 우회는 VIEW
   *       판정 안에서 이미 반영된다. 명시적인 VIEW 거부는 근거 없음보다 우선한다(실행 주체라도 지금 못 보는 데이터셋이 있으면 가린다).
   *   <li>삭제된 테이블(WD-2043): SQL 이 데이터셋이 없는 이름을 읽고 살아 있는 참조는 모두 볼 수 있으면, 지울 때 남긴 등급으로 판정한다({@link
   *       DatasetAccessGuard#canSeeMissingTables}) — 볼 수 있던 자격에게는 보이고 아니면 가린다. AI 대행 요청에는 언제나 가린다.
   *       이 판정은 현재 SQL 기준이므로, 옛 실행 원문에 실린 이름은 호출자가 {@link #canSeeStoredMissingTables} 로 함께 따져야 한다.
   * </ul>
   */
  private boolean canSeeRawStepText(
      Clearance viewer,
      PipelineStepResponse step,
      List<PipelineStepResponse> orderedSteps,
      boolean undeterminedAllowed) {
    if (step == null) {
      return undeterminedAllowed;
    }
    StepTextVerdict verdict = judgeStepText(viewer, step, orderedSteps);
    if (verdict.denied()) {
      return false;
    }
    Optional<AiCall> ai = aiCallContext.current();
    if (ai.isEmpty()) {
      return verdict.allowedForHuman(undeterminedAllowed);
    }
    // AI 대행 요청(S3 §4.3): 원문(PG 오류·로그 — 행 값이 실릴 수 있다)이 외부 LLM 으로 간다. undeterminedAllowed 는 "이 사람이 봐도
    // 된다"는 근거일 뿐 "LLM 으로 보내도 된다"는 근거가 아니므로 쓰지 않는다 — 근거가 있고 관련 데이터셋이 전부 AI(+SHARE) 허용일 때만
    // 원문, 아니면 가림 문구(예외 대신 가림 — 실행 기록 자체는 계속 볼 수 있어야 한다).
    // 삭제된 테이블을 읽는 원문(WD-2043)은 그 데이터셋의 AI 노출 정책을 더는 알 수 없으므로 외부 LLM 으로 보내지 않는다(fail-closed).
    return !verdict.missingTable()
        && verdict.judged()
        && !verdict.undetermined()
        && datasetAccessGuard.checkAiForDatasets(viewer, verdict.touched(), ai.get());
  }

  /**
   * 조회자가 이 스텝의 스크립트 원문(파이프라인 상세·저장 되채움)을 볼 수 있는가(WD-1306).
   *
   * <p>{@link #canSeeRawStepText} 와 같은 사람 기준 VIEW 판정이되 AI 노출 정책(S3 §4.3)은 적용하지 않는다. 스크립트 가림의 목적은
   * 조회자가 볼 수 없는 데이터셋 식별자를 숨기는 것이라, AI 대행 요청도 대행 대상 사용자가 보는 범위와 같아야 한다 — AI 정책까지 걸면 데이터셋 없는 PYTHON
   * 스텝처럼 판정 근거가 없는 스텝의 원문까지 AI 에게 가려져 AI 의 파이프라인 편집이 깨진다.
   */
  private boolean canSeeStepScript(
      Clearance viewer,
      PipelineStepResponse step,
      List<PipelineStepResponse> orderedSteps,
      boolean undeterminedAllowed) {
    if (step == null) {
      return undeterminedAllowed;
    }
    StepTextVerdict verdict = judgeStepText(viewer, step, orderedSteps);
    if (verdict.denied()) {
      return false;
    }
    return verdict.allowedForHuman(undeterminedAllowed);
  }

  /**
   * 스텝 원문 공개 판정의 중간 결과 — denied(VIEW 거부·판정 실패, 즉시 가림), judged(판정 근거 있음), undetermined(풀 수 없는 부분
   * 있음), touched(VIEW 판정을 거친 데이터셋 전부 — AI 정책 판정 대상), missingTable(SQL 이 삭제된 테이블을 읽어 삭제 기록의 등급으로 판정함
   * — touched 에 그 데이터셋이 없으므로 AI 정책을 판정할 수 없다).
   */
  private record StepTextVerdict(
      boolean denied,
      boolean judged,
      boolean undetermined,
      Set<Long> touched,
      boolean missingTable) {
    /** 사람 기준 공개 여부 — 근거가 있고 풀 수 없는 부분이 없으면 보이고, 아니면 판정 불가 허용({@code undeterminedAllowed})에 따른다. */
    boolean allowedForHuman(boolean undeterminedAllowed) {
      return (judged && !undetermined) || undeterminedAllowed;
    }
  }

  private static final StepTextVerdict DENIED =
      new StepTextVerdict(true, false, false, Set.of(), false);

  /** 스텝이 다루는 데이터셋을 조회자 기준으로 VIEW 판정한다(사람 규칙 — AI 정책은 호출자가 얹는다). */
  private StepTextVerdict judgeStepText(
      Clearance viewer, PipelineStepResponse step, List<PipelineStepResponse> orderedSteps) {
    boolean judged = false;
    boolean undetermined = false;
    boolean missingTable = false;
    // AI 판정 대상 — 아래 VIEW 판정을 거친 데이터셋 전부(출력·명시 입력·{{#N}} 참조 출력·SQL 읽기/쓰기 대상).
    Set<Long> touched = new LinkedHashSet<>();
    if (step.outputDatasetId() != null) {
      if (!canView(viewer, step.outputDatasetId())) {
        return DENIED;
      }
      touched.add(step.outputDatasetId());
      judged = true;
    }
    if (step.inputDatasetIds() != null && !step.inputDatasetIds().isEmpty()) {
      if (!datasetAccessGuard.checkDatasetReads(viewer, step.inputDatasetIds()).allowed()) {
        return DENIED;
      }
      touched.addAll(step.inputDatasetIds());
    } else if ("AI_CLASSIFY".equals(step.scriptType())
        && step.dependsOnStepNames() != null
        && !step.dependsOnStepNames().isEmpty()) {
      // WD-1313 리뷰 후속: 명시 입력이 없는 AI_CLASSIFY 는 러너가 의존 스텝의 출력을 입력으로 쓴다(PipelineAsyncRunner) — 그 출력도
      // 판정에 넣는다. 의존 스텝이 정의에 없거나 출력이 아직 없으면 풀 수 없는 근거로 다뤄 판정 불가 허용 밖의 조회자에게 가린다.
      // 이름 → 출력 표를 한 번 만든다(스텝 이름은 파이프라인 안에서 유일 — 러너의 stepByName 과 같은 기준).
      Map<String, Long> outputByName = new HashMap<>();
      for (PipelineStepResponse s : orderedSteps) {
        if (s.outputDatasetId() != null) {
          outputByName.putIfAbsent(s.name(), s.outputDatasetId());
        }
      }
      for (String depName : step.dependsOnStepNames()) {
        Long depOutput = outputByName.get(depName);
        if (depOutput == null) {
          undetermined = true;
        } else if (!canView(viewer, depOutput)) {
          return DENIED;
        } else {
          touched.add(depOutput);
          judged = true; // VIEW 판정을 거친 의존 출력은 출력·SQL 처럼 판정 근거다
        }
      }
    }
    if ("SQL".equals(step.scriptType()) && step.scriptContent() != null) {
      // {{#N}} — step_order 의 N 번째 스텝(1-based)의 해석된 출력(러너 resolveStepReferences 와 같은 해석).
      Matcher ref = STEP_REFERENCE_PATTERN.matcher(step.scriptContent());
      while (ref.find()) {
        int index = Integer.parseInt(ref.group(1)) - 1;
        Long refOutput =
            index >= 0 && index < orderedSteps.size()
                ? orderedSteps.get(index).outputDatasetId()
                : null;
        if (refOutput == null) {
          undetermined = true;
        } else if (!canView(viewer, refOutput)) {
          return DENIED;
        } else {
          touched.add(refOutput);
        }
      }
      try {
        DatasetAccessGuard.SqlVerdict sqlVerdict =
            datasetAccessGuard.judgeSql(
                viewer, substituteForValidation(step.scriptContent()), SqlAccessMode.PIPELINE_SAVE);
        SqlAccessResult sqlAccess = sqlVerdict.result();
        if (!sqlAccess.allowed()) {
          // WD-2043: 거부 이유가 "데이터셋이 없는 이름"뿐이면(살아 있는 참조는 모두 볼 수 있음) 삭제 기록의 등급으로 판정한다.
          // 그 등급을 볼 수 있던 조회자에게는 원문을 보여야 SQL 을 고칠 수 있다.
          if (!datasetAccessGuard.canSeeMissingTables(viewer, sqlVerdict.missingTables())) {
            return DENIED;
          }
          missingTable = true;
        }
        touched.addAll(sqlAccess.readDatasetIds());
        touched.addAll(sqlAccess.writeDatasetIds());
        judged = true;
      } catch (UnsafeSqlException e) {
        // 파싱 불가·모호 표기 — 판정할 수 없으므로 근거 없는 스텝과 같이 다룬다.
        undetermined = true;
      } catch (RuntimeException e) {
        // 파싱 외 예외(DB 오류 등)는 판정 실패다 — 근거 없음으로 둔갑시키지 않고 모두에게 가린다(누출 금지).
        log.warn("스텝 원문 공개 판정 실패 — 원문을 가린다: stepId={}", step.id(), e);
        return DENIED;
      }
    }
    return new StepTextVerdict(false, judged, undetermined, touched, missingTable);
  }

  /** 조회자 기준 데이터셋 VIEW 여부(없는 데이터셋도 거부). */
  private boolean canView(Clearance viewer, long datasetId) {
    return datasetAccessGuard.check(viewer, datasetId, DatasetAction.VIEW, null).allowed();
  }
}
