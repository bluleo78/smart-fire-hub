package com.smartfirehub.notification.repository;

import static org.assertj.core.api.Assertions.assertThat;

import com.smartfirehub.support.IntegrationTestBase;
import com.smartfirehub.support.TenantRlsTestSupport;
import java.io.IOException;
import java.io.InputStream;
import java.io.UncheckedIOException;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import javax.sql.DataSource;
import org.jooq.DSLContext;
import org.jooq.SQLDialect;
import org.jooq.impl.DSL;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Qualifier;

/**
 * V181(WD-2017) — 본인 확인 없이 만든 Slack 연결을 UNVERIFIED 로 바꾸고 같은 Slack ID 의 ACTIVE 연결을 하나로 막는 마이그레이션을
 * 검증한다.
 *
 * <p>Flyway 는 테스트 DB 부팅 때 V181 을 이미 적용했으므로, 색인을 내리고 상태 검사를 옛 값으로 되돌려 이전 상태를 만든 뒤 V181 파일 본문을 그대로
 * 재생한다. Flyway 와 같은 소유자(RLS 우회) 권한이 필요해 {@code schemaOwnerDataSource} 를 쓴다.
 */
class SlackBindingUnverifiedMigrationTest extends IntegrationTestBase {

  private static final String INDEX_NAME = "uk_slack_active_external_user";
  private static final String MIGRATION_SQL = loadMigrationSql();

  @Autowired private DSLContext dsl;

  @Autowired
  @Qualifier("schemaOwnerDataSource")
  private DataSource schemaOwnerDataSource;

  private DSLContext ownerDsl;
  private long tenantId;
  private long workspaceId;
  private final List<Long> users = new ArrayList<>();

  /** 테넌트·워크스페이스를 만들고, 색인과 상태 검사를 V181 이전 모양으로 되돌린다. */
  @BeforeEach
  void setUp() {
    ownerDsl = DSL.using(schemaOwnerDataSource, SQLDialect.POSTGRES);
    tenantId = TenantRlsTestSupport.createActiveTenant(dsl, "slack-unverified");
    workspaceId =
        ownerDsl
            .fetchOne(
                "insert into slack_workspace (tenant_id, team_id, team_name, bot_user_id,"
                    + " bot_token_enc, signing_secret_enc) values (?, ?, 't', 'UBOT', 'b', 's')"
                    + " returning id",
                tenantId,
                "T" + UUID.randomUUID().toString().substring(0, 12))
            .get(0, Long.class);
    ownerDsl.execute("DROP INDEX IF EXISTS " + INDEX_NAME);
    ownerDsl.execute("ALTER TABLE user_channel_binding DROP CONSTRAINT chk_binding_status");
    // NOT VALID — 다른 테스트가 남긴 행은 보지 않고 새로 쓰는 값만 옛 규칙으로 막는다.
    ownerDsl.execute(
        "ALTER TABLE user_channel_binding ADD CONSTRAINT chk_binding_status"
            + " CHECK (status IN ('ACTIVE','TOKEN_EXPIRED','REVOKED')) NOT VALID");
  }

  /** 만든 행을 지우고 마이그레이션을 한 번 더 재생해 스키마를 최신 모양으로 남긴다. */
  @AfterEach
  void tearDown() {
    TenantRlsTestSupport.deleteChannelCascade(ownerDsl, tenantId);
    ownerDsl.execute(MIGRATION_SQL);
    TenantRlsTestSupport.deleteTenants(dsl, tenantId);
    users.forEach(id -> TenantRlsTestSupport.deleteUser(dsl, id));
    users.clear();
  }

  /** 클래스패스의 PG V181 마이그레이션 파일 본문을 읽어 재생용 SQL 로 돌려준다. */
  private static String loadMigrationSql() {
    try (InputStream in =
        SlackBindingUnverifiedMigrationTest.class.getResourceAsStream(
            "/db/migration/V181__slack_link_verification.sql")) {
      if (in == null) throw new IllegalStateException("V181 마이그레이션 파일을 찾을 수 없다");
      return new String(in.readAllBytes(), StandardCharsets.UTF_8);
    } catch (IOException e) {
      throw new UncheckedIOException(e);
    }
  }

  /** 새 사용자의 binding 한 행을 소유자 권한으로 넣고 id 를 돌려준다. */
  private long insert(String channel, Long wsId, String externalId, String status) {
    long userId = TenantRlsTestSupport.insertUser(dsl, "slack-unverified-user");
    users.add(userId);
    return ownerDsl
        .fetchOne(
            "insert into user_channel_binding (tenant_id, user_id, channel_type, workspace_id,"
                + " external_user_id, status) values (?, ?, ?, cast(? as bigint), ?, ?)"
                + " returning id",
            tenantId,
            userId,
            channel,
            wsId,
            externalId,
            status)
        .get(0, Long.class);
  }

  private String column(long id, String column) {
    return ownerDsl
        .fetchOne("select " + column + " from user_channel_binding where id = ?", id)
        .get(0, String.class);
  }

  @Test
  @DisplayName("SLACK 의 ACTIVE·TOKEN_EXPIRED 만 UNVERIFIED 가 되고 Slack ID 는 남는다")
  void marksSlackLinksUnverified() {
    long active = insert("SLACK", workspaceId, "U-A", "ACTIVE");
    long expired = insert("SLACK", workspaceId, "U-E", "TOKEN_EXPIRED");
    long revoked = insert("SLACK", workspaceId, "U-R", "REVOKED");
    long kakao = insert("KAKAO", null, "k-1", "ACTIVE");

    ownerDsl.execute(MIGRATION_SQL);

    assertThat(column(active, "status")).isEqualTo("UNVERIFIED");
    assertThat(column(expired, "status")).isEqualTo("UNVERIFIED");
    assertThat(column(revoked, "status")).isEqualTo("REVOKED");
    assertThat(column(kakao, "status")).isEqualTo("ACTIVE");
    assertThat(column(active, "external_user_id")).isEqualTo("U-A");
  }

  @Test
  @DisplayName("같은 Slack ID 의 ACTIVE 가 둘 있어도 색인이 만들어진다")
  void createsIndexDespiteDuplicates() {
    long first = insert("SLACK", workspaceId, "U-SAME", "ACTIVE");
    long second = insert("SLACK", workspaceId, "U-SAME", "ACTIVE");

    ownerDsl.execute(MIGRATION_SQL);

    assertThat(column(first, "status")).isEqualTo("UNVERIFIED");
    assertThat(column(second, "status")).isEqualTo("UNVERIFIED");
    assertThat(
            ownerDsl.fetchValue("select count(*) from pg_indexes where indexname = ?", INDEX_NAME))
        .isEqualTo(1L);
  }
}
