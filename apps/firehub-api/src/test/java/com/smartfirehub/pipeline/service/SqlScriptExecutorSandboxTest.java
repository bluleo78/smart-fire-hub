package com.smartfirehub.pipeline.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.smartfirehub.dataset.dto.DatasetColumnRequest;
import com.smartfirehub.dataset.service.DataTableService;
import com.smartfirehub.global.config.TenantPipelineDataSourceRegistry;
import com.smartfirehub.global.datastore.DataStoreDb;
import com.smartfirehub.global.tenant.DataSchema;
import com.smartfirehub.global.tenant.MissingTenantScopeException;
import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.global.tenant.TenantPipelineRole;
import com.smartfirehub.global.tenant.TenantSchemaProvisioner;
import com.smartfirehub.pipeline.exception.ScriptExecutionException;
import com.smartfirehub.pipeline.exception.UnsafeSqlException;
import com.smartfirehub.support.IntegrationTestBase;
import com.smartfirehub.support.TenantRlsTestSupport;
import java.util.List;
import java.util.UUID;
import javax.sql.DataSource;
import org.jooq.DSLContext;
import org.jooq.SQLDialect;
import org.jooq.impl.DSL;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.beans.factory.annotation.Value;

class SqlScriptExecutorSandboxTest extends IntegrationTestBase {

  @Autowired private SqlScriptExecutor sqlScriptExecutor;

  // ── P3-b2 T4: search_path 조립 지점 실측 회귀 가드에서 쓰는 필드(라운드 2 리뷰 NIT-3 —
  // 테스트 메서드들 사이에 흩어져 있던 것을 클래스 상단으로 모았다) ────────────────────────

  private static final long TENANT_BASE =
      TenantRlsTestSupport.randomSchemaProvisioningTenantIdBase();

  @Autowired private TenantSchemaProvisioner provisioner;

  @Autowired
  @Qualifier("schemaOwnerDataSource")
  private DataSource schemaOwnerDataSource;

  /** 롤 비밀번호 파생 HMAC 키 — {@code DataSchemaGrantIsolationTest} 와 같은 이유로 하드코딩하지 않는다. */
  @Value("${app.pipeline.role-password-secret}")
  private String rolePasswordSecret;

  private DSLContext ownerDsl() {
    return DSL.using(schemaOwnerDataSource, SQLDialect.POSTGRES);
  }

  @Test
  void execute_selectFromDataSchema_succeeds() {
    // pipeline_executor는 data 스키마에서 SELECT 가능. 여기서는 search_path=data 영구 설정과 함께
    // 표준 카탈로그 함수 fnAndArg 없이도 동작함을 확인하기 위해 pg_typeof로 상수 SELECT를 실행한다.
    // SELECT-only(테이블 참조 없음)는 AST 검증을 통과한다.
    assertThatCode(() -> sqlScriptExecutor.execute("SELECT 1")).doesNotThrowAnyException();
  }

  // ── 최종 리뷰 I1: 판정한 문자열 = PG 가 받는 문자열 ─────────────────────────────

  @Autowired private SqlColumnProbe sqlColumnProbe;

  /**
   * JDBC 이스케이프({@code {fn …}})는 드라이버가 다시 쓰지 않고 PG 에 그대로 간다. 보안 관문·검증기는 PG 어휘로 판정하므로 실행 문자열도 PG 가
   * 그대로 받아야 한다 — 이스케이프 처리가 켜져 있으면 pgjdbc 가 {@code {fn upper('a')}} 를 {@code upper('a')} 로 벗겨
   * 성공한다(변이 확인 기준).
   */
  @Test
  void execute_jdbcEscapeSyntax_isSentVerbatim() {
    assertThatThrownBy(() -> sqlScriptExecutor.execute("SELECT {fn upper('a')}"))
        .isInstanceOf(ScriptExecutionException.class)
        .hasMessageContaining("syntax error");
  }

  /** 컬럼 탐지(probe)도 같은 조리법 — {@code {d '…'}} 를 DATE 리터럴로 바꾸지 않는다. */
  @Test
  void probe_jdbcEscapeSyntax_isSentVerbatim() {
    assertThatThrownBy(() -> sqlColumnProbe.columnsWithTypes("SELECT {d '2020-01-01'} AS x"))
        .isInstanceOf(ScriptExecutionException.class)
        .hasMessageContaining("syntax error");
  }

  /** 정적 Statement 라 jsonb 키 존재 연산자 {@code ?} 를 바인드 자리로 보지 않는다(애드혹 경로와 같은 동작). */
  @Test
  void execute_jsonbKeyExistsOperator_isNotABindParameter() {
    assertThatCode(() -> sqlScriptExecutor.execute("SELECT '{\"a\":1}'::jsonb ? 'a'"))
        .doesNotThrowAnyException();
  }

