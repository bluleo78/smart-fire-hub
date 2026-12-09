package com.smartfirehub.dataset.service;

import static org.assertj.core.api.Assertions.assertThat;

import com.smartfirehub.dataset.dto.CategoryResponse;
import com.smartfirehub.dataset.exception.DuplicateDatasetNameException;
import com.smartfirehub.support.ConcurrentCalls;
import com.smartfirehub.support.IntegrationTestBase;
import com.smartfirehub.support.TenantRlsTestSupport;
import java.util.List;
import java.util.Objects;
import java.util.concurrent.atomic.AtomicInteger;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;

/**
 * WD-1314 — 대소문자만 다른 카테고리 이름을 동시에 만들거나 개명하면 둘 다 저장되던 문제.
 *
 * <p>사전 중복 검사(existsByName)는 서로의 미커밋 쓰기를 못 보므로, V174 의 (tenant_id, lower(name)) 유일 인덱스가 마지막 방어선이다.
 * 사전 검사에서 지든 인덱스(DuplicateKeyException 변환)에서 지든 결과는 같은 409({@link DuplicateDatasetNameException})
 * 여야 하고 성공은 정확히 1건이어야 한다.
 *
 * <p>클래스 레벨 {@code @Transactional} 을 쓰지 않는다 — 각 요청이 실제처럼 자기 트랜잭션으로 커밋해야 서로 경합한다.
 */
class DatasetCategoryConcurrentNameTest extends IntegrationTestBase {

  private static final int CALLS = 6;

  @Autowired private DatasetCategoryService categoryService;
  @Autowired private DSLContext dsl;

  private Long userId;
  private String suffix;

  /** 테스트마다 겹치지 않는 이름 접미사와 생성자 사용자를 준비한다. */
  @BeforeEach
  void setUp() {
    suffix = Long.toString(System.nanoTime());
    userId = TenantRlsTestSupport.insertUser(dsl, "wd1314_cat_");
  }

  /**
   * 이 테스트가 만든 카테고리(이름이 "WD1314 " + suffix 로 시작)와 감사 로그, 사용자를 모두 지운다. 경합에서 소문자 변형이 이기거나 개명이 이겨도 남지
   * 않게 대소문자를 무시하고 비교한다.
   */
  @AfterEach
  void tearDown() {
    inTenantFixture(
        () -> {
          dsl.execute("DELETE FROM audit_log WHERE user_id = ?", userId);
          dsl.execute(
              "DELETE FROM dataset_category WHERE lower(name) LIKE lower(?)",
              "WD1314 " + suffix + "%");
        });
    TenantRlsTestSupport.deleteUser(dsl, userId);
  }

  /** lower(name) 이 일치하는 행 수 — 대소문자 변형이 몇 개 저장됐는지 DB 에서 직접 센다. */
  private int countByLowerName(String name) {
    return inTenantFixture(
        () ->
            dsl.fetchOne("SELECT count(*) FROM dataset_category WHERE lower(name) = lower(?)", name)
                .get(0, Integer.class));
  }

  @Test
  void 대소문자만_다른_이름을_동시에_만들면_하나만_저장되고_나머지는_409다() throws Exception {
    String upper = "WD1314 " + suffix + " Case";
    String lower = upper.toLowerCase();
    AtomicInteger seq = new AtomicInteger();

    // 호출마다 번갈아 대소문자 변형을 써서 같은 이름의 정확한 중복이 아니게 한다.
    List<Throwable> results =
        ConcurrentCalls.run(
            CALLS,
            DEFAULT_TEST_TENANT_ID,
            () ->
                categoryService.createCategory(
                    seq.getAndIncrement() % 2 == 0 ? upper : lower, null, userId));

    assertThat(results.stream().filter(Objects::isNull).count()).isEqualTo(1);
    assertThat(results.stream().filter(Objects::nonNull).toList())
        .hasSize(CALLS - 1)
        .allMatch(DuplicateDatasetNameException.class::isInstance);
    assertThat(countByLowerName(upper)).isEqualTo(1);
  }

  @Test
  void 개명으로_대소문자_변형을_동시에_만들면_하나만_성공한다() throws Exception {
    String upper = "WD1314 " + suffix + " Same";
    String lower = upper.toLowerCase();
    CategoryResponse a = categoryService.createCategory("WD1314 " + suffix + " A1", null, userId);
    CategoryResponse b = categoryService.createCategory("WD1314 " + suffix + " B1", null, userId);
    AtomicInteger seq = new AtomicInteger();

    // 두 카테고리가 서로 다른 대소문자 변형으로 같은 이름이 되려고 동시에 개명한다.
    List<Throwable> results =
        ConcurrentCalls.run(
            2,
            DEFAULT_TEST_TENANT_ID,
            () -> {
              if (seq.getAndIncrement() % 2 == 0) {
                categoryService.updateCategory(a.id(), upper, null, userId);
              } else {
                categoryService.updateCategory(b.id(), lower, null, userId);
              }
            });

    assertThat(results.stream().filter(Objects::isNull).count()).isEqualTo(1);
    assertThat(results.stream().filter(Objects::nonNull).toList())
        .hasSize(1)
        .allMatch(DuplicateDatasetNameException.class::isInstance);
    assertThat(countByLowerName(upper)).isEqualTo(1);
  }
}
