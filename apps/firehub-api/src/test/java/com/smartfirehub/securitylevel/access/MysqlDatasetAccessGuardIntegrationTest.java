package com.smartfirehub.securitylevel.access;

import static com.smartfirehub.dataset.storage.mysql.MysqlTestEnvironment.col;
import static com.smartfirehub.jooq.Tables.DATASET;
import static com.smartfirehub.jooq.Tables.SECURITY_LEVEL;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.smartfirehub.analytics.dto.AnalyticsQueryResponse;
import com.smartfirehub.dataset.dto.CreateDatasetRequest;
import com.smartfirehub.dataset.service.DatasetService;
import com.smartfirehub.dataset.storage.mysql.MysqlTenantIntegrationTestBase;
import com.smartfirehub.global.exception.CodedApiException;
import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.pipeline.exception.UnsafeSqlException;
import com.smartfirehub.securitylevel.sql.GuardedSqlExecutor;
import com.smartfirehub.support.TenantRlsTestSupport;
import java.util.List;
import java.util.Set;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;

/**
 * MySQL 테넌트의 보안 등급 열람 판정 실서버 시험(WD-1513) — Testcontainers MySQL 8.4 위의 실제 데이터셋 테이블로, 관문({@link
 * GuardedSqlExecutor})이 MySQL 규칙(미한정 이름 = 테넌트 database, 백틱 한정, 대소문자 그대로)으로 판정하고 허용한 SQL 만 MySQL 에서
 * 실행하는지 본다. 등급 밖 테이블은 PG 와 같은 403, MySQL 어휘가 모호한 원문은 판정 전에 거부된다. Docker 가 없으면 클래스째 건너뛴다.
 */
class MysqlDatasetAccessGuardIntegrationTest extends MysqlTenantIntegrationTestBase {

  private static final String VISIBLE = "sg_mysql_visible";
  private static final String HIDDEN = "sg_mysql_hidden";

  /** 예약어와 같은 물리 이름의 볼 수 있는 데이터셋 — TABLE 문 우회(리뷰 Critical 1)의 미끼다. */
  private static final String TABLE_NAMED = "table";

  @Autowired private GuardedSqlExecutor gate;
  @Autowired private DatasetService datasetService;

  private Long userId;

  /** 테넌트 기본 등급(내부, rank 2)까지만 볼 수 있는 자격 — 기밀(rank 4) 데이터셋은 못 본다. */
  private Clearance clearance;

  @BeforeAll
  void prepare() {
    userId = TenantRlsTestSupport.insertUser(dsl, "sg-mysql-");
    TenantContext.set(env.tenantId);
    createDataset("MySQL 공개 주문", VISIBLE);
    long hiddenId = createDataset("MySQL 기밀 주문", HIDDEN);
    createDataset("MySQL 예약어 이름", TABLE_NAMED);
    // 시험 테넌트에는 기본 등급(내부, rank 2)만 있다 — 더 높은 등급을 하나 만들어 숨김 데이터셋에 붙인다.
    TenantRlsTestSupport.runInTenantTransaction(
        fixtureTransactionTemplate,
        env.tenantId,
        () -> {
          long secret =
              dsl.insertInto(SECURITY_LEVEL)
                  .set(SECURITY_LEVEL.TENANT_ID, env.tenantId)
                  .set(SECURITY_LEVEL.RANK, 4)
                  .set(SECURITY_LEVEL.NAME, "기밀")
                  .set(SECURITY_LEVEL.IS_DEFAULT, false)
                  .returning(SECURITY_LEVEL.ID)
                  .fetchSingle(SECURITY_LEVEL.ID);
          dsl.update(DATASET)
              .set(DATASET.SECURITY_LEVEL_ID, secret)
              .where(DATASET.ID.eq(hiddenId))
              .execute();
        });
    env.dba("INSERT INTO " + env.qualified(VISIBLE) + " (region, qty) VALUES ('서울', 3)");
    env.dba("INSERT INTO " + env.qualified(HIDDEN) + " (region, qty) VALUES ('기밀', 9)");
    env.dba("INSERT INTO " + env.qualified(TABLE_NAMED) + " (region, qty) VALUES ('미끼', 1)");
    clearance = new Clearance(userId, env.tenantId, 2, Set.of(), false, Set.of("dataset:read"));
  }

  /** 데이터셋(메타 + MySQL 물리 테이블)을 만든다. */
  private long createDataset(String name, String table) {
    return datasetService
        .createDataset(
            new CreateDatasetRequest(
                name,
                table,
                null,
                null,
                "TABLE",
                "SOURCE",
                List.of(col("region", "TEXT"), col("qty", "INTEGER")),
                null),
            userId)
        .id();
  }

  @Override
  protected void cleanUpFixtures() {
    deleteDatasetFixtures(userId);
  }

  @BeforeEach
  void useMysqlTenant() {
    TenantContext.set(env.tenantId);
  }

