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
import com.smartfirehub.embedding.config.EmbeddingConfigService;
import com.smartfirehub.global.datastore.DataStoreDb;
import com.smartfirehub.global.security.InternalCallHeaders;
import com.smartfirehub.global.security.JwtTokenProvider;
import com.smartfirehub.global.tenant.DataSchema;
import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.pipeline.dto.CreatePipelineRequest;
import com.smartfirehub.pipeline.dto.PipelineStepRequest;
import com.smartfirehub.pipeline.dto.UpdatePipelineRequest;
import com.smartfirehub.pipeline.service.PipelineExecutionService;
import com.smartfirehub.pipeline.service.PipelineService;
import com.smartfirehub.securitylevel.access.ClearanceResolver;
import com.smartfirehub.securitylevel.dto.ChangeDatasetLevelRequest;
import com.smartfirehub.securitylevel.service.DatasetSecurityService;
import com.smartfirehub.settings.model.AiCredentialSlot;
import com.smartfirehub.settings.repository.TenantSettingsRepository;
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
 * WD-2065: 옛 실행의 원문 오류·로그 공개가 지금 스텝 정의가 아니라 그 실행이 다룬 데이터셋(지금 등급, 지워졌으면 기록 등급과 삭제 기록)으로 판정되는지를 HTTP
 * 응답으로 확인한다. 기록이 없는 옛 실행은 지금 판정에 "실행 뒤 고쳐지지 않음"이 더해진다.
 *
 * <p>조회자는 실행 주체가 아닌 공개 자격(low)과 민감 자격(cleared) 사용자다. 실패 SQL 은 행 값을 PG 오류 원문에 싣는 정수 캐스트라, 원문이 새면 행
 * 값(MARK)이 응답에 보인다.
 */
@AutoConfigureMockMvc
class StepExecutionDatasetExposureTest extends IntegrationTestBase {

  private static final String MARK = "SECRETVALUE42";

  @Autowired private MockMvc mockMvc;
  @Autowired private DSLContext dsl;
  @Autowired @DataStoreDb private DSLContext dataDsl;
  @Autowired private PasswordEncoder encoder;
  @Autowired private JwtTokenProvider jwt;
  @Autowired private ObjectMapper om;
  @Autowired private DatasetService datasetService;
  @Autowired private PipelineService pipelineService;
  @Autowired private PipelineExecutionService executionService;
  @Autowired private TenantSettingsRepository tenantSettings;
  @Autowired private DatasetSecurityService datasetSecurityService;
  @Autowired private ClearanceResolver clearanceResolver;

  @Value("${agent.internal-token}")
  private String internalToken;

  private SecurityFixture fx;
  private final List<Long> users = new ArrayList<>();
  private final List<Long> roles = new ArrayList<>();
  private final List<Long> pipelines = new ArrayList<>();
  private final List<Long> datasets = new ArrayList<>();
  private String m;
  private long owner;
  private long runner;
  private long low;
  private long cleared;

  @BeforeEach
  void setUp() {
    fx = new SecurityFixture(dsl, fixtureTransactionTemplate, encoder);
    m = "sede" + System.nanoTime();
    owner = fx.createUser("sede_owner");
    users.add(owner);
    runner = userAt("민감");
    low = userAt("공개");
    cleared = userAt("민감");
    // 공유 DB 에 남은 자체 호스팅 선언이 있으면 민감이 AI 허용이 돼 AI 가림 단언이 공허해진다.
    clearHosting();
  }

  @AfterEach
  void tearDown() throws InterruptedException {
    TenantContext.set(DEFAULT_TEST_TENANT_ID);
    clearHosting();
    List<Long> temps = new ArrayList<>();
    for (long p : pipelines) {
      temps.addAll(temps(p));
    }
    PipelineTestCleanup.awaitIdleAndDelete(
        dsl,
        fixtureTransactionTemplate,
        DEFAULT_TEST_TENANT_ID,
        pipelineService,
        pipelines,
        60_000);
    temps.forEach(this::deleteQuietly);
    datasets.forEach(this::deleteQuietly);
    // 삭제 기록은 데이터셋 삭제가 남기므로, 공유 DB 에 쌓이지 않게 마지막에 지운다.
    inTenantFixture(
        () -> dsl.execute("DELETE FROM deleted_dataset_table WHERE table_name LIKE ?", m + "%"));
    users.forEach(fx::deleteUser);
    roles.forEach(fx::deleteRole);
  }

  // ── 스텝을 고쳐도 판정이 바뀌지 않는다 ─────────────────────────────────────

  @Test
  void editedToPublic_oldRunStaysMasked() throws Exception {
    Table sec = tableAt("민감", "sec");
    Table pub = tableAt("공개", "pub");
    // 출력 없는 DML — 옛 TEMP 출력이 대신 가려 주지 않아, 판정 근거가 기록뿐이다.
    long p = pipeline(sql("step", failingDml(sec)));
    String url = url(p, failedRun(p));

    save(p, sql("step", "SELECT v FROM " + pub.qualified()));

    assertStepMasked(url, low, "step");
    // 공개 자격의 응답 본문 어디에도 행 값이 없다(실행 전체 오류 포함).
    assertThat(webJson(url, low).toString()).doesNotContain(MARK);
    assertStepRaw(url, cleared, "step");
  }

  @Test
  void editedToSensitive_publicRunStaysVisible() throws Exception {
    Table pub = tableAt("공개", "pub");
    Table sec = tableAt("민감", "sec");
    long p = pipeline(sql("step", failingSelect(pub)));
    String url = url(p, failedRun(p));
    assertStepRaw(url, low, "step");

    save(p, sql("step", "SELECT v FROM " + sec.qualified()));

    assertStepRaw(url, low, "step");
  }

