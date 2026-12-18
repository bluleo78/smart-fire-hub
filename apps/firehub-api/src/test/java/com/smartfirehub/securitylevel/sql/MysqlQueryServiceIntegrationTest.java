package com.smartfirehub.securitylevel.sql;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.smartfirehub.dataset.storage.mysql.MysqlTenantIntegrationTestBase;
import com.smartfirehub.dataset.storage.mysql.MysqlValues;
import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.global.util.AdhocSqlErrorMessages;
import java.math.BigDecimal;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.SQLTimeoutException;
import java.sql.Statement;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;

/**
 * {@link MysqlQueryService} 실서버 시험(WD-1513) — Testcontainers MySQL 8.4 위에서 검증→RO 연결 실행→결과·오류 변환을 확인한다. 연결
 * 성질(기본 database·다중 문장 거부·JDBC 이스케이프)은 서비스가 그 성질에 기대므로 여기서 고정한다. Docker 가 없으면 클래스째 건너뛴다.
 */
class MysqlQueryServiceIntegrationTest extends MysqlTenantIntegrationTestBase {

  private static final AtomicInteger SEQ = new AtomicInteger();

  @Autowired private MysqlQueryService service;

  private final List<String> created = new ArrayList<>();

  @BeforeEach
  void useMysqlTenant() {
    TenantContext.set(env.tenantId);
  }

  @AfterEach
  void cleanUp() {
    for (String t : created) {
      env.dba("DROP TABLE IF EXISTS " + env.qualified(t));
    }
    created.clear();
  }

  /** 시험 테이블을 만든다(DBA). 정리 대상에 올린다. */
  private String table(String ddlColumns) {
    String t = "mysql_q_" + SEQ.incrementAndGet();
    created.add(t);
    env.dba("CREATE TABLE " + env.qualified(t) + " (" + ddlColumns + ")");
    return t;
  }

  @Test
  void 정상_SELECT_결과를_돌려준다() {
    String t = table("id BIGINT, name VARCHAR(20)");
    env.dba("INSERT INTO " + env.qualified(t) + " VALUES (1, '가'), (2, '나')");

    ExternalQueryOutcome out =
        service.run("SELECT id, name FROM " + env.qualified(t) + " ORDER BY id", 100);

    assertThat(out.error()).isNull();
    assertThat(out.columns()).containsExactly("id", "name");
    assertThat(out.rows()).extracting(r -> r.get("name")).containsExactly("가", "나");
    assertThat(out.rows()).extracting(r -> r.get("id")).containsExactly(1L, 2L);
    assertThat(out.truncated()).isFalse();
    assertThat(service.isMysql()).isTrue();
  }

  @Test
  void 같은_이름_컬럼은_고유하게_정리한다() {
    String t = table("id BIGINT");
    env.dba("INSERT INTO " + env.qualified(t) + " VALUES (1)");

    ExternalQueryOutcome out =
        service.run(
            "SELECT a.id, b.id FROM "
                + env.qualified(t)
                + " a JOIN "
                + env.qualified(t)
                + " b ON a.id = b.id",
            100);

    assertThat(out.error()).isNull();
    assertThat(out.columns()).containsExactly("id", "id_2");
    assertThat(out.rows().get(0)).containsEntry("id", 1L).containsEntry("id_2", 1L);
  }

  @Test
  void 상한보다_행이_많으면_잘림으로_알린다() {
    String t = table("id BIGINT");
    env.dba("INSERT INTO " + env.qualified(t) + " VALUES (1), (2), (3)");
    String sql = "SELECT id FROM " + env.qualified(t) + " ORDER BY id";

    ExternalQueryOutcome cut = service.run(sql, 2);
    assertThat(cut.rows()).hasSize(2);
    assertThat(cut.truncated()).isTrue();

    // 정확히 상한 행이면 잘린 것이 아니다.
    ExternalQueryOutcome exact = service.run(sql, 3);
    assertThat(exact.rows()).hasSize(3);
    assertThat(exact.truncated()).isFalse();

    // 같은 서비스·풀 커넥션으로 이어서 불러도 앞 호출의 행 제한이 남지 않는다.
    assertThat(service.run(sql, 100).rows()).hasSize(3);
  }

  @Test
  void 조회가_아닌_문장은_조회_전용_문구로_거부한다() {
    String t = table("id BIGINT");
    ExternalQueryOutcome out =
        service.run("UPDATE " + env.qualified(t) + " SET id = 2", 100);

    assertThat(out.error()).isEqualTo(MysqlQueryService.QUERY_ONLY_MESSAGE);
    assertThat(out.rows()).isEmpty();
    assertThat(env.dbaQuery("SELECT COUNT(*) FROM " + env.qualified(t))).containsExactly("0");
  }