  @Test
  void execute_dropTable_blockedByValidator() {
    // 비-DML(Drop)은 차단된다 (#136). 인용 안 된 TABLE 낱말을 파싱 전에 거부하는 어휘 검사(WD-1615)가
    // 먼저 걸리지만, DDL 문장이라 AST 검증의 비-DML 거부와 같은 안내를 준다(WD-1615 리뷰 후속).
    assertThatThrownBy(() -> sqlScriptExecutor.execute("DROP TABLE IF EXISTS data.nonexistent"))
        .isInstanceOf(UnsafeSqlException.class)
        .hasMessageContaining("허용되지 않는 SQL 형태입니다");
  }

  @Test
  void execute_createTablePublic_blockedByValidator() {
    // 비-DML(Create)은 차단된다. 어휘 검사(WD-1615)가 먼저 걸리고 문구는 비-DML 거부와 같다.
    assertThatThrownBy(() -> sqlScriptExecutor.execute("CREATE TABLE public.hack_test (id BIGINT)"))
        .isInstanceOf(UnsafeSqlException.class)
        .hasMessageContaining("허용되지 않는 SQL 형태입니다");
  }

  /**
   * TABLE 낱말이 없는 DDL 은 어휘 검사를 지나 AST 검증(requireDmlOrSelect)의 비-DML 거부에 걸린다(WD-1615 리뷰 후속) — 위 두 시험이
   * 어휘 검사에서 멈추므로 AST 거부 가지는 여기서 본다. 감지된 문장 종류가 메시지에 실린다.
   */
  @Test
  void execute_createIndex_blockedByAstValidator() {
    assertThatThrownBy(() -> sqlScriptExecutor.execute("CREATE INDEX hack_idx ON data.t (a)"))
        .isInstanceOf(UnsafeSqlException.class)
        .hasMessageContaining("허용되지 않는 SQL 형태입니다")
        .hasMessageContaining("감지: CreateIndex");
  }

  @Test
  void execute_createView_blockedByAstValidator() {
    assertThatThrownBy(() -> sqlScriptExecutor.execute("CREATE VIEW data.hack_v AS SELECT 1"))
        .isInstanceOf(UnsafeSqlException.class)
        .hasMessageContaining("허용되지 않는 SQL 형태입니다")
        .hasMessageContaining("감지: CreateView");
  }

  @Test
  void execute_setRoleApp_blockedByValidator() {
    // AST 검증: 멀티 스테이트먼트 + SET ROLE(비-DML)은 차단된다
    assertThatThrownBy(() -> sqlScriptExecutor.execute("SET ROLE app; SELECT 1"))
        .isInstanceOf(UnsafeSqlException.class);
  }

  @Test
  void execute_createExtension_blockedByValidator() {
    // AST 검증: CREATE EXTENSION은 비-DML로 차단된다
    assertThatThrownBy(() -> sqlScriptExecutor.execute("CREATE EXTENSION dblink"))
        .isInstanceOf(UnsafeSqlException.class);
  }

  @Test
  void execute_resetRole_blockedByValidator() {
    assertThatThrownBy(() -> sqlScriptExecutor.execute("RESET ROLE; SELECT 1"))
        .isInstanceOf(UnsafeSqlException.class);
  }

  @Test
  void execute_selectFromInformationSchema_blockedByValidator() {
    // AST 검증: data 외 스키마 참조 차단 (정보 스키마 노출 방지)
    assertThatThrownBy(
            () ->
                sqlScriptExecutor.execute(
                    "SELECT table_name FROM information_schema.tables WHERE table_schema = 'data'"))
        .isInstanceOf(UnsafeSqlException.class)
        .hasMessageContaining("data");
  }

  // ── P3-b1 Task 3: 테넌트별 롤·명시적 search_path 배선 ─────────────────────────

  /**
   * 관측용 가드 테이블. <b>컬럼 DEFAULT 로</b> 실행 세션의 {@code current_user} 와 {@code search_path} 를 기록한다 — 이게 이
   * 테스트의 핵심 장치다.
   *
   * <p>왜 DEFAULT 인가: 프로덕션 경로({@link SqlScriptExecutor#execute})가 실행하는 SQL 은 {@code SqlValidator} 를
   * 먼저 통과해야 하고, 그 검증기는 {@code current_setting} 같은 GUC 조회 함수를 차단한다(#385). 반면 컬럼 DEFAULT 는 <b>서버가
   * INSERT 시점에</b> 평가하므로 사용자 SQL 에 그 함수를 적을 필요가 없다 — 검증기 정책을 건드리지 않고 실행 세션의 신원·스키마를 관측할 수 있다.
   */
  private static final String GUARD_TABLE = "data.p3b_sql_exec_guard";

