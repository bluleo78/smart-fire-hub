package com.smartfirehub.proactive.service.delivery;

import static org.assertj.core.api.Assertions.assertThat;

import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.support.IntegrationTestBase;
import com.smartfirehub.support.SecurityFixture;
import com.smartfirehub.support.TenantRlsTestSupport;
import com.smartfirehub.user.dto.UserResponse;
import java.util.ArrayList;
import java.util.List;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.security.crypto.password.PasswordEncoder;

/**
 * WD-172: 리포트 수신자 해석은 실행 워크스페이스의 ACTIVE 멤버이면서 계정이 활성인 사용자만 남긴다 — 정지(SUSPENDED)·제거(멤버십 없음)·계정 비활성은
 * 빠지고, 지정 순서는 지킨다.
 */
class ActiveRecipientResolverTest extends IntegrationTestBase {

  @Autowired private DSLContext dsl;
  @Autowired private PasswordEncoder encoder;
  @Autowired private ActiveRecipientResolver resolver;

  private SecurityFixture fx;
  private final List<Long> users = new ArrayList<>();

  @BeforeEach
  void setUp() {
    fx = new SecurityFixture(dsl, fixtureTransactionTemplate, encoder);
    TenantContext.set(DEFAULT_TEST_TENANT_ID);
  }

  @AfterEach
  void tearDown() {
    TenantContext.set(DEFAULT_TEST_TENANT_ID);
    users.forEach(fx::deleteUser);
  }

  private long member(String prefix) {
    long id = fx.createUser(prefix);
    users.add(id);
    return id;
  }

  @Test
  void keepsOnlyActiveMembersWithActiveAccounts_inGivenOrder() {
    long active2 = member("rr_a2");
    long suspended = member("rr_s");
    long removed = member("rr_r");
    long inactiveAccount = member("rr_i");
    long active1 = member("rr_a1");
    dsl.execute(
        "update membership set status = 'SUSPENDED' where user_id = ? and tenant_id = ?",
        suspended,
        DEFAULT_TEST_TENANT_ID);
    TenantRlsTestSupport.deleteMembership(dsl, removed);
    dsl.execute("update \"user\" set is_active = false where id = ?", inactiveAccount);

    List<Long> got =
        TenantRlsTestSupport.runInTenantTransaction(
            fixtureTransactionTemplate,
            DEFAULT_TEST_TENANT_ID,
            () ->
                resolver
                    .activeUsers(
                        List.of(active2, suspended, removed, inactiveAccount, active1, active2))
                    .stream()
                    .map(UserResponse::id)
                    .toList());

    assertThat(got).containsExactly(active2, active1);
  }

  @Test
  void emptyInput_returnsEmpty() {
    assertThat(resolver.activeUsers(List.of())).isEmpty();
  }

  /**
   * WD-1459: 메일 주소로 테넌트 구성원을 찾는다 — 대소문자·앞뒤 공백을 무시하고, 정지된 구성원도 포함하며(그 주소로 메일이 나가는 한 같은 사람), 일치하지 않는
   * 주소는 결과에 없다. 부분 일치하는 다른 주소는 섞이지 않는다.
   */
  @Test
  void membersByEmail_matchesIgnoringCaseAndWhitespace_includingSuspended() {
    long active = member("rr_e1");
    long suspended = member("rr_e2");
    dsl.execute(
        "update membership set status = 'SUSPENDED' where user_id = ? and tenant_id = ?",
        suspended,
        DEFAULT_TEST_TENANT_ID);
    String activeEmail = emailOf(active);
    String suspendedEmail = emailOf(suspended);

    var got =
        TenantRlsTestSupport.runInTenantTransaction(
            fixtureTransactionTemplate,
            DEFAULT_TEST_TENANT_ID,
            () ->
                resolver.membersByEmail(
                    List.of(
                        "  " + activeEmail.toUpperCase() + " ",
                        suspendedEmail,
                        "nobody-" + System.nanoTime() + "@example.com",
                        "x" + activeEmail)));

    assertThat(got).containsOnlyKeys(activeEmail.toLowerCase(), suspendedEmail.toLowerCase());
    assertThat(got.get(activeEmail.toLowerCase())).containsExactly(active);
    assertThat(got.get(suspendedEmail.toLowerCase())).containsExactly(suspended);
  }

  /**
   * WD-1459 리뷰 후속: 저장된 주소 앞뒤에 탭·줄바꿈이 붙어 있어도(SQL trim 은 공백만 지운다) 발송 규칙(addressKey)과 같게 같은 주소로 찾는다 —
   * 놓치면 그 구성원의 더 엄격한 판정이 빠져 가리지 않는 쪽으로 열린다. 그 주소를 포함만 하는 더 긴 주소의 구성원은 섞이지 않는다.
   */
  @Test
  void membersByEmail_storedAddressPaddedWithTabNewline_isMatched() {
    long padded = member("rr_p1");
    long longer = member("rr_p2");
    String address = "rr-pad-" + System.nanoTime() + "@example.com";
    dsl.execute(
        "update \"user\" set email = ? where id = ?", "\t" + address.toUpperCase() + "\n", padded);
    dsl.execute("update \"user\" set email = ? where id = ?", "x" + address, longer);

    var got =
        TenantRlsTestSupport.runInTenantTransaction(
            fixtureTransactionTemplate,
            DEFAULT_TEST_TENANT_ID,
            () -> resolver.membersByEmail(List.of(" " + address + " ")));

    assertThat(got).containsOnlyKeys(address);
    assertThat(got.get(address)).containsExactly(padded);
  }

  @Test
  void membersByEmail_emptyInput_returnsEmpty() {
    assertThat(resolver.membersByEmail(List.of())).isEmpty();
  }

  private String emailOf(long userId) {
    return dsl.fetchValue("select email from \"user\" where id = ?", userId).toString();
  }
}