  @Test
  void 없는_테이블은_테이블_없음_안내() {
    ExternalQueryOutcome out =
        service.run("SELECT 1 FROM " + env.qualified("no_such_table_x"), 100);

    assertThat(out.error()).startsWith(AdhocSqlErrorMessages.UNDEFINED_TABLE_GUIDE);
    assertThat(out.error()).contains("no_such_table_x");
  }

  @Test
  void 없는_컬럼은_컬럼_안내() {
    String t = table("id BIGINT");
    ExternalQueryOutcome out =
        service.run("SELECT nope FROM " + env.qualified(t), 100);

    assertThat(out.error()).contains("컬럼").contains("nope");
  }

  @Test
  void SLEEP_같은_지연_함수는_가드가_거부한다() {
    ExternalQueryOutcome out = service.run("SELECT SLEEP(1)", 100);

    assertThat(out.error()).isNotNull();
    // 가드에서 걸려 연결을 열지 않았다.
    assertThat(out.executionTimeMs()).isZero();
  }

  @Test
  void 위치_파라미터는_거부한다() {
    ExternalQueryOutcome out = service.run("SELECT $1", 100);

    assertThat(out.error()).isNotNull();
  }

  @Test
  void 날짜_DECIMAL_값은_MysqlValues_읽기와_같다() {
    String t =
        table("d DATE, ts DATETIME, amt DECIMAL(10,2), flag TINYINT(1), big BIGINT, s TEXT");
    env.dba(
        "INSERT INTO "
            + env.qualified(t)
            + " VALUES ('2026-12-31', '2026-12-31 23:59:58', 12345.60, 1, 9007199254740993, NULL)");

    ExternalQueryOutcome out = service.run("SELECT * FROM " + env.qualified(t), 10);

    assertThat(out.error()).isNull();
    Map<String, Object> row = out.rows().get(0);
    assertThat(row.get("d")).isEqualTo(LocalDate.of(2026, 12, 31));
    assertThat(row.get("ts")).isEqualTo(LocalDateTime.of(2026, 12, 31, 23, 59, 58));
    assertThat(row.get("amt")).isEqualTo(new BigDecimal("12345.60"));
    assertThat(row.get("flag")).isEqualTo(true);
    assertThat(row.get("big")).isEqualTo(9007199254740993L);
    assertThat(row).containsKey("s");
    assertThat(row.get("s")).isNull();

    // MysqlValues 로 같은 RO 연결에서 직접 읽은 값과 같아야 한다.
    Map<String, Object> direct =
        connections.withReadOnlyQuery(
            env.tenantId,
            c -> {
              try (Statement st = c.createStatement();
                  ResultSet rs = st.executeQuery("SELECT * FROM " + env.qualified(t))) {
                rs.next();
                return MysqlValues.readRow(rs);
              }
            });
    assertThat(row).isEqualTo(direct);
  }

  @Test
  void 제한_시간을_넘으면_시간_초과_문구() {
    String t = table("id BIGINT");
    env.dba(
        "INSERT INTO "
            + env.qualified(t)
            + " VALUES (1),(2),(3),(4),(5),(6),(7),(8),(9),(10),(11),(12),(13),(14),(15),(16),(17),(18),(19),(20)");
    String q = env.qualified(t);
    // 20^8 = 256억 조합 — 1초 안에 끝나지 않는다.
    String sql =
        // COUNT(*) 는 옵티마이저가 곱셈으로 끝내므로 조인을 실제로 돌려야 하는 합계를 쓴다.
        "SELECT SUM(a.id + b.id + c.id + d.id + e.id + f.id + g.id + h.id) FROM "
            + String.join(" JOIN ", List.of(
                    q + " a", q + " b", q + " c", q + " d", q + " e", q + " f", q + " g", q + " h"));

    long start = System.nanoTime();
    ExternalQueryOutcome out = service.run(sql, 10, 1);
    long elapsedMs = (System.nanoTime() - start) / 1_000_000;

    assertThat(out.error()).isEqualTo("실행 시간 제한(1초)을 넘어 중단했습니다.");
    assertThat(elapsedMs).isLessThan(20_000);
    // 취소 뒤에도 같은 풀로 이어서 쓸 수 있다.
    assertThat(service.run("SELECT 1", 10).error()).isNull();
  }

  // ---- 연결 성질 고정(Task 2 검토에서 넘어온 항목) ----

  @Test
  void RO_연결의_기본_database는_테넌트_database() {
    assertThat(readScalar("SELECT DATABASE()")).isEqualTo(env.schema);
  }

  @Test
  void 다중_문장은_드라이버가_거부한다() {
    // allowMultiQueries 가 꺼져 있어 두 문장을 한 번에 보내면 서버가 구문 오류(1064)로 끝낸다.
    int code =
        connections.withReadOnlyQuery(
            env.tenantId,
            c -> {
              try (Statement st = c.createStatement()) {
                st.execute("SELECT 1; SELECT 2");
                return 0;
              } catch (SQLException e) {
                return e.getErrorCode();
              }
            });
    assertThat(code).isEqualTo(1064);
  }