  @Autowired private TenantPipelineDataSourceRegistry tenantPipelineDataSources;

  /** 메인 애플리케이션 커넥션({@code app_tenant}) — 가드 테이블 DDL·검증 조회용. */
  @Autowired private DSLContext dsl;

  /** 데이터 저장소(data 스키마) 테이블 조작·검사용 — 분리 모드에서는 플랫폼 DB 와 다른 DB 다(WD-494). */
  @Autowired @DataStoreDb private DSLContext dataDsl;

  /** Task 4 원자성 테스트의 출력 테이블 픽스처를 만드는 데 쓴다(정식 생성 경로 — 권한·트리거까지 갖춘다). */
  @Autowired private DataTableService dataTableService;

  /**
   * 가드 테이블을 만들고 테넌트 1 파이프라인 롤에만 명시적으로 권한을 준다.
   *
   * <p>DDL 은 트랜잭션 밖(autocommit)에서 실행돼야 다른 커넥션(테넌트 풀)에서 보인다. 이 클래스는 클래스 레벨 {@code @Transactional} 을
   * 쓰지 않으므로 그대로 커밋된다 — 공유 test DB 이므로 <b>이 테스트가 만든 것만</b> 이름 접두어로 구분해 지운다.
   *
   * <p><b>{@code @BeforeEach} 가 아니라 필요한 테스트에서만 호출한다.</b> 공유 test DB 에 매 테스트마다 DDL 을 걸면(이 클래스는 11건)
   * 다른 워크트리 세션과 부딪히는 플레이크 창이 그만큼 넓어진다 — 이 저장소에서 이미 겪은 실패 형태다. 정리는 {@code @AfterEach} 가 무조건 하므로(IF
   * EXISTS) 남지 않는다.
   */
  private void createGuardTable() {
    dropGuardTable();
    dataDsl.execute(
        "CREATE TABLE "
            + GUARD_TABLE
            + " (n INT, who TEXT DEFAULT current_user,"
            + " sp TEXT DEFAULT current_setting('search_path'))");
    // 기본 권한(ALTER DEFAULT PRIVILEGES)에 의존하지 않고 명시적으로 준다 — 어떤 롤이 무엇을 갖는지
    // 테스트를 읽는 사람이 바로 알 수 있어야 한다.
    dataDsl.execute("GRANT INSERT, SELECT ON " + GUARD_TABLE + " TO pipeline_executor_t1");
  }

  @AfterEach
  void dropGuardTable() {
    dataDsl.execute("DROP TABLE IF EXISTS " + GUARD_TABLE);
  }

  @Test
  void execute_runsAsTenantPipelineRole_andSetsDataSearchPath() {
    createGuardTable();

    // 프로덕션 경로로 INSERT 를 실행한다. 검증기(strict)를 통과하는 최소 DML 이다.
    sqlScriptExecutor.execute("INSERT INTO " + GUARD_TABLE + " (n) VALUES (1)");

    var row = dataDsl.fetch("SELECT who, sp FROM " + GUARD_TABLE).get(0);

    // (1) 접속 신원이 공용 pipeline_executor 가 아니라 테넌트 1 전용 롤이다 — dslForWithoutLease(tenantId) 배선
    //     을 단일 pipelineDsl 로 되돌리면 이 단언이 깨진다(변이 테스트 대상).
    assertThat(row.get("who", String.class)).isEqualTo("pipeline_executor_t1");
    // (2) 실행 세션의 search_path 가 DataSchema.current() 와 일치한다.
    //     ⚠ 오늘은 롤 레벨 기본값도 같은 값이라 이 단언만으로 "명시 SET 이 실행됐다"를 증명하지는
    //     못한다(물리 스키마가 data 하나뿐 — P3-b1 R8/R5). 명시 실행 여부는 아래
    //     tenantPool_setLocalSearchPath_isSessionSourced 가 pg_settings.source 로 구분한다.
    assertThat(row.get("sp", String.class)).isEqualTo(DataSchema.current());
  }

  @Test
  void tenantPool_setLocalSearchPath_isSessionSourced() {
    // 명시적 SET LOCAL 이 "롤 기본값과 우연히 같은 값" 이 아니라 실제로 세션에 적용된 설정임을
    // pg_settings.source 로 구분한다. 롤 레벨 ALTER ROLE ... IN DATABASE 설정은 source='database',
    // 세션에서 SET 한 값은 source='session' 이다.
    tenantPipelineDataSources.withTenantDsl(
        DEFAULT_TEST_TENANT_ID,
        leasedDsl -> {
          leasedDsl.transaction(
              cfg -> {
                cfg.dsl().execute("SET LOCAL search_path = '" + DataSchema.current() + "'");
                var row =
                    cfg.dsl()
                        .fetch("SELECT setting, source FROM pg_settings WHERE name = 'search_path'")
                        .get(0);
                assertThat(row.get("setting", String.class)).isEqualTo(DataSchema.current());
                assertThat(row.get("source", String.class)).isEqualTo("session");
              });
          return null;
        });
  }

