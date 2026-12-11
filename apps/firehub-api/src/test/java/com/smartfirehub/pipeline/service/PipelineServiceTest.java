package com.smartfirehub.pipeline.service;

import static com.smartfirehub.jooq.Tables.*;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.smartfirehub.dataset.dto.CreateDatasetRequest;
import com.smartfirehub.dataset.dto.DatasetColumnRequest;
import com.smartfirehub.dataset.dto.DatasetDetailResponse;
import com.smartfirehub.dataset.service.DatasetService;
import com.smartfirehub.global.dto.PageResponse;
import com.smartfirehub.pipeline.dto.*;
import com.smartfirehub.pipeline.exception.CyclicDependencyException;
import com.smartfirehub.pipeline.exception.PipelineInactiveException;
import com.smartfirehub.pipeline.exception.PipelineNameConflictException;
import com.smartfirehub.pipeline.exception.PipelineNotFoundException;
import com.smartfirehub.pipeline.exception.UnsafePythonScriptException;
import com.smartfirehub.pipeline.exception.UnsafeSqlException;
import com.smartfirehub.pipeline.service.executor.ApiCallErrorMessages;
import com.smartfirehub.support.IntegrationTestBase;
import com.smartfirehub.support.PipelineTestSteps;
import com.smartfirehub.support.TenantRlsTestSupport;
import java.util.List;
import java.util.Map;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.transaction.annotation.Transactional;

@Transactional
class PipelineServiceTest extends IntegrationTestBase {

  @Autowired private PipelineService pipelineService;

  @Autowired private DatasetService datasetService;

  @Autowired private DSLContext dsl;

  /** 증분 책갈피 이월 검증용 — 서비스가 아니라 리포지토리로 직접 읽어 "무엇이 DB 에 남았는가"를 본다. */
  @Autowired private com.smartfirehub.pipeline.repository.PipelineStepRepository stepRepository;

  private Long testUserId;
  private Long inputDatasetId;
  private Long outputDatasetId;
  private Long pkOutputDatasetId;

  @BeforeEach
  void setUp() {
    // Create test user
    testUserId =
        dsl.insertInto(USER)
            .set(USER.USERNAME, "testuser")
            .set(USER.PASSWORD, "password")
            .set(USER.NAME, "Test User")
            .set(USER.EMAIL, "test@example.com")
            .returning(USER.ID)
            .fetchOne()
            .getId();
    // 보안 등급(S2): SQL 스텝 저장은 편집자 자격으로 판정된다 — ACTIVE 멤버십 + USER 역할(기본 '내부' 자격)이 있어야 기본
    // 등급('내부') 데이터셋을 참조할 수 있다. 테스트 트랜잭션 안에서 넣어 롤백으로 함께 정리된다.
    TenantRlsTestSupport.insertActiveMembership(dsl, testUserId, DEFAULT_TEST_TENANT_ID);
    dsl.execute(
        "insert into user_role (user_id, role_id) select ?, id from role where name = 'USER'",
        testUserId);

    // Create input dataset
    List<DatasetColumnRequest> columns =
        List.of(new DatasetColumnRequest("col1", "Col1", "TEXT", null, true, false, null));

    DatasetDetailResponse inputDataset =
        datasetService.createDataset(
            new CreateDatasetRequest(
                "Input Dataset", "input_dataset", null, null, "TABLE", "SOURCE", columns, null),
            testUserId);
    inputDatasetId = inputDataset.id();

    // Create output dataset
    DatasetDetailResponse outputDataset =
        datasetService.createDataset(
            new CreateDatasetRequest(
                "Output Dataset", "output_dataset", null, null, "TABLE", "DERIVED", columns, null),
            testUserId);
    outputDatasetId = outputDataset.id();

    // MERGE 로드 전략 검증용 — PK 컬럼이 있는 출력 데이터셋(ux_<table>_pk 유니크 인덱스가 생긴다).
    List<DatasetColumnRequest> pkColumns =
        List.of(
            new DatasetColumnRequest("code", "Code", "TEXT", null, false, false, null, true),
            new DatasetColumnRequest("name", "Name", "TEXT", null, true, false, null, false));
    DatasetDetailResponse pkOutputDataset =
        datasetService.createDataset(
            new CreateDatasetRequest(
                "PK Output Dataset",
                "pk_output_dataset",
                null,
                null,
                "TABLE",
                "DERIVED",
                pkColumns,
                null),
            testUserId);
    pkOutputDatasetId = pkOutputDataset.id();

    // 보안 등급(S2): 저장 시 SQL 판정은 데이터셋에 매핑되지 않는(없는) 테이블을 숨김 테이블과 같이 거부한다(존재 은닉, fail-closed).
    // 스텝 SQL 이 참조하는 data.src_table·data.dst_table 을 실제 데이터셋으로 만들어 둔다 — 테스트 트랜잭션 롤백으로 함께 정리된다.
    for (String t : List.of("src_table", "dst_table")) {
      datasetService.createDataset(
          new CreateDatasetRequest(t, t, null, null, "TABLE", "SOURCE", pkColumns, null),
          testUserId);
    }

    // WD-1313: 조회 응답은 조회자 기준으로 설정(aiConfig·apiConfig)을 가린다 — 인증 없는 호출은 등급 판정에서 데이터셋을 못 보므로,
    // 생성자 본인(편집자)으로 인증해 둔다. 가림 자체는 DatasetReferenceNameTest 가 검증한다.
    SecurityContextHolder.getContext()
        .setAuthentication(new UsernamePasswordAuthenticationToken(testUserId, null, List.of()));
  }

  /** 테스트가 심은 인증을 비운다(스레드 재사용 시 다른 테스트로 새지 않게). */
  @AfterEach
  void clearAuthentication() {
    SecurityContextHolder.clearContext();
  }

  @Test
  void createPipeline_withStepsAndDependencies_success() {
    // Given
    List<PipelineStepRequest> steps =
        List.of(
            new PipelineStepRequest(
                "step1",
                "First step",
                "SQL",
                "SELECT * FROM data.src_table",
                outputDatasetId,
                List.of(inputDatasetId),
                null),
            new PipelineStepRequest(
                "step2",
                "Second step",
                "SQL",
                "SELECT * FROM data.dst_table WHERE id = 1",
                inputDatasetId,
                List.of(outputDatasetId),
                List.of("step1")));

    CreatePipelineRequest request =
        new CreatePipelineRequest("Test Pipeline", "Test pipeline description", steps);

    // When
    PipelineDetailResponse response = pipelineService.createPipeline(request, testUserId);

    // Then
    assertThat(response.id()).isNotNull();
    assertThat(response.name()).isEqualTo("Test Pipeline");
    assertThat(response.steps()).hasSize(2);

    // Verify in DB
    Long pipelineCount =
        dsl.selectCount()
            .from(PIPELINE)
            .where(PIPELINE.ID.eq(response.id()))
            .fetchOne(0, Long.class);
    assertThat(pipelineCount).isEqualTo(1);

    Long stepCount =
        dsl.selectCount()
            .from(PIPELINE_STEP)
            .where(PIPELINE_STEP.PIPELINE_ID.eq(response.id()))
            .fetchOne(0, Long.class);
    assertThat(stepCount).isEqualTo(2);

    // Verify dependencies
    Long depCount = dsl.selectCount().from(PIPELINE_STEP_DEPENDENCY).fetchOne(0, Long.class);
    assertThat(depCount).isGreaterThanOrEqualTo(1);
  }

  // SQL 안전 검증 통합 회귀 (#136)

  @Test
  void createPipeline_sqlStepWithPublicSchemaReference_isRejected() {
    List<PipelineStepRequest> steps =
        List.of(
            new PipelineStepRequest(
                "step1",
                "unsafe step",
                "SQL",
                "SELECT * FROM public.\"user\"",
                outputDatasetId,
                null,
                null));

    CreatePipelineRequest request =
        new CreatePipelineRequest("Unsafe Pipeline Schema", "test", steps);

    assertThatThrownBy(() -> pipelineService.createPipeline(request, testUserId))
        .isInstanceOf(UnsafeSqlException.class)
        .hasMessageContaining("data");
  }

  @Test
  void createPipeline_sqlStepWithMultiStatement_isRejected() {
    List<PipelineStepRequest> steps =
        List.of(
            new PipelineStepRequest(
                "step1",
                "multi stmt step",
                "SQL",
                "SELECT 1; SELECT 2",
                outputDatasetId,
                null,
                null));

    CreatePipelineRequest request =
        new CreatePipelineRequest("Unsafe Pipeline Multi", "test", steps);

    assertThatThrownBy(() -> pipelineService.createPipeline(request, testUserId))
        .isInstanceOf(UnsafeSqlException.class)
        .hasMessageContaining("멀티");
  }

  // UI가 안내하는 "스텝 참조" 문법({{#N}})을 FROM절에 그대로 써도 저장이 성공해야 한다 (#643).
  // {{#N}}은 유효한 SQL 토큰이 아니라서, 저장 시점 검증이 치환 없이 원본을 그대로 파싱하면
  // 항상 파싱 실패로 거부된다 — 실행 시점(PipelineAsyncRunner#resolveStepReferences)과 동일하게
  // 먼저 치환한 뒤 검증해야 한다.
  @Test
  void createPipeline_sqlStepWithStepReferenceInFromClause_succeeds() {
    List<PipelineStepRequest> steps =
        List.of(
            new PipelineStepRequest(
                "step1", "First step", "SQL", "SELECT 1 as test_col", null, null, null),
            new PipelineStepRequest(
                "step2",
                "Second step",
                "SQL",
                "SELECT * FROM {{#1}} LIMIT 1",
                null,
                null,
                List.of("step1")));

    CreatePipelineRequest request =
        new CreatePipelineRequest("Step Reference Pipeline", "test", steps);

    assertThatCode(() -> pipelineService.createPipeline(request, testUserId))
        .doesNotThrowAnyException();
  }

  // {{#N}} 치환이 검증을 완전히 우회하는 통로가 되면 안 된다 — 치환 후에도 여전히 여러 statement면
  // 거부돼야 한다 (더미 치환으로 구조적 검증 자체가 무력화되지 않는지 확인).
  @Test
  void createPipeline_sqlStepWithStepReferenceAndMultiStatement_isRejected() {
    List<PipelineStepRequest> steps =
        List.of(
            new PipelineStepRequest(
                "step1", "First step", "SQL", "SELECT 1 as test_col", null, null, null),
            new PipelineStepRequest(
                "step2",
                "Second step",
                "SQL",
                "SELECT * FROM {{#1}}; SELECT 2",
                null,
                null,
                List.of("step1")));

    CreatePipelineRequest request =
        new CreatePipelineRequest("Step Reference Multi Pipeline", "test", steps);

    assertThatThrownBy(() -> pipelineService.createPipeline(request, testUserId))
        .isInstanceOf(UnsafeSqlException.class)
        .hasMessageContaining("멀티");
  }

  // --- 적재 방식 대소문자 무시 저장 (WD-1327) ---

  /** 소문자 적재 방식도 러너처럼 받아들이고, 저장은 대문자로 정규화한다(WD-1327). */
  @Test
  void createPipeline_lowercaseLoadStrategy_isNormalizedToUppercase() {
    List<PipelineStepRequest> steps =
        List.of(
            new PipelineStepRequest(
                "step1",
                "lowercase append",
                "SQL",
                "SELECT 1 as code",
                null,
                null,
                null,
                "append"));

    PipelineDetailResponse created =
        pipelineService.createPipeline(
            new CreatePipelineRequest("Lowercase Strategy Pipeline", "test", steps), testUserId);

    assertThat(pipelineService.getPipelineById(created.id()).steps().get(0).loadStrategy())
        .isEqualTo("APPEND");
  }

  /** 레거시 소문자 행을 응답 그대로 되돌려 보내는 다른 스텝 수정 저장이 막히지 않고, 그 행이 대문자로 바로잡힌다(WD-1327). */
  @Test
  void updatePipeline_legacyLowercaseStoredStrategy_otherStepEdit_succeeds() {
    PipelineDetailResponse created =
        pipelineService.createPipeline(
            new CreatePipelineRequest(
                "Legacy Lowercase Pipeline",
                "test",
                List.of(
                    new PipelineStepRequest(
                        "first", "d1", "SQL", "SELECT 1 as code", null, null, null, "APPEND"),
                    new PipelineStepRequest(
                        "second", "d2", "SQL", "SELECT 2 as code", null, null, null, "REPLACE"))),
            testUserId);
    Long firstId = created.steps().get(0).id();
    // 검증 전에 저장된 레거시 행을 흉내 낸다 — 저장 검증을 거치지 않고 소문자로 바꿔 둔다.
    dsl.update(PIPELINE_STEP)
        .set(PIPELINE_STEP.LOAD_STRATEGY, "append")
        .where(PIPELINE_STEP.ID.eq(firstId))
        .execute();

    PipelineDetailResponse loaded = pipelineService.getPipelineById(created.id());
    List<PipelineStepRequest> echoed =
        loaded.steps().stream()
            .map(
                s ->
                    new PipelineStepRequest(
                        s.name(),
                        s.name().equals("second") ? "changed" : s.description(),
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
                        s.id()))
            .toList();

    pipelineService.updatePipeline(
        created.id(),
        new UpdatePipelineRequest("Legacy Lowercase Pipeline", "test", null, echoed),
        testUserId);

    assertThat(pipelineService.getPipelineById(created.id()).steps().get(0).loadStrategy())
        .isEqualTo("APPEND");
  }

  /** 알 수 없는 값은 그대로 거부하고, 앞뒤 공백은 다듬지 않는다(WD-1327). */
  @Test
  void createPipeline_unknownOrPaddedLoadStrategy_isRejectedVerbatim() {
    for (String bad : List.of("foo", " APPEND")) {
      List<PipelineStepRequest> steps =
          List.of(
              new PipelineStepRequest(
                  "step1", "bad strategy", "SQL", "SELECT 1 as code", null, null, null, bad));
      CreatePipelineRequest request =
          new CreatePipelineRequest(
              "Unknown Strategy Pipeline [" + bad.trim() + "]", "test", steps);

      assertThatThrownBy(() -> pipelineService.createPipeline(request, testUserId))
          .isInstanceOf(IllegalArgumentException.class)
          .hasMessage("알 수 없는 로드 전략입니다: " + bad);
    }
  }

  /** 소문자 merge 도 정규화된 값으로 MERGE 검증(SQL 스텝만)을 받는다(WD-1327). */
  @Test
  void createPipeline_lowercaseMergeOnNonSqlStep_isRejected() {
    List<PipelineStepRequest> steps =
        List.of(
            new PipelineStepRequest(
                "step1",
                "python with merge",
                "PYTHON",
                "print('hi')",
                pkOutputDatasetId,
                null,
                null,
                "merge"));
    CreatePipelineRequest request =
        new CreatePipelineRequest("Lowercase Merge Non-SQL Pipeline", "test", steps);

    assertThatThrownBy(() -> pipelineService.createPipeline(request, testUserId))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("SQL");
  }

  // --- MERGE 로드 전략 저장 시점 검증 (Task 5) ---

  @Test
  void createPipeline_mergeStrategyOnNonSqlStep_isRejected() {
    List<PipelineStepRequest> steps =
        List.of(
            new PipelineStepRequest(
                "step1",
                "python with merge",
                "PYTHON",
                "print('hi')",
                pkOutputDatasetId,
                null,
                null,
                "MERGE"));

    CreatePipelineRequest request =
        new CreatePipelineRequest("Merge Non-SQL Pipeline", "test", steps);

    assertThatThrownBy(() -> pipelineService.createPipeline(request, testUserId))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("SQL");
  }

  @Test
  void createPipeline_mergeStrategyWithoutOutputDataset_isRejected() {
    List<PipelineStepRequest> steps =
        List.of(
            new PipelineStepRequest(
                "step1",
                "merge without output",
                "SQL",
                "SELECT 1 as code",
                null,
                null,
                null,
                "MERGE"));

    CreatePipelineRequest request =
        new CreatePipelineRequest("Merge No Output Pipeline", "test", steps);

    assertThatThrownBy(() -> pipelineService.createPipeline(request, testUserId))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("출력 데이터셋");
  }

  @Test
  void createPipeline_mergeStrategyWithoutPkOnOutputDataset_isRejected() {
    List<PipelineStepRequest> steps =
        List.of(
            new PipelineStepRequest(
                "step1",
                "merge without pk",
                "SQL",
                "SELECT * FROM data.src_table",
                outputDatasetId, // setUp의 outputDataset은 PK 컬럼이 없다
                null,
                null,
                "MERGE"));

    CreatePipelineRequest request =
        new CreatePipelineRequest("Merge No PK Pipeline", "test", steps);

    assertThatThrownBy(() -> pipelineService.createPipeline(request, testUserId))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("PK");
  }

  @Test
  void createPipeline_unknownLoadStrategy_isRejected() {
    List<PipelineStepRequest> steps =
        List.of(
            new PipelineStepRequest(
                "step1",
                "unknown strategy",
                "SQL",
                "SELECT * FROM data.src_table",
                outputDatasetId,
                null,
                null,
                "FOO"));

    CreatePipelineRequest request =
        new CreatePipelineRequest("Unknown Strategy Pipeline", "test", steps);

    assertThatThrownBy(() -> pipelineService.createPipeline(request, testUserId))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("FOO");
  }

  @Test
  void createPipeline_mergeStrategyWithPk_succeeds() {
    List<PipelineStepRequest> steps =
        List.of(
            new PipelineStepRequest(
                "step1",
                "merge with pk",
                "SQL",
                "SELECT * FROM data.src_table",
                pkOutputDatasetId,
                null,
                null,
                "MERGE"));

    CreatePipelineRequest request =
        new CreatePipelineRequest("Merge With PK Pipeline", "test", steps);

    assertThatCode(() -> pipelineService.createPipeline(request, testUserId))
        .doesNotThrowAnyException();
  }

