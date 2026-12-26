package com.smartfirehub.securitylevel;

import static com.smartfirehub.jooq.Tables.DATASET;
import static org.assertj.core.api.Assertions.assertThat;
import static org.jooq.impl.DSL.field;
import static org.jooq.impl.DSL.name;
import static org.jooq.impl.DSL.table;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;

import com.smartfirehub.dataset.dto.CreateDatasetRequest;
import com.smartfirehub.dataset.dto.DatasetColumnRequest;
import com.smartfirehub.dataset.service.DatasetService;
import com.smartfirehub.global.security.InternalCallHeaders;
import com.smartfirehub.global.security.JwtTokenProvider;
import com.smartfirehub.global.tenant.DataSchema;
import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.pipeline.dto.CreatePipelineRequest;
import com.smartfirehub.pipeline.dto.PipelineStepRequest;
import com.smartfirehub.pipeline.dto.UpdatePipelineRequest;
import com.smartfirehub.pipeline.service.PipelineExecutionService;
import com.smartfirehub.pipeline.service.PipelineService;
import com.smartfirehub.securitylevel.access.DatasetAccessGuard;
import com.smartfirehub.support.IntegrationTestBase;
import com.smartfirehub.support.PipelineTestCleanup;
import com.smartfirehub.support.SecurityFixture;
import com.smartfirehub.support.TenantRlsTestSupport;
import java.util.ArrayList;
import java.util.List;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.http.MediaType;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * WD-2043: SQL 스텝이 읽던 데이터셋이 삭제되면, 지울 때의 등급을 볼 수 있던 조회자에게는 스텝 원문·실행 오류가 보이고(그래야 SQL 을 고칠 수 있다) 볼 수
 * 없던 조회자에게는 계속 가려지는지를 HTTP 응답으로 확인한다. 저장 403 은 구분 불가 문구 그대로여야 한다.
 */
@AutoConfigureMockMvc
class DeletedDatasetStepScriptTest extends IntegrationTestBase {

  @Autowired private MockMvc mockMvc;
  @Autowired private DSLContext dsl;
  @Autowired private PasswordEncoder encoder;
  @Autowired private JwtTokenProvider jwt;
  @Autowired private ObjectMapper om;
  @Autowired private DatasetService datasetService;
  @Autowired private PipelineService pipelineService;
  @Autowired private PipelineExecutionService executionService;

  @Value("${agent.internal-token}")
  private String internalToken;

  private SecurityFixture fx;
  private final List<Long> users = new ArrayList<>();
  private final List<Long> roles = new ArrayList<>();
  private final List<Long> pipelines = new ArrayList<>();
  private final List<Long> datasets = new ArrayList<>();
  private String m;
  private long owner;

  @BeforeEach
  void setUp() {
    fx = new SecurityFixture(dsl, fixtureTransactionTemplate, encoder);
    m = "dds" + System.nanoTime();
    owner = fx.createUser("dds_owner");
    users.add(owner);
  }

  @AfterEach
  void tearDown() throws InterruptedException {
    TenantContext.set(DEFAULT_TEST_TENANT_ID);
    PipelineTestCleanup.awaitIdleAndDelete(
        dsl,
        fixtureTransactionTemplate,
        DEFAULT_TEST_TENANT_ID,
        pipelineService,
        pipelines,
        60_000);
    datasets.forEach(
        id -> {
          try {
            datasetService.deleteDataset(id);
          } catch (Exception ignored) {
            // 테스트가 이미 지운 데이터셋 — 정리 대상이 아니다.
          }
        });
    // 삭제 기록은 데이터셋 삭제가 남기므로, 공유 DB 에 쌓이지 않게 마지막에 지운다.
    inTenantFixture(
        () -> dsl.execute("DELETE FROM deleted_dataset_table WHERE table_name LIKE ?", m + "%"));
    users.forEach(fx::deleteUser);
    roles.forEach(fx::deleteRole);
  }

  @Test
  void deletedInput_clearedViewer_seesScript() throws Exception {
    Table input = tableAt("민감", "sec");
    String sql = selectFrom(input);
    long p = pipeline(userAt("민감"), sql);
    datasetService.deleteDataset(input.id());

    JsonNode step = stepOf(p, userAt("민감"));
    assertThat(step.get("scriptMasked").asBoolean()).isFalse();
    assertThat(step.get("scriptContent").asText()).isEqualTo(sql);
  }