  /** 스텝 순서를 바꾸거나 스텝을 지워 옛 실행의 stepId 가 현재 정의에 없어도 기록으로 판정한다. */
  @Test
  void stepDeletedOrReordered_verdictUnchanged() throws Exception {
    Table sec = tableAt("민감", "sec");
    Table pub = tableAt("공개", "pub");
    PipelineStepRequest ok = sql("ok", "SELECT v FROM " + pub.qualified());
    long p = pipeline(ok, sql("bad", failingSelect(sec)));
    String url = url(p, failedRun(p));
    assertStepMasked(url, low, "bad");

    save(p, sql("bad", failingSelect(sec)), ok);
    assertStepMasked(url, low, "bad");
    assertStepRaw(url, cleared, "bad");

    save(p, ok);
    assertStepMasked(url, low, "bad");
    assertStepRaw(url, cleared, "bad");
  }

  @Test
  void stepReference_verdictUnchanged() throws Exception {
    Table sec = tableAt("민감", "sec");
    Table pub = tableAt("공개", "pub");
    PipelineStepRequest second =
        dependent("s2", "SELECT CAST(v AS integer) AS n FROM {{#1}}", "s1");
    long p = pipeline(sql("s1", "SELECT v FROM " + sec.qualified()), second);
    String url = url(p, failedRun(p));
    assertStepMasked(url, low, "s2");
    assertStepRaw(url, cleared, "s2");

    save(p, sql("s1", "SELECT v FROM " + pub.qualified()), second);

    assertStepMasked(url, low, "s2");
    assertStepRaw(url, cleared, "s2");

    // 참조 자체를 없애고 공개 테이블만 읽게 고쳐도 옛 실행이 참조로 읽은 데이터셋이 판정 근거다.
    save(
        p,
        sql("s1", "SELECT v FROM " + pub.qualified()),
        dependent("s2", "SELECT v FROM " + pub.qualified(), "s1"));

    assertStepMasked(url, low, "s2");
    assertStepRaw(url, cleared, "s2");
  }

  // ── 지금 등급·삭제 ────────────────────────────────────────────────

  @Test
  void levelRaised_masks() throws Exception {
    Table pub = tableAt("공개", "pub");
    long p = pipeline(sql("step", failingSelect(pub)));
    String url = url(p, failedRun(p));
    assertStepRaw(url, low, "step");

    setLevel(pub.id(), "민감");

    assertStepMasked(url, low, "step");
    assertStepRaw(url, cleared, "step");
  }

  /** 출력 없는 DML 스텝 — 기록은 입력(쓰기 대상) 하나라 그 등급을 내리면 공개 자격에게도 보인다. */
  @Test
  void levelLowered_reveals() throws Exception {
    Table sec = tableAt("민감", "sec");
    long p = pipeline(sql("step", failingDml(sec)));
    String url = url(p, failedRun(p));
    assertStepMasked(url, low, "step");

    setLevel(sec.id(), "공개");

    assertStepRaw(url, low, "step");
  }

  @Test
  void sensitiveDeleted_staysMasked() throws Exception {
    Table sec = tableAt("민감", "sec");
    Table pub = tableAt("공개", "pub");
    long p = pipeline(sql("step", failingDml(sec)));
    String url = url(p, failedRun(p));
    deleteDataset(sec.id());
    assertStepMasked(url, low, "step");
    assertStepRaw(url, cleared, "step");

    save(p, sql("step", "SELECT v FROM " + pub.qualified()));

    assertStepMasked(url, low, "step");
    assertStepRaw(url, cleared, "step");
  }

  @Test
  void sameNameRecreatedPublic_staysMasked() throws Exception {
    Table sec = tableAt("민감", "sec");
    long p = pipeline(sql("step", failingDml(sec)));
    String url = url(p, failedRun(p));
    deleteDataset(sec.id());
    tableAt("공개", "sec");

    assertStepMasked(url, low, "step");
    assertStepRaw(url, cleared, "step");
  }

  /** TEMP 처럼 삭제 기록 없이 지워진 데이터셋은 기록 등급만으로 판정한다(관리자 전용으로 좁아지지 않는다). */
  @Test
  void tempDeleted_staysMasked() throws Exception {
    Table sec = tableAt("민감", "sec");
    long p = pipeline(sql("step", failingSelect(sec)));
    String url = url(p, failedRun(p));
    // 입력을 공개로 내려 민감 근거가 TEMP 기록 하나만 남게 한다.
    setLevel(sec.id(), "공개");
    assertThat(temps(p)).hasSize(1);
    long temp = temps(p).get(0);
    String tempName =
        inTenantFixture(
            () ->
                dsl.select(DATASET.TABLE_NAME)
                    .from(DATASET)
                    .where(DATASET.ID.eq(temp))
                    .fetchSingle(DATASET.TABLE_NAME));
    deleteDataset(temp);
    inTenantFixture(
        () -> dsl.execute("DELETE FROM deleted_dataset_table WHERE table_name = ?", tempName));

    assertStepMasked(url, low, "step");
    assertStepRaw(url, cleared, "step");
  }

  /** TEMP 등급을 사람이 올린 뒤 그 스텝을 지워 TEMP 가 사라져도, 올린 등급으로 가려진다. */
  @Test
  void tempRaisedThenStepDeleted_staysMasked() throws Exception {
    Table pub = tableAt("공개", "pub");
    long p = failingSecondStep(pub);
    String url = url(p, failedRun(p));
    assertStepRaw(url, low, "s2");

    changeTempLevels(p, "민감", null);
    assertStepMasked(url, low, "s2");

    save(p, sql("only", "SELECT v FROM " + pub.qualified()));
    assertThat(temps(p)).as("스텝을 지우면 TEMP 도 지워진다").isEmpty();

    assertStepMasked(url, low, "s2");
    assertStepRaw(url, cleared, "s2");
  }