  /**
   * Fix round 1, must 3 — 사용자가 직접 쓴 UPDATE/INSERT/DELETE 에 MERGE 를 걸면 실행 시점의 출력 비우기 판단과 SELECT 래핑 두
   * 블록이 모두 SELECT 자동 적재 전용이라 스킵되어, MERGE 가 조용히 아무 의미도 없는 채로 사용자 SQL 이 그대로 실행된다(무동작). PK 없음과 같은 부류의
   * silent degradation 이므로 저장 시점에 막는다.
   */
  @Test
  void createPipeline_mergeStrategyOnNonSelectSqlStep_isRejected() {
    List<PipelineStepRequest> steps =
        List.of(
            new PipelineStepRequest(
                "step1",
                "merge on update",
                "SQL",
                "UPDATE data.pk_output_dataset SET name = 'x' WHERE code = 'a'",
                pkOutputDatasetId,
                null,
                null,
                "MERGE"));

    CreatePipelineRequest request =
        new CreatePipelineRequest("Merge On Update Pipeline", "test", steps);

    assertThatThrownBy(() -> pipelineService.createPipeline(request, testUserId))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("SELECT");
  }

  // PYTHON 스텝 escalation 코드 차단 — 저장 경로 end-to-end 검증 (#270).
  // validate() 호출이 saveSteps 에 실제로 배선되어 있는지 보장한다(단위테스트만으로는 배선 미검증).
  @Test
  void createPipeline_pythonStepWithSubprocess_isRejected() {
    List<PipelineStepRequest> steps =
        List.of(
            new PipelineStepRequest(
                "step1",
                "escalation step",
                "PYTHON",
                "import subprocess\nsubprocess.run(['cat', '/etc/passwd'])",
                outputDatasetId,
                null,
                null));

    CreatePipelineRequest request =
        new CreatePipelineRequest("Unsafe Pipeline Python", "test", steps);

    assertThatThrownBy(() -> pipelineService.createPipeline(request, testUserId))
        .isInstanceOf(UnsafePythonScriptException.class);
  }

  // 정당한 psycopg2/DB_URL 입력 조회 스텝은 저장이 허용되어야 한다 (false-positive 가드 end-to-end).
  @Test
  void createPipeline_pythonStepWithLegitimatePsycopg2_succeeds() {
    List<PipelineStepRequest> steps =
        List.of(
            new PipelineStepRequest(
                "step1",
                "legit etl step",
                "PYTHON",
                "import os, json, psycopg2\n"
                    + "conn = psycopg2.connect(os.environ['DB_URL'])\n"
                    + "print(json.dumps([]))",
                outputDatasetId,
                null,
                null));

    CreatePipelineRequest request =
        new CreatePipelineRequest("Legit Pipeline Python", "test", steps);

    assertThatCode(() -> pipelineService.createPipeline(request, testUserId))
        .doesNotThrowAnyException();
  }

  @Test
  void createPipeline_withCyclicDependency_throwsException() {
    // Given
    List<PipelineStepRequest> steps =
        List.of(
            new PipelineStepRequest(
                "step1", "Step 1", "SQL", "SELECT 1", outputDatasetId, null, List.of("step2")),
            new PipelineStepRequest(
                "step2", "Step 2", "SQL", "SELECT 2", inputDatasetId, null, List.of("step1")));

    CreatePipelineRequest request =
        new CreatePipelineRequest("Cyclic Pipeline", "Should fail", steps);

    // When/Then
    assertThatThrownBy(() -> pipelineService.createPipeline(request, testUserId))
        .isInstanceOf(CyclicDependencyException.class);
  }

  @Test
  void getPipelines_returnsPaginatedList() {
    // Given
    CreatePipelineRequest request1 =
        new CreatePipelineRequest("Pipeline 1", "Description 1", PipelineTestSteps.oneStep());
    CreatePipelineRequest request2 =
        new CreatePipelineRequest("Pipeline 2", "Description 2", PipelineTestSteps.oneStep());

    pipelineService.createPipeline(request1, testUserId);
    pipelineService.createPipeline(request2, testUserId);

    // When
    PageResponse<PipelineResponse> response = pipelineService.getPipelines(0, 10);

    // Then
    assertThat(response.content()).hasSizeGreaterThanOrEqualTo(2);
    assertThat(response.totalElements()).isGreaterThanOrEqualTo(2);
  }

  // #510 회귀 방지: 목록 조회 응답의 triggerCount가 실제 활성 트리거 개수를 반영하는지 검증한다.
  // 비활성(is_enabled=false) 트리거는 카운트에서 제외되어야 한다.
  @Test
  void getPipelines_reflectsActiveTriggerCount() {
    // Given: 트리거가 없는 파이프라인, 활성 2개 + 비활성 1개를 가진 파이프라인
    PipelineDetailResponse noTriggerPipeline =
        pipelineService.createPipeline(
            new CreatePipelineRequest(
                "No Trigger Pipeline", "no triggers", PipelineTestSteps.oneStep()),
            testUserId);
    PipelineDetailResponse withTriggerPipeline =
        pipelineService.createPipeline(
            new CreatePipelineRequest(
                "With Trigger Pipeline", "has triggers", PipelineTestSteps.oneStep()),
            testUserId);

    dsl.insertInto(PIPELINE_TRIGGER)
        .set(PIPELINE_TRIGGER.PIPELINE_ID, withTriggerPipeline.id())
        .set(PIPELINE_TRIGGER.TRIGGER_TYPE, "WEBHOOK")
        .set(PIPELINE_TRIGGER.NAME, "활성 웹훅 1")
        .set(PIPELINE_TRIGGER.IS_ENABLED, true)
        .set(PIPELINE_TRIGGER.CREATED_BY, testUserId)
        .execute();
    dsl.insertInto(PIPELINE_TRIGGER)
        .set(PIPELINE_TRIGGER.PIPELINE_ID, withTriggerPipeline.id())
        .set(PIPELINE_TRIGGER.TRIGGER_TYPE, "SCHEDULE")
        .set(PIPELINE_TRIGGER.NAME, "활성 스케줄")
        .set(PIPELINE_TRIGGER.IS_ENABLED, true)
        .set(PIPELINE_TRIGGER.CREATED_BY, testUserId)
        .execute();
    dsl.insertInto(PIPELINE_TRIGGER)
        .set(PIPELINE_TRIGGER.PIPELINE_ID, withTriggerPipeline.id())
        .set(PIPELINE_TRIGGER.TRIGGER_TYPE, "WEBHOOK")
        .set(PIPELINE_TRIGGER.NAME, "비활성 웹훅")
        .set(PIPELINE_TRIGGER.IS_ENABLED, false)
        .set(PIPELINE_TRIGGER.CREATED_BY, testUserId)
        .execute();

    // When
    PageResponse<PipelineResponse> response = pipelineService.getPipelines(0, 50);

    // Then
    PipelineResponse noTriggerResult =
        response.content().stream()
            .filter(p -> p.id().equals(noTriggerPipeline.id()))
            .findFirst()
            .orElseThrow();
    PipelineResponse withTriggerResult =
        response.content().stream()
            .filter(p -> p.id().equals(withTriggerPipeline.id()))
            .findFirst()
            .orElseThrow();

    assertThat(noTriggerResult.triggerCount()).isZero();
    assertThat(withTriggerResult.triggerCount()).isEqualTo(2);
  }

  @Test
  void getPipelineById_returnsDetailWithSteps() {
    // Given
    List<PipelineStepRequest> steps =
        List.of(
            new PipelineStepRequest(
                "step1", "Step 1", "SQL", "SELECT 1", outputDatasetId, null, null));

    CreatePipelineRequest request =
        new CreatePipelineRequest("Test Pipeline", "Description", steps);

    PipelineDetailResponse created = pipelineService.createPipeline(request, testUserId);

    // When
    PipelineDetailResponse retrieved = pipelineService.getPipelineById(created.id());

    // Then
    assertThat(retrieved.id()).isEqualTo(created.id());
    assertThat(retrieved.name()).isEqualTo("Test Pipeline");
    assertThat(retrieved.steps()).hasSize(1);
    assertThat(retrieved.steps().get(0).name()).isEqualTo("step1");
  }

  @Test
  void updatePipeline_success() {
    // Given
    CreatePipelineRequest createRequest =
        new CreatePipelineRequest(
            "Original Name", "Original Description", PipelineTestSteps.oneStep());

    PipelineDetailResponse created = pipelineService.createPipeline(createRequest, testUserId);

    UpdatePipelineRequest updateRequest =
        new UpdatePipelineRequest("Updated Name", "Updated Description", false, null);

    // When
    pipelineService.updatePipeline(created.id(), updateRequest, testUserId);

    // Then
    PipelineDetailResponse updated = pipelineService.getPipelineById(created.id());
    assertThat(updated.name()).isEqualTo("Updated Name");
    assertThat(updated.description()).isEqualTo("Updated Description");
    assertThat(updated.isActive()).isFalse();
  }

  @Test
  void updatePipeline_withNewSteps_replacesSteps() {
    // Given
    List<PipelineStepRequest> originalSteps =
        List.of(
            new PipelineStepRequest(
                "step1", "Step 1", "SQL", "SELECT 1", outputDatasetId, null, null));

    CreatePipelineRequest createRequest =
        new CreatePipelineRequest("Test Pipeline", "Description", originalSteps);

    PipelineDetailResponse created = pipelineService.createPipeline(createRequest, testUserId);

    List<PipelineStepRequest> newSteps =
        List.of(
            new PipelineStepRequest(
                "step_new", "New Step", "SQL", "SELECT 2", inputDatasetId, null, null));

    UpdatePipelineRequest updateRequest =
        new UpdatePipelineRequest("Test Pipeline", "Description", true, newSteps);

    // When
    pipelineService.updatePipeline(created.id(), updateRequest, testUserId);

    // Then
    PipelineDetailResponse updated = pipelineService.getPipelineById(created.id());
    assertThat(updated.steps()).hasSize(1);
    assertThat(updated.steps().get(0).name()).isEqualTo("step_new");
  }

  @Test
  void deletePipeline_removesAllData() {
    // Given
    List<PipelineStepRequest> steps =
        List.of(
            new PipelineStepRequest(
                "step1", "Step 1", "SQL", "SELECT 1", outputDatasetId, null, null));

    CreatePipelineRequest request = new CreatePipelineRequest("To Delete", "Description", steps);

    PipelineDetailResponse created = pipelineService.createPipeline(request, testUserId);
    Long pipelineId = created.id();

    // When
    pipelineService.deletePipelineUnchecked(pipelineId);

    // Then
    // WD-226: 지운 파이프라인은 내부 id 없는 한국어 문구로 404 — 이 문구가 토스트·AI 챗에 그대로 실린다
    assertThatThrownBy(() -> pipelineService.getPipelineById(pipelineId))
        .isInstanceOf(PipelineNotFoundException.class)
        .hasMessage("파이프라인을 찾을 수 없습니다. 이미 삭제되었을 수 있습니다.");
    // 지운 파이프라인 실행도 같은 문구(결함 재현 경로: 화면을 연 채 다른 곳에서 지우고 「실행」)
    assertThatThrownBy(() -> pipelineService.executePipeline(pipelineId, testUserId))
        .isInstanceOf(PipelineNotFoundException.class)
        .hasMessage("파이프라인을 찾을 수 없습니다. 이미 삭제되었을 수 있습니다.");

    // Verify steps deleted
    Long stepCount =
        dsl.selectCount()
            .from(PIPELINE_STEP)
            .where(PIPELINE_STEP.PIPELINE_ID.eq(pipelineId))
            .fetchOne(0, Long.class);
    assertThat(stepCount).isEqualTo(0);
  }

  /**
   * 비활성 파이프라인 실행 거부 문구는 화면 토스트에 그대로 보이므로 한국어 안내여야 하고, 실행 기록을 남기지 않는다(WD-110). 예전 문구는 "Pipeline N is
   * inactive and cannot be executed" 영어 원문이었다.
   */
  @Test
  void executePipeline_inactivePipeline_rejectedWithKoreanReason() {
    PipelineDetailResponse pipeline =
        pipelineService.createPipeline(
            new CreatePipelineRequest(
                "Inactive Pipeline", "Description", PipelineTestSteps.oneStep()),
            testUserId);
    pipelineService.updatePipeline(
        pipeline.id(),
        new UpdatePipelineRequest("Inactive Pipeline", "Description", false, null),
        testUserId);

    assertThatThrownBy(() -> pipelineService.executePipeline(pipeline.id(), testUserId))
        .isInstanceOf(PipelineInactiveException.class)
        .hasMessage("비활성 파이프라인은 실행할 수 없습니다. 파이프라인 편집에서 활성화한 뒤 다시 실행하세요.");

    Long executionCount =
        dsl.selectCount()
            .from(PIPELINE_EXECUTION)
            .where(PIPELINE_EXECUTION.PIPELINE_ID.eq(pipeline.id()))
            .fetchOne(0, Long.class);
    assertThat(executionCount).isZero();
  }

  /**
   * 이름 중복 409 문구는 저장 토스트에 그대로 보이므로 한국어 안내여야 한다(WD-112). 생성·이름 변경 두 경로 모두 같은 문구를 쓰고, 거부된 저장은 아무것도
   * 바꾸지 않는다.
   */
  @Test
  void duplicateName_rejectedWithKoreanMessage_onCreateAndRename() {
    pipelineService.createPipeline(
        new CreatePipelineRequest("dup_name", "Description", PipelineTestSteps.oneStep()),
        testUserId);
    PipelineDetailResponse other =
        pipelineService.createPipeline(
            new CreatePipelineRequest("other_name", "Description", PipelineTestSteps.oneStep()),
            testUserId);

    assertThatThrownBy(
            () ->
                pipelineService.createPipeline(
                    new CreatePipelineRequest(
                        "dup_name", "Description", PipelineTestSteps.oneStep()),
                    testUserId))
        .isInstanceOf(PipelineNameConflictException.class)
        .hasMessage("같은 이름의 파이프라인이 이미 있습니다: 'dup_name'. 다른 이름을 입력하세요.");

    assertThatThrownBy(
            () ->
                pipelineService.updatePipeline(
                    other.id(),
                    new UpdatePipelineRequest("dup_name", "Description", true, null),
                    testUserId))
        .isInstanceOf(PipelineNameConflictException.class)
        .hasMessage("같은 이름의 파이프라인이 이미 있습니다: 'dup_name'. 다른 이름을 입력하세요.");

    Long dupCount =
        dsl.selectCount()
            .from(PIPELINE)
            .where(PIPELINE.NAME.eq("dup_name"))
            .fetchOne(0, Long.class);
    assertThat(dupCount).isEqualTo(1);
  }

  @Test
  void executePipeline_createsExecution() {
    // Given
    CreatePipelineRequest request =
        new CreatePipelineRequest("Test Pipeline", "Description", PipelineTestSteps.oneStep());

    PipelineDetailResponse pipeline = pipelineService.createPipeline(request, testUserId);

    // When
    PipelineExecutionResponse execution =
        pipelineService.executePipeline(pipeline.id(), testUserId);

    // Then
    assertThat(execution.id()).isNotNull();
    assertThat(execution.pipelineId()).isEqualTo(pipeline.id());
    assertThat(execution.status()).isEqualTo("PENDING");

    // Verify execution record created
    Long executionCount =
        dsl.selectCount()
            .from(PIPELINE_EXECUTION)
            .where(PIPELINE_EXECUTION.ID.eq(execution.id()))
            .fetchOne(0, Long.class);
    assertThat(executionCount).isEqualTo(1);
  }

  @Test
  void getExecutionsByPipelineId_returnsExecutions() {
    // Given
    CreatePipelineRequest request =
        new CreatePipelineRequest("Test Pipeline", "Description", PipelineTestSteps.oneStep());

    PipelineDetailResponse pipeline = pipelineService.createPipeline(request, testUserId);
    PipelineExecutionResponse execution =
        pipelineService.executePipeline(pipeline.id(), testUserId);

    // When
    PageResponse<PipelineExecutionResponse> executions =
        pipelineService.getExecutionsByPipelineId(pipeline.id(), 0, 20);

    // Then
    assertThat(executions.content()).isNotEmpty();
    assertThat(executions.content()).anyMatch(exec -> exec.id().equals(execution.id()));
  }

  /** WD-532: 실행 이력은 최신순으로 page/size 만큼만 내려가고 총 건수·총 페이지가 함께 온다. */
  @Test
  void getExecutionsByPipelineId_pagesNewestFirstWithTotal() {
    PipelineDetailResponse pipeline =
        pipelineService.createPipeline(
            new CreatePipelineRequest("WD532 paging", "Description", PipelineTestSteps.oneStep()),
            testUserId);
    List<Long> ids = new java.util.ArrayList<>();
    for (int i = 0; i < 5; i++) {
      // WD-825: 수동 실행은 앞 실행이 진행 중이면 409 이고 비동기 러너가 실행 행을 소유하므로(경쟁), 서비스로 5번
      // 실행하지 않는다. 페이징 확인용 이력이므로 끝난 실행 행을 직접 넣어 결정적으로 만든다.
      ids.add(
          dsl.insertInto(PIPELINE_EXECUTION)
              .set(PIPELINE_EXECUTION.PIPELINE_ID, pipeline.id())
              .set(PIPELINE_EXECUTION.STATUS, "COMPLETED")
              .set(PIPELINE_EXECUTION.EXECUTED_BY, testUserId)
              .set(PIPELINE_EXECUTION.TRIGGERED_BY, "MANUAL")
              .set(PIPELINE_EXECUTION.TENANT_ID, DEFAULT_TEST_TENANT_ID)
              .returning(PIPELINE_EXECUTION.ID)
              .fetchOne()
              .getId());
    }
    List<Long> newestFirst = ids.stream().sorted(java.util.Comparator.reverseOrder()).toList();

    PageResponse<PipelineExecutionResponse> first =
        pipelineService.getExecutionsByPipelineId(pipeline.id(), 0, 2);
    assertThat(first.content())
        .extracting(PipelineExecutionResponse::id)
        .containsExactly(newestFirst.get(0), newestFirst.get(1));
    assertThat(first.totalElements()).isEqualTo(5);
    assertThat(first.totalPages()).isEqualTo(3);
    assertThat(first.page()).isZero();
    assertThat(first.size()).isEqualTo(2);

    PageResponse<PipelineExecutionResponse> last =
        pipelineService.getExecutionsByPipelineId(pipeline.id(), 2, 2);
    assertThat(last.content())
        .extracting(PipelineExecutionResponse::id)
        .containsExactly(newestFirst.get(4));

    // 범위를 넘은 페이지는 빈 목록이지만 총 건수는 그대로다.
    PageResponse<PipelineExecutionResponse> beyond =
        pipelineService.getExecutionsByPipelineId(pipeline.id(), 9, 2);
    assertThat(beyond.content()).isEmpty();
    assertThat(beyond.totalElements()).isEqualTo(5);
  }

