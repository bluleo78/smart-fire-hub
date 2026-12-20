package com.smartfirehub.ontology;

import static org.assertj.core.api.Assertions.assertThat;

import com.smartfirehub.ontology.element.OntologyElementService;
import com.smartfirehub.ontology.repository.OntologyRepository;
import com.smartfirehub.ontology.service.OntologyService;
import com.smartfirehub.support.IntegrationTestBase;
import com.smartfirehub.support.OntologyTestSupport;
import com.smartfirehub.support.PausedTransactionRace;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.context.bean.override.mockito.MockitoBean;

/**
 * WD-1317 — 온톨로지 활성화(changeStatus)가 마지막 엔티티 타입 삭제와 겹쳐도 빈 active 가 되지 않는다.
 *
 * <p>경합 순서: (1) 삭제 트랜잭션이 온톨로지 행을 잠그고 마지막 타입을 지운 채 커밋 전에 멈춘다. (2) 활성화가 시작되어 행 잠금을 기다린다 — 수정 전에는 잠금
 * 없이 완전성(타입 1개)을 읽은 뒤 상태 UPDATE 에서, 수정 후에는 첫 잠금 읽기(lockAndFindStatus)에서 기다린다. (3) 삭제가 커밋되면 활성화가
 * 깨어난다. 수정 전에는 먼저 읽은 판정을 그대로 써 타입 0개짜리 active 가 됐다. 수정 후에는 잠근 뒤 완전성을 다시 보므로 거부된다.
 *
 * <p>주의: secondBlocked 는 수정 전에도 true 다(대기 지점만 다를 뿐 둘 다 삭제 트랜잭션의 행 잠금에서 대기) — 판별 단언은 오류·최종 상태다.
 * PausedTransactionRace 가 트랜잭션을 직접 세우므로 {@code @Transactional} 테스트가 아니다.
 */
class OntologyActivationRaceTest extends IntegrationTestBase {

  @Autowired private OntologyService ontologyService;
  @Autowired private OntologyElementService elementService;
  @Autowired private OntologyRepository ontologyRepository;
  @Autowired private DSLContext dsl;

  // 타입 편집은 작업 행만 적고 ai-agent 는 워커가 부르지만(WD-1670), 실제 원격은 쓰지 않도록 대역을 둔다(이 테스트의 관심사는 활성화 경합).
  @MockitoBean private com.smartfirehub.graphreview.service.GraphMutationClient graphMutationClient;

  private long ontologyId;

  @BeforeEach
  void setUp() {
    ontologyId = OntologyTestSupport.createWithStatus(ontologyService, "WD-1317 활성화 경합", "draft");
  }

  @AfterEach
  void cleanup() {
    OntologyTestSupport.deleteRowAsDefaultTenant(fixtureTransactionTemplate, dsl, ontologyId);
  }

  /** 픽스처 온톨로지의 유일한 엔티티 타입 id. */
  private long onlyTypeId() {
    return ontologyService.getById(ontologyId).entities().get(0).id();
  }

  @Test
  void activate_whileLastTypeDeleteInFlight_isRejected_andStaysDraft() throws Exception {
    long typeId = onlyTypeId();

    PausedTransactionRace.Outcome<Object> out =
        PausedTransactionRace.run(
            fixtureTransactionTemplate,
            DEFAULT_TEST_TENANT_ID,
            () -> elementService.deleteEntityType(ontologyId, typeId),
            () -> {
              ontologyService.changeStatus(ontologyId, "active");
              return null;
            });

    assertThat(out.secondBlocked()).isTrue();
    assertThat(out.secondError())
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessage("엔티티 타입은 최소 1개 이상이어야 합니다.");
    assertThat(ontologyRepository.findStatusById(ontologyId)).isEqualTo("draft");
    assertThat(ontologyService.getById(ontologyId).entities()).isEmpty();
  }

  /** 역순 — 활성화가 먼저 잠금을 쥐면 삭제는 커밋된 active 를 보고 기존 active 게이트로 거부된다(재현이 아닌 회귀 가드). */
  @Test
  void deleteLastType_whileActivationInFlight_isRejected_andTypeKept() throws Exception {
    long typeId = onlyTypeId();

    PausedTransactionRace.Outcome<Object> out =
        PausedTransactionRace.run(
            fixtureTransactionTemplate,
            DEFAULT_TEST_TENANT_ID,
            () -> ontologyService.changeStatus(ontologyId, "active"),
            () -> elementService.deleteEntityType(ontologyId, typeId));

    assertThat(out.secondBlocked()).isTrue();
    assertThat(out.secondError())
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessage("엔티티 타입은 최소 1개 이상이어야 합니다.");
    assertThat(ontologyRepository.findStatusById(ontologyId)).isEqualTo("active");
    assertThat(ontologyService.getById(ontologyId).entities()).hasSize(1);
  }

  /** 경합이 없으면 draft 의 마지막 타입 삭제는 지금처럼 허용된다(완전성은 활성화 때 본다). */
  @Test
  void deleteLastType_ofDraft_withoutRace_isAllowed() {
    elementService.deleteEntityType(ontologyId, onlyTypeId());

    assertThat(ontologyRepository.findStatusById(ontologyId)).isEqualTo("draft");
    assertThat(ontologyService.getById(ontologyId).entities()).isEmpty();
  }
}
