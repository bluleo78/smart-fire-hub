package com.smartfirehub.securitylevel.sql;

import static com.tngtech.archunit.lang.syntax.ArchRuleDefinition.methods;
import static org.assertj.core.api.Assertions.assertThat;

import com.smartfirehub.analytics.service.AnalyticsQueryExecutionService;
import com.smartfirehub.dataset.service.DataTableQueryService;
import com.smartfirehub.global.util.AdhocSqlStatements;
import com.smartfirehub.pipeline.service.PipelineAsyncRunner;
import com.smartfirehub.pipeline.service.PipelineSecurityGate;
import com.smartfirehub.pipeline.service.SqlColumnProbe;
import com.smartfirehub.pipeline.service.SqlScriptExecutor;
import com.smartfirehub.pipeline.service.TiberoIncrementalCursor;
import com.smartfirehub.pipeline.service.executor.DbExecutorBulkMover;
import com.smartfirehub.pipeline.service.executor.DbExecutorClient;
import com.smartfirehub.pipeline.service.executor.ExecutorClient;
import com.smartfirehub.pipeline.service.step.MySqlStepDialect;
import com.smartfirehub.pipeline.service.step.RemoteStoreStepDialect;
import com.smartfirehub.pipeline.service.step.TiberoStepDialect;
import com.tngtech.archunit.core.domain.JavaAccess;
import com.tngtech.archunit.core.domain.JavaClasses;
import com.tngtech.archunit.core.domain.JavaCodeUnit;
import com.tngtech.archunit.core.domain.JavaMethod;
import com.tngtech.archunit.core.importer.ClassFileImporter;
import com.tngtech.archunit.core.importer.ImportOption;
import com.tngtech.archunit.lang.ArchCondition;
import com.tngtech.archunit.lang.ConditionEvents;
import com.tngtech.archunit.lang.SimpleConditionEvent;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Set;
import java.util.stream.Collectors;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;

/**
 * 사용자 SQL 실행 지점의 허용 호출자를 동결한다(스펙 §4.1, §7.1 "실행 지점 누락").
 *
 * <p>왜 싱크를 다섯 종류나 묶는가: 애드혹 실행은 executor 활성 시 AdhocSqlStatements 를 거치지 않고 ExecutorClient 로 간다(판단 사항
 * 3). 관문(GuardedSqlExecutor)만 막으면 executor 경로가 열린 채 남는다. 새 호출자를 추가하려면 이 파일을 고쳐야 하므로 리뷰에서 반드시 드러난다.
 *
 * <p>실행 서비스 자신이 허용 목록에 들어간 이유: 테스트용 문자열 오버로드({@code execute(String, …)}·{@code executeQuery(String,
 * …)})가 정규화 후 같은 이름의 {@code NormalizedSql} 오버로드로 위임하는 자기 호출도 호출로 집계된다. 그 문자열 오버로드는 판정 없이 정규화만 하므로
 * 프로덕션에서 아무도 부르면 안 된다 — 별도 규칙({@code stringOverloads_haveNoProductionCallers})이 막는다.
 *
 * <p>모든 규칙은 호출뿐 아니라 메서드 참조도 접근으로 센다({@link #onlyBeAccessedBy}).
 *
 * <p>파이프라인 싱크는 세 규칙으로 쪼갰다 — ArchUnit 의 {@code that().and().or()} 체인은 왼쪽부터 결합되어 한 규칙에 묶으면 앞 두 싱크가
 * 검사에서 빠진다. 파이프라인 싱크의 허용 호출자(러너)는 사용자 SQL 을 판정 없이 실행하지 않도록, 싱크를 부르는 러너 메서드가 실행 주체 판정({@link
 * PipelineSecurityGate#checkStepSqlForRun})도 부르는지 별도 규칙({@code
 * runnerMethodsThatRunUserSql_judgeRunAsUser})이 고정한다. 순서(판정이 실행보다 먼저)는 ArchUnit 으로 볼 수 없어
 * PipelineSqlAccessTest(통합)가 맡는다.
 *
 * <p>Tibero 파이프라인 싱크(db-executor 로 SQL 을 보내는 지점)는 두 층으로 묶는다 — {@link DbExecutorClient} 의 SQL 전송
 * 메서드는 방언과 대량 이동기만, 방언의 실행·탐침 메서드는 러너만 부른다. 방언({@link TiberoStepDialect})이 다음 저장소의 확장 지점이라, 새 호출자가
 * 방언·싱크를 직접 불러 러너의 실행 주체 판정을 우회하기 쉽기 때문이다. 별도 클래스로 두지 않고 여기에 둔 이유: 프로덕션 클래스 그래프를 두 번째로 가져오면 스위트 힙
 * 부담이 커진다({@link #PROD} 주석).
 */