  @Test
  void deletedInput_lowerViewer_stillMasked() throws Exception {
    Table input = tableAt("민감", "sec");
    long p = pipeline(userAt("민감"), selectFrom(input));
    datasetService.deleteDataset(input.id());

    assertMasked(p, userAt("공개"), input.name());
  }

  /** 기록 없는 이름(V183 이전에 지운 데이터셋)은 당시 등급을 알 수 없어 테넌트 관리자만 본다. */
  @Test
  void deletedInput_noRecord_adminOnly() throws Exception {
    Table input = tableAt("민감", "sec");
    String sql = selectFrom(input);
    long p = pipeline(userAt("민감"), sql);
    datasetService.deleteDataset(input.id());
    inTenantFixture(
        () -> dsl.execute("DELETE FROM deleted_dataset_table WHERE table_name = ?", input.name()));

    long admin = fx.createUser("dds_admin");
    users.add(admin);
    fx.assignRole(admin, adminRoleId());
    assertThat(stepOf(p, admin).get("scriptContent").asText()).isEqualTo(sql);
    assertMasked(p, userAt("민감"), input.name());
  }

  @Test
  void deletedInput_clearedEditor_canReplaceSql() throws Exception {
    Table input = tableAt("민감", "sec");
    Table other = tableAt("공개", "other");
    long editor = userAt("민감");
    long p = pipeline(editor, selectFrom(input));
    datasetService.deleteDataset(input.id());

    String newSql = selectFrom(other);
    MockHttpServletResponse r = save(p, editor, newSql);
    assertThat(r.getStatus()).as(r.getContentAsString()).isEqualTo(200);
    JsonNode step = stepOf(p, editor);
    assertThat(step.get("scriptMasked").asBoolean()).isFalse();
    assertThat(step.get("scriptContent").asText()).isEqualTo(newSql);
  }

  /** 저장 403 은 원문이 보이는 편집자에게도 구분 불가 문구 그대로다. */
  @Test
  void deletedInput_resaveUnchanged_rejectedWithGenericMessage() throws Exception {
    Table input = tableAt("민감", "sec");
    String sql = selectFrom(input);
    long editor = userAt("민감");
    long p = pipeline(editor, sql);
    datasetService.deleteDataset(input.id());

    MockHttpServletResponse r = save(p, editor, sql);
    assertThat(r.getStatus()).as(r.getContentAsString()).isEqualTo(403);
    JsonNode body = om.readTree(r.getContentAsString());
    assertThat(body.get("code").asText()).isEqualTo(DatasetAccessGuard.SQL_ACCESS_DENIED_CODE);
    assertThat(body.get("message").asText())
        .isEqualTo(DatasetAccessGuard.SQL_ACCESS_DENIED_MESSAGE);
  }

  @Test
  void deletedInput_run_errorNamesMissingTable() throws Exception {
    Table input = tableAt("민감", "sec");
    long runner = userAt("민감");
    long p = pipeline(runner, selectFrom(input));
    datasetService.deleteDataset(input.id());
    long exec = failedRun(p, runner);
    String url = executionUrl(p, exec);

    String expected = DatasetAccessGuard.missingTablesMessage(List.of(input.name()));
    assertThat(stepError(url, runner)).isEqualTo(expected);
    assertThat(stepError(url, userAt("민감"))).isEqualTo(expected);
    assertThat(stepError(url, userAt("공개"))).isEqualTo(PipelineService.WITHHELD_STEP_ERROR_MESSAGE);
  }

  /** 볼 수 없던 실행 주체가 돌리면 저장되는 오류(다른 조회자도 읽는다)에 테이블 이름이 남지 않는다. */
  @Test
  void deletedInput_runByLowerRunner_storedErrorHasNoTableName() throws Exception {
    Table input = tableAt("민감", "sec");
    long p = pipeline(userAt("민감"), selectFrom(input));
    datasetService.deleteDataset(input.id());
    long exec = failedRun(p, userAt("공개"));

    String stored =
        inTenantFixture(
            () ->
                dsl.fetchOne(
                        "SELECT error_message FROM pipeline_step_execution WHERE execution_id = ?",
                        exec)
                    .get(0, String.class));
    assertThat(stored).isEqualTo(DatasetAccessGuard.SQL_ACCESS_DENIED_MESSAGE);
  }