  @Test
  void createPipeline_withValidAiClassifyStep_success() {
    // Given
    Map<String, Object> aiConfig =
        Map.of(
            "prompt", "Classify the sentiment of the text",
            "outputColumns", List.of(Map.of("name", "sentiment", "type", "TEXT")),
            "inputColumns", List.of("col1"));

    List<PipelineStepRequest> steps =
        List.of(
            new PipelineStepRequest(
                "ai_step",
                "AI classify step",
                "AI_CLASSIFY",
                null,
                outputDatasetId,
                List.of(inputDatasetId),
                null,
                "REPLACE",
                null,
                aiConfig,
                null,
                null));

    CreatePipelineRequest request =
        new CreatePipelineRequest("AI Pipeline", "AI pipeline description", steps);

    // When
    PipelineDetailResponse response = pipelineService.createPipeline(request, testUserId);

    // Then
    assertThat(response.id()).isNotNull();
    assertThat(response.steps()).hasSize(1);
    assertThat(response.steps().get(0).scriptType()).isEqualTo("AI_CLASSIFY");
    assertThat(response.steps().get(0).aiConfig()).isNotNull();
    assertThat(response.steps().get(0).aiConfig()).containsKey("prompt");
  }

  @Test
  void createPipeline_aiClassifyStep_withoutOutputDatasetId_succeeds() {
    // AI_CLASSIFY는 outputColumns로 임시 데이터셋을 자동 생성하므로 outputDatasetId 없이도 생성 가능
    Map<String, Object> aiConfig =
        Map.of(
            "prompt",
            "Classify the sentiment",
            "outputColumns",
            List.of(Map.of("name", "sentiment", "type", "TEXT")));

    List<PipelineStepRequest> steps =
        List.of(
            new PipelineStepRequest(
                "ai_step",
                "AI step",
                "AI_CLASSIFY",
                null,
                null,
                List.of(inputDatasetId),
                null,
                "REPLACE",
                null,
                aiConfig,
                null,
                null));

    CreatePipelineRequest request = new CreatePipelineRequest("AI Pipeline", "Description", steps);

    PipelineDetailResponse response = pipelineService.createPipeline(request, testUserId);
    assertThat(response.id()).isNotNull();
    assertThat(response.steps()).hasSize(1);
    assertThat(response.steps().get(0).scriptType()).isEqualTo("AI_CLASSIFY");
  }

  // ---------------------------------------------------------------- WD-215 입력 컬럼 존재 검증

  /** AI_CLASSIFY 스텝 — 입력 컬럼만 바꿔 가며 쓴다. 출력은 지정 출력 데이터셋. */
  private PipelineStepRequest aiStepWithInputColumns(
      List<Long> inputIds, List<String> dependsOn, List<String> inputColumns) {
    return new PipelineStepRequest(
        "ai_step",
        "AI step",
        "AI_CLASSIFY",
        null,
        outputDatasetId,
        inputIds,
        dependsOn,
        "REPLACE",
        null,
        Map.of(
            "prompt",
            "Classify the sentiment",
            "outputColumns",
            List.of(Map.of("name", "sentiment", "type", "TEXT")),
            "inputColumns",
            inputColumns),
        null,
        null);
  }

  /**
   * WD-215: 입력 데이터셋에 없는 입력 컬럼은 저장에서 한국어로 거부한다. 예전엔 저장이 성공하고 실행 시 조회 SQL 이 깨지며 내부 SQL 원문이 스텝 오류에 그대로
   * 보였다.
   */
  @Test
  void createPipeline_aiClassifyStep_inputColumnNotInDataset_throwsException() {
    CreatePipelineRequest request =
        new CreatePipelineRequest(
            "AI Pipeline",
            null,
            List.of(
                aiStepWithInputColumns(
                    List.of(inputDatasetId), null, List.of("col1", "nonexist_col"))));

    assertThatThrownBy(() -> pipelineService.createPipeline(request, testUserId))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessage("스텝 'ai_step': 입력 컬럼 'nonexist_col'이(가) 입력 데이터셋에 없습니다. 입력 컬럼 필터에서 다시 고르세요");
  }

  /** WD-215: 실행기는 같은 입력 컬럼으로 입력 데이터셋을 하나씩 조회하므로, 둘째 입력에만 없어도 거부한다. */
  @Test
  void createPipeline_aiClassifyStep_inputColumnMissingInSecondInput_throwsException() {
    CreatePipelineRequest request =
        new CreatePipelineRequest(
            "AI Pipeline",
            null,
            List.of(
                aiStepWithInputColumns(
                    List.of(inputDatasetId, pkOutputDatasetId), null, List.of("col1"))));

    assertThatThrownBy(() -> pipelineService.createPipeline(request, testUserId))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessage("스텝 'ai_step': 입력 컬럼 'col1'이(가) 입력 데이터셋에 없습니다. 입력 컬럼 필터에서 다시 고르세요");
  }

  /** WD-215: 수정 경로도 같다 — 저장 뒤 칸이 지워진 스텝을 그대로 다시 저장하면 어느 칸인지 알리며 거부한다. */
  @Test
  void updatePipeline_aiClassifyStep_inputColumnNotInDataset_throwsException() {
    PipelineDetailResponse created =
        pipelineService.createPipeline(
            new CreatePipelineRequest(
                "AI Pipeline",
                null,
                List.of(aiStepWithInputColumns(List.of(inputDatasetId), null, List.of("col1")))),
            testUserId);

    UpdatePipelineRequest update =
        new UpdatePipelineRequest(
            "AI Pipeline",
            null,
            true,
            List.of(aiStepWithInputColumns(List.of(inputDatasetId), null, List.of("gone_col"))));

    assertThatThrownBy(() -> pipelineService.updatePipeline(created.id(), update, testUserId))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessage("스텝 'ai_step': 입력 컬럼 'gone_col'이(가) 입력 데이터셋에 없습니다. 입력 컬럼 필터에서 다시 고르세요");
  }

  /** WD-215: 시스템 컬럼(id·created_at 등)은 물리 테이블에 늘 있으므로 입력 컬럼으로 골라도 막지 않는다. */
  @Test
  void createPipeline_aiClassifyStep_systemInputColumns_succeeds() {
    PipelineDetailResponse response =
        pipelineService.createPipeline(
            new CreatePipelineRequest(
                "AI Pipeline",
                null,
                List.of(
                    aiStepWithInputColumns(
                        List.of(inputDatasetId), null, List.of("id", "col1", "created_at")))),
            testUserId);
    assertThat(response.steps()).hasSize(1);
  }

  /**
   * WD-215: 명시 입력 없이 의존 스텝 출력을 실행 시점에 자동 해석하는 스텝은 저장 시점에 입력이 정해지지 않았으므로 막지 않는다(실행기가 조회 전에 다시 본다).
   */
  @Test
  void createPipeline_aiClassifyStep_inputsFromDependency_notRejected() {
    List<PipelineStepRequest> steps =
        List.of(
            new PipelineStepRequest(
                "step1",
                "First step",
                "SQL",
                "SELECT * FROM data.src_table",
                outputDatasetId,
                List.of(inputDatasetId),
                null),
            aiStepWithInputColumns(List.of(), List.of("step1"), List.of("later_col")));

    PipelineDetailResponse response =
        pipelineService.createPipeline(
            new CreatePipelineRequest("AI Pipeline", null, steps), testUserId);
    assertThat(response.steps()).hasSize(2);
  }

  // ---------------------------------------------------------------- WD-216 입력 데이터셋 필수

  /** WD-216 저장 거부 문구 — 스텝 이름을 앞에 붙인 stepError 형식. */
  private static final String NO_INPUT_REJECTION =
      "스텝 'ai_step': 입력 데이터셋을 지정하거나 앞 스텝에 연결하세요(AI 분류는 입력 데이터셋이나 앞 스텝의 출력을 분류합니다)";

  /** WD-216: 명시 입력도 의존 스텝도 없는 AI 분류 스텝은 저장에서 한국어로 거부한다. 예전엔 저장되고 실행하면 0행 완료로 끝났다. */
  @Test
  void createPipeline_aiClassifyStep_noInputAndNoDependency_rejectedInKorean() {
    CreatePipelineRequest request =
        new CreatePipelineRequest(
            "AI Pipeline", null, List.of(aiStepWithInputColumns(List.of(), null, List.of())));

    assertThatThrownBy(() -> pipelineService.createPipeline(request, testUserId))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessage(NO_INPUT_REJECTION);
  }

  /**
   * WD-216: 의존 스텝 이름이 이 파이프라인에 없는 스텝이면 러너가 건너뛰므로 입력이 없는 것과 같다 — 함께 거부한다. WD-586 부터는 모든 스텝 유형에서 없는
   * 선행 스텝을 저장 전에 거절하므로, 같은 400 이 더 정확한 문구(어느 이름이 없는지)로 나온다.
   */
  @Test
  void createPipeline_aiClassifyStep_dependencyOnUnknownStep_rejectedInKorean() {
    CreatePipelineRequest request =
        new CreatePipelineRequest(
            "AI Pipeline",
            null,
            List.of(aiStepWithInputColumns(null, List.of("no_such_step"), List.of())));

    assertThatThrownBy(() -> pipelineService.createPipeline(request, testUserId))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("선행 스텝 'no_such_step' 를 찾을 수 없습니다.");
  }

  /** WD-216: 수정 경로도 같다 — 입력을 모두 빼고 다시 저장하면 거부한다. */
  @Test
  void updatePipeline_aiClassifyStep_inputsRemoved_rejectedInKorean() {
    PipelineDetailResponse created =
        pipelineService.createPipeline(
            new CreatePipelineRequest(
                "AI Pipeline",
                null,
                List.of(aiStepWithInputColumns(List.of(inputDatasetId), null, List.of()))),
            testUserId);

    UpdatePipelineRequest update =
        new UpdatePipelineRequest(
            "AI Pipeline", null, true, List.of(aiStepWithInputColumns(List.of(), null, List.of())));

    assertThatThrownBy(() -> pipelineService.updatePipeline(created.id(), update, testUserId))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessage(NO_INPUT_REJECTION);
  }

  /** WD-216: 명시 입력이 없어도 같은 파이프라인의 앞 스텝에 연결돼 있으면 실행 시 그 출력이 입력이 되므로 저장한다. */
  @Test
  void createPipeline_aiClassifyStep_noExplicitInputButDependency_saved() {
    List<PipelineStepRequest> steps =
        List.of(
            new PipelineStepRequest(
                "step1",
                "First step",
                "SQL",
                "SELECT * FROM data.src_table",
                null,
                List.of(inputDatasetId),
                null),
            aiStepWithInputColumns(null, List.of("step1"), List.of()));

    PipelineDetailResponse response =
        pipelineService.createPipeline(
            new CreatePipelineRequest("AI Pipeline", null, steps), testUserId);
    assertThat(response.steps()).hasSize(2);
  }

  @Test
  void createPipeline_aiClassifyStep_missingAiConfig_throwsException() {
    List<PipelineStepRequest> steps =
        List.of(
            new PipelineStepRequest(
                "ai_step",
                "AI step",
                "AI_CLASSIFY",
                null,
                outputDatasetId,
                List.of(inputDatasetId),
                null,
                "REPLACE",
                null,
                null,
                null,
                null));

    CreatePipelineRequest request = new CreatePipelineRequest("AI Pipeline", "Description", steps);

    assertThatThrownBy(() -> pipelineService.createPipeline(request, testUserId))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessage("스텝 'ai_step': AI 분류 설정(aiConfig)이 필요합니다");
  }

  @Test
  void createPipeline_aiClassifyStep_missingPrompt_throwsException() {
    Map<String, Object> aiConfig =
        Map.of("outputColumns", List.of(Map.of("name", "sentiment", "type", "TEXT")));

    List<PipelineStepRequest> steps =
        List.of(
            new PipelineStepRequest(
                "ai_step",
                "AI step",
                "AI_CLASSIFY",
                null,
                outputDatasetId,
                List.of(inputDatasetId),
                null,
                "REPLACE",
                null,
                aiConfig,
                null,
                null));

    CreatePipelineRequest request = new CreatePipelineRequest("AI Pipeline", "Description", steps);

    assertThatThrownBy(() -> pipelineService.createPipeline(request, testUserId))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessage("스텝 'ai_step': 프롬프트를 입력하세요");
  }

  @Test
  void createPipeline_aiClassifyStep_missingOutputColumns_throwsException() {
    Map<String, Object> aiConfig = Map.of("prompt", "Classify the sentiment");

    List<PipelineStepRequest> steps =
        List.of(
            new PipelineStepRequest(
                "ai_step",
                "AI step",
                "AI_CLASSIFY",
                null,
                outputDatasetId,
                List.of(inputDatasetId),
                null,
                "REPLACE",
                null,
                aiConfig,
                null,
                null));

    CreatePipelineRequest request = new CreatePipelineRequest("AI Pipeline", "Description", steps);

    assertThatThrownBy(() -> pipelineService.createPipeline(request, testUserId))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessage("스텝 'ai_step': 출력 컬럼을 최소 1개 정의하세요");
  }

  @Test
  void createPipeline_aiClassifyStep_invalidOutputColumnType_throwsException() {
    Map<String, Object> aiConfig =
        Map.of(
            "prompt",
            "Classify the sentiment",
            "outputColumns",
            List.of(Map.of("name", "sentiment", "type", "INVALID_TYPE")));

    List<PipelineStepRequest> steps =
        List.of(
            new PipelineStepRequest(
                "ai_step",
                "AI step",
                "AI_CLASSIFY",
                null,
                outputDatasetId,
                List.of(inputDatasetId),
                null,
                "REPLACE",
                null,
                aiConfig,
                null,
                null));

    CreatePipelineRequest request = new CreatePipelineRequest("AI Pipeline", "Description", steps);

    assertThatThrownBy(() -> pipelineService.createPipeline(request, testUserId))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("스텝 'ai_step': 출력 컬럼 타입은 다음 중 하나여야 합니다");
  }

  @Test
  void createPipeline_aiClassifyStep_invalidBatchSize_throwsException() {
    Map<String, Object> aiConfig =
        Map.of(
            "prompt",
            "Classify the sentiment",
            "outputColumns",
            List.of(Map.of("name", "sentiment", "type", "TEXT")),
            "batchSize",
            200); // out of range

    List<PipelineStepRequest> steps =
        List.of(
            new PipelineStepRequest(
                "ai_step",
                "AI step",
                "AI_CLASSIFY",
                null,
                outputDatasetId,
                List.of(inputDatasetId),
                null,
                "REPLACE",
                null,
                aiConfig,
                null,
                null));

    CreatePipelineRequest request = new CreatePipelineRequest("AI Pipeline", "Description", steps);

    assertThatThrownBy(() -> pipelineService.createPipeline(request, testUserId))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessage("스텝 'ai_step': 배치 크기는 1~100 사이여야 합니다");
  }

  @Test
  void createPipeline_aiClassifyStep_invalidOnError_throwsException() {
    Map<String, Object> aiConfig =
        Map.of(
            "prompt", "Classify the sentiment",
            "outputColumns", List.of(Map.of("name", "sentiment", "type", "TEXT")),
            "onError", "INVALID_VALUE");

    List<PipelineStepRequest> steps =
        List.of(
            new PipelineStepRequest(
                "ai_step",
                "AI step",
                "AI_CLASSIFY",
                null,
                outputDatasetId,
                List.of(inputDatasetId),
                null,
                "REPLACE",
                null,
                aiConfig,
                null,
                null));

    CreatePipelineRequest request = new CreatePipelineRequest("AI Pipeline", "Description", steps);

    assertThatThrownBy(() -> pipelineService.createPipeline(request, testUserId))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("스텝 'ai_step': 오류 처리 방식은 다음 중 하나여야 합니다");
  }

  /**
   * 회귀 테스트 (#188): execution이 요청한 pipelineId에 속하지 않으면 PipelineNotFoundException(404) 으로 거부해야 한다 —
   * 그렇지 않으면 다른 파이프라인 실행 상세가 노출된다.
   */
  @Test
  void getExecutionById_otherPipelinesExecution_throwsNotFound() {
    // Given: 두 개의 파이프라인 + 첫 번째 파이프라인에서만 실행 생성
    PipelineDetailResponse pipelineA =
        pipelineService.createPipeline(
            new CreatePipelineRequest("Pipeline A", "desc", PipelineTestSteps.oneStep()),
            testUserId);
    PipelineDetailResponse pipelineB =
        pipelineService.createPipeline(
            new CreatePipelineRequest("Pipeline B", "desc", PipelineTestSteps.oneStep()),
            testUserId);

    PipelineExecutionResponse executionOfA =
        pipelineService.executePipeline(pipelineA.id(), testUserId);

    // When/Then: pipelineB 컨텍스트로 executionOfA 조회 시 404
    assertThatThrownBy(() -> pipelineService.getExecutionById(pipelineB.id(), executionOfA.id()))
        .isInstanceOf(PipelineNotFoundException.class)
        .hasMessage("실행 기록을 찾을 수 없습니다. 이미 삭제되었을 수 있습니다.");

    // Sanity: 정상 컨텍스트(pipelineA)에서는 정상 조회되어야 함
    ExecutionDetailResponse detail =
        pipelineService.getExecutionById(pipelineA.id(), executionOfA.id());
    assertThat(detail.id()).isEqualTo(executionOfA.id());
    assertThat(detail.pipelineId()).isEqualTo(pipelineA.id());
  }