class SqlGateArchitectureTest {

  /**
   * 프로덕션 클래스 그래프. 클래스 단위로 한 번만 가져오고 끝나면 놓는다 — {@code static final} 로 붙잡으면 전체 백엔드 스위트가 같은 JVM 에서 도는
   * 동안 이 큰 그래프가 끝까지 남아 테스트 JVM(기본 힙 512MB)이 힙 부족에 가까워진다. 외부 라이브러리 추적은 test resources 의
   * archunit.properties 가 끈다(실측: 끄기 전 pre-commit 전체 스위트가 OutOfMemoryError 로 죽었다).
   */
  private static JavaClasses PROD;

  @BeforeAll
  static void importProductionClasses() {
    PROD =
        new ClassFileImporter()
            .withImportOption(ImportOption.Predefined.DO_NOT_INCLUDE_TESTS)
            // jOOQ 생성 코드(com.smartfirehub.jooq)는 SQL 싱크를 부르지 않는다 — 가져오지 않아 힙을 아낀다.
            .withImportOption(location -> !location.contains("/com/smartfirehub/jooq/"))
            .importPackages("com.smartfirehub");
  }

  @AfterAll
  static void releaseProductionClasses() {
    PROD = null;
  }

  /**
   * 메서드에 대한 <b>모든 접근</b>(호출 + 메서드 참조 {@code obj::method})이 허용 클래스(중첩·익명·람다 포함)에서만 오는지 본다.
   *
   * <p>왜 ArchUnit 의 {@code onlyBeCalled()} 가 아닌가: 그것은 호출만 보고 메서드 참조는 보지 않는다 — {@code BiFunction<…>
   * f = dataTableQueryService::executeQuery} 한 줄로 관문을 우회해도 초록이었다(실측). {@link
   * JavaMethod#getAccessesToSelf()} 는 호출과 참조를 함께 돌려준다. 허용 목록이 비면 "프로덕션 접근 금지"다.
   */
  private static ArchCondition<JavaMethod> onlyBeAccessedBy(Class<?>... allowed) {
    Set<String> names = Arrays.stream(allowed).map(Class::getName).collect(Collectors.toSet());
    return new ArchCondition<>("only be accessed (called or referenced) by " + names) {
      @Override
      public void check(JavaMethod method, ConditionEvents events) {
        for (JavaAccess<?> access : method.getAccessesToSelf()) {
          String origin = access.getOriginOwner().getName();
          boolean ok = names.stream().anyMatch(n -> origin.equals(n) || origin.startsWith(n + "$"));
          if (!ok) {
            events.add(SimpleConditionEvent.violated(access, access.getDescription()));
          }
        }
      }
    };
  }

  /** 데이터셋 /query 실행 서비스 — 관문만 부른다. */
  @Test
  void datasetQueryExecution_onlyThroughGate() {
    methods()
        .that()
        .areDeclaredIn(DataTableQueryService.class)
        .and()
        .haveName("executeQuery")
        .should(onlyBeAccessedBy(GuardedSqlExecutor.class, DataTableQueryService.class))
        .check(PROD);
  }

