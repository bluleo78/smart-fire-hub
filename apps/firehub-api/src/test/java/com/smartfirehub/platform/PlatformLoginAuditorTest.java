package com.smartfirehub.platform;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.reset;

import com.smartfirehub.audit.service.AuditLogService;
import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.platform.service.PlatformLoginAuditor;
import com.smartfirehub.platform.service.PlatformLoginAuditor.Failure;
import com.smartfirehub.support.IntegrationTestBase;
import com.smartfirehub.support.TenantRlsTestSupport;
import com.smartfirehub.support.TestUsers;
import com.smartfirehub.user.dto.UserResponse;
import java.util.List;
import java.util.UUID;
import org.jooq.DSLContext;
import org.jooq.Record;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import org.springframework.transaction.support.TransactionTemplate;

/** 운영자 콘솔 로그인 감사 기록기(WD-1311) — 행 모양, 1분 합침, 기록 실패 격리를 확인한다. */
class PlatformLoginAuditorTest extends IntegrationTestBase {

  @Autowired private PlatformLoginAuditor auditor;
  @MockitoSpyBean private AuditLogService auditLogService;
  @Autowired private DSLContext dsl;
  @Autowired private PasswordEncoder passwordEncoder;

  private Long previousTenant;
  private UserResponse fixtureUser;

  /**
   * 운영자 콘솔 요청은 TenantContext 를 세우지 않는다 — 시험도 같은 조건(GUC 없음 → tenant_id NULL)에서 쓰도록 컨텍스트를 비운다. 기본
   * 테넌트가 심겨 있으면 행이 그 테넌트로 들어가 NULL 조회에 보이지 않는다.
   */
  @BeforeEach
  void clearTenantContext() {
    previousTenant = TenantContext.get();
    String suffix = UUID.randomUUID().toString().substring(0, 8);
    // user 는 전역 테이블이라 컨텍스트 없이 만들어도 된다. audit_log.user_id 외래키를 만족시킬 실제 사용자.
    fixtureUser =
        TestUsers.createMember(
            dsl,
            fixtureTransactionTemplate,
            passwordEncoder,
            "pla-" + suffix,
            "pla-" + suffix + "@example.com",
            "Password123",
            "감사시험",
            DEFAULT_TEST_TENANT_ID);
    TenantContext.clear();
  }

  @AfterEach
  void resetSpy() {
    reset(auditLogService);
    TestUsers.cleanup(dsl, fixtureTransactionTemplate, fixtureUser.id(), DEFAULT_TEST_TENANT_ID);
    if (previousTenant != null) {
      TenantContext.set(previousTenant);
    }
  }

  /** tenant 없이(= tenant_id NULL 행이 보이게) 사용자 이름으로 감사 행을 조회한다. */
  private List<Record> rows(String username) {
    return TenantRlsTestSupport.runInTenantTransaction(
        fixtureTransactionTemplate,
        null,
        () ->
            dsl.fetch(
                "select user_id, username, action_type, resource, resource_id, description,"
                    + " result, tenant_id, metadata->>'plane' as plane,"
                    + " metadata->>'reason' as reason from audit_log where username = ?"
                    + " order by id",
                username));
  }

  private String ghost() {
    return "ghost-" + UUID.randomUUID().toString().substring(0, 8);
  }

  @Test
  void recordSuccess_writesLoginSuccessWithPlatformPlane() {
    String username = ghost();
    auditor.recordSuccess(fixtureUser.id(), username);

    List<Record> rows = rows(username);
    assertThat(rows).hasSize(1);
    Record r = rows.get(0);
    assertThat(r.get("action_type", String.class)).isEqualTo("LOGIN");
    assertThat(r.get("result", String.class)).isEqualTo("SUCCESS");
    assertThat(r.get("resource", String.class)).isEqualTo("auth");
    assertThat(r.get("description", String.class)).isEqualTo("운영자 콘솔 로그인 성공");
    assertThat(r.get("tenant_id")).isNull();
    assertThat(r.get("plane", String.class)).isEqualTo("platform");
  }

  @Test
  void recordFailure_unknownUser_keepsTypedUsername() {
    String username = ghost();
    boolean ok = auditor.recordFailure(username, null, Failure.UNKNOWN_USER);

    assertThat(ok).isTrue();
    List<Record> rows = rows(username);
    assertThat(rows).hasSize(1);
    Record r = rows.get(0);
    assertThat(r.get("user_id")).isNull();
    assertThat(r.get("username", String.class)).isEqualTo(username);
    assertThat(r.get("result", String.class)).isEqualTo("FAILURE");
    assertThat(r.get("reason", String.class)).isEqualTo("UNKNOWN_USER");
    assertThat(r.get("plane", String.class)).isEqualTo("platform");
    assertThat(r.get("description", String.class)).isEqualTo("운영자 콘솔 로그인 실패 — 없는 아이디");
    assertThat(r.get("tenant_id")).isNull();
  }