  /** 회귀 테스트 (#188): 존재하지 않는 execution도 동일하게 PipelineNotFoundException으로 통일. */
  @Test
  void getExecutionById_nonexistentExecution_throwsNotFound() {
    PipelineDetailResponse pipeline =
        pipelineService.createPipeline(
            new CreatePipelineRequest("Pipeline X", "desc", PipelineTestSteps.oneStep()),
            testUserId);

    assertThatThrownBy(() -> pipelineService.getExecutionById(pipeline.id(), 999_999_999L))
        .isInstanceOf(PipelineNotFoundException.class)
        .hasMessage("실행 기록을 찾을 수 없습니다. 이미 삭제되었을 수 있습니다.");
  }

  // --- 증분 처리({{last_run_at}}) 저장 시점 검증 + 책갈피 이월 (Task 6) ---

  /** 증분 SELECT SQL. 저장 시점 SQL 가드(AST 파싱)를 통과해야 한다 — 플레이스홀더는 리터럴로 치환돼 검증된다. */
  private static final String INCREMENTAL_SQL =
      "SELECT code, name FROM data.src_table WHERE _updated_at >= {{last_run_at}}";

  @Test
  void createPipeline_incrementalWithReplace_isRejected() {
    List<PipelineStepRequest> steps =
        List.of(
            new PipelineStepRequest(
                "step1",
                "incremental + replace",
                "SQL",
                INCREMENTAL_SQL,
                pkOutputDatasetId,
                null,
                null,
                "REPLACE"));

    CreatePipelineRequest request =
        new CreatePipelineRequest("Incremental Replace Pipeline", "test", steps);

    // REPLACE 는 매 실행 출력을 비우므로 증분과 합치면 출력에 변경분만 남는다 — MERGE 를 안내해야 한다.
    assertThatThrownBy(() -> pipelineService.createPipeline(request, testUserId))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("MERGE");
  }

  // --- REPLACE 출력을 SQL 이 스스로 읽거나 고침(WD-426) ---

  /** 출력 지정 하나짜리 SQL 스텝으로 파이프라인을 만든다(이름은 테스트마다 달리). */
  private PipelineDetailResponse createSingleSqlStep(
      String pipelineName, String sql, Long output, String loadStrategy) {
    return pipelineService.createPipeline(
        new CreatePipelineRequest(
            pipelineName,
            "WD-426",
            List.of(
                new PipelineStepRequest(
                    "self", null, "SQL", sql, output, null, null, loadStrategy))),
        testUserId);
  }

  /**
   * 이슈 재현 경로가 이제 저장된다 — PG SELECT + REPLACE 가 출력 자신을 읽으면 러너가 비우기를 본 문장 안으로 옮겨 비우기 전 데이터를 읽는다(실행 결과는
   * PipelineIncrementalIntegrationTest 가 확인한다). PK 출력(기본 적재 방식 = REPLACE)도 같다.
   */
  @Test
  void createPipeline_replaceSelectReadingItsOwnOutput_isSaved() {
    assertThat(
            createSingleSqlStep(
                    "WD426 self select",
                    "SELECT col1 || 'x' AS col1 FROM data.output_dataset",
                    outputDatasetId,
                    "REPLACE")
                .steps())
        .hasSize(1);
    assertThat(
            createSingleSqlStep(
                    "WD426 self select pk",
                    "SELECT code, name || 'x' AS name FROM data.pk_output_dataset",
                    pkOutputDatasetId,
                    null)
                .steps())
        .hasSize(1);
  }

  /** 출력을 직접 UPDATE 하는 DML — 적재 방식을 비우면 기본값 REPLACE 라 비운 테이블을 고쳐 0행이 된다(이슈 댓글 재현). 대안을 안내한다. */
  @Test
  void createPipeline_defaultReplaceUpdatingItsOwnOutput_isRejected() {
    assertThatThrownBy(
            () ->
                createSingleSqlStep(
                    "WD426 self update",
                    "UPDATE data.output_dataset SET col1 = 'U' WHERE col1 = 'a'",
                    outputDatasetId,
                    null))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("교체(REPLACE) 스텝의 INSERT·UPDATE·DELETE 문은 출력 데이터셋 자신을 읽거나 고칠 수 없습니다")
        .hasMessageContaining("SELECT 문으로 바꾸세요")
        .hasMessageEndingWith(": self");
  }

  /** 출력을 DELETE 로 고치는 REPLACE DML 도 비운 테이블을 고친다. */
  @Test
  void createPipeline_replaceDeletingFromItsOwnOutput_isRejected() {
    assertThatThrownBy(
            () ->
                createSingleSqlStep(
                    "WD426 self delete",
                    "DELETE FROM data.output_dataset WHERE col1 = 'a'",
                    outputDatasetId,
                    "REPLACE"))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("교체(REPLACE) 스텝의 INSERT·UPDATE·DELETE 문은");
  }

  /** INSERT … SELECT … FROM 출력 자신도 비운 테이블을 읽는다 — 사용자 DML 은 고쳐 쓸 수 없어 거부한다(SELECT 문으로 바꾸면 저장된다). */
  @Test
  void createPipeline_replaceInsertSelectFromItsOwnOutput_isRejected() {
    assertThatThrownBy(
            () ->
                createSingleSqlStep(
                    "WD426 self insert",
                    "INSERT INTO data.output_dataset (col1) SELECT col1 FROM data.output_dataset",
                    outputDatasetId,
                    "REPLACE"))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("교체(REPLACE) 스텝의 INSERT·UPDATE·DELETE 문은");
  }

  /**
   * CTE 안에 숨긴 UPDATE 로 출력을 고치는 문장 — 데이터 변경 CTE 는 검증기(JSqlParser 5.0)가 파싱하지 못해 자기 출력 판정 전에 검증에서 거부된다
   * (400). 파서가 이 구문을 파싱하기 시작하면 SqlValidatorReferencedTablesTest 가 먼저 깨져 쓰기 대상 수집을 넓히라고 알린다.
   */
  @Test
  void createPipeline_replaceUpdatingItsOwnOutputInsideCte_isRejected() {
    assertThatThrownBy(
            () ->
                createSingleSqlStep(
                    "WD426 self cte update",
                    "WITH x AS (UPDATE data.output_dataset SET col1 = 'U' RETURNING col1)"
                        + " SELECT col1 FROM x",
                    outputDatasetId,
                    "REPLACE"))
        .isInstanceOf(UnsafeSqlException.class);
  }

  /**
   * 이 규칙 전에 저장된(레거시) 자기 출력 UPDATE REPLACE 스텝이 그대로 남은 파이프라인도 다른 스텝만 고친 저장은 된다 — 판정은 새 스텝이거나 SQL·출력
   * 방식·출력이 바뀐 스텝만 본다(그대로 남은 스텝은 실행 시점 판정이 실패시킨다). 그 스텝의 SQL 을 고치면 다시 판정해 거부한다.
   */
  @Test
  void updatePipeline_unchangedLegacySelfUpdatingReplaceStep_doesNotBlockEditingAnotherStep() {
    assertLegacySelfUpdatingStepDoesNotBlockOtherEdits("WD426 legacy", "REPLACE");
  }

  /**
   * 저장값이 레거시 소문자 {@code "replace"} 여도 같다 — 출력 방식은 러너와 같은 해석(대소문자 무시)으로 비교하므로, 화면이 대문자 {@code
   * "REPLACE"} 로 되돌려 보내도 "바뀐 스텝"으로 보지 않는다.
   */
  @Test
  void
      updatePipeline_unchangedLegacyStepWithLowercaseStoredReplace_doesNotBlockEditingAnotherStep() {
    assertLegacySelfUpdatingStepDoesNotBlockOtherEdits("WD426 legacy lower", "replace");
  }

  /**
   * 자기 출력 UPDATE 레거시 스텝(출력 방식 저장값 {@code storedStrategy})을 DB 에 직접 만들고, 그 스텝을 그대로 되돌려 보낸 채 다른 스텝만
   * 고친 저장은 통과하고 그 스텝의 SQL 을 고친 저장은 거부되는지 본다. 요청의 출력 방식은 화면처럼 대문자 {@code "REPLACE"} 다.
   */
  private void assertLegacySelfUpdatingStepDoesNotBlockOtherEdits(
      String pipelineName, String storedStrategy) {
    PipelineDetailResponse created =
        pipelineService.createPipeline(
            new CreatePipelineRequest(
                pipelineName,
                "WD-426",
                List.of(
                    new PipelineStepRequest(
                        "legacy",
                        null,
                        "SQL",
                        "INSERT INTO data.output_dataset (col1) SELECT col1 FROM data.input_dataset",
                        outputDatasetId,
                        null,
                        null,
                        "REPLACE"),
                    new PipelineStepRequest(
                        "other",
                        null,
                        "SQL",
                        "SELECT col1 FROM data.input_dataset",
                        null,
                        null,
                        null,
                        "REPLACE"))),
            testUserId);
    // 규칙 전에 저장된 행을 흉내 낸다 — 저장 검증을 거치지 않고 자기 출력 UPDATE(와 저장값 그대로의 출력 방식)로 바꿔 둔다.
    String legacySql = "UPDATE data.output_dataset SET col1 = 'U' WHERE col1 = 'a'";
    dsl.update(PIPELINE_STEP)
        .set(PIPELINE_STEP.SCRIPT_CONTENT, legacySql)
        .set(PIPELINE_STEP.LOAD_STRATEGY, storedStrategy)
        .where(PIPELINE_STEP.PIPELINE_ID.eq(created.id()).and(PIPELINE_STEP.NAME.eq("legacy")))
        .execute();
    Long legacyId =
        created.steps().stream()
            .filter(s -> s.name().equals("legacy"))
            .findFirst()
            .orElseThrow()
            .id();
    Long otherId =
        created.steps().stream()
            .filter(s -> s.name().equals("other"))
            .findFirst()
            .orElseThrow()
            .id();
    java.util.function.Function<String, PipelineStepRequest> legacyWith =
        sql ->
            new PipelineStepRequest(
                "legacy",
                null,
                "SQL",
                sql,
                outputDatasetId,
                List.of(),
                List.of(),
                "REPLACE",
                null,
                null,
                null,
                null,
                legacyId);
    PipelineStepRequest otherEdited =
        new PipelineStepRequest(
            "other",
            null,
            "SQL",
            "SELECT col1 || 'x' AS col1 FROM data.input_dataset",
            null,
            List.of(),
            List.of(),
            "REPLACE",
            null,
            null,
            null,
            null,
            otherId);

    pipelineService.updatePipeline(
        created.id(),
        new UpdatePipelineRequest(
            pipelineName, "WD-426", true, List.of(legacyWith.apply(legacySql), otherEdited)),
        testUserId);

    assertThat(
            dsl.select(PIPELINE_STEP.SCRIPT_CONTENT)
                .from(PIPELINE_STEP)
                .where(PIPELINE_STEP.ID.eq(otherId))
                .fetchOne(PIPELINE_STEP.SCRIPT_CONTENT))
        .isEqualTo("SELECT col1 || 'x' AS col1 FROM data.input_dataset");
    assertThatThrownBy(
            () ->
                pipelineService.updatePipeline(
                    created.id(),
                    new UpdatePipelineRequest(
                        pipelineName,
                        "WD-426",
                        true,
                        List.of(
                            legacyWith.apply(
                                "UPDATE data.output_dataset SET col1 = 'V' WHERE col1 = 'a'"),
                            otherEdited)),
                    testUserId))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("교체(REPLACE) 스텝의 INSERT·UPDATE·DELETE 문은")
        .hasMessageEndingWith(": legacy");
  }

  /** 막지 않는 것 — 비운 뒤 다른 테이블에서 출력으로 INSERT 하는 REPLACE 사용자 DML 은 정상 사용법이다. */
  @Test
  void createPipeline_replaceInsertIntoOutputFromAnotherTable_isSaved() {
    PipelineDetailResponse created =
        createSingleSqlStep(
            "WD426 insert other",
            "INSERT INTO data.output_dataset (col1) SELECT col1 FROM data.input_dataset",
            outputDatasetId,
            "REPLACE");
    assertThat(created.steps()).hasSize(1);
  }

  /** 막지 않는 것 — MERGE·APPEND 는 출력을 비우지 않으므로 자기 출력을 읽어도 기존 행이 남는다. 사용자 DML APPEND 도 같다. */
  @Test
  void createPipeline_mergeAndAppendReadingItsOwnOutput_areSaved() {
    assertThat(
            createSingleSqlStep(
                    "WD426 self merge",
                    "SELECT code, name || 'x' AS name FROM data.pk_output_dataset",
                    pkOutputDatasetId,
                    "MERGE")
                .steps())
        .hasSize(1);
    assertThat(
            createSingleSqlStep(
                    "WD426 self append",
                    "SELECT col1 FROM data.output_dataset",
                    outputDatasetId,
                    "APPEND")
                .steps())
        .hasSize(1);
    assertThat(
            createSingleSqlStep(
                    "WD426 self dml append",
                    "UPDATE data.output_dataset SET col1 = 'U' WHERE col1 = 'a'",
                    outputDatasetId,
                    "APPEND")
                .steps())
        .hasSize(1);
  }

  @Test
  void createPipeline_incrementalWithAppend_isSaved() {
    List<PipelineStepRequest> steps =
        List.of(
            new PipelineStepRequest(
                "step1",
                "incremental + append",
                "SQL",
                INCREMENTAL_SQL,
                outputDatasetId,
                null,
                null,
                "APPEND"));

    // 플레이스홀더가 SQL 가드 파싱을 깨지 않아야 한다(치환 없이 파싱하면 항상 저장 불가).
    assertThatCode(
            () ->
                pipelineService.createPipeline(
                    new CreatePipelineRequest("Incremental Append Pipeline", "test", steps),
                    testUserId))
        .doesNotThrowAnyException();
  }

  @Test
  void createPipeline_incrementalWithMerge_isSaved() {
    List<PipelineStepRequest> steps =
        List.of(
            new PipelineStepRequest(
                "step1",
                "incremental + merge",
                "SQL",
                INCREMENTAL_SQL,
                pkOutputDatasetId,
                null,
                null,
                "MERGE"));

    assertThatCode(
            () ->
                pipelineService.createPipeline(
                    new CreatePipelineRequest("Incremental Merge Pipeline", "test", steps),
                    testUserId))
        .doesNotThrowAnyException();
  }

  /**
   * 재저장 이월 — {@code updatePipeline} 은 같은 스텝을 제자리 갱신하므로(WD-108) 스텝 id 와 책갈피가 그대로 남아야 한다. 남지 않으면
   * 파이프라인을 저장할 때마다 전체를 다시 읽는다.
   */
  @Test
  void updatePipeline_sameNameSameOutput_carriesCursorOver() {
    java.time.OffsetDateTime bookmark =
        java.time.OffsetDateTime.parse("2026-09-19T01:02:03.123456Z");

    PipelineDetailResponse created =
        pipelineService.createPipeline(
            new CreatePipelineRequest(
                "Cursor Carry Pipeline",
                "test",
                List.of(
                    new PipelineStepRequest(
                        "stepA",
                        "a",
                        "SQL",
                        INCREMENTAL_SQL,
                        pkOutputDatasetId,
                        null,
                        null,
                        "MERGE"))),
            testUserId);

    Long oldStepId =
        stepRepository.findStepIdByPipelineAndName(created.id(), "stepA").orElseThrow();
    stepRepository.advanceCursor(oldStepId, bookmark, true, pkOutputDatasetId);
    stepRepository.setFullRebuildPending(oldStepId, true);

    pipelineService.updatePipeline(
        created.id(),
        new UpdatePipelineRequest(
            "Cursor Carry Pipeline",
            "test",
            null,
            List.of(
                new PipelineStepRequest(
                    "stepA",
                    "a-edited",
                    "SQL",
                    INCREMENTAL_SQL,
                    pkOutputDatasetId,
                    null,
                    null,
                    "MERGE"))),
        testUserId);

    Long newStepId =
        stepRepository.findStepIdByPipelineAndName(created.id(), "stepA").orElseThrow();
    assertThat(newStepId).as("같은 스텝은 제자리 갱신되므로 id 가 유지된다(WD-108)").isEqualTo(oldStepId);

    StepCursor cursor = stepRepository.findCursor(newStepId).orElseThrow();
    assertThat(cursor.lastRunAt()).isEqualTo(bookmark);
    assertThat(cursor.fullRebuildPending()).isTrue();
  }

  /** 출력 데이터셋이 바뀌면 이월하지 않는다 — 새 출력은 과거 실행분을 받은 적이 없으므로, 책갈피만 이어받으면 그 구간이 영원히 비게 된다(조용한 데이터 누락). */
  @Test
  void updatePipeline_differentOutputDataset_resetsCursor() {
    java.time.OffsetDateTime bookmark = java.time.OffsetDateTime.parse("2026-09-19T01:02:03Z");

    PipelineDetailResponse created =
        pipelineService.createPipeline(
            new CreatePipelineRequest(
                "Cursor Reset Pipeline",
                "test",
                List.of(
                    new PipelineStepRequest(
                        "stepA",
                        "a",
                        "SQL",
                        INCREMENTAL_SQL,
                        pkOutputDatasetId,
                        null,
                        null,
                        "MERGE"))),
            testUserId);

    Long oldStepId =
        stepRepository.findStepIdByPipelineAndName(created.id(), "stepA").orElseThrow();
    stepRepository.advanceCursor(oldStepId, bookmark, true, pkOutputDatasetId);
    stepRepository.setFullRebuildPending(oldStepId, true);

    // 같은 이름, 다른 출력 데이터셋(PK 없음 → APPEND 로 바꾼다).
    pipelineService.updatePipeline(
        created.id(),
        new UpdatePipelineRequest(
            "Cursor Reset Pipeline",
            "test",
            null,
            List.of(
                new PipelineStepRequest(
                    "stepA",
                    "a-moved",
                    "SQL",
                    INCREMENTAL_SQL,
                    outputDatasetId,
                    null,
                    null,
                    "APPEND"))),
        testUserId);

    Long newStepId =
        stepRepository.findStepIdByPipelineAndName(created.id(), "stepA").orElseThrow();
    StepCursor cursor = stepRepository.findCursor(newStepId).orElseThrow();
    assertThat(cursor.lastRunAt()).as("출력이 바뀌면 책갈피를 이월하지 않는다").isNull();
    assertThat(cursor.fullRebuildPending()).isFalse();
  }