  /** 시스템이나 직접 변경으로 오른 등급도 지울 때 남는다 — 사람이 올릴 때 남긴 기록에 기대지 않는다. */
  @Test
  void tempRaisedOutsideChangeLevel_deleted_staysMasked() throws Exception {
    long p = failingSecondStep(tableAt("공개", "pub"));
    String url = url(p, failedRun(p));
    List<Long> temps = temps(p);
    temps.forEach(t -> setLevel(t, "민감"));

    temps.forEach(this::deleteDataset);

    assertStepMasked(url, low, "s2");
    assertStepRaw(url, cleared, "s2");
  }

  /** TEMP 등급을 사람이 올린 뒤, 다음 실행이 TEMP 를 다시 만들며 등급을 낮춰도 옛 오류는 올린 등급으로 가려진다. */
  @Test
  void tempRaisedThenRebuilt_staysMasked() throws Exception {
    Table pub = tableAt("공개", "pub");
    long p = failingSecondStep(pub);
    String url = url(p, failedRun(p));
    changeTempLevels(p, "민감", null);

    // 열 이름이 달라져 TEMP 를 다시 만든다.
    save(
        p,
        sql("s1", "SELECT v AS w FROM " + pub.qualified()),
        dependent("s2", "SELECT w FROM {{#1}}", "s1"));
    completedRun(p);

    assertStepMasked(url, low, "s2");
    assertStepRaw(url, cleared, "s2");
  }

  /** 사람이 올렸다가 다시 내린 등급은 남지 않는다 — 지운 뒤에도 실행 때 등급대로 보인다. */
  @Test
  void tempRaisedThenLoweredThenDeleted_reveals() throws Exception {
    long p = failingSecondStep(tableAt("공개", "pub"));
    String url = url(p, failedRun(p));
    changeTempLevels(p, "민감", null);
    changeTempLevels(p, "공개", "시험에서 사람이 등급을 내립니다");

    temps(p).forEach(this::deleteDataset);

    assertStepRaw(url, low, "s2");
  }

  /** 실행 때 등급이 더 엄하면, 등급을 내린 뒤 지워도 실행 때 등급으로 판정한다. */
  @Test
  void tempLoweredThenDeleted_keepsRecordedLevel() throws Exception {
    Table sec = tableAt("민감", "sec");
    long p = failingSecondStep(sec);
    String url = url(p, failedRun(p));
    setLevel(sec.id(), "공개");
    List<Long> temps = temps(p);
    temps.forEach(t -> setLevel(t, "공개"));

    temps.forEach(this::deleteDataset);

    assertStepMasked(url, low, "s2");
    assertStepRaw(url, cleared, "s2");
  }

  /** 지워진 데이터셋의 기록 등급까지 지워져(NULL) 알 수 없으면 테넌트 관리자만 본다. */
  @Test
  void deletedAndLevelRemoved_adminOnly() throws Exception {
    Table sec = tableAt("민감", "sec");
    long p = pipeline(sql("step", failingDml(sec)));
    long exec = failedRun(p);
    deleteDataset(sec.id());
    // 등급 삭제의 FK(SET NULL) 결과를 그대로 만든다 — 시드 등급은 지울 수 없다.
    inTenantFixture(
        () ->
            dsl.execute(
                "UPDATE pipeline_step_execution_dataset SET security_level_id = NULL"
                    + " WHERE dataset_id = ?",
                sec.id()));

    assertStepMasked(url(p, exec), cleared, "step");
    assertStepRaw(url(p, exec), admin(), "step");
  }

  /** 삭제 기록 조건만이 막는 경우 — 실행 때는 공개였고, 지우기 전에 민감으로 올렸다. */
  @Test
  void publicRun_raisedThenDeleted_masked() throws Exception {
    Table pub = tableAt("공개", "pub");
    long p = pipeline(sql("step", failingDml(pub)));
    String url = url(p, failedRun(p));
    assertStepRaw(url, low, "step");

    setLevel(pub.id(), "민감");
    deleteDataset(pub.id());

    assertStepMasked(url, low, "step");
    assertStepRaw(url, cleared, "step");
  }

  /** 기록 있는 실행은 실행 주체에게도 예외가 없다. */
  @Test
  void levelRaisedAboveRunner_masksRunnerToo() throws Exception {
    Table pub = tableAt("공개", "pub");
    long p = pipeline(sql("step", failingDml(pub)));
    String url = url(p, failedRun(p));
    assertStepRaw(url, runner, "step");

    setLevel(pub.id(), "기밀");

    assertStepMasked(url, runner, "step");
    // 양성 대조 — 기밀 자격으로 허용 목록에 든 사용자에게는 원문.
    long listed = userAt("기밀");
    fx.grantUser(pub.id(), listed);
    assertStepRaw(url, listed, "step");
  }

  // ── 다시 채워진 자동 생성 임시 데이터셋(TEMP) ────────────────────────