  /**
   * 애널리틱스 실행 서비스(애드혹·저장 쿼리·차트·대시보드) — 관문만 부른다. Tibero 테넌트용 트랜잭션 없는 진입({@code executeOnTibero},
   * WD-76)도 판정 없이 실행되는 경로이므로 같은 규칙에 묶는다.
   */
  @Test
  void analyticsExecution_onlyThroughGate() {
    methods()
        .that()
        .areDeclaredIn(AnalyticsQueryExecutionService.class)
        .and()
        .haveNameMatching("execute|executeOnTibero|executeOnMysql")
        .should(onlyBeAccessedBy(GuardedSqlExecutor.class, AnalyticsQueryExecutionService.class))
        .check(PROD);
  }

  /**
   * 판정 없이 정규화만 하는 문자열 오버로드는 프로덕션 호출자가 없어야 한다 — 관문이 실수로 이쪽을 부르면 판정 문자열과 실행 문자열이 다시 갈라진다(같은 정규화를 두 번
   * 하게 되어 "판정 = 실행"이 구조가 아니라 우연이 된다).
   */
  @Test
  void stringOverloads_haveNoProductionCallers() {
    methods()
        .that()
        .areDeclaredIn(DataTableQueryService.class)
        .and()
        .haveName("executeQuery")
        .and()
        .haveRawParameterTypes(String.class, int.class)
        .should(onlyBeAccessedBy())
        .check(PROD);
    methods()
        .that()
        .areDeclaredIn(AnalyticsQueryExecutionService.class)
        .and()
        .haveName("execute")
        .and()
        .haveRawParameterTypes(String.class, int.class, boolean.class)
        .should(onlyBeAccessedBy())
        .check(PROD);
  }

  /** AdhocSqlStatements 자신: 내부 헬퍼(rollbackToSavepointOrRethrow 등)의 자기 호출 허용. */
  @Test
  void adhocStatements_onlyFromTheTwoExecutionServices() {
    methods()
        .that()
        .areDeclaredIn(AdhocSqlStatements.class)
        .and()
        .haveNameMatching("fetch|execute")
        .should(
            onlyBeAccessedBy(
                DataTableQueryService.class,
                AnalyticsQueryExecutionService.class,
                AdhocSqlStatements.class))
        .check(PROD);
  }

  @Test
  void executorQuery_onlyFromAnalyticsAndGate() {
    methods()
        .that()
        .areDeclaredIn(ExecutorClient.class)
        .and()
        .haveName("executeQuery")
        .should(onlyBeAccessedBy(AnalyticsQueryExecutionService.class, GuardedSqlExecutor.class))
        .check(PROD);
  }

  /**
   * Tibero 분석 조회(db-executor /execute/query) — 사용자 SQL 은 서비스 하나({@link TiberoQueryService})만 부른다.
   * 예외 하나: {@link TiberoIncrementalCursor} 는 사용자 SQL 이 아니라 고정 상수 문장(증분 커서 후보 조회)만 보낸다 — db-executor
   * 가드도 그 문장 전체 일치만 허용한다.
   */
  @Test
  void dbExecutorQuery_onlyFromTiberoQueryService() {
    methods()
        .that()
        .areDeclaredIn(DbExecutorClient.class)
        .and()
        .haveName("executeQuery")
        .should(onlyBeAccessedBy(TiberoQueryService.class, TiberoIncrementalCursor.class))
        .check(PROD);
  }

  /** Tibero 분석 조회 서비스 — 분석 실행 서비스·데이터셋 조회 서비스·관문만 부른다. */
  @Test
  void tiberoQueryService_onlyFromAnalyticsAndGate() {
    methods()
        .that()
        .areDeclaredIn(TiberoQueryService.class)
        .and()
        .haveName("run")
        .should(
            onlyBeAccessedBy(
                AnalyticsQueryExecutionService.class,
                DataTableQueryService.class,
                GuardedSqlExecutor.class))
        .check(PROD);
  }