  /**
   * #734 — 재생성 예약은 "{{last_run_at}} 을 쓰는 SQL 스텝"에만 존재할 수 있다(예약 API 와 실행기의 불변식). 예약된 증분 스텝을 비증분 SQL
   * 로 바꿔 저장하면 예약은 이월되지 않아야 한다. 이월되면 화면에 안 보이고 취소도 못 하는 예약이 남았다가, 나중에 {{last_run_at}} 을 다시 넣는 순간 확인
   * 없이 출력 전체가 지워진다. 책갈피(lastRunAt) 이월은 이 수정의 범위가 아니므로 기존대로 유지됨을 함께 고정한다.
   */
  @Test
  void updatePipeline_incrementalToNonIncremental_dropsFullRebuildReservation() {
    java.time.OffsetDateTime bookmark = java.time.OffsetDateTime.parse("2026-09-19T01:02:03Z");

    PipelineDetailResponse created =
        pipelineService.createPipeline(
            new CreatePipelineRequest(
                "Rebuild Drop Pipeline",
                "test",
                List.of(
                    new PipelineStepRequest(
                        "stepA",
                        "a",
                        "SQL",
                        INCREMENTAL_SQL,
                        pkOutputDatasetId,
                        null,
                        null,
                        "MERGE"))),
            testUserId);

    Long oldStepId =
        stepRepository.findStepIdByPipelineAndName(created.id(), "stepA").orElseThrow();
    stepRepository.advanceCursor(oldStepId, bookmark, true, pkOutputDatasetId);
    pipelineService.setFullRebuildPending(created.id(), oldStepId, true);

    // {{last_run_at}} 을 뺀 SQL 로 저장 — 실행기가 더 이상 증분 경로를 타지 않는 스텝이 된다.
    pipelineService.updatePipeline(
        created.id(),
        new UpdatePipelineRequest(
            "Rebuild Drop Pipeline",
            "test",
            null,
            List.of(
                new PipelineStepRequest(
                    "stepA",
                    "a",
                    "SQL",
                    "SELECT code, name FROM data.src_table WHERE 1=0",
                    pkOutputDatasetId,
                    null,
                    null,
                    "MERGE"))),
        testUserId);

    Long nonIncStepId =
        stepRepository.findStepIdByPipelineAndName(created.id(), "stepA").orElseThrow();
    StepCursor afterNonInc = stepRepository.findCursor(nonIncStepId).orElseThrow();
    assertThat(afterNonInc.fullRebuildPending()).as("비증분 스텝에는 재생성 예약이 이월되지 않는다").isFalse();
    assertThat(afterNonInc.lastRunAt()).as("책갈피 이월은 기존대로 유지(범위 밖)").isEqualTo(bookmark);

    // 다시 증분 SQL 로 되돌려도 옛 예약이 되살아나지 않아야 한다(확인 없는 출력 삭제 방지).
    pipelineService.updatePipeline(
        created.id(),
        new UpdatePipelineRequest(
            "Rebuild Drop Pipeline",
            "test",
            null,
            List.of(
                new PipelineStepRequest(
                    "stepA", "a", "SQL", INCREMENTAL_SQL, pkOutputDatasetId, null, null, "MERGE"))),
        testUserId);

    Long reIncStepId =
        stepRepository.findStepIdByPipelineAndName(created.id(), "stepA").orElseThrow();
    assertThat(stepRepository.findCursor(reIncStepId).orElseThrow().fullRebuildPending())
        .as("증분으로 되돌려도 옛 예약이 되살아나지 않는다")
        .isFalse();
  }

  /**
   * 출력이 null(임시 데이터셋 자동 생성)이고 러너 TEMP 도 아직 없는 스텝은 이월하지 않는다 — {@code null == null} 을 "같은 출력"으로 보면 안
   * 된다(출력이 한 번도 정해진 적 없는데 책갈피만 남으면 첫 TEMP 가 이전 구간 없이 만들어진다). 러너 TEMP 가 있는 경우는 {@link
   * #updatePipeline_nullOutputDataset_keepsCursorWithSameRunnerTemp}.
   */
  @Test
  void updatePipeline_nullOutputDataset_doesNotCarryCursorOver() {
    java.time.OffsetDateTime bookmark = java.time.OffsetDateTime.parse("2026-09-19T01:02:03Z");

    PipelineDetailResponse created =
        pipelineService.createPipeline(
            new CreatePipelineRequest(
                "Cursor Null Output Pipeline",
                "test",
                List.of(
                    new PipelineStepRequest(
                        "stepA", "a", "SQL", INCREMENTAL_SQL, null, null, null, "APPEND"))),
            testUserId);

    Long oldStepId =
        stepRepository.findStepIdByPipelineAndName(created.id(), "stepA").orElseThrow();
    stepRepository.advanceCursor(
        oldStepId, bookmark, true, null); // 출력 미지정 + 러너 TEMP 없음 — 해석된 출력이 null

    pipelineService.updatePipeline(
        created.id(),
        new UpdatePipelineRequest(
            "Cursor Null Output Pipeline",
            "test",
            null,
            List.of(
                new PipelineStepRequest(
                    "stepA", "a-edited", "SQL", INCREMENTAL_SQL, null, null, null, "APPEND"))),
        testUserId);

    Long newStepId =
        stepRepository.findStepIdByPipelineAndName(created.id(), "stepA").orElseThrow();
    StepCursor cursor = stepRepository.findCursor(newStepId).orElseThrow();
    assertThat(cursor.lastRunAt()).as("출력이 null 이면 이월하지 않는다").isNull();
    assertThat(cursor.fullRebuildPending()).isFalse();
  }

  /**
   * 출력 미지정 스텝이라도 러너 TEMP 가 있으면 책갈피를 이어받는다(WD-108). 제자리 갱신으로 스텝 id 가 유지되므로 TEMP({@code
   * source_pipeline_step_id} = 스텝 id)도 그대로 이어지고, 다음 실행은 같은 TEMP 에 변경분만 더한다. 여기서 책갈피를 버리면 전체를 다시 읽어
   * APPEND 가 같은 행을 한 번 더 쌓는다.
   */
  @Test
  void updatePipeline_nullOutputDataset_keepsCursorWithSameRunnerTemp() {
    java.time.OffsetDateTime bookmark = java.time.OffsetDateTime.parse("2026-09-19T01:02:03Z");

    PipelineDetailResponse created =
        pipelineService.createPipeline(
            new CreatePipelineRequest(
                "Cursor Temp Pipeline",
                "test",
                List.of(
                    new PipelineStepRequest(
                        "stepA", "a", "SQL", INCREMENTAL_SQL, null, null, null, "APPEND"))),
            testUserId);
    Long stepId = stepRepository.findStepIdByPipelineAndName(created.id(), "stepA").orElseThrow();
    // 러너가 첫 실행에서 만든 TEMP 를 흉내 낸다 — 바인딩(source_pipeline_step_id)만 의미가 있다.
    dsl.update(DATASET)
        .set(DATASET.SOURCE_PIPELINE_STEP_ID, stepId)
        .where(DATASET.ID.eq(outputDatasetId))
        .execute();
    stepRepository.advanceCursor(stepId, bookmark, true, outputDatasetId); // 위에서 묶은 러너 TEMP

    pipelineService.updatePipeline(
        created.id(),
        new UpdatePipelineRequest(
            "Cursor Temp Pipeline",
            "test",
            null,
            List.of(
                new PipelineStepRequest(
                    "stepA", "a-edited", "SQL", INCREMENTAL_SQL, null, null, null, "APPEND"))),
        testUserId);

    assertThat(stepRepository.findStepIdByPipelineAndName(created.id(), "stepA").orElseThrow())
        .isEqualTo(stepId);
    assertThat(stepRepository.findCursor(stepId).orElseThrow().lastRunAt())
        .as("같은 러너 TEMP 에 이어 쌓이므로 책갈피를 유지한다")
        .isEqualTo(bookmark);
  }

  // --- WD-108: 파이프라인 정의를 고쳐 저장해도 과거 실행 기록이 남는다 ---

  @Autowired
  private com.smartfirehub.pipeline.repository.PipelineExecutionRepository executionRepository;

  /** 테스트용 SQL 스텝(출력 = outputDatasetId, REPLACE). */
  private PipelineStepRequest sqlStep(String name, String script, List<String> dependsOn) {
    return new PipelineStepRequest(name, null, "SQL", script, outputDatasetId, null, dependsOn);
  }

  /** 같은 정의에 기존 스텝 id 를 실어 보낸다(웹 편집기가 하는 방식). */
  private static PipelineStepRequest withId(PipelineStepRequest r, Long id) {
    return new PipelineStepRequest(
        r.name(),
        r.description(),
        r.scriptType(),
        r.scriptContent(),
        r.outputDatasetId(),
        r.inputDatasetIds(),
        r.dependsOnStepNames(),
        r.loadStrategy(),
        r.apiConfig(),
        r.aiConfig(),
        r.pythonConfig(),
        r.apiConnectionId(),
        id);
  }

  private Map<String, Long> stepIdsByName(Long pipelineId) {
    Map<String, Long> m = new java.util.HashMap<>();
    for (PipelineStepResponse st : stepRepository.findByPipelineId(pipelineId)) {
      m.put(st.name(), st.id());
    }
    return m;
  }

  /** 실행 레코드를 만들고(비동기 러너는 테스트 트랜잭션이 커밋되지 않아 돌지 않는다) 스텝별 결과를 직접 기록한다. */
  private Long runWithResults(Long pipelineId, Map<String, Object[]> resultsByStepName) {
    Long execId = pipelineService.executePipeline(pipelineId, testUserId).id();
    Map<Long, String> nameById = new java.util.HashMap<>();
    stepIdsByName(pipelineId).forEach((n, sid) -> nameById.put(sid, n));
    java.time.LocalDateTime t = java.time.LocalDateTime.of(2026, 10, 1, 0, 0);
    for (StepExecutionResponse se : executionRepository.findStepExecutionsByExecutionId(execId)) {
      Object[] r = resultsByStepName.get(nameById.get(se.stepId()));
      if (r != null) {
        executionRepository.updateStepExecution(
            se.id(), (String) r[0], (Integer) r[1], null, (String) r[2], t, t.plusSeconds(5));
      }
    }
    return execId;
  }

  /** 인증 사용자로 실행 상세를 읽는다 — 원문 오류 노출 판정(WD-27)이 조회자를 본다. 실행 주체 본인이라 원문이 보여야 한다. */
  private ExecutionDetailResponse executionDetailAsRunner(Long pipelineId, Long execId) {
    SecurityContextHolder.getContext()
        .setAuthentication(new UsernamePasswordAuthenticationToken(testUserId, null, List.of()));
    try {
      return pipelineService.getExecutionById(pipelineId, execId);
    } finally {
      SecurityContextHolder.clearContext();
    }
  }

  /**
   * (a) 사용자 현상 그대로: 실패한 실행을 보고 설명만 바꿔 저장해도(스텝은 그대로 다시 보냄, id 없이 — 이름으로 식별하는 클라이언트) 그 실행의 스텝
   * 상태·오류·적재 행 수가 그대로 남는다. 예전에는 스텝이 삭제·재생성되며 CASCADE 로 기록이 통째로 지워졌다.
   */
  @Test
  void 설명만_바꿔_저장해도_과거_실행의_스텝_상태_오류_행수가_남는다() {
    PipelineDetailResponse created =
        pipelineService.createPipeline(
            new CreatePipelineRequest(
                "WD108 Desc Pipeline",
                "원래 설명",
                List.of(
                    sqlStep("추출", "SELECT * FROM data.src_table", null),
                    sqlStep("변환", "SELECT * FROM data.dst_table", List.of("추출")))),
            testUserId);
    Map<String, Long> idsBefore = stepIdsByName(created.id());
    Long execId =
        runWithResults(
            created.id(),
            Map.of(
                "추출", new Object[] {"COMPLETED", 42, null},
                "변환", new Object[] {"FAILED", null, "column \"x\" does not exist"}));

    pipelineService.updatePipeline(
        created.id(),
        new UpdatePipelineRequest(
            "WD108 Desc Pipeline",
            "설명만 바꿈",
            null,
            List.of(
                sqlStep("추출", "SELECT * FROM data.src_table", null),
                sqlStep("변환", "SELECT * FROM data.dst_table", List.of("추출")))),
        testUserId);

    assertThat(stepIdsByName(created.id())).as("같은 스텝은 id 가 유지된다").isEqualTo(idsBefore);
    ExecutionDetailResponse detail = executionDetailAsRunner(created.id(), execId);
    assertThat(detail.stepExecutions()).hasSize(2);
    StepExecutionResponse extract =
        detail.stepExecutions().stream()
            .filter(se -> se.stepName().equals("추출"))
            .findFirst()
            .orElseThrow();
    StepExecutionResponse transform =
        detail.stepExecutions().stream()
            .filter(se -> se.stepName().equals("변환"))
            .findFirst()
            .orElseThrow();
    assertThat(extract.stepId()).isEqualTo(idsBefore.get("추출"));
    assertThat(extract.status()).isEqualTo("COMPLETED");
    assertThat(extract.outputRows()).isEqualTo(42);
    assertThat(transform.stepId()).isEqualTo(idsBefore.get("변환"));
    assertThat(transform.status()).isEqualTo("FAILED");
    assertThat(transform.errorMessage()).isEqualTo("column \"x\" does not exist");
    assertThat(transform.errorMasked()).isFalse();
  }

  /**
   * (b) id 를 실어 보내면 이름·스크립트·순서·의존을 바꿔도 같은 스텝 id 가 유지되고 의존이 새 이름 체계로 정확히 다시 이어진다. 두 스텝의 이름을 맞바꾸는
   * 저장(변환↔적재)도 UNIQUE (pipeline_id, name) 에 걸리지 않아야 한다. 과거 실행 기록은 같은 stepId 로 이어지되 이름은 실행 당시 스냅샷이다.
   */
  @Test
  void id를_보내면_이름_스크립트_순서_의존을_바꿔도_같은_스텝_id가_유지되고_의존이_정확하다() {
    PipelineDetailResponse created =
        pipelineService.createPipeline(
            new CreatePipelineRequest(
                "WD108 Edit Pipeline",
                "test",
                List.of(
                    sqlStep("추출", "SELECT * FROM data.src_table", null),
                    sqlStep("변환", "SELECT * FROM data.src_table", List.of("추출")),
                    sqlStep("적재", "SELECT * FROM data.dst_table", List.of("추출")))),
            testUserId);
    Map<String, Long> ids = stepIdsByName(created.id());
    Long execId =
        runWithResults(
            created.id(),
            Map.of(
                "추출", new Object[] {"COMPLETED", 1, null},
                "변환", new Object[] {"COMPLETED", 2, null},
                "적재", new Object[] {"FAILED", null, "boom"}));

    // 순서 뒤집기 + 추출→추출v2 이름 변경 + 변환↔적재 이름 맞바꾸기 + 스크립트 변경 + 의존 재배선.
    pipelineService.updatePipeline(
        created.id(),
        new UpdatePipelineRequest(
            "WD108 Edit Pipeline",
            "test",
            null,
            List.of(
                withId(
                    sqlStep("변환", "SELECT code FROM data.dst_table", List.of("추출v2")),
                    ids.get("적재")),
                withId(
                    sqlStep("적재", "SELECT code FROM data.src_table", List.of("변환")), ids.get("변환")),
                withId(sqlStep("추출v2", "SELECT * FROM data.src_table", null), ids.get("추출")))),
        testUserId);

    List<PipelineStepResponse> after = stepRepository.findByPipelineId(created.id());
    assertThat(after).extracting(PipelineStepResponse::name).containsExactly("변환", "적재", "추출v2");
    Map<String, PipelineStepResponse> byName = new java.util.HashMap<>();
    after.forEach(st -> byName.put(st.name(), st));
    assertThat(byName.get("추출v2").id()).isEqualTo(ids.get("추출"));
    assertThat(byName.get("변환").id()).isEqualTo(ids.get("적재"));
    assertThat(byName.get("적재").id()).isEqualTo(ids.get("변환"));
    assertThat(byName.get("변환").scriptContent()).isEqualTo("SELECT code FROM data.dst_table");
    assertThat(byName.get("변환").dependsOnStepNames()).containsExactly("추출v2");
    assertThat(byName.get("적재").dependsOnStepNames()).containsExactly("변환");
    assertThat(byName.get("추출v2").dependsOnStepNames()).isEmpty();
    // 의존 행이 남은 것이 정확히 2개뿐인지(옛 엣지 잔재 없음)
    Long depCount =
        dsl.selectCount()
            .from(PIPELINE_STEP_DEPENDENCY)
            .where(PIPELINE_STEP_DEPENDENCY.STEP_ID.in(ids.values()))
            .fetchOne(0, Long.class);
    assertThat(depCount).isEqualTo(2L);

    // 과거 실행: 같은 stepId 로 이어지고, 이름은 실행 당시 스냅샷.
    List<StepExecutionResponse> history =
        executionRepository.findStepExecutionsByExecutionId(execId);
    assertThat(history)
        .extracting(
            StepExecutionResponse::stepId,
            StepExecutionResponse::stepName,
            StepExecutionResponse::status)
        .containsExactlyInAnyOrder(
            org.assertj.core.groups.Tuple.tuple(ids.get("추출"), "추출", "COMPLETED"),
            org.assertj.core.groups.Tuple.tuple(ids.get("변환"), "변환", "COMPLETED"),
            org.assertj.core.groups.Tuple.tuple(ids.get("적재"), "적재", "FAILED"));
  }