  /**
   * 런타임 SQL 실패(검증기는 통과, DB 가 거부)가 {@code ScriptExecutionException} 으로 감싸지면서 <b>원인 메시지를 잃지 않는지</b>
   * 고정한다.
   *
   * <p>왜 필요한가: 이 경로는 이제 {@code SET LOCAL search_path} 를 유효하게 만들기 위해 스크립트를 jOOQ 트랜잭션으로 감싼다. 기존 실패
   * 테스트는 전부 <b>검증기 단계</b>에서 끝나 트랜잭션에 진입조차 하지 않으므로, 트랜잭션 경계를 지나온 예외의 메시지가 파이프라인 실행 로그로 그대로 노출되는지는
   * 아무도 보고 있지 않았다. {@code PipelineAsyncRunner} 가 이 메시지를 사용자에게 보여 준다.
   */
  @Test
  void execute_runtimeSqlFailure_wrapsWithUnderlyingCause() {
    assertThatThrownBy(
            () -> sqlScriptExecutor.execute("INSERT INTO data.p3b_absent_table (n) VALUES (1)"))
        .isInstanceOf(ScriptExecutionException.class)
        // 원인 텍스트(관계 없음 = SQLSTATE 42P01)가 살아 있어야 사용자가 원인을 알 수 있다.
        .hasMessageContaining("p3b_absent_table");
  }

  /**
   * 테넌트가 없으면 조용히 기본 스키마·공용 롤로 떨어지지 않고 즉시 거부한다.
   *
   * <p><b>어디서 던지는지까지 단언하는 이유(코드리뷰 지적 6).</b> 예외 <i>클래스</i>만 단언하면 이 테스트는 공허하다 — {@code execute()} 의
   * 첫 문장인 {@code sqlValidator.validate(...)} 가 {@code allowedSchema()} → {@code
   * DataSchema.current()} 를 거치며 이미 같은 예외를 던지므로, {@code SqlScriptExecutor} 의 {@code
   * TenantContext.require(...)} 를 **지워도 초록으로 남는다**.
   *
   * <p>그래서 메시지로 <b>먼저 걸리는 지점이 검증기</b>임을 고정한다({@code TenantContext.require} 는 호출 문맥 문자열을 예외 메시지에
   * 싣는다: 검증기 경로는 "data 스키마 식별자 해석", 실행기 경로는 "파이프라인 SQL 실행"). 이 순서가 바뀌면 빨개져 재검토를 강제한다.
   *
   * <p>덧붙여 {@code SqlScriptExecutor} 의 {@code require} 는 <b>2차 가드가 아니라 테넌트 id 취득</b> 이다(풀을 고르는 데 값이
   * 필요하다) — 이 경로의 fail-closed 는 검증기가 담당한다.
   */
  @Test
  void execute_withoutTenantContext_failsClosedAtValidator() {
    TenantContext.clear();
    assertThatThrownBy(() -> sqlScriptExecutor.execute("SELECT 1"))
        .isInstanceOf(MissingTenantScopeException.class)
        .hasMessageContaining("data 스키마 식별자 해석");
  }

  // ── P3-b2 T4: search_path 조립 지점 실측 회귀 가드(접미사 붙은 테넌트) ────────────────────
  //
  // 위 execute_runsAsTenantPipelineRole_andSetsDataSearchPath 는 테넌트 1(물리 스키마 data,
  // 접미사 없음)로만 돈다 — SET LOCAL search_path = '" + DataSchema.current() + "'"(인용 있음,
  // 콤마 목록 없음) 조립이 숫자 접미사가 붙은 스키마(data_t{id})에서도 실제로 그 스키마의
  // 테이블을 해석하는지는 이 클래스의 기존 테스트 어디도 증명하지 않는다.
  //
  // Task 4 의 psql 직접 실측(작은따옴표 인용 스키마명이 숫자를 포함해도 identical 하게 해석됨)
  // 을 실제 프로덕션 경로(jOOQ + 테넌트별 커넥션 풀)로 한 번 더 확인한다 — 무변경 판정의 근거를
  // 코드로도 고정한다.
  //
  // 클래스 레벨 @Transactional 을 쓰지 않는 이 파일의 관례를 그대로 따른다 — 새 테넌트 롤로
  // 로그인하려면 그 롤·스키마·권한이 커밋돼 있어야 하고(별도 커넥션이 봐야 하므로), 클래스
  // 레벨 트랜잭션 안에 있으면 롤백돼 보이지 않는다. 이 절에서 쓰는 필드(TENANT_BASE·
  // provisioner·schemaOwnerDataSource·rolePasswordSecret)는 클래스 상단으로 옮겨 뒀다.

