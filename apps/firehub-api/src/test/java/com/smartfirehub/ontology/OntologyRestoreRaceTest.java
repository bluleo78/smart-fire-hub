package com.smartfirehub.ontology;

import static org.assertj.core.api.Assertions.assertThat;
import static org.jooq.impl.DSL.field;
import static org.jooq.impl.DSL.name;
import static org.jooq.impl.DSL.table;

import com.smartfirehub.ontology.service.OntologyService;
import com.smartfirehub.support.IntegrationTestBase;
import com.smartfirehub.support.OntologyTestSupport;
import com.smartfirehub.support.PausedTransactionRace;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;

/**
 * WD-1419 — 같은 도메인의 은퇴 온톨로지 둘을 동시에 복귀(archived→active)시키면 진 쪽이 영어 유니크 위반이 아니라 한국어 409 로 끝난다.
 *
 * <p>은퇴한 행은 부분 유니크 인덱스에서 빠지므로 같은 도메인의 은퇴 온톨로지를 둘 만들 수 있다. 둘 다 복귀 선점 검사(existsLiveDomain)를 통과한 뒤
 * 인덱스가 최종 판정하므로, 그 위반을 기존 선점 문구로 번역해야 한다. PausedTransactionRace 가 트랜잭션을 직접 세우므로
 * {@code @Transactional} 테스트가 아니다.
 */
class OntologyRestoreRaceTest extends IntegrationTestBase {

  private static final String DOMAIN = "WD-1419 복귀 경합";

  @Autowired private OntologyService ontologyService;
  @Autowired private DSLContext dsl;

  private long idA;
  private long idB;

  @BeforeEach
  void setUp() {
    // A 를 만들어 은퇴시킨 뒤 같은 도메인의 B 를 만들어 은퇴시킨다 — 은퇴가 인덱스에서 빠지므로 B 를 만들 수 있다.
    idA = OntologyTestSupport.createWithStatus(ontologyService, DOMAIN, "archived");
    idB = OntologyTestSupport.createWithStatus(ontologyService, DOMAIN, "archived");
  }

  @AfterEach
  void cleanup() {
    OntologyTestSupport.deleteRowAsDefaultTenant(fixtureTransactionTemplate, dsl, idA);
    OntologyTestSupport.deleteRowAsDefaultTenant(fixtureTransactionTemplate, dsl, idB);
  }

  private String statusOf(long id) {
    return inTenantFixture(
        () ->
            dsl.select(field(name("status"), String.class))
                .from(table(name("ontology")))
                .where(field(name("id"), Long.class).eq(id))
                .fetchOne(0, String.class));
  }

  // A 의 복귀가 커밋 전에 멈춘 사이 시작한 B 의 복귀는 선점 검사를 통과하지만 인덱스에서 A 를 기다리다 깨어나 위반한다 —
  // 영어 DB 문구가 아니라 기존 선점 문구(409)로 번역돼야 한다.
  @Test
  void restoreTwoArchivedSameDomain_concurrently_loserGetsKoreanConflict() throws Exception {
    PausedTransactionRace.Outcome<Object> out =
        PausedTransactionRace.run(
            fixtureTransactionTemplate,
            DEFAULT_TEST_TENANT_ID,
            () -> ontologyService.changeStatus(idA, "active"),
            () -> {
              ontologyService.changeStatus(idB, "active");
              return null;
            });

    assertThat(out.secondBlocked()).isTrue();
    assertThat(out.secondError())
        .isInstanceOf(IllegalStateException.class)
        .hasMessageStartingWith("같은 도메인의 지식 모델이 이미 있어 복귀시킬 수 없습니다")
        .hasMessageContaining(DOMAIN);
    assertThat(statusOf(idA)).isEqualTo("active");
    assertThat(statusOf(idB)).isEqualTo("archived");
  }
}