  /** 다시 만들며 등급이 낮아진 TEMP 를 다뤘던 옛 오류는 가려진다 — 그때의 내용은 이미 없다. */
  @Test
  void tempRebuiltPublic_oldRunStaysMasked() throws Exception {
    Table sec = tableAt("민감", "sec");
    Table pub = tableAt("공개", "pub");
    long p =
        pipeline(
            sql("s1", "SELECT v FROM " + sec.qualified()),
            dependent("s2", "SELECT CAST(v AS integer) AS n FROM {{#1}}", "s1"));
    String url = url(p, failedRun(p));
    assertStepMasked(url, low, "s2");

    // 열 이름이 달라 TEMP 를 다시 만들며 등급이 새 입력(공개)으로 낮아진다.
    save(
        p,
        sql("s1", "SELECT v AS w FROM " + pub.qualified()),
        dependent("s2", "SELECT w FROM {{#1}}", "s1"));
    completedRun(p);

    assertStepMasked(url, low, "s2");
    assertStepRaw(url, cleared, "s2");
  }

  /** 허용 목록도 같다 — 목록 A 데이터로 난 옛 오류는 TEMP 목록이 B 로 바뀐 뒤에는 B 만 있는 사용자에게도, 실행 주체에게도 가려진다. */
  @Test
  void tempAllowlistReplaced_oldRunStaysMasked() throws Exception {
    runner = userAt("기밀");
    long onlyB = userAt("기밀");
    Table a = tableAt("기밀", "a");
    Table b = tableAt("기밀", "b");
    fx.grantUser(a.id(), runner);
    fx.grantUser(b.id(), runner);
    fx.grantUser(b.id(), onlyB);
    long p =
        pipeline(
            sql("s1", "SELECT v FROM " + a.qualified()),
            dependent("s2", "SELECT CAST(v AS integer) AS n FROM {{#1}}", "s1"));
    String url = url(p, failedRun(p));
    assertStepMasked(url, onlyB, "s2");
    assertStepRaw(url, runner, "s2");

    save(
        p,
        sql("s1", "SELECT v FROM " + b.qualified()),
        dependent("s2", "SELECT v FROM {{#1}}", "s1"));
    long second = completedRun(p);

    // 목록을 넓힌 실행 자신의 기록에는 표시하지 않는다 — 지금 내용을 다룬 실행이다.
    assertThat(
            inTenantFixture(
                () ->
                    dsl.fetch(
                            "SELECT x.superseded FROM pipeline_step_execution_dataset x JOIN"
                                + " pipeline_step_execution se ON se.id = x.step_execution_id"
                                + " WHERE se.execution_id = ?",
                            second)
                        .getValues(0, Boolean.class)))
        .isNotEmpty()
        .containsOnly(false);
    // 옛 기록의 TEMP 는 지워진 것과 같다 — 지운 데이터셋의 허용 목록은 남지 않으므로 목록에 있던 실행 주체도 못 본다.
    assertStepMasked(url, onlyB, "s2");
    assertStepMasked(url, runner, "s2");
  }

  /** APPEND 로 쌓인 TEMP — 옛 민감 행에서 난 오류는, 뒤에 공개 데이터만 더하고 다시 만든 뒤에도 가려진다. */
  @Test
  void tempAppendedThenRebuilt_oldRunStaysMasked() throws Exception {
    Table sec = tableAt("민감", "sec");
    Table pub = tableAt("공개", "pub");
    // 공개 행은 정수라 캐스트가 성공한다 — 실패 원문의 행 값은 옛 민감 행에서만 온다.
    inTenantFixture(() -> dataDsl.execute("UPDATE " + pub.qualified() + " SET v = '7'"));
    long p = pipeline(append("s1", "SELECT v FROM " + sec.qualified()));
    completedRun(p);
    PipelineStepRequest second =
        dependent("s2", "SELECT CAST(v AS integer) AS n FROM {{#1}}", "s1");
    save(p, append("s1", "SELECT v FROM " + pub.qualified()), second);
    String url = url(p, failedRun(p));
    assertStepMasked(url, low, "s2");
    assertStepRaw(url, cleared, "s2");

    save(
        p,
        append("s1", "SELECT v AS w FROM " + pub.qualified()),
        dependent("s2", "SELECT w FROM {{#1}}", "s1"));
    completedRun(p);

    assertStepMasked(url, low, "s2");
    assertStepRaw(url, cleared, "s2");
  }

  /** 더 높은 등급으로 올라도 허용 목록이 필요 없어지면 넓어진 것이다 — 목록에 없던 사용자에게 옛 오류는 계속 가려진다. */
  @Test
  void tempRaisedToLevelWithoutAllowlist_oldRunStaysMasked() throws Exception {
    runner = userAt("기밀");
    long unlisted = userAt("기밀");
    // 등급 순서는 고정이라, 아래 등급(민감)만 허용 목록이 필요하게 잠시 바꾼다.
    fx.setLevelFlags(fx.levelId("민감"), true, false);
    fx.setLevelFlags(fx.levelId("기밀"), false, false);
    try {
      Table listed = tableAt("민감", "listed");
      Table open = tableAt("기밀", "open");
      fx.grantUser(listed.id(), runner);
      long p =
          pipeline(
              sql("s1", "SELECT v FROM " + listed.qualified()),
              dependent("s2", "SELECT CAST(v AS integer) AS n FROM {{#1}}", "s1"));
      String url = url(p, failedRun(p));
      assertStepMasked(url, unlisted, "s2");
      assertStepRaw(url, runner, "s2");

      // 열이 같아 TEMP 를 그대로 다시 쓰며 등급만 오른다.
      save(
          p,
          sql("s1", "SELECT v FROM " + open.qualified()),
          dependent("s2", "SELECT v FROM {{#1}}", "s1"));
      completedRun(p);

      assertStepMasked(url, unlisted, "s2");
    } finally {
      // V133 시드값으로 원복
      fx.setLevelFlags(fx.levelId("민감"), false, false);
      fx.setLevelFlags(fx.levelId("기밀"), true, false);
    }
  }