  /** 삭제된 테이블을 볼 자격이 있어도, 함께 읽는 살아 있는 데이터셋을 못 보면 가린다. */
  @Test
  void hiddenAndDeletedInputs_masked() throws Exception {
    Table hidden = tableAt("민감", "sec");
    Table deleted = tableAt("공개", "pub");
    long p =
        pipeline(
            userAt("민감"),
            "SELECT a.v FROM " + hidden.qualified() + " a, " + deleted.qualified() + " b");
    datasetService.deleteDataset(deleted.id());

    assertMasked(p, userAt("공개"), hidden.name());
    // 양성 대조 — 둘 다 볼 수 있던 자격에게는 보인다.
    assertThat(stepOf(p, userAt("민감")).get("scriptMasked").asBoolean()).isFalse();
  }

  /** AI 대행 요청은 삭제된 테이블의 AI 노출 정책을 알 수 없으므로 오류 원문을 외부 LLM 으로 보내지 않는다. */
  @Test
  void deletedInput_aiRequest_masksRunError() throws Exception {
    Table input = tableAt("공개", "pub");
    long runner = userAt("민감");
    long p = pipeline(runner, selectFrom(input));
    datasetService.deleteDataset(input.id());
    String url = executionUrl(p, failedRun(p, runner));

    assertThat(
            perform(asAiFor(get(url), runner))
                .get("stepExecutions")
                .get(0)
                .get("errorMessage")
                .asText())
        .isEqualTo(PipelineService.WITHHELD_STEP_ERROR_MESSAGE);
    // 양성 대조 — 같은 사람의 웹 요청은 원문.
    assertThat(stepError(url, runner))
        .isEqualTo(DatasetAccessGuard.missingTablesMessage(List.of(input.name())));
  }

  /**
   * 실패한 실행 뒤 SQL 을 볼 수 있는 데이터셋으로 고쳐도, 옛 실행 오류에 실린 삭제 테이블 이름은 그 데이터셋을 볼 수 없던 조회자에게 드러나지 않는다 — 조회 판정이
   * 현재 SQL 만 보면 샌다.
   */
  @Test
  void deletedInput_sqlReplaced_oldRunErrorStillMasked() throws Exception {
    Table input = tableAt("민감", "sec");
    Table other = tableAt("공개", "other");
    long runner = userAt("민감");
    String url = replacedAfterFailedRun(input, other, runner);

    assertRunMasked(url, userAt("공개"), input.name());
    // 양성 대조 — 삭제 기록의 등급을 볼 수 있는 자격은 계속 원문.
    assertThat(stepError(url, runner))
        .isEqualTo(DatasetAccessGuard.missingTablesMessage(List.of(input.name())));
  }

  /** 같은 이름으로 공개 데이터셋을 다시 만들어도 옛 실행 오류에는 옛 삭제 기록의 등급을 요구한다. */
  @Test
  void deletedInput_sameNameRecreatedAsPublic_oldRunErrorStillMasked() throws Exception {
    Table input = tableAt("민감", "sec");
    Table other = tableAt("공개", "other");
    long runner = userAt("민감");
    String url = replacedAfterFailedRun(input, other, runner);
    // HTTP 요청이 끝나며 테스트 스레드의 테넌트 컨텍스트가 지워지므로 다시 잡는다.
    TenantContext.set(DEFAULT_TEST_TENANT_ID);
    tableAt("공개", "sec");

    assertRunMasked(url, userAt("공개"), input.name());
    assertThat(stepError(url, runner))
        .isEqualTo(DatasetAccessGuard.missingTablesMessage(List.of(input.name())));
  }