  /**
   * (c) 요청에서 빠진 스텝만 지워지고, 그 스텝의 과거 실행 기록은 step_id NULL + 실행 당시 이름으로 남아 실행 상세 응답에 나온다. 남은 스텝은 id 를
   * 유지한다.
   */
  @Test
  void 스텝을_지우면_과거_기록은_stepId_NULL과_이름으로_남고_실행_상세에_나온다() {
    PipelineDetailResponse created =
        pipelineService.createPipeline(
            new CreatePipelineRequest(
                "WD108 Delete Pipeline",
                "test",
                List.of(
                    sqlStep("남김", "SELECT * FROM data.src_table", null),
                    sqlStep("지움", "SELECT * FROM data.dst_table", List.of("남김")))),
            testUserId);
    Map<String, Long> ids = stepIdsByName(created.id());
    Long execId =
        runWithResults(
            created.id(),
            Map.of(
                "남김", new Object[] {"COMPLETED", 3, null},
                "지움", new Object[] {"FAILED", 0, "지워질 스텝의 오류"}));

    pipelineService.updatePipeline(
        created.id(),
        new UpdatePipelineRequest(
            "WD108 Delete Pipeline",
            "test",
            null,
            List.of(withId(sqlStep("남김", "SELECT * FROM data.src_table", null), ids.get("남김")))),
        testUserId);

    assertThat(stepIdsByName(created.id()))
        .containsOnlyKeys("남김")
        .containsEntry("남김", ids.get("남김"));
    Long stepRowsForDeleted =
        dsl.selectCount()
            .from(PIPELINE_STEP)
            .where(PIPELINE_STEP.ID.eq(ids.get("지움")))
            .fetchOne(0, Long.class);
    assertThat(stepRowsForDeleted).isZero();

    var raw =
        dsl.select(PIPELINE_STEP_EXECUTION.STEP_ID, PIPELINE_STEP_EXECUTION.STEP_NAME)
            .from(PIPELINE_STEP_EXECUTION)
            .where(PIPELINE_STEP_EXECUTION.EXECUTION_ID.eq(execId))
            .and(PIPELINE_STEP_EXECUTION.STEP_NAME.eq("지움"))
            .fetchOne();
    assertThat(raw).as("지운 스텝의 실행 행이 남아 있어야 한다").isNotNull();
    assertThat(raw.value1()).isNull();

    ExecutionDetailResponse detail = executionDetailAsRunner(created.id(), execId);
    assertThat(detail.stepExecutions()).hasSize(2);
    StepExecutionResponse deleted =
        detail.stepExecutions().stream()
            .filter(se -> se.stepId() == null)
            .findFirst()
            .orElseThrow();
    assertThat(deleted.stepName()).isEqualTo("지움");
    assertThat(deleted.status()).isEqualTo("FAILED");
    assertThat(deleted.outputRows()).isZero();
    // 지운 스텝은 판정 근거(현재 정의)가 없으므로 실행 주체 본인·관리자에게만 원문이 보인다(WD-27 fail-closed) — 여기 조회자는 실행 주체다.
    assertThat(deleted.errorMessage()).isEqualTo("지워질 스텝의 오류");
    assertThat(deleted.errorMasked()).isFalse();
  }

  /** (d) 새 스텝은 새 id 로 추가되고 기존 스텝 id 는 유지된다. 그 이전 실행에는 새 스텝 기록이 없다(웹: 「이 스텝은 실행되지 않았습니다」). */
  @Test
  void 스텝을_추가하면_새_id로_만들어지고_기존_스텝_id와_과거_기록은_유지된다() {
    PipelineDetailResponse created =
        pipelineService.createPipeline(
            new CreatePipelineRequest(
                "WD108 Add Pipeline",
                "test",
                List.of(sqlStep("기존", "SELECT * FROM data.src_table", null))),
            testUserId);
    Map<String, Long> ids = stepIdsByName(created.id());
    Long execId = runWithResults(created.id(), Map.of("기존", new Object[] {"COMPLETED", 5, null}));

    pipelineService.updatePipeline(
        created.id(),
        new UpdatePipelineRequest(
            "WD108 Add Pipeline",
            "test",
            null,
            List.of(
                withId(sqlStep("기존", "SELECT * FROM data.src_table", null), ids.get("기존")),
                sqlStep("새스텝", "SELECT * FROM data.dst_table", List.of("기존")))),
        testUserId);

    Map<String, Long> after = stepIdsByName(created.id());
    assertThat(after.get("기존")).isEqualTo(ids.get("기존"));
    assertThat(after.get("새스텝")).isNotNull().isNotEqualTo(ids.get("기존"));
    assertThat(pipelineService.getPipelineById(created.id()).steps())
        .filteredOn(st -> st.name().equals("새스텝"))
        .singleElement()
        .satisfies(st -> assertThat(st.dependsOnStepNames()).containsExactly("기존"));
    assertThat(executionRepository.findStepExecutionsByExecutionId(execId))
        .extracting(StepExecutionResponse::stepId)
        .containsExactly(ids.get("기존"));
  }

  /** 다른 파이프라인의 스텝 id 를 실어 보내면 거부한다 — 그대로 쓰면 다른 파이프라인의 스텝 행을 고치게 된다. 같은 id 두 번도 거부한다. */
  @Test
  void 이_파이프라인에_없는_스텝_id나_중복_id는_거부한다() {
    PipelineDetailResponse a =
        pipelineService.createPipeline(
            new CreatePipelineRequest(
                "WD108 A", "t", List.of(sqlStep("a1", "SELECT * FROM data.src_table", null))),
            testUserId);
    PipelineDetailResponse b =
        pipelineService.createPipeline(
            new CreatePipelineRequest(
                "WD108 B", "t", List.of(sqlStep("b1", "SELECT * FROM data.src_table", null))),
            testUserId);
    Long foreignStepId = stepIdsByName(b.id()).get("b1");
    Long ownStepId = stepIdsByName(a.id()).get("a1");

    assertThatThrownBy(
            () ->
                pipelineService.updatePipeline(
                    a.id(),
                    new UpdatePipelineRequest(
                        "WD108 A",
                        "t",
                        null,
                        List.of(
                            withId(
                                sqlStep("hijack", "SELECT * FROM data.src_table", null),
                                foreignStepId))),
                    testUserId))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(
            () ->
                pipelineService.updatePipeline(
                    a.id(),
                    new UpdatePipelineRequest(
                        "WD108 A",
                        "t",
                        null,
                        List.of(
                            withId(sqlStep("x1", "SELECT * FROM data.src_table", null), ownStepId),
                            withId(
                                sqlStep("x2", "SELECT * FROM data.src_table", null), ownStepId))),
                    testUserId))
        .isInstanceOf(IllegalArgumentException.class);
    assertThat(stepIdsByName(b.id())).containsEntry("b1", foreignStepId);
  }

  /**
   * 책갈피 전진 가드(WD-108): 스텝이 제자리 갱신되므로, 실행 도중 출력이 바뀌어 저장됐으면 끝난 실행이 새 출력의 책갈피를 전진시키면 안 된다(새 출력은 그 구간을
   * 받은 적이 없다). 실제로 쓴 출력과 현재 출력이 같을 때만 전진한다.
   */
  @Test
  void 책갈피_전진은_실제로_쓴_출력이_현재_출력과_같을_때만_한다() {
    PipelineDetailResponse created =
        pipelineService.createPipeline(
            new CreatePipelineRequest(
                "WD108 Guard Pipeline",
                "t",
                List.of(
                    new PipelineStepRequest(
                        "stepA",
                        "a",
                        "SQL",
                        INCREMENTAL_SQL,
                        pkOutputDatasetId,
                        null,
                        null,
                        "MERGE"))),
            testUserId);
    Long stepId = stepRepository.findStepIdByPipelineAndName(created.id(), "stepA").orElseThrow();
    java.time.OffsetDateTime t1 = java.time.OffsetDateTime.parse("2026-10-01T00:00:00Z");

    stepRepository.advanceCursor(stepId, t1, false, outputDatasetId);
    assertThat(stepRepository.findCursor(stepId).orElseThrow().lastRunAt())
        .as("다른 출력에 쓴 실행은 전진시키지 않는다")
        .isNull();

    stepRepository.advanceCursor(stepId, t1, false, pkOutputDatasetId);
    assertThat(stepRepository.findCursor(stepId).orElseThrow().lastRunAt()).isEqualTo(t1);
  }

  /**
   * 책갈피 이월이 <b>스텝 이름을 키로 쓸 수 있는 근거</b>를 실측으로 고정한다.
   *
   * <p>{@code updatePipeline} 은 요청에 스텝 id 가 없을 때 이름으로 기존 스텝을 찾아 제자리 갱신한다(WD-108) — 이름이 파이프라인 안에서
   * 고유하다는 전제는 {@code pipeline_step} 의 {@code UNIQUE (pipeline_id, name)}(V3:24) 에서 온다. 그 제약이 사라지면
   * 같은 스텝 판정이 재검토 대상이므로, 여기서 제약의 존재 자체를 단언한다.
   */
  @Test
  void pipelineStepName_isUniquePerPipeline() {
    PipelineDetailResponse created =
        pipelineService.createPipeline(
            new CreatePipelineRequest(
                "Step Name Unique Pipeline",
                "test",
                List.of(
                    new PipelineStepRequest(
                        "stepA",
                        "a",
                        "SQL",
                        INCREMENTAL_SQL,
                        pkOutputDatasetId,
                        null,
                        null,
                        "MERGE"))),
            testUserId);

    assertThatThrownBy(
            () ->
                dsl.insertInto(PIPELINE_STEP)
                    .set(PIPELINE_STEP.PIPELINE_ID, created.id())
                    .set(PIPELINE_STEP.NAME, "stepA")
                    .set(PIPELINE_STEP.SCRIPT_TYPE, "SQL")
                    .set(PIPELINE_STEP.SCRIPT_CONTENT, INCREMENTAL_SQL)
                    .set(PIPELINE_STEP.OUTPUT_DATASET_ID, pkOutputDatasetId)
                    .set(PIPELINE_STEP.STEP_ORDER, 1)
                    .set(PIPELINE_STEP.LOAD_STRATEGY, "MERGE")
                    .execute())
        .as("이름 이월 설계가 기대는 제약 — 같은 파이프라인에 동명 스텝은 존재할 수 없다")
        .isInstanceOf(org.springframework.dao.DuplicateKeyException.class);
  }

  // --- 상세 응답의 증분 경고 + 전체 재생성/재읽기 예약 API (Task 7) ---

  /** MERGE + GROUP BY(집계) 증분 SQL. 경고 대상 SQL의 대표 형태다. */
  private static final String INCREMENTAL_AGGREGATE_SQL =
      "SELECT code, count(*) FROM data.src_table WHERE _updated_at >= {{last_run_at}} GROUP BY code";

  @Test
  void 상세조회_APPEND와_증분플레이스홀더를_함께쓰면_중복경고가_붙는다() {
    PipelineDetailResponse created =
        pipelineService.createPipeline(
            new CreatePipelineRequest(
                "Append Incremental Warning Pipeline",
                "test",
                List.of(
                    new PipelineStepRequest(
                        "stepA",
                        "a",
                        "SQL",
                        INCREMENTAL_SQL,
                        outputDatasetId,
                        null,
                        null,
                        "APPEND"))),
            testUserId);

    PipelineDetailResponse detail = pipelineDetailAsUser(created.id());

    assertThat(detail.steps()).hasSize(1);
    assertThat(detail.steps().get(0).warnings()).anySatisfy(w -> assertThat(w).contains("중복"));
  }

  @Test
  void 상세조회_MERGE와_GROUP_BY_증분_SQL은_집계경고가_붙는다() {
    PipelineDetailResponse created =
        pipelineService.createPipeline(
            new CreatePipelineRequest(
                "Merge Aggregate Warning Pipeline",
                "test",
                List.of(
                    new PipelineStepRequest(
                        "stepA",
                        "a",
                        "SQL",
                        INCREMENTAL_AGGREGATE_SQL,
                        pkOutputDatasetId,
                        null,
                        null,
                        "MERGE"))),
            testUserId);

    PipelineDetailResponse detail = pipelineDetailAsUser(created.id());

    assertThat(detail.steps()).hasSize(1);
    assertThat(detail.steps().get(0).warnings()).anySatisfy(w -> assertThat(w).contains("집계"));
  }

  /**
   * 코드리뷰 MEDIUM — {@code {{#N}}} 스텝 참조를 쓰는 증분 스텝(이전 스텝 출력을 읽는, 증분의 가장 흔한 모양)에도 집계 경고가 나와야 한다. 예전에는
   * 원문을 그대로 JSqlParser 에 넘겨서 {@code {{#1}}} 이 문법 오류를 내고, {@code incrementalWarnings} 가 그 예외를 삼켜
   * <b>항상</b> 빈 목록을 돌려줬다 — 이 형태에서는 경고가 영원히 안 나왔다.
   */
  @Test
  void 상세조회_스텝참조를_쓰는_집계_증분_SQL도_집계경고가_붙는다() {
    PipelineDetailResponse created =
        pipelineService.createPipeline(
            new CreatePipelineRequest(
                "Step Ref Aggregate Warning Pipeline",
                "test",
                List.of(
                    new PipelineStepRequest(
                        "stepA", "a", "SQL", "SELECT 1 as test_col", null, null, null),
                    new PipelineStepRequest(
                        "stepB",
                        "b",
                        "SQL",
                        "SELECT code, count(*) AS n FROM {{#1}}"
                            + " WHERE _updated_at >= {{last_run_at}} GROUP BY code",
                        outputDatasetId,
                        null,
                        List.of("stepA"),
                        "APPEND"))),
            testUserId);

    PipelineDetailResponse detail = pipelineDetailAsUser(created.id());

    assertThat(detail.steps()).hasSize(2);
    assertThat(detail.steps().get(1).warnings()).anySatisfy(w -> assertThat(w).contains("집계"));
  }

  /**
   * 코드리뷰 LOW — 로드 전략 비교의 대소문자 비대칭. 저장 API({@code LoadStrategy.valueOf})는 소문자를 거부하지만 컬럼에는 체크 제약이 없어
   * 레거시/외부 경로로 들어온 소문자 행이 남아 있을 수 있다. 실행기({@code PipelineAsyncRunner})는 {@code equalsIgnoreCase} 라
   * 그 행을 APPEND 로 실행하므로, 경고만 {@code equals} 로 판단하면 정확히 그 행에서만 "중복" 경고가 조용히 빠진다.
   */
  @Test
  void 상세조회_소문자_레거시_append_행에도_중복경고가_붙는다() {
    PipelineDetailResponse created =
        pipelineService.createPipeline(
            new CreatePipelineRequest(
                "Lowercase Append Warning Pipeline",
                "test",
                List.of(
                    new PipelineStepRequest(
                        "stepA",
                        "a",
                        "SQL",
                        INCREMENTAL_SQL,
                        outputDatasetId,
                        null,
                        null,
                        "APPEND"))),
            testUserId);
    // 저장 API 는 소문자를 거부하므로(의도된 요청 검증) 레거시 행은 DB 에 직접 써서 재현한다.
    dsl.update(PIPELINE_STEP)
        .set(PIPELINE_STEP.LOAD_STRATEGY, "append")
        .where(PIPELINE_STEP.PIPELINE_ID.eq(created.id()))
        .execute();

    PipelineDetailResponse detail = pipelineDetailAsUser(created.id());

    assertThat(detail.steps().get(0).loadStrategy()).isEqualTo("append");
    assertThat(detail.steps().get(0).warnings()).anySatisfy(w -> assertThat(w).contains("중복"));
  }

  /** 비어 있음 대조 — 증분이지만 행 단위(집계 없음) MERGE 스텝은 경고가 없다(공허하지 않은 경고기 증명). */
  @Test
  void 상세조회_행단위_MERGE_증분_SQL은_경고가_없다() {
    PipelineDetailResponse created =
        pipelineService.createPipeline(
            new CreatePipelineRequest(
                "Merge Row Level No Warning Pipeline",
                "test",
                List.of(
                    new PipelineStepRequest(
                        "stepA",
                        "a",
                        "SQL",
                        INCREMENTAL_SQL,
                        pkOutputDatasetId,
                        null,
                        null,
                        "MERGE"))),
            testUserId);

    PipelineDetailResponse detail = pipelineService.getPipelineById(created.id());

    assertThat(detail.steps()).hasSize(1);
    assertThat(detail.steps().get(0).warnings()).isEmpty();
  }

  // --- 증분 스텝이 자기 출력을 입력으로도 읽음(WD-432) ---

  /** 자기 출력 읽기 경고의 고정 부분 — 문구 전체가 아니라 이 부분으로 판별한다. */
  private static final String SELF_READ_WARNING = "자기 출력 데이터셋";

  /** 증분 + 자기 출력(PK 출력)을 읽어 값을 바꾸는 SQL — 이슈 재현 모양(v → vx → vxx …). */
  private static final String INCREMENTAL_SELF_READ_SQL =
      "SELECT code, name || 'x' AS name FROM data.pk_output_dataset"
          + " WHERE _updated_at >= {{last_run_at}}";

  /** 단일 SQL 스텝 파이프라인을 만든다(WD-432 경고 테스트 공용). */
  private PipelineDetailResponse createSelfReadStep(
      String pipelineName, String sql, List<Long> inputs, String loadStrategy) {
    return pipelineService.createPipeline(
        new CreatePipelineRequest(
            pipelineName,
            "WD-432",
            List.of(
                new PipelineStepRequest(
                    "stepA", "a", "SQL", sql, pkOutputDatasetId, inputs, null, loadStrategy))),
        testUserId);
  }

