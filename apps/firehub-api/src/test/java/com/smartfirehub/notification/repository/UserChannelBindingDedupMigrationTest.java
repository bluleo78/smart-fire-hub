package com.smartfirehub.notification.repository;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.smartfirehub.support.IntegrationTestBase;
import com.smartfirehub.support.TenantRlsTestSupport;
import java.io.IOException;
import java.io.InputStream;
import java.io.UncheckedIOException;
import java.nio.charset.StandardCharsets;
import java.sql.SQLException;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.List;
import java.util.UUID;
import javax.sql.DataSource;
import org.jooq.DSLContext;
import org.jooq.SQLDialect;
import org.jooq.exception.DataAccessException;
import org.jooq.impl.DSL;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Qualifier;

/**
 * V180(WD-2024) — workspace 가 없는 채널 binding 의 중복 행을 정리하고 (테넌트, 사용자, 채널)당 한 행으로 막는 마이그레이션을 검증한다.
 *
 * <p>Flyway 는 테스트 DB 부팅 때 V180 을 이미 적용했으므로, 색인을 내려 마이그레이션 이전 상태를 만들고 중복 행을 심은 뒤 V180 파일 본문을 그대로
 * 재생한다. Flyway 와 같은 소유자(RLS 우회) 권한이 필요해 {@code schemaOwnerDataSource} 를 쓴다.
 */
class UserChannelBindingDedupMigrationTest extends IntegrationTestBase {

  private static final String INDEX_NAME = "uk_user_channel_no_workspace";
  private static final String CREATE_INDEX_SQL =
      "CREATE UNIQUE INDEX IF NOT EXISTS "
          + INDEX_NAME
          + " ON user_channel_binding (tenant_id, user_id, channel_type) WHERE workspace_id IS"
          + " NULL";
  private static final String MIGRATION_SQL = loadMigrationSql();

  @Autowired private DSLContext dsl;

  @Autowired
  @Qualifier("schemaOwnerDataSource")
  private DataSource schemaOwnerDataSource;

  private DSLContext ownerDsl;
  private long tenantA;
  private long tenantB;
  private Long userId;
  private OffsetDateTime base;

  /** 두 테넌트와 사용자를 만들고, 색인을 내려 마이그레이션 이전 상태로 되돌린다. */
  @BeforeEach
  void setUp() {
    ownerDsl = DSL.using(schemaOwnerDataSource, SQLDialect.POSTGRES);
    tenantA = TenantRlsTestSupport.createActiveTenant(dsl, "ucb-dedup-a");
    tenantB = TenantRlsTestSupport.createActiveTenant(dsl, "ucb-dedup-b");
    userId = TenantRlsTestSupport.insertUser(dsl, "ucb-dedup-user");
    base = OffsetDateTime.now(ZoneOffset.UTC).minusDays(10);
    ownerDsl.execute("DROP INDEX IF EXISTS " + INDEX_NAME);
  }

  /** 만든 행을 지운 뒤 색인을 되살려 다른 테스트에 영향을 남기지 않는다. */
  @AfterEach
  void tearDown() {
    TenantRlsTestSupport.deleteChannelCascade(ownerDsl, tenantA);
    TenantRlsTestSupport.deleteChannelCascade(ownerDsl, tenantB);
    ownerDsl.execute(CREATE_INDEX_SQL);
    TenantRlsTestSupport.deleteTenants(dsl, tenantA, tenantB);
    TenantRlsTestSupport.deleteUser(dsl, userId);
  }

  /** 클래스패스의 PG V180 마이그레이션 파일 본문을 읽어 재생용 SQL 로 돌려준다. */
  private static String loadMigrationSql() {
    try (InputStream in =
        UserChannelBindingDedupMigrationTest.class.getResourceAsStream(
            "/db/migration/V180__user_channel_binding_single_row_without_workspace.sql")) {
      if (in == null) throw new IllegalStateException("V180 마이그레이션 파일을 찾을 수 없다");
      return new String(in.readAllBytes(), StandardCharsets.UTF_8);
    } catch (IOException e) {
      throw new UncheckedIOException(e);
    }
  }

  /** 소유자 권한으로 binding 한 행을 넣고 id 를 돌려준다. */
  private long insert(
      long tenantId, String channel, Long workspaceId, String status, OffsetDateTime created) {
    return ownerDsl
        .fetchOne(
            "insert into user_channel_binding (tenant_id, user_id, channel_type, workspace_id,"
                + " status, created_at, updated_at)"
                + " values (?, ?, ?, cast(? as bigint), ?, ?::timestamptz, ?::timestamptz)"
                + " returning id",
            tenantId,
            userId,
            channel,
            workspaceId,
            status,
            created.toString(),
            created.toString())
        .get(0, Long.class);
  }