  /** 분석 관문으로 판정하고 실행한다 — 차트·대시보드·저장 쿼리 실행과 같은 길이다. */
  private AnalyticsQueryResponse run(String sql) {
    return gate.executeJudgedAnalytics(gate.judgeAnalytics(clearance, sql), 100, true);
  }

  @Test
  void 열람_가능한_테이블은_미한정이든_백틱_한정이든_MySQL_에서_읽는다() {
    for (String ref : List.of(VISIBLE, "`" + VISIBLE + "`", env.qualified(VISIBLE))) {
      AnalyticsQueryResponse r = run("SELECT region, qty FROM " + ref);
      assertThat(r.error()).as(ref).isNull();
      assertThat(r.rows()).as(ref).extracting(m -> m.get("region")).containsExactly("서울");
    }
    assertThat(gate.allowsDatasetQuery(clearance, "SELECT * FROM " + VISIBLE)).isTrue();
  }

  @Test
  void 등급_밖_테이블은_미한정이든_백틱_한정이든_403() {
    for (String sql :
        List.of(
            "SELECT * FROM " + HIDDEN,
            "SELECT * FROM " + env.qualified(HIDDEN),
            "SELECT * FROM " + VISIBLE + " v JOIN " + HIDDEN + " h ON v.qty = h.qty",
            "WITH x AS (SELECT * FROM " + HIDDEN + ") SELECT * FROM x")) {
      assertThatThrownBy(() -> run(sql))
          .as(sql)
          .isInstanceOf(CodedApiException.class)
          .extracting(e -> ((CodedApiException) e).code())
          .isEqualTo(DatasetAccessGuard.SQL_ACCESS_DENIED_CODE);
    }
    assertThat(gate.allowsDatasetQuery(clearance, "SELECT * FROM " + HIDDEN)).isFalse();
  }

  @Test
  void 다른_database와_메타에_없는_테이블은_403() {
    for (String sql :
        List.of(
            "SELECT * FROM `GENIA_T999`.`t`",
            "SELECT * FROM `" + env.schema.toLowerCase() + "`.`" + VISIBLE + "`",
            "SELECT * FROM mysql.user",
            "SELECT * FROM no_such_table_x")) {
      assertThatThrownBy(() -> run(sql))
          .as(sql)
          .isInstanceOf(CodedApiException.class)
          .extracting(e -> ((CodedApiException) e).code())
          .isEqualTo(DatasetAccessGuard.SQL_ACCESS_DENIED_CODE);
    }
  }

  @Test
  void MySQL_어휘가_모호한_원문은_판정_전에_거부된다() {
    for (String sql :
        List.of("SELECT * FROM \"" + VISIBLE + "\"", "SELECT * FROM " + VISIBLE + " # " + HIDDEN)) {
      // 분석 관문: Tibero 어휘 거부와 같이 실행 오류 응답(200 + error)
      AnalyticsQueryResponse r = run(sql);
      assertThat(r.error()).as(sql).isNotNull();
      assertThat(r.rows()).as(sql).isEmpty();
      // 데이터셋 /query 판정: 400(UnsafeSqlException), 이력 열람: 가림
      assertThatThrownBy(() -> gate.judgeDatasetQuery(clearance, sql))
          .as(sql)
          .isInstanceOf(UnsafeSqlException.class);
      assertThat(gate.allowsDatasetQuery(clearance, sql)).as(sql).isFalse();
    }
  }

  /**
   * 리뷰 Critical 1 — 판정기는 {@code (table hidden) x} 를 볼 수 있는 {@code table} 데이터셋 + 별칭으로 읽지만 MySQL 8.4
   * 는 {@code TABLE hidden} 을 실행해 숨김 행을 돌려준다. 어휘 검사가 판정 전에 거부해 숨김 행이 나가지 않아야 한다.
   */
  @Test
  void TABLE_문으로_등급_밖_테이블을_읽을_수_없다() {
    // 미끼 데이터셋 자체는 백틱 이름으로 정상 조회된다(양성 대조).
    AnalyticsQueryResponse bait = run("SELECT region FROM `" + TABLE_NAMED + "`");
    assertThat(bait.error()).isNull();
    assertThat(bait.rows()).extracting(m -> m.get("region")).containsExactly("미끼");

    for (String sql :
        List.of(
            "SELECT * FROM (table " + HIDDEN + ") x",
            "SELECT * FROM (TABLE " + HIDDEN + ") " + TABLE_NAMED,
            "WITH x AS (TABLE " + HIDDEN + ") SELECT * FROM x",
            "TABLE " + HIDDEN,
            "SELECT * FROM (VALUES ROW(1)) v")) {
      AnalyticsQueryResponse r = run(sql);
      assertThat(r.error()).as(sql).isNotNull();
      assertThat(r.rows()).as(sql).isEmpty();
      assertThatThrownBy(() -> gate.judgeDatasetQuery(clearance, sql))
          .as(sql)
          .isInstanceOf(UnsafeSqlException.class);
      assertThat(gate.allowsDatasetQuery(clearance, sql)).as(sql).isFalse();
    }
  }
}