  /** 인증 사용자로 상세를 읽는다 — SQL 이 읽는 데이터셋 판정은 조회자 자격으로 한다(미인증이면 거부돼 SQL 신호를 쓰지 않는다). */
  private PipelineDetailResponse pipelineDetailAsUser(Long pipelineId) {
    SecurityContextHolder.getContext()
        .setAuthentication(new UsernamePasswordAuthenticationToken(testUserId, null, List.of()));
    try {
      return pipelineService.getPipelineById(pipelineId);
    } finally {
      SecurityContextHolder.clearContext();
    }
  }

  /** 이슈 재현 — 증분 MERGE 가 SQL 로 자기 출력을 읽으면 출력 이름이 든 경고가 붙는다(저장은 막지 않는다). */
  @Test
  void 상세조회_증분_MERGE가_SQL로_자기출력을_읽으면_경고가_붙는다() {
    PipelineDetailResponse created =
        createSelfReadStep("WD432 merge self sql", INCREMENTAL_SELF_READ_SQL, null, "MERGE");

    PipelineDetailResponse detail = pipelineDetailAsUser(created.id());

    assertThat(detail.steps().get(0).warnings())
        .containsExactly(PipelineService.selfReadIncrementalWarning("PK Output Dataset"));
  }

  /** 선언 입력에 출력이 있으면 SQL 의 읽기 대상과 상관없이 경고가 붙는다(출력 이름이 든 문구). */
  @Test
  void 상세조회_증분_MERGE의_선언입력에_자기출력이_있으면_경고가_붙는다() {
    PipelineDetailResponse created =
        createSelfReadStep(
            "WD432 merge self input", INCREMENTAL_SQL, List.of(pkOutputDatasetId), "MERGE");

    PipelineDetailResponse detail = pipelineDetailAsUser(created.id());

    assertThat(detail.steps().get(0).warnings())
        .containsExactly(PipelineService.selfReadIncrementalWarning("PK Output Dataset"));
    assertThat(PipelineService.selfReadIncrementalWarning(null)).contains(SELF_READ_WARNING);
  }

  /**
   * 출력 데이터셋을 볼 수 없는 조회자(미인증)에게는 스텝 원문과 함께 경고도 가린다(WD-1306) — 경고 문구가 SQL 일부·데이터셋 이름을 실을 수
   * 있어서다. 이전에는 이름만 뺀 경고를 보였다.
   */
  @Test
  void 상세조회_출력을_볼_수_없는_조회자에게는_원문과_경고를_가린다() {
    PipelineDetailResponse created =
        createSelfReadStep(
            "WD1306 masked warning", INCREMENTAL_SQL, List.of(pkOutputDatasetId), "MERGE");

    // setUp 이 심은 인증을 비워 미인증 조회자로 읽는다(이 TC 의 전제).
    SecurityContextHolder.clearContext();
    PipelineDetailResponse detail = pipelineService.getPipelineById(created.id());

    assertThat(detail.steps().get(0).scriptMasked()).isTrue();
    assertThat(detail.steps().get(0).scriptContent()).isNull();
    assertThat(detail.steps().get(0).warnings()).isEmpty();
    assertThat(detail.steps().get(0).fullRebuildMode()).isNull();
  }

  /** APPEND 도 같다 — 방금 추가한 행이 다음 실행에 다시 읽혀 거듭 쌓인다. 기존 APPEND 중복 경고와 함께 나온다. */
  @Test
  void 상세조회_증분_APPEND가_자기출력을_읽으면_경고가_붙는다() {
    PipelineDetailResponse created =
        createSelfReadStep("WD432 append self sql", INCREMENTAL_SELF_READ_SQL, null, "APPEND");

    PipelineDetailResponse detail = pipelineDetailAsUser(created.id());

    assertThat(detail.steps().get(0).warnings())
        .anySatisfy(w -> assertThat(w).contains(SELF_READ_WARNING))
        .anySatisfy(w -> assertThat(w).contains("중복"));
  }

  /** 대조 — 같은 증분 MERGE 라도 입력이 다른 데이터셋이면 경고가 없다(SQL·선언 입력 모두 출력이 아님). */
  @Test
  void 상세조회_증분_MERGE가_다른_데이터셋을_읽으면_자기출력_경고가_없다() {
    PipelineDetailResponse created =
        createSelfReadStep(
            "WD432 merge other input", INCREMENTAL_SQL, List.of(inputDatasetId), "MERGE");

    PipelineDetailResponse detail = pipelineDetailAsUser(created.id());

    assertThat(detail.steps().get(0).warnings()).isEmpty();
  }

  /**
   * 대조 — {{last_run_at}} 이 없으면 경고하지 않는다. 매 실행 출력 전체를 다시 읽어 처리하는 것이 SQL 에 그대로 드러난 동작이라, "바뀐 행만
   * 처리한다"고 기대한 증분 스텝이 자기가 쓴 행을 다시 「바뀐 행」으로 읽는 WD-432 의 숨은 재적용과 다르다.
   */
  @Test
  void 상세조회_증분이_아닌_MERGE가_자기출력을_읽으면_경고가_없다() {
    PipelineDetailResponse created =
        createSelfReadStep(
            "WD432 merge self full",
            "SELECT code, name || 'x' AS name FROM data.pk_output_dataset",
            List.of(pkOutputDatasetId),
            "MERGE");

    PipelineDetailResponse detail = pipelineDetailAsUser(created.id());

    assertThat(detail.steps().get(0).warnings()).isEmpty();
  }

  @Test
  void 전체재생성_예약과_취소가_책갈피_상태를_바꾼다() {
    PipelineDetailResponse created =
        pipelineService.createPipeline(
            new CreatePipelineRequest(
                "Full Rebuild Reserve Pipeline",
                "test",
                List.of(
                    new PipelineStepRequest(
                        "stepA",
                        "a",
                        "SQL",
                        INCREMENTAL_SQL,
                        pkOutputDatasetId,
                        null,
                        null,
                        "MERGE"))),
            testUserId);
    Long stepId = stepRepository.findStepIdByPipelineAndName(created.id(), "stepA").orElseThrow();

    pipelineService.setFullRebuildPending(created.id(), stepId, true);
    assertThat(stepRepository.findCursor(stepId).orElseThrow().fullRebuildPending())
        .as("예약 후 DB 상태가 실제로 바뀌어야 한다")
        .isTrue();

    pipelineService.setFullRebuildPending(created.id(), stepId, false);
    assertThat(stepRepository.findCursor(stepId).orElseThrow().fullRebuildPending())
        .as("취소 후 DB 상태가 실제로 바뀌어야 한다")
        .isFalse();
  }

  @Test
  void 전체재생성_예약_다른파이프라인의_stepId는_NotFound다() {
    PipelineDetailResponse pipelineA =
        pipelineService.createPipeline(
            new CreatePipelineRequest(
                "Pipeline A",
                "test",
                List.of(
                    new PipelineStepRequest(
                        "stepA",
                        "a",
                        "SQL",
                        INCREMENTAL_SQL,
                        pkOutputDatasetId,
                        null,
                        null,
                        "MERGE"))),
            testUserId);
    PipelineDetailResponse pipelineB =
        pipelineService.createPipeline(
            new CreatePipelineRequest("Pipeline B", "test", PipelineTestSteps.oneStep()),
            testUserId);
    Long stepIdOfA =
        stepRepository.findStepIdByPipelineAndName(pipelineA.id(), "stepA").orElseThrow();

    assertThatThrownBy(() -> pipelineService.setFullRebuildPending(pipelineB.id(), stepIdOfA, true))
        .isInstanceOf(PipelineNotFoundException.class)
        .hasMessage("스텝을 찾을 수 없습니다. 이미 삭제되었을 수 있습니다.");
  }

  @Test
  void 전체재생성_예약_플레이스홀더_없는_스텝은_IllegalArgumentException이다() {
    PipelineDetailResponse created =
        pipelineService.createPipeline(
            new CreatePipelineRequest(
                "Non Incremental Pipeline",
                "test",
                List.of(
                    new PipelineStepRequest(
                        "stepA",
                        "a",
                        "SQL",
                        "SELECT code, name FROM data.src_table",
                        outputDatasetId,
                        null,
                        null,
                        "APPEND"))),
            testUserId);
    Long stepId = stepRepository.findStepIdByPipelineAndName(created.id(), "stepA").orElseThrow();

    assertThatThrownBy(() -> pipelineService.setFullRebuildPending(created.id(), stepId, true))
        .isInstanceOf(IllegalArgumentException.class);

    // 대조 — APPEND 자체가 아니라 "증분(플레이스홀더 있음)+APPEND" 조합이 경고 사유다. 플레이스홀더가
    // 없으면 APPEND 여도 경고가 비어 있어야 한다(APPEND-category 대조를 MERGE 로 두 변수를 동시에 바꾸지
    // 않고, loadStrategy 하나만 바꿔 확인).
    assertThat(pipelineService.getPipelineById(created.id()).steps().get(0).warnings()).isEmpty();
  }

  /**
   * #739 — 예약 API 는 실행기와 같은 판정("SQL 스텝 + {{last_run_at}} 사용")으로 증분 스텝을 가려야 한다. PYTHON 스텝은 스크립트에
   * {{last_run_at}} 문자열(주석 등)이 있어도 실행기가 증분 경로를 타지 않으므로 예약을 거부해야 한다. 받아들이면 화면에 안 보이고 해제도 안 되는 예약이
   * 남았다가, 같은 이름·출력의 증분 SQL 로 바꿔 저장하는 순간 이월되어 다음 실행이 확인 없이 출력 전체를 지운다.
   */
  @Test
  void 전체재생성_예약_플레이스홀더를_담은_PYTHON_스텝은_IllegalArgumentException이다() {
    PipelineDetailResponse created =
        pipelineService.createPipeline(
            new CreatePipelineRequest(
                "Python Placeholder Pipeline",
                "test",
                List.of(
                    new PipelineStepRequest(
                        "stepA",
                        "a",
                        "PYTHON",
                        "print(1)  # {{last_run_at}}",
                        outputDatasetId,
                        null,
                        null,
                        "REPLACE"))),
            testUserId);
    Long stepId = stepRepository.findStepIdByPipelineAndName(created.id(), "stepA").orElseThrow();

    assertThatThrownBy(() -> pipelineService.setFullRebuildPending(created.id(), stepId, true))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("{{last_run_at}} 을 쓰는 SQL 스텝만");
    assertThat(stepRepository.findCursor(stepId).orElseThrow().fullRebuildPending())
        .as("거부된 예약은 DB 에 남지 않는다")
        .isFalse();

    // 예약 해제(pending=false)는 스텝 종류와 무관하게 허용한다 — 남아 있는 예약을 치울 수 있어야 한다.
    pipelineService.setFullRebuildPending(created.id(), stepId, false);
  }

  /**
   * {@code fullRebuildMode} 세 가지 형태를 실측한다 — 웹 UI(Task 8)가 이 필드로 "전체 재생성"(출력 재작성) vs "전체 재읽기"(입력만
   * 전체, 출력 재작성 보장 없음) 라벨을 정확히 가른다.
   */
  @Test
  void 상세조회_fullRebuildMode가_스텝_형태에_따라_갈린다() {
    PipelineDetailResponse rebuildOutput =
        pipelineService.createPipeline(
            new CreatePipelineRequest(
                "Rebuild Output Mode Pipeline",
                "test",
                List.of(
                    new PipelineStepRequest(
                        "stepA",
                        "a",
                        "SQL",
                        INCREMENTAL_SQL,
                        pkOutputDatasetId,
                        null,
                        null,
                        "MERGE"))),
            testUserId);
    assertThat(pipelineDetailAsUser(rebuildOutput.id()).steps().get(0).fullRebuildMode())
        .as("SELECT 자동 적재 스텝은 예약 시 출력을 실제로 재생성한다")
        .isEqualTo(PipelineStepResponse.FULL_REBUILD_MODE_REBUILD_OUTPUT);

    PipelineDetailResponse readAll =
        pipelineService.createPipeline(
            new CreatePipelineRequest(
                "Read All Mode Pipeline",
                "test",
                List.of(
                    new PipelineStepRequest(
                        "stepA",
                        "a",
                        "SQL",
                        "UPDATE data.output_dataset SET col1 = col1 WHERE _updated_at >= {{last_run_at}}",
                        outputDatasetId,
                        null,
                        null,
                        "APPEND"))),
            testUserId);
    assertThat(pipelineDetailAsUser(readAll.id()).steps().get(0).fullRebuildMode())
        .as("사용자 DML 스텝은 예약해도 출력을 재생성하지 않고 전체를 다시 읽기만 한다")
        .isEqualTo(PipelineStepResponse.FULL_REBUILD_MODE_READ_ALL);

    PipelineDetailResponse nonIncremental =
        pipelineService.createPipeline(
            new CreatePipelineRequest(
                "No Placeholder Mode Pipeline",
                "test",
                List.of(
                    new PipelineStepRequest(
                        "stepA",
                        "a",
                        "SQL",
                        "SELECT code, name FROM data.src_table",
                        outputDatasetId,
                        null,
                        null,
                        "APPEND"))),
            testUserId);
    assertThat(
            pipelineDetailAsUser(nonIncremental.id()).steps().get(0).fullRebuildMode())
        .as("증분 스텝이 아니면 재생성 모드 자체가 없다(예약도 불가)")
        .isNull();
  }

  // ===== WD-934: 저장된 연결을 쓰는 API 호출 스텝의 직접 입력 인증(inlineAuth) 제거 =====

  /** 시험용 API 연결 한 건을 만든다(보임 판정·FK 통과용). */
  private Long insertApiConnection() {
    return dsl.insertInto(API_CONNECTION)
        .set(API_CONNECTION.NAME, "wd934-conn")
        .set(API_CONNECTION.AUTH_TYPE, "BEARER")
        .set(API_CONNECTION.AUTH_CONFIG, "{}")
        .set(API_CONNECTION.BASE_URL, "https://api.example")
        .set(API_CONNECTION.CREATED_BY, testUserId)
        .returning(API_CONNECTION.ID)
        .fetchOne()
        .getId();
  }

  /** API_CALL 스텝 한 개짜리 파이프라인 요청용 스텝을 만든다. */
  private PipelineStepRequest apiStep(Map<String, Object> apiConfig, Long connId, Long stepId) {
    return new PipelineStepRequest(
        "api-step",
        "api",
        "API_CALL",
        null,
        outputDatasetId,
        null,
        null,
        "REPLACE",
        apiConfig,
        null,
        null,
        connId,
        stepId);
  }

  private Map<String, Object> inlineAuthConfig(Map<String, Object> extra, Map<String, Object> auth) {
    Map<String, Object> m = new java.util.LinkedHashMap<>(extra);
    m.put("inlineAuth", auth);
    return m;
  }

  /** DB 에 저장된 스텝 api_config 원문(JSON 문자열)을 직접 읽는다. */
  private String storedApiConfig(Long stepId) {
    return dsl.fetchOne("select api_config::text from pipeline_step where id = ?", stepId)
        .get(0, String.class);
  }

  @Test
  void stripStaleInlineAuth_nullSafe() {
    assertThat(PipelineService.stripStaleInlineAuth(null, 1L)).isNull();

    Map<String, Object> plain = Map.of("method", "GET");
    assertThat(PipelineService.stripStaleInlineAuth(plain, 1L)).isSameAs(plain);

    Map<String, Object> withAuth =
        inlineAuthConfig(Map.of("method", "GET"), Map.of("authType", "API_KEY", "apiKey", "secret"));
    assertThat(PipelineService.stripStaleInlineAuth(withAuth, null)).isSameAs(withAuth);

    Map<String, Object> stripped = PipelineService.stripStaleInlineAuth(withAuth, 1L);
    assertThat(stripped).containsOnlyKeys("method").containsEntry("method", "GET");
    assertThat(withAuth).containsKey("inlineAuth");
  }

  @Test
  void inlineAuthRemovedWhenConnectionSaved() {
    Long connId = insertApiConnection();
    PipelineDetailResponse p =
        pipelineService.createPipeline(
            new CreatePipelineRequest(
                "wd934-save",
                "t",
                List.of(
                    apiStep(
                        inlineAuthConfig(
                            Map.of("path", "/data"),
                            Map.of("authType", "API_KEY", "apiKey", "secret-key")),
                        connId,
                        null))),
            testUserId);
    PipelineStepResponse step = p.steps().get(0);
    assertThat(step.apiConfig()).doesNotContainKey("inlineAuth").containsEntry("path", "/data");
    String raw = storedApiConfig(step.id());
    assertThat(raw).doesNotContain("inlineAuth").doesNotContain("secret-key");
  }

  @Test
  void inlineAuthRemovedOnUpdate() {
    Long connId = insertApiConnection();
    Map<String, Object> cfg =
        inlineAuthConfig(
            Map.of("customUrl", "https://api.example/x"),
            Map.of("authType", "BEARER", "token", "t0"));
    PipelineDetailResponse p =
        pipelineService.createPipeline(
            new CreatePipelineRequest("wd934-upd", "t", List.of(apiStep(cfg, null, null))),
            testUserId);
    Long stepId = p.steps().get(0).id();
    assertThat(storedApiConfig(stepId)).contains("inlineAuth");

    pipelineService.updatePipeline(
        p.id(),
        new UpdatePipelineRequest("wd934-upd", "t", null, List.of(apiStep(cfg, connId, stepId))),
        testUserId);

    assertThat(storedApiConfig(stepId)).doesNotContain("inlineAuth").doesNotContain("t0");
    assertThat(pipelineService.getPipelineById(p.id()).steps().get(0).apiConfig())
        .doesNotContainKey("inlineAuth");
  }