  @Test
  void JDBC_이스케이프는_꺼져_있어_검증한_문자열이_그대로_서버로_간다() {
    String sql = "SELECT {fn CONVERT('2020-01-02', SQL_DATE)}";
    // 드라이버 기본(Statement 이스케이프 처리 켜짐)에서는 클라이언트가 {fn CONVERT(.., SQL_DATE)} 를 CAST 로 다시 쓰므로 성공한다.
    String driverDefault =
        connections.withReadOnlyQuery(
            env.tenantId,
            c -> {
              try (Statement st = c.createStatement();
                  ResultSet rs = st.executeQuery(sql)) {
                rs.next();
                return rs.getString(1);
              }
            });
    assertThat(driverDefault).isEqualTo("2020-01-02");

    // 서비스는 이스케이프 처리를 끄므로 검증한 문자열이 그대로 서버에 가고, 서버는 이 표기를 모르니 구문 오류(1064)로 끝난다.
    // 검증기는 이 문장을 통과시킨다(거부 문구가 아니라 서버 오류 문구) — 실행 문자열이 판정 문자열과 다름이 없다는 증거다.
    ExternalQueryOutcome out = service.run(sql, 10);
    assertThat(out.error()).startsWith("SQL 구문 오류");
    assertThat(out.rows()).isEmpty();
  }

  @Test
  void 이스케이프_표기로_숨긴_SLEEP도_가드가_거부한다() {
    assertThat(service.run("SELECT {fn SLEEP(1)}", 10).error()).contains("SLEEP");
    assertThat(service.run("SELECT {x SLEEP(1)}", 10).error()).contains("SLEEP");
  }

  @Test
  void RO_연결에서_쓰기는_벤더_코드_0이고_접근_거부_문구로_바뀐다() {
    String t = table("id BIGINT");
    List<SQLException> caught = new ArrayList<>();
    connections.withReadOnlyQuery(
        env.tenantId,
        c -> {
          try (Statement st = c.createStatement()) {
            st.execute("INSERT INTO " + env.qualified(t) + " VALUES (1)");
          } catch (SQLException e) {
            caught.add(e);
          }
          return null;
        });

    assertThat(caught).hasSize(1);
    assertThat(caught.get(0).getErrorCode()).isZero();
    assertThat(MysqlQueryService.describeError(caught.get(0), 30))
        .isEqualTo(MysqlQueryService.ACCESS_DENIED_MESSAGE);
    assertThat(env.dbaQuery("SELECT COUNT(*) FROM " + env.qualified(t))).containsExactly("0");
  }

  // ---- 오류 코드 → 문구 ----

  @Test
  void 오류_코드별_문구() {
    assertThat(MysqlQueryService.describeError(new SQLException("x", "HY000", 3024), 30))
        .isEqualTo("실행 시간 제한(30초)을 넘어 중단했습니다.");
    assertThat(MysqlQueryService.describeError(new SQLException("x", "70100", 1317), 30))
        .isEqualTo("실행 시간 제한(30초)을 넘어 중단했습니다.");
    assertThat(MysqlQueryService.describeError(new SQLTimeoutException("x"), 30))
        .isEqualTo("실행 시간 제한(30초)을 넘어 중단했습니다.");
    assertThat(MysqlQueryService.describeError(new SQLException("denied", "42000", 1142), 30))
        .isEqualTo(MysqlQueryService.ACCESS_DENIED_MESSAGE);
    assertThat(MysqlQueryService.describeError(new SQLException("denied", "42000", 1044), 30))
        .isEqualTo(MysqlQueryService.ACCESS_DENIED_MESSAGE);
    assertThat(MysqlQueryService.describeError(new SQLException("bad syntax", "42000", 1064), 30))
        .startsWith("SQL 구문 오류").endsWith("bad syntax");
    assertThat(MysqlQueryService.describeError(new SQLException("Unknown column", "42S22", 1054), 30))
        .contains("컬럼").endsWith("Unknown column");
    assertThat(MysqlQueryService.describeError(new SQLException("no table", "42S02", 1146), 30))
        .startsWith(AdhocSqlErrorMessages.UNDEFINED_TABLE_GUIDE);
    assertThat(MysqlQueryService.describeError(new SQLException("other", "HY000", 1105), 30))
        .isEqualTo("MySQL 오류: other");
  }

  @Test
  void 테넌트가_없으면_실행하지_않는다() {
    TenantContext.clear();
    assertThatThrownBy(() -> service.run("SELECT 1", 10)).isInstanceOf(RuntimeException.class);
  }

  /** RO 연결에서 첫 행 첫 열을 문자열로 읽는다. */
  private String readScalar(String sql) {
    return connections.withReadOnlyQuery(
        env.tenantId,
        c -> {
          try (Statement st = c.createStatement();
              ResultSet rs = st.executeQuery(sql)) {
            return rs.next() ? rs.getString(1) : null;
          }
        });
  }
}
