package com.smartfirehub.platform;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.doReturn;
import static org.mockito.Mockito.verify;

import com.smartfirehub.global.exception.FieldValidationException;
import com.smartfirehub.platform.dto.CreateTenantRequest;
import com.smartfirehub.platform.repository.PlatformTenantRepository;
import com.smartfirehub.platform.service.PlatformTenantService;
import com.smartfirehub.support.IntegrationTestBase;
import com.smartfirehub.support.TenantRlsTestSupport;
import com.smartfirehub.support.TestUsers;
import java.util.ArrayList;
import java.util.List;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;

/**
 * WD-1566: slug 중복 <b>경합(사전 검사와 INSERT 사이)</b> 이 실제 DB 유일 제약에서 일어나도 400 필드 오류로 번역된다.
 *
 * <p>단위 테스트({@link PlatformTenantSlugRaceTest})는 mock 이라 실제 PG 가 유일 제약 위반을 어떤 Spring 예외로 번역하는지 알 수 없다 —
 * 이 통합 테스트는 진짜 {@code tenant.slug} UNIQUE 위반 이 {@code DuplicateKeyException} 으로 도착해 서비스가 {@code
 * FieldValidationException("slug", …)} 로 바꾸는지를 한 자리에서 본다. 번역이 {@code DataIntegrityViolationException} 수준에 그치면
 * 단위 테스트는 통과한 채 여기서만 깨진다(브리프의 신호 — 그때는 catch 를 넓힌다).
 *
 * <p>경합 구간은 스파이로 사전 검사({@code slugExists}) 만 false 를 돌려주게 해 재현한다 — "검사 통과 → 상대 요청이 같은 slug 로
 * 커밋됨 → INSERT 가 유일 제약에 걸림" 을 실제 동시 커밋 없이 같은 구간을 지나게 하는 가장 작은 방법이다. 나머지 경로(INSERT·롤백)는
 * 전부 실제 DB 다.
 *
 * <p>클래스 레벨 {@code @Transactional} 을 쓰지 않는다 — 첫 생성이 실제로 커밋돼야 두 번째 호출의 INSERT 가 유일 제약에 걸린다.
 */
class PlatformTenantSlugRaceIntegrationTest extends IntegrationTestBase {

  @Autowired private DSLContext dsl;
  @Autowired private PlatformTenantService tenantService;
  // 서비스가 주입받은 바로 그 저장소 — 사전 검사만 스텁으로 낡게 만들고 INSERT 는 실제 DB 통로를 그대로 쓴다.
  @MockitoSpyBean private PlatformTenantRepository tenantRepository;

  private String marker;
  private long operator;
  private long owner;
  private String slug;
  private final List<Long> users = new ArrayList<>();

  /** 마커 사용자 2개(운영자+Owner) 생성, 운영자에 플랫폼 SUPER_ADMIN 부여 — PlatformTenantCreateOwnerRaceTest 와 같은 준비. */
  @BeforeEach
  void setUp() {
    marker = "wd1566" + System.nanoTime();
    slug = marker;
    operator = TenantRlsTestSupport.insertUserWithPassword(dsl, marker + "-ops", "{noop}x");
    users.add(operator);
    TenantRlsTestSupport.grantPlatformSuperAdmin(dsl, operator);
    owner = TenantRlsTestSupport.insertUserWithPassword(dsl, marker + "-owner", "{noop}x");
    users.add(owner);
  }

  /** 테스트가 만든 테넌트(있다면)·생성 감사와 사용자만 지운다 — 공유 test DB 라 자기 것만(PlatformTenantCreateOwnerRaceTest 와 같음). */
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
    // 테스트 스레드에 기본 테넌트 컨텍스트가 잡혀 있어 TENANT_CREATE 감사 행이 기본 테넌트 범위(RLS)로 남는다 — 그 범위로도
    // 지워야 사용자가 FK 로 삭제된다(PlatformTenantOwnerTransferDeactivateRaceTest 와 같은 근거).
    for (Long id : users) {
      steps.add(
          () ->
              TestUsers.cleanup(
                  dsl,
                  fixtureTransactionTemplate,
                  id,
                  created == null
                      ? new long[] {DEFAULT_TEST_TENANT_ID}
                      : new long[] {created, DEFAULT_TEST_TENANT_ID}));
    }
    TenantRlsTestSupport.cleanupAll(steps.toArray(Runnable[]::new));
  }

  /**
   * 사전 검사가 낡은 사이(경합) 실제 DB 유일 제약에 걸린 INSERT 도 순차 중복과 같은 400 필드 오류로 끝나야 한다 — 409 일반 문구
   * ({@code errors: null})로 새면 관리자 콘솔이 식별자 칸에 「이미 사용 중인 식별자입니다」 를 붙이지 못한다(WD-1566).
   */
  @Test
  void create_slugDuplicateRace_realUniqueViolation_translatesToFieldValidationOnSlug() {
    // 1) 정상 생성 — 같은 slug 가 실제 DB 에 커밋돼 유일 제약이 살아 있는 상태를 만든다(201 상당의 성공 경로).
    tenantService.create(new CreateTenantRequest(slug, "앞", owner), operator);
    assertThat(tenantCountBySlug()).as("첫 생성이 커밋됐다").isEqualTo(1);

    // 2) 경합 재현 — 사전 검사가 낡았다(상대 요청이 방금 커밋됨)고 스텁이 흉내 낸다. INSERT 만 실제 유일 제약에 걸린다.
    doReturn(false).when(tenantRepository).slugExists(slug);

    // 3) 실제 DB 번역 — 유일 제약 위반이 필드 오류로 번역돼야 한다(타입·필드명·문구를 한 번에 확인).
    assertThatThrownBy(
            () -> tenantService.create(new CreateTenantRequest(slug, "뒤", owner), operator))
        .isInstanceOfSatisfying(
            FieldValidationException.class, e -> assertThat(e.getField()).isEqualTo("slug"))
        .hasMessageContaining("이미 사용 중인 식별자입니다");

    // INSERT 까지 갔음을 증명 — 사전 검사(PlatformTenantService 사전 검사)와 번역 경로가 같은 예외를 던지므로, 스텁이 먹지 않아
    // 사전 검사에서 죽어도 위 단언이 전부 통과한다. Mockito 는 실제 메서드가 예외를 던지기 전에 호출을 기록하므로 이 verify 만으로
    // "진짜 유일 제약 위반 INSERT 를 지났다" 가 성립한다(검사 경로는 insertTenant 를 부르지 않는다).
    verify(tenantRepository).insertTenant(slug, "뒤");

    // 4) 롤백 확인 — 번역 예외가 호출자 트랜잭션을 롤백시켜 실패로 만든 행이 남지 않는다(테넌트는 첫 생성 1개뿐).
    assertThat(tenantCountBySlug()).as("경합 실패 뒤에도 테넌트는 하나뿐이다").isEqualTo(1);
  }

  private Long tenantIdBySlug() {
    var record = dsl.fetchOne("select id from tenant where slug = ?", slug);
    return record == null ? null : record.get(0, Long.class);
  }

  private long tenantCountBySlug() {
    return dsl.fetchCount(dsl.selectOne().from("tenant").where("slug = ?", slug));
  }
}