  @Test
  void inlineAuthKeptWithoutConnection() {
    PipelineDetailResponse p =
        pipelineService.createPipeline(
            new CreatePipelineRequest(
                "wd934-keep",
                "t",
                List.of(
                    apiStep(
                        inlineAuthConfig(
                            Map.of("customUrl", "https://api.example/x"),
                            Map.of("authType", "BEARER", "token", "t")),
                        null,
                        null))),
            testUserId);
    @SuppressWarnings("unchecked")
    Map<String, Object> auth =
        (Map<String, Object>) p.steps().get(0).apiConfig().get("inlineAuth");
    assertThat(auth).containsEntry("token", "t");
    assertThat(
            pipelineService.getPipelineById(p.id()).steps().get(0).apiConfig().get("inlineAuth"))
        .isNotNull();
  }

  @Test
  void staleInlineAuthHiddenOnRead() {
    Long connId = insertApiConnection();
    PipelineDetailResponse p =
        pipelineService.createPipeline(
            new CreatePipelineRequest(
                "wd934-read", "t", List.of(apiStep(Map.of("path", "/data"), connId, null))),
            testUserId);
    Long stepId = p.steps().get(0).id();
    // 과거에 저장돼 남은 값을 되살린다 — 이전 버전은 연결이 있어도 inlineAuth 를 그대로 저장했다.
    dsl.execute(
        "update pipeline_step set api_config = '{\"path\":\"/data\",\"inlineAuth\":{\"authType\":\"BEARER\",\"token\":\"old\"}}'::jsonb where id = ?",
        stepId);
    assertThat(storedApiConfig(stepId)).contains("inlineAuth");

    assertThat(pipelineService.getPipelineById(p.id()).steps().get(0).apiConfig())
        .doesNotContainKey("inlineAuth")
        .containsEntry("path", "/data");
  }

  /** 예전 버전(WD-934 전)이 연결 스텝에 남긴 「inlineAuth 만」 api_config 행을 DB 에 직접 되살린다. */
  private void seedLegacyInlineAuthOnly(Long stepId) {
    dsl.execute(
        "update pipeline_step set api_config = '{\"inlineAuth\":{\"authType\":\"BEARER\",\"token\":\"old\"}}'::jsonb where id = ?",
        stepId);
  }

  /**
   * WD-934 리뷰 후속 — 연결 스텝의 설정이 inlineAuth 하나뿐이면 저장될 값이 빈 설정({})이므로 처음 저장부터 「설정이 필요합니다」로 막는다. 예전에는
   * 원본으로 판정해 통과한 뒤 {} 로 저장돼, 그 조회 값을 되돌려 보낸 다음 저장에서야 막혔다.
   */
  @Test
  void inlineAuthOnlyConfigWithConnectionRejected() {
    Long connId = insertApiConnection();
    CreatePipelineRequest req =
        new CreatePipelineRequest(
            "wd934-empty",
            "t",
            List.of(
                apiStep(
                    inlineAuthConfig(Map.of(), Map.of("authType", "BEARER", "token", "t")),
                    connId,
                    null)));
    assertThatThrownBy(() -> pipelineService.createPipeline(req, testUserId))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("API 호출 설정(apiConfig)이 필요합니다");
  }

  /**
   * WD-934 리뷰 후속 — 예전 버전이 연결 스텝에 inlineAuth 만 저장해 둔 행은 조회에서 {} 로 보인다. 그 값을 그대로 되돌려 보낸 저장(다른 곳만 고친
   * 저장)은 막지 않고, 저장하면서 남은 inlineAuth 를 지운다. 이미 있던 스텝을 그런 빈 설정으로 바꾸는 저장은 여전히 막는다(대조군).
   */
  @Test
  void legacyInlineAuthOnlyStepCanBeResaved() {
    Long connId = insertApiConnection();
    PipelineDetailResponse p =
        pipelineService.createPipeline(
            new CreatePipelineRequest(
                "wd934-legacy", "t", List.of(apiStep(Map.of("path", "/data"), connId, null))),
            testUserId);
    Long stepId = p.steps().get(0).id();

    // 대조군: 설정이 있던 스텝을 inlineAuth 뿐인 설정으로 바꾸면 막힌다(새·바뀐 스텝).
    UpdatePipelineRequest toEmpty =
        new UpdatePipelineRequest(
            "wd934-legacy",
            "t",
            null,
            List.of(
                apiStep(
                    inlineAuthConfig(Map.of(), Map.of("authType", "BEARER", "token", "t")),
                    connId,
                    stepId)));
    assertThatThrownBy(() -> pipelineService.updatePipeline(p.id(), toEmpty, testUserId))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("API 호출 설정(apiConfig)이 필요합니다");

    // 예전 버전이 남긴 행을 되살린다 — 연결이 있는데 inlineAuth 만 저장됐다.
    seedLegacyInlineAuthOnly(stepId);
    Map<String, Object> shown = pipelineService.getPipelineById(p.id()).steps().get(0).apiConfig();
    assertThat(shown).isEmpty();

    // 조회 값을 그대로 되돌려 보내며 설명만 고친 저장은 통과하고, 남은 비밀값은 지워진다.
    pipelineService.updatePipeline(
        p.id(),
        new UpdatePipelineRequest(
            "wd934-legacy", "설명만 고침", null, List.of(apiStep(shown, connId, stepId))),
        testUserId);
    assertThat(storedApiConfig(stepId)).doesNotContain("inlineAuth").doesNotContain("old");

    // 두 번째 재저장(PR #1162 반려): 첫 재저장이 inlineAuth 를 지워 행이 「연결 + {}」가 됐어도 그대로 보낸 저장은 계속 통과한다.
    Map<String, Object> shownAgain =
        pipelineService.getPipelineById(p.id()).steps().get(0).apiConfig();
    assertThat(shownAgain).isEmpty();
    pipelineService.updatePipeline(
        p.id(),
        new UpdatePipelineRequest(
            "wd934-legacy", "설명 또 고침", null, List.of(apiStep(shownAgain, connId, stepId))),
        testUserId);
    assertThat(pipelineService.getPipelineById(p.id()).description()).isEqualTo("설명 또 고침");
  }

  /**
   * WD-934 리뷰 후속 — 그대로 재저장 예외는 「같은 연결 + 저장 기준 빈 설정」 행에만 준다. 같은 옛 행이라도 연결을 빼고 빈 설정으로 보내면 막고, 연결
   * 없이 {} 로 저장된 다른 옛 행을 빈 설정으로 되돌려 보내도 예전처럼 막는다.
   */
  @Test
  void legacyEmptyStepExemptionIsNarrow() {
    Long connId = insertApiConnection();
    PipelineDetailResponse p =
        pipelineService.createPipeline(
            new CreatePipelineRequest(
                "wd934-narrow", "t", List.of(apiStep(Map.of("path", "/data"), connId, null))),
            testUserId);
    Long stepId = p.steps().get(0).id();
    seedLegacyInlineAuthOnly(stepId);

    // 연결을 빼고 빈 설정으로 보내면 바뀐 스텝이라 막는다.
    UpdatePipelineRequest dropConnection =
        new UpdatePipelineRequest(
            "wd934-narrow", "t", null, List.of(apiStep(Map.of(), null, stepId)));
    assertThatThrownBy(() -> pipelineService.updatePipeline(p.id(), dropConnection, testUserId))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("API 호출 설정(apiConfig)이 필요합니다");

    // 같은 연결이어도 설정을 null 로 보내면 예외가 아니다(뒤 검증이 null 맵에서 500 이 나지 않고 400).
    UpdatePipelineRequest nullConfig =
        new UpdatePipelineRequest(
            "wd934-narrow", "t", null, List.of(apiStep(null, connId, stepId)));
    assertThatThrownBy(() -> pipelineService.updatePipeline(p.id(), nullConfig, testUserId))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("API 호출 설정(apiConfig)이 필요합니다");

    // 연결도 inlineAuth 도 없이 {} 로 저장된 옛 행은 예외가 아니다.
    dsl.execute(
        "update pipeline_step set api_config = '{}'::jsonb, api_connection_id = null where id = ?",
        stepId);
    UpdatePipelineRequest emptyAgain =
        new UpdatePipelineRequest(
            "wd934-narrow", "t", null, List.of(apiStep(Map.of(), null, stepId)));
    assertThatThrownBy(() -> pipelineService.updatePipeline(p.id(), emptyAgain, testUserId))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("API 호출 설정(apiConfig)이 필요합니다");
  }

  /**
   * WD-934 리뷰 후속 — 연결 번호가 남은 SQL 스텝(api_config 없음)을 같은 연결의 빈 API_CALL 로 바꾸는 저장은 「바뀌지 않은 스텝」이 아니라 막는다.
   */
  @Test
  void sqlStepTurnedIntoEmptyApiCallRejected() {
    Long connId = insertApiConnection();
    PipelineDetailResponse p =
        pipelineService.createPipeline(
            new CreatePipelineRequest(
                "wd934-sql", "t", List.of(apiStep(Map.of("path", "/data"), connId, null))),
            testUserId);
    Long stepId = p.steps().get(0).id();
    // 다른 유형 스텝에도 연결 번호가 남을 수 있다(WD-176) — SQL 스텝으로 바꿔 둔다.
    dsl.execute(
        "update pipeline_step set script_type = 'SQL', script_content = 'select 1', api_config = null where id = ?",
        stepId);

    UpdatePipelineRequest toEmptyApi =
        new UpdatePipelineRequest(
            "wd934-sql", "t", null, List.of(apiStep(Map.of(), connId, stepId)));
    assertThatThrownBy(() -> pipelineService.updatePipeline(p.id(), toEmptyApi, testUserId))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("API 호출 설정(apiConfig)이 필요합니다");
  }

  /** 수정 감사 중 "steps" 변경으로 기록된 UPDATE 행 수 — 감사 행은 같은 테넌트 컨텍스트에서 읽는다. */
  private long stepsAuditCount(Long pipelineId) {
    return dsl.fetchCount(
        dsl.selectFrom(AUDIT_LOG)
            .where(AUDIT_LOG.ACTION_TYPE.eq("UPDATE"))
            .and(AUDIT_LOG.RESOURCE.eq("pipeline"))
            .and(AUDIT_LOG.RESOURCE_ID.eq(String.valueOf(pipelineId)))
            .and(AUDIT_LOG.METADATA.cast(String.class).contains("steps")));
  }

  /**
   * WD-934 — 예전에 저장돼 남은 inlineAuth 만 빠지는 같은 내용 재저장은 감사에 steps 변경으로 남지 않는다. 변경 전 투영도 저장 후 값과 같은
   * 기준(남은 inlineAuth 제외)으로 만들어야 한다. 실제 스텝 변경은 여전히 기록된다(대조군).
   */
  @Test
  void staleInlineAuthOnlySaveNotAuditedAsStepsChange() {
    Long connId = insertApiConnection();
    PipelineDetailResponse p =
        pipelineService.createPipeline(
            new CreatePipelineRequest(
                "wd934-audit", "t", List.of(apiStep(Map.of("path", "/data"), connId, null))),
            testUserId);
    Long stepId = p.steps().get(0).id();
    dsl.execute(
        "update pipeline_step set api_config = '{\"path\":\"/data\",\"inlineAuth\":{\"authType\":\"BEARER\",\"token\":\"old\"}}'::jsonb where id = ?",
        stepId);

    pipelineService.updatePipeline(
        p.id(),
        new UpdatePipelineRequest(
            "wd934-audit",
            "t",
            null,
            List.of(apiStep(Map.of("path", "/data"), connId, stepId))),
        testUserId);
    assertThat(storedApiConfig(stepId)).doesNotContain("inlineAuth");
    assertThat(stepsAuditCount(p.id())).isZero();

    // 대조군: 실제로 스텝 내용이 바뀌면 steps 변경이 기록된다.
    pipelineService.updatePipeline(
        p.id(),
        new UpdatePipelineRequest(
            "wd934-audit",
            "t",
            null,
            List.of(apiStep(Map.of("path", "/changed"), connId, stepId))),
        testUserId);
    assertThat(stepsAuditCount(p.id())).isEqualTo(1);
  }

  // ===== WD-986 ①: 저장 때 표준이 아닌 HTTP 메서드 거절 =====

  /**
   * 스텝 api_config 의 method 값만 DB 에 직접 바꿔 "이미 잘못 저장된 스텝"을 만든다 — 저장 검증을 우회하는 시험용 조작(WD-986 ①).
   *
   * <p>인자는 고정 ASCII 값 전용이다 — JSON 을 문자열 연결로 만드므로 값에 " 나 \ 를 넣으면 조용히 깨진다.
   */
  private void setStoredHttpMethod(Long stepId, String method) {
    dsl.execute(
        "update pipeline_step set api_config = jsonb_set(api_config, '{method}', ?::jsonb) where id = ?",
        "\"" + method + "\"",
        stepId);
  }

  /** WD-986 ①: 표준이 아닌 메서드는 저장 때 안내와 함께 거절한다. */
  @Test
  void createPipeline_apiCallStepUnsupportedMethod_throwsException() {
    CreatePipelineRequest request =
        new CreatePipelineRequest(
            "wd986",
            "t",
            List.of(apiStep(Map.of("path", "/data", "method", "PROPFIND"), null, null)));
    assertThatThrownBy(() -> pipelineService.createPipeline(request, testUserId))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessage("스텝 'api-step': " + ApiCallErrorMessages.unsupportedHttpMethod("PROPFIND"));
  }

  /** WD-986 ①: 대소문자·공백을 정규화해 통과한다 — 소문자 표준 메서드는 저장된다. */
  @Test
  void createPipeline_apiCallStepLowercaseStandardMethod_succeeds() {
    CreatePipelineRequest request =
        new CreatePipelineRequest(
            "wd986-ok",
            "t",
            List.of(apiStep(Map.of("path", "/data", "method", "post"), null, null)));
    assertThat(pipelineService.createPipeline(request, testUserId)).isNotNull();
  }

  /** WD-986 ①: 빈 메서드(실행기 기본 GET)는 그대로 저장된다. */
  @Test
  void createPipeline_apiCallStepBlankMethod_succeeds() {
    CreatePipelineRequest request =
        new CreatePipelineRequest(
            "wd986-blank",
            "t",
            List.of(apiStep(Map.of("path", "/data", "method", "  "), null, null)));
    assertThat(pipelineService.createPipeline(request, testUserId)).isNotNull();
  }

  /** WD-986 ①: 앞뒤 공백이 낀 표준 메서드도 저장된다 — 정규화(trim·대문자)가 흔들리지 않는지 고정. */
  @Test
  void createPipeline_apiCallStepPaddedStandardMethod_succeeds() {
    CreatePipelineRequest request =
        new CreatePipelineRequest(
            "wd986-pad-ok",
            "t",
            List.of(apiStep(Map.of("path", "/data", "method", " post "), null, null)));
    assertThat(pipelineService.createPipeline(request, testUserId)).isNotNull();
  }

  /** WD-986 ①: 앞뒤 공백이 낀 비표준 메서드는 거절되고, 메시지에는 공백이 섞인 원본이 남는다 — trim 하지 않은 원문이 화면에 보이는지 고정한다. */
  @Test
  void createPipeline_apiCallStepPaddedNonstandardMethod_throwsExceptionWithRawValue() {
    CreatePipelineRequest request =
        new CreatePipelineRequest(
            "wd986-pad-bad",
            "t",
            List.of(apiStep(Map.of("path", "/data", "method", " propfind "), null, null)));
    assertThatThrownBy(() -> pipelineService.createPipeline(request, testUserId))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessage("스텝 'api-step': " + ApiCallErrorMessages.unsupportedHttpMethod(" propfind "));
  }

  /**
   * WD-986 ①(내가 정한 것 1): 이미 잘못 저장된 스텝을 같은 메서드로 다시 저장하면 막지 않는다 — 막으면 설명만 고쳐도 저장할 수 없다
   * (WD-426·WD-810 과 같은 이유). 다만 값을 바꾸면 거절한다.
   */
  @Test
  void updatePipeline_apiCallStepUnchangedStoredUnsupportedMethod_passes() {
    PipelineDetailResponse p =
        pipelineService.createPipeline(
            new CreatePipelineRequest(
                "wd986-keep",
                "t",
                List.of(apiStep(Map.of("path", "/data", "method", "GET"), null, null))),
            testUserId);
    Long stepId = p.steps().get(0).id();
    // 저장 검증을 우회해 DB 에만 잘못된 값을 심는다 — 이미 저장된 행을 흉내 낸다.
    setStoredHttpMethod(stepId, "PROPFIND");

    pipelineService.updatePipeline(
        p.id(),
        new UpdatePipelineRequest(
            "wd986-keep",
            "설명만 고침",
            null,
            List.of(apiStep(Map.of("path", "/data", "method", "PROPFIND"), null, stepId))),
        testUserId);
    // 같은 값으로 되돌린 저장이 실제로 통과해 Description 가 바뀌었는지 확인한다.
    assertThat(pipelineService.getPipelineById(p.id()).description()).isEqualTo("설명만 고침");
  }

  /** WD-986 ①: 같은 스텝의 method 를 다른 잘못된 값으로 바꿔 갱신하면 거절한다 — 재저장 예외는 "같은 값"에만 적용된다. */
  @Test
  void updatePipeline_apiCallStepChangedToUnsupportedMethod_throwsException() {
    PipelineDetailResponse p =
        pipelineService.createPipeline(
            new CreatePipelineRequest(
                "wd986-change",
                "t",
                List.of(apiStep(Map.of("path", "/data", "method", "GET"), null, null))),
            testUserId);
    Long stepId = p.steps().get(0).id();
    setStoredHttpMethod(stepId, "PROPFIND");

    UpdatePipelineRequest changed =
        new UpdatePipelineRequest(
            "wd986-change",
            "t",
            null,
            List.of(apiStep(Map.of("path", "/data", "method", "FETCH-IT"), null, stepId)));
    assertThatThrownBy(() -> pipelineService.updatePipeline(p.id(), changed, testUserId))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessage("스텝 'api-step': " + ApiCallErrorMessages.unsupportedHttpMethod("FETCH-IT"));
  }
}
