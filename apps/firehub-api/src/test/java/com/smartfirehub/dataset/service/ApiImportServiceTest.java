package com.smartfirehub.dataset.service;

import static com.smartfirehub.jooq.Tables.*;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.smartfirehub.dataset.dto.ApiImportRequest;
import com.smartfirehub.dataset.dto.ApiImportResponse;
import com.smartfirehub.dataset.dto.CreateDatasetRequest;
import com.smartfirehub.dataset.dto.DatasetColumnRequest;
import com.smartfirehub.dataset.dto.DatasetDetailResponse;
import com.smartfirehub.dataset.exception.DatasetNotFoundException;
import com.smartfirehub.pipeline.dto.PipelineDetailResponse;
import com.smartfirehub.pipeline.dto.PipelineStepResponse;
import com.smartfirehub.pipeline.dto.TriggerResponse;
import com.smartfirehub.pipeline.service.PipelineService;
import com.smartfirehub.pipeline.service.TriggerService;
import com.smartfirehub.support.IntegrationTestBase;
import com.smartfirehub.support.SecurityFixture;
import java.util.List;
import java.util.Map;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.security.access.AccessDeniedException;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.transaction.annotation.Transactional;

@Transactional
class ApiImportServiceTest extends IntegrationTestBase {

  @Autowired private ApiImportService apiImportService;

  @Autowired private DatasetService datasetService;

  @Autowired private PipelineService pipelineService;

  @Autowired private TriggerService triggerService;

  @Autowired private DSLContext dsl;

  private Long testUserId;
  private Long testDatasetId;

  @BeforeEach
  void setUp() {
    testUserId =
        dsl.insertInto(USER)
            .set(USER.USERNAME, "api_import_test_user")
            .set(USER.PASSWORD, "password")
            .set(USER.NAME, "API Import Test User")
            .set(USER.EMAIL, "api_import_test@example.com")
            .returning(USER.ID)
            .fetchOne()
            .getId();
    // 보안 등급(코드리뷰 CR2): API_CALL 스텝 저장이 편집자의 지정 출력 VIEW 를 요구한다 — 실제 호출자(데이터셋 화면의 사용자)처럼 이
    // 테넌트 ACTIVE 멤버 + USER 역할(내부 열람)을 준다. 없으면 자격이 비어 거부된다(fail-closed).
    com.smartfirehub.support.TenantRlsTestSupport.insertActiveMembership(
        dsl, testUserId, DEFAULT_TEST_TENANT_ID);
    com.smartfirehub.support.TestUsers.grantRole(
        dsl, fixtureTransactionTemplate, testUserId, DEFAULT_TEST_TENANT_ID, "USER");

    List<DatasetColumnRequest> columns =
        List.of(new DatasetColumnRequest("col1", "Col1", "TEXT", null, true, false, null));

    DatasetDetailResponse dataset =
        datasetService.createDataset(
            new CreateDatasetRequest(
                "API Import Dataset",
                "api_import_dataset",
                "Test dataset for API import",
                null,
                "TABLE",
                "SOURCE",
                columns,
                null),
            testUserId);

    testDatasetId = dataset.id();

    // WD-1313: 파이프라인 상세는 조회자 기준으로 설정(apiConfig·aiConfig)을 가린다 — 인증 없는 호출은 등급 판정에서 출력 데이터셋을
    // 못 봐 apiConfig 가 null 로 내려온다. 생성자 본인(편집자)으로 인증해 실제 화면 호출과 같게 한다.
    SecurityContextHolder.getContext()
        .setAuthentication(new UsernamePasswordAuthenticationToken(testUserId, null, List.of()));
  }

  /** 테스트가 심은 인증을 비운다(스레드 재사용 시 다른 테스트로 새지 않게). */
  @AfterEach
  void clearAuthentication() {
    SecurityContextHolder.clearContext();
  }