  /** 사람이 TEMP 등급을 내린 것은 「다시 채워짐」이 아니다 — 지금 등급으로 판정해 옛 오류가 보인다. */
  @Test
  void tempLoweredByPerson_reveals() throws Exception {
    Table sec = tableAt("민감", "sec");
    long p =
        pipeline(
            sql("s1", "SELECT v FROM " + sec.qualified()),
            dependent("s2", "SELECT CAST(v AS integer) AS n FROM {{#1}}", "s1"));
    String url = url(p, failedRun(p));
    assertStepMasked(url, low, "s2");

    changeTempLevels(p, "공개", "시험에서 사람이 등급을 내립니다");

    assertStepRaw(url, low, "s2");
  }

  /** 같은 정의로 다시 실행만 하면(넓어지지 않음) 볼 수 있던 사람에게 옛 오류가 그대로 보인다. */
  @Test
  void rerunSameDefinition_keepsOldRunVisible() throws Exception {
    runner = userAt("기밀");
    Table a = tableAt("기밀", "a");
    fx.grantUser(a.id(), runner);
    long p =
        pipeline(
            sql("s1", "SELECT v FROM " + a.qualified()),
            dependent("s2", "SELECT CAST(v AS integer) AS n FROM {{#1}}", "s1"));
    String url = url(p, failedRun(p));
    assertStepRaw(url, runner, "s2");

    failedRun(p);

    assertStepRaw(url, runner, "s2");
    assertStepMasked(url, cleared, "s2");
  }

  /** 쓰기 전 좁히기가 새 실행 주체를 TEMP 목록에 넣는 것도 넓힘이다 — 앞 실행 주체의 옛 오류는 새 실행 주체에게 가려진다. */
  @Test
  void runAsChanged_narrowAddsNewRunner_oldRunStaysMasked() throws Exception {
    long first = userAt("기밀");
    long second = userAt("기밀");
    Table a = tableAt("기밀", "a");
    Table b = tableAt("기밀", "b");
    fx.grantUser(a.id(), first);
    fx.grantUser(b.id(), first);
    fx.grantUser(b.id(), second);
    runner = first;
    PipelineStepRequest s2 = dependent("s2", "SELECT CAST(v AS integer) AS n FROM {{#1}}", "s1");
    long p = pipeline(sql("s1", "SELECT v FROM " + a.qualified()), s2);
    String url = url(p, failedRun(p));
    assertStepRaw(url, first, "s2");
    assertStepMasked(url, second, "s2");

    save(p, sql("s1", "SELECT v FROM " + b.qualified()), s2);
    // 새 실행의 입력 목록은 {second} 뿐이다.
    inTenantFixture(
        () ->
            dsl.execute(
                "DELETE FROM dataset_access_grant WHERE dataset_id = ? AND user_id = ?",
                b.id(),
                first));
    runner = second;
    failedRun(p);

    assertStepMasked(url, second, "s2");
  }

  /** superseded 표시는 판정을 넓히지 않는다 — 기록 등급이 공개여도 지금 등급이 민감이면 가려진다. */
  @Test
  void superseded_currentLevelStillApplies() throws Exception {
    Table pub = tableAt("공개", "pub");
    long p =
        pipeline(
            sql("s1", "SELECT v FROM " + pub.qualified()),
            dependent("s2", "SELECT CAST(v AS integer) AS n FROM {{#1}}", "s1"));
    long exec = failedRun(p);
    String url = url(p, exec);
    markSuperseded(exec);
    assertStepRaw(url, low, "s2");

    for (long temp : temps(p)) {
      setLevel(temp, "민감");
    }

    assertStepMasked(url, low, "s2");
    assertStepRaw(url, cleared, "s2");
  }

  /** 다시 채워진 TEMP 는 그때 내용의 AI 노출 정책을 알 수 없다 — AI 대행 조회에는 가린다. */
  @Test
  void aiRequest_superseded_masked() throws Exception {
    Table pub = tableAt("공개", "pub");
    long p = pipeline(sql("step", failingDml(pub)));
    long exec = failedRun(p);
    String url = url(p, exec);
    assertThat(stepError(aiJson(url, cleared), "step")).contains(MARK);

    markSuperseded(exec);

    assertThat(stepError(aiJson(url, cleared), "step"))
        .isEqualTo(PipelineService.WITHHELD_STEP_ERROR_MESSAGE);
    assertStepRaw(url, cleared, "step");
  }

  // ── 기록 없는 옛 실행 ──────────────────────────────────────────────

  @Test
  void noRecord_notEdited_asBefore() throws Exception {
    Table sec = tableAt("민감", "sec");
    long p = pipeline(sql("step", failingSelect(sec)));
    long exec = failedRun(p);
    forgetRecords(exec);

    assertStepMasked(url(p, exec), low, "step");
    assertStepRaw(url(p, exec), cleared, "step");
  }

  @Test
  void noRecord_edited_onlyRunnerAndAdmin() throws Exception {
    Table pub = tableAt("공개", "pub");
    long p = pipeline(sql("step", failingSelect(pub)));
    long exec = failedRun(p);
    forgetRecords(exec);
    assertStepRaw(url(p, exec), low, "step");

    save(p, sql("step", failingSelect(pub)));

    assertStepMasked(url(p, exec), low, "step");
    assertStepMasked(url(p, exec), cleared, "step");
    assertStepRaw(url(p, exec), runner, "step");
    assertStepRaw(url(p, exec), admin(), "step");
  }

  // ── 실행 전체 오류 ────────────────────────────────────────────────