  /**
   * MySQL 분석 조회 서비스(WD-1513) — 분석 실행 서비스·데이터셋 조회 서비스·관문만 부른다(RO 연결로 사용자 SQL 을 실행하는 유일한 서비스). 자기 호출은
   * {@code run(sql, maxRows)} 가 제한 시간을 받는 오버로드로 위임하는 것뿐이다.
   */
  @Test
  void mysqlQueryService_onlyFromAnalyticsAndGate() {
    methods()
        .that()
        .areDeclaredIn(MysqlQueryService.class)
        .and()
        .haveName("run")
        .should(
            onlyBeAccessedBy(
                AnalyticsQueryExecutionService.class,
                DataTableQueryService.class,
                GuardedSqlExecutor.class,
                MysqlQueryService.class))
        .check(PROD);
  }

  /** 파이프라인 SQL 스텝 실행(executor) — 러너만. ExecutorClient 자신은 오버로드 위임 때문에 허용. */
  @Test
  void executorSql_onlyFromRunner() {
    methods()
        .that()
        .areDeclaredIn(ExecutorClient.class)
        .and()
        .haveName("executeSql")
        .should(onlyBeAccessedBy(PipelineAsyncRunner.class, ExecutorClient.class))
        .check(PROD);
  }

  /** 파이프라인 SQL 스크립트 직접 실행 — 러너만. SqlScriptExecutor 자신은 오버로드 위임 때문에 허용. */
  @Test
  void sqlScriptExecutor_onlyFromRunner() {
    methods()
        .that()
        .areDeclaredIn(SqlScriptExecutor.class)
        .and()
        .haveName("execute")
        .should(onlyBeAccessedBy(PipelineAsyncRunner.class, SqlScriptExecutor.class))
        .check(PROD);
  }

  /** 파이프라인 출력 컬럼 탐지(사용자 SQL 을 LIMIT 0 으로 실행) — 러너만. */
  @Test
  void sqlColumnProbe_onlyFromRunner() {
    methods()
        .that()
        .areDeclaredIn(SqlColumnProbe.class)
        .and()
        .haveName("columnsWithTypes")
        .should(onlyBeAccessedBy(PipelineAsyncRunner.class))
        .check(PROD);
  }

  /**
   * 사용자 SQL 을 바이트 그대로 보내는 조리법(VerbatimSql — 패키지 전용) — 파이프라인 싱크 두
   * 곳(SqlScriptExecutor·SqlColumnProbe)만. 같은 패키지의 러너 등이 이 헬퍼로 판정 없이 사용자 SQL 을 실행하는 지점을 새로 만들지 못하게
   * 한다. 클래스가 패키지 전용이라 이름으로 고르고, 고른 메서드가 없으면(이름 변경 등) 규칙이 공허해지므로 실패로 본다.
   */
  @Test
  void verbatimSql_onlyFromPipelineSinks() {
    methods()
        .that()
        .areDeclaredInClassesThat()
        .haveFullyQualifiedName("com.smartfirehub.pipeline.service.VerbatimSql")
        .should(onlyBeAccessedBy(SqlScriptExecutor.class, SqlColumnProbe.class))
        .allowEmptyShould(false)
        .check(PROD);
  }

  /**
   * db-executor 로 SQL 을 보내는 두 메서드({@code executeSql}·{@code probe}) — 원격 저장소 방언(Tibero·MySQL,
   * WD-1516)과 대량 이동기만. DbExecutorClient 자신은 {@code executeSql} 오버로드 위임 때문에 허용한다.
   */
  @Test
  void dbExecutorSqlSinks_onlyFromRemoteDialectsAndBulkMover() {
    methods()
        .that()
        .areDeclaredIn(DbExecutorClient.class)
        .and()
        .haveNameMatching("executeSql|probe")
        .should(
            onlyBeAccessedBy(
                TiberoStepDialect.class,
                MySqlStepDialect.class,
                DbExecutorBulkMover.class,
                DbExecutorClient.class))
        .check(PROD);
  }

