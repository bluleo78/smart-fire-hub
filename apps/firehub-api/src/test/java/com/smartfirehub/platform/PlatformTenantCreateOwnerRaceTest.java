package com.smartfirehub.platform;

import static org.assertj.core.api.Assertions.assertThat;

import com.smartfirehub.global.exception.FieldValidationException;
import com.smartfirehub.platform.dto.CreateTenantRequest;
import com.smartfirehub.platform.service.PlatformAccountService;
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
 * WD-1324: 테넌트 생성과 운영자의 계정 정지가 겹쳐도 비활성 Owner 의 테넌트가 만들어지지 않는다.
 *
 * <p>생성이 Owner 행을 잠그지 않으면 "활성 확인 → 정지 커밋 → 멤버십 삽입" 순서로 비활성 Owner 테넌트가 생긴다. 두 테스트 모두 뒤 요청이 앞 요청의 행
 * 잠금에서 기다렸는지({@code secondBlocked})까지 단언해 경합 구간을 실제로 지났음을 보장한다(공허한 통과 방지).
 *
 * <p>클래스 레벨 {@code @Transactional} 을 쓰지 않는다 — 두 요청이 각자 트랜잭션을 세우고 커밋돼야 경합이 재현된다.
 */
class PlatformTenantCreateOwnerRaceTest extends IntegrationTestBase {

  @Autowired private DSLContext dsl;
  @Autowired private PlatformTenantService tenantService;
  @Autowired private PlatformAccountService accountService;

  private String marker;
  private long operator;
  private long owner;
  private String slug;
  private final List<Long> users = new ArrayList<>();

  @BeforeEach
  void setUp() {
    marker = "wd1324" + System.nanoTime();
    slug = marker;
    operator = TenantRlsTestSupport.insertUserWithPassword(dsl, marker + "-ops", "{noop}x");
    users.add(operator);
    TenantRlsTestSupport.grantPlatformSuperAdmin(dsl, operator);
    owner = TenantRlsTestSupport.insertUserWithPassword(dsl, marker + "-owner", "{noop}x");
    users.add(owner);
  }

  /** 테스트가 만든 테넌트(있다면)와 사용자를 지운다 — 공유 test DB 라 자기 것만. */
  @AfterEach
  void tearDown() {
    List<Runnable> steps = new ArrayList<>();
    Long created = tenantIdBySlug();
    if (created != null) {
      steps.add(
          () ->
              TenantRlsTestSupport.runInTenantTransaction(
                  fixtureTransactionTemplate,
                  null,
                  () ->
                      dsl.execute(
                          "delete from audit_log where resource = 'tenant' and resource_id = ?",
                          String.valueOf(created))));
      steps.add(
          () ->
              TenantRlsTestSupport.deleteProvisionedTenantCascade(
                  dsl, fixtureTransactionTemplate, created));
    }
    users.forEach(id -> steps.add(() -> TestUsers.cleanup(dsl, fixtureTransactionTemplate, id)));
    TenantRlsTestSupport.cleanupAll(steps.toArray(Runnable[]::new));
  }

  /** 이 테스트의 Owner 로 테넌트를 만드는 요청 — 두 경합 테스트가 같은 요청을 쓴다. */
  private CreateTenantRequest ownerRequest() {
    return new CreateTenantRequest(slug, marker + "-name", owner);
  }

  private Long tenantIdBySlug() {
    var record = dsl.fetchOne("select id from tenant where slug = ?", slug);
    return record == null ? null : record.get(0, Long.class);
  }

  private boolean ownerActive() {
    return Boolean.TRUE.equals(
        dsl.fetchValue("select is_active from \"user\" where id = ?", owner));
  }

  /**
   * 정지(tx1, 커밋 전 멈춤)가 Owner 행을 잡은 사이 시작한 생성은 그 잠금에서 기다리고, 정지 커밋 뒤 비활성을 읽어 거절된다 — 순차("정지 후 생성")와 같은
   * 결과이며 테넌트는 남지 않는다.
   */
  @Test
  void create_waitsForConcurrentDeactivate_thenRejectsInactiveOwner() throws Exception {
    var race =
        PausedTransactionRace.run(
            fixtureTransactionTemplate,
            null,
            () -> accountService.deactivate(owner, operator),
            () ->
                tenantService.create(
                    ownerRequest(), operator));

    assertThat(race.secondBlocked()).as("생성이 정지의 Owner 행 잠금에서 기다렸다").isTrue();
    assertThat(race.secondError()).isInstanceOf(FieldValidationException.class);
    assertThat(((FieldValidationException) race.secondError()).getField()).isEqualTo("ownerUserId");
    assertThat(tenantIdBySlug()).as("비활성 Owner 의 테넌트는 만들어지지 않는다").isNull();
    assertThat(ownerActive()).isFalse();
  }

  /** 반대 순서: 생성(tx1, 커밋 전 멈춤)이 Owner 행을 잡은 사이 시작한 정지는 기다렸다가 생성 커밋 뒤 정상 적용된다("생성 후 정지"와 같다). */
  @Test
  void deactivate_waitsForConcurrentCreate_thenSucceeds() throws Exception {
    var race =
        PausedTransactionRace.run(
            fixtureTransactionTemplate,
            null,
            () ->
                tenantService.create(
                    ownerRequest(), operator),
            () -> {
              accountService.deactivate(owner, operator);
              return null;
            });

    assertThat(race.secondBlocked()).as("정지가 생성의 Owner 행 잠금에서 기다렸다").isTrue();
    assertThat(race.secondError()).isNull();
    assertThat(dsl.fetchCount(dsl.selectOne().from("tenant").where("slug = ?", slug)))
        .as("생성된 테넌트 1개")
        .isEqualTo(1);
    assertThat(ownerActive()).isFalse();
  }
}