  /** SQL 을 고친 뒤에도 AI 대행 요청에는 삭제 테이블 이름이 든 옛 오류를 보내지 않는다. */
  @Test
  void deletedInput_sqlReplaced_aiRequest_masksOldRunError() throws Exception {
    Table input = tableAt("공개", "pub");
    Table other = tableAt("공개", "other");
    long runner = userAt("민감");
    String url = replacedAfterFailedRun(input, other, runner);

    JsonNode detail = perform(asAiFor(get(url), runner));
    assertThat(detail.get("stepExecutions").get(0).get("errorMessage").asText())
        .isEqualTo(PipelineService.WITHHELD_STEP_ERROR_MESSAGE);
    assertThat(detail.toString()).doesNotContain(input.name());
  }

  /** 출력 데이터셋 없이 삭제된 테이블에 DML 로 쓰는 스텝도 삭제 기록의 등급으로 판정한다. */
  @Test
  void deletedDmlTarget_noOutput_judgedByDeletedLevel() throws Exception {
    Table target = tableAt("민감", "sec");
    String sql = "DELETE FROM " + target.qualified();
    long p = pipeline(userAt("민감"), sql);
    datasetService.deleteDataset(target.id());

    JsonNode step = stepOf(p, userAt("민감"));
    assertThat(step.get("scriptMasked").asBoolean()).isFalse();
    assertThat(step.get("scriptContent").asText()).isEqualTo(sql);
    assertMasked(p, userAt("공개"), target.name());
  }

  /** 민감 데이터셋을 지워 실행이 실패한 뒤 SQL 을 다른 데이터셋으로 고친다. 반환은 옛 실행의 URL. */
  private String replacedAfterFailedRun(Table input, Table other, long runner) throws Exception {
    long p = pipeline(runner, selectFrom(input));
    datasetService.deleteDataset(input.id());
    long exec = failedRun(p, runner);
    MockHttpServletResponse r = save(p, runner, selectFrom(other));
    assertThat(r.getStatus()).as(r.getContentAsString()).isEqualTo(200);
    return executionUrl(p, exec);
  }

  /** 실행 상세의 스텝 오류가 가림 문구이고 응답 본문 어디에도 테이블 이름이 없다. */
  private void assertRunMasked(String url, long viewer, String tableName) throws Exception {
    JsonNode detail = getJson(url, viewer);
    assertThat(detail.get("stepExecutions").get(0).get("errorMessage").asText())
        .isEqualTo(PipelineService.WITHHELD_STEP_ERROR_MESSAGE);
    assertThat(detail.toString()).doesNotContain(tableName);
  }

  /** 내부 토큰 + 대행 헤더 — AI 에이전트가 그 사용자를 대신해 보내는 요청. */
  private MockHttpServletRequestBuilder asAiFor(MockHttpServletRequestBuilder b, long userId) {
    return b.header("Authorization", "Internal " + internalToken)
        .header(InternalCallHeaders.ON_BEHALF_OF, String.valueOf(userId))
        .header(InternalCallHeaders.ON_BEHALF_OF_TENANT, String.valueOf(DEFAULT_TEST_TENANT_ID));
  }

  /** 픽스처 테이블 — 데이터셋 id, 물리 테이블 이름, 스키마 한정 이름. */
  private record Table(long id, String name, String qualified) {}

  private Table tableAt(String level, String suffix) {
    String t = m + "_" + suffix;
    long id =
        datasetService
            .createDataset(
                new CreateDatasetRequest(
                    t,
                    t,
                    null,
                    null,
                    "TABLE",
                    "SOURCE",
                    List.of(
                        new DatasetColumnRequest("v", "v", "TEXT", null, true, false, null, false)),
                    null),
                owner)
            .id();
    datasets.add(id);
    TenantRlsTestSupport.runInTenantTransaction(
        fixtureTransactionTemplate,
        DEFAULT_TEST_TENANT_ID,
        () ->
            dsl.update(DATASET)
                .set(DATASET.SECURITY_LEVEL_ID, fx.levelId(level))
                .where(DATASET.ID.eq(id))
                .execute());
    return new Table(id, t, DataSchema.qualify(t));
  }

  private static String selectFrom(Table t) {
    return "SELECT v FROM " + t.qualified();
  }

  /** 기본 USER 역할을 떼고 지정 등급 자격의 역할 하나만 가진 사용자. */
  private long userAt(String level) {
    long uid = fx.createUser("dds_u");
    users.add(uid);
    fx.removeUserRole(uid);
    long rid =
        fx.createRole(
            "dds_r_" + System.nanoTime(),
            fx.levelId(level),
            "pipeline:read",
            "pipeline:write",
            "pipeline:execute");
    roles.add(rid);
    fx.assignRole(uid, rid);
    return uid;
  }