  /**
   * 원격 저장소 방언(Tibero·MySQL)의 SQL 실행 본체와 열 탐침 — 러너만. 방언 자신은 {@code executeSql} 안에서 탐침을 부르는 자기 호출과
   * {@code probeRemote}→{@code probeTibero} 위임 때문에 허용한다. 공통 계약({@link RemoteStoreStepDialect})을 통한
   * 호출도 같은 규칙이다.
   */
  @Test
  void remoteDialectSinks_onlyFromRunner() {
    methods()
        .that()
        .areDeclaredIn(TiberoStepDialect.class)
        .or()
        .areDeclaredIn(MySqlStepDialect.class)
        .or()
        .areDeclaredIn(RemoteStoreStepDialect.class)
        .and()
        .haveNameMatching("executeSql|probeTibero|probeRemote")
        .should(
            onlyBeAccessedBy(
                PipelineAsyncRunner.class, TiberoStepDialect.class, MySqlStepDialect.class))
        .allowEmptyShould(false)
        .check(PROD);
  }

  /**
   * 파이프라인 싱크(ExecutorClient.executeSql·SqlScriptExecutor.execute·SqlColumnProbe.columnsWithTypes)에
   * 접근하는 러너 메서드는 같은 메서드 안에서 실행 주체 판정({@link PipelineSecurityGate#checkStepSqlForRun})에도 접근해야
   * 한다(Task 17). 판정을 지우거나 판정 없는 새 실행 메서드를 만들면 실패한다. 싱크 접근 메서드가 하나도 없으면 규칙이 공허하므로 그것도 실패로 본다.
   */
  @Test
  void runnerMethodsThatRunUserSql_judgeRunAsUser() {
    List<String> sinkUsers = new ArrayList<>();
    List<String> unjudged = new ArrayList<>();
    // 러너 자신 + 중첩·익명 클래스(PipelineAsyncRunner$…) — 싱크 허용 목록이 이들을 함께 허용하므로 여기서도 함께 본다. 중첩 클래스의
    // 싱크 호출 메서드는 그 메서드 안에서 판정을 부르지 않으면 걸린다(보수적 — 판정을 바깥 메서드에 두고 안에서 실행하는 형태도 거부).
    String runner = PipelineAsyncRunner.class.getName();
    List<JavaCodeUnit> units =
        PROD.stream()
            .filter(c -> c.getName().equals(runner) || c.getName().startsWith(runner + "$"))
            .flatMap(c -> c.getCodeUnits().stream())
            .toList();
    for (JavaCodeUnit unit : units) {
      boolean touchesSink =
          unit.getAccessesFromSelf().stream()
              .anyMatch(
                  a ->
                      isAccessTo(a, ExecutorClient.class, "executeSql")
                          || isAccessTo(a, SqlScriptExecutor.class, "execute")
                          || isAccessTo(a, SqlColumnProbe.class, "columnsWithTypes"));
      if (!touchesSink) {
        continue;
      }
      sinkUsers.add(unit.getFullName());
      boolean judges =
          unit.getAccessesFromSelf().stream()
              .anyMatch(a -> isAccessTo(a, PipelineSecurityGate.class, "checkStepSqlForRun"));
      if (!judges) {
        unjudged.add(unit.getFullName());
      }
    }
    assertThat(sinkUsers).as("러너에 싱크 접근 메서드가 있어야 규칙이 의미가 있다").isNotEmpty();
    assertThat(unjudged).as("실행 주체 판정 없이 사용자 SQL 을 실행하는 러너 메서드").isEmpty();
  }

  /** 접근 대상이 지정 클래스의 지정 이름 멤버인가. */
  private static boolean isAccessTo(JavaAccess<?> access, Class<?> owner, String name) {
    return access.getTargetOwner().isEquivalentTo(owner) && access.getName().equals(name);
  }
}