  @Test
  void executionError_sameRules() throws Exception {
    Table pub = tableAt("공개", "pub");
    Table other = tableAt("민감", "other");
    long p = pipeline(sql("step", failingSelect(pub)));
    long exec = failedRun(p);
    setExecutionError(exec);
    String url = url(p, exec);
    // 기록이 모두 있으면 지금 정의는 보지 않는다.
    save(p, sql("step", "SELECT v FROM " + other.qualified()));
    assertExecutionRaw(url, low);

    setLevel(pub.id(), "민감");

    assertExecutionMasked(url, low);
    assertExecutionRaw(url, cleared);
  }

  /** SKIPPED 스텝은 기록이 없으므로 실행 전체 오류는 현재 정의 판정도 함께 통과해야 한다. */
  @Test
  void executionError_mixedSkippedStep_requiresCurrentSteps() throws Exception {
    Table pub = tableAt("공개", "pub");
    Table sec = tableAt("민감", "sec");
    PipelineStepRequest first = sql("s1", failingSelect(pub));
    PipelineStepRequest second = dependent("s2", "SELECT v FROM " + sec.qualified(), "s1");
    long p = pipeline(first, second);
    long exec = failedRun(p);
    setExecutionError(exec);
    String url = url(p, exec);

    assertStepRaw(url, low, "s1");
    assertExecutionMasked(url, low);
    assertExecutionRaw(url, cleared);

    save(p, first, second);

    assertExecutionMasked(url, cleared);
    assertExecutionRaw(url, runner);
  }

  // ── AI 대행 요청 ─────────────────────────────────────────────────

  @Test
  void aiRequest_adminButAiDenied_masked() throws Exception {
    Table sec = tableAt("민감", "sec");
    Table pub = tableAt("공개", "pub");
    long p = pipeline(sql("step", failingDml(sec)));
    String url = url(p, failedRun(p));
    long admin = admin();
    save(p, sql("step", "SELECT v FROM " + pub.qualified()));

    assertThat(stepError(aiJson(url, admin), "step"))
        .isEqualTo(PipelineService.WITHHELD_STEP_ERROR_MESSAGE);
    assertStepRaw(url, admin, "step");
  }

  @Test
  void aiRequest_deletedDataset_masked() throws Exception {
    Table gone = tableAt("공개", "gone");
    Table pub = tableAt("공개", "pub");
    long p = pipeline(sql("step", failingDml(gone)));
    String url = url(p, failedRun(p));
    // 양성 대조 — 살아 있는 공개 데이터셋만 다뤘으면 AI 요청에도 원문.
    assertThat(stepError(aiJson(url, cleared), "step")).contains(MARK);
    deleteDataset(gone.id());
    save(p, sql("step", "SELECT v FROM " + pub.qualified()));

    assertThat(stepError(aiJson(url, cleared), "step"))
        .isEqualTo(PipelineService.WITHHELD_STEP_ERROR_MESSAGE);
    assertStepRaw(url, cleared, "step");
  }

  @Test
  void aiRequest_noRecordEdited_masked() throws Exception {
    Table pub = tableAt("공개", "pub");
    long p = pipeline(sql("step", failingSelect(pub)));
    long exec = failedRun(p);
    forgetRecords(exec);
    String url = url(p, exec);
    assertThat(stepError(aiJson(url, runner), "step")).contains(MARK);

    save(p, sql("step", failingSelect(pub)));

    assertThat(stepError(aiJson(url, runner), "step"))
        .isEqualTo(PipelineService.WITHHELD_STEP_ERROR_MESSAGE);
    assertStepRaw(url, runner, "step");
  }

  // ── 비SQL 스텝 ────────────────────────────────────────────────

  /** 판정은 스텝 종류와 무관하다 — 실행 환경 없이 기록·오류를 직접 넣어 판정만 본다. */
  @Test
  void pythonApiAiClassify_recorded_verdictUnchanged() throws Exception {
    Table sec = tableAt("민감", "sec");
    long p = pipeline(python("step"));
    long exec = failedRun(p);
    inTenantFixture(
        () -> {
          dsl.execute(
              "INSERT INTO pipeline_step_execution_dataset"
                  + " (step_execution_id, dataset_id, table_name, security_level_id)"
                  + " SELECT id, ?, ?, ? FROM pipeline_step_execution WHERE execution_id = ?",
              sec.id(),
              sec.name(),
              fx.levelId("민감"),
              exec);
          return dsl.execute(
              "UPDATE pipeline_step_execution SET error_message = ? WHERE execution_id = ?",
              "STEP " + MARK,
              exec);
        });

    for (String type : List.of("PYTHON", "API_CALL", "AI_CLASSIFY")) {
      inTenantFixture(
          () ->
              dsl.execute(
                  "UPDATE pipeline_step SET script_type = ? WHERE pipeline_id = ?", type, p));
      assertStepMasked(url(p, exec), low, "step");
      assertStepRaw(url(p, exec), cleared, "step");
    }
  }

  /** 출력 없는 PYTHON 은 기록이 없다 — 지금처럼 실행 주체·관리자만 보고, 고친 뒤에도 같다. */
  @Test
  void pythonWithoutOutput_edited_onlyRunnerAndAdmin() throws Exception {
    long p = pipeline(python("step"));
    String url = url(p, failedRun(p));
    save(p, python("step"));

    assertThat(stepError(webJson(url, cleared), "step"))
        .isEqualTo(PipelineService.WITHHELD_STEP_ERROR_MESSAGE);
    assertThat(stepError(webJson(url, runner), "step")).contains("pipeline:python_execute");
    assertThat(stepError(webJson(url, admin()), "step")).contains("pipeline:python_execute");
  }

  // ── 픽스처 ──────────────────────────────────────────────────