  @Test
  void execute_runsAsTenantPipelineRole_andSetsDataSearchPath_forSuffixedTenant() {
    long tenantId = TENANT_BASE + 1;
    TenantRlsTestSupport.insertActiveTenant(dsl, tenantId);
    String schema = TenantContext.runScopedGet(tenantId, DataSchema::current); // "data_t{tenantId}"
    String executorRole = TenantPipelineRole.roleName(tenantId);
    String guardTable = schema + ".p3b_sql_exec_guard_suffixed";

    try {
      // LOGIN 롤을 먼저 만든다 — ensureCurrentTenantSchema() 는 executorRole 이 "이미 존재해야"
      // ALTER DEFAULT PRIVILEGES 를 함께 건다(TenantSchemaProvisioner 참조). 비밀번호는 T1 의
      // 파생 규약으로 계산한 값(하드코딩 금지) — TenantPipelineDataSourceRegistry 가 같은 함수로
      // 계산한 값으로 접속을 시도하므로 반드시 일치해야 한다.
      ownerDsl()
          .execute(
              "CREATE ROLE "
                  + executorRole
                  + " LOGIN PASSWORD '"
                  + TenantPipelineRole.password(tenantId, rolePasswordSecret)
                  + "'");
      String db = ownerDsl().fetch("SELECT current_database()").get(0).get(0, String.class);
      ownerDsl().execute("GRANT CONNECT ON DATABASE \"" + db + "\" TO " + executorRole);

      TenantContext.runScopedGet(
          tenantId,
          () -> {
            provisioner.ensureCurrentTenantSchema();
            return null;
          });

      // 관측용 가드 테이블 — 기존 테스트와 동일한 장치(컬럼 DEFAULT 로 세션의 current_user·
      // search_path 를 기록한다). app_tenant 로 만들고 executorRole 에 명시적으로 권한을 준다.
      dataDsl.execute(
          "CREATE TABLE "
              + guardTable
              + " (n INT, who TEXT DEFAULT current_user,"
              + " sp TEXT DEFAULT current_setting('search_path'))");
      dataDsl.execute("GRANT INSERT, SELECT ON " + guardTable + " TO " + executorRole);

      // 검증 대상 호출도 테넌트 N 컨텍스트 안에서 해야 한다 — SqlValidator 싱글턴이 검증 시점에
      // DataSchema.current() 를 다시 묻으므로(위 클래스 Javadoc 참조), 컨텍스트가 비어 있으면
      // 기본 테넌트(1)로 떨어져 "data_t{id} 스키마 참조 거부"로 실패한다.
      TenantContext.runScopedGet(
          tenantId,
          () -> {
            sqlScriptExecutor.execute("INSERT INTO " + guardTable + " (n) VALUES (1)");
            return null;
          });

      var row = dataDsl.fetch("SELECT who, sp FROM " + guardTable).get(0);
      // 실측 판정: 인용된 단일 스키마 조립이 숫자 접미사 스키마에서도 정확히 그 스키마 하나로
      // 해석된다(psql 프로브가 SHOW 로 확인한 것을 여기서는 실제 테이블 조회로 확인한다).
      assertThat(row.get("who", String.class)).isEqualTo(executorRole);
      assertThat(row.get("sp", String.class)).isEqualTo(schema);
    } finally {
      TenantRlsTestSupport.cleanupAll(
          () -> dataDsl.execute("DROP TABLE IF EXISTS " + guardTable),
          () -> TenantRlsTestSupport.dropSchemasCreatedByThisTest(ownerDsl(), schema),
          // R22(라운드 2 리뷰 확정) — 이 롤은 무조건 생성·삭제한다, ensureRoleExists 의
          // "만들었을 때만" 플래그 패턴을 쓰지 않는다. 규율: 롤이 LOGIN 을 필요로 하면 무조건
          // 생성/삭제, 아니면 플래그 패턴. 무작위 900,000,000+ 대역 id 라 이 롤이 사전에 존재할
          // 확률은 무시할 만하다. (문장 세 개를 손으로 적던 것은 #680 에서 헬퍼로 옮겼다 — 네
          // 테스트가 같은 순서를 각자 적고 있었고 그 중 한 곳에만 주석이 있었다.)
          () -> TenantRlsTestSupport.dropPipelineLoginRole(ownerDsl(), executorRole),
          () -> TenantRlsTestSupport.deleteTenants(dsl, tenantId));
    }
  }

