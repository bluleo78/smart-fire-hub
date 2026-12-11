package com.smartfirehub.platform;

import static org.assertj.core.api.Assertions.assertThat;

import com.smartfirehub.global.exception.CodedApiException;
import com.smartfirehub.platform.dto.CreateTenantRequest;
import com.smartfirehub.platform.dto.PlatformAddMemberRequest;
import com.smartfirehub.platform.service.PlatformTenantMemberService;
import com.smartfirehub.platform.service.PlatformTenantService;
import com.smartfirehub.support.IntegrationTestBase;
import com.smartfirehub.support.PausedTransactionRace;
import com.smartfirehub.support.TenantRlsTestSupport;
import com.smartfirehub.support.TestUsers;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;

/**
 * WD-1326: 테넌트 정지와 멤버 추가가 겹쳐도 정지된 테넌트에 멤버가 추가되지 않는다.
 *
 * <p>멤버 추가의 사전 확인(트랜잭션 밖 findById)은 잠그지 않은 스냅샷이라 "ACTIVE 확인 → 정지 커밋 → 멤버 추가" 순서로 정지된 테넌트에 멤버가 생길 수
 * 있었다. 추가 트랜잭션이 테넌트 상태를 공유 잠금으로 다시 읽으면 정지 UPDATE 와 서로 기다린다. 두 테스트 모두 뒤 요청이 앞 요청의 행 잠금에서
 * 기다렸는지({@code secondBlocked})까지 단언해 경합 구간을 실제로 지났음을 보장한다.
 *
 * <p>클래스 레벨 {@code @Transactional} 을 쓰지 않는다 — 두 요청이 각자 트랜잭션을 세우고 커밋돼야 경합이 재현된다.
 */
class PlatformTenantMemberAddSuspendRaceTest extends IntegrationTestBase {

  @Autowired private DSLContext dsl;
  @Autowired private PlatformTenantService tenantService;
  @Autowired private PlatformTenantMemberService memberService;

  private String marker;
  private long operator;
  private long owner;
  private long candidate;
  private long tenantId;

  /** 운영자·소유자·추가 대상(비멤버) 사용자를 만들고 테넌트를 생성한다. */
  @BeforeEach
  void setUp() {
    marker = "wd1326" + System.nanoTime();
    operator = TenantRlsTestSupport.insertUserWithPassword(dsl, marker + "-ops", "{noop}x");
    TenantRlsTestSupport.grantPlatformSuperAdmin(dsl, operator);
    owner = TenantRlsTestSupport.insertUserWithPassword(dsl, marker + "-owner", "{noop}x");
    candidate = TenantRlsTestSupport.insertUserWithPassword(dsl, marker + "-cand", "{noop}x");
    tenantService.create(new CreateTenantRequest(marker, marker + "-name", owner), operator);
    tenantId = dsl.fetchOne("select id from tenant where slug = ?", marker).get(0, Long.class);
  }

  /** 테스트가 만든 테넌트와 사용자를 지운다 — 공유 test DB 라 자기 것만. */
  @AfterEach
  void tearDown() {
    TenantRlsTestSupport.cleanupAll(
        () ->
            TenantRlsTestSupport.runInTenantTransaction(
                fixtureTransactionTemplate,
                null,
                () ->
                    dsl.execute(
                        "delete from audit_log where resource = 'tenant' and resource_id = ?",
                        String.valueOf(tenantId))),
        () ->
            TenantRlsTestSupport.deleteProvisionedTenantCascade(
                dsl, fixtureTransactionTemplate, tenantId),
        () ->
            TestUsers.cleanup(
                dsl, fixtureTransactionTemplate, operator, tenantId, DEFAULT_TEST_TENANT_ID),
        () ->
            TestUsers.cleanup(
                dsl, fixtureTransactionTemplate, owner, tenantId, DEFAULT_TEST_TENANT_ID),
        () ->
            TestUsers.cleanup(
                dsl, fixtureTransactionTemplate, candidate, tenantId, DEFAULT_TEST_TENANT_ID));
  }

  private PlatformAddMemberRequest addCandidate() {
    return new PlatformAddMemberRequest(candidate, null, null, null, false);
  }

  private boolean isMember() {
    return dsl.fetchOne(
            "select 1 from membership where user_id = ? and tenant_id = ?", candidate, tenantId)
        != null;
  }

  private String tenantStatus() {
    return dsl.fetchValue("select status from tenant where id = ?", tenantId).toString();
  }

  /** 정지(tx1, 커밋 전 멈춤)가 테넌트 행을 잡은 사이 시작한 멤버 추가는 기다렸다가 정지를 읽고 409 로 거절된다 — 멤버가 생기지 않는다. */
  @Test
  void addMember_waitsForConcurrentSuspend_thenRejects() throws Exception {
    var race =
        PausedTransactionRace.run(
            fixtureTransactionTemplate,
            null,
            () -> tenantService.suspend(tenantId, operator),
            () -> {
              memberService.addMember(tenantId, addCandidate(), operator);
              return null;
            });

    assertThat(race.secondBlocked()).as("멤버 추가가 정지의 테넌트 행 잠금에서 기다렸다").isTrue();
    assertThat(race.secondError()).isInstanceOf(CodedApiException.class);
    assertThat(((CodedApiException) race.secondError()).code()).isEqualTo("TENANT_SUSPENDED");
    assertThat(isMember()).isFalse();
    assertThat(tenantStatus()).isEqualTo("SUSPENDED");
  }

  /** 반대 순서: 멤버 추가(tx1, 커밋 전 멈춤)가 테넌트 행을 공유 잠금한 사이 시작한 정지는 기다렸다가 정상 적용된다 — 멤버는 남는다. */
  @Test
  void suspend_waitsForConcurrentAddMember_thenSucceeds() throws Exception {
    var race =
        PausedTransactionRace.run(
            fixtureTransactionTemplate,
            tenantId, // 역할 테이블 RLS — tx1 이 이미 열린 뒤 runScoped 가 걸려서는 늦으므로 테넌트 범위로 연다
            () -> memberService.addMember(tenantId, addCandidate(), operator),
            () -> {
              tenantService.suspend(tenantId, operator);
              return null;
            });

    assertThat(race.secondBlocked()).as("정지가 멤버 추가의 공유 잠금에서 기다렸다").isTrue();
    assertThat(race.secondError()).isNull();
    assertThat(isMember()).isTrue();
    assertThat(tenantStatus()).isEqualTo("SUSPENDED");
  }
}