  /** 픽스처 테이블 — 데이터셋 id, 물리 테이블 이름, 스키마 한정 이름. */
  private record Table(long id, String name, String qualified) {}

  /** 지정 등급의 실제 테이블 데이터셋 + 정수 캐스트에 실패하는 표지 행. */
  private Table tableAt(String level, String suffix) {
    // HTTP 요청이 끝나며 테스트 스레드의 테넌트 컨텍스트가 지워지므로 다시 잡는다.
    TenantContext.set(DEFAULT_TEST_TENANT_ID);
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
    setLevel(id, level);
    inTenantFixture(
        () -> dataDsl.execute("INSERT INTO " + DataSchema.qualify(t) + " (v) VALUES (?)", MARK));
    return new Table(id, t, DataSchema.qualify(t));
  }

  private void setLevel(long datasetId, String level) {
    TenantRlsTestSupport.runInTenantTransaction(
        fixtureTransactionTemplate,
        DEFAULT_TEST_TENANT_ID,
        () ->
            dsl.update(DATASET)
                .set(DATASET.SECURITY_LEVEL_ID, fx.levelId(level))
                .where(DATASET.ID.eq(datasetId))
                .execute());
  }

  /** 앞 스텝의 TEMP 를 {{#1}} 로 읽다 두 번째 스텝(s2)이 실패하는 파이프라인. */
  private long failingSecondStep(Table source) {
    return pipeline(
        sql("s1", "SELECT v FROM " + source.qualified()),
        dependent("s2", "SELECT CAST(v AS integer) AS n FROM {{#1}}", "s1"));
  }

  /** 사람이 보안 탭에서 그 파이프라인의 TEMP 등급을 모두 바꾼다. */
  private void changeTempLevels(long pipelineId, String level, String reason) {
    List<Long> temps = temps(pipelineId);
    assertThat(temps).isNotEmpty();
    long person = userAt("민감");
    for (long temp : temps) {
      inTenantFixture(
          () -> {
            datasetSecurityService.changeLevel(
                temp,
                new ChangeDatasetLevelRequest(fx.levelId(level), reason),
                clearanceResolver.resolve(person));
            return null;
          });
    }
  }

  private void deleteDataset(long datasetId) {
    TenantContext.set(DEFAULT_TEST_TENANT_ID);
    datasetService.deleteDataset(datasetId);
  }

  private void deleteQuietly(long datasetId) {
    try {
      datasetService.deleteDataset(datasetId);
    } catch (Exception ignored) {
      // 테스트가 이미 지운 데이터셋 — 정리 대상이 아니다.
    }
  }

  private void clearHosting() {
    TenantContext.set(DEFAULT_TEST_TENANT_ID);
    tenantSettings.delete(AiCredentialSlot.CHAT.key());
    tenantSettings.delete(EmbeddingConfigService.KEY);
  }

  private static String failingSelect(Table t) {
    return "SELECT CAST(v AS integer) AS n FROM " + t.qualified();
  }

  /** 출력 데이터셋이 없는 실패 DML — 다룬 데이터셋이 쓰기 대상 하나다. */
  private static String failingDml(Table t) {
    return "UPDATE " + t.qualified() + " SET v = (CAST(v AS integer) + 1)::text";
  }

  private static PipelineStepRequest sql(String stepName, String script) {
    return new PipelineStepRequest(stepName, null, "SQL", script, null, null, null, "REPLACE");
  }

  private static PipelineStepRequest append(String stepName, String script) {
    return new PipelineStepRequest(stepName, null, "SQL", script, null, null, null, "APPEND");
  }

  private static PipelineStepRequest dependent(String stepName, String script, String dependsOn) {
    return new PipelineStepRequest(
        stepName, null, "SQL", script, null, null, List.of(dependsOn), "REPLACE");
  }

  private static PipelineStepRequest python(String stepName) {
    return new PipelineStepRequest(
        stepName, null, "PYTHON", "print(1)", null, null, null, "APPEND");
  }

  /** 기본 USER 역할을 떼고 지정 등급 자격의 역할 하나만 가진 사용자. */
  private long userAt(String level) {
    long uid = fx.createUser("sede_u");
    users.add(uid);
    fx.removeUserRole(uid);
    long rid =
        fx.createRole(
            "sede_r_" + System.nanoTime(),
            fx.levelId(level),
            "pipeline:read",
            "pipeline:write",
            "pipeline:execute");
    roles.add(rid);
    fx.assignRole(uid, rid);
    return uid;
  }

  private long admin() {
    long uid = fx.createUser("sede_admin");
    users.add(uid);
    fx.assignRole(
        uid,
        inTenantFixture(
            () ->
                dsl.select(field(name("role", "id"), Long.class))
                    .from(table(name("role")))
                    .where(field(name("role", "name"), String.class).eq("ADMIN"))
                    .fetchSingle(field(name("role", "id"), Long.class))));
    return uid;
  }

  private long pipeline(PipelineStepRequest... steps) {
    TenantContext.set(DEFAULT_TEST_TENANT_ID);
    long id =
        pipelineService
            .createPipeline(
                new CreatePipelineRequest(
                    "SEDE " + System.nanoTime(), "WD-2065 TC", List.of(steps)),
                runner)
            .id();
    pipelines.add(id);
    return id;
  }