  private long adminRoleId() {
    return inTenantFixture(
        () ->
            dsl.select(field(name("role", "id"), Long.class))
                .from(table(name("role")))
                .where(field(name("role", "name"), String.class).eq("ADMIN"))
                .fetchSingle(field(name("role", "id"), Long.class)));
  }

  private static PipelineStepRequest step(String sql) {
    return new PipelineStepRequest("step", null, "SQL", sql, null, null, null, "REPLACE");
  }

  private long pipeline(long editor, String sql) {
    long id =
        pipelineService
            .createPipeline(
                new CreatePipelineRequest(
                    "DDS " + System.nanoTime(), "WD-2043 TC", List.of(step(sql))),
                editor)
            .id();
    pipelines.add(id);
    return id;
  }

  private String bearer(long uid) {
    return "Bearer " + jwt.generateAccessToken(uid, "dds" + uid, DEFAULT_TEST_TENANT_ID);
  }

  private JsonNode perform(MockHttpServletRequestBuilder b) throws Exception {
    MockHttpServletResponse r = mockMvc.perform(b).andReturn().getResponse();
    r.setCharacterEncoding("UTF-8");
    assertThat(r.getStatus()).as(r.getContentAsString()).isEqualTo(200);
    return om.readTree(r.getContentAsString());
  }

  private JsonNode getJson(String url, long viewer) throws Exception {
    return perform(get(url).header("Authorization", bearer(viewer)));
  }

  /** 파이프라인 상세의 첫 스텝. */
  private JsonNode stepOf(long pipelineId, long viewer) throws Exception {
    return getJson("/api/v1/pipelines/" + pipelineId, viewer).get("steps").get(0);
  }

  /** 상세 원문이 가려지고 응답 본문 어디에도 테이블 이름이 없다. */
  private void assertMasked(long pipelineId, long viewer, String tableName) throws Exception {
    JsonNode detail = getJson("/api/v1/pipelines/" + pipelineId, viewer);
    JsonNode step = detail.get("steps").get(0);
    assertThat(step.get("scriptMasked").asBoolean()).isTrue();
    assertThat(step.get("scriptContent").isNull()).isTrue();
    assertThat(detail.toString()).doesNotContain(tableName);
  }

  private MockHttpServletResponse save(long pipelineId, long editor, String sql) throws Exception {
    String pipelineName = getJson("/api/v1/pipelines/" + pipelineId, editor).get("name").asText();
    MockHttpServletResponse r =
        mockMvc
            .perform(
                put("/api/v1/pipelines/" + pipelineId)
                    .header("Authorization", bearer(editor))
                    .contentType(MediaType.APPLICATION_JSON)
                    .content(
                        om.writeValueAsString(
                            new UpdatePipelineRequest(
                                pipelineName, "WD-2043 TC", true, List.of(step(sql))))))
            .andReturn()
            .getResponse();
    r.setCharacterEncoding("UTF-8");
    return r;
  }

  private static String executionUrl(long pipelineId, long executionId) {
    return "/api/v1/pipelines/" + pipelineId + "/executions/" + executionId;
  }

  private String stepError(String url, long viewer) throws Exception {
    return getJson(url, viewer).get("stepExecutions").get(0).get("errorMessage").asText();
  }

  /** 실행하고 FAILED 로 끝나기를 기다린다. 반환은 실행 id. */
  private long failedRun(long pipelineId, long runner) throws InterruptedException {
    long executionId = executionService.executePipeline(pipelineId, runner);
    long deadline = System.currentTimeMillis() + 60_000;
    String status = null;
    while (System.currentTimeMillis() < deadline) {
      status =
          inTenantFixture(
              () ->
                  dsl.fetchOne("SELECT status FROM pipeline_execution WHERE id = ?", executionId)
                      .get(0, String.class));
      if ("COMPLETED".equals(status) || "FAILED".equals(status)) {
        break;
      }
      Thread.sleep(100);
    }
    assertThat(status).isEqualTo("FAILED");
    return executionId;
  }
}