  // ── Task 4: SQL 스텝 REPLACE 원자화 — DELETE 선행 문장과 INSERT 가 같은 트랜잭션에서 함께
  // 롤백되는지를 실제 DB로 확인한다(mock 이 아니라 진짜 원자성 증거) ─────────────────────────

  /**
   * DELETE 선행 문장 뒤 INSERT 가 실패하면 <b>기존 행이 그대로 남는다</b> — 원래 결함(따로 커밋되는 truncate + INSERT)이었다면 이 테스트는
   * 0행으로 실패했을 것이다.
   *
   * <p><b>이 테스트는 롤백되는 테스트 트랜잭션 안에서 돌지 않는다.</b> 이 클래스는 클래스 레벨 {@code @Transactional} 을 쓰지 않으므로(파일 상단
   * 관례), 기존 1행을 심는 {@code dsl.execute} 는 즉시 커밋된다 — 그래야 별도 롤(테넌트 파이프라인 실행 롤) 연결이 그 행을 볼 수 있다. 만약 이
   * 픽스처가 롤백되는 트랜잭션 안에 있었다면, DELETE 는 (아직 남 앞에 보이지 않는) 0행을 지우고도 테스트가 공허하게 통과했을 것이다.
   */
  @Test
  void 선행_DELETE_후_INSERT가_실패하면_기존_행이_남는다() {
    String table =
        "p3b_replace_atomic_" + UUID.randomUUID().toString().replace("-", "").substring(0, 12);

    // given: 출력 테이블 생성(정식 경로 — 권한·트리거까지 갖춘 실제 데이터셋 물리 테이블과 동일)
    // 후 기존 1행을 커밋되는 경로로 심는다.
    dataTableService.createTable(
        table,
        List.of(new DatasetColumnRequest("name", "name", "TEXT", null, true, false, null, false)));
    try {
      dataDsl.execute("INSERT INTO " + DataSchema.qualify(table) + " (name) VALUES ('existing')");

      // when: DELETE 선행 문장 다음에 실행되는 INSERT 가 0으로 나누기로 실패한다. 같은 트랜잭션이므로
      // DELETE 도 함께 롤백돼야 한다.
      assertThatThrownBy(
              () ->
                  sqlScriptExecutor.execute(
                      List.of(OutputClearStatement.deleteAll(table)),
                      "INSERT INTO " + DataSchema.qualify(table) + " (name) SELECT 1/0"))
          .isInstanceOf(Exception.class);

      // then: 기존 행이 살아 있다 — 출력이 빈 채로 남지 않는다.
      assertThat(dataDsl.fetchCount(DSL.table(DSL.name(DataSchema.current(), table)))).isEqualTo(1);
    } finally {
      dataDsl.execute("DROP TABLE IF EXISTS " + DataSchema.qualify(table));
    }
  }

  /**
   * Fix round 1, 리뷰 지적 2 — 선행 문장 검증은 "DELETE FROM 으로 시작 + 세미콜론 없음" 정도로는 부족했다. {@code WHERE} 절이 붙은
   * 문장(전체 삭제가 아니라 조건부 삭제)도 그 느슨한 검증은 통과시킨다 — API 서버가 만들지 않은 임의의 DELETE 를 테넌트 파이프라인 롤 권한으로 실행할 수
   * 있었다는 뜻이다. 이 테스트는 {@code OutputClearStatement.deleteAll} 이 만드는 정확한 형태에서 벗어난 문장(WHERE 절 추가)이 <b>본
   * 스크립트 실행 전에</b> 거부되는지 — 그리고 실제로 아무 것도 실행되지 않는지(INSERT 가 도달하지 못해 테이블이 계속 비어 있는지)를 함께 확인한다.
   */
  @Test
  void 형식에_맞지_않는_선행_문장은_본_스크립트_실행_전에_거부된다() {
    String table =
        "p3b_replace_atomic_reject_"
            + UUID.randomUUID().toString().replace("-", "").substring(0, 8);

    dataTableService.createTable(
        table,
        List.of(new DatasetColumnRequest("name", "name", "TEXT", null, true, false, null, false)));
    try {
      // WHERE 절이 붙어 OutputClearStatement.deleteAll 의 "전체 삭제" 형태를 벗어난 선행 문장.
      String nonConformingPreStatement = OutputClearStatement.deleteAll(table) + " WHERE 1=1";

      assertThatThrownBy(
              () ->
                  sqlScriptExecutor.execute(
                      List.of(nonConformingPreStatement),
                      "INSERT INTO "
                          + DataSchema.qualify(table)
                          + " (name) VALUES ('should-not-run')"))
          .isInstanceOf(ScriptExecutionException.class)
          .hasMessageContaining("허용되지 않은 선행 문장");

      // then: 검증에서 걸렸으므로 본 스크립트(INSERT)는 아예 실행되지 않았다.
      assertThat(dataDsl.fetchCount(DSL.table(DSL.name(DataSchema.current(), table)))).isZero();
    } finally {
      dataDsl.execute("DROP TABLE IF EXISTS " + DataSchema.qualify(table));
    }
  }