  /** 실행 주체(runner)가 HTTP 로 스텝을 고친다. */
  private void save(long pipelineId, PipelineStepRequest... steps) throws Exception {
    String pipelineName = webJson("/api/v1/pipelines/" + pipelineId, runner).get("name").asText();
    MockHttpServletResponse r =
        mockMvc
            .perform(
                put("/api/v1/pipelines/" + pipelineId)
                    .header("Authorization", bearer(runner))
                    .contentType(MediaType.APPLICATION_JSON)
                    .content(
                        om.writeValueAsString(
                            new UpdatePipelineRequest(
                                pipelineName, "WD-2065 TC", true, List.of(steps)))))
            .andReturn()
            .getResponse();
    r.setCharacterEncoding("UTF-8");
    assertThat(r.getStatus()).as(r.getContentAsString()).isEqualTo(200);
    TenantContext.set(DEFAULT_TEST_TENANT_ID);
  }

  /** 실행하고 FAILED 로 끝나기를 기다린다. 반환은 실행 id. */
  private long failedRun(long pipelineId) throws InterruptedException {
    return runTo(pipelineId, "FAILED");
  }

  private long completedRun(long pipelineId) throws InterruptedException {
    return runTo(pipelineId, "COMPLETED");
  }

  private long runTo(long pipelineId, String expected) throws InterruptedException {
    TenantContext.set(DEFAULT_TEST_TENANT_ID);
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
    assertThat(status).isEqualTo(expected);
    return executionId;
  }

  private List<Long> temps(long pipelineId) {
    return inTenantFixture(
        () ->
            dsl.select(DATASET.ID)
                .from(DATASET)
                .where(DATASET.TABLE_NAME.like("ptmp\\_" + pipelineId + "\\_%"))
                .fetch(DATASET.ID));
  }

  private void markSuperseded(long executionId) {
    inTenantFixture(
        () ->
            dsl.execute(
                "UPDATE pipeline_step_execution_dataset SET superseded = true WHERE"
                    + " step_execution_id IN (SELECT id FROM pipeline_step_execution WHERE"
                    + " execution_id = ?)",
                executionId));
  }

  /** 기록이 생기기 전(V185 이전)의 옛 실행을 만든다. */
  private void forgetRecords(long executionId) {
    inTenantFixture(
        () ->
            dsl.execute(
                "DELETE FROM pipeline_step_execution_dataset WHERE step_execution_id IN"
                    + " (SELECT id FROM pipeline_step_execution WHERE execution_id = ?)",
                executionId));
  }

  /** 실행 전체 오류는 러너 경로로 결정적으로 만들기 어려워 저장값을 직접 넣는다. */
  private void setExecutionError(long executionId) {
    inTenantFixture(
        () ->
            dsl.execute(
                "UPDATE pipeline_execution SET error_message = ? WHERE id = ?",
                "EXEC " + MARK,
                executionId));
  }

  private static String url(long pipelineId, long executionId) {
    return "/api/v1/pipelines/" + pipelineId + "/executions/" + executionId;
  }

  private String bearer(long uid) {
    return "Bearer " + jwt.generateAccessToken(uid, "sede" + uid, DEFAULT_TEST_TENANT_ID);
  }

  private JsonNode perform(MockHttpServletRequestBuilder b) throws Exception {
    MockHttpServletResponse r = mockMvc.perform(b).andReturn().getResponse();
    r.setCharacterEncoding("UTF-8");
    assertThat(r.getStatus()).as(r.getContentAsString()).isEqualTo(200);
    TenantContext.set(DEFAULT_TEST_TENANT_ID);
    return om.readTree(r.getContentAsString());
  }

  private JsonNode webJson(String url, long viewer) throws Exception {
    return perform(get(url).header("Authorization", bearer(viewer)));
  }

  /** 내부 토큰 + 대행 헤더 — AI 에이전트가 그 사용자를 대신해 보내는 요청. */
  private JsonNode aiJson(String url, long userId) throws Exception {
    return perform(
        get(url)
            .header("Authorization", "Internal " + internalToken)
            .header(InternalCallHeaders.ON_BEHALF_OF, String.valueOf(userId))
            .header(
                InternalCallHeaders.ON_BEHALF_OF_TENANT, String.valueOf(DEFAULT_TEST_TENANT_ID)));
  }

  private static JsonNode stepNode(JsonNode detail, String stepName) {
    for (JsonNode se : detail.get("stepExecutions")) {
      if (stepName.equals(se.get("stepName").asText())) {
        return se;
      }
    }
    throw new AssertionError("스텝 실행 없음: " + stepName);
  }

  private static String stepError(JsonNode detail, String stepName) {
    return stepNode(detail, stepName).get("errorMessage").asText();
  }

  /** 가림 문구이고 그 스텝 응답 어디에도 행 값이 없다. */
  private void assertStepMasked(String url, long viewer, String stepName) throws Exception {
    JsonNode step = stepNode(webJson(url, viewer), stepName);
    assertThat(step.get("errorMessage").asText())
        .isEqualTo(PipelineService.WITHHELD_STEP_ERROR_MESSAGE);
    // 오류 말고 로그 등 다른 필드로도 새지 않아야 한다.
    assertThat(step.toString()).doesNotContain(MARK);
  }

  private void assertStepRaw(String url, long viewer, String stepName) throws Exception {
    assertThat(stepError(webJson(url, viewer), stepName)).contains(MARK);
  }

  private void assertExecutionMasked(String url, long viewer) throws Exception {
    JsonNode detail = webJson(url, viewer);
    assertThat(detail.get("errorMessage").asText())
        .isEqualTo(PipelineService.WITHHELD_EXECUTION_ERROR_MESSAGE);
    assertThat(detail.get("errorMasked").asBoolean()).isTrue();
  }

  private void assertExecutionRaw(String url, long viewer) throws Exception {
    assertThat(webJson(url, viewer).get("errorMessage").asText()).isEqualTo("EXEC " + MARK);
  }
}