  @Test
  void createApiImport_createsSuccessfully() {
    // Given
    Map<String, Object> apiConfig =
        Map.of(
            "url", "https://api.example.com/data",
            "method", "GET",
            "dataPath", "$.items");

    ApiImportRequest request =
        new ApiImportRequest(
            "My API Pipeline",
            "Fetches data from external API",
            apiConfig,
            null,
            "REPLACE",
            false,
            null);

    // When
    ApiImportResponse response =
        apiImportService.createApiImport(testDatasetId, request, testUserId);

    // Then
    assertThat(response.pipelineId()).isNotNull();
    assertThat(response.executionId()).isNull();
    assertThat(response.triggerId()).isNull();

    // Verify pipeline was created with correct name
    PipelineDetailResponse pipeline = pipelineService.getPipelineById(response.pipelineId());
    assertThat(pipeline.name()).isEqualTo("My API Pipeline");
    assertThat(pipeline.description()).isEqualTo("Fetches data from external API");

    // Verify step has correct type, output dataset, and apiConfig
    assertThat(pipeline.steps()).hasSize(1);
    PipelineStepResponse step = pipeline.steps().get(0);
    assertThat(step.scriptType()).isEqualTo("API_CALL");
    assertThat(step.outputDatasetId()).isEqualTo(testDatasetId);
    assertThat(step.apiConfig()).isNotNull();
    assertThat(step.apiConfig()).containsKey("url");
  }

  @Test
  void createApiImport_withSchedule_createsTrigger() {
    // 예약 트리거 생성은 trigger:write 가 필요하다(WD-251) — 기본 USER 역할에는 없어 그 권한을 가진 역할로 바꾼다
    restrictTestUserTo("trigger:write");
    // Given
    Map<String, Object> apiConfig =
        Map.of(
            "url", "https://api.example.com/data",
            "method", "GET");

    ApiImportRequest.ScheduleConfig schedule =
        new ApiImportRequest.ScheduleConfig(
            "0 6 * * *", "Daily Morning Schedule", "Runs every day at 6 AM");

    ApiImportRequest request =
        new ApiImportRequest(
            "Scheduled API Pipeline", null, apiConfig, null, "REPLACE", false, schedule);

    // When
    ApiImportResponse response =
        apiImportService.createApiImport(testDatasetId, request, testUserId);

    // Then
    assertThat(response.pipelineId()).isNotNull();
    assertThat(response.triggerId()).isNotNull();
    assertThat(response.executionId()).isNull();

    // Verify trigger was created in DB
    Long triggerCount =
        dsl.selectCount()
            .from(PIPELINE_TRIGGER)
            .where(PIPELINE_TRIGGER.PIPELINE_ID.eq(response.pipelineId()))
            .fetchOne(0, Long.class);
    assertThat(triggerCount).isEqualTo(1);
  }

  @Test
  void createApiImport_withAutoName_usesDatasetIdNotName() {
    // Given - no pipelineName provided
    Map<String, Object> apiConfig =
        Map.of(
            "url", "https://api.example.com/data",
            "method", "GET");

    ApiImportRequest request =
        new ApiImportRequest(null, null, apiConfig, null, "APPEND", false, null);

    // When
    ApiImportResponse response =
        apiImportService.createApiImport(testDatasetId, request, testUserId);

    // Then
    PipelineDetailResponse pipeline = pipelineService.getPipelineById(response.pipelineId());
    // WD-31④: 기본 이름에 데이터셋 이름이 없다(파이프라인 목록은 데이터셋 등급 판정 대상이 아니다).
    assertThat(pipeline.name()).isEqualTo("API Import #" + testDatasetId);
    assertThat(pipeline.name()).doesNotContain("API Import Dataset");
  }

  /** WD-2072: 보이는 글자가 없는 파이프라인 이름은 이름을 주지 않은 것과 같이 기본 이름을 쓴다. */
  @Test
  void createApiImport_invisibleName_usesDefaultName() {
    Map<String, Object> apiConfig = Map.of("url", "https://api.example.com/data", "method", "GET");
    ApiImportRequest request =
        new ApiImportRequest("\u200b", null, apiConfig, null, "APPEND", false, null);

    ApiImportResponse response =
        apiImportService.createApiImport(testDatasetId, request, testUserId);

    PipelineDetailResponse pipeline = pipelineService.getPipelineById(response.pipelineId());
    assertThat(pipeline.name()).isEqualTo("API Import #" + testDatasetId);
  }

  /** 기본 트리거 이름에도 데이터셋 이름이 없다(WD-31④ — 파이프라인·트리거 목록에서 숨김 데이터셋 이름 노출). */
  @Test
  void createApiImport_withScheduleAndNoNames_triggerNameHasNoDatasetName() {
    // 예약 트리거 생성은 trigger:write 가 필요하다(WD-251) — 기본 USER 역할에는 없어 그 권한을 가진 역할로 바꾼다
    restrictTestUserTo("trigger:write");
    Map<String, Object> apiConfig = Map.of("url", "https://api.example.com/data", "method", "GET");
    ApiImportRequest request =
        new ApiImportRequest(
            null,
            null,
            apiConfig,
            null,
            "APPEND",
            false,
            new ApiImportRequest.ScheduleConfig("0 6 * * *", null, null));

    ApiImportResponse response =
        apiImportService.createApiImport(testDatasetId, request, testUserId);

    TriggerResponse trigger = triggerService.getTriggers(response.pipelineId()).get(0);
    assertThat(trigger.name()).isEqualTo("API Import #" + testDatasetId + " Schedule");
    assertThat(trigger.name()).doesNotContain("API Import Dataset");
  }