  /** 소유자 권한으로 Slack 워크스페이스 한 행을 넣는다. */
  private long insertWorkspace(long tenantId) {
    return ownerDsl
        .fetchOne(
            "insert into slack_workspace (tenant_id, team_id, team_name, bot_user_id,"
                + " bot_token_enc, signing_secret_enc) values (?, ?, 't', 'UBOT', 'b', 's')"
                + " returning id",
            tenantId,
            "T" + UUID.randomUUID().toString().substring(0, 12))
        .get(0, Long.class);
  }

  /** 테넌트 안에 남은 binding id. */
  private List<Long> idsOf(long tenantId, String channel) {
    return ownerDsl
        .fetch(
            "select id from user_channel_binding where tenant_id = ? and channel_type = ?"
                + " order by id",
            tenantId,
            channel)
        .getValues(0, Long.class);
  }

  @Test
  @DisplayName("ACTIVE 행이 있으면 더 최근의 TOKEN_EXPIRED 행이 있어도 ACTIVE 행만 남긴다")
  void keepsActiveOverNewerExpired() {
    long active = insert(tenantA, "KAKAO", null, "ACTIVE", base);
    insert(tenantA, "KAKAO", null, "TOKEN_EXPIRED", base.plusDays(1));

    ownerDsl.execute(MIGRATION_SQL);

    assertThat(idsOf(tenantA, "KAKAO")).containsExactly(active);
  }

  @Test
  @DisplayName("ACTIVE 가 여럿이면 created_at 이 최신인 행을 남긴다")
  void keepsNewestActive() {
    long newest = insert(tenantA, "KAKAO", null, "ACTIVE", base.plusDays(1));
    insert(tenantA, "KAKAO", null, "ACTIVE", base);

    ownerDsl.execute(MIGRATION_SQL);

    assertThat(idsOf(tenantA, "KAKAO")).containsExactly(newest);
  }

  @Test
  @DisplayName("모두 ACTIVE 가 아니고 created_at 이 같으면 id 가 최신인 행을 남긴다")
  void keepsLargestIdOnTie() {
    insert(tenantA, "KAKAO", null, "TOKEN_EXPIRED", base);
    insert(tenantA, "KAKAO", null, "REVOKED", base);
    long last = insert(tenantA, "KAKAO", null, "TOKEN_EXPIRED", base);

    ownerDsl.execute(MIGRATION_SQL);

    assertThat(idsOf(tenantA, "KAKAO")).containsExactly(last);
  }

  @Test
  @DisplayName("다른 채널·다른 테넌트·workspace 가 있는 Slack 행은 그대로다")
  void leavesOtherRowsAlone() {
    long ws1 = insertWorkspace(tenantA);
    long ws2 = insertWorkspace(tenantA);
    insert(tenantA, "KAKAO", null, "ACTIVE", base);
    long kakao = insert(tenantA, "KAKAO", null, "ACTIVE", base.plusDays(1));
    long email = insert(tenantA, "EMAIL", null, "REVOKED", base);
    long slack1 = insert(tenantA, "SLACK", ws1, "ACTIVE", base);
    long slack2 = insert(tenantA, "SLACK", ws2, "ACTIVE", base);
    long otherTenant = insert(tenantB, "KAKAO", null, "TOKEN_EXPIRED", base.minusDays(1));

    ownerDsl.execute(MIGRATION_SQL);

    assertThat(idsOf(tenantA, "KAKAO")).containsExactly(kakao);
    assertThat(idsOf(tenantA, "EMAIL")).containsExactly(email);
    assertThat(idsOf(tenantA, "SLACK")).containsExactly(slack1, slack2);
    assertThat(idsOf(tenantB, "KAKAO")).containsExactly(otherTenant);
  }

  @Test
  @DisplayName("색인이 생겨 두 번째 NULL workspace 행의 삽입은 23505 로 막힌다")
  void indexRejectsSecondRow() {
    ownerDsl.execute(MIGRATION_SQL);
    insert(tenantA, "KAKAO", null, "TOKEN_EXPIRED", base);

    assertThat(
            ownerDsl.fetchValue("select count(*) from pg_indexes where indexname = ?", INDEX_NAME))
        .isEqualTo(1L);
    assertThatThrownBy(() -> insert(tenantA, "KAKAO", null, "ACTIVE", base))
        .isInstanceOf(DataAccessException.class)
        .satisfies(
            e -> {
              SQLException sql = TenantRlsTestSupport.findSqlException(e);
              assertThat((Object) sql).isNotNull();
              assertThat(sql.getSQLState()).isEqualTo("23505");
            });
  }
}