  @Test
  void recordAccountLocked_writesAccountLocked() {
    String username = ghost();
    UserResponse user = userNamed(username);

    auditor.recordAccountLocked(user);

    List<Record> rows = rows(username);
    assertThat(rows).hasSize(1);
    Record r = rows.get(0);
    assertThat(r.get("action_type", String.class)).isEqualTo("ACCOUNT_LOCKED");
    assertThat(r.get("result", String.class)).isEqualTo("SUCCESS");
    assertThat(r.get("description", String.class)).isEqualTo("로그인 5회 연속 실패로 계정 잠금(운영자 콘솔에서 잠김)");
    assertThat(r.get("plane", String.class)).isEqualTo("platform");
    assertThat(r.get("tenant_id")).isNull();
  }

  @Test
  void recordRejectionOncePerMinute_sameKeyTwice_oneRow() {
    String username = ghost();

    auditor.recordLockedRejection(username);
    auditor.recordLockedRejection(username);
    assertThat(rows(username)).hasSize(1);

    auditor.recordIpLimitedRejection(username, username);
    List<Record> rows = rows(username);
    assertThat(rows).hasSize(2);
    assertThat(rows.get(1).get("reason", String.class)).isEqualTo("IP_LIMITED");
  }

  @Test
  void recordFailure_auditWriteFails_doesNotBreakCallerTransaction() {
    String username = ghost();
    // 감사 쓰기가 PG 문장 오류로 실패하게 한다 — 저장점을 되돌리지 않으면 바깥 트랜잭션이 깨진다.
    doAnswer(
            inv -> {
              dsl.execute("select 1/0");
              return null;
            })
        .when(auditLogService)
        .log(any(), any(), any(), any(), any(), any(), any(), any(), any(), any(), any());

    TransactionTemplate outer =
        new TransactionTemplate(fixtureTransactionTemplate.getTransactionManager());
    Integer after =
        outer.execute(
            s -> {
              boolean ok = auditor.recordFailure(username, null, Failure.BAD_PASSWORD);
              assertThat(ok).isFalse();
              return dsl.fetchOne("select 1").get(0, Integer.class);
            });

    assertThat(after).isEqualTo(1);
    assertThat(rows(username)).isEmpty();
  }

  @Test
  void recordFailure_withUser_keepsUserId() {
    UserResponse user = userNamed(ghost());

    assertThat(auditor.recordFailure(user.username(), user, Failure.BAD_PASSWORD)).isTrue();

    List<Record> rows = rows(user.username());
    assertThat(rows).hasSize(1);
    assertThat(rows.get(0).get("user_id", Long.class)).isEqualTo(user.id());
    assertThat(rows.get(0).get("reason", String.class)).isEqualTo("BAD_PASSWORD");
  }

  @Test
  void recordRejectionOncePerMinute_writeFails_doesNotThrow_andKeyIsRetried() {
    String username = ghost();
    // 첫 쓰기는 PG 문장 오류로 실패하게 하고, 이후는 실제 구현으로 통과시킨다.
    doAnswer(
            inv -> {
              dsl.execute("select 1/0");
              return null;
            })
        .doCallRealMethod()
        .when(auditLogService)
        .log(any(), any(), any(), any(), any(), any(), any(), any(), any(), any(), any());

    TransactionTemplate outer =
        new TransactionTemplate(fixtureTransactionTemplate.getTransactionManager());
    Integer after =
        outer.execute(
            s -> {
              auditor.recordLockedRejection(username);
              return dsl.fetchOne("select 1").get(0, Integer.class);
            });

    assertThat(after).isEqualTo(1);
    assertThat(rows(username)).isEmpty();

    // 키가 무효화됐으므로 다음 거부가 다시 시도해 행을 남긴다.
    auditor.recordLockedRejection(username);
    assertThat(rows(username)).hasSize(1);
  }

  /** 감사 행에 쓸 사용자 — 실제 사용자 id 에 시험용 아이디만 얹어 감사 행을 아이디로 찾게 한다. */
  private UserResponse userNamed(String username) {
    return new UserResponse(fixtureUser.id(), username, "x@example.com", "x", true, null, false);
  }
}