  /** 예약만 켠 API 가져오기를 만들고 그 트리거를 돌려준다(WD-2072 이름 시험용). */
  private TriggerResponse importWithSchedule(String pipelineName, String scheduleName) {
    restrictTestUserTo("trigger:write");
    Map<String, Object> apiConfig = Map.of("url", "https://api.example.com/data", "method", "GET");
    ApiImportResponse response =
        apiImportService.createApiImport(
            testDatasetId,
            new ApiImportRequest(
                pipelineName,
                null,
                apiConfig,
                null,
                "APPEND",
                false,
                new ApiImportRequest.ScheduleConfig("0 6 * * *", scheduleName, null)),
            testUserId);
    return triggerService.getTriggers(response.pipelineId()).get(0);
  }

  /** WD-2072: 보이는 글자가 없는 예약 이름은 주지 않은 것과 같이 기본 트리거 이름을 쓴다. */
  @Test
  void createApiImport_invisibleScheduleName_usesDefaultTriggerName() {
    assertThat(importWithSchedule("수집", "\u200b").name()).isEqualTo("수집 Schedule");
  }

  /** WD-2072: 상한(100자)인 파이프라인 이름으로도 기본 트리거 이름이 컬럼 길이를 넘지 않는다. 91자까지는 자르지 않는다. */
  @Test
  void createApiImport_longPipelineName_defaultTriggerNameFitsColumn() {
    assertThat(importWithSchedule("가".repeat(91), null).name())
        .isEqualTo("가".repeat(91) + " Schedule")
        .hasSize(100);
    assertThat(importWithSchedule("나".repeat(100), null).name())
        .isEqualTo("나".repeat(91) + " Schedule");
  }

  /** WD-2072: 자르는 자리에 이모지가 걸리면 반쪽(DB 가 거부하는 홀 서로게이트)을 남기지 않고 통째로 뺀다. */
  @Test
  void createApiImport_emojiAtCut_isNotSplit() {
    assertThat(importWithSchedule("가".repeat(90) + "\uD83D\uDD25" + "가".repeat(8), null).name())
        .isEqualTo("가".repeat(90) + " Schedule");
  }

  @Test
  void createApiImport_datasetNotFound_throws() {
    // Given
    Map<String, Object> apiConfig =
        Map.of(
            "url", "https://api.example.com/data",
            "method", "GET");

    ApiImportRequest request =
        new ApiImportRequest("Some Pipeline", null, apiConfig, null, "REPLACE", false, null);

    // When / Then
    assertThatThrownBy(() -> apiImportService.createApiImport(999999L, request, testUserId))
        .isInstanceOf(DatasetNotFoundException.class);
  }

  // =========================================================================
  // WD-251: 선택 옵션(즉시 실행·예약)은 직접 경로와 같은 권한을 요구한다
  // =========================================================================

  /**
   * 결함 재현 역할 [dataset:read, data:read, pipeline:read, pipeline:write] 에 추가 권한을 더한 역할만 갖게 한다. USER
   * 역할을 떼므로 판정이 이 역할로만 결정된다. 테스트 트랜잭션 안에서 만들어 롤백으로 사라진다(공유 USER 역할은 건드리지 않는다).
   */
  private void restrictTestUserTo(String... extraPermissions) {
    SecurityFixture fx = new SecurityFixture(dsl, fixtureTransactionTemplate, null);
    fx.removeUserRole(testUserId);
    List<String> codes =
        new java.util.ArrayList<>(
            List.of("dataset:read", "data:read", "pipeline:read", "pipeline:write"));
    codes.addAll(List.of(extraPermissions));
    long roleId =
        fx.createRole("wd251_" + System.nanoTime(), fx.levelId("내부"), codes.toArray(String[]::new));
    fx.assignRole(testUserId, roleId);
  }

