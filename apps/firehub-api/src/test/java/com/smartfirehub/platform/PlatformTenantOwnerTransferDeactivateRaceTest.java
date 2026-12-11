package com.smartfirehub.platform;

import static org.assertj.core.api.Assertions.assertThat;

import com.smartfirehub.platform.dto.CreateTenantRequest;
import com.smartfirehub.platform.dto.TenantOwnerAssignRequest;
import com.smartfirehub.platform.service.PlatformAccountService;
import com.smartfirehub.platform.service.PlatformTenantMemberService;
import com.smartfirehub.platform.service.PlatformTenantService;
import com.smartfirehub.support.IntegrationTestBase;
import com.smartfirehub.support.PausedTransactionRace;
import com.smartfirehub.support.TenantRlsTestSupport;
import com.smartfirehub.support.TestUsers;
import java.util.ArrayList;
import java.util.List;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;

/**
 * WD-1325: 소유권 이전(assignOwner)과 대상 계정 정지가 겹쳐도 결과는 두 요청을 차례로 실행한 결과 중 하나다.
 *
 * <p>이전이 대상 계정 활성을 잠그지 않고 읽으면 정지된 계정이 검사를 통과해 OWNER 가 된다(어느 순차 실행에도 없는 결과). 이전 → 정지 순서의 비활성
 * OWNER 는 순차 실행 결과라 막는 대상이 아니다. 두 테스트 모두 뒤 요청이 앞 요청의 행 잠금에서 기다렸는지({@code secondBlocked})까지 단언해 경합
 * 구간을 실제로 지났음을 보장한다.
 *
 * <p>클래스 레벨 {@code @Transactional} 을 쓰지 않는다 — 두 요청이 각자 트랜잭션을 세우고 커밋돼야 경합이 재현된다.
 */
class PlatformTenantOwnerTransferDeactivateRaceTest extends IntegrationTestBase {

  @Autowired private DSLContext dsl;
  @Autowired private PlatformTenantService tenantService;
  @Autowired private PlatformTenantMemberService memberService;
  @Autowired private PlatformAccountService accountService;

  private String marker;
  private String tenantName;
  private long operator;
  private long owner;
  private long target;
  private long tenantId;

  /** 운영자·원래 소유자·대상 멤버를 만들고 테넌트를 생성해 대상을 MEMBER 로 넣는다. */
  @BeforeEach
  void setUp() {
    marker = "wd1325" + System.nanoTime();
    tenantName = marker + "-name";
    operator = TenantRlsTestSupport.insertUserWithPassword(dsl, marker + "-ops", "{noop}x");
    TenantRlsTestSupport.grantPlatformSuperAdmin(dsl, operator);
    owner = TenantRlsTestSupport.insertUserWithPassword(dsl, marker + "-owner", "{noop}x");
    target = TenantRlsTestSupport.insertUserWithPassword(dsl, marker + "-target", "{noop}x");
    tenantService.create(new CreateTenantRequest(marker, tenantName, owner), operator);
    tenantId = dsl.fetchOne("select id from tenant where slug = ?", marker).get(0, Long.class);
    TenantRlsTestSupport.insertActiveMembership(dsl, target, tenantId, "MEMBER");
  }

  /** 테스트가 만든 테넌트와 사용자를 지운다 — 공유 test DB 라 자기 것만. */
  @AfterEach
  void tearDown() {
    List<Runnable> steps = new ArrayList<>();
    steps.add(
        () ->
            TenantRlsTestSupport.runInTenantTransaction(
                fixtureTransactionTemplate,
                null,
                () ->
                    dsl.execute(
                        "delete from audit_log where resource = 'tenant' and resource_id = ?",
                        String.valueOf(tenantId))));
    steps.add(
        () ->
            TenantRlsTestSupport.deleteProvisionedTenantCascade(
                dsl, fixtureTransactionTemplate, tenantId));
    // 테스트 스레드에 기본 테넌트 컨텍스트가 잡혀 있어 TENANT_CREATE 감사 행이 기본 테넌트 범위(RLS)로 남는다 — 그 범위로도 지운다.
    // 사용자는 두 테넌트 범위의 감사·역할 행을 지운 뒤에야 FK 로 삭제된다.
    for (long id : List.of(operator, owner, target)) {
      steps.add(
          () ->
              TestUsers.cleanup(
                  dsl, fixtureTransactionTemplate, id, tenantId, DEFAULT_TEST_TENANT_ID));
    }
    TenantRlsTestSupport.cleanupAll(steps.toArray(Runnable[]::new));
  }

  private String membershipRole(long userId) {
    var row =
        dsl.fetchOne(
            "select role from membership where user_id = ? and tenant_id = ?", userId, tenantId);
    return row == null ? null : row.get(0, String.class);
  }

  private boolean targetActive() {
    return Boolean.TRUE.equals(
        dsl.fetchValue("select is_active from \"user\" where id = ?", target));
  }

  /** 정지(tx1, 커밋 전 멈춤)가 대상 행을 잡은 사이 시작한 이전은 기다렸다가 비활성을 읽고 거절된다 — 소유자는 그대로다. */
  @Test
  void assignOwner_waitsForConcurrentDeactivate_thenRejectsInactiveTarget() throws Exception {
    var race =
        PausedTransactionRace.run(
            fixtureTransactionTemplate,
            null,
            () -> accountService.deactivate(target, operator),
            () -> {
              memberService.assignOwner(
                  tenantId, new TenantOwnerAssignRequest(target, tenantName), operator);
              return null;
            });

    assertThat(race.secondBlocked()).as("이전이 정지의 대상 행 잠금에서 기다렸다").isTrue();
    assertThat(race.secondError()).isInstanceOf(IllegalStateException.class);
    assertThat(race.secondError().getMessage()).contains("정지되었거나 비활성화된 멤버에게는 소유권을 넘길 수 없습니다");
    assertThat(membershipRole(target)).isNotEqualTo("OWNER");
    assertThat(membershipRole(owner)).isEqualTo("OWNER");
  }

  /** 반대 순서: 이전(tx1, 커밋 전 멈춤)이 대상 행을 잡은 사이 시작한 정지는 기다렸다가 이전 커밋 뒤 정상 적용된다. */
  @Test
  void deactivate_waitsForConcurrentAssignOwner_thenSucceeds() throws Exception {
    var race =
        PausedTransactionRace.run(
            fixtureTransactionTemplate,
            tenantId, // tx1(이전): 역할 테이블 RLS — tx1 이 이미 열린 뒤 runScoped 가 걸려서는 늦으므로 테넌트 범위로 연다
            null, // tx2(정지): 운영 경로처럼 테넌트 컨텍스트 없이(운영자 평면) 실행한다
            () ->
                memberService.assignOwner(
                    tenantId, new TenantOwnerAssignRequest(target, tenantName), operator),
            () -> {
              accountService.deactivate(target, operator);
              return null;
            });

    assertThat(race.secondBlocked()).as("정지가 이전의 대상 행 잠금에서 기다렸다").isTrue();
    assertThat(race.secondError()).isNull();
    assertThat(membershipRole(target)).isEqualTo("OWNER");
    assertThat(targetActive()).isFalse();
  }
}