  // ── WD-426: 잠금 전용 선행 문장과 자기 출력 다시 채우기 문장(실행기 끈 로컬 경로) ─────────────────────────────

  /** PK(업무 키, ux_<table>_pk 유니크 인덱스)가 있는 출력 테이블 — 다시 채우기 문장이 옛 행과 키가 부딪히지 않는지까지 본다. */
  private String createKeyedOutput(String prefix) {
    String table = prefix + UUID.randomUUID().toString().replace("-", "").substring(0, 8);
    dataTableService.createTable(
        table,
        List.of(
            new DatasetColumnRequest("code", "code", "TEXT", null, false, false, null, true),
            new DatasetColumnRequest("name", "name", "TEXT", null, true, false, null, false)));
    dataDsl.execute(
        "INSERT INTO "
            + DataSchema.qualify(table)
            + " (code, name) VALUES ('K1', 'a'), ('K2', 'b')");
    return table;
  }

  private List<String> namesOf(String table) {
    return dataDsl
        .fetch("SELECT name FROM " + DataSchema.qualify(table) + " ORDER BY code")
        .getValues(0, String.class);
  }

  /**
   * 자기 출력 다시 채우기 — 잠금 전용 선행 문장 + 한 문장이 비우기 전 출력을 읽어 다시 채운다(PK 출력이어도 23505 없이). 실행기 끈 경로의 검증기는 데이터
   * 변경 CTE 를 통째로 파싱하지 못하므로 정확한 형태를 확인하고 안쪽 SELECT 만 검증한다.
   */
  @Test
  void 자기_출력_다시_채우기_문장은_비우기_전_출력을_읽어_다시_채운다() {
    String table = createKeyedOutput("wd426_reload_");
    try {
      sqlScriptExecutor.execute(
          List.of(OutputClearStatement.lockOnly(table)),
          OutputClearStatement.reloadFromOwnOutput(
              table,
              List.of("code", "name"),
              "SELECT code, name || '+' AS name FROM " + DataSchema.qualify(table)));

      assertThat(namesOf(table)).containsExactly("a+", "b+");
    } finally {
      dataDsl.execute("DROP TABLE IF EXISTS " + DataSchema.qualify(table));
    }
  }

  /**
   * 다시 채우기 문장은 같은 출력의 잠금 전용 선행 문장과만 실행한다 — 잠금이 없거나(#731 직렬화가 빠진다) 다른 테이블이면, 안쪽이 조회문이 아니면(검증기가 안쪽만
   * 보므로) 아무것도 실행하지 않고 거부한다.
   */
  @Test
  void 다시_채우기_문장은_같은_출력의_잠금_전용_선행문과_조회문_안쪽만_받는다() {
    String table = createKeyedOutput("wd426_reload_guard_");
    String reload =
        OutputClearStatement.reloadFromOwnOutput(
            table, List.of("code", "name"), "SELECT code, name FROM " + DataSchema.qualify(table));
    try {
      assertThatThrownBy(() -> sqlScriptExecutor.execute(List.of(), reload))
          .isInstanceOf(ScriptExecutionException.class)
          .hasMessageContaining("잠금 전용 선행 문장");
      assertThatThrownBy(
              () ->
                  sqlScriptExecutor.execute(List.of(OutputClearStatement.deleteAll(table)), reload))
          .isInstanceOf(ScriptExecutionException.class);
      assertThatThrownBy(
              () ->
                  sqlScriptExecutor.execute(
                      List.of(OutputClearStatement.lockOnly(table + "_other")), reload))
          .isInstanceOf(ScriptExecutionException.class);
      String dmlInside =
          OutputClearStatement.reloadFromOwnOutput(
              table,
              List.of("code", "name"),
              "DELETE FROM " + DataSchema.qualify(table) + " RETURNING code, name");
      assertThatThrownBy(
              () ->
                  sqlScriptExecutor.execute(
                      List.of(OutputClearStatement.lockOnly(table)), dmlInside))
          .isInstanceOf(ScriptExecutionException.class)
          .hasMessageContaining("조회문");

      assertThat(namesOf(table)).as("거부된 문장은 아무것도 바꾸지 않는다").containsExactly("a", "b");
    } finally {
      dataDsl.execute("DROP TABLE IF EXISTS " + DataSchema.qualify(table));
    }
  }

