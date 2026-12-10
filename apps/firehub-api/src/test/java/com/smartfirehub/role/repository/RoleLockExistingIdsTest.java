package com.smartfirehub.role.repository;

import static org.assertj.core.api.Assertions.assertThat;

import com.smartfirehub.support.IntegrationTestBase;
import com.smartfirehub.support.PausedTransactionRace;
import com.smartfirehub.support.TenantRlsTestSupport;
import java.util.List;
import java.util.Set;
import java.util.function.Supplier;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;

/**
 * {@link RoleRepository#lockExistingIds} 잠금 검증(WD-1322 리뷰 후속).
 *
 * <p>사용자 역할 저장은 역할 존재를 잠그며 확인해, 확인 뒤 저장 전에 역할이 지워져 외래키 위반(코드 없는 409)이나 위임자 범위 403 으로 새지 않게 한다. 여기서는
 * 잠근 트랜잭션이 커밋되기 전까지 다른 트랜잭션의 역할 삭제가 기다리는지를 본다. 경합을 실제로 지나도록 클래스는 {@code @Transactional} 이 아니다.
 */
class RoleLockExistingIdsTest extends IntegrationTestBase {

  @Autowired private RoleRepository roleRepository;
  @Autowired private DSLContext dsl;

  private Long roleId;

  @AfterEach
  void cleanUp() {
    if (roleId != null) {
      inTenantFixture(() -> dsl.execute("delete from role where id = ?", roleId));
    }
  }

  @Test
  void lockExistingIds_holdsRoleDeleteUntilCommit() throws Exception {
    roleId =
        inTenantFixture(
            () ->
                ((Number)
                        dsl.fetchValue(
                            "insert into role (name, description) values ('WD1322_LOCK', 'lock') returning id"))
                    .longValue());

    var outcome =
        PausedTransactionRace.run(
            fixtureTransactionTemplate,
            DEFAULT_TEST_TENANT_ID,
            () ->
                assertThat(roleRepository.lockExistingIds(List.of(roleId))).containsExactly(roleId),
            () ->
                TenantRlsTestSupport.runInTenantTransaction(
                    fixtureTransactionTemplate,
                    DEFAULT_TEST_TENANT_ID,
                    (Supplier<Integer>) () -> roleRepository.deleteById(roleId)));

    // 삭제는 잠근 트랜잭션이 커밋될 때까지 기다렸다가, 그 뒤에 지운다.
    assertThat(outcome.secondBlocked()).as("잠근 동안 역할 삭제는 기다린다").isTrue();
    assertThat(outcome.secondError()).isNull();
    assertThat(outcome.secondResult()).isEqualTo(1);
    roleId = null;
  }

  @Test
  void lockExistingIds_returnsOnlyExistingIds() {
    List<Long> missing = List.of(987_654_321L);
    assertThat(
            TenantRlsTestSupport.runInTenantTransaction(
                fixtureTransactionTemplate,
                DEFAULT_TEST_TENANT_ID,
                (Supplier<Set<Long>>) () -> roleRepository.lockExistingIds(missing)))
        .isEmpty();
  }
}