  /** 이 사용자가 만든 파이프라인·그 트리거·이 사용자 이름의 실행 행 수 — 전역 카운트가 아니라 이 사용자로 범위를 좁힌다. */
  private long[] rowsCreatedByTestUser() {
    long pipelines = dsl.fetchCount(PIPELINE, PIPELINE.CREATED_BY.eq(testUserId));
    long triggers =
        dsl.fetchCount(
            PIPELINE_TRIGGER,
            PIPELINE_TRIGGER.PIPELINE_ID.in(
                dsl.select(PIPELINE.ID).from(PIPELINE).where(PIPELINE.CREATED_BY.eq(testUserId))));
    long executions =
        dsl.fetchCount(PIPELINE_EXECUTION, PIPELINE_EXECUTION.EXECUTED_BY.eq(testUserId));
    return new long[] {pipelines, triggers, executions};
  }

  private ApiImportRequest optionRequest(boolean executeImmediately, String cron) {
    Map<String, Object> apiConfig = Map.of("url", "https://api.example.com/data", "method", "GET");
    ApiImportRequest.ScheduleConfig schedule =
        cron == null ? null : new ApiImportRequest.ScheduleConfig(cron, null, null);
    return new ApiImportRequest(
        "WD-251 Pipeline", null, apiConfig, null, "REPLACE", executeImmediately, schedule);
  }

  @Test
  void createApiImport_executeImmediatelyWithoutPipelineExecute_forbiddenAndCreatesNothing() {
    restrictTestUserTo();

    assertThatThrownBy(
            () ->
                apiImportService.createApiImport(
                    testDatasetId, optionRequest(true, null), testUserId))
        .isInstanceOf(AccessDeniedException.class)
        .hasMessageContaining("이 작업을 할 권한이 없습니다")
        .hasMessageContaining("pipeline:execute");

    // 파이프라인·트리거·실행 어느 것도 만들어지지 않는다(부분 생성 금지)
    assertThat(rowsCreatedByTestUser()).containsExactly(0L, 0L, 0L);
  }

  @Test
  void createApiImport_scheduleWithoutTriggerWrite_forbiddenAndCreatesNothing() {
    restrictTestUserTo();

    assertThatThrownBy(
            () ->
                apiImportService.createApiImport(
                    testDatasetId, optionRequest(false, "0 6 * * *"), testUserId))
        .isInstanceOf(AccessDeniedException.class)
        .hasMessageContaining("이 작업을 할 권한이 없습니다")
        .hasMessageContaining("trigger:write");

    assertThat(rowsCreatedByTestUser()).containsExactly(0L, 0L, 0L);
  }

  @Test
  void createApiImport_scheduleWithTriggerWriteButExecuteWithout_forbiddenAndCreatesNothing() {
    // 예약 권한만 있고 실행 권한이 없으면, 앞의 예약 확인을 통과해도 아무것도 만들지 않고 거부한다
    restrictTestUserTo("trigger:write");

    assertThatThrownBy(
            () ->
                apiImportService.createApiImport(
                    testDatasetId, optionRequest(true, "0 6 * * *"), testUserId))
        .isInstanceOf(AccessDeniedException.class)
        .hasMessageContaining("pipeline:execute");

    assertThat(rowsCreatedByTestUser()).containsExactly(0L, 0L, 0L);
  }

  @Test
  void createApiImport_noOptions_pipelineWriteOnly_succeeds() {
    // 즉시 실행·예약을 둘 다 요청하지 않으면 pipeline:write 만으로 만든다. 빈 cron 은 예전처럼 예약 없음으로 본다.
    restrictTestUserTo();

    ApiImportResponse response =
        apiImportService.createApiImport(testDatasetId, optionRequest(false, " "), testUserId);

    assertThat(response.pipelineId()).isNotNull();
    assertThat(response.triggerId()).isNull();
    assertThat(response.executionId()).isNull();
    assertThat(rowsCreatedByTestUser()).containsExactly(1L, 0L, 0L);
  }

  @Test
  void createApiImport_withExecuteAndTriggerPermissions_executesAndSchedules() {
    // 양성 대조: 같은 역할에 두 권한을 더하면 기존 동작대로 실행·예약이 모두 만들어진다
    restrictTestUserTo("pipeline:execute", "trigger:write");

    ApiImportResponse response =
        apiImportService.createApiImport(
            testDatasetId, optionRequest(true, "0 6 * * *"), testUserId);

    assertThat(response.pipelineId()).isNotNull();
    assertThat(response.triggerId()).isNotNull();
    assertThat(response.executionId()).isNotNull();
    assertThat(rowsCreatedByTestUser()).containsExactly(1L, 1L, 1L);
  }
}