  /**
   * 반대쪽 짝 — 잠금 전용 선행 문장은 같은 출력을 다시 채우는 문장과만 실행한다. 일반 INSERT·UPDATE 와 오면(REPLACE 인데 출력이 비워지지 않아 이전
   * 출력에 새 결과가 덧붙는다), 전체 비우기와 섞여 와도, 다른 출력을 다시 채우는 문장과 와도 아무것도 실행하지 않고 거부한다.
   */
  @Test
  void 잠금_전용_선행문은_같은_출력의_다시_채우기_문장과만_받는다() {
    String table = createKeyedOutput("wd426_lock_pair_");
    String other = createKeyedOutput("wd426_lock_pair_other_");
    String lockOnly = OutputClearStatement.lockOnly(table);
    String insert = "INSERT INTO " + DataSchema.qualify(table) + " (code, name) VALUES ('K3', 'c')";
    String update = "UPDATE " + DataSchema.qualify(table) + " SET name = name || '+'";
    try {
      for (String body : List.of(insert, update)) {
        assertThatThrownBy(() -> sqlScriptExecutor.execute(List.of(lockOnly), body))
            .as(body)
            .isInstanceOf(ScriptExecutionException.class)
            .hasMessageContaining("잠금 전용 선행 문장은 같은 출력을 다시 채우는 문장과만");
      }
      assertThatThrownBy(
              () ->
                  sqlScriptExecutor.execute(
                      List.of(OutputClearStatement.deleteAll(table), lockOnly), insert))
          .isInstanceOf(ScriptExecutionException.class)
          .hasMessageContaining("잠금 전용 선행 문장은 같은 출력을 다시 채우는 문장과만");
      String reloadOther =
          OutputClearStatement.reloadFromOwnOutput(
              other,
              List.of("code", "name"),
              "SELECT code, name FROM " + DataSchema.qualify(other));
      assertThatThrownBy(() -> sqlScriptExecutor.execute(List.of(lockOnly), reloadOther))
          .isInstanceOf(ScriptExecutionException.class)
          .hasMessageContaining("같은 출력의 잠금 전용 선행 문장");

      assertThat(namesOf(table)).as("거부된 조합은 아무것도 바꾸지 않는다").containsExactly("a", "b");
      assertThat(namesOf(other)).containsExactly("a", "b");
    } finally {
      dataDsl.execute("DROP TABLE IF EXISTS " + DataSchema.qualify(table));
      dataDsl.execute("DROP TABLE IF EXISTS " + DataSchema.qualify(other));
    }
  }

  /**
   * 잠금 전용 선행 문장은 아무 행도 지우지 않는다 — 함께 온 다시 채우기 문장이 비우기 전 출력을 그대로 읽는다(지웠다면 빈 결과가 남는다). 접미사가 정확히 "
   * WHERE false" 가 아닌 변형은 짝과 무관하게 형태 검사에서 본 스크립트 실행 전에 거부한다.
   */
  @Test
  void 잠금_전용_선행문은_행을_지우지_않고_변형은_거부된다() {
    String table = createKeyedOutput("wd426_lock_only_");
    String base = OutputClearStatement.deleteAll(table);
    String insert = "INSERT INTO " + DataSchema.qualify(table) + " (code, name) VALUES ('K3', 'c')";
    try {
      sqlScriptExecutor.execute(
          List.of(OutputClearStatement.lockOnly(table)),
          OutputClearStatement.reloadFromOwnOutput(
              table,
              List.of("code", "name"),
              "SELECT code, name FROM "
                  + DataSchema.qualify(table)
                  + " UNION ALL SELECT 'K3', 'c'"));
      assertThat(namesOf(table)).containsExactly("a", "b", "c");

      for (String variant :
          List.of(
              base + " WHERE false OR true",
              base + " WHERE 1=1",
              base + " WHERE FALSE",
              base + " WHERE false;DELETE FROM " + DataSchema.qualify(table),
              base + " WHERE false\n",
              base + " WHERE false WHERE false")) {
        assertThatThrownBy(() -> sqlScriptExecutor.execute(List.of(variant), insert))
            .as(variant)
            .isInstanceOf(ScriptExecutionException.class)
            .hasMessageContaining("허용되지 않은 선행 문장");
      }
      assertThat(namesOf(table)).as("거부된 변형은 실행되지 않는다").containsExactly("a", "b", "c");
    } finally {
      dataDsl.execute("DROP TABLE IF EXISTS " + DataSchema.qualify(table));
    }
  }
}
